/**
 * 美化无损加速舱 (ST Theme Booster) v1.1.0
 *
 * v1.1.0 核心修复与升级：
 * 1. 彻底移除导致毛玻璃变黑/变暗的替身层，100% 还原原作者清透毛玻璃色彩
 * 2. 升级为真正的高楼层离屏虚拟化休眠（root: null + 锁高 + content-visibility: hidden），
 *    直接释放屏幕外几十/几百层楼的 GPU 显存，解决“楼层一高就极卡”问题
 * 3. 强力清空酒馆原生 #custom_css、powerUserSettings.custom_css 与 <style id="custom-style">，
 *    彻底杜绝“原生 CSS 与托管 CSS 同时跑两遍”导致的双倍卡顿
 * 4. 编译时自动优化手机端极耗性能的 saturate() 多重滤镜与 background-attachment: fixed
 */
(function () {
    'use strict';

    const EXT_KEY = 'st_theme_booster';
    const DB_NAME = 'STThemeBoosterDB';
    const DB_STORE = 'themes';
    const DB_VERSION = 1;
    const STYLE_LINK_ID = 'sttb-injected-theme-css';

    const DEFAULT_SETTINGS = {
        mode: 'lossless',          // 'lossless' | 'turbo' | 'native'
        activeThemeId: null,       // 当前托管生效的主题 ID
        enableOffscreenSleep: true,// 高楼层离屏真休眠
        enableHasRewrite: true,    // 自动转译全局 body:has(...)
        enableMobileBlurOpt: true, // 优化手机端毛玻璃滤镜与固定背景重绘
    };

    let state = {
        settings: { ...DEFAULT_SETTINGS },
        themes: [],
        blobUrl: null,
        observer: null,
        chatMutationObserver: null,
        scrollTimer: null,
        rewrittenHasCount: 0,
        sleepingCount: 0,
        totalMesCount: 0,
    };

    // =========================================================================
    // 工具函数 & SillyTavern 上下文安全获取
    // =========================================================================
    function getSTContext() {
        try {
            if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
                return window.SillyTavern.getContext();
            }
        } catch (e) {
            console.warn('[ThemeBooster] getContext 异常:', e);
        }
        return null;
    }

    function notify(msg, type = 'info') {
        if (window.toastr && typeof window.toastr[type] === 'function') {
            window.toastr[type](msg, '美化无损加速舱');
        } else {
            console.log(`[ThemeBooster][${type}] ${msg}`);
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
        } catch (e) {
            console.warn('[ThemeBooster] 保存设置失败:', e);
        }
    }

    // =========================================================================
    // 1. IndexedDB 独立美化仓库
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
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    }

    async function dbPutTheme(themeObj) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, 'readwrite');
            tx.objectStore(DB_STORE).put(themeObj);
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
    // 2. CSS 轻量无损编译（转译 :has() + 消除移动端 GPU 双倍滤镜开销）
    // =========================================================================
    function compileCSS(rawCss) {
        let css = rawCss || '';
        let rewriteCount = 0;

        if (state.settings.mode !== 'native' && state.settings.enableHasRewrite) {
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
        }

        if (state.settings.mode !== 'native' && state.settings.enableMobileBlurOpt) {
            // 去掉 backdrop-filter 后面附加的 saturate(...)，手机 GPU 可减少一半合成通道，颜色几乎无差异
            css = css.replace(
                /(backdrop-filter\s*:\s*blur\([^)]+\))\s+saturate\([^)]+\)/gi,
                '$1'
            );
            // 去掉强制阻止离屏虚拟化的 content-visibility: visible !important
            css = css.replace(/content-visibility\s*:\s*visible\s*!important\s*;?/gi, '');
        }

        state.rewrittenHasCount = rewriteCount;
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

    // 强力清空酒馆原生 #custom_css、powerUserSettings 与 <style id="custom-style">
    // 彻底杜绝“原版 80KB CSS + 插件注入 CSS 同时跑两遍”
    function clearNativeCustomCSS() {
        const ctx = getSTContext();
        if (ctx && ctx.powerUserSettings) {
            ctx.powerUserSettings.custom_css = '';
        }

        const textarea = document.getElementById('custom_css');
        if (textarea) {
            textarea.value = '';
            if (window.jQuery) {
                try {
                    window.jQuery(textarea).val('').trigger('input').trigger('change');
                } catch (e) {}
            } else {
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                textarea.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        // 如果用户装了自定义 CSS 编辑器插件（如 CodeMirror），同步清空其内部样式标签
        const customStyleTag = document.getElementById('custom-style');
        if (customStyleTag) {
            customStyleTag.textContent = '';
        }

        if (ctx && typeof ctx.saveSettingsDebounced === 'function') {
            ctx.saveSettingsDebounced();
        }
    }

    function isNativeCustomCSSStillPresent() {
        const textarea = document.getElementById('custom_css');
        const styleTag = document.getElementById('custom-style');
        const taLen = textarea && textarea.value ? textarea.value.trim().length : 0;
        const stLen = styleTag && styleTag.textContent ? styleTag.textContent.trim().length : 0;
        return taLen > 50 || stLen > 50;
    }

    // 托管期间如果原生 <style id="custom-style"> 仍残留旧代码，自动静默屏蔽防止双倍渲染
    function suppressDuplicateNativeStyleIfHosted() {
        if (!state.settings.activeThemeId) return;
        const styleTag = document.getElementById('custom-style');
        if (styleTag && styleTag.textContent && styleTag.textContent.trim().length > 50) {
            styleTag.textContent = '';
        }
    }

    // =========================================================================
    // 3. 全局状态监听器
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
                eventSource.on(event_types.GENERATION_STARTED, () => {
                    document.body.classList.add('sttb-generating');
                });
            }
            if (event_types.GENERATION_ENDED) {
                eventSource.on(event_types.GENERATION_ENDED, () => {
                    document.body.classList.remove('sttb-generating');
                });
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

    // =========================================================================
    // 4. 高楼层离屏真休眠（root: null 全局视口监听 + 锁高 + content-visibility: hidden）
    // =========================================================================
    function wakeMes(el) {
        if (!el.classList.contains('sttb-offscreen')) return;
        el.classList.remove('sttb-offscreen');
        el.style.height = '';
        el.style.minHeight = '';
    }

    function sleepMes(el) {
        if (el.classList.contains('sttb-offscreen')) return;
        if (el.classList.contains('last_mes')) return;
        // 编辑中或正在操作的消息不休眠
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
        if (state.settings.mode === 'native' || !state.settings.enableOffscreenSleep) {
            recountSleepStats();
            updatePanelStatus();
            return;
        }

        const chat = document.getElementById('chat');
        if (!chat) return;

        // 使用 root: null（浏览器视口），彻底避免手机端 #chat 滚动容器判定异常
        state.observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const el = entry.target;
                    if (entry.isIntersecting) {
                        wakeMes(el);
                    } else {
                        sleepMes(el);
                    }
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

        chat.querySelectorAll('.mes').forEach((mes) => {
            state.observer.observe(mes);
        });
        recountSleepStats();
        updatePanelStatus();
    }

    // =========================================================================
    // 5. 聊天区动态监听
    // =========================================================================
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
        if (state.settings.mode !== 'turbo') return;
        document.body.classList.add('sttb-scrolling');
        clearTimeout(state.scrollTimer);
        state.scrollTimer = setTimeout(() => {
            document.body.classList.remove('sttb-scrolling');
        }, 150);
    }

    // =========================================================================
    // 6. 主题应用、导入、托管与一键还原
    // =========================================================================
    function applyModeClasses() {
        document.body.classList.remove('sttb-mode-lossless', 'sttb-mode-turbo', 'sttb-mode-native');
        document.body.classList.add(`sttb-mode-${state.settings.mode}`);
    }

    async function applyActiveTheme() {
        applyModeClasses();
        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);

        if (theme) {
            suppressDuplicateNativeStyleIfHosted();
            injectThemeCSS(theme.custom_css);
            setTimeout(() => {
                suppressDuplicateNativeStyleIfHosted();
                refreshChatOptimization();
                updatePanelStatus();
            }, 120);
        } else {
            removeInjectedCSS();
            refreshChatOptimization();
            updatePanelStatus();
        }
    }

    async function importThemeFromJSONFile(file) {
        try {
            const text = await file.text();
            const json = JSON.parse(text);
            const css = typeof json.custom_css === 'string' ? json.custom_css : '';
            if (!css.trim()) {
                notify('这个 JSON 文件里没有找到 custom_css 美化代码。', 'warning');
                return;
            }

            const name = json.name || file.name.replace(/\.json$/i, '') || '未命名美化';
            const sizeKB = (new Blob([css]).size / 1024).toFixed(1);
            const item = {
                id: `theme_${Date.now()}`,
                name,
                custom_css: css,
                sizeKB,
                updatedAt: Date.now(),
            };

            await dbPutTheme(item);
            state.themes = await dbGetAllThemes();
            state.settings.activeThemeId = item.id;
            saveSettings();

            clearNativeCustomCSS();
            await applyActiveTheme();
            renderThemeList();
            notify(`已托管《${name}》（${sizeKB} KB），并清空原生 CSS 防止双倍渲染！`, 'success');
        } catch (e) {
            notify(`导入失败：${e.message}`, 'error');
        }
    }

    async function hostCurrentNativeCSS() {
        const ctx = getSTContext();
        const textarea = document.getElementById('custom_css');
        const css = (textarea && textarea.value) || (ctx && ctx.powerUserSettings && ctx.powerUserSettings.custom_css) || '';
        if (!css.trim()) {
            notify('当前原生自定义 CSS 框是空的，请先选好美化或直接点「导入美化 JSON」。', 'warning');
            return;
        }

        const themeSelect = document.getElementById('themes');
        const currentName = themeSelect && themeSelect.value ? themeSelect.value : '当前托管美化';
        const sizeKB = (new Blob([css]).size / 1024).toFixed(1);

        const item = {
            id: `theme_${Date.now()}`,
            name: currentName,
            custom_css: css,
            sizeKB,
            updatedAt: Date.now(),
        };

        await dbPutTheme(item);
        state.themes = await dbGetAllThemes();
        state.settings.activeThemeId = item.id;
        saveSettings();

        clearNativeCustomCSS();
        await applyActiveTheme();
        renderThemeList();
        notify(`已将《${currentName}》（${sizeKB} KB）移入加速舱并清空原生 CSS！`, 'success');
    }

    function restoreActiveToNative() {
        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (!theme) {
            notify('当前没有正在托管的美化。', 'info');
            return;
        }

        const ctx = getSTContext();
        if (ctx && ctx.powerUserSettings) {
            ctx.powerUserSettings.custom_css = theme.custom_css;
        }

        const textarea = document.getElementById('custom_css');
        if (textarea) {
            textarea.value = theme.custom_css;
            if (window.jQuery) {
                try {
                    window.jQuery(textarea).val(theme.custom_css).trigger('input').trigger('change');
                } catch (e) {}
            } else {
                textarea.dispatchEvent(new Event('input', { bubbles: true }));
                textarea.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        state.settings.activeThemeId = null;
        saveSettings();
        removeInjectedCSS();
        renderThemeList();
        updatePanelStatus();
        notify(`已将《${theme.name}》原封不动还原回酒馆原生 CSS 框。`, 'success');
    }

    // =========================================================================
    // 7. 设置面板
    // =========================================================================
    function updatePanelStatus() {
        const statusEl = document.getElementById('sttb_status_text');
        const badgeEl = document.getElementById('sttb_status_badge');
        if (!statusEl || !badgeEl) return;

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        const modeMap = { lossless: '无损加速', turbo: '极速流畅', native: '原版直出' };
        badgeEl.textContent = modeMap[state.settings.mode] || '无损加速';

        const nativeWarn = isNativeCustomCSSStillPresent()
            ? '<span style="color:#c94a38;font-weight:600;">检测到原生框仍有残留，请点「强清原生框」</span>'
            : '原生 CSS 框：已清空减负';

        if (theme) {
            statusEl.innerHTML =
                `正在托管：<strong>${theme.name}</strong>（${theme.sizeKB} KB）<br>` +
                `已休眠离屏楼层：<strong>${state.sleepingCount}</strong> / ${state.totalMesCount} 层 ｜ 转译选择器：${state.rewrittenHasCount} 处<br>` +
                nativeWarn;
        } else {
            statusEl.innerHTML =
                `未托管外置美化（仅运行离屏楼层休眠：${state.sleepingCount}/${state.totalMesCount} 层）`;
        }
    }

    function renderThemeList() {
        const listEl = document.getElementById('sttb_theme_list');
        if (!listEl) return;

        if (!state.themes.length) {
            listEl.innerHTML = `<div class="sttb-hint">仓库里还没有美化。点击上方「一键托管当前美化」或「导入美化 JSON」即可开始。</div>`;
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
                    <span class="sttb-theme-sub">${t.sizeKB} KB · ${isActive ? '生效中' : '已存储'}</span>
                </div>
                <div class="sttb-theme-actions">
                    <button class="menu_button sttb-mini-btn" data-act="toggle">${isActive ? '停用' : '启用'}</button>
                    <button class="menu_button sttb-mini-btn" data-act="delete">删除</button>
                </div>
            `;

            row.querySelector('[data-act="toggle"]').addEventListener('click', async () => {
                state.settings.activeThemeId = isActive ? null : t.id;
                saveSettings();
                if (!isActive) clearNativeCustomCSS();
                await applyActiveTheme();
                renderThemeList();
            });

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
                <b>美化无损加速舱 (Theme Booster v1.1)</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="sttb-card">
                    <div class="sttb-status-bar">
                        <div id="sttb_status_text">初始化中…</div>
                        <span id="sttb_status_badge" class="sttb-badge">无损加速</span>
                    </div>

                    <div class="sttb-mode-group">
                        <button class="menu_button sttb-mode-btn" data-mode="lossless">无损加速</button>
                        <button class="menu_button sttb-mode-btn" data-mode="turbo">极速流畅</button>
                        <button class="menu_button sttb-mode-btn" data-mode="native">原版直出</button>
                    </div>

                    <div class="sttb-btn-row">
                        <button id="sttb_btn_host_current" class="menu_button">一键托管当前美化</button>
                        <button id="sttb_btn_import_json" class="menu_button">导入美化 JSON</button>
                        <button id="sttb_btn_clear_native" class="menu_button">强清原生框</button>
                        <button id="sttb_btn_restore" class="menu_button">还原到原生框</button>
                        <input id="sttb_file_input" type="file" accept=".json" style="display:none;" />
                    </div>

                    <div class="sttb-toggle-list">
                        <label class="sttb-toggle-row">
                            <span>高楼层离屏真休眠（释放屏幕外显存）</span>
                            <input id="sttb_chk_sleep" type="checkbox" />
                        </label>
                        <label class="sttb-toggle-row">
                            <span>移动端毛玻璃轻量优化（去重绘不偏色）</span>
                            <input id="sttb_chk_blur_opt" type="checkbox" />
                        </label>
                        <label class="sttb-toggle-row">
                            <span>自动转译全局 :has() 选择器（防吐字卡顿）</span>
                            <input id="sttb_chk_has" type="checkbox" />
                        </label>
                    </div>

                    <div id="sttb_theme_list" class="sttb-theme-list"></div>

                    <div class="sttb-hint">
                        v1.1 说明：已移除导致毛玻璃变暗的替身层；托管后请确认上方显示「原生 CSS 框：已清空减负」，避免同一份美化同时渲染两遍。
                    </div>
                </div>
            </div>
        </div>
        `;

        container.insertAdjacentHTML('beforeend', html);

        const modeBtns = container.querySelectorAll('.sttb-mode-btn');
        const refreshModeButtons = () => {
            modeBtns.forEach((b) => b.classList.toggle('active', b.dataset.mode === state.settings.mode));
        };
        modeBtns.forEach((btn) => {
            btn.addEventListener('click', async () => {
                state.settings.mode = btn.dataset.mode;
                saveSettings();
                refreshModeButtons();
                await applyActiveTheme();
            });
        });
        refreshModeButtons();

        document.getElementById('sttb_btn_host_current').addEventListener('click', hostCurrentNativeCSS);
        document.getElementById('sttb_btn_restore').addEventListener('click', restoreActiveToNative);
        document.getElementById('sttb_btn_clear_native').addEventListener('click', () => {
            clearNativeCustomCSS();
            setTimeout(updatePanelStatus, 150);
            notify('已强力清空酒馆原生自定义 CSS 框！', 'success');
        });

        const fileInput = document.getElementById('sttb_file_input');
        document.getElementById('sttb_btn_import_json').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) importThemeFromJSONFile(file);
            fileInput.value = '';
        });

        const chkSleep = document.getElementById('sttb_chk_sleep');
        const chkBlurOpt = document.getElementById('sttb_chk_blur_opt');
        const chkHas = document.getElementById('sttb_chk_has');

        chkSleep.checked = state.settings.enableOffscreenSleep;
        chkBlurOpt.checked = state.settings.enableMobileBlurOpt;
        chkHas.checked = state.settings.enableHasRewrite;

        chkSleep.addEventListener('change', () => {
            state.settings.enableOffscreenSleep = chkSleep.checked;
            saveSettings();
            setupOffscreenObserver();
        });
        chkBlurOpt.addEventListener('change', async () => {
            state.settings.enableMobileBlurOpt = chkBlurOpt.checked;
            saveSettings();
            await applyActiveTheme();
        });
        chkHas.addEventListener('change', async () => {
            state.settings.enableHasRewrite = chkHas.checked;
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
            console.warn('[ThemeBooster] IndexedDB 初始化失败:', e);
            state.themes = [];
        }

        mountSettingsUI();
        setupStateWatchers();
        await applyActiveTheme();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(init, 400));
    } else {
        setTimeout(init, 400);
    }
})();
