/**
 * Tests for Piece 50 step 4 (#34529): Kitty `--dump-bytes` raw-byte reader for `editing.decrqcra`
 * inside GNU Screen or tmux only.
 *
 * Exercises the real caller (`runProbeBatch` -> `editing.ts` -> `beginMuxSgrCommandRead` -> `muxChecksumGrade`),
 * sends BOTH finished Yes AND finished No (for Screen and tmux) through `parseObservation` and
 * `validateCurrentAssertions` in `packages/run-parser`, checks exact card wording, proves zero raw bytes
 * enter any record or artifact file, verifies every safeguard stays Open, and tests the launcher gate
 * and `extract_outer_kitty_bytes_control_record` in `scripts/linux-container-run.sh`.
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { LinuxMuxAttachmentProof, ProbeAssertion } from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { beginMuxSgrCommandRead } from "./app-semantic-state.ts"
import * as disposableReceipt from "./disposable-receipt.ts"
import type { DisposableReceipt } from "./disposable-receipt.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import { runProbeBatch } from "./probes/unified.ts"

const RUN_ID = "d".repeat(32)
const CONTROL_RUN_ID = "c".repeat(32)
const LAUNCHER = resolve(import.meta.dirname, "../../../scripts/linux-container-run.sh")

const DISPOSABLE_RECEIPT = {
  kind: "linux-container",
  runId: RUN_ID,
  collectedAt: "2026-12-31T18:30:00Z",
  sha256: `sha256:${"a".repeat(64)}`,
} satisfies DisposableReceipt

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

interface DecrqcraSimOpts {
  readonly mux: "screen" | "tmux"
  /** If true, the mux answers DECRQCRA with valid request-1 checksums (+1 delta on E->F). */
  readonly answersChecksum?: boolean
  /** Answer CSI 6 n behind DECRQCRA (condition c). Default true. */
  readonly answerCursor?: boolean
  /** Direct Kitty control record state (condition a). Default "valid". */
  readonly controlState?: "valid" | "unset" | "wrong-version" | "missing-command" | "missing-field"
  /** Raw bytes file behavior. Default "normal". */
  readonly bytesFileState?:
    | "normal"
    | "contains-decrqcra"
    | "contains-other-star-y"
    | "missing"
    | "empty"
    | "cut-off-mid-title"
    | "no-title"
    | "shrank"
    | "world-readable"
  /** Unique marker written into raw bytes so we can verify raw bytes never leak into any JSON record. */
  readonly secretPayload?: string
}

async function runDecrqcraThroughBatch(opts: DecrqcraSimOpts) {
  const dir = mkdtempSync(join(tmpdir(), "mux-decrqcra-bytes-"))
  const captureDir = join(dir, "artifacts")
  mkdirSync(captureDir, { recursive: true })
  const bytesPath = join(dir, "kitty-bytes.bin")
  const controlPath = join(dir, "outer-kitty-bytes-control.json")
  const muxVersion = opts.mux === "screen" ? "5.0.3" : "3.8a"
  const muxConfig = opts.mux === "tmux" ? 'tmux: focus-events on; set-titles on; set-titles-string "#T"' : "empty"
  const secretPayload = opts.secretPayload ?? "RAW-BYTES-MUST-NEVER-LEAK-MARKER"
  const bytesFileState = opts.bytesFileState ?? "normal"
  const controlState = opts.controlState ?? "valid"
  const answerCursor = opts.answerCursor ?? true

  try {
    if (bytesFileState !== "missing") {
      const initialPrefix = bytesFileState === "shrank" ? "STARTUP-PREFIX-THAT-WILL-BE-TRUNCATED-0123456789" : "STARTUP-PREFIX"
      const initialMode = bytesFileState === "world-readable" ? 0o644 : 0o600
      writeFileSync(bytesPath, bytesFileState === "empty" ? "" : initialPrefix, { mode: initialMode })
      chmodSync(bytesPath, initialMode)
    }

    if (controlState !== "unset") {
      const controlPayload =
        controlState === "valid"
          ? {
              terminalId: "kitty",
              controlRunId: CONTROL_RUN_ID,
              version: "0.51.1",
              executableSha256: "e".repeat(64),
              bytesFileLength: 512,
              bytesFileSha256: "f".repeat(64),
              commandPresent: true,
            }
          : controlState === "wrong-version"
            ? {
                terminalId: "kitty",
                controlRunId: CONTROL_RUN_ID,
                version: "0.49.2",
                executableSha256: "e".repeat(64),
                bytesFileLength: 512,
                bytesFileSha256: "f".repeat(64),
                commandPresent: true,
              }
            : controlState === "missing-command"
              ? { missing: "direct Kitty control kitty-bytes.bin does not contain the DECRQCRA command" }
              : {
                  terminalId: "kitty",
                  controlRunId: CONTROL_RUN_ID,
                  version: "0.51.1",
                  bytesFileLength: 512,
                  bytesFileSha256: "f".repeat(64),
                  commandPresent: false,
                }
      writeFileSync(controlPath, JSON.stringify(controlPayload))
      vi.stubEnv("TERMINFO_OUTER_KITTY_BYTES_CONTROL_RECORD", controlPath)
    } else {
      vi.stubEnv("TERMINFO_OUTER_KITTY_BYTES_CONTROL_RECORD", "")
    }

    vi.stubEnv("TERMINFO_DISPOSABLE_RECEIPT", "/fixture/disposable-receipt.json")
    vi.stubEnv("TERMINFO_CAPTURE_DIRECTORY", captureDir)
    vi.stubEnv("TERMINFO_KITTY_DUMP_BYTES", bytesPath)
    vi.stubEnv("TERMINFO_RUN_ID", RUN_ID)
    vi.stubEnv("TERMINFO_MUX_KIND", opts.mux)
    vi.stubEnv("TERMINFO_TARGET_ID", "kitty")
    vi.stubEnv("TERMINFO_TARGET_VERSION", "0.51.1")
    vi.spyOn(disposableReceipt, "readDisposableReceipt").mockReturnValue(DISPOSABLE_RECEIPT)
    vi.spyOn(disposableReceipt, "bindReceiptToRun").mockImplementation(() => {})
    vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)

    let editedToF = false
    let writtenBytes: Buffer | undefined
    const origWrite = process.stdout.write
    process.stdout.write = ((chunk: string | Uint8Array) => {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
      if (text.includes("\x1b[1;5HF")) editedToF = true

      if (text.includes("\x1b[1;1;1;1;1;5*y")) {
        if (opts.answersChecksum) {
          const reply = editedToF ? "\x1bP1!~0101\x1b\\\x1b[?1;2c" : "\x1bP1!~0100\x1b\\\x1b[?1;2c"
          queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
        } else {
          // Mux answered only DA1 sentinel, no checksum reply (condition d).
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[?1;2c")))
        }
        return true
      }

      if (text.includes("\x1b[6n")) {
        if (answerCursor) {
          queueMicrotask(() => process.stdin.emit("data", Buffer.from("\x1b[1;1R")))
        }
        return true
      }

      const titleMatch = /\x1b\]2;(tdv-title-[0-9a-f]{24})\x1b\\/.exec(text)
      if (titleMatch && bytesFileState !== "missing") {
        const nonce = titleMatch[1]!
        if (bytesFileState === "shrank") {
          truncateSync(bytesPath, 5)
        } else if (bytesFileState !== "empty") {
          const prefix = readFileSync(bytesPath)
          const extra =
            bytesFileState === "contains-decrqcra"
              ? `\x1b[1;1;1;1;1;5*y`
              : bytesFileState === "contains-other-star-y"
                ? `\x1b[2;0;1;1;1;5*y`
                : ""
          const tail =
            bytesFileState === "cut-off-mid-title"
              ? `${secretPayload}${extra}\x1b]2;${nonce}` // missing BEL/ST terminator!
              : bytesFileState === "no-title"
                ? `${secretPayload}${extra}${nonce}` // printed text only, no title OSC!
                : `${secretPayload}${extra}${nonce}\x1b]2;${nonce}\x07`
          const full = Buffer.concat([prefix, Buffer.from(tail, "latin1")])
          writtenBytes = full
          const mode = bytesFileState === "world-readable" ? 0o644 : 0o600
          writeFileSync(bytesPath, full, { mode })
          chmodSync(bytesPath, mode)
        }
      }
      return true
    }) as typeof process.stdout.write

    const muxAttachmentProof = {
      platform: "linux",
      mux: opts.mux,
      launchRunId: RUN_ID,
      collector: { pid: process.pid, ppid: process.ppid, processGroupId: process.pid, sessionId: process.pid },
      outer: { pid: 9999, executablePath: "/nix/store/kitty/bin/kitty", executableSha256: "e".repeat(64) },
      muxProcess: { pid: 8888, executablePath: `/usr/bin/${opts.mux}`, executableSha256: "1".repeat(64) },
      chain: [],
    } satisfies LinuxMuxAttachmentProof

    try {
      const batch = await runProbeBatch({
        ids: ["editing.decrqcra"],
        subject: {
          kind: "mux",
          id: opts.mux,
          version: muxVersion,
          os: "linux",
          outerTerminal: "kitty",
          config: muxConfig,
        },
        ownedTerminal: {
          geometrySource: "stty size on test PTY",
          geometryAtGrant: { status: "measured", rows: 24, cols: 80, source: "stty size on test PTY" },
          summary: "{}",
          muxAttachmentProof,
          readGeometry: async () => ({ status: "measured", rows: 24, cols: 80, source: "stty size on test PTY" }),
          dispose: async () => {},
        },
      })
      const row = batch.results.find((r) => r.featureId === "editing.decrqcra")
      const assertions = batch.assertions.filter((a) => a.featureId === "editing.decrqcra")
      const artifactFiles = readdirSync(captureDir)
      return { batch, row, assertions, writtenBytes, secretPayload, artifactFiles }
    } finally {
      process.stdout.write = origWrite
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function assertPassesRunParser(
  batch: Awaited<ReturnType<typeof runDecrqcraThroughBatch>>["batch"],
  expectedOutcome: "supported" | "unsupported",
  expectedAssertionType: "query_reply" | "buffer_state",
) {
  const featureId = "editing.decrqcra"
  const row = batch.results.find((r) => r.featureId === featureId)
  expect(row).toBeDefined()
  expect(row!.status).toBe(expectedOutcome)
  expect(row!.assertionType).toBe(expectedAssertionType)

  const assertions: ProbeAssertion[] = batch.assertions.filter((a) => a.featureId === featureId)
  expect(assertions).toHaveLength(1)
  expect(assertions[0]!.assertionType).toBe(expectedAssertionType)
  expect(assertions[0]!.kind).toBe(expectedOutcome === "supported" ? "positive" : "negative")

  const parsed = parseObservation(
    {
      featureId,
      outcome: expectedOutcome,
      assertionType: row!.assertionType,
      rawReplyRef: row!.rawReplyRef,
      ...(row!.note !== undefined && { note: row!.note }),
    },
    "mux-decrqcra-bytes.test",
    new Set([featureId]),
    batch.rawReplies,
    assertions,
    batch.screenshotRefs,
    batch.textSnapshotRefs,
    4,
  )
  expect(parsed.outcome).toBe(expectedOutcome)
  expect(parsed.assertionType).toBe(expectedAssertionType)

  expect(() =>
    validateCurrentAssertions(assertions, batch.rawReplies, batch.results, "mux", "mux-decrqcra-bytes.test"),
  ).not.toThrow()
}

// @failure Kitty --dump-bytes raw-byte reader for editing.decrqcra leaks raw bytes into records, runs outside Screen/tmux,
//   grades No when any of the 5 conditions fails, or emits unparseable Yes/No results.
// @consumer runProbeBatch -> editing.ts -> beginMuxSgrCommandRead -> muxChecksumGrade -> parseObservation.
describe("Piece 50 step 4: Kitty --dump-bytes raw-byte reader for editing.decrqcra (Screen and tmux only)", () => {
  it("grades finished Yes and finished No for Screen and tmux, records length+SHA-256 without leaking raw bytes, and passes parseObservation + validateCurrentAssertions", async () => {
    // 1) Finished Yes (valid request-1 checksum replies with +1 delta on E -> F)
    const yesRun = await runDecrqcraThroughBatch({ mux: "screen", answersChecksum: true })
    assertPassesRunParser(yesRun.batch, "supported", "query_reply")

    // 2) Finished No for Screen (all conditions a-d met)
    const screenNo = await runDecrqcraThroughBatch({ mux: "screen" })
    assertPassesRunParser(screenNo.batch, "unsupported", "buffer_state")
    expect(screenNo.row!.reason).toBe("Screen neither answers this command nor passes it on.")
    expect(screenNo.writtenBytes).toBeDefined()
    const expectedSha = createHash("sha256").update(screenNo.writtenBytes!).digest("hex")
    const outerRecord = JSON.parse(screenNo.batch.rawReplies["editing.decrqcra.outerCommands"]!)
    expect(outerRecord.detail.bytesFile.length).toBe(screenNo.writtenBytes!.length)
    expect(outerRecord.detail.bytesFile.sha256).toBe(expectedSha)
    expect(outerRecord.detail.directControl.controlRunId).toBe(CONTROL_RUN_ID)
    // Hard requirement: raw bytes NEVER appear in any record, rawReplies, assertions, or copied artifacts!
    expect(JSON.stringify(screenNo.batch)).not.toContain(screenNo.secretPayload)
    expect(screenNo.artifactFiles).toEqual([])

    // 3) Finished No for tmux (all conditions a-d met)
    const tmuxNo = await runDecrqcraThroughBatch({ mux: "tmux" })
    assertPassesRunParser(tmuxNo.batch, "unsupported", "buffer_state")
    expect(tmuxNo.row!.reason).toBe("tmux neither answers this command nor passes it on.")
    expect(JSON.stringify(tmuxNo.batch)).not.toContain(tmuxNo.secretPayload)
    expect(tmuxNo.artifactFiles).toEqual([])
  })

  it(
    "stays Open (probe-todo), never No, when DECRQCRA stands in raw bytes or any file/control/cursor condition fails",
    { timeout: 30_000 },
    async () => {
      const cases: readonly [string, DecrqcraSimOpts, RegExp][] = [
        [
          "exact DECRQCRA command stands in raw bytes",
          { mux: "screen", bytesFileState: "contains-decrqcra" },
          /appears in Kitty's raw bytes file/,
        ],
        [
          "rewritten CSI *y stands in raw bytes",
          { mux: "tmux", bytesFileState: "contains-other-star-y" },
          /appears in Kitty's raw bytes file/,
        ],
        ["raw bytes file missing", { mux: "screen", bytesFileState: "missing" }, /missing/],
        ["raw bytes file empty", { mux: "screen", bytesFileState: "empty" }, /empty/],
        ["raw bytes file cut off mid-title", { mux: "tmux", bytesFileState: "cut-off-mid-title" }, /cut off|title/],
        ["raw bytes file lacks passed-on title", { mux: "tmux", bytesFileState: "no-title" }, /cut off|title/],
        ["raw bytes file shrank below offset", { mux: "screen", bytesFileState: "shrank" }, /cut off|shrank/],
        ["raw bytes file accessible to others (0644)", { mux: "screen", bytesFileState: "world-readable" }, /0600/],
        ["cursor question behind DECRQCRA unanswered (condition c)", { mux: "screen", answerCursor: false }, /cursor-position/],
        ["direct Kitty control unset (condition a)", { mux: "screen", controlState: "unset" }, /control record/],
        ["direct Kitty control wrong version", { mux: "tmux", controlState: "wrong-version" }, /differs from outer Kitty/],
        ["direct Kitty control missing DECRQCRA", { mux: "screen", controlState: "missing-command" }, /does not contain/],
        ["direct Kitty control commandPresent=false", { mux: "tmux", controlState: "missing-field" }, /confirm DECRQCRA/],
      ]

      // Run sequentially because runDecrqcraThroughBatch stubs process.env and process.stdout.write.
      for (const [label, opts, pattern] of cases) {
        const run = await runDecrqcraThroughBatch(opts)
        expect(run.row?.status, label).toBe("probe-todo")
        expect(run.row?.reason, label).toMatch(pattern)
        expect(JSON.stringify(run.batch), `${label}: raw bytes must not leak`).not.toContain(run.secretPayload)
      }
    },
  )

  it("refuses Kitty raw-bytes reader for multiplexers other than Screen and tmux (e.g. zellij, herdr)", () => {
    for (const mux of ["zellij", "herdr"] as const) {
      const read = beginMuxSgrCommandRead({
        featureId: "editing.decrqcra",
        subject: { kind: "mux", id: mux, version: mux === "zellij" ? "0.46.1" : "0.9.5", os: "linux", outerTerminal: "kitty" },
      })
      expect(read.status, mux).toBe("unavailable")
    }
  })

  it("gates --dump-bytes in scripts/linux-container-run.sh strictly by screen/tmux (or direct opt-in) AND editing.decrqcra, and extracts direct Kitty control metadata cleanly", () => {
    const source = readFileSync(LAUNCHER, "utf8")
    const match = source.match(
      /if \[\[ "\$\{TERMINFO_MUX_KIND:-\}" == screen \|\| "\$\{TERMINFO_MUX_KIND:-\}" == tmux \|\|[\s\S]*?export TERMINFO_KITTY_DUMP_BYTES=\/out\/kitty-bytes\.bin\n {6}fi/,
    )
    expect(match, "kitty --dump-bytes guard block must exist in scripts/linux-container-run.sh").not.toBeNull()
    const block = match![0]
    expect(block).toContain("chmod 600 /out/kitty-bytes.bin")
    expect(block).toContain("target_launch_args+=(--dump-bytes /out/kitty-bytes.bin)")

    const evalGuard = (env: Record<string, string>) => {
      const script = block
        .replaceAll("/out/kitty-bytes.bin", "$TMP_BYTES")
        .replaceAll("target_launch_args+=", "ARGS+=")
      const res = spawnSync(
        "bash",
        [
          "-c",
          `ARGS=(); TMP_BYTES=$(mktemp); rm -f "$TMP_BYTES"; ${script}; printf '%s\\n' "\${ARGS[*]}"; rm -f "$TMP_BYTES"`,
        ],
        {
          env: {
            ...process.env,
            TERMINFO_MUX_KIND: "",
            TERMINFO_DUMP_COMMANDS: "",
            TERMINFO_PROBE_IDS: "null",
            ...env,
          },
          encoding: "utf8",
        },
      )
      expect(res.status, res.stderr).toBe(0)
      return res.stdout.includes("--dump-bytes")
    }

    // Enabled ONLY for screen/tmux + editing.decrqcra, or direct Kitty + TERMINFO_DUMP_COMMANDS=1 + editing.decrqcra
    expect(evalGuard({ TERMINFO_MUX_KIND: "screen", TERMINFO_PROBE_IDS: '["editing.decrqcra"]' })).toBe(true)
    expect(evalGuard({ TERMINFO_MUX_KIND: "tmux", TERMINFO_PROBE_IDS: '["editing.decrqcra"]' })).toBe(true)
    expect(evalGuard({ TERMINFO_DUMP_COMMANDS: "1", TERMINFO_PROBE_IDS: '["editing.decrqcra"]' })).toBe(true)

    // Disabled everywhere else
    expect(evalGuard({ TERMINFO_MUX_KIND: "screen", TERMINFO_PROBE_IDS: "null" })).toBe(false)
    expect(evalGuard({ TERMINFO_MUX_KIND: "screen", TERMINFO_PROBE_IDS: '["extensions.osc2-title"]' })).toBe(false)
    expect(evalGuard({ TERMINFO_MUX_KIND: "tmux", TERMINFO_PROBE_IDS: '["extensions.osc633-e"]' })).toBe(false)
    expect(evalGuard({ TERMINFO_MUX_KIND: "zellij", TERMINFO_PROBE_IDS: '["editing.decrqcra"]' })).toBe(false)
    expect(evalGuard({ TERMINFO_MUX_KIND: "herdr", TERMINFO_PROBE_IDS: '["editing.decrqcra"]' })).toBe(false)
    expect(evalGuard({ TERMINFO_PROBE_IDS: '["editing.decrqcra"]' })).toBe(false)

    // Test extract_outer_kitty_bytes_control_record with binary NUL bytes around DECRQCRA!
    const scratch = mkdtempSync(join(tmpdir(), "kitty-bytes-extract-"))
    try {
      const fnStart = source.indexOf("extract_outer_kitty_bytes_control_record()")
      const fnEnd = source.indexOf("\n# Write the host-measured facts", fnStart)
      const fnSource = source.slice(fnStart, fnEnd)

      const runJson = join(scratch, "v3-run.draft.json")
      const bytesBin = join(scratch, "kitty-bytes.bin")
      const outJson = join(scratch, "out.json")
      writeFileSync(
        runJson,
        JSON.stringify({
          runId: CONTROL_RUN_ID,
          subject: { kind: "term", id: "kitty", version: "0.51.1", mux: null, outerTerminal: null },
          provenance: { executable: { sha256: "e".repeat(64) } },
        }),
      )
      const binPayload = Buffer.concat([
        Buffer.from([0x00, 0xff, 0x01]),
        Buffer.from("ABCDE\x1b[1;1;1;1;1;5*y\x1b[c", "latin1"),
        Buffer.from([0x00, 0x02]),
      ])
      writeFileSync(bytesBin, binPayload, { mode: 0o600 })

      const okRes = spawnSync(
        "bash",
        ["-c", `${fnSource}\nextract_outer_kitty_bytes_control_record "$1" "$2"`, "_", runJson, outJson],
        { encoding: "utf8" },
      )
      expect(okRes.status, okRes.stderr).toBe(0)
      const extracted = JSON.parse(readFileSync(outJson, "utf8"))
      expect(extracted).toEqual({
        terminalId: "kitty",
        controlRunId: CONTROL_RUN_ID,
        version: "0.51.1",
        executableSha256: "e".repeat(64),
        bytesFileLength: binPayload.length,
        bytesFileSha256: createHash("sha256").update(binPayload).digest("hex"),
        commandPresent: true,
      })

      // Without DECRQCRA in kitty-bytes.bin -> { missing }
      writeFileSync(bytesBin, Buffer.from("ABCDE\x1b[c", "latin1"), { mode: 0o600 })
      const missingRes = spawnSync(
        "bash",
        ["-c", `${fnSource}\nextract_outer_kitty_bytes_control_record "$1" "$2"`, "_", runJson, outJson],
        { encoding: "utf8" },
      )
      expect(missingRes.status, missingRes.stderr).toBe(0)
      expect(JSON.parse(readFileSync(outJson, "utf8"))).toMatchObject({
        missing: expect.stringContaining("does not contain the DECRQCRA command"),
      })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
