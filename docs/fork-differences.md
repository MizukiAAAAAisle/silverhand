# 本仓库与上游（shiki 线）的差异

> 基准：上游 `stickmy/silverhand`，最新 tag `desktop-v0.5.4` → `97dea97a4`，`main` = `ee9dc261c`。
> 本仓库 `main` = `c70ca42de`（截至 2026-12-02）。差距 **59 个提交（含 merge；不含 merge 为 53）**，其中 **40 个仅改 `apps/android`、48 个至少改到它**。
>
> 基准为上游 `main`（`ee9dc261c`）。计数命令：`git rev-list --count ee9dc261c..HEAD`；`git rev-list --no-merges --count ee9dc261c..HEAD`；`git rev-list --count ee9dc261c..HEAD -- apps/android`。（若以 `desktop-v0.5.4` 的 `97dea97a4` 为基准，则为 60 / 54。）

## 1. Android 原生通知浮层（主要差异）
- **两个长驻 `type=2` 窗口**（banner / toast）替代 WebView 内渲染的提示；普通关闭只摘内容、清票据。
- 手势：两卡跟手、上下滑按本次手指行程判关闭、短拖回弹、只关被拖窗；上拖可越过安全顶边；× 固定右上（48dp）。
- 材质：窗口级背景模糊（API 31+，32px）+ 阴影 + 圆角。**Activity 内 View 方案经评估否决**（需重标定材质，用户 2026-12-01 17:09 决定），非技术上不可行。
- 与 WebView 的留位协议：`--native-banner-offset`，间距 8dp。
- 详见 `docs/android-notice.md`（行为、已验证范围、已知限制）。

## 2. 桌面本地特性（上游没有）
- `1b451de12` **local event hooks + custom notification sounds**（本地事件钩子与自定义提示音）。
- 其中 **`apps/desktop/src/main/hooks/*` 目录与自定义提示音为本仓库独有**；该提交同时改到的 `apps/desktop/src/main/__tests__/*` 在上游**存在**。

## 3. AGY（Antigravity）自动压缩
- 上游 0.5.4 自带 `SILVERHAND_ACP_AUTO_COMPACT` 与 `antigravity` driver；
- 本仓库曾加过**设置面板**（`76815b637` 一线），后按 `#90` **移除**；
- 当前 `main` **不含任何 AGY 相关文件**（`git ls-tree | grep agy` 为空）⇒ 该能力完全交回上游 daemon。

## 4. 版本号口径
- Android：`versionName 0.5.1` / `versionCode 12`（交付包 `cc1a75b2…`）。
- 桌面：本地打 **0.5.4**，与上游 0.5.4 **同号不同内容**（含第 2 节的本地特性）⇒ 若对外分发应改 `0.5.5`。
- 交付身份一律以**整包 SHA + 提交**为准，不以版本号字符串判定。

## 5. 未合并/未验证项
- TalkBack：本机启用会附带厂商 `VisionAid`，未验。
- 同进程强制清任务重启时旧 banner 子层延迟释放（系统侧，2.764–3.005s 查询外边界），已作为已知限制记录。

## 6. 0.5.7 合并后的 Android / iOS 差异（功能，2026-12-18 记录）

> 基准：`feat/desktop-sync-057`（`desktop-v0.5.7` 合并线）+ Android 真机预览验证。
> 上游 0.5.5→0.5.7 改 `packages/app-ui` 261 文件（+11846/−5126），Android 与 iOS 共用 app-ui，下列为**功能级**差异；iOS 原生层（Swift `MessageStream`、原生导航/宽屏 shell 等）不进 Android。

### 两端都有（app-ui 共享 → Android 也有）
- 引用回复（quote reply，跨 backend/CLI/桌面/Web/iOS）
- DM 隐藏/关闭（Slack 式，自动恢复 + `+` 选择器）
- 音视频附件（100 MiB 媒体上限、20 MiB 首发上限、Range 流播放、视频封面/音频图标）
- 更新日志 Changelog（设置分区 + 新版本提示条；需服务端 changelog 数据）
- Onboarding Getting Started 引导（新账号/空状态可见）
- 任务折叠（一任务一块 + 可展开时间线）、任务行文案精简
- 文案精简 #3230（含输入框占位「打算做点什么？」）
- 主题三层 token 重构与调色微调
- Markdown 640px/行高 1.7、代码块去标题栏 + hover 复制、文件路径可点击复制、EmptyState 统一

### Android 与 iOS 有差异的（同一功能，实现/表现不同）
| 功能 | iOS（原生） | Android（WebView/app-ui） |
|---|---|---|
| 更新日志提示条 | 原生 Liquid Glass 底部 pill（`releaseNotice` capability） | 无原生 pill → app-ui 网页版 fallback |
| 消息流渲染 | 原生 Swift `MessageStream`（markdown/mermaid、原生 quote bar、原生选择条） | WebView 内 app-ui 渲染（无 mermaid 原生引擎） |
| 消息文本选择与菜单 | 原生 `MessageStream` 长按弹原生菜单 + 原生文本选择弹窗（`presentTextSelection`） | 触摸（`pointer: coarse`）下正文 `[data-message-body]` 默认原生可选（`user-select: text`），取消正文长按自定义菜单与「选择文本」旧态，每条已提交消息通过显式 `⋯` 按钮打开菜单（含表情回应、引用回复、话题回复、收藏、复制 Markdown、分享、取消关注话题），且触摸下停用自定义 `SelectionQuoteToolbar` 以避免与系统选词工具栏冲突；桌面端保留右键菜单、悬停工具栏与鼠标划词浮条 |
| DM 隐藏手势 | #3301 原生 swipe actions | 列表行长按/菜单（`useSetDirectPairHidden`） |
| 音视频附件 | 原生播放器 + `nativeRef` 流式上传 | WebView `<video>/<audio>` 播放 + 网页上传 |
| 文档附件预览（`.md` / `.html`） | 原生 `previewHtmlAttachment`（独立 `WKWebView`）+ app-ui Markdown 预览 | 仅 `.md` 在 WebView 内以 app-ui `<Markdown>` 全屏预览（512 KiB 渲染预算，兼容 `text/x-markdown` 与 `text/plain` + `.md`/`.markdown`）；WebView 维持 `frame-src 'none'`，`.html`（含 `README.md` + `text/html`）在平台能力层拦截并走下载降级 |
| 导航/搜索 | 原生导航栈 | 网页路由/页面栈 |
| 宽屏/分屏（iPad/Duo） | 原生 wide shell | 无（手机布局） |
| 「搜索 / 已收藏」入口 | 原生顶栏胶囊 | **无 UI 入口（0.5.7 合并回退；#143 待补）** |
| 更新日志（Changelog）平台 | 支持（platform: `ios` / `all`） | **上游 schema 无 `android`**（`all`/`desktop`/`ios`），且无自动更新；提示条需 `platform: all` 且 `version === versionName` 才弹 |

### 仅桌面（Android/iOS 都没有）
去窗口标题栏/拖拽条移到侧栏顶、⌘K 搜索浮层、应用自动更新下载、菜单栏未读、本地文件链接打开等。

### 仅 Android（iOS/桌面没有）
原生 toast/banner 独立窗口（`toastPresentation` 开关）、系统返回键（`systemBack`）、安全区 `--app-safe-top`（#128）、`core-extraction.patch` 适配的 Swift core 提取（去掉 iOS 专属 `MessageStream`/markdown/mermaid 依赖与 Keychain）。

## 7. 历史版本差异（Android / mizuki 线 0.5.1–0.5.6，按版本回填）

> 摘自各版 `changelog/android/*.md` 与发布记录；「上游同步」指与 shiki `desktop-vX` 线的对齐，其余为本 fork 自研。

| 版本（code） | 相对上一版的 Android/客户端差异 |
|---|---|
| 0.5.1（13） | 建立 mizuki 发行线：Android 自托管构建 + 签名 + release workflow、`android-v*-mizuki` tag 规则 |
| 0.5.2（14） | 发布资产名带版本、草稿创建句柄、显式 tag 解析（PR #3）；原生通知浮层（#94/#96/#98 的 banner/toast 双 `type=2` 窗口、手势、模糊材质，见 `android-notice.md`） |
| 0.5.3（15） | **崩溃修复 #126**：`FoundationNetworking` 用 curl 8.13 + 第四补丁 `multihandle-deinit-lifecycle.diff`（库 `768df05d…` / BuildID `918fd7b6…`），修 `_MultiHandle deallocated with non-zero retain count` |
| 0.5.4（16） | **顶部安全区 #128**：`--app-safe-top: max(var(--safe-area-inset-top,0px), env(safe-area-inset-top,0px))`（`:root` + `@supports`）；**发布说明门禁 #127**（`changelog/android/<version>.md` 必需） |
| 0.5.5（17） | 上游 `desktop-v0.5.5` 三批 cherry-pick：模型标签、Agent 卡片、两行收藏、冷读 cancel、归档迁到设置、搜索 UI；本地修：标题行高 20px、`px-4` 适配；桌面 `0.5.5-custom` 保留「通知自定义音频」 |
| 0.5.6（18） | **离线门 #136**（Option A）：区分「未设置服务器」与「暂时连不上服务器」；0–2s 品牌 / 2–8s 正在连接 / 满 8s 离线页；重试、更换服务器地址、技术详情默认展开；仅明确 401 进登录 |
