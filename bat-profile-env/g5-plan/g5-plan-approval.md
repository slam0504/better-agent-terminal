# G5 實機驗收方案：第 3 版審查通過與核定紀錄（2026-12-04）

- 受審方案：`profile-id-g5-acceptance-plan-draft-20261204-r3.md`（SHA-256 `b99f27ffd4ba275a0cc9527901d662be108e96e9e8a14357011a4932f0502521`）
- 審查者：Codex（`codex exec -s read-only`），共 3 輪
  - 第 1 輪：受審第 1 版 `profile-id-g5-acceptance-plan-draft-20261204.md`（`1a0a927be1df86d7711c2c82d93dc668766e703571b564aac7083d1a706f162f`），結論「需修正」（3 項阻擋）；prompt `codex-g5-plan-r1-prompt.md`、紀錄 `review-g5-plan-r1.md`
  - 第 2 輪：受審第 2 版 `-r2.md`（`7fdc539da61039c74d1ae53ddf19c925c52bd1f99c873fd0baac98e15ccc6361`），結論「需修正」（4 項阻擋、4 項建議）；`codex-g5-plan-r2-prompt.md`、`review-g5-plan-r2.md`
  - 第 3 輪：受審第 3 版 `-r3.md`，結論「通過」（無阻擋，3 項建議）；`codex-g5-plan-r3-prompt.md`、`review-g5-plan-r3.md`
- 檔案 SHA-256：codex-g5-plan-r1-prompt.md `e661ef147c45d807c5222bc1245e7472ecc7f77b1b162e38ca29c502e3db294b`；review-g5-plan-r1.md `17cb339bc745858142c77a11e9df7164b56cd3972536a32422bd4b4691587590`；codex-g5-plan-r2-prompt.md `cc483e35fd96974e54259e8eae2daf8b40dd7dab39e3acffefa2cef6a9384c9d`；review-g5-plan-r2.md `30ba2dd645a72338f1daf82405ae5e8daee8b3fd9a897197c1f81c24ad34b68f`；codex-g5-plan-r3-prompt.md `72e6840618ea658d991f690a01a4a1bfa933e7022f1e5bee76edb8ba823b91ac`；review-g5-plan-r3.md `844a3bd507f61ec1b7b352523b4145bfeb2555c9be94db018ca7fde7d3a08fc5`
- 完整執行 log（`codex-g5-plan-r1.log` `3e03f4c1b4f1083080a08c01e4bf8128e7829bba4a98ed8c0d293462de7f897b`、`-r2.log` `af72fc97576745bca7d0a86f5f58efa644150caae8a970165bca29258dcd956f`、`-r3.log` `c0530e5c610e23e1a4f9acd1a7bb3c8d01b1b1337d75fdfab474f1d3e1d2cd5c`）保存在整合者本機 `bat-mailroom/.scratch/profile-id-r5/g5/`，未納入紀錄分支
- 方案第 1–3 版原件以原檔名保存於本目錄 `plans/`，未修改

## 使用者核定（2026-12-04 12:16，原文摘錄）

> 核定：接受 r3「方案審查通過」；先出 r4 處理三項建議，再送審，G5 暫不啟動。這是執行前的補強要求，不改寫第 3 輪的通過結論。
> 本次已讀 r3、三輪審查紀錄並核對：r3 SHA-256 與你提供的值一致。BAT、Mailroom 兩個受測 worktree 的 HEAD 符合指定 SHA，工作樹乾淨。sidecar 確實採首次呼叫才啟動；目前不能保證 client 啟動後就能取得它的 PID。
> r4 限定修改以下內容：
> V8a 路徑統一：啟動 client 使用完整執行檔路徑，與 PID 比對條件一致。
> sidecar 啟動時機：修正 H13。若加入啟動前置操作，須先以原始碼證明其可觸發 sidecar，明列操作與隔離檢查順序；找不到可靠方式就保留停止規則並明列限制，不在實機時臨時補做。
> P4 讀回補強：檢查 type == "stdio"、args[0] == "mcp"，僅輸出必要欄位；不符即停止。
> D 項決定如下，納入 r4，本次不因此啟動建置或服務：
> D1 沿用你本人執行 GUI、互動輸入及最後接受與否的判定；agent 不代判驗收。
> D2 同意在指定 pe-integ worktree 建置，接受網路與時間成本。
> D3 同意暫增該測試 workspace 的 local MCP 設定；僅依本次新增成功的 flag 移除，新增未確認時照方案停止回報。
> D4 同意第二個 BAT 實例，使用獨立資料目錄。
> D5 接受 V8b 以既有 headless 單元測試作替代證據；實機仍列「未驗證」。
> D6 維持 terminal ID 改變或無法恢復原 key 即停測。
> D7 不做 O1。
> D8 沿用 .scratch/profile-id-g5；已存在就停止，不覆寫。
> 「真實 SDK 子程序以外」接受你列的三類解讀；其他 runtime 仍依 §9 保留限制，不擴大 G5。
> 核准由 Claude 將三輪審查紀錄及本次核定存入 workflow-records、commit 並推送，保留 r1–r3 原件；不含整合分支、main 或 G6 操作。下一步完成 r4 後送審，停在送審處。
> 本次只有唯讀核對，未建置、未跑測試、未啟動服務、未做 Git 寫入；H13、H15 與日常資料隔離的實際效果仍待實機確認。

## 狀態

- G5 方案：第 3 版審查通過（已核定）；第 4 版（處理第 3 輪三項建議並納入 D1–D8 決定）待撰寫與送審
- G5 執行：未核准（第 4 版審查前不啟動建置、服務或驗收）
- G6：未核准
