- **BAT**：基準 `8509e7e1e1c8a667c34d8055de1854e00a0a731c` → 受審 `3784520e5e36397d1a5e1f70408c1acbc1db4fa4`
- **Mailroom**：基準 `61ce4bbe7c9d55b4402aeef92cd454ea40e47ce5` → 受審 `d9aa33f529aece9a78ec09ecaf7a8edf34e6876c`

本次依第 6 版計畫 §6 第 3 點與 §8 G4，審查指定 SHA 間的跨 repo 一致性。以下行號均對應受審 SHA。

**問題清單：無。**

**實際核對且正確的項目**

- **A｜共用契約與資料傳遞一致。** 兩邊 base 內的共用契約內容相同。BAT 本機從視窗 owner 登記取得 profile；遠端使用登記解析結果，均未改取 active／selected profile。Rust 將結果以字串覆寫 `options.profileId`，無值時移除；sidecar 讀取相同鍵名，在 `BAT_AGENT_SESSION_ID` 後設定 `BAT_PROFILE_ID`，缺值、空字串或非字串時刪除繼承值。單次查詢也刪除兩個身分變數。證據：BAT `notification.rs:461–572`、`claude.rs:3829–3908`、`remote_server.rs:2149–2171,2491–2522`、`claude-send.mjs:1164–1175`、`sdk-loader.mjs:22–26`。

- **B｜錯誤訊息與工具說明一致。** Task 3 五種錯誤訊息組合後與計畫 Interfaces 逐字一致；terminal 不存在時提示使用 `BAT_PROFILE_ID`。新增訊息僅帶入呼叫者的 profile／terminal／runtime，以及計畫要求的重複筆數，未回顯 preset 或其他 BAT 任意欄位。instructions、各工具 docstring、Field description、docs、README 與 prompt 的變數名稱及來源一致；instructions 明定缺少時回報、不假設 default。證據：Mailroom `bat.py:244–291`、`bridge.py:72–78,205–211,237–243,270–282,332–338`、`models.py:136–142`、`prompt.py:14–16`、`docs/bat-notifications.md:43,72`、`README.md:238`。

- **C｜Q1 甲相容性保留。** HTTP 與 MCP 共用的 `BatRegistration.profile_id` 仍預設 `"default"`；binding、key_index 與資料遷移程式未變更。`notifications.py` 未修改，兩個驗證方法仍保留原本的錯誤包裝格式。BAT 未新增必須提供 `profileId` 的啟動條件；舊 options 缺少該欄位時，sidecar 會刪除環境中的繼承值。證據：Mailroom `models.py:132–167`、`api.py:158–176`、`notifications.py:86–144`；BAT `claude-session.mjs:146–153`、`claude-send.mjs:1170–1175`。

- **D｜差異符合範圍。** BAT 共 7 檔、Mailroom 共 9 檔，均在 Task 1–4 列出的範圍內。完整 diff 未見額外產品行為變更、遺留除錯碼或契約衝突。兩邊受審 SHA 與最後 `Validated-SHA` 的 tree diff 均為空。

- **E｜已知限制與實作一致。** Codex 的正式 overlay 呼叫仍傳 `mailroom_env: None`；agy 未新增身分變數注入，Mailroom 仍不接受 agy runtime。headless **本機** owner profile 明確為 `None`，經 Rust 移除 `profileId` 後，sidecar 不提供 `BAT_PROFILE_ID`，符合「缺少時回報」指示；headless 遠端仍可由 owner 解析取得 profile。證據：BAT `codex_app_server.rs:753`、`agy.mjs:768`、`notification.rs:472–475,500–505`；Mailroom `models.py:135`、`bridge.py:75–76`、`docs/bat-notifications.md:43`。

**未驗證項目與原因**

- 依本輪限制，未執行測試、lint、typecheck、build、服務啟動或實機操作。G3 通過結果來自已讀取的 commit 紀錄，本輪未重跑，也未重新稽核完整原始測試輸出。
- 真實 Claude 子程序環境、Restart／Reload／`/clear`、多視窗、遠端與 detached 完整生命週期，仍須由 G5 實機驗收確認；本次通過僅代表 G4 靜態整體審查。
- 全程未修改檔案或執行 git 寫入。Git 曾輸出系統快取建立遭拒警告，但唯讀查詢均成功回傳。

審查結論：通過
