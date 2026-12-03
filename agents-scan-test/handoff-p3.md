# 交接紀錄：agents-scan-test-p3

| 欄位 | 內容 |
|---|---|
| 目前狀態 | 分支 `feat/agents-scan-test-p3-shell-reveal`，頂端 SHA `4bda7787bba5835adace8bbef774531025fd718e`（已推送），base `agents-scan-test-base-v2`（13c4c10）。worktree：`/Users/eason/playground/external/better-agent-terminal-p3`。兩個 commit：`da3b4d9`（cherry-pick -x 7073993，無衝突）與 `4bda778`（隔離修正）。diff 只有 `src-tauri/src/commands/shell.rs`，+26 -8，只在 `reveal_target_falls_back_to_the_nearest_existing_ancestor` 內 |
| 已做的決定 | 唯一目錄以 `create_dir`（目錄已存在即失敗）搭配 process id、時間 nanos、重試計數建立，最多重試 100 次；只刪除自己建立的目錄；G 的斷言全部保留；只用 std |
| 已驗證（註：第 2 項並行與反向對照已被 Codex r1 判定無效，見下方「r2 重跑」；其餘項目維持） | 證據在 `records/agents-scan-test/evidence/`，檔頭皆有 SHA 與指令。1) `p3-single.log`：1 passed、exit 0。2) [無效：r1 指出短名稱加 --exact 選到 0 個測試、final-rerun 用 headless binary] `p3-dual-final.log`、`p3-dual-final-rerun.log`：兩個程序同時執行，30 輪、失敗 0。3) `p3-check.log`：`check:tauri-rust` exit 0。4) `p3-desktop.log`：309 passed、1 failed（僅 `commands::claude::tests::supported_agents_native_reads_frontmatter`）、1 ignored。5) `p3-headless.log`：287 passed、1 failed（同一測試）、1 ignored。6) `git diff agents-scan-test-base-v2..HEAD --stat` 只有 shell.rs。[無效，同上；以下原記載保留，其中「未重現碰撞」與「重疊機率低」的推測不成立] 反向對照（G 版 da3b4d9）：`p3-dual-reverse-G.log` 30 輪、`p3-dual-reverse-G-300.log` 300 輪，失敗皆為 0，未重現碰撞（測試約 0.00s，兩程序重疊機率低），因此隔離修正的效果沒有被實測證明，只是依讀碼推論 |
| 未驗證 | Windows 行為未驗證；失敗時（panic）殘留目錄的行為未實測（目錄碰撞已於 r2 在 G 版重現 18/300，p3 0/300；Codex r2 通過） |
| 下一步 | 整合者送 Codex 審查第 2 輪（受審 SHA 仍為 4bda778，程式碼未改，補的是並行證據 r2），通過後另行核定合入整合分支 |
| 環境設定 | `pnpm install --frozen-lockfile`、`(cd node-sidecar && pnpm install --frozen-lockfile)`、`pnpm run build:tauri-sidecar`，log：`p3-env-prep.log`；耗時 8 秒（pnpm 有快取；Rust target 首次編譯另計）。腳本 `.scratch/dual.sh` 在 worktree 內，已列入 `.git/info/exclude` |

試跑觀察：反向對照用暫存 worktree 並共用 p3 的 CARGO_TARGET_DIR，導致 bat-agent-bridge 測試（用編譯時路徑找 tauri.conf.json）沿用指向已刪除暫存 worktree 的舊 artifact，desktop 全套第一次出現 2 個額外失敗（`tauri_conf_*`）。已 `cargo clean` 後全部重跑，上列結果皆為重跑後。建議之後反向對照用獨立 target 目錄。

## r2 重跑（回應 Codex r1，review-p3-r1.md）

程式碼未改、無新 commit；p3 HEAD 仍為 `4bda7787bba5835adace8bbef774531025fd718e`，工作目錄乾淨。原 `p3-dual-*.log` 保留不動，視為無效。

- 腳本：`evidence/p3-dual-r2.sh`（worktree 內為 `.scratch/dual-r2.sh`）。用 desktop 測試 binary（`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-run --message-format=json` 取得）、完整名稱 `commands::shell::tests::reveal_target_falls_back_to_the_nearest_existing_ancestor` 加 `--exact`；先 `--exact --list` 須恰列 1 個，否則 exit 2；每輪同時啟動兩程序，各須 exit 0 且輸出含 `running 1 test`、`test result: ok. 1 passed`；有失敗輪則腳本 exit 非 0（已用 `/bin/true` 做負向檢查，得 exit 2）。
- p3 4bda778：`bash .scratch/dual-r2.sh <p3 desktop binary 9dafcda6ad21a9b1> 30 4bda778... .scratch/r2-out`，證據 `evidence/p3-dual-r2.log`。`--list` 恰列 1 個測試；30 輪、失敗輪 0、腳本 exit 0。判定：通過。
- G 反向對照 da3b4d9：獨立 worktree `/Users/eason/playground/external/.scratch-p3-g`、獨立 `CARGO_TARGET_DIR=/Users/eason/playground/external/.scratch-p3-g-target`，環境準備依本檔「環境設定」（log：`evidence/p3-g-r2-env.log`），同一腳本 300 輪，證據 `evidence/p3-dual-reverse-G-r2.log`。結果：300 輪、失敗 18 輪、腳本 exit 1（單一程序 exit 101，另一程序 exit 0）。錯誤訊息：`assertion left == right failed`（left 為 temp 目錄、right 為 `.../T/bat-reveal-target-test`，shell.rs:205）、`remove subtree: Os { code: 66, kind: DirectoryNotEmpty }`（shell.rs:202／203）。即 G 版固定目錄名稱在並行時重現碰撞；不影響完成判定。
- 清理：暫存 worktree 與其 target 已移除，`git worktree list` 不含；p3 的 target 未變動（僅執行 `cargo test --no-run`，結果 Finished，沒有重新編譯）。

## 整合者補充（2026-12-03 18:2x）
- G 版 300 輪失敗 18 輪（約 6%），p3 只跑 30 輪的證據力不足，整合者以同一腳本 `evidence/p3-dual-r2.sh`、同一 desktop binary 在 `4bda778` 補跑 300 輪：`ROUNDS=300 FAILED_ROUNDS=0`，腳本 exit 0（`evidence/p3-dual-r2-300.log`）。工作目錄仍乾淨。
