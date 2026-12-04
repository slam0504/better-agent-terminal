本輪未發現阻擋問題，另有 3 項建議。r3、r4 的 SHA-256 均與指定值相符；結論僅適用指定修改及其連動，不代表 G5 執行核准。

以下方案行號均指 [r4 受審稿](/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-g5-acceptance-plan-draft-20261204-r4.md)。程式行號均以 `git show` 核對 BAT `3784520e5e36397d1a5e1f70408c1acbc1db4fa4`；Mailroom 指定版本亦已讀取，未重審前輪通過部分。

**問題清單**

| 嚴重度 | 方案行號 | 問題 | 證據 | 建議修法 |
|---|---|---|---|---|
| 建議 | 20、83、219 | 將首次啟動時點只歸給 `startSession`，表述過強；但建立本機 Claude terminal 可觸發 sidecar 的操作依據成立。 | `ClaudeAgentPanel.tsx:2428` 在 `:2552` 的 `startSession` 前先呼叫 `getSessionState`；`commands/claude.rs:5028–5051,3497–3504` 顯示該查詢也會進入 `sidecar_call`。 | 改為「建立並掛載本機 Claude 面板會觸發 sidecar；可能在前置 `getSessionState` 時已啟動，`startSession` 亦會經相同啟動機制」。避免寫成 P6 前必然不存在。 |
| 建議 | 83、516 | 「不送訊息就不會啟動 SDK 子程序」應限於指定 C0 操作，不能概括其他面板操作。 | `claude-session.mjs:146–185` 的確不建 LiveQuery；但 `ClaudeAgentPanel.tsx:2655–2662` 開啟模型清單會呼叫 `getSupportedModels`，後者在 `claude-readonly.mjs:304–315` 建立獨立 SDK query。 | 寫成「本次新建 C0、僅顯示面板且不送訊息的流程，不由 `startSession` 建立 SDK query／bridge」；補明不開模型清單。現有「出現子程序只記錄」可保留。 |
| 建議 | 225 | 「兩支腳本尚未實際執行」與同段記載 `q-mcp.py` 已跑合成資料案例矛盾。 | 同段明列抽出腳本、執行六例及退出碼。 | 改為「尚未對真實資料執行；`q-mcp.py` 已以合成資料檢查，`q-snapshot.py` 僅做語法檢查」。這些歷史結果本輪未重新驗證。 |

**實際核對且正確的項目**

- **A：修訂範圍符合。** 已檢視完整 `diff -u r3 r4`，各改動均可對應修訂紀錄五項或必要連動，包括 P6、B5、§8.0、停止條件及附錄來源。未發現額外產品需求或非預期操作變更。第19行位置索引應由「(2b)」更正為「(2a)」，不影響實際流程。
- **B：路徑與 PID 規則一致。** 第516行啟動及比對使用同一完整執行檔路徑；比對限定去除行尾空白後字串全等，排除 host、既有程序及額外參數，且須唯一。找不到、非唯一或字串不符均分類為「環境不可行」，與停止條件一致。
- **C：H13 主呼叫鏈成立，引用行號相符。**  
  `ClaudeAgentPanel.tsx:2288–2300,2399,2551–2563` → `host-api.ts:958–965` → `commands/claude.rs:3859,3868–3908` → `:2925–2978` → `:2909–2923` → `:2669–2683` → `:119–128` → bridge `lib.rs:381–390,291–353,507–541`。新增核對的 `host-api.ts` 補足 renderer 到 Tauri command 的對應。
- **本機／Remote 分流正確。** `commands/claude.rs:152–179` 對本機回傳 `None`，Remote 則轉送並回傳結果；`claude_start_session:3868–3881` 因而不落入 client 本機啟動路徑。這能證明該 Remote 呼叫不啟動 client sidecar，不能外推為整個 Remote 視窗所有功能皆不使用 client sidecar。
- **指定 Claude `startSession` 不建 LiveQuery／SDK query／bridge。** `claude-session.mjs:112–185` 處理新建 `claude-code` session 狀態；LiveQuery 建立位於 `claude-send.mjs:1204–1258`。上述結論須保留問題清單所述操作範圍。
- **時序與隔離檢查一致。** B5 分為 P2 的 bundle 核對及 P6 後的執行程序核對，進 V2 前才要求全部成立；B5 與§8.0 均以 host 主程序的 ppid 篩選。V8a 明列 `(2a)→(2b)→(2c)→(2d)`：先辨識主程序、核對資料目錄，再觸發 C0，最後核對 sidecar；全部通過才新增 Remote profile。
- **C0 等候與停止規則可判定。** 已存在一個 sidecar 時略過觸發，非唯一即停止；觸發後每5秒查詢、最多6次、上限30秒，不送訊息或補做其他觸發。面板掛載、cwd、環境擷取及程序關係尚未實測，已有相應限制與停止處置。
- **D：P4 補強正確且同步。** 第367–377行安全處理空 args，核對 `type == "stdio"`、`args[0] == "mcp"`，不符以 `STOP:`、退出碼2結束。輸出僅增加指定兩欄，沒有完整 args 或 env；第85行 H15、第217行 P4、第391–393行說明一致，失敗不寫 flag。
- **E：核定內容一致。** 第103–114行 D1–D8 與核定紀錄相符；第531–536行納入三類解讀及不做 O1。第103行明寫「方案內容，**不是執行核准**」，沒有將核定轉為建置、服務或驗收授權。
- **F：未發現新增的隔離或停止矛盾。** 修改沒有擴大既有 MCP 設定的移除範圍；仍限本次成功新增 flag、指定 workspace 及獨立 client 資料目錄。實際隔離效果仍待實機證據，不能由文件確認。

**未驗證項目**

本輪未修改任何檔案、未做 Git 寫入或 fetch、未建置、啟動服務或執行測試；未執行方案腳本或語法檢查，也未讀取 `~/.claude.json` 的值。

GUI 掛載時機、多實例啟動、PID／環境擷取、30秒內啟動、C0 實際子程序、MCP 新增與移除、日常資料隔離，以及 V1–V8 實機結果均未驗證。第225行合成案例與紀錄分支保存狀態未獨立複核。`git show` 曾回報系統快取寫入遭沙箱拒絕，但所需原始碼內容均有回傳。

審查結論：通過

