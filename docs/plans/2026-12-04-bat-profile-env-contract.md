# BAT profile 身分交給 agent：共用契約 v1

BAT topic `bat-profile-env` 與 Mailroom topic `mailroom-profile-source` 共用本契約，兩個 repo 的內容相同。依據：實作計畫第 6 版 §1、§6「跨 repo 相依」第 1 點（`profile-id-binding-impl-plan-draft-20261204-r6.md`，SHA-256 `d9595dc5ab8a0b7d8882b7c5b534ba7cc8df4e959ffcc7de77a4413d687d70c4`）。

## 1. Rust → runtime／sidecar：`options.profileId`

- start-session、resume-session、client-resume 三個 channel 交給 runtime 或 sidecar 前，`options.profileId` 一律以該 session 的 owner 登記結果覆寫。
- 值：owner 登記時解析出的 terminal 所屬 profile id（字串）。不得使用 active 或 selected profile。
- 沒有 owner profile 時，移除 `profileId` 鍵；不留空字串、不留 renderer 或 client 送來的值。
- 其他 options 欄位原樣保留。
- 本機與遠端 host 都適用；本機視窗連到遠端時，由遠端 host 注入。

## 2. sidecar → Claude 子程序：環境變數

| 變數 | 值 | 缺值時 |
|---|---|---|
| `BAT_AGENT_SESSION_ID` | 該 terminal 的 BAT session id（既有行為，不變） | 既有行為，不變 |
| `BAT_PROFILE_ID` | `options.profileId`（非空字串） | 從 env **刪除**，不得沿用 `process.env` 繼承值 |

- `BAT_PROFILE_ID` 在 `BAT_AGENT_SESSION_ID` 之後寫入。
- one-shot query（forkSession、getSupportedModels 等）的 env 刪除 `BAT_PROFILE_ID`。
- agy 與 Codex terminal 不在本契約範圍，不提供這兩個變數。

## 3. Mailroom：讀取方式與相容性

- 工具說明要求 agent 從**自己的** terminal 環境讀取 `BAT_PROFILE_ID` 與 `BAT_AGENT_SESSION_ID`，作為 `bat.profile_id` 與 `bat.session_id`；缺少時回報使用者，不得自行假設 `default`。
- 相容性（Q1 甲）：HTTP API 與 MCP 參數省略 `profile_id` 時仍為 `default`，既有 binding 與 key_index 列不遷移。
- 錯誤訊息只回顯呼叫者自己送出的 profile id、terminal id 與 runtime 名稱。

## 4. 修改程序

契約只由整合者在整合分支修改；修改後打新的 base tag，並同步更新另一個 repo 的契約，通知各階段同步。
