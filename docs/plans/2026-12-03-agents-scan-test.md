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
