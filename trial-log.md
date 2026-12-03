# 試跑紀錄（BAT）

## 2026-12-03 agents-scan-test p1
- 角色：階段執行者（Claude subagent）／整合者（Claude 主 session）
- 草案小節：4.3、規劃書完成條件
- 發生什麼事：(1) 新 worktree 沒有 node_modules 與 `node-sidecar/dist`，`pnpm run check:tauri-rust`／`test:tauri-rust` 在 Tauri build script 失敗（`resource path ../node-sidecar/dist/server.mjs doesn't exist`）；規劃書未列環境準備步驟。(2) headless 全套出現與本修正無關的失敗 `remote_server::tests::login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth`（`WouldBlock` vs `TimedOut`），同一測試在 fb6d835 的基準執行中通過。
- 怎麼處理：依使用者「結果不符就停止回報」停止，未送 Codex 審查，交使用者決定。
- 環境準備時間（8.1）：worktree 建立＋四項驗證約 102 秒（未含 pnpm install／sidecar 建置）。

## 2026-12-03 agents-scan-test 診斷重跑與補 p1 環境（整合者）
- 草案小節：4.3（worktree 環境準備）
- 發生什麼事：使用者核准 base 929c646／p1 c4e4fbc 各 3 次 headless；6 次皆 login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth 失敗（base 另有已知 agents 失敗）。補 p1 環境 5 步：前 4 步成功、無追蹤中檔案變更；test:tauri-rust 失敗 308 passed／2 failed（另見 commands::shell::tests::reveal_target_falls_back_to_the_nearest_existing_ancestor）。
- 怎麼處理：停止回報使用者，未送審。
- 環境準備時間（8.1）：p1 新 worktree 需 pnpm install（根目錄與 node-sidecar）＋build:tauri-sidecar 才能跑 desktop Rust 檢查。
