# 交接紀錄：agents-scan-test-p2

注意：`~/.claude/skills/git-branch-workflow/trial-templates.md` 不存在，欄位改依草案第 6 節的表格。

| 欄位 | 內容 |
|---|---|
| 目前狀態 | 分支 `feat/agents-scan-test-p2-login-deadline`，頂端 SHA `213a434844774f69f6e5100d6f0ce6a8bd220ef8`（已推送），base `agents-scan-test-base-v1`（929c646）。worktree：`/Users/eason/playground/external/better-agent-terminal-p2`。diff：`src-tauri/src/remote_server.rs` 1 檔，+12 -3，只在 `login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth` 內 |
| 已做的決定 | `read_exact` 錯誤 kind 改為 `matches!(WouldBlock \| TimedOut)`，失敗訊息帶實際錯誤，上方加平台差異註解；其他斷言與正式程式碼不動（依規劃書增補 v2） |
| 已驗證 | 證據目錄 `/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/p2/`（檔名含受測 SHA 213a434 與 exit code）。1) 單一測試 headless 連跑 20 次：20/20 通過（single-x20）。2) 反向驗證 `deadline: None`：失敗，`expected WouldBlock or TimedOut, got UnexpectedEof: failed to fill whole buffer`（reverse-deadline-none），已還原、`git status --porcelain` 為空。3) headless 全套：287 passed、1 failed（僅 `commands::claude::tests::supported_agents_native_reads_frontmatter`）、1 ignored（headless-full）。4) `pnpm run check:tauri-rust` exit 0。5) desktop `--workspace --lib remote_server::`：18 passed、0 failed（exit 0）。每步後追蹤檔無變更 |
| 未驗證 | 未跑完整 `pnpm run test:tauri-rust` 與 shell reveal_target 測試（依指示）；Windows 行為未驗證（僅依讀碼）；fb6d835 曾通過的原因未查證 |
| 下一步 | 整合者送審 213a434；待 p1、p2、shell 修正整合後重驗 desktop 全套 |
| 環境設定 | `pnpm install --frozen-lockfile`、`(cd node-sidecar && pnpm install --frozen-lockfile)`、`pnpm run build:tauri-sidecar`；無機密。耗時約 7.9 秒（pnpm store 已有快取；Rust target 為此 worktree 首次編譯，未另計） |
| 相關連結 | 規劃書 `better-agent-terminal-integ/docs/plans/2026-12-03-agents-scan-test.md` 增補 v2；Refs `agents-scan-test-plan-v2` |

試跑觀察：env 準備的 log 檔名標 base SHA（準備時尚未 commit）；commit 時我漏了 `git add` 致第一次 commit 空跑，已補，無副作用。

## r1 修正（最新）

| 欄位 | 內容 |
|---|---|
| 最新 SHA | `c78120d5f311cadd9862d9d3e6cb35e4404cf03a`（已推送），上一個受審 SHA `213a434`。本輪 diff（213a434..c78120d）：`remote_server.rs` 只動 `read_exact` 斷言上方註解，+5 -4，程式碼不變 |
| r1 處理 | 依 `review-p2-r1.md`：1) 註解改為「依 std 文件，Unix 通常回 WouldBlock、Windows 可能回 TimedOut；期限已過才開始的讀取回 TimedOut」；2) 「正式讀取迴圈（handle_client 與 accept_websocket_tls）接受兩種錯誤並另外檢查期限」，不再概括為所有正式呼叫端；3) 新 commit body 更正 213a434 訊息：「failed on macOS and Linux」實際只在 macOS 觀察到，Linux 為依平台行為推論、未實測（未 amend，因不得改寫歷史） |
| 已驗證 | 證據在 `evidence/p2/`（檔名含 c78120d 與 exit code）：diff 只動註解行（diff-c78120d-exit0.log，另以 grep 確認無非註解變更行）；單一測試 headless 跑 3 次全部通過（test-c78120d-run1..3-exit0.log）；`git status --porcelain` 為空（status-c78120d-exit0.log） |
| 未驗證 | 未重跑全套、desktop、`check:tauri-rust`（註解變更，依指示範圍）；Linux、Windows 未實測 |
| 下一步 | 整合者送審 c78120d（r2） |
