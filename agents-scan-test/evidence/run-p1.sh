cd /Users/eason/playground/external/better-agent-terminal-p1
E=/Users/eason/playground/external/better-agent-terminal-records/agents-scan-test/evidence
r(){ n=$1; shift; "$@" > $E/$n 2>&1; ec=$?; echo "exit code: $ec" >> $E/$n; echo "$n $ec" >> $E/run-status.txt; }
rm -f $E/run-status.txt
r p1-single-headless.log cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless scan_agents_dir_reads_frontmatter
r p1-headless-full.log cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless
r p1-check-tauri-rust.log pnpm run check:tauri-rust
r p1-test-tauri-rust.log pnpm run test:tauri-rust
echo done >> $E/run-status.txt
