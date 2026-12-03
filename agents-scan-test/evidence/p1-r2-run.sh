#!/bin/bash
cd /Users/eason/playground/external/better-agent-terminal-p1
E=/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence
SHA=$(git rev-parse HEAD)
run(){ n=$1; shift; { echo "# SHA: $SHA"; echo "# CMD: $*"; echo "# date: $(date)"; } > $E/p1-r2-$n.log; "$@" >> $E/p1-r2-$n.log 2>&1; echo "# EXIT: $?" >> $E/p1-r2-$n.log; }
run single cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless commands::claude::tests::scan_agents_dir_reads_frontmatter -- --exact
run check pnpm run check:tauri-rust
run desktop pnpm run test:tauri-rust
run headless cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless
echo done > $E/p1-r2-done.txt
