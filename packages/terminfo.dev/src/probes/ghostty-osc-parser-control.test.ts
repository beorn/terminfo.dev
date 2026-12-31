/**
 * @failure Ghostty 1.4.0 Linux's 12 unimplemented OSC rows either fail to grade Unsupported with the exact required
 *   parser-control wording when a valid `ghostty-osc-parser` control record (built from the same `pkgs.ghostty.src`
 *   with `unknown_max_bytes = 1024`) and clean delivered CPR-only sends are supplied, OR grade Unsupported when any
 *   safeguard fails (missing control record, different source archive SHA-256, different Ghostty version, OSC 2 or
 *   OSC 8 not known, made-up 7999 known, truncated parser text, missing ST or BEL ending, row command known,
 *   unanswered CPR, unexpected answer beside CPR, or missing A/C/D member on `extensions.osc-633-vscode`), OR
 *   finished Yes/No rows fail the run's own reader (`parseObservation` / `validateCurrentAssertions` / `parseRun`),
 *   OR Ghostty macOS / cmux / Ghostty Linux `osc3008-context` declarations are disturbed (#34529 Piece 55 step 2).
 * @level l1
 * @consumer `runProbeBatch`, `readGhosttyParserControlRecord`, `resolveEnvGhosttyDeliveredBuild`,
 *   `appSemanticDeclarations`, `scripts/linux-container-run.sh`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  GHOSTTY_PARSER_KNOWN_OSC2,
  GHOSTTY_PARSER_KNOWN_OSC8,
  GHOSTTY_PARSER_RECORD_NOTE,
  GHOSTTY_PARSER_ROW_COMMANDS,
  GHOSTTY_PARSER_UNKNOWN_7999,
  GHOSTTY_PARSER_UNKNOWN_MAX_BYTES,
  checkGhosttyParserControlVerdict,
  validateGhosttyParserControlBuild,
  type GhosttyDeliveredBuild,
  type GhosttyOscCommandResult,
  type GhosttyOscEndingResult,
  type GhosttyOscParserControlRecord,
  type ProbeSubject,
} from "@terminfo/probe-defs"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import { validateCurrentAssertions } from "../../../run-parser/src/observations.ts"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../../admin/versions.ts"
import { appSemanticDeclarations, declarations } from "../app-semantic-state.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import {
  readGhosttyParserControlRecord,
  resolveEnvGhosttyDeliveredBuild,
  runProbeBatch,
  sha256HexFromSri,
  type ProbeCapture,
} from "./unified.ts"

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const originalWrite = process.stdout.write
const GHOSTTY_1_4_0_SOURCE_SRI = "sha256-1pK7m5/Z8FabgPSlqi266DNmf2PWH97eiLlVWplESG8="
const GHOSTTY_1_4_0_ARCHIVE_SHA = "d692bb9b9fd9f0569b80f4a5aa2dbae833667f63d61fdede88b9555a9944486f"
const GHOSTTY_1_4_0_OTHER_ARCHIVE_SHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const DELIVERED_BUILD: GhosttyDeliveredBuild = {
  version: "1.4.0",
  sourceArchiveSha256: GHOSTTY_1_4_0_ARCHIVE_SHA,
}

const ALL_12_ROWS = Object.keys(GHOSTTY_PARSER_ROW_COMMANDS)

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function unknownEnding(payload: string, truncated = false): GhosttyOscEndingResult {
  return { tag: "unknown", truncated, content: payload }
}

function knownEnding(tag: string): GhosttyOscEndingResult {
  return { tag, truncated: false }
}

function makeControlRecord(
  overrides: {
    version?: string
    sourceArchiveSha256?: string
    unknownMaxBytes?: number
    osc2?: GhosttyOscCommandResult
    osc8?: GhosttyOscCommandResult
    madeUp7999?: GhosttyOscCommandResult
    commandOverrides?: Readonly<Record<string, GhosttyOscCommandResult>>
  } = {},
): GhosttyOscParserControlRecord {
  const allPayloads = [...new Set(Object.values(GHOSTTY_PARSER_ROW_COMMANDS).flat())]
  const commands: Record<string, GhosttyOscCommandResult> = {}
  for (const payload of allPayloads) {
    commands[payload] = overrides.commandOverrides?.[payload] ?? {
      payload,
      st: unknownEnding(payload),
      bel: unknownEnding(payload),
    }
  }
  return {
    terminalId: "ghostty",
    version: overrides.version ?? "1.4.0",
    sourceArchiveSha256: overrides.sourceArchiveSha256 ?? GHOSTTY_1_4_0_ARCHIVE_SHA,
    unknownMaxBytes: overrides.unknownMaxBytes ?? GHOSTTY_PARSER_UNKNOWN_MAX_BYTES,
    controls: {
      osc2: overrides.osc2 ?? {
        payload: GHOSTTY_PARSER_KNOWN_OSC2,
        st: knownEnding("change_window_title"),
        bel: knownEnding("change_window_title"),
      },
      osc8: overrides.osc8 ?? {
        payload: GHOSTTY_PARSER_KNOWN_OSC8,
        st: knownEnding("hyperlink_start"),
        bel: knownEnding("hyperlink_start"),
      },
      madeUp7999: overrides.madeUp7999 ?? {
        payload: GHOSTTY_PARSER_UNKNOWN_7999,
        st: unknownEnding(GHOSTTY_PARSER_UNKNOWN_7999),
        bel: unknownEnding(GHOSTTY_PARSER_UNKNOWN_7999),
      },
    },
    commands,
  }
}

function ownedGeometry(rows = 30, cols = 100) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T10:50:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function stubOwnedGhosttyTty(options: {
  replyForWrite?: (chunk: string) => string | undefined
  written?: string[]
  cpr?: string
  da1?: string
} = {}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue("disposable")
  const cpr = options.cpr ?? "\x1b[1;1R"
  const da1 = options.da1 ?? "\x1b[?62;22c"
  const written = options.written ?? []
  const write = (chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    written.push(text)
    const custom = options.replyForWrite?.(text)
    if (custom !== undefined) {
      if (custom.length > 0) queueMicrotask(() => process.stdin.emit("data", Buffer.from(custom)))
      return true
    }
    if (text.includes("\x1b[>0q")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(`\x1bP>|ghostty 1.4.0\x1b\\${da1}`)))
    } else if (text.includes("\x1b[6n") && text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(`${cpr}${da1}`)))
    } else if (text.includes("\x1b[6n")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(cpr)))
    } else if (text.includes("\x1b[c")) {
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(da1)))
    }
    return true
  }
  process.stdout.write = write as typeof process.stdout.write
  return written
}

async function runGhosttyBatch(options: {
  ids: string[]
  ghosttyParserControl?: GhosttyOscParserControlRecord
  ghosttyParserControlRecordPath?: string
  ghosttyDeliveredBuild?: GhosttyDeliveredBuild
  capture?: ProbeCapture
  replyForWrite?: (chunk: string) => string | undefined
  written?: string[]
}) {
  stubOwnedGhosttyTty({
    ...(options.replyForWrite && { replyForWrite: options.replyForWrite }),
    ...(options.written && { written: options.written }),
  })
  const subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os"> = {
    kind: "term",
    id: "ghostty",
    version: "1.4.0",
    os: "linux",
  }
  const reviewedDeclarations = declarations.map((entry) => ({
    ...entry,
    reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
  }))
  return runProbeBatch({
    ids: options.ids,
    subject,
    askReader: true,
    appDeclarations: appSemanticDeclarations(subject, undefined, reviewedDeclarations),
    ownedTerminal: ownedGeometry(),
    captureRunId: "25800000000000000000000000000258",
    ...(options.capture && { capture: options.capture }),
    ...(options.ghosttyParserControl && { ghosttyParserControl: options.ghosttyParserControl }),
    ...(options.ghosttyParserControlRecordPath && {
      ghosttyParserControlRecordPath: options.ghosttyParserControlRecordPath,
    }),
    ...(options.ghosttyDeliveredBuild && { ghosttyDeliveredBuild: options.ghosttyDeliveredBuild }),
  })
}

describe("Ghostty offline OSC parser control guards and declarations (#34529 Piece 55 step 2)", () => {
  test("sha256HexFromSri converts Ghostty 1.4.0 derived source SRI accurately and resolveEnvGhosttyDeliveredBuild reads it", () => {
    expect(sha256HexFromSri(GHOSTTY_1_4_0_SOURCE_SRI)).toBe(GHOSTTY_1_4_0_ARCHIVE_SHA)
    const prev = process.env.TERMINFO_TARGET_SOURCE_SRI
    try {
      process.env.TERMINFO_TARGET_SOURCE_SRI = GHOSTTY_1_4_0_SOURCE_SRI
      expect(resolveEnvGhosttyDeliveredBuild("1.4.0")).toEqual(DELIVERED_BUILD)
    } finally {
      if (prev === undefined) delete process.env.TERMINFO_TARGET_SOURCE_SRI
      else process.env.TERMINFO_TARGET_SOURCE_SRI = prev
    }
  })

  test("declares exactly the 12 Ghostty 1.4.0 Linux rows (excluding osc3008-context) and requires A, C, D for osc-633-vscode", () => {
    expect(ALL_12_ROWS).toHaveLength(12)
    expect(GHOSTTY_PARSER_ROW_COMMANDS["extensions.osc3008-context"]).toBeUndefined()
    expect(GHOSTTY_PARSER_ROW_COMMANDS["extensions.osc-633-vscode"]).toEqual(["633;A", "633;C", "633;D;0"])
  })

  test("app-semantic-state removes the 12 Linux Ghostty 1.4.0 Untestable entries while keeping osc3008-context, macOS Ghostty, and cmux intact", () => {
    const reviewedDeclarations = declarations.map((entry) => ({
      ...entry,
      reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
    }))
    const bus = {
      observedAt: "2026-12-31T10:50:00.000Z",
      address: "absent" as const,
      socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
    }
    const linuxDecl = appSemanticDeclarations(
      { kind: "term", id: "ghostty", version: "1.4.0", os: "linux" },
      bus,
      reviewedDeclarations,
    )
    for (const id of ALL_12_ROWS) {
      expect(linuxDecl[id], `Ghostty 1.4.0 Linux must not declare ${id} Untestable`).toBeUndefined()
    }
    expect(Object.keys(linuxDecl).sort()).toEqual([
      "extensions.notifications",
      "extensions.osc3008-context",
      "extensions.osc777-notify",
      "extensions.osc8",
    ])

    const macDecl = appSemanticDeclarations(
      { kind: "term", id: "ghostty", version: "1.4.0", os: "macos" },
      undefined,
      reviewedDeclarations,
    )
    expect(macDecl["extensions.osc633-a"]).toContain("Untestable (no way)")
    expect(macDecl["extensions.osc-633-vscode"]).toContain("Untestable (no way)")

    const cmuxDecl = appSemanticDeclarations(
      { kind: "term", id: "cmux", version: "0.65.2", os: "macos" },
      undefined,
      reviewedDeclarations,
    )
    expect(cmuxDecl["extensions.osc176-app-id"]).toContain("Untestable (no way)")
    expect(cmuxDecl["extensions.osc666-termprop"]).toContain("Untestable (no way)")
    expect(cmuxDecl["extensions.osc633-e"]).toContain("Untestable (no way)")
  })

  test("pure build and verdict validators accept valid records and reject each safeguard violation", () => {
    const valid = makeControlRecord()
    expect(validateGhosttyParserControlBuild(valid, DELIVERED_BUILD)).toBeUndefined()
    expect(checkGhosttyParserControlVerdict(valid, ["176;terminfo-test"])).toBeUndefined()
    expect(checkGhosttyParserControlVerdict(valid, ["633;A", "633;C", "633;D;0"])).toBeUndefined()

    expect(
      validateGhosttyParserControlBuild(makeControlRecord({ sourceArchiveSha256: GHOSTTY_1_4_0_OTHER_ARCHIVE_SHA }), DELIVERED_BUILD),
    ).toMatch(/source archive SHA-256/)
    expect(validateGhosttyParserControlBuild(makeControlRecord({ version: "1.4.1" }), DELIVERED_BUILD)).toMatch(
      /version/,
    )
    expect(validateGhosttyParserControlBuild(makeControlRecord({ unknownMaxBytes: 0 }), DELIVERED_BUILD)).toMatch(
      /unknownMaxBytes/,
    )
  })
})

describe("runProbeBatch + parseObservation + validateCurrentAssertions + parseRun (#34529 Piece 55 step 2)", () => {
  test("grades a finished Yes row and all 12 Ghostty rows No with exact wording, zero pictures, and passes parseObservation, validateCurrentAssertions, and parseRun", async () => {
    const captureCalls: string[] = []
    const forbiddenCapture: ProbeCapture = async (request) => {
      captureCalls.push(request.featureId)
      throw new Error(`Ghostty parser-control run must take zero pictures, tried ${request.featureId}`)
    }
    const ids = ["device.xtversion", ...ALL_12_ROWS]
    const batch = await runGhosttyBatch({
      ids,
      ghosttyParserControl: makeControlRecord(),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
      capture: forbiddenCapture,
    })

    expect(captureCalls).toEqual([])
    expect(batch.screenshotRefs).toEqual([])
    expect(batch.ungradedDiagnostics).toEqual({})

    // Finished Yes row (`device.xtversion`) through parseObservation and validateCurrentAssertions.
    const yesRow = batch.results.find((entry) => entry.featureId === "device.xtversion")!
    expect(yesRow.status).toBe("supported")
    const yesObs = batch.observations.find((entry) => entry.featureId === "device.xtversion")!
    const parsedYes = parseObservation(
      JSON.parse(JSON.stringify(yesObs)),
      "ghostty-parser:device.xtversion",
      new Set(["device.xtversion"]),
      batch.rawReplies,
      JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === "device.xtversion"))),
      batch.screenshotRefs,
      batch.textSnapshotRefs,
    )
    expect(parsedYes.outcome).toBe("supported")

    // All 12 finished No rows: exact required sentence, accepted by parseObservation.
    for (const id of ALL_12_ROWS) {
      const row = batch.results.find((entry) => entry.featureId === id)!
      expect(row.status, `${id} should be unsupported`).toBe("unsupported")
      expect(row.reason).toBe(GHOSTTY_PARSER_RECORD_NOTE)
      const obs = batch.observations.find((entry) => entry.featureId === id)!
      expect(obs).toBeDefined()
      const parsedObs = parseObservation(
        JSON.parse(JSON.stringify(obs)),
        `ghostty-parser:${id}`,
        new Set([id]),
        batch.rawReplies,
        JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id))),
        batch.screenshotRefs,
        batch.textSnapshotRefs,
      )
      expect(parsedObs.outcome).toBe("unsupported")
      expect(parsedObs.note).toBe(GHOSTTY_PARSER_RECORD_NOTE)
    }

    // Validate every assertion emitted in the batch (both Yes and No).
    const assertionsJson = JSON.parse(JSON.stringify(batch.assertions))
    validateCurrentAssertions(assertionsJson, batch.rawReplies, batch.results, "term", "ghostty-osc-parser-control.test")

    // Full schema-4 run containing finished Yes and finished No rows passes parseRun.
    const snapshot = probeSuiteSnapshot(ROOT)
    const suite = await derivedSuiteManifest(snapshot, ROOT)
    const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
    const fullResults = suite.catalogIds.map(
      (featureId) =>
        resultsById.get(featureId) ?? {
          featureId,
          status: "probe-todo" as const,
          attempt: { scope: "none" as const },
          tests: [],
          reason: "Required callback has not started",
        },
    )
    const runDocument = {
      schemaVersion: 4 as const,
      source: { kind: "live" as const },
      runId: "25800000000000000000000000000258",
      suiteId: suite.probeHash,
      probeHash: suite.probeHash,
      sourceRevision: "a".repeat(40),
      intendedSubject: {
        kind: "term" as const,
        id: "ghostty",
        version: "1.4.0",
        os: "linux",
        osVersion: "6.12.0",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      subject: {
        kind: "term" as const,
        id: "ghostty",
        version: "1.4.0",
        os: "linux",
        osVersion: "6.12.0",
        outerTerminal: null,
        mux: null,
        config: null,
        permissions: null,
      },
      identity: "verified" as const,
      measuredAt: "2026-12-31T10:55:00.000Z",
      origin: { kind: "collector" as const },
      rawReplies: batch.rawReplies,
      assertions: batch.assertions,
      screenshotRefs: batch.screenshotRefs,
      results: fullResults,
    }
    const loaded = parseRun(
      "ghostty-1.4.0-delivered.json",
      JSON.stringify(runDocument),
      suite.catalogIds,
      new Map([[suite.probeHash, suite]]),
    )
    expect(loaded.results?.find((entry) => entry.featureId === "device.xtversion")?.status).toBe("supported")
    expect(loaded.results?.find((entry) => entry.featureId === "extensions.osc176-app-id")?.status).toBe("unsupported")
    expect(loaded.results?.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("unsupported")
  })

  test("end-to-end file hand-off: readGhosttyParserControlRecord + ghosttyParserControlRecordPath grades all 12 rows No and refuses malformed files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ghostty-parser-control-"))
    try {
      const recordPath = join(dir, "ghostty-osc-parser-control.json")
      writeFileSync(recordPath, JSON.stringify(makeControlRecord(), null, 2))
      expect(readGhosttyParserControlRecord(recordPath)?.terminalId).toBe("ghostty")

      const batch = await runGhosttyBatch({
        ids: ALL_12_ROWS,
        ghosttyParserControlRecordPath: recordPath,
        ghosttyDeliveredBuild: DELIVERED_BUILD,
      })
      for (const id of ALL_12_ROWS) {
        const row = batch.results.find((entry) => entry.featureId === id)!
        expect(row.status, `${id} should be unsupported via file path`).toBe("unsupported")
        expect(row.reason).toBe(GHOSTTY_PARSER_RECORD_NOTE)
      }

      const badPath = join(dir, "bad.json")
      writeFileSync(badPath, JSON.stringify({ terminalId: "xterm" }))
      expect(readGhosttyParserControlRecord(badPath)).toBeUndefined()
      expect(readGhosttyParserControlRecord(join(dir, "nonexistent.json"))).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("RED without control record: rows stay open (probe-todo)", async () => {
    const batch = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id", "extensions.osc555-flash", "extensions.osc633-a"],
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    for (const id of ["extensions.osc176-app-id", "extensions.osc555-flash", "extensions.osc633-a"]) {
      expect(batch.results.find((entry) => entry.featureId === id)?.status).toBe("probe-todo")
    }
  })

  test("RED on different archive SHA-256 or different Ghostty version: row stays open", async () => {
    const diffArchive = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id"],
      ghosttyParserControl: makeControlRecord({ sourceArchiveSha256: GHOSTTY_1_4_0_OTHER_ARCHIVE_SHA }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    const rowArchive = diffArchive.results.find((entry) => entry.featureId === "extensions.osc176-app-id")!
    expect(rowArchive.status).toBe("probe-todo")
    expect(rowArchive.reason).toMatch(/source archive SHA-256/)

    const diffVersion = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id"],
      ghosttyParserControl: makeControlRecord({ version: "1.4.1" }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    const rowVersion = diffVersion.results.find((entry) => entry.featureId === "extensions.osc176-app-id")!
    expect(rowVersion.status).toBe("probe-todo")
    expect(rowVersion.reason).toMatch(/version/)
  })

  test("RED when made-up 7999 is known, or OSC 2 or OSC 8 is unknown: row stays open", async () => {
    const known7999 = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id"],
      ghosttyParserControl: makeControlRecord({
        madeUp7999: {
          payload: GHOSTTY_PARSER_UNKNOWN_7999,
          st: knownEnding("change_window_title"),
          bel: knownEnding("change_window_title"),
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(known7999.results.find((entry) => entry.featureId === "extensions.osc176-app-id")?.status).toBe("probe-todo")

    const unknownOsc2 = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id"],
      ghosttyParserControl: makeControlRecord({
        osc2: {
          payload: GHOSTTY_PARSER_KNOWN_OSC2,
          st: unknownEnding(GHOSTTY_PARSER_KNOWN_OSC2),
          bel: unknownEnding(GHOSTTY_PARSER_KNOWN_OSC2),
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(unknownOsc2.results.find((entry) => entry.featureId === "extensions.osc176-app-id")?.status).toBe(
      "probe-todo",
    )

    const unknownOsc8 = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id"],
      ghosttyParserControl: makeControlRecord({
        osc8: {
          payload: GHOSTTY_PARSER_KNOWN_OSC8,
          st: unknownEnding(GHOSTTY_PARSER_KNOWN_OSC8),
          bel: unknownEnding(GHOSTTY_PARSER_KNOWN_OSC8),
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(unknownOsc8.results.find((entry) => entry.featureId === "extensions.osc176-app-id")?.status).toBe(
      "probe-todo",
    )
  })

  test("RED on truncated parser text, missing ending, or known row command: row stays open", async () => {
    const truncated = await runGhosttyBatch({
      ids: ["extensions.osc666-termprop"],
      ghosttyParserControl: makeControlRecord({
        commandOverrides: {
          "666;test-prop=value": {
            payload: "666;test-prop=value",
            st: unknownEnding("666;test-prop=value", true),
            bel: unknownEnding("666;test-prop=value", false),
          },
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    const rowTrunc = truncated.results.find((entry) => entry.featureId === "extensions.osc666-termprop")!
    expect(rowTrunc.status).toBe("probe-todo")
    expect(rowTrunc.reason).toMatch(/truncated/)

    const missingBel = await runGhosttyBatch({
      ids: ["extensions.osc666-termprop"],
      ghosttyParserControl: makeControlRecord({
        commandOverrides: {
          "666;test-prop=value": {
            payload: "666;test-prop=value",
            st: unknownEnding("666;test-prop=value"),
          },
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    const rowMissing = missingBel.results.find((entry) => entry.featureId === "extensions.osc666-termprop")!
    expect(rowMissing.status).toBe("probe-todo")
    expect(rowMissing.reason).toMatch(/missing an ending/)

    const knownCmd = await runGhosttyBatch({
      ids: ["extensions.osc666-termprop"],
      ghosttyParserControl: makeControlRecord({
        commandOverrides: {
          "666;test-prop=value": {
            payload: "666;test-prop=value",
            st: knownEnding("semantic_prompt"),
            bel: knownEnding("semantic_prompt"),
          },
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(knownCmd.results.find((entry) => entry.featureId === "extensions.osc666-termprop")?.status).toBe(
      "probe-todo",
    )
  })

  test("RED delivered run wins: extra answer beside CPR or unanswered CPR keeps the row open", async () => {
    const extraAnswer = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id"],
      ghosttyParserControl: makeControlRecord(),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
      replyForWrite: (chunk) =>
        chunk.includes("176;terminfo-test") ? "\x1b]176;reply\x1b\\\x1b[1;1R\x1b[?62;22c" : undefined,
    })
    const rowExtra = extraAnswer.results.find((entry) => entry.featureId === "extensions.osc176-app-id")!
    expect(rowExtra.status).toBe("probe-todo")
    expect(rowExtra.reason).toMatch(/unexpected answer/)

    const noCpr = await runGhosttyBatch({
      ids: ["extensions.osc176-app-id"],
      ghosttyParserControl: makeControlRecord(),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
      replyForWrite: (chunk) => (chunk.includes("176;terminfo-test") ? "\x1b[?62;22c" : undefined),
    })
    const rowNoCpr = noCpr.results.find((entry) => entry.featureId === "extensions.osc176-app-id")!
    expect(rowNoCpr.status).toBe("probe-todo")
    expect(rowNoCpr.reason).toMatch(/did not answer the cursor position question/)
  })

  test("whole-set rule: osc-633-vscode is No only if 633 A, C, and D are each No in the same run", async () => {
    const alone = await runGhosttyBatch({
      ids: ["extensions.osc-633-vscode"],
      ghosttyParserControl: makeControlRecord(),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(alone.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("probe-todo")
    expect(alone.observations.find((entry) => entry.featureId === "extensions.osc-633-vscode")).toBeUndefined()

    // A known (not No), C and D No -> old rule stays, whole set stays open.
    const missingA = await runGhosttyBatch({
      ids: ["extensions.osc633-a", "extensions.osc633-c", "extensions.osc633-d", "extensions.osc-633-vscode"],
      ghosttyParserControl: makeControlRecord({
        commandOverrides: {
          "633;A": {
            payload: "633;A",
            st: knownEnding("semantic_prompt"),
            bel: knownEnding("semantic_prompt"),
          },
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc633-a")?.status).toBe("probe-todo")
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc633-c")?.status).toBe("unsupported")
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc633-d")?.status).toBe("unsupported")
    expect(missingA.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("probe-todo")

    // A No, D known (open) -> Piece 66 mark-A rule grades the whole set No because the set needs A.
    const missingD = await runGhosttyBatch({
      ids: ["extensions.osc633-a", "extensions.osc633-c", "extensions.osc633-d", "extensions.osc-633-vscode"],
      ghosttyParserControl: makeControlRecord({
        commandOverrides: {
          "633;D;0": {
            payload: "633;D;0",
            st: knownEnding("semantic_prompt"),
            bel: knownEnding("semantic_prompt"),
          },
        },
      }),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc633-a")?.status).toBe("unsupported")
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc633-c")?.status).toBe("unsupported")
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc633-d")?.status).toBe("probe-todo")
    expect(missingD.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe("unsupported")

    const complete = await runGhosttyBatch({
      ids: ["extensions.osc633-a", "extensions.osc633-c", "extensions.osc633-d", "extensions.osc-633-vscode"],
      ghosttyParserControl: makeControlRecord(),
      ghosttyDeliveredBuild: DELIVERED_BUILD,
    })
    expect(complete.results.find((entry) => entry.featureId === "extensions.osc-633-vscode")?.status).toBe(
      "unsupported",
    )
  })

  test("linux-container-run.sh wires .#ghostty-osc-parser and TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD for direct Linux Ghostty default runs", () => {
    const launcher = readFileSync(join(ROOT, "scripts", "linux-container-run.sh"), "utf8")
    expect(launcher).toContain('if [[ "$target_id" == ghostty && "$preset" == default && -z "$mux_kind" ]]; then')
    expect(launcher).toContain('nix build --no-link --print-out-paths ".#ghostty-osc-parser"')
    expect(launcher).toContain('TERMINFO_GHOSTTY_PARSER_CONTROL_RECORD=/receipt/ghostty-osc-parser-control.json')
    expect(launcher).toContain('install -m 0600 "$prep/receipt/ghostty-osc-parser-control.json" "$raw/ghostty-osc-parser-control.json"')
  })
})
