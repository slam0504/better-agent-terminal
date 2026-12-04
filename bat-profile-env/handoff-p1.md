# 交接紀錄：bat-profile-env-p1-rust-inject

- **目前狀態**：審查通過（r1 需修正 M9、r2 通過，受審 SHA `dfb6ecd`）；G3 已 squash 進整合分支（`4e2f317`，chore(verify) `9a12ff3`；詳見 g3-integration.md）（整合者 2026-12-04 更新；以下為階段完成時資訊：分支：`feat/bat-profile-env-p1-rust-inject`，最新 SHA：`dfb6ecde0fadac4f370009ce25fa51f9dba3b5cf`，已推送，遠端 ls-remote 相符）
- **基準起點**：`bat-profile-env-base-v1`（`8509e7e1e1c8a667c34d8055de1854e00a0a731c`）；G0 基準 `20a69fca18597950508fe8a27ddf0cb2f8b5f022`
- **相關連結**：規劃書 r6（`/Users/eason/playground/project/bat-mailroom/workflow-audit-20261112/data/profile-id-binding-impl-plan-draft-20261204-r6.md`，SHA-256 `d9595dc5ab8a0b7d8882b7c5b534ba7cc8df4e959ffcc7de77a4413d687d70c4`，開工前已核對相符）｜tag `bat-profile-env-plan-v1`｜審查紀錄：`review-p1-r1.md`（需修正：M9 變異範圍）、`review-p1-r2.md`（通過，受審 SHA `dfb6ecd`）
- 所有長指令完整輸出：`/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g2/bat-p1/`（下稱 `$LOG`）

## 0. Step 0 階段起點核對原文（§1，在階段 worktree 執行；`$LOG/step0-start-check.txt`）
```
$ git rev-parse HEAD
8509e7e1e1c8a667c34d8055de1854e00a0a731c
$ git rev-parse bat-profile-env-base-v1^{commit}
8509e7e1e1c8a667c34d8055de1854e00a0a731c
$ git merge-base --is-ancestor 20a69fca18597950508fe8a27ddf0cb2f8b5f022 HEAD; echo $?
0
$ git log --format=%H G0..HEAD
8509e7e1e1c8a667c34d8055de1854e00a0a731c
9f8fa2b938a53156d0da741675c454fe4aeae040
$ git diff --name-only G0 HEAD
docs/plans/2026-12-04-bat-profile-env-contract.md
docs/plans/2026-12-04-bat-profile-env.md
```
結果：(a)(b)(c) 與 G1 紀錄（`g1-20261204-014807.txt`）的 base SHA、兩個 commit、兩個檔案完全相符。

## 1. 各步驟實測數字
| Step | 指令 | 結果 | log |
|---|---|---|---|
| 0 基準 | `pnpm run check:tauri-rust` | exit 0（第二次；第一次因缺 `node-sidecar/dist/server.mjs` 編譯失敗，見第 6 節，屬環境準備而非既有測試失敗） | step0-check.log |
| 0 基準 | `pnpm run test:tauri-rust` | exit 0；lib 346 passed／0 failed／1 ignored；全 workspace 632／0／1（13+29+73+27+36+24+34+46+4+346） | step0-desktop.log |
| 0 基準 | headless 指令（無篩選字串） | exit 0；328／0／1 | step0-headless.log |
| 0 比對 | 與 F20 | 三組數字與 F20 完全相同；ignored 只有 `commands::claude::tests::supported_commands_native_reads_project_commands`（desktop、headless 各 1）；`agent_session_owner_blocks_cross_window_and_cross_profile_collisions` desktop／headless 皆在清單；`phone_first_owner_...`（3 筆 `profile_context_integration_tests` 與其）僅在 headless 清單（屬 cfg 標記，符合 F14） | — |
| 2 確認失敗 | 三條分開執行 | 全為編譯失敗，11／11／14 個錯誤皆為 `error[E0425]: cannot find function ...`，名稱為本 Task 新函式（`inject_owner_profile`、`dispatch_local_session`、`apply_owner_profile_to_params`；headless 另有 `finalize_local_session_options`、`prepare_remote_session_params`）；無參數錯誤或其他編譯錯誤。判定：原因為新功能未實作 | step2-local/remote/headless.log |
| 4 | 同三條 | `local_owner_profile_` 6 passed；`remote_owner_profile_` 2 passed；`headless_owner_profile_` 5 passed | step4-*.log |
| 5 全套 | `check:tauri-rust` | exit 0；warning 數 15，與 Step 0 的 15 相同 | step5-check.log |
| 5 全套 | `test:tauri-rust` | lib 354／0／1；全 workspace 640／0／1 | step5-desktop.log |
| 5 全套 | headless | 341／0／1 | step5-headless.log |
| 5 清單 | 既有重點測試 | collisions（desktop＋headless）、phone_first_owner、profile_context_integration_tests、`invoke_rust_for_remote_delegates_agy_and_preserves_claude_and_codex`（`:4824` 所在測試，headless）仍在並 ok | step5-*.log |

### 13 個新增測試 cfg 標記與通過數算式
| 測試 | 所在 | cfg | desktop 編譯 | headless 編譯 |
|---|---|---|---|---|
| local_owner_profile_inject_sets_overwrites_and_removes | notification.rs mod tests | 無 | 是 | 是 |
| remote_owner_profile_apply_only_session_channels | remote_server.rs mod tests | 無 | 是 | 是 |
| local_owner_profile_start_dispatches_owner_value | claude.rs mod tests | 無 | 是 | 是 |
| local_owner_profile_resume_dispatches_owner_value | 同上 | 無 | 是 | 是 |
| local_owner_profile_client_resume_removes_without_owner | 同上 | 無 | 是 | 是 |
| local_owner_profile_prepare_error_never_dispatches | 同上 | 無 | 是 | 是 |
| local_owner_profile_commands_route_through_finalize | 同上 | 無 | 是 | 是 |
| remote_owner_profile_single_entry_for_session_channels | remote_server.rs mod tests | 無 | 是 | 是 |
| headless_owner_profile_local_finalize_uses_registration_result | notification.rs mod tests | `#[cfg(not(feature = "desktop"))]` | 否 | 是 |
| headless_owner_profile_remote_start_session_uses_owner | remote_server.rs mod tests | 同上 | 否 | 是 |
| headless_owner_profile_remote_resume_session_uses_owner | 同上 | 同上 | 否 | 是 |
| headless_owner_profile_remote_client_resume_uses_owner | 同上 | 同上 | 否 | 是 |
| headless_owner_profile_remote_rejects_other_profile_before_dispatch | 同上 | 同上 | 否 | 是 |

A 2、B 4、C 5、D 2 = 13；Step 1 未列但新增者：無測試，僅輔助函式（`run_local_dispatch`、`command_body`、`owner_profile_headless_ctx`、`assert_remote_prepare_uses_owner`、`matching_delimiter`、`fn_body_range`、`strip_test_items`、`squash_ws`、`is_word_char`、`call_offsets`）。
- desktop：lib 346＋8（無 cfg 者）＝354 ✓；workspace 632＋8＝640 ✓
- headless：328＋8（無 cfg 者）＋5（headless 專用）＝341 ✓

## 2. Step 6 反向確認 M1–M14（全部先編譯成功、failure 為指定斷言；log：`$LOG/mut/<M>-<desktop-local|desktop-remote|headless>.log`；腳本 `$LOG/mutate.py`；每項做完以備份還原並核對三檔 SHA-256 與還原前相同；未 commit）
| # | 指令 | 實際失敗的測試 | 失敗斷言 | 是否符合預期 |
|---|---|---|---|---|
| M1 | headless | headless_owner_profile_local_finalize_uses_registration_result | `finalized.get("profileId").is_none()` | 符合 |
| M2 | headless | 同 M1 | 同上 | 符合 |
| M3 | desktop-local | local_owner_profile_commands_route_through_finalize | `claude_start_session` must call finalize once（0≠1） | 符合 |
| M4 | desktop-local | 同 M3 | `claude_resume_session` ... | 符合 |
| M5 | desktop-local | 同 M3 | `claude_client_resume` ... | 符合 |
| M6 | headless | headless_owner_profile_remote_{start_session,resume_session,client_resume}_uses_owner（3 個） | `options.profileId` Null≠"p1" | 符合 |
| M7 | headless | 同 M6（3 個） | 同上 | 符合 |
| M8 | desktop-remote＋headless | remote_owner_profile_apply_only_session_channels；headless_owner_profile_remote_start_session_uses_owner | 預期兩者 | 符合 |
| M9 | 同上 | remote_owner_profile_apply_only_session_channels（desktop-remote）；headless_owner_profile_remote_resume_session_uses_owner（headless）。headless 其餘 4 項（start、client-resume、rejects_other_profile、local_finalize）通過 | desktop：`claude:resume-session: only options.profileId may change`（缺 profileId p1）；headless：`profileId` Null≠"p1"（remote_server.rs:4979） | 符合（第 1 輪審查重做，見 §2 備註） |
| M10 | 同上 | remote_owner_profile_apply_only_session_channels；headless_owner_profile_remote_client_resume_uses_owner | 預期兩者 | 符合 |
| M11a | desktop-remote | remote_owner_profile_single_entry_for_session_channels | 第 (1) 項「params = prepare_remote_session_params(ctx, channel, params)? not found」 | 符合 |
| M11b | desktop-remote | 同 M11a | 第 (2) 項 invoke_rust_for_remote args（`&raw`≠`&params`） | 符合 |
| M12 | desktop-local＋headless | local_owner_profile_inject_sets_overwrites_and_removes；headless_owner_profile_local_finalize_uses_registration_result；另外 local_owner_profile_client_resume_removes_without_owner | 預期兩者全失敗；額外一個（B 的 client-resume 案，同樣依賴 None 移除）也失敗 | 符合（多一個額外失敗，非缺漏） |
| M13 | desktop-remote | remote_owner_profile_single_entry_for_session_channels | (0a)「scan range wrong: production entry points are missing」 | 符合 |
| M14 | desktop-remote | 同 M13 測試 | (1)「worktree preparation must come before registration」 | 符合 |

**M9 第 1 輪審查修正（review-p1-r1 P2）**：原 `mutate.py` 以 `drop not in c` 子字串篩選，M9 傳 `resume` 時同時移除 `claude:resume-session` 與 `claude:client-resume`，與 r6「只移除 resume-session」不符。已改為完整 channel 名稱精確比對（`c!=f'"{drop}"'`，M8／M9／M10 改傳 `claude:start-session`／`claude:resume-session`／`claude:client-resume`），並重跑 M9：變異後編譯成功（兩份 log 均有 `Finished`），desktop-remote 為 1 passed／1 failed、headless 為 4 passed／1 failed，失敗測試如上表；還原後三個 Rust 檔與 `dfb6ecd` 逐位元組相同（`cmp`）、`git status --porcelain` 為空、`git diff --quiet HEAD` 通過，分支頂端仍為 `dfb6ecd`，未 commit。
- 新 log：`$LOG/mut/M9-desktop-remote.log`、`$LOG/mut/M9-headless.log`（執行輸出 `M9-r1-run.txt`）；原始證據保留為 `M9-desktop-remote.r1-superseded.log`、`M9-headless.r1-superseded.log`；舊腳本保留為 `$LOG/mutate.r1-superseded.py`。
- M8／M10 不受影響：舊篩選下 `start` 只匹配 `claude:start-session`、`client-resume` 只匹配 `claude:client-resume`（兩者互不為子字串，也不含於其他 channel 名稱），且原 log 顯示 headless 各為 4 passed／1 failed（只失敗 start、client-resume 各自那一項），與單一 channel 移除一致，故未重做。

M1–M14 全部符合預期，未發生需補測試的情況。

## 3. 覆蓋對照與限制（r6 Task 1 末段，原樣列入）
| 路徑 | 「登記結果→注入」資料傳遞 | 交出點 | 自動化無法偵測 |
|---|---|---|---|
| 本機 start／resume／client-resume | C 的 headless finalize 測試（owner 為 `None` 的情況）；三條共用同一個 `finalize_local_session_options`，由 D 的結構檢查確認各自走它 | B 分派核心＋D 結構檢查 | owner **有值**時的資料傳遞：desktop 測試設施無法建立有視窗 owner 的 `HostContext`（F12），headless 下本機 owner 固定為 `None`。例如把登記結果換成常數 `None` 的變異，在 headless 與原實作行為相同，測不出來。由 Codex 審查逐行核對 `finalize_local_session_options` 本體，並由 §5 V2 實機覆蓋 |
| 遠端三個 channel | C 的三個 headless 測試（owner `p1`、client 省略）；agy worktree 形狀（F16）的「先準備、後登記」順序由 D(1) 與 M14 確認；worktree 欄位與 `profileId` 共存只有 F16 讀碼確認，沒有自動化測試 | D 的單一入口結構檢查（F13） | `invoke_rust_for_remote`（Codex）與 `call_with_emit`（Claude）實際收到的值未以執行測試驗證；以結構檢查確認兩者只拿 prepare 後的 `params`，§5 V8 實機覆蓋 |

另：`remote_invoke_for_window` 分支與實際 tauri IPC 由 §5 實機驗收覆蓋。

## 4. 已做的決定（含與 r6 文字的差異，請審查者留意）
1. **遠端 fixture 的 owner 預置方式**：r6 寫「預先在 `lock_owners()` 放入 owner `{window_id: Some("main"), profile_id: Some("p1")}`」，但 `AgentSessionOwner` 與 `lock_owners` 在 `notification.rs` 是 private，`remote_server.rs` 測試無法使用。沒有放寬可見性（避免改動範圍外的行為／介面），改為在 fixture 內先以真實路徑 `register_remote_agent_session_from_options(ctx, sid, {profileId:"p1"})` 登記，owner 變為 `{window_id: None, profile_id: Some("p1")}`。三個 `_uses_owner` 測試走的是「既有非 remote-client owner 且已登記」分支（回傳 `existing.profile_id`）。因此這三個測試沒有涵蓋遠端「一般路徑（未登記、解析 default／saved owner）」與「遷移舊 synthetic owner」兩個回傳分支；這兩個分支的 `Some(profile_id)` 回傳只靠讀碼，未有專屬自動化測試。
2. **headless 本機測試的 owner**：依 F12 為 `None`；`finalize_local_session_options` 對 `profileId` 的處理（移除）有測試，owner 有值的本機路徑無法自動化（見第 3 節）。
3. `finalize_local_session_options`、`dispatch_local_session` 加 `#[cfg_attr(not(feature = "desktop"), allow(dead_code))]`（headless 正式建置不使用這兩個函式，避免新增 warning；check 的 warning 數維持 15）。
4. `apply_owner_profile_to_params` 在 options 缺少且無 owner profile 時不新增 `options` 鍵；options 為 `null` 且有 owner 時改成 `{profileId}` 物件。
5. 結構檢查 `strip_test_items` 的「單行 `;` 結尾」判斷採「屬性之後第一個非屬性行以 `;` 結尾」；20a69fca 的三段實測由 (0a) 與 M13 驗證有效，但未另外印出被排除的行號範圍（未逐段驗證與 F15 的 `:998-1001`、`:1634-1993`、`:4241-4874` 完全吻合；M13 證明截斷在第一個測試屬性會失敗）。
6. 修改範圍：只動 `notification.rs`、`claude.rs`、`remote_server.rs`（`git diff --name-only` 確認）；`package.json`／`tauri.conf.json` 未動。

## 5. 未驗證項目
- owner 有值的本機注入（desktop 視窗 owner）、`remote_invoke_for_window` 分支、實際 tauri IPC：需實機（§5 V2、V8）。
- 遠端 `invoke_rust_for_remote`／`call_with_emit` 實際收到的值：只有結構檢查，無執行驗證（需 runtime／sidecar）。
- 遠端登記「一般路徑」與「遷移舊 owner」分支回傳值：無專屬測試（見第 4 節第 1 點）。
- `strip_test_items` 排除範圍與 F15 行號逐段吻合：未逐段印出驗證。
- Codex 審查：第 1 輪需修正（M9），第 2 輪通過（受審 SHA `dfb6ecde0fadac4f370009ce25fa51f9dba3b5cf`）；整合者 2026-12-04 已核對更新。
- 未跑 sidecar／前端／Mailroom 檢查（不屬 Task 1 範圍）。
- 未執行 `cargo fmt`／clippy（r6 未要求；新增程式碼未經 rustfmt 整理，既有檔案本身也有未整理的長行）。

## 6. 環境準備時間（草案 8.1）與試跑觀察
- `git worktree add` ＋推送：數秒。`pnpm install --frozen-lockfile`：6.4 s（log：`pnpm-install.log`）。
- `pnpm --dir node-sidecar install --frozen-lockfile && pnpm run build:tauri-sidecar`：約 2 s（`env-sidecar.log`）。
- 第一次 `pnpm run check:tauri-rust` 失敗（約 29 s，含依賴編譯）：Tauri build script 報 `resource path ../node-sidecar/dist/server.mjs doesn't exist`。`node-sidecar/dist` 在 `.gitignore`，新 worktree 沒有；r6 Step 0 與草案 4.3 都沒有列這個環境準備步驟。比照先前整合紀錄（`integ-47c-run.sh`）的做法補上 node-sidecar 安裝與 `build:tauri-sidecar` 後重跑，通過。**建議 r6 Step 0 之前補一條環境準備：`pnpm install --frozen-lockfile`、`(cd node-sidecar && pnpm install --frozen-lockfile)`、`pnpm run build:tauri-sidecar`。**
- 第二次 Step 0（冷 target 目錄）：check 9 s（依賴已在第一次編譯）、desktop test 57 s、headless test 37 s。含首次依賴編譯，worktree 準備到可跑 Step 0 合計約數分鐘（未精確計時，無逐項時間戳）。
- 草案指令照抄無法執行：草案 4.3 的 `git worktree add -b feat/<topic>-p1-<slug> ../<repo>-p1 <base>` 路徑與分支名已由使用者改用 `-pe-p1` 與 `feat/bat-profile-env-p1-rust-inject`，照參數執行無問題。
- 核對擋下：無（起點核對一次通過）。
- commit 以 `git commit -F <git-dir 內訊息檔>` 完成（skill 第 6 節第 2 點），`git interpret-trailers --parse` 事前確認 `Refs`、`Phase`、`Co-Authored-By` 三行連續；commit 後已刪訊息檔。
- 背景指令的 shell 變數與等待：Bash 工具禁止 `sleep` 等待，改以 `until` 迴圈／Monitor 等候背景長指令；每個 cargo 驗證約 1 分鐘內完成。

## 7. 下一步
1. 整合者以 `codex exec -s read-only` 審查受審 SHA `dfb6ecde0fadac4f370009ce25fa51f9dba3b5cf`（基準 SHA 取 `origin/feat/bat-profile-env`）；請審查者逐行核對 `finalize_local_session_options` 本體（owner 有值路徑無自動化）。
2. 通過後依 4.5 squash 進 `feat/bat-profile-env`，G3 整合驗證預期通過數：desktop lib 346＋8（p1）＋p2 無 Rust 新增＝354；headless 341。

## 8. 環境設定
- 需 Node／pnpm 10.33、Rust toolchain；`node-sidecar/dist/server.mjs` 由 `pnpm run build:tauri-sidecar` 產生（gitignored）。無機密需求。
