你是唯讀審查者，對一份 G5 實機驗收方案草稿第 5 版做**限定範圍複審**。以繁體中文（台灣用語）回覆。不得修改任何檔案、不得做任何 git 寫入（含 fetch）、不得建置、不得啟動任何服務或程式、不得執行測試；只用 cat／grep／sed／diff／git show／git log 等唯讀指令。不得執行方案內的腳本，也不得讀取 ~/.claude.json 的值。

受審：/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-g5-acceptance-plan-draft-20261204-r5.md（SHA-256 e994952ff01c15c19d115822425ddb203cc2cf634b70f3dd513f015b34cd3756）
前一版：同目錄 profile-id-g5-acceptance-plan-draft-20261204-r4.md（SHA-256 9fdf31c957301cf26d485fb629fd419b9da5957b3c24b103e1e7a1e4e83e6989），第 4 輪審查結論「通過」，紀錄 /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g5/review-g5-plan-r4.md（含 3 項建議）。
使用者核定：/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g5/g5-plan-approval-r4.md。
程式：BAT /Users/eason/playground/external/better-agent-terminal-pe-integ（受測 3784520e5e36397d1a5e1f70408c1acbc1db4fa4）。引用行號請用 git show "<SHA>:<path>" 核對。

複審範圍（使用者限定）：只審 r4→r5 差異、下列措辭與操作限制、必要連動；不重開已通過的產品議題，不重審第 4 輪已核對正確的部分；D1–D8 維持前次核定，不審。
1. sidecar 時點：改為「建立並掛載本機 Claude 面板可觸發 sidecar；可能在前置 getSessionState 時已啟動」，不宣稱 P6 前必然不存在。
2. SDK 子程序限制：「不啟動 SDK query／bridge」限於指定 C0 操作，明列 C0 不送訊息、不開模型清單；G5 其他受測 Claude terminal 也避免開模型清單（測試操作限制，不是產品限制）；模型清單在符合條件時建立獨立 SDK query，是否實際干擾 §8.0 未驗證。
3. 腳本狀態：改為「尚未對真實資料執行；q-mcp.py 已做合成資料檢查，q-snapshot.py 僅做語法檢查」，並註明本輪沒有重跑合成案例。
4. 修訂紀錄（第 3→4 版）第 1 項位置索引 (2b) → (2a)，不改操作流程。

請核對：
A. 以 diff r4 r5 確認所有改動都可對應「修訂紀錄（第 4 版 → 第 5 版）」四項或其必要連動，沒有範圍外改動、沒有改變操作順序或停止規則（新增的「不開模型清單」限制與其誤開處置除外，請判斷其處置是否合理且與既有停止條件不矛盾）。
B. 第 1 項：新增引用（ClaudeAgentPanel.tsx:2428、commands/claude.rs:5028-5051、3497-3504）是否成立、措辭是否不再過強；H13、P6、V8a (2c)、修訂紀錄第 3→4 版第 2 項、附錄 A 是否一致。
C. 第 2 項：ClaudeAgentPanel.tsx:2655-2662、claude-readonly.mjs:236-242、304-315 是否支持「符合條件時建立獨立 SDK query」及所列條件；§2.1 第 8 點、§8.0、V8a (2c) 與停止條件是否一致；有沒有把測試操作限制寫成產品限制，或把未驗證寫成已確認。
D. 第 3、4 項是否正確完成。
E. 是否引入新的矛盾或隔離風險。

輸出：問題清單（嚴重度：阻擋／建議；方案行號；問題；證據；建議修法）；實際核對且正確的項目；未驗證項目。最後一行只寫「審查結論：通過」或「審查結論：需修正」（有阻擋問題才判需修正）。
