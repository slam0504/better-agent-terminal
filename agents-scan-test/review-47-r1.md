本輪需修正的是「核對失敗後仍繼續推送」的流程處置；程式內容、tree 與保存的測試結果未發現阻擋問題。事後核對足以支持受審版本的技術結果，但不能追認當時的流程合規性。

**審查範圍與版本**

- 審查：`agents-scan-test`，草案 4.7 步驟 1 第 1 輪，含衝突備註及 4.4。
- 整合前頂端：`192db2375a0b75622ef7aa0709cda14b31368535`
- Main-Base：`24748f1c8e3d623c39932ead2edebf3604dbe7b2`
- 受審 merge／Validated-SHA：`7066dc243d4e097db8ed2b48588b0416ee6e84d4`
- 受審驗證紀錄：`76d8c5df4ce1d161fd95b18df3aab2024b1c67d8`
- p3 Reviewed-SHA：`4bda7787bba5835adace8bbef774531025fd718e`

本機 HEAD 與 `origin/feat/agents-scan-test` 追蹤參照均為受審驗證紀錄，工作目錄乾淨。本輪只讀，未修改檔案或執行 git 寫入。

**問題清單**

1. **需修正：核對失敗後繼續執行，尚缺使用者對流程例外的處置。**

   [integ-47-run.log:12](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/integ-47-run.log:12) 明確記錄 `resolve exit=1`，隨後仍設定 VERIFY_SHA、建立驗證 commit 並推送。

   [SKILL.md](/Users/eason/playground/workflow/git-branch-workflow/skill/SKILL.md) 第 6 節第 4 點明定：「任何 `test` 核對失敗或整段回傳非 0，停止並回報」，且草案未規定的處理方式須問使用者。4.7 的衝突接續備註允許處理預期的 merge 衝突，沒有授權忽略後續核對失敗。

   本次失敗來自差異清單漏列規劃書，並非已發現程式內容錯誤。本輪獨立核對全部 tree、parents、blob 及驗證 trailer，結果均成立，因此**沒有證據顯示這次失敗污染了受測內容或測試結果**。但事後補核對只能補足結果證據，無法補回當時應停止的程序。

   修正方式：由使用者明確核定是否接受本次流程例外，將處置追加至紀錄分支後再送審；若不接受，依核定方式重新執行受影響步驟。目前紀錄只有揭露例外與補核對結果，尚未記載這項核定。此項不要求修改程式或改寫既有 commit。

**內容與衝突審查結果**

- merge 的兩個 parent 正確，依序為 `192db237…`、`24748f1c…`。
- 對兩個 parent 執行完整遞迴 tree 比對：
  - 相對第一個 parent，共 69 個路徑變動，全部與 Main-Base 的對應項目相同。
  - 相對 Main-Base，只有新增規劃書與修改 `src-tauri/src/commands/shell.rs`。
  - 未發現不同於兩個 parent 的新內容、模式變更或其他夾帶修改。
  - 規劃書與第一個 parent 相同。

- `claude.rs`、`remote_server.rs` 與 Main-Base 的完整 blob 相同。共同祖先至整合前版本在這兩檔的差異，分別只有 p1 的測試改名／呼叫目標，以及 p2 的錯誤種類斷言／註解。結合 run.log 的衝突區塊紀錄，結果符合「衝突採 main，另將自動合入的測試名稱改回 main 原名」，未發現額外內容調整。

- `shell.rs` 在 merge、整合前版本及 p3 Reviewed-SHA 的 blob 均為：
  `c7f159861dbdf7f73aa3bf363d67d31d0725eae7`。
  Main-Base 則為原版 `4565e0637071b0d168675ddb05a21dd5fc2c8fbd`。差異只在目標測試函式內。

- **p1 由 main 取代的判斷成立。**  
  [claude.rs:7035](/Users/eason/playground/external/better-agent-terminal-integ/src-tauri/src/commands/claude.rs:7035) 的測試明確傳入 `Some(&fake_home)`；被呼叫的 helper 只掃描傳入的專案與假家目錄，不讀取執行者 HOME。筆數、name、description、model 四項原斷言保留，另驗證全域合併與專案同名項目優先。

- **p2 由 main 取代的判斷成立。**  
  [remote_server.rs:4332](/Users/eason/playground/external/better-agent-terminal-integ/src-tauri/src/remote_server.rs:4332) 接受的集合仍是 `TimedOut`、`WouldBlock`；順序與錯誤訊息不同不影響斷言語意。期限到期後寫入失敗、解除期限及恢復讀取的斷言保留。

- merge commit 訊息的技術陳述均有內容證據支持。「程式差異只剩 shell.rs 測試」沒有排除另外存在的規劃書，也未宣稱尚未完成的測試已通過。

**驗證結果**

驗證 commit 的 parent 為受測 merge，以下 trailer 均正確且可由 Git 解析：

- `Validated-SHA: 7066dc243d4e097db8ed2b48588b0416ee6e84d4`
- `Main-Base: 24748f1c8e3d623c39932ead2edebf3604dbe7b2`

兩者 tree 同為 `eb8b9079680b613d669b23f2a4c0f028f24ed955`，驗證 commit 沒有程式變更。`git diff --check` 通過。

本輪核對保存輸出，未重新執行建置或測試：

| 項目 | 前次 4.6 | 本次 4.7 |
|---|---:|---:|
| `check:tauri-rust` | 記錄 exit 0 | 記錄 exit 0；輸出無 error |
| desktop 主程式 | 310 passed／0 failed／1 ignored | 321／0／1 |
| bat-accounts | 11／0／0 | 13／0／0 |
| bat-remote-protocol | 45／0／0 | 46／0／0 |
| desktop 其他 7 個 crate | 全部通過 | 數量不變，全部通過 |
| headless | 288／0／1 | 303／0／1 |

逐名比對結果：

- desktop 新出現 15 個名稱、移除 1 個，淨增 14，與主程式及兩個 crate 的增量一致。
- headless 新出現 16 個名稱、移除 1 個，淨增 15。
- 新出現的名稱均包含改回的 `supported_agents_native_reads_frontmatter`；移除的是 `scan_agents_dir_reads_frontmatter`。因此 15／16 是**名稱集合的新增數，包含這次改名**。
- ignored 均為原有的 `supported_commands_native_reads_project_commands`，沒有增加。
- desktop 三個目標測試均為 `ok`；headless 的 agents、login_deadline 均為 `ok`，shell 測試未包含於該套件中。

環境輸出支持完成兩處 pnpm 安裝與 sidecar 建置；run.log 記錄整段 1b exit 0，與各測試輸出相符。紀錄對測試數變動的說明實質成立。

**未驗證項目**

- 唯讀限制下未獨立重跑 Cargo check、desktop／headless 測試；以上是保存證據的核對結果。
- 未執行 TypeScript check、compile、sidecar 測試、封裝、Windows、GUI 或使用者驗收。
- 未保留本次執行腳本供逐行核對，無法完整重建歷史控制流程；run.log 已直接證實失敗後繼續執行。
- 未即時查詢遠端；遠端頂端判斷依本機追蹤參照與保存的成功推送輸出。
- 本輪不涵蓋 main 新增功能的完整審查，也不構成合併／推送 main 或 4.8 清理的授權。

**試跑觀察**

同一次腳本呼叫保留 MAIN_BASE 與 VERIFY_SHA，能處理跨工具呼叫變數消失的問題；但各段之間仍須傳遞成功條件。本次只檢查工作目錄乾淨的接續行，無法阻止先前核對失敗後繼續。

原始失敗與事後核對已保留，足以支持本輪判讀。後續應先處理上述流程例外；是否修訂通用草案，另由使用者決定。本輪 here-document 曾受唯讀限制阻擋，改用 `python3 -c` 完成核對，未產生檔案。

審查結論：需修正