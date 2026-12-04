bat-profile-env-p1 第 1 輪需修正：發現 1 項反向確認與交接紀錄問題；本輪未發現正式程式違反共用契約的缺陷。

- 基準 SHA：`8509e7e1e1c8a667c34d8055de1854e00a0a731c`
- 受審 SHA：`dfb6ecde0fadac4f370009ce25fa51f9dba3b5cf`
- 審查方式：依 `$git-branch-workflow` 草案 §4.4 唯讀審查，未修改檔案或執行 git 寫入。
- 依據：指定 r6 計畫的 §0、§1、§3、Task 1、§7、共用契約、交接紀錄及反向確認腳本與 log。r6 SHA-256 與契約記載相符。

**問題清單**

1. **[P2] M9 同時移除兩個 channel，尚未完成 r6 要求的獨立 resume 反向確認。**

   [mutate.py:56](/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g2/bat-p1/mutate.py:56) 使用 `drop not in c` 篩選；M9 傳入 `resume`，因此同時移除 `claude:resume-session` 與 `claude:client-resume`，只留下 start。這與 r6 M9「只移除 resume-session」不同。

   [M9-headless.log:5](/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g2/bat-p1/mut/M9-headless.log:5) 確實顯示 resume、client-resume 兩案失敗；[交接紀錄:71](/Users/eason/playground/external/better-agent-terminal-records/bat-profile-env/handoff-p1.md:71) 卻只列 resume，並宣告全部符合預期。

   請改以完整 channel 名稱精確比對，只移除 `claude:resume-session`，重跑 M9 的 desktop-remote 與 headless 指令，確認編譯成功、指定兩項測試因目標斷言失敗，且 headless start／client-resume 仍通過。保留原始失敗證據，更新交接紀錄後重新送審。此問題目前不要求修改正式 Rust 程式。

**四項指定核對結果**

1. **`finalize_local_session_options` 已逐行核對，符合要求。**

   [claude.rs:3829](/Users/eason/playground/external/better-agent-terminal-pe-p1/src-tauri/src/commands/claude.rs:3829)：
   
   - 參數保留原始 `ctx`、視窗名稱、session id 與 options。
   - 第 3835–3836 行以 `options.as_ref()` 呼叫正式登記函式，將回傳值存入 `profile`；`?` 直接傳遞登記錯誤。
   - 第 3837 行將原 options 與 **該登記結果** `profile.as_deref()` 傳給 `inject_owner_profile`。
   - 本體沒有改讀 client、active／selected profile，也沒有將結果替換為常數 `None`。

   同時核對 [注入函式](/Users/eason/playground/external/better-agent-terminal-pe-p1/src-tauri/src/commands/notification.rs:490)：`Some` 覆寫 `profileId`；`None` 移除該鍵；object 的其他欄位保留。三個 command 均維持「首次登記 → worktree 準備 → finalize → dispatch closure → router」順序，交出的 options 來自 finalize。owner 有值的本機資料傳遞，**靜態核對符合要求，尚非實機驗證**。

2. **遠端 fixture 調整仍滿足 Task 1 C 的資料傳遞意圖，無須僅因 `window_id: None` 要求補測。**

   [fixture](/Users/eason/playground/external/better-agent-terminal-pe-p1/src-tauri/src/remote_server.rs:4953) 建立 local `default`／`p1`，active 清單只有 `default`，再透過正式登記建立 owner `p1`。三案呼叫 prepare 時均省略 client `profileId`，並斷言輸出為 `p1`、其他欄位不變。

   `None != Some("remote-client")`，因此這個 owner 與 r6 的 `Some("main")` 都屬既有非 synthetic owner。預先登記使受測路徑改走「既有 owner 且 session 已登記」，但仍能辨識 prepare 丟棄登記結果、改用 `None` 或各 channel 未注入的錯誤。M6、M7、M8、M10 的保存證據符合要求；M9 必須依上述問題重做。

   此調整不代表已測到「只有 owner、尚無 session」、一般新登記或 synthetic owner 遷移的回傳值；這些限制應保留。其餘分支本輪已讀碼核對，未發現需要另增強制測試的契約缺陷。

3. **登記函式回傳值符合 F19。**

   [notification.rs](/Users/eason/playground/external/better-agent-terminal-pe-p1/src-tauri/src/commands/notification.rs:461) 逐分支核對如下：

   | 分支 | 實作回傳值 |
   |---|---|
   | 本機空白 session id | `Ok(None)` |
   | 本機正常登記 | 登記成功後 `Ok(profile_id)` |
   | 遠端既有 owner，session 已登記 | `Ok(existing.profile_id.clone())` |
   | 遠端沿用既有 owner 補登記 | 登記成功後回傳 `existing.profile_id` |
   | 遠端遷移 synthetic owner，已有 session | `Ok(Some(profile_id))` |
   | 遠端一般路徑 | 登記成功後 `Ok(Some(profile_id))` |

   遠端 wrapper 另對非 session channel 回 `Ok(None)`；所有相關錯誤仍向上傳遞。

4. **遠端結構掃描符合 D(0)–(3)。**

   已以唯讀腳本重現 [strip_test_items](/Users/eason/playground/external/better-agent-terminal-pe-p1/src-tauri/src/remote_server.rs:5078) 的排除規則：

   | 版本 | 實際排除行號 |
   |---|---|
   | G0 `20a69fca` | `998–1001`、`1634–1993`、`4241–4874` |
   | 受審版 | `998–1001`、`1634–1993`、`4272–5199` |

   G0 三段與 F15 完全相符；受審版只因新增程式與測試而改變第三段行號。兩版均保留正式入口，沒有在第一個測試屬性截斷。

   [結構測試](/Users/eason/playground/external/better-agent-terminal-pe-p1/src-tauri/src/remote_server.rs:5125) 另包含入口與本體前置斷言、worktree／prepare／交出順序、params 未重新指派或以可變參照傳入、Rust 與第一個 sidecar 呼叫的實際引數，以及 D(3) 指定的呼叫範圍檢查。authLoginRelease 的兩次呼叫未被錯當 session 交出點。M11a、M11b、M13、M14 的 log 均在指定斷言失敗。

**驗證結果**

本輪實際完成：

- HEAD 等於受審 SHA；base tag 與 merge-base 均等於指定基準 SHA。
- 工作樹乾淨；差異只有指定三個 Rust 檔案；`git diff --check` 通過。
- 三個工作檔逐位元組符合受審 commit，亦符合反向確認備份。
- 唯讀重現掃描排除範圍，結果如上。

保存證據已讀取核對，**以下不是本輪重新跑出的測試結果**：

| 項目 | 保存結果 |
|---|---|
| Step 0 | desktop lib `346/0/1`、workspace `632/0/1`；headless `328/0/1` |
| Step 2 | 三份 log 均為新函式不存在的 `E0425` |
| Step 4 | local 6、remote 2、headless 5 項通過 |
| Step 5 | desktop lib `354/0/1`、workspace `640/0/1`；headless `341/0/1` |
| Step 6 | 19 份 log 均有編譯成功及測試斷言失敗證據；M9 的變異範圍不符要求，其餘符合 |

Step 5 唯一 ignored 為指定的 `supported_commands_native_reads_project_commands`；既有 collisions、phone-first、profile-context 與 agy／Claude／Codex 分派測試仍在相應清單並通過。新增數量符合 desktop +8、headless +13。

本輪嘗試執行 `check:tauri-rust`、`test:tauri-rust` 及完整 headless 測試，三者均因唯讀沙箱無法開啟 `target/debug/.cargo-build-lock` 而以 exit 101 結束，未進入編譯或測試，不能列為本輪通過。

**未驗證項目與試跑觀察**

- 未重跑變異測試：需要暫改原始碼，超出唯讀審查權限；修正後的獨立 M9 尚待執行。
- 本機有視窗 owner、遠端轉送、實際 Tauri IPC、runtime／sidecar 實收參數及完整 detached 生命週期，仍待後續實機驗收。
- 一般遠端登記、synthetic owner 遷移回傳值，以及 worktree 欄位與 profileId 共存，本輪為讀碼確認，沒有新增執行證據。
- 未執行前端、sidecar、Mailroom、打包、fmt 或 clippy；本輪變更範圍為 Task 1 Rust。
- 交接記錄的新 worktree 缺少 `node-sidecar/dist/server.mjs`，屬環境準備缺口；本輪未重做安裝，準備時間沿用交接記載，未自行量測。
- 本輪沒有核對失敗或 git 寫入；唯讀限制阻擋 cargo 驗證，應由整合者將此觀察及 M9 問題轉記。

審查結論：需修正

