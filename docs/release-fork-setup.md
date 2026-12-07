# Fork Release & Auto-Update Setup Guide (`slam0504/better-agent-terminal`)

本文件說明如何在 fork repository **`slam0504/better-agent-terminal`** 設定 Tauri 自動更新金鑰、GitHub Actions Secrets / Repository Variables，以及在追蹤上游 **`tony1223/better-agent-terminal`** 後安全手動發佈 release。

---

## 1. Overview（Fork 與 Upstream 定位）

| 項目 | Upstream（原版） | Fork（本專案） |
|---|---|---|
| GitHub Repository | `tony1223/better-agent-terminal`（`upstream`） | `slam0504/better-agent-terminal`（`origin`） |
| Release 觸發方式 | 舊版支援 tag push 觸發 | **僅限維護者手動觸發（`workflow_dispatch`）**；同步上游分支或 tags 不會自動觸發發佈 |
| 自動更新端點（Updater Endpoints） | 原版 GitHub Releases | `https://github.com/slam0504/better-agent-terminal/releases/download/manifests/latest-*.json` |

### 保留的應用程式識別（Preserved App Identity）

為維持本機資料目錄、設定檔、keyring 與既有工作區相容性，`src-tauri/tauri.conf.json` 中的以下識別欄位維持與原版一致，**請勿變更**：

- `productName`: `BetterAgentTerminal`
- `mainBinaryName`: `BetterAgentTerminal`
- `identifier`: `org.tonyq.better-agent-terminal`
- `version`: `0.0.1-dev`（CI 建置時會透過 `scripts/build-version.js` 自動注入 release tag 版本號）

所有自動更新來源（`src-tauri/tauri.conf.json` 的 `plugins.updater.endpoints`、`src-tauri/src/commands/update.rs` 的 `GITHUB_LATEST_RELEASE` / `MANIFEST_BASE`、`scripts/generate-update-manifest.mjs` 的預設 repo）皆已指向 `slam0504/better-agent-terminal`。

---

## 2. Tauri Updater Minisign Keypair Setup（自動更新金鑰設定）

Tauri v2 的 updater 採用 **minisign** 非對稱簽章驗證更新檔。公鑰嵌入在編譯後的應用程式（`src-tauri/tauri.conf.json` -> `plugins.updater.pubkey`），私鑰則設定於 GitHub Actions Secret `TAURI_SIGNING_PRIVATE_KEY`。

### 2.1 產生新的 Minisign 金鑰組

在專案根目錄執行以下指令產生專屬 fork 的金鑰組：

```bash
pnpm exec -- tauri signer generate --write-keys ~/.tauri/slam0504-bat.key
```

指令執行後會產生兩個檔案：
- 私鑰：`~/.tauri/slam0504-bat.key`
- 公鑰：`~/.tauri/slam0504-bat.key.pub`

**密碼與 `--ci` 選項說明：**
- 互動模式下會提示輸入密碼（passphrase）；若不需要密碼可直接按 Enter 留空。
- 若使用非互動模式，可加上 `--ci` 旗標（搭配 `-p "<password>"` 或留空）。
- **若有設定密碼**：必須同時在 GitHub Secrets 設定 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。
- **若未設定密碼**：請將 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 保持未設定或空白。

> ⚠️ **離線備份警告（Offline Backup Warning）**
>
> 請務必將私鑰 `~/.tauri/slam0504-bat.key`（及密碼，若有設定）妥善離線備份至密碼管理器或加密儲存空間。
> - **絕對不可**將 `.key` 私鑰檔案 commit 進 git repository。
> - 若私鑰遺失，未來發佈的新版本將無法透過自動更新升級已安裝舊版的用戶端（必須重新手動下載安裝）。
> - 任何取得此私鑰的人皆可簽署冒充本應用程式的自動更新封包。

### 2.2 更新 `src-tauri/tauri.conf.json` 中的 `pubkey`

1. 檢視產生的公鑰內容（單行 base64 字串）：
   ```bash
   cat ~/.tauri/slam0504-bat.key.pub
   ```
2. 開啟 `src-tauri/tauri.conf.json`，將 `plugins.updater.pubkey` 的值替換為上述 `.pub` 檔案內的公鑰字串：
   ```json
   "plugins": {
     "updater": {
       "pubkey": "<YOUR_GENERATED_PUBLIC_KEY>",
       "endpoints": [
         "https://github.com/slam0504/better-agent-terminal/releases/download/manifests/latest-stable-all-in-one.json"
       ]
     }
   }
   ```
3. 執行一致性驗證測試，確認設定檔格式與 fork 設定正確：
   ```bash
   pnpm run test:fork-release-config
   ```
   （若同時有 Rust 工具鏈環境，亦可執行 `pnpm run check:tauri-rust` 確認編譯通過。）
4. 將更新後的 `src-tauri/tauri.conf.json` commit 並 push 至 `slam0504/better-agent-terminal`。

> **重要說明（Placeholder `pubkey` 行為）**
>
> 在維護者尚未產生並替換自己的金鑰組之前，`src-tauri/tauri.conf.json` 會保留一組語法有效的 placeholder minisign `pubkey`，以確保本地與 CI 的 `cargo check`、`cargo test` 與 Tauri 編譯能通過（Tauri v2 會在編譯期驗證 `pubkey` 格式，空值或無效 base64 會導致編譯失敗）。
>
> **但請注意：** 若未同時設定 GitHub Secret `TAURI_SIGNING_PRIVATE_KEY` 並將 `src-tauri/tauri.conf.json` 的 `pubkey` 換成對應的公鑰，fork **無法**產生有效的自動更新簽章（`release.yml` 亦會在一開始的檢查步驟直接失敗中止）。

---

## 3. GitHub Actions Secrets & Repository Variables Reference

請至 GitHub repository 頁面：**Settings → Secrets and variables → Actions** 設定以下項目。

### 3.1 Required Secrets（必填）

| 名稱 | 類型 | 說明 |
|---|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Secret（**Required**） | `~/.tauri/slam0504-bat.key` 的完整文字內容。用於簽署 Tauri updater 產物（`.app.tar.gz.sig`、`-setup.exe.sig`、`.AppImage.sig`）。若未設定，`.github/workflows/release.yml` 的 `verify` job 會於數秒內 fail fast 並提示錯誤。 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Secret（條件式必填） | 僅當產生金鑰時有設定 passphrase 才需填寫。**若無密碼請勿設定或留空**（workflow 在執行建置前會自動 `unset` 空值環境變數）。 |

### 3.2 Optional — macOS Signing & Notarization（選填：macOS 開發者簽章與公證）

若擁有 Apple Developer ID Application 憑證與公證帳號，可設定以下 Secrets：

| 名稱 | 類型 | 說明 |
|---|---|---|
| `APPLE_CERTIFICATE`（或 `APPLE_CERTIFICATE_P12`） | Secret | Base64 編碼的 Developer ID Application `.p12` 憑證內容。 |
| `APPLE_CERTIFICATE_PASSWORD` | Secret | `.p12` 憑證匯出密碼。 |
| `APPLE_ID` | Secret | 用於 `xcrun notarytool` 公證的 Apple ID 電子郵件。 |
| `APPLE_PASSWORD`（或 `APPLE_APP_SPECIFIC_PASSWORD`） | Secret | Apple ID 的 App 專用密碼（App-Specific Password）。 |
| `APPLE_TEAM_ID` | Secret | 10 碼 Apple Developer Team ID。 |
| `APPLE_SIGNING_IDENTITY` | Secret（選填） | 簽章憑證識別名稱（供 `scripts/sign-macos-resource-binaries.sh` 與 Tauri bundler 指定特定 identity 時使用）。 |
| `APPLE_PROVIDER_SHORT_NAME` | Secret（選填） | 若 Apple ID 隸屬多個團隊／Provider 時指定的 short name。 |

**`.github/workflows/release.yml` 實際執行行為：**
- `Verify macOS signing secrets` 步驟會檢查上述 **5 項核心 Apple Secrets**（`APPLE_CERTIFICATE`/`APPLE_CERTIFICATE_P12`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_PASSWORD`/`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`）：
  - **5 項皆未設定（0/5）**：CI 會發出警告（`::warning::Apple Developer ID secrets not configured; building unsigned, unnotarized macOS bundle.`），並建置**未簽章／未公證**的 `.dmg` 與 `.app`（使用者首次開啟需透過 macOS「隱私權與安全性」手動允許）；同時，updater 所需的 `.app.tar.gz` **仍會使用 `TAURI_SIGNING_PRIVATE_KEY` 進行 minisign 簽章**，確保 Tauri auto-updater 仍可運作。
  - **僅設定部分項目（1–4/5）**：為避免隱性設定錯誤，CI 會**立即失敗（fail fast）**並明確列出缺少的 secret 名稱。
  - **5 項皆已設定（5/5）**：CI 會對 `all-in-one` 內含的資源二進位檔進行簽章、簽署 `.app`/`.dmg`，並透過 Apple notarization 公證。

### 3.3 Optional — Homebrew Tap（選填：自動更新 Homebrew Cask）

| 名稱 | 類型 | 說明 |
|---|---|---|
| `TAP_GITHUB_TOKEN` | Secret | 具備觸發目標 tap repository `repository_dispatch` 權限的 GitHub PAT。 |
| `HOMEBREW_TAP_REPOSITORY` | Repository Variable | 目標 Homebrew tap repository（格式 `<owner>/<repo>`，例如 `slam0504/homebrew-tap`）。 |

- **行為**：只有在 **兩者皆已設定** 且該次 release 成功產出 `.dmg` 安裝檔時，才會發送 `update-cask`（正式版）或 `update-cask-pre`（`-pre` 預覽版）事件至 `vars.HOMEBREW_TAP_REPOSITORY`；否則自動略過。

### 3.4 Optional — Chocolatey（選填：發佈 Windows Chocolatey 套件）

| 名稱 | 類型 | 說明 |
|---|---|---|
| `CHOCO_API_KEY` | Secret | Chocolatey Community Repository API Key。 |
| `ENABLE_CHOCO_PUBLISH` | Repository Variable | 必須明確設為 `true` 才會啟用發佈。 |

- **行為**：預設略過。僅當 `vars.ENABLE_CHOCO_PUBLISH == 'true'` **且** `secrets.CHOCO_API_KEY` 非空時（且非 `-pre` 版本、非 `macos_only`、Windows 安裝檔建置成功），`choco` job 才會打包並推送至 Chocolatey。

### 3.5 Optional — Self-hosted Windows Runner（選填：自建 Windows 建置機）

| 名稱 | 類型 | 說明 |
|---|---|---|
| `WIN_RUNNER_LABELS` | Repository Variable | JSON 陣列格式的 runner labels，例如 `["self-hosted","Windows","X64","bat-win"]`（對應 `scripts/setup-self-hosted-windows-runner.ps1` 的註冊設定）。 |
| `RUNNER_STATUS_TOKEN` | Secret | 具備 `Administration: Read` 權限的 fine-grained PAT，用於在建置前查詢自建 runner 是否在線。 |

- **行為**：若未設定 `WIN_RUNNER_LABELS`（或格式非有效非空 JSON 陣列），Windows 建置腳本會自動使用 GitHub 託管的 `["windows-2025"]`。若同時設定了 `RUNNER_STATUS_TOKEN` 且偵測到符合標籤的 runner 離線，亦會自動 fallback 回 `["windows-2025"]`。

---

## 4. Upstream Sync & Fork Release Runbook（同步上游與發佈流程）

### 4.1 安全同步上游（Upstream Sync）

1. 若尚未設定 `upstream` remote，先執行一次：
   ```bash
   git remote add upstream https://github.com/tony1223/better-agent-terminal.git
   ```
2. 拉取並合併上游最新 `main`：
   ```bash
   git fetch upstream
   git checkout main
   git merge upstream/main
   git push origin main
   ```
3. **關於上游 Tags 的說明**：即使將上游的 tags 同步至 fork（例如透過 `git fetch upstream --tags && git push origin --tags` 或 GitHub 介面的 Sync fork），**也不會**在 fork 自動觸發任何 release workflow。`.github/workflows/release-tag-dispatch.yml` 已改為純 `workflow_dispatch`，完全移除了 `on: push: tags` 自動觸發機制。

### 4.2 手動觸發 Fork Release（`workflow_dispatch`）

在完成上游同步或本機調整後，可透過 GitHub Actions 手動決定要發佈的版本：

1. 前往 GitHub repository 的 **Actions → Release → Run workflow**（或使用 GitHub CLI `gh workflow run release.yml`）。
2. 選擇要建置的分支（通常為 `main`）。
3. 填寫以下 workflow inputs：

| Input 欄位 | 類型 / 預設值 | 說明 |
|---|---|---|
| `release_tag` | string（必填） | 要發佈的語意化版本 tag，須符合 `^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`（例如 `v3.2.10` 或 `v3.2.10-pre.1`）。含 `-pre` 的 tag 會標記為 GitHub Pre-release，並更新 `latest-pre-*.json` manifest；正式版則更新 `latest-stable-*.json`。 |
| `create_tag` | boolean（預設 `false`） | 設為 `true` 時，若 `release_tag` 尚未存在於 fork，workflow 會在目前選取分支／ref 的 commit（`$GITHUB_SHA`）自動建立並推送輕量 tag 後開始建置；若該 tag 已存在於**不同** commit，會立即報錯以防止誤覆寫版本。若為 `false`，則必須事先手動 push 該 tag。 |
| `run_verification` | boolean（預設 `false`） | 設為 `true` 時，會在發佈前執行 `pnpm run verify:tauri-release-ci`、Windows 啟動冒煙測試（`pnpm run test:tauri-launch`）、安裝檔大小檢查，以及 Apple 公證憑證檢查（若已設定 Apple secrets）。 |
| `macos_only` | boolean（預設 `false`） | 復原模式：僅重新建置 macOS 安裝檔，不重跑 Windows、Linux 與 `bat-server` 建置。 |
| `reuse_updater_run_id` | string（選填） | 當 `macos_only=true` 時**必填**：填入同一個 `release_tag`（且相同 commit SHA）先前 workflow run 的數字 Run ID，讓 `release` job 保留並合併其他平台已產出的 updater metadata。 |

> 💡 **關於 `Release Tag Dispatch`（`.github/workflows/release-tag-dispatch.yml`）**：此 workflow 亦為手動 `workflow_dispatch` 入口，接收 `release_tag` 與 `run_verification` 後轉發觸發 `release.yml --ref main`。一般發佈直接使用 **Release** workflow 即可（特別是需要 `create_tag=true` 或 `macos_only` 復原參數時）。

### 4.3 建議發佈檢查清單

1. 確認 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey` 已替換為你自己的 minisign 公鑰。
2. 確認 GitHub Actions Secret `TAURI_SIGNING_PRIVATE_KEY`（及若有密碼時的 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）已設定完成。
3. 執行 **Actions → Release → Run workflow**：
   - `release_tag`: 例如 `v3.2.10`
   - `create_tag`: `true`（若尚未建立該 tag）
   - `run_verification`: 首次發佈或重大更新建議勾選 `true`
4. 等待所有建置矩陣完成後，至 `https://github.com/slam0504/better-agent-terminal/releases` 確認安裝檔與 `manifests` release 中的 `latest-*.json` 皆已正確上架。
