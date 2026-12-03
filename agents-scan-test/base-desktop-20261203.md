# base 929c646 完整 desktop 對照與紀錄更正（2026-12-03）

## 核定範圍（使用者 16:18）
- 先補 base desktop 對照，再分開修正計時與 shell 兩項問題；p1 維持原通過標準（0 failed、不增加 ignored、不把 exit 101 記成通過）。
- 本次不核准送審或合併。計時問題另開 topic；shell 問題於 base 實測確認後另案修正，維持正式功能行為。

## base desktop 對照結果
- 腳本：`evidence/run-base-desktop.sh`（sha256 224c655dbe9caa2508576c96f6898e744fc14cdfd1ad5a575038440800f7ad52）
- 證據：`evidence/base-desktop/`（summary.txt、step1–5.log、各步 git-status）
- 受測：`better-agent-terminal-integ` HEAD 929c6468413397bc532433c6f4e6e393d578a3df，開始前工作目錄乾淨；五步皆未改動追蹤中檔案，未追蹤檔案 0。
- 步驟（與 p1 環境補齊相同）：pnpm install --frozen-lockfile → node-sidecar install --frozen-lockfile → build:tauri-sidecar → check:tauri-rust（以上 exit 0）→ test:tauri-rust exit 101。
- 主 crate：`307 passed; 3 failed; 1 ignored`；其他 9 個 crate 全部 ok，數字與 p1 desktop（env/step5.log）相同。
- 失敗僅有預期三項：
  - `commands::claude::tests::supported_agents_native_reads_frontmatter`（claude.rs:6699，left 4）
  - `commands::shell::tests::reveal_target_falls_back_to_the_nearest_existing_ancestor`（shell.rs:205）
  - `remote_server::tests::login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth`（remote_server.rs:4172，left WouldBlock）
- 對照 p1 c4e4fbc desktop：308/2/1，差異只有 agents 測試由失敗變通過。shell 失敗在 base 已存在，不是 p1 造成。
- step5.log sha256 7fbb20e5a70da0d231ad7f16120c77cdb9976ab0a117ddeba1981bcb2ff5d02d

## 負載紀錄
- 開始前（16:19:35）load 6.35／5.23／6.26（10 核），沒有其他 cargo／rustc 程序；主要負載來自系統程序 mediaanalysisd。
- step4 後 25.11、step5 後 32.16：負載升高的時間與本次編譯重疊，但無法確認全部由本次編譯造成。只在每步前後取樣 cargo／rustc（皆為 0），不能排除期間曾有其他工作。此限制不影響「base 已有相同三項失敗」的結論。
- 另一 session（s13，bat-int-s3-phase2a）也在處理同一個 shell 測試，該測試使用固定暫存目錄 `temp_dir()/bat-reveal-target-test`；本次執行期間未偵測到該 session 的 cargo 程序，但兩邊之後同時跑 desktop 測試仍有碰撞風險。

## 紀錄更正：p1 agents 測試通過次數
先前回報的「9 次」更正為 **6 次**；保存的 log 中找不到另外 3 次的來源。
| log | sha256 前 12 碼 |
|---|---|
| p1-single-headless.log | 05505939b31c |
| p1-headless-full.log | ca97655e2263 |
| diag/p1-run1.log | 048f3586db1e |
| diag/p1-run2.log | b90719f5bcc3 |
| diag/p1-run3.log | f70cfbaabb70 |
| env/step5.log | 0a07f44f13d6 |
（p1-check-tauri-rust.log、p1-test-tauri-rust.log 因缺 sidecar 建置產物而編譯失敗，未執行測試。）

## 下一步（待另開 session）
1. 計時 topic：修正 login_deadline 測試，保留「零碎資料仍受絕對期限限制、認證後可解除期限」的驗證；若需更動正式錯誤處理，先提出呼叫端影響送審。
2. shell topic：修正測試與實作的矛盾（`/` 回退），維持正式功能行為；注意與 s13 的 G 修正協調，避免重複修正或衝突。
3. 兩項整合後：更新 p1 候選 SHA，重跑單一測試、完整 headless、Rust check、desktop 測試，要求 0 failed、不增加 ignored，再送審。

## 2026-12-03 16:34 使用者核可與後續調整
- 核可 base 對照結果與 6 次更正；負載表述依上段收斂。
- 計時 topic：另開 session，沿用 16:18 核定範圍與驗證要求。
- shell：不另做修正，與 s13 G 方案共用同一份修正；接續前先取得 G 的方案路徑、受審 SHA、修正範圍與驗證證據再決定納入方式。G 內容未核定，也未通知 s13 session。
- 固定暫存目錄的碰撞風險須納入 G 審查；修正完成前兩邊 desktop 測試依序執行。
- p1 仍不具備送審或合併條件。
