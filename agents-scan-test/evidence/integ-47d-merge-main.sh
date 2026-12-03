#!/bin/bash
# 4.7 步驟 2–3 合併並推送 main（2026-12-04，使用者核定：FINAL=b7a29a3、Main-Base=f4d616a，--no-ff）。
# 在 checkout main 的工作目錄執行。每段核對以 && 串接；任一段失敗立即以非零退出碼結束，不進入下一段。
# 推送被拒絕時只停止並回報，不自動 reset（草案的 reset --hard ORIG_HEAD 由整合者回報後再處理）。
EXPECT_FINAL=b7a29a3ef9ac915776e69846363434faa679c0c5
EXPECT_MAIN=f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e
fail() { echo "FAIL: $1"; echo "BRANCH=$(git branch --show-current) HEAD=$(git rev-parse HEAD) main=$(git rev-parse main) origin/main=$(git rev-parse origin/main) PORCELAIN_LINES=$(git status --porcelain | wc -l | tr -d ' ')"; echo "=== end $(date '+%F %T %z')"; exit 1; }
echo "=== start $(date '+%F %T %z')"
test "$(git rev-parse --show-toplevel)" = /Users/eason/playground/external/better-agent-terminal || fail "工作目錄不是主 checkout"

# 步驟 2（草案原文；後段加整合者核對：FINAL 與 Main-Base 為核定版本）
unset FINAL MAIN_BASE
git fetch origin \
  && F=$(git rev-parse origin/feat/agents-scan-test) \
  && B=$(git log -1 --format='%(trailers:key=Main-Base,valueonly)' "$F") \
  && test -n "$B" \
  && test "$(git rev-parse origin/main)" = "$B" \
  && test "$F" = "$EXPECT_FINAL" \
  && test "$B" = "$EXPECT_MAIN" \
  && FINAL=$F && MAIN_BASE=$B \
  && echo "OK：整合分支頂端是 4.7 驗證紀錄，遠端 main 仍是驗證時的版本（FINAL=$FINAL MAIN_BASE=$MAIN_BASE）" \
  || fail "步驟 2"

# 步驟 3（草案原文，不走 MR）
test -n "${FINAL:-}" && test -n "${MAIN_BASE:-}" \
  && git switch main \
  && test -z "$(git status --porcelain)" \
  && git merge --ff-only "$MAIN_BASE" \
  && test "$(git rev-parse main)" = "$MAIN_BASE" \
  && test "$(git rev-parse origin/main)" = "$MAIN_BASE" \
  && git merge --no-ff -m "Merge branch 'feat/agents-scan-test'" "$FINAL" \
  && git push origin main \
  || fail "步驟 3"

# 推送後核對（整合者）：遠端 main = 本機 merge；兩個 parent 依序為 MAIN_BASE、FINAL；檔案樹與 FINAL 相同
M=$(git rev-parse main)
git fetch origin \
  && test "$(git rev-parse origin/main)" = "$M" \
  && test "$(git ls-remote origin refs/heads/main | cut -f1)" = "$M" \
  && test "$(git rev-list --parents -n 1 "$M")" = "$M $MAIN_BASE $FINAL" \
  && test "$(git rev-parse "$M^{tree}")" = "$(git rev-parse "$FINAL^{tree}")" \
  && test -z "$(git status --porcelain)" \
  && echo "OK：推送後核對通過（main=$M parents=$MAIN_BASE $FINAL tree=$(git rev-parse "$M^{tree}")）" \
  || fail "推送後核對"

git log --oneline --graph -5
echo "=== end $(date '+%F %T %z')"
exit 0
