# 交接紀錄：agents-scan-test-p3

| 欄位 | 內容 |
|---|---|
| 目前狀態 | 分支 `feat/agents-scan-test-p3-shell-reveal`，頂端 SHA `4bda7787bba5835adace8bbef774531025fd718e`（已推送），base `agents-scan-test-base-v2`（13c4c10）。worktree：`/Users/eason/playground/external/better-agent-terminal-p3`。兩個 commit：`da3b4d9`（cherry-pick -x 7073993，無衝突）與 `4bda778`（隔離修正）。diff 只有 `src-tauri/src/commands/shell.rs`，+26 -8，只在 `reveal_target_falls_back_to_the_nearest_existing_ancestor` 內 |
| 已做的決定 | 唯一目錄以 `create_dir`（目錄已存在即失敗）搭配 process id、時間 nanos、重試計數建立，最多重試 100 次；只刪除自己建立的目錄；G 的斷言全部保留；只用 std |
| 已驗證 | 證據在 `records/agents-scan-test/evidence/`，檔頭皆有 SHA 與指令。1) `p3-single.log`：1 passed、exit 0。2) `p3-dual-final.log`、`p3-dual-final-rerun.log`：兩個程序同時執行，30 輪、失敗 0。3) `p3-check.log`：`check:tauri-rust` exit 0。4) `p3-desktop.log`：309 passed、1 failed（僅 `commands::claude::tests::supported_agents_native_reads_frontmatter`）、1 ignored。5) `p3-headless.log`：287 passed、1 failed（同一測試）、1 ignored。6) `git diff agents-scan-test-base-v2..HEAD --stat` 只有 shell.rs。反向對照（G 版 da3b4d9）：`p3-dual-reverse-G.log` 30 輪、`p3-dual-reverse-G-300.log` 300 輪，失敗皆為 0，未重現碰撞（測試約 0.00s，兩程序重疊機率低），因此隔離修正的效果沒有被實測證明，只是依讀碼推論 |
| 未驗證 | 目錄碰撞在 G 版未能重現；Windows 行為未驗證；Codex 審查尚未進行 |
| 下一步 | 整合者送 Codex 審查 4bda778（範圍含目錄碰撞），通過後另行核定合入整合分支 |
| 環境設定 | `pnpm install --frozen-lockfile`、`(cd node-sidecar && pnpm install --frozen-lockfile)`、`pnpm run build:tauri-sidecar`，log：`p3-env-prep.log`；耗時 8 秒（pnpm 有快取；Rust target 首次編譯另計）。腳本 `.scratch/dual.sh` 在 worktree 內，已列入 `.git/info/exclude` |

試跑觀察：反向對照用暫存 worktree 並共用 p3 的 CARGO_TARGET_DIR，導致 bat-agent-bridge 測試（用編譯時路徑找 tauri.conf.json）沿用指向已刪除暫存 worktree 的舊 artifact，desktop 全套第一次出現 2 個額外失敗（`tauri_conf_*`）。已 `cargo clean` 後全部重跑，上列結果皆為重跑後。建議之後反向對照用獨立 target 目錄。
