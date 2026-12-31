# Pi Coding Agent 整合規劃書

> 狀態：**規劃定稿（待 Phase 0 真機 Spike 鎖定最終 wire schema）**
> 目標位置：`plans/pi-agent-integration-plan.md`
> 適用對象：Better Agent Terminal（BAT）架構師與實作工程師
> 參考範本：`agy`（`node-sidecar/src/runtimes/agy-acp.mjs` + `node-sidecar/src/handlers/agy.mjs` + `AgyAgentPanel.tsx` + `5b0a8b00` Remote preset preservation）

---

## 1. 目標與戰略定位（Goal & Strategic Framing）

### 1.1 為何整合 Pi Coding Agent

[Pi Coding Agent](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent)（npm 套件 `@mariozechner/pi-coding-agent` / `@earendil-works/pi-coding-agent`，執行檔 `pi` CLI）是一個以極簡核心、多模型供應商切換與本地可程式化擴充著稱的終端程式設計代理。將 Pi 納入 BAT 的目的，是補齊現有三大主力代理（Claude、Codex、Antigravity）未覆蓋的工作流象限，讓使用者在同一個多工作區終端聚合介面中管理 Pi session（含標準工作區、Git Worktree 隔離與遠端 Host 連線）。

### 1.2 與既有 Claude / Codex / Antigravity 的定位差異

| 維度 | Claude Agent (`claude-code`) | Codex Agent (`codex-agent`) | Antigravity (`agy-agent`) | Pi Coding Agent (`pi-agent`) |
| :--- | :--- | :--- | :--- | :--- |
| **核心優勢** | Anthropic 原生生態、Subagent / Task Tree、Hook 與 Subscription/API 雙軌 | OpenAI Codex app-server、高密度 diff 與 sandbox policy 控制 | Google Antigravity CLI (`agy acp --stdio`)、Gemini / 3P 模型雙組額度 | **跨 Provider 自由切換**、極簡核心與開放擴充系統 |
| **模型來源** | Anthropic（固定家族） | OpenAI（與實驗性 Fugu/Sakana） | Antigravity 託管模型群 | **Multi-provider**（`provider/model`：Anthropic、OpenAI、Google、OpenRouter、Bedrock、Ollama / 本地相容端點等） |
| **認證與費用** | BAT 託管或本機 Claude CLI 憑證 | 本機 Codex CLI 登入 | 本機 `agy` CLI 登入與 macOS Keychain | **完全複用本機 `pi` CLI 認證與 auth storage**（API keys / OAuth / provider config），BAT 不自建 OAuth 流程 |
| **擴充能力** | Claude Plugins / MCP / Hooks | Codex Config / MCP | Antigravity CLI 內建工具與 MCP | **Pi Extensions / Skills / Prompt Templates / Custom Tools**（本機 `~/.pi/agent/` 與專案 `.pi/` 直接生效） |
| **BAT 整合模式** | Node Sidecar（Anthropic SDK） | Node Sidecar（`codex app-server` JSON-RPC） | Node Sidecar（`agy acp --stdio` JSON-RPC 2.0） | Node Sidecar（`pi --mode rpc` JSONL over stdin/stdout）+ 選配 `pi-cli` PTY |

**戰略原則（對齊 `CLAUDE.md` 與既有設計哲學）**：
1. **零回歸（Zero Regressions）**：不更動 Claude / Codex / Antigravity 的既有行為、IPC payload 或儲存格式。
2. **IPC 只增不改（Additive-only）**：Sidecar 內部對接 Pi RPC，對外轉譯為既有 `claude:*` 事件與 `claude.*` handler 契約，避免破壞遠端協定與前端事件管線。
3. **Host-Owned State**：遠端模式下 session、worktree、preset 與 transcript 狀態由 Host（Rust + Sidecar）持有，Renderer 僅做呈現與指令發送。
4. **誠實呈現能力邊界**：不在 UI 上假造 Pi 不提供的資料（例如跨 provider 的 5h/7d 額度條、未掛載權限 hook 時的假性逐次詢問）。

---

## 2. 架構方案比較與選型

### 2.1 三種候選架構比較

| 比較項目 | 方案 A：Node Sidecar + `pi --mode rpc`（**推薦主方案**） | 方案 B：純 PTY CLI (`pi-cli`) | 方案 C：內嵌 TypeScript SDK (`createAgentSession`) |
| :--- | :--- | :--- | :--- |
| **傳輸與執行模式** | Sidecar spawn 本機 `pi --mode rpc`，以 JSONL 走 `stdin`/`stdout` | xterm.js 直接綁定 PTY 執行互動式 `pi` | Node Sidecar 直接 `import` Pi SDK 套件在同進程跑 agent loop |
| **結構化面板（訊息/工具/思考）** | 完整支援（串流文字、thinking、toolCall、toolResult、usage、model/thinking 切換） | 無結構化訊息列、無獨立權限/模型狀態列（僅原始 TUI） | 完整支援 |
| **本機 Pi 版本與擴充生態** | **100% 與使用者本機 `pi` 版本、extensions、skills、auth 同步** | 100% 同步 | **高風險脫鉤**：隨 BAT bundle 鎖死版本，可能與使用者 `~/.pi/agent/` 擴充 API 不相容 |
| **Sidecar Bundle 體積與相依** | **零額外 npm 相依**（純 Node 內建模組 `node:child_process` 搭配自建嚴格 LF `0x0A` 切幀緩衝） | 零 sidecar 相依 | **顯著膨脹**：需將整套 `@mariozechner/pi-coding-agent` 及其多 provider SDK/原生相依打包進 `node-sidecar/dist/server.mjs`，衝擊 `check-tauri-resources.mjs` 與 `prune-node-sidecar-modules.mjs` 上限 |
| **隔離與穩定性** | 子程序崩潰不拖垮整支 Node sidecar；可獨立超時、abort、respawn | 子程序獨立 | SDK 異常或全域 state 污染可能影響同進程 `claude` / `codex` / `agy` session |
| **跨平台與遠端模式支援** | 可直接複用 `claude-session.mjs` / `claude-send.mjs` / `remote_server.rs` 路由 | 可當作純終端 PTY 使用 | 需額外包裝大量 provider env 與檔案相依 |

### 2.2 選型結論

1. **主方案採用方案 A（`pi --mode rpc` via Node Sidecar）**：
   - 結構上完全比照 `node-sidecar/src/runtimes/agy-acp.mjs` + `node-sidecar/src/handlers/agy.mjs` 的成功模式：
     - `runtimes/pi-rpc.mjs`：純 Node 內建模組實作 JSONL RPC transport、binary 探索、環境隔離與 stderr tail buffer。
     - `handlers/pi.mjs`：實作 `pi-agent` / `pi-agent-worktree` session 生命週期、RPC 指令排程與 `claude:*` 事件轉譯。
   - **為何不選方案 C（內嵌 SDK）**：
     - BAT 的 `node-sidecar/dist/server.mjs` 透過 esbuild 打包（見 `scripts/build-node-sidecar.mjs` 與 `tests/tauri-sidecar-minimal-modules.test.mjs`），且 Tauri 輕量／全量打包對檔案數與體積有嚴格守門（`verify:tauri-resources:lightweight` 限 50 檔 / 10 MB；`all-in-one` 限 7000 檔 / 950 MB）。內嵌 Pi SDK 會引入大量 provider client 套件與頻繁變動的版本耦合，導致使用者本機裝的 Pi extension 與 BAT 內嵌版本衝突。
2. **選配方案 B（`pi-cli` PTY preset）作為 Phase 1 先行切入點與終端逃生門**：
   - 與 `claude-cli`、`codex-cli`、`agy-cli` 對稱，提供 `pi-cli`（`backend: 'pty'`）讓重度 Pi TUI 使用者能直接操作原生終端，並在結構化 RPC 尚未就緒或發生協議漂移時作為 fallback。

```text
Renderer (PiAgentPanel.tsx)
  │  host.claude.* (startSession / sendMessage / interruptTurn / setModel / setEffort / ...)
  ▼
Tauri Rust Host (commands/claude.rs ClaudeRuntimeRouter + remote_server.rs)
  │  routes_to_pi() -> sidecar JSON-RPC
  ▼
Node Sidecar (claude-session.mjs / claude-send.mjs / claude-readonly.mjs / claude-permission.mjs)
  │  delegates to handlers/pi.mjs + runtimes/pi-rpc.mjs
  ▼
Subprocess: `pi --mode rpc --provider ... --model ... --session-dir ...`
  │  stdin:  JSONL commands (prompt, steer, follow_up, abort, set_model, ...)
  │  stdout: JSONL events   (message_update, tool_execution_*, turn_end, agent_end, agent_settled, extension_ui_request, ...)
  ▼
Sidecar translates to BAT `claude:*` events -> Rust event bridge -> Renderer / Remote Clients
```

---

## 3. Pi RPC 協定與 BAT `claude:*` IPC 契約對映表

> [!IMPORTANT]
> 截至撰寫本規劃書時，本機尚未安裝 `pi` CLI（`which pi` 未找到）。下表中屬於 Pi 實際 wire JSON 欄位的細節均須在 **Phase 0 真機 Spike** 安裝真實 `pi` 套件後實測驗證，凡標註 `[Phase 0 實機鎖定]` 者，在實機抓包確認前不得寫死於生產邏輯或測試斷言中。

### 3.1 子程序啟動與環境隔離

1. **啟動命令與旗標設計**：
   - 基本形式：`pi --mode rpc`
   - 依 session 設定附加參數：
     - `--provider <provider>` 與 `--model <model>`（或依 `pi` 實際支援接受 `provider/model`；`[Phase 0 實機鎖定]`）
     - `--session-dir <dir>`：指定 session 目錄，或使用預設 `~/.pi/agent/sessions/`；若為無持久化實驗/一次性探索則考慮 `--no-session`
     - `--tools <comma-separated-list>`：用於唯讀／規劃模式（例如 `plan` 模式傳 `read,grep,find,ls`；`[Phase 0 實機鎖定]` 實際內建工具名稱）
     - **禁止傳入 `@file` CLI 位置參數**：`pi` 的 `@file` 參數屬於單次/互動提示詞載入語法，RPC 模式下所有使用者訊息與檔案參考一律經由 `stdin` JSONL `prompt` 指令傳送，避免與 `--mode rpc` 啟動參數衝突。
2. **Binary 探索順序（比照 `agy-acp.mjs` `resolveAgyBinary` 與 `runtime.rs` `agy_candidates`）**：
   - 第一優先（顯式環境覆寫）：`BAT_SIDECAR_PI_BIN` → `BAT_PI_PATH`（若設定但不存在或不可執行，直接明確報錯，不靜默 fallback）。
   - 第二優先：使用者本機 `~/.local/bin/pi`。
   - 第三優先：`PATH` 環境變數逐目錄搜尋（Windows 支援 `.cmd` / `.exe` / `.bat`；macOS/Linux 檢查可執行權限）。
   - 第四優先（常見全域套件管理員與套件庫路徑）：
     - macOS/Linux：`/opt/homebrew/bin/pi`、`/usr/local/bin/pi`、`~/.npm-global/bin/pi`、`~/.local/share/pnpm/pi`（`PNPM_HOME`）
     - Windows：`%APPDATA%\npm\pi.cmd`、`%LOCALAPPDATA%\pnpm\pi.cmd`
3. **環境變數清理（`buildPiEnv`）**：
   - **保留**：`HOME`、`USERPROFILE`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME`、`PATH`、macOS Keychain/SSH context，以及各 LLM Provider API Keys（`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`、`OPENROUTER_API_KEY` 等）與本機 `~/.pi/agent/` auth storage 讀取所需環境。
   - **隔離**：移除 BAT 內部私有或父進程遺留可能污染子進程的變數（如 `BAT_*` 測試注入視需要過濾，以及已知會覆寫子程序 session 行為的 `PI_*` 變數；`[Phase 0 實機鎖定]` 須確認 `pi` 讀取哪些 `PI_*` 環境變數，例如是否需保留 `PI_CODING_AGENT_DIR` 供使用者自訂設定目錄，僅剝離 session-scoped 覆寫變數）。
   - **Stdio 紀律與嚴格 LF（`0x0A`）切幀**：與 `agy-acp.mjs` 相同，必須設定 `stdio: ['pipe', 'pipe', 'pipe']`。依 Pi RPC 官方規範，JSONL 幀**必須嚴格只依 ASCII LF（`0x0A` / `\n`）切割**：`pi-rpc.mjs` 應自行累積原始 `Buffer` / UTF-8 資料塊（chunks），僅依 `0x0A` 切出完整行，並僅在 Windows CRLF 時剝除單一尾端 `\r`（`0x0D`）。**嚴禁使用會同時依 Unicode `U+2028`（Line Separator）、`U+2029`（Paragraph Separator）或單獨 `\r` 斷行的列讀取器**，以免將含有 Unicode 行分隔符的合法 JSONL payload 切碎。若收到非 JSON 行（如套件升級提示或擴充意外 `console.log`），記為 warning log（保留 stderr/stdout tail buffer `8192` bytes 供錯誤診斷），絕不讓 single malformed line 導致 parser crash。

### 3.2 指令對映表（BAT `claude.*` → Pi RPC `stdin` JSONL）

| BAT Sidecar / Host API | 觸發時機 | Pi RPC `stdin` 指令 (`type`) | Payload 設計與備註 |
| :--- | :--- | :--- | :--- |
| `claude.startSession` | 建立 `pi-agent` / `pi-agent-worktree` 分頁 | Spawn `pi --mode rpc ...` + `get_state` + `get_available_models` | 啟動後立即查詢 state 與可用模型快取；emit `claude:status` |
| `claude.sendMessage`（空閒時） | 使用者送出新訊息 | `prompt` | `{ id, type: "prompt", message, images? }`（`[Phase 0 實機鎖定]` 圖片欄位格式） |
| `claude.sendMessage`（turn 進行中） | 使用者在 turn 尚未結束時送出導引／追問 | `steer` 或 `follow_up` | 預設對應：即時導引（mid-turn interruption/redirect）走 `steer`；若選項指定排隊於 turn 結束後執行則走 `follow_up`（`[Phase 0 實機鎖定]` `streamingBehavior` 規則） |
| `claude.interruptTurn` / `claude.abortSession` | 按下 Stop / Esc 或中止 session | `abort` | `{ id, type: "abort" }`；若超時（如 3s）未收到 turn 結束則 SIGTERM → SIGKILL 並清理 pending queue |
| `claude.setModel` | 使用者在面板切換模型 | `set_model` | 將 `provider/model` 拆為 `{ provider, modelId }` 送出 `{ id, type: "set_model", provider, modelId }`（`[Phase 0 實機鎖定]`） |
| `claude.setEffort` | 使用者在面板切換 thinking level | `set_thinking_level` | `{ id, type: "set_thinking_level", level }`（如 `off`/`minimal`/`low`/`medium`/`high`/`xhigh` 對映） |
| `claude.getSessionState` / `claude.getSessionMeta` | Renderer 切換回來 / 重連 sync | `get_state` | 回傳 `{ model, thinkingLevel, isStreaming, sessionFile, sessionId, messageCount }` 與 sidecar 暫存 `messages` |
| `claude.getSupportedModels` | 開啟模型選單 / 設定頁 | `get_available_models` | 回傳本機已設定認證的可用模型清單，轉成 BAT `ModelInfo[]`（`value: "provider/model"`） |
| `claude.resetSession` | 使用者清空對話重開 | `new_session` | `{ id, type: "new_session", parentSession? }`；成功後清空 `messages` 並發送 `claude:session-reset` 與更新 `claude:status` |
| `claude.resumeSession` | 恢復歷史 session 或重開應用程式 | `switch_session` | `{ id, type: "switch_session", sessionPath }`；若該 `pi` process 未啟動則先 spawn 再 `switch_session`，並重放歷史至 `claude:history` |
| `claude.resolveAskUser` / 確認回覆 | 使用者回覆 extension UI 提示 | `extension_ui_response` | `{ type: "extension_ui_response", id, value? / confirmed? / cancelled? }` |

> **註**：`claude.sendMessage` 同步維持既有的非同步 ack 契約（`{ ok: true, accepted: true }`），實際結果透過事件串流回報；若 Pi RPC 支援 optional command `id` 回應 `{ type: "response", id, command, success, data, error }`，Sidecar 應建立 pending request map（含超時保護）以精準捕捉 `set_model` / `switch_session` / `get_available_models` 失敗原因。

### 3.3 事件對映表（Pi RPC `stdout` JSONL → BAT `claude:*`）

| Pi RPC `stdout` 事件 | 子型態 / 關鍵欄位 | BAT `claude:*` 事件 | Payload 轉譯與生命週期規則 |
| :--- | :--- | :--- | :--- |
| `response` | `command`, `success`, `data`, `error` | 內部 RPC resolve / `claude:error` | 若為控制指令（`set_model` 等）失敗則發出 `claude:error` 並更新狀態；不直接當作對話氣泡 |
| `agent_start` / `turn_start` | — | `claude:status` | 標記 `streaming: true`、重置 per-turn 累計器、記錄 turn start timestamp（供 latency/duration 統計） |
| `message_start` | `message.role` | 內部狀態準備 | 區分 `user` / `assistant` / `toolResult`；若為 `assistant`，準備新訊息槽位 |
| `message_update` | `assistantMessageEvent` (`text_delta`, `thinking_delta`, `text_end`, `thinking_end`, `toolcall_*`) | `claude:stream` / `claude:message` | `text_delta` → `claude:stream` (`{ text: delta }`)；`thinking_delta` → `claude:stream` (`{ thinking: delta }`)；若同一 turn 有多段 text/thinking，於段落完成或 `message_end` 寫入 `claude:message` |
| `message_end` | `message`（含 `content`, `usage`, `model`, `provider`） | `claude:message` / `claude:status` | 清空 `streamingText` / `streamingThinking` 緩衝、補齊完整 assistant/user block、抽取 `message.usage` 更新 session token 與 cost |
| `tool_execution_start` | **`toolCallId`**, `toolName`, `args` | `claude:tool-use` | **強制優先以官方事件自帶之 `toolCallId` 作為工具呼叫主鍵**（`id = event.toolCallId`），建立 `{ id, name: toolName, input: args, status: 'running' }`；僅於實機罕見缺少 `toolCallId` 時，以單調遞增序號配對 FIFO stack 產生穩定 fallback ID（如 `pi-tool-<turnId>-<seq>`） |
| `tool_execution_update` | **`toolCallId`**, `toolName`, `partialResult` | `claude:tool-result`（streaming preview） | 依同一 `toolCallId` 更新進行中工具的局部輸出（如長 bash output 截斷預覽），不將狀態標為完成 |
| `tool_execution_end` | **`toolCallId`**, `toolName`, `result`, `isError` | `claude:tool-result` | 依同一 `toolCallId` 完成工具卡片：`{ id: toolCallId, result, isError: Boolean(isError), status: isError ? 'error' : 'completed' }`；並清理 active tool tracking |
| `turn_end` | `message`, `toolResults?` | `claude:status` / 中繼 `claude:message` flush | 代表單次 assistant 回應與其工具執行批次結束（**在多步 tool loop 中並非整個使用者 turn 結束**）。僅 flush／更新單輪訊息與 token/usage 中繼統計（`claude:status`），**絕不發射 `claude:turn-end` 或最終 `claude:result`** |
| `agent_end` | `messages`, `error?` | 內部 run 結束紀錄（僅作版本門控 fallback） | 代表單次底層 agent run 結束（若後續仍有 auto-retry、compaction recovery 或排隊的 `steer` / `follow_up` 工作則尚未真正結束）。記錄該次 run 結束狀態與 `messages` / `error?`；**僅當 Phase 0 鎖定之目標 Pi 版本不支援發射 `agent_settled` 時，才可依版本門控規則作為 fallback 完成訊號** |
| `agent_settled` | `messages?`, `usage?`, `error?`, `aborted?` | `claude:result` + `claude:turn-end` | **正式 Turn 完成事件（Canonical Trigger）**：所有 auto-retry、compaction recovery 與排隊工作皆已收斂且不再繼續。彙總整體 `usage`（input / output / cacheRead / cacheWrite / cost）送出 `claude:result`，接著送出 `claude:turn-end`（`{ reason: aborted ? 'aborted' : errored ? 'error' : 'completed', sdkSessionId, turnId }`） |
| `auto_compaction_start` / `end` | `reason`, `aborted`, `willRetry` | `claude:status` / `claude:stream` | 於系統訊息或狀態列提示 context compaction 進行中與完成，避免使用者誤以為卡死 |
| `extension_ui_request` | `id`, `method` (`select`/`confirm`/`input`/`editor`/`notify`/`setStatus`/`setWorkingMessage`), `title`, `options`, `message` | `claude:ask-user` / `claude:permission-request` / `claude:status` | 1) 互動式請求（`confirm`/`select`/`input`/`editor`）先判斷是否為 BAT 權限橋接擴充發起，若是則轉 `claude:permission-request`（或依 `permissionMode` 自動答覆）；其餘互動提示轉 `claude:ask-user` 並等使用者回覆後送出 `extension_ui_response`。<br>2) 非阻塞通知（`notify`/`setStatus`/`setWorkingMessage`）轉為系統通知或 `claude:status` |

> **Turn 生命週期規則（`turn_end` → `agent_end` → `agent_settled`）**：依 Pi 官方 JSON 事件模型，`turn_end`（單步 LLM＋工具批次）、`agent_end`（單次底層 run）與 `agent_settled`（含 auto-retry、compaction recovery 與 queued steering/follow-up 在內的完全收斂）為三個不同層級。Sidecar 必須以 `agent_settled` 作為 `claude:result` + `claude:turn-end` 的標準觸發點；`agent_end` 僅能於版本探測明確確認目標鎖定版本不會發射 `agent_settled` 時，依版本門控旗標降級補發完成事件。

---

## 4. 核心邊界與產品規則（重點防雷）

### 4.1 權限與工具模型差異（Pi vs Claude/Agy）

Pi 的原生工具模型以「本機信任執行（或透過 `--tools` 限制可用工具集合）」為預設哲學，**原生並不具備類似 Claude Agent SDK `canUseTool` 或 ACP `session/request_permission` 的逐次工具攔截協定**（除非載入特定的 Pi extension 監聽 `tool_call` 事件並透過 `extension_ui_request` 詢問使用者）。

因此 BAT 的 `permissionMode`（`PERMISSION_MODES` 定義於 `renderer/src/utils/permission-modes.ts:7-15`）對映必須採**誠實、可預期、不虛假承諾**的雙層策略：

1. **基礎對映（不依賴額外 extension 即可運作）**：
   - `bypassPermissions` / `auto` / `dontAsk`：啟動 `pi --mode rpc` 時不加限制（或使用使用者預設工具集）；若收到 extension 主動發出的 `extension_ui_request` (`confirm`)：
     - `bypassPermissions` → 自動回覆 `confirmed: true`（受 `settingsStore.getSettings().allowBypassPermissions` 控制，未開啟時循環切換需過濾 `bypassPermissions` 與 `bypassPlan`，比照 `AgyAgentPanel.tsx:2563-2584` 規範）。
     - `dontAsk` → 自動回覆 `confirmed: false` / `cancelled: true`。
   - `plan` / `bypassPlan`：啟動／重啟 session 時附加唯讀工具白名單 `--tools read,grep,find,ls`（`[Phase 0 實機鎖定]` 確認確切內建工具名稱與是否支援動態切換，若需重啟才能變更 `--tools`，比照 `agy` 採取安全 respawn + `switch_session`）。
   - `default` / `acceptEdits`：
     - **階段一（無注入 hook）**：在 UI Tooltip 與模式選單中明確標示「Pi 原生模式不支援逐次工具確認（除非目標 extension 自行呼叫 UI 確認），`plan` 模式透過 `--tools` 限制為唯讀工具」。
     - **階段二（選配 BAT Permission Extension，可於 Phase 3+ 實作）**：於 sidecar 暫存目錄產生輕量 `.ts/.js` Pi extension（透過 `-e <path>` 掛載），攔截 `tool_call` 並發送特定前綴的 `extension_ui_request`，由 sidecar 橋接到 `claude:permission-request` 與 `claude:permission-resolved`，此時 `default` / `acceptEdits`（`ACCEPT_EDITS_AUTO_APPROVED_TOOLS` 自動放行讀寫、bash 需確認）才可達成真正的逐次批准。
2. **嚴禁事項**：禁止在未掛載攔截機制的情況下，於 UI 宣稱 `default` 模式會攔截每次 `bash` 或 `write` 操作。
3. **權限語意簽核關卡（Sign-off Gate）**：在實作不掛載自訂攔截式 Pi permission extension 的 `default` / `dontAsk` 模式之前，**必須先取得使用者明確簽核（explicit user sign-off）**，確認接受較窄的原生工具限制語意（僅依 `--tools` 過濾與擴充自主發起之 `extension_ui_request`），而非 Claude/Agy 等級的逐次工具呼叫核准。

### 4.2 Worktree 支援（`pi-agent` 與 `pi-agent-worktree`）

- 完整複用既有 `worktree.mjs` + `src-tauri/src/commands/claude.rs`（`is_worktree_agent_preset_options`、`prepare_worktree_options_sync`、`finish_pi_worktree_cleanup_sync`）+ `bat-git/src/worktree.rs`。
- 在 `claude.rs`、`remote_server.rs` 與 `claude-session.mjs` 中將 `pi-agent-worktree` 納入與 `agy-agent-worktree` 完全相同的生命週期：
  1. `startSession` 前由 Rust 同步準備 Git worktree（驗證 `cwd` 為有效 git repo、建立隔離目錄與 `bat/worktree-<id>` 分支），寫入 `options.worktreePath` 與 `options.worktreeBranch`。
  2. Sidecar `applyWorktreeOptions` 驗證 `existsSync(options.worktreePath)` 後才將 `pi --mode rpc` 的 `cwd` 指向 `worktreePath`（嚴禁靜默退回主 repo `cwd`）。
  3. 發射 `claude:worktree-info` 供 UI 顯示分支狀態；關閉／清理分頁時支援 `claude.getWorktreeStatus` 與 `claude.cleanupWorktree`。

### 4.3 Session Persistence 與 Resume

- **儲存與探索**：Pi 將 session 寫入本機 JSONL 檔案（預設位於 `~/.pi/agent/sessions/` 依專案路徑分類之子目錄，或由 `--session-dir` 指定；`[Phase 0 實機鎖定]` 目錄編碼與檔頭 schema）。
- **`claude_list_sessions` (`agentKind: 'pi'`)**：
  - 在 `node-sidecar/src/handlers/pi.mjs` 實作 `listPiSessions(cwd)`：掃描對應工作目錄之 Pi session 檔案，讀取檔頭與最後幾行提取 `sessionId`、首則 user prompt 預覽、建立時間、最後修改時間與 model。
  - 在 `src-tauri/src/commands/claude.rs` 與 `remote_server.rs` 放行 `agentKind == "pi"` 至 sidecar，空/空白 `cwd` 直接回傳 `[]`。
- **Resume 與 Stale Session 恢復**：
  - Live resume（`clientResume`）：若 sidecar 記憶體尚持有該 session（如視窗重連或遠端切換），直接重送 `claude:history` 與 `claude:status`，不重啟進程。
  - Cold resume（`resumeSession`）：啟動 `pi --mode rpc` 後執行 `switch_session` 指向目標 `sessionPath`，再呼叫 `get_state` / 讀取 session JSONL 重建 `claude:history`。
  - Stale resume（找不到對應 `sessionPath` 或檔案損毀）：發射 `claude:status`（`sdkSessionId: null`）並回報可理解的降級訊息，允許使用者直接在原分頁開新對話，避免無限卡死在 `claude:resume-loading: true`。

### 4.4 Multi-Provider Model & Thinking Level

- **雙段模型格式**：以 `<provider>/<modelId>` 作為 BAT 內部統一的 `model` 值（例如 `anthropic/claude-sonnet-4-5`、`openai/gpt-5.4`、`google/gemini-2.5-pro`、`openrouter/...`），對應 `renderer/src/utils/pi-models.ts` 的 `splitPiModelSelection()` 與 `displayNameForPiModel()`。
- **動態探索優先**：與 Antigravity 靜態目錄不同，Pi 的可用模型取決於使用者本機已設定的 API keys / auth storage / `models.json`。因此：
  - `pi-models.ts` 僅放常見建議與 fallback 顯示資訊（如預設 context window 與名稱格式化），**權威可用清單由 sidecar 呼叫 Pi RPC `get_available_models` 動態取得**（經 `claude.getSupportedModels` 回傳）。
  - 當尚未啟動 session（例如開啟 `SettingsPanel`）時，sidecar 可提供短暫 one-shot query 或 fallback 讀取組態／快取；若無可用模型，允許使用者於設定頁以自訂輸入模式（對照 `defaultAgyModelCustom`）填寫 `provider/model`。
- **Thinking Level（`effort`）**：
  - 定義 `PI_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const`（`[Phase 0 實機鎖定]` 確認目標 `pi` 版本支援清單）。
  - 在 `AppSettings`（`renderer/src/types/index.ts`）與 `settings-store.ts` 新增 `defaultPiModel`、`defaultPiModelCustom`、`defaultPiEffort` 及其 setters 與 `load()` sanitization，並在 `agent-profiles.ts` 加入 `getPiAgentParamDefinitions()` 支援 `effortLevel` per-tab 參數。

### 4.5 Remote Mode Host-Owned State（`5b0a8b00` 教訓與必改點）

依據 `CLAUDE.md` 的 Remote State Ownership 原則以及 commit `5b0a8b00`（`fix(remote): preserve Antigravity and unknown agent presets across remote sync`）的實際踩坑經驗，新增 `pi-agent` / `pi-agent-worktree` 時**必須**同步處理以下四處，否則遠端 client 同步視窗快照時會將 `pi-agent` 洗白為空白或錯誤落入 `ClaudeAgentPanel`：

1. **`src-tauri/crates/bat-app-storage/src/window_snapshot.rs`**：
   - `preserve_terminal_agent_presets`：確保遠端舊版 client 略過或送出空 `agentPreset` 時保留 Host 持有的 `pi-agent` / `pi-agent-worktree`（此機制已泛化，需加測試鎖定 `pi-agent`）。
   - `apply_terminal_runtime_meta`：將 `pi-agent` / `pi-agent-worktree` 納入 `effort` → `agentParams.effortLevel`（以及若有 `pi` model/thinking 持久化欄位時）的寫入白名單，且不得洗掉其他 `agentParams`。
2. **`renderer/src/utils/agent-panel-kind.ts`**：
   - `AgentPanelKind` 擴充 `'pi'`（`'codex' | 'agy' | 'pi' | 'claude-sdk' | 'claude-cli' | 'unsupported' | 'terminal'`）。
   - `isSdkPanelKind` 納入 `kind === 'pi'`；`resolvePanelKind` 在 `isPiAgentPreset(preset)` 時回傳 `'pi'`（順序在 `unsupported` 之後、Generic Terminal 之前）；`shouldSkipPtyCreation` 因 `kind !== 'terminal'` 自動跳過通用 shell PTY 建立。
   - **關鍵**：若遠端連線連到較新的 Host（或舊版 client 收到 `pi-agent`），`unsupportedAgentPreset` 機制可避免誤落入 `ClaudeAgentPanel`。
3. **`src-tauri/src/remote_server.rs`**：
   - 新增 `is_pi_for_remote`（比照 `is_agy_for_remote` `L2894`），並讓 `invoke_rust_for_remote` 在 `claude:start-session`、`claude:resume-session`、`claude:client-resume`、`claude:reload-session`、`claude:reset-session`、`claude:stop-session`、`claude:abort-session`、`claude:send-message`、`claude:interrupt-turn`、`claude:set-model`、`claude:set-effort`、`claude:set-permission-mode`、`claude:get-supported-models`、`claude:get-supported-efforts`、`claude:get-supported-commands`、`claude:get-account-info`、`claude:list-sessions`、`claude:cleanup-worktree`、`claude:get-worktree-status` 與 `claude:resolve-ask-user` / `claude:resolve-permission` 均正確委派給 sidecar，且支援 `pi-agent-worktree` 的遠端 worktree prepare / cleanup 與 `is_workspace_summary_agent_preset`。
4. **`src-tauri/crates/bat-remote-protocol/src/remote_core.rs`**：
   - 檢查 `legacy_v1_param_keys`、`legacy_v1_args_to_params`（如 `claude:list-sessions` 帶 `agentKind: "pi"`）與 `is_proxied_remote_event` 白名單，確保所有 `claude:*` 事件與 `pi` 參數在遠端 WebSocket 通道完整轉發。

### 4.6 Usage / Cost 顯示邊界

- Pi 為多 provider 代理，不存在單一官方 5-hour / 7-day OAuth 額度查詢端點。
- **產品規則**：
  1. **不介入 `src-tauri/src/claude_usage.rs`**：不在 Rust 5h/7d 額度輪詢器中強行塞入 `pi` 輪詢，也不在 `claude-usage-cache.ts` 偽造 `fiveHour` / `sevenDay` 百分比。
  2. **以 Per-Turn / Per-Session Token 與 Cost 統計為主**：從 Pi RPC `message_end` / `turn_end` / `agent_end` / `agent_settled` 抽取 `input`、`output`、`cacheRead`、`cacheWrite`、`totalTokens` 與 `cost`（若 provider/Pi 回傳），透過既有的 `claude:result` 與 `claude:status` 驅動 `PiAgentPanel` 狀態列的 `tokens`、`contextPct`、`turns`、`duration`（以及可選 cost badge）。
  3. **WorkspaceView Account Chip**：比照 `agy` 初期策略，顯示本機認證提示（例如 `"Pi uses local ~/.pi/agent authentication & API keys."`），跳過 5h/7d OAuth 額度查詢，並保留未來針對特定 provider 外掛額度查詢的擴充介面。

---

## 5. 跨層受影響檔案清單（完整對照 `agy` 整合經驗）

### 5.1 Node Sidecar (`node-sidecar/`)

| 檔案路徑 | 異動類型 | 職責說明 |
| :--- | :--- | :--- |
| `node-sidecar/src/runtimes/pi-rpc.mjs` | **新增** | `resolvePiBinary`、`buildPiEnv`、`cleanStderrText`、嚴格 `0x0A` LF JSONL `stdin`/`stdout` transport、pending request tracking、stderr tail |
| `node-sidecar/src/handlers/pi.mjs` | **新增** | `pi-agent` / `pi-agent-worktree` session 狀態管理、Pi RPC ↔ `claude:*` 事件轉譯、worktree 整合、`listPiSessions`、`getPiSupportedModels` / `Efforts` / `Commands` |
| `node-sidecar/src/handlers/claude-session.mjs` | 修改 | 匯入並委派 `isPiAgentPreset` / `isPiSession` 至 `pi.mjs`（`startSession`, `resumeSession`, `clientResume`, `reloadSession`, `restSession`, `wakeSession`, `isResting`, `stopSession`, `abortSession`, `setPermissionMode`, `setModel`, `setEffort`, `resetSession`, `getSessionState`, `getSessionMeta`, `getContextUsage`） |
| `node-sidecar/src/handlers/claude-send.mjs` | 修改 | `sendMessage`、`interruptTurn`、`stopTask` 分流至 `sendPiMessage` / `interruptPiTurn` |
| `node-sidecar/src/handlers/claude-readonly.mjs` | 修改 | `listSessions` (`agentKind === 'pi'`)、`getSupportedModels`、`getSupportedEfforts`、`getSupportedCommands`、`getAccountInfo`、`getWorktreeStatus`、`cleanupWorktree` 分流至 `pi.mjs` |
| `node-sidecar/src/handlers/claude-permission.mjs` | 修改 | `resolvePermission`、`resolveAskUser` 分流至 `resolvePiPermission` / `resolvePiAskUser` |
| `node-sidecar/src/lib/state.mjs` | 修改（視需求） | 若新增 Pi 專屬 config key（如 `piProvider` / `piSessionFile`）納入 `CONFIG_KEYS` 確保 `stopSession`/`resetSession` 後保留必要設定 |

### 5.2 Rust / Tauri Host & Remote (`src-tauri/`)

| 檔案路徑 | 異動類型 | 職責說明 |
| :--- | :--- | :--- |
| `src-tauri/src/commands/agent.rs` | 修改 | `AGENT_PRESET_IDS` 加入 `pi-agent`、`pi-agent-worktree`、`pi-cli`；`agent_preset_metadata` 加入對應 metadata |
| `src-tauri/src/commands/runtime.rs` | 修改 | `RuntimeStatus` 結構體新增 `pi: RuntimeItemStatus`；實作 `pi_candidates` 與 `resolve_pi_status`（偵測 `pi --version`） |
| `src-tauri/src/commands/claude.rs` | 修改 | `is_pi_agent_preset_id`、`is_pi_session`、`is_worktree_agent_preset_options` 加入 `"pi-agent-worktree"`、`prepare_worktree_options_sync`、`finish_pi_worktree_cleanup_sync`、`ClaudeRuntimeRouter::routes_to_pi`、`claude_list_sessions` (`agentKind == "pi"`)、`claude_cleanup_worktree`、snapshot context window fallback |
| `src-tauri/src/commands/notification.rs` | 修改 | `agent_kind_from_options` 加入 `Some("pi-agent" \| "pi-agent-worktree") => Some("pi".into())` |
| `src-tauri/src/remote_server.rs` | 修改 | `is_pi_for_remote`、遠端 worktree prepare/cleanup、`is_workspace_summary_agent_preset`、`invoke_rust_for_remote` catalogs/commands/account/list-sessions passthrough |
| `src-tauri/crates/bat-app-storage/src/window_snapshot.rs` | 修改 | `apply_terminal_runtime_meta` 支援 `pi-agent` / `pi-agent-worktree` 的 `effortLevel` 持久化，並確認 `preserve_terminal_agent_presets` 測試覆蓋 |
| `src-tauri/crates/bat-remote-protocol/src/remote_core.rs` | 修改 | `legacy_v1_args_to_params`、`legacy_v1_param_keys` 與 `is_proxied_remote_event` 確認 `pi` 參數與事件透傳 |

### 5.3 Renderer (`renderer/src/`)

| 檔案路徑 | 異動類型 | 職責說明 |
| :--- | :--- | :--- |
| `renderer/src/types/agent-presets.ts` | 修改 | `AgentPresetId` 與 `AGENT_PRESETS` 加入 `pi-agent`、`pi-agent-worktree`、`pi-cli`；匯出 `isPiAgentPreset` |
| `renderer/src/types/agent-profiles.ts` | 修改 | 新增 `getPiAgentParamDefinitions` 並在 `getAgentParamDefinitions` 掛載 |
| `renderer/src/types/index.ts` | 修改 | 新增 `PI_EFFORT_LEVELS`、`PiEffortLevel` 及 `AppSettings` 欄位（`defaultPiModel`, `defaultPiModelCustom`, `defaultPiEffort`） |
| `renderer/src/utils/agent-preset-menu.ts` | 修改 | `PRESET_ORDER` 安排 `pi-agent`、`pi-cli`、`pi-agent-worktree`（及選配 `pi-cli-worktree`）顯示順序 |
| `renderer/src/utils/agent-panel-kind.ts` | 修改 | `AgentPanelKind` 加入 `'pi'`；更新 `isSdkPanelKind`、`resolvePanelKind`、`shouldSkipPtyCreation` |
| `renderer/src/utils/pi-models.ts` | **新增** | `DEFAULT_PI_EFFORT`、`DEFAULT_PI_CONTEXT_WINDOW`、`splitPiModelSelection`、`normalizePiEffort`、`displayNameForPiModel` |
| `renderer/src/stores/settings-store.ts` | 修改 | `defaultPiModel` / `defaultPiModelCustom` / `defaultPiEffort` 預設值、setters、`load()` sanitization |
| `renderer/src/stores/workspace-store.ts` | 修改 | `sdkSessionRuntimeFamily` 回傳 `'pi'`、`defaultModelForNewAgent` 讀 `defaultPiModel`、`applyTerminalSessionMeta` 寫入 `effortLevel` |
| `renderer/src/host-api.ts` | 修改 | `listSessions` 的 `agentKind` 聯集型別擴充為 `'claude' \| 'codex' \| 'agy' \| 'pi'`（及對應 mock/remote wrapper） |
| `renderer/src/components/MainPanel.tsx` | 修改 | lazy import `PiAgentPanel` 並在 `panelKind === 'pi'` 分派渲染 |
| `renderer/src/components/PiAgentPanel.tsx` | **新增** | Pi Agent 結構化對話面板（獨立元件，不把 Pi 分支塞進 `ClaudeAgentPanel` 或 `AgyAgentPanel`）：含串流訊息、toolCall/toolResult、thinking、動態模型選單、thinking level 切換、session resume picker、`ask-user` / 確認對話框、status line |
| `renderer/src/components/WorkspaceView.tsx` | 修改 | account chip 辨識、CLI version 顯示、worktree 建立／清理判斷、跳過 Pi 的 OAuth 5h/7d usage 輪詢 |
| `renderer/src/components/SettingsPanel.tsx` | 修改 | `RuntimeTool` / `RuntimeStatus` 新增 `pi` 診斷列、Pi 預設模型（含自訂 `provider/model` 模式）與預設 thinking level 設定區塊 |
| `renderer/src/locales/{en,zh-TW,zh-CN,ja}.json` | 修改 | 新增 Pi Agent preset 名稱、設定項目、權限提示與錯誤訊息翻譯鍵（四語系齊全） |

### 5.4 自動化測試 (`node-sidecar/tests/` & `tests/`)

| 檔案路徑 | 異動類型 | 職責說明 |
| :--- | :--- | :--- |
| `node-sidecar/tests/pi.test.mjs` | **新增** | Mock RPC 子程序測試：`pi-rpc.mjs` binary 解析、env 隔離、嚴格 `0x0A` LF 斷幀（含 `U+2028`/`U+2029` 與跨 chunk 切割）、`turn_end`/`agent_end`/`agent_settled` 生命週期、`toolCallId` 追蹤、abort/steer/follow_up、session switch |
| `tests/pi-agent-defaults.test.ts` | **新增** | `agent-presets.ts`、`agent-profiles.ts`、`pi-models.ts`、`settings-store.ts`、`workspace-store.ts` 預設值與 sanitization 測試 |
| `tests/agent-panel-kind.test.ts` | 修改 | 覆蓋 `pi-agent` / `pi-agent-worktree` / `pi-cli` 的 `resolvePanelKind` 與 `shouldSkipPtyCreation` |
| `tests/remote-pi-preset-preservation.test.ts` | **新增** | 驗證 Remote sync 保存 `pi-agent` / `pi-agent-worktree` 與 `effortLevel` 不被洗掉（對照 `remote-agy-preset-preservation.test.ts`） |
| `tests/e2e-pi/*` | **新增** | Tiers 1–4 端到端測試套件（參照 `tests/e2e-agy/` 架構） |
| `package.json` | 修改 | 新增 `test:pi-agent-defaults`、`test:remote-pi-preset` 並將 `pi.test.mjs` 納入 `test:sidecar` 與 `verify:tauri-pre-ci` |

---

## 6. 分階段實作里程碑（Phase 0–4）與自動化驗收計畫

### Phase 0：本機安裝與 Pi RPC 真機協議 Spike（前置關卡）
- **任務內容**：
  1. 在開發機安裝並**鎖定目標 `@earendil-works/pi-coding-agent` 版本**（記錄確切 npm 版本與 `pi --version` / `pi --help` 輸出）。
  2. 撰寫一次性 Spike 腳本（放置於 `./.scratch/spike-pi-rpc.mjs`，不入版控）：以 `spawn('pi', ['--mode', 'rpc', '--session-dir', tmpDir])` 實測完整互動。
  3. 實測並鎖定以下真實 wire format：
     - `prompt` / `steer` / `follow_up` / `abort` 的請求與 `response` 封包精確欄位。
     - **`turn_end`、`agent_end` 與 `agent_settled` 在實機 CLI 中的實際發射順序、觸發條件（含多步 tool loop、auto-retry、compaction recovery 與 queued steer/follow-up）與 payload 欄位**，據以確認是否需啟用 `agent_end` 版本門控 fallback。
     - `message_update` 中 `text_delta` / `thinking_delta` 的結構與多段訊息邊界。
     - `tool_execution_start` / `tool_execution_update` / `tool_execution_end` 是否穩定攜帶 `toolCallId`，以及錯誤／大型輸出欄位型別。
     - `set_model` / `get_available_models` / `set_thinking_level` / `get_state` 實際格式。
     - `new_session` / `switch_session` 與 `~/.pi/agent/sessions/` 檔頭格式。
     - `extension_ui_request` ↔ `extension_ui_response`（`confirm`、`select`、`input`）與 `tool_call` extension hook 行為。
     - `PI_*` 環境變數清單與 `--tools` 旗標支援的工具名稱清單。
- **產出與驗收（Exit Criteria）**：
  - 將鎖定之 `@earendil-works/pi-coding-agent` 版本、實測事件序列與 JSON Schema 補回本文件第 3 節（移除 `[Phase 0 實機鎖定]` 標記）與 mock fixture。
  - **權限語意簽核**：若規劃在不掛載自訂攔截式 Pi permission extension 的前提下實作 `default` / `dontAsk`，須於進入 Phase 2/3 前取得使用者明確簽核，確認接受較窄的原生工具限制語意而非逐次呼叫核准。

### Phase 1：`pi-cli` PTY Preset + Runtime Detection（最小可用切入點）
- **任務內容**：
  1. Rust `commands/runtime.rs` 新增 `pi_candidates` / `resolve_pi_status` 與單元測試；`commands/agent.rs` 註冊 `pi-cli`。
  2. Renderer `agent-presets.ts`、`agent-preset-menu.ts`、`agent-panel-kind.ts`、`SettingsPanel.tsx`、`locales/*.json` 加入 `pi-cli`（`backend: 'pty'`）與診斷列（顯示是否偵測到本機 `pi` 與版本）。
- **驗收**：
  - `pnpm run check:tauri-rust`、`pnpm run test:tauri-rust`、`pnpm exec tsc --noEmit --pretty false`、`pnpm run compile` 通過；
  - 使用者可從選單開啟 `Pi CLI` 分頁並直接啟動本機 `pi` TUI。

### Phase 2：Node Sidecar `pi-rpc.mjs` + `handlers/pi.mjs` + Mock 單元測試
- **任務內容**：
  1. 實作 `node-sidecar/src/runtimes/pi-rpc.mjs`（依 Phase 0 鎖定 schema，並以原始 `Buffer`/UTF-8 累積與嚴格 ASCII LF `0x0A` / `\n` 切幀，僅剝除 Windows CRLF 單一尾端 `\r`）。
  2. 實作 `node-sidecar/src/handlers/pi.mjs`（正確區分 `turn_end` / `agent_end` / `agent_settled` 生命週期）並接入 `claude-session.mjs`、`claude-send.mjs`、`claude-readonly.mjs`、`claude-permission.mjs`、`state.mjs`。
  3. 撰寫 `node-sidecar/tests/pi.test.mjs`（使用假 `pi` executable 腳本模擬 JSONL RPC，不依賴外部網路或真金白銀 API call），且**必須包含以下明確單元測試案例**：
     - **Unicode 行分隔符防破壞測試**：JSON payload 內含 `U+2028`（Line Separator）與 `U+2029`（Paragraph Separator）及單獨 `\r` 時，不得誤切為多幀；Windows `\r\n` 僅剝除單一尾端 `\r`。
     - **任意多塊（Multi-chunk）切割測試**：將單一大型 JSONL 幀與多幀交錯切在任意 byte 邊界（含多位元組 UTF-8 字元與 `\r` / `\n` 交界）送入，仍能無損還原並解析。
     - **`turn_end` / `agent_end` / `agent_settled` 生命週期測試**：驗證多步 tool loop 下 `turn_end` 不發射 `claude:turn-end`、唯有 `agent_settled` 觸發 `claude:result` + `claude:turn-end`（以及版本門控下 `agent_end` fallback 規則）。
- **驗收（Exit Criteria）**：
  - `node node-sidecar/tests/pi.test.mjs` 全數通過；
  - `pnpm run test:sidecar`、`pnpm run build:tauri-sidecar` 與 `pnpm run test:tauri-sidecar-minimal-modules` 通過（確認零外部 npm 相依）；
  - **權限語意簽核確認**：在進入 Phase 3 於 UI 開放 `default` / `dontAsk` 前，確認已取得使用者針對「無自訂攔截式 Pi permission extension 時採用較窄原生工具限制語意」之明確簽核（或決定於 Phase 3 同步實作攔截式 extension）。

### Phase 3：Rust Router + Remote Protocol + `PiAgentPanel` + Worktree + 設定與 i18n
- **任務內容**：
  1. Rust 端補齊 `commands/agent.rs` (`pi-agent`, `pi-agent-worktree`)、`commands/claude.rs` (`ClaudeRuntimeRouter::routes_to_pi`, worktree, list_sessions)、`commands/notification.rs`、`remote_server.rs`、`window_snapshot.rs`、`remote_core.rs` 與對應 Rust unit tests。
  2. Renderer 端新增 `utils/pi-models.ts`、`components/PiAgentPanel.tsx`（含動態模型、thinking level、串流、toolCallId 工具卡、ask-user/permission 對話框、status line），更新 `MainPanel.tsx`、`WorkspaceView.tsx`、`SettingsPanel.tsx`、`settings-store.ts`、`workspace-store.ts`、`host-api.ts` 與四語系 `locales/*.json`。
  3. 補齊 `tests/pi-agent-defaults.test.ts`、`tests/agent-panel-kind.test.ts`、`tests/remote-pi-preset-preservation.test.ts`。
- **驗收**：
  - `pnpm exec tsc --noEmit --pretty false && pnpm run compile && pnpm run check:tauri-rust && pnpm run test:tauri-rust` 通過；
  - 全部新增與既有的 TS/Node/Rust 單元測試全數綠燈。

### Phase 4：Tiers 1–4 E2E 與 Pre-CI 全量回歸
- **任務內容**：建立 `tests/e2e-pi/`（對照 `tests/e2e-agy/run.mjs` 四層結構）：
  - **Tier 1（Feature Coverage）**：使用 mock RPC server 驗證 start、multi-turn prompt、steer/follow_up、abort、model/thinking 切換、`toolCallId` 配對、session reset/resume。
  - **Tier 2（Boundary & Regression）**：non-JSON noise、process unexpected exit、stale session fallback、`plan` 模式唯讀工具限制、worktree 缺目錄拒退主 repo。
  - **Tier 3（Cross-Feature）**：Remote Mode 同步保留 `pi-agent` preset、worktree cleanup、settings persistence、與既有 `claude`/`codex`/`agy` session 並行不互相干擾。
  - **Tier 4（Real Pi Smoke）**：僅在偵測到本機 `pi` 與有效 provider key（`BAT_E2E_REAL_PI=1`）時執行真實單輪工具呼叫 + 中斷 + resume smoke test。
- **全量回歸門檻**：執行 `pnpm run verify:tauri-pre-ci` 確認編譯、bundle prune、resource size/file-count 檢查、Rust 測試與所有跨模組測試皆 0 regression。

---

## 7. 風險清單、前置條件與明確非目標

### 7.1 前置條件（Prerequisites）
1. **本機尚未安裝 `pi` CLI**：目前環境實測 `which pi` 無結果。**Phase 0 Spike 為強制前置條件**——必須於開發機實際安裝目標版本的 `pi` CLI 並實測 `--mode rpc` 封包後，才可鎖定第 3 節之實際欄位與進入 Phase 2 實作，嚴禁憑記憶或推測寫死未經實測的 wire 欄位。
2. 專案打包與測試需遵守 `CLAUDE.md` 規範：一律使用 `pnpm` / `pnpm exec`（禁 `npm`/`npx`）；renderer 日誌一律走 `window.batAppAPI.debug.log`。

### 7.2 風險與緩解措施

| 風險項目 | 影響程度 | 緩解措施 |
| :--- | :--- | :--- |
| **Pi CLI 版本升級導致 RPC schema 變動** | 高 | 在 `pi-rpc.mjs` 啟動時執行版本/capability probe；parser 對未知 event `type` 採容錯忽略並記錄 debug log，不 crash session；重要欄位提供 fallback 萃取 |
| **使用者本機 Pi extension 輸出非 JSON 至 stdout** | 中 | 以嚴格 LF（`0x0A` / `\n`）幀緩衝累積原始 `Buffer`/UTF-8 區塊並逐幀 `JSON.parse`（不將 `U+2028`/`U+2029` 或單獨 `\r` 視為斷幀），解析失敗行導入 `debug.log` 與 stderr/noise tail，不中斷 JSONL 串流 |
| **無權限攔截時使用者誤以為 `default` 模式會逐次阻擋 Bash** | 中 | 在模式選單與 panel header 明確標示 Pi 權限模型差異；`plan` 模式強制帶唯讀 `--tools`；Phase 3+ 再評估以受控 BAT permission extension 補齊細粒度確認 |
| **Remote Mode 遺漏路由導致落入 `ClaudeAgentPanel` 或找不到 worktree** | 高 | 預先於 Phase 3 同步更新 `window_snapshot.rs`、`remote_server.rs`、`remote_core.rs`、`agent-panel-kind.ts` 並以專屬回歸測試鎖死 |
| **Sidecar bundle 檔案數或體積超標** | 低 | 方案 A 僅使用 Node 內建模組，不引入 `@mariozechner/pi-coding-agent` 至 `node-sidecar/package.json` |

### 7.3 明確非目標（Out of Scope）
- **不在 BAT 內重製 Pi 的 Provider OAuth / API Key 管理介面**：認證設定與 provider 註冊由使用者透過本機 `pi` CLI 與 `~/.pi/agent/` 完成。
- **不將 Pi 強行塞入 `claude_usage.rs` 的 5h/7d OAuth 額度輪詢**：不對跨 provider 模型虛擬全球配額進度條。
- **不在 Phase 1–2 開發自訂 Pi Extension 市集或 Extension 編輯器**：BAT 只負責忠實執行並轉發已安裝 extension 產生的 `extension_ui_request`。
- **不將 Pi SDK（方案 C）打包進 BAT 發佈產物**。
- **不修改既有 Claude、Codex、Antigravity 的既有行為或破壞 `claude:*` / `agent:usage` 契約**。
