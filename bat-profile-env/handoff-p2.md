# 交接紀錄：bat-profile-env-p2-sidecar-env

- **目前狀態**：審查通過（review-p2-r1.md，受審 SHA `33c4309`）；G3 已 squash 進整合分支（`72158c4`，chore(verify) `3784520`；詳見 g3-integration.md）（整合者 2026-12-04 更新；以下為階段完成時資訊：分支：`feat/bat-profile-env-p2-sidecar-env`，最新 SHA：`33c4309407083101bdc60875e515f6166ab757ed`，已推送，遠端相符）
- **基準起點**：`bat-profile-env-base-v1`（`8509e7e1e1c8a667c34d8055de1854e00a0a731c`）；G0 基準 `20a69fca18597950508fe8a27ddf0cb2f8b5f022`
- **相關連結**：實作計畫 r6（SHA-256 d9595dc5…70c4，開工前核對相符）Task 2 ｜ topic 規劃書 `docs/plans/2026-12-04-bat-profile-env.md`、契約 `...-contract.md`（plan tag `bat-profile-env-plan-v1`）｜ 審查紀錄：`review-p2-r1.md`（通過，受審 SHA `33c4309`）
- **Worktree**：`/Users/eason/playground/external/better-agent-terminal-pe-p2`；log 目錄：`/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g2/bat-p2/`

## 0. 階段起點核對（§1 a/b/c 原文；檔案 `/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g2/bat-p2/step0-start-check.txt`）
```
== a
8509e7e1e1c8a667c34d8055de1854e00a0a731c
8509e7e1e1c8a667c34d8055de1854e00a0a731c
== b
rc=0
== c log
8509e7e1e1c8a667c34d8055de1854e00a0a731c
9f8fa2b938a53156d0da741675c454fe4aeae040
== c files
docs/plans/2026-12-04-bat-profile-env-contract.md
docs/plans/2026-12-04-bat-profile-env.md
```
對照 G1 紀錄（g1-20261204-014807.txt）：(a) HEAD＝base-v1＝8509e7e…，相符；(b) rc=0；(c) commit 清單 8509e7e、9f8fa2b 與檔案清單（contract.md、plan.md）與 G1 紀錄逐項相同。核對通過。

## 1. Step 0 基準（HEAD=8509e7e，修改前）
| 指令 | exit | 結果 | log |
|---|---|---|---|
| `pnpm run test:sidecar` | 0 | 無 FAIL；claude-agent-session-env 5 個 ok；claude-agent-session-lifecycle 8/8；history-page `node --test` 7 pass／0 fail；projects `node --test` 7 pass／0 fail；全輸出 `^ok - ` 50 行、`^PASS - ` 8 行 | step0-test-sidecar.log |
| `pnpm exec tsc --noEmit --pretty false` | 0 | 無輸出 | step0-tsc.log |
| `pnpm run compile` | 0 | vite build 成功 | step0-compile.log |
其他測試檔多為自訂輸出（"passed"／"all tests passed"／"ALL PASS"），不逐檔計數；env 與 lifecycle 兩檔計數如上。

## 2. 已做的決定
- 新增案例共 11 個：env 3 個（`startSession options.profileId…`、`stale inherited BAT_PROFILE_ID is overridden`、`missing profileId deletes inherited BAT_PROFILE_ID`，其中最後一案內含 absent／空字串／非字串三種形狀）；lifecycle 8 個（T4 restart 帶 profile、restart 無 profile、reload、resume、/clear、兩 session 交錯、forkSession、getSupportedModels）。
- forkSession／getSupportedModels：r6 寫「延伸既有」，我改為**新增獨立案例**（T4 前綴），不改動既有 T3 案例。理由：Step 2 要求「既有案例仍 PASS」，若延伸既有案例，既有案例在實作前會失敗而混淆判定；代價是 lifecycle 新增案例數為 8 而非 6。請審查者確認此解讀。
- env 測試的 `seedSession` 增加選用參數 `options`（預設 `{}`，既有呼叫不變）。
- 實作：`claude-send.mjs` 在 `BAT_AGENT_SESSION_ID` 之後，依 `s.options?.profileId` 為非空字串時設定 `BAT_PROFILE_ID`，否則 delete；`oneShotQueryEnv` 加 `delete env.BAT_PROFILE_ID`；兩處註解已更新。未改 agy.mjs、版本號。

## 3. Step 2 確認失敗（實作前；兩條指令分開跑；log：step2-env.log、step2-lifecycle.log）
既有案例：env 5 個 ok、lifecycle 8 個 PASS（皆維持通過）。新案例 11 個全部 FAIL，原因皆為 `BAT_PROFILE_ID` 斷言不成立（新功能未實作），無指令參數、語法、import 錯誤：
| 案例 | 實際失敗原文 | 原因判定 |
|---|---|---|
| env: startSession options.profileId… | `Expected values to be strictly equal: + undefined - 'tauri-dev-local'` | 未注入，符合預期 |
| env: stale inherited BAT_PROFILE_ID is overridden | `'stale' !== 'p1'` | 繼承值未被覆寫，符合預期 |
| env: missing profileId deletes inherited | `absent: BAT_PROFILE_ID must be absent, got "stale"` | 繼承值未刪，符合預期（迴圈在第一個形狀 absent 即失敗，空字串與非字串兩形狀此時未被執行；實作後三種皆跑過） |
| T4 restart stop then start keeps owner profile | `IDENTITY: query before restart: expected BAT_PROFILE_ID="p1", actual <absent>` | 未注入，符合預期 |
| T4 restart without profileId… | 同上（失敗於第一次 start 的斷言，尚未走到「第二次無 profileId」那一步；實作前無法單獨顯示該步驟的繼承殘留，實作後該步驟才被實際驗證） | 未注入 |
| T4 reload keeps stored profile | `IDENTITY: initial query: expected …"p1", actual <absent>` | 未注入 |
| T4 resume | `IDENTITY: resumed query: expected …"p1", actual <absent>` | 未注入 |
| T4 /clear | `IDENTITY: query before /clear: expected …"p1", actual <absent>` | 未注入 |
| T4 two sessions | `IDENTITY: send A: expected …"p1", actual <absent>` | 未注入 |
| T4 forkSession | `IDENTITY: forkSession child env: BAT_PROFILE_ID must be absent, actual "stale"` | 繼承值洩漏，符合預期 |
| T4 getSupportedModels | `IDENTITY: getSupportedModels child env: BAT_PROFILE_ID must be absent, actual "stale"` | 同上 |
實作前 env 檔 exit 1（3 test(s) failed）、lifecycle 8/16 passed exit 1。

## 4. Step 3／Step 4
- Step 3 後兩檔單跑：env exit 0（8 個 ok）、lifecycle 16/16（step3-*.log）。
- Step 4 三條指令（受測 SHA 為尚未 commit 的工作樹，內容即 commit 33c4309 的 tree）：`test:sidecar` exit 0、tsc exit 0、compile exit 0（step4-*.log）。
- 通過數核對：env 5→8（+3）、lifecycle 8→16（+8），全輸出 `^ok - ` 50→53、`^PASS - ` 8→16；history-page、projects 仍 7／7；無 FAIL。通過數＝Step 0 實測數＋新增案例數 11，相符。

## 5. 未驗證
- 未啟動 BAT app、未接真實 Claude SDK／子程序；僅以 fake SDK 驗證 `options.env`。
- Rust 端（p1）是否實際送入 `options.profileId` 未驗證，待 G3／G5。
- 未做 sidecar 變異反向確認（r6 僅 Task 1 要求）。
- Codex 審查：r1 通過（整合者 2026-12-04 更新）。

## 6. 下一步
1. 整合者送 Codex 審查受審 SHA 33c4309…（基準 SHA 取 `origin/feat/bat-profile-env`）。
2. G3 整合時 test:sidecar 通過數應＝Step 0 基準＋11 個新增案例（含 p1 無 sidecar 測試新增）。

## 7. 環境設定
- 於 worktree 執行 `pnpm install --frozen-lockfile`（約 6 秒，exit 0，log：pnpm-install.log）；不需 .env、port、本機 DB。無機密。

## 8. 試跑觀察（草案 8.1／第 7 節）
- 環境準備時間：worktree 建立＋推送＋pnpm install 約 6 秒（install）；node_modules 需各自安裝。
- test:sidecar 全套約 1 分鐘內完成，輸出 935 行，需存 log。
- 計畫文字「延伸既有 lifecycle 測試」與 Step 2「既有案例仍 PASS」有張力，見第 2 節決定；建議 r7 或審查時明確。
- 草案 skill 指向的 `trial-templates.md` 位於 `/Users/eason/playground/workflow/git-branch-workflow/`，skill 目錄內沒有該檔（讀取 skill 目錄路徑失敗，改讀草案目錄的同名檔）。
- 測試暫存：env 測試沿用既有 `mkdtempSync(tmpdir())`（系統暫存，既有程式碼，未改）；lifecycle 在 tests 目錄下建 `.lifecycle-*` 暫存並於結束清除，worktree 維持乾淨。
