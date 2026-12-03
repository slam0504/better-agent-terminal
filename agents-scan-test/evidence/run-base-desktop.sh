#!/bin/bash
# base 929c646 完整 desktop 對照：與 p1 環境補齊相同五步，依序；每步保存 Git 狀態、指令、SHA、負載、原始輸出與雜湊
EV=/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence/base-desktop
WT=/Users/eason/playground/external/better-agent-terminal-integ
WANT=929c6468413397bc532433c6f4e6e393d578a3df
KNOWN='commands::claude::tests::supported_agents_native_reads_frontmatter|remote_server::tests::login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth|commands::shell::tests::reveal_target_falls_back_to_the_nearest_existing_ancestor'
ES="$EV/summary.txt"; : > "$ES"
cd "$WT" || exit 1
sha=$(git rev-parse HEAD)
echo "# base HEAD=$sha want=$WANT" | tee -a "$ES"
[ "$sha" = "$WANT" ] || { echo "SHA 不符，停止" | tee -a "$ES"; exit 2; }
git status --porcelain > "$EV/git-status-before.txt"
echo "before status lines: $(wc -l < "$EV/git-status-before.txt" | tr -d ' ')" | tee -a "$ES"
load() { echo "$(date '+%F %T') | $(uptime | sed 's/.*load averages*: //') | cargo=$(pgrep -x cargo | wc -l | tr -d ' ') rustc=$(pgrep -x rustc | wc -l | tr -d ' ')"; }
i=0
while IFS= read -r step; do
  i=$((i+1)); log="$EV/step$i.log"
  echo "step$i load-before: $(load)" | tee -a "$ES"
  { echo "# sha=$(git rev-parse HEAD)"; echo "# cwd=$WT"; echo "# cmd=$step"; echo "# start=$(date '+%F %T')"; } > "$log"
  bash -c "$step" >> "$log" 2>&1; rc=$?
  echo "# exit=$rc end=$(date '+%F %T')" >> "$log"
  echo "step$i load-after: $(load)" | tee -a "$ES"
  git status --porcelain > "$EV/git-status-after-step$i.txt"
  tracked=$(grep -v '^??' "$EV/git-status-after-step$i.txt")
  untracked=$(grep -c '^??' "$EV/git-status-after-step$i.txt")
  echo "step$i exit=$rc | $step | tracked_changes=$( [ -n "$tracked" ] && echo YES || echo none ) untracked=$untracked | log sha256=$(shasum -a 256 "$log" | cut -c1-64)" | tee -a "$ES"
  if [ -n "$tracked" ]; then git diff > "$EV/tracked-diff-step$i.patch"; echo "  -> 追蹤中檔案有變更，停止（未還原）" | tee -a "$ES"; break; fi
  if [ $i = 5 ]; then
    echo "  result: $(grep -E '^test result:' "$log" | tr '\n' ' ')" | tee -a "$ES"
    fails=$(grep -E '^test .* \.\.\. FAILED$' "$log" | sed -E 's/^test (.*) \.\.\. FAILED$/\1/')
    for f in $fails; do
      if echo "$f" | grep -Eqx "$KNOWN"; then echo "  failed(預期): $f" | tee -a "$ES"; else echo "  failed(未預期): $f -> 停止回報" | tee -a "$ES"; fi
    done
    for k in $(echo "$KNOWN" | tr '|' ' '); do grep -q "^test $k \.\.\. FAILED$" "$log" || echo "  預期失敗未出現: $k" | tee -a "$ES"; done
  elif [ $rc != 0 ]; then echo "  -> 失敗，停止" | tee -a "$ES"; break; fi
done <<'STEPS'
pnpm install --frozen-lockfile
pnpm --dir node-sidecar install --frozen-lockfile
pnpm run build:tauri-sidecar
pnpm run check:tauri-rust
pnpm run test:tauri-rust
STEPS
echo "DONE" | tee -a "$ES"
