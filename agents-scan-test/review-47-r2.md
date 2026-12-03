本輪審查通過。47c 已修正前輪「核對失敗後仍繼續」的問題；合併內容、驗證紀錄與保存的測試輸出相符，未發現需修正事項。以下結論限於草案 4.7 步驟 1。

審查版本：

- 起點：`76d8c5df4ce1d161fd95b18df3aab2024b1c67d8`
- 基準 Main-Base：`f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e`
- 受審 merge／Validated-SHA：`8003132fba72027a0adb7103006443c7a34a6adb`
- 受審驗證紀錄：`b7a29a3ef9ac915776e69846363434faa679c0c5`
- p3 Reviewed-SHA：`4bda7787bba5835adace8bbef774531025fd718e`

本機 HEAD 與 `origin/feat/agents-scan-test` 追蹤參照均為 `b7a29a3`，工作目錄乾淨。本輪僅讀取檔案與 Git 物件，未修改檔案或執行 Git 寫入。

問題清單：**無阻擋問題**。另有兩項證據措辭須精確區分，詳見下文。

1. **47c 控制流程符合本輪要求。**

   [integ-47c-run.sh:14](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/integ-47c-run.sh:14) 的 1a、內容核對、1b 各自以 `&&` 串接，並以 `|| fail` 結束；`fail()` 明確執行 `exit 1`。任一段核對或驗證失敗，都無法繼續下一段。

   草案 4.7 步驟 1 的核對完整保留：先清除變數、fetch、確認工作目錄乾淨、取得 Main-Base、merge、再次確認乾淨後才設定 VERIFY_SHA；驗證後確認 HEAD 未變、`git diff --quiet HEAD`、以 `--only --allow-empty` 建立紀錄、核對 tree 相同後才推送。另增加核定起點、遠端追蹤頂端、Main-Base、差異路徑、blob 與 parents 的核對，沒有移除原有條件。`bash -n` 通過。

   [integ-47c-run.log:19](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/integ-47c-run.log:19) 依序出現受測版本 OK、內容核對 OK、建立驗證 commit、成功推送及「OK：全部完成」，最後 HEAD 正確、工作目錄乾淨。

   **退出碼證據限制：**run.log 沒有另外列印外層程序的 `exit=0`；腳本正常結尾明確為 `exit 0`，保存輸出已到達正常結尾，且狀態紀錄記載腳本 exit 0。三項驗證成功也受到 1b 的 `&&` 控制流程支持，但不能說 run.log 逐項列印了退出碼。

2. **47b 正確阻止實質操作，但不能稱為完全沒有 Git 寫入。**

   [integ-47b-run.log:2](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/integ-47b-run.log:2) 顯示 fetch 將 `origin/main` 從 `24748f1` 更新至 `f4d616a`，接著前置核對失敗；MAIN_BASE、VERIFY_SHA 均未設定，1b 的前提核對亦失敗。merge、環境準備、測試、commit、push 都未執行；整合分支仍為 `76d8c5d`，工作目錄乾淨。

   因此可確認的是「未改動整合分支、未建立 commit、未推送」；fetch 已更新遠端追蹤參照。47b 本身仍會在失敗後列印診斷資訊，沒有保證整支腳本非零退出；它是保留的受阻嘗試，47c 已補上明確退出處理。

3. **合併內容與完整 tree 核對成立。**

   `8003132` 的兩個 parent 依序為：

   - `76d8c5df4ce1d161fd95b18df3aab2024b1c67d8`
   - `f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e`

   本輪獨立比較完整遞迴 tree，包含路徑、模式、物件種類與 blob：

   - 相對 Main-Base，只有規劃書與 `src-tauri/src/commands/shell.rs` 不同。
   - 規劃書與起點 `76d8c5d` 相同，blob 為 `5c0578fd308c0eb116d931ba1e4be2316b4db6b5`。
   - shell.rs 與起點及 p3 Reviewed-SHA 相同，blob 均為 `c7f159861dbdf7f73aa3bf363d67d31d0725eae7`。
   - 相對起點，共 9 個路徑變動，全部與 Main-Base 的對應項目相同。
   - 未發現其他內容或檔案模式變更；`git diff --check` 通過。

   Main-Base 的 shell.rs blob 為 `bb03dff68087b168b00f6f294b4d40163779556e`，內容與 G `7073993` 相同。相對它，受審版本只增加 p3 的唯一測試目錄建立方式，保留 G 的全部斷言及清理範圍，正式函式未變。[shell.rs:169](/Users/eason/playground/external/better-agent-terminal-integ/src-tauri/src/commands/shell.rs:169) 的合併結果正確，與 run.log 記錄的無衝突自動合併一致。

4. **驗證 commit 正確，沒有保留已不成立的陳述。**

   `b7a29a3` 的唯一 parent 為 `8003132`，Git 可解析的 trailer 為：

   ```text
   Validated-SHA: 8003132fba72027a0adb7103006443c7a34a6adb
   Main-Base: f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e
   Refs: agents-scan-test-plan-v1
   ```

   兩者完整 tree 均為 `e1764760fc53065c7920a3ff4e765160d66a69c8`，驗證 commit 沒有內容變更。

   訊息已移除「tree 與 7066dc2 相同」的舊陳述，正確揭露前輪核對失敗、使用者核定重跑及新的 Main-Base；對剩餘差異和未驗證項目的敘述均有證據支持。

本輪核對保存輸出，未重新執行建置或測試：

| 驗證項目 | 前輪 47 | 本輪 47c |
|---|---:|---:|
| `pnpm run check:tauri-rust` | 成功 | 成功；有 warning，未見編譯 error |
| desktop 主程式 | 321 passed／0 failed／1 ignored | 346／0／1 |
| desktop 其他 9 個 crate | 全部通過 | 數量不變，全部通過 |
| headless | 303／0／1 | 328／0／1 |

兩處 `pnpm install --frozen-lockfile` 與 sidecar 建置輸出完整，後續控制流程支持三項驗證均成功退出。

逐名比較前輪與本輪測試輸出，desktop、headless 都恰好新增 25 個 `codex_app_server::tests::*`，沒有移除或結果狀態改變；新增名稱也與 Main-Base 帶入的原始碼測試集合完全一致。計數包含一個 `should panic` 測試，其結果為 `ok`。

ignored 均只有原有的 `supported_commands_native_reads_project_commands`，沒有增加。desktop 的 agents、login_deadline、shell 三個目標測試均為 `ok`；headless 的 agents、login_deadline 為 `ok`，shell 測試未包含於該套件。

未驗證項目：

- 唯讀限制下，未獨立重跑 Cargo check、desktop／headless 測試，也未實際注入故障重跑 47c；控制流程結論來自腳本審查及保存輸出。
- 未執行 TypeScript check、compile、sidecar 測試、封裝、Windows、GUI 或使用者驗收。
- 未即時查詢遠端；遠端頂端判斷依本機追蹤參照及成功推送輸出。
- 未全面審查 Main-Base 新增功能；本輪確認其內容完整帶入，並核對指定的 Rust 驗證證據。
- 本輪不包含合併／推送 main 或 4.8 清理的授權。

試跑觀察：前輪原始失敗、47b 受阻嘗試及 47c 重跑證據均有保留。47c 在同一次腳本中保留 MAIN_BASE、VERIFY_SHA，並明確連接各段失敗處理，已處理前輪指出的流程缺口。47b 的 fetch 更新及未明確非零退出、47c 未另列印外層退出碼，應依上述範圍記錄，無須據此重寫既有歷史。

審查結論：通過