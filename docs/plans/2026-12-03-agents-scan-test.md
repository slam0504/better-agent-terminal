# agents frontmatter 測試不受個人環境影響：規劃書

## 背景

`commands::claude::tests::supported_agents_native_reads_frontmatter`（`src-tauri/src/commands/claude.rs`）在暫存目錄的 `.claude/agents/` 建立 1 個 agent 檔後呼叫 `supported_agents_native(&base)`，並斷言總數為 1。`supported_agents_native` 會合併專案目錄與 `$HOME/.claude/agents`，所以執行者的家目錄有任何 agent 檔時，總數就不是 1。

- 2026-12-03 在 `feat/mailroom-delivery-phase3a-claude`（`fb6d835`）跑 headless 全套：`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless` → 287 passed／1 failed／1 ignored，exit 101；唯一失敗為本測試（`claude.rs:6699`，`left: 4, right: 1`）。多出的三筆是否逐一對應執行者家目錄的檔案，未逐筆驗證。
- 這個失敗擋住 profile-id 綁定實作計畫 Task 1 Step 0 的基準。

2026-12-03 使用者核定：另開本 topic 修正測試；不新增 ignored，不以空 `HOME` 的結果替代正式基準。

## 規則

- 測試改名為 `scan_agents_dir_reads_frontmatter`，改為直接呼叫既有的 `scan_agents_dir(&agent_dir)`。
- 保留原測試的全部斷言：筆數為 1、`name`、`description`、`model`。
- 不修改正式函式（`scan_agents_dir`、`supported_agents_native`），不在測試中操作 `HOME`。
- 本修正只驗證 frontmatter 掃描，不宣稱覆蓋專案／全域合併與去重行為。

## 階段

只有一個階段 `p1`。

| 欄位 | 說明 |
|---|---|
| 範圍 | `src-tauri/src/commands/claude.rs` 的 `mod tests` 中這一個測試 |
| 前置階段 | 無 |
| 共用檔案負責者 | p1 |
| 允許開始條件 | `agents-scan-test-base-v1` 已建立 |
| 完成條件 | 見下方 |

完成條件：

1. 依「規則」修改，diff 只包含這一個測試函式的改名與呼叫目標變更。
2. 單一測試：`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless scan_agents_dir_reads_frontmatter` 通過。
3. headless 全套：`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless` 結果為 288 passed／0 failed／1 ignored。結果不符就停止回報。
4. `pnpm run check:tauri-rust` 與 `pnpm run test:tauri-rust` 通過。
5. 各項原始輸出與受測 SHA 保存供審查，不提交進 repo。

## 驗證指令

```
pnpm run check:tauri-rust && pnpm run test:tauri-rust && cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless
```

## 不在範圍內

- 4.5 之後的合併、合回 `feat/mailroom-delivery-phase3a-claude`（本次未核准）。
- 專案／全域 agents 合併與去重行為的測試。
- profile-id 綁定實作計畫 Task 1（維持停止，待本 topic 合併後提出新版計畫）。

## 增補 v2：p2 計時測試（2026-12-03）

### 背景

`remote_server::tests::login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth` 在 base `929c646` 與 p1 `c4e4fbc` 的 headless 全套中 6/6 失敗（`remote_server.rs:4172`，`left: WouldBlock`，`right: TimedOut`），desktop 全套也重現。

讀碼結果：`DeadlineTcpStream::read` 把 socket 讀取逾時設為 `min(剩餘期限, 一般逾時)`；期限在讀取途中到期時，由 socket 讀取逾時回報錯誤，Unix 的 kind 是 `WouldBlock`（Windows 為 `TimedOut`）；只有在期限已過後才呼叫 read 時，`timeout()` 才回 `TimedOut`。正式呼叫端（`remote_server.rs` 約 1317、2146 行）對兩種 kind 一律當逾時處理，並另以 `expired()` 判斷期限。因此不修改正式錯誤處理。fb6d835 曾通過的原因未查證。

### 規則

- 只改這一個測試：`read_exact` 的錯誤 kind 斷言改為接受 `WouldBlock` 或 `TimedOut`，並以註解說明平台差異。
- 保留兩項驗證意圖：
  - 絕對期限：寫入端每 20ms 送 1 byte、共 12 byte 後關閉；若期限不是絕對的，`read_exact` 會以 `UnexpectedEof`（約 240ms）結束，kind 斷言會失敗。
  - 認證後解除期限：期限過後寫入失敗、`deadline = None` 後 `expired()` 為 false 且可讀到資料，原斷言不變。
- 不修改 `DeadlineTcpStream` 與任何正式程式碼。

### 階段 p2

| 欄位 | 說明 |
|---|---|
| 範圍 | `src-tauri/src/remote_server.rs` 的 `mod tests` 中這一個測試 |
| 前置階段 | 無（與 p1 平行，不碰同一檔案） |
| 共用檔案負責者 | p2 |
| 允許開始條件 | `agents-scan-test-base-v1` 已建立 |
| 完成條件 | 見下方 |

完成條件：

1. diff 只在上述測試函式內。
2. 單一測試（headless）連續 20 次全部通過。
3. 反向驗證（不提交）：暫時把測試中的 `deadline` 改為 `None`，單一測試必須失敗；還原後工作目錄乾淨。
4. headless 全套：唯一失敗為 `commands::claude::tests::supported_agents_native_reads_frontmatter`（p1 修正範圍），1 ignored。
5. `pnpm run check:tauri-rust` 通過；desktop 只跑 `cargo test --manifest-path src-tauri/Cargo.toml --workspace --lib remote_server::` 並全部通過。完整 desktop 全套留待 p1、p2、shell 修正整合後重驗，避免與 s13 共用的 `bat-reveal-target-test` 暫存目錄同時執行。
6. 各項原始輸出與受測 SHA 保存供審查，不提交進 repo。
