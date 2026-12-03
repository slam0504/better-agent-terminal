本輪通過。r1 的 P1 已修正；P2 已補上有效重跑結果並撤回原判定。未發現阻擋合併的新問題，交接表格仍有一處舊狀態建議更新。

- 審查：`agents-scan-test-p3` 第 2 輪，依 `git-branch-workflow` 草案 4.4。
- 基準 SHA：`ec9c54403bfb0f072d23b165a7eb87f815a8fad6`
- 受審 SHA：`4bda7787bba5835adace8bbef774531025fd718e`
- 規劃依據：已讀取基準 SHA 的 `docs/plans/2026-12-03-agents-scan-test.md`「增補 v3」。
- 本機 HEAD 等於受審 SHA，工作目錄乾淨。本輪未修改檔案、未執行 git 寫入或 fetch。

**問題清單與 r1 處理結果**

1. **r1 P1：已修正。**

   [p3-dual-r2.sh:5](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/p3-dual-r2.sh:5) 使用完整測試名稱搭配 `--exact`，並先要求 `--list` 恰列一個測試。本輪直接執行指定 binary 的列舉指令，確實列出一個目標測試；本機 Cargo fingerprint 的 features 為 `default`、`desktop`。

   腳本第 18 行要求子程序退出碼為 0，且輸出包含 `running 1 test` 與 `test result: ok. 1 passed`；第 28 行以失敗輪數決定退出碼，已消除末尾 `echo` 導致永遠成功退出的問題。

   本輪另以既有成功、失敗原始輸出執行腳本的判定函式：成功輸出回傳 0；失敗輸出即使傳入退出碼 0，仍回傳 1。末尾判定在失敗輪數為 1 或 18 時均回傳 1。

2. **r1 P2：實質已修正；另有一處非阻擋的文字殘留。**

   [handoff-p3.md:7](/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/handoff-p3.md:7) 已明確標記舊並行及反向對照紀錄無效，撤回「未重現碰撞／重疊機率低」的推測；r2 區段另列修正版指令、結果及判定，符合保留原始紀錄、另補修正結論的要求。

   第 8 行「未驗證」仍寫「目錄碰撞在 G 版未能重現；Codex 審查尚未進行」，與後文的新結果不一致。建議同步更新表格；因第 7 行已導向 r2，且後文明確記載重現結果，此處不另列為阻擋問題。

**驗證結果**

本輪以程式逐份讀取保存的子程序原始輸出，核對測試數量、通過結果及彙總紀錄：

| 證據 | 輪數／子程序數 | 核對結果 |
|---|---:|---|
| `p3-dual-r2.log`、`.scratch/r2-out/` | 30／60 | 每個程序均執行 1 個測試並通過；0 失敗輪 |
| `p3-dual-r2-300.log`、`.scratch/r2-300/` | 300／600 | 每個程序均執行 1 個測試並通過；0 失敗輪 |
| `p3-dual-reverse-G-r2.log`、`.scratch/g-out/` | 300／600 | 每個程序均執行 1 個測試；18 個失敗程序分布於 18 輪 |

三組原始輸出與彙總的逐輪退出碼、PASS／FAIL 判定全部一致。保存腳本與 worktree 內 `.scratch/dual-r2.sh` 內容相同；`bash -n`、`git diff --check` 均通過。

G 版原始失敗包含：

- 最近既存上層目錄變成系統暫存目錄，而非預期的固定 fixture 根目錄。
- 刪除 `removed` 子樹時出現 `DirectoryNotEmpty`。
- 建立 removable subtree 時出現 `InvalidInput`。

這些結果與 G 共用固定目錄、相互建立及刪除 fixture 的風險一致。修正版 300 輪未觀察到相同失敗。

**反向對照與目錄碰撞判定**

交接記載 G 使用獨立 worktree `.scratch-p3-g` 與獨立 target `.scratch-p3-g-target`；環境紀錄支持在該 worktree 準備依賴，反向對照紀錄的 binary 路徑也指向獨立 target。相同 binary 檔名雜湊本身不能表示兩者共用 artifact。

G 原始輸出的固定目錄名稱及 panic 行號亦符合 G 程式碼，與修正版的唯一目錄實作有別。綜合上述證據，本輪接受反向對照作為碰撞重現的支持證據，未見沿用 p3 binary 的跡象。

修正版以 `create_dir` 成功取得目錄，既有候選名稱不會被覆用；只刪除自己建立的子樹與根目錄。搭配有效的雙程序多輪測試，規劃完成條件 3 已補足。r1 已成立的修改範圍、G 斷言保留、commit 來源及正式程式碼未變等結論沿用，不重做。

**未驗證項目與限制**

- 本輪未重新執行會建立 fixture 或編譯產物的測試、Cargo check、全套測試、TypeScript check 或 compile；環境為唯讀。並行結果來自保存輸出的獨立核對。
- r1 已核對的 desktop／headless 全套結果沿用：分別為 **309 passed／1 failed／1 ignored**、**287 passed／1 failed／1 ignored**，唯一失敗均為規劃允許的 frontmatter 測試；不能稱為全套通過。
- G worktree 與 target 已刪除，本輪確認兩路徑不存在且不在 worktree 清單內，因此無法重新核對其 binary、fingerprint 或完整編譯來源鏈。
- 未實測 Windows、兩個不同 worktree 各自啟動程序、panic 或清理失敗後的殘留行為。現有腳本是同一 binary 啟動兩個程序。
- 300 輪成功支持本次隔離驗證，不代表所有平台及排程下都已實測；目錄隔離保證仍由原子建立目錄的實作共同支持。

**試跑觀察**

Rust 在選中 0 個測試時仍可成功退出；本輪腳本已同時檢查測試數量與通過結果。原始子程序輸出保存在 `.scratch/`，使本輪能獨立核對彙總。審查期間 here-document 曾因唯讀限制無法建立暫存檔，改用 `python3 -c` 後完成核對，未產生檔案。

本次通過僅綁定上述受審 SHA；合入整合分支仍依規劃另行核定。

審查結論：通過