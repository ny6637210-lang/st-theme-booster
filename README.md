# 美化无损加速舱 (ST Theme Booster)

专为 SillyTavern 美化用户与复杂伪元素/毛玻璃主题设计的**无损托管加速扩展**。
无需修改原作者任何一行 CSS 代码，也不占用 `.mes` / `.mes_block` 的 `::before` 与 `::after` 伪元素。

## 核心特性
1. **外置托管大体积 CSS**：把 80KB+ 的美化代码存入浏览器 `IndexedDB`，自动清空原生 `#custom_css` 框，并用 `Blob URL` 注入样式，打开外观抽屉与保存设置不再卡顿。
2. **视口外安全休眠**：自动休眠屏幕外超过 450px 的历史消息（关闭离屏毛玻璃、阴影与动画，并锁定高度防滚动条跳动），屏内消息 100% 保持原样。
3. **静态壁纸预模糊替身**：用离屏 Canvas 一次性烘焙模糊壁纸，替代气泡的实时 `backdrop-filter`。若外链图床不支持跨域（CORS），自动无感降级为视口休眠，绝不黑屏或错位。
4. **高频 `:has()` 自动转译**：自动把 `body:has(#send_but...)`、`body:has(.drawer-icon.openIcon)` 转译为事件驱动的轻量类名，大幅降低 AI 流式吐字时的卡顿。
5. **小白三档切换**：无损加速（默认）/ 极速流畅 / 原版直出，随时可一键还原回原生 CSS 框。

## 安装方法

### 方式一：本地手动安装（自己先测试）
1. 解压 `st-theme-booster.zip`，得到 `st-theme-booster` 文件夹（确保里面直接包含 `manifest.json`、`index.js`、`style.css`）。
2. 将整个 `st-theme-booster` 文件夹放进 SillyTavern 目录的第三方扩展路径：
   `SillyTavern/data/default-user/extensions/st-theme-booster`
   （如果是旧版或全局安装，放在 `SillyTavern/public/scripts/extensions/third-party/st-theme-booster`）
3. 重启 SillyTavern 或刷新网页即可在「扩展」抽屉中看到 **美化无损加速舱 (Theme Booster)**。

### 方式二：上传 GitHub 供小白用户一键安装（推荐分发）
1. 在 GitHub 新建一个公开仓库（例如 `st-theme-booster`）。
2. 将解压后的 `manifest.json`、`index.js`、`style.css`、`README.md` 直接上传到仓库根目录。
3. 小白用户只需在酒馆点击「扩展」→「安装扩展」→ 粘贴你的 GitHub 仓库链接，点安装即可。

## 小白使用步骤
1. 像平时一样在酒馆里导入并选好自己喜欢的美化主题（这样配色、字号、气泡宽度等基础参数会自动生效）。
2. 打开「扩展」抽屉 → 展开 **美化无损加速舱 (Theme Booster)**。
3. 点击 **「一键托管当前美化」**（或者直接点 **「导入美化 JSON」**）。
4. 之后即可保持「无损加速」畅聊；如果手机配置较低或聊到几百楼，可以切到「极速流畅」。
