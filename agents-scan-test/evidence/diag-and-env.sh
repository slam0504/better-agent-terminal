#!/bin/bash
# 診斷重跑（base / p1 各 3 次，依序）→ 補 p1 環境（每步成功才繼續）
EV=/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence
BASE_WT=/Users/eason/playground/external/better-agent-terminal-integ
P1_WT=/Users/eason/playground/external/better-agent-terminal-p1
CMD='cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless'
KNOWN='commands::claude::tests::supported_agents_native_reads_frontmatter|remote_server::tests::login_deadline_bounds_partial_reads_and_can_be_cleared_after_auth'
mkdir -p "$EV/diag" "$EV/env"
SUM="$EV/diag/summary.txt"
: > "$SUM"

diag_ok=1
run_diag() { # label wt expected_sha n
  local label=$1 wt=$2 want=$3 n=$4
  local sha; sha=$(git -C "$wt" rev-parse HEAD)
  local dirty; dirty=$(git -C "$wt" status --porcelain --untracked-files=no)
  local log="$EV/diag/$label-run$n.log"
  if [ "$sha" != "$want" ] || [ -n "$dirty" ]; then
    echo "$label run$n: PRECHECK FAIL sha=$sha want=$want dirty=[$dirty]" | tee -a "$SUM"; return 2
  fi
  { echo "# sha=$sha"; echo "# cwd=$wt"; echo "# cmd=$CMD"; echo "# start=$(date '+%F %T')"; } > "$log"
  (cd "$wt" && $CMD) >> "$log" 2>&1
  local rc=$?
  echo "# exit=$rc end=$(date '+%F %T')" >> "$log"
  local result; result=$(grep -E '^test result:' "$log" | tail -1)
  local fails; fails=$(grep -E '^test .* \.\.\. FAILED$' "$log" | sed -E 's/^test (.*) \.\.\. FAILED$/\1/' | tr '\n' ' ')
  echo "$label run$n sha=$sha exit=$rc | $result | failed: ${fails:-none} | log=$(basename "$log") sha256=$(shasum -a 256 "$log" | cut -c1-64)" | tee -a "$SUM"
  if [ -z "$result" ]; then echo "  -> 無 test result 行（編譯失敗？）停止" | tee -a "$SUM"; return 2; fi
  for f in $fails; do
    if ! echo "$f" | grep -Eqx "$KNOWN"; then echo "  -> 未見過的失敗 $f，停止" | tee -a "$SUM"; return 2; fi
  done
  return 0
}

for n in 1 2 3; do
  run_diag base "$BASE_WT" 929c6468413397bc532433c6f4e6e393d578a3df $n || { diag_ok=0; break; }
done
if [ $diag_ok = 1 ]; then
  for n in 1 2 3; do
    run_diag p1 "$P1_WT" c4e4fbcb2930e213ed581f102207a354f9a3bda0 $n || { diag_ok=0; break; }
  done
fi
echo "DIAG_DONE diag_ok=$diag_ok" | tee -a "$SUM"

# ---- 補 p1 環境 ----
ES="$EV/env/summary.txt"
: > "$ES"
cd "$P1_WT" || exit 1
echo "# p1 HEAD=$(git rev-parse HEAD)" | tee -a "$ES"
git status --porcelain > "$EV/env/git-status-before.txt"
echo "before status lines: $(wc -l < "$EV/env/git-status-before.txt")" | tee -a "$ES"
i=0
while IFS= read -r step; do
  i=$((i+1))
  log="$EV/env/step$i.log"
  { echo "# cmd=$step"; echo "# start=$(date '+%F %T')"; } > "$log"
  bash -c "$step" >> "$log" 2>&1
  rc=$?
  echo "# exit=$rc end=$(date '+%F %T')" >> "$log"
  git status --porcelain > "$EV/env/git-status-after-step$i.txt"
  tracked=$(grep -v '^??' "$EV/env/git-status-after-step$i.txt")
  untracked=$(grep -c '^??' "$EV/env/git-status-after-step$i.txt")
  echo "step$i exit=$rc | $step | tracked_changes=$( [ -n "$tracked" ] && echo YES || echo none ) untracked=$untracked | log sha256=$(shasum -a 256 "$log" | cut -c1-64)" | tee -a "$ES"
  if [ -n "$tracked" ]; then git diff > "$EV/env/tracked-diff-step$i.patch"; echo "  -> 追蹤中檔案有變更，停止（未還原）" | tee -a "$ES"; break; fi
  if [ $rc != 0 ]; then echo "  -> 失敗，停止" | tee -a "$ES"; break; fi
done <<'STEPS'
pnpm install --frozen-lockfile
pnpm --dir node-sidecar install --frozen-lockfile
pnpm run build:tauri-sidecar
pnpm run check:tauri-rust
pnpm run test:tauri-rust
STEPS
echo "ENV_DONE" | tee -a "$ES"
