#!/bin/bash
# 4.7 步驟 1 合規重跑（2026-12-04，使用者核定）。所有核對以 && 串接；任一失敗後續不執行。
E=/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence
echo "=== start $(date '+%F %T %z')"
# 1a（草案原文，前置加兩項整合者核對：起點與 main 未變動）
unset MAIN_BASE VERIFY_SHA
git fetch origin \
  && test "$(git rev-parse HEAD)" = "76d8c5df4ce1d161fd95b18df3aab2024b1c67d8" \
  && test "$(git rev-parse origin/feat/agents-scan-test)" = "76d8c5df4ce1d161fd95b18df3aab2024b1c67d8" \
  && test "$(git rev-parse origin/main)" = "24748f1c8e3d623c39932ead2edebf3604dbe7b2" \
  && test -z "$(git status --porcelain)" \
  && MAIN_BASE=$(git rev-parse origin/main) \
  && git merge --no-edit "$MAIN_BASE" \
  && test -z "$(git status --porcelain)" \
  && VERIFY_SHA=$(git rev-parse HEAD) \
  && echo "OK：受測版本 $VERIFY_SHA，main 基準 $MAIN_BASE"
echo "1a exit=$? MAIN_BASE=$MAIN_BASE VERIFY_SHA=$VERIFY_SHA"
# 1b（草案原文；<驗證指令> = 環境準備 + 三項驗證，輸出導向證據檔）
test -n "${VERIFY_SHA:-}" && test -n "${MAIN_BASE:-}" \
  && pnpm install --frozen-lockfile > $E/integ-47b-env.log 2>&1 \
  && (cd node-sidecar && pnpm install --frozen-lockfile) >> $E/integ-47b-env.log 2>&1 \
  && pnpm run build:tauri-sidecar >> $E/integ-47b-env.log 2>&1 \
  && pnpm run check:tauri-rust > $E/integ-47b-check.log 2>&1 \
  && pnpm run test:tauri-rust > $E/integ-47b-desktop.log 2>&1 \
  && cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless > $E/integ-47b-headless.log 2>&1 \
  && test "$(git rev-parse HEAD)" = "$VERIFY_SHA" \
  && git diff --quiet HEAD \
  && git commit --only --allow-empty \
       -m "chore(verify): agents-scan-test 合併回 main 前整合驗證通過（重跑）" \
       -m "驗證結果：76d8c5d 的 4.7 步驟 1 執行中有一項整合者自加核對失敗卻未停止（審查 review-47-r1），依使用者核定以全部核對串接的方式重跑。受測版本為 Validated-SHA（tree 與 7066dc2 相同，相對 Main-Base 只多規劃書與 p3 的 shell.rs 測試）；環境準備後 pnpm run check:tauri-rust、pnpm run test:tauri-rust（desktop 全套）、cargo test --lib --no-default-features --features headless 全部 exit 0（輸出見 workflow-records:agents-scan-test/evidence/integ-47b-*）。未驗證：Windows、GUI、使用者驗收。" \
       --trailer "Validated-SHA: $VERIFY_SHA" \
       --trailer "Main-Base: $MAIN_BASE" \
       --trailer "Refs: agents-scan-test-plan-v1" \
  && test "$(git rev-parse 'HEAD^{tree}')" = "$(git rev-parse "$VERIFY_SHA^{tree}")" \
  && git push origin feat/agents-scan-test
echo "1b exit=$?"
echo "HEAD=$(git rev-parse HEAD) PORCELAIN_LINES=$(git status --porcelain | wc -l | tr -d ' ')"
git log --oneline -3
echo "=== end $(date '+%F %T %z')"
