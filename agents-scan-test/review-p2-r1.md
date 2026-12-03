本輪需修正：測試修改符合增補 v2，但 commit 訊息含未驗證的 Linux 失敗陳述，註解對正式呼叫端的描述也過於概括。

- 基準 SHA：`7ad8e0d6f4032285dc570296cb4b453d1c109615`
- 受審 SHA：`213a434844774f69f6e5100d6f0ce6a8bd220ef8`
- 階段 diff：`929c6468413397bc532433c6f4e6e393d578a3df..213a434844774f69f6e5100d6f0ce6a8bd220ef8`
- 規格：基準 SHA 中規劃書的「增補 v2：p2 計時測試」。
- 角色與範圍：依草案 4.4 唯讀審查，未修改檔案或執行 git 寫入。

**問題清單**

1. **[P2] Commit body 將推論寫成 Linux 已重現。**  
   `213a434` 寫道：`the test failed on macOS and Linux`。提供的交接與證據沒有 Linux 執行結果。平台錯誤碼差異可以支持修改理由，但不能證明這個測試曾在 Linux 失敗。請改成已觀察到的 macOS 失敗，Linux 如需保留則明列為依平台行為推論，或補上實測證據。

2. **[P2] 註解應限縮平台與呼叫端陳述。**  
   [remote_server.rs:4172](/Users/eason/playground/external/better-agent-terminal-p2/src-tauri/src/remote_server.rs:4172) 的 `Unix ... report WouldBlock and Windows reports TimedOut` 寫成固定對應；官方文件描述的是 Unix **通常**回傳 `WouldBlock`、Windows **可能**回傳 `TimedOut`，宜使用相同強度的措辭。[Rust 官方文件](https://doc.rust-lang.org/std/net/struct.TcpStream.html#method.set_read_timeout)  
   同段 `Production callers treat both kinds as a timeout` 也應明確限定為讀取迴圈：正式寫入路徑會將兩者一律轉成錯誤並向上傳遞，並非都進入逾時重試分支。建議改成「正式讀取迴圈接受兩種錯誤，並另外檢查期限」。

**四項重點的審查結果**

- **絕對期限意圖保留。** 測試仍設定 100ms 期限，寫入端每 20ms 傳送 1 byte、共 12 byte，讀取端要求 100 byte。接受兩種逾時錯誤後，仍排除沒有期限時的 `UnexpectedEof`。反向驗證紀錄確實在該斷言以 `UnexpectedEof` 失敗。這支持規格要求的判別能力；測試未量測精確的 100ms 上限。
- **解除期限意圖保留。** [remote_server.rs:4185](/Users/eason/playground/external/better-agent-terminal-p2/src-tauri/src/remote_server.rs:4185) 起的斷言未變：等待期限到期、寫入失敗、設為 `None`、`expired()` 為 false、再次讀到資料。此處驗證的是解除期限機制；正式認證分支確實在第 1470 行解除期限，但本測試不是完整認證流程測試。
- **不修改正式錯誤處理成立。** 已追查所有 `DeadlineTcpStream` 使用路徑：
  - `handle_client` 的 `ws.read()` 對 `WouldBlock`／`TimedOut` 同樣 `continue`，下一輪先檢查 `expired()`；處理認證訊息前也再次檢查期限。
  - `accept_websocket_tls` 的 `tls.read()` 對兩者採相同重試與期限判定。
  - 握手回應的 `write_all`／`flush`，以及經 `send_frame` 的所有寫入，均將錯誤轉換後傳遞，沒有只接受其中一種錯誤的分支。
- **變更範圍符合規格。** diff 僅一檔、`+12/-3`，全部位於指定測試函式內；正式程式碼未變。Commit 的 `Refs`、`Phase` trailer 符合草案 5.1。

**驗證結果**

已讀取提供的原始紀錄，結果與交接一致：

| 項目 | 紀錄結果 |
|---|---|
| Headless 單一測試連跑 | 20/20 通過，各次 exit 0 |
| 暫改 `deadline: None` | 在目標斷言以 `UnexpectedEof` 失敗，exit 101 |
| Headless 全套 | 287 passed、1 failed、1 ignored；唯一失敗為 p1 範圍的 frontmatter 測試 |
| `pnpm run check:tauri-rust` | exit 0 |
| Desktop `--workspace --lib remote_server::` | 18 passed、0 failed，exit 0 |
| 本輪靜態檢查 | `git diff --check` 通過；HEAD 等於受審 SHA，工作目錄乾淨 |

上述測試成功結果來自交付紀錄，未稱為本輪獨立重跑通過。紀錄檔名標示受測 SHA；反向驗證本來就是暫改後的工作樹，並非原樣的受審 tree。

**未驗證項目與試跑觀察**

- 本輪直接執行既有 headless、desktop 測試執行檔，各試一次；兩者皆在 `TcpListener::bind` 因 sandbox 的 `PermissionDenied` 失敗，尚未進入期限斷言。因此無法獨立確認執行結果，也不能將這兩次失敗判為程式回歸。
- 未重新編譯或執行變異測試，受唯讀限制；歷史還原動作僅有交接陳述，本輪可確認目前工作目錄乾淨。
- Linux、Windows 未實測；`fb6d835` 曾通過的原因未查證。
- 完整 desktop、shell `reveal_target` 測試依增補 v2 留待整合後驗證；本輪未跑前端 typecheck、compile、sidecar 或封裝。
- Git 讀取指令出現系統快取寫入受拒警告，但 SHA、diff 與狀態查詢仍成功。上述 sandbox 限制請由整合者轉記試跑紀錄。

審查結論：需修正