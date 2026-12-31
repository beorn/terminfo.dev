/**
 * @failure Piece 21 (b) misgrades Terminal.app's query-replies-but-set-ignored OSC 113/114/119 rows
 *   without proving two unchanged attempts + same-run OSC 17 control, or ties the rule to an app name;
 *   Piece 21 (c) leaks hostnames or runner paths in OSC 7 records, enters created folders, skips the
 *   1 s double-read guard against iTerm2 overwriting OSC 7, grades No without a read-route control,
 *   or fails to clean up run-owned folders (#34529 Piece 21 b, c).
 * @level l1
 * @consumer ALL_PROBES (osc113/114/119/osc7-cwd) -> readMacOsc7 / readITermOsc7 / terminalAppOwnedDocument
 * @testonly none
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, test } from "vitest"
import { ALL_PROBES, isDeclaredUntestable } from "@terminfo/probe-defs"
import type { TermProbeSource, TerminalQueryOutcome } from "@terminfo/probe-defs"
import { readITermOsc7, readMacOsc7 } from "./mac-osc7.ts"
import { readTerminalAppDocument, terminalAppOwnedDocument } from "./terminal-app-window.ts"

const RUN_ID = "2749e455ef9a1411908581869ad5ad39"
const TEST_HOST = "mac-runner-test-host.local"

/**
 * Simulated colour-table terminal grounded in real Terminal.app 2.15 run 2749e455ef9a:
 * OSC 13 -> 0000/0000/0000 (fixed), OSC 14 -> ffff/ffff/ffff (fixed),
 * OSC 19 -> e6ce/e6ce/e6ce (fixed), OSC 17 -> 3370/4e03/5eba (mutable + resettable).
 */
function createColorResetSource(opts: {
  readonly colors: Record<number, { value: string; mutable: boolean; resetWorks?: boolean; secondReadValue?: string; secondQuerySilent?: boolean }>
  readonly osc17Mutable?: boolean
  readonly osc17Silent?: boolean
  readonly osc17Initial?: string
}): { source: TermProbeSource; writes: string[]; current: Record<number, string> } {
  const writes: string[] = []
  const current: Record<number, string> = {
    17: opts.osc17Initial ?? "rgb:3370/4e03/5eba",
  }
  const initial: Record<number, string> = { ...current }
  const setCount: Record<number, number> = {}
  for (const [codeStr, cfg] of Object.entries(opts.colors)) {
    const code = Number(codeStr)
    current[code] = cfg.value
    initial[code] = cfg.value
  }

  const handleWrite = (chunk: string) => {
    writes.push(chunk)
    const oscRegex = /\x1b\](\d+)(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/g
    let m: RegExpExecArray | null
    while ((m = oscRegex.exec(chunk)) !== null) {
      const code = Number(m[1])
      const body = m[2] ?? ""
      if (code === 17 && body && body !== "?") {
        if (opts.osc17Mutable !== false) current[17] = body
      } else if (code === 117) {
        current[17] = initial[17]!
      } else if (opts.colors[code] && body && body !== "?") {
        setCount[code] = (setCount[code] ?? 0) + 1
        if (opts.colors[code]!.mutable) current[code] = body
      } else if (code === 113 || code === 114 || code === 119) {
        const setCode = code - 100
        const cfg = opts.colors[setCode]
        if (cfg && cfg.resetWorks !== false) current[setCode] = initial[setCode]!
      }
    }
  }

  const queryWithSentinelOutcome = async (sequence: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
    const qMatch = /\x1b\](\d+);\?\x07/.exec(sequence)
    if (!qMatch) return { raw: "\x1b[?1;2c", rawBase64: "", match: null, reason: "sentinel" }
    const code = Number(qMatch[1])
    if (code === 17 && opts.osc17Silent) {
      return { raw: "\x1b[?1;2c", rawBase64: "", match: null, reason: "sentinel" }
    }
    const cfg = opts.colors[code]
    if (cfg && (setCount[code] ?? 0) >= 2 && cfg.secondQuerySilent) {
      return { raw: "\x1b[?1;2c", rawBase64: "", match: null, reason: "sentinel" }
    }
    const val =
      cfg && (setCount[code] ?? 0) === 2 && cfg.secondReadValue !== undefined
        ? cfg.secondReadValue
        : current[code]
    if (val === undefined) {
      return { raw: "\x1b[?1;2c", rawBase64: "", match: null, reason: "sentinel" }
    }
    const raw = `\x1b]${code};${val}\x07\x1b[?1;2c`
    return {
      raw,
      rawBase64: Buffer.from(raw).toString("base64"),
      match: pattern.exec(raw),
      reason: "reply",
    }
  }

  const source: TermProbeSource = {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    rows: 24,
    cols: 80,
    write: handleWrite,
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    measureRenderedWidth: async () => null,
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome,
    queryMode: async () => null,
    readInput: async () => null,
    utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
    locale: () => "en_US.UTF-8",
  }
  return { source, writes, current }
}

describe("Piece 21 (b): colour reset Untestable rule when query answers fixed colour and OSC 17 control passes", () => {
  test.each([
    ["extensions.osc113-reset-pointer-fg", 13, "rgb:0000/0000/0000"],
    ["extensions.osc114-reset-pointer-bg", 14, "rgb:ffff/ffff/ffff"],
    ["extensions.osc119-reset-highlight-fg", 19, "rgb:e6ce/e6ce/e6ce"],
  ] as const)(
    "%s: answers fixed colour %s before and after two distinct sets + OSC 17 changes and restores -> Untestable (no setup)",
    async (featureId, setCode, initialRgb) => {
      const probe = ALL_PROBES.find((entry) => entry.id === featureId)
      if (!probe?.term) throw new Error(`Missing probe ${featureId}`)
      const { source, current } = createColorResetSource({
        colors: { [setCode]: { value: initialRgb, mutable: false } },
        osc17Mutable: true,
      })

      const result = await probe.term(source)
      expect(isDeclaredUntestable(result)).toBe(true)
      expect(result.tests?.[0]?.reason).toBe(
        `Untestable (no setup): OSC ${setCode} colour setup does not work on this app, so this command has nothing to act on.`,
      )
      // OSC 17 control must restore the starting highlight background colour.
      expect(current[17]).toBe("rgb:3370/4e03/5eba")
    },
  )

  test.each([
    ["extensions.osc113-reset-pointer-fg", 13, "rgb:0000/0000/0000"],
    ["extensions.osc114-reset-pointer-bg", 14, "rgb:ffff/ffff/ffff"],
    ["extensions.osc119-reset-highlight-fg", 19, "rgb:e6ce/e6ce/e6ce"],
  ] as const)("%s: when the colour DOES change, proceeds as a normal reset test (Yes and No)", async (featureId, setCode, initialRgb) => {
    const probe = ALL_PROBES.find((entry) => entry.id === featureId)
    if (!probe?.term) throw new Error(`Missing probe ${featureId}`)

    const yesRun = createColorResetSource({
      colors: { [setCode]: { value: initialRgb, mutable: true, resetWorks: true } },
    })
    const yes = await probe.term(yesRun.source)
    expect(yes.observation?.outcome).toBe("supported")
    expect(yes.pass).toBe(true)

    const noRun = createColorResetSource({
      colors: { [setCode]: { value: initialRgb, mutable: true, resetWorks: false } },
    })
    const no = await probe.term(noRun.source)
    expect(no.observation?.outcome).toBe("unsupported")
    expect(no.pass).toBe(false)
  })

  test("bad cases stay open (probe-todo): missing OSC 17 control, OSC 17 unchanged, or second attempt differs/silent", async () => {
    const osc113 = ALL_PROBES.find((entry) => entry.id === "extensions.osc113-reset-pointer-fg")!
    const osc119 = ALL_PROBES.find((entry) => entry.id === "extensions.osc119-reset-highlight-fg")!

    // 1. OSC 17 query is silent -> no same-run control -> stays open.
    const noOsc17 = createColorResetSource({
      colors: { 13: { value: "rgb:0000/0000/0000", mutable: false } },
      osc17Silent: true,
    })
    const res1 = await osc113.term!(noOsc17.source)
    expect(isDeclaredUntestable(res1)).toBe(false)
    expect(res1.tests?.[0]?.status).toBe("probe-todo")

    // 2. OSC 17 answers but does NOT change -> stays open.
    const inertOsc17 = createColorResetSource({
      colors: { 19: { value: "rgb:e6ce/e6ce/e6ce", mutable: false } },
      osc17Mutable: false,
    })
    const res2 = await osc119.term!(inertOsc17.source)
    expect(isDeclaredUntestable(res2)).toBe(false)
    expect(res2.tests?.[0]?.status).toBe("probe-todo")

    // 3. Second set returns a third colour instead of the old colour -> stays open.
    const thirdColor = createColorResetSource({
      colors: { 13: { value: "rgb:0000/0000/0000", mutable: false, secondReadValue: "rgb:1111/2222/3333" } },
      osc17Mutable: true,
    })
    const res3 = await osc113.term!(thirdColor.source)
    expect(isDeclaredUntestable(res3)).toBe(false)
    expect(res3.tests?.[0]?.status).toBe("probe-todo")

    // 4. Second query goes silent -> stays open.
    const silentSecond = createColorResetSource({
      colors: { 19: { value: "rgb:e6ce/e6ce/e6ce", mutable: false, secondQuerySilent: true } },
      osc17Mutable: true,
    })
    const res4 = await osc119.term!(silentSecond.source)
    expect(isDeclaredUntestable(res4)).toBe(false)
    expect(res4.tests?.[0]?.status).toBe("probe-todo")
  })
})

function wrappedOsc7Probe() {
  return ALL_PROBES.find((entry) => entry.id === "extensions.osc7-cwd")!
}

function makeProbeSource(readAppSemanticState: NonNullable<TermProbeSource["readAppSemanticState"]>): TermProbeSource {
  return {
    kind: "live",
    now: () => Date.now(),
    randomUUID: () => "00000000-0000-4000-8000-000000000000",
    rows: 24,
    cols: 80,
    write: () => {},
    queryCursorPosition: async () => ({ row: 1, col: 1 }),
    measureRenderedWidth: async () => null,
    query: async () => null,
    queryOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryWithSentinel: async () => null,
    queryWithSentinelOutcome: async () => ({ raw: "", rawBase64: "", match: null, reason: "timeout" }),
    queryMode: async () => null,
    readInput: async () => null,
    utf8Decoding: async () => ({ status: "single-cell", width: 1, queries: [] }),
    locale: () => "en_US.UTF-8",
    readAppSemanticState,
  }
}

describe("Piece 21 (c): OSC 7 in Terminal.app (AXDocument) and iTerm2 (session.path)", () => {
  test("Terminal.app AXDocument: unset baseline (-25212 -> null), OSC 7654 inert, OSC 7 A & B exact twice 1 s apart -> Yes, zero path/host leak, folders cleaned", async () => {
    const tempParent = mkdtempSync(join(tmpdir(), "terminfo-piece21-term-"))
    const privateWrites: string[] = []
    const sleepCalls: number[] = []
    let currentDoc: string | null = null
    let lastFence = ""

    const osc7 = wrappedOsc7Probe()
    expect(osc7.wallMs).toBe(60_000)

    try {
      const readDoc = terminalAppOwnedDocument({
        tty: "/dev/ttys004",
        write: (chunk) => {
          const m = /\x1b\]2;([^\x07]+)\x07/.exec(chunk)
          if (m) lastFence = m[1]!
        },
        check: () => {},
        run: ([, fence]) => {
          expect(fence).toBe(lastFence)
          return {
            stdout: JSON.stringify({
              status: "read",
              document: currentDoc,
              windowId: 58,
              trusted: true,
              axRole: "AXWindow",
              axTitleMatched: true,
            }),
            stderr: "",
            status: 0,
            signal: null,
          }
        },
      })

      const source = makeProbeSource(async (featureId) => {
        expect(featureId).toBe("extensions.osc7-cwd")
        return readMacOsc7({
          surface: "terminal-app-axdocument",
          runId: RUN_ID,
          folderParent: tempParent,
          hostname: () => TEST_HOST,
          sleepMs: async (ms) => {
            sleepCalls.push(ms)
          },
          privateWrite: (bytes) => {
            privateWrites.push(bytes)
            // Only OSC 7 updates AXDocument (with trailing slash like Terminal.app 2.15); OSC 7654 does nothing.
            const m = /\x1b\]7;(file:\/\/[^\x07]+)\x07/.exec(bytes)
            if (m) {
              const u = new URL(m[1]!)
              if (u.hostname === TEST_HOST && existsSync(decodeURIComponent(u.pathname))) {
                currentDoc = m[1]!.endsWith("/") ? m[1]! : `${m[1]!}/`
              }
            }
          },
          readOnce: async (phase) => {
            const doc = await readDoc(phase)
            return {
              path: doc.uri,
              rawUri: doc.uri,
              routeControl: {
                kind: "terminal-app-ax-window",
                verified: doc.trusted && doc.axTitleMatched && doc.axRole === "AXWindow",
                detail: `trusted=${String(doc.trusted)} axRole=${String(doc.axRole)} axTitleMatched=${String(doc.axTitleMatched)}`,
              },
            }
          },
        })
      })

      const result = await osc7.term!(source)
      expect(result.observation?.outcome).toBe("supported")
      expect(result.pass).toBe(true)

      // Four phases each read twice 1 s apart.
      expect(sleepCalls).toEqual([1000, 1000, 1000, 1000])
      // Wire carried the exact machine hostname; no restore sent because baseline was null.
      expect(privateWrites).toHaveLength(3)
      expect(privateWrites[0]).toContain(`\x1b]7654;file://${TEST_HOST}/`)
      expect(privateWrites[1]).toContain(`\x1b]7;file://${TEST_HOST}/`)
      expect(privateWrites[2]).toContain(`\x1b]7;file://${TEST_HOST}/`)

      // Public response must NEVER contain real hostname, tempParent, or process.cwd().
      const serialized = JSON.stringify(result)
      expect(serialized).not.toContain(TEST_HOST)
      expect(serialized).not.toContain(tempParent)
      expect(serialized).not.toContain(process.cwd())
      expect(result.response).toContain("<host>")
      expect(result.response).toContain("/run-owned/osc7-A-")
      expect(result.response).toContain("/run-owned/osc7-B-")
      expect(result.response).toContain('"programFolderUnchanged":"yes"')

      // Only the two created folders existed, and both are deleted now.
      expect(readdirSync(tempParent)).toEqual([])
    } finally {
      rmSync(tempParent, { recursive: true, force: true })
    }
  })

  test("Terminal.app AXDocument: No only with proved AX window control; without control stays open", async () => {
    const tempParent = mkdtempSync(join(tmpdir(), "terminfo-piece21-term-no-"))
    const osc7 = wrappedOsc7Probe()
    try {
      const runCase = async (controlVerified: boolean) => {
        const source = makeProbeSource(() =>
          readMacOsc7({
            surface: "terminal-app-axdocument",
            runId: RUN_ID,
            folderParent: tempParent,
            hostname: () => TEST_HOST,
            readDelayMs: 0,
            privateWrite: () => {},
            readOnce: async () => ({
              path: null,
              rawUri: null,
              routeControl: { kind: "terminal-app-ax-window", verified: controlVerified },
            }),
          }),
        )
        return osc7.term!(source)
      }

      const no = await runCase(true)
      expect(no.observation?.outcome).toBe("unsupported")
      expect(no.pass).toBe(false)

      const open = await runCase(false)
      expect(open.observation).toBeUndefined()
      expect(open.tests?.[0]?.status).toBe("probe-todo")
      expect(readdirSync(tempParent)).toEqual([])
    } finally {
      rmSync(tempParent, { recursive: true, force: true })
    }
  })

  test("iTerm2 session.path: Yes with real-style initial path restored & hashed, No with user-var control, and bad cases stay open", async () => {
    const tempParent = mkdtempSync(join(tmpdir(), "terminfo-piece21-iterm-"))
    const osc7 = wrappedOsc7Probe()
    const INITIAL_PATH = "/Users/runner/work/secret-machine-path"

    try {
      const runIterm = async (mode: "yes" | "no-with-ctrl" | "no-without-ctrl" | "overwritten-after-1s" | "osc7654-moves" | "cwd-changed" | "only-a-arrives") => {
        let sessionPath = INITIAL_PATH
        const userVars = new Map<string, string>()
        let readCountInTargetA = 0
        let fakeCwd = "/tmp/original-program-cwd"
        const privateWrites: string[] = []
        const sleepCalls: number[] = []

        const source = makeProbeSource(() =>
          readITermOsc7({
            runId: RUN_ID,
            folderParent: tempParent,
            hostname: () => TEST_HOST,
            processCwd: () => fakeCwd,
            sleepMs: async (ms) => {
              sleepCalls.push(ms)
              if (mode === "overwritten-after-1s" && readCountInTargetA === 1) {
                // Simulate iTerm2 overwriting OSC 7 back to the running program's own folder during the 1 s gap.
                sessionPath = INITIAL_PATH
              }
            },
            privateWrite: (bytes) => {
              privateWrites.push(bytes)
              const uv = /\x1b\]1337;SetUserVar=([A-Za-z0-9_]+)=([A-Za-z0-9+/=]+)\x07/.exec(bytes)
              if (uv) {
                const name = uv[1]!
                const val = Buffer.from(uv[2]!, "base64").toString("utf8")
                if (!(mode === "no-without-ctrl" && name === "terminfo_osc7_ctrl")) {
                  userVars.set(name, val)
                }
                return
              }
              const osc7654 = /\x1b\]7654;file:\/\/([^/\x07]+)(\/[^\x07]+)\x07/.exec(bytes)
              if (osc7654 && mode === "osc7654-moves") {
                sessionPath = decodeURIComponent(osc7654[2]!)
                return
              }
              const osc7m = /\x1b\]7;file:\/\/([^/\x07]+)(\/[^\x07]+)\x07/.exec(bytes)
              if (osc7m) {
                if (mode === "cwd-changed") fakeCwd = decodeURIComponent(osc7m[2]!)
                const decodedPath = decodeURIComponent(osc7m[2]!)
                if (
                  mode === "yes" ||
                  mode === "overwritten-after-1s" ||
                  mode === "cwd-changed" ||
                  mode === "osc7654-moves" ||
                  (mode === "only-a-arrives" && !decodedPath.includes("osc7-B-"))
                ) {
                  if (osc7m[1] === TEST_HOST) {
                    sessionPath = decodedPath
                  }
                }
              }
            },
            withSession: async (work) =>
              work({
                readPath: async () => {
                  if (mode === "overwritten-after-1s" && sessionPath.includes("osc7-A-")) {
                    readCountInTargetA++
                  }
                  return sessionPath
                },
                readUserVariable: async (name) => userVars.get(name) ?? "",
              }),
          }),
        )
        const result = await osc7.term!(source)
        return { result, finalPath: sessionPath, privateWrites, sleepCalls }
      }

      // 1. Yes: A & B arrive twice 1 s apart, initial path restored & never leaked in record.
      const yes = await runIterm("yes")
      expect(yes.result.observation?.outcome).toBe("supported")
      expect(yes.finalPath).toBe(INITIAL_PATH)
      expect(yes.sleepCalls).toEqual([1000, 1000, 1000, 1000])
      expect(yes.privateWrites.some((w) => w.includes(`\x1b]7;file://${TEST_HOST}${pathToFileURL(INITIAL_PATH).pathname}\x07`))).toBe(true)
      const yesText = JSON.stringify(yes.result)
      expect(yesText).not.toContain(INITIAL_PATH)
      expect(yesText).not.toContain(TEST_HOST)
      expect(yesText).not.toContain(tempParent)
      expect(yes.result.response).toContain("private-sha256:")
      expect(yes.result.response).toContain('"programFolderUnchanged":"yes"')

      // 2. No with proved user-variable control -> unsupported.
      const no = await runIterm("no-with-ctrl")
      expect(no.result.observation?.outcome).toBe("unsupported")

      // 3. No without proved user-variable control -> stays open (probe-todo), never unsupported.
      const openNoCtrl = await runIterm("no-without-ctrl")
      expect(openNoCtrl.result.observation).toBeUndefined()
      expect(openNoCtrl.result.tests?.[0]?.status).toBe("probe-todo")

      // 4. Bad case: iTerm2 overwrites OSC 7 during the 1 s gap -> stays open (probe-todo).
      const overwritten = await runIterm("overwritten-after-1s")
      expect(overwritten.result.observation).toBeUndefined()
      expect(overwritten.result.tests?.[0]?.status).toBe("probe-todo")
      expect(overwritten.result.tests?.[0]?.reason).toMatch(/1 s apart/)

      // 5. Bad case: made-up OSC 7654 moved path -> stays open (probe-invalid).
      const bad7654 = await runIterm("osc7654-moves")
      expect(bad7654.result.observation).toBeUndefined()
      expect(bad7654.result.tests?.[0]?.status).toBe("probe-invalid")
      expect(bad7654.result.tests?.[0]?.reason).toMatch(/7654/)

      // 6. Bad case: test program entered folder -> stays open (probe-invalid), never Yes.
      const cwdMoved = await runIterm("cwd-changed")
      expect(cwdMoved.result.observation).toBeUndefined()
      expect(cwdMoved.result.tests?.[0]?.status).toBe("probe-invalid")
      expect(cwdMoved.result.tests?.[0]?.reason).toMatch(/working directory changed/)

      // 7. Bad case: only folder A arrives, folder B ignored -> stays open (probe-todo), never Yes or No.
      const onlyA = await runIterm("only-a-arrives")
      expect(onlyA.result.observation).toBeUndefined()
      expect(onlyA.result.tests?.[0]?.status).toBe("probe-todo")

      expect(readdirSync(tempParent)).toEqual([])
    } finally {
      rmSync(tempParent, { recursive: true, force: true })
    }
  })

  test("readTerminalAppDocument parses null document (AXError -25212) and axRole cleanly", () => {
    const reply = readTerminalAppDocument("/dev/ttys004", "terminfo-osc7-before-1234", () => ({
      stdout: JSON.stringify({
        status: "read",
        document: null,
        windowId: 58,
        trusted: true,
        axRole: "AXWindow",
        axTitleMatched: true,
      }),
      stderr: "",
      status: 0,
      signal: null,
    }))
    expect(reply).toEqual({
      status: "read",
      document: null,
      windowId: 58,
      trusted: true,
      axRole: "AXWindow",
      axTitleMatched: true,
    })
  })
})
