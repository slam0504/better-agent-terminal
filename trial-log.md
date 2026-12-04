# 試跑紀錄（BAT）

## 2026-12-03 agents-scan-test p1
- 角色：階段執行者（Claude subagent）／整合者（Claude 主 session）
- 草案小節：4.3、規劃書完成條件
- 發生什麼事：(1) 新 worktree 沒有 node_modules 與 `node-sidecar/dist`，`pnpm run check:tauri-rust`／`test:tauri-rust` 在 Tauri build script 失敗（`resource path ../node-sidecar/dist/server.mjs doesn't exist`）；規劃書未列環境準備步驟。(2) headless 全套出現與本修正無關的失敗 `remote_server::tests::login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth`（`WouldBlock` vs `TimedOut`），同一測試在 fb6d835 的基準執行中通過。
- 怎麼處理：依使用者「結果不符就停止回報」停止，未送 Codex 審查，交使用者決定。
- 環境準備時間（8.1）：worktree 建立＋四項驗證約 102 秒（未含 pnpm install／sidecar 建置）。

## 2026-12-03 agents-scan-test 診斷重跑與補 p1 環境（整合者）
- 草案小節：4.3（worktree 環境準備）
- 發生什麼事：使用者核准 base 929c646／p1 c4e4fbc 各 3 次 headless；6 次皆 login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth 失敗（base 另有已知 agents 失敗）。補 p1 環境 5 步：前 4 步成功、無追蹤中檔案變更；test:tauri-rust 失敗 308 passed／2 failed（另見 commands::shell::tests::reveal_target_falls_back_to_the_nearest_existing_ancestor）。
- 怎麼處理：停止回報使用者，未送審。
- 環境準備時間（8.1）：p1 新 worktree 需 pnpm install（根目錄與 node-sidecar）＋build:tauri-sidecar 才能跑 desktop Rust 檢查。

## 2026-12-03 agents-scan-test-p2（計時測試）
- 角色：階段執行者／草案第 6 節模板 A：skill 指向的 `~/.claude/skills/git-branch-workflow/trial-templates.md` 不存在，subagent 改依草案第 6 節表格寫交接紀錄。
- 角色：審查者／4.4：Codex `-s read-only` 下 `TcpListener::bind` 遭 sandbox 拒絕（PermissionDenied），無法獨立重跑測試，只能讀原始紀錄；r1、r2 皆列為未驗證項目。
- 角色：審查者／4.4：r1 需修正（commit 訊息含未驗證的 Linux 陳述、註解措辭過強）；已推送的訊息不可改寫，以新 commit body 更正，squash 時沿用更正後事實。r2 通過（受審 SHA c78120d）。
- 角色：階段執行者／8.1：p2 worktree 環境準備（兩次 pnpm install --frozen-lockfile + build:tauri-sidecar）約 7.9 秒（pnpm store 已快取）；Rust 首次編譯未計時。
- 角色：整合者／4.5→4.6：使用者只核准 p2 的 4.5 squash（13c4c10，Reviewed-SHA c78120d，核對通過、無衝突），4.6 延後到 p1 與 shell 修正整合後一起做，因為完整 desktop 必須避開 s13 共用的暫存目錄，而且整合分支目前仍有 agents 與 shell 兩項已知失敗。草案要求 4.5 和 4.6 在同一個終端機連續執行（MERGED_SHA），沒有寫到「只合併、延後驗證」的情況；之後補做 4.6 時 MERGED_SHA 已不存在，需由人決定以哪個 SHA 作為受測版本。4.5 本身沒有推送步驟，13c4c10 目前只在本機，尚未推送。
- 角色：整合者／4.6：使用者 17:52 核准流程例外，先推送 p2 squash 13c4c10 到 feat/agents-scan-test 保存（推送前核對 HEAD、parent 7ad8e0d、遠端仍在 7ad8e0d、工作目錄乾淨），狀態標為「p2 已合併、整合待驗證」，不建立 chore(verify)。補做 4.6 的方式由使用者核定：最後一次 4.5 與 4.6 在同一次指令呼叫連續執行，使用當次的 MERGED_SHA。

## 2026-12-03 agents-scan-test-p3（shell 測試）
- 角色：整合者／4.3 起點規則：p3 依賴已合入的 p2，草案要求相依階段在前置階段通過 4.6（有 chore(verify)）後才打新 base tag；p2 的 4.6 依使用者核定延後。使用者 2026-12-03 核定 p3 直接從 13c4c10 建立，因此 `agents-scan-test-base-v2` 打在未經 4.6 的 13c4c10 上。
- 角色：整合者／4.1：規劃書增補 v3（ec9c544，tag agents-scan-test-plan-v3）在整合分支上，位於 base-v2 之後，所以 p3 分支不含 v3 文字；與 p2 情況相同，合併時不衝突。
- 內容來源：p3 先 cherry-pick s13 的 G 7073993（A3 PASS 只作為 G 的既有證據），再加測試目錄隔離 commit；隔離修正需另經 Codex 審查。

## 2026-12-03 agents-scan-test p1 最後一次 4.5＋4.6（整合者）
- 草案小節：4.5、4.6；skill 第 6 節調整 1、2。
- 發生什麼事：4.5 與 4.6 寫成同一支暫存腳本（放整合 worktree 的 git 目錄，結束後刪除）以一次呼叫執行，MERGED_SHA 由本次 squash 產生；`<驗證指令>` 以三個指令串接，各自輸出導向紀錄 worktree 的證據檔（重新導向不影響退出碼）。驗證 commit 的「驗證結果」文字在執行前寫定，只能寫「全部 exit 0」與證據路徑，數字另記在紀錄分支。所有核對通過，無例外。
- 觀察：p2、p3 合併時 4.6 延後，因此 `192db23` 這一個 chore(verify) 同時涵蓋 p1、p2、p3；草案以每個階段一個驗證紀錄為前提，延後驗證時一次驗證多階段的寫法未規定。
- 時間：4.5 到推送約 39 秒（target 已有快取）。

## 2026-12-03 agents-scan-test 4.7 步驟 1（整合者）
- 草案小節：4.7 步驟 1 與其衝突備註；skill 第 6 節調整 1。
- 發生什麼事：(1) 4.7 衝突備註要求在 1a 失敗後解衝突、執行接續行再接 1b，但跨工具呼叫時 MAIN_BASE 會消失，所以整合者把 1a、衝突處理、接續行、1b 寫成同一支腳本。(2) 整合者自加的衝突處理核對鏈有一項失敗（相對 main 差異清單漏列規劃書），但草案接續行只檢查工作目錄乾淨，不依賴前一段結果，因此流程繼續並推送了驗證紀錄。事後補跑未執行的核對全部成立，實質內容無誤，但屬「核對失敗未停止」。(3) `<驗證指令>` 前加入環境準備（pnpm install、build:tauri-sidecar），因 main 更動 lockfile 與 node-sidecar。
- 建議：腳本中自加的核對應以 `|| exit 1` 或把接續行串在其後，避免失敗後仍進入下一段；是否修訂草案由人決定。
- 時間：1a 到推送約 69 秒（target 有快取）。

## 2026-12-04 agents-scan-test 4.7 步驟 2–3（整合者）
- 草案小節：4.7 步驟 2、3；skill 第 6 節調整 1。
- 發生什麼事：main 主 checkout 有未追蹤的 `.pnpm-store/`（pnpm v10 store 空骨架，0 個檔案，12/1 建立；`node_modules/.modules.yaml` 的 storeDir 指向全域 store），步驟 3 的乾淨檢查會擋下。使用者核定確認來源後保留，加入主 checkout 的 `.git/info/exclude`，重新核對 porcelain 為 0 行，沒有略過檢查。
- 步驟 2 與 3 寫成同一支腳本（`agents-scan-test/evidence/integ-47d-merge-main.sh`）執行，步驟 2 後段加核定版本鎖定（FINAL=b7a29a3、Main-Base=f4d616a），推送後核對遠端 main、兩個 parent 與檔案樹。全部通過，main=20a69fc。推送被拒時腳本只停止，不自動執行草案的 reset。

## 2026-12-04 agents-scan-test 4.8 清理（整合者）
- 草案小節：4.8。
- 發生什麼事：p2、p3 因 4.6 延後，沒有同 Phase 的 `Validated-SHA` commit，草案原條件會擋下。使用者核定流程例外：p2、p3 改為核對 `agents-scan-test/shared-verification-48.md`（共同驗證 192db23→8eac514、b7a29a3→8003132、祖先關係、對照紀錄已推送）。p1 照原條件。其餘條件全部保留。
- 建議：草案可補「延後驗證時一個驗證紀錄涵蓋多個階段」的 4.8 核對寫法；是否修訂由人決定。

## 2026-12-04 bat-profile-env G2（p1、p2）
- 整合者／4.3：依 r6 §6 使用 `../better-agent-terminal-pe-integ`、`-pe-p1`、`-pe-p2`。p1、p2 平行派工。
- 環境準備（8.1）：p1 `pnpm install` 6.4 秒、sidecar 安裝＋建置約 2 秒；冷 target Step 0：check 9 秒、desktop test 57 秒、headless test 37 秒。p2 `pnpm install --frozen-lockfile` 約 6 秒。
- 階段執行者／4.3：新 worktree 沒有 `node-sidecar/dist/server.mjs`（gitignored），首次 `check:tauri-rust` 編譯失敗；補 `(cd node-sidecar && pnpm install --frozen-lockfile)` 與 `pnpm run build:tauri-sidecar` 後通過。r6 Step 0 與草案 4.3 未列此準備步驟，建議補上。
- 審查者／4.4：p1 r1 需修正——反向確認腳本以子字串篩選 channel，M9 傳 `resume` 同時移除 resume-session 與 client-resume，交接卻宣告符合。新 subagent 改完整名稱精確比對重做 M9（符合預期），確認 M8、M10 不受影響；r2 通過（受審 SHA dfb6ecd 未變）。建議：變異腳本應以完整識別字比對，並核對實際替換數量。
- 階段執行者／4.4：p1 遠端 headless fixture 因 `lock_owners` 為 private，改以真實登記建立 owner（window 為 None，r6 寫 Some("main")），只覆蓋「既有 owner 且已登記」分支；r1 審查判定仍符合 Task 1 C 意圖，其餘分支列限制。
- 階段執行者／4.4：p2 把 forkSession／getSupportedModels 改為新增獨立案例（r6 寫「延伸既有」），新增 11 案而非預想數；r1 審查判定符合意圖。
- 審查者／4.4：唯讀沙箱下 cargo 拿不到 `target/debug/.cargo-build-lock`、sidecar 測試無法建暫存目錄，皆未重跑；採交接 log。skill 所指 `trial-templates.md` 實際位於 `/Users/eason/playground/workflow/git-branch-workflow/`。

## 2026-12-04 bat-profile-env G3（整合者）
- 草案小節：4.5、4.6；skill 第 6 節調整 1、2。
- 發生什麼事：每階段一支腳本一次呼叫完成 4.5＋4.6；`<驗證指令>` 末端加入計數核對（python 讀 log，不符即回傳非 0），因此 chore(verify) 的「驗證結果」能寫入實測數字，不必事先寫定。訊息檔放整合 worktree 的 git 目錄，commit 後刪除；trailer 於 squash 前以 `interpret-trailers --parse` 核對通過。所有核對一次通過，無擋下。
- 環境準備（8.1）：整合 worktree 首次 pnpm／node-sidecar 安裝＋建置約 8 秒；p1 驗證（冷 target，含編譯）10:31→10:35 約 4 分鐘，p2 約 1 分鐘內。
- 觀察：自加的 sidecar fail 樣式 `^# fail` 與 node --test 輸出格式（`ℹ fail`）不符，該子項形同未生效，事後人工確認 0 fail；日後腳本應先用基準 log 測試核對樣式能命中。
