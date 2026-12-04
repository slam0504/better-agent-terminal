bat-profile-env-p2 第 1 輪審查通過；未發現需要修正的問題。forkSession／getSupportedModels 改為新增獨立案例，符合 r6 Task 2 的測試意圖。

**審查版本與範圍**

- 基準 SHA：`8509e7e1e1c8a667c34d8055de1854e00a0a731c`
- 受審 SHA：`33c4309407083101bdc60875e515f6166ab757ed`
- 本機 HEAD 與本機遠端追蹤分支均指向受審 SHA，工作樹乾淨；本輪未 fetch。
- 依 git-branch-workflow 草案 4.4，核對 r6 §1、§3、Task 2、共用契約、交接紀錄及四個變更檔案；未修改檔案或執行 Git 寫入。
- r6 實際 SHA-256 為 `d9595dc5ab8a0b7d8882b7c5b534ba7cc8df4e959ffcc7de77a4413d687d70c4`，與契約相符。

**審查結論與問題清單**

需修正問題：無。

一般 query 在 `BAT_AGENT_SESSION_ID` 之後，依 `s.options.profileId` 設定非空字串；缺值、空字串或非字串時刪除繼承值，符合契約。[實作位置](/Users/eason/playground/external/better-agent-terminal-pe-p2/node-sidecar/src/handlers/claude-send.mjs:1158)

`oneShotQueryEnv()` 複製環境後刪除兩個身分變數；forkSession 與 getSupportedModels 均沿用此函式。未變更既有 IPC、agy 或版本號。[實作位置](/Users/eason/playground/external/better-agent-terminal-pe-p2/node-sidecar/src/lib/sdk-loader.mjs:18)

測試涵蓋 profile 注入、覆寫繼承值、三種缺值形狀、Restart 有／無新 profile、Reload、resume、`/clear`、兩個 session 交錯及兩個 one-shot 路徑。

**試跑觀察：獨立案例是否符合 Task 2**

判定：符合意圖，但確實與「延伸既有案例」的字面安排不同。

新增的 [forkSession 案例](/Users/eason/playground/external/better-agent-terminal-pe-p2/node-sidecar/tests/claude-agent-session-lifecycle.test.mjs:493)與 [getSupportedModels 案例](/Users/eason/playground/external/better-agent-terminal-pe-p2/node-sidecar/tests/claude-agent-session-lifecycle.test.mjs:508)仍透過既有 RPC、fake SDK 及環境還原工具執行，確認：

- 繼承 `BAT_PROFILE_ID=stale` 時，傳給 SDK 的 env 不含該值。
- 確實呼叫 SDK query，並保留 PATH。
- models 案例清除快取並檢查 marker model，避免因快取或 fallback 而誤判通過。

原有 T3 案例完整保留，繼續驗證 terminal ID 排除與既有回傳行為。因此拆成獨立案例沒有減少覆蓋，也讓 Step 2 的「既有案例仍 PASS、新案例因新功能未實作而 FAIL」能分別觀察。新增案例總數應採交接紀錄的 **11 案（env 3、lifecycle 8）**，不必為此修改程式或要求改版計畫。

**驗證結果**

本輪實際執行：

- `pnpm exec tsc --noEmit --pretty false`：exit 0。
- `git diff --check <基準> <受審>`：exit 0。
- 直接呼叫正式 `oneShotQueryEnv()`：確認兩個身分鍵均刪除、PATH 保留，且不修改 `process.env`。
- 兩個變更測試檔重跑：均在建立暫存目錄時遭唯讀限制，以 `EPERM` 中止，尚未執行案例；不算測試通過，也不判為程式回歸。

另已讀取[原始執行紀錄目錄](/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g2/bat-p2)，結果與交接一致：

| 階段 | 核對結果 |
|---|---|
| Step 0 | env 5 案、lifecycle 8/8；history-page、projects 各 7/7；compile 有成功結尾 |
| Step 2 | 既有案例維持通過；新增 11 案皆因 profile 斷言失敗 |
| Step 3／4 | env 8 案、lifecycle 16/16；完整 sidecar 紀錄無 FAIL，所有既有具名通過案例均保留 |
| 數量核對 | `ok -` 50→53、`PASS -` 8→16，合計增加 11 案 |

Step 2 缺值案停在第一種形狀、Restart 無 profile 案停在第一次 query 的斷言；交接已揭露，未將其描述成後續步驟也已確認失敗。

**未驗證項目與限制**

- 完整 sidecar suite 與 compile 本輪未重跑：前者需要建立測試檔案，後者會寫入建置產物；採用已保存紀錄。紀錄受測的是提交前工作樹；「內容等同受審 tree」仍依交接陳述，原始 log 本身無法獨立證明。
- 未驗證 Rust p1 傳入 owner profile、真實 Claude 子程序環境、實際 UI Restart／Reload、遠端、多 profile 與 Mailroom 綁定；留待 G3／G5，不能以本輪結果代替整合驗證或使用者驗收。
- 未做 sidecar 變異測試；r6 Task 2 未要求。
- G1 與 Step 0 起點紀錄相符。工具曾因唯讀限制無法建立暫存檔；未放寬權限或修改測試。環境安裝約 6 秒採交接記載，本輪未重新安裝或計時。

審查結論：通過