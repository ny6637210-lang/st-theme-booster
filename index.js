/**
 * 美化盒子 (Theme Box) v3.1.0
 *
 * v3.1.0 升级内容：
 * 1. 「改代码 / 创作」区全面支持文件导入：CSS / HTML / JS 均可直接从手机或电脑选文件导入
 *    （支持 .css / .html / .htm / .js / .txt / .json），不再需要费力全选复制粘贴。
 * 2. 「美化库」升级为【分类文件夹折叠 + 双列卡片网格】：
 *    - 支持按「风格分类」（古风 / 现代 / 港风 / 极简 / 暗黑 / 日系 / 未分类 + 自定义新建分类）
 *      或按「作者分类」自动分组，点开分类文件夹再展开里面的美化。
 *    - 导入 JSON 时自动识别作者（如首行 @作者）与风格关键词，也可导入前指定目标分类。
 *    - 支持搜索定位、双列卡片/单列列表切换、一键移动分类与修改作者名。
 */
(function () {
    'use strict';

    const EXT_KEY = 'st_theme_box_v3';
    const LEGACY_EXT_KEY = 'st_theme_box_v2';
    const DB_NAME = 'STThemeBoxDB_v2';
    const DB_STORE = 'themes';
    const DB_VERSION = 1;
    const STYLE_LINK_ID = 'sttb-box-theme-css';
    const VARS_STYLE_ID = 'sttb-box-theme-vars';
    const HTML_ROOT_ID = 'sttb-theme-html-root';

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
        activeTab: 'library',        // 'library' | 'perf' | 'editor'
        groupBy: 'category',         // 'category' | 'author'
        viewLayout: 'grid',          // 'grid' | 'list'
        customCategories: [],        // 用户自定义的额外分类
        openFolders: {},             // 记录展开的文件夹 key
        importTargetCategory: '__auto__', // 导入时的默认目标分类
        blurScalePercent: 50,
        enableOffscreenSleep: true,
        enableMobileOpt: true,
        syncThemeParams: true,
        allowThemeJS: true,
        trustedJsIds: {},
        nativeSnapshot: null,
        nativeInlineVars: null,
    };

    let state = {
        settings: { ...DEFAULT_SETTINGS },
        themes: [],
        searchQuery: '',
        blobUrl: null,
        observer: null,
        chatMutationObserver: null,
        nativeStyleObserver: null,
        scrollTimer: null,
        rewrittenHasCount: 0,
        scaledBlurCount: 0,
        sleepingCount: 0,
        totalMesCount: 0,
        jsCleanups: [],
        jsRunningThemeId: null,
        editingThemeId: null,
        editorCodeTab: 'css',
        editorDraft: { name: '', category: '未分类', author: '', css: '', html: '', js: '' },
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
            const raw = localStorage.getItem(EXT_KEY) || localStorage.getItem(LEGACY_EXT_KEY);
            if (raw) {
                state.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
            }
        } catch (e) {
            state.settings = { ...DEFAULT_SETTINGS };
        }
        if (!Array.isArray(state.settings.customCategories)) state.settings.customCategories = [];
        if (!state.settings.openFolders || typeof state.settings.openFolders !== 'object') state.settings.openFolders = {};
    }

    function saveSettings() {
        try {
            localStorage.setItem(EXT_KEY, JSON.stringify(state.settings));
        } catch (e) {}
    }

    function calcSizeKB(css, html, js) {
        const bytes = new Blob([css || '', html || '', js || '']).size;
        return (bytes / 1024).toFixed(1);
    }

    function getAllCategories() {
        const set = new Set([...DEFAULT_CATEGORIES, ...(state.settings.customCategories || [])]);
        state.themes.forEach((t) => {
            if (t.category && t.category.trim()) set.add(t.category.trim());
        });
        return Array.from(set);
    }

    // 导入时智能猜测风格与作者（猜不到则归入未分类/未署名，随时可改）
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
        if (json && typeof json.author === 'string' && json.author.trim()) {
            return json.author.trim();
        }
        const head = (css || '').slice(0, 260);
        const m = head.match(/@([^\s*\/,，。；;｜|]+)/);
        if (m && m[1]) return m[1].trim();
        return '';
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
                    custom_html: item.custom_html || '',
                    custom_js: item.custom_js || '',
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
    // 2. HTML 挂件层 & JS 托管沙盒
    // =========================================================================
    function getOrCreateHtmlRoot() {
        let root = document.getElementById(HTML_ROOT_ID);
        if (!root) {
            root = document.createElement('div');
            root.id = HTML_ROOT_ID;
            document.body.appendChild(root);
        }
        return root;
    }

    function clearThemeHTML() {
        const root = document.getElementById(HTML_ROOT_ID);
        if (root) root.remove();
    }

    function mountThemeHTML(htmlStr) {
        clearThemeHTML();
        if (!htmlStr || !htmlStr.trim()) return null;
        const root = getOrCreateHtmlRoot();
        root.innerHTML = htmlStr;
        return root;
    }

    function cleanupThemeJS() {
        if (state.jsCleanups.length) {
            for (let i = state.jsCleanups.length - 1; i >= 0; i--) {
                try { state.jsCleanups[i](); } catch (e) {}
            }
            state.jsCleanups = [];
        }
        state.jsRunningThemeId = null;
    }

    function runThemeJS(theme, htmlRoot) {
        cleanupThemeJS();
        if (!theme || !theme.custom_js || !theme.custom_js.trim()) return;
        if (!state.settings.allowThemeJS) return;

        if (!state.settings.trustedJsIds[theme.id]) {
            const ok = window.confirm(
                `《${theme.name}》包含自定义 JS 脚本代码。\n\n是否信任该美化并允许运行其中的 JS？\n（点「取消」仍会正常加载它的 CSS 与 HTML 样式）`
            );
            if (!ok) {
                notify(`已跳过《${theme.name}》的 JS 脚本，仅加载样式。`, 'info');
                return;
            }
            state.settings.trustedJsIds[theme.id] = true;
            saveSettings();
        }

        const cleanups = state.jsCleanups;
        const boxApi = {
            theme: { id: theme.id, name: theme.name, category: theme.category, author: theme.author },
            htmlRoot: htmlRoot || document.getElementById(HTML_ROOT_ID),
            getContext: getSTContext,
            onCleanup(fn) { if (typeof fn === 'function') cleanups.push(fn); },
            setInterval(fn, ms) {
                const id = window.setInterval(fn, ms);
                cleanups.push(() => window.clearInterval(id));
                return id;
            },
            setTimeout(fn, ms) {
                const id = window.setTimeout(fn, ms);
                cleanups.push(() => window.clearTimeout(id));
                return id;
            },
            addEventListener(target, type, listener, options) {
                if (!target || !target.addEventListener) return;
                target.addEventListener(type, listener, options);
                cleanups.push(() => target.removeEventListener(type, listener, options));
            },
            observe(target, callback, options) {
                if (!target) return null;
                const obs = new MutationObserver(callback);
                obs.observe(target, options || { childList: true, subtree: true });
                cleanups.push(() => obs.disconnect());
                return obs;
            },
            onSTEvent(eventName, handler) {
                const ctx = getSTContext();
                if (ctx && ctx.eventSource && typeof ctx.eventSource.on === 'function') {
                    ctx.eventSource.on(eventName, handler);
                    cleanups.push(() => {
                        if (typeof ctx.eventSource.removeListener === 'function') {
                            ctx.eventSource.removeListener(eventName, handler);
                        } else if (typeof ctx.eventSource.off === 'function') {
                            ctx.eventSource.off(eventName, handler);
                        }
                    });
                }
            },
            notify,
        };

        try {
            const runner = new Function('box', 'jQuery', '$', `"use strict";\n${theme.custom_js}`);
            const ret = runner(boxApi, window.jQuery, window.jQuery || window.$);
            if (typeof ret === 'function') cleanups.push(ret);
            state.jsRunningThemeId = theme.id;
        } catch (err) {
            console.error(`[ThemeBox] 运行《${theme.name}》JS 报错:`, err);
            notify(`《${theme.name}》的 JS 脚本运行出错：${err.message}`, 'error');
        }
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
        if (typeof meta.blur_strength === 'number') {
            vars['--blurStrength'] = `calc(${meta.blur_strength} * var(--sttb-blur-scale, 1))`;
            vars['--SmartThemeBlurStrength'] = `calc(${meta.blur_strength} * var(--sttb-blur-scale, 1))`;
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
            Object.keys(vars).forEach((k) => {
                inlineSnap[k] = root.style.getPropertyValue(k);
            });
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
    // 4. CSS 编译器
    // =========================================================================
    function scaleBackdropBlurInCSS(css) {
        let count = 0;
        const out = css.replace(
            /((?:-webkit-)?backdrop-filter\s*:\s*)([^;{}]+)/gi,
            (fullMatch, prefix, valuePart) => {
                let val = valuePart;
                if (state.settings.enableMobileOpt) {
                    val = val.replace(/\s+saturate\([^)]*\)/gi, '');
                }
                let result = '';
                let i = 0;
                const lower = val.toLowerCase();
                while (i < val.length) {
                    const idx = lower.indexOf('blur(', i);
                    if (idx === -1) { result += val.slice(i); break; }
                    result += val.slice(i, idx);
                    let depth = 0;
                    let j = idx + 4;
                    for (; j < val.length; j++) {
                        if (val[j] === '(') depth++;
                        else if (val[j] === ')') { depth--; if (depth === 0) break; }
                    }
                    const inner = val.slice(idx + 5, j).trim();
                    if (inner && inner !== '0' && inner !== '0px') {
                        const expr = /^calc\(/i.test(inner) ? inner.slice(4) : `(${inner})`;
                        result += `blur(calc(${expr} * var(--sttb-blur-scale, 1)))`;
                        count++;
                    } else {
                        result += val.slice(idx, j + 1);
                    }
                    i = j + 1;
                }
                return prefix + result;
            }
        );
        state.scaledBlurCount = count;
        return out;
    }

    function compileCSS(rawCss) {
        let css = rawCss || '';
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
        css = scaleBackdropBlurInCSS(css);
        return css;
    }

    function injectThemeCSS(rawCss) {
        removeInjectedCSS();
        if (!rawCss || !rawCss.trim()) return;
        const compiled = compileCSS(rawCss);
        const blob = new Blob([compiled], { type: 'text/css;charset=utf-8' });
        state.blobUrl = URL.createObjectURL(blob);
        const link = document.createElement('link');
        link.id = STYLE_LINK_ID;
        link.rel = 'stylesheet';
        link.href = state.blobUrl;
        document.head.appendChild(link);
    }

    function removeInjectedCSS() {
        const old = document.getElementById(STYLE_LINK_ID);
        if (old) old.remove();
        if (state.blobUrl) {
            URL.revokeObjectURL(state.blobUrl);
            state.blobUrl = null;
        }
    }

    function applyBlurScale() {
        const pct = Math.max(0, Math.min(100, Number(state.settings.blurScalePercent) || 0));
        const scale = (pct / 100).toFixed(2);
        document.documentElement.style.setProperty('--sttb-blur-scale', scale);
        document.body.classList.toggle('sttb-blur-zero', pct === 0);
    }

    // =========================================================================
    // 5. 状态监听 & 高楼层离屏真休眠
    // =========================================================================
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
                    setTimeout(() => { refreshChatOptimization(); updatePanelStatus(); }, 200);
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

    function recountSleepStats() {
        const chat = document.getElementById('chat');
        if (!chat) return;
        state.totalMesCount = chat.querySelectorAll('.mes').length;
        state.sleepingCount = chat.querySelectorAll('.mes.sttb-offscreen').length;
    }

    function teardownOffscreenObserver() {
        if (state.observer) { state.observer.disconnect(); state.observer = null; }
        document.querySelectorAll('#chat .mes.sttb-offscreen').forEach(wakeMes);
        state.sleepingCount = 0;
    }

    function setupOffscreenObserver() {
        teardownOffscreenObserver();
        if (!state.settings.enableOffscreenSleep) { recountSleepStats(); updatePanelStatus(); return; }
        const chat = document.getElementById('chat');
        if (!chat) return;

        state.observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) wakeMes(entry.target);
                    else sleepMes(entry.target);
                }
                recountSleepStats();
                updatePanelStatus();
            },
            { root: null, rootMargin: '650px 0px 650px 0px', threshold: 0 }
        );
        chat.querySelectorAll('.mes').forEach((mes) => state.observer.observe(mes));
        recountSleepStats();
        updatePanelStatus();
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
                        added = true;
                    }
                }
            }
            if (added) { recountSleepStats(); updatePanelStatus(); }
        });
        state.chatMutationObserver.observe(chat, { childList: true });

        chat.removeEventListener('scroll', onChatScroll);
        chat.addEventListener('scroll', onChatScroll, { passive: true });
    }

    function onChatScroll() {
        if (!state.settings.enableMobileOpt) return;
        document.body.classList.add('sttb-scrolling');
        clearTimeout(state.scrollTimer);
        state.scrollTimer = setTimeout(() => document.body.classList.remove('sttb-scrolling'), 150);
    }

    // =========================================================================
    // 6. 主题应用、导入、新建、分类修改与导出
    // =========================================================================
    async function applyActiveTheme() {
        document.body.classList.toggle('sttb-mobile-opt', Boolean(state.settings.enableMobileOpt));
        applyBlurScale();
        cleanupThemeJS();
        clearThemeHTML();

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (theme) {
            setNativeStyleSuspended(true);
            applyThemeParamsToST(theme.meta);
            injectThemeCSS(theme.custom_css);
            const htmlRoot = mountThemeHTML(theme.custom_html);
            runThemeJS(theme, htmlRoot);

            setTimeout(() => {
                setNativeStyleSuspended(true);
                applyThemeParamsToST(theme.meta);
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

    async function importThemeJSONFiles(fileList) {
        const files = Array.from(fileList || []);
        if (!files.length) return;

        let successCount = 0;
        let lastImported = null;
        const targetCat = state.settings.importTargetCategory || '__auto__';

        for (const file of files) {
            try {
                const text = await file.text();
                const json = JSON.parse(text);
                const css = typeof json.custom_css === 'string' ? json.custom_css : '';
                const html = typeof json.custom_html === 'string' ? json.custom_html : '';
                const js = typeof json.custom_js === 'string' ? json.custom_js : '';

                if (!css.trim() && !html.trim() && !js.trim()) {
                    notify(`《${file.name}》里没有找到 CSS/HTML/JS 代码，已跳过。`, 'warning');
                    continue;
                }

                const meta = {};
                SYNC_SETTINGS_KEYS.forEach((k) => { if (json[k] !== undefined) meta[k] = json[k]; });

                const name = json.name || file.name.replace(/\.json$/i, '') || '未命名美化';
                const category =
                    targetCat !== '__auto__'
                        ? targetCat
                        : (typeof json.category === 'string' && json.category.trim()) || guessCategoryFromName(name);
                const author = guessAuthorFromJsonAndCss(json, css);

                const item = {
                    id: `box_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    name,
                    category,
                    author,
                    custom_css: css,
                    custom_html: html,
                    custom_js: js,
                    meta,
                    rawJson: json,
                    sizeKB: calcSizeKB(css, html, js),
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
            // 自动展开刚刚导入的分类文件夹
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
        const payload = {
            ...(theme.rawJson || {}),
            ...(theme.meta || {}),
            name: theme.name,
            category: theme.category || '未分类',
            author: theme.author || '',
            custom_css: theme.custom_css || '',
        };
        if (theme.custom_html && theme.custom_html.trim()) payload.custom_html = theme.custom_html;
        else delete payload.custom_html;
        if (theme.custom_js && theme.custom_js.trim()) payload.custom_js = theme.custom_js;
        else delete payload.custom_js;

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
        const name = window.prompt('请输入新建的分类名称（例如：民国、赛博、克苏鲁、收藏夹）：');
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
    // 7. 代码改写 / 创作区（新增直接导入 CSS / HTML / JS 文件功能）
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
            sel.innerHTML = `<option value="">（暂无美化，请先新建或导入）</option>`;
            state.editingThemeId = null;
            state.editorDraft = { name: '', category: '未分类', author: '', css: '', html: '', js: '' };
            renderEditorFields();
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
            html: theme.custom_html || '',
            js: theme.custom_js || '',
        };
        renderEditorFields();
    }

    function renderEditorFields() {
        const nameInput = document.getElementById('sttb_editor_name');
        const catInput = document.getElementById('sttb_editor_cat');
        const authorInput = document.getElementById('sttb_editor_author');
        const codeArea = document.getElementById('sttb_editor_textarea');
        const tipEl = document.getElementById('sttb_editor_tip');
        const importCodeBtn = document.getElementById('sttb_btn_import_code_file');
        if (!nameInput || !codeArea) return;

        nameInput.value = state.editorDraft.name;
        if (catInput) catInput.value = state.editorDraft.category || '未分类';
        if (authorInput) authorInput.value = state.editorDraft.author || '';
        codeArea.value = state.editorDraft[state.editorCodeTab] || '';

        const tabMeta = {
            css: {
                btn: '导入 CSS 文件',
                tip: 'CSS 样式：类名与酒馆原生完全一致（如 #chat .mes / #top-bar / #send_form）。支持直接导入 .css / .txt / .json 文件。',
            },
            html: {
                btn: '导入 HTML 文件',
                tip: 'HTML 挂件：自动挂载至 #sttb-theme-html-root，停用或切换美化时自动清空。支持直接导入 .html / .htm / .txt 文件。',
            },
            js: {
                btn: '导入 JS 文件',
                tip: 'JS 脚本：内置 box.getContext()、box.htmlRoot、box.setInterval()、box.addEventListener()、box.onCleanup(fn)。支持直接导入 .js / .txt 文件。',
            },
        };
        const current = tabMeta[state.editorCodeTab] || tabMeta.css;
        if (tipEl) tipEl.textContent = current.tip;
        if (importCodeBtn) importCodeBtn.textContent = current.btn;

        document.querySelectorAll('.sttb-code-tab').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.codeTab === state.editorCodeTab);
        });
    }

    async function handleImportSingleCodeFile(file) {
        if (!file) return;
        try {
            let text = await file.text();
            const tab = state.editorCodeTab;
            const ext = (file.name.split('.').pop() || '').toLowerCase();

            // 如果用户选了 .json 文件，尝试自动提取对应字段
            if (ext === 'json') {
                try {
                    const parsed = JSON.parse(text);
                    const keyMap = { css: 'custom_css', html: 'custom_html', js: 'custom_js' };
                    if (typeof parsed[keyMap[tab]] === 'string') {
                        text = parsed[keyMap[tab]];
                    }
                } catch (e) {}
            }

            const codeArea = document.getElementById('sttb_editor_textarea');
            const existing = (codeArea ? codeArea.value : state.editorDraft[tab]) || '';

            if (existing.trim().length > 0) {
                const replace = window.confirm(
                    `当前 ${tab.toUpperCase()} 框里已有代码。\n\n点「确定」用文件《${file.name}》直接覆盖；\n点「取消」把文件内容追加到现有代码末尾。`
                );
                state.editorDraft[tab] = replace ? text : `${existing}\n\n${text}`;
            } else {
                state.editorDraft[tab] = text;
            }

            if (codeArea) codeArea.value = state.editorDraft[tab];
            notify(`已导入《${file.name}》到 ${tab.toUpperCase()} 编辑框，点下方「保存并应用」即可生效！`, 'success');
        } catch (e) {
            notify(`读取文件失败：${e.message}`, 'error');
        }
    }

    async function createNewBlankTheme() {
        const name = `新美化_${new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '')}`;
        const defaultCat = state.settings.importTargetCategory !== '__auto__' ? state.settings.importTargetCategory : '未分类';
        const item = {
            id: `box_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name,
            category: defaultCat,
            author: '',
            custom_css: '/* 在这里写 CSS 或点上方「导入 CSS 文件」，类名与酒馆原生完全一致 */\n',
            custom_html: '',
            custom_js: '',
            meta: {},
            rawJson: null,
            sizeKB: '0.1',
            updatedAt: Date.now(),
        };
        await dbPutTheme(item);
        state.themes = await dbGetAllThemes();
        state.settings.trustedJsIds[item.id] = true;
        saveSettings();
        refreshCategorySelects();
        renderLibraryFolders();
        syncEditorSelector(item.id);
        switchMainTab('editor');
        notify(`已新建空白三合一美化《${name}》，可直接导入 CSS/HTML/JS 文件！`, 'success');
    }

    async function saveEditorAndApply() {
        if (!state.editingThemeId) {
            await createNewBlankTheme();
            return;
        }
        const theme = state.themes.find((t) => t.id === state.editingThemeId);
        if (!theme) return;

        const codeArea = document.getElementById('sttb_editor_textarea');
        const nameInput = document.getElementById('sttb_editor_name');
        const catInput = document.getElementById('sttb_editor_cat');
        const authorInput = document.getElementById('sttb_editor_author');

        if (codeArea) state.editorDraft[state.editorCodeTab] = codeArea.value;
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
            custom_html: state.editorDraft.html,
            custom_js: state.editorDraft.js,
            sizeKB: calcSizeKB(state.editorDraft.css, state.editorDraft.html, state.editorDraft.js),
            updatedAt: Date.now(),
        };

        await dbPutTheme(updated);
        state.themes = await dbGetAllThemes();
        state.settings.activeThemeId = updated.id;
        state.settings.trustedJsIds[updated.id] = true;
        saveSettings();

        await applyActiveTheme();
        refreshCategorySelects();
        renderLibraryFolders();
        syncEditorSelector(updated.id);
        notify(`已保存并应用《${updated.name}》！`, 'success');
    }

    // =========================================================================
    // 8. 渲染分类文件夹与双列卡片库
    // =========================================================================
    function getBlurLabel(pct) {
        if (pct === 0) return '0%（柔光无模糊·极速满帧）';
        if (pct <= 40) return `${pct}%（轻雾流畅·推荐手机）`;
        if (pct <= 75) return `${pct}%（均衡毛玻璃）`;
        return `${pct}%（原版实景模糊）`;
    }

    function switchMainTab(tabName) {
        state.settings.activeTab = tabName;
        saveSettings();
        document.querySelectorAll('.sttb-nav-tab').forEach((b) => {
            b.classList.toggle('active', b.dataset.tab === tabName);
        });
        document.querySelectorAll('.sttb-box').forEach((box) => {
            box.classList.toggle('active', box.dataset.box === tabName);
        });
        if (tabName === 'editor') syncEditorSelector(state.editingThemeId);
    }

    function updatePanelStatus() {
        const statusEl = document.getElementById('sttb_status_text');
        const badgeEl = document.getElementById('sttb_status_badge');
        if (!statusEl || !badgeEl) return;

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (theme) {
            const parts = ['CSS'];
            if (theme.custom_html && theme.custom_html.trim()) parts.push('HTML');
            if (theme.custom_js && theme.custom_js.trim()) parts.push(state.jsRunningThemeId === theme.id ? 'JS' : 'JS关');
            badgeEl.textContent = parts.join('+');
            statusEl.innerHTML =
                `当前美化：<strong>${theme.name}</strong>（${theme.category || '未分类'} · ${theme.sizeKB} KB）<br>` +
                `毛玻璃：${state.settings.blurScalePercent}% ｜ 离屏休眠：<strong>${state.sleepingCount}</strong>/${state.totalMesCount} 层`;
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
            container.innerHTML = `<div class="sttb-hint">${q ? '没有搜到匹配的美化，换个关键词试试。' : '美化库还是空的。点上方「导入美化 JSON」或「新建三合一」开始吧。'}</div>`;
            return;
        }

        // 按所选维度分组
        const groupBy = state.settings.groupBy || 'category';
        const groupsMap = new Map();
        filtered.forEach((t) => {
            const label = groupBy === 'author'
                ? (t.author && t.author.trim() ? t.author.trim() : '未署名作者')
                : (t.category && t.category.trim() ? t.category.trim() : '未分类');
            if (!groupsMap.has(label)) groupsMap.set(label, []);
            groupsMap.get(label).push(t);
        });

        // 排序：默认分类顺序优先，有生效美化的分类靠前，未分类/未署名排最后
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
            // 搜索时默认全部展开，平时记住用户的折叠/展开状态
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
                const hasHtml = Boolean(t.custom_html && t.custom_html.trim());
                const hasJs = Boolean(t.custom_js && t.custom_js.trim());

                const card = document.createElement('div');
                card.className = `sttb-theme-card${isActive ? ' active' : ''}`;
                card.innerHTML = `
                    <div class="sttb-card-head">
                        <div class="sttb-card-title-row">
                            <span class="sttb-theme-name" title="${t.name}">${t.name}</span>
                            ${hasHtml ? '<span class="sttb-tag">H</span>' : ''}
                            ${hasJs ? '<span class="sttb-tag js">JS</span>' : ''}
                        </div>
                        <span class="sttb-theme-sub">${t.author ? '@' + t.author + ' · ' : ''}${t.sizeKB} KB</span>
                    </div>
                    <div class="sttb-card-actions">
                        <button class="menu_button sttb-mini-btn" data-act="toggle">${isActive ? '停用' : '启用'}</button>
                        <button class="menu_button sttb-mini-btn icon-only" data-act="more" title="更多操作">⋯</button>
                    </div>
                    <div class="sttb-card-more">
                        <button class="menu_button sttb-mini-btn" data-act="classify">改分类</button>
                        <button class="menu_button sttb-mini-btn" data-act="edit">改代码</button>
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

                card.querySelector('[data-act="edit"]').addEventListener('click', () => {
                    state.editingThemeId = t.id;
                    switchMainTab('editor');
                    syncEditorSelector(t.id);
                });

                card.querySelector('[data-act="export"]').addEventListener('click', () => exportThemeJSON(t));

                card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
                    if (!window.confirm(`确定删除美化《${t.name}》吗？`)) return;
                    await dbDeleteTheme(t.id);
                    delete state.settings.trustedJsIds[t.id];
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
                <b>美化盒子 (Theme Box v3.1)</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="sttb-wrap">
                    <div class="sttb-status-bar">
                        <div id="sttb_status_text">初始化中…</div>
                        <span id="sttb_status_badge" class="sttb-badge">待机中</span>
                    </div>

                    <div class="sttb-nav-tabs">
                        <button class="menu_button sttb-nav-tab" data-tab="library">导入与美化库</button>
                        <button class="menu_button sttb-nav-tab" data-tab="perf">毛玻璃与加速</button>
                        <button class="menu_button sttb-nav-tab" data-tab="editor">改代码 / 创作</button>
                    </div>

                    <!-- 框框 1：导入与分类美化库 -->
                    <div class="sttb-box" data-box="library">
                        <div class="sttb-box-title">
                            <span>分类美化库</span>
                            <span id="sttb_theme_count" class="sttb-box-sub">共 0 套</span>
                        </div>

                        <div class="sttb-import-bar">
                            <label for="sttb_import_cat_select">导入归类：</label>
                            <select id="sttb_import_cat_select" class="text_pole"></select>
                            <button id="sttb_btn_add_cat" class="menu_button sttb-mini-btn icon-only" title="新建分类">+分类</button>
                        </div>

                        <div class="sttb-btn-row">
                            <button id="sttb_btn_import_json" class="menu_button">导入美化 JSON（多选）</button>
                            <button id="sttb_btn_new_theme" class="menu_button">新建三合一美化</button>
                            <input id="sttb_file_input" type="file" accept=".json" multiple style="display:none;" />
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

                    <!-- 框框 2：毛玻璃与加速调节 -->
                    <div class="sttb-box" data-box="perf">
                        <div class="sttb-box-title">
                            <span>毛玻璃流畅度与性能调节</span>
                            <span class="sttb-box-sub">实时生效</span>
                        </div>

                        <div class="sttb-slider-box">
                            <div class="sttb-slider-header">
                                <span>毛玻璃强度</span>
                                <span id="sttb_blur_val" class="sttb-slider-val"></span>
                            </div>
                            <input id="sttb_blur_slider" type="range" min="0" max="100" step="5" />
                            <div class="sttb-slider-marks">
                                <span>0% 极速无模糊</span>
                                <span>40% 轻雾流畅</span>
                                <span>100% 原版模糊</span>
                            </div>
                        </div>

                        <div class="sttb-toggle-list">
                            <label class="sttb-toggle-row">
                                <span>高楼层离屏真休眠（释放屏幕外显存）</span>
                                <input id="sttb_chk_sleep" type="checkbox" />
                            </label>
                            <label class="sttb-toggle-row">
                                <span>移动端流畅优化（转译 :has / 去重绘）</span>
                                <input id="sttb_chk_mobile_opt" type="checkbox" />
                            </label>
                            <label class="sttb-toggle-row">
                                <span>切换美化时自动同步全界面配色与开关</span>
                                <input id="sttb_chk_sync_params" type="checkbox" />
                            </label>
                            <label class="sttb-toggle-row">
                                <span>允许运行美化内嵌的 JS 脚本（需信任确认）</span>
                                <input id="sttb_chk_allow_js" type="checkbox" />
                            </label>
                        </div>

                        <div class="sttb-hint">
                            手机卡顿时把毛玻璃滑块往左拉到 0% ~ 35%，在不改变原作者色彩、边框和伪元素的前提下流畅度提升最明显。
                        </div>
                    </div>

                    <!-- 框框 3：代码微调与三合一创作区 -->
                    <div class="sttb-box" data-box="editor">
                        <div class="sttb-box-title">
                            <span>美化代码微调与创作</span>
                            <span class="sttb-box-sub">支持直接导入文件</span>
                        </div>

                        <div class="sttb-editor-grid">
                            <select id="sttb_editor_select" class="text_pole"></select>
                            <input id="sttb_editor_name" class="text_pole" type="text" placeholder="美化名称" />
                            <input id="sttb_editor_cat" class="text_pole" type="text" list="sttb_cat_datalist" placeholder="分类（如：古风/港风）" />
                            <input id="sttb_editor_author" class="text_pole" type="text" placeholder="作者（选填）" />
                        </div>
                        <datalist id="sttb_cat_datalist"></datalist>

                        <div class="sttb-code-tabs">
                            <button class="menu_button sttb-code-tab" data-code-tab="css">CSS 样式</button>
                            <button class="menu_button sttb-code-tab" data-code-tab="html">HTML 挂件</button>
                            <button class="menu_button sttb-code-tab" data-code-tab="js">JS 脚本</button>
                        </div>

                        <div class="sttb-code-tools">
                            <button id="sttb_btn_import_code_file" class="menu_button">导入 CSS 文件</button>
                            <button id="sttb_btn_clear_code" class="menu_button">清空当前框</button>
                            <input id="sttb_code_file_input" type="file" accept=".css,.html,.htm,.js,.txt,.json" style="display:none;" />
                        </div>

                        <textarea id="sttb_editor_textarea" class="text_pole sttb-code-textarea" spellcheck="false" placeholder="在这里粘贴、修改代码，或点上方「导入文件」直接读取本地文件…"></textarea>

                        <div id="sttb_editor_tip" class="sttb-hint"></div>

                        <div class="sttb-btn-row">
                            <button id="sttb_btn_save_apply" class="menu_button">保存并应用</button>
                            <button id="sttb_btn_export_editing" class="menu_button">导出三合一 JSON</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
        `;

        container.insertAdjacentHTML('beforeend', html);

        // 分区切换
        container.querySelectorAll('.sttb-nav-tab').forEach((btn) => {
            btn.addEventListener('click', () => switchMainTab(btn.dataset.tab));
        });

        // 导入目标分类 & 新建分类
        const importCatSel = document.getElementById('sttb_import_cat_select');
        importCatSel.addEventListener('change', () => {
            state.settings.importTargetCategory = importCatSel.value;
            saveSettings();
        });
        document.getElementById('sttb_btn_add_cat').addEventListener('click', promptCreateCategory);

        // JSON 导入与新建
        const fileInput = document.getElementById('sttb_file_input');
        document.getElementById('sttb_btn_import_json').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files.length) importThemeJSONFiles(e.target.files);
            fileInput.value = '';
        });
        document.getElementById('sttb_btn_new_theme').addEventListener('click', createNewBlankTheme);

        // 搜索
        const searchInput = document.getElementById('sttb_search_input');
        searchInput.addEventListener('input', () => {
            state.searchQuery = searchInput.value;
            renderLibraryFolders();
        });

        // 分组方式 & 视图布局切换
        const refreshChips = () => {
            container.querySelectorAll('[data-group]').forEach((c) => {
                c.classList.toggle('active', c.dataset.group === state.settings.groupBy);
            });
            container.querySelectorAll('[data-layout]').forEach((c) => {
                c.classList.toggle('active', c.dataset.layout === state.settings.viewLayout);
            });
        };
        container.querySelectorAll('[data-group]').forEach((c) => {
            c.addEventListener('click', () => {
                state.settings.groupBy = c.dataset.group;
                saveSettings();
                refreshChips();
                renderLibraryFolders();
            });
        });
        container.querySelectorAll('[data-layout]').forEach((c) => {
            c.addEventListener('click', () => {
                state.settings.viewLayout = c.dataset.layout;
                saveSettings();
                refreshChips();
                renderLibraryFolders();
            });
        });
        refreshChips();

        // 毛玻璃滑块
        const blurSlider = document.getElementById('sttb_blur_slider');
        const blurVal = document.getElementById('sttb_blur_val');
        blurSlider.value = state.settings.blurScalePercent;
        blurVal.textContent = getBlurLabel(state.settings.blurScalePercent);
        blurSlider.addEventListener('input', () => {
            const pct = Number(blurSlider.value);
            state.settings.blurScalePercent = pct;
            blurVal.textContent = getBlurLabel(pct);
            applyBlurScale();
            updatePanelStatus();
        });
        blurSlider.addEventListener('change', () => saveSettings());

        // 性能与安全开关
        const chkSleep = document.getElementById('sttb_chk_sleep');
        const chkMobileOpt = document.getElementById('sttb_chk_mobile_opt');
        const chkSyncParams = document.getElementById('sttb_chk_sync_params');
        const chkAllowJs = document.getElementById('sttb_chk_allow_js');

        chkSleep.checked = state.settings.enableOffscreenSleep;
        chkMobileOpt.checked = state.settings.enableMobileOpt;
        chkSyncParams.checked = state.settings.syncThemeParams;
        chkAllowJs.checked = state.settings.allowThemeJS;

        chkSleep.addEventListener('change', () => { state.settings.enableOffscreenSleep = chkSleep.checked; saveSettings(); setupOffscreenObserver(); });
        chkMobileOpt.addEventListener('change', async () => { state.settings.enableMobileOpt = chkMobileOpt.checked; saveSettings(); await applyActiveTheme(); });
        chkSyncParams.addEventListener('change', async () => { state.settings.syncThemeParams = chkSyncParams.checked; saveSettings(); await applyActiveTheme(); });
        chkAllowJs.addEventListener('change', async () => { state.settings.allowThemeJS = chkAllowJs.checked; saveSettings(); await applyActiveTheme(); });

        // 编辑器事件
        const editorSel = document.getElementById('sttb_editor_select');
        const editorName = document.getElementById('sttb_editor_name');
        const editorCat = document.getElementById('sttb_editor_cat');
        const editorAuthor = document.getElementById('sttb_editor_author');
        const editorArea = document.getElementById('sttb_editor_textarea');
        const codeFileInput = document.getElementById('sttb_code_file_input');

        editorSel.addEventListener('change', () => loadThemeIntoEditor(editorSel.value));
        editorName.addEventListener('input', () => { state.editorDraft.name = editorName.value; });
        editorCat.addEventListener('input', () => { state.editorDraft.category = editorCat.value; });
        editorAuthor.addEventListener('input', () => { state.editorDraft.author = editorAuthor.value; });
        editorArea.addEventListener('input', () => { state.editorDraft[state.editorCodeTab] = editorArea.value; });

        container.querySelectorAll('.sttb-code-tab').forEach((btn) => {
            btn.addEventListener('click', () => {
                state.editorDraft[state.editorCodeTab] = editorArea.value;
                state.editorCodeTab = btn.dataset.codeTab;
                renderEditorFields();
            });
        });

        document.getElementById('sttb_btn_import_code_file').addEventListener('click', () => {
            const acceptMap = {
                css: '.css,.txt,.json',
                html: '.html,.htm,.txt,.json',
                js: '.js,.txt,.json',
            };
            codeFileInput.accept = acceptMap[state.editorCodeTab] || '.css,.html,.htm,.js,.txt,.json';
            codeFileInput.click();
        });
        codeFileInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) handleImportSingleCodeFile(file);
            codeFileInput.value = '';
        });

        document.getElementById('sttb_btn_clear_code').addEventListener('click', () => {
            if (!editorArea.value.trim()) return;
            if (!window.confirm(`确定清空当前 ${state.editorCodeTab.toUpperCase()} 编辑框内容吗？`)) return;
            state.editorDraft[state.editorCodeTab] = '';
            editorArea.value = '';
        });

        document.getElementById('sttb_btn_save_apply').addEventListener('click', saveEditorAndApply);
        document.getElementById('sttb_btn_export_editing').addEventListener('click', () => {
            const theme = state.themes.find((t) => t.id === state.editingThemeId);
            if (!theme) { notify('请先在上方选择或新建一套美化。', 'warning'); return; }
            state.editorDraft[state.editorCodeTab] = editorArea.value;
            exportThemeJSON({
                ...theme,
                name: state.editorDraft.name || theme.name,
                category: state.editorDraft.category || '未分类',
                author: state.editorDraft.author || '',
                custom_css: state.editorDraft.css,
                custom_html: state.editorDraft.html,
                custom_js: state.editorDraft.js,
            });
        });

        refreshCategorySelects();
        renderLibraryFolders();
        syncEditorSelector();
        switchMainTab(state.settings.activeTab || 'library');
        updatePanelStatus();
    }

    async function init() {
        loadSettings();
        try {
            state.themes = await dbGetAllThemes();
        } catch (e) {
            state.themes = [];
        }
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
