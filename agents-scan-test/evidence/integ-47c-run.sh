#!/bin/bash
# 4.7 步驟 1 合規重跑（2026-12-04，Main-Base f4d616a，使用者核定）。
# 每段核對以 && 串接；任一段失敗立即以非零退出碼結束，不進入下一段。
E=/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence
PLAN=docs/plans/2026-12-03-agents-scan-test.md
SH=src-tauri/src/commands/shell.rs
START=76d8c5df4ce1d161fd95b18df3aab2024b1c67d8
EXPECT_MAIN=f4d616a34ce2d9ea9652a06f3dbba6a75adc6a5e
P3_SHELL_BLOB=c7f159861dbdf7f73aa3bf363d67d31d0725eae7   # = 4bda778（p3 Reviewed-SHA）的 shell.rs
fail() { echo "FAIL: $1"; echo "HEAD=$(git rev-parse HEAD) PORCELAIN_LINES=$(git status --porcelain | wc -l | tr -d ' ')"; echo "=== end $(date '+%F %T %z')"; exit 1; }
echo "=== start $(date '+%F %T %z')"

# 1a（草案原文；前置加整合者核對：起點與 main 為核定版本）
unset MAIN_BASE VERIFY_SHA
git fetch origin \
  && test "$(git rev-parse HEAD)" = "$START" \
  && test "$(git rev-parse origin/feat/agents-scan-test)" = "$START" \
  && test "$(git rev-parse origin/main)" = "$EXPECT_MAIN" \
  && test -z "$(git status --porcelain)" \
  && MAIN_BASE=$(git rev-parse origin/main) \
  && git merge --no-edit "$MAIN_BASE" \
  && test -z "$(git status --porcelain)" \
  && VERIFY_SHA=$(git rev-parse HEAD) \
  && echo "OK：受測版本 $VERIFY_SHA，main 基準 $MAIN_BASE" \
  || fail "1a"

# 內容核對（整合者）：相對 Main-Base 只允許規劃書與 shell.rs；規劃書保持原內容；shell.rs 等於已審查 p3
git diff --name-only "$MAIN_BASE" "$VERIFY_SHA" > "$E/integ-47c-diff-vs-main.txt" \
  && test "$(cat "$E/integ-47c-diff-vs-main.txt")" = "$PLAN
$SH" \
  && test "$(git rev-parse "$VERIFY_SHA:$PLAN")" = "$(git rev-parse "$START:$PLAN")" \
  && test "$(git rev-parse "$VERIFY_SHA:$SH")" = "$P3_SHELL_BLOB" \
  && test "$(git rev-parse 4bda7787bba5835adace8bbef774531025fd718e:$SH)" = "$P3_SHELL_BLOB" \
  && test "$(git rev-parse "$VERIFY_SHA^1")" = "$START" \
  && test "$(git rev-parse "$VERIFY_SHA^2")" = "$MAIN_BASE" \
  && echo "OK：內容核對通過（相對 main 只差規劃書與 p3 shell.rs）" \
  || fail "內容核對"

# 1b（草案原文；<驗證指令> = 環境準備 + 三項驗證，輸出導向證據檔）
test -n "${VERIFY_SHA:-}" && test -n "${MAIN_BASE:-}" \
  && pnpm install --frozen-lockfile > $E/integ-47c-env.log 2>&1 \
  && (cd node-sidecar && pnpm install --frozen-lockfile) >> $E/integ-47c-env.log 2>&1 \
  && pnpm run build:tauri-sidecar >> $E/integ-47c-env.log 2>&1 \
  && pnpm run check:tauri-rust > $E/integ-47c-check.log 2>&1 \
  && pnpm run test:tauri-rust > $E/integ-47c-desktop.log 2>&1 \
  && cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless > $E/integ-47c-headless.log 2>&1 \
  && test "$(git rev-parse HEAD)" = "$VERIFY_SHA" \
  && git diff --quiet HEAD \
  && git commit --only --allow-empty \
       -m "chore(verify): agents-scan-test 合併回 main 前整合驗證通過" \
       -m "驗證結果：76d8c5d 的 4.7 步驟 1 執行中有一項整合者自加核對失敗卻未停止（審查 review-47-r1），依使用者核定以全部核對串接、失敗即停止的方式重跑，並併入新的 Main-Base。受測版本為 Validated-SHA（整合分支併入 Main-Base 的 merge；相對 Main-Base 只差規劃書與 p3 的 shell.rs 隔離修正）；環境準備後 pnpm run check:tauri-rust、pnpm run test:tauri-rust（desktop 全套）、cargo test --lib --no-default-features --features headless 全部 exit 0（輸出見 workflow-records:agents-scan-test/evidence/integ-47c-*）。未驗證：Windows、GUI、使用者驗收。" \
       --trailer "Validated-SHA: $VERIFY_SHA" \
       --trailer "Main-Base: $MAIN_BASE" \
       --trailer "Refs: agents-scan-test-plan-v1" \
  && test "$(git rev-parse 'HEAD^{tree}')" = "$(git rev-parse "$VERIFY_SHA^{tree}")" \
  && git push origin feat/agents-scan-test \
  || fail "1b"

echo "OK：全部完成"
echo "HEAD=$(git rev-parse HEAD) PORCELAIN_LINES=$(git status --porcelain | wc -l | tr -d ' ')"
git log --oneline -3
echo "=== end $(date '+%F %T %z')"
exit 0
