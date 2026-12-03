// Monotonic clock for sidecar deadlines and tests: process.hrtime.bigint(), in nanoseconds.
// Whether Rust reads the same clock remains unverified (plan 9.1.2; CP-T1a-3).
import { randomUUID } from 'node:crypto'

// Minted once per sidecar process: identifies the process generation, not a verified clock.
const EPOCH = randomUUID()
let _clockOverride = null

export function monoNowNs() {
  return _clockOverride ? _clockOverride() : process.hrtime.bigint()
}

export function clockEpoch() {
  return EPOCH
}

// Test-only: pass a function returning a BigInt to install, undefined to clear.
export function __setMonoClockForTests(fn) {
  _clockOverride = typeof fn === 'function' ? fn : null
}
