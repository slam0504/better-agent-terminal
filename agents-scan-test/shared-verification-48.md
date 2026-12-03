# agents-scan-test 4.8 共同驗證對照（使用者 2026-12-04 00:10 核定的流程例外）

## 核定內容

- p2、p3 在 4.5 時延後 4.6，整合分支上沒有帶各自 `Phase` 的 `chore(verify)`。
- 4.8 的「查找同 Phase 驗證 commit」條件，p2、p3 改為核對本檔列出的共同驗證、祖先關係，以及本檔已推送到 `origin/workflow-records`。
- p1 有同 Phase 驗證 commit（192db23），照草案原條件核對。
- 其餘條件不變：Reviewed-SHA、遠端條件式刪除（`--force-with-lease`）、本機分支頂端與 worktree 檢查。
- 不補造歷史驗證、不改寫既有 commit。
- 清理範圍只有 p1／p2／p3 階段分支與對應 worktree。整合分支 `feat/agents-scan-test`、紀錄分支、tag、原始證據都保留。

## 階段對照（機器核對用，每行格式固定）

- MAP p1 squash=8eac514a74f653929092f4cc25cc5344cb009318 reviewed=ce5b21570ac969582f44d715342150009b7ae362 review=review-p1-r1.md
- MAP p2 squash=13c4c10a8d8372e30fc719443e5a724bdeb90396 reviewed=c78120d5f311cadd9862d9d3e6cb35e4404cf03a review=review-p2-r2.md
- MAP p3 squash=d786b0f6d6ae1a9c9e1ed4d50373af9889a8d1e5 reviewed=4bda7787bba5835adace8bbef774531025fd718e review=review-p3-r2.md

## 共同驗證（機器核對用）

- VERIFY 192db2375a0b75622ef7aa0709cda14b31368535 validated=8eac514a74f653929092f4cc25cc5344cb009318 scope=p1,p2,p3
  - 三個階段整合後的共同驗證（4.6）。p2（13c4c10）、p3（d786b0f）、p1（8eac514）依序 squash，三者都是 8eac514 的祖先。
- VERIFY b7a29a3ef9ac915776e69846363434faa679c0c5 validated=8003132fba72027a0adb7103006443c7a34a6adb main-base=f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e scope=p1,p2,p3
  - 併入最新 main 之後的最終驗證（4.7 步驟 1，Codex review-47-r2 通過）。
  - p1、p2 的修正已被 main 的修正取代：8003132 相對 f4d616a 只差規劃書與 p3 的 `shell.rs`（證據 `evidence/integ-47c-diff-vs-main.txt`）。所以在最終版本裡，p1、p2 的程式內容等於 main 原有的內容，b7a29a3 驗證的是 main 修正後的版本，不是 p1、p2 原本的寫法。

## 合併回 main

- 4.7 步驟 2–3：`20a69fca18597950508fe8a27ddf0cb2f8b5f022`（--no-ff，parent 依序為 f4d616a、b7a29a3，檔案樹與 b7a29a3 相同），2026-12-04 00:14 推送，證據 `evidence/integ-47d-run.log`。

## 仍未驗證（本次核定不代表以下通過）

Windows、GUI、使用者驗收、sidecar 測試、TypeScript check 與 compile。
