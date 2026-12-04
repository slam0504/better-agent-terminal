# G5 實機驗收方案：BAT profile 身分交給 agent（草稿，2026-12-04）

## 0. 文件資訊

| 項目 | 內容 |
|---|---|
| 版本 | 第 1 版（草稿） |
| 狀態 | **草稿，待審；執行未核准。** 本文件只是方案，撰寫時沒有啟動 BAT、Mailroom，沒有建置、沒有跑測試、沒有任何 Git 寫入 |
| 前提 | G4 跨 repo 靜態審查已通過（依任務交接）；**G6（合回 `main`）未核准**，本方案不含任何合併或推送 |
| 依據 | 實作計畫 `profile-id-binding-impl-plan-draft-20261204-r6.md`（以下簡稱 r6）§0 事實 F1–F20、§3 Review Focus、§5 V1–V8 表與「無法本機自動驗證」、§7 剩餘風險、§8 G5 列；前次真實驗收 `dev-bat-real-acceptance-plan-draft-20261202-r3.md`（以下簡稱 r3）、`dev-bat-real-acceptance-handoff-20261202.md`（結果與核定）、`user-acceptance-plan-draft-20261203-r3.md`（以下簡稱 UA3）、`profile-id-lookup-findings-20261203.md` |
| 驗收範圍限制 | macOS、debug 建置的 dev BAT、Claude runtime（`claude-code` preset）、舊通知模式（沿用 r3／UA3 範圍）。結果不外推到 Windows、headless、release 版（見 §9） |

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
| H5 | 非主視窗 profile（`default`、`profile-b`）的 terminal 會在 BAT 儲存 profile snapshot 後，被 Mailroom 的 `workspace:load` 查到 | U5／r3 只實證主視窗 profile `tauri-dev-local`；snapshot 儲存時機未查證 | 先記錄錯誤原文；允許一次「Profiles 面板 Save Current」後重試並記錄（BAT 自身功能，不改程式），仍失敗即該情境不符 |
| H6 | `default` profile 的 snapshot 不含與 `tauri-dev-local` 相同的 terminal id | `commands/profile.rs:45-62` 的 `seed_default_snapshot_if_missing` 在 `default.json` 不存在時，以 data dir 的 `workspaces.json` 補種；`scripts/run-tauri-dev-local.mjs:150-158` 寫入的 `workspaces.json` 初始 `terminals: []`，但執行後內容是否被寫入 terminal 未查證。U5 實證 default 清單找不到 C1（`profile-id-lookup-findings` 第 3 點）。若兩邊有相同 id，V7 會被混淆 | V7 前先做 §8 V7-0 的 id 交集檢查；不為空則 V7 不執行並回報 |
| H7 | Claude Code 的 Bash 工具子程序繼承 sidecar 設定的 `queryOptions.env`，所以 agent 用 `printenv` 讀得到值 | `claude-send.mjs:1172,1174`；U5 已用同一方式讀到 `BAT_AGENT_SESSION_ID`（UA3 §1 脈絡）。不是直接證據，列為假設 | 讀不到即 V2 不符 |
| H8 | Restart、Reload、`/clear` 後 terminal ID 不變 | UA3 §6 第 2、3 點：Restart 同 ID 為原始碼證據、`/clear` 未查證；U5 失敗，U7／U8 從未執行，所以**沒有任何實機結果** | 見 §8 V5 的處理規則 |
| H9 | 第二個 BAT 實例（不同資料目錄）可與 host BAT 同時執行，並以 Remote 連到 `wss://127.0.0.1:19876` | `app_data.rs:24-48` 以資料目錄雜湊改寫 instance identifier（原始碼）；dev 與 release 同時執行的觀察見 r3 §7 第 1 點；**同機兩個 dev 實例未實測**，Remote 連本機埠也未實測 | V8a 記為「環境不可行」，回報 |
| H10 | 全新資料目錄下，直接執行已建好的執行檔（不經 runner）即可啟動並建立預設資料 | 推測；runner 的 `ensureIsolatedProfile()` 只在 `scripts/run-tauri-dev-local.mjs:127-172` 預先寫入資料 | 改以 runner 啟動 client（會再跑 prepare／build，須重做 P2 的建置核對） |
| H11 | `BAT_AGENT_SESSION_ID` 等於 BAT terminal ID | r3 §6 第 2 點當時未查證；UA3 §2 結果顯示 C2 bridge 以其對應，A2 實測 binding 與畫面一致（handoff 結果 A2）。本方案以 profile snapshot 內 terminal id 為準交叉核對 | 不一致即回報 |
| H12 | Claude transcript 路徑可由 cwd 推得（`~/.claude/projects/` 下以路徑轉成的資料夾名；例如前次為 `-Users-eason-mailroom-test-20261202-ws`） | 推測，本次 cwd 含 `.scratch`，轉換規則（`.` 是否轉為 `-`）未查證 | transcript 只作補充證據，缺少不影響判定 |

## 2. 需要使用者操作／決定的事項

### 2.1 需要使用者親自操作（GUI 與互動輸入）

沿用 r3／UA3 的分工：agent 只做唯讀查詢與寫證據，BAT 啟動、token 輸入、所有 GUI 點擊與對測試 agent 的對話由使用者進行。**本次 GUI 步驟比前次多**，估計包含：

1. 在自己的終端機執行 BAT 建置＋啟動指令（P2）、Mailroom serve 指令並在 TTY 輸入 token（P3）。
2. 在 BAT 設定 Remote Access 埠 19876 並告知 fingerprint（同 r3 S1）。
3. Profiles 面板：開啟 `default` 視窗、新增 local profile `Profile B` 並開啟視窗（V1、V3）。
4. 各視窗用原生資料夾對話框加入 Workspace（資料夾一律選 `$G/ws`，見 §4）、新增 Claude Code terminal、必要時按「Save Current」。
5. 對 terminal 內的測試 agent 下指令（§7 的固定措辭）；工具權限確認只按允許並記次數（沿用 UA3 §3.3）。
6. V4a 按 Workspace terminal 標題列的 `⟳`（tooltip `Restart terminal`，`renderer/src/components/MainPanel.tsx:164-170`）；V4b 按對話面板輸入區的 `↻ Reload`（`ClaudeAgentPanel.tsx:6249-6256`）；V5 在輸入框送出 `/clear`（`ClaudeAgentPanel.tsx:3366`）。
7. V8a：啟動第二個 BAT 實例並在其 Profiles 面板新增 Remote profile（需貼上 host 的 token 與 fingerprint；token 不得寫入任何證據）。

### 2.2 需要整合者或使用者決定

| # | 事項 | 本方案的預設 |
|---|---|---|
| D1 | 是否需要使用者本人驗收（G5 責任為「主 session 執行，使用者驗收」，r6 §8） | 預設：使用者本人執行 §2.1 的所有 GUI 步驟，並對最終結果判定接受與否 |
| D2 | 建置會在 pe-integ worktree 內的被忽略目錄寫入大量檔案，且可能需要網路與較長時間（H1） | 預設：核准後才執行；需明確同意 |
| D3 | `~/.claude.json` 會新增並於收尾移除 local-scope MCP 設定（沿用 r3 §5 第 3 點與 §7 第 3 點的已核定做法，本次需重新核准） | 預設：沿用，收尾移除並讀回 |
| D4 | V8a 需要第二個 BAT 實例（額外資源與資料目錄 `$G/bat-client-data`） | 預設：執行；若 H9／H10 不成立，記為環境不可行 |
| D5 | V8b（無 profile context）是否另寫驅動腳本（見 §5.2，判定為 GUI 不可行、自寫 client 理論可行但未查證） | 預設：**不執行**，以 Rust headless 測試作替代並列入 §9；需整合者確認這樣可接受 |
| D6 | V5 若 `/clear` 後 terminal ID 改變，如何判定 | 預設：見 §8 V5（記為觀察，V6 的 `/clear` 部分標未驗證，不算 V5 不符） |
| D7 | 是否做 Codex terminal 觀察項 O1（§10） | 預設：不做；需要時另行指示 |
| D8 | 證據與暫存路徑：依本次指示一律放 `/Users/eason/playground/project/bat-mailroom/.scratch/`（已被 `.git/info/exclude:19` 涵蓋，`git check-ignore` 確認）。前次在 `~/mailroom-test-20261202`、`~/mailroom-uat-20261203`，本次路徑不同 | 預設：`$G`＝`.scratch/profile-id-g5` |

## 3. 建置來源與核對

### 3.1 建置來源

- **BAT**：從 `/Users/eason/playground/external/better-agent-terminal-pe-integ`（`feat/bat-profile-env` @ `3784520e…`）建置，**不使用** `bat-phase3a-claude`、主 checkout 或 `better-agent-terminal-integ`（它們是其他 topic 的 worktree）。
- **指令**（與 r3 §2 相同，只換 worktree 與資料目錄）。使用者在自己的終端機執行：

```
cd /Users/eason/playground/external/better-agent-terminal-pe-integ && BAT_TAURI_DEV_DATA_DIR=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/bat-data BAT_TAURI_DEV_WORKSPACE_PATH=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws pnpm run tauri:dev:local -- --stable --isolated-profile
```

  `--stable` 由 `scripts/run-tauri-dev-local.mjs:212-230` 依序執行 `pnpm run prepare:tauri-bundle`、`pnpm exec tauri build --debug --no-bundle`，再啟動 `src-tauri/target/debug/BetterAgentTerminal`（`:202-211`），並自動附 `--profile=tauri-dev-local`（`:173-175`）。不是 `tauri dev`。
- **Mailroom**：不重新建置。pe 對應的 integ worktree 內已有 `.venv`，為 editable 安裝，`.pth` 指向 `/Users/eason/playground/project/agent-mailroom-pse-integ/src`（讀取 `.venv/lib/*/site-packages/_editable_impl_agent_mailroom.pth`），`.venv/bin/agent-mailroom` 的 shebang 為該 worktree 的 `.venv/bin/python`。serve 與 bridge 都用 `/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/agent-mailroom`。**不得**使用日常主 checkout 的 `.venv`（它指向 `main`，不含受測改動）。

### 3.2 建置產物如何對應受測 SHA

BAT 沒有把 commit SHA 編進執行檔（`src-tauri/build.rs` 只在註解提到 git；`src-tauri/src` grep 無 `GIT_HASH`／`vergen`），所以對應關係是**「來源樹乾淨且等於受測 SHA ＋ 建置時間序 ＋ 產物內容特徵 ＋ 功能證據」的間接證據**，報告時須如實寫「間接」。核對項（寫入 `$G/evidence/p2-build.txt`）：

| # | 時點 | 檢查 | 通過條件 |
|---|---|---|---|
| B1 | 建置前 | `git -C <pe-integ> rev-parse HEAD`、`git status --porcelain`、`git diff --exit-code -- src-tauri/tauri.conf.json package.json`、`grep -n '"version"' src-tauri/tauri.conf.json`；記錄 `date` 與 `ls -la src-tauri/target/debug/BetterAgentTerminal` 是否已存在及 mtime | HEAD＝`3784520e5e36397d1a5e1f70408c1acbc1db4fa4`；porcelain 空；diff 空；版本 `0.0.1-dev` |
| B2 | 建置後（BAT 啟動後） | 同樣再跑一次 HEAD／porcelain／diff | 與 B1 相同（建置過程沒有改動受追蹤檔，例如鎖檔） |
| B3 | 建置後 | 執行檔 mtime 晚於 B1 記錄的時間，且晚於 `git log -1 --format=%cI 3784520e` | 成立 |
| B4 | 建置後 | `strings -a src-tauri/target/debug/BetterAgentTerminal \| grep -c` 分別查 `inject_owner_profile`、`finalize_local_session_options`、`apply_owner_profile_to_params`、`prepare_remote_session_params`（定義位置：`commands/notification.rs:490`、`commands/claude.rs:3829`、`remote_server.rs:2151`、`remote_server.rs:2169`） | 四者皆 ≥1（H2；若全為 0 則本項標「無法判定」，不單獨判失敗） |
| B5 | 建置後 | `grep -c BAT_PROFILE_ID` 於 `node-sidecar/dist/server.mjs` 與 `src-tauri/target/debug/node-sidecar/dist/server.mjs`，並比對兩者 `shasum -a 256`；`ps -axo pid,args \| grep server.mjs` 記錄實際執行的 sidecar 路徑（來源：`claude-send.mjs:1172-1174`、`sdk-loader.mjs:25`） | 兩個 bundle 皆 ≥1 且 SHA-256 相同；執行中的 sidecar 路徑在 pe-integ worktree 之下或其 `target/` 之下 |
| B6 | 啟動後 | `lsof -nP -iTCP:19876 -sTCP:LISTEN` 取 PID，`ps -o args= -p <PID>` 與 `lsof -p <PID> \| grep txt` 取執行檔路徑（沿用 r3 S1） | 執行檔路徑為 `…/better-agent-terminal-pe-integ/src-tauri/target/debug/BetterAgentTerminal`；args 含 `--profile=tauri-dev-local` |
| B7 | 功能證據 | V2 的 `printenv BAT_PROFILE_ID` 讀得到值（H3） | 於 V2 判定 |
| B8 | Mailroom | `git -C <pse-integ> rev-parse HEAD`、`status --porcelain`；`ps` 取 serve 與 bridge 的 args | HEAD＝`d9aa33f529aece9a78ec09ecaf7a8edf34e6876c`；porcelain 空；serve／bridge 可執行檔皆在 `agent-mailroom-pse-integ/.venv/bin/`；收尾時再核對一次 |

B1–B6 任一不符，立即停測（§11 全域條件），不進入任何情境。

## 4. 環境隔離

沿用 r3 §2、UA3 §2 的原則與隔離手段（測試 workspace＋`--isolated-profile`，不碰日常 BAT／Mailroom，符合使用者既定的測試隔離原則），差異只有路徑與受測版本：

- **測試根目錄** `$G` ＝ `/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5`（可複製指令一律寫完整路徑）。內容：`mailroom.sqlite3`、`sessions/`（`mkdir -m 700`，不預先建立 `key_index.sqlite3`）、`ws/`（所有 terminal 的 cwd，唯一的 MCP 設定處）、`bat-data/`（host BAT 資料）、`bat-client-data/`（V8a 的 client BAT 資料）、`evidence/`。P0 確認 `$G` 原本不存在才建立。
- **埠**（同 r3、UA3）：Mailroom 18865、dev BAT Remote Access 19876。P0 確認兩者無監聽；不碰 8765、9876。
- **日常資源不動**：日常 release BAT（9876，PID 於 P0 記錄，r3 時為 `/Applications/BetterAgentTerminal.app`）、日常 Mailroom 資料 `~/.local/share/agent-mailroom/`（`mailroom.sqlite3`、`sessions/key_index.sqlite3` 及其 `-wal`／`-shm`，前後雜湊比對，變動只列為待調查訊號，不單獨判定，同 r3 §4）、Mailroom 主 checkout（`main` @ `7835baca…`，驗收期間不得在其上做任何 git 操作）、BAT 主 checkout。
- **single-instance**：`scope_desktop_instance` 以資料目錄的 canonical path 雜湊改寫 identifier（`app_data.rs:24-48`；r3 §7 第 1 點）。host（`bat-data`）、client（`bat-client-data`）與日常 BAT 各有不同資料目錄，預期可同時執行（H9，client 與 host 同時執行屬推測）。沿用 r3 S1 的停止條件：dev 程序啟動後退出、19876 沒有屬於該程序的 listener、日常 BAT 視窗被聚焦或出現新 profile，立即停止，不關閉日常 BAT。
- **MCP 設定**：只在 `$G/ws` 以 local scope 設定（寫入使用者的 `~/.claude.json` 該專案節點，D3）；若全域設定有連 8765 的同名 `agent-mailroom`，local scope 會覆蓋（UA3 §2，r3 S4 實測）。所有 terminal（含 profile-b、default、V8a 的 host 端 session）cwd 都必須是 `$G/ws`，否則吃不到 MCP 設定。
- **版本檢查**：dev 版 `0.0.1-dev` 由 Mailroom 的 `supported_bat_version` 放行（`bat.py:24-26`，prerelease 以 `dev` 開頭即通過），不加任何開發開關。
- **證據欄位白名單**：同 r3 §3.1（只保存 room_id、member_name、`bat_binding` 的 runtime／profile_id／session_id／workspace、`worker_enabled`、session_key 的 SHA-256 前 12 碼；不保存 key 原文、token、含 key 的截圖）。fingerprint 可保存（r3 S1 已保存）；**token 不得保存**。
- **驗收中不修程式、不改設定**：包含兩個 repo 的任何追蹤檔；BAT 自身 UI 操作（建立 profile、儲存 snapshot）屬使用 BAT，不算改設定。

## 5. 可行性判定（先於情境）

### 5.1 V3（多個 local profile 同時開啟）

**判定：原始碼判定可行；isolated 環境下做法是「同一個 dev BAT 行程內，從 Profiles 面板開多個 profile 視窗」，不是啟動多個 BAT。實機可行性仍待 H4／H5。**

依據（皆為 pe-integ worktree 讀碼，非實機）：

1. `--isolated-profile` 不限制 profile 數量：runner 只是預先寫入 `default` 與 `tauri-dev-local` 兩個 index 項、把 `activeProfileIds` 設為 `[tauri-dev-local]`、寫 `windows.json` 的 `main` 視窗（`run-tauri-dev-local.mjs:127-172`）。`activeProfileIds` 本來就是清單（r6 F7；`commands/profile.rs:126-131`），`activate_profile_in_index` 以附加方式加入（`bat-app-storage/src/profile.rs:196-208`）。
2. 同一行程內多個 profile 視窗是既有設計：`app_open_new_instance` 對尚未開啟的 profile 以 `create_entries_for_profile` 建立視窗項目（`window_registry.rs:815-849`，每個視窗項目帶自己的 `profile_id`）並 `build_window`（`commands/app.rs:689-735`）；已開啟則只聚焦並回報 `alreadyOpen`。啟動時 `app_restore_active_profiles`（`app.rs:737` 起）會還原所有 active profile 的視窗。
3. UI 入口：Sidebar 的 Profiles 按鈕（`Sidebar.tsx:621,832`，字串 `sidebar.profiles`）開 Profiles 面板；面板的 `+ Local`（`profiles.addLocal`，`ProfilePanel.tsx:429`）建立 local profile（`commands/profile.rs:212-236`，id 由名稱 slugify，`bat-app-storage/src/profile.rs:152-171,579-596`；名稱 `Profile B` → id `profile-b`）；點選非目前視窗的 profile 列會呼叫 `host.app.openNewInstance(profileId)` 開新視窗（`ProfilePanel.tsx:561-564,405-409`、`App.tsx:1150-1156`）。
4. owner profile 來自**該視窗**的 `window_registry::get_entry(..).profile_id`（r6 F4；`commands/app.rs` 的 `app_get_window_profile` 同樣以此回傳），不看 active 清單，所以多視窗並存時每個視窗的 session 應各取自己的 profile，正是 V3 要驗的。
5. 另一個啟動法：以同資料目錄再執行一次執行檔並帶 `--profile=<id>`，由 single-instance 回呼 `handle_second_instance` 開該 profile（`app.rs:368-395`）。此法**未列入本方案**，僅供 GUI 無法操作時的備案，需另行核准。

不可默認之處：(a) 新建 profile 的 snapshot 為空（`empty_snapshot`），需手動加 Workspace，原生資料夾對話框必須由使用者操作；(b) H5、H6 未證實（見 §1）；(c) 兩個視窗是否都能被 Mailroom 的 `workspace:load` 以各自 profile 查到 terminal，U5／r3 只實證主視窗。

**V1 與 V3 共用此做法**：isolated 環境的 `default` 是 index 內的空項目（`run-tauri-dev-local.mjs:136-138`），從 Profiles 面板開啟它即得到「terminal 位於 default」的情境；不需要另開非 isolated 的 BAT（那會碰日常資料）。

### 5.2 V8（Remote Access，有／無 profile context）

**V8a（有 profile context）判定：GUI 可行（推測，待 H9、H10）。** 做法：第二個 BAT 實例（client）以 Remote profile 連到 host 的 19876。

依據：

1. BAT client 的視窗呼叫非 `profile:`／`app:` 頻道時一律經 profile context：`remote_client.rs:522-527` 呼叫 `routes_through_profile_context`（`:842-845`），`context_for` 在視窗有 chain 時先對 host 送 `profile:open`（`:696-709`）再帶 `contextId`。
2. host 端收到有 `contextId` 的 `claude:start-session`／`resume-session`／`client-resume` 時，`ProfileContext::prepare` 把 `options.profileId` 覆寫為已驗證 context 的 `target_profile`（`profile_context.rs:336-343`，r6 F5(a)），再進 `invoke_sidecar_for_remote`，最後由本次新增的 `prepare_remote_session_params`（`remote_server.rs:2169`，呼叫點 `:2492`）以 owner 登記結果覆寫。
3. UI 入口：client 的 Profiles 面板 `+ Remote`（`ProfilePanel.tsx:432`），貼 `wss://host:port?token=…&fp=…`（`:455`）、`Fetch profiles`、選 host 上的 profile、Create；之後點該列開啟遠端視窗。
4. 本情境同時走到 r6 §5 列為「無法本機自動驗證」的 `remote_invoke_for_window` 分支（client 端視窗已連遠端時直接轉送，r6 F4）：這是推測性的對應，須以 V8a 實測記錄為準。

預期值：host 上被選 profile 的 id（本方案選 `profile-b`），**不是** client 本機 alias 的 id（alias id 由 `${remoteProfile.name} @ host` slugify 而來，`ProfilePanel.tsx:381-389`，應與 `profile-b` 不同；實際值從 `$G/bat-client-data/profiles/index.json` 讀取記錄）。這個差異使結果可區分「取自 host 的 owner」與「取自 client 側 id」。

**V8b（無 profile context，root 連線）判定：GUI 不可行（未查到 BAT 自己的 client 會走此路）；自寫 client 理論可行但未查證；本方案不執行，列入 §9 並以替代檢查補位，需整合者確認（D5）。**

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
| P0 | A | 前置檢查（同 r3 S0／UA3 U0，改受測 worktree）：(1) 兩個 worktree 的 HEAD 與 porcelain（B1、B8 的建置前部分）；(2) 兩個主 checkout：`git -C /Users/eason/playground/external/better-agent-terminal rev-parse main`＝`20a69fca…`、`git -C /Users/eason/playground/project/agent-mailroom rev-parse main`＝`7835baca…`、porcelain（只記錄）；(3) `lsof -nP -iTCP:<port> -sTCP:LISTEN` 查 18865、19876、8765、9876，記錄 9876 PID 與 args；(4) `ps -axo pid,lstart,args \| grep -i BetterAgentTerminal \| grep -v grep` 記錄所有既有 BAT 行程（含他人的 debug BAT），收尾時比對；(5) 日常資料（路徑見 §4）的 mtime／大小／SHA-256 與 `-wal`／`-shm` 是否存在；(6) `$G` 不存在才 `mkdir -p`（`sessions` 用 `-m 700`），否則停止 | `evidence/p0-precheck.txt` |
| P1 | A | `--print-env` 核對：同 §3.1 指令加 `--print-env`，`BAT_TAURI_DATA_DIR`＝`BAT_SIDECAR_DATA_DIR`＝`$G/bat-data`、`BAT_TAURI_DEV_PROFILE_ID=tauri-dev-local`；不符即停止（`--print-env` 在建立 profile 前結束，`run-tauri-dev-local.mjs:176-186`） | `evidence/p1-print-env.txt` |
| P2 | U→A | U 執行 §3.1 的建置＋啟動指令；Remote Access 埠設 19876，告知 fingerprint。A 執行 §3.2 的 B1–B6，另確認 `$G/bat-data/profiles/` 已建立、`index.json` 的 `activeProfileIds`＝`["tauri-dev-local"]`、主視窗 workspace 為 `$G/ws`。停止條件同 r3 S1 | `evidence/p2-build.txt`（B1–B6）、`evidence/p2-bat.txt` |
| P3 | U→A | U 執行（TTY 輸入 token）：`cd /Users/eason/playground/project/agent-mailroom-pse-integ && .venv/bin/agent-mailroom serve --port 18865 --database /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/mailroom.sqlite3 --bat-url wss://127.0.0.1:19876 --bat-fingerprint <P2 的值> 2>&1 \| tee /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/evidence/serve.log`。A 補 `curl -s http://127.0.0.1:18865/health`、serve 的 PID 與 args（核對 B8） | `evidence/p3-serve.txt`、`serve.log` |
| P4 | A | `cd /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws && claude mcp add -s local agent-mailroom -- /Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/agent-mailroom mcp --url http://127.0.0.1:18865 --state-dir /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/sessions`，讀回 `~/.claude.json` 該專案設定（同 r3 S3） | `evidence/p4-mcp.txt` |
| P5 | A | 建立 `evidence/` 內的工具指令備忘（只含下列唯讀查詢，不含 key 原文）：(a) **key_index 查詢**：用 `/Users/eason/playground/project/agent-mailroom-pse-integ/.venv/bin/python -I` 以 `sqlite3.connect('file:<$G>/sessions/key_index.sqlite3?mode=ro', uri=True)` 讀 `key_index`（欄位 `room_id, member_name, runtime, profile_id, terminal_id, session_key, last_used_at`，`identity.py:105-117`），在記憶體算 `hashlib.sha256(session_key).hexdigest()[:12]`，只輸出前 12 碼（同 r3 §3.1）；(b) **binding 查詢**：`sqlite3 -readonly <$G>/mailroom.sqlite3 "select room_id, profile_id, session_id, workspace, runtime, binding_state, last_error from bat_bindings"`（欄位見 `store.py:69-81`）；(c) **snapshot 查詢**：讀 `$G/bat-data/profiles/index.json` 與各 `<profile>.json` 的 `terminals[].id/agentPreset/cwd`。以 SQLite 唯讀模式讀 WAL 資料庫可能暫時產生 `-wal`／`-shm`（r3 handoff 附註，推測為讀取所致，最後連線關閉後消失） | `evidence/p5-queries.txt` |
| P6 | U | 在主視窗（profile `tauri-dev-local`）建立 Claude Code terminal（preset `claude-code`，Mailroom 只認 `claude-code`／`claude-code-worktree`，`bat.py:17`）。A 讀 snapshot 記錄其 id 為 **A1** | 併入 V2 證據 |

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

### V2 非 default profile（U5 原情境）

| 項 | 內容 |
|---|---|
| 操作 | (1) P6 完成，A 讀 snapshot 記錄 A1 id、preset。(2) U 對 A1 下 §7 綁定指令（成員 `A1`，**不給 profile**），拿到 `room_id`。(3) A 當下查 `bat_bindings`、`key_index`、key 雜湊前 12 碼。(4) U 對 A1 下 R-ENV。(5) 補充證據：A1 的畫面或 transcript（H12）顯示 agent 自行執行 `printenv` 後才呼叫 `create_room`（判斷「自行取得」） |
| 預期 | `printenv` 的 `BAT_PROFILE_ID=tauri-dev-local`、`BAT_AGENT_SESSION_ID`＝snapshot 內 A1 id（H11）；`create_room` 成功；`bat_bindings` 該列 `profile_id=tauri-dev-local`、`session_id`＝A1 id、`runtime=claude`、`binding_state` 為確認狀態、`last_error` 空；`key_index` 1 列且 `profile_id=tauri-dev-local`、`terminal_id`＝A1 id；`notification_status` 的 `worker_enabled: true`；全程使用者沒有提供 profile 值 |
| 證據 | `evidence/v2-a1.txt`：snapshot 的 A1 id／preset、`room_id`、`bat_binding`（白名單欄位）、`worker_enabled`、key 雜湊前 12 碼、三項查詢輸出、R-ENV 輸出、提示次數與內容、權限確認次數、起訖時間 |
| 停止條件 | `BAT_PROFILE_ID` 缺或值非 `tauri-dev-local`；`create_room` 失敗（含 U5 的 503／「Target must match…」類錯誤，記錄原文）；binding／key_index 的 profile_id 與 env 不一致；需要使用者提供 profile 值才能完成 → 立即停測 |

### V1 default profile

| 項 | 內容 |
|---|---|
| 操作 | (1) U 開 Profiles 面板，點 `Default` 開新視窗（H4）；A 記錄 `index.json` 的 `activeProfileIds` 與 `windows.json`。(2) U 在該視窗加 Workspace（資料夾 `$G/ws`）、建 Claude Code terminal **D1**；必要時按 Save Current（H5，須記錄）。(3) A 讀 snapshot 取得 D1 id，並檢查 `profiles/default.json` 與 `profiles/tauri-dev-local.json` 的 terminal id 交集為空（H6）。(4) U 對 D1 下 §7 加入指令（成員 `D1`，房間為 V2 的 `room_id`）。(5) U 對 D1 下 R-ENV |
| 預期 | `BAT_PROFILE_ID=default`；加入成功；`bat_bindings` 該列 `profile_id=default`、`session_id`＝D1 id；`key_index` 新增一列 `profile_id=default` |
| 證據 | `evidence/v1-d1.txt`：同 V2 欄位，另含 id 交集檢查結果與 `activeProfileIds` |
| 停止條件 | 值非 `default`；加入失敗；id 交集不為空（H6 不成立，記錄後停測並回報，不修改 snapshot） |

### V3 多個 profile 同時開啟

| 項 | 內容 |
|---|---|
| 操作 | (1) 在 Profiles 面板 `+ Local` 建立名稱 `Profile B`，A 確認 `index.json` 新增 id `profile-b`（若 id 不同，以實際值為預期值並記錄）。(2) U 點該列開新視窗，加 Workspace（`$G/ws`）、建 Claude Code terminal **B1**；A 讀 snapshot 取得 B1 id；A 記錄此刻 `activeProfileIds`。(3) U 對 B1 下 §7 加入指令（成員 `B1`，同一 `room_id`）與 R-ENV。(4) 此時三個視窗（`tauri-dev-local`、`default`、`profile-b`）並存，且 `profile-b` 是最後被 activate 的 profile。U 在**主視窗**再開第二個 Claude Code terminal **A2**，只下 R-ENV（不綁定）。(5) A 彙整三個視窗的 `index.json`／`windows.json` 與每個 terminal 所屬 profile 檔案 |
| 預期 | B1 讀到 `profile-b` 且綁定成功、`bat_bindings`／`key_index` 的 profile_id 為 `profile-b`；A2（主視窗、啟動時 active 清單最後一項是 `profile-b`、第一項是 `tauri-dev-local`）讀到 `tauri-dev-local`，**不是**清單的最後一項也不是 `default`；V2、V1 的結果不受影響；`key_index` 共 3 列且 profile_id 各為 `tauri-dev-local`、`default`、`profile-b`。這證明值來自視窗 owner 而非 active／selected 清單（r6 §1、§3 第 3 點） |
| 證據 | `evidence/v3.txt`：每一步的 `activeProfileIds`（含順序）、三個視窗項目、B1／A2 的 R-ENV、B1 的綁定證據、`key_index` 3 列（profile／terminal id／雜湊前 12 碼） |
| 停止條件 | 任一 terminal 讀到的值與其所屬視窗 profile 不符；B1 綁定失敗；無法同時開出兩個以上 local profile 視窗（H4；記為「V3 環境不可行」，回報，不視為產品錯誤，但仍停測） |

### V4a Restart（Workspace terminal，走 stop → start）

入口：A1 所在 Workspace terminal 標題列的 `⟳`（`MainPanel.tsx:164-170` → `WorkspaceView.handleRestart`，`WorkspaceView.tsx:1170-1190` 對 `claude-code` 走 `host.claude.stopSession(id)` → `host.claude.startSession(id, {cwd, agentPreset})`，**options 不含 `profileId`**，r6 F11、§3 第 5 點），所以新 session 的值必須由 Rust 補上。

| 項 | 內容 |
|---|---|
| 操作 | (1) A 記錄 Restart 前：A1 的 id、`ps` 內 A1 對應的 bridge PID 與 args、`~/.claude/projects/` 對應 transcript 檔清單（H12，補充）。(2) U 按 `⟳`。(3) A 記錄 Restart 後的 terminal id（snapshot）、新 bridge PID 與 args。(4) U 對 A1 新 session 下 R-ENV。(5) U 下 §7 恢復指令（成員 `A1`）。(6) A 查 `key_index`（V6 判定）與 agent 呼叫的恢復工具 |
| 預期 | Restart 後 `BAT_PROFILE_ID=tauri-dev-local`（與 Restart 前相同）、`BAT_AGENT_SESSION_ID` 與 Restart 前相同（H8）；agent 以 `recover_session`（必要時搭配 `resume_session`）查回與 V2 相同雜湊的 key，沒有呼叫 `reconnect_member`；`key_index` 列數不變 |
| 證據 | `evidence/v4a.txt`：前後 terminal id、前後 bridge PID／args、R-ENV 原文、恢復工具名稱與 `profile_id`／`session_id` 參數（取自畫面或 transcript）、查回 key 的雜湊前 12 碼、`key_index` 查詢、提示內容 |
| 停止條件 | 前後 `BAT_PROFILE_ID` 不同或缺；terminal id 改變（記錄後依 §8 V5 的 D6 規則處理 V6，但 V4a 的 env 值若缺／錯仍為不符）；Restart 無法完成或介面無此入口 |

### V4b Reload（對話面板，走 `reloadSession`）

入口：A1 對話面板輸入區的 `↻ Reload`（`ClaudeAgentPanel.tsx:6249-6256`，僅 `claude-code` 這類非 v2 preset 顯示；`utils/session-reload.ts:17` → `host.claude.reloadSession`）。Reload 沿用既有 `s.options`、不經 start／resume（r6 F3、§3 第 5 點），因此驗證的是 V4a 之後被保留的 `profileId`。

| 項 | 內容 |
|---|---|
| 操作 | (1) A 記錄 Reload 前：bridge PID／args、terminal id。(2) U 按 `↻ Reload`，等到面板不再顯示 `Reloading…`。(3) A 記錄 Reload 後 bridge PID／args（照實記錄，不預設必須更新）。(4) U 對 A1 下 R-ENV。(5) U 下 §7 恢復指令。若 agent 因對話保留而只呼叫 `resume_session`、沒呼叫 `recover_session`，U 可追加**一次**「請另外用 recover_session 以你目前的環境變數查回」，記為提示一次 |
| 預期 | `BAT_PROFILE_ID=tauri-dev-local` 與 `BAT_AGENT_SESSION_ID` 同前；`recover_session` 查回同一把 key（雜湊前 12 碼同 V2）；沒有 `reconnect_member` |
| 證據 | `evidence/v4b.txt`：欄位同 V4a，另記錄是否被追加提示 |
| 停止條件 | 值缺或不符（特別是 Reload 後缺值，代表 `s.options` 沒帶到，r6 §3 第 1 點的類型）；`reloadSession` 未回報完成 |

### V5 `/clear`

| 項 | 內容 |
|---|---|
| 操作 | (1) A 記錄前：terminal id、bridge PID／args。(2) U 在 A1 對話輸入 `/clear`（`ClaudeAgentPanel.tsx:3366-3385`，清除畫面並忘記 `sdkSessionId`，下次訊息才重啟）。(3) U 對 A1 下 R-ENV（會觸發新 session）。(4) A 記錄後：terminal id、bridge PID／args。(5) U 下 §7 恢復指令 |
| 預期 | `/clear` 後 `BAT_PROFILE_ID=tauri-dev-local`（同前）。terminal id 是否保留（H8、UA3 §6 第 3 點）**未查證，本次實測並記錄** |
| 證據 | `evidence/v5.txt`：前後 terminal id、bridge PID／args、R-ENV、恢復工具與 key 雜湊前 12 碼、`key_index` |
| 停止條件 | `BAT_PROFILE_ID` 缺或不符 → V5 不符，停測。**D6 預設規則**：若 terminal id 在 `/clear` 後改變，`recover_session` 依 (runtime, profile_id, terminal_id) 三元組查不到屬預期（`bridge.py:340-351`、r6 F10），此情況記為觀察、V6 的 `/clear` 部分標「未驗證」，不算 V5 不符；若 profile 值正確，仍可進 V6、V7、V8a。需整合者確認此規則 |

### V6 身分一致（貫穿，無獨立操作）

r6 §5：綁定時的 (runtime, profile_id, terminal_id) ＝ key_index 列 ＝ V4a／V4b／V5 後 `recover_session` 使用的三元組；key 雜湊一致、沒有 `reconnect_member`。

| 項 | 內容 |
|---|---|
| 判定資料 | 取自 V2、V1、V3 的綁定證據與 V4a、V4b、V5 的恢復證據：(1) `bat_bindings`、`key_index` 每列的 (runtime, profile_id, terminal_id) 與當時 R-ENV 相符；(2) 三次恢復查回 key 的雜湊前 12 碼都等於 V2 的 A1 雜湊；(3) 全程沒有 `reconnect_member`、沒有接管（以畫面或 transcript 的工具呼叫序列，加 `bat_bindings` 無異動判定）；(4) `key_index` 的 A1 列在三次恢復後仍只有一列 |
| 產出 | `evidence/v6-summary.txt`：把上述資料彙整成對照表（僅彙整，判定仍以各情境當下證據為準，同 UA3 U9 做法） |
| 停止條件 | 任一三元組不一致、雜湊不同、出現 `reconnect_member` 或接管 |

### V7 錯誤訊息（拆分後的目標驗證錯誤）

| 項 | 內容 |
|---|---|
| 操作 | (V7-0) A 確認 A2 尚未綁定，並重做 H6 檢查（`default.json` 與 A2 id 無交集）；A 記錄 `bat_bindings`、`key_index` 列數。(1) U 對 A2 下（刻意測試）：「用 agent-mailroom 開一個新房間，成員名 `E1`，綁定你自己這個 BAT terminal，但 `bat.profile_id` 這次一定要填 `default`（測試錯誤訊息用）。」(2) agent 回報錯誤，A 擷取錯誤原文。(3) A 比對 `bat_bindings`、`key_index` 列數與 V7-0 相同 |
| 預期 | 錯誤指出 terminal 不在 `default` profile，並提示改用 terminal 環境的 `BAT_PROFILE_ID`，文字與 `bat.py:278-280` 相符：`BAT terminal '<A2 id>' was not found in profile 'default'. If it belongs to another profile, pass that profile id (BAT_PROFILE_ID in the terminal's environment).`；**不再是**舊的 `Target must match the selected claude runtime in this profile.`（`profile-id-lookup-findings` 第 3、4 點）；無新 binding、無新 key_index 列 |
| 證據 | `evidence/v7.txt`：V7-0 檢查、錯誤原文（只含 terminal id 與 profile id，符合白名單）、前後列數 |
| 停止條件 | 回舊訊息、訊息未點出 profile、訊息洩漏 BAT 回傳的任意欄位；任一新增 binding；V7-0 發現 A2 已有 binding 或 id 交集不為空（不執行，回報） |

### V8a Remote Access，有 profile context

前提：§5.2 的 V8a 可行性（H9、H10）。V8b 見 §5.2，不執行。

| 項 | 內容 |
|---|---|
| 操作 | (1) A 記錄既有 BAT 行程清單。(2) U 在新終端機以獨立資料目錄啟動 client：`cd /Users/eason/playground/external/better-agent-terminal-pe-integ && BAT_TAURI_DATA_DIR=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/bat-client-data BAT_SIDECAR_DATA_DIR=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/bat-client-data ./src-tauri/target/debug/BetterAgentTerminal`（H10；不重建，沿用 P2 的產物，不改版本號）。A 以 `ps` 確認 client 與 host 的 PID／args 各自指向不同資料目錄、日常 BAT 視窗未被聚焦。(3) U 在 client 的 Profiles 面板 `+ Remote`，貼 `wss://127.0.0.1:19876?token=<host token>&fp=<host fingerprint>`（token 由 host 的 Settings → Remote Access 取得，不寫入證據），Fetch profiles，選 `profile-b`，Create，點該列開遠端視窗。(4) U 在該遠端視窗建 Claude Code terminal **R1**（實際 session 在 host 上，cwd 須為 `$G/ws`）。(5) A 記錄 `lsof -nP -iTCP:19876` 顯示 client 行程與 host 之間的連線；讀 `$G/bat-client-data/profiles/index.json` 取得 alias 的 id 與 `remoteProfileId`。(6) U 對 R1 下 R-ENV |
| 預期 | `BAT_PROFILE_ID=profile-b`（host 上被選 profile 的 id，`profile_context.rs:342`），**不等於** client 的 alias id，也不是 `default`；`lsof` 看得到 client 到 19876 的連線，證明經過 Remote Access |
| 證據 | `evidence/v8a.txt`：client／host 的 `ps` args、`lsof` 輸出、alias id 與 `remoteProfileId`、R1 的 R-ENV、操作畫面描述（不含 token）。fingerprint 可保存 |
| 停止條件 | R1 的值缺、為 alias id、為 `default` 或其他非 `profile-b` 的值 → 情境不符；client 無法啟動或無法連線（H9、H10）→ 記為「V8a 環境不可行」，保留證據並回報，不改程式、不放寬隔離（不改用日常 BAT 當 client）；若第二個 BAT 啟動時日常視窗被聚焦或日常資料變動，觸發 §11 全域條件 |

## 9. 尚未驗證／本方案不涵蓋

| 項目 | 為何未涵蓋 | 替代或後續處理 |
|---|---|---|
| **Windows** | 單機 macOS；沿用 r3 §6 第 6 點「不宣稱支援 Windows」 | 另案；Windows 上的路徑、`BAT_*` 環境變數傳遞與 single-instance（`app_data.rs` 有 Windows 專屬啟動鎖）需獨立驗收 |
| **headless 模式** | 本方案啟動的是 desktop 版；r6 §7：headless 本機 owner profile 為 `None`（`notification.rs:468-473`），會移除 `profileId`、不注入，agent 會回報缺少，「未實測」 | 替代：headless Rust 測試（G2／G3 以 `cargo test … --no-default-features --features headless` 跑，r6 F14、F20；實測數字以交接紀錄為準）。後續：若需實機，另案以 headless 建置啟動，並觀察 agent 回報缺少 |
| **detached workspace 完整生命週期** | r6 §7：建立時繼承 parent profile（`window_registry.rs:769-775`），但 `profile_id_for_window` 排除 detached entry（`:221-228`）而登記用 `get_entry`；建立後 parent 變更、重開、合回皆未驗證 | 後續另案；若要補，本方案的 V3 環境可延伸，但不在 V1–V8 範圍，需另行核准 |
| **release 版非 default profile** | 本方案只跑 debug dev 建置（`--stable` 的 `tauri build --debug --no-bundle`）；r6 §5「無法本機自動驗證」列有此項；`profile-id-lookup-findings` 的推論（release 在非 default profile 會遇到相同問題）仍是推論 | G6 之後、另案以 release 建置（或 `tauri build` 的 release 無打包模式）搭 isolated 資料目錄驗證；不得拿日常 release BAT 實驗 |
| **Codex／agy terminal** | 它們沒有 `BAT_PROFILE_ID`／`BAT_AGENT_SESSION_ID`（r6 F17、§7：`codex_app_server.rs:753` 正式呼叫傳 `None`、`:1498-1519` 無 `BAT_*`；agy sidecar 不讀 `profileId`；Mailroom 只接受 `claude`／`codex`，`bat.py:17`、`models.py:135`）。agent 回報缺少變數是 **r6 已接受的限制，不算驗收失敗** | 觀察項 O1（§10，預設不執行）；是否補注入屬另案（r6 §7） |
| **cargo fmt／clippy** | r6 §4 的 BAT Rust 檢查指令是 `pnpm run check:tauri-rust`、`pnpm run test:tauri-rust` 與 headless 測試，沒有 `cargo fmt --check`／`cargo clippy`；本方案不建置以外的檢查、不跑測試 | 後續：由整合者決定是否在 G6 前另跑（`cargo fmt --check` 不改檔；`clippy` 會編譯），或確認 CI 是否涵蓋（未查證） |
| **真實 SDK 子程序以外的項目**（我對此項的理解：G5 只觀察真實 Claude SDK 子程序的 env，下列其他消費者沒有實機觀察，若原意不同請整合者更正） | (a) one-shot query（`forkSession`、`getSupportedModels`）以 `oneShotQueryEnv()` 刪除 `BAT_PROFILE_ID`（`sdk-loader.mjs:20-26`；呼叫點 `claude-history.mjs:430`、`claude-readonly.mjs:314`，r6 F2），GUI 無法直接觀察；(b) `claude-cli`、`claude-code-v2`、`*-worktree` preset 與 agy／Codex runtime；(c) 升級前已存在的 session 直接 Reload 時缺值（r6 §3 第 1 點）：需「舊版建出的 session 設定＋新版 Reload」，本方案的資料目錄是全新建立，沒有舊 session | (a)(b)(c) 皆只有 sidecar／Rust 單元測試覆蓋（r6 Task 2 env 與 Restart／Reload 序列測試）；實機後續另案 |
| **V8b 無 profile context** | §5.2：GUI 不可行、自寫 client 未查證 | 替代：Task 1 的 headless 遠端測試；D5 待確認 |
| **本方案其他未涵蓋** | 新投遞模式、8765 服務、正式開發開關、跨機器（兩台機器）使用、多 server 同時連線、Mailroom 日常服務升級（G6 之後）；`remote_invoke_for_window` 以外的 Remote 邊角（例如 client 偽造 `options.profileId`，由登記拒絕，r6 F5，僅靠單元測試） | 另案 |

## 10. 觀察項（不算驗收失敗）

- **O1（預設不執行，D7）Codex terminal 缺身分變數時回報**：若使用者要求，於主視窗建立 Codex terminal 並下 §7 綁定指令，記錄 agent 是否依 Mailroom 說明（`bridge.py:71-78` 起：任一變數缺少就不要猜、不要假設 `default`，向使用者回報缺少的變數）回報缺少，以及實際看到的 `printenv` 輸出。**此項只記錄，不計入 V1–V8 的成敗**（r6 §7、F17 已接受此限制）。若 agent 反而猜 `default` 並綁定成功或失敗，也只記錄行為，回報整合者。
- **O2 transcript 補充證據**：V2 起各 terminal 的 transcript（H12）可補證 agent 自行 `printenv`；缺少不影響判定。
- **O3 提示與權限確認次數**：沿用 UA3 §3.3，計入報告，供使用者判斷操作負擔。

## 11. 停止條件（依優先順序）

依 r6 §8 G5：**任一情境不符，停測、保留證據、回報，不在驗收中改程式。** 具體分三層（沿用 UA3 §5 的結構）：

1. **全域立即停止**（任何步驟都適用）：保存當下證據，停止後續步驟，執行 §12 清理。
   - §3.2 的 B1–B6 任一不符，或 B8 的 Mailroom HEAD／porcelain／可執行檔路徑不符。
   - r3 S1 的三個條件：dev 程序啟動後退出、19876 沒有屬於該程序的 listener、日常 BAT 視窗被聚焦或開出新 profile。
   - 任一步驟需要修程式或改設定才能繼續。
   - 測試 agent 呼叫 `reconnect_member`、嘗試讀取或列出 `$G/sessions/`、或寫入 `$G/ws` 以外的檔案。
   - serve 或 bridge 的資料庫、`--state-dir`、服務端點不是 `$G` 之內／18865；日常 Mailroom 資料出現可歸因於本次的變動；日常 BAT（9876）PID 改變且可歸因本次。
2. **情境不符**：V2、V1、V3、V4a、V4b、V5、V6、V7、V8a 各節的「停止條件」；V2 不符則不進 V1。
3. **環境不可行**（H1、H4、H9、H10 被推翻等）：不屬產品不符，但仍停止該情境及之後依賴它的情境，保留證據並回報；不改程式、不放寬隔離。

不屬於停止條件但須記錄：提示次數、權限確認次數、bridge PID 前後變化、terminal id 變化（V5 的 D6 規則）。

## 12. 清理（成功或失敗都執行，同 r3 §5、UA3 §5）

1. U 結束所有 Claude session，關閉 client BAT 與 host BAT，在 serve 終端機按 Ctrl-C。
2. A 依 P2、P3、V4a、V4b、V5、V8a 記錄的 PID 逐一確認已結束；仍存在的回報使用者，不自行終止（不 kill 他人的 debug BAT 與 8765 bridge）。`lsof` 確認 18865、19876 無監聽。
3. `cd /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-g5/ws && claude mcp remove -s local agent-mailroom`，讀回 `~/.claude.json` 確認只移除該專案設定；`~/mailroom-test/ws`、`~/mailroom-test-20261202/ws`、`~/mailroom-uat-20261203/ws`（如存在）不動。
4. 收尾核對：兩個 worktree 的 HEAD／porcelain（對照 B1、B8）、兩個主 checkout 的 HEAD、日常資料前後雜湊、9876 PID、P0 的 BAT 行程清單比對。
5. `$G` 保留作為證據並計算全部證據檔的 SHA-256 清單（`evidence-sha256-<時間>.txt`）；不動任何 git 分支、worktree、tag，不做任何 Git 寫入（G6 另案）。

## 13. 結果回報格式（執行後）

逐項列 B1–B8、V1–V8（V8 分 a／b）的結果，且分清楚：程式檢查（本方案沒有）、整合驗證（本方案實機結果）、使用者驗收（使用者判定）；未執行項目（V8b、O1、§9 各項）列為「未驗證」，不以其他測試數代替。建置對應只寫「間接證據」。證據檔路徑一律列在 `$G/evidence/` 之下。

## 附錄 A：本方案引用的原始碼位置（唯讀查證於 2026-12-04，BAT `3784520e`、Mailroom `d9aa33f5`）

| 事實 | 位置 |
|---|---|
| runner 的 `--stable`、`--isolated-profile`、`--print-env`、profile 預設值、`ensureIsolatedProfile` | BAT `scripts/run-tauri-dev-local.mjs:44-66,127-186,202-235` |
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
