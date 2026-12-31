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
import { afterEach, describe, expect, test, vi } from "vitest"
import type { ObservationFrame } from "@terminfo/probe-defs"
import { parseObservation, validateCurrentAssertions } from "../../run-parser/src/observations.ts"
import { replayRow } from "../../probes/stored-run-shadow.ts"
import { appSemanticDeclarations } from "./app-semantic-state.ts"
import * as terminalOwnership from "./owned-terminal.ts"
import {
  applyPromptSetRequiresMarkA,
  PROMPT_SET_NEEDS_MARK_A_BRANCH,
  runProbeBatch,
  type ProbeCapture,
} from "./probes/unified.ts"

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

  const capture: ProbeCapture = async ({ role, label }) => {
    frameIdx += 1
    if (options.failAt !== undefined && label === options.failAt) throw new Error("the picture failed")
    const state = `title:${windowTitle};marks:${[...markedRows].sort((a, b) => a - b).join(",")}`
    const ts = 1_798_500_000_000 + frameIdx
    const frame: ObservationFrame = {
      kind: "pixels",
      role,
      label,
      capturedAt: ts,
      ref: digest(`p66:${frameIdx}:${label}:${state}`),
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
    return { batch, writes, finalTitle: windowTitle, cursorShown }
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

  test("Point 2: Terminal.app 2.15 declares extensions.osc666-termprop Untestable with same 25G83/25G342 proof", async () => {
    const decls = appSemanticDeclarations(terminalApp)
    expect(decls["extensions.osc666-termprop"]).toContain("terminal property (OSC 666)")
    expect(decls["extensions.osc666-termprop"]).toContain("25G83")
    expect(decls["extensions.osc666-termprop"]).toContain("25G342")
    const { batch } = await runTerminalPromptSetBatch({ ids: ["extensions.osc666-termprop"] })
    expect(batch.results.find((r) => r.featureId === "extensions.osc666-termprop")?.status).toBe("untestable")
  })

  test.each(["extensions.osc133-d", "extensions.osc633-d"] as const)(
    "Point 3: %s on Terminal.app looks at the whole window after D beside its own mark and our own title, without a title reader, and stays Open",
    async (featureId) => {
      const { batch, cursorShown, finalTitle } = await runTerminalPromptSetBatch({ ids: [featureId] })
      const row = batch.results.find((r) => r.featureId === featureId)!
      expect(row.status).toBe("probe-todo")
      expect(row.reason).toBe(
        "Open (after-D observation), whole window with its title bar: unchanged after D;0, unchanged after D;17, unchanged after the made-up mark; Terminal's own mark showed, our own title showed",
      )
      expect(JSON.stringify(batch)).not.toContain(NO_TITLE_READER)
      expect({ finalTitle, cursorShown }).toEqual({ finalTitle: "Terminal — bash", cursorShown: true })

      // Strict offline replay without any clock passed in reproduces the recorded result deterministically.
      const stored = { source: { kind: "live" }, rawReplies: batch.rawReplies } as unknown as Parameters<
        typeof replayRow
      >[0]
      const replayed = await replayRow(stored, featureId)
      expect(replayed.result.tests[0]?.status).toBe("probe-todo")
      expect(replayed.result.note).toBe(row.reason)

      // If D;17 actually changes the window picture or title, the observation reports it rather than claiming unchanged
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

  test("Point 4: semantic-prompts and osc-633-vscode grade Unsupported on Terminal.app when A is Unsupported, and pass parseObservation + validateCurrentAssertions", async () => {
    const { batch } = await runTerminalPromptSetBatch({
      ids: ["extensions.osc133-a", "extensions.semantic-prompts", "extensions.osc633-a", "extensions.osc-633-vscode"],
    })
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
