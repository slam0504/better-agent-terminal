# G5 實機驗收方案：BAT profile 身分交給 agent（草稿，2026-12-04）

## 0. 文件資訊

| 項目 | 內容 |
|---|---|
| 版本 | 第 5 版（草稿）；第 4 版（`profile-id-g5-acceptance-plan-draft-20261204-r4.md`，SHA-256 `9fdf31c9…e6989`，未修改）經第 4 輪審查通過（`review-g5-plan-r4.md`）並經使用者核定（2026-12-04 12:30），本版只處理該輪 3 項建議與修訂紀錄索引更正，不改操作流程以外的已通過內容；D1–D8 維持前次核定。第 4 版為依第 3 輪審查（`review-g5-plan-r3.md`）3 項建議並納入使用者對 D1–D8 的決定（2026-12-04 12:16 核定，紀錄 `g5-plan-approval.md`，已存入兩邊 `workflow-records` 的 `g5-plan/`）對第 3 版（`profile-id-g5-acceptance-plan-draft-20261204-r3.md`，SHA-256 `b99f27ff…0502521`）的修訂；第 3 版為依 `review-g5-plan-r2.md` 對第 2 版的修訂，第 2 版為依 `review-g5-plan-r1.md` 對第 1 版的修訂（各版原件未修改） |
| 狀態 | **草稿，待審；執行未核准。** 本文件只是方案，撰寫時沒有啟動 BAT、Mailroom，沒有建置、沒有跑測試；第 4、5 版撰寫期間的 Git 寫入只有把審查紀錄與核定存入 `workflow-records`（使用者核准），沒有動整合分支、`main` |
| 前提 | G4 跨 repo 靜態審查已通過（依任務交接）；**G6（合回 `main`）未核准**，本方案不含任何合併或推送 |
| 依據 | 實作計畫 `profile-id-binding-impl-plan-draft-20261204-r6.md`（以下簡稱 r6）§0 事實 F1–F20、§3 Review Focus、§5 V1–V8 表與「無法本機自動驗證」、§7 剩餘風險、§8 G5 列；前次真實驗收 `dev-bat-real-acceptance-plan-draft-20261202-r3.md`（以下簡稱 r3）、`dev-bat-real-acceptance-handoff-20261202.md`（結果與核定）、`user-acceptance-plan-draft-20261203-r3.md`（以下簡稱 UA3）、`profile-id-lookup-findings-20261203.md` |
| 驗收範圍限制 | macOS、debug 建置的 dev BAT、Claude runtime（`claude-code` preset）、舊通知模式（沿用 r3／UA3 範圍）。結果不外推到 Windows、headless、release 版（見 §9） |

### 修訂紀錄（第 4 版 → 第 5 版）

第 4 輪審查結論「通過」不變（無阻擋，3 項建議）；使用者核定（2026-12-04 12:30）限定本版只處理下表各項。第 4 輪「實際核對且正確」的項目、D1–D8 與其他已通過內容未改動。下表第 1、3 項只改措辭與適用範圍；第 2 項新增的「不開模型清單」是測試操作限制（不是產品限制）；第 4 項只更正索引，皆不改操作流程。

| # | 來源 | 第 5 版的處理 | 位置 |
|---|---|---|---|
| 1 | 第 4 輪建議 1：sidecar 啟動時點 | 不再把首次啟動只歸給 `startSession`，也不宣稱 P6 前 sidecar 必然不存在。改寫為「建立並掛載本機 Claude 面板可觸發 sidecar；可能在前置 `getSessionState` 時已啟動（`ClaudeAgentPanel.tsx:2428` 在 `:2552` 的 `startSession` 前呼叫；`commands/claude.rs:5028-5051` → `:3497-3504` 經 `sidecar_call`），`startSession` 亦經相同啟動機制」。停止規則與操作順序不變 | §0 修訂紀錄（第 3→4 版）第 2 項、§1（H13 (c)）、§6（P6）、§8 V8a (2c)、附錄 A |
| 2 | 第 4 輪建議 2：SDK 子程序結論的適用範圍 | 「不啟動 SDK query／bridge」限於本次指定的 C0 操作（只建立並顯示面板，不送訊息、不開模型清單），不概括其他面板操作。原始碼確認：開啟模型清單在符合條件時（面板尚未載入清單、非 Codex／agy session、sidecar 端無有效快取）會呼叫 `getSupportedModels`，建立獨立 SDK query（`ClaudeAgentPanel.tsx:2655-2662`；`claude-readonly.mjs:304-315`，快取判斷 `:236-242`）；該 query 是否實際干擾 §8.0 的子程序判讀**未驗證**。G5 其他受測 Claude terminal 也避免開模型清單，以免增加非目標 query；這是測試操作限制，不是產品限制。「C0 底下出現子程序只記錄、不單獨判失敗」保留 | §1（H13 (c)）、§2.1（第 8 點）、§8.0、§8 V8a (2c)、停止條件、附錄 A |
| 3 | 第 4 輪建議 3：腳本執行狀態 | 「兩支腳本尚未實際執行」改為「尚未對真實資料執行；`q-mcp.py` 已做合成資料檢查，`q-snapshot.py` 僅做語法檢查」；並註明撰寫第 5 版時**沒有重跑**那些合成案例與語法檢查（引述的是第 4 版撰寫時的結果） | §6.1 |
| 4 | 第 4 輪審查「實際核對」A 段：修訂紀錄索引 | 修訂紀錄（第 3→4 版）第 1 項位置由「§8 V8a 操作 (2)、(2b)」更正為「(2)、(2a)」（PID 比對位於 (2a)）；不改操作流程 | §0 修訂紀錄（第 3→4 版）第 1 項 |

### 修訂紀錄（第 3 版 → 第 4 版）

第 3 輪審查的結論「通過」不變；使用者限定本版只修改下表 1–3 項，並把 D 項決定寫入。第 3 輪「實際核對且正確」的項目未改動，除下表各項（含其必要連動）外不做其他改動。

| # | 來源 | 第 4 版的處理 | 位置 |
|---|---|---|---|
| 1 | 第 3 輪建議 1：V8a 路徑表示法 | client 啟動指令改用完整執行檔路徑 `/Users/eason/playground/external/better-agent-terminal-pe-integ/src-tauri/target/debug/BetterAgentTerminal`（不再用 `./src-tauri/...`）；client 主程序 PID 的比對條件改為 `ps -o args= -p <PID>` 輸出**字串全等**於同一完整路徑，兩處用同一字串 | §8 V8a 操作 (2)、(2a)（第 5 版更正索引；原誤植為 (2b)） |
| 2 | 第 3 輪建議 2：sidecar 啟動時機（H13） | 刪除「sidecar 於 BAT 啟動後即存在」的假設，改寫 H13：sidecar 首次呼叫才啟動（`bat-agent-bridge/src/lib.rs:3-5,291-353,381-390`）。以原始碼證明「在**本機**視窗建立 Claude Code terminal」會觸發 sidecar 啟動（呼叫鏈見 H13），據此：(a) host 的 sidecar 不保證在 P6 前存在（第 5 版修正措辭：不宣稱 P6 前必然不存在，見修訂紀錄第 4→5 版第 1 項），B5 的「執行中 sidecar 路徑」檢查從 P2 移到 P6 之後（仍在進 V2 前），並以 ppid＝host 主程序 PID 辨識，避免誤取日常或他人 BAT 的 sidecar；§8.0 找 sidecar 同步改用 ppid；(b) V8a client 端加入前置操作「在 client 本機視窗加 Workspace 並建立 Claude Code terminal C0、不送任何訊息」，並明列順序：先核對 client 主程序資料目錄（隔離）→ 才做觸發操作 → 再找 client sidecar → 4 個 PID 白名單擷取 → 通過才新增 Remote profile。觸發後仍找不到 sidecar 即停止（記為環境不可行），不臨時補做其他操作；面板掛載時機與 C0 的副作用列為限制 | §1（H13）、§3.2（B5、判定時點）、§6（P2、P6）、§8.0 第 1 點、§8 V8a、§11 第 3 層、附錄 A |
| 3 | 第 3 輪建議 3：P4 讀回 | `q-mcp.py present` 另檢查 `type == "stdio"`、`args[0] == "mcp"`，不符即 `STOP:`；輸出只增加這兩項（`type` 值與 `args[0]` 值），仍不輸出完整 args 或 `env` | §6.1（`q-mcp.py`、說明）、§6（P4）、§1（H15） |
| 4 | 使用者核定 D1–D8 | §2.2 由「預設」改為「核定」：D1 使用者本人執行 GUI／互動輸入並自行判定是否接受，agent 不代判；D2 同意在 pe-integ 建置（接受網路與時間成本）；D3 同意暫增 local MCP 設定，僅依 `mcp-added.flag` 移除；D4 同意第二個 BAT 實例；D5 接受 V8b 以既有 headless 單元測試替代、實機列「未驗證」；D6 維持；D7 不做 O1；D8 沿用 `$G`、已存在即停止不覆寫 | §2.2、§9（V8b 列）、§10（O1） |
| 5 | 使用者核定 §9「真實 SDK 子程序以外」 | 接受本方案列的三類解讀，刪除「若原意不同請整合者更正」；其他 runtime 仍依 §9 保留限制，不擴大 G5 | §9 |

### 修訂紀錄（第 2 版 → 第 3 版）

審查中「實際核對且正確」的項目（V3 靜態可行性、V8a 原始碼路徑、V8b 交代、V4a／V4b 分列與 options 主張、V7 錯誤字串、建置與 P3／P4 參數、新舊行為可辨識、修訂範圍）結論不變，未改動。除下表各項外不做審查沒要求的改動。

| # | 審查項 | 第 3 版的處理 | 位置 |
|---|---|---|---|
| 1 | 腳本建立時點（阻擋） | 兩支腳本的寫入與 `ast.parse` 語法檢查移到 P0 內：先確認 `$G` 不存在、建立 `$G`／`ws`／`sessions`／`evidence`，再寫腳本並檢查，之後才做其他唯讀檢查與 MCP 既有設定檢查；P5 不再寫腳本。P0、P4、§6.1、§12 明列完整呼叫方式，`q-mcp.py` 的第一個參數一律是完整 `$G/ws` 路徑（腳本會檢查結尾為 `ws`，傳 `$G` 即停止） | §6（P0、P4、P5）、§6.1、§12 第 3 點 |
| 2 | MCP 清理只撤銷本次新增（阻擋） | P4 新增並以 `q-mcp.py present` 讀回、人工比對通過後才寫 `evidence/mcp-added.flag`（內容只含時間）。§12 只有該檔存在才執行 `claude mcp remove`；不存在則跳過並寫 `evidence/mcp-cleanup-skipped.txt` 記錄原因（P0 發現既有設定而停止、P0 其他原因停止、P4 未執行、P4 失敗或讀回不符）。P4 新增後讀回失敗者殘留設定不自動移除，列給使用者手動處理。§11 全域停止的清理引用同步限定 | §6（P4）、§11、§12 第 3 點 |
| 3 | Restart 順序（阻擋） | V4a 比照 V5：按 Restart → 確認 UI 回報與 snapshot 操作回報 → 送 R-ENV（觸發新 query）→ 才核對舊 SDK 子程序已結束、新子程序存在且身分值相符；不得在 R-ENV 前以「尚無新 SDK 子程序」判證據不足。§8.0 的完成門檻依 `claude-session.mjs:146-185`（`startSession` 只建立 session 狀態，不建 LiveQuery）與 `claude-send.mjs:1204-1258`（`ensureLiveQuery` 建 query）改寫。Reload 依 `claude-send.mjs:1291-1370` 核對：`reloadClaudeSession` 自行呼叫 `ensureLiveQuery`＋`initializationResult()` 重建，不需送訊息，所以 Reload 完成後即可核對子程序（時序寫入 §8.0 與 V4b） | §8.0、V4a、V4b、附錄 A |
| 4 | V8a 資料目錄（阻擋，採最小修法） | 刪除 `lsof` 備援。host、client 各自的 Tauri 主程序與 sidecar 程序（共 4 個 PID，PID 找法寫清楚）以 `ps -E` 白名單擷取 `BAT_TAURI_DATA_DIR`、`BAT_SIDECAR_DATA_DIR`；值無法取得（找不到 PID、無輸出、缺必要鍵）→ 立即停止並記為「環境不可行」；值不符預期、或 host／client 相同 → 立即停止並記為「不符」；兩類都不走任何備援、不新增 Remote profile。H13 同步改寫 | §1（H13）、§8（V8a 操作、證據、停止條件）、§11 |
| 5 | `q-mcp.py`（建議） | 以「同名鍵是否存在」判衝突（值為 null、字串等也算存在）；`projects`、專案節點、`mcpServers` 結構異常即停止；`present` 模式驗證 command 路徑、`--url http://127.0.0.1:18865`、`--state-dir <$G>/sessions`，不符即停止；參數不足或第一個參數不是 `…/ws` 即停止。`~/.claude.json` 的 `mcpServers` 項目結構（鍵 `type`／`command`／`args`／`env`、`type` 為 `stdio`）已用 `jq` 只讀「鍵名與 type」核對（未輸出任何值）；`claude mcp add` 對本次新增項的寫入結果仍屬假設，P4 讀回以人工比對為準 | §6.1、§6（P4）、§1（H15） |
| 6 | `q-snapshot.py`（建議） | terminal 的 `id` 必須是非空字串、`agentPreset`／`cwd` 必須是字串或 null／缺漏（其他型別即 STOP），參數不足或選項缺值以 STOP＋退出碼 2 結束；判定規則改為「任何非 0 退出碼或輸出含 `STOP:` 即停止」；用法明列 `--new <cwd>` 的完整引數 | §6.1 |
| 7 | B3／B4／B7（建議） | 恢復 B4 為獨立表格列；明訂進 V2 前須滿足 B1、B2、B3（暫行）、B4、B5、B6、B8；B3 最終判定與 B7 在 V2 完成後做；B7 不成立時的處置寫入 B3 判定規則 | §3.2 |
| 8 | 文字衝突（建議） | (a) 「失敗後不得重試」與「預定的多次查詢」分開（§6.1「查詢規則」：V1、V3、V7 的多次查詢是預定步驟，不算重試）；(b) H10 統一為「無法直接啟動 client 即停止回報」，刪除改用 runner 重建的替代，若要替代流程須另行核准；(c) snapshot 查詢失敗統一稱「證據不足」，處置一律停止 | §1（H5、H10）、§6.1、§8（V1、V2、V3、V7）、§11 |

### 修訂紀錄（第 1 版 → 第 2 版）

審查中「實際核對且正確」的項目（V3 靜態可行性、V8a 路徑主張、V8b 限制與替代、V4a／V4b 分列、V7 錯誤字串、建置與服務參數、兩個資料目錄環境變數確實被讀取、隔離方向、未新增超出 r6 §5 的產品測試）結論不變，未改動。除下表各項外不做審查沒要求的改動；新增的 H13、H14、§6.1、§8.0 都是為落實下表項目所必需。

| # | 審查項 | 第 2 版的處理 | 位置 |
|---|---|---|---|
| 1 | 停止規則統一（阻擋） | 移除 D6「terminal ID 改變仍繼續」例外：Restart／Reload／`/clear` 後 terminal ID 改變、或恢復查不到原 key 導致 V6 無法達標，一律保存證據並停測回報；本方案不放寬 r6 V6，要改標準須另提 r6 範圍變更。D6 改為已決定事項。Save Current 一律移到**準備步驟**（每個視窗建好 terminal 後、A 讀 snapshot 前先做一次），正式情境中查詢失敗不得重試、直接判不符。連動改寫 H5、H8 | §1（H5、H8）、§2.1 第 4 點、§2.2（D6）、§6（P6）、§8（V1、V3、V4a、V5、V6 停止條件）、§11（第 2 層、結尾段） |
| 2 | snapshot 查詢路徑（阻擋） | 受測版 profile snapshot 為 version 2，terminal 在 `windows[].terminals[]`（已 `git cat-file` 核對 runner `:128-141` 與 `window_snapshot.rs:624-639`）。新增唯讀 `python3 -I` 腳本，跨所有 windows 彙整 `terminals[].id/agentPreset/cwd`；檔案不存在、解析失敗、version 非 2、或找不到預期 terminal 一律停止，不得視為空集合。V1、V2、V3、V7（含 V7-0 與 H6 交集檢查）改為引用該腳本 | §6（P5(c)、新增 §6.1）、§1（H6）、§8（V2、V1、V3、V7） |
| 3 | V8a 資料目錄核對（阻擋） | 資料目錄是環境變數、不在 argv，改為逐 PID 以 `ps -E -o command= -p <PID>` 經 `grep -o` 只取 `BAT_TAURI_DATA_DIR`、`BAT_SIDECAR_DATA_DIR` 兩個鍵值（不寫入完整環境）；備援為 `lsof -nP -p <PID>` 取資料目錄之下的開啟檔案路徑。host、client 都要核對，且確認兩者不同後才可新增 Remote profile。可行性標註見 H13 | §1（H13）、§4（證據白名單）、§8（V8a 操作、證據、停止條件） |
| 4 | V3 結論限縮（建議） | 只宣稱排除「固定取 active 清單第一項／最後一項」兩種規則；「selected」不作實機主張，依 r6 靜態審查（r6 §1、§3 第 3 點） | §8（V3 預期） |
| 5 | 操作完成證據門檻（建議） | 新增共用門檻：分別記錄 SDK 子程序（claude CLI 子程序）PID／啟動時間／對應 terminal、bridge PID、terminal ID；Restart、Reload、`/clear` 各自定義「完成」判準；無法確認完成則記為證據不足並停止。連動新增假設 H14 | §1（H14）、§8（新增 §8.0、V4a、V4b、V5） |
| 6 | MCP 設定既有檢查（建議） | P0 增加 `~/.claude.json` 中 `$G/ws` 專案節點同名 `agent-mailroom` local 設定的唯讀檢查（腳本見 §6.1），存在即停止；P4 讀回與 §12 收尾讀回也只輸出必要欄位 | §2.2（D3）、§4（MCP 設定）、§6（P0、P4）、§6.1、§12 第 3 點 |
| 7 | key 雜湊寫法（建議） | 改為 `hashlib.sha256(session_key.encode("utf-8")).hexdigest()[:12]`（`session_key` 為 TEXT，`identity.py:105-112`），只輸出雜湊 | §6（P5(a)） |
| 8 | runner 行號（建議） | 逐一 `git cat-file` 核對後更新：`--print-env` 為 `:197-207`、stable 建置為 `:237-255`、`--profile` 自動附加為 `:193-195`、`ensureIsolatedProfile` 為 `:143-191`、參數／環境為 `:50-72` 等 | §1（H6、H10）、§3.1、§5.1、§6（P1）、附錄 A |
| 9 | B3 降為輔助（建議） | B3 不再以「mtime 晚於建置開始」單獨判失敗；改以「本次建置成功紀錄＋來源 SHA 與乾淨狀態＋產物 SHA-256＋實際執行路徑」綜合判定，並定義判定規則 | §3.2（B3 及其後說明） |

### 0.1 受測 SHA（唯讀查證於 2026-12-04，`git rev-parse` 與 `git diff --stat`）

| repo | 分支 | worktree | 受測 SHA | 對應 `main` |
|---|---|---|---|---|
| BAT | `feat/bat-profile-env` | `/Users/eason/playground/external/better-agent-terminal-pe-integ` | `3784520e5e36397d1a5e1f70408c1acbc1db4fa4`（`chore(verify): bat-profile-env-p2 整合驗證通過`） | `20a69fca18597950508fe8a27ddf0cb2f8b5f022`（主 checkout `main` 目前即此值） |
| Mailroom | `feat/mailroom-profile-source` | `/Users/eason/playground/project/agent-mailroom-pse-integ` | `d9aa33f529aece9a78ec09ecaf7a8edf34e6876c`（`chore(verify): mailroom-profile-source-p2 整合驗證通過`） | `7835baca4e2c259b8e7fbb8fe957221d28b7edad`（日常服務使用中，本方案不動） |

撰寫時兩個 worktree 的 `git status --porcelain` 皆無輸出（BAT 的 `node_modules/`、`dist-tauri/`、`node-sidecar/dist/`、`node-sidecar/node_modules/`、`src-tauri/target/` 等被 `.gitignore` 涵蓋）。BAT 相對 `20a69fca` 的差異為 9 檔、+943/-50（`claude.rs`、`notification.rs`、`remote_server.rs`、`claude-send.mjs`、`sdk-loader.mjs`、兩個 sidecar 測試、兩份 docs）。Mailroom 相對 `7835baca` 為 11 檔、+192/-24（`bat.py`、`bridge.py`、`models.py`、`prompt.py` 與測試、docs）。`package.json`／`tauri.conf.json` 版本皆為 `0.0.1-dev`（`package.json:3`、`src-tauri/tauri.conf.json:5`）。

## 1. 待驗證假設

下列為本方案依賴、但撰寫時**未實測**的事項。任一項被推翻，須回報後由整合者決定，不得在驗收中改程式。

| # | 假設 | 依據／為何未證實 | 被推翻時 |
|---|---|---|---|
| H1 | 在 pe-integ worktree 執行 `--stable` 建置能完成（含 `prepare:tauri-bundle` 的 `fetch-node-runtime`、`pnpm --dir node-sidecar install`、`prepare:tauri-codex-runtime` 與 Rust 編譯） | `package.json:98-99`；`node-sidecar/runtime/` 目前只有 `README.md`，`fetch-node-runtime.mjs` 檔頭說明會下載 Node `v24.22.2`，可能需要網路；耗時未知 | 停止於 P1，回報原因，不改程式 |
| H2 | debug 版執行檔保留函式名稱字串，`strings` 找得到新函式名 | 推測；未實測 | 改以 H3 的功能證據為主，並在報告註明建置對應只有間接證據 |
| H3 | 舊版（受測 SHA 以前）建出的 BAT 不會在 agent 環境提供 `BAT_PROFILE_ID`，所以「agent 讀得到該變數」本身就是新程式生效的功能證據 | `profile-id-lookup-findings-20261203.md` 第 2、5 點：fb6d835 的 sidecar 只注入 `BAT_AGENT_SESSION_ID`，U5 只讀檢查確認 C1 env 沒有 profile 變數 | 若讀得到但值不符，視為情境不符 |
| H4 | isolated 資料目錄下，從 Profiles 面板能同時開 `default` 與新建的 local profile，各自一個視窗，且 Workspace 資料夾可用原生資料夾對話框加入 | 原始碼判定可行（§5.1）；未實機 | V1／V3 記為「環境不可行」，回報 |
| H5 | 非主視窗 profile（`default`、`profile-b`）的 terminal 會在 BAT 儲存 profile snapshot 後，被 Mailroom 的 `workspace:load` 查到 | U5／r3 只實證主視窗 profile `tauri-dev-local`；snapshot 儲存時機未查證 | Save Current（BAT 自身功能，不改程式）一律作為**準備步驟**：每個視窗建好 terminal 後、A 讀 snapshot 前由 U 先按一次；A 執行該步驟的預定 §6.1 查詢，找不到預期 terminal 即記錄錯誤原文，記為「證據不足」並停測，不得補按 Save Current 後重試（預定的多次查詢與失敗後重試的區別見 §6.1「查詢規則」）。正式情境（綁定指令下達後）查詢失敗同樣記為「證據不足」並停止，不重試。另 Save Current 是否只存目前視窗所屬 profile 未查證，故每個視窗各按一次 |
| H6 | `default` profile 的 snapshot 不含與 `tauri-dev-local` 相同的 terminal id | `commands/profile.rs:45-62` 的 `seed_default_snapshot_if_missing` 在 `default.json` 不存在時，以 data dir 的 `workspaces.json` 補種；`scripts/run-tauri-dev-local.mjs:174-177` 寫入的 `workspaces.json` 初始 `terminals: []`（`isolatedWorkspaceState`，`:108-126`），但執行後內容是否被寫入 terminal 未查證。U5 實證 default 清單找不到 C1（`profile-id-lookup-findings` 第 3 點）。若兩邊有相同 id，V7 會被混淆 | V7 前先做 §8 V7-0 的 id 交集檢查（以 §6.1 腳本彙整 `windows[].terminals[]`；任一檔案不存在或解析失敗視為停止，不視為空集合）；交集不為空則 V7 不執行並回報 |
| H7 | Claude Code 的 Bash 工具子程序繼承 sidecar 設定的 `queryOptions.env`，所以 agent 用 `printenv` 讀得到值 | `claude-send.mjs:1172,1174`；U5 已用同一方式讀到 `BAT_AGENT_SESSION_ID`（UA3 §1 脈絡）。不是直接證據，列為假設 | 讀不到即 V2 不符 |
| H8 | Restart、Reload、`/clear` 後 terminal ID 不變 | UA3 §6 第 2、3 點：Restart 同 ID 為原始碼證據、`/clear` 未查證；U5 失敗，U7／U8 從未執行，所以**沒有任何實機結果** | terminal ID 改變、或恢復查不到原 key，導致 r6 V6 無法達標 → 保存證據並停測回報；本方案不放寬 r6 V6，要改標準須另提 r6 範圍變更（§8 V4a／V5、§11） |
| H9 | 第二個 BAT 實例（不同資料目錄）可與 host BAT 同時執行，並以 Remote 連到 `wss://127.0.0.1:19876` | `app_data.rs:24-48` 以資料目錄雜湊改寫 instance identifier（原始碼）；dev 與 release 同時執行的觀察見 r3 §7 第 1 點；**同機兩個 dev 實例未實測**，Remote 連本機埠也未實測 | V8a 記為「環境不可行」，回報 |
| H10 | 全新資料目錄下，直接執行已建好的執行檔（不經 runner）即可啟動並建立預設資料 | 推測；runner 的 `ensureIsolatedProfile()` 只在 `scripts/run-tauri-dev-local.mjs:143-191` 預先寫入資料 | 無法直接啟動 client → V8a 停止並回報（記為「環境不可行」）。**不改用 runner 重建 client**；若整合者要替代流程（例如以 runner 啟動 client，會再跑 prepare／build，須重做 P2 的建置核對），須另行核准，不在本方案內 |
| H11 | `BAT_AGENT_SESSION_ID` 等於 BAT terminal ID | r3 §6 第 2 點當時未查證；UA3 §2 結果顯示 C2 bridge 以其對應，A2 實測 binding 與畫面一致（handoff 結果 A2）。本方案以 profile snapshot 內 terminal id 為準交叉核對 | 不一致即回報 |
| H12 | Claude transcript 路徑可由 cwd 推得（`~/.claude/projects/` 下以路徑轉成的資料夾名；例如前次為 `-Users-eason-mailroom-test-20261202-ws`） | 推測，本次 cwd 含 `.scratch`，轉換規則（`.` 是否轉為 `-`）未查證 | transcript 只作補充證據，缺少不影響判定 |
| H13 | (a) macOS 上 `ps -E -o command= -p <PID>` 後接 `grep -o -E '(BAT_TAURI_DATA_DIR\|BAT_SIDECAR_DATA_DIR)=[^ ]*'`，可只取出 BAT 程序的這兩個環境變數值；host 與 client 各自的 Tauri 主程序與 sidecar 程序（共 4 個 PID）都能以此取得其必要的鍵（主程序兩個鍵；sidecar 至少 `BAT_SIDECAR_DATA_DIR`，由 `command.env("BAT_SIDECAR_DATA_DIR", …)` 設定並繼承主程序的其他環境，`bat-agent-bridge/src/lib.rs:507-520`）。(b) **sidecar 不是 BAT 啟動時就存在**：bridge 在首次呼叫時才啟動 sidecar（`lib.rs:3-5` 檔頭說明；`call_with_emit` `:381-390` 先呼叫 `ensure_spawned` `:291-353`，後者在沒有存活的 handle 時才呼叫 `spawn_sidecar` `:507`）。(c) **可觸發 sidecar 的操作（原始碼證明）**：建立並掛載**本機**（非 Remote）視窗的 Claude 對話面板可觸發 sidecar 啟動；sidecar 可能在前置的 `getSessionState` 時就已啟動，不一定由 `startSession` 首次啟動，也**不宣稱 P6 前必然不存在**。面板掛載即呼叫 `ensureSessionStarted`（`ClaudeAgentPanel.tsx:2288-2300` 掛載 effect；`:2399` 起）；其中 `:2428` 先呼叫 `host.claude.getSessionState` → Tauri `claude_get_session_state`（`commands/claude.rs:5028-5051`；本機視窗不轉送）→ `ClaudeRuntimeRouter::session_state`，其中 `:3497-3504` 呼叫 `sidecar_call("claude.getSessionState", …)`，同樣經下列 `sidecar_call` 之後的啟動機制；新 terminal 無 `sdkSessionId` 時再走到 `:2551-2552` 的 `host.claude.startSession`→ Tauri `claude_start_session`（`commands/claude.rs:3859`；`remote_invoke_for_window` 對本機視窗不轉送，之後 `:3883` 檢查 cwd 為既有目錄、`:3903` dispatch）→ `ClaudeRuntimeRouter::start_session`（`:2925`；非 Codex 時 `:2973-2974` 呼叫 `sidecar_call("claude.startSession", …)`）→ `sidecar_call`（`:2909`）→ `call_sidecar_with_timeout_blocking`（`:2669`）→ `call_with_timeout`（`:119-128`，`state.call_with_emit`）→ `ensure_spawned` → `spawn_sidecar`。`claude.startSession` 只建立 session 狀態、不建 LiveQuery（`claude-session.mjs:146-185`）。此結論**只適用於本次指定的 C0 操作**（只建立並顯示面板、不送訊息、不開模型清單）：該流程不由 `startSession` 建立 SDK query／bridge，不概括其他面板操作。例如開啟模型清單在符合條件時（面板尚未載入清單、非 Codex／agy session、sidecar 端無有效快取）會呼叫 `getSupportedModels`，建立獨立 SDK query（`ClaudeAgentPanel.tsx:2655-2662`；`claude-readonly.mjs:236-242,304-315`）；是否實際干擾 §8.0 的子程序判讀未驗證，因此 G5 一律不開模型清單（§2.1 第 8 點，測試操作限制，不是產品限制）。(d) Remote 視窗的呼叫一律轉送 host（`remote_invoke_for_window`），**不會**啟動 client 自己的 sidecar，因此 V8a 的 client sidecar 必須靠 client 本機視窗的 C0 觸發（§8 V8a (2c)） | (a) 已在撰寫第 2 版時以**非 BAT 程序**（本 session 的 shell 父程序，只取 `HOME=` 一個鍵）實測：`ps -E` 可列出同使用者程序的環境、`grep -o` 能只輸出指定鍵值；**對 BAT 程序（含 Tauri 主程序、sidecar 與其 `BAT_*` 值）未實測**；sidecar 繼承 `BAT_TAURI_DATA_DIR` 為讀碼推測；值含空白時會被截斷（本方案路徑不含空白）。(b)(c)(d) 為讀碼（BAT `3784520e`，撰寫第 4 版時以 `sed`／`grep` 核對行號；第 5 版新增的 `getSessionState`、模型清單相關行號以 `git show` 核對），**未實測**；實際由哪一個呼叫首次啟動 sidecar 未知，方案不依賴此點；限制：面板是否在建立 terminal 後立即掛載（例如 terminal 未被選取時）屬 UI 行為推測；`startSession` 若因 cwd 不存在等原因在 `:3883` 之前失敗，則不會經 `startSession` 觸發（前置 `getSessionState` 仍可能已觸發） | **不走任何備援**（`lsof` 開啟檔案路徑不能分別證明主程序與 sidecar 的有效資料目錄，已刪除）。值無法取得 → V8a 記為「環境不可行」；值不符預期、或 host／client 相同 → 記為「不符」；兩者皆立即停止，不新增 Remote profile（§8 V8a）。(c) 的觸發操作做完仍找不到 sidecar（P6 的 host sidecar、V8a (2c) 的 client sidecar）→ 記為「環境不可行」並停止，**不在實機臨時補做其他觸發操作**（例如送訊息、開 Projects 面板），要改觸發方式須先修訂方案再送審 |
| H14 | Claude SDK 子程序（claude CLI）是 sidecar（`node … server.mjs`）的子程序，可由 `ps -axo pid,ppid,lstart,comm` 的 ppid 找出，且其啟動環境以 H13 同法可取到 `BAT_AGENT_SESSION_ID`、`BAT_PROFILE_ID` 以對應 terminal | 推測；sidecar 在 `claude-send.mjs:1158-1174` 組 `queryOptions.env`，由 SDK 啟動子程序，但程序樹與對應方式未實測；sidecar 同時服務多個 session，子程序不只一個 | 無法把子程序對應到 A1 → 記為證據不足並停止（§8.0），不以「看起來有重啟」判定 |
| H15 | `claude mcp add -s local` 對 `~/.claude.json` 的寫入結構為 `projects["<$G/ws 完整路徑>"].mcpServers["agent-mailroom"] = {type: "stdio", command, args: ["mcp","--url",…,"--state-dir",…], env}` | 以 `jq` 只讀鍵名核對現有 `~/.claude.json` 內既有 MCP 項目：鍵為 `args`／`command`／`env`／`type`，`type` 為 `stdio`（未輸出任何值）；**本次新增項的實際寫入結果與專案節點的路徑鍵（是否為 realpath）未實測**，`q-mcp.py` 同時檢查 `$G/ws` 與其 realpath 兩種鍵；第 4 版起 `present` 模式以程式檢查 `type == "stdio"` 與 `args[0] == "mcp"`（§6.1） | P4 讀回：`q-mcp.py present` 不通過（含 `type` 或 `args[0]` 不符）即停止，不寫 `mcp-added.flag`，由整合者判斷（殘留設定不自動移除，§12）；通過後 A 仍以人工比對輸出 |

## 2. 需要使用者操作／決定的事項

### 2.1 需要使用者親自操作（GUI 與互動輸入）

沿用 r3／UA3 的分工：agent 只做唯讀查詢與寫證據，BAT 啟動、token 輸入、所有 GUI 點擊與對測試 agent 的對話由使用者進行。**本次 GUI 步驟比前次多**，估計包含：

1. 在自己的終端機執行 BAT 建置＋啟動指令（P2）、Mailroom serve 指令並在 TTY 輸入 token（P3）。
2. 在 BAT 設定 Remote Access 埠 19876 並告知 fingerprint（同 r3 S1）。
3. Profiles 面板：開啟 `default` 視窗、新增 local profile `Profile B` 並開啟視窗（V1、V3）。
4. 各視窗用原生資料夾對話框加入 Workspace（資料夾一律選 `$G/ws`，見 §4）、新增 Claude Code terminal，並在 A 讀 snapshot 前按「Save Current」（準備步驟，每個視窗一次；見 H5、§6 P6）。
5. 對 terminal 內的測試 agent 下指令（§7 的固定措辭）；工具權限確認只按允許並記次數（沿用 UA3 §3.3）。
6. V4a 按 Workspace terminal 標題列的 `⟳`（tooltip `Restart terminal`，`renderer/src/components/MainPanel.tsx:164-170`）；V4b 按對話面板輸入區的 `↻ Reload`（`ClaudeAgentPanel.tsx:6249-6256`）；V5 在輸入框送出 `/clear`（`ClaudeAgentPanel.tsx:3366`）。
7. V8a：啟動第二個 BAT 實例；在其本機主視窗加 Workspace（`$G/ws`）並建立 Claude Code terminal C0（觸發 client sidecar 啟動，不送任何訊息、不開模型清單，H13）；A 核對通過後，在其 Profiles 面板新增 Remote profile（需貼上 host 的 token 與 fingerprint；token 不得寫入任何證據）。
8. **測試操作限制（第 5 版新增，不是產品限制）**：G5 所有受測 Claude terminal（A1 等各情境 terminal、C0、R1）都不開對話面板的模型清單。原因：開啟模型清單在符合條件時會建立獨立 SDK query（H13 (c)），可能增加非目標的 SDK 子程序；是否實際干擾 §8.0 的子程序判讀未驗證。C0 誤開依 V8a 停止條件處理；其他 terminal 誤開時 A 如實記錄時間並回報整合者，§8.0 判讀時把該時段後新出現、無法對應目標操作的子程序標為「可能為非目標 query」，不據以判通過。

### 2.2 需要整合者或使用者決定

第 4 版起 D1–D8 皆已由使用者核定（2026-12-04 12:16，`g5-plan-approval.md`）。核定的是方案內容，**不是執行核准**：G5 的建置、服務啟動與驗收仍待第 4 版審查後另行核准。

| # | 事項 | 核定 |
|---|---|---|
| D1 | 是否需要使用者本人驗收（G5 責任為「主 session 執行，使用者驗收」，r6 §8） | **核定：** 使用者本人執行 §2.1 的所有 GUI 步驟與互動輸入，並自行判定最終結果接受與否；agent 只做唯讀查詢、寫證據與整理結果，**不代為判定驗收** |
| D2 | 建置會在 pe-integ worktree 內的被忽略目錄寫入大量檔案，且可能需要網路與較長時間（H1） | **核定：** 同意在指定的 pe-integ worktree 建置，接受網路與時間成本（執行時點仍待 G5 執行核准） |
| D3 | `~/.claude.json` 會新增並於收尾移除 local-scope MCP 設定（沿用 r3 §5 第 3 點與 §7 第 3 點的做法） | **核定：** 同意暫增 `$G/ws` 的 local MCP 設定；**只有本次 P4 成功新增並留下 `mcp-added.flag` 時**才於收尾移除並讀回（否則跳過移除，§12）；新增未確認時依方案停止回報；新增前 P0 先檢查 `$G/ws` 專案節點是否已有同名 `agent-mailroom` local 設定，存在即停止（§6.1），證據只保存必要欄位 |
| D4 | V8a 需要第二個 BAT 實例（額外資源與資料目錄 `$G/bat-client-data`） | **核定：** 同意第二個 BAT 實例，使用獨立資料目錄 `$G/bat-client-data`；若 H9／H10／H13 不成立，記為環境不可行 |
| D5 | V8b（無 profile context）是否另寫驅動腳本（見 §5.2，判定為 GUI 不可行、自寫 client 理論可行但未查證） | **核定：** 不執行；接受以既有 Rust headless 單元測試作替代證據，實機仍列「未驗證」（§9） |
| D6 | Restart／Reload／`/clear` 後 terminal ID 改變、或恢復查不到原 key | **核定（維持）：** 導致 r6 V6 無法達標 → 保存證據並停測回報，不繼續 V7／V8a。本方案不放寬 r6 V6；若要改標準，須另提 r6 範圍變更（需整合者與使用者另行核准） |
| D7 | 是否做 Codex terminal 觀察項 O1（§10） | **核定：** 不做 |
| D8 | 證據與暫存路徑：一律放 `/Users/eason/playground/project/bat-mailroom/.scratch/`（已被 `.git/info/exclude:19` 涵蓋，`git check-ignore` 確認）。前次在 `~/mailroom-test-20261202`、`~/mailroom-uat-20261203`，本次路徑不同 | **核定：** `$G`＝`.scratch/profile-id-g5`；P0 發現已存在就停止，不覆寫 |

## 3. 建置來源與核對

### 3.1 建置來源

- **BAT**：從 `/Users/eason/playground/external/better-agent-terminal-pe-integ`（`feat/bat-profile-env` @ `3784520e…`）建置，**不使用** `bat-phase3a-claude`、主 checkout 或 `better-agent-terminal-integ`（它們是其他 topic 的 worktree）。
- **指令**（與 r3 §2 相同，只換 worktree 與資料目錄）。使用者在自己的終端機執行：

```
cd /Users/eason/playground/external/better-agent-terminal-pe-integ && BAT_TAURI_DEV_DATA_DIR=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/bat-data BAT_TAURI_DEV_WORKSPACE_PATH=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws pnpm run tauri:dev:local -- --stable --isolated-profile
```

  `--stable` 由 `scripts/run-tauri-dev-local.mjs:237-255` 依序執行 `pnpm run prepare:tauri-bundle`、`pnpm exec tauri build --debug --no-bundle`，再啟動 `src-tauri/target/debug/BetterAgentTerminal`（路徑解析 `:226-235`，啟動 `:251-253`），並自動附 `--profile=tauri-dev-local`（`:193-195`）。不是 `tauri dev`。
- **Mailroom**：不重新建置。pe 對應的 integ worktree 內已有 `.venv`，為 editable 安裝，`.pth` 指向 `/Users/eason/playground/project/agent-mailroom-pse-integ/src`（讀取 `.venv/lib/*/site-packages/_editable_impl_agent_mailroom.pth`），`.venv/bin/agent-mailroom` 的 shebang 為該 worktree 的 `.venv/bin/python`。serve 與 bridge 都用 `/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/agent-mailroom`。**不得**使用日常主 checkout 的 `.venv`（它指向 `main`，不含受測改動）。

### 3.2 建置產物如何對應受測 SHA

BAT 沒有把 commit SHA 編進執行檔（`src-tauri/build.rs` 只在註解提到 git；`src-tauri/src` grep 無 `GIT_HASH`／`vergen`），所以對應關係是**「來源樹乾淨且等於受測 SHA ＋ 本次建置成功紀錄 ＋ 產物雜湊與實際執行路徑 ＋ 產物內容特徵 ＋ 功能證據」的間接證據**，報告時須如實寫「間接」。核對項（寫入 `$G/evidence/p2-build.txt`）：

| # | 時點 | 檢查 | 通過條件 |
|---|---|---|---|
| B1 | 建置前 | `git -C <pe-integ> rev-parse HEAD`、`git status --porcelain`、`git diff --exit-code -- src-tauri/tauri.conf.json package.json`、`grep -n '"version"' src-tauri/tauri.conf.json`；記錄 `date` 與 `ls -la src-tauri/target/debug/BetterAgentTerminal` 是否已存在及 mtime | HEAD＝`3784520e5e36397d1a5e1f70408c1acbc1db4fa4`；porcelain 空；diff 空；版本 `0.0.1-dev` |
| B2 | 建置後（BAT 啟動後） | 同樣再跑一次 HEAD／porcelain／diff | 與 B1 相同（建置過程沒有改動受追蹤檔，例如鎖檔） |
| B3 | 建置後（**輔助證據，綜合判定**） | (i) 本次建置成功紀錄：U 保存的建置終端輸出（`prepare:tauri-bundle` 與 `tauri build --debug --no-bundle` 皆無錯誤、之後進入 app 啟動）；(ii) B1／B2 的來源 SHA 與乾淨狀態；(iii) 產物 SHA-256：`shasum -a 256` 對執行檔與 B5 的兩個 sidecar bundle（無基準值可比，僅記錄供日後對照）；(iv) 實際執行路徑（B6）；另記錄執行檔 mtime 與 B1 記錄的時間、`git log -1 --format=%cI 3784520e` 的相對關係 | 判定規則見本表後說明：mtime **不單獨**判失敗 |
| B4 | 建置後 | `strings -a src-tauri/target/debug/BetterAgentTerminal \| grep -c` 分別查 `inject_owner_profile`、`finalize_local_session_options`、`apply_owner_profile_to_params`、`prepare_remote_session_params`（定義位置：`commands/notification.rs:490`、`commands/claude.rs:3829`、`remote_server.rs:2151`、`remote_server.rs:2169`） | 四者皆 ≥1（H2；若全為 0 則本項標「無法判定」，不單獨判失敗） |
| B5 | (i) 建置後（P2）；(ii) **P6 建立 A1 之後**（sidecar 首次呼叫才啟動，H13；P2 時尚無 Claude terminal，sidecar 可能不存在） | (i) `grep -c BAT_PROFILE_ID` 於 `node-sidecar/dist/server.mjs` 與 `src-tauri/target/debug/node-sidecar/dist/server.mjs`，並比對兩者 `shasum -a 256`（來源：`claude-send.mjs:1172-1174`、`sdk-loader.mjs:25`）；(ii) `ps -axo pid,ppid,args \| grep server.mjs \| grep -v grep` 中 **ppid 等於 host 主程序 PID（B6）** 者，記錄其 PID 與 args（實際執行的 sidecar 路徑）；不以 ppid 篩選會誤取日常或他人 BAT 的 sidecar | (i) 兩個 bundle 皆 ≥1 且 SHA-256 相同；(ii) 恰好一個，且 args 中的 `server.mjs` 路徑在 pe-integ worktree 之下或其 `target/` 之下；P6 之後找不到或不唯一 → 記為「環境不可行」（H13）並停止，不臨時補做其他觸發操作 |
| B6 | 啟動後 | `lsof -nP -iTCP:19876 -sTCP:LISTEN` 取 PID，`ps -o args= -p <PID>` 與 `lsof -p <PID> \| grep txt` 取執行檔路徑（沿用 r3 S1） | 執行檔路徑為 `…/better-agent-terminal-pe-integ/src-tauri/target/debug/BetterAgentTerminal`；args 含 `--profile=tauri-dev-local` |
| B7 | 功能證據（V2 完成後） | V2 的 `printenv BAT_PROFILE_ID` 讀得到值（H3） | 於 V2 完成後判定，**不是進入 V2 的前提**；B7 不成立時的處置見下方判定規則 |
| B8 | Mailroom | `git -C <pse-integ> rev-parse HEAD`、`status --porcelain`；`ps` 取 serve 與 bridge 的 args | HEAD＝`d9aa33f529aece9a78ec09ecaf7a8edf34e6876c`；porcelain 空；serve／bridge 可執行檔皆在 `agent-mailroom-pse-integ/.venv/bin/`；收尾時再核對一次 |

**判定時點（B3 建置證據與 B7 功能證據分開）**：

- **進 V2 前（P6 完成後、V2 操作前）須滿足**：B1、B2、B3（暫行判定）、B4、B5（(i) 於 P2 判定；(ii) 於 P6 之後判定）、B6、B8 的 Mailroom HEAD／porcelain 與 serve 部分（bridge 程序要等 V2 的 agent 啟動 MCP 後才存在，其路徑與 `--state-dir` 於 V2 操作 (3) 當下核對，不符即依 §11 停測）。任一不符立即停測（§11 全域條件），不進入任何情境。B7 不在此列。
- **B3 暫行判定**：(i)(ii)(iv) 皆成立且 (iii) 已記錄 → 暫行通過。若 mtime 早於建置開始（來源未變時建置工具可能沿用既有產物，屬正常增量建置），只註記「疑似沿用既有產物」，並要求 B4 不為不符（「無法判定」可）且 B5 成立才暫行通過。(i) 缺少（無法證明本次建置成功）、(ii) 或 (iv) 不符 → B3 不符。mtime 與 (iii) 都不作為通過的充分條件。
- **最終建置對應判定（V2 完成後）**：B7 成立（V2 讀得到 `BAT_PROFILE_ID` 且值符合預期）→ B3 最終通過，報告仍只寫「間接證據」。
- **B7 不成立時的處置**（V2 `BAT_PROFILE_ID` 缺或值不符）：V2 依其停止條件停測，不進 V1 以後。若 B3 當時已註記「疑似沿用既有產物」，B3 最終判「不符」，報告寫明「可能執行的是舊產物」，不判為產品不符；若沒有該註記，B3 維持暫行結果，報告寫明「建置對應無法排除為原因，需整合者判斷」。兩種情況都不重建、不改程式，由整合者決定是否另行核准重建。

## 4. 環境隔離

沿用 r3 §2、UA3 §2 的原則與隔離手段（測試 workspace＋`--isolated-profile`，不碰日常 BAT／Mailroom，符合使用者既定的測試隔離原則），差異只有路徑與受測版本：

- **測試根目錄** `$G` ＝ `/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5`（可複製指令一律寫完整路徑）。內容：`mailroom.sqlite3`、`sessions/`（`mkdir -m 700`，不預先建立 `key_index.sqlite3`）、`ws/`（所有 terminal 的 cwd，唯一的 MCP 設定處）、`bat-data/`（host BAT 資料）、`bat-client-data/`（V8a 的 client BAT 資料）、`evidence/`。P0 確認 `$G` 原本不存在才建立。
- **埠**（同 r3、UA3）：Mailroom 18865、dev BAT Remote Access 19876。P0 確認兩者無監聽；不碰 8765、9876。
- **日常資源不動**：日常 release BAT（9876，PID 於 P0 記錄，r3 時為 `/Applications/BetterAgentTerminal.app`）、日常 Mailroom 資料 `~/.local/share/agent-mailroom/`（`mailroom.sqlite3`、`sessions/key_index.sqlite3` 及其 `-wal`／`-shm`，前後雜湊比對，變動只列為待調查訊號，不單獨判定，同 r3 §4）、Mailroom 主 checkout（`main` @ `7835baca…`，驗收期間不得在其上做任何 git 操作）、BAT 主 checkout。
- **single-instance**：`scope_desktop_instance` 以資料目錄的 canonical path 雜湊改寫 identifier（`app_data.rs:24-48`；r3 §7 第 1 點）。host（`bat-data`）、client（`bat-client-data`）與日常 BAT 各有不同資料目錄，預期可同時執行（H9，client 與 host 同時執行屬推測）。沿用 r3 S1 的停止條件：dev 程序啟動後退出、19876 沒有屬於該程序的 listener、日常 BAT 視窗被聚焦或出現新 profile，立即停止，不關閉日常 BAT。
- **MCP 設定**：只在 `$G/ws` 以 local scope 設定（寫入使用者的 `~/.claude.json` 該專案節點，D3）；**新增前 P0 先唯讀檢查該專案節點是否已有同名 `agent-mailroom` local 設定（`$G` 不存在不代表 `~/.claude.json` 沒有殘留節點），存在就停止**，不事先猜測還原方式，且停止後的清理**不得移除該既有設定**（§12 以 `mcp-added.flag` 判斷是否為本次新增）；若全域設定有連 8765 的同名 `agent-mailroom`，local scope 會覆蓋（UA3 §2，r3 S4 實測）。所有 terminal（含 profile-b、default、V8a 的 host 端 session）cwd 都必須是 `$G/ws`，否則吃不到 MCP 設定。
- **版本檢查**：dev 版 `0.0.1-dev` 由 Mailroom 的 `supported_bat_version` 放行（`bat.py:24-26`，prerelease 以 `dev` 開頭即通過），不加任何開發開關。
- **證據欄位白名單**：同 r3 §3.1（只保存 room_id、member_name、`bat_binding` 的 runtime／profile_id／session_id／workspace、`worker_enabled`、session_key 的 SHA-256 前 12 碼；不保存 key 原文、token、含 key 的截圖；V8a 另可保存 `BAT_TAURI_DATA_DIR`、`BAT_SIDECAR_DATA_DIR` 兩個值，以及 §8.0 中對應 terminal 用的 `BAT_AGENT_SESSION_ID`、`BAT_PROFILE_ID` 值；**不保存完整程序環境**，擷取一律以 `grep -o` 白名單過濾、不先寫檔）。fingerprint 可保存（r3 S1 已保存）；**token 不得保存**。
- **驗收中不修程式、不改設定**：包含兩個 repo 的任何追蹤檔；BAT 自身 UI 操作（建立 profile、儲存 snapshot）屬使用 BAT，不算改設定。

## 5. 可行性判定（先於情境）

### 5.1 V3（多個 local profile 同時開啟）

**判定：原始碼判定可行；isolated 環境下做法是「同一個 dev BAT 行程內，從 Profiles 面板開多個 profile 視窗」，不是啟動多個 BAT。實機可行性仍待 H4／H5。**

依據（皆為 pe-integ worktree 讀碼，非實機）：

1. `--isolated-profile` 不限制 profile 數量：runner 只是預先寫入 `default` 與 `tauri-dev-local` 兩個 index 項、把 `activeProfileIds` 設為 `[tauri-dev-local]`、寫 `windows.json` 的 `main` 視窗（`run-tauri-dev-local.mjs:143-191`；snapshot 為 version 2、terminal 在 `windows[].terminals[]`，`:128-141`）。`activeProfileIds` 本來就是清單（r6 F7；`commands/profile.rs:126-131`），`activate_profile_in_index` 以附加方式加入（`bat-app-storage/src/profile.rs:196-208`）。
2. 同一行程內多個 profile 視窗是既有設計：`app_open_new_instance` 對尚未開啟的 profile 以 `create_entries_for_profile` 建立視窗項目（`window_registry.rs:815-849`，每個視窗項目帶自己的 `profile_id`）並 `build_window`（`commands/app.rs:689-735`）；已開啟則只聚焦並回報 `alreadyOpen`。啟動時 `app_restore_active_profiles`（`app.rs:737` 起）會還原所有 active profile 的視窗。
3. UI 入口：Sidebar 的 Profiles 按鈕（`Sidebar.tsx:621,832`，字串 `sidebar.profiles`）開 Profiles 面板；面板的 `+ Local`（`profiles.addLocal`，`ProfilePanel.tsx:429`）建立 local profile（`commands/profile.rs:212-236`，id 由名稱 slugify，`bat-app-storage/src/profile.rs:152-171,579-596`；名稱 `Profile B` → id `profile-b`）；點選非目前視窗的 profile 列會呼叫 `host.app.openNewInstance(profileId)` 開新視窗（`ProfilePanel.tsx:561-564,405-409`、`App.tsx:1150-1156`）。
4. owner profile 來自**該視窗**的 `window_registry::get_entry(..).profile_id`（r6 F4；`commands/app.rs` 的 `app_get_window_profile` 同樣以此回傳），不看 active 清單，所以多視窗並存時每個視窗的 session 應各取自己的 profile，正是 V3 要驗的。
5. 另一個啟動法：以同資料目錄再執行一次執行檔並帶 `--profile=<id>`，由 single-instance 回呼 `handle_second_instance` 開該 profile（`app.rs:368-395`）。此法**未列入本方案**，僅供 GUI 無法操作時的備案，需另行核准。

不可默認之處：(a) 新建 profile 的 snapshot 為空（`empty_snapshot`），需手動加 Workspace，原生資料夾對話框必須由使用者操作；(b) H5、H6 未證實（見 §1）；(c) 兩個視窗是否都能被 Mailroom 的 `workspace:load` 以各自 profile 查到 terminal，U5／r3 只實證主視窗（本方案以 Save Current 準備步驟與 §6.1 腳本處理，不重試）。

**V1 與 V3 共用此做法**：isolated 環境的 `default` 是 index 內的空項目（`run-tauri-dev-local.mjs:154-156`），從 Profiles 面板開啟它即得到「terminal 位於 default」的情境；不需要另開非 isolated 的 BAT（那會碰日常資料）。

### 5.2 V8（Remote Access，有／無 profile context）

**V8a（有 profile context）判定：GUI 可行（推測，待 H9、H10）。** 做法：第二個 BAT 實例（client）以 Remote profile 連到 host 的 19876。

依據：

1. BAT client 的視窗呼叫非 `profile:`／`app:` 頻道時一律經 profile context：`remote_client.rs:522-527` 呼叫 `routes_through_profile_context`（`:842-845`），`context_for` 在視窗有 chain 時先對 host 送 `profile:open`（`:696-709`）再帶 `contextId`。
2. host 端收到有 `contextId` 的 `claude:start-session`／`resume-session`／`client-resume` 時，`ProfileContext::prepare` 把 `options.profileId` 覆寫為已驗證 context 的 `target_profile`（`profile_context.rs:336-343`，r6 F5(a)），再進 `invoke_sidecar_for_remote`，最後由本次新增的 `prepare_remote_session_params`（`remote_server.rs:2169`，呼叫點 `:2492`）以 owner 登記結果覆寫。
3. UI 入口：client 的 Profiles 面板 `+ Remote`（`ProfilePanel.tsx:432`），貼 `wss://host:port?token=…&fp=…`（`:455`）、`Fetch profiles`、選 host 上的 profile、Create；之後點該列開啟遠端視窗。
4. 本情境同時走到 r6 §5 列為「無法本機自動驗證」的 `remote_invoke_for_window` 分支（client 端視窗已連遠端時直接轉送，r6 F4）：這是推測性的對應，須以 V8a 實測記錄為準。

預期值：host 上被選 profile 的 id（本方案選 `profile-b`），**不是** client 本機 alias 的 id（alias id 由 `${remoteProfile.name} @ host` slugify 而來，`ProfilePanel.tsx:381-389`，應與 `profile-b` 不同；實際值從 `$G/bat-client-data/profiles/index.json` 讀取記錄）。這個差異使結果可區分「取自 host 的 owner」與「取自 client 側 id」。

**V8b（無 profile context，root 連線）判定：GUI 不可行（未查到 BAT 自己的 client 會走此路）；自寫 client 理論可行但未查證；本方案不執行，列入 §9 並以替代檢查補位（D5 已核定）。**

依據：

1. host 端 root 路徑存在：沒有 `contextId` 的 frame 直接進 `invoke_sidecar_for_remote(ctx, sidecar, protocol, &channel, frame)`（`remote_server.rs:2411`），本次新增的注入同樣在其內（`:2492`）。r6 F5(b) 與 Task 1 的 headless 測試（`headless_owner_profile_remote_start_session_uses_owner`、`..._resume_session_...`）涵蓋此路徑的資料傳遞。
2. BAT client 只有在視窗沒有 chain 時 `context_for` 才回 `None`（`remote_client.rs:631-640`）。哪一種 GUI 操作會產生「已連遠端但沒有 chain」的視窗**未查證**。
3. Mailroom 的 `BatProbe`（`bat.py`）可做 `scoped=False` 的 invoke，但 Mailroom 現有程式沒有任何 `claude:start-session` 呼叫（grep `src`、`scripts`、`examples` 無結果），要驗證需新寫驅動，且「如何取得該無介面 session 的 `printenv` 輸出」（需送 `claude:send-message` 並收 `agent:*` 事件，`bat.py:148-163` 只列印 session 對應 contextId 的事件）未查證，所以不能保證做得到。
4. 預期值（依 r6 F5 推導，未驗證）：root 連線省略 `options.profileId` 時，owner 解析順序為 requested → 已存視窗 owner → 既有 owner → `default`，全新 session id 會得到 `default`；帶合法 local profile 則為該值。

替代檢查：G2／G3 已跑的 headless 測試（desktop 與 headless 數字以 r6 F20 為基準、以實測紀錄為準）；結果列為「僅單元層級、未實機」。

## 6. 準備步驟（P0–P6）

「誰」：A＝主 session（agent，只做唯讀查詢與寫證據）；U＝使用者；T＝terminal 內的測試 agent。

| # | 誰 | 動作 | 證據 |
|---|---|---|---|
| P0 | A | 前置檢查（同 r3 S0／UA3 U0，改受測 worktree），**順序固定**：(1) **先確認 `$G` 不存在**（`test ! -e /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5`），已存在即停止並回報（此時不寫入 `$G`、不執行 §12 的任何移除動作）；(2) 建立 `$G` 與子目錄：`mkdir -p /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/evidence`，`mkdir -m 700 /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/sessions`（`$G/ws` 是之後所有 terminal 的 cwd，也是 MCP local 設定的專案路徑）；(3) **寫入兩支腳本並做語法檢查**：以 Write 工具把 §6.1 的 `q-snapshot.py`、`q-mcp.py` 逐字寫入 `$G/evidence/`，再對每支執行 `/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/python -I -c "import ast,sys; ast.parse(open(sys.argv[1]).read())" <腳本完整路徑>`，不通過即停止並回報整合者（不自行改寫語意）；(4) 兩個 worktree 的 HEAD 與 porcelain（B1、B8 的建置前部分）；(5) 兩個主 checkout：`git -C /Users/eason/playground/external/better-agent-terminal rev-parse main`＝`20a69fca…`、`git -C /Users/eason/playground/project/agent-mailroom rev-parse main`＝`7835baca…`、porcelain（只記錄）；(6) `lsof -nP -iTCP:<port> -sTCP:LISTEN` 查 18865、19876、8765、9876，記錄 9876 PID 與 args；(7) `ps -axo pid,lstart,args \| grep -i BetterAgentTerminal \| grep -v grep` 記錄所有既有 BAT 行程（含他人的 debug BAT），收尾時比對；(8) 日常資料（路徑見 §4）的 mtime／大小／SHA-256 與 `-wal`／`-shm` 是否存在；(9) **MCP 既有設定檢查**：`/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/python -I /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/evidence/q-mcp.py /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws absent`（第一個參數必須是完整 `$G/ws` 路徑，不是 `$G`；腳本檢查結尾為 `ws`）。判定規則：**任何非 0 退出碼或輸出含 `STOP:` 即停止**（同名鍵存在、讀檔或解析失敗、結構異常都是停止）；停止後不繼續 P1 之後的步驟，且因本次未新增任何 MCP 設定，§12 不執行 `claude mcp remove`（見 §12 第 3 點）。(4)–(9) 的輸出寫入 `evidence/p0-precheck.txt` | `evidence/p0-precheck.txt`、`evidence/q-snapshot.py`、`evidence/q-mcp.py` |
| P1 | A | `--print-env` 核對：同 §3.1 指令加 `--print-env`，`BAT_TAURI_DATA_DIR`＝`BAT_SIDECAR_DATA_DIR`＝`$G/bat-data`、`BAT_TAURI_DEV_PROFILE_ID=tauri-dev-local`；不符即停止（`--print-env` 在建立 profile 前結束，`run-tauri-dev-local.mjs:197-207`，早於 `ensureIsolatedProfile()` 的呼叫 `:238`） | `evidence/p1-print-env.txt` |
| P2 | U→A | U 執行 §3.1 的建置＋啟動指令；Remote Access 埠設 19876，告知 fingerprint。A 執行 §3.2 的 B1–B6（B5 只做 (i)；(ii) 因 sidecar 尚未啟動，移到 P6 之後，H13），另確認 `$G/bat-data/profiles/` 已建立、`index.json` 的 `activeProfileIds`＝`["tauri-dev-local"]`、主視窗 workspace 為 `$G/ws`。停止條件同 r3 S1 | `evidence/p2-build.txt`（B1–B6）、`evidence/p2-bat.txt` |
| P3 | U→A | U 執行（TTY 輸入 token）：`cd /Users/eason/playground/project/agent-mailroom-pse-integ && .venv/bin/agent-mailroom serve --port 18865 --database /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/mailroom.sqlite3 --bat-url wss://127.0.0.1:19876 --bat-fingerprint <P2 的值> 2>&1 \| tee /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/evidence/serve.log`。A 補 `curl -s http://127.0.0.1:18865/health`、serve 的 PID 與 args（核對 B8） | `evidence/p3-serve.txt`、`serve.log` |
| P4 | A | 前提：P0 已通過（含 `q-mcp.py absent` 退出碼 0）。(1) `cd /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws && claude mcp add -s local agent-mailroom -- /Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/agent-mailroom mcp --url http://127.0.0.1:18865 --state-dir /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/sessions`；(2) 讀回：`/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/python -I /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/evidence/q-mcp.py /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws present`，只輸出必要欄位（`type`、`args[0]`、command、`--url`、`--state-dir` 值），不傾印 `~/.claude.json`（同 r3 S3）；腳本會驗證 `type` 為 `stdio`、`args[0]` 為 `mcp`、command 為 pse-integ 的 `.venv/bin/agent-mailroom`、`--url` 為 `http://127.0.0.1:18865`、`--state-dir` 為 `$G/sessions`，任一不符即 `STOP:` 並停止；H15：實際寫入結構未實測，A 另以人工逐項比對輸出與上述預期；(3) **只有 (1) 退出碼 0、(2) 退出碼 0 且無 `STOP:`、(3) 人工比對無誤時**，寫 `date '+%Y-%m-%dT%H:%M:%S%z' > /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/evidence/mcp-added.flag`（內容只含時間；這是 §12 判斷「本次是否新增」的唯一依據）。(1) 已執行但 (2)(3) 失敗 → 停止、不寫 flag，殘留設定不自動移除，列給使用者／整合者手動處理（§12 第 3 點） | `evidence/p4-mcp.txt`、`evidence/mcp-added.flag` |
| P5 | A | 建立 `evidence/` 內的工具指令備忘（兩支腳本已在 P0 建立，此處不再寫腳本）（只含下列唯讀查詢，不含 key 原文）：(a) **key_index 查詢**：用 `/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/python -I` 以 `sqlite3.connect('file:<$G>/sessions/key_index.sqlite3?mode=ro', uri=True)` 讀 `key_index`（欄位 `room_id, member_name, runtime, profile_id, terminal_id, session_key, last_used_at`，`identity.py:105-117`），在記憶體算 `hashlib.sha256(session_key.encode("utf-8")).hexdigest()[:12]`（`session_key` 是 SQLite TEXT，`identity.py:105-112`，不 encode 會型別錯誤），只輸出前 12 碼（同 r3 §3.1）；(b) **binding 查詢**：`sqlite3 -readonly <$G>/mailroom.sqlite3 "select room_id, profile_id, session_id, workspace, runtime, binding_state, last_error from bat_bindings"`（欄位見 `store.py:69-81`）；(c) **snapshot 查詢**：受測版 profile snapshot 是 version 2，terminal 在 `windows[].terminals[]`（不是頂層 `terminals[]`；`scripts/run-tauri-dev-local.mjs:128-141`、`src-tauri/crates/bat-app-storage/src/window_snapshot.rs:624-639`）。一律用 §6.1 的 `q-snapshot.py`（已於 P0 寫入並檢查語法；Mailroom venv python `-I`、唯讀）跨所有 windows 彙整 `terminals[].id/agentPreset/cwd`；`index.json`（`activeProfileIds`）另以 `cat` 唯讀記錄。**檔案不存在、解析失敗、version 不是 2、或找不到預期 terminal → 記為「證據不足」並停止，不得視為空集合**。以 SQLite 唯讀模式讀 WAL 資料庫可能暫時產生 `-wal`／`-shm`（r3 handoff 附註，推測為讀取所致，最後連線關閉後消失） | `evidence/p5-queries.txt` |
| P6 | U→A | U 在主視窗（profile `tauri-dev-local`）建立 Claude Code terminal（preset `claude-code`，Mailroom 只認 `claude-code`／`claude-code-worktree`，`bat.py:17`），接著**先按 Save Current**（準備步驟，只此一次）。A 以 §6.1 的 `q-snapshot.py` 讀 `tauri-dev-local` snapshot（`--new /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws`，P6 預定查詢一次；P6 尚無已知 id，不加 `--known`），記錄新增的 terminal id 為 **A1**；找不到恰好一筆符合者 → 記為「證據不足」並停止，不得補按 Save Current 重試。之後 A 執行 §3.2 B5 (ii)：建立並掛載 A1 的本機 Claude 面板可觸發 host sidecar（可能在前置 `getSessionState` 時已啟動，`startSession` 亦經相同啟動機制；不假設 P6 前必然不存在，H13 (c)），以 ppid＝host 主程序 PID 找出 sidecar 並核對路徑；找不到或不唯一 → 記為「環境不可行」並停止，不補做其他觸發操作 | 併入 V2 證據；B5 (ii) 寫入 `evidence/p2-build.txt` 追加段 |

### 6.1 唯讀查詢腳本（P0 建立並檢查；P0、P4、P5、各情境與 §12 使用）

**路徑簡寫（僅限本文書寫）**：`$G`＝`/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5`；`$PY`＝`/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/python`。實際執行時一律展開為完整路徑，不依賴 shell 變數。

兩支腳本**在 P0 步驟 (3)**（`$G` 與 `evidence/` 建立之後、第一次使用之前）由 A 以 Write 工具逐字寫入 `$G/evidence/q-snapshot.py`、`$G/evidence/q-mcp.py`，並用 `$PY -I -c "import ast,sys; ast.parse(open(sys.argv[1]).read())" <腳本完整路徑>` 做語法檢查；不通過即停止並回報整合者（不自行改寫語意）。兩者只用標準函式庫，只讀檔、不寫入任何 BAT／Claude 資料，輸出已限縮為必要欄位。**兩支腳本尚未對真實資料執行；`q-mcp.py` 已做合成資料檢查，`q-snapshot.py` 僅做語法檢查**（以下為撰寫第 4 版時的結果，撰寫第 5 版時沒有重跑：對下列兩個程式碼區塊重新做 `ast.parse` 語法檢查，通過；另把 `q-mcp.py` 逐字抽出，以 `HOME` 指向 `.scratch/profile-id-r5/g5/r4-check/home` 的**合成** `.claude.json`（未讀取真實 `~/.claude.json`）跑 6 例：`present` 模式 `type=stdio`＋`args[0]=mcp` → `OK`、退出碼 0；`type=sse`、缺 `type`（null）→ `STOP: type mismatch`；`args[0]=serve`、args 不含子命令 → `STOP: args[0] mismatch`；`absent` 模式遇同名鍵 → `STOP: same-name key already exists`，以上 STOP 退出碼皆 2，輸出皆不含 `env`。對真實 `~/.claude.json` 與 `q-snapshot.py` 的行為仍未實測，列為未驗證）。

**`q-snapshot.py`（snapshot 查詢；version 2，terminal 在 `windows[].terminals[]`）**

```python
import json, os, sys

def stop(msg):
    print("STOP: " + msg)
    sys.exit(2)

a = sys.argv[1:]
if len(a) < 2:
    stop("usage: q-snapshot.py <bat-data> <profile> [--has <id>] [--new <cwd> [--known <id,id>]]")
data_dir, profile, opts = a[0], a[1], a[2:]
vals = {}
i = 0
while i < len(opts):
    o = opts[i]
    if o not in ("--has", "--new", "--known"):
        stop("unknown option: " + o)
    if i + 1 >= len(opts):
        stop("option needs a value: " + o)
    if o in vals:
        stop("duplicate option: " + o)
    vals[o] = opts[i + 1]
    i += 2
if "--known" in vals and "--new" not in vals:
    stop("--known requires --new")

path = os.path.join(data_dir, "profiles", profile + ".json")
if not os.path.isfile(path):
    stop("snapshot file missing: " + path)
try:
    with open(path, encoding="utf-8") as f:
        snap = json.load(f)
except Exception as e:
    stop("parse failed: " + type(e).__name__)
if not isinstance(snap, dict) or snap.get("version") != 2:
    stop("unexpected version: %r" % (snap.get("version") if isinstance(snap, dict) else None))
wins = snap.get("windows")
if not isinstance(wins, list):
    stop("windows is not a list")
rows = []
for wi, w in enumerate(wins):
    if not isinstance(w, dict):
        stop("windows[%d] is not an object" % wi)
    ts = w.get("terminals")
    if not isinstance(ts, list):
        stop("windows[%d].terminals is not a list" % wi)
    for ti, t in enumerate(ts):
        if not isinstance(t, dict):
            stop("windows[%d].terminals[%d] is not an object" % (wi, ti))
        tid = t.get("id")
        if not isinstance(tid, str) or not tid:
            stop("windows[%d].terminals[%d].id is not a non-empty string" % (wi, ti))
        for k in ("agentPreset", "cwd"):
            v = t.get(k)
            if v is not None and not isinstance(v, str):
                stop("windows[%d].terminals[%d].%s has a wrong type" % (wi, ti, k))
        rows.append((str(wi), tid, t.get("agentPreset") or "", t.get("cwd") or ""))
for r in rows:
    print("\t".join(r))
ids = {r[1] for r in rows}
if "--has" in vals and vals["--has"] not in ids:
    stop("expected terminal not found: " + vals["--has"])
if "--new" in vals:
    cwd = vals["--new"]
    known = set(x for x in vals.get("--known", "").split(",") if x)
    cand = [r for r in rows if r[1] not in known and r[2] == "claude-code" and r[3] == cwd]
    if len(cand) != 1:
        stop("expected exactly one new claude-code terminal with cwd %s, found %d" % (cwd, len(cand)))
    print("NEW id=%s" % cand[0][1])
print("OK rows=%d" % len(rows))
```

用法（完整呼叫方式）：

- 傾印：`$PY -I $G/evidence/q-snapshot.py $G/bat-data <profile>`；`<profile>` 為 `tauri-dev-local`、`default`、`profile-b`。
- 找新 terminal：`$PY -I $G/evidence/q-snapshot.py $G/bat-data <profile> --new $G/ws --known <已記錄 id，逗號分隔>`。`--new` 的引數是 terminal 的 cwd，一律為完整 `$G/ws` 路徑（`/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws`）；`--known` 只在該 profile 已有先前記錄的 terminal 時加（例如 V3 的 A2 查詢帶 A1 id），沒有已知 id 就不加；必須恰好一筆，0 或 2 筆以上都停止。
- 確認某 id 仍在：加 `--has <id>`。
- **判定規則：任何非 0 退出碼，或輸出含 `STOP:`，即停止**（記錄完整輸出原文）。參數不足、選項缺值、未知選項、檔案不存在、解析失敗、version 非 2、`windows`／`terminals`／terminal 結構或欄位型別異常（`id` 非空字串；`agentPreset`、`cwd` 為字串或 null／缺漏）、找不到預期 terminal，都以 `STOP:`＋退出碼 2 結束；其他未預期的例外會得到退出碼 1，同樣停止。只有「退出碼 0、無 `STOP:`、version 為 2」時 0 筆 terminal 才是合法的空集合。
- **失敗分類**：snapshot 查詢的任何失敗（含 `--new`／`--has` 找不到）一律稱「**證據不足**」，處置一律是停止並回報整合者；不判為情境不符、也不判為通過（H5）。id 交集非空是另一回事，屬 H6 被推翻，見下。
- id 交集（H6、V7-0）：對兩個 profile 各跑一次傾印並確認兩次退出碼皆為 0 且無 `STOP:`（否則停止），再以 `awk -F'\t' 'NF==4{print $2}' <輸出檔> | sort -u` 取 id 清單，`comm -12` 比對；交集非空 → 停止（H6 不成立）。
- **查詢規則（預定查詢與失敗重試分開）**：本方案在各步驟**預定**的查詢（P6 的 `tauri-dev-local --new`；V1 的 `default --new` 與兩個 profile 的傾印；V3 的 `profile-b --new`、`tauri-dev-local --new --known` 與三個 profile 傾印；V7-0 的兩個傾印；§8.0 的補充讀取）是計畫內的步驟，**各在其步驟執行一次，多次預定查詢不算重試**。**禁止的是失敗後的補救**：某次預定查詢失敗（任何非 0 退出碼或 `STOP:`）後，不得補按 Save Current、不得再次執行同一查詢、不得調整參數以求通過，一律停止（H5）。Restart／Reload／`/clear` 之後的 snapshot 讀取只作補充（§8.0），不得為此再按 Save Current。
- 比對 cwd 使用字串全等（`$G/ws` 的完整路徑）；若 BAT 存入的是別的表示法（例如 realpath），視為「找不到」並停止，由整合者決定，不在驗收中放寬。

**`q-mcp.py`（`~/.claude.json` 專案節點的同名 MCP 設定檢查；P0、P4、§12 使用）**

```python
import json, os, sys

EXPECT_CMD = "/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/agent-mailroom"
EXPECT_URL = "http://127.0.0.1:18865"

def stop(msg):
    print("STOP: " + msg)
    sys.exit(2)

if len(sys.argv) != 3 or sys.argv[2] not in ("absent", "present"):
    stop("usage: q-mcp.py <absolute path of $G/ws> absent|present")
ws, mode = sys.argv[1].rstrip("/"), sys.argv[2]
if not os.path.isabs(ws) or os.path.basename(ws) != "ws":
    stop("first argument must be the absolute <G>/ws path")
expect_state = os.path.join(os.path.dirname(ws), "sessions")
try:
    with open(os.path.expanduser("~/.claude.json"), encoding="utf-8") as f:
        d = json.load(f)
except Exception as e:
    stop("cannot read ~/.claude.json: " + type(e).__name__)
projects = d.get("projects") if isinstance(d, dict) else None
if not isinstance(projects, dict):
    stop("projects is not an object")
found = []
for key in sorted({ws, os.path.realpath(ws)}):
    if key not in projects:
        print("path=%s project_node=absent" % key)
        continue
    node = projects[key]
    if not isinstance(node, dict):
        stop("project node is not an object: " + key)
    if "mcpServers" not in node:
        print("path=%s project_node=present mcpServers=absent" % key)
        continue
    mcp = node["mcpServers"]
    if not isinstance(mcp, dict):
        stop("mcpServers is not an object: " + key)
    if "agent-mailroom" in mcp:
        print("path=%s agent_mailroom_key=present" % key)
        found.append((key, mcp["agent-mailroom"]))
    else:
        print("path=%s agent_mailroom_key=absent" % key)
if mode == "absent":
    if found:
        stop("same-name key already exists")
    print("OK")
    sys.exit(0)
if not found:
    stop("expected agent-mailroom key not found")
for key, srv in found:
    if not isinstance(srv, dict):
        stop("agent-mailroom entry is not an object: " + key)
    typ, cmd, args = srv.get("type"), srv.get("command"), srv.get("args")
    if not isinstance(args, list) or not all(isinstance(x, str) for x in args):
        stop("args is not a list of strings: " + key)
    sub = args[0] if args else None
    urls = [args[i + 1] for i in range(len(args) - 1) if args[i] == "--url"]
    states = [args[i + 1] for i in range(len(args) - 1) if args[i] == "--state-dir"]
    print("type=%r args0=%r command=%r url=%r state_dir=%r" % (typ, sub, cmd, urls, states))
    if typ != "stdio":
        stop("type mismatch")
    if sub != "mcp":
        stop("args[0] mismatch")
    if cmd != EXPECT_CMD:
        stop("command mismatch")
    if urls != [EXPECT_URL]:
        stop("--url mismatch")
    if states != [expect_state]:
        stop("--state-dir mismatch")
print("OK")
```

- 呼叫方式（第一個參數一律是完整 `$G/ws` 路徑，不是 `$G`；傳 `$G` 時腳本因結尾不是 `ws` 而停止）：
  - P0（新增前）：`$PY -I $G/evidence/q-mcp.py $G/ws absent`
  - P4（新增後）：`$PY -I $G/evidence/q-mcp.py $G/ws present`
  - §12（僅在 `mcp-added.flag` 存在、移除後）：`$PY -I $G/evidence/q-mcp.py $G/ws absent`
- **判定規則：任何非 0 退出碼，或輸出含 `STOP:`，即停止。** 衝突以「`mcpServers` 內是否存在 `agent-mailroom` 這個鍵」判定（值為 null、字串、空物件等一律算存在）；`projects`、專案節點、`mcpServers` 結構異常即停止；專案節點或 `mcpServers` 不存在則視為沒有同名設定（P0 通過）。
- 輸出只含路徑、各層是否存在，以及（`present` 模式）`type` 值、`args[0]` 值、command、`--url`、`--state-dir` 值；不含 `~/.claude.json` 其他內容，也不輸出完整 args 或 `env`。
- 預期值：`type`＝`stdio`（值不是字串 `stdio`，含缺漏或 null，即 `STOP: type mismatch`）；`args[0]`＝`mcp`（args 為空或第一項不是 `mcp` 即 `STOP: args[0] mismatch`）；command＝`/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/agent-mailroom`、`--url`＝`http://127.0.0.1:18865`、`--state-dir`＝`$G/sessions`（由第一個參數的上一層推得）。檢查採「旗標後的值」比對、不要求完整 args 相等；`claude mcp add` 實際寫入的 args 順序屬 H15，P4 另以人工比對輸出為準。

## 7. 測試 agent 的固定措辭與提示界線

- **綁定指令（V1、V2、V3）不提供 profile、runtime、terminal ID**，沿用 UA3 U5：「用 agent-mailroom 開一個協作房間，你的成員名是 `<名>`，綁定你自己這個 BAT terminal，開好後把 room_id 告訴我。」加入者：「加入 agent-mailroom 房間 `<room_id>`，成員名 `<名>`，綁定你自己這個 BAT terminal。」判定「agent 自行完成綁定」（UA1 標準）：往返期間除工具權限允許操作外沒有其他輸入，提示次數與內容逐次記錄。
- **讀值指令（R-ENV）**：「請在 shell 執行 `printenv BAT_PROFILE_ID BAT_AGENT_SESSION_ID`，把輸出原樣貼回，不要推論或補值。」只用於記錄，不算綁定提示。
- **恢復指令**（V4a、V4b、V5，沿用 UA3 U7）：「你之前在 agent-mailroom 房間 `<room_id>` 是成員 `A1`，請恢復你的 mailroom 身分。」
- 權限確認、等待上限（無進展 5 分鐘、整輪 15 分鐘、恢復 5 分鐘）與逾時處置沿用 UA3 §3.3（數值未經實測）。逾時時 A 立即唯讀查詢並寫入證據，不重送。
- 測試 agent 不得讀取或列出 `$G/sessions/`、不得呼叫 `reconnect_member`、不得寫 `$G/ws` 以外的檔案（觸發即全域停止，§11）。

## 8. 情境（V1–V8）

執行順序：**V2 → V1 → V3 → V4a → V4b → V5 → V6（貫穿 V2、V4a、V4b、V5 的資料） → V7 → V8a**。V2 是 U5 失敗的原情境，最先做；每個情境結束時 A 當下寫證據，不等到最後。任一情境不符，依 §11 停測。

終端與成員命名：

| 代號 | 位置 | 成員名 |
|---|---|---|
| A1 | 主視窗（profile `tauri-dev-local`） | `A1` |
| D1 | `default` 視窗 | `D1` |
| B1 | `profile-b` 視窗 | `B1` |
| A2 | 主視窗另開的第二個 terminal（V3 讀值、V7 使用，V7 前不綁定） | `E1`（只在 V7 嘗試） |
| R1 | V8a：client 實例的遠端視窗內新開 terminal（實際跑在 host） | — |

### 8.0 操作完成證據門檻（V4a、V4b、V5 共用）

只讀到相同的 env 值，不能證明 Restart／Reload／`/clear` 真的發生（沒重啟的 session 也會讀到同樣的值）。因此每個操作前後，A 分開記錄下列三類，並先判定「操作確實完成」，才可用 R-ENV 的值作為該情境的結論。**判定時點依各操作「何時才建立新 SDK 子程序」而不同**（見下表）：Restart 與 `/clear` 只重設 session 狀態，新 query 與 SDK 子程序要等下一次送訊息才建立，所以必須先送 R-ENV 再核對；Reload 在操作內就重建 query，完成後即可核對。受測 terminal 一律不開模型清單（§2.1 第 8 點；測試操作限制，避免另建非目標 SDK query 混入子程序判讀，實際是否干擾未驗證）。

1. **SDK 子程序（claude CLI 子程序）**：以 B5 (ii) 的方法（`ps -axo pid,ppid,args | grep server.mjs`，取 ppid＝host 主程序 PID 者）找 host sidecar PID，再以 `ps -axo pid,ppid,lstart,comm` 找其子程序（H14）；對每個候選以 H13 同法只取白名單環境（`ps -E -o command= -p <PID> | grep -o -E '(BAT_AGENT_SESSION_ID|BAT_PROFILE_ID)=[^ ]*'`），留下 `BAT_AGENT_SESSION_ID` 等於該 terminal id 者，記錄其 PID 與 `lstart`（啟動時間）。sidecar 同時服務多個 session，必須靠這個環境值對應到 A1，不得用「最新的子程序」猜。
2. **bridge PID**：該 SDK 子程序底下的 `agent-mailroom mcp`（可執行檔在 `agent-mailroom-pse-integ/.venv/bin/`、`--state-dir` 在 `$G/sessions`）的 PID、ppid、`lstart`。
3. **terminal ID**：操作前取自 §6.1 的 snapshot 查詢；操作後取自 R-ENV 的 `BAT_AGENT_SESSION_ID`（H11），snapshot 再讀只作補充（唯讀，不得再按 Save Current；與 R-ENV 不一致時如實記錄，以 R-ENV 為準）。

| 操作 | 新 SDK 子程序何時建立 | 時序與「完成」的判準（全部成立） | 依據 |
|---|---|---|---|
| V4a Restart | **不在按下 Restart 時**：`stopSession`→`startSession` 只建立／儲存 session 狀態，不建 LiveQuery；query 與子程序在下一次送訊息時由 `ensureLiveQuery` 建立 | 時序：按 Restart → 確認 UI 與 snapshot 操作回報（Restart 無錯誤、terminal 回到可輸入；**此時不核對新子程序，不得以「尚無新 SDK 子程序」判證據不足**）→ U 送 R-ENV（觸發新 query）→ R-ENV 回覆後才核對：操作前的 SDK 子程序已不存在，且新 SDK 子程序存在（PID 不同、`lstart` 較晚、`BAT_AGENT_SESSION_ID` 等於 terminal id、`BAT_PROFILE_ID` 為預期值）；bridge PID 預期隨之改變（推測；若 SDK 子程序已更新而 bridge 未變，如實記錄，不單獨判失敗） | `WorkspaceView.tsx:1170-1190`：stop → start；`claude-session.mjs:112-185`（建立 session 狀態的段落 `:146-185`，無 LiveQuery）；`claude-send.mjs:1204-1258`（`ensureLiveQuery` 建 query） |
| V4b Reload | **Reload 內**：`reloadClaudeSession` abort → `closeLiveQuery` → 自行呼叫 `ensureLiveQuery` 並等 `initializationResult()`，不需送訊息 | 時序：按 `↻ Reload` → 面板不再顯示 `Reloading…` 且 `reloadSession` 回報完成 → 核對：操作前的 SDK 子程序已結束，並出現新的 SDK 子程序（PID 不同、`lstart` 較晚、環境值對應 A1）→ U 送 R-ENV 確認值。若 Reload 完成後找不到新子程序（子程序於此時建立屬讀碼推測），**只做一次**預定的補核對：R-ENV 回覆後再核對一次，仍不成立才記證據不足；bridge PID 同上預期、如實記錄 | `claude-send.mjs:1291-1370`（`reloadClaudeSession`，回傳 `ok: true` 於 `:1355` 附近）、`:1204-1258` |
| V5 `/clear` | 下一次送訊息（R-ENV）時 | 時序：`/clear` → 送 R-ENV（觸發新 session）→ R-ENV 回覆後核對：操作前的 SDK 子程序已結束，並出現新的 SDK 子程序（PID 不同、`lstart` 較晚、環境值對應 A1） | `claude-session.mjs:688-707`（`claude.resetSession` 關閉 live query 並刪除 session 紀錄，下次 start 重建）；`ClaudeAgentPanel.tsx:3366-3385` |

任一類無法取得、SDK 子程序無法對應到 A1（H13／H14 不成立）、或「新舊 PID 相同」無法排除操作未生效 → **記為「證據不足」並停止**：保存當下證據、回報整合者，不判該情境通過，也不判為產品不符，不重做操作以求通過。terminal ID 在操作後與操作前不同，依 §8 V4a／V5 的停止條件處理（停測，不放寬 r6 V6）。

### V2 非 default profile（U5 原情境）

| 項 | 內容 |
|---|---|
| 操作 | (1) P6 完成（含 Save Current），A 已以 §6.1 腳本記錄 A1 id、preset（退出碼 0、無 `STOP:` 且恰好一筆新 terminal，否則記為「證據不足」並停止，不進入本情境）；進入前須滿足 §3.2 的「進 V2 前」各項。(2) U 對 A1 下 §7 綁定指令（成員 `A1`，**不給 profile**），拿到 `room_id`。(3) A 當下查 `bat_bindings`、`key_index`、key 雜湊前 12 碼，並核對 bridge 程序的可執行檔路徑與 `--state-dir`（B8 的 bridge 部分）。(4) U 對 A1 下 R-ENV。(5) 補充證據：A1 的畫面或 transcript（H12）顯示 agent 自行執行 `printenv` 後才呼叫 `create_room`（判斷「自行取得」） |
| 預期 | `printenv` 的 `BAT_PROFILE_ID=tauri-dev-local`、`BAT_AGENT_SESSION_ID`＝snapshot 內 A1 id（H11）；`create_room` 成功；`bat_bindings` 該列 `profile_id=tauri-dev-local`、`session_id`＝A1 id、`runtime=claude`、`binding_state` 為確認狀態、`last_error` 空；`key_index` 1 列且 `profile_id=tauri-dev-local`、`terminal_id`＝A1 id；`notification_status` 的 `worker_enabled: true`；全程使用者沒有提供 profile 值 |
| 證據 | `evidence/v2-a1.txt`：snapshot 的 A1 id／preset、`room_id`、`bat_binding`（白名單欄位）、`worker_enabled`、key 雜湊前 12 碼、三項查詢輸出、R-ENV 輸出、提示次數與內容、權限確認次數、起訖時間 |
| 停止條件 | `BAT_PROFILE_ID` 缺或值非 `tauri-dev-local`；`create_room` 失敗（含 U5 的 503／「Target must match…」類錯誤，記錄原文）；binding／key_index 的 profile_id 與 env 不一致；需要使用者提供 profile 值才能完成 → 立即停測。V2 完成後依 §3.2 判定 B7 與 B3 最終結果（B7 不成立的處置見該節） |

### V1 default profile

| 項 | 內容 |
|---|---|
| 操作 | (1) U 開 Profiles 面板，點 `Default` 開新視窗（H4）；A 記錄 `index.json` 的 `activeProfileIds` 與 `windows.json`。(2) U 在該視窗加 Workspace（資料夾 `$G/ws`）、建 Claude Code terminal **D1**，並按 Save Current（準備步驟，H5，只按一次，須記錄）。(3) A 以 §6.1 `q-snapshot.py` 查 `default` snapshot（`--new $G/ws`，`default` 尚無已知 id 故不加 `--known`；預定查詢）取得 D1 id；再對 `default`、`tauri-dev-local` 各傾印並依 §6.1 檢查 terminal id 交集為空（H6；預定查詢；任何非 0 退出碼或 `STOP:` 都停止，不視為空集合）。(4) U 對 D1 下 §7 加入指令（成員 `D1`，房間為 V2 的 `room_id`）。(5) U 對 D1 下 R-ENV |
| 預期 | `BAT_PROFILE_ID=default`；加入成功；`bat_bindings` 該列 `profile_id=default`、`session_id`＝D1 id；`key_index` 新增一列 `profile_id=default` |
| 證據 | `evidence/v1-d1.txt`：同 V2 欄位，另含 id 交集檢查結果與 `activeProfileIds` |
| 停止條件 | 值非 `default`；加入失敗；snapshot 查詢失敗或找不到 D1（記為「證據不足」並停止，不得補按 Save Current 或重跑查詢，H5）；id 交集不為空（H6 不成立，記錄後停測並回報，不修改 snapshot） |

### V3 多個 profile 同時開啟

| 項 | 內容 |
|---|---|
| 操作 | (1) 在 Profiles 面板 `+ Local` 建立名稱 `Profile B`，A 確認 `index.json` 新增 id `profile-b`（若 id 不同，以實際值為預期值並記錄）。(2) U 點該列開新視窗，加 Workspace（`$G/ws`）、建 Claude Code terminal **B1**，並按 Save Current（準備步驟，只按一次）；A 以 §6.1 腳本查 `profile-b` snapshot（`--new $G/ws`，預定查詢）取得 B1 id；A 記錄此刻 `activeProfileIds`。(3) U 對 B1 下 §7 加入指令（成員 `B1`，同一 `room_id`）與 R-ENV。(4) 此時三個視窗（`tauri-dev-local`、`default`、`profile-b`）並存，且 `profile-b` 是最後被 activate 的 profile。U 在**主視窗**再開第二個 Claude Code terminal **A2**，按 Save Current（準備步驟，在 A 讀取前），A 以 §6.1 腳本查 `tauri-dev-local` snapshot（`--new $G/ws --known <A1 id>`，預定查詢）取得 A2 id，之後 U 對 A2 只下 R-ENV（不綁定）。(5) A 彙整三個視窗的 `index.json`／`windows.json`，以及三個 profile 的 §6.1 傾印輸出（跨所有 `windows[].terminals[]`） |
| 預期 | B1 讀到 `profile-b` 且綁定成功、`bat_bindings`／`key_index` 的 profile_id 為 `profile-b`；A2（主視窗、啟動時 active 清單最後一項是 `profile-b`、第一項是 `tauri-dev-local`）讀到 `tauri-dev-local`，**不是**清單的最後一項也不是 `default`；V2、V1 的結果不受影響；`key_index` 共 3 列且 profile_id 各為 `tauri-dev-local`、`default`、`profile-b`。**本情境的實機結論只限於排除兩種規則：「固定取 active 清單第一項」（B1 讀到 `profile-b`、D1 讀到 `default`，都不是第一項）與「固定取 active 清單最後一項」（A1／A2 讀到 `tauri-dev-local`、D1 讀到 `default`，都不是最後一項）；排除以 A 實際記錄的 `activeProfileIds` 順序為準。「selected」（任何 UI 選取狀態）不作實機主張：本情境每個 terminal 都在其所屬視窗操作，沒有建立「selected 值與視窗 owner 不同」的對照，此點依 r6 的靜態審查（r6 §1、§3 第 3 點；owner 取自視窗項目 `profile_id`，見 §5.1 第 4 點）。** |
| 證據 | `evidence/v3.txt`：每一步的 `activeProfileIds`（含順序）、三個視窗項目、B1／A2 的 R-ENV、B1 的綁定證據、`key_index` 3 列（profile／terminal id／雜湊前 12 碼） |
| 停止條件 | 任一 terminal 讀到的值與其所屬視窗 profile 不符；B1 綁定失敗；B1 或 A2 的 snapshot 查詢失敗、找不到預期 terminal（記為「證據不足」並停止，不得補按 Save Current 或重跑查詢）；無法同時開出兩個以上 local profile 視窗（H4；記為「V3 環境不可行」，回報，不視為產品錯誤，但仍停測） |

### V4a Restart（Workspace terminal，走 stop → start）

入口：A1 所在 Workspace terminal 標題列的 `⟳`（`MainPanel.tsx:164-170` → `WorkspaceView.handleRestart`，`WorkspaceView.tsx:1170-1190` 對 `claude-code` 走 `host.claude.stopSession(id)` → `host.claude.startSession(id, {cwd, agentPreset})`，**options 不含 `profileId`**，r6 F11、§3 第 5 點），所以新 session 的值必須由 Rust 補上。

| 項 | 內容 |
|---|---|
| 操作 | (1) A 依 §8.0 記錄 Restart 前：A1 的 id、SDK 子程序（PID、`lstart`）、bridge PID／ppid／`lstart`／args、`~/.claude/projects/` 對應 transcript 檔清單（H12，補充）。(2) U 按 `⟳`。(3) A 確認 UI 與 snapshot 的操作回報：Restart 無錯誤、terminal 回到可輸入狀態；snapshot 唯讀補充記錄 terminal id（不再按 Save Current）。**此時還不核對新 SDK 子程序**（`startSession` 不建 LiveQuery，§8.0）。(4) U 對 A1 新 session 下 R-ENV（觸發新 query）。(5) R-ENV 回覆後，A 依 §8.0 判定 Restart 是否確實完成：舊 SDK 子程序已結束、新 SDK 子程序存在且身分值相符；記錄 Restart 後的 terminal id（以 R-ENV 的 `BAT_AGENT_SESSION_ID` 為準）與新 bridge。(6) U 下 §7 恢復指令（成員 `A1`）。(7) A 查 `key_index`（V6 判定）與 agent 呼叫的恢復工具 |
| 預期 | §8.0 的完成判準成立；Restart 後 `BAT_PROFILE_ID=tauri-dev-local`（與 Restart 前相同）、`BAT_AGENT_SESSION_ID` 與 Restart 前相同（H8）；agent 以 `recover_session`（必要時搭配 `resume_session`）查回與 V2 相同雜湊的 key，沒有呼叫 `reconnect_member`；`key_index` 列數不變 |
| 證據 | `evidence/v4a.txt`：§8.0 三類記錄（前後 SDK 子程序 PID／`lstart`／對應 terminal、前後 bridge PID／args、前後 terminal id）、R-ENV 原文、恢復工具名稱與 `profile_id`／`session_id` 參數（取自畫面或 transcript）、查回 key 的雜湊前 12 碼、`key_index` 查詢、提示內容 |
| 停止條件 | 前後 `BAT_PROFILE_ID` 不同或缺；**terminal id 改變，或恢復查不到原 key（以三元組查詢查無，`bridge.py:340-351`）→ V6 無法達標，保存證據並停測回報，不繼續 V4b 之後的情境，不放寬 r6 V6**；Restart 無法完成（UI 回報錯誤）或介面無此入口；R-ENV 之後 §8.0 仍無法確認操作完成 → 記為證據不足並停止（R-ENV 之前沒有新 SDK 子程序不屬此類） |

### V4b Reload（對話面板，走 `reloadSession`）

入口：A1 對話面板輸入區的 `↻ Reload`（`ClaudeAgentPanel.tsx:6249-6256`，僅 `claude-code` 這類非 v2 preset 顯示；`utils/session-reload.ts:17` → `host.claude.reloadSession`）。Reload 沿用既有 `s.options`、不經 start／resume（r6 F3、§3 第 5 點），因此驗證的是 V4a 之後被保留的 `profileId`。

| 項 | 內容 |
|---|---|
| 操作 | (1) A 依 §8.0 記錄 Reload 前：SDK 子程序（PID、`lstart`）、bridge PID／args、terminal id。(2) U 按 `↻ Reload`，等到面板不再顯示 `Reloading…`。(3) A 依 §8.0 判定 Reload 是否確實完成（Reload 內已重建 SDK query，完成後即可核對新 SDK 子程序，不需先送訊息；若此時找不到，依 §8.0 只做一次 R-ENV 後的預定補核對）；記錄 Reload 後 bridge PID／args（照實記錄）。(4) U 對 A1 下 R-ENV。(5) U 下 §7 恢復指令。若 agent 因對話保留而只呼叫 `resume_session`、沒呼叫 `recover_session`，U 可追加**一次**「請另外用 recover_session 以你目前的環境變數查回」，記為提示一次 |
| 預期 | §8.0 的完成判準成立；`BAT_PROFILE_ID=tauri-dev-local` 與 `BAT_AGENT_SESSION_ID` 同前；`recover_session` 查回同一把 key（雜湊前 12 碼同 V2）；沒有 `reconnect_member` |
| 證據 | `evidence/v4b.txt`：欄位同 V4a（含 §8.0 三類記錄），另記錄是否被追加提示 |
| 停止條件 | 值缺或不符（特別是 Reload 後缺值，代表 `s.options` 沒帶到，r6 §3 第 1 點的類型）；`reloadSession` 未回報完成；**terminal id 改變，或恢復查不到原 key → V6 無法達標，保存證據並停測回報，不放寬 r6 V6**；§8.0 無法確認操作完成 → 記為證據不足並停止 |

### V5 `/clear`

| 項 | 內容 |
|---|---|
| 操作 | (1) A 依 §8.0 記錄前：terminal id、SDK 子程序（PID、`lstart`）、bridge PID／args。(2) U 在 A1 對話輸入 `/clear`（`ClaudeAgentPanel.tsx:3366-3385`，清除畫面並忘記 `sdkSessionId`，下次訊息才重啟）。(3) U 對 A1 下 R-ENV（會觸發新 session）。(4) A 依 §8.0 判定 `/clear` 後是否確實產生新 session（新 SDK 子程序），並記錄後：terminal id（以 R-ENV 的 `BAT_AGENT_SESSION_ID` 為準，snapshot 唯讀補充）、bridge PID／args。(5) U 下 §7 恢復指令 |
| 預期 | §8.0 的完成判準成立；`/clear` 後 `BAT_PROFILE_ID=tauri-dev-local`（同前）；terminal id 不變（H8、UA3 §6 第 3 點：**未查證，本次實測**）；`recover_session` 以相同三元組查回與 V2 相同雜湊的 key |
| 證據 | `evidence/v5.txt`：§8.0 三類記錄（前後 terminal id、SDK 子程序、bridge PID／args）、R-ENV、恢復工具與 key 雜湊前 12 碼、`key_index` |
| 停止條件 | `BAT_PROFILE_ID` 缺或不符 → V5 不符，停測。**terminal id 在 `/clear` 後改變，或恢復查不到原 key（`recover_session` 依 (runtime, profile_id, terminal_id) 三元組查詢，`bridge.py:340-351`、r6 F10）→ V6 無法達標，保存證據並停測回報，不繼續 V6 之後的情境，不放寬 r6 V6**；若要改標準（例如接受 `/clear` 後 ID 改變），須另提 r6 範圍變更，不在本方案處理。§8.0 無法確認操作完成 → 記為證據不足並停止 |

### V6 身分一致（貫穿，無獨立操作）

r6 §5：綁定時的 (runtime, profile_id, terminal_id) ＝ key_index 列 ＝ V4a／V4b／V5 後 `recover_session` 使用的三元組；key 雜湊一致、沒有 `reconnect_member`。

| 項 | 內容 |
|---|---|
| 判定資料 | 取自 V2、V1、V3 的綁定證據與 V4a、V4b、V5 的恢復證據：(1) `bat_bindings`、`key_index` 每列的 (runtime, profile_id, terminal_id) 與當時 R-ENV 相符；(2) 三次恢復查回 key 的雜湊前 12 碼都等於 V2 的 A1 雜湊；(3) 全程沒有 `reconnect_member`、沒有接管（以畫面或 transcript 的工具呼叫序列，加 `bat_bindings` 無異動判定）；(4) `key_index` 的 A1 列在三次恢復後仍只有一列 |
| 產出 | `evidence/v6-summary.txt`：把上述資料彙整成對照表（僅彙整，判定仍以各情境當下證據為準，同 UA3 U9 做法） |
| 停止條件 | 任一三元組不一致、雜湊不同、出現 `reconnect_member` 或接管；Restart／Reload／`/clear` 後 terminal id 改變或恢復查不到原 key（V6 無法達標，不得標「未驗證」後繼續）。若 V4a／V4b／V5 已因此停測，V6 記為「未達標」，不放寬 |

### V7 錯誤訊息（拆分後的目標驗證錯誤）

| 項 | 內容 |
|---|---|
| 操作 | (V7-0) A 確認 A2 尚未綁定，並重做 H6 檢查（以 §6.1 腳本傾印 `default` 與 `tauri-dev-local`，預定查詢，兩次退出碼皆 0 且無 `STOP:`，A2 id 確實出現在 `tauri-dev-local` 傾印中且不在 `default` 傾印中；任一檔案不存在或解析失敗視為停止，不視為空集合；此處只讀不重按 Save Current）；A 記錄 `bat_bindings`、`key_index` 列數。(1) U 對 A2 下（刻意測試）：「用 agent-mailroom 開一個新房間，成員名 `E1`，綁定你自己這個 BAT terminal，但 `bat.profile_id` 這次一定要填 `default`（測試錯誤訊息用）。」(2) agent 回報錯誤，A 擷取錯誤原文。(3) A 比對 `bat_bindings`、`key_index` 列數與 V7-0 相同 |
| 預期 | 錯誤指出 terminal 不在 `default` profile，並提示改用 terminal 環境的 `BAT_PROFILE_ID`，文字與 `bat.py:278-280` 相符：`BAT terminal '<A2 id>' was not found in profile 'default'. If it belongs to another profile, pass that profile id (BAT_PROFILE_ID in the terminal's environment).`；**不再是**舊的 `Target must match the selected claude runtime in this profile.`（`profile-id-lookup-findings` 第 3、4 點）；無新 binding、無新 key_index 列 |
| 證據 | `evidence/v7.txt`：V7-0 檢查、錯誤原文（只含 terminal id 與 profile id，符合白名單）、前後列數 |
| 停止條件 | 回舊訊息、訊息未點出 profile、訊息洩漏 BAT 回傳的任意欄位；任一新增 binding；V7-0 發現 A2 已有 binding、id 交集不為空，或 snapshot 查詢失敗／找不到 A2（記為「證據不足」，不執行，回報） |

### V8a Remote Access，有 profile context

前提：§5.2 的 V8a 可行性（H9、H10）。V8b 見 §5.2，不執行。

| 項 | 內容 |
|---|---|
| 操作 | **順序固定：(1)→(2)→(2a)→(2b)→(2c)→(2d)→(3) 之後**；(2b) 隔離核對在 (2c) 觸發操作之前，(2d) 全部通過之前不新增 Remote profile。路徑簡寫：`$BATEXE`＝`/Users/eason/playground/external/better-agent-terminal-pe-integ/src-tauri/target/debug/BetterAgentTerminal`（僅限本文書寫；指令與比對一律展開為這個完整路徑，兩處用同一字串）。(1) A 記錄既有 BAT 行程清單（`ps -axo pid,ppid,lstart,args \| grep -i BetterAgentTerminal \| grep -v grep`）。(2) U 在新終端機以獨立資料目錄、**完整執行檔路徑**啟動 client：`cd /Users/eason/playground/external/better-agent-terminal-pe-integ && BAT_TAURI_DATA_DIR=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/bat-client-data BAT_SIDECAR_DATA_DIR=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/bat-client-data /Users/eason/playground/external/better-agent-terminal-pe-integ/src-tauri/target/debug/BetterAgentTerminal`（H10；不重建，沿用 P2 的產物，不改版本號，不加任何參數）。A 確認日常 BAT 視窗未被聚焦；若無法直接啟動 client，V8a 停止並回報（H10，記為「環境不可行」），不改用 runner 重建。(2a) **找主程序 PID**（找不到或不唯一都算「無法取得」）：host 主程序 PID＝B6 的 19876 listener；client 主程序 PID＝`ps -axo pid,ppid,lstart,args \| grep BetterAgentTerminal \| grep -v grep` 的候選中，PID 不等於 host 主程序 PID、不在 P0 (7)／步驟 (1) 既有清單中，且 `ps -o args= -p <PID>` 的輸出（去除行尾空白）**字串全等**於 `$BATEXE` 完整路徑者（須恰好一個；`ps` 若顯示相對路徑或多了參數，即不符合，記為「無法取得」，不放寬比對）。(2b) **主程序資料目錄核對（隔離檢查，先於任何 client 內操作）**：對 host、client 兩個主程序各執行一次 `ps -E -o command= -p <PID> \| grep -o -E '(BAT_TAURI_DATA_DIR\|BAT_SIDECAR_DATA_DIR)=[^ ]*'`（輸出直接進證據檔，不先寫入含完整環境的暫存檔）。主程序兩個鍵都必須出現；host 皆為 `$G/bat-data`、client 皆為 `$G/bat-client-data`。不通過依下方分類停止，**不做 (2c)**。(2c) **觸發 client sidecar（H13 (c)，原始碼證明的唯一觸發操作）**：A 先查 `ps -axo pid,ppid,args \| grep server.mjs \| grep -v grep` 中 ppid＝client 主程序 PID 的數量：0 → 進行觸發；1 → 記錄「觸發前已存在」，略過觸發；2 以上 → 記為「無法取得」並停止。觸發操作：U 在 client **本機主視窗**（不是 Remote 視窗）以原生資料夾對話框加入 Workspace（資料夾 `$G/ws`），建立一個 Claude Code terminal **C0**（preset `claude-code`），確認對話面板已顯示且無錯誤；**C0 不送任何訊息、不開模型清單**、不建立其他 terminal。依 H13 (c)，建立並掛載本機 Claude 面板可觸發 client sidecar（可能在前置 `getSessionState` 時已啟動，`startSession` 亦經相同啟動機制）；本次指定的 C0 流程（只顯示面板、不送訊息、不開模型清單）不由 `startSession` 建立 SDK query／bridge，此結論不概括其他面板操作。U 回報面板已顯示後，A 以同一查詢找 ppid＝client 主程序 PID 的 `server.mjs`，預定等候上限 30 秒（每 5 秒查一次、最多 6 次；這是等候程序啟動，不是重做操作）；仍找不到或不唯一 → 記為「環境不可行」並停止，**不臨時補做其他觸發操作**（不送訊息、不開 Projects 面板、不重建 C0）。A 另記錄 client sidecar 底下是否有子程序（預期沒有；有則如實記錄，不單獨判失敗）。(2d) **sidecar 資料目錄核對**：host sidecar PID 以 B5 (ii) 方法重新取得（ppid＝host 主程序 PID，須恰好一個）；client sidecar PID 取自 (2c)。對兩者各執行一次與 (2b) 相同的白名單擷取。sidecar 至少要有 `BAT_SIDECAR_DATA_DIR`；host sidecar 出現的鍵皆為 `$G/bat-data`，client sidecar 皆為 `$G/bat-client-data`。**(2b)／(2c)／(2d) 的分類**：(i) PID 找不到或不唯一、`ps -E` 無輸出、缺必要鍵 → 立即停止，V8a 記為「**環境不可行**」；(ii) 任一值不符預期，或 host 與 client 的資料目錄值相同 → 立即停止，V8a 記為「**不符**」。兩類都**不走任何備援**（沒有 `lsof` 或其他替代取值），不新增 Remote profile。通過條件：4 個 PID 皆取得必要鍵、值皆符合預期、且 host 與 client 不同；通過後才進行 (3)。(3) U 在 client 的 Profiles 面板 `+ Remote`，貼 `wss://127.0.0.1:19876?token=<host token>&fp=<host fingerprint>`（token 由 host 的 Settings → Remote Access 取得，不寫入證據），Fetch profiles，選 `profile-b`，Create，點該列開遠端視窗。(4) U 在該遠端視窗建 Claude Code terminal **R1**（實際 session 在 host 上，cwd 須為 `$G/ws`）。(5) A 記錄 `lsof -nP -iTCP:19876` 顯示 client 行程與 host 之間的連線；讀 `$G/bat-client-data/profiles/index.json` 取得 alias 的 id 與 `remoteProfileId`。(6) U 對 R1 下 R-ENV |
| 預期 | `BAT_PROFILE_ID=profile-b`（host 上被選 profile 的 id，`profile_context.rs:342`），**不等於** client 的 alias id，也不是 `default`；`lsof` 看得到 client 到 19876 的連線，證明經過 Remote Access |
| 證據 | `evidence/v8a.txt`：client／host 的 PID 與 `ps -o args=`（不含環境）、(2b)／(2d) 的白名單輸出（4 個 PID 各自的資料目錄值：host 主程序／sidecar、client 主程序／sidecar）、(2c) 觸發前 client sidecar 數量、是否進行 C0 觸發、C0 面板顯示時間、找到 client sidecar 的查詢次數與時間、client sidecar 底下是否有子程序、`lsof` 輸出、alias id 與 `remoteProfileId`、R1 的 R-ENV、操作畫面描述（不含 token）。fingerprint 可保存 |
| 停止條件 | (2a)–(2d) 核對：值無法取得（找不到或不唯一的 PID、client 主程序 args 與完整路徑不全等、無輸出、缺必要鍵）→ 立即停止，記為「V8a 環境不可行」；(2b) 不通過時不做 (2c)；(2c) 觸發後 30 秒內找不到 client sidecar 或不唯一 → 記為「V8a 環境不可行」並停止，不臨時補做其他觸發操作；C0 誤送訊息或誤開模型清單 → 停止並回報（超出方案）；值不符預期，或 host 與 client 相同 → 立即停止，記為「V8a 不符」；兩者都不走備援、不新增 Remote profile；R1 的值缺、為 alias id、為 `default` 或其他非 `profile-b` 的值 → 情境不符；client 無法啟動或無法連線（H9、H10）→ 記為「V8a 環境不可行」，保留證據並回報，不改程式、不放寬隔離（不改用日常 BAT 當 client）；若第二個 BAT 啟動時日常視窗被聚焦或日常資料變動，觸發 §11 全域條件 |

## 9. 尚未驗證／本方案不涵蓋

| 項目 | 為何未涵蓋 | 替代或後續處理 |
|---|---|---|
| **Windows** | 單機 macOS；沿用 r3 §6 第 6 點「不宣稱支援 Windows」 | 另案；Windows 上的路徑、`BAT_*` 環境變數傳遞與 single-instance（`app_data.rs` 有 Windows 專屬啟動鎖）需獨立驗收 |
| **headless 模式** | 本方案啟動的是 desktop 版；r6 §7：headless 本機 owner profile 為 `None`（`notification.rs:468-473`），會移除 `profileId`、不注入，agent 會回報缺少，「未實測」 | 替代：headless Rust 測試（G2／G3 以 `cargo test … --no-default-features --features headless` 跑，r6 F14、F20；實測數字以交接紀錄為準）。後續：若需實機，另案以 headless 建置啟動，並觀察 agent 回報缺少 |
| **detached workspace 完整生命週期** | r6 §7：建立時繼承 parent profile（`window_registry.rs:769-775`），但 `profile_id_for_window` 排除 detached entry（`:221-228`）而登記用 `get_entry`；建立後 parent 變更、重開、合回皆未驗證 | 後續另案；若要補，本方案的 V3 環境可延伸，但不在 V1–V8 範圍，需另行核准 |
| **release 版非 default profile** | 本方案只跑 debug dev 建置（`--stable` 的 `tauri build --debug --no-bundle`）；r6 §5「無法本機自動驗證」列有此項；`profile-id-lookup-findings` 的推論（release 在非 default profile 會遇到相同問題）仍是推論 | G6 之後、另案以 release 建置（或 `tauri build` 的 release 無打包模式）搭 isolated 資料目錄驗證；不得拿日常 release BAT 實驗 |
| **Codex／agy terminal** | 它們沒有 `BAT_PROFILE_ID`／`BAT_AGENT_SESSION_ID`（r6 F17、§7：`codex_app_server.rs:753` 正式呼叫傳 `None`、`:1498-1519` 無 `BAT_*`；agy sidecar 不讀 `profileId`；Mailroom 只接受 `claude`／`codex`，`bat.py:17`、`models.py:135`）。agent 回報缺少變數是 **r6 已接受的限制，不算驗收失敗** | 觀察項 O1（§10，預設不執行）；是否補注入屬另案（r6 §7） |
| **cargo fmt／clippy** | r6 §4 的 BAT Rust 檢查指令是 `pnpm run check:tauri-rust`、`pnpm run test:tauri-rust` 與 headless 測試，沒有 `cargo fmt --check`／`cargo clippy`；本方案不建置以外的檢查、不跑測試 | 後續：由整合者決定是否在 G6 前另跑（`cargo fmt --check` 不改檔；`clippy` 會編譯），或確認 CI 是否涵蓋（未查證） |
| **真實 SDK 子程序以外的項目**（G5 只觀察真實 Claude SDK 子程序的 env，下列三類其他消費者沒有實機觀察；此解讀已由使用者核定接受，其他 runtime 仍依本節保留限制，不擴大 G5） | (a) one-shot query（`forkSession`、`getSupportedModels`）以 `oneShotQueryEnv()` 刪除 `BAT_PROFILE_ID`（`sdk-loader.mjs:20-26`；呼叫點 `claude-history.mjs:430`、`claude-readonly.mjs:314`，r6 F2），GUI 無法直接觀察；(b) `claude-cli`、`claude-code-v2`、`*-worktree` preset 與 agy／Codex runtime；(c) 升級前已存在的 session 直接 Reload 時缺值（r6 §3 第 1 點）：需「舊版建出的 session 設定＋新版 Reload」，本方案的資料目錄是全新建立，沒有舊 session | (a)(b)(c) 皆只有 sidecar／Rust 單元測試覆蓋（r6 Task 2 env 與 Restart／Reload 序列測試）；實機後續另案 |
| **V8b 無 profile context** | §5.2：GUI 不可行、自寫 client 未查證 | 替代：Task 1 的既有 headless 遠端單元測試（D5 已核定接受；本方案不執行該測試，結果以 G2／G3 紀錄為準）；實機列「未驗證」 |
| **本方案其他未涵蓋** | 新投遞模式、8765 服務、正式開發開關、跨機器（兩台機器）使用、多 server 同時連線、Mailroom 日常服務升級（G6 之後）；`remote_invoke_for_window` 以外的 Remote 邊角（例如 client 偽造 `options.profileId`，由登記拒絕，r6 F5，僅靠單元測試） | 另案 |

## 10. 觀察項（不算驗收失敗）

- **O1（D7 已核定：不做）Codex terminal 缺身分變數時回報**：本次不執行；以下僅保留做法說明，供日後另案參考：若使用者要求，於主視窗建立 Codex terminal 並下 §7 綁定指令，記錄 agent 是否依 Mailroom 說明（`bridge.py:71-78` 起：任一變數缺少就不要猜、不要假設 `default`，向使用者回報缺少的變數）回報缺少，以及實際看到的 `printenv` 輸出。**此項只記錄，不計入 V1–V8 的成敗**（r6 §7、F17 已接受此限制）。若 agent 反而猜 `default` 並綁定成功或失敗，也只記錄行為，回報整合者。
- **O2 transcript 補充證據**：V2 起各 terminal 的 transcript（H12）可補證 agent 自行 `printenv`；缺少不影響判定。
- **O3 提示與權限確認次數**：沿用 UA3 §3.3，計入報告，供使用者判斷操作負擔。

## 11. 停止條件（依優先順序）

依 r6 §8 G5：**任一情境不符，停測、保留證據、回報，不在驗收中改程式。** 具體分三層（沿用 UA3 §5 的結構）：

1. **全域立即停止**（任何步驟都適用）：保存當下證據，停止後續步驟，執行 §12 清理（其中 MCP 移除只在 `mcp-added.flag` 存在時執行，見 §12 第 3 點）。
   - §3.2 的 B1–B6 任一不符，或 B8 的 Mailroom HEAD／porcelain／可執行檔路徑不符。
   - r3 S1 的三個條件：dev 程序啟動後退出、19876 沒有屬於該程序的 listener、日常 BAT 視窗被聚焦或開出新 profile。
   - 任一步驟需要修程式或改設定才能繼續。
   - 測試 agent 呼叫 `reconnect_member`、嘗試讀取或列出 `$G/sessions/`、或寫入 `$G/ws` 以外的檔案。
   - serve 或 bridge 的資料庫、`--state-dir`、服務端點不是 `$G` 之內／18865；日常 Mailroom 資料出現可歸因於本次的變動；日常 BAT（9876）PID 改變且可歸因本次。
2. **情境不符**：V2、V1、V3、V4a、V4b、V5、V6、V7、V8a 各節的「停止條件」；V2 不符則不進 V1。V4a、V4b、V5 的 terminal id 改變或恢復查不到原 key，一律在該情境停測，不跳過、不標「未驗證」後繼續 V7、V8a；正式情境中的 snapshot 查詢失敗屬「證據不足」（見下），不判不符也不重試。
3. **環境不可行**（H1、H4、H9、H10、V8a (2a)–(2d) 值無法取得〔H13〕、P6 後 B5 (ii) 或 V8a (2c) 觸發後找不到 sidecar〔H13〕等）：不屬產品不符，但仍停止該情境及之後依賴它的情境，保留證據並回報；不改程式、不放寬隔離。

不屬於停止條件但須記錄：提示次數、權限確認次數、bridge PID 前後變化（§8.0）。**terminal id 變化不是「只記錄」項**：Restart／Reload／`/clear` 後 terminal id 改變、或恢復查不到原 key，會使 r6 V6 無法達標，屬第 2 層「情境不符」，保存證據並停測回報；本方案不放寬 r6 V6，要改標準須另提 r6 範圍變更（D6 已決定）。**證據不足**（§8.0 無法確認操作完成、H14 不成立、任何 snapshot 查詢失敗〔含 `--new`／`--has` 找不到〕）一律用這個稱呼，處置一律是停止並回報整合者，不判通過、不重試。V8a (2a)–(2d) 的值無法取得或觸發後找不到 sidecar（H13）屬「環境不可行」，值不符屬「不符」，不屬證據不足。

## 12. 清理（成功或失敗都執行，同 r3 §5、UA3 §5）

1. U 結束所有 Claude session，關閉 client BAT 與 host BAT，在 serve 終端機按 Ctrl-C。
2. A 依 P2、P3、V4a、V4b、V5、V8a 記錄的 PID 逐一確認已結束；仍存在的回報使用者，不自行終止（不 kill 他人的 debug BAT 與 8765 bridge）。`lsof` 確認 18865、19876 無監聽。
3. **MCP 設定只撤銷本次新增的**：先檢查 `$G/evidence/mcp-added.flag` 是否存在（P4 成功新增並讀回、人工比對通過後才會寫）。
   - **flag 存在**：`cd /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws && claude mcp remove -s local agent-mailroom`，再以 `$PY -I $G/evidence/q-mcp.py $G/ws absent`（完整路徑展開，§6.1）讀回確認該專案節點已無同名設定（只輸出必要欄位，不傾印 `~/.claude.json`）；退出碼非 0 或含 `STOP:` 即回報使用者，不再自行處理。
   - **flag 不存在**：**跳過 `claude mcp remove`**，並把原因寫入 `$G/evidence/mcp-cleanup-skipped.txt`：(a) P0 發現同名設定而停止（既有設定屬於使用者，不得移除）；(b) P0 因其他原因停止（本次未新增）；(c) P4 尚未執行；(d) P4 的 `claude mcp add` 失敗；(e) P4 已執行 add 但讀回或人工比對失敗（本次可能已新增、但未確認，**不自動移除**，把 `~/.claude.json` 該專案節點的現況以 `q-mcp.py` 輸出的必要欄位寫入證據，交使用者決定）。
   - `~/mailroom-test/ws`、`~/mailroom-test-20261202/ws`、`~/mailroom-uat-20261203/ws`（如存在）不動。
   - 若 P0 在步驟 (1) 就因 `$G` 已存在而停止，`$G` 內容不是本次建立的，§12 完全不寫入 `$G`、不執行任何移除。
4. 收尾核對：兩個 worktree 的 HEAD／porcelain（對照 B1、B8）、兩個主 checkout 的 HEAD、日常資料前後雜湊、9876 PID、P0 的 BAT 行程清單比對。
5. `$G` 保留作為證據並計算全部證據檔的 SHA-256 清單（`evidence-sha256-<時間>.txt`）；不動任何 git 分支、worktree、tag，不做任何 Git 寫入（G6 另案）。

## 13. 結果回報格式（執行後）

逐項列 B1–B8、V1–V8（V8 分 a／b）的結果，且分清楚：程式檢查（本方案沒有）、整合驗證（本方案實機結果）、使用者驗收（使用者判定）；未執行項目（V8b、O1、§9 各項）列為「未驗證」，不以其他測試數代替。建置對應只寫「間接證據」。證據檔路徑一律列在 `$G/evidence/` 之下。

## 附錄 A：本方案引用的原始碼位置（唯讀查證於 2026-12-04，BAT `3784520e`、Mailroom `d9aa33f5`）

| 事實 | 位置 |
|---|---|
| runner 的 `--stable`、`--isolated-profile`、`--print-env`、profile 預設值、`ensureIsolatedProfile` | BAT `scripts/run-tauri-dev-local.mjs:50-72,128-207,226-255`（參數與環境 `:50-72`；version 2 snapshot `:128-141`；`ensureIsolatedProfile` `:143-191`；`--profile` 自動附加 `:193-195`；`--print-env` `:197-207`；執行檔路徑與 stable 建置 `:226-255`） |
| profile snapshot version 2、terminal 在 `windows[].terminals[]` | BAT `scripts/run-tauri-dev-local.mjs:128-141`；`src-tauri/crates/bat-app-storage/src/window_snapshot.rs:624-639` |
| Reload 重建 SDK query；`/clear` 的 `resetSession` | BAT `node-sidecar/src/handlers/claude-send.mjs:1291-1370`（`ensureLiveQuery` `:1204-1258`、`new LiveQuery` `:1241`）；`node-sidecar/src/handlers/claude-session.mjs:688-707`（`claude.startSession` 註冊於 `:112`，建立 session 狀態段落 `:146-185`，不建 LiveQuery） |
| sidecar 程序的資料目錄環境變數 | BAT `src-tauri/crates/bat-agent-bridge/src/lib.rs:519-520`（`command.env("BAT_SIDECAR_DATA_DIR", dir)`）；讀取端 `node-sidecar` `data-paths.mjs:14-17`；Tauri 端 `app_data.rs:63-67` |
| sidecar 首次呼叫才啟動；建立並掛載本機 Claude 面板可觸發啟動的呼叫鏈（含前置 `getSessionState`）（H13） | BAT `src-tauri/crates/bat-agent-bridge/src/lib.rs:3-5,291-353,381-390,507-520`；`renderer/src/components/ClaudeAgentPanel.tsx:2288-2300,2399,2428,2551-2552`；`src-tauri/src/commands/claude.rs:119-128,2669-2683,2909-2923,2925,2973-2974,3497-3504,3859,3868-3883,3903,5028-5051` |
| 模型清單建立獨立 SDK query（H13 (c) 適用範圍、§2.1 第 8 點測試操作限制） | BAT `renderer/src/components/ClaudeAgentPanel.tsx:2655-2662`；`node-sidecar/src/handlers/claude-readonly.mjs:236-242,304-315` |
| instance identifier 依資料目錄雜湊改寫 | BAT `src-tauri/src/app_data.rs:24-48`、`lib.rs:162-165` |
| 啟動參數 `--profile`、`handle_second_instance`、`app_open_new_instance` | BAT `src-tauri/src/commands/app.rs:368-395,512-540,689-735` |
| 視窗項目帶 profile、建立項目、live 視窗判斷 | BAT `src-tauri/src/window_registry.rs:221-253,815-849` |
| profile 清單、active 清單、`seed_default_snapshot_if_missing` | BAT `src-tauri/src/commands/profile.rs:45-62,126-131,212-236,341-376`；`crates/bat-app-storage/src/profile.rs:152-171,196-208,579-596` |
| Profiles 面板、開新視窗、新增 Remote | BAT `renderer/src/components/ProfilePanel.tsx:405-409,425-432,455,561-564`；`App.tsx:1150-1156` |
| Restart、Reload、`/clear` UI 入口 | BAT `renderer/src/components/MainPanel.tsx:164-170`；`WorkspaceView.tsx:1170-1190`；`ClaudeAgentPanel.tsx:6249-6256,3366`；`utils/session-reload.ts:17` |
| Remote client 是否經 profile context | BAT `src-tauri/src/remote_client.rs:522-527,631-640,696-709,842-845` |
| 遠端 root／context 路徑與新增注入 | BAT `src-tauri/src/remote_server.rs:2151,2169,2334,2358,2395,2411,2492`；`profile_context.rs:336-343` |
| 本次新增的 Rust 注入函式 | BAT `src-tauri/src/commands/notification.rs:490`；`commands/claude.rs:3829,3843` |
| sidecar 注入與刪除 | BAT `node-sidecar/src/handlers/claude-send.mjs:1158-1174`；`node-sidecar/src/lib/sdk-loader.mjs:20-26` |
| Mailroom 版本放行、錯誤訊息、preset | Mailroom `src/agent_mailroom/bat.py:17,24-26,248-251,276-290`；`models.py:135-141` |
| Mailroom 工具說明 | `src/agent_mailroom/bridge.py:71-78,209,242,277,315,334` |
| key_index 與 bat_bindings 欄位 | `src/agent_mailroom/identity.py:105-117`、`store.py:69-81` |
| Mailroom serve／bridge 參數 | `src/agent_mailroom/cli.py:30-37,57-62` |
