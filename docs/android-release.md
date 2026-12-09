# Android mizuki 发行

发行仓库为 `MizukiAAAAAisle/silverhand`，包名为 `com.silverhand.android.stage1`。使用 `android-v<MAJOR>.<MINOR>.<PATCH>-mizuki` 标签。APK 的 `versionName` 与标签去掉 `android-v` 后一致。首发 `versionCode` 至少为 13，后续每次高于历史已分配的发行 code。同一 tag 或 code 对应一份正式 APK，改动字节时分配新 tag 和更高 code。发布任务还会检查历史 Android Release 和草稿中的 code。

## 仓库与 Runner

首次用正式密钥前，由仓库管理员在目标 fork 完成并核实以下设置。工作流引用的环境和 ref 状态无法代替对有效规则的核实。

- 保护 `main`，对 `.github/workflows/**`、`CODEOWNERS`、签名代码和双门脚本要求指定发布负责人审阅。配置 `CODEOWNERS` 与必需的代码所有者审批，或使用等效的必审规则。 单人仓库合入发行 PR 时，需指定第二位有写权限的审批人，或经仓库所有者当次授权临时将批准数调为 0，保持 PR 与强推限制生效，并在合并后立即恢复为 1。
- 用启用的标签 ruleset 限制 `android-v*-mizuki` 的创建、更新和删除。只由指定发行负责人在已审的 `main` 提交上建 tag。
- 预先创建 `release` environment，仅允许匹配的 tag 部署。启用指定审批人和禁止自审。候选签名及公开发布分别审批。启用不可变 Release，并保留发布版和发布台账。
- `sign` 和 `publish` 目前同用 `environment: release`，共用一套审批人、部署规则和 Secrets 配置。若两者需要不同审批人或不同 Secrets，须在 GitHub Settings 拆分为两个 environment，并更新工作流中两个 job 的引用。签名 Secrets 仅放在签名环境。
- 第三方 Action 固定上游完整 commit SHA，注释记录该 SHA 对应的提交说明或日期。避免引用可移动的 tag 名作为注释中的版本依据。
- 构建 job 使用自托管 ARM64 macOS Runner，构建环境不来自 GitHub 托管镜像。为无钥构建提供带 `silverhand-android-build` 标签的一次性实例。Runner 仅服务受控仓库，每个 job 使用干净实例，不能携带开发者凭据、正式密钥或能访问持钥 Runner 的权限。按 [Android 工具链锁](../apps/android/toolchain-lock.json) 配置 Swift Android SDK、NDK、JDK、Gradle、Node、pnpm 与 Android SDK，由 Runner 设置 `SILVERHAND_ANDROID_ENV` 指向 [环境配置](../apps/android/scripts/env.example.sh)。签名和发布 job 使用 GitHub 托管 Ubuntu，需要 Android Build Tools 36.0.0。

参考 [GitHub 环境审批](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)、[标签 ruleset](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) 和 [不可变 Release](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。

Android 交叉编译若非零退出，且唯一错误为 `build planning stopped due to build-tool plugin failures`，会在同一 scratch 目录重试一次。初次完整日志及 stderr 保存在 `swift-android-release.attempt1.*`，常规文件名保留最终尝试。CI 会记录两次状态，重试失败时同时显示两次 stderr 尾部。重试用于缓解首次插件运行时的扫描与规划不确定性，宿主安全策略仍然生效。编译诊断直接导致构建失败。

### 签名设置

用户通过 GitHub Settings 将以下四项添加到 **`release` environment 的 Secrets**。正式 keystore 及口令通过密钥管理渠道保管。工作流只在签名步骤解码到临时文件，签完即删除，并用独立登记的证书指纹校验签出的 APK。

| 名称 | 内容 |
| --- | --- |
| `SILVERHAND_KEYSTORE_BASE64` | 正式 mizuki keystore 文件的 Base64 |
| `SILVERHAND_KEYSTORE_PASSWORD` | keystore 口令 |
| `SILVERHAND_KEY_ALIAS` | 正式签名别名 |
| `SILVERHAND_KEY_PASSWORD` | 私钥口令 |

从可信的正式**公开证书**独立计算 SHA-256，将 64 位小写十六进制设置为 `release` environment variable `SILVERHAND_MIZUKI_CERT_SHA256`。APK 必须恰有一个签名者，其指纹必须等于这个值。已知 debug 证书显式拒绝。[Android apksigner](https://developer.android.com/tools/apksigner)

本地 `:app:assembleRelease` 在四项签名 env 均未设置时产 unsigned APK。若使用独立的本地测试钥，四项为 `SILVERHAND_KEYSTORE_PATH`、`SILVERHAND_KEYSTORE_PASSWORD`、`SILVERHAND_KEY_ALIAS`、`SILVERHAND_KEY_PASSWORD`。设置任一项后，其余缺失或空白会在 Gradle 配置阶段失败。正式 CI 持钥步骤只调用 SDK 的 `apksigner`，构建 job 的 Gradle 从无钥环境产出 `release` 变体。`acceptance` 是 debug 签名的内部验证变体。

## 发布八步

1. **确定源版本与发布说明。** 在 `apps/android/app/build.gradle.kts` 更新 `versionName` 基值和递增的 `versionCode`，并在 `changelog/android/<version>.md`（不含 `-mizuki` 后缀，如 `changelog/android/0.5.4.md`）写入当版实际变更摘要与已知限制，核对发布台账后一并合入受保护的 `main`。记录完整 commit、tree、tag 和 code。发布前必须提交该版本 changelog 文件且标题下须含实际正文或列表，不得为空或仅含模板句，否则 `ref` 校验与 `publish` job 都会直接失败。
2. **触发候选。** 发行负责人推送该 commit 对应的 tag。也可在实际 tag 上用 `workflow_dispatch` 运行 `operation=candidate`。两种入口均检查 tag、远端解引用结果和 `main` 祖先关系。手工选分支运行只产无钥 APK。
3. **批准签名。** 审批人核对来源、tag 与权限，批准 `release` 签名 job。该 job 按 build 输出的 artifact ID 下载，并核对 unsigned APK 的 SHA。随后签名、校验证书及版本，上传 `android-mizuki-signed-<attempt>`。记录签名产物的 run ID 和 attempt。Actions 制品可见性取决于仓库权限，签名候选处于待验状态。
4. **跑本地双门。** 从该 run 下载签名制品（0.5.2 起资产名带版本：`silverhand-mizuki-<version>.apk`），核对 `SHA256SUMS.txt`。受控本机的 `run_delivery_gates.py --variant release` 对该 APK 跑 cleanup 与 CA，要求 aggregate `verdict=pass`、两项 exit 0、`failed_gates=[]`。保存原始 aggregate、子报告、命令及输入 APK SHA。双门工具目前在本地维护，CI 负责构建、签名、校验和有回执的发布。
5. **做 release 真机冒烟。** 在获准的 Android 真机安装同一 R8/minify、shrink 后的 APK。拉回在机 `base.apk`，复算 SHA 并与候选逐字节对账。实测首次启动、banner 与 toast 各一次，保存设备、时刻、命令输出与结果。任一失败暂停发布。
6. **提交正式回执。** 在受控证据目录封存双门和冒烟原件及其校验清单。发布调用者对实际 tag 发起 `operation=publish`，传入 `candidate_run`、`candidate_attempt` 和下述 JSON `receipt`。审批人从任务或交付记录进入受控证据目录，独立复核回执两份报告的 SHA、原件结果及 APK SHA，再批准发布。调用者填写 SHA 只定位候选，验收结论以审批人核过的原件为准。
7. **发布已批准字节。** 发布 job 取回指定 run/attempt 的签名制品，复算 APK SHA，核对回执、签名、版本、历史 code 与 `changelog/android/<version>.md`（缺失、为空或仅含模板句时在建草稿前中止）。Release 正文由该 changelog 文件正文与候选草稿标记（`<!-- android-mizuki-candidate ... -->`）自动拼接；重跑 publish 并沿用原候选时，若草稿正文与当前 changelog 不一致会自动同步正文并保留原标记，但**若需修改仓库内的 `changelog/android/<version>.md`，因 commit/tree/manifest 发生变化，须重新产出候选并重走验证与回执**（标记里含 manifest 摘要，而 manifest 记录了候选 `run`/`attempt`：**重跑 publish 并沿用原候选可续传；重跑 candidate 后 attempt 变、标记也随之变化，旧草稿必须拒绝**）。校验现有资产摘要后仅上传缺项，完整复验才转公开。草稿身份或摘要冲突、同 tag 已公开时中止。
8. **独立回读。** 从公开 Release 下载 APK、`SHA256SUMS.txt` 和 `android-release.json`，复算 APK SHA 并核对版本和签名。将公开 asset URL、候选及发布 run、证据清单和校验结果写入发布台账。

在下载签名制品的目录执行双门。将 `gate_runner` 指向受控本机上已审的 `run_delivery_gates.py`。

```sh
shasum -a 256 -c SHA256SUMS.txt
python3 "$gate_runner" --variant release --outdir gates silverhand-mizuki-<version>.apk
shasum -a 256 -c SHA256SUMS.txt
```

### 发布回执结构

`run` 与 `attempt` 使用字符串。`evidence` 指向受控证据目录内对应的原始报告。`reportSha256` 是该报告文件的 SHA-256。`readbackSha256` 来自真机 `adb pull` 的 `base.apk`。示例中的占位值须换成实测值。

```json
{
  "tag": "android-v0.5.1-mizuki",
  "commit": "<完整 commit>",
  "run": "<候选 run ID>",
  "attempt": "1",
  "apkSha256": "<签名 APK SHA-256>",
  "gates": {
    "variant": "release",
    "verdict": "pass",
    "cleanupExit": 0,
    "caExit": 0,
    "failedGates": [],
    "apkSha256": "<同一签名 APK SHA-256>",
    "reportSha256": "<双门 aggregate SHA-256>",
    "evidence": "<双门 aggregate 原件位置>"
  },
  "smoke": {
    "firstLaunch": true,
    "banner": true,
    "toast": true,
    "readbackSha256": "<在机回读 APK SHA-256>",
    "reportSha256": "<真机冒烟报告 SHA-256>",
    "evidence": "<真机冒烟报告原件位置>"
  }
}
```

```sh
gh workflow run android-release.yml --repo MizukiAAAAAisle/silverhand --ref "$tag" \
  -f operation=publish -f candidate_run="$run" -f candidate_attempt="$attempt" \
  -f receipt="$(cat release-approval.json)"
```

## 回滚与跨发行线升级

停止分发有问题的链接并在 Release 说明标注已知问题。保留旧 tag 和公开资产供核查。上传中断时用原 run/attempt 和同一回执重试发布。摘要冲突需先查明原因。需换 APK 时创建新 tag，用**同一正式证书、更高 versionCode**从已知良好源代码重新构建并走八步。已安装新版的设备可用该修正版原地升级。

mizuki 与 shiki 官方发行线**不可互相原地升级**。同包名的 Android 更新要求签名身份一致，版本号或文件名无法跨过这个检查。debug/acceptance 签名也与正式 mizuki 不兼容。迁移前先备份或导出可保留的数据，再按目标发行线的安装方式操作。[Android 应用签名](https://developer.android.com/studio/publish/app-signing)
