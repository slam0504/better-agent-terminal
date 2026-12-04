受審檔 SHA-256 與指定值一致。第 2 輪 **4 項阻擋、4 項建議的核心問題均已修正**；本輪未發現阻擋核准執行的問題，另有 3 項建議。

以下方案行號均指 [r3 受審稿](/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-g5-acceptance-plan-draft-20261204-r3.md)。程式行號均以 `git show` 核對指定版本：BAT `3784520e5e36397d1a5e1f70408c1acbc1db4fa4`、Mailroom `d9aa33f529aece9a78ec09ecaf7a8edf34e6876c`。

**第 2 輪八項意見核對**

| 前輪項目 | 判定 | r3 實際內容 |
|---|---|---|
| 阻擋 1：腳本尚未建立就使用 | 已修正 | 第199、211行先建立目錄、寫入腳本並檢查語法，之後才呼叫；MCP 參數明列完整 `$G/ws`。 |
| 阻擋 2：停止後可能刪除既有 MCP 設定 | 已修正 | 第203、541–545行以本次成功新增後的 flag 限定移除；P0 衝突、尚未新增及新增未確認者均不自動移除。 |
| 阻擋 3：Restart 過早要求新 SDK 子程序 | 已修正 | 第408、447行先送 R-ENV，再核對新舊 SDK 子程序；符合 `startSession` 與 `ensureLiveQuery` 的分工。 |
| 阻擋 4：V8a 備援不足、錯值處置矛盾 | 已修正 | 第71、497、500行刪除備援，明列四個 PID、必要鍵與預期值；無法取得與錯值分別分類，兩者皆停止。操作細節另見建議。 |
| 建議 1：MCP 鍵存在與值型別混淆 | 已修正 | 第338–345行以鍵存在判衝突，異常值不會被當成不存在；`present` 已核對 command、URL、state-dir。 |
| 建議 2：snapshot 欄位與退出碼不足 | 已修正 | 第264–270行檢查 ID 與欄位型別；第292行涵蓋所有非零退出碼；用法已列 `--new <cwd>`。 |
| 建議 3：B3／B4 表格及 B7 循環前提 | 已修正 | B4 恢復獨立列；第131–136行區分進 V2 前的暫行判定與 V2 後的最終判定，bridge 核對亦延後至存在時。 |
| 建議 4：查詢、重試及失敗分類衝突 | 已修正 | 第63、68、293–295、535行已區分預定查詢與失敗重試；H10 不再允許驗收中改用 runner 重建。 |

`diff -u r2 r3` 所見改動均可對應修訂紀錄或必要連動，未發現額外產品測試擴張或紀錄以外的非預期改動。

**問題清單**

| 嚴重度 | 方案行號 | 問題 | 證據 | 建議修法 |
|---|---|---|---|---|
| 建議 | 497 | client 啟動使用相對執行檔路徑，PID 比對卻描述為 pe-integ 完整路徑，兩者表示法未明確對齊。 | 啟動指令為 `./src-tauri/target/debug/BetterAgentTerminal`；辨識條件要求 args 恰為 pe-integ 執行檔。不能預設 `ps args` 會轉成絕對路徑。 | 啟動指令直接使用完整執行檔路徑，與 PID 比對條件一致。現有「不唯一或找不到即停止」已防止誤判通過，因此不列阻擋。 |
| 建議 | 71、497 | 「BAT 啟動後 sidecar 即存在」仍缺啟動路徑依據。 | BAT `src-tauri/crates/bat-agent-bridge/src/lib.rs:3–5,291–353,381–390` 明示首次呼叫才啟動 sidecar；`:519–520` 只證明啟動時設定環境變數。尚未證明 client 初始畫面必然先觸發該呼叫。 | H13 補述延遲啟動機制，保留目前取不到 PID 即停止的規則；若要加入確定觸發方式，應事先寫入方案，執行時不可臨時補做。 |
| 建議 | 73、350–374 | `present` 未檢查 `type=stdio` 與 `mcp` 子命令，人工比對目前輸出也看不到這兩項。 | 腳本只輸出及驗證 command、URL、state-dir；H15 的結構假設包含 `type` 與 `args[0]`。 | 若要讓 P4 一併驗證 H15，可補上這兩項固定值檢查，毋須傾印完整 args 或 env。既有新增指令已明列正確子命令，且 V2 仍須實際綁定成功，因此不列阻擋。 |

**實際核對且正確的項目**

- **V3 可行性與判定範圍正確。** runner 的 isolated 模式預建 profile，沒有禁止多 profile；`app_open_new_instance` 建立各 profile 視窗，`WindowEntry.profile_id` 各自保存身分，owner 取自該視窗。證據：runner `143–195`、`commands/app.rs:689–734`、`window_registry.rs:815–848`、`commands/notification.rs:461–485`。第437行已將實機結論限縮為排除固定取 active 第一項／最後一項，沒有宣稱實機排除所有 selected 推導。
- **V8a 路徑與 host／alias 對照正確。** client 經 profile context，host 覆寫 `options.profileId`，再經 owner 登記與注入。證據：`remote_client.rs:522–527,631–642,690–700,842–845`、`profile_context.rs:336–343`、`remote_server.rs:2169–2172,2387–2411,2491–2492`。預期 host `profile-b` 且不同於 client alias，足以辨別這兩種來源。
- **V8b 沒有默認略過。** 第182–191行交代未查證 GUI 入口、自寫驅動的缺口與單元層級替代；相關 headless 測試存在於 `remote_server.rs:4988–5010`，本輪未執行。
- **V4a／V4b 時序成立。** Restart options 不含 `profileId`（`WorkspaceView.tsx:1170–1182`）；`startSession` 保存 session 狀態（`claude-session.mjs:146–185`），query 另由 `ensureLiveQuery` 建立（`claude-send.mjs:1204–1258`）。Reload 自行重建並等待初始化（`:1343–1370`），方案與 §8.0 一致。
- **V7 錯誤文字逐字相符。** 與 Mailroom `bat.py:278–280` 一致；V7-0 也先確認 A2 不在 default snapshot，避免測錯前提。
- **建置、服務參數與環境變數名稱正確。** BAT `package.json:98–105`、runner `237–255` 支持 §3.1；Mailroom `cli.py:29–65,103–149` 支持 P3／P4。`BAT_TAURI_DATA_DIR` 由 `app_data.rs:5,63–67` 讀取，`BAT_SIDECAR_DATA_DIR` 由 `data-paths.mjs:14–17` 讀取，sidecar 啟動亦設定此值（bridge `lib.rs:519–520`）。
- **隔離與停止規則可判定。** 測試資料、18865／19876、host／client 資料目錄均分開；不使用日常 BAT 當 client。證據限縮規則排除 token、key 原文及完整程序環境。MCP 新增未確認時明列殘留待處理，沒有宣稱自動還原完成。
- **D1–D8、H1–H15 已列主要執行前提。** H15 有標明本次新增結果未實測；本輪未讀取 `~/.claude.json` 的值，也不採其歷史描述作為本次確認。
- **未發現超出 r6 §5 的多餘必做產品測試。** 建置來源、PID 與隔離檢查屬驗收準備及證據核對。

**使用者要求逐項判定**

| 要求 | 判定 |
|---|---|
| 1. 涵蓋 V1–V8，V4a／V4b 分列 | 滿足；V8b 明列未執行、原因與替代。 |
| 2. SHA、建置來源、操作、預期、證據與停止條件 | 滿足文件要求；建置對應明確限定為間接證據。 |
| 3. V3／V8 可行性及未查證處置 | 滿足；實機假設失敗有停止處置。 |
| 4. 尚未驗證項目明列 | 滿足。 |
| 5. Codex 缺變數只作觀察 | 滿足；§9、O1 未計入驗收失敗。 |
| 6. 驗收中不改程式、任一不符停測 | 滿足；沒有恢復失敗後繼續的例外。 |
| 7. 不動日常 profile／服務／資料 | 隔離設計滿足；實際效果仍須執行時依證據確認。 |

**未驗證項目**

本輪僅核對文件、r2／r3 diff、檔案雜湊及指定 SHA 原始碼。未修改檔案、未做任何 Git 寫入或 fetch，未建置、啟動服務或執行測試；未執行方案腳本，包含語法檢查。

實際建置來源、editable 安裝現況、GUI、多實例、四個 PID／環境擷取、MCP 新增與移除、V1–V8 實機結果均未驗證。Windows、headless、detached、release 非 default、Codex／agy、cargo fmt／clippy、V8b、舊 session 直接 Reload 等，仍依 §9 列為未驗證。

`git show` 出現系統快取寫入遭唯讀沙箱拒絕的警告，但指定物件內容均有回傳，未因此略過上述核對。本結論是方案審查通過；文件所列使用者決定與執行核准仍須完成。

審查結論：通過