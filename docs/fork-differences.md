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
