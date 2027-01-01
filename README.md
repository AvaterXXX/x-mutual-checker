# 互关检测助手 for X

一个 Chrome / Edge / Brave 扩展，用来查看 X（Twitter）上**谁取关了你**和**谁没回关你**，支持筛选蓝V与分批取关。

> 本仓库基于原项目 [lonly2010/x-mutual-checker](https://github.com/lonly2010/x-mutual-checker) 修改，非 X 官方产品。
> **本分支新增**：适配 X 新版 `x-web` 前端、记录「未回关第 N 天」、区分「已回关」与回关后再取关。

## 安装

1. 下载本仓库（点击右上角 **Code → Download ZIP** 并解压）。
2. 打开浏览器扩展页 `chrome://extensions`（Edge 为 `edge://extensions`），开启**开发者模式**。
3. 点击**加载已解压的扩展程序**，选择解压目录里的**内层 `x-mutual-checker` 文件夹**（含 `manifest.json` 的那一层）。
   - Windows / Mac / Linux 也可以直接运行根目录的 `安装-Windows.bat`、`安装-Mac.command` 或 `安装-Linux.sh` 引导安装。
4. 将工具栏里的「互关检测助手 for X」固定，安装后不要删除或移动该文件夹。

<details>
<summary>也可以先装 Chrome 应用商店原版，再覆盖文件</summary>

1. 先安装[商店原版](https://chromewebstore.google.com/detail/daijmhpcfmlgjmohmdjacdbcdedacmfo)。
2. 用本仓库内层 `x-mutual-checker` 里的 `manifest.json`、`content.js`、`content.css`、`follow-age.js`、`inject.js`、`background.js` 覆盖商店扩展目录中的同名文件。
3. 在 `chrome://extensions` 点刷新，再刷新 `x.com`（若提示扩展已损坏或商店自动更新覆盖，改用上面的开发者模式加载即可）。

</details>

## 使用

1. 打开并登录 `x.com`，点击浏览器工具栏上的插件图标开启（图标显示「开」）。
2. 点击页面右下角浮窗 → **开始扫描**。
   - **首次扫描**会建立当前互关基线；之后再次扫描，才会在「取关了我」列出新取关你的账号。
   - **未回关**首次扫描即可查看，并记录每个账号的「未回关第 N 天」；对方回关后会移入「已回关」。
3. 按需筛选（默认「仅蓝V」，可取消勾选看全部），支持单人取关、勾选批量取关、忽略或导出 CSV。

## 主要功能

- **取关了我**：区分「真的取关」与「账号异常（受限 / 关注数为 0）」。
- **未回关 / 已回关**：自动追踪未回关天数和后续回关记录。
- **悬停资料卡**：悬停头像或用户名可看简介、粉丝数及共同关注。
- **纯本地存储**：所有扫描结果仅保存在本机浏览器（`chrome.storage.local`），不上传任何外部服务器，详见 [PRIVACY.md](PRIVACY.md)。

## 注意事项

- **防风控**：扫描本身风险很低，但短时间大量取关容易触发 X 风控。建议每天取关不超过 50–100 个，不要一次全选，出现限流立即暂停。批量取关间隔默认 3–7 秒，可在 `x-mutual-checker/content.js` 顶部调整 `DELAY_MIN` / `DELAY_MAX`。
- **更新**：用新代码覆盖内层 `x-mutual-checker` 文件夹，在 `chrome://extensions` 点刷新，再刷新 `x.com` 即可。
