本輪需修正：隔離程式碼符合規劃意圖，但並行驗證沒有實際執行目標測試，完成條件 3 尚未達成。

- 基準 SHA：`ec9c54403bfb0f072d23b165a7eb87f815a8fad6`
- 受審 SHA：`4bda7787bba5835adace8bbef774531025fd718e`
- 審查：`agents-scan-test-p3` 第 1 輪，依草案 4.4。
- 規劃依據：已用 `git show` 讀取基準 SHA 中的「增補 v3」。
- 本機 HEAD 與本機遠端追蹤分支均等於受審 SHA；工作目錄乾淨。未執行 fetch，未修改檔案或執行 git 寫入。

**問題清單**

1. **[P1] 並行腳本選不到目標測試，全部退出碼為 0 不能作為隔離證據。**

   [.scratch/dual.sh:5](/Users/eason/playground/external/better-agent-terminal-p3/.scratch/dual.sh:5) 與第 6 行使用短名稱搭配 `--exact`：
   `reveal_target_falls_back_to_the_nearest_existing_ancestor --exact`。

   本輪直接執行現有 desktop binary，確認結果為 `running 0 tests`、`311 filtered out`、exit 0；改用完整名稱加 `--exact --list` 才列出 1 個測試。

   此外，[p3-dual-final-rerun.log:2](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/p3-dual-final-rerun.log:2) 指向 `better_agent_terminal_lib-24ccc73337a851f4`，這是 headless binary。`commands/mod.rs` 將 `shell` 限於 desktop feature，本輪確認該 binary 即使使用完整名稱也列出 0 個測試。

   因此兩份 final 紀錄，以及 G 版的 30／300 輪反向對照，都不能證明目標測試曾並行執行。「未重現碰撞」目前不能歸因於測試太快或重疊機率低。

   請使用 desktop binary 與完整測試名稱重跑，每個子程序都須確認**恰有 1 個目標測試執行且通過**，保存原始輸出。腳本也應在失敗時回傳非 0；目前最後的 `echo` 會讓腳本本身成功退出。

2. **[P2] 交接紀錄須修正並行驗證的判定。**

   [handoff-p3.md:7](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/handoff-p3.md:7) 將上述紀錄列入「已驗證」，並推測反向對照未碰撞的原因，與本輪確認的測試選取結果不符。請保留原始紀錄，另補修正版指令、輸出與判定，清楚區分原無效結果及重跑結果。

**程式碼與 commit 核對**

- `da3b4d9f79768e4107fd94d682340cff7bfa4756` 與 s13 G `707399392194674a4a3b7aab21c53fe2d7634f46` 的 patch、修改後 `shell.rs` blob 均完全相同；訊息包含正確的 cherry-pick `-x` 來源。
- `agents-scan-test-base-v2` 起依序只有 G cherry-pick、隔離修正兩筆 commit。階段 diff 僅 `shell.rs`，`+26/-8`，全部位於指定測試函式內。
- `4bda778` 從 `let nested = ...` 起至檔尾與 G 完全一致，因此 G 的六個情境及全部斷言均保留。
- 正式函式與其他正式程式碼未變；未新增依賴。
- 基準 SHA 與受審 SHA 的直接 diff 另顯示規劃書缺少 v3，原因是階段從較早的 `13c4c10` 分出，符合使用者已說明的分支安排，不列為誤刪。
- 兩筆 commit 的技術敘述均可由 diff 支持。`4bda778` 使用「could delete」描述既有風險，沒有宣稱已實測重現碰撞或完成並行驗證；未發現超出證據的驗證宣稱。G 訊息沿用來源，本輪不要求為補格式而改寫指定 cherry-pick。

**目錄隔離及失敗行為**

[shell.rs:175](/Users/eason/playground/external/better-agent-terminal-p3/src-tauri/src/commands/shell.rs:175) 使用 PID、時間與重試序號產生候選名稱，再以 `create_dir` 成功作為取得目錄的條件。既有目錄不會被覆用；即使名稱碰撞，也會重試，最多 100 次後明確失敗。

依讀碼判斷，兩個遵循此實作的程序或 worktree 不會取得同一個仍存在的目錄。刪除對象只有自己建立的 `removed` 子樹及 `dir`，不會掃描或刪除其他同前綴目錄。這支持並行隔離設計，但尚缺有效的並行實測。

失敗時的殘留行為如下：

- 建立根目錄失敗時，不會刪除既有候選目錄。
- 成功建立根目錄後，若 fixture 操作或斷言 panic，末尾清理不會執行，會留下本次目錄。
- 正常結束時，`remove_dir_all(&dir).ok()` 會忽略清理錯誤，也可能留下目錄。
- 殘留目錄不會被後續執行直接覆用。規劃未要求失敗時保證清理，因此此項列為限制，不另列阻擋問題。

**完成條件 1–6 與驗證結果**

| 條件 | 判定與證據 |
|---|---|
| 1：兩筆 commit、修改範圍 | 符合；已核對歷史與 diff。 |
| 2：斷言、唯一目錄、清理範圍 | 靜態審查符合；有效並行實測尚缺。 |
| 3：單測與多輪並行 | 單測符合，並行不符合。`p3-single.log` 確實執行 1 個目標測試並通過；並行紀錄無效。 |
| 4：Rust check | 保存的 `p3-check.log` 標示受審 SHA，exit 0。 |
| 5：desktop、headless 全套 | 保存結果符合核定條件，詳見下文。 |
| 6：原始輸出與 SHA | 主要單測／check／全套紀錄已保存且標示受審 SHA；並行輸出被丟棄，須補有效證據。 |

保存的 desktop 紀錄中，各 workspace crate 均通過；主程式為 **309 passed／1 failed／1 ignored，exit 101**。headless 為 **287 passed／1 failed／1 ignored，exit 101**。兩者唯一失敗皆為 `commands::claude::tests::supported_agents_native_reads_frontmatter`，符合 v3 允許的結果；不能稱為全套通過。desktop 紀錄也明列 shell 目標測試通過。

本輪另執行 `git diff --check`，通過。

**未驗證項目與試跑觀察**

- 本輪未重跑會建立 fixture 或編譯產物的單測、並行測試、Cargo check／全套，也未執行 TypeScript check 或 compile；環境為唯讀。上述測試結論除測試選取診斷外，均來自保存紀錄。
- Windows、真正跨 worktree 並行、panic／清理失敗的殘留行為未實測。
- 原反向對照無效。修正後若 G 仍未重現碰撞，只能表示該次排程未觀察到碰撞，不能證明 G 安全或量化修正效果；v3 並未要求一定重現 G 碰撞。
- 交接記載共用 `CARGO_TARGET_DIR` 曾造成編譯時路徑污染；目前保存的重跑結果符合條件，但初次額外失敗的完整輸出未見於指定證據，無法獨立還原。後續應使用獨立 target 目錄。
- 本輪最關鍵的試跑觀察是：**Rust 測試程序在選中 0 個測試時仍會成功退出，驗證工具必須同時檢查測試數量。**

審查結論：需修正