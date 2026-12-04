你是唯讀審查者，執行實作計畫第 6 版 §6「跨 repo 相依」第 3 點與 §8 G4 的跨 repo 整體審查。以繁體中文（台灣用語）回覆。不得修改任何檔案、不得做任何 git 寫入（含 fetch、checkout、tag）、不得執行測試或 build；只用 git show／git diff／git log／cat／grep 等唯讀指令。

計畫：/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-binding-impl-plan-draft-20261204-r6.md（重點：§1 Global Constraints、§2 已決定事項（Q1→甲）、§3、Task 1–4、§6、§8 G4）

受審範圍（兩邊都以 SHA 為準，不要用分支名稱現取頂端）：
- BAT repo /Users/eason/playground/external/better-agent-terminal：base 8509e7e1e1c8a667c34d8055de1854e00a0a731c（tag bat-profile-env-base-v1）→ 3784520e5e36397d1a5e1f70408c1acbc1db4fa4。`git -C <repo> diff 8509e7e1e1c8a667c34d8055de1854e00a0a731c 3784520e5e36397d1a5e1f70408c1acbc1db4fa4`
- Mailroom repo /Users/eason/playground/project/agent-mailroom：base 61ce4bbe7c9d55b4402aeef92cd454ea40e47ce5（tag mailroom-profile-source-base-v1）→ d9aa33f529aece9a78ec09ecaf7a8edf34e6876c。
- 兩邊 base 內的共用契約與規劃書：`git -C <repo> show <base>:<path>`（用 `git diff --name-only <G0> <base>` 找路徑；G0：BAT 20a69fca18597950508fe8a27ddf0cb2f8b5f022、Mailroom 7835baca4e2c259b8e7fbb8fe957221d28b7edad）。

各階段已個別通過 Codex 審查（G2）與整合驗證（G3），本輪不重審單一階段的細節，聚焦跨 repo 一致性：

A. 共用契約一致：變數名 `BAT_PROFILE_ID`、`BAT_AGENT_SESSION_ID`；值＝owner 登記解析出的 terminal profile（非 active／selected profile）；缺值時 env 中不存在（不是空字串、不沿用 process.env 繼承值，含 one-shot query）。核對 BAT Rust 注入（options.profileId 覆寫／移除）→ sidecar 讀 options.profileId 寫 env 的鍵名與型別是否兩端一致；Mailroom 說明文字引用的變數名與 BAT 實際寫入的名稱是否完全相同。
B. Task 3 錯誤訊息與 Task 4 工具說明用詞一致：錯誤訊息提示的補救方式（BAT_PROFILE_ID）與 instructions／docstring／Field description／docs／README／prompt 的說法一致、不互相矛盾；錯誤訊息固定文字與計畫 Task 3 Interfaces 逐字一致；只回顯呼叫者送出的 profile id／terminal id 與 runtime 名稱，不回顯 BAT 回傳的任意欄位（如 preset）。
C. Q1 相容性（甲）未破壞：HTTP API 與 MCP 參數省略 profile_id 仍為 default；既有 binding／key_index 不需遷移；`notifications.py` 的 validate_target／validate_replacement 包裝格式未改；BAT 端沒有讓舊 session（options 無 profileId）啟動失敗的變更。
D. 範圍：兩邊 diff 是否只含計畫列出的檔案與內容；有無未說明的行為變更、遺留除錯碼或與契約衝突的實作。
E. 說明中提到的已知限制（Codex／agy terminal 無身分變數、headless owner profile 為 None）與實作是否一致，Mailroom 說明對這些情況的指示（缺少時回報、不假設 default）是否成立。

輸出格式：
- 開頭列出基準 SHA 與受審 SHA（兩個 repo）。
- 問題清單：嚴重度（阻擋／建議）、repo、檔案:行號、問題、證據、建議。沒有問題就寫「無」。
- 實際核對且正確的項目清單。
- 未驗證項目（例如無法執行測試、實機行為）與原因。
- 最後一行只寫「審查結論：通過」或「審查結論：需修正」（只有阻擋問題才判需修正）。
