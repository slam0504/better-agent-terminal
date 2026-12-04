# bat-profile-env G3 整合紀錄（4.5＋4.6，2026-12-04）

- 核准：使用者 2026-12-04 核定 G3（範圍：兩 topic 階段 squash、整合驗證、建立並推送 chore(verify)；完成後停下送審）。
- 開工核對：`origin/feat/bat-profile-env`＝base `8509e7e`；p1 遠端頂端＝`dfb6ecd`（review-p1-r2 通過）、p2＝`33c4309`（review-p2-r1 通過）；`main`／`origin/main`＝`20a69fc`；整合 worktree 乾淨；p1、p2 改動檔案無重疊。
- 環境準備（核定的執行補充）：`pnpm install --frozen-lockfile`、`(cd node-sidecar && pnpm install --frozen-lockfile)`、`pnpm run build:tauri-sidecar`，約 8 秒（evidence/g3/bat-env-prep.log）；之後 porcelain 為空。
- 執行方式：每階段一支腳本（evidence/g3/scripts/bat-p<N>.sh）一次呼叫完成 4.5 步驟 1–2 與 4.6 步驟 1–2；`<驗證指令>`＝`bat_verify`（bat-verify.sh）：重新 `build:tauri-sidecar` → `check:tauri-rust` → `test:tauri-rust` → headless `cargo test --lib --no-default-features --features headless` → `test:sidecar` → `tsc --noEmit --pretty false` → `compile`，全部 exit 0 後再以 python 核對計數，計數不符即回傳非 0（不建立驗證紀錄）。

| 階段 | squash（受測 SHA） | Reviewed-SHA | chore(verify) | desktop lib／workspace | headless | sidecar |
|---|---|---|---|---|---|---|
| p1 | `4e2f317dd0483a803b4681604c3df34148e61069` | `dfb6ecd` | `9a12ff33b255e3f2f28656f19b8b36f9484156ff` | 354/0/1／640/0/1 | 341/0/1 | `ok -` 50、`PASS -` 8、history／projects 各 7 pass 0 fail |
| p2 | `72158c442ff304e15d0c4bef57e63a2f157eef81` | `33c4309` | `3784520e5e36397d1a5e1f70408c1acbc1db4fa4` | 354/0/1／640/0/1 | 341/0/1 | `ok -` 53、`PASS -` 16（＋11 案）、history／projects 各 7 pass 0 fail |

- ignored：desktop 與 headless 皆只有 `commands::claude::tests::supported_commands_native_reads_project_commands`。check、tsc、compile exit 0。p2 合入後已重新建置 `node-sidecar/dist/server.mjs`（10:35）。
- 事後讀回：本機、`origin/feat/bat-profile-env`、`ls-remote` 皆為 `3784520`；兩個 chore(verify) 相對父 commit 0 個檔案變更、tree 相同；trailer 解析 Phase／Reviewed-SHA／Validated-SHA 皆正確；相對 base 7 個檔案 +869／−50。
- 已知限制：腳本中 sidecar「無 fail」核對的 `^# fail [1-9]` 樣式與 node --test 實際輸出（`ℹ fail 0`）不符，該子項實際只靠 exit 0 與 `^(not ok|FAIL)` 判定；事後人工讀 log 確認兩個 node --test 檔均 `ℹ fail 0`。
- 未驗證：實機驗收（G5）、cargo fmt／clippy、Windows。
- 證據：evidence/g3/（各階段完整 log、run-bat-p<N>.out、腳本與訊息檔）。
