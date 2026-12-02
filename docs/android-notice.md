# Android 原生通知浮层（横幅 / toast）行为与已知限制

> 适用于 `apps/android` 的原生浮层实现（`#94`/`#96`/`#98`）。本文描述**已实现行为**与**已验证范围**，不是设计提案。

## 1. 结构与载体
- 两个独立 `type=2` 窗口：`Silverhand notification banner`（会话横幅）与 `Silverhand toast`（临时提示）。每类窗口在**首次 `show` 时按需创建**；普通关闭时**驻留（park）**：摘内容、禁触摸、清模糊，**不销毁窗口**；仅在**宿主 `dispose`** 时 `dismiss`（`ForegroundBannerRenderer.kt:88,110,121`、`ForegroundToastRenderer.kt:77,103,112`、`ForegroundNoticeWindow.kt:58–79`）。
- 材质由**窗口级背景模糊**（`Window#setBackgroundBlurRadius`）+ 阴影 + 圆角构成。**32 物理 px 有条件**：API 31+、系统允许跨窗模糊且未关闭动效时启用；toast 还要求卡片可见。**可见卡降级走 0px 模糊 + 不透明底色**，圆角与阴影单独绘制（`updateMaterial`：banner `:432–440`、toast `:354–364`）。保留窗口宿主是为了沿用**已验证的材质**（Activity 内 View 方案已在 2026-12-01 评估否决：需重标材质）。
- `AndroidManifest.xml` 第 9 行声明 **11 项 `configChanges`**。**Vivo 两次转屏的过渡样本中，Activity、两窗及各自 VRI 身份均保持**；但**同一 Activity 切后台再回来时 VRI 可以重建**（新 VRI 挂回原父窗）。

## 2. 手势
| 行为 | banner | toast |
|---|---|---|
| 跟手位移 | 是（行程 `travel` 随卡高变化） | 是（同上） |
| 上滑绘制上限 | `−travel`（可越过安全顶边） | 同 banner（`#96` 后） |
| 下拖绘制上限 | `+12dp`（运动上限） | `+12dp`（运动上限，实际下绘另受可见底部余量限制） |
| 关闭判据 | `abs(UP.y − DOWN.y) ≥ max(24dp, 高度/4)` | `abs(UP.y − DOWN.y) ≥ 24dp`，上、下拖均可触发 |
| 拖动期透明度 | 恒 1 | 恒 1（`#96` 决定，不做拖动渐隐） |
| 终点 | `=−(卡高+24dp)`（上拖） | 同式（仅指上拖） |

- **短拖松手回弹；长拖过阈值松手关闭；只关被拖的那一张**。
- 拖动期间**暂停寿命计时**，松手后**续计剩余时间**（不是重置满额）。
- 关闭上卡后，下卡回自身基准（419→147px）；**静止间距 8dp = dpr3 下的 24px**（dpr 不同则像素值不同）。

## 3. 寿命
- banner：8s；toast：普通 3s / error 4.5s / sticky 无自动到期。
- 暂停原因：`Pause{TOUCH, KEYBOARD_FOCUS, ACCESSIBILITY_FOCUS, POINTER_HOVER, TOAST_HIDDEN}`。其中 **`TOAST_HIDDEN` 仅指 toast 因空间不足被隐藏时冻结预算**。**仅在卡仍在场且所有暂停原因解除后**续计剩余时间。

## 4. 已验证（Vivo、dpr3）
- 连续前台五轮普通关卡：**窗口与 VRI 均复用**，待机截图与干净页面逐点一致（556,200 px）。
- 待机时两窗 `NOT_TOUCHABLE`，点原卡位置**由 WebView 接收**。
- 换内容不重建窗口（同一 VRI）；**17.455ms（banner）/17.933ms（toast）是标题变化的录像观测窗口，实际切换耗时未知**。
- 切后台/回前台：**旧 banner** VRI 短暂无父（第 9–13 拍）后释放，返回时新 VRI 挂回原父窗。
- 从最近任务划除：**旧 PID 尚在时两 VRI 已查无**；随后进程结束。**旧父层的精确退场时刻未观测**，该场景属进程级清理，**不适用"1–3 拍"同进程判据**。

## 5. 已知限制
- **同进程强制清任务重启**（`am start -f 0x10008000`）时，旧 banner VRI 的释放**晚于宿主退出**：产品包连续六拍仍在；诊断包第 12 拍首次查无（相对 `dismiss_after` 的 SF 查询外边界 2.764–3.005s）。**应用侧已收到 Decor detach 且 `dismiss` 已返回，SF 仍见无父层；持有者与事务完成时刻未知**（无公开释放接口可用）。
- **TalkBack 未验证**：本机启用会附带厂商 `VisionAid` 无障碍服务（环境限制），两次尝试均已复原。
- 过渡采样间隙的瞬态与白壳**未判**（无同时刻 `screencap`）。
- 拖动"短途卡顿"**未归因**（无可归因对照）。
