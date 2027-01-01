/**
 * @failure Piece 66 regressions:
 *   - Terminal.app 2.15 `extensions.osc666-termprop` lacks its reviewed Untestable entry;
 *   - Terminal.app 2.15 `extensions.osc133-d`/`extensions.osc633-d` fails to record whole-window picture, own-mark
 *     control, and title/tab reads after D;0 and D;17 (or grades No/Untestable prematurely);
 *   - Prompt sets (`extensions.semantic-prompts`, `extensions.osc-633-vscode`) fail to grade Unsupported when first
 *     mark A (`osc133-a`, `osc633-a`) is Unsupported in the same run, OR grade Unsupported when A is not Unsupported.
 * @level l1
 * @consumer appSemanticDeclarations, terminalAppCommandEndObservation, applyPromptSetRequiresMarkA, runProbeBatch,
 *   parseObservation, and validateCurrentAssertions
 * @testonly none
 */
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import {
  gradeTerminalAppCommandEnd,
  REVIEWED_TERMINAL_APP_VERSIONS,
  type ObservationFrame,
  type TerminalAppCommandEndReading,
  type TermProbeSource,
} from "@terminfo/probe-defs"
import { terminalAppCommandEndObservation } from "../../probe-defs/src/terminal-app-prompt-marks.ts"
import { parseRun } from "@terminfo/run-parser"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../admin/versions.ts"
import { replayRow, shadowStoredRun } from "../../probes/stored-run-shadow.ts"
import { appSemanticDeclarations } from "./app-semantic-state.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import {
  applyPromptSetRequiresMarkA,
  PROMPT_SET_NEEDS_MARK_A_BRANCH,
  runProbeBatch,
  type ProbeCapture,
} from "./probes/unified.ts"

const ROOT = fileURLToPath(new URL("../../../", import.meta.url))

// Samples copied verbatim from GitHub hosted run 53049010064:
// ops-53049010064/apps/macos-terminal-app-53049010064-1/run.json (runId 6d9bbd08de553a243320f78a46bfbf77, Terminal.app 2.15, macOS 26.7.3).
const RUN_53049010064_SAMPLES: Readonly<
  Record<"extensions.osc133-d" | "extensions.osc633-d", TerminalAppCommandEndReading>
> = {
  "extensions.osc133-d": {
    featureId: "extensions.osc133-d",
    markZero: "\x1b]133;D;0\x07",
    markNonZero: "\x1b]133;D;17\x07",
    unknownMark: "\x1b]133;Z\x07",
    ownMarkControl: {
      row: 2,
      beforeDigest: "sha256:68deac7107bf25017d4071ec66041e6f08b8e7533f12d653c4d7da7a2d2d1089",
      afterDigest: "sha256:95360aca7b9eabedcb12a078f1cbac5113b74e9cf9b13091159e6fdeae7327ee",
      beforeRef: "sha256:b84f1d88d439bc21368addae6124237f25039abe8b7ce5bfbbbd8e2eb973132d",
      afterRef: "sha256:7e6e058cae5202ce20d968f0a5576c5c10b9a0baa0411f192e1798ce20ac0a2e",
      cursorUnchanged: true,
    },
    titleControl: {
      row: 10,
      beforeDigest: "sha256:e0ae8a25347a6ce3cb132751845a5e244f97e059c99a3f0ae375af451716d5e8",
      afterDigest: "sha256:865a238ef88cdabba43de89b6b37626ade16a406c19bcdc1f009298039566755",
      beforeRef: "sha256:7487e93c406c5b40d2634925f4e25fe1be36342e72629a961b062cf5faec447b",
      afterRef: "sha256:ab902d9ada8b9b10c51e80bf7228582b42a20176f204e746169cef86cb7cf88d",
      cursorUnchanged: true,
    },
    titleBack: true,
    afterZero: {
      row: 4,
      beforeDigest: "sha256:de860391f86bab1bce486ff5c8623f3db68057e4c4f0fece95660784b9c56697",
      afterDigest: "sha256:de860391f86bab1bce486ff5c8623f3db68057e4c4f0fece95660784b9c56697",
      beforeRef: "sha256:da0812b42bea67a977b90b476228d6ddf52cb90e05e0ef0c006e1f5f2430aede",
      afterRef: "sha256:da0812b42bea67a977b90b476228d6ddf52cb90e05e0ef0c006e1f5f2430aede",
      cursorUnchanged: true,
    },
    afterNonZero: {
      row: 8,
      beforeDigest: "sha256:e694376fffe36b7a4c3665cba7c7c90ad514ef6c6de19fd1212e546b5bd937a5",
      afterDigest: "sha256:e694376fffe36b7a4c3665cba7c7c90ad514ef6c6de19fd1212e546b5bd937a5",
      beforeRef: "sha256:ffc763d698c5b4932b165a834238933c2fb7efd6677352ed5d4175ce75607868",
      afterRef: "sha256:ffc763d698c5b4932b165a834238933c2fb7efd6677352ed5d4175ce75607868",
      cursorUnchanged: true,
    },
    afterUnknown: {
      row: 6,
      beforeDigest: "sha256:ab80991ff8553858b2964c1bb78e24dde51ff4cd195ff9bf16b8e8f43bd1fcfb",
      afterDigest: "sha256:ab80991ff8553858b2964c1bb78e24dde51ff4cd195ff9bf16b8e8f43bd1fcfb",
      beforeRef: "sha256:ea10db09784dd8e3a7125693cb80b304a353c1f6f0d7a68d6cfc2645d6a9379b",
      afterRef: "sha256:ea10db09784dd8e3a7125693cb80b304a353c1f6f0d7a68d6cfc2645d6a9379b",
      cursorUnchanged: true,
    },
  },
  "extensions.osc633-d": {
    featureId: "extensions.osc633-d",
    markZero: "\x1b]633;D;0\x07",
    markNonZero: "\x1b]633;D;17\x07",
    unknownMark: "\x1b]633;Z\x07",
    ownMarkControl: {
      row: 2,
      beforeDigest: "sha256:a228ff80140a18d4571caab9a8099044834257e7ba8902f2c5f19ee6b6fb0986",
      afterDigest: "sha256:a10fbfa704447cc3904820e54c44292f78ebc6a0bbe25c1d328a4493a39a6e11",
      beforeRef: "sha256:b869ea7f8638252307ae9f792d089fe0362c0fa6d474768e6198fd2f8085d3f2",
      afterRef: "sha256:76ca59e90a302902467b21d9a231a0b272c52fba6fbf957d643176cdc1d507fb",
      cursorUnchanged: true,
    },
    titleControl: {
      row: 10,
      beforeDigest: "sha256:cd2534de53101b8d2506fcbc1435d3138d6f60f2f6cf8de200a1fad6417b628f",
      afterDigest: "sha256:d78d90dedfcab658cb7f6d86e4d28fd8c8df17b5bf6b1ad52592496a67a64894",
      beforeRef: "sha256:20a4eb6612c9996f459a18b21191972a2bb7f700628ad52c7a84f9a839f0fcae",
      afterRef: "sha256:5b864baa208b98eb480d4f03e613413cc3b1a6263303c35d35bd4acc07cd856b",
      cursorUnchanged: true,
    },
    titleBack: true,
    afterZero: {
      row: 4,
      beforeDigest: "sha256:caefa8abe9965584eb8ebe2b94fd34b226ecdae2836a3029d975297549ea4547",
      afterDigest: "sha256:caefa8abe9965584eb8ebe2b94fd34b226ecdae2836a3029d975297549ea4547",
      beforeRef: "sha256:a3259cce2cb8d5e47a84c7bf61847769af86654139550d7bd7b97ffdd73876cd",
      afterRef: "sha256:a3259cce2cb8d5e47a84c7bf61847769af86654139550d7bd7b97ffdd73876cd",
      cursorUnchanged: true,
    },
    afterNonZero: {
      row: 8,
      beforeDigest: "sha256:8757698673d620cb8cdfc1ae5146fecf4f788a28a06db3b79fafa778a32f7b92",
      afterDigest: "sha256:8757698673d620cb8cdfc1ae5146fecf4f788a28a06db3b79fafa778a32f7b92",
      beforeRef: "sha256:a745224fc661f69d91aba0e820fa7796e512069b5c4f48e2d57849a76b60edf3",
      afterRef: "sha256:a745224fc661f69d91aba0e820fa7796e512069b5c4f48e2d57849a76b60edf3",
      cursorUnchanged: true,
    },
    afterUnknown: {
      row: 6,
      beforeDigest: "sha256:2fe6cfa689ccc95b83ba62530212dd43406632a48c0c5e1ded5355cff65ff01d",
      afterDigest: "sha256:2fe6cfa689ccc95b83ba62530212dd43406632a48c0c5e1ded5355cff65ff01d",
      beforeRef: "sha256:51e482ea40c40d3634926dd2e796a22cf8b7569759042dccf669170a6579f3fc",
      afterRef: "sha256:51e482ea40c40d3634926dd2e796a22cf8b7569759042dccf669170a6579f3fc",
      cursorUnchanged: true,
    },
  },
}

const digest = (tag: string) => `sha256:${createHash("sha256").update(tag).digest("hex")}`

const terminalApp = {
  kind: "term" as const,
  id: "terminal-app",
  version: "2.15",
  os: "macos" as const,
}

afterEach(() => {
  vi.restoreAllMocks()
})

const NO_TITLE_READER = "Hosted Darwin title read unavailable for Terminal.app"

/** As on a hosted Mac: the owner offers a title reader that only refuses. */
function hostedOwnedTerminal() {
  return {
    geometrySource: "stty size on test PTY",
    geometryAtGrant: { measured: true as const, rows: 30, cols: 100, source: "stty size on test PTY" },
    summary: "{}",
    readGeometry: async () => ({ measured: true as const, rows: 30, cols: 100, source: "stty size on test PTY" }),
    readTitle: async (): Promise<string> => {
      throw new Error(NO_TITLE_READER)
    },
    dispose: async () => {},
  }
}

async function runTerminalPromptSetBatch(options: {
  readonly ids: string[]
  readonly targetMarkShows?: boolean
  readonly dChangesWindow?: boolean
  readonly dChangesTitle?: boolean
  /** The picture with this label fails. */
  readonly failAt?: string
  readonly subjectId?: string
  readonly subjectVersion?: string
}) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  let cursorRow = 1
  let cursorCol = 1
  let markedRows = new Set<number>()
  const OWN_TITLE = "Terminal — bash"
  let windowTitle = OWN_TITLE
  let cursorShown = true
  let frameIdx = 0
  const writes: string[] = []

  const origWrite = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    writes.push(text)
    if (text.includes("\x1b[?25l")) cursorShown = false
    if (text.includes("\x1b[?25h")) cursorShown = true
    if (text.includes("\x1b[2J")) markedRows = new Set()
    const cupRe = /\x1b\[(\d+);(\d+)H/g
    let cup: RegExpExecArray | null
    while ((cup = cupRe.exec(text)) !== null) {
      cursorRow = Number.parseInt(cup[1]!, 10)
      cursorCol = Number.parseInt(cup[2]!, 10)
    }
    const osc2 = /\x1b\]2;([^\x07\x1b]*)\x07/.exec(text)
    if (osc2) windowTitle = osc2[1]! || OWN_TITLE
    if (options.targetMarkShows && (text.includes("\x1b]133;A\x07") || text.includes("\x1b]633;A\x07"))) {
      markedRows.add(cursorRow)
    }
    if (options.dChangesWindow && (text.includes("\x1b]133;D;17\x07") || text.includes("\x1b]633;D;17\x07"))) {
      markedRows.add(cursorRow)
    }
    if (options.dChangesTitle && (text.includes("\x1b]133;D;17\x07") || text.includes("\x1b]633;D;17\x07"))) {
      windowTitle = "Terminal — exit 17"
    }
    if (text.includes("\x1b[6n")) {
      const reply = `\x1b[${cursorRow};${cursorCol}R`
      queueMicrotask(() => process.stdin.emit("data", Buffer.from(reply)))
    }
    return true
  }) as typeof process.stdout.write

  const refBytes = new Map<string, Buffer>()
  const capture: ProbeCapture = async ({ role, label }) => {
    frameIdx += 1
    if (options.failAt !== undefined && label === options.failAt) throw new Error("the picture failed")
    const state = `title:${windowTitle};marks:${[...markedRows].sort((a, b) => a - b).join(",")}`
    const ts = 1_798_500_000_000 + frameIdx
    const rawBlob = Buffer.from(`p66:${frameIdx}:${label}:${state}`, "utf8")
    const ref = `sha256:${createHash("sha256").update(rawBlob).digest("hex")}`
    refBytes.set(ref, rawBlob)
    const frame: ObservationFrame = {
      kind: "pixels",
      role,
      label,
      capturedAt: ts,
      ref,
      pixelsDigest: digest(state),
    }
    return { frame, trace: { captureCommand: "fixture", startedAt: ts, completedAt: ts } }
  }

  const subject = {
    ...terminalApp,
    ...(options.subjectId ? { id: options.subjectId } : {}),
    ...(options.subjectVersion ? { version: options.subjectVersion } : {}),
  }
  try {
    const batch = await runProbeBatch({
      ids: options.ids,
      subject,
      appDeclarations: appSemanticDeclarations(subject),
      ownedTerminal: hostedOwnedTerminal(),
      capture,
      input: {
        injectKey: async (key: string) => {
          if (key === "super+u") markedRows.add(cursorRow)
        },
        injectClick: async () => {},
        focusRoundTrip: async () => null,
      },
      macTerminalAppMark: {
        markKey: "super+u",
        postMarkKey: async () => {
          markedRows.add(cursorRow)
        },
      },
    })
    return { batch, writes, finalTitle: windowTitle, cursorShown, refBytes }
  } finally {
    process.stdout.write = origWrite
  }
}

describe("Piece 66: cmux osc3008-context, Terminal.app osc666-termprop, after-D observation, and mark-A prompt-set rule", () => {
  test("Point 1: cmux 0.65.2 declares extensions.osc3008-context Untestable with the three ghostty@cb1ef7091 source lines", async () => {
    const cmux = { kind: "term" as const, id: "cmux", version: "0.65.2", os: "macos" as const }
    const decls = appSemanticDeclarations(cmux)
    expect(decls["extensions.osc3008-context"]).toContain("src/terminal/stream.zig:2408-2410")
    expect(decls["extensions.osc3008-context"]).toContain("src/main_c.zig:32")
    expect(decls["extensions.osc3008-context"]).toContain("src/main_ghostty.zig:179-182")
    expect(decls["extensions.osc3008-context"]).toContain(".debug")
    expect(decls["extensions.osc3008-context"]).toContain(".info")
    expect(appSemanticDeclarations({ ...cmux, version: "0.65.2.2" })["extensions.osc3008-context"]).toContain(
      "src/main_ghostty.zig:179-182",
    )
    const { batch } = await runTerminalPromptSetBatch({
      ids: ["extensions.osc3008-context"],
      subjectId: "cmux",
      subjectVersion: "0.65.2",
    })
    expect(batch.results.find((r) => r.featureId === "extensions.osc3008-context")?.status).toBe("untestable")
  })

  test("Piece 80 point 3: cmux 0.65.2 declares extensions.osc440-audio Untestable quoting osc.zig lines, without leaking to other versions", async () => {
    const cmux = { kind: "term" as const, id: "cmux", version: "0.65.2", os: "macos" as const }
    const decls = appSemanticDeclarations(cmux)
    expect(decls["extensions.osc440-audio"]).toContain("Untestable (no way)")
    expect(decls["extensions.osc440-audio"]).toContain("src/terminal/osc.zig:320-365")
    expect(decls["extensions.osc440-audio"]).toContain("576-588")
    expect(decls["extensions.osc440-audio"]).toContain("651-673")
    expect(appSemanticDeclarations({ ...cmux, version: "0.65.2.2" })["extensions.osc440-audio"]).toContain(
      "src/terminal/osc.zig:320-365",
    )
    expect(appSemanticDeclarations({ ...cmux, version: "0.66.0" })["extensions.osc440-audio"]).toBeUndefined()
    const { batch } = await runTerminalPromptSetBatch({
      ids: ["extensions.osc440-audio"],
      subjectId: "cmux",
      subjectVersion: "0.65.2",
    })
    expect(batch.results.find((r) => r.featureId === "extensions.osc440-audio")?.status).toBe("untestable")
  })

  test("Point 2: Terminal.app 2.15 declares extensions.osc666-termprop Untestable with same 25G83/25G342 proof", async () => {
    const decls = appSemanticDeclarations(terminalApp)
    expect(decls["extensions.osc666-termprop"]).toContain("terminal property (OSC 666)")
    expect(decls["extensions.osc666-termprop"]).toContain("25G83")
    expect(decls["extensions.osc666-termprop"]).toContain("25G342")
    const { batch } = await runTerminalPromptSetBatch({ ids: ["extensions.osc666-termprop"] })
    expect(batch.results.find((r) => r.featureId === "extensions.osc666-termprop")?.status).toBe("untestable")
  })

  test.each(["extensions.osc133-d", "extensions.osc633-d"] as const)(
    "Piece 76: %s on Terminal.app 2.15 decides Untestable in-run (never via declarations), keeps picture refs, passes parseRun + shadowStoredRun, and stays Open on another version or changed window",
    async (featureId) => {
      // Requirement 4: NEVER in appSemanticDeclarations (the test must still run and take pictures).
      const decls = appSemanticDeclarations(terminalApp)
      expect(decls).not.toHaveProperty(featureId)
      expect(REVIEWED_TERMINAL_APP_VERSIONS.map((v) => v.version)).toEqual(["2.15"])

      const { batch, cursorShown, finalTitle, refBytes } = await runTerminalPromptSetBatch({ ids: [featureId] })
      const row = batch.results.find((r) => r.featureId === featureId)!
      expect(row.status).toBe("untestable")
      expect(row.reason).toMatch(/^Untestable \(no way\): Terminal\.app 2\.15 \(470\.2\) on macOS /)
      expect(row.reason).toContain("exposes no reply, menu, scripting property, or accessibility attribute")
      expect(row.reason).toContain("whole window with its title bar stayed unchanged in this run")
      expect(row.reason).toContain("Terminal's own mark and our own title showed")
      // Requirement 5: picture references stay in the record.
      expect(row.frames).toHaveLength(11)
      expect(batch.screenshotRefs.length).toBeGreaterThanOrEqual(4)
      expect(JSON.stringify(batch)).not.toContain(NO_TITLE_READER)
      expect({ finalTitle, cursorShown }).toEqual({ finalTitle: "Terminal — bash", cursorShown: true })

      // Strict offline replay reproduces Untestable deterministically.
      const stored = { source: { kind: "live" }, rawReplies: batch.rawReplies } as unknown as Parameters<
        typeof replayRow
      >[0]
      const replayed = await replayRow(stored, featureId)
      expect(replayed.result.tests[0]?.status).toBe("untestable")
      expect(replayed.result.note).toBe(row.reason)

      // Full parseRun + shadowStoredRun agree on the decided Untestable row.
      const snapshot = probeSuiteSnapshot(ROOT)
      const suite = await derivedSuiteManifest(snapshot, ROOT)
      const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
      const runDoc = {
        schemaVersion: 4 as const,
        source: { kind: "live" as const },
        runId: "76000000000000000000000000007600",
        suiteId: suite.probeHash,
        probeHash: suite.probeHash,
        sourceRevision: "0658a4ae5fced72e5c5b1759b19590e4fd97dc25",
        intendedSubject: {
          ...terminalApp,
          osVersion: "26.7.3",
          outerTerminal: null,
          mux: null,
          config: null,
          permissions: null,
        },
        subject: {
          ...terminalApp,
          osVersion: "26.7.3",
          outerTerminal: null,
          mux: null,
          config: null,
          permissions: null,
        },
        identity: "verified" as const,
        measuredAt: "2026-12-31T22:55:00.000Z",
        origin: { kind: "collector" as const },
        rawReplies: {
          ...batch.rawReplies,
          "collector.traceManifest": JSON.stringify({ blobs: [] }),
        },
        assertions: batch.assertions,
        screenshotRefs: batch.screenshotRefs,
        results: suite.catalogIds.map(
          (id) =>
            resultsById.get(id) ?? {
              featureId: id,
              status: "probe-todo" as const,
              attempt: { scope: "none" as const },
              tests: [],
              reason: "Not selected",
            },
        ),
      }
      const parsedRun = parseRun(
        "piece76-terminal-d.json",
        JSON.stringify(runDoc),
        suite.catalogIds,
        new Map([[suite.probeHash, suite]]),
      )
      expect(parsedRun.results?.find((r) => r.featureId === featureId)).toMatchObject({
        status: "untestable",
        reason: row.reason,
      })
      const dir = mkdtempSync(join(tmpdir(), "terminfo-piece76-shadow-"))
      try {
        const artifactsDir = join(dir, "artifacts")
        mkdirSync(artifactsDir, { recursive: true })
        const blobs: { path: string; sha256: string }[] = []
        for (const ref of batch.screenshotRefs) {
          const hex = ref.replace(/^sha256:/, "")
          const bytes = refBytes.get(ref)
          if (bytes) {
            writeFileSync(join(artifactsDir, `${hex}.png`), bytes)
            blobs.push({ path: `artifacts/${hex}.png`, sha256: hex })
          }
        }
        const boundRunDoc = {
          ...runDoc,
          rawReplies: {
            ...batch.rawReplies,
            "collector.traceManifest": JSON.stringify({ blobs }),
          },
        }
        const runPath = join(dir, "run.json")
        writeFileSync(runPath, JSON.stringify(boundRunDoc), "utf8")
        const shadow = await shadowStoredRun(runPath, { manifest: suite, sourceRevision: runDoc.sourceRevision })
        expect(shadow.refusal).toBeUndefined()
        expect(shadow.rows).toContainEqual(
          expect.objectContaining({
            featureId,
            outcome: "agree",
            status: "untestable",
            reasonsEqual: true,
          }),
        )
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }

      // Another unreviewed Terminal.app version stays Open with today's exact text.
      const otherVer = await runTerminalPromptSetBatch({ ids: [featureId], subjectVersion: "2.16" })
      const otherRow = otherVer.batch.results.find((r) => r.featureId === featureId)!
      expect(otherRow.status).toBe("probe-todo")
      expect(otherRow.reason).toBe(
        "Open (after-D observation), whole window with its title bar: unchanged after D;0, unchanged after D;17, unchanged after the made-up mark; Terminal's own mark showed, our own title showed",
      )

      // If D;17 actually changes the window picture or title, the observation stays Open and reports it.
      for (const change of [{ dChangesWindow: true }, { dChangesTitle: true }]) {
        const changed = await runTerminalPromptSetBatch({ ids: [featureId], ...change })
        const changedRow = changed.batch.results.find((r) => r.featureId === featureId)!
        expect(changedRow.status).toBe("probe-todo")
        expect(changedRow.reason).toContain("unchanged after D;0, changed or not read after D;17")
        expect(changed).toMatchObject({ finalTitle: "Terminal — bash", cursorShown: true })
      }

      // A picture that fails at any step leaves neither our title, nor one D set, nor a hidden cursor behind.
      for (const failAt of [
        "terminal-after-d-own-mark-before-row-2",
        "terminal-after-d-nonzero-after-row-8",
        "terminal-after-d-own-title-after-row-10",
        "terminal-after-d-title-back-1",
      ]) {
        const failed = await runTerminalPromptSetBatch({ ids: [featureId], dChangesTitle: true, failAt })
        expect(failed.batch.results.find((r) => r.featureId === featureId)?.status).not.toMatch(/supported/)
        expect(failed).toMatchObject({ finalTitle: "Terminal — bash", cursorShown: true })
      }
    },
  )

  test.each(["extensions.osc133-d", "extensions.osc633-d"] as const)(
    "Piece 76 stored samples from run 53049010064: %s grades Untestable on 2.15 and taking out ANY condition of 1 leaves it Open (never Yes/No)",
    (featureId) => {
      const sample = RUN_53049010064_SAMPLES[featureId]
      const reviewed = { backendName: "terminal-app", backendVersion: "2.15" }
      const pairs = [
        sample.ownMarkControl!,
        sample.afterZero,
        sample.afterNonZero,
        sample.afterUnknown,
        sample.titleControl,
      ]
      const frameStub: ObservationFrame[] = pairs.flatMap((pair, i) =>
        [
          [pair.beforeRef!, pair.beforeDigest],
          [pair.afterRef!, pair.afterDigest],
        ].map(([ref, pixelsDigest], j) => ({
          kind: "pixels" as const,
          role: "control" as const,
          label: `row-${pair.row}-${j}`,
          capturedAt: 1798756736915 + 2 * i + j,
          ref: ref!,
          pixelsDigest: pixelsDigest!,
        })),
      )

      const decided = gradeTerminalAppCommandEnd(sample, reviewed, frameStub)
      expect(decided.tests).toEqual([
        expect.objectContaining({
          id: "declared-untestable",
          status: "untestable",
          reason: expect.stringMatching(/^Untestable \(no way\): Terminal\.app 2\.15 \(470\.2\) on macOS /),
        }),
      ])
      expect(decided.observation?.frames).toEqual(frameStub)
      expect(decided.observation?.screenshotRef).toBe(sample.afterNonZero.afterRef)

      // Taking out EACH condition of requirement 1 one by one must leave the row Open (probe-todo), never supported/unsupported.
      const cases: readonly [
        string,
        TerminalAppCommandEndReading,
        { backendName?: string; backendVersion?: string },
      ][] = [
        ["D;0 changed", { ...sample, afterZero: { ...sample.afterZero, afterDigest: "sha256:changed" } }, reviewed],
        ["D;0 missing digest", { ...sample, afterZero: { ...sample.afterZero, beforeDigest: undefined } }, reviewed],
        ["D;0 cursor unanswered", { ...sample, afterZero: { ...sample.afterZero, cursorUnchanged: false } }, reviewed],
        [
          "D;17 changed",
          { ...sample, afterNonZero: { ...sample.afterNonZero, afterDigest: "sha256:changed" } },
          reviewed,
        ],
        [
          "D;17 cursor unanswered",
          { ...sample, afterNonZero: { ...sample.afterNonZero, cursorUnchanged: false } },
          reviewed,
        ],
        [
          "made-up Z changed",
          { ...sample, afterUnknown: { ...sample.afterUnknown, afterDigest: "sha256:changed" } },
          reviewed,
        ],
        [
          "made-up Z cursor unanswered",
          { ...sample, afterUnknown: { ...sample.afterUnknown, cursorUnchanged: false } },
          reviewed,
        ],
        ["own mark absent", { ...sample, ownMarkControl: undefined }, reviewed],
        [
          "own mark unseen",
          {
            ...sample,
            ownMarkControl: { ...sample.ownMarkControl!, afterDigest: sample.ownMarkControl!.beforeDigest },
          },
          reviewed,
        ],
        [
          "own title unseen",
          { ...sample, titleControl: { ...sample.titleControl, afterDigest: sample.titleControl.beforeDigest } },
          reviewed,
        ],
        [
          "own mark's cursor unanswered",
          { ...sample, ownMarkControl: { ...sample.ownMarkControl!, cursorUnchanged: false } },
          reviewed,
        ],
        [
          "own title's cursor unanswered",
          { ...sample, titleControl: { ...sample.titleControl, cursorUnchanged: false } },
          reviewed,
        ],
        [
          "a picture without a reference",
          { ...sample, afterZero: { ...sample.afterZero, afterRef: undefined } },
          reviewed,
        ],
        ["titleBack false", { ...sample, titleBack: false }, reviewed],
        ["unreviewed version 2.16", sample, { backendName: "terminal-app", backendVersion: "2.16" }],
        ["missing version", sample, { backendName: "terminal-app", backendVersion: undefined }],
        ["other app", sample, { backendName: "iterm2", backendVersion: "2.15" }],
      ]
      for (const [label, mutated, subject] of cases) {
        const res = gradeTerminalAppCommandEnd(mutated, subject, frameStub)
        expect(res.pass, label).toBe(false)
        expect(res.tests, label).toEqual([
          expect.objectContaining({
            id: "criterion",
            status: "probe-todo",
            reason: expect.stringMatching(/^Open \(after-D observation\)/),
          }),
        ])
        expect(res.observation?.frames, label).toEqual(frameStub)
      }
    },
  )

  test("a command end stays Open without any one of its cursor answers or stored pictures", async () => {
    const id = "extensions.osc133-d"
    const statusWithout = async (
      unanswered: readonly number[],
      redrawn: (resets: number) => number = () => 0,
      spoil: (label: string) => Partial<ObservationFrame> = () => ({}),
      titled = true,
    ) => {
      let asked = 0
      let resets = 0
      let row = 1
      let title = ""
      let marked = false
      let taken = 0
      const result = await terminalAppCommandEndObservation(
        {
          backendName: "terminal-app",
          backendVersion: "2.15",
          write: (text: string) => {
            if (text.includes("\x1b[2J")) marked = false
            row = Number(/^\x1b\[(\d+);1H$/.exec(text)?.[1] ?? row)
            const named = /^\x1b\]2;(.*)\x07$/.exec(text)?.[1]
            if (named === "") resets += 1
            title = titled ? (named ?? title) : title
          },
          queryCursorPosition: async () => (unanswered.includes(++asked) ? null : { row, col: 1 }),
          capture: async ({ role, label }: { role: ObservationFrame["role"]; label: string }) => ({
            kind: "pixels" as const,
            role,
            label,
            capturedAt: ++taken,
            ref: digest(`picture ${taken}`),
            pixelsDigest: digest(`${title} ${marked} ${redrawn(resets)}`),
            ...spoil(label),
          }),
          terminalAppPromptMark: { postMarkKey: async () => void (marked = true) },
        } as unknown as TermProbeSource,
        { id, markZero: "\x1b]133;D;0\x07", markNonZero: "\x1b]133;D;17\x07", unknownMark: "\x1b]133;Z\x07" },
        async () => ({ pass: false }),
      )
      return result.tests?.[0]?.status
    }
    expect(await statusWithout([]), "every answer there").toBe("untestable")
    // Two questions for each of the five pairs, then one for each look at the title's return.
    for (let asked = 1; asked <= 10; asked++) expect(await statusWithout([asked]), `answer ${asked}`).toBe("probe-todo")
    expect(await statusWithout([11, 12, 13])).toBe("probe-todo")
    expect(await statusWithout([11]), "the second look confirms the title").toBe("untestable")

    // Run 53054966953: the title came back one shade lighter than before, and stayed that way.
    const once = (resets: number) => Math.min(resets, 1)
    expect(await statusWithout([], once), "the second round starts from the newly drawn title").toBe("untestable")
    expect(await statusWithout([14], once), "an answer missing in the second round").toBe("probe-todo")
    expect(await statusWithout([12], once), "no second round after a missing answer").toBe("probe-todo")
    expect(await statusWithout([], (resets) => resets), "another title after every reset").toBe("probe-todo")
    // The second round needs a first one that is good evidence of a redraw (@dev/43, a627be7a).
    const without = (part: RegExp, gone: Partial<ObservationFrame>) => (label: string) => (part.test(label) ? gone : {})
    for (const [what, part, gone] of [
      ["the first title's picture from before", /own-title-before/, { ref: undefined }],
      ["the first title's digest from before", /own-title-before/, { pixelsDigest: undefined }],
      ["the first title's picture from after", /own-title-after/, { ref: undefined }],
      ["every picture of the first return", /title-back-\d/, { ref: undefined }],
      ["one picture of the first return", /title-back-2/, { ref: undefined }],
      ["three equal returns", /title-back-3/, { pixelsDigest: digest("another") }],
      ["the second title's picture from before", /own-title-again-before/, { ref: undefined }],
      ["the same picture at the second start", /own-title-again-before/, { pixelsDigest: digest("another") }],
    ] as const)
      expect(await statusWithout([], once, without(part, gone)), `without ${what}`).toBe("probe-todo")
    expect(await statusWithout([], once, undefined, false), "our title never showed").toBe("probe-todo")

    const sample = RUN_53049010064_SAMPLES[id]
    const noFrames = gradeTerminalAppCommandEnd(sample, { backendName: "terminal-app", backendVersion: "2.15" }, [])
    expect(noFrames.tests?.[0]?.status).toBe("probe-todo")
  })

  test("Point 4: semantic-prompts and osc-633-vscode grade Unsupported on Terminal.app when A is Unsupported (even alongside D Untestable), and pass parseObservation + validateCurrentAssertions", async () => {
    const { batch } = await runTerminalPromptSetBatch({
      ids: [
        "extensions.osc133-a",
        "extensions.osc133-d",
        "extensions.semantic-prompts",
        "extensions.osc633-a",
        "extensions.osc633-d",
        "extensions.osc-633-vscode",
      ],
    })
    expect(batch.results.find((r) => r.featureId === "extensions.osc133-d")?.status).toBe("untestable")
    expect(batch.results.find((r) => r.featureId === "extensions.osc633-d")?.status).toBe("untestable")
    for (const setId of ["extensions.semantic-prompts", "extensions.osc-633-vscode"] as const) {
      const row = batch.results.find((r) => r.featureId === setId)!
      expect(row.status).toBe("unsupported")
      expect(row.criterionBranch).toBe(PROMPT_SET_NEEDS_MARK_A_BRANCH)
      expect(row.reason).toBe(
        "Terminal doesn't take the command that marks the start of a prompt (A), and the set needs it.",
      )
      const obs = batch.observations.find((o) => o.featureId === setId)!
      const parsed = parseObservation(
        JSON.parse(JSON.stringify(obs)),
        "test-run",
        new Set(batch.results.map((r) => r.featureId)),
        batch.rawReplies,
        JSON.parse(JSON.stringify(batch.assertions)),
        batch.screenshotRefs,
        [],
      )
      expect(parsed).toMatchObject({ outcome: "unsupported", assertionType: "screenshot" })
    }
    validateCurrentAssertions(
      JSON.parse(JSON.stringify(batch.assertions)),
      batch.rawReplies,
      batch.results,
      "term",
      "test-run",
    )
  })

  test("Point 4 safeguard: when A is Supported (not No) or absent from the run, the old rules stay and the set stays Open", async () => {
    const yesA = await runTerminalPromptSetBatch({
      ids: ["extensions.osc133-a", "extensions.semantic-prompts", "extensions.osc633-a", "extensions.osc-633-vscode"],
      targetMarkShows: true,
    })
    expect(yesA.batch.results.find((r) => r.featureId === "extensions.osc133-a")?.status).toBe("supported")
    expect(yesA.batch.results.find((r) => r.featureId === "extensions.semantic-prompts")?.status).toBe("probe-todo")
    expect(yesA.batch.results.find((r) => r.featureId === "extensions.osc633-a")?.status).toBe("supported")
    expect(yesA.batch.results.find((r) => r.featureId === "extensions.osc-633-vscode")?.status).toBe("probe-todo")

    const noAInRun = await runTerminalPromptSetBatch({
      ids: ["extensions.semantic-prompts", "extensions.osc-633-vscode"],
    })
    expect(noAInRun.batch.results.find((r) => r.featureId === "extensions.semantic-prompts")?.status).toBe("probe-todo")
    expect(noAInRun.batch.results.find((r) => r.featureId === "extensions.osc-633-vscode")?.status).toBe("probe-todo")
  })

  test("Point 4 applies to any app (neutral wording for non-Terminal) and never overwrites an already-decided set", () => {
    const batch = {
      rawReplies: { "extensions.osc133-a": "raw-a" },
      observations: [
        {
          featureId: "extensions.osc133-a",
          rawReplyRef: "extensions.osc133-a",
          outcome: "unsupported" as const,
          assertionType: "query_reply" as const,
          note: "A refused",
        },
      ],
      assertions: [
        {
          featureId: "extensions.osc133-a",
          rawReplyRef: "extensions.osc133-a",
          assertionType: "query_reply" as const,
          kind: "negative" as const,
          expected: "A",
          observed: "refused A",
        },
      ],
      notTested: [
        {
          featureId: "extensions.semantic-prompts",
          reason: "no-semantic-observable" as const,
          noObservable: "open",
        },
      ],
      results: [
        {
          featureId: "extensions.osc133-a",
          status: "unsupported" as const,
          attempt: { scope: "probe" as const, startedAt: "2026-12-31T13:15:00.000Z" },
          tests: [],
          rawReplyRef: "extensions.osc133-a",
        },
        {
          featureId: "extensions.semantic-prompts",
          status: "probe-todo" as const,
          attempt: { scope: "probe" as const, startedAt: "2026-12-31T13:15:00.000Z" },
          tests: [],
          rawReplyRef: "extensions.semantic-prompts",
        },
      ],
    }
    applyPromptSetRequiresMarkA(batch, { kind: "term", id: "other-app" })
    expect(batch.results[1]?.status).toBe("unsupported")
    expect(batch.results[1]?.reason).toBe(
      "This terminal doesn't take the command that marks the start of a prompt (A), and the set needs it.",
    )
    expect(batch.notTested).toHaveLength(0)
  })
})
