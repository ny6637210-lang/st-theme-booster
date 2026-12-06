/**
 * 美化盒子 (Theme Box) v2.0.1
 *
 * v2.0.1 关键修复：
 * 修复预设界面、世界书界面、背景面板、角色卡面板与聊天引号文字颜色未还原的问题。
 * 原因：SillyTavern 将 --SmartThemeBodyColor / --SmartThemeBlurTintColor / --SmartThemeQuoteColor
 * 等原生变量直接写在了 <html> 的行内 style 上，优先级高于普通 :root 样式表。
 * 修复：在注入变量时加上 !important 并同步更新 <html> 行内变量（停用时完整还原），
 * 同时同步 fast_ui_mode (body.no-blur) 等界面状态，彻底 100% 还原所有界面配色。
 */
(function () {
    'use strict';

    const EXT_KEY = 'st_theme_box_v2';
    const DB_NAME = 'STThemeBoxDB_v2';
    const DB_STORE = 'themes';
    const DB_VERSION = 1;
    const STYLE_LINK_ID = 'sttb-box-theme-css';
    const VARS_STYLE_ID = 'sttb-box-theme-vars';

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
        blurScalePercent: 50,
        enableOffscreenSleep: true,
        enableMobileOpt: true,
        syncThemeParams: true,
        nativeSnapshot: null,
        nativeInlineVars: null,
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
    // 2. 无损挂起/恢复酒馆原生 <style id="custom-style">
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
        state.nativeStyleObserver = new MutationObserver(() => {
            if (state.settings.activeThemeId) {
                setNativeStyleSuspended(true);
            }
        });
        state.nativeStyleObserver.observe(document.head, { childList: true, subtree: true });
    }

    // =========================================================================
    // 3. 完整同步 JSON 里的所有配色、字号、宽度与界面开关（高优先级覆盖行内变量）
    // =========================================================================
    function collectThemeCssVars(meta) {
        const vars = {};
        if (!meta || typeof meta !== 'object') return vars;

        for (const [jsonKey, cssVar] of Object.entries(COLOR_VAR_MAP)) {
            if (meta[jsonKey]) {
                vars[cssVar] = String(meta[jsonKey]);
            }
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

        // 首次启用时备份 <html> 上原本的行内变量值，停用时可精准还原
        if (!state.settings.nativeInlineVars) {
            const inlineSnap = {};
            Object.keys(vars).forEach((k) => {
                inlineSnap[k] = root.style.getPropertyValue(k);
            });
            state.settings.nativeInlineVars = inlineSnap;
            saveSettings();
        }

        // 1) 直接写入 <html> 行内变量（带 important 优先级），覆盖酒馆原生暗色主题
        const importantRules = [];
        for (const [k, v] of Object.entries(vars)) {
            root.style.setProperty(k, v, 'important');
            importantRules.push(`    ${k}: ${v} !important;`);
        }

        // 2) 同时写入高优先级 <style> 双重兜底，防止酒馆内部重刷行内变量
        let varsStyle = document.getElementById(VARS_STYLE_ID);
        if (!varsStyle) {
            varsStyle = document.createElement('style');
            varsStyle.id = VARS_STYLE_ID;
            document.head.appendChild(varsStyle);
        }
        varsStyle.textContent = importantRules.length
            ? `:root, html, body {\n${importantRules.join('\n')}\n}`
            : '';

        // 3) 同步 body 状态类（fast_ui_mode / noShadows / chat_display / avatar_style 等）
        if (typeof meta.fast_ui_mode === 'boolean') {
            document.body.classList.toggle('no-blur', meta.fast_ui_mode);
        }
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
        if (typeof meta.reduced_motion === 'boolean') {
            document.body.classList.toggle('reduced-motion', meta.reduced_motion);
        }

        // 4) 同步酒馆 powerUserSettings（不写 custom_css）
        const ctx = getSTContext();
        if (!ctx || !ctx.powerUserSettings) return;
        const pus = ctx.powerUserSettings;

        if (!state.settings.nativeSnapshot) {
            const snap = {};
            SYNC_SETTINGS_KEYS.forEach((k) => {
                if (k in pus) snap[k] = pus[k];
            });
            state.settings.nativeSnapshot = snap;
            saveSettings();
        }

        SYNC_SETTINGS_KEYS.forEach((k) => {
            if (meta[k] !== undefined) {
                pus[k] = meta[k];
            }
        });

        const checkboxIds = {
            timer_enabled: 'timer_enabled',
            timestamps_enabled: 'timestamps_enabled',
            mesIDDisplay_enabled: 'mesIDDisplay_enabled',
            message_token_count_enabled: 'message_token_count_enabled',
            hideChatAvatars_enabled: 'hideChatAvatars_enabled',
            noShadows: 'noShadows',
            compact_input_area: 'compact_input_area',
            fast_ui_mode: 'fast_ui_mode',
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
            Object.keys(snap).forEach((k) => {
                ctx.powerUserSettings[k] = snap[k];
            });
            if (typeof snap.fast_ui_mode === 'boolean') {
                document.body.classList.toggle('no-blur', snap.fast_ui_mode);
            }
            state.settings.nativeSnapshot = null;
        }
        saveSettings();
    }

    // =========================================================================
    // 4. CSS 编译器：毛玻璃缩放 + 转译全局 :has() + 移动端减负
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
                    if (idx === -1) {
                        result += val.slice(i);
                        break;
                    }
                    result += val.slice(i, idx);
                    let depth = 0;
                    let j = idx + 4;
                    for (; j < val.length; j++) {
                        if (val[j] === '(') depth++;
                        else if (val[j] === ')') {
                            depth--;
                            if (depth === 0) break;
                        }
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
                css = css.replace(re, () => {
                    rewriteCount++;
                    return 'body.sttb-generating';
                });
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
            notify(`已成功导入 ${successCount} 套美化，全界面配色与样式已自动同步！`, 'success');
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
    // 7. 构建美化盒子 v2.0.1 面板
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
                `全界面配色已同步 ｜ 离屏休眠：<strong>${state.sleepingCount}</strong>/${state.totalMesCount} 层`;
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
                <b>美化盒子 (Theme Box v2.0.1)</b>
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
                        v2.0.1 已修复全界面配色变量优先级问题，预设、世界书、背景与角色卡界面的文字和底色都会 100% 同步还原。
                    </div>
                </div>
            </div>
        </div>
        `;

        container.insertAdjacentHTML('beforeend', html);

        const fileInput = document.getElementById('sttb_file_input');
        document.getElementById('sttb_btn_import_json').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files.length) {
                importThemeJSONFiles(e.target.files);
            }
            fileInput.value = '';
        });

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
