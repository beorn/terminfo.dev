/**
 * @failure iTerm2 grows from 80 to 81 columns on the first OSC 10 foreground-color write mid-run,
 *   invalidating subsequent rows against startup geometry; or startup writes when OSC 10 is silent
 *   or leaks sensitive data into the startup record (#34529 Piece 11).
 * @level l1
 * @consumer serve.ts startup before stty grant and CSI 18t corroboration for iTerm2 runs
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { expect, test } from "vitest"
import type { GeometryMeasurement } from "./owned-terminal.ts"
import { pickDifferentOsc10Color, settleITerm2Osc10Startup } from "./iterm2-startup.ts"

const measured = (rows: number, cols: number): GeometryMeasurement => ({
  status: "measured",
  at: "2026-12-31T05:00:00.000Z",
  source: "stty size on a /dev/fd reopen of the verified output device",
  rows,
  cols,
  stdout: `${rows} ${cols}\n`,
  stderr: "",
})

test("writes a clearly different OSC 10 color, waits for stable 25x81, writes old color back, waits again, and records both sizes", async () => {
  const writes: string[] = []
  const queries: string[] = []
  // Before write: 25x80; after different color: two 25x80 polls then five 25x81 polls;
  // after restoring old color: five 25x81 polls (stays 25x81).
  const sizes = [
    measured(25, 80),
    measured(25, 80),
    measured(25, 80),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
  ]
  let idx = 0
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => sizes[Math.min(idx++, sizes.length - 1)]!,
    queryWithSentinelOutcome: async (sequence, pattern) => {
      queries.push(sequence)
      if (sequence === "\x1b]10;?\x07") {
        const raw = "\x1b]10;rgb:1010/1010/1010\x1b\\\x1b[?64;1;2c"
        return { reason: "reply", match: pattern.exec(raw) }
      }
      const da1 = "\x1b[?64;1;2c"
      return { reason: "reply", match: pattern.exec(da1) }
    },
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual(["\x1b]10;rgb:eeee/eeee/eeee\x07", "\x1b]10;rgb:1010/1010/1010\x07"])
  expect(queries).toEqual(["\x1b]10;?\x07", "", ""])
  expect(result.stopReason).toBeUndefined()
  expect(result.settledGeometry).toMatchObject({ status: "measured", rows: 25, cols: 81 })
  expect(result.record).toEqual({
    status: "settled",
    wrote: true,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfterDifferent: { rows: 25, cols: 81 },
    sizeAfterRestore: { rows: 25, cols: 81 },
    sizeAfter: { rows: 25, cols: 81 },
    changed: true,
    changedBack: false,
    stableReads: 5,
    stableReadsAfterDifferent: 5,
    stableReadsAfterRestore: 5,
    polls: 12,
    pollsAfterDifferent: 7,
    pollsAfterRestore: 5,
    osc110ResetTarget: "profile-baseline-same-as-written",
  })
  // Record contains no raw terminal strings, paths, or secrets.
  expect(JSON.stringify(result.record)).not.toContain("1010")
  expect(JSON.stringify(result.record)).not.toContain("eeee")
})

test("stops and says so if the size changes back when restoring the original OSC 10 color", async () => {
  const writes: string[] = []
  const sizes = [
    measured(25, 80),
    // Phase 1 (different color): grows 80 -> 81
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    measured(25, 81),
    // Phase 2 (restore old color): shrinks back 81 -> 80
    measured(25, 80),
    measured(25, 80),
    measured(25, 80),
    measured(25, 80),
    measured(25, 80),
  ]
  let idx = 0
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => sizes[Math.min(idx++, sizes.length - 1)]!,
    queryWithSentinelOutcome: async (sequence, pattern) =>
      sequence === "\x1b]10;?\x07"
        ? { reason: "reply", match: pattern.exec("\x1b]10;rgb:1010/1010/1010\x07") }
        : { reason: "reply", match: pattern.exec("\x1b[?64c") },
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual(["\x1b]10;rgb:eeee/eeee/eeee\x07", "\x1b]10;rgb:1010/1010/1010\x07"])
  expect(result.settledGeometry).toBeUndefined()
  expect(result.stopReason).toMatch(/25x80 -> 25x81.*25x81 -> 25x80/)
  expect(result.record).toMatchObject({
    status: "reverted",
    wrote: true,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfterDifferent: { rows: 25, cols: 81 },
    sizeAfterRestore: { rows: 25, cols: 80 },
    sizeAfter: { rows: 25, cols: 80 },
    changed: true,
    changedBack: true,
  })
})

test("pickDifferentOsc10Color shifts every channel clearly away for rgb: and # formats", () => {
  expect(pickDifferentOsc10Color("rgb:1010/1010/1010")).toBe("rgb:eeee/eeee/eeee")
  expect(pickDifferentOsc10Color("rgb:ffff/ffff/ffff")).toBe("rgb:1111/1111/1111")
  expect(pickDifferentOsc10Color("rgb:0000/8080/f0f0")).toBe("rgb:eeee/1111/1111")
  expect(pickDifferentOsc10Color("#123456")).toBe("rgb:eeee/eeee/eeee")
  expect(pickDifferentOsc10Color("#fedcba")).toBe("rgb:1111/1111/1111")
})

test("records settled with changed=false when iTerm2 stays 25x80 after different color and restore", async () => {
  const writes: string[] = []
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, 80),
    queryWithSentinelOutcome: async (sequence, pattern) => {
      if (sequence === "\x1b]10;?\x07") {
        const raw = "\x1b]10;rgb:0000/0000/0000\x07"
        return { reason: "reply", match: pattern.exec(raw) }
      }
      return { reason: "reply", match: pattern.exec("\x1b[?64c") }
    },
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual(["\x1b]10;rgb:eeee/eeee/eeee\x07", "\x1b]10;rgb:0000/0000/0000\x07"])
  expect(result.settledGeometry).toMatchObject({ status: "measured", rows: 25, cols: 80 })
  expect(result.record).toMatchObject({
    status: "settled",
    wrote: true,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfterDifferent: { rows: 25, cols: 80 },
    sizeAfterRestore: { rows: 25, cols: 80 },
    sizeAfter: { rows: 25, cols: 80 },
    changed: false,
    changedBack: false,
    stableReads: 5,
    polls: 10,
  })
})

test("writes nothing and continues as today when OSC 10 gets no answer", async () => {
  const writes: string[] = []
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, 80),
    queryWithSentinelOutcome: async () => ({ reason: "timeout", match: null }),
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual([])
  expect(result.settledGeometry).toBeUndefined()
  expect(result.record).toEqual({
    status: "silent",
    wrote: false,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfterDifferent: { rows: 25, cols: 80 },
    sizeAfterRestore: { rows: 25, cols: 80 },
    sizeAfter: { rows: 25, cols: 80 },
    changed: false,
    changedBack: false,
    stableReads: 0,
    stableReadsAfterDifferent: 0,
    stableReadsAfterRestore: 0,
    polls: 0,
    pollsAfterDifferent: 0,
    pollsAfterRestore: 0,
  })
  expect("osc110ResetTarget" in result.record).toBe(false)
})

test("refuses to write back a malformed OSC 10 payload", async () => {
  const writes: string[] = []
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, 80),
    queryWithSentinelOutcome: async (_sequence, pattern) => ({
      reason: "reply",
      match: pattern.exec("\x1b]10;not a color;inject\x07"),
    }),
    write: (text) => void writes.push(text),
    sleep: async () => {},
  })

  expect(writes).toEqual([])
  expect(result.settledGeometry).toBeUndefined()
  expect(result.record).toEqual({
    status: "malformed",
    wrote: false,
    sizeBefore: { rows: 25, cols: 80 },
    sizeAfterDifferent: { rows: 25, cols: 80 },
    sizeAfterRestore: { rows: 25, cols: 80 },
    sizeAfter: { rows: 25, cols: 80 },
    changed: false,
    changedBack: false,
    stableReads: 0,
    stableReadsAfterDifferent: 0,
    stableReadsAfterRestore: 0,
    polls: 0,
    pollsAfterDifferent: 0,
    pollsAfterRestore: 0,
  })
  expect("osc110ResetTarget" in result.record).toBe(false)
})

test("reports unstable if stty never stabilizes within maxPolls and still writes original color back", async () => {
  let toggle = 0
  const writes: string[] = []
  const result = await settleITerm2Osc10Startup({
    readGeometry: async () => measured(25, toggle++ % 2 === 0 ? 80 : 81),
    queryWithSentinelOutcome: async (sequence, pattern) =>
      sequence === "\x1b]10;?\x07"
        ? { reason: "reply", match: pattern.exec("\x1b]10;rgb:1010/1010/1010\x07") }
        : { reason: "reply", match: pattern.exec("\x1b[?64c") },
    write: (text) => void writes.push(text),
    sleep: async () => {},
    maxPolls: 6,
  })

  expect(writes).toEqual(["\x1b]10;rgb:eeee/eeee/eeee\x07", "\x1b]10;rgb:1010/1010/1010\x07"])
  expect(result.record).toMatchObject({
    status: "unstable",
    wrote: true,
    polls: 12,
    pollsAfterDifferent: 6,
    pollsAfterRestore: 6,
    osc110ResetTarget: "profile-baseline-same-as-written",
  })
})

test("serve.ts iTerm2 startup settles on the same verified OwnedTerminal, keeps summary at 25x80, refuses copies, and feeds 25x81 to all four readers", () => {
  if (process.platform !== "linux") return
  const packageRoot = resolve(import.meta.dirname, "..", "..", "..")
  const dir = mkdtempSync(join(tmpdir(), "terminfo-iterm2-startup-"))
  const scriptPath = join(dir, "driver.ts")
  const outPath = join(dir, "result.json")
  const home = join(dir, "home")
  const captureDir = join(dir, "capture")
  const runId = "a".repeat(32)
  const script = `
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { mock } from "bun:test"

const outPath = process.env.RESULT_PATH!
const runId = process.env.TERMINFO_RUN_ID!
const home = process.env.HOME!
const captureDir = process.env.TERMINFO_CAPTURE_DIRECTORY!
const src = (name: string) => \`\${process.cwd()}/packages/terminfo.dev/src/\${name}\`
mkdirSync(home, { recursive: true })
mkdirSync(captureDir, { recursive: true })

// Start the real PTY at 25x80 before createOwnedTerminal runs.
assert.equal(spawnSync("stty", ["rows", "25", "cols", "80"], { stdio: ["inherit", "inherit", "pipe"] }).status, 0)

// Keep owned-terminal.ts 100% real (verifiedTerminalOwners, ownedTerminalVerifiedFor, recordSettledStartupGeometry).
const linuxClipboard = await import(src("linux-clipboard.ts"))
mock.module(src("linux-clipboard.ts"), () => ({
  ...linuxClipboard,
  createLinuxClipboardAdapter: async () => ({
    profile: "allow",
    assertOwned: async () => {},
    dispose: async () => {},
  }),
}))

const owned = await import(src("owned-terminal.ts"))
const tty = await import(src("tty.ts"))
const receipt = await import(src("disposable-receipt.ts"))
const unified = await import(src("probes/unified.ts"))
const catalog = await import(\`\${process.cwd()}/packages/catalog/src/index.ts\`)
;(globalThis as Record<string, unknown>).__TERMINFO_BUNDLED_SUITE__ = {
  manifest: {
    schemaVersion: 4,
    catalogIds: Object.keys(catalog.loadFeatures(\`\${process.cwd()}/content\`)).sort(),
    probeHash: "a".repeat(12),
    probes: { term: unified.ALL_PROBES.map((p: { id: string }) => p.id).sort() },
  },
  collectorRevision: "b".repeat(40),
}

// Create a REAL verified OwnedTerminal on this real PTY (registers in verifiedTerminalOwners WeakMap).
let capturedOwner: Awaited<ReturnType<typeof owned.createOwnedTerminal>> | undefined
let capturedRunId = ""
let verifiedDuringRun = false
let copyRefusal = ""
let nonMeasuredRefusal = ""

// Intercept stdout.write so writing a DIFFERENT OSC 10 resizes this real PTY from 25x80 -> 25x81 like iTerm2.
const origWrite = process.stdout.write.bind(process.stdout)
let resizedByOsc10 = false
process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
  const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("utf8") : ""
  if (text.includes("\\x1b]10;rgb:eeee/eeee/eeee\\x07")) {
    resizedByOsc10 = true
    assert.equal(spawnSync("stty", ["rows", "25", "cols", "81"], { stdio: ["inherit", "inherit", "pipe"] }).status, 0)
  }
  return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
}) as typeof process.stdout.write

const observedCalibrationGrids: Array<{ rows: number; cols: number } | undefined> = []

mock.module(src("detect.ts"), () => ({
  detectTerminal: () => ({ name: "iterm2", version: "3.6.11", os: "macos", osVersion: "15.0" }),
}))
mock.module(src("disposable-receipt.ts"), () => ({
  ...receipt,
  readDisposableReceipt: () => undefined,
}))
const realCreateOwnedTerminal = owned.createOwnedTerminal
mock.module(src("owned-terminal.ts"), () => ({
  ...owned,
  // Delegate to REAL createOwnedTerminal({ linux }) while platform is temporarily linux so
  // verifiedTerminalOwners holds the real owner; never mock ownedTerminalVerifiedFor or recordSettledStartupGeometry!
  createOwnedTerminal: async (opts: { captureRunId: string; out: NodeJS.WriteStream; expectedLaunchRunId: string }) => {
    capturedRunId = opts.captureRunId
    Object.defineProperty(process, "platform", { value: "linux", configurable: true })
    const realOwner = await realCreateOwnedTerminal({
      captureRunId: opts.captureRunId,
      out: opts.out,
      expectedLaunchRunId: opts.expectedLaunchRunId,
      linux: { receiptPath: "/dev/null", executable: "/usr/bin/env" },
    })
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
    Object.assign(realOwner, { hostedAppId: "iterm2", appPid: 4242 })
    const realDispose = realOwner.dispose.bind(realOwner)
    Object.assign(realOwner, {
      dispose: async () => {
        verifiedDuringRun = owned.ownedTerminalVerifiedFor(realOwner, opts.captureRunId, opts.out)
        try {
          owned.recordSettledStartupGeometry({ ...realOwner }, realOwner.geometryAtGrant)
        } catch (error) {
          copyRefusal = error instanceof Error ? error.message : String(error)
        }
        try {
          owned.recordSettledStartupGeometry(realOwner, {
            status: "unavailable",
            at: "2026-12-31T05:00:00.000Z",
            source: "stty size on a /dev/fd reopen of the verified output device",
            diagnostic: "fixture unavailable",
            stdout: "",
            stderr: "",
          })
        } catch (error) {
          nonMeasuredRefusal = error instanceof Error ? error.message : String(error)
        }
        return realDispose()
      },
    })
    capturedOwner = realOwner
    return realOwner
  },
}))
mock.module(src("darwin-capture.ts"), () => ({
  createDarwinCapture: async () => ({
    installCensus: {
      window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 0, width: 587, height: 462 } },
      observations: {},
      ownedWindows: [],
      takenAt: "2026-12-31T05:00:00.000Z",
    },
    capture: async () => { throw new Error("unexpected capture") },
    captureRaw: async () => { throw new Error("unexpected captureRaw") },
  }),
}))
const darwinInput = await import(src("darwin-input.ts"))
mock.module(src("darwin-input.ts"), () => ({
  ...darwinInput,
  createDarwinInput: async () => ({ refused: "fixture no input" }),
}))
const calibration = await import(src("capture-calibration.ts"))
mock.module(src("capture-calibration.ts"), () => ({
  ...calibration,
  calibrateCaptureOrigin: async (opts: { ctx: { rows: number; cols: number } }) => {
    observedCalibrationGrids.push({ rows: opts.ctx.rows, cols: opts.ctx.cols })
    throw Object.assign(new Error("fixture stop after observing grid"), { name: "CaptureCalibrationRefused" })
  },
}))
mock.module(src("tty.ts"), () => ({
  ...tty,
  withRawMode: async <T>(cb: () => Promise<T>) => cb(),
  drainStdin: async () => {},
  writeTTY: () => {},
  queryWithSentinelOutcome: async (sequence: string, pattern: RegExp) => {
    const raw =
      sequence === "\\x1b]10;?\\x07"
        ? "\\x1b]10;rgb:1010/1010/1010\\x1b\\\\\\x1b[?64;1;2c"
        : sequence === "\\x1b[18t"
          ? (resizedByOsc10 ? "\\x1b[8;25;81t" : "\\x1b[8;25;80t")
          : sequence === "\\x1b[>0q"
            ? "\\x1bP>|iTerm2 3.6.11\\x1b\\\\"
            : "\\x1b[?64;1;2c"
    return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
  },
}))

Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
const { startDaemon } = await import(src("serve.ts"))
void startDaemon()
const daemonDir = \`\${home}/.terminfo-dev/daemons\`
let registration: { port: number; token: string } | undefined
for (let attempt = 0; attempt < 50 && !registration; attempt++) {
  try {
    const daemonFiles = readdirSync(daemonDir)
    if (daemonFiles.length === 1) {
      registration = JSON.parse(readFileSync(\`\${daemonDir}/\${daemonFiles[0]}\`, "utf8")) as { port: number; token: string }
    }
  } catch {}
  if (!registration) await Bun.sleep(20)
}
assert.ok(registration, "daemon registration file did not appear")
try {
  const response = await fetch(\`http://127.0.0.1:\${registration.port}/probe\`, {
    method: "POST",
    headers: { Authorization: \`Bearer \${registration.token}\`, "Content-Type": "application/json" },
    body: JSON.stringify({ ids: ["cursor.hide"] }),
  })
  assert.equal(response.status, 200)
  const run = await response.json()

  assert.ok(capturedOwner, "owner must be created")
  const verifiedAfterDispose = owned.ownedTerminalVerifiedFor(capturedOwner, capturedRunId, process.stdout)

  writeFileSync(
    outPath,
    JSON.stringify({
      verifiedDuringRun,
      verifiedAfterDispose,
      copyRefusal,
      nonMeasuredRefusal,
      ownerGeometryAtGrant: capturedOwner.geometryAtGrant,
      observedCalibrationGrids,
      terminalOwnership: JSON.parse(run.rawReplies["collector.terminalOwnership"]),
      iterm2Osc10Startup: JSON.parse(run.rawReplies["collector.iterm2Osc10Startup"]),
      collectorGeometry: JSON.parse(run.rawReplies["collector.geometry"]),
      cursorHideResult: run.results.find((r: { featureId: string }) => r.featureId === "cursor.hide"),
    }),
  )
  process.exit(0)
} catch (error) {
  console.error(error)
  process.exit(1)
}
`
  writeFileSync(scriptPath, script)
  try {
    const run = spawnSync(
      "script",
      ["-qefc", `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`, "/dev/null"],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          RESULT_PATH: outPath,
          TERMINFO_RUN_ID: runId,
          TERMINFO_PROBE_HASH: "a".repeat(12),
          TERMINFO_SOURCE_REVISION: "b".repeat(40),
          TERMINFO_CAPTURE_DIRECTORY: captureDir,
          TERMINFO_DISPOSABLE_RECEIPT: join(dir, "unused-receipt.json"),
          TERMINFO_TARGET_ID: "iterm2",
          TERMINFO_TARGET_VERSION: "3.6.11",
          TERMINFO_MUX_KIND: "",
        },
        encoding: "utf8",
        timeout: 20_000,
      },
    )
    expect(run.status, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0)
    const result = JSON.parse(readFileSync(outPath, "utf8")) as {
      verifiedDuringRun: boolean
      verifiedAfterDispose: boolean
      copyRefusal: string
      nonMeasuredRefusal: string
      ownerGeometryAtGrant: { status: string; rows: number; cols: number }
      observedCalibrationGrids: Array<{ rows: number; cols: number } | undefined>
      terminalOwnership: { geometryAtGrant: { status: string; rows: number; cols: number } }
      iterm2Osc10Startup: Record<string, unknown>
      collectorGeometry: {
        grant: { status: string; rows: number; cols: number }
        corroboration: { status: string; rows: number; cols: number }
        checks: Array<{ featureId: string; pre?: { status: string; rows: number; cols: number } }>
      }
      cursorHideResult: { featureId: string; status: string }
    }

    // 1. Same verified OwnedTerminal object — ownedTerminalVerifiedFor stays true throughout the run
    //    (and drops cleanly on dispose); copies & non-measured geometry are refused.
    expect(result.verifiedDuringRun).toBe(true)
    expect(result.verifiedAfterDispose).toBe(false)
    expect(result.copyRefusal).toContain("unverified terminal owner")
    expect(result.nonMeasuredRefusal).toContain("non-measured startup geometry")
    expect(result.ownerGeometryAtGrant).toMatchObject({ status: "measured", rows: 25, cols: 81 })

    // 2. collector.terminalOwnership (owner.summary) keeps the first 25x80 size.
    expect(result.terminalOwnership.geometryAtGrant).toMatchObject({ status: "measured", rows: 25, cols: 80 })
    expect(result.iterm2Osc10Startup).toMatchObject({
      status: "settled",
      wrote: true,
      sizeBefore: { rows: 25, cols: 80 },
      sizeAfterDifferent: { rows: 25, cols: 81 },
      sizeAfterRestore: { rows: 25, cols: 81 },
      sizeAfter: { rows: 25, cols: 81 },
      changed: true,
      changedBack: false,
      osc110ResetTarget: "profile-baseline-same-as-written",
    })

    // 3. All four readers of ownedTerminal.geometryAtGrant see 25x81:
    //    (a) serve.ts:2535 — CSI 18t with 25x81 says "agree"
    expect(result.collectorGeometry.corroboration).toMatchObject({ status: "agree", rows: 25, cols: 81 })
    //    (b) unified.ts:997 — calibration grid receives 25x81 from ownedTerminal.geometryAtGrant
    expect(result.observedCalibrationGrids[0]).toEqual({ rows: 25, cols: 81 })
    expect(result.collectorGeometry.checks.find((c) => c.featureId === "collector.captureCalibration")).toMatchObject({
      featureId: "collector.captureCalibration",
      pre: { status: "measured", rows: 25, cols: 81 },
    })
    //    (c) unified.ts:1277 — pre-callback geometry gate sees grant=25x81 == pre=25x81 (not geometry-refused)
    expect(result.collectorGeometry.checks.find((c) => c.featureId === "cursor.hide")).toMatchObject({
      featureId: "cursor.hide",
      pre: { status: "measured", rows: 25, cols: 81 },
    })
    expect(result.cursorHideResult.status).not.toBe("geometry-refused")
    //    (d) unified.ts:2898 — collector.geometry.grant records 25x81
    expect(result.collectorGeometry.grant).toMatchObject({ status: "measured", rows: 25, cols: 81 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
