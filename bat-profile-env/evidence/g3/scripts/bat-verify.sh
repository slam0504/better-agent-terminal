# sourced by bat stage scripts; defines bat_verify <logdir> <expected_ok> <expected_PASS>
# returns 0 only if every command exits 0 and counts match; writes $1/summary.txt
bat_verify() {
  local D="$1" EOK="$2" EPASS="$3"
  mkdir -p "$D"
  pnpm run build:tauri-sidecar > "$D/build-sidecar.log" 2>&1 \
  && pnpm run check:tauri-rust > "$D/check.log" 2>&1 \
  && pnpm run test:tauri-rust > "$D/desktop.log" 2>&1 \
  && cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --features headless > "$D/headless.log" 2>&1 \
  && pnpm run test:sidecar > "$D/sidecar.log" 2>&1 \
  && pnpm exec tsc --noEmit --pretty false > "$D/tsc.log" 2>&1 \
  && pnpm run compile > "$D/compile.log" 2>&1 \
  && python3 -I - "$D" "$EOK" "$EPASS" <<'PY'
import re, sys, pathlib
d, eok, epass = pathlib.Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
IGN = "commands::claude::tests::supported_commands_native_reads_project_commands"
def res(name):
    t = (d/name).read_text(errors="replace")
    rs = [tuple(map(int, m)) for m in re.findall(r"test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored", t)]
    ign = sorted(set(re.findall(r"^test (\S+) \.\.\. ignored", t, re.M)))
    return rs, ign
dr, di = res("desktop.log"); hr, hi = res("headless.log")
ws = tuple(sum(x[i] for x in dr) for i in range(3)); hs = tuple(sum(x[i] for x in hr) for i in range(3))
s = (d/"sidecar.log").read_text(errors="replace")
ok = len(re.findall(r"^ok - ", s, re.M)); ps = len(re.findall(r"^PASS - ", s, re.M))
bad = len(re.findall(r"^(not ok|FAIL)\b", s, re.M)) + len(re.findall(r"^# fail [1-9]", s, re.M))
checks = {
  "desktop lib 354/0/1": (354,0,1) in dr,
  "workspace 640/0/1": ws == (640,0,1),
  "headless 341/0/1": hs == (341,0,1),
  "ignored only target": di == [IGN] and hi == [IGN],
  f"sidecar ok={eok}": ok == eok,
  f"sidecar PASS={epass}": ps == epass,
  "sidecar no fail": bad == 0,
}
lines = [f"{k}: {'OK' if v else 'MISMATCH'}" for k,v in checks.items()]
lines.append(f"actual: workspace={ws} headless={hs} desktop_results={dr} ignored_desktop={di} ignored_headless={hi} sidecar_ok={ok} sidecar_PASS={ps} sidecar_bad={bad}")
(d/"summary.txt").write_text("\n".join(lines)+"\n"); print("\n".join(lines))
sys.exit(0 if all(checks.values()) else 1)
PY
}
