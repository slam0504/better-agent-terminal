# BAT profile 身分注入（bat-profile-env）：規劃書

## 依據

- 實作計畫第 6 版（已核定為執行計畫）：`/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-binding-impl-plan-draft-20261204-r6.md`，SHA-256 `d9595dc5ab8a0b7d8882b7c5b534ba7cc8df4e959ffcc7de77a4413d687d70c4`。各 Task 的步驟、測試名稱、反向確認與判定以該檔為準；本規劃書只列階段分工。
- 共用契約：`docs/plans/2026-12-04-bat-profile-env-contract.md`（與 Mailroom topic `mailroom-profile-source` 相同）。
- G0 基準：`main`＝`origin/main`＝`20a69fca18597950508fe8a27ddf0cb2f8b5f022`（2026-12-04 核對）。

## 目標

Claude agent 在 BAT terminal 內能讀到該 terminal 所屬 profile（`BAT_PROFILE_ID`），用它完成 Mailroom 綁定。

## 階段

p1、p2 可平行，皆從 `bat-profile-env-base-v1` 建立。

| 欄位 | p1（計畫 Task 1，Rust） | p2（計畫 Task 2，sidecar） |
|---|---|---|
| 分支／worktree | `feat/bat-profile-env-p1-rust-inject`／`../better-agent-terminal-pe-p1` | `feat/bat-profile-env-p2-sidecar-env`／`../better-agent-terminal-pe-p2` |
| 範圍 | `src-tauri/src/commands/notification.rs`、`src-tauri/src/commands/claude.rs`、`src-tauri/src/remote_server.rs` | `node-sidecar/src/handlers/claude-send.mjs`、`node-sidecar/src/lib/sdk-loader.mjs`、`node-sidecar/tests/claude-agent-session-env.test.mjs`、`node-sidecar/tests/claude-agent-session-lifecycle.test.mjs`；不改 `agy.mjs` |
| 前置階段 | 無 | 無（依共用契約，不需等 p1） |
| 共用檔案負責者 | p1 | p2（兩階段檔案不重疊） |
| 允許開始條件 | `bat-profile-env-base-v1` 已建立，且通過計畫 §1「階段起點核對」 | 同 p1 |
| 完成條件 | 計畫 Task 1 Step 0–7 全部達成：Step 0 基準符合 §1 判定；新增測試與通過數核對符合 Step 5；Step 6 反向確認 M1–M10、M11a、M11b、M12–M14 的實際失敗測試與預期一致；已推送；交接紀錄已寫 | 計畫 Task 2 Step 0–5 全部達成：Step 0 基準 exit 0；Step 4 通過數＝Step 0 實測數＋新增案例數；已推送；交接紀錄已寫 |

## 驗證指令

```
pnpm run check:tauri-rust && pnpm run test:tauri-rust && cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless && pnpm run test:sidecar && pnpm exec tsc --noEmit --pretty false && pnpm run compile
```

判定依計畫 §1：0 failed，ignored 只允許 `commands::claude::tests::supported_commands_native_reads_project_commands`（desktop 與 headless 各 1）。

## 合併

合回 `main`。Mailroom topic 合回 `main` 必須在本 topic 通過 4.6 之後；兩個 topic 都通過 4.6 後先做跨 repo 整體審查（計畫 §8 G4），實機驗收（G5）通過後才合回 `main`（G6）。每一關都須另行核准。

## 不在範圍內

- agy 與 Codex terminal 的身分變數注入。
- headless 測試加入 `package.json` 或 CI。
- renderer 修改。
