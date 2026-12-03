#!/bin/bash
# 4.8 清理 p1／p2／p3（2026-12-04，使用者核定）。在整合 worktree 執行。
# p1：草案原文。p2、p3：只把「同 Phase 的 Validated-SHA commit」條件換成核定的共同驗證核對，其餘照草案原文。
# 任一階段失敗立即以非零退出碼結束，不處理後續階段。
INTEG=/Users/eason/playground/external/better-agent-terminal-integ
REC=agents-scan-test/shared-verification-48.md
MAIN_MERGE=20a69fca18597950508fe8a27ddf0cb2f8b5f022
fail() { echo "FAIL: $1"; echo "=== end $(date '+%F %T %z')"; exit 1; }
echo "=== start $(date '+%F %T %z')"
test "$(git rev-parse --show-toplevel)" = "$INTEG" || fail "工作目錄不是整合 worktree"

# 前置：main 已推送且是 4.7 核對過的合併
git fetch origin \
  && test "$(git rev-parse origin/main)" = "$MAIN_MERGE" \
  && echo "OK：origin/main = $MAIN_MERGE" \
  || fail "前置 main 核對"

# 核定的共同驗證核對（取代 p2、p3 的同 Phase Validated-SHA 條件）
shared_ok() {  # $1=phase(p2|p3) $2=REVIEWED
  local P="^Phase: agents-scan-test-$1\$" SQ DOC
  SQ=$(git log -1 --all-match --grep="$P" --grep='^Reviewed-SHA:' --format=%H origin/feat/agents-scan-test) \
    && test -n "$SQ" \
    && DOC=$(git show "origin/workflow-records:$REC") \
    && printf '%s\n' "$DOC" | grep -Fxq -- "- MAP $1 squash=$SQ reviewed=$2 review=review-$1-r2.md" \
    && printf '%s\n' "$DOC" | grep -Fxq -- "- VERIFY 192db2375a0b75622ef7aa0709cda14b31368535 validated=8eac514a74f653929092f4cc25cc5344cb009318 scope=p1,p2,p3" \
    && printf '%s\n' "$DOC" | grep -Fxq -- "- VERIFY b7a29a3ef9ac915776e69846363434faa679c0c5 validated=8003132fba72027a0adb7103006443c7a34a6adb main-base=f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e scope=p1,p2,p3" \
    && test "$(git log -1 --format='%(trailers:key=Validated-SHA,valueonly)' 192db2375a0b75622ef7aa0709cda14b31368535)" = 8eac514a74f653929092f4cc25cc5344cb009318 \
    && test "$(git log -1 --format='%(trailers:key=Validated-SHA,valueonly)' b7a29a3ef9ac915776e69846363434faa679c0c5)" = 8003132fba72027a0adb7103006443c7a34a6adb \
    && test "$(git log -1 --format='%(trailers:key=Main-Base,valueonly)' b7a29a3ef9ac915776e69846363434faa679c0c5)" = f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e \
    && git merge-base --is-ancestor "$SQ" 8eac514a74f653929092f4cc25cc5344cb009318 \
    && git merge-base --is-ancestor "$SQ" 8003132fba72027a0adb7103006443c7a34a6adb \
    && git merge-base --is-ancestor 192db2375a0b75622ef7aa0709cda14b31368535 origin/feat/agents-scan-test \
    && git merge-base --is-ancestor b7a29a3ef9ac915776e69846363434faa679c0c5 origin/main \
    && echo "OK：$1 共同驗證核對通過（squash $SQ）"
}

# ---- p1（草案原文） ----
unset REVIEWED
P='^Phase: agents-scan-test-p1$'
STAGE=feat/agents-scan-test-p1-scan-dir
git fetch origin \
  && REVIEWED=$(git log -1 --all-match --grep="$P" --grep='^Reviewed-SHA:' \
       --format='%(trailers:key=Reviewed-SHA,valueonly)' origin/feat/agents-scan-test) \
  && test -n "$REVIEWED" \
  && test -n "$(git log -1 --all-match --grep="$P" --grep='^Validated-SHA:' --format=%H origin/feat/agents-scan-test)" \
  && test "$(git rev-parse "origin/$STAGE")" = "$REVIEWED" \
  && { ! git show-ref --verify --quiet "refs/heads/$STAGE" \
       || test "$(git rev-parse "$STAGE")" = "$REVIEWED"; } \
  && git push --force-with-lease="refs/heads/$STAGE:$REVIEWED" origin --delete "$STAGE" \
  && { ! git show-ref --verify --quiet "refs/heads/$STAGE" \
       || { { test ! -d ../better-agent-terminal-p1 || git worktree remove ../better-agent-terminal-p1; } \
            && git update-ref -d "refs/heads/$STAGE" "$REVIEWED"; }; } \
  && echo "OK：p1 清理完成（Reviewed-SHA $REVIEWED）" \
  || fail "p1"

# ---- p2（Validated 條件改為 shared_ok） ----
unset REVIEWED
P='^Phase: agents-scan-test-p2$'
STAGE=feat/agents-scan-test-p2-login-deadline
git fetch origin \
  && REVIEWED=$(git log -1 --all-match --grep="$P" --grep='^Reviewed-SHA:' \
       --format='%(trailers:key=Reviewed-SHA,valueonly)' origin/feat/agents-scan-test) \
  && test -n "$REVIEWED" \
  && shared_ok p2 "$REVIEWED" \
  && test "$(git rev-parse "origin/$STAGE")" = "$REVIEWED" \
  && { ! git show-ref --verify --quiet "refs/heads/$STAGE" \
       || test "$(git rev-parse "$STAGE")" = "$REVIEWED"; } \
  && git push --force-with-lease="refs/heads/$STAGE:$REVIEWED" origin --delete "$STAGE" \
  && { ! git show-ref --verify --quiet "refs/heads/$STAGE" \
       || { { test ! -d ../better-agent-terminal-p2 || git worktree remove ../better-agent-terminal-p2; } \
            && git update-ref -d "refs/heads/$STAGE" "$REVIEWED"; }; } \
  && echo "OK：p2 清理完成（Reviewed-SHA $REVIEWED）" \
  || fail "p2"

# ---- p3（Validated 條件改為 shared_ok） ----
unset REVIEWED
P='^Phase: agents-scan-test-p3$'
STAGE=feat/agents-scan-test-p3-shell-reveal
git fetch origin \
  && REVIEWED=$(git log -1 --all-match --grep="$P" --grep='^Reviewed-SHA:' \
       --format='%(trailers:key=Reviewed-SHA,valueonly)' origin/feat/agents-scan-test) \
  && test -n "$REVIEWED" \
  && shared_ok p3 "$REVIEWED" \
  && test "$(git rev-parse "origin/$STAGE")" = "$REVIEWED" \
  && { ! git show-ref --verify --quiet "refs/heads/$STAGE" \
       || test "$(git rev-parse "$STAGE")" = "$REVIEWED"; } \
  && git push --force-with-lease="refs/heads/$STAGE:$REVIEWED" origin --delete "$STAGE" \
  && { ! git show-ref --verify --quiet "refs/heads/$STAGE" \
       || { { test ! -d ../better-agent-terminal-p3 || git worktree remove ../better-agent-terminal-p3; } \
            && git update-ref -d "refs/heads/$STAGE" "$REVIEWED"; }; } \
  && echo "OK：p3 清理完成（Reviewed-SHA $REVIEWED）" \
  || fail "p3"

git fetch --prune origin
git worktree list
git branch -a | grep agents-scan-test
echo "=== end $(date '+%F %T %z')"
exit 0
