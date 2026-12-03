# 交接紀錄：agents-scan-test-p1-scan-dir

- **目前狀態**：進行中（驗證項目 2 未達完成條件，已依指示停止；分支：`feat/agents-scan-test-p1-scan-dir`，最新 SHA：`c4e4fbcb2930e213ed581f102207a354f9a3bda0`）
- **基準起點**：`agents-scan-test-base-v1`（`929c6468413397bc532433c6f4e6e393d578a3df`）
- **相關連結**：規劃書 tag `agents-scan-test-plan-v1` ｜ 票單 Refs：`agents-scan-test-plan-v1` ｜ 審查紀錄：尚無

## 1. 已做的決定
- 依規劃書只改 `src-tauri/src/commands/claude.rs` 測試：改名為 `scan_agents_dir_reads_frontmatter`，改呼叫 `scan_agents_dir(&agent_dir)`，保留全部斷言；`scan_agents_dir` 在 tests 模組可見，無需改可見性。diff 為 2 行新增／2 行刪除。
- 驗證項目 2 結果不符，依指示停止，未嘗試修正其他測試或環境；也未執行 `pnpm install`。

## 2. 已驗證／未驗證
- **已驗證**（受測 SHA：`c4e4fbc`，工作目錄乾淨，證據在 `evidence/`）：
  - 項目 1 單一測試 → `test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 288 filtered out`，exit 0（`p1-single-headless.log`）
- **不符（失敗）**：
  - 項目 2 headless 全套 → `test result: FAILED. 287 passed; 1 failed; 1 ignored`，exit 101（`p1-headless-full.log`）。要求為 288 passed／0 failed／1 ignored。
    - 失敗測試：`remote_server::tests::login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth`
    - panic：`src/remote_server.rs:4172:9` assertion `left == right` failed，`left: WouldBlock`，`right: TimedOut`
    - 本修改未觸及此檔；本測試與 agents 無關，疑為依賴計時／socket 讀取逾時的行為（macOS 上 `WouldBlock` 對 `TimedOut`），是否為偶發失敗未驗證（未重跑）。
    - `scan_agents_dir_reads_frontmatter` 在全套中已通過（失敗清單僅有上述一項）。
  - 項目 3 `pnpm run check:tauri-rust` → exit 101（`p1-check-tauri-rust.log`）。原因：Tauri build script panic，`resource path ../node-sidecar/dist/server.mjs doesn't exist`；另有 WARN `node_modules missing`。
  - 項目 4 `pnpm run test:tauri-rust` → exit 101（`p1-test-tauri-rust.log`），原因同項目 3。
- **未驗證**：
  - 項目 3、4 在補齊 node_modules 與 node-sidecar 建置產物後的結果：p1 worktree 尚未 `pnpm install --frozen-lockfile`，且 `node-sidecar/dist/server.mjs` 需先建置（建置步驟本次未執行，因項目 2 已不符而停止）。

## 3. 下一步
1. 由整合者／使用者決定：項目 2 的 `remote_server` 失敗是否為環境或偶發問題（可在 base `929c646` 重跑同一測試比對；規劃書的 288 基準是否需修訂）。
2. 決定後若要繼續：在 p1 worktree 執行 `pnpm install --frozen-lockfile`，再建置 node-sidecar（`pnpm run compile` 或專案指定指令，未查證），重跑項目 3、4。
3. 驗證點：`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless` 須為 288 passed／0 failed／1 ignored。

## 4. 環境設定（嚴禁寫入密碼或 Token）
- 需 Rust toolchain、pnpm；p1 worktree 需 `pnpm install --frozen-lockfile` 與 node-sidecar 建置產物（`node-sidecar/dist/server.mjs`）才能跑 `check:tauri-rust`／`test:tauri-rust`。
- 證據目錄：`/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/`
