# G5 實機驗收方案：第 4 版審查通過與核定紀錄（2026-12-04）

- 受審方案：`profile-id-g5-acceptance-plan-draft-20261204-r4.md`（SHA-256 `9fdf31c957301cf26d485fb629fd419b9da5957b3c24b103e1e7a1e4e83e6989`），原件以原檔名保存於本目錄 `plans/`，未修改
- 審查者：Codex（`codex exec -s read-only`），第 4 輪，結論「通過」（無阻擋，3 項建議）
- 檔案 SHA-256：codex-g5-plan-r4-prompt.md `da059959e30f35603a55c3ba13137bb9881d4e298c5264c1bf8bb19d0720f6cd`；review-g5-plan-r4.md `bd151c5cdade350e58cdfddeda64d7377e4014a51eaaaba60c838474b0514fd9`；codex-g5-plan-r4.log `8fb13ce03d0b038f62181af781dc860ecc3d66848465b6024f4a2ef8a6dc3f91`
- 第 4 輪完整執行 log（`codex-g5-plan-r4.log`）依本次核准納入紀錄分支；第 1–3 輪 log 仍只保存在整合者本機（見 `g5-plan-approval.md`）
- 前次核定（第 3 版）紀錄：`g5-plan-approval.md`，未修改

## 使用者核定（2026-12-04 12:30，原文）

> 核定 r4 審查通過；三項建議一併出 r5 修正後，做限定範圍複審。G5 仍未核准啟動。
> 本次重算 r4 SHA-256 為 9fdf31c957301cf26d485fb629fd419b9da5957b3c24b103e1e7a1e4e83e6989，與回報一致；已讀第 4 輪審查紀錄，並抽查相關原始碼。
> r5 只處理以下內容：
> sidecar 時點：改為「建立並掛載本機 Claude 面板可觸發 sidecar；可能在前置 getSessionState 時已啟動」。不宣稱 P6 前必然不存在。
> SDK 子程序限制：將「不啟動 SDK query／bridge」限於指定 C0 操作，明列 C0 不送訊息、不開模型清單。G5 其他受測 Claude terminal 也避免開模型清單，以免增加非目標 query；這是測試操作限制，不是產品限制。原始碼確認模型清單在符合條件時會建立獨立 SDK query，但是否實際干擾 §8.0，目前仍未驗證。
> 腳本狀態：改為「尚未對真實資料執行；q-mcp.py 已做合成資料檢查，q-snapshot.py 僅做語法檢查」。本輪沒有重跑那些合成案例。
> 順手修正審查指出的修訂紀錄索引 (2b) → (2a)，不改操作流程。
> 複審限於 r4→r5 差異、上述措辭與操作限制、必要連動，不重開已通過的產品議題。D1–D8 維持前次核定。完成後回報 r5 雜湊與複審結果，再取得 G5 執行核准。
> **核准由 Claude 將第 4 輪 prompt、審查紀錄、log，以及本次核定，存入兩個 repo 的 workflow-records，commit 並推送。**保留 r4 原件及其通過紀錄；此授權不包含整合分支、main、建置、服務啟動或 G6。
> 本次僅做唯讀核對，沒有修改檔案、執行測試或 Git 寫入。

## 狀態

- G5 方案：第 4 版審查通過（已核定）；第 5 版（處理第 4 輪三項建議與索引更正）撰寫後送限定範圍複審
- G5 執行：未核准（第 5 版複審結果回報後再取得核准）
- G6：未核准
