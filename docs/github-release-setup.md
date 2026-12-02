# GitHub 侧一次性配置（Android mizuki 发行前必做）

> 全部在网页 `https://github.com/MizukiAAAAAisle/silverhand` 完成；**本地 git 网络操作统一走容器 `silverhand-dev`**（见 `notes/container-git.md`）。

## 1. 生成 keystore（本地终端，密钥不入库）
```bash
keytool -genkeypair -v -keystore silverhand-mizuki.jks \
  -alias silverhand-mizuki -keyalg RSA -keysize 4096 -validity 10000
base64 -i silverhand-mizuki.jks | pbcopy
```
**keystore 与两个密码必须离线备份**：丢失后老用户无法升级（只能换包名 + 迁移通知）。

## 2. Repository secrets
`Settings → Secrets and variables → Actions → New repository secret`

| Name | 值 |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `pbcopy` 内容（单行） |
| `ANDROID_KEYSTORE_PASSWORD` | keystore 密码 |
| `ANDROID_KEY_ALIAS` | `silverhand-mizuki` |
| `ANDROID_KEY_PASSWORD` | key 密码 |

## 3. `release` environment（签名 job 使用）
`Settings → Environments → New environment` → `release`
- **Required reviewers**：至少 1 人（你自己）；
- **Deployment branches and tags** → *Selected branches and tags* → 加 tag 规则 `android-v*-mizuki`。

> `sign` 与 `publish` 目前共用该 environment（同一套审批与 Secrets）。若需不同审批人，需拆成两个 environment 并改两个 job 的 `environment:` 引用。

## 4. 保护 `main`
`Settings → Rules → Rulesets → New branch ruleset`
- Target: `main`；
- **Require a pull request before merging**（≥1 approval）；
- **Block force pushes**。

## 5. 限制发行 tag
`Settings → Rules → Rulesets → New tag ruleset`
- Target: tags matching `android-v*-mizuki`；
- **Restrict creations / updates / deletions**（仅管理员或发布负责人）。

## 6. Runner
- **自托管 ARM64 macOS（推荐）**：`Settings → Actions → Runners → New self-hosted runner`，按页面命令安装；构建 job 使用它，因为需要 Swift Android 工具链与本地 SDK/NDK。
- **或**改 workflow 使用 `macos-14` 托管镜像，并在步骤内安装 Swift Android 工具链（构建时间 +10–15 分钟）。

## 7. 配置生效性核对（无 PAT 时）
仓库设置**不能仅凭 workflow YAML 推断**。至少人工确认一次：
- Environments 列表出现 `release`，且审批人与 tag 规则正确；
- Rulesets 列表出现 `main` 与 `android-v*-mizuki` 两条且状态 Active；
- Actions 页面能看到 `android-release` 工作流。

## 8. 首发顺序
1. 上述 1–6 完成；
2. 推 tag `android-v<ver>-mizuki`（或手动 `workflow_dispatch`，但**手工选分支只允许无钥构建**）；
3. 构建 job 产 unsigned + artifact ID；签名 job 审批后签名；
4. 本地用**同一 APK 的 SHA-256** 跑双门 + 真机首启 + banner/toast 冒烟；
5. 发布 job 取回该候选，核 SHA，发布 Release（资产：APK、`SHA256SUMS.txt`、交付回执）。
