方案 SHA-256 與指定值一致。發現 **3 項阻擋問題**，目前不宜核准執行。以下程式行號均以指定受測 SHA 的 `git show` 核對；未修改檔案、未做 Git 寫入，也未建置、啟動服務或執行測試。

**問題清單**

方案行號均指受審的 `profile-id-g5-acceptance-plan-draft-20261204.md`。

| 嚴重度 | 方案行號 | 問題與證據 | 建議修法 |
|---|---|---|---|
| **阻擋** | 32、64、226、246、250–256、300–311 | **停止規則與例外互相矛盾，且 D6 放寬 r6 V6。** 第246行允許 terminal ID 改變、恢復查不到後繼續 V7／V8a；但 r6 §5 V6 要求三次恢復使用相同三元組與 key，§8 G5 要求任一情境不符即停測。第226行又將 Restart 的 ID 改變套用 `/clear` 例外。H5 也允許查詢失敗後 Save Current 重試，未區分準備與正式驗收。 | 移除 D6 的繼續測試例外；ID 改變導致 V6 無法達標時，保存證據並停止。Save Current 可移至正式綁定前的準備步驟；正式情境失敗後不得重試。若要改驗收標準，須另提 r6 範圍變更。 |
| **阻擋** | 165、194、203、212、262 | **snapshot 查詢指定了錯誤的 JSON 層級。** P5 指定從各 `<profile>.json` 讀 `terminals[]`，但受測版使用 version 2，terminal 位於 `windows[].terminals[]`。證據：BAT `scripts/run-tauri-dev-local.mjs:128–139`、`src-tauri/crates/bat-app-storage/src/window_snapshot.rs:624–639`。照稿可能讀成空清單，尤其會讓 V7 的「無交集」檢查錯誤通過。 | 明列 version 2 的查詢路徑與跨 windows 彙整方式；檔案不存在、解析失敗或找不到預期 terminal 時須停止，不得視為空集合。 |
| **阻擋** | 273–276 | **V8a 的資料目錄核對無法由指定證據完成。** 啟動指令將目錄放在環境變數，沒有放進 argv；一般 `ps` 的 PID／args 不會顯示這兩個值，因此不能據此確認 host／client 各用不同資料目錄。環境變數名稱本身正確，問題在核對方式。 | 改為逐 PID 擷取指定環境變數並只輸出白名單欄位，或使用能直接對應 PID 與資料目錄的證據。不得保存完整程序環境；核對完成後才新增 Remote profile。 |
| 建議 | 212–214 | **V3 結論超出操作能證明的範圍。** B1／A2 的交叉結果可排除固定取 active 清單第一項或最後一項；但每次建立 terminal 都在其所屬視窗操作，沒有另外建立「selected 值與 owner 不同」的對照，不能概括宣稱排除所有 selected 推導。 | 將結論限縮為實際排除的規則；若要保留 selected 主張，先定義它指哪個狀態，並提供可操作的不同值對照，否則列為靜態審查結論。 |
| 建議 | 223–237、295 | Restart／Reload 有記錄前後 PID，但缺少明確的「操作確實完成」證據門檻；只讀到相同 env，仍可能讓未實際重啟的情況通過。BAT `claude-send.mjs:1291–1355` 顯示 Reload 確實應重建 SDK 子程序。 | 分別指定可判定完成的證據；無法確認操作完成時，記為證據不足並停止。SDK 子程序、bridge 與 terminal ID 應分開記錄。 |
| 建議 | 61、107、164、317 | MCP 設定有新增／移除指令與讀回，但未檢查該 workspace 是否已有同名 local 設定。`$G` 不存在，不代表 `~/.claude.json` 沒有殘留專案節點。 | P0 增加同名設定檢查；存在就停止，或事先定義精確還原方式。證據只保存必要設定欄位。 |
| 建議 | 165 | `session_key` 是 SQLite TEXT，稿內的 `hashlib.sha256(session_key)` 若直接使用會發生型別錯誤。證據：Mailroom `identity.py:105–112`。 | 明列 `hashlib.sha256(session_key.encode("utf-8")).hexdigest()[:12]`，只輸出雜湊。 |
| 建議 | 79、120、161、329 | runner 引用行號過期。例如 `--print-env` 實際在197–207行，stable 建置在237行起，不是稿內的176–186／212–230。 | 更新正文與附錄行號；建置流程的文字主張本身正確。 |
| 建議 | 90、97 | B3 要求執行檔 mtime 晚於本次建置開始，可能把正常的增量建置誤判失敗；來源未變時建置工具可能沿用產物。 | 將 mtime 作輔助證據，結合本次成功建置紀錄、來源 SHA／乾淨狀態、產物雜湊與實際執行路徑判定。 |

**實際核對且正確的項目**

- **V3 靜態可行性成立**：runner 的 isolated 模式沒有禁止多 profile；`app_open_new_instance` 建立新視窗，每個 `WindowEntry` 帶自己的 profile；本機 owner 取自該視窗。證據：BAT `run-tauri-dev-local.mjs:143–190`、`commands/app.rs:689–734`、`window_registry.rs:815–848`、`commands/notification.rs:461–485`。
- **V8a 路徑主張正確**：client 經 profile context；host 將 `options.profileId` 設為 `target_profile`，再經新增的 owner 注入呼叫點。證據：BAT `remote_client.rs:522–527,631–642,842–845`、`profile_context.rs:336–343`、`remote_server.rs:2491–2492`。預期 host `profile-b` 與 client alias 不同，能區分這兩種來源。
- **V8b 有明確交代限制與替代檢查**：root 路徑存在，相關 headless 測試名稱也存在；沒有把未執行的實機項目寫成通過。GUI 不可行的說法宜維持「未找到可用入口」，避免視為已證明不存在。
- **V4a／V4b 分列正確**：Restart 以相同 ID 呼叫 stop→start，options 不含 `profileId`；Reload 使用既有 session 重建 SDK query。證據：BAT `WorkspaceView.tsx:1170–1182`、`claude-send.mjs:1170–1174,1291–1349`。
- **V7 錯誤字串逐字相符**：與 Mailroom `bat.py:278–280` 一致。
- **建置及服務參數正確**：§3.1 的 stable 流程、P3 的 serve 參數與 TTY token 輸入、P4 的 URL／state-dir 均有程式依據。證據：BAT `package.json:98–105`、runner `237` 行起；Mailroom `cli.py:29–65,103–149`。
- **兩個資料目錄環境變數確實被讀取**：`BAT_TAURI_DATA_DIR` 由 BAT `app_data.rs:63–67` 使用；`BAT_SIDECAR_DATA_DIR` 由 `data-paths.mjs:14–17` 使用，Rust 啟動 sidecar 時也會設定它（`bat-agent-bridge/src/lib.rs:519–520`）。
- **隔離方向正確**：使用獨立 workspace、資料目錄與18865／19876，不以日常 BAT 當 client；token／session_key 證據白名單與成功、失敗皆清理的原則已列明。
- **沒有發現超出 r6 §5 的必做產品測試**；建置來源與隔離核對屬驗收必要準備。

逐項對照使用者要求：

| 要求 | 判定 |
|---|---|
| 1. V1–V8，Restart／Reload 分列 | 滿足；V8b 明列未執行及替代 |
| 2. SHA、建置來源、操作、預期、證據、停止條件 | 部分滿足；須修正 snapshot 與 client 隔離證據 |
| 3. V3／V8 可行性與限制 | 滿足靜態說明要求；實機仍待驗證 |
| 4. 未驗證項目明列 | 滿足 |
| 5. Codex 缺變數僅為觀察項 | 滿足 |
| 6. 不改程式，任一不符即停測 | **未滿足：D6、H5 等例外須統一** |
| 7. 不動日常 profile／服務／資料 | 原則滿足；執行前須補足上述隔離核對 |

**未驗證項目**

本次僅做文件與指定版本原始碼審查。未驗證建置成功、產物實際來源、editable 安裝現況、服務／埠／程序狀態、GUI 操作、MCP 設定實際新增與還原，以及 V1–V8 的實機結果。

Windows、headless 實機、detached 完整生命週期、release 非 default、Codex／agy、cargo fmt／clippy、V8b、舊 session 直接 Reload 等，仍依方案列為未驗證。G2／G3 測試僅讀到 commit 中的結果紀錄，本次未重跑，也未逐份核驗原始測試日誌。

審查結論：需修正

