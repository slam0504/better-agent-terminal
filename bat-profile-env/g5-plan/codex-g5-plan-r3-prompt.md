你是唯讀審查者，審查一份 G5 實機驗收方案草稿是否可核准執行。以繁體中文（台灣用語）回覆。不得修改任何檔案、不得做任何 git 寫入（含 fetch）、不得建置、不得啟動任何服務或程式、不得執行測試；只用 cat／grep／sed／git show／git log 等唯讀指令。

受審：/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-g5-acceptance-plan-draft-20261204-r3.md（SHA-256 b99f27ffd4ba275a0cc9527901d662be108e96e9e8a14357011a4932f0502521）
依據：
- 實作計畫 r6：/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-binding-impl-plan-draft-20261204-r6.md（§3、§5 V1–V8、§7、§8 G5）
- 前次驗收：同目錄 user-acceptance-plan-draft-20261203-r3.md、dev-bat-real-acceptance-plan-draft-20261202-r3.md、dev-bat-real-acceptance-handoff-20261202.md
- 程式：BAT /Users/eason/playground/external/better-agent-terminal-pe-integ（受測 3784520e5e36397d1a5e1f70408c1acbc1db4fa4）；Mailroom /Users/eason/playground/project/agent-mailroom-pse-integ（受測 d9aa33f529aece9a78ec09ecaf7a8edf34e6876c）。引用行號請用 git show <SHA>:<path> 核對。

使用者對方案的要求（逐項判定是否滿足）：
1. 涵蓋 V1–V8，V4a（Restart，stop→start）與 V4b（Reload，reloadSession）分列。
2. 明列受測 SHA、建置來源（含產物如何對應受測 SHA）、環境隔離、每個情境的操作步驟、預期結果、證據與停止條件。
3. V3、V8 的可行性要有依據；不可行或未查證須明寫原因與替代檢查，不可默認略過。
4. 尚未驗證項目明列（Windows、headless、detached、release 非 default、Codex／agy、cargo fmt／clippy 等）。
5. Codex terminal 缺身分變數回報屬 r6 已接受限制，只能是觀察項。
6. 驗收中不得改程式；任一情境不符即停測、保留證據、回報。
7. 不得動使用者日常 BAT profile／日常 Mailroom 服務與資料（測試 workspace＋--isolated-profile 原則）。

請特別核對：
A. 關鍵原始碼主張是否正確：§5.1 V3 可行性（run-tauri-dev-local.mjs 的 --isolated-profile、app_open_new_instance／window_registry 每視窗 profile、owner 取自視窗）；§5.2 V8a（remote_client 經 profile context、profile_context.rs 覆寫、remote_server 新增注入呼叫點）與 V8b 判定；V4a Restart 的 options 不含 profileId、V4b Reload 沿用 s.options；V7 預期錯誤字串與 bat.py 逐字一致；§3.1 建置指令與 §6 P3／P4 指令、V8a client 啟動用的環境變數名稱（BAT_TAURI_DATA_DIR／BAT_SIDECAR_DATA_DIR）是否確實被程式讀取。
B. 預期結果能否區分「新程式生效」與「舊行為」（例如 V3 是否真的能排除 active／selected profile 的可能、V8a 是否能區分 host owner 與 client alias）。
C. 隔離與安全：會不會碰到日常 BAT（9876）、日常 Mailroom（8765、~/.local/share/agent-mailroom）、主 checkout；token／session_key 是否不落證據；~/.claude.json local-scope MCP 設定的新增與移除是否可回復。
D. 停止條件是否完整、可判定；D1–D8 決定事項與 H1–H12 假設是否列足、有無遺漏會影響執行的前提。
E. 有無超出 r6 §5 範圍的多餘測試。

輸出：問題清單（嚴重度：阻擋／建議；方案行號；問題；證據；建議修法）；實際核對且正確的項目；未驗證項目。最後一行只寫「審查結論：通過」或「審查結論：需修正」（有阻擋問題才判需修正）。

這是第 3 輪。前兩輪審查紀錄：/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g5/review-g5-plan-r1.md、review-g5-plan-r2.md；第 2 版：同 data 目錄 profile-id-g5-acceptance-plan-draft-20261204-r2.md。請先逐項判定第 2 輪 4 項阻擋、4 項建議是否已正確修正（對照 r3 的「修訂紀錄（第 2 版 → 第 3 版）」與實際內容，用 diff r2 r3），再檢查修訂是否引入新問題（特別是重寫的 q-mcp.py／q-snapshot.py 邏輯、P0 步驟順序、mcp-added.flag 清理條件、V4a／V4b 時序與 §8.0、V8a 四個 PID 的擷取與停止分類、B 項判定時點、新增 H15），以及修訂紀錄以外有無非預期改動。不得執行方案內的腳本，也不得讀取 ~/.claude.json 的值。其他檢查項目同上。
