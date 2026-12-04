你是唯讀審查者，審查一份 G5 實機驗收方案草稿第 4 版。以繁體中文（台灣用語）回覆。不得修改任何檔案、不得做任何 git 寫入（含 fetch）、不得建置、不得啟動任何服務或程式、不得執行測試；只用 cat／grep／sed／diff／git show／git log 等唯讀指令。不得執行方案內的腳本，也不得讀取 ~/.claude.json 的值。

受審：/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-g5-acceptance-plan-draft-20261204-r4.md（SHA-256 9fdf31c957301cf26d485fb629fd419b9da5957b3c24b103e1e7a1e4e83e6989）
前一版：同目錄 profile-id-g5-acceptance-plan-draft-20261204-r3.md（SHA-256 b99f27ffd4ba275a0cc9527901d662be108e96e9e8a14357011a4932f0502521），第 3 輪審查結論「通過」，紀錄 /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g5/review-g5-plan-r3.md（含 3 項建議）。
使用者核定紀錄：/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g5/g5-plan-approval.md。
依據：實作計畫 r6 /Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-binding-impl-plan-draft-20261204-r6.md。
程式：BAT /Users/eason/playground/external/better-agent-terminal-pe-integ（受測 3784520e5e36397d1a5e1f70408c1acbc1db4fa4）；Mailroom /Users/eason/playground/project/agent-mailroom-pse-integ（受測 d9aa33f529aece9a78ec09ecaf7a8edf34e6876c）。引用行號請用 git show <SHA>:<path> 核對。

背景：第 3 版已審查通過並經使用者核定。使用者限定第 4 版只修改以下內容（本輪只審這些修改與其連動，不重審第 3 輪已核對正確的部分）：
1. V8a 路徑統一：啟動 client 使用完整執行檔路徑，與 PID 比對條件一致。
2. sidecar 啟動時機：修正 H13。若加入啟動前置操作，須先以原始碼證明其可觸發 sidecar，明列操作與隔離檢查順序；找不到可靠方式就保留停止規則並明列限制，不在實機時臨時補做。
3. P4 讀回補強：檢查 type == "stdio"、args[0] == "mcp"，僅輸出必要欄位；不符即停止。
4. 把使用者對 D1–D8 的核定與「真實 SDK 子程序以外」三類解讀的接受寫入（見核定紀錄）。

請核對：
A. 第 4 版「修訂紀錄（第 3 版 → 第 4 版）」各項是否確實完成；以 diff r3 r4 確認沒有修訂紀錄以外的非預期改動。
B. 第 1 項：V8a 啟動指令與 client 主程序 PID 比對是否使用同一完整路徑字串；比對規則是否可判定，失敗分類是否與停止條件一致。
C. 第 2 項：H13 (c) 的呼叫鏈（ClaudeAgentPanel 掛載 → ensureSessionStarted → host.claude.startSession → claude_start_session → ClaudeRuntimeRouter::start_session → sidecar_call → call_with_emit → ensure_spawned → spawn_sidecar）逐段以原始碼核對是否成立，行號是否正確；「本機視窗不轉送、Remote 視窗轉送 host 所以不會啟動 client sidecar」是否正確；「startSession 不建 LiveQuery、不啟動 SDK 子程序與 bridge」是否正確。B5 移到 P6 之後與用 ppid 篩選、§8.0 改用 ppid、V8a (2a)→(2b)→(2c)→(2d) 的順序（隔離核對在觸發操作之前）、C0 觸發與等候上限、找不到即停止不補做，是否一致且無矛盾；所列限制是否足夠。
D. 第 3 項：q-mcp.py 的 present 新檢查與輸出是否正確、只輸出必要欄位、不符即 STOP；文字說明、P4、H15 是否同步。
E. 第 4 項：§2.2 D1–D8 是否與核定紀錄一致；有沒有把「方案內容核定」寫成「執行核准」。
F. 修改是否引入新問題（停止條件矛盾、隔離風險、可能碰到日常 BAT／Mailroom／~/.claude.json 既有設定）。

輸出：問題清單（嚴重度：阻擋／建議；方案行號；問題；證據；建議修法）；實際核對且正確的項目；未驗證項目。最後一行只寫「審查結論：通過」或「審查結論：需修正」（有阻擋問題才判需修正）。
