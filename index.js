/**
 * 美化无损加速舱 (ST Theme Booster) v1.0.0
 * 专为小白用户与复杂伪元素/毛玻璃美化设计的无损性能托管插件
 *
 * 核心机制：
 * 1. IndexedDB 独立存储 + Blob URL 注入（清空 #custom_css，彻底解决 80KB+ 美化卡抽屉、卡保存）
 * 2. 视口外安全休眠（IntersectionObserver + 高度锁定，绝不裁剪溢出元素，绝不抢占 ::before/::after）
 * 3. 全局 body:has(...) 自动转译为轻量事件类名（大幅降低流式输出重算开销）
 * 4. 静态壁纸离屏 Canvas 预模糊替身（CORS 不支持时自动降级，零视觉破坏）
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
        enableOffscreenSleep: true,// 视口外气泡休眠
        enableHasRewrite: true,    // 自动转译全局 body:has(...)
        enablePreblur: true,       // 静态壁纸预模糊替身
        preblurRadius: 14,         // 预模糊强度 (px)
    };

    let state = {
        settings: { ...DEFAULT_SETTINGS },
        themes: [],
        blobUrl: null,
        blurredBgUrl: null,
        lastWallpaperSrc: '',
        observer: null,
        chatMutationObserver: null,
        scrollTimer: null,
        preblurStatus: '未启用',
        rewrittenHasCount: 0,
    };

    // =========================================================================
    // 工具函数 & SillyTavern 上下文安全获取（兼容网页版与 TauriTavern）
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
    // 1. IndexedDB 独立美化仓库（摆脱 settings.json 与 #custom_css 体积束缚）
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
    // 2. CSS 轻量无损编译（转译全局 body:has(...) + Blob URL 注入）
    // =========================================================================
    function compileCSS(rawCss) {
        let css = rawCss || '';
        let rewriteCount = 0;

        if (state.settings.mode !== 'native' && state.settings.enableHasRewrite) {
            // 将挂在 body 顶层的生成状态 :has() 转译为轻量类名 body.sttb-generating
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

            // 将挂在 body 顶层的抽屉开启 :has() 转译为轻量类名 body.sttb-drawer-open
            css = css.replace(/body:has\(\s*\.drawer-icon\.openIcon\s*\)/gi, () => {
                rewriteCount++;
                return 'body.sttb-drawer-open';
            });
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

    // 清空酒馆原生 #custom_css，防止 80KB+ 文本拖垮抽屉和 settings.json
    function clearNativeCustomCSS() {
        const textarea = document.getElementById('custom_css');
        if (textarea && textarea.value.trim().length > 0) {
            textarea.value = '';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const ctx = getSTContext();
        if (ctx && typeof ctx.saveSettingsDebounced === 'function') {
            ctx.saveSettingsDebounced();
        }
    }

    // =========================================================================
    // 3. 全局状态监听器（配合 :has() 转译 & 流式生成降载）
    // =========================================================================
    function syncGeneratingState() {
        const sendBut = document.getElementById('send_but');
        const mesStop = document.getElementById('mes_stop');
        const sendHidden = sendBut && (sendBut.style.display === 'none' || getComputedStyle(sendBut).display === 'none');
        const stopVisible = mesStop && (mesStop.style.display && mesStop.style.display !== 'none');
        const isGen = Boolean(sendHidden || stopVisible);
        document.body.classList.toggle('sttb-generating', isGen);
    }

    function syncDrawerState() {
        const hasOpen = Boolean(document.querySelector('#top-settings-holder .drawer-icon.openIcon'));
        document.body.classList.toggle('sttb-drawer-open', hasOpen);
    }

    function setupStateWatchers() {
        // 仅监听极小的固定节点，开销几乎为零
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

        // 结合 ST 原生事件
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
                        refreshPreblurWallpaper();
                    }, 180);
                });
            }
        }

        syncGeneratingState();
        syncDrawerState();
    }

    // =========================================================================
    // 4. 视口外安全休眠（绝不裁剪伪元素/翻页按钮，锁定高度防跳动）
    // =========================================================================
    function teardownOffscreenObserver() {
        if (state.observer) {
            state.observer.disconnect();
            state.observer = null;
        }
        document.querySelectorAll('#chat .mes.sttb-offscreen').forEach((el) => {
            el.classList.remove('sttb-offscreen');
            el.style.minHeight = '';
        });
    }

    function setupOffscreenObserver() {
        teardownOffscreenObserver();
        if (state.settings.mode === 'native' || !state.settings.enableOffscreenSleep) return;

        const chat = document.getElementById('chat');
        if (!chat) return;

        state.observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const el = entry.target;
                    if (entry.isIntersecting) {
                        el.classList.remove('sttb-offscreen');
                        el.style.minHeight = '';
                    } else {
                        // 永远不休眠最后一条正在交互的消息
                        if (el.classList.contains('last_mes')) continue;
                        const h = el.offsetHeight;
                        if (h > 40) {
                            el.style.minHeight = `${h}px`;
                        }
                        el.classList.add('sttb-offscreen');
                    }
                }
            },
            {
                root: chat,
                rootMargin: '450px 0px 450px 0px', // 上下预留 450px 缓冲，滑动时肉眼零闪烁
                threshold: 0,
            }
        );

        chat.querySelectorAll('.mes').forEach((mes) => {
            state.observer.observe(mes);
            attachBlurLayerIfNeeded(mes);
        });
    }

    // =========================================================================
    // 5. 静态壁纸离屏预模糊（不碰伪元素，CORS 失败自动无感降级）
    // =========================================================================
    function extractFirstImageUrl(bgImageValue) {
        if (!bgImageValue || bgImageValue === 'none') return '';
        const match = bgImageValue.match(/url\(["']?([^"')]+)["']?\)/i);
        return match ? match[1] : '';
    }

    function detectCurrentWallpaperUrl() {
        // 优先读取常见自定义背景变量，再回退到 body / #bg1
        const rootStyle = getComputedStyle(document.documentElement);
        const varCandidates = ['--聊天背景图', '--bg-image', '--wallpaper'];
        for (const v of varCandidates) {
            const val = rootStyle.getPropertyValue(v).trim();
            const url = extractFirstImageUrl(val);
            if (url && !url.startsWith('data:image/svg')) return url;
        }
        const bg1 = document.getElementById('bg1');
        if (bg1) {
            const url = extractFirstImageUrl(getComputedStyle(bg1).backgroundImage);
            if (url) return url;
        }
        return extractFirstImageUrl(getComputedStyle(document.body).backgroundImage);
    }

    function generatePreblurredBlob(imgUrl, radiusPx) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
                try {
                    // 降采样到最长边 960px 再模糊，既省内存又顺滑，视觉无差别
                    const maxSide = 960;
                    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
                    const w = Math.max(16, Math.round(img.naturalWidth * scale));
                    const h = Math.max(16, Math.round(img.naturalHeight * scale));

                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) return reject(new Error('Canvas 不可用'));

                    // 稍微放大绘制防止边缘高斯模糊露白
                    const pad = Math.ceil(radiusPx * scale * 2);
                    ctx.filter = `blur(${Math.max(2, Math.round(radiusPx * scale))}px) saturate(135%)`;
                    ctx.drawImage(img, -pad, -pad, w + pad * 2, h + pad * 2);

                    canvas.toBlob(
                        (blob) => {
                            if (!blob) return reject(new Error('toBlob 失败'));
                            resolve(URL.createObjectURL(blob));
                        },
                        'image/jpeg',
                        0.86
                    );
                } catch (err) {
                    reject(err);
                }
            };
            img.onerror = () => reject(new Error('外链图床未开启 CORS 或图片加载失败'));
            img.src = imgUrl;
        });
    }

    function attachBlurLayerIfNeeded(mes) {
        if (!document.body.classList.contains('sttb-preblur-active')) return;
        if (!mes || mes.querySelector(':scope > .sttb-blur-layer')) return;

        // 仅在 .mes 本身未创建独立 z-index 层叠上下文时注入，避免遮盖背景底色
        const cs = getComputedStyle(mes);
        const hasBackdrop = (cs.backdropFilter && cs.backdropFilter !== 'none') ||
                            (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none');
        if (!hasBackdrop && !mes.classList.contains('sttb-has-blur-layer')) return;
        if (cs.zIndex !== 'auto') return;

        const layer = document.createElement('div');
        layer.className = 'sttb-blur-layer';
        layer.setAttribute('aria-hidden', 'true');
        mes.prepend(layer);
        mes.classList.add('sttb-has-blur-layer');
    }

    function clearAllBlurLayers() {
        document.body.classList.remove('sttb-preblur-active');
        document.documentElement.style.removeProperty('--sttb-blurred-bg');
        document.querySelectorAll('.sttb-blur-layer').forEach((n) => n.remove());
        document.querySelectorAll('.sttb-has-blur-layer').forEach((n) => n.classList.remove('sttb-has-blur-layer'));
    }

    async function refreshPreblurWallpaper(force = false) {
        if (state.settings.mode === 'native' || !state.settings.enablePreblur) {
            clearAllBlurLayers();
            state.preblurStatus = '已关闭';
            updatePanelStatus();
            return;
        }

        const url = detectCurrentWallpaperUrl();
        if (!url) {
            clearAllBlurLayers();
            state.preblurStatus = '未检测到静态壁纸（自动保留原版）';
            updatePanelStatus();
            return;
        }

        if (!force && url === state.lastWallpaperSrc && state.blurredBgUrl) {
            document.body.classList.add('sttb-preblur-active');
            document.querySelectorAll('#chat .mes').forEach(attachBlurLayerIfNeeded);
            return;
        }

        try {
            const radius = state.settings.mode === 'turbo' ? 8 : (state.settings.preblurRadius || 14);
            const blobUrl = await generatePreblurredBlob(url, radius);
            if (state.blurredBgUrl) URL.revokeObjectURL(state.blurredBgUrl);
            state.blurredBgUrl = blobUrl;
            state.lastWallpaperSrc = url;

            document.documentElement.style.setProperty('--sttb-blurred-bg', `url("${blobUrl}")`);
            document.body.classList.add('sttb-preblur-active');
            document.querySelectorAll('#chat .mes').forEach(attachBlurLayerIfNeeded);
            state.preblurStatus = '已启用预模糊替身（零实时开销）';
        } catch (err) {
            // 外链图床禁止跨域时，安全降级回视口休眠，绝不黑屏或坏图
            clearAllBlurLayers();
            state.preblurStatus = '图床不支持跨域，已自动降级为视口休眠保护';
        }
        updatePanelStatus();
    }

    // =========================================================================
    // 6. 聊天区动态监听（新消息插入与滚动防抖）
    // =========================================================================
    function refreshChatOptimization() {
        const chat = document.getElementById('chat');
        if (!chat) return;

        setupOffscreenObserver();

        if (state.chatMutationObserver) state.chatMutationObserver.disconnect();
        state.chatMutationObserver = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === 1 && node.classList.contains('mes')) {
                        if (state.observer) state.observer.observe(node);
                        attachBlurLayerIfNeeded(node);
                    }
                }
            }
        });
        state.chatMutationObserver.observe(chat, { childList: true });

        // 极速模式下滚动中临时降载阴影
        chat.removeEventListener('scroll', onChatScroll);
        chat.addEventListener('scroll', onChatScroll, { passive: true });
    }

    function onChatScroll() {
        if (state.settings.mode !== 'turbo') return;
        document.body.classList.add('sttb-scrolling');
        clearTimeout(state.scrollTimer);
        state.scrollTimer = setTimeout(() => {
            document.body.classList.remove('sttb-scrolling');
        }, 160);
    }

    // =========================================================================
    // 7. 主题应用、导入、托管与一键还原
    // =========================================================================
    function applyModeClasses() {
        document.body.classList.remove('sttb-mode-lossless', 'sttb-mode-turbo', 'sttb-mode-native');
        document.body.classList.add(`sttb-mode-${state.settings.mode}`);
    }

    async function applyActiveTheme() {
        applyModeClasses();
        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);

        if (theme) {
            injectThemeCSS(theme.custom_css);
            // 等样式表生效后再检测壁纸和气泡
            setTimeout(() => {
                refreshChatOptimization();
                refreshPreblurWallpaper(true);
                updatePanelStatus();
            }, 120);
        } else {
            removeInjectedCSS();
            refreshChatOptimization();
            refreshPreblurWallpaper(true);
            updatePanelStatus();
        }
    }

    // 导入 .json 主题文件（自动提取 custom_css 存入 IndexedDB，不污染 #custom_css）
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
            notify(`已托管《${name}》（${sizeKB} KB），原版 CSS 框已自动清空减负！`, 'success');
        } catch (e) {
            notify(`导入失败：${e.message}`, 'error');
        }
    }

    // 一键托管当前酒馆正在使用的 #custom_css（最适合小白）
    async function hostCurrentNativeCSS() {
        const textarea = document.getElementById('custom_css');
        const css = textarea ? textarea.value : '';
        if (!css.trim()) {
            notify('当前酒馆原生自定义 CSS 框是空的，请先在外观里选好美化，或直接点「导入美化 JSON」。', 'warning');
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
        notify(`已将《${currentName}》（${sizeKB} KB）移入加速舱托管！`, 'success');
    }

    // 一键还原回酒馆原生 #custom_css（零数据丢失风险）
    function restoreActiveToNative() {
        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        if (!theme) {
            notify('当前没有正在托管的美化。', 'info');
            return;
        }

        const textarea = document.getElementById('custom_css');
        if (textarea) {
            textarea.value = theme.custom_css;
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
        }

        state.settings.activeThemeId = null;
        saveSettings();
        removeInjectedCSS();
        clearAllBlurLayers();
        renderThemeList();
        updatePanelStatus();
        notify(`已将《${theme.name}》原封不动还原回酒馆原生 CSS 框。`, 'success');
    }

    // =========================================================================
    // 8. 构建小白友好的扩展设置面板
    // =========================================================================
    function updatePanelStatus() {
        const statusEl = document.getElementById('sttb_status_text');
        const badgeEl = document.getElementById('sttb_status_badge');
        if (!statusEl || !badgeEl) return;

        const theme = state.themes.find((t) => t.id === state.settings.activeThemeId);
        const modeMap = { lossless: '无损加速', turbo: '极速流畅', native: '原版直出' };
        badgeEl.textContent = modeMap[state.settings.mode] || '无损加速';

        if (theme) {
            statusEl.innerHTML =
                `正在托管：<strong>${theme.name}</strong>（${theme.sizeKB} KB）<br>` +
                `预模糊：${state.preblurStatus} ｜ 已转译高频选择器：${state.rewrittenHasCount} 处`;
        } else {
            statusEl.innerHTML =
                `当前未托管外置美化（仅对现有界面运行视口休眠保护）<br>` +
                `预模糊：${state.preblurStatus}`;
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
                <b>美化无损加速舱 (Theme Booster)</b>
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
                        <button id="sttb_btn_restore" class="menu_button">还原到原生框</button>
                        <input id="sttb_file_input" type="file" accept=".json" style="display:none;" />
                    </div>

                    <div class="sttb-toggle-list">
                        <label class="sttb-toggle-row">
                            <span>视口外气泡安全休眠（防长对话越聊越卡）</span>
                            <input id="sttb_chk_sleep" type="checkbox" />
                        </label>
                        <label class="sttb-toggle-row">
                            <span>静态壁纸预模糊替身（大幅降低毛玻璃掉帧）</span>
                            <input id="sttb_chk_preblur" type="checkbox" />
                        </label>
                        <label class="sttb-toggle-row">
                            <span>自动转译全局 :has() 选择器（防流式吐字卡顿）</span>
                            <input id="sttb_chk_has" type="checkbox" />
                        </label>
                    </div>

                    <div id="sttb_theme_list" class="sttb-theme-list"></div>

                    <div class="sttb-hint">
                        说明：托管后会自动清空酒馆原生「自定义 CSS」框以加速抽屉与保存，原作者的伪元素与排版 100% 保留；如需修改代码可随时点「还原到原生框」。
                    </div>
                </div>
            </div>
        </div>
        `;

        container.insertAdjacentHTML('beforeend', html);

        // 绑定模式切换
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

        // 绑定操作按钮
        document.getElementById('sttb_btn_host_current').addEventListener('click', hostCurrentNativeCSS);
        document.getElementById('sttb_btn_restore').addEventListener('click', restoreActiveToNative);

        const fileInput = document.getElementById('sttb_file_input');
        document.getElementById('sttb_btn_import_json').addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) importThemeFromJSONFile(file);
            fileInput.value = '';
        });

        // 绑定细分开关
        const chkSleep = document.getElementById('sttb_chk_sleep');
        const chkPreblur = document.getElementById('sttb_chk_preblur');
        const chkHas = document.getElementById('sttb_chk_has');

        chkSleep.checked = state.settings.enableOffscreenSleep;
        chkPreblur.checked = state.settings.enablePreblur;
        chkHas.checked = state.settings.enableHasRewrite;

        chkSleep.addEventListener('change', () => {
            state.settings.enableOffscreenSleep = chkSleep.checked;
            saveSettings();
            setupOffscreenObserver();
        });
        chkPreblur.addEventListener('change', () => {
            state.settings.enablePreblur = chkPreblur.checked;
            saveSettings();
            refreshPreblurWallpaper(true);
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
    // 9. 初始化入口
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

    // 兼容 jQuery ready 与普通 DOMContentLoaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(init, 400));
    } else {
        setTimeout(init, 400);
    }
})();
