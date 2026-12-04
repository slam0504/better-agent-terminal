#!/bin/bash
# G3 bat-profile-env-p2：草案 4.5 步驟 1–2 接 4.6 步驟 1–2，同一次呼叫執行
source /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g3/scripts/bat-verify.sh; source /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g3/scripts/mr-verify.sh
cd /Users/eason/playground/external/better-agent-terminal-pe-integ || exit 1
LOG=/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g3/bat-profile-env-p2
mkdir -p "$LOG"
MSG="$(git rev-parse --git-dir)/wf-commit-msg.txt"
cp /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g3/scripts/msg-bat-profile-env-p2.txt "$MSG" || exit 1

unset MERGED_SHA
git fetch origin
REVIEWED=33c4309407083101bdc60875e515f6166ab757ed
STAGE=origin/feat/bat-profile-env-p2-sidecar-env

# 4.5-1 閱讀完整歷程
git log --reverse origin/feat/bat-profile-env.."$REVIEWED"

# skill §6-2 訊息檔 trailer 核對
test -n "$REVIEWED" \
  && T=$(git interpret-trailers --parse "$MSG") \
  && test "$(printf '%s\n' "$T" | grep '^Phase:')" = 'Phase: bat-profile-env-p2' \
  && test "$(printf '%s\n' "$T" | grep '^Reviewed-SHA:')" = "Reviewed-SHA: $REVIEWED" \
  && test "$(printf '%s\n' "$T" | grep '^Refs:')" = 'Refs: bat-profile-env-plan-v1' \
  || { echo "STOP: 訊息檔 trailer 核對失敗"; exit 1; }

# 4.5-2
test "$(git rev-parse "$STAGE")" = "$REVIEWED" \
  && test -z "$(git status --porcelain)" \
  && git merge --squash "$REVIEWED" \
  && git commit -F "$MSG" \
  && MERGED_SHA=$(git rev-parse HEAD)
rm -f "$MSG"
echo "MERGED_SHA=${MERGED_SHA:-<unset>}"

# 4.6-1
unset VERIFY_SHA
test -n "${MERGED_SHA:-}" \
  && test "$(git rev-parse HEAD)" = "$MERGED_SHA" \
  && test -z "$(git status --porcelain)" \
  && VERIFY_SHA=$(git rev-parse HEAD) \
  && echo "OK：受測版本 $VERIFY_SHA"

# 4.6-2（驗證結果行由驗證函式產出的 summary 組成）
test -n "${VERIFY_SHA:-}" \
  && bat_verify "$LOG" 53 16 \
  && test "$(git rev-parse HEAD)" = "$VERIFY_SHA" \
  && git diff --quiet HEAD \
  && git commit --only --allow-empty \
       -m "chore(verify): bat-profile-env-p2 整合驗證通過" \
       -m "驗證結果：$(cat /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g3/scripts/verify-head-bat-profile-env-p2.txt)$(awk 'BEGIN{ORS="；"}1' "$LOG/summary.txt")log：/Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g3/bat-profile-env-p2/。$(cat /Users/eason/playground/project/bat-mailroom/.scratch/profile-id-r5/g3/scripts/verify-tail.txt)" \
       --trailer "Validated-SHA: $VERIFY_SHA" \
       --trailer "Refs: bat-profile-env-plan-v1" \
       --trailer "Phase: bat-profile-env-p2" \
  && test "$(git rev-parse 'HEAD^{tree}')" = "$(git rev-parse "$VERIFY_SHA^{tree}")" \
  && git push origin feat/bat-profile-env \
  && echo "G3-STAGE-DONE bat-profile-env-p2 merged=$MERGED_SHA verify=$(git rev-parse HEAD)"
rc=$?
echo "exit=$rc"; exit $rc
