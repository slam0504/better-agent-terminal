#!/bin/bash
# usage: dual-r2.sh <desktop-test-binary> <rounds> <sha-label> <outdir>
# 每輪同時啟動兩個程序；各子程序須 exit 0 且輸出含 "running 1 test" 與 "test result: ok. 1 passed"。
B=$1; N=$2; SHA=$3; OUT=$4
T=commands::shell::tests::reveal_target_falls_back_to_the_nearest_existing_ancestor
mkdir -p "$OUT"
echo "SHA=$SHA"
echo "BINARY=$B"
echo "TEST=$T"
echo "--- binary --exact --list ---"
LIST=$("$B" "$T" --exact --list 2>&1); echo "$LIST"
CNT=$(echo "$LIST" | grep -c ': test$')
echo "LISTED_TESTS=$CNT"
if [ "$CNT" -ne 1 ]; then echo "ABORT: --exact --list 未恰好列出 1 個測試"; exit 2; fi
echo "--- rounds ---"
fail=0
ok() { # file exitcode
  [ "$2" -eq 0 ] && grep -q 'running 1 test' "$1" && grep -q 'test result: ok. 1 passed' "$1"
}
for i in $(seq 1 $N); do
  "$B" "$T" --exact >"$OUT/r$i.a.out" 2>&1 & p1=$!
  "$B" "$T" --exact >"$OUT/r$i.b.out" 2>&1 & p2=$!
  wait $p1; r1=$?; wait $p2; r2=$?
  if ok "$OUT/r$i.a.out" $r1 && ok "$OUT/r$i.b.out" $r2; then s=PASS; else s=FAIL; fail=$((fail+1)); fi
  echo "round $i: exit=$r1,$r2 $s"
done
echo "ROUNDS=$N FAILED_ROUNDS=$fail"
[ "$fail" -eq 0 ]
