/**
 * 美化盒子 (Theme Box) v4.0.0 - 重量美化 & 图文美化专属减重引擎
 *
 * v4.0.0 彻底精简与强化：
 * 1. 移除 JS 与 HTML 运行时，回归极简高速、零负担的纯 CSS / 图文美化托管。
 * 2. 彻底修复「选 0% 毛玻璃还是很朦胧」的手机浏览器兼容 Bug：
 *    - 不再使用手机 WebView 容易失效的 blur(calc(...))，改为编译期直接精确计算像素值；
 *    - 滑块拉到 0% 时，直接抹除 CSS 内全部 backdrop-filter 并在 <head> 最底部注入最高优先级
 *      `backdrop-filter: none !important`，100% 彻底关掉毛玻璃并释放手机 GPU！
 *    - 同步新增「气泡底色清晰度补偿」滑块，0% 关闭模糊后可按需微调半透明底色浓度，字迹更清晰。
 * 3. 强化重量美化（80KB+）与图文美化性能：
 *    - 【内联 SVG / Base64 图文资产提取器】：自动把 CSS 中几十个内联 data:image/svg+xml 与
 *      Base64 图片转成浏览器共享缓存的 Blob URL，大幅瘦身样式表、避免每条楼层重复解码；
 *    - 【无损 CSS 压缩】：编译期自动剔除注释与多余空白；
 *    - 【图文异步解码】：自动为聊天区图片加上 decoding="async" 防止滑动掉帧；
 *    - 【复杂阴影与滚动遮罩减负开关】：一键关闭 #chat 全局 mask 与多余阴影，手机满帧滑动；
 *    - 【高楼层离屏真休眠】：屏幕外历史楼层自动锁高并释放 GPU 显存。
 * 4. 新增「可视化自定义」面板：
 *    - 自动识别任意作者 CSS 顶部 :root 里的自定义背景图、文案、配色和尺寸变量，
 *      不看代码也能换图、改字、微调颜色，支持一键还原默认；同时保留完整 CSS 代码修改区。
 */
(function () {
    'use strict';

    const EXT_KEY = 'st_theme_box_v4';
    const LEGACY_KEYS = ['st_theme_box_v3', 'st_theme_box_v2'];
    const DB_NAME = 'STThemeBoxDB_v2'; // 沿用数据库，老用户已导入美化 100% 保留
    const DB_STORE = 'themes';
    const DB_VERSION = 1;

    const STYLE_LINK_ID = 'sttb-box-theme-css';
    const VARS_STYLE_ID = 'sttb-box-theme-vars';
    const OVERRIDE_STYLE_ID = 'sttb-box-perf-override'; // 永远插在 <head> 最末尾

    const DEFAULT_CATEGORIES = ['古风', '现代', '港风', '极简', '暗黑', '日系', '未分类'];

    const SYNC_SETTINGS_KEYS = [
        'blur_strength', 'main_text_color', 'italics_text_color', 'underline_text_color',
        'quote_text_color', 'blur_tint_color', 'chat_tint_color', 'user_mes_blur_tint_color',
        'bot_mes_blur_tint_color', 'shadow_color', 'shadow_width', 'border_color',
        'font_scale', 'fast_ui_mode', 'waifuMode', 'avatar_style', 'chat_display',
        'toastr_position', 'noShadows', 'chat_width', 'timer_enabled', 'timestamps_enabled',
        'timestamp_model_icon', 'mesIDDisplay_enabled', 'hideChatAvatars_enabled',
        'message_token_count_enabled', 'expand_message_actions', 'reduced_motion',
        'compact_input_area', 'show_swipe_num_all_messages',
    ];

    const COLOR_VAR_MAP = {
        main_text_color: '--SmartThemeBodyColor',
        italics_text_color: '--SmartThemeEmColor',
        underline_text_color: '--SmartThemeUnderlineColor',
        quote_text_color: '--SmartThemeQuoteColor',
        blur_tint_color: '--SmartThemeBlurTintColor',
        chat_tint_color: '--SmartThemeChatTintColor',
        user_mes_blur_tint_color: '--SmartThemeUserMesBlurTintColor',
        bot_mes_blur_tint_color: '--SmartThemeBotMesBlurTintColor',
        shadow_color: '--SmartThemeShadowColor',
        border_color: '--SmartThemeBorderColor',
    };

    const DEFAULT_SETTINGS = {
        activeThemeId: null,
        activeTab: 'library',        // 'library' | 'perf' | 'customize'
        customSubTab: 'visual',      // 'visual' | 'code'
        groupBy: 'category',         // 'category' | 'author'
        viewLayout: 'grid',          // 'grid' | 'list'
        customCategories: [],
        openFolders: {},
        importTargetCategory: '__auto__',
        // 性能与毛玻璃核心参数
        blurScalePercent: 0,         // 默认 0% 彻底关模糊，用户可按手机性能随时往右拉
        glassAlphaBoost: 15,         // 0~45（%），关闭/调低毛玻璃时自动微调气泡底色清晰度
        enableOffscreenSleep: true,  // 高楼层离屏真休眠
        enableAssetExternalize: true,// 图文/SVG 内联资产 Blob 缓存提取 + 无损压缩
        enableLightEffects: true,    // 减负复杂阴影、全局滚动遮罩与移动端滤镜
        enableMobileOpt: true,       // 转译 :has()、图文异步解码、消除 fixed 重绘
        syncThemeParams: true,       // 同步全界面配色与基础开关
        nativeSnapshot: null,
        nativeInlineVars: null,
    };

    let state = {
        settings: { ...DEFAULT_SETTINGS },
        themes: [],
        searchQuery: '',
        blobUrl: null,
        assetBlobUrls: [],
        observer: null,
        chatMutationObserver: null,
        nativeStyleObserver: null,
        statusRafId: 0,
        sliderRecompileTimer: null,
        // 运行统计
        extractedAssetCount: 0,
        compiledKB: '0.0',
        rewrittenHasCount: 0,
        sleepingCount: 0,
        totalMesCount: 0,
        // 编辑与自定义状态
        editingThemeId: null,
        editorDraft: { name: '', category: '未分类', author: '', css: '' },
    };

    function getSTContext() {
        try {
            if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
                return window.SillyTavern.getContext();
            }
        } catch (e) {}
        return null;
    }

    function notify(msg, type = 'info') {
        if (window.toastr && typeof window.toastr[type] === 'function') {
            window.toastr[type](msg, '美化盒子');
        } else {
            console.log(`[ThemeBox][${type}] ${msg}`);
        }
    }

    function loadSettings() {
        try {
            let raw = localStorage.getItem(EXT_KEY);
            if (!raw) {
                for (const k of LEGACY_KEYS) {
                    raw = localStorage.getItem(k);
                    if (raw) break;
                }
            }
            if (raw) {
                const parsed = JSON.parse(raw);
                state.settings = { ...DEFAULT_SETTINGS, ...parsed };
                if (state.settings.activeTab === 'editor') state.settings.activeTab = 'customize';
            }
        } catch (e) {
            state.settings = { ...DEFAULT_SETTINGS };
        }
        if (!Array.isArray(state.settings.customCategories)) state.settings.customCategories = [];
        if (!state.settings.openFolders || typeof state.settings.openFolders !== 'object') state.settings.openFolders = {};
    }

    function saveSettings() {
        try { localStorage.setItem(EXT_KEY, JSON.stringify(state.settings)); } catch (e) {}
    }

    function calcSizeKB(str) {
        return (new Blob([str || '']).size / 1024).toFixed(1);
    }

    function getAllCategories() {
        const set = new Set([...DEFAULT_CATEGORIES, ...(state.settings.customCategories || [])]);
        state.themes.forEach((t) => { if (t.category && t.category.trim()) set.add(t.category.trim()); });
        return Array.from(set);
    }

    function guessCategoryFromName(name) {
        const s = (name || '').toLowerCase();
        if (/古风|竹影|水墨|青花|国风|汉服|仙侠|青瓷|茶棕/.test(s)) return '古风';
        if (/港风|复古|霓虹|胶片|王家卫|红绿|老电影/.test(s)) return '港风';
        if (/暗夜|暗黑|黑夜|深色|夜间|dark|night|noir/.test(s)) return '暗黑';
        if (/日系|樱花|手账|奶油|和风|治愈|粉/.test(s)) return '日系';
        if (/极简|ins|白灰|杂志|纸质|素雅|folio|minimal/.test(s)) return '极简';
        if (/现代|都市|赛博|青蓝|绯雾|简约/.test(s)) return '现代';
        return '未分类';
    }

    function guessAuthorFromJsonAndCss(json, css) {
        if (json && typeof json.author === 'string' && json.author.trim()) return json.author.trim();
        const m = (css || '').slice(0, 260).match(/@([^\s*\/,，。；;｜|]+)/);
        return m && m[1] ? m[1].trim() : '';
    }

    // =========================================================================
    // 1. IndexedDB 独立仓库
    // =========================================================================
    function openDB() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(DB_STORE)) {
                    db.createObjectStore(DB_STORE, { keyPath: 'id' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    async function dbGetAllThemes() {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, 'readonly');
            const req = tx.objectStore(DB_STORE).getAll();
            req.onsuccess = () => {
                const list = (req.result || []).map((item) => ({
                    ...item,
                    category: (item.category && item.category.trim()) || guessCategoryFromName(item.name),
                    author: (item.author && item.author.trim()) || '',
                    custom_css: item.custom_css || '',
                    varOverrides: (item.varOverrides && typeof item.varOverrides === 'object') ? item.varOverrides : {},
                    sizeKB: item.sizeKB || calcSizeKB(item.custom_css || ''),
                }));
                list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
                resolve(list);
            };
            req.onerror = () => reject(req.error);
        });
    }

    async function dbPutTheme(item) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, 'readwrite');
            tx.objectStore(DB_STORE).put(item);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    async function dbDeleteTheme(id) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, 'readwrite');
            tx.objectStore(DB_STORE).delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    // =========================================================================
    // 2. 重量美化与图文美化核心编译引擎
    // =========================================================================
    function revokeAssetBlobs() {
        state.assetBlobUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
        state.assetBlobUrls = [];
        state.extractedAssetCount = 0;
    }

    // 把 CSS 内嵌的 data:image/svg+xml 与 data:image/...;base64,... 提取为共享 Blob URL
    // 彻底瘦身重量美化样式表，让浏览器图片缓存复用同一份解码图像
    function externalizeInlineDataUris(css) {
        revokeAssetBlobs();
        const cache = new Map();
        const dataUriRegex = /url\(\s*(["']?)(data:image\/[^"')\s]+(?:\s+[^"')]*)?)\1\s*\)/gi;

        const out = css.replace(dataUriRegex, (fullMatch, quote, dataUri) => {
            if (dataUri.length < 180) return fullMatch; // 极短的保留原样
            if (cache.has(dataUri)) {
                return `url("${cache.get(dataUri)}")`;
            }
            try {
                const commaIdx = dataUri.indexOf(',');
                if (commaIdx === -1) return fullMatch;
                const header = dataUri.slice(5, commaIdx); // 去掉 "data:"
                const payload = dataUri.slice(commaIdx + 1);
                const isBase64 = /;base64/i.test(header);
                const mime = header.split(';')[0] || 'image/svg+xml';

                let blob;
                if (isBase64) {
                    const binStr = atob(payload.replace(/\s+/g, ''));
                    const bytes = new Uint8Array(binStr.length);
                    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
                    blob = new Blob([bytes], { type: mime });
                } else {
                    const decoded = decodeURIComponent(payload);
                    blob = new Blob([decoded], { type: `${mime};charset=utf-8` });
                }

                const blobUrl = URL.createObjectURL(blob);
                cache.set(dataUri, blobUrl);
                state.assetBlobUrls.push(blobUrl);
                return `url("${blobUrl}")`;
            } catch (e) {
                return fullMatch;
            }
        });

        state.extractedAssetCount = cache.size;
        return out;
    }

    // 无损压缩 CSS（去掉注释与多余换行空白，保留字符串内容）
    function minifyCSSLight(css) {
        return css
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\s*\n\s*/g, '\n')
            .replace(/\n{2,}/g, '\n')
            .trim();
    }

    // 直接精确计算毛玻璃像素值（彻底抛弃手机端易失效的 blur(calc(...))）
    function processBlurInCSS(css, blurPct) {
        const scale = Math.max(0, Math.min(1, blurPct / 100));

        // 0% 极速无模糊：直接把样式表里的 backdrop-filter 全部清零为 none
        if (scale === 0) {
            return css.replace(
                /((?:-webkit-)?backdrop-filter\s*:\s*)[^;{}]+/gi,
                '$1none !important'
            );
        }

        // 1%~99%：先缩放常见模糊变量（如 --ca-blur: 14px），再缩放直接写的 blur(18px)
        let out = css;
        if (scale < 1) {
            out = out.replace(
                /(--[a-zA-Z0-9_\u4e00-\u9fa5-]*blur[a-zA-Z0-9_\u4e00-\u9fa5-]*\s*:\s*)(\d+(?:\.\d+)?)(px)/gi,
                (m, prefix, num, unit) => {
                    const scaled = Math.max(0.5, Number(num) * scale).toFixed(1).replace(/\.0$/, '');
                    return `${prefix}${scaled}${unit}`;
                }
            );
        }

        out = out.replace(
            /((?:-webkit-)?backdrop-filter\s*:\s*)([^;{}]+)/gi,
            (fullMatch, prefix, valuePart) => {
                let val = valuePart;
                if (state.settings.enableLightEffects || state.settings.enableMobileOpt) {
                    val = val.replace(/\s+saturate\([^)]*\)/gi, '');
                }
                if (scale < 1) {
                    val = val.replace(/blur\(\s*(\d+(?:\.\d+)?)(px)\s*\)/gi, (bm, num, unit) => {
                        const scaled = Math.max(0.5, Number(num) * scale).toFixed(1).replace(/\.0$/, '');
                        return `blur(${scaled}${unit})`;
                    });
                }
                return prefix + val;
            }
        );

        return out;
    }

    // 调整气泡底色透明度补偿（如 --ca-glass-alpha: 0.46 -> 0.61，关模糊后字迹更清晰）
    function applyGlassAlphaBoostInCSS(css) {
        const boost = Number(state.settings.glassAlphaBoost) || 0;
        if (boost <= 0) return css;
        const delta = boost / 100;
        return css.replace(
            /(--[a-zA-Z0-9_\u4e00-\u9fa5-]*(?:glass|bubble|card)[a-zA-Z0-9_\u4e00-\u9fa5-]*alpha\s*:\s*)(0?\.\d+|1(?:\.0+)?)/gi,
            (m, prefix, num) => {
                const next = Math.min(0.94, parseFloat(num) + delta).toFixed(2);
                return `${prefix}${next}`;
            }
        );
    }

    function compileCSS(theme) {
        let css = (theme && theme.custom_css) || '';
        let rewriteCount = 0;

        if (state.settings.enableMobileOpt) {
            const genPatterns = [
                /body:has\(\s*#send_but\[style\*=["']display:\s*none["']\]\s*\)/gi,
                /body:has\(\s*#mes_stop\[style\*=["'](?:block|flex|inline)["']\]\s*\)/gi,
            ];
            genPatterns.forEach((re) => {
                css = css.replace(re, () => { rewriteCount++; return 'body.sttb-generating'; });
            });
            css = css.replace(/body:has\(\s*\.drawer-icon\.openIcon\s*\)/gi, () => {
                rewriteCount++;
                return 'body.sttb-drawer-open';
            });
            css = css.replace(/content-visibility\s*:\s*visible\s*!important\s*;?/gi, '');
        }
        state.rewrittenHasCount = rewriteCount;

        // 1) 精确编译毛玻璃强度
        css = processBlurInCSS(css, Number(state.settings.blurScalePercent) || 0);

        // 2) 当毛玻璃低于 40% 且用户开启底色清晰度补偿时，温和提升毛玻璃底色浓度
        if ((Number(state.settings.blurScalePercent) || 0) <= 40) {
            css = applyGlassAlphaBoostInCSS(css);
        }

        // 3) 图文美化核心加速：提取内联 SVG / Base64 图片为 Blob URL + 无损瘦身
        if (state.settings.enableAssetExternalize) {
            css = externalizeInlineDataUris(css);
            css = minifyCSSLight(css);
        } else {
            revokeAssetBlobs();
        }

        // 4) 追加用户的可视化自定义变量覆盖
        if (theme && theme.varOverrides && Object.keys(theme.varOverrides).length) {
            const overrideLines = Object.entries(theme.varOverrides)
                .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
                .map(([k, v]) => `    ${k}: ${v} !important;`);
            if (overrideLines.length) {
                css += `\n:root {\n${overrideLines.join('\n')}\n}\n`;
            }
        }

        state.compiledKB = calcSizeKB(css);
        return css;
    }

    // 永远插在 <head> 最末尾的终极覆盖层（确保 0% 毛玻璃绝对生效、无任何朦胧残留）
    function updateFinalOverrideStyle() {
        let styleEl = document.getElementById(OVERRIDE_STYLE_ID);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = OVERRIDE_STYLE_ID;
        }
        // 每次都移到 <head> 最底部，保证层叠顺序绝对压过主题 CSS
        document.head.appendChild(styleEl);

        const rules = [];
        const blurPct = Number(state.settings.blurScalePercent) || 0;

        if (blurPct === 0) {
            rules.push(`
                :root, html, body {
                    --blurStrength: 0 !important;
                    --SmartThemeBlurStrength: 0 !important;
                }
                *, *::before, *::after {
                    backdrop-filter: none !important;
                    -webkit-backdrop-filter: none !important;
                }
            `);
        }

        if (state.settings.enableLightEffects) {
            rules.push(`
                #chat {
                    mask: none !important;
                    -webkit-mask: none !important;
                }
                #chat .mes,
                #chat .mes .mes_block,
                .drawer-content,
                #top-bar,
                #nonQRFormItems {
                    will-change: auto !important;
                }
            `);
        }

        styleEl.textContent = rules.join('\n');
    }

    function injectThemeCSS(theme) {
        removeInjectedCSS();
        if (!theme || !theme.custom_css || !theme.custom_css.trim()) {
            updateFinalOverrideStyle();
            return;
        }

        const compiled = compileCSS(theme);
        const blob = new Blob([compiled], { type: 'text/css;charset=utf-8' });
        state.blobUrl = URL.createObjectURL(blob);

        const link = document.createElement('link');
        link.id = STYLE_LINK_ID;
        link.rel = 'stylesheet';
        link.href = state.blobUrl;
        document.head.appendChild(link);

        // 确保终极覆盖层在主题 link 之后
        updateFinalOverrideStyle();
    }

    function removeInjectedCSS() {
        const old = document.getElementById(STYLE_LINK_ID);
        if (old) old.remove();
        if (state.blobUrl) {
            URL.revokeObjectURL(state.blobUrl);
            state.blobUrl = null;
        }
        revokeAssetBlobs();
        const ov = document.getElementById(OVERRIDE_STYLE_ID);
        if (ov) ov.remove();
    }

    // =========================================================================
    // 3. 原生样式隔离 & 全界面配色同步
    // =========================================================================
    function setNativeStyleSuspended(suspended) {
        const nativeStyle = document.getElementById('custom-style');
        if (nativeStyle) {
            nativeStyle.disabled = Boolean(suspended);
            if (nativeStyle.sheet) nativeStyle.sheet.disabled = Boolean(suspended);
        }
    }

    function watchNativeStyleTag() {
        if (state.nativeStyleObserver) state.nativeStyleObserver.disconnect();
        state.nativeStyleObserver = new MutationObserver(() => {
            if (state.settings.activeThemeId) setNativeStyleSuspended(true);
        });
        state.nativeStyleObserver.observe(document.head, { childList: true, subtree: true });
    }

    function collectThemeCssVars(meta) {
        const vars = {};
        if (!meta || typeof meta !== 'object') return vars;
        for (const [jsonKey, cssVar] of Object.entries(COLOR_VAR_MAP)) {
            if (meta[jsonKey]) vars[cssVar] = String(meta[jsonKey]);
        }
        const scale = Math.max(0, Math.min(1, (Number(state.settings.blurScalePercent) || 0) / 100));
        if (typeof meta.blur_strength === 'number') {
            const b = Number((meta.blur_strength * scale).toFixed(1));
            vars['--blurStrength'] = String(b);
            vars['--SmartThemeBlurStrength'] = String(b);
        }
        if (typeof meta.shadow_width === 'number') {
            vars['--shadowWidth'] = String(meta.shadow_width);
            vars['--SmartThemeShadowWidth'] = String(meta.shadow_width);
        }
        if (typeof meta.font_scale === 'number') {
            vars['--mainFontSize'] = `calc(15px * ${meta.font_scale})`;
            vars['--fontScale'] = String(meta.font_scale);
        }
        if (typeof meta.chat_width === 'number') {
            vars['--sheldWidth'] = `${meta.chat_width}vw`;
        }
        return vars;
    }

    function applyThemeParamsToST(meta) {
        if (!state.settings.syncThemeParams || !meta) return;

        const vars = collectThemeCssVars(meta);
        const root = document.documentElement;

        if (!state.settings.nativeInlineVars) {
            const inlineSnap = {};
            Object.keys(vars).forEach((k) => { inlineSnap[k] = root.style.getPropertyValue(k); });
            state.settings.nativeInlineVars = inlineSnap;
            saveSettings();
        }

        const importantRules = [];
        for (const [k, v] of Object.entries(vars)) {
            root.style.setProperty(k, v, 'important');
            importantRules.push(`    ${k}: ${v} !important;`);
        }

        let varsStyle = document.getElementById(VARS_STYLE_ID);
        if (!varsStyle) {
            varsStyle = document.createElement('style');
            varsStyle.id = VARS_STYLE_ID;
            document.head.appendChild(varsStyle);
        }
        varsStyle.textContent = importantRules.length
            ? `:root, html, body {\n${importantRules.join('\n')}\n}`
            : '';

        if (typeof meta.fast_ui_mode === 'boolean') document.body.classList.toggle('no-blur', meta.fast_ui_mode);
        if (typeof meta.noShadows === 'boolean') document.body.classList.toggle('no-shadows', meta.noShadows);
        if (typeof meta.chat_display === 'number') {
            document.body.classList.remove('bubblechat', 'documentstyle');
            if (meta.chat_display === 1) document.body.classList.add('bubblechat');
            if (meta.chat_display === 2) document.body.classList.add('documentstyle');
        }
        if (typeof meta.avatar_style === 'number') {
            document.body.classList.remove('big-avatars', 'square-avatars', 'round-avatars');
            if (meta.avatar_style === 1) document.body.classList.add('big-avatars');
            if (meta.avatar_style === 2) document.body.classList.add('square-avatars');
        }
        if (typeof meta.compact_input_area === 'boolean') document.body.classList.toggle('compact_input_area', meta.compact_input_area);
        if (typeof meta.hideChatAvatars_enabled === 'boolean') document.body.classList.toggle('hideChatAvatars', meta.hideChatAvatars_enabled);
        if (typeof meta.reduced_motion === 'boolean') document.body.classList.toggle('reduced-motion', meta.reduced_motion);

        const ctx = getSTContext();
        if (!ctx || !ctx.powerUserSettings) return;
        const pus = ctx.powerUserSettings;

        if (!state.settings.nativeSnapshot) {
            const snap = {};
            SYNC_SETTINGS_KEYS.forEach((k) => { if (k in pus) snap[k] = pus[k]; });
            state.settings.nativeSnapshot = snap;
            saveSettings();
        }
        SYNC_SETTINGS_KEYS.forEach((k) => { if (meta[k] !== undefined) pus[k] = meta[k]; });
    }

    function clearThemeVarsAndRestoreSnapshot() {
        const varsStyle = document.getElementById(VARS_STYLE_ID);
        if (varsStyle) varsStyle.remove();

        const root = document.documentElement;
        if (state.settings.nativeInlineVars) {
            for (const [k, v] of Object.entries(state.settings.nativeInlineVars)) {
                if (v) root.style.setProperty(k, v);
                else root.style.removeProperty(k);
            }
            state.settings.nativeInlineVars = null;
        }

        const ctx = getSTContext();
        if (ctx && ctx.powerUserSettings && state.settings.nativeSnapshot) {
            const snap = state.settings.nativeSnapshot;
            Object.keys(snap).forEach((k) => { ctx.powerUserSettings[k] = snap[k]; });
            if (typeof snap.fast_ui_mode === 'boolean') document.body.classList.toggle('no-blur', snap.fast_ui_mode);
            state.settings.nativeSnapshot = null;
        }
        saveSettings();
    }

    // =========================================================================
    // 4. 高楼层离屏真休眠 & 图文异步解码
    // =========================================================================
    function optimizeImagesInNode(node) {
        if (!state.settings.enableMobileOpt || !node || !node.querySelectorAll) return;
        node.querySelectorAll('img').forEach((img) => {
            if (!img.hasAttribute('decoding')) img.decoding = 'async';
            if (!img.hasAttribute('loading')) img.loading = 'lazy';
        });
    }

    function syncGeneratingState() {
        const sendBut = document.getElementById('send_but');
        const mesStop = document.getElementById('mes_stop');
        const sendHidden = sendBut && (sendBut.style.display === 'none' || getComputedStyle(sendBut).display === 'none');
        const stopVisible = mesStop && (mesStop.style.display && mesStop.style.display !== 'none');
        document.body.classList.toggle('sttb-generating', Boolean(sendHidden || stopVisible));
    }

    function syncDrawerState() {
        const hasOpen = Boolean(document.querySelector('#top-settings-holder .drawer-icon.openIcon'));
        document.body.classList.toggle('sttb-drawer-open', hasOpen);
        if (hasOpen) scheduleStatusUpdate();
    }

    function setupStateWatchers() {
        const sendBut = document.getElementById('send_but');
        const mesStop = document.getElementById('mes_stop');
        const topHolder = document.getElementById('top-settings-holder');

        const attrObs = new MutationObserver(syncGeneratingState);
        if (sendBut) attrObs.observe(sendBut, { attributes: true, attributeFilter: ['style', 'class'] });
        if (mesStop) attrObs.observe(mesStop, { attributes: true, attributeFilter: ['style', 'class'] });

        if (topHolder) {
            const drawerObs = new MutationObserver(syncDrawerState);
            drawerObs.observe(topHolder, { subtree: true, attributes: true, attributeFilter: ['class'] });
        }

        const ctx = getSTContext();
        if (ctx && ctx.eventSource && ctx.event_types) {
            const { eventSource, event_types } = ctx;
            if (event_types.GENERATION_STARTED) eventSource.on(event_types.GENERATION_STARTED, () => document.body.classList.add('sttb-generating'));
            if (event_types.GENERATION_ENDED) eventSource.on(event_types.GENERATION_ENDED, () => document.body.classList.remove('sttb-generating'));
            if (event_types.CHAT_CHANGED) {
                eventSource.on(event_types.CHAT_CHANGED, () => {
                    setTimeout(() => { refreshChatOptimization(); scheduleStatusUpdate(); }, 200);
                });
            }
        }
        syncGeneratingState();
        syncDrawerState();
    }

    function wakeMes(el) {
        if (!el.classList.contains('sttb-offscreen')) return;
        el.classList.remove('sttb-offscreen');
        el.style.height = '';
        el.style.minHeight = '';
    }

    function sleepMes(el) {
        if (el.classList.contains('sttb-offscreen')) return;
        if (el.classList.contains('last_mes')) return;
        if (el.querySelector('.edit_textarea')) return;
        const rect = el.getBoundingClientRect();
        if (rect.height > 40) {
            el.style.height = `${Math.round(rect.height)}px`;
            el.style.minHeight = `${Math.round(rect.height)}px`;
            el.classList.add('sttb-offscreen');
        }
    }

    function isPanelVisible() {
        const panel = document.getElementById('sttb_settings_panel');
        return Boolean(panel && panel.offsetParent !== null);
    }

    function scheduleStatusUpdate() {
        if (state.statusRafId) return;
        state.statusRafId = window.requestAnimationFrame(() => {
            state.statusRafId = 0;
            if (!isPanelVisible()) return;
            const chat = document.getElementById('chat');
            if (chat) {
                state.totalMesCount = chat.querySelectorAll('.mes').length;
                state.sleepingCount = chat.querySelectorAll('.mes.sttb-offscreen').length;
            }
            updatePanelStatus();
        });
    }

    function teardownOffscreenObserver() {
        if (state.observer) { state.observer.disconnect(); state.observer = null; }
        document.querySelectorAll('#chat .mes.sttb-offscreen').forEach(wakeMes);
        state.sleepingCount = 0;
    }

    function setupOffscreenObserver() {
        teardownOffscreenObserver();
        if (!state.settings.enableOffscreenSleep) { scheduleStatusUpdate(); return; }
        const chat = document.getElementById('chat');
        if (!chat) return;

        state.observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) wakeMes(entry.target);
                    else sleepMes(entry.target);
                }
                scheduleStatusUpdate();
            },
            { root: null, rootMargin: '600px 0px 600px 0px', threshold: 0 }
        );
        chat.querySelectorAll('.mes').forEach((mes) => {
            state.observer.observe(mes);
            optimizeImagesInNode(mes);
        });
        scheduleStatusUpdate();
    }

    function refreshChatOptimization() {
        const chat = document.getElementById('chat');
        if (!chat) return;
        setupOffscreenObserver();

        if (state.chatMutationObserver) state.chatMutationObserver.disconnect();
        state.chatMutationObserver = new MutationObserver((mutations) => {
            let added = false;
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === 1 && node.classList.contains('mes')) {
                        if (state.observer) state.observer.observe(node);
                        optimizeImagesInNode(node);
                        added = true;
                    }
                }
            }
            if (added) scheduleStatusUpdate();
        });
        state.chatMutationObserver.observe(chat, { childList: true });
    }

    // =========================================================================
    // 5. 自动解析作者 :root 自定义变量（可视化换图 / 改字 / 调色）
    // =========================================================================
    function extractCustomizableVars(css) {
        const results = [];
        const seen = new Set();
        const rootBlocks = (css || '').match(/:root\s*\{[^}]*\}/g) || [];

        for (const block of rootBlocks) {
            const inner = block.replace(/^:root\s*\{/, '').replace(/\}$/, '');
            const regex = /(--[a-zA-Z0-9_\u4e00-\u9fa5-]+)\s*:\s*([^;]+);/g;
            let m;
            while ((m = regex.exec(inner)) !== null) {
                const name = m[1].trim();
                const val = m[2].trim();
                if (seen.has(name)) continue;

                // 跳过内联 SVG、复杂渐变、calc 公式与纯阴影复合变量，保持界面清爽
                if (/data:image\/svg|linear-gradient|radial-gradient|inset\s+\d|calc\(/i.test(val)) continue;
                if (val.length > 260) continue;

                let type = null;
                let cleanVal = val;
                if (/^url\(/i.test(val)) {
                    const um = val.match(/^url\(\s*["']?([^"')]+)["']?\s*\)$/i);
                    if (um && um[1] && !um[1].startsWith('data:')) {
                        type = 'image';
                        cleanVal = um[1];
                    }
                } else if (/^["'].*["']$/.test(val)) {
                    type = 'text';
                    cleanVal = val.slice(1, -1);
                } else if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(val) || /^rgba?\(/i.test(val)) {
                    type = 'color';
                    cleanVal = val;
                } else if (/^\d+(?:\.\d+)?(?:px|%|vw|vh|dvh|em|rem)$/.test(val)) {
                    type = 'size';
                    cleanVal = val;
                }

                if (type) {
                    seen.add(name);
                    results.push({ name, type, defaultVal: val, cleanDefault: cleanVal });
                }
            }
        }
        return results;
    }

    function cssColorToHex(str) {
        const s = (str || '').trim();
        if (/^#[0-9a-f]{6}$/i.test(s)) return s;
        if (/^#[0-9a-f]{3}$/i.test(s)) {
            return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
        }
        const m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (m) {
            const hex = (n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
            return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
        }
        return '#888888';
    }

    function renderVisualCustomizer() {
        const wrap = document.getElementById('sttb_visual_vars_wrap');
        if (!wrap) return;

        const theme = state.themes.find((t) => t.id === state.editingThemeId);
        if (!theme) {
            wrap.innerHTML = `<div class="sttb-hint">请先在上方选择一套美化，即可自动识别里面的背景图、文案与配色变量。</div>`;
            return;
        }

        const vars = extractCustomizableVars(theme.custom_css);
        if (!vars.length) {
            wrap.innerHTML = `<div class="sttb-hint">这套美化没有使用标准 :root 自定义变量，你可以切换到右侧「CSS 代码编辑」直接修改源码。</div>`;
            return;
        }

        const groups = [
            { key: 'image', title: '背景与卡片图片替换' },
            { key: 'text', title: '界面文案自定义' },
            { key: 'color', title: '主题配色微调' },
            { key: 'size', title: '尺寸与间距' },
        ];

        wrap.innerHTML = '';
        const overrides = theme.varOverrides || {};

        groups.forEach((g) => {
            const items = vars.filter((v) => v.type === g.key);
            if (!items.length) return;

            const titleEl = document.createElement('div');
            titleEl.className = 'sttb-var-group-title';
            titleEl.textContent = `${g.title}（${items.length} 项）`;
            wrap.appendChild(titleEl);

            const listEl = document.createElement('div');
            listEl.className = 'sttb-var-list';

            items.forEach((v) => {
                const rawOverride = overrides[v.name];
                const displayName = v.name.replace(/^--/, '');
                let currentDisplayVal = v.cleanDefault;
                if (rawOverride !== undefined) {
                    if (v.type === 'image') {
                        const um = rawOverride.match(/^url\(\s*["']?([^"')]+)["']?\s*\)$/i);
                        currentDisplayVal = um ? um[1] : rawOverride;
                    } else if (v.type === 'text') {
                        currentDisplayVal = /^["'].*["']$/.test(rawOverride) ? rawOverride.slice(1, -1) : rawOverride;
                    } else {
                        currentDisplayVal = rawOverride;
                    }
                }

                const row = document.createElement('div');
                row.className = 'sttb-var-row';
                row.innerHTML = `
                    <div class="sttb-var-label">
                        <span>${displayName}</span>
                        ${rawOverride !== undefined ? '<span style="font-size:10px;opacity:0.75;">已自定义</span>' : ''}
                    </div>
                    <div class="sttb-var-input-row">
                        ${v.type === 'image' ? `<img class="sttb-var-thumb" src="${currentDisplayVal}" alt="" onerror="this.style.opacity=0.25" />` : ''}
                        ${v.type === 'color' ? `<input type="color" value="${cssColorToHex(currentDisplayVal)}" />` : ''}
                        <input type="text" class="text_pole" value="${currentDisplayVal.replace(/"/g, '&quot;')}" />
                        <button class="menu_button sttb-mini-btn icon-only" data-reset="1" title="恢复默认">↺</button>
                    </div>
                `;

                const textInput = row.querySelector('input[type="text"]');
                const colorInput = row.querySelector('input[type="color"]');
                const thumbImg = row.querySelector('.sttb-var-thumb');

                const commitVar = async (newText) => {
                    const trimmed = (newText || '').trim();
                    const nextOverrides = { ...(theme.varOverrides || {}) };
                    if (!trimmed) {
                        delete nextOverrides[v.name];
                    } else if (v.type === 'image') {
                        nextOverrides[v.name] = `url('${trimmed}')`;
                        if (thumbImg) { thumbImg.style.opacity = 1; thumbImg.src = trimmed; }
                    } else if (v.type === 'text') {
                        nextOverrides[v.name] = `"${trimmed.replace(/"/g, '\\"')}"`;
                    } else {
                        nextOverrides[v.name] = trimmed;
                    }
                    theme.varOverrides = nextOverrides;
                    await dbPutTheme(theme);
                    if (state.settings.activeThemeId === theme.id) {
                        injectThemeCSS(theme);
                    }
                };

                textInput.addEventListener('change', () => commitVar(textInput.value));

                if (colorInput) {
                    colorInput.addEventListener('input', () => {
                        textInput.value = colorInput.value;
                    });
                    colorInput.addEventListener('change', () => commitVar(colorInput.value));
                }

                row.querySelector('[data-reset="1"]').addEventListener('click', async () => {
                    const nextOverrides = { ...(theme.varOverrides || {}) };
                    delete nextOverrides[v.name];
                    theme.varOverrides = nextOverrides;
                    await dbPutTheme(theme);
                    if (state.settings.activeThemeId === theme.id) {
                        injectThemeCSS(theme);
                    }
                    renderVisualCustomizer();
                    notify(`已恢复「${displayName}」为原作者默认值。`, 'info');
                });

                listEl.appendChild(row);
            });

            wrap.appendChild(listEl);
        });
    }

    // =========================================================================
    // 6. 主题应用、导入、新建、分类修改与导出
    // =========================================================================
    async function applyActiveTheme() {
        document.body.classList.toggle('sttb-mobile-opt', Boolean(state.settings.enableMobileOpt));

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (theme) {
            setNativeStyleSuspended(true);
            applyThemeParamsToST(theme.meta);
            injectThemeCSS(theme);

            setTimeout(() => {
                setNativeStyleSuspended(true);
                applyThemeParamsToST(theme.meta);
                updateFinalOverrideStyle();
                refreshChatOptimization();
                updatePanelStatus();
            }, 150);
        } else {
            removeInjectedCSS();
            clearThemeVarsAndRestoreSnapshot();
            setNativeStyleSuspended(false);
            refreshChatOptimization();
            updatePanelStatus();
        }
    }

    function scheduleRecompileActiveTheme() {
        clearTimeout(state.sliderRecompileTimer);
        state.sliderRecompileTimer = setTimeout(() => {
            const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
            if (theme) {
                applyThemeParamsToST(theme.meta);
                injectThemeCSS(theme);
            } else {
                updateFinalOverrideStyle();
            }
            updatePanelStatus();
        }, 90);
    }

    async function importThemeJSONFiles(fileList) {
        const files = Array.from(fileList || []);
        if (!files.length) return;

        let successCount = 0;
        let lastImported = null;
        const targetCat = state.settings.importTargetCategory || '__auto__';

        for (const file of files) {
            try {
                const text = await file.text();
                let css = '';
                let json = null;
                let name = file.name.replace(/\.(json|css)$/i, '') || '未命名美化';

                if (/\.css$/i.test(file.name)) {
                    css = text;
                } else {
                    json = JSON.parse(text);
                    css = typeof json.custom_css === 'string' ? json.custom_css : '';
                    if (json.name) name = json.name;
                }

                if (!css.trim()) {
                    notify(`《${file.name}》里没有找到 CSS 美化代码，已跳过。`, 'warning');
                    continue;
                }

                const meta = {};
                if (json) {
                    SYNC_SETTINGS_KEYS.forEach((k) => { if (json[k] !== undefined) meta[k] = json[k]; });
                }

                const category =
                    targetCat !== '__auto__'
                        ? targetCat
                        : (json && typeof json.category === 'string' && json.category.trim()) || guessCategoryFromName(name);
                const author = guessAuthorFromJsonAndCss(json, css);

                const item = {
                    id: `box_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    name,
                    category,
                    author,
                    custom_css: css,
                    varOverrides: {},
                    meta,
                    rawJson: json,
                    sizeKB: calcSizeKB(css),
                    updatedAt: Date.now(),
                };

                await dbPutTheme(item);
                lastImported = item;
                successCount++;
            } catch (e) {
                notify(`导入《${file.name}》失败：${e.message}`, 'error');
            }
        }

        if (successCount > 0 && lastImported) {
            state.themes = await dbGetAllThemes();
            state.settings.activeThemeId = lastImported.id;
            const folderKey = state.settings.groupBy === 'author'
                ? `author:${lastImported.author || '未署名作者'}`
                : `cat:${lastImported.category || '未分类'}`;
            state.settings.openFolders[folderKey] = true;
            saveSettings();

            await applyActiveTheme();
            refreshCategorySelects();
            renderLibraryFolders();
            syncEditorSelector(lastImported.id);
            notify(`成功导入 ${successCount} 套美化（已归类至「${lastImported.category}」）！`, 'success');
        }
    }

    function exportThemeJSON(theme) {
        let finalCss = theme.custom_css || '';
        if (theme.varOverrides && Object.keys(theme.varOverrides).length) {
            const lines = Object.entries(theme.varOverrides).map(([k, v]) => `    ${k}: ${v} !important;`);
            if (lines.length) {
                finalCss += `\n\n/* --- 美化盒子自定义覆盖 --- */\n:root {\n${lines.join('\n')}\n}\n`;
            }
        }
        const payload = {
            ...(theme.rawJson || {}),
            ...(theme.meta || {}),
            name: theme.name,
            category: theme.category || '未分类',
            author: theme.author || '',
            custom_css: finalCss,
        };
        delete payload.custom_html;
        delete payload.custom_js;

        const blob = new Blob([JSON.stringify(payload, null, 4)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${theme.name}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function promptQuickClassify(theme) {
        const cats = getAllCategories();
        const newCat = window.prompt(
            `设置《${theme.name}》的风格分类：\n（现有分类：${cats.join(' / ')}，也可直接输入新分类名）`,
            theme.category || '未分类'
        );
        if (newCat === null) return;

        const newAuthor = window.prompt(
            `设置《${theme.name}》的作者名（留空则归入「未署名作者」）：`,
            theme.author || ''
        );
        if (newAuthor === null) return;

        const cleanCat = newCat.trim() || '未分类';
        const cleanAuthor = newAuthor.trim();

        if (!DEFAULT_CATEGORIES.includes(cleanCat) && !state.settings.customCategories.includes(cleanCat)) {
            state.settings.customCategories.push(cleanCat);
            saveSettings();
        }

        const updated = { ...theme, category: cleanCat, author: cleanAuthor, updatedAt: Date.now() };
        await dbPutTheme(updated);
        state.themes = await dbGetAllThemes();
        refreshCategorySelects();
        renderLibraryFolders();
        if (state.editingThemeId === theme.id) loadThemeIntoEditor(theme.id);
        notify(`已更新分类为「${cleanCat}」${cleanAuthor ? ` · 作者：${cleanAuthor}` : ''}`, 'success');
    }

    function promptCreateCategory() {
        const name = window.prompt('请输入新建的分类名称（例如：民国、赛博、图文、收藏夹）：');
        if (!name || !name.trim()) return;
        const clean = name.trim();
        if (!getAllCategories().includes(clean)) {
            state.settings.customCategories.push(clean);
            state.settings.importTargetCategory = clean;
            saveSettings();
            refreshCategorySelects();
            notify(`已新建分类「${clean}」，导入美化时可直接选它！`, 'success');
        } else {
            notify(`分类「${clean}」已经存在啦。`, 'info');
        }
    }

    // =========================================================================
    // 7. 编辑器与自定义区域逻辑
    // =========================================================================
    function refreshCategorySelects() {
        const cats = getAllCategories();
        const importSel = document.getElementById('sttb_import_cat_select');
        if (importSel) {
            importSel.innerHTML = `<option value="__auto__">智能识别（按文件名/默认分类）</option>`;
            cats.forEach((c) => {
                const opt = document.createElement('option');
                opt.value = c;
                opt.textContent = `归入：${c}`;
                importSel.appendChild(opt);
            });
            importSel.value = state.settings.importTargetCategory || '__auto__';
            if (!importSel.value) importSel.value = '__auto__';
        }

        const editorCatList = document.getElementById('sttb_cat_datalist');
        if (editorCatList) {
            editorCatList.innerHTML = '';
            cats.forEach((c) => {
                const opt = document.createElement('option');
                opt.value = c;
                editorCatList.appendChild(opt);
            });
        }
    }

    function syncEditorSelector(preferId) {
        const sel = document.getElementById('sttb_editor_select');
        if (!sel) return;

        const targetId = preferId || state.editingThemeId || state.settings.activeThemeId || (state.themes[0] && state.themes[0].id) || '';
        sel.innerHTML = '';

        if (!state.themes.length) {
            sel.innerHTML = `<option value="">（暂无美化，请先导入）</option>`;
            state.editingThemeId = null;
            state.editorDraft = { name: '', category: '未分类', author: '', css: '' };
            renderEditorFields();
            renderVisualCustomizer();
            return;
        }

        state.themes.forEach((t) => {
            const opt = document.createElement('option');
            opt.value = t.id;
            opt.textContent = `[${t.category || '未分类'}] ${t.name}`;
            sel.appendChild(opt);
        });

        const matched = state.themes.find((t) => t.id === targetId) || state.themes[0];
        sel.value = matched.id;
        loadThemeIntoEditor(matched.id);
    }

    function loadThemeIntoEditor(themeId) {
        const theme = state.themes.find((t) => t.id === themeId);
        if (!theme) return;
        state.editingThemeId = theme.id;
        state.editorDraft = {
            name: theme.name || '',
            category: theme.category || '未分类',
            author: theme.author || '',
            css: theme.custom_css || '',
        };
        renderEditorFields();
        renderVisualCustomizer();
    }

    function renderEditorFields() {
        const nameInput = document.getElementById('sttb_editor_name');
        const catInput = document.getElementById('sttb_editor_cat');
        const authorInput = document.getElementById('sttb_editor_author');
        const codeArea = document.getElementById('sttb_editor_textarea');
        if (!nameInput || !codeArea) return;

        nameInput.value = state.editorDraft.name;
        if (catInput) catInput.value = state.editorDraft.category || '未分类';
        if (authorInput) authorInput.value = state.editorDraft.author || '';
        codeArea.value = state.editorDraft.css || '';
    }

    async function saveEditorAndApply() {
        if (!state.editingThemeId) {
            notify('请先导入一套美化后再编辑。', 'warning');
            return;
        }
        const theme = state.themes.find((t) => t.id === state.editingThemeId);
        if (!theme) return;

        const codeArea = document.getElementById('sttb_editor_textarea');
        const nameInput = document.getElementById('sttb_editor_name');
        const catInput = document.getElementById('sttb_editor_cat');
        const authorInput = document.getElementById('sttb_editor_author');

        if (codeArea) state.editorDraft.css = codeArea.value;
        const cleanName = (nameInput && nameInput.value.trim()) || theme.name;
        const cleanCat = (catInput && catInput.value.trim()) || '未分类';
        const cleanAuthor = (authorInput && authorInput.value.trim()) || '';

        if (!DEFAULT_CATEGORIES.includes(cleanCat) && !state.settings.customCategories.includes(cleanCat)) {
            state.settings.customCategories.push(cleanCat);
        }

        const updated = {
            ...theme,
            name: cleanName,
            category: cleanCat,
            author: cleanAuthor,
            custom_css: state.editorDraft.css,
            sizeKB: calcSizeKB(state.editorDraft.css),
            updatedAt: Date.now(),
        };

        await dbPutTheme(updated);
        state.themes = await dbGetAllThemes();
        state.settings.activeThemeId = updated.id;
        saveSettings();

        await applyActiveTheme();
        refreshCategorySelects();
        renderLibraryFolders();
        syncEditorSelector(updated.id);
        notify(`已保存并应用《${updated.name}》！`, 'success');
    }

    // =========================================================================
    // 8. 渲染状态栏、分类库与三大分框 UI
    // =========================================================================
    function getBlurLabel(pct) {
        if (pct === 0) return '0%（彻底关模糊·极速满帧）';
        if (pct <= 35) return `${pct}%（轻雾流畅·推荐手机）`;
        if (pct <= 70) return `${pct}%（均衡毛玻璃）`;
        return `${pct}%（原版实景模糊）`;
    }

    function switchMainTab(tabName) {
        state.settings.activeTab = tabName;
        saveSettings();
        document.querySelectorAll('.sttb-nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
        document.querySelectorAll('.sttb-box').forEach((box) => box.classList.toggle('active', box.dataset.box === tabName));
        if (tabName === 'customize') syncEditorSelector(state.editingThemeId);
    }

    function switchCustomSubTab(sub) {
        state.settings.customSubTab = sub;
        saveSettings();
        document.querySelectorAll('.sttb-sub-tab').forEach((b) => b.classList.toggle('active', b.dataset.subTab === sub));
        document.querySelectorAll('.sttb-sub-pane').forEach((p) => p.classList.toggle('active', p.dataset.subPane === sub));
        if (sub === 'visual') renderVisualCustomizer();
    }

    function updatePanelStatus() {
        const statusEl = document.getElementById('sttb_status_text');
        const badgeEl = document.getElementById('sttb_status_badge');
        if (!statusEl || !badgeEl) return;

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (theme) {
            const blurPct = Number(state.settings.blurScalePercent) || 0;
            badgeEl.textContent = blurPct === 0 ? '极速无模糊' : `毛玻璃 ${blurPct}%`;
            const assetHint = state.extractedAssetCount > 0 ? ` ｜ 缓存图文 ${state.extractedAssetCount} 项` : '';
            statusEl.innerHTML =
                `当前美化：<strong>${theme.name}</strong>（原 ${theme.sizeKB} KB → 瘦身 ${state.compiledKB} KB）<br>` +
                `离屏休眠：<strong>${state.sleepingCount}</strong>/${state.totalMesCount} 层${assetHint}`;
        } else {
            badgeEl.textContent = '待机中';
            statusEl.innerHTML =
                `盒子未启用主题（当前使用酒馆默认外观）<br>` +
                `点击下方分类文件夹选择或导入美化`;
        }
    }

    function renderLibraryFolders() {
        const container = document.getElementById('sttb_folder_list');
        const countEl = document.getElementById('sttb_theme_count');
        if (!container) return;

        const q = (state.searchQuery || '').trim().toLowerCase();
        const filtered = state.themes.filter((t) => {
            if (!q) return true;
            return (
                (t.name || '').toLowerCase().includes(q) ||
                (t.category || '').toLowerCase().includes(q) ||
                (t.author || '').toLowerCase().includes(q)
            );
        });

        if (countEl) countEl.textContent = `共 ${state.themes.length} 套`;

        if (!filtered.length) {
            container.innerHTML = `<div class="sttb-hint">${q ? '没有搜到匹配的美化，换个关键词试试。' : '美化库还是空的。点上方「导入美化 JSON / CSS」开始吧。'}</div>`;
            return;
        }

        const groupBy = state.settings.groupBy || 'category';
        const groupsMap = new Map();
        filtered.forEach((t) => {
            const label = groupBy === 'author'
                ? (t.author && t.author.trim() ? t.author.trim() : '未署名作者')
                : (t.category && t.category.trim() ? t.category.trim() : '未分类');
            if (!groupsMap.has(label)) groupsMap.set(label, []);
            groupsMap.get(label).push(t);
        });

        const entries = Array.from(groupsMap.entries()).sort((a, b) => {
            const aLast = a[0] === '未分类' || a[0] === '未署名作者';
            const bLast = b[0] === '未分类' || b[0] === '未署名作者';
            if (aLast !== bLast) return aLast ? 1 : -1;
            const aHasActive = a[1].some((x) => x.id === state.settings.activeThemeId);
            const bHasActive = b[1].some((x) => x.id === state.settings.activeThemeId);
            if (aHasActive !== bHasActive) return aHasActive ? -1 : 1;
            return b[1].length - a[1].length;
        });

        container.innerHTML = '';
        const isList = state.settings.viewLayout === 'list';

        entries.forEach(([groupLabel, items]) => {
            const folderKey = `${groupBy === 'author' ? 'author' : 'cat'}:${groupLabel}`;
            const hasActive = items.some((x) => x.id === state.settings.activeThemeId);
            const isOpen = q ? true : Boolean(state.settings.openFolders[folderKey]);

            const folderEl = document.createElement('div');
            folderEl.className = `sttb-folder${isOpen ? ' open' : ''}`;
            folderEl.innerHTML = `
                <div class="sttb-folder-header">
                    <div class="sttb-folder-left">
                        <span class="sttb-folder-arrow">▶</span>
                        <span class="sttb-folder-name">${groupBy === 'author' ? '@' + groupLabel : groupLabel}</span>
                    </div>
                    <div class="sttb-folder-right">
                        ${hasActive ? '<span class="sttb-active-dot">生效中</span>' : ''}
                        <span class="sttb-folder-count">${items.length} 套</span>
                    </div>
                </div>
                <div class="sttb-folder-body">
                    <div class="sttb-grid${isList ? ' list-mode' : ''}"></div>
                </div>
            `;

            folderEl.querySelector('.sttb-folder-header').addEventListener('click', () => {
                const nowOpen = folderEl.classList.toggle('open');
                state.settings.openFolders[folderKey] = nowOpen;
                saveSettings();
            });

            const grid = folderEl.querySelector('.sttb-grid');
            items.forEach((t) => {
                const isActive = t.id === state.settings.activeThemeId;
                const card = document.createElement('div');
                card.className = `sttb-theme-card${isActive ? ' active' : ''}`;
                card.innerHTML = `
                    <div class="sttb-card-head">
                        <span class="sttb-theme-name" title="${t.name}">${t.name}</span>
                        <span class="sttb-theme-sub">${t.author ? '@' + t.author + ' · ' : ''}${t.sizeKB} KB</span>
                    </div>
                    <div class="sttb-card-actions">
                        <button class="menu_button sttb-mini-btn" data-act="toggle">${isActive ? '停用' : '启用'}</button>
                        <button class="menu_button sttb-mini-btn icon-only" data-act="more" title="更多操作">⋯</button>
                    </div>
                    <div class="sttb-card-more">
                        <button class="menu_button sttb-mini-btn" data-act="classify">改分类</button>
                        <button class="menu_button sttb-mini-btn" data-act="custom">自定义</button>
                        <button class="menu_button sttb-mini-btn" data-act="export">导出</button>
                        <button class="menu_button sttb-mini-btn" data-act="delete">删除</button>
                    </div>
                `;

                card.querySelector('[data-act="toggle"]').addEventListener('click', async () => {
                    state.settings.activeThemeId = isActive ? null : t.id;
                    saveSettings();
                    await applyActiveTheme();
                    renderLibraryFolders();
                });

                const moreBar = card.querySelector('.sttb-card-more');
                card.querySelector('[data-act="more"]').addEventListener('click', () => {
                    moreBar.classList.toggle('open');
                });

                card.querySelector('[data-act="classify"]').addEventListener('click', () => promptQuickClassify(t));
                card.querySelector('[data-act="custom"]').addEventListener('click', () => {
                    state.editingThemeId = t.id;
                    switchMainTab('customize');
                    syncEditorSelector(t.id);
                });
                card.querySelector('[data-act="export"]').addEventListener('click', () => exportThemeJSON(t));
                card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
                    if (!window.confirm(`确定删除美化《${t.name}》吗？`)) return;
                    await dbDeleteTheme(t.id);
                    state.themes = await dbGetAllThemes();
                    if (state.settings.activeThemeId === t.id) {
                        state.settings.activeThemeId = null;
                        saveSettings();
                        await applyActiveTheme();
                    }
                    if (state.editingThemeId === t.id) state.editingThemeId = null;
                    refreshCategorySelects();
                    renderLibraryFolders();
                    syncEditorSelector();
                    notify(`已删除《${t.name}》`, 'info');
                });

                grid.appendChild(card);
            });

            container.appendChild(folderEl);
        });
    }

    function mountSettingsUI() {
        const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (!container || document.getElementById('sttb_settings_panel')) return;

        const html = `
        <div id="sttb_settings_panel" class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>美化盒子 (Theme Box v4.0 极速版)</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="sttb-wrap">
                    <div class="sttb-status-card">
                        <div class="sttb-status-top">
                            <div id="sttb_status_text">初始化中…</div>
                            <span id="sttb_status_badge" class="sttb-badge">待机中</span>
                        </div>
                    </div>

                    <div class="sttb-nav-tabs">
                        <button class="menu_button sttb-nav-tab" data-tab="library">分类美化库</button>
                        <button class="menu_button sttb-nav-tab" data-tab="perf">流畅与毛玻璃</button>
                        <button class="menu_button sttb-nav-tab" data-tab="customize">自定义 / 改码</button>
                    </div>

                    <!-- 框框 1：分类美化库 -->
                    <div class="sttb-box" data-box="library">
                        <div class="sttb-box-title">
                            <span>重量美化 & 图文美化独立库</span>
                            <span id="sttb_theme_count" class="sttb-box-sub">共 0 套</span>
                        </div>

                        <div class="sttb-import-bar">
                            <label for="sttb_import_cat_select">导入归类：</label>
                            <select id="sttb_import_cat_select" class="text_pole"></select>
                            <button id="sttb_btn_add_cat" class="menu_button sttb-mini-btn icon-only" title="新建分类">+分类</button>
                        </div>

                        <div class="sttb-btn-row">
                            <button id="sttb_btn_import_json" class="menu_button">导入美化 JSON / CSS（多选）</button>
                            <input id="sttb_file_input" type="file" accept=".json,.css" multiple style="display:none;" />
                        </div>

                        <div class="sttb-toolbar">
                            <div class="sttb-search-row">
                                <input id="sttb_search_input" class="text_pole" type="text" placeholder="搜索美化名、风格分类或作者…" />
                            </div>
                            <div class="sttb-group-bar">
                                <div class="sttb-chip-group">
                                    <span class="sttb-chip" data-group="category">按风格分类</span>
                                    <span class="sttb-chip" data-group="author">按作者分类</span>
                                </div>
                                <div class="sttb-chip-group">
                                    <span class="sttb-chip" data-layout="grid">双列卡片</span>
                                    <span class="sttb-chip" data-layout="list">单列列表</span>
                                </div>
                            </div>
                        </div>

                        <div id="sttb_folder_list" class="sttb-folder-list"></div>
                    </div>

                    <!-- 框框 2：流畅与毛玻璃减重引擎 -->
                    <div class="sttb-box" data-box="perf">
                        <div class="sttb-box-title">
                            <span>重量美化 & 图文美化加速引擎</span>
                            <span class="sttb-box-sub">实时编译</span>
                        </div>

                        <div class="sttb-slider-box">
                            <div class="sttb-slider-header">
                                <span>毛玻璃强度（0% 彻底关闭 GPU 模糊）</span>
                                <span id="sttb_blur_val" class="sttb-slider-val"></span>
                            </div>
                            <input id="sttb_blur_slider" type="range" min="0" max="100" step="5" />
                            <div class="sttb-slider-marks">
                                <span>0% 彻底关模糊</span>
                                <span>35% 轻雾流畅</span>
                                <span>100% 原版模糊</span>
                            </div>
                        </div>

                        <div class="sttb-slider-box">
                            <div class="sttb-slider-header">
                                <span>关模糊时气泡底色清晰度补偿</span>
                                <span id="sttb_alpha_val" class="sttb-slider-val"></span>
                            </div>
                            <input id="sttb_alpha_slider" type="range" min="0" max="45" step="5" />
                            <div class="sttb-slider-marks">
                                <span>+0% 原透明度</span>
                                <span>+15% 推荐</span>
                                <span>+45% 偏实底</span>
                            </div>
                        </div>

                        <div class="sttb-toggle-list">
                            <label class="sttb-toggle-row">
                                <span>内联 SVG / Base64 图文资产提取缓存（大幅瘦身）</span>
                                <input id="sttb_chk_asset_ext" type="checkbox" />
                            </label>
                            <label class="sttb-toggle-row">
                                <span>高楼层离屏真休眠（释放屏幕外楼层显存）</span>
                                <input id="sttb_chk_sleep" type="checkbox" />
                            </label>
                            <label class="sttb-toggle-row">
                                <span>轻量化滚动遮罩与滤镜（防手机端滑动掉帧）</span>
                                <input id="sttb_chk_light_fx" type="checkbox" />
                            </label>
                            <label class="sttb-toggle-row">
                                <span>图文异步解码 + 自动转译高频 :has() 选择器</span>
                                <input id="sttb_chk_mobile_opt" type="checkbox" />
                            </label>
                            <label class="sttb-toggle-row">
                                <span>切换美化时自动同步全界面配色与开关</span>
                                <input id="sttb_chk_sync_params" type="checkbox" />
                            </label>
                        </div>

                        <div class="sttb-hint">
                            说明：拉到 0% 会直接抹除页面全部 backdrop-filter，不再残留朦胧与 GPU 负担；搭配上方「清晰度补偿」可让气泡在无模糊时依然清透好读。
                        </div>
                    </div>

                    <!-- 框框 3：可视化自定义 & CSS 代码修改 -->
                    <div class="sttb-box" data-box="customize">
                        <div class="sttb-box-title">
                            <span>美化自定义与代码修改</span>
                            <span class="sttb-box-sub">不碰酒馆原生框</span>
                        </div>

                        <div class="sttb-editor-grid">
                            <select id="sttb_editor_select" class="text_pole"></select>
                            <input id="sttb_editor_name" class="text_pole" type="text" placeholder="美化名称" />
                            <input id="sttb_editor_cat" class="text_pole" type="text" list="sttb_cat_datalist" placeholder="分类（如：古风/港风）" />
                            <input id="sttb_editor_author" class="text_pole" type="text" placeholder="作者（选填）" />
                        </div>
                        <datalist id="sttb_cat_datalist"></datalist>

                        <div class="sttb-sub-tabs">
                            <button class="menu_button sttb-sub-tab" data-sub-tab="visual">可视化换图 / 改字</button>
                            <button class="menu_button sttb-sub-tab" data-sub-tab="code">CSS 源码修改</button>
                        </div>

                        <!-- 子面板 A：可视化自定义 -->
                        <div class="sttb-sub-pane" data-sub-pane="visual">
                            <div id="sttb_visual_vars_wrap"></div>
                            <div class="sttb-btn-row">
                                <button id="sttb_btn_reset_all_vars" class="menu_button">全部恢复默认</button>
                                <button id="sttb_btn_export_visual" class="menu_button">导出改好的 JSON</button>
                            </div>
                        </div>

                        <!-- 子面板 B：CSS 源码编辑 -->
                        <div class="sttb-sub-pane" data-sub-pane="code">
                            <div class="sttb-btn-row">
                                <button id="sttb_btn_import_css_file" class="menu_button">导入 .css 文件</button>
                                <input id="sttb_css_file_input" type="file" accept=".css,.txt,.json" style="display:none;" />
                            </div>
                            <textarea id="sttb_editor_textarea" class="text_pole sttb-code-textarea" spellcheck="false" placeholder="在这里修改 CSS 代码…"></textarea>
                            <div class="sttb-btn-row">
                                <button id="sttb_btn_save_apply" class="menu_button">保存并应用</button>
                                <button id="sttb_btn_export_code" class="menu_button">导出 JSON</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
        `;

        container.insertAdjacentHTML('beforeend', html);

        // 主分区切换
        container.querySelectorAll('.sttb-nav-tab').forEach((btn) => {
            btn.addEventListener('click', () => switchMainTab(btn.dataset.tab));
        });

        // 自定义子页签切换
        container.querySelectorAll('.sttb-sub-tab').forEach((btn) => {
            btn.addEventListener('click', () => switchCustomSubTab(btn.dataset.subTab));
        });

        // 导入归类 & 新建分类
        const importCatSel = document.getElementById('sttb_import_cat_select');
        importCatSel.addEventListener('change', () => {
            state.settings.importTargetCategory = importCatSel.value;
            saveSettings();
        });
        document.getElementById('sttb_btn_add_cat').addEventListener('click', promptCreateCategory);

        // 导入 JSON/CSS
        const fileInput = document.getElementById('sttb_file_input');
        document.getElementById('sttb_btn_import_json').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files.length) importThemeJSONFiles(e.target.files);
            fileInput.value = '';
        });

        // 搜索 & 分组 & 视图布局
        document.getElementById('sttb_search_input').addEventListener('input', (e) => {
            state.searchQuery = e.target.value;
            renderLibraryFolders();
        });
        const refreshChips = () => {
            container.querySelectorAll('[data-group]').forEach((c) => c.classList.toggle('active', c.dataset.group === state.settings.groupBy));
            container.querySelectorAll('[data-layout]').forEach((c) => c.classList.toggle('active', c.dataset.layout === state.settings.viewLayout));
        };
        container.querySelectorAll('[data-group]').forEach((c) => {
            c.addEventListener('click', () => { state.settings.groupBy = c.dataset.group; saveSettings(); refreshChips(); renderLibraryFolders(); });
        });
        container.querySelectorAll('[data-layout]').forEach((c) => {
            c.addEventListener('click', () => { state.settings.viewLayout = c.dataset.layout; saveSettings(); refreshChips(); renderLibraryFolders(); });
        });
        refreshChips();

        // 毛玻璃强度滑块（直接重新编译精确像素值，0% 彻底移除模糊）
        const blurSlider = document.getElementById('sttb_blur_slider');
        const blurVal = document.getElementById('sttb_blur_val');
        blurSlider.value = state.settings.blurScalePercent;
        blurVal.textContent = getBlurLabel(state.settings.blurScalePercent);
        blurSlider.addEventListener('input', () => {
            const pct = Number(blurSlider.value);
            state.settings.blurScalePercent = pct;
            blurVal.textContent = getBlurLabel(pct);
            scheduleRecompileActiveTheme();
        });
        blurSlider.addEventListener('change', () => saveSettings());

        // 清晰度补偿滑块
        const alphaSlider = document.getElementById('sttb_alpha_slider');
        const alphaVal = document.getElementById('sttb_alpha_val');
        alphaSlider.value = state.settings.glassAlphaBoost;
        alphaVal.textContent = `+${state.settings.glassAlphaBoost}%`;
        alphaSlider.addEventListener('input', () => {
            const val = Number(alphaSlider.value);
            state.settings.glassAlphaBoost = val;
            alphaVal.textContent = `+${val}%`;
            scheduleRecompileActiveTheme();
        });
        alphaSlider.addEventListener('change', () => saveSettings());

        // 加速开关
        const chkAssetExt = document.getElementById('sttb_chk_asset_ext');
        const chkSleep = document.getElementById('sttb_chk_sleep');
        const chkLightFx = document.getElementById('sttb_chk_light_fx');
        const chkMobileOpt = document.getElementById('sttb_chk_mobile_opt');
        const chkSyncParams = document.getElementById('sttb_chk_sync_params');

        chkAssetExt.checked = state.settings.enableAssetExternalize;
        chkSleep.checked = state.settings.enableOffscreenSleep;
        chkLightFx.checked = state.settings.enableLightEffects;
        chkMobileOpt.checked = state.settings.enableMobileOpt;
        chkSyncParams.checked = state.settings.syncThemeParams;

        chkAssetExt.addEventListener('change', async () => { state.settings.enableAssetExternalize = chkAssetExt.checked; saveSettings(); await applyActiveTheme(); });
        chkSleep.addEventListener('change', () => { state.settings.enableOffscreenSleep = chkSleep.checked; saveSettings(); setupOffscreenObserver(); });
        chkLightFx.addEventListener('change', async () => { state.settings.enableLightEffects = chkLightFx.checked; saveSettings(); await applyActiveTheme(); });
        chkMobileOpt.addEventListener('change', async () => { state.settings.enableMobileOpt = chkMobileOpt.checked; saveSettings(); await applyActiveTheme(); });
        chkSyncParams.addEventListener('change', async () => { state.settings.syncThemeParams = chkSyncParams.checked; saveSettings(); await applyActiveTheme(); });

        // 自定义与改码区事件
        const editorSel = document.getElementById('sttb_editor_select');
        const editorName = document.getElementById('sttb_editor_name');
        const editorCat = document.getElementById('sttb_editor_cat');
        const editorAuthor = document.getElementById('sttb_editor_author');
        const editorArea = document.getElementById('sttb_editor_textarea');
        const cssFileInput = document.getElementById('sttb_css_file_input');

        editorSel.addEventListener('change', () => loadThemeIntoEditor(editorSel.value));
        editorName.addEventListener('input', () => { state.editorDraft.name = editorName.value; });
        editorCat.addEventListener('input', () => { state.editorDraft.category = editorCat.value; });
        editorAuthor.addEventListener('input', () => { state.editorDraft.author = editorAuthor.value; });
        editorArea.addEventListener('input', () => { state.editorDraft.css = editorArea.value; });

        // 名称/分类/作者改完失焦自动保存
        const saveMetaOnly = async () => {
            const theme = state.themes.find((t) => t.id === state.editingThemeId);
            if (!theme) return;
            const cleanName = editorName.value.trim() || theme.name;
            const cleanCat = editorCat.value.trim() || '未分类';
            const cleanAuthor = editorAuthor.value.trim();
            if (cleanName === theme.name && cleanCat === theme.category && cleanAuthor === theme.author) return;
            if (!DEFAULT_CATEGORIES.includes(cleanCat) && !state.settings.customCategories.includes(cleanCat)) {
                state.settings.customCategories.push(cleanCat);
                saveSettings();
            }
            theme.name = cleanName;
            theme.category = cleanCat;
            theme.author = cleanAuthor;
            await dbPutTheme(theme);
            refreshCategorySelects();
            renderLibraryFolders();
            syncEditorSelector(theme.id);
        };
        editorName.addEventListener('change', saveMetaOnly);
        editorCat.addEventListener('change', saveMetaOnly);
        editorAuthor.addEventListener('change', saveMetaOnly);

        // 导入 .css 文件覆盖/追加
        document.getElementById('sttb_btn_import_css_file').addEventListener('click', () => cssFileInput.click());
        cssFileInput.addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            try {
                let text = await file.text();
                if (/\.json$/i.test(file.name)) {
                    try {
                        const parsed = JSON.parse(text);
                        if (typeof parsed.custom_css === 'string') text = parsed.custom_css;
                    } catch (err) {}
                }
                state.editorDraft.css = text;
                editorArea.value = text;
                notify(`已载入《${file.name}》，点下方「保存并应用」即可生效！`, 'success');
            } catch (err) {
                notify(`读取文件失败：${err.message}`, 'error');
            }
            cssFileInput.value = '';
        });

        document.getElementById('sttb_btn_save_apply').addEventListener('click', saveEditorAndApply);

        document.getElementById('sttb_btn_reset_all_vars').addEventListener('click', async () => {
            const theme = state.themes.find((t) => t.id === state.editingThemeId);
            if (!theme) return;
            if (!window.confirm(`确定将《${theme.name}》的全部自定义图片、文案与颜色恢复默认吗？`)) return;
            theme.varOverrides = {};
            await dbPutTheme(theme);
            if (state.settings.activeThemeId === theme.id) injectThemeCSS(theme);
            renderVisualCustomizer();
            notify('已全部恢复为原作者默认设置。', 'success');
        });

        const handleExport = () => {
            const theme = state.themes.find((t) => t.id === state.editingThemeId);
            if (!theme) { notify('请先选择一套美化。', 'warning'); return; }
            exportThemeJSON({
                ...theme,
                name: state.editorDraft.name || theme.name,
                category: state.editorDraft.category || '未分类',
                author: state.editorDraft.author || '',
                custom_css: state.editorDraft.css,
            });
        };
        document.getElementById('sttb_btn_export_visual').addEventListener('click', handleExport);
        document.getElementById('sttb_btn_export_code').addEventListener('click', handleExport);

        refreshCategorySelects();
        renderLibraryFolders();
        syncEditorSelector();
        switchMainTab(state.settings.activeTab || 'library');
        switchCustomSubTab(state.settings.customSubTab || 'visual');
        updatePanelStatus();
    }

    async function init() {
        loadSettings();
        try { state.themes = await dbGetAllThemes(); } catch (e) { state.themes = []; }
        mountSettingsUI();
        watchNativeStyleTag();
        setupStateWatchers();
        await applyActiveTheme();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(init, 350));
    } else {
        setTimeout(init, 350);
    }
})();
