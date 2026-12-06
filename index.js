/**
 * 美化盒子 (Theme Box) v2.0.0
 * 独立于酒馆原生主题与自定义 CSS 框的傻瓜式美化仓库 + 性能加速引擎
 *
 * v2.0.0 核心特性：
 * 1. 彻底不碰酒馆原生 #custom_css 框：启用盒子内主题时自动静默挂起原生 <style id="custom-style">，
 *    停用即恢复，杜绝双份 CSS 渲染，绝不与第三方 CSS 编辑器插件打架。
 * 2. 完整解析 SillyTavern 美化 .json（支持一次多选导入）：
 *    自动同步配色、字号、聊天气泡宽度、模糊基准、计时器/楼层/Token/时间戳开关与 custom_css。
 * 3. 毛玻璃流畅度滑块（0% ~ 100%）：
 *    实时缩放任意作者 CSS 中的 backdrop-filter 模糊半径，拉到 0% 彻底释放手机 GPU 模糊开销，
 *    同时 100% 保持原版配色、边框、排版与所有伪元素。
 * 4. 高楼层离屏真休眠（content-visibility: hidden + 锁高）+ 全局 :has() 自动转译。
 */
(function () {
    'use strict';

    const EXT_KEY = 'st_theme_box_v2';
    const DB_NAME = 'STThemeBoxDB_v2';
    const DB_STORE = 'themes';
    const DB_VERSION = 1;
    const STYLE_LINK_ID = 'sttb-box-theme-css';
    const VARS_STYLE_ID = 'sttb-box-theme-vars';

    // 需要从美化 JSON 同步的酒馆基础参数白名单（绝不包含 custom_css）
    const SYNC_SETTINGS_KEYS = [
        'blur_strength',
        'main_text_color',
        'italics_text_color',
        'underline_text_color',
        'quote_text_color',
        'blur_tint_color',
        'chat_tint_color',
        'user_mes_blur_tint_color',
        'bot_mes_blur_tint_color',
        'shadow_color',
        'shadow_width',
        'border_color',
        'font_scale',
        'fast_ui_mode',
        'waifuMode',
        'avatar_style',
        'chat_display',
        'toastr_position',
        'noShadows',
        'chat_width',
        'timer_enabled',
        'timestamps_enabled',
        'timestamp_model_icon',
        'mesIDDisplay_enabled',
        'hideChatAvatars_enabled',
        'message_token_count_enabled',
        'expand_message_actions',
        'reduced_motion',
        'compact_input_area',
        'show_swipe_num_all_messages',
    ];

    const DEFAULT_SETTINGS = {
        activeThemeId: null,       // 当前生效的盒子主题 ID
        blurScalePercent: 50,      // 毛玻璃流畅度滑块：0 ~ 100（默认 50% 兼顾清透与流畅）
        enableOffscreenSleep: true,// 高楼层离屏真休眠
        enableMobileOpt: true,     // 移动端滤镜减负 + :has() 自动转译 + 防滚动重绘
        syncThemeParams: true,     // 导入/切换时自动同步 JSON 里的配色与开关参数
        nativeSnapshot: null,      // 启用前备份的酒馆基础参数（停用时还原）
    };

    let state = {
        settings: { ...DEFAULT_SETTINGS },
        themes: [],
        blobUrl: null,
        observer: null,
        chatMutationObserver: null,
        nativeStyleObserver: null,
        scrollTimer: null,
        rewrittenHasCount: 0,
        scaledBlurCount: 0,
        sleepingCount: 0,
        totalMesCount: 0,
    };

    // =========================================================================
    // 工具函数 & SillyTavern 上下文
    // =========================================================================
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
            const raw = localStorage.getItem(EXT_KEY);
            if (raw) {
                state.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
            }
        } catch (e) {
            state.settings = { ...DEFAULT_SETTINGS };
        }
    }

    function saveSettings() {
        try {
            localStorage.setItem(EXT_KEY, JSON.stringify(state.settings));
        } catch (e) {}
    }

    // =========================================================================
    // 1. IndexedDB 独立仓库（完全存放在用户本地浏览器，0 占用 GitHub）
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
                const list = req.result || [];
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
    // 2. 无损挂起/恢复酒馆原生 <style id="custom-style">（彻底不碰原生文本框）
    // =========================================================================
    function setNativeStyleSuspended(suspended) {
        const nativeStyle = document.getElementById('custom-style');
        if (nativeStyle) {
            nativeStyle.disabled = Boolean(suspended);
            if (nativeStyle.sheet) {
                nativeStyle.sheet.disabled = Boolean(suspended);
            }
        }
    }

    function watchNativeStyleTag() {
        if (state.nativeStyleObserver) state.nativeStyleObserver.disconnect();
        // 防止酒馆内部刷新重写 <style id="custom-style"> 时重新激活双份样式
        state.nativeStyleObserver = new MutationObserver(() => {
            if (state.settings.activeThemeId) {
                setNativeStyleSuspended(true);
            }
        });
        state.nativeStyleObserver.observe(document.head, { childList: true, subtree: true });
    }

    // =========================================================================
    // 3. 自动同步 JSON 里的配色、字号、气泡宽度与开关参数
    // =========================================================================
    function buildThemeVarsCSS(meta) {
        if (!meta || typeof meta !== 'object') return '';
        const rules = [];
        const map = {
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
        for (const [jsonKey, cssVar] of Object.entries(map)) {
            if (meta[jsonKey]) {
                rules.push(`    ${cssVar}: ${meta[jsonKey]};`);
            }
        }
        if (typeof meta.blur_strength === 'number') {
            rules.push(`    --blurStrength: calc(${meta.blur_strength} * var(--sttb-blur-scale, 1));`);
        }
        if (typeof meta.shadow_width === 'number') {
            rules.push(`    --shadowWidth: ${meta.shadow_width};`);
        }
        if (typeof meta.font_scale === 'number') {
            rules.push(`    --mainFontSize: calc(15px * ${meta.font_scale});`);
        }
        if (typeof meta.chat_width === 'number') {
            rules.push(`    --sheldWidth: ${meta.chat_width}vw;`);
        }
        if (!rules.length) return '';
        return `:root {\n${rules.join('\n')}\n}`;
    }

    function applyThemeParamsToST(meta) {
        if (!state.settings.syncThemeParams || !meta) return;

        // 1) 通过独立 <style> 注入 :root 配色与尺寸变量（立竿见影且随时可撤回）
        let varsStyle = document.getElementById(VARS_STYLE_ID);
        if (!varsStyle) {
            varsStyle = document.createElement('style');
            varsStyle.id = VARS_STYLE_ID;
            document.head.appendChild(varsStyle);
        }
        varsStyle.textContent = buildThemeVarsCSS(meta);

        // 2) 同步酒馆基础开关（楼层号、Token 计数、计时器、时间戳、气泡模式等）
        const ctx = getSTContext();
        if (!ctx || !ctx.powerUserSettings) return;
        const pus = ctx.powerUserSettings;

        // 首次启用盒子主题时备份用户原本的基础设置，停用时可还原
        if (!state.settings.nativeSnapshot) {
            const snap = {};
            SYNC_SETTINGS_KEYS.forEach((k) => {
                if (k in pus) snap[k] = pus[k];
            });
            state.settings.nativeSnapshot = snap;
            saveSettings();
        }

        const domToggleMap = {
            fast_ui_mode: 'no-blur',
            noShadows: 'no-shadows',
            compact_input_area: 'compact_input_area',
            reduced_motion: 'reduced_motion',
            waifuMode: 'waifuMode',
            hideChatAvatars_enabled: 'hideChatAvatars',
            mesIDDisplay_enabled: 'mesIDDisplay',
            message_token_count_enabled: 'message_token_count',
            timer_enabled: 'mes_timer',
            timestamps_enabled: 'timestamps',
        };

        SYNC_SETTINGS_KEYS.forEach((k) => {
            if (meta[k] !== undefined) {
                pus[k] = meta[k];
            }
        });

        // 同步常见的 body 类名，让气泡样式/无阴影/楼层/Token 立刻生效
        if (typeof meta.noShadows === 'boolean') {
            document.body.classList.toggle('no-shadows', meta.noShadows);
        }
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
        if (typeof meta.compact_input_area === 'boolean') {
            document.body.classList.toggle('compact_input_area', meta.compact_input_area);
        }
        if (typeof meta.hideChatAvatars_enabled === 'boolean') {
            document.body.classList.toggle('hideChatAvatars', meta.hideChatAvatars_enabled);
        }

        // 同步复选框 UI（如果面板已渲染）
        const checkboxIds = {
            timer_enabled: 'timer_enabled',
            timestamps_enabled: 'timestamps_enabled',
            mesIDDisplay_enabled: 'mesIDDisplay_enabled',
            message_token_count_enabled: 'message_token_count_enabled',
            hideChatAvatars_enabled: 'hideChatAvatars_enabled',
            noShadows: 'noShadows',
            compact_input_area: 'compact_input_area',
        };
        for (const [key, domId] of Object.entries(checkboxIds)) {
            if (typeof meta[key] === 'boolean') {
                const el = document.getElementById(domId);
                if (el && el.type === 'checkbox' && el.checked !== meta[key]) {
                    el.checked = meta[key];
                }
            }
        }
    }

    function clearThemeVarsAndRestoreSnapshot() {
        const varsStyle = document.getElementById(VARS_STYLE_ID);
        if (varsStyle) varsStyle.remove();

        const ctx = getSTContext();
        if (ctx && ctx.powerUserSettings && state.settings.nativeSnapshot) {
            const snap = state.settings.nativeSnapshot;
            Object.keys(snap).forEach((k) => {
                ctx.powerUserSettings[k] = snap[k];
            });
            state.settings.nativeSnapshot = null;
            saveSettings();
        }
    }

    // =========================================================================
    // 4. CSS 编译器：自动注入毛玻璃缩放因子 + 转译全局 :has() + 移动端减负
    // =========================================================================
    function scaleBackdropBlurInCSS(css) {
        let count = 0;
        // 精确扫描 backdrop-filter / -webkit-backdrop-filter 里的 blur(...) 并乘以 --sttb-blur-scale
        const out = css.replace(
            /((?:-webkit-)?backdrop-filter\s*:\s*)([^;{}]+)/gi,
            (fullMatch, prefix, valuePart) => {
                let val = valuePart;

                // 移动端优化开启时，移除附加的 saturate(...) 滤镜减少 GPU 合成通道
                if (state.settings.enableMobileOpt) {
                    val = val.replace(/\s+saturate\([^)]*\)/gi, '');
                }

                // 将 blur(<expr>) 改写为 blur(calc((<expr>) * var(--sttb-blur-scale, 1)))
                // 支持嵌套括号（例如 blur(var(--ca-blur)) 或 blur(calc(...))）
                let result = '';
                let i = 0;
                const lower = val.toLowerCase();
                while (i < val.length) {
                    const idx = lower.indexOf('blur(', i);
                    if (idx === -1) {
                        result += val.slice(i);
                        break;
                    }
                    result += val.slice(i, idx);
                    let depth = 0;
                    let j = idx + 4; // 指向 '('
                    for (; j < val.length; j++) {
                        if (val[j] === '(') depth++;
                        else if (val[j] === ')') {
                            depth--;
                            if (depth === 0) break;
                        }
                    }
                    const inner = val.slice(idx + 5, j).trim();
                    if (inner && inner !== '0' && inner !== '0px') {
                        // 如果里面已经是 calc(...)，直接去掉外层 calc 关键词套一层乘法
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
                css = css.replace(re, () => {
                    rewriteCount++;
                    return 'body.sttb-generating';
                });
            });

            css = css.replace(/body:has\(\s*\.drawer-icon\.openIcon\s*\)/gi, () => {
                rewriteCount++;
                return 'body.sttb-drawer-open';
            });

            // 解除阻止高楼层离屏虚拟化的强制声明
            css = css.replace(/content-visibility\s*:\s*visible\s*!important\s*;?/gi, '');
        }

        state.rewrittenHasCount = rewriteCount;
        css = scaleBackdropBlurInCSS(css);
        return css;
    }

    function injectThemeCSS(rawCss) {
        removeInjectedCSS();
        if (!rawCss) return;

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

    // 实时更新毛玻璃滑块（无需重新编译 CSS，拖动即生效）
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
            if (event_types.GENERATION_STARTED) {
                eventSource.on(event_types.GENERATION_STARTED, () => document.body.classList.add('sttb-generating'));
            }
            if (event_types.GENERATION_ENDED) {
                eventSource.on(event_types.GENERATION_ENDED, () => document.body.classList.remove('sttb-generating'));
            }
            if (event_types.CHAT_CHANGED) {
                eventSource.on(event_types.CHAT_CHANGED, () => {
                    setTimeout(() => {
                        refreshChatOptimization();
                        updatePanelStatus();
                    }, 200);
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
        if (state.observer) {
            state.observer.disconnect();
            state.observer = null;
        }
        document.querySelectorAll('#chat .mes.sttb-offscreen').forEach(wakeMes);
        state.sleepingCount = 0;
    }

    function setupOffscreenObserver() {
        teardownOffscreenObserver();
        if (!state.settings.enableOffscreenSleep) {
            recountSleepStats();
            updatePanelStatus();
            return;
        }

        const chat = document.getElementById('chat');
        if (!chat) return;

        state.observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const el = entry.target;
                    if (entry.isIntersecting) wakeMes(el);
                    else sleepMes(el);
                }
                recountSleepStats();
                updatePanelStatus();
            },
            {
                root: null,
                rootMargin: '650px 0px 650px 0px',
                threshold: 0,
            }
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
            if (added) {
                recountSleepStats();
                updatePanelStatus();
            }
        });
        state.chatMutationObserver.observe(chat, { childList: true });

        chat.removeEventListener('scroll', onChatScroll);
        chat.addEventListener('scroll', onChatScroll, { passive: true });
    }

    function onChatScroll() {
        if (!state.settings.enableMobileOpt) return;
        document.body.classList.add('sttb-scrolling');
        clearTimeout(state.scrollTimer);
        state.scrollTimer = setTimeout(() => {
            document.body.classList.remove('sttb-scrolling');
        }, 150);
    }

    // =========================================================================
    // 6. 主题应用与多选 JSON 导入 / 导出
    // =========================================================================
    async function applyActiveTheme() {
        document.body.classList.toggle('sttb-mobile-opt', Boolean(state.settings.enableMobileOpt));
        applyBlurScale();

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (theme) {
            setNativeStyleSuspended(true);
            applyThemeParamsToST(theme.meta);
            injectThemeCSS(theme.custom_css);
            setTimeout(() => {
                setNativeStyleSuspended(true);
                refreshChatOptimization();
                updatePanelStatus();
            }, 100);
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
        let lastImportedId = null;

        for (const file of files) {
            try {
                const text = await file.text();
                const json = JSON.parse(text);
                const css = typeof json.custom_css === 'string' ? json.custom_css : '';
                if (!css.trim()) {
                    notify(`《${file.name}》里没有找到 custom_css，已跳过。`, 'warning');
                    continue;
                }

                const meta = {};
                SYNC_SETTINGS_KEYS.forEach((k) => {
                    if (json[k] !== undefined) meta[k] = json[k];
                });

                const name = json.name || file.name.replace(/\.json$/i, '') || '未命名美化';
                const sizeKB = (new Blob([css]).size / 1024).toFixed(1);
                const item = {
                    id: `box_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    name,
                    custom_css: css,
                    meta,
                    rawJson: json,
                    sizeKB,
                    updatedAt: Date.now(),
                };

                await dbPutTheme(item);
                lastImportedId = item.id;
                successCount++;
            } catch (e) {
                notify(`导入《${file.name}》失败：${e.message}`, 'error');
            }
        }

        if (successCount > 0) {
            state.themes = await dbGetAllThemes();
            state.settings.activeThemeId = lastImportedId;
            saveSettings();
            await applyActiveTheme();
            renderThemeList();
            notify(`已成功导入 ${successCount} 套美化并自动启用，原生 CSS 框无需任何操作！`, 'success');
        }
    }

    function exportThemeJSON(theme) {
        const payload = theme.rawJson
            ? { ...theme.rawJson, name: theme.name, custom_css: theme.custom_css }
            : { name: theme.name, ...(theme.meta || {}), custom_css: theme.custom_css };
        const blob = new Blob([JSON.stringify(payload, null, 4)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${theme.name}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // =========================================================================
    // 7. 构建美化盒子 v2.0 面板
    // =========================================================================
    function getBlurLabel(pct) {
        if (pct === 0) return '0%（柔光无模糊·极速满帧）';
        if (pct <= 40) return `${pct}%（轻雾流畅·推荐手机）`;
        if (pct <= 75) return `${pct}%（均衡毛玻璃）`;
        return `${pct}%（原版实景模糊）`;
    }

    function updatePanelStatus() {
        const statusEl = document.getElementById('sttb_status_text');
        const badgeEl = document.getElementById('sttb_status_badge');
        if (!statusEl || !badgeEl) return;

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (theme) {
            badgeEl.textContent = '独立运行中';
            statusEl.innerHTML =
                `当前美化：<strong>${theme.name}</strong>（${theme.sizeKB} KB）<br>` +
                `原生 CSS 已自动静默隔离 ｜ 离屏休眠：<strong>${state.sleepingCount}</strong>/${state.totalMesCount} 层`;
        } else {
            badgeEl.textContent = '待机中';
            statusEl.innerHTML =
                `盒子未启用主题（当前使用酒馆默认外观）<br>` +
                `点击下方「导入美化 JSON」即可直接体验`;
        }
    }

    function renderThemeList() {
        const listEl = document.getElementById('sttb_theme_list');
        const countEl = document.getElementById('sttb_theme_count');
        if (!listEl) return;
        if (countEl) countEl.textContent = `共 ${state.themes.length} 套`;

        if (!state.themes.length) {
            listEl.innerHTML = `<div class="sttb-hint">盒子还是空的。点上方「导入美化 JSON」，直接把作者发的 .json 文件选进来就能用，不用再碰酒馆的自定义 CSS 框。</div>`;
            return;
        }

        listEl.innerHTML = '';
        state.themes.forEach((t) => {
            const isActive = t.id === state.settings.activeThemeId;
            const row = document.createElement('div');
            row.className = `sttb-theme-item${isActive ? ' active' : ''}`;
            row.innerHTML = `
                <div class="sttb-theme-meta">
                    <span class="sttb-theme-name">${t.name}</span>
                    <span class="sttb-theme-sub">${t.sizeKB} KB · ${isActive ? '生效中' : '本地已存'}</span>
                </div>
                <div class="sttb-theme-actions">
                    <button class="menu_button sttb-mini-btn" data-act="toggle">${isActive ? '停用' : '启用'}</button>
                    <button class="menu_button sttb-mini-btn" data-act="export">导出</button>
                    <button class="menu_button sttb-mini-btn" data-act="delete">删</button>
                </div>
            `;

            row.querySelector('[data-act="toggle"]').addEventListener('click', async () => {
                state.settings.activeThemeId = isActive ? null : t.id;
                saveSettings();
                await applyActiveTheme();
                renderThemeList();
            });

            row.querySelector('[data-act="export"]').addEventListener('click', () => exportThemeJSON(t));

            row.querySelector('[data-act="delete"]').addEventListener('click', async () => {
                await dbDeleteTheme(t.id);
                state.themes = await dbGetAllThemes();
                if (state.settings.activeThemeId === t.id) {
                    state.settings.activeThemeId = null;
                    saveSettings();
                    await applyActiveTheme();
                }
                renderThemeList();
                notify(`已删除《${t.name}》`, 'info');
            });

            listEl.appendChild(row);
        });
    }

    function mountSettingsUI() {
        const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (!container || document.getElementById('sttb_settings_panel')) return;

        const html = `
        <div id="sttb_settings_panel" class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>美化盒子 (Theme Box v2.0)</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="sttb-card">
                    <div class="sttb-status-bar">
                        <div id="sttb_status_text">初始化中…</div>
                        <span id="sttb_status_badge" class="sttb-badge">待机中</span>
                    </div>

                    <div class="sttb-primary-actions">
                        <button id="sttb_btn_import_json" class="menu_button">导入美化 JSON（支持多选）</button>
                        <input id="sttb_file_input" type="file" accept=".json" multiple style="display:none;" />
                    </div>

                    <div class="sttb-slider-box">
                        <div class="sttb-slider-header">
                            <span>毛玻璃流畅度调节</span>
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
                            <span>高楼层离屏真休眠（防越聊越卡）</span>
                            <input id="sttb_chk_sleep" type="checkbox" />
                        </label>
                        <label class="sttb-toggle-row">
                            <span>移动端流畅优化（转译 :has / 去重绘）</span>
                            <input id="sttb_chk_mobile_opt" type="checkbox" />
                        </label>
                        <label class="sttb-toggle-row">
                            <span>切换美化时自动同步配色与开关参数</span>
                            <input id="sttb_chk_sync_params" type="checkbox" />
                        </label>
                    </div>

                    <div class="sttb-section-title">
                        <span>我的本地美化库</span>
                        <span id="sttb_theme_count">共 0 套</span>
                    </div>
                    <div id="sttb_theme_list" class="sttb-theme-list"></div>

                    <div class="sttb-hint">
                        所有导入的美化仅保存在你当前设备的本地浏览器里，不会上传网络，也不碰酒馆原生的「自定义 CSS」框。手机卡顿时把上方毛玻璃滑块往左拉即可立刻丝滑。
                    </div>
                </div>
            </div>
        </div>
        `;

        container.insertAdjacentHTML('beforeend', html);

        // 导入按钮
        const fileInput = document.getElementById('sttb_file_input');
        document.getElementById('sttb_btn_import_json').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files.length) {
                importThemeJSONFiles(e.target.files);
            }
            fileInput.value = '';
        });

        // 毛玻璃滑块（实时拖动即时生效）
        const blurSlider = document.getElementById('sttb_blur_slider');
        const blurVal = document.getElementById('sttb_blur_val');
        blurSlider.value = state.settings.blurScalePercent;
        blurVal.textContent = getBlurLabel(state.settings.blurScalePercent);

        blurSlider.addEventListener('input', () => {
            const pct = Number(blurSlider.value);
            state.settings.blurScalePercent = pct;
            blurVal.textContent = getBlurLabel(pct);
            applyBlurScale();
        });
        blurSlider.addEventListener('change', () => saveSettings());

        // 细分开关
        const chkSleep = document.getElementById('sttb_chk_sleep');
        const chkMobileOpt = document.getElementById('sttb_chk_mobile_opt');
        const chkSyncParams = document.getElementById('sttb_chk_sync_params');

        chkSleep.checked = state.settings.enableOffscreenSleep;
        chkMobileOpt.checked = state.settings.enableMobileOpt;
        chkSyncParams.checked = state.settings.syncThemeParams;

        chkSleep.addEventListener('change', () => {
            state.settings.enableOffscreenSleep = chkSleep.checked;
            saveSettings();
            setupOffscreenObserver();
        });
        chkMobileOpt.addEventListener('change', async () => {
            state.settings.enableMobileOpt = chkMobileOpt.checked;
            saveSettings();
            await applyActiveTheme();
        });
        chkSyncParams.addEventListener('change', async () => {
            state.settings.syncThemeParams = chkSyncParams.checked;
            saveSettings();
            await applyActiveTheme();
        });

        renderThemeList();
        updatePanelStatus();
    }

    // =========================================================================
    // 8. 初始化入口
    // =========================================================================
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
