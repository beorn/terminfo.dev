// @failure Piece 128 probe rules regress: Warp OSC 176/3008/666 leave WARP_DEBUG_LOG_PROBES, libvterm 1007 or
//   vterm OSC 9;4 stay Untestable, editing.decsace or vt100/vt220 kitty-graphics.display get clobbered into
//   lib-no-readback, Kitty keypad reason claims GUI-only, libvterm/kitty SGR overline/hidden skip DECRQSS m,
//   vt100/vt220 alt-screen.exit or italic reset ignore unhandled target reports, vt100-rust MOK or alacritty MOK-3
//   skip unhandled CSI reports, or libvterm/wezterm OSC 720 skip unhandled OSC reports (#34529 Piece 128).
// @level l1
// @consumer ALL_PROBES, console-facts.ts, extensions.ts, helpers.ts, modes.ts, sgr.ts
import { describe, expect, test } from "vitest"
import { TRACED_COMMANDS, WARP_DEBUG_LOG_PROBES } from "./console-facts.ts"
import { ADAPTER_SOURCE_AUDITS } from "./helpers.ts"
import { ALL_PROBES, isDeclaredUntestable } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import type { HeadlessRuntimeIdentity, LibProbeSource, UnhandledSequence } from "./types.ts"

const probeOf = (id: string) => {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found) throw new Error(`Missing probe ${id}`)
  return found
}

function libAssertionTypes(
  definition: ReturnType<typeof probeOf>,
  source: Pick<LibProbeSource, "getUnhandledSequences" | "getMode" | "getTitle" | "getIconLabel" | "capabilities">,
) {
  const spec = definition.libAssertionType
  if (typeof spec === "object" && spec !== null) {
    return spec.when(source as never) ? spec.then : spec.otherwise
  }
  return [spec]
}

describe("Piece 128 B2: Warp debug-log probes include OSC 176, 3008, and 666", () => {
  test.each(["extensions.osc176-app-id", "extensions.osc3008-context", "extensions.osc666-termprop"] as const)(
    "%s is registered in WARP_DEBUG_LOG_PROBES and TRACED_COMMANDS",
    (id) => {
      expect(WARP_DEBUG_LOG_PROBES).toContain(id)
      expect(TRACED_COMMANDS[id]?.length).toBeGreaterThan(0)
    },
  )
})

describe("Piece 128 C4: Windows console ETW trace covers OSC 113, 114, 117, and 119", () => {
  test.each([
    ["extensions.osc113-reset-pointer-fg", "113"],
    ["extensions.osc114-reset-pointer-bg", "114"],
    ["extensions.osc117-reset-highlight-bg", "117"],
    ["extensions.osc119-reset-highlight-fg", "119"],
  ] as const)(
    "%s is in TRACED_COMMANDS as [%s] and grades Unsupported on console FAIL (Open on OK)",
    async (id, code) => {
      expect(TRACED_COMMANDS[id]).toEqual([code])
      const def = probeOf(id)
      const runWithVerdict = (verdict: "FAIL" | "OK") =>
        def.term!({
          kind: "live",
          now: () => Date.now(),
          cols: 80,
          rows: 24,
          disposableTerminal: true,
          write() {},
          query: async () => null,
          queryWithSentinel: async () => null,
          queryCursorPosition: async () => null,
          queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
          queryWithSentinelOutcome: async () => ({
            match: null,
            reason: "sentinel",
            raw: "",
            rawBase64: "",
            sentinel: { atMs: 1, graceMs: 250 },
          }),
          measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" }),
          readParserTrace: async (commands) => ({
            known: { body: "2;t", bel: "OK", st: "OK", effect: true },
            unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
            commands: commands.map((body) => ({ body, bel: verdict, st: verdict })),
          }),
        } as never)

      const failed = await runWithVerdict("FAIL")
      expect(failed.observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
      const handled = await runWithVerdict("OK")
      expect(handled.observation?.outcome).not.toBe("unsupported")
    },
  )
})

describe("Piece 128 B6: libvterm modes.alt-scroll-1007 grades Unsupported on DECRPM Ps 0", () => {
  test("libvterm with DECRPM Ps 0 for mode 1007 alongside working mode 1006 control grades Unsupported (query_reply)", () => {
    const on = new Set<number>()
    const source: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "libvterm",
      feed(text: string) {
        for (const [, mode, action] of text.matchAll(/\x1b\[\?(\d+)([hl])/g)) {
          if (action === "h") on.add(Number(mode))
          else on.delete(Number(mode))
        }
      },
      feedCapture(text: string) {
        const mode = Number(/^\x1b\[\?(\d+)\$p$/.exec(text)?.[1])
        if (!mode) return ""
        const ps = mode === 1006 ? (on.has(1006) ? 1 : 2) : 0
        return `\x1b[?${mode};${ps}$y`
      },
    }
    const result = probeOf("modes.alt-scroll-1007").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
  })

  test("libvterm with no DECRPM reply keeps its alt-screen-off Untestable declaration", () => {
    const source: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "libvterm",
      feedCapture: () => "",
    }
    const result = probeOf("modes.alt-scroll-1007").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(true)
    expect(result.note ?? result.tests?.[0]?.reason ?? "").toContain("alternate screen off")
  })
})

describe("Piece 128 B7 & B9: editing.decsace keeps prereq-deccara-absent instead of D2 lib-no-readback", () => {
  const baseCell = inertLibProbeSource().getCell(0, 0)
  const makeDecsaceSource = (backendName: string, engineVersion: string): LibProbeSource => {
    let inverse = false
    const grid = ["abcdefgh", "ijklmnop"]
    return {
      ...inertLibProbeSource(),
      backendName,
      cols: 80,
      runtimeIdentity: {
        kind: "js",
        runtimeFormat: "js",
        engineVersion,
        integrity: { kind: "source", treeOid: "0".repeat(40), cleanTree: true },
      } as HeadlessRuntimeIdentity,
      getScrollback: () => ({ viewportOffset: 0, totalLines: 24, screenLines: 24 }),
      feed(text: string) {
        if (text.includes("\x1b[7m")) inverse = true
        else if (text.includes("\x1b[0m") && !text.includes("\x1b[7m")) inverse = false
      },
      getCell(row: number, col: number) {
        return {
          ...baseCell,
          char: grid[row]?.[col] ?? " ",
          inverse,
        }
      },
    }
  }

  test.each([
    ["ghostty-native", "1.1.0"],
    ["libvterm", "0.3.3"],
    ["vt100", "0.17.1"],
    ["vt220", "0.17.1"],
  ] as const)("%s %s returns DECCARA prerequisite Untestable, not D2 lib-no-readback", (backend, version) => {
    const result = probeOf("editing.decsace").lib!(makeDecsaceSource(backend, version))
    expect(isDeclaredUntestable(result)).toBe(true)
    const reason = result.tests?.[0]?.reason ?? result.note ?? ""
    expect(reason).toContain("DECCARA left the text unchanged with both extents")
    expect(reason).not.toContain("dispatches no CSI 2 * x")
    expect(reason).not.toContain("exposes no DECSACE extent state")
    expect(reason).not.toContain("drops CSI with intermediate")
  })
})

describe("Piece 128 B8: vterm extensions.osc9-progress grades Unsupported when OSC 9;4 is stored verbatim as plain notification", () => {
  test("grades Unsupported (buffer_state) when plain control, 4;1;50, and 4;0 all land verbatim in getNotifications()", () => {
    const notes: string[] = []
    const source: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "vterm",
      getNotifications: () => [...notes],
      feed(text: string) {
        const match = /\x1b\]9;([^\x07\x1b]*)(?:\x07|\x1b\\)/.exec(text)
        if (match) notes.push(match[1]!)
      },
    }
    const result = probeOf("extensions.osc9-progress").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
    expect(result.note).toContain("stored verbatim as plain OSC 9 notifications")
  })

  test("stays Open (never Unsupported) when OSC 9;4 is NOT appended to getNotifications() or control fails", () => {
    const notes: string[] = []
    const swallowsProgress: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "vterm",
      getNotifications: () => [...notes],
      feed(text: string) {
        const match = /\x1b\]9;([^\x07\x1b]*)(?:\x07|\x1b\\)/.exec(text)
        if (match && !match[1]!.startsWith("4;")) notes.push(match[1]!)
      },
    }
    const result = probeOf("extensions.osc9-progress").lib!(swallowsProgress)
    expect(result.observation?.outcome).not.toBe("unsupported")

    const brokenControl: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "vterm",
      getNotifications: () => [],
      feed() {},
    }
    expect(probeOf("extensions.osc9-progress").lib!(brokenControl).observation?.outcome).not.toBe("unsupported")
  })
})

describe("Piece 128 B10: vt100/vt220 extensions.kitty-graphics.display keeps prereq-kitty-transmit-absent", () => {
  test.each(["vt100", "vt220"] as const)(
    "%s returns transmit prerequisite Untestable instead of D2 no-reply-writer",
    (backend) => {
      const source: LibProbeSource = {
        ...inertLibProbeSource(),
        backendName: backend,
        runtimeIdentity: {
          kind: "js",
          runtimeFormat: "js",
          engineVersion: "0.17.1",
          integrity: { kind: "source", treeOid: "0".repeat(40), cleanTree: true },
        } as HeadlessRuntimeIdentity,
        queryWithSentinelOutcome: () => ({
          reason: "sentinel",
          raw: "\x1b[?1;2c",
          rawBase64: "G1s/MTsyYw==",
          match: null,
          sentinel: { atMs: 0, graceMs: 250 },
        }),
      }
      const result = probeOf("extensions.kitty-graphics.display").lib!(source)
      expect(isDeclaredUntestable(result)).toBe(true)
      const reason = result.tests?.[0]?.reason ?? result.note ?? ""
      expect(reason).toContain("Kitty graphics transmit")
      expect(reason).not.toContain("strict DEC VT100")
      expect(reason).not.toContain("sixel/Kitty graphics deliberately absent")
    },
  )
})

describe("Piece 128 C5 & C6: bold-qualified DECRQSS m runs before SGR_ATTRIBUTE_READER_ABSENCE", () => {
  const baseCell = inertLibProbeSource().getCell(0, 0)
  const makeSgrDecrqssSource = (
    backendName: string,
    engineVersion: string,
    boldReply: string,
    targetReply: string,
    answerDecrqss: boolean,
  ): LibProbeSource => {
    let lastSgr = ""
    return {
      ...inertLibProbeSource(),
      backendName,
      runtimeIdentity: {
        kind: "js",
        runtimeFormat: "js",
        engineVersion,
        integrity: { kind: "source", treeOid: "0".repeat(40), cleanTree: true },
      } as HeadlessRuntimeIdentity,
      feed(text: string) {
        lastSgr = text
      },
      getCell: () => ({ ...baseCell, char: "X", overline: null, hidden: null }),
      queryWithSentinelOutcome: (_query, pattern) => {
        if (!answerDecrqss) {
          return { reason: "sentinel", raw: "", rawBase64: "", match: null, sentinel: { atMs: 0, graceMs: 250 } }
        }
        const raw = lastSgr.includes("\x1b[1m") ? boldReply : targetReply
        return { reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw) }
      },
    }
  }

  test.each([
    ["libvterm", "0.3.3", "sgr.overline", "\x1bP1$r1m\x1b\\", "\x1bP1$rm\x1b\\"],
    ["kitty", "0.51.1", "sgr.overline", "\x1bP1$r0;22;1m\x1b\\", "\x1bP1$rm\x1b\\"],
    ["kitty", "0.51.1", "sgr.hidden", "\x1bP1$r0;22;1m\x1b\\", "\x1bP1$rm\x1b\\"],
  ] as const)(
    "%s %s grades Unsupported (query_reply) via bold-qualified DECRQSS m",
    (backend, version, id, bold, target) => {
      const source = makeSgrDecrqssSource(backend, version, bold, target, true)
      const def = probeOf(id)
      const result = def.lib!(source)
      expect(isDeclaredUntestable(result)).toBe(false)
      expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
      expect(libAssertionTypes(def, source)).toContain("query_reply")
    },
  )

  test("falls back to SGR_ATTRIBUTE_READER_ABSENCE when DECRQSS m is unanswered (e.g. alacritty sgr.overline)", () => {
    const source = makeSgrDecrqssSource("alacritty", "0.26.0", "", "", false)
    const result = probeOf("sgr.overline").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(true)
    expect(result.tests?.[0]?.reason).toContain("alacritty_terminal 0.26.0")
  })
})

describe("Piece 128 C7 & C8: vt100/vt220 direct unhandled target reports for alt-screen.exit and selective-reset.italic", () => {
  const baseCell = inertLibProbeSource().getCell(0, 0)
  const makeUnhandledSource = (backendName: string, targetCode: string): LibProbeSource => {
    const report: UnhandledSequence[] = []
    let bold = false
    let autoWrap = true
    return {
      ...inertLibProbeSource(),
      backendName,
      getUnhandledSequences: () => [...report],
      getMode: (name: string) => (name === "autoWrap" ? autoWrap : null),
      getCell: () => ({ ...baseCell, char: "X", bold, italic: false }),
      feed(text: string) {
        if (text.includes("\x1b[1m")) bold = true
        if (text.includes("\x1b[0m") && !text.includes("\x1b[1m")) bold = false
        if (text.includes("\x1b[?7l")) autoWrap = false
        if (text.includes("\x1b[?7h")) autoWrap = true
        if (text.includes(`\x1b[${targetCode}`)) report.push({ kind: "csi", code: targetCode })
        if (text.includes("\x1b[?12345h")) report.push({ kind: "csi", code: "?12345h" })
        if (text.includes("\x1b[12345m")) report.push({ kind: "csi", code: "12345m" })
      },
    }
  }

  test.each([
    ["vt100", "modes.alt-screen.exit", "?1049l"],
    ["vt220", "modes.alt-screen.exit", "?1049l"],
    ["vt100", "sgr.selective-reset.italic", "23m"],
    ["vt220", "sgr.selective-reset.italic", "23m"],
  ] as const)("%s %s grades Unsupported (buffer_state) on unhandled %s", (backend, id, code) => {
    const result = probeOf(id).lib!(makeUnhandledSource(backend, code))
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
  })
})

describe("Piece 128 C9 & C16: vt100-rust MOK/-3 and alacritty MOK-3 grade Unsupported via unhandled CSI reports", () => {
  const baseCell = inertLibProbeSource().getCell(0, 0)
  const vt100Rust0181Identity = {
    kind: "native",
    runtimeFormat: "native",
    engineVersion: "0.18.1",
    loadedBinary: {
      path: "packages/vt100-rust/native/vt100.node",
      sha256: "b17c063866c4bb91ad7be9e97843dcfa2e8db5d822b7cf1b1508a5c9e89fca8f",
    },
    provenance: {
      lockSha256: "456265508405c99fa14696707aca4e48b7dc2162c86300058a969b967c61713d",
    },
    adapterSources: Object.entries(ADAPTER_SOURCE_AUDITS.vt100Rust0181).map(([path, blobOid]) => ({
      path,
      blobOid,
    })),
  } as unknown as HeadlessRuntimeIdentity

  const makeCsiReportSource = (backendName: string, reportedCodes: readonly string[]): LibProbeSource => {
    const report: UnhandledSequence[] = []
    let bold = false
    return {
      ...inertLibProbeSource(),
      backendName,
      ...(backendName === "vt100-rust" ? { runtimeIdentity: vt100Rust0181Identity } : {}),
      getUnhandledSequences: () => [...report],
      getCursor: () => ({ x: 0, y: 0, visible: true, style: null }),
      getCell: () => ({ ...baseCell, char: "C", bold }),
      feed(text: string) {
        if (text.includes("\x1b[1m")) bold = true
        else if (text.includes("\x1b[0m")) bold = false
        for (const code of reportedCodes) {
          if (text.includes(`\x1b[${code}`)) report.push({ kind: "csi", code })
        }
        if (text.includes("\x1b[12345 ~")) {
          report.push({ kind: "csi", code: backendName === "vt100-rust" ? "12345~" : " 12345~" })
        }
      },
    }
  }

  test.each([
    ["vt100-rust", "input.modify-other-keys", ">4;2m"],
    ["vt100-rust", "input.modify-other-keys-3", ">4;3m"],
    ["alacritty", "input.modify-other-keys-3", ">4;3m"],
  ] as const)("%s %s grades Unsupported (buffer_state) when %s is reported unhandled", (backend, id, code) => {
    const def = probeOf(id)
    const source = makeCsiReportSource(backend, [code])
    const result = def.lib!(source)
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
    expect(libAssertionTypes(def, source)).toContain("buffer_state")
  })

  test("alacritty input.modify-other-keys (>4;2m) stays Untestable even when getUnhandledSequences is present", () => {
    const source = makeCsiReportSource("alacritty", [">4;3m"])
    const result = probeOf("input.modify-other-keys").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(true)
  })
})

describe("Piece 128 C10: libvterm & wezterm extensions.osc720-scroll-up grade Unsupported via unhandled OSC 720 report", () => {
  const makeOsc720Source = (backendName: string, withUnhandledReport: boolean): LibProbeSource => {
    const report: UnhandledSequence[] = []
    let title = ""
    return {
      ...inertLibProbeSource(),
      backendName,
      runtimeIdentity: {
        kind: "js",
        runtimeFormat: "js",
        engineVersion: backendName === "libvterm" ? "0.3.3" : "0.1.0",
        integrity: { kind: "source", treeOid: "0".repeat(40), cleanTree: true },
      } as HeadlessRuntimeIdentity,
      capabilities: {
        ...inertLibProbeSource().capabilities,
        productViewport: { available: false, reason: `${backendName} owns no user viewport` },
      },
      getTitle: () => title,
      ...(withUnhandledReport ? { getUnhandledSequences: () => [...report] } : {}),
      feed(text: string) {
        const osc = /\x1b\](\d+)(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/.exec(text)
        if (!osc) return
        if (osc[1] === "2") title = osc[2] ?? ""
        else if (osc[1] === "720" || osc[1] === "1234567") report.push({ kind: "osc", code: osc[1] })
      },
    }
  }

  test.each(["libvterm", "wezterm"] as const)(
    "%s grades Unsupported (buffer_state) when OSC 720 is reported unhandled",
    (backend) => {
      const result = probeOf("extensions.osc720-scroll-up").lib!(makeOsc720Source(backend, true))
      expect(isDeclaredUntestable(result)).toBe(false)
      expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
    },
  )

  test("falls back to productViewport Untestable when no unhandled report exists", () => {
    const result = probeOf("extensions.osc720-scroll-up").lib!(makeOsc720Source("libvterm", false))
    expect(isDeclaredUntestable(result)).toBe(true)
  })
})
