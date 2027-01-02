/**
 * @failure A state cell is graded Unsupported from the library's unhandled-sequence report without
 *   both same-run controls the ruling requires (@cto 2026-11-05 07:25 appendix, Case 1): a handled
 *   sequence must add no entry AND its own reader must show it applied, and the target must add
 *   one or more entries all carrying its code. Without both, the row keeps today's TODO naming what
 *   failed; a missing member keeps today's meaning and never becomes Supported.
 *
 * @failure A report replaces a real payload reader, or a number-only OSC 777 report cannot
 *   decide rejection. Existing payload-reader contracts retain their own deciding path.
 *
 * @failure The report is allowed to decide an SGR cell outside the six the appendix names.
 * @level l2
 * @consumer 32362 unhandled-sequence consumer: Case 1 of @cto's 2026-11-05 07:25 appendix.
 * @testonly none
 */
import { describe, expect, test } from "vitest"

import { extensionsProbes, withD2LibraryObservation } from "./extensions.ts"
import { sgrProbes } from "./sgr.ts"
import { ALL_PROBES, isDeclaredUntestable } from "./index.ts"
import { inertLibProbeSource, replayTermProbeSource } from "./testing/group-harness.ts"
import type { HeadlessRuntimeIdentity, LibProbeSource, UnhandledSequence } from "./types.ts"
import { parserStateResult, recordExecutedProbe, unhandledSequenceVerdict } from "./helpers.ts"

const REASON = "library reported this sequence as unhandled"

// WezTerm and kitty rebuild the report from the whole log on each read, so the baseline must be read before the feed.
test("a target fed by the row's own body is graded from the report read before it", () => {
  const report: UnhandledSequence[] = []
  let title = ""
  const source: LibProbeSource = {
    ...inertLibProbeSource(),
    backendName: "wezterm",
    getUnhandledSequences: () => report.slice(),
    getTitle: () => title,
    feed: (text) => {
      const control = /\x1b\]2;([^\x07]*)\x07/.exec(text)
      if (control) title = control[1] ?? ""
      if (text.startsWith("\x1b]633;") && !report.some((entry) => entry.kind === "osc" && entry.code === "633")) {
        report.push({ kind: "osc", code: "633" })
      }
      if (text.startsWith("\x1b]1234567;")) report.push({ kind: "osc", code: "1234567" })
    },
  }
  const target = { feed: "\x1b]633;A\x07", code: { kind: "osc" as const, code: "633" } }
  const control = { feed: "\x1b]2;pre-fed control\x07", applied: () => title === "pre-fed control" }
  const before = source.getUnhandledSequences!()
  source.feed(target.feed)
  const graded = unhandledSequenceVerdict(source, target, control, {}, undefined, before)
  expect(graded?.observation?.outcome).toBe("unsupported")
  expect(JSON.stringify(graded)).toContain(REASON)
  expect(unhandledSequenceVerdict(source, target, control, {})).toBeUndefined()
})

// A report or declaration cannot replace a deciding callback supplied by the registry.
test.each([
  "sgr.fg.256",
  "extensions.osc2-title",
  "device.xtwinops-22",
  "editing.decsace",
  "extensions.osc52-clipboard",
  "extensions.osc52-write",
])("%s retains its existing measured reader outcome", (id) => {
  for (const pass of [true, false]) {
    const definition = withD2LibraryObservation({
      id,
      lib: () => parserStateResult(pass, "existing measured reader", { measured: pass }),
      term: null,
    })
    const source = reportingSource({ records: [recordsOsc("2"), recordsOsc("52"), recordsCsi("38;5;173m")] })
    Object.assign(source, { backendName: "vt100", runtimeIdentity: { kind: "js", engineVersion: "0.13.1" } })
    const result = definition.lib!(source)
    expect(result.observation?.outcome).toBe(pass ? "supported" : "unsupported")
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(JSON.stringify(result)).not.toContain(REASON)
  }
})

// NR-C: existing scalar cases cannot catch partial, reordered or extra reports.
test.each([
  ["sgr.fg.256", "38;5;173m", ["38m", "173m"]],
  ["sgr.bg.truecolor", "48;2;17;97;201m", ["48m", "2m", "17m", "97m", "201m"]],
] as const)("%s requires the complete ordered report and a handled control", (id, sequence, codes) => {
  const exact: UnhandledSequence[] = codes.map((code) => ({ kind: "csi", code }))
  const variants = [
    exact.slice(0, -1),
    [...exact, { kind: "csi" as const, code: "999m" }],
    [...exact].reverse(),
    exact.map((code, index) => (index === exact.length - 1 ? { ...code, kind: "osc" as const } : code)),
    exact.map((code, index) => (index === exact.length - 1 ? { ...code, code: "999m" } : code)),
  ]
  const definition = ALL_PROBES.find((entry) => entry.id === id)!
  for (const codes of variants) {
    const source = reportingSource({ records: codes.map((code) => ({ ...recordsCsi(sequence), code })) })
    Object.assign(source, { backendName: "vt100" })
    const result = definition.lib!(source)
    expect(result.observation?.outcome, JSON.stringify(codes)).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  }
  for (const control of [{ boldApplies: false }, { rejected: true }, { missing: true }]) {
    const source = reportingSource({
      records: [
        ...exact.map((code) => ({ ...recordsCsi(sequence), code })),
        ...("rejected" in control ? [recordsCsi("1m")] : []),
      ],
      ...control,
    })
    Object.assign(source, {
      backendName: "vt100",
      ...("missing" in control ? { getUnhandledSequences: undefined } : {}),
    })
    const result = definition.lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  }
})

// A rejected target cannot stand in for rejection of its prerequisite.
// (#34529 Piece 128 C7/C8: modes.alt-screen.exit (?1049l) and sgr.selective-reset.italic (23m) now grade Unsupported
// directly when the target itself is reported unhandled alongside a working control + canary.)
test.each([
  ["erase.el-with-attrs", "42m", "0K"],
  ["device.xtwinops-22", "osc2", "22;0t"],
  ["device.xtwinops-23", "osc2", "23;0t"],
])("%s needs its own setup rejection for Untestable", (id, setup, target) => {
  const definition = ALL_PROBES.find((entry) => entry.id === id)!
  for (const spec of [
    { records: [recordsCsi(target)] },
    { records: [setup === "osc2" ? recordsOsc("2") : recordsCsi(setup)], boldApplies: false },
    { records: [setup === "osc2" ? recordsOsc("2") : recordsCsi(setup), recordsCsi("1m")] },
    { records: [] },
  ]) {
    const source = reportingSource({ ...spec, titleApplies: false })
    Object.assign(source, { backendName: "vt100" })
    const result = definition.lib!(source)
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(result.observation?.outcome).not.toBe("unsupported")
    const recorded = recordExecutedProbe({
      featureId: id,
      attempt: { scope: "probe", startedAt: "2026-11-06T06:54:00Z" },
      assertions: [],
      ...(result.notTested ? { coverage: { featureId: id, rawReplyRef: id, ...result.notTested } } : {}),
      ...(result.tests ? { tests: result.tests } : {}),
      ...(result.criterionBranch ? { criterionBranch: result.criterionBranch } : {}),
    })
    expect(recorded.status).toBe("probe-todo")
  }
})

test.each([
  ["modes.alt-screen.exit", "?1049h", "?1049l"],
  ["sgr.selective-reset.italic", "3m", "23m"],
])(
  "%s grades Unsupported when its own target is reported unhandled, and stays Open without control",
  (id, setup, target) => {
    const definition = ALL_PROBES.find((entry) => entry.id === id)!
    const direct = reportingSource({ records: [recordsCsi(target)], titleApplies: false })
    Object.assign(direct, { backendName: "vt100" })
    expect(definition.lib!(direct).observation).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })

    for (const spec of [
      { records: [recordsCsi(setup)], boldApplies: false },
      { records: [recordsCsi(setup), recordsCsi("1m")] },
      { records: [] },
    ]) {
      const source = reportingSource({ ...spec, titleApplies: false })
      Object.assign(source, { backendName: "vt100" })
      const result = definition.lib!(source)
      expect(isDeclaredUntestable(result)).toBe(false)
      expect(result.observation?.outcome).not.toBe("unsupported")
    }
  },
)

const probe = (id: string) => extensionsProbes.find((entry) => entry.id === id)!
const sgr = (id: string) => sgrProbes.find((entry) => entry.id === id)!

/**
 * A library whose `feed` drives the two things the ruling's controls read: OSC 2 sets the title
 * reader, SGR 1 bolds the cell, and every sequence `records` matches is appended to the report in
 * the order it arrived. `records` is array order, so a control entry can be placed either way. Like the real ones it
 * names a made-up command as well, unless `madeUp` is false.
 */
function reportingSource(spec: {
  records?: readonly { readonly match: RegExp; readonly code: UnhandledSequence }[]
  titleApplies?: boolean
  boldApplies?: boolean
  modeApplies?: boolean
  madeUp?: boolean
}): LibProbeSource {
  const report: UnhandledSequence[] = []
  let title = ""
  let bold = false
  let autoWrap = true
  const base = inertLibProbeSource()
  return {
    ...base,
    getUnhandledSequences: () => report.slice(),
    getTitle: () => title,
    getMode: (name) => (name === "autoWrap" ? autoWrap : base.getMode(name)),
    getCell: () => ({ ...base.getCell(0, 0), bold }),
    feed(text) {
      if (spec.modeApplies !== false) {
        if (text === "\x1b[?7l") autoWrap = false
        if (text === "\x1b[?7h") autoWrap = true
      }
      const titleSet = /\x1b\][02];([^\x07]*)\x07/.exec(text)
      if (titleSet) {
        if (spec.titleApplies !== false) title = titleSet[1] ?? ""
      }
      if (text.includes("\x1b[0m")) bold = false
      if (text.includes("\x1b[1m") && spec.boldApplies !== false) bold = true
      const named = (spec.records ?? []).filter((entry) => entry.match.test(text))
      report.push(...named.map((entry) => entry.code))
      const madeUp =
        spec.madeUp === false || named.length > 0
          ? undefined
          : Object.entries(MADE_UP).find(([sent]) => text.includes(sent))?.[1]
      const unnumbered = ["kitty", "ghostty", "ghostty-native"].includes(this.backendName)
      const code = madeUp?.code === "#12345Z" && unnumbered ? "#Z" : madeUp?.code
      if (madeUp) report.push({ ...madeUp, code: this.backendName === "vt100-rust" ? code!.trim() : code! })
    },
  }
}

const MADE_UP: Readonly<Record<string, UnhandledSequence>> = {
  "\x1b]1234567;control\x07": { kind: "osc", code: "1234567" },
  "\x1b_Zcontrol\x1b\\": { kind: "apc", code: "Z" },
  "\x1b[?12345h": { kind: "csi", code: "?12345h" },
  "\x1b[12345m": { kind: "csi", code: "12345m" },
  "\x1b[12345%p": { kind: "csi", code: "%p" },
  "\x1b[12345 ~": { kind: "csi", code: " 12345~" },
  "\x1b[12345#Z": { kind: "csi", code: "#12345Z" },
}

test.each([
  ["osc", "633", "\x1b]633;A\x07"],
  ["apc", "G", "\x1b_Ga=t\x1b\\"],
  ["csi", "?2026h", "\x1b[?2026h"],
  ["csi", "5m", "\x1b[5m"],
  ["csi", " 9p", "\x1b[9 p"],
  ["csi", "#P", "\x1b[#P"],
] as const)("a reported %s %s is a No only when the same report names a made-up one", (kind, code, feed) => {
  const read = (madeUp: boolean, backendName: string) => {
    const source = reportingSource({
      records: [{ match: { test: (text: string) => text === feed } as RegExp, code: { kind, code } }],
      madeUp,
    })
    const control = { feed: "\x1b]2;control\x07", applied: () => source.getTitle() === "control" }
    return unhandledSequenceVerdict({ ...source, backendName }, { feed, code: { kind, code } }, control, {})
  }
  for (const backendName of [
    "alacritty",
    "ghostty",
    "ghostty-native",
    "kitty",
    "libvterm",
    "vt100",
    "vt100-rust",
    "vt220",
    "wezterm",
    "xterm",
  ]) {
    expect(read(true, backendName)?.observation?.outcome, backendName).toBe("unsupported")
    expect(read(false, backendName)?.observation?.outcome, backendName).toBeUndefined()
    expect(read(false, backendName)?.notTested, backendName).toBeDefined()
  }
})

const recordsOsc = (code: string) => ({
  match: new RegExp(`\\x1b\\]${code}(?=;|\\x07|\\x1b)`),
  code: { kind: "osc" as const, code },
})
test.each(["alacritty", "kitty", "vt100", "vt220", "ghostty-native", "xterm"])(
  "OSC 5 needs a current rejection and two controls on %s",
  (backendName) => {
    const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc5-special-color")!.lib!
    function measure(unknown: boolean, working: boolean, extra = "105") {
      const dec = backendName === "vt100" || backendName === "vt220"
      const target = recordsOsc("5")
      const reader = reportingSource({
        records: [
          target,
          ...(backendName === "kitty" ? [{ match: target.match, code: recordsOsc(extra).code }] : []),
          ...(dec ? [recordsOsc("2")] : []),
          ...(unknown ? [recordsOsc("1234567")] : []),
        ],
        titleApplies: !dec && working,
        boldApplies: working,
        madeUp: unknown,
      })
      return probe({
        ...reader,
        backendName,
        getUnhandledSequences: () => {
          const log = reader.getUnhandledSequences!()
          return dec || backendName === "xterm" ? log : [...new Map(log.map((entry) => [entry.code, entry])).values()]
        },
        queryWithSentinelOutcome: (text) => {
          reader.feed(text)
          return {
            match: null,
            reason: "sentinel",
            raw: "\x1b[?1;2c",
            rawBase64: btoa("\x1b[?1;2c"),
            sentinel: { atMs: 0, graceMs: 250 },
          }
        },
      })
    }
    const result = measure(true, true)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(result.response).toContain("1234567")
    expect(measure(false, true).observation?.outcome).not.toBe("unsupported")
    expect(measure(true, false).observation?.outcome).not.toBe("unsupported")
    if (backendName === "kitty") expect(measure(true, true, "106").observation?.outcome).not.toBe("unsupported")
  },
)
test.each([
  ["editing.decsace", "\x1b[2*x", "csi", "*2x"],
  ["modes.decsscls", "\x1b[9 p", "csi", " 9p"],
  ["extensions.osc7-cwd", "\x1b]7;", "osc", "7"],
  ["extensions.notifications", "\x1b]9;", "osc", "9"],
  ["extensions.osc9-progress", "\x1b]9;4;", "osc", "9"],
  ["extensions.osc633-p", "\x1b]633;P;", "osc", "633"],
  ["extensions.osc777-notify", "\x1b]777;", "osc", "777"],
  ["extensions.osc176-app-id", "\x1b]176;", "osc", "176"],
  ["extensions.osc440-audio", "\x1b]440;", "osc", "440"],
  ["extensions.osc555-flash", "\x1b]555\x07", "osc", "555"],
  ["extensions.osc666-termprop", "\x1b]666;", "osc", "666"],
  ["extensions.osc710-font-normal", "\x1b]710;", "osc", "710"],
  ["extensions.osc3008-context", "\x1b]3008;", "osc", "3008"],
] as const)("xterm.js's log decides %s only beside a made-up and a known command", (id, start, kind, code) => {
  const measure = ({ names = true, madeUp = true, known = true, st = true } = {}) => {
    const log: UnhandledSequence[] = []
    const base = reportingSource({ records: [], madeUp: false })
    let title = ""
    let style: "block" | "underline" = "block"
    return ALL_PROBES.find((entry) => entry.id === id)!.lib!({
      ...base,
      backendName: "xterm",
      getUnhandledSequences: () => [...log],
      getTitle: () => title,
      getCursor: () => ({ ...base.getCursor(), style }),
      feed: (bytes) => {
        for (const part of bytes.split(/(?=\x1b[\][])/)) {
          if (part.startsWith("\x1b]2;") && known) title = part.slice(4).replace(/[\x07\x1b].*$/s, "")
          if (part === "\x1b[4 q" && known) style = "underline"
          if (part === "\x1b[0 q") style = "block"
          if (part.startsWith(start) && names && (st || !part.endsWith("\x1b\\"))) log.push({ kind, code })
          if (madeUp && part.startsWith("\x1b]1234567;")) log.push({ kind: "osc", code: "1234567" })
          if (madeUp && part === "\x1b[12345 ~") log.push({ kind: "csi", code: " 12345~" })
        }
      },
    })
  }
  const result = measure()
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.response).toContain("12345")
  for (const missing of [{ names: false }, { madeUp: false }, { known: false }]) {
    const open = measure(missing)
    expect(open.observation?.outcome, JSON.stringify(missing)).toBeUndefined()
    expect(isDeclaredUntestable(open), JSON.stringify(missing)).toBe(false)
  }
  if (code === "666") expect(measure({ st: false }).observation?.outcome).toBeUndefined()
})

test.each([
  ["editing.decsace", "2*x", "*2x"],
  ["modes.decsscls", "9 p", " p"],
])("ghostty-web's own report decides %s with any adapter that has one", (id, sequence, code) => {
  const measure = (madeUp: boolean, boldApplies: boolean) =>
    ALL_PROBES.find((entry) => entry.id === id)!.lib!({
      ...reportingSource({ records: [{ ...recordsCsi(sequence), code: { kind: "csi", code } }], madeUp, boldApplies }),
      backendName: "ghostty",
      runtimeIdentity: {
        kind: "js",
        runtimeFormat: "wasm",
        adapterVersion: "0.15.3",
        termlessRevision: "d4705535c89decaec86a7c2c8f30f46d3e794c5e",
        engineVersion: "0.4.0",
        resolvedPath: "ghostty-web/dist/ghostty-web.js",
        loadedBinary: {
          path: "vendor/termless/vendor/ghostty-web/ghostty-vt.wasm",
          sha256: "aaf8ce18ad92e98b1233d85b5f71043aceccf3abbc75dea07e1c704cd3ae690a",
        },
        integrity: {
          kind: "source",
          repository: "git@github.com:beorn/termless.git",
          revision: "d4705535c89decaec86a7c2c8f30f46d3e794c5e",
          treeOid: "5b2708cb4ee7b99b0a80c8970ec13c7ac673cbe4",
          sharedTreeOid: null,
          cleanTree: true,
        },
      },
    })
  expect(measure(true, true).observation?.outcome).toBe("unsupported")
  expect(measure(false, true).observation?.outcome).not.toBe("unsupported")
  expect(measure(true, false).observation?.outcome).not.toBe("unsupported")
})

test.each(["alacritty", "ghostty-native"])(
  "%s reports the exact OSC and a made-up one while the title control works",
  (backendName) => {
    const source = (codes: string[], titleApplies = true) => ({
      ...reportingSource({ records: codes.map(recordsOsc), titleApplies, madeUp: false }),
      backendName,
    })
    const read = (ctx: LibProbeSource) =>
      unhandledSequenceVerdict(
        ctx,
        { feed: "\x1b]633;A\x07", code: recordsOsc("633").code },
        { feed: "\x1b]2;control\x07", applied: () => ctx.getTitle() === "control" },
        {},
      )
    const both = ["633", "1234567"]
    const result = read(source(both))
    expect(result?.observation?.outcome).toBe("unsupported")
    expect(result?.response).toContain("1234567")
    expect(read(source(["633"]))?.observation?.outcome).toBeUndefined()
    expect(read(source(["1234567"]))).toBeUndefined()
    expect(read(source(both, false))).toBeUndefined()
  },
)

test.each([
  ["alacritty", "extensions.osc1-icon", "1"],
  ["alacritty", "extensions.osc9-progress", "9"],
  ["alacritty", "extensions.osc133-a", "133"],
  ["alacritty", "extensions.osc633-p", "633"],
  ["alacritty", "extensions.osc3008-context", "3008"],
  ["alacritty", "extensions.osc777-notify", "777"],
  ["alacritty", "input.kitty-click-events", "133"],
  ["ghostty-native", "extensions.osc176-app-id", "176"],
  ["ghostty-native", "extensions.osc3008-context", "3008"],
  ["ghostty-native", "extensions.osc440-audio", "440"],
  ["ghostty-native", "extensions.osc555-flash", "555"],
  ["ghostty-native", "extensions.osc666-termprop", "666"],
  ["ghostty-native", "extensions.osc710-font-normal", "710"],
])("%s reports each code once, including %s", (backendName, id, target) => {
  const source = reportingSource({ records: [recordsOsc(target), recordsOsc("1234567")] })
  const writes: string[] = []
  const ctx = {
    ...source,
    backendName,
    feed(text: string) {
      writes.push(text)
      source.feed(text)
    },
    getUnhandledSequences() {
      return [...new Map(source.getUnhandledSequences!().map((row) => [row.code, row])).values()]
    },
  }
  const read = ALL_PROBES.find((p) => p.id === id)!.lib!
  expect(read(ctx).observation?.outcome).toBe("unsupported")
  expect(writes.filter((text) => recordsOsc(target).match.test(text))).toHaveLength(target === "3008" ? 2 : 1)
  // The previous run's entries cannot decide a new attempt.
  expect(read(ctx).observation?.outcome).not.toBe("unsupported")
})

const recordsCsi = (code: string) => ({
  match: new RegExp(`\\x1b\\[${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  code: { kind: "csi" as const, code },
})

// Alacritty and WezTerm name a refused control sequence in their log (#34529).
test.each(
  ["alacritty", "wezterm"].flatMap((name) => [
    [name, "editing.decsace", "2*x", "*2x"],
    [name, "modes.decsscls", "9 p", " 9p"],
  ]),
)("%s decides %s only beside a made-up command and a working bold", (backendName, id, sent, code) => {
  const read = (codes: string[], boldApplies = true) => {
    const known: Record<string, string> = { [code]: sent, " 12345~": "12345 ~", "1;2;2;3;7$r": "1;2;2;3;7$r" }
    const records = codes.map((name) => ({ ...recordsCsi(known[name]!), code: { kind: "csi" as const, code: name } }))
    return ALL_PROBES.find((entry) => entry.id === id)!.lib!({
      ...reportingSource({ records, boldApplies, madeUp: false }),
      backendName,
    }).observation?.outcome
  }
  // The body of DECSACE's own test also sends a rectangle command these two refuse.
  expect(read([code, " 12345~", "1;2;2;3;7$r"])).toBe("unsupported")
  expect(read([code])).not.toBe("unsupported")
  expect(read([" 12345~"])).not.toBe("unsupported")
  expect(read([code, " 12345~"], false)).not.toBe("unsupported")
})

test("Alacritty's icon title is a No when it sets the title and does not know OSC 1", () => {
  const read = (codes: string[], titleApplies = true) => {
    const source = reportingSource({ records: codes.map(recordsOsc), titleApplies, madeUp: false })
    return ALL_PROBES.find((entry) => entry.id === "extensions.osc0-icon-title")!.lib!({
      ...source,
      backendName: "alacritty",
      getIconLabel: undefined,
    })
  }
  const result = read(["1", "1234567"])
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.note).toContain("reports the icon name's own command (OSC 1) as unknown")
  expect(read(["1"]).observation?.outcome).not.toBe("unsupported")
  expect(read(["1234567"]).observation?.outcome).not.toBe("unsupported")
  expect(read(["1", "1234567"], false).observation?.outcome).not.toBe("unsupported")
})

test("Alacritty's pointer shape is a No when the app hears nothing of it but hears of mouse reporting", () => {
  const read = ({ pointer = false, mouse = true, madeUp = true, unknown = false } = {}) => {
    const events: string[] = []
    const source = reportingSource({
      records: unknown ? [recordsOsc("22")] : [],
      madeUp,
    })
    return ALL_PROBES.find((entry) => entry.id === "extensions.osc22-pointer")!.lib!({
      ...source,
      backendName: "alacritty",
      getEngineEvents: () =>
        [...new Set(events)].map((name) => ({ name, count: events.filter((e) => e === name).length })),
      feed(text: string) {
        source.feed(text)
        if (pointer && text.startsWith("\x1b]22;")) events.push("AnEventWeDoNotKnow")
        if (mouse && text.includes("\x1b[?1000h")) events.push("MouseCursorDirty")
      },
    })
  }
  const result = read()
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.note).toBe("The library reads this command but passes nothing on to the app.")
  for (const other of [{ pointer: true }, { mouse: false }, { madeUp: false }]) {
    expect(read(other).note, JSON.stringify(other)).not.toBe(result.note)
  }
  expect(read({ unknown: true }).note).not.toBe(result.note)
})

test("Ghostty's OSC 5 is a No when the library hands it over and nothing comes of it, while OSC 4 answers", () => {
  const read = ({ palette = true, handed = true, answers = false, madeUp = true, unknown = false } = {}) => {
    const source = reportingSource({ records: unknown ? [recordsOsc("5")] : [], madeUp })
    let special = 0
    return ALL_PROBES.find((entry) => entry.id === "extensions.osc5-special-color")!.lib!({
      ...source,
      backendName: "ghostty-native",
      getEngineEvents: () => [{ name: "color_operation.special", count: special }],
      feedCapture(text: string) {
        source.feed(text)
        if (handed) special += text.split("\x1b]5;").length - 1
        if (text.includes("\x1b]4;0;?")) return palette ? "\x1b]4;0;rgb:1d1d/1f1f/2121\x07" : ""
        return answers && text.includes("\x1b]5;0;?") ? "\x1b]5;0;rgb:1212/3434/5656\x07" : ""
      },
    })
  }
  const result = read()
  expect(result.observation?.outcome).toBe("unsupported")
  expect(result.note).toContain("A program with its own handler gets the command.")
  for (const other of [
    { palette: false },
    { handed: false },
    { answers: true },
    { madeUp: false },
    { unknown: true },
  ]) {
    expect(read(other).note, JSON.stringify(other)).not.toBe(result.note)
  }
})

test("Ghostty's scroll speed is a No when its log names it and a made-up command, without their numbers", () => {
  const read = (records: Parameters<typeof reportingSource>[0]["records"], madeUp = true) =>
    ALL_PROBES.find((entry) => entry.id === "modes.decsscls")!.lib!({
      ...reportingSource({ records, madeUp }),
      backendName: "ghostty-native",
    }).observation?.outcome
  const speed = { ...recordsCsi("9 p"), code: { kind: "csi" as const, code: " p" } }
  expect(read([speed])).toBe("unsupported")
  expect(read([speed], false)).not.toBe("unsupported")
  expect(read([])).not.toBe("unsupported")
})

// #33157: the retained native callback normalizes an empty RGB colourspace to zero.
// Existing core report tests miss the three colour callers, which did not consult that core.
test.each([
  ["sgr.underline.color", [["58:2::255:0:128m", "58:2:0:255:0:128m"]]],
  ["sgr.underline-color-rgb", [["58:2::255:0:128m", "58:2:0:255:0:128m"]]],
  [
    "sgr.underline-color-indexed",
    [
      ["58:5:2m", "58:5:2m"],
      ["58:5:6m", "58:5:6m"],
    ],
  ],
] as const)("%s uses only its measured exact unhandled report with a handled control", (id, targets) => {
  const records = targets.map(([feed, code]) => ({
    ...recordsCsi(feed),
    code: { kind: "csi" as const, code },
  }))
  const sourceWithColour = (exposed: boolean, spec: Parameters<typeof reportingSource>[0] = { records }) => {
    const source = reportingSource(spec)
    const getCell = source.getCell
    source.getCell = (row, col) => ({
      ...getCell(row, col),
      char: (id === "sgr.underline-color-indexed" ? "AXBY" : "ABX")[col] ?? " ",
      underline: true,
      underlineColor: exposed ? { r: 7, g: 7, b: 7 } : null,
      fg: (id === "sgr.underline-color-indexed" ? col < 2 : col === 0)
        ? { r: 0, g: 0, b: 255 }
        : { r: 0, g: 255, b: 0 },
    })
    return source
  }
  const result = sgr(id).lib!(sourceWithColour(false))
  expect(result.observation?.outcome).toBe("unsupported")
  expect(JSON.parse(result.response!)).toHaveProperty(
    "unhandled.added",
    records.map((record) => record.code),
  )
  expect(result.observation?.note).toContain("measured: library reported the code unhandled")

  // CTO R1: reports are a fallback only for an unexposed colour. These exposed defaults do
  // not calibrate a negative, so a reported rejection cannot replace their unresolved result.
  const uncalibrated = sgr(id).lib!(sourceWithColour(true))
  expect(uncalibrated.observation?.outcome).toBe("inconclusive")
  expect(uncalibrated.note).toContain("not calibrated for a negative")
  expect(uncalibrated.assertions).toBeUndefined()

  for (const source of [
    sourceWithColour(false, { records: [] }),
    sourceWithColour(false, {
      records: records.map((record) => ({ ...record, code: { kind: "csi", code: "otherm" } })),
    }),
    sourceWithColour(false, { records: [...records, records[0]!] }),
    sourceWithColour(false, { records, boldApplies: false }),
    { ...sourceWithColour(false), getUnhandledSequences: undefined },
    ...(records.length > 1
      ? [
          sourceWithColour(false, { records: records.slice(0, -1) }),
          sourceWithColour(false, { records: [...records].reverse() }),
        ]
      : []),
  ]) {
    const unresolved = sgr(id).lib!(source)
    expect(unresolved.observation?.outcome).not.toBe("unsupported")
    expect(unresolved.note).toContain("unhandled report")
  }
})

// Route 2: the clipboard is outside the library, but its own parser rejection
// can decide the write. Missing controls and other subjects stay on their prior path.
test.each(
  ["extensions.osc52-clipboard", "extensions.osc52-write"].flatMap((id) =>
    ["vt100", "vt220"].map((backendName) => [backendName, id] as const),
  ),
)("%s %s OSC52 rejection needs its own report and the existing handled control", (backendName, id) => {
  const definition = ALL_PROBES.find((entry) => entry.id === id)!
  const source = reportingSource({ records: [recordsOsc("2"), recordsOsc("52")], titleApplies: false })
  Object.assign(source, { backendName })
  expect(definition.lib!(source).observation?.outcome).toBe("unsupported")
  for (const overrides of [
    { backendName: "vterm" },
    { getUnhandledSequences: undefined },
    { getCell: inertLibProbeSource().getCell },
  ]) {
    const control = reportingSource({ records: [recordsOsc("2"), recordsOsc("52")], titleApplies: false })
    Object.assign(control, { backendName, ...overrides })
    expect(JSON.stringify(definition.lib!(control))).not.toContain(REASON)
  }
})

// DEC-additions-five N-TITLE (@cto routes-48): vt100 and vt220 expose no title or icon reader, so the
// library's own report decides OSC 0 once its OSC 2 control is unhandled and the SGR 1 paint applies.
test.each(["vt100", "vt220"])(
  "%s extensions.osc0-icon-title decides Unsupported from its own report",
  (backendName) => {
    const definition = ALL_PROBES.find((entry) => entry.id === "extensions.osc0-icon-title")!
    const source = reportingSource({ records: [recordsOsc("2"), recordsOsc("0")], titleApplies: false })
    Object.assign(source, { backendName })
    const result = definition.lib!(source)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
  },
)

// The same report cannot decide without the SGR 1 paint control applying in that run.
test.each(["vt100", "vt220"])(
  "%s extensions.osc0-icon-title keeps its TODO without an applied control",
  (backendName) => {
    const definition = ALL_PROBES.find((entry) => entry.id === "extensions.osc0-icon-title")!
    for (const [label, spec, overrides] of [
      ["no applied control", { boldApplies: false }, {}],
      ["no report reader", {}, { getUnhandledSequences: undefined }],
      ["no target entry", { records: [recordsOsc("2")] }, {}],
    ] as const) {
      const source = reportingSource({ records: [recordsOsc("2"), recordsOsc("0")], titleApplies: false, ...spec })
      Object.assign(source, { backendName, ...overrides })
      const result = definition.lib!(source)
      expect(result.observation?.outcome, label).not.toBe("unsupported")
      expect(JSON.stringify(result), label).not.toContain(REASON)
    }
  },
)

// vt100 and vt220 expose no OSC 7 or OSC 9 reader, and the engine's own
// report carries both commands. The report decides those rows once its OSC 2 and SGR 1 controls qualify.
const VT100_READERLESS_OSCS = ["vt100", "vt220"].flatMap((backendName) =>
  [
    ["extensions.osc7-cwd", "7"],
    ["extensions.notifications", "9"],
  ].map(([id, code]) => [backendName, id!, code!] as const),
)

test.each(VT100_READERLESS_OSCS)(
  "%s %s is decided by its own report, and only with its controls",
  (backendName, id, code) => {
    const definition = ALL_PROBES.find((entry) => entry.id === id)!
    const source = reportingSource({ records: [recordsOsc("2"), recordsOsc(code)], titleApplies: false })
    Object.assign(source, { backendName })
    const result = definition.lib!(source)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
    for (const [label, spec, overrides] of [
      ["no applied control", { boldApplies: false }, {}],
      ["no report reader", {}, { getUnhandledSequences: undefined }],
      ["no target entry", { records: [recordsOsc("2")] }, {}],
      ["another engine", {}, { backendName: "vterm" }],
    ] as const) {
      const control = reportingSource({ records: [recordsOsc("2"), recordsOsc(code)], titleApplies: false, ...spec })
      Object.assign(control, { backendName, ...overrides })
      const reading = definition.lib!(control)
      expect(reading.observation?.outcome, label).not.toBe("unsupported")
      expect(JSON.stringify(reading), label).not.toContain(REASON)
    }
  },
)

// DEC-additions-five N-5522 (@cto routes-48): both libraries report the OSC 5522 command itself and
// add nothing for the CSI ?5522$p mode query, so the command's own code is the deciding entry.
test.each(["vt100", "vt220"])(
  "%s extensions.osc5522-clipboard decides Unsupported from its own report",
  (backendName) => {
    const definition = ALL_PROBES.find((entry) => entry.id === "extensions.osc5522-clipboard")!
    const source = reportingSource({ records: [recordsOsc("5522")] })
    Object.assign(source, { backendName })
    const result = definition.lib!(source)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
  },
)

// @failure H-4's numeric rejection reports remain TODO, or a failed handled control invents a negative.
// @level l2
// @consumer The registered host-effect callbacks, with the existing report/control fixture.
test.each(["vt100", "vt220", "ghostty"])("H-4 %s uses its exact report and an applied control", (backendName) => {
  for (const [id, code] of [
    ["extensions.osc176-app-id", "176"],
    ["extensions.osc3008-context", "3008"],
    ["extensions.osc440-audio", "440"],
    ["extensions.osc555-flash", "555"],
    ["extensions.osc666-termprop", "666"],
    ["extensions.osc710-font-normal", "710"],
  ] as const) {
    const definition = ALL_PROBES.find((entry) => entry.id === id)!
    const titleApplies = backendName === "ghostty"
    const records = titleApplies ? [recordsOsc(code)] : [recordsOsc("2"), recordsOsc(code)]
    const source = reportingSource({ records, titleApplies })
    const writes: string[] = []
    const result = definition.lib!({
      ...source,
      backendName,
      feed: (write) => {
        writes.push(write)
        source.feed(write)
      },
    })
    expect(result.observation, `${backendName}:${id}`).toMatchObject({ outcome: "unsupported" })
    expect(JSON.parse(result.response!)).toMatchObject({ unhandled: { target: { kind: "osc", code } } })
    if (code === "3008") {
      expect(writes.filter((write) => write.includes("\x1b]3008;"))).toEqual([
        "\x1b]3008;start=terminfo-probe;type=command\x1b\\",
        "\x1b]3008;end=terminfo-probe\x1b\\",
      ])
    }
    const failedControl = definition.lib!({
      ...reportingSource({ records, titleApplies: false, boldApplies: false }),
      backendName,
    })
    expect(failedControl.observation?.outcome, `${backendName}:${id}:failed control`).not.toBe("unsupported")
  }
})

test("OSC 3008 does not use a cleanup-only report to grade a library's start", () => {
  const definition = ALL_PROBES.find(({ id }) => id === "extensions.osc3008-context")!
  const source = reportingSource({
    records: [{ match: /\x1b\]3008;end=terminfo-probe\x1b\\/, code: { kind: "osc", code: "3008" } }],
  })
  const result = definition.lib!({ ...source, backendName: "ghostty" })
  expect(source.getUnhandledSequences?.()).toEqual([{ kind: "osc", code: "3008" }])
  expect(result.observation).toBeUndefined()
})

test("OSC 3008 leaves the App untouched when it has no context reader", async () => {
  const definition = ALL_PROBES.find(({ id }) => id === "extensions.osc3008-context")!
  const result = await definition.term!(
    replayTermProbeSource(new Map(), {
      write: () => {
        throw new Error("Unobserved OSC 3008 write")
      },
      queryCursorPosition: async () => {
        throw new Error("Cursor position does not observe OSC 3008")
      },
    }),
  )
  expect(result.observation).toBeUndefined()
})

// DEC1: registered callbacks must feed one own command after the prior arm; a mouse pair
// or an ignored control cannot turn an otherwise undecided feature into a negative.
test.each([
  ["input.button-event-mouse", "?1002h"],
  ["input.pixel-mouse", "?1016h"],
  ["input.urxvt-mouse", "?1015h"],
  ["input.x10-mouse", "?9h"],
  ["input.xtest-click", "?1000h"],
  ["input.xtest-wheel", "?1000h"],
  ["modes.alt-scroll-1007", "?1007h"],
  ["modes.bracketed-paste", "?2004h"],
  ["modes.color-scheme-reporting", "?2031h"],
  ["modes.focus-tracking", "?1004h"],
  ["modes.mouse-all", "?1003h"],
  ["modes.mouse-sgr", "?1006h"],
  ["modes.mouse-tracking", "?1000h"],
  ["modes.synchronized-output", "?2026h"],
  ["modes.utf8-mouse-1005", "?1005h"],
  ["modes.xtpopcolors", "#Q"],
  ["modes.xtpushcolors", "#P"],
])("%s requires its exact report and a working mode control", (id, code) => {
  const definition = ALL_PROBES.find((entry) => entry.id === id)!
  for (const count of [1, 2]) {
    const result = definition.lib!(reportingSource({ records: Array.from({ length: count }, () => recordsCsi(code)) }))
    expect(result.observation, id).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
    expect(JSON.parse(result.response!), id).toMatchObject({ unhandled: { target: { kind: "csi", code } } })
  }
  for (const spec of [
    { records: [recordsCsi(code)], modeApplies: false },
    { records: [recordsCsi(code), recordsCsi("?7l")] },
    { records: [recordsCsi(code), { ...recordsCsi(code), code: { kind: "csi" as const, code: "?9998h" } }] },
    { records: [recordsCsi("?9998h")] },
  ]) {
    expect(definition.lib!(reportingSource(spec)).observation?.outcome, id).not.toBe("unsupported")
  }
})

describe("the unhandled report decides only state cells, and only with both controls", () => {
  test.each([
    ["extensions.osc1-icon", "1"],
    ["extensions.osc9-progress", "9"],
    ["extensions.osc22-pointer", "22"],
    ["extensions.osc777-notify", "777"],
    ["extensions.osc104-reset-palette", "104"],
    ["extensions.osc110-reset-fg", "110"],
    ["extensions.osc111-reset-bg", "111"],
    ["extensions.osc112-reset-cursor", "112"],
    ["extensions.osc113-reset-pointer-fg", "113"],
    ["extensions.osc114-reset-pointer-bg", "114"],
    ["extensions.osc117-reset-highlight-bg", "117"],
    ["extensions.osc119-reset-highlight-fg", "119"],
  ])("a state cell the library reports unhandled becomes Unsupported: %s", (id, code) => {
    // NR-G: Ghostty web emits two entries for one rejected colour command. Existing
    // single-entry cases missed that refusal; a mixed code must still never decide it.
    for (const count of [1, 2, 3]) {
      const source = reportingSource({ records: Array.from({ length: count }, () => recordsOsc(code)) })
      const result = probe(id).lib!(source)
      expect(result.observation?.outcome, `${id}: ${count} matching reports`).toBe("unsupported")
      expect(JSON.stringify(result)).toContain(REASON)
    }
    const wrong = { ...recordsOsc(code), code: { kind: "osc" as const, code: "9999" } }
    const mixed = probe(id).lib!(reportingSource({ records: [recordsOsc(code), wrong] }))
    expect(mixed.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(mixed)).not.toContain(REASON)
  })

  test("the two umbrella shell cells reach the report arm too", () => {
    for (const [id, code] of [
      ["extensions.semantic-prompts", "133"],
      ["extensions.osc-633-vscode", "633"],
    ] as const) {
      const source = reportingSource({ records: [recordsOsc(code)] })
      const result = probe(id).lib!(source)
      expect(result.observation?.outcome, id).toBe("unsupported")
      expect(JSON.stringify(result), id).toContain(REASON)
    }
  })

  test("a shell-mark cell the library reports unhandled becomes Unsupported", () => {
    const source = reportingSource({ records: [recordsOsc("133")] })
    const result = probe("extensions.osc133-a").lib!(source)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
  })

  test("a report without the target's code leaves the cell undecided", () => {
    const source = reportingSource({ records: [recordsOsc("111")] })
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("a report that also records the handled control leaves the cell undecided", () => {
    const source = reportingSource({ records: [recordsOsc("113"), recordsOsc("2")] })
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("a control whose own reader does not show it applied leaves the cell undecided", () => {
    const source = reportingSource({ records: [recordsOsc("113")], titleApplies: false })
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("a missing member keeps today's meaning", () => {
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(inertLibProbeSource())
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("delivery cells outside the report consumer keep their own paths", () => {
    const source = reportingSource({
      records: [recordsOsc("7"), recordsOsc("9"), recordsOsc("633"), recordsOsc("777")],
    })
    for (const id of ["extensions.osc7-cwd", "extensions.notifications", "extensions.osc633-p"]) {
      const result = probe(id).lib!(source)
      expect(JSON.stringify(result)).not.toContain(REASON)
    }
  })

  test("an existing progress reader wins over an unhandled OSC 9 report", () => {
    let progress: { state: number; value: number | null } | null = null
    const source: LibProbeSource = {
      ...reportingSource({ records: [recordsOsc("9")] }),
      getProgress: () => progress,
      feed: (text) => {
        const match = /\x1b\]9;4;(\d+)(?:;(\d+))?\x07/.exec(text)
        if (match) {
          progress = { state: Number(match[1]), value: match[2] === undefined ? null : Number(match[2]) }
        }
      },
    }
    const result = probe("extensions.osc9-progress").lib!(source)
    expect(result.observation?.outcome).toBe("supported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })
})

describe("the SGR arm moves only the named cells, with SGR 1 as its control", () => {
  test.each([
    ["sgr.blink", "5m"],
    ["sgr.strikethrough", "9m"],
    ["sgr.underline.double", "21m"],
    ["sgr.underline.curly", "4:3m"],
    ["sgr.underline.dotted", "4:4m"],
    ["sgr.underline.dashed", "4:5m"],
  ])("%s becomes Unsupported when the library reports %s", (id, code) => {
    const source = reportingSource({ records: [recordsCsi(code)] })
    const result = sgr(id).lib!(source)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
  })

  test("Alacritty names blink once, in the row's own body, beside a made-up command", () => {
    const read = (...codes: string[]) => {
      const source = reportingSource({
        records: codes.map((code) => ({ ...recordsCsi(code.trim().replace("~", " ~")), code: { kind: "csi", code } })),
        madeUp: false,
      })
      const once = () => [...new Map(source.getUnhandledSequences!().map((row) => [row.code, row])).values()]
      return sgr("sgr.blink").lib!({ ...source, backendName: "alacritty", getUnhandledSequences: once }).observation
        ?.outcome
    }
    expect(read("5m", " 12345~")).toBe("unsupported")
    expect(read("5m")).not.toBe("unsupported")
    expect(read(" 12345~")).not.toBe("unsupported")
  })

  test("a report that also records SGR 1 leaves the cell undecided", () => {
    const source = reportingSource({ records: [recordsCsi("5m"), recordsCsi("1m")] })
    const result = sgr("sgr.blink").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("a bold reader that never applies leaves the cell undecided", () => {
    const source = reportingSource({ records: [recordsCsi("5m")], boldApplies: false })
    const result = sgr("sgr.blink").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("a private intermediate never matches the plain SGR code", () => {
    const source = reportingSource({ records: [recordsCsi("?5m")] })
    const result = sgr("sgr.blink").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })
})

/**
 * @failure Case 2 (@cto plan ruling 09:00, R1): on an engine that handles no OSC, the merged arm's OSC 2
 *   control can never qualify, so the engine's own report can never decide an OSC cell. The fallback may
 *   qualify an OSC target with SGR 1 and bold ONLY in the same run that shows the OSC 2 control added
 *   exactly one entry of kind osc code 2 while the title stayed unapplied, and it must read its own
 *   baseline. Any other shape keeps today's TODO.
 *
 * @failure Case 2 R2: sgr.italic (3m) and sgr.faint (2m) are inside the report arm's cell set, and a cell
 *   outside that set is still never decided by the report.
 *
 * @level l2
 * @consumer @si/terminfo/30211-terminfo-273/32369-dec-non-osc-control-consumer
 * @testonly none
 */
describe("an engine that handles no OSC may qualify with a handled non-OSC control", () => {
  /** An engine with no OSC handling: it reports OSC 2 and the target, never sets the title. */
  const decLike = (codes: readonly string[]) =>
    reportingSource({
      records: [recordsOsc("2"), ...codes.map((code) => recordsOsc(code))],
      titleApplies: false,
    })

  test.each([
    ["extensions.osc1-icon", "1"],
    ["extensions.osc9-progress", "9"],
    ["extensions.osc22-pointer", "22"],
    ["extensions.osc133-a", "133"],
    ["extensions.osc133-p", "133"],
    ["extensions.osc633-a", "633"],
    ["extensions.semantic-prompts", "133"],
    ["extensions.osc113-reset-pointer-fg", "113"],
    ["extensions.notifications", "9"],
    ["extensions.osc777-notify", "777"],
  ])("a cell the engine reports unhandled becomes Unsupported: %s", (id, code) => {
    const result = probe(id).lib!(decLike([code]))
    // notifications is a delivery cell and must keep its own path even under the fallback.
    if (id === "extensions.notifications") {
      expect(JSON.stringify(result)).not.toContain(REASON)
      return
    }
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
  })

  test("the OSC 2 control that stayed unapplied supplies the report entry the target delta rebases on", () => {
    // Without its own baseline read, the OSC 2 entry would make the target delta two and nothing would
    // fire. The positive case above is this assertion's proof; this one names the shape it depends on.
    const source = decLike(["113"])
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    const parsed = JSON.parse(result.response!) as { unhandled: { control: string } }
    expect(parsed.unhandled.control).toBe("\x1b[0m\x1b[1mC")
  })

  test("an OSC 2 control that adds no entry never reaches the fallback", () => {
    // A handled silent OSC 2 (no entry) proves nothing about the OSC path, so the fallback stays closed.
    const source = reportingSource({ records: [recordsOsc("113")], titleApplies: false })
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("an OSC 2 control that adds two entries never reaches the fallback", () => {
    const source = reportingSource({
      records: [recordsOsc("2"), recordsOsc("2"), recordsOsc("113")],
      titleApplies: false,
    })
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("a fallback control whose bold reader never applies leaves the cell undecided", () => {
    const source = reportingSource({
      records: [recordsOsc("2"), recordsOsc("113")],
      titleApplies: false,
      boldApplies: false,
    })
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })

  test("the fallback never qualifies on an engine whose title reader answered", () => {
    // Case 1 by construction: the OSC 2 control qualifies normally, so the fallback is not consulted
    // and an unrecorded target stays undecided.
    const source = reportingSource({ records: [recordsOsc("2")] })
    const result = probe("extensions.osc113-reset-pointer-fg").lib!(source)
    expect(result.observation?.outcome).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain(REASON)
  })
})

describe("the report arm decides italic and faint as well, and nothing outside its set", () => {
  test.each([
    ["sgr.italic", "3m"],
    ["sgr.faint", "2m"],
  ])("%s becomes Unsupported when the library reports %s", (id, code) => {
    const source = reportingSource({ records: [recordsCsi(code)] })
    const result = sgr(id).lib!(source)
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
  })

  test("an SGR cell outside the eight keeps its own path", () => {
    const source = reportingSource({ records: [recordsCsi("53m"), recordsCsi("1m")] })
    const result = sgr("sgr.overline").lib!(source)
    expect(JSON.stringify(result)).not.toContain(REASON)
  })
})

// Accepted D2 cut plus M-1:44 audited native negatives and the generic OSC22 report.
// The released eleven-cell D2-U1 slice declares only the audited vt100 0.16.2 subject.
// Independent input/code oracles were measured from the real addon before each
// consumer extension; these cases exercise the registered callback boundary.
describe("vt100-rust controlled reports at the ALL_PROBES consumer", () => {
  const identity: HeadlessRuntimeIdentity = {
    kind: "native",
    engineVersion: "0.16.2",
    adapterVersion: "0.10.2",
    termlessRevision: "39f7cd8336b01debdbbe775d1a40900195a7f91e",
    loadedBinary: {
      path: "vendor/termless/packages/vt100-rust/termless-vt100-rust.node",
      sha256: "72855b1d5462ac4c168d6c2f4a6252ab0bbfbd8682bcd68c732521ed1f4e661c",
    },
    provenance: {
      sha256: "72855b1d5462ac4c168d6c2f4a6252ab0bbfbd8682bcd68c732521ed1f4e661c",
      sourceCommit: "3a0bcc0f615cc22d64ea6b756026521d697f0c61",
      buildHash: "1384077ee447681a93471e6ee176b8bbdc4ae172e2f94ab3d7cc1f84a1f674eb",
      toolchain:
        "rustc 1.94.0 (4a4ef493e 2026-03-02) (built from a source tarball); cargo 1.94.0 (85eff7c80 2026-01-15)",
      lockSha256: "4cf037e4efa648ca41d08b30ef5c4ce7ada29ad61fcad45a7d1aa97bf55391c6",
    },
    adapterSources: [
      {
        path: "packages/vt100-rust/src/index.ts",
        blobOid: "3ddb74f3ae1f79bb356952103853232f69211268",
      },
      {
        path: "packages/vt100-rust/src/backend.ts",
        blobOid: "ddabecd4881be4f6b63f1c35f9c2265b53d35df4",
      },
    ],
  }
  const targets = [
    ["cursor.position-report", "\u001b[6n", "csi", "6n"],
    ["device.decrpm", "\u001b[?7$p", "csi", "?$7p"],
    ["device.dsr-996-color-scheme", "\u001b[?996n", "csi", "?996n"],
    ["device.primary-da", "\u001b[c", "csi", "0c"],
    ["device.secondary-da", "\u001b[>c", "csi", ">0c"],
    ["device.status-report", "\u001b[5n", "csi", "5n"],
    ["device.tertiary-da", "\u001b[=c", "csi", "=0c"],
    ["device.xtreportcolors", "\u001b[#R", "csi", "#0R"],
    ["device.xtversion", "\u001b[>0q", "csi", ">0q"],
    ["device.xtwinops-14", "\u001b[14t", "csi", "14t"],
    ["device.xtwinops-16", "\u001b[16t", "csi", "16t"],
    ["device.xtwinops-18", "\u001b[18t", "csi", "18t"],
    ["device.xtwinops-20", "\u001b[20t", "csi", "20t"],
    ["device.xtwinops-21", "\u001b[21t", "csi", "21t"],
    ["editing.decrqcra", "\u001b[1;1;1;1;1;5*y", "csi", "*1;1;1;1;1;5y"],
    ["extensions.sixel-da1", "\u001b[c", "csi", "0c"],
    ["extensions.sixel-geometry-report", "\u001b[?2;1;0S", "csi", "?2;1;0S"],
    ["modes.decsscls", "\u001b[9 p", "csi", " 9p"],
    // M-1 inputs/codes were measured independently on the exact native addon.
    ["modes.alt-scroll-1007", "\u001b[?1007h", "csi", "?1007h"],
    ["modes.color-scheme-reporting", "\u001b[?2031h", "csi", "?2031h"],
    ["modes.decsclm", "\u001b[?4h", "csi", "?4h"],
    ["modes.reverse-video", "\u001b[?5h", "csi", "?5h"],
    ["modes.synchronized-output", "\u001b[?2026h", "csi", "?2026h"],
    ["modes.xtpushcolors", "\u001b[#P", "csi", "#0P"],
    ["modes.xtpopcolors", "\u001b[#Q", "csi", "#0Q"],
    ["modes.xtrestore", "\u001b[?7r", "csi", "?7r"],
    ["modes.xtsave", "\u001b[?7s", "csi", "?7s"],
    ["modes.focus-tracking", "\u001b[?1004h", "csi", "?1004h"],
    ["extensions.osc10-fg-color", "\u001b]10;?\u0007", "osc", "10"],
    ["extensions.osc11-bg-color", "\u001b]11;?\u0007", "osc", "11"],
    ["extensions.osc12-cursor-color", "\u001b]12;?\u0007", "osc", "12"],
    ["extensions.osc1337-capabilities", "\u001b]1337;Capabilities\u0007", "osc", "1337"],
    ["extensions.osc1337-cellsize", "\u001b]1337;ReportCellSize\u0007", "osc", "1337"],
    ["extensions.osc17-highlight-bg", "\u001b]17;?\u0007", "osc", "17"],
    ["extensions.osc19-highlight-fg", "\u001b]19;?\u0007", "osc", "19"],
    ["extensions.osc21-kitty-color", "\u001b]21;foreground=?\u001b\\", "osc", "21"],
    ["extensions.osc4-palette", "\u001b]4;0;?\u0007", "osc", "4"],
    ["extensions.osc5-special-color", "\u001b]5;0;?\u0007", "osc", "5"],
    ["extensions.osc701-locale", "\u001b]701;?\u0007", "osc", "701"],
    ["extensions.osc702-version", "\u001b]702;?\u0007", "osc", "702"],
    ["extensions.osc7501-query", "\u001b]7501;?\u001b\\", "osc", "7501"],
    ["extensions.osc776-cell-size", "\u001b]776;?\u0007", "osc", "776"],
    ["extensions.osc7770-font-size", "\u001b]7770;?\u0007", "osc", "7770"],
    ["extensions.osc7777-font-window-size", "\u001b]7777;?\u0007", "osc", "7777"],
    ["extensions.osc99-kitty-notify", "\u001b]99;i=dev4-census:p=?;\u001b\\", "osc", "99"],
    ["extensions.osc9-progress", "\x1b]9;4;1;50\x07", "osc", "9"],
    ["extensions.osc22-pointer", "\x1b]22;pointer\x07", "osc", "22"],
    // NR-A, @cto 947dcd40 slice A.
    ["editing.decsace", "\u001b[2*x", "csi", "*2x"],
    ["extensions.osc5522-clipboard", "\u001b]5522;type=write;dGVybWluZm8=\u001b\\", "osc", "5522"],
    ["extensions.kitty-keyboard", "\u001b[>1u", "csi", ">1u"],
    ["extensions.kitty-keyboard.disambiguate", "\u001b[>1u", "csi", ">1u"],
    ["extensions.kitty-keyboard.report-events", "\u001b[>3u", "csi", ">3u"],
    ["extensions.kitty-keyboard.report-alternate", "\u001b[>5u", "csi", ">5u"],
    ["extensions.kitty-keyboard.report-all-keys", "\u001b[>9u", "csi", ">9u"],
    ["extensions.kitty-keyboard.report-text", "\u001b[>25u", "csi", ">25u"],
    ["input.csi-u", "\u001b[>1u\u001b[>4;1f\u001b[>4;2m", "csi", [">1u", ">4;1f", ">4;2m"]],
    ["input.pixel-mouse", "\u001b[?1016h", "csi", "?1016h"],
    ["input.urxvt-mouse", "\u001b[?1015h", "csi", "?1015h"],
    ["input.kitty-click-events", "\u001b]133;A;click_events=1\u0007", "osc", "133"],
  ] as const
  const declared = [
    "device.decrqss",
    "device.xtgettcap",
    "device.xtgetxres",
    "extensions.kitty-graphics",
    "extensions.kitty-graphics.display",
    "extensions.kitty-graphics.transmit",
  ] as const
  const definition = (id: string) => ALL_PROBES.find((p) => p.id === id)!
  const source = (
    feed: string,
    kind: "osc" | "csi",
    code: string | readonly string[],
    overrides: Partial<LibProbeSource> = {},
  ) => ({
    ...reportingSource({
      records: [
        ...(typeof code === "string" ? [code] : code).map((one) => ({
          match: new RegExp(feed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
          code: { kind, code: one },
        })),
        ...(kind === "osc" ? [recordsOsc("1234567")] : []),
      ],
    }),
    backendName: "vt100-rust",
    runtimeIdentity: identity,
    ...overrides,
  })

  test.each(targets)("%s uses the measured normalized code with both handled controls", (id, feed, kind, code) => {
    const result = definition(id).lib!(source(feed, kind, code))
    expect(result.observation?.outcome).toBe("unsupported")
    expect(JSON.stringify(result)).toContain(REASON)
    if (kind === "csi") {
      for (const one of typeof code === "string" ? [code] : code) {
        expect(JSON.stringify(result)).toContain("CSI " + one)
        expect(JSON.stringify(result)).not.toContain("SGR " + one)
      }
    }
  })

  // The remaining interface absences declare only this audited 0.16.2 engine and adapter.
  // The six app-job OSCs moved to run-derived controls in declared-untestable.test.ts.
  // Negative-only coverage could not prove the declaration or retain its versioned reason.
  test.each(declared)("%s declares Untestable only for the audited vt100 0.16.2 subject", (id) => {
    const lib = definition(id).lib!
    const result = lib({ ...inertLibProbeSource(), backendName: "vt100-rust", runtimeIdentity: identity })
    expect(isDeclaredUntestable(result)).toBe(true)
    expect(JSON.stringify(result)).toContain("vt100 0.16.2")
    expect(result.observation?.outcome).not.toBe("unsupported")
    for (const overrides of [
      { runtimeIdentity: undefined },
      { backendName: "libvterm" },
      { runtimeIdentity: { ...identity, engineVersion: "0.16.3" } },
    ]) {
      expect(
        isDeclaredUntestable(
          lib({ ...inertLibProbeSource(), backendName: "vt100-rust", runtimeIdentity: identity, ...overrides }),
        ),
      ).toBe(false)
    }
  })

  // Build-only provenance changes must not reopen the same audited engine's results.
  // Existing unknown-identity cases used to reject these changes and encoded the regression.
  test.each([
    { ...identity, loadedBinary: { ...identity.loadedBinary, sha256: "0".repeat(64) } },
    { ...identity, provenance: { ...identity.provenance, sourceCommit: "0".repeat(40) } },
    { ...identity, provenance: { ...identity.provenance, lockSha256: "0".repeat(64) } },
  ])("build changes preserve controlled reports and interface declarations: %j", (runtimeIdentity) => {
    const [id, feed, kind, code] = targets[0]
    expect(definition(id).lib!(source(feed, kind, code, { runtimeIdentity })).observation?.outcome).toBe("unsupported")
    for (const declaredId of declared) {
      expect(
        isDeclaredUntestable(
          definition(declaredId).lib!({ ...inertLibProbeSource(), backendName: "vt100-rust", runtimeIdentity }),
        ),
        declaredId,
      ).toBe(true)
    }
  })

  // The verdict records buffer_state, which an input_bytes-only declaration would refuse at collection.
  test("kitty-click declares the report's buffer_state beside its own input_bytes", () => {
    const declaration = definition("input.kitty-click-events").libAssertionType
    expect(declaration).toMatchObject({ then: ["input_bytes", "buffer_state"], otherwise: ["input_bytes"] })
  })

  test("failed controls, mismatch, extra unmatched entry, missing member and changed identity keep the old path", () => {
    const [id, feed, kind, code] = targets[0]
    const lib = definition(id).lib!
    for (const ctx of [
      source(feed, kind, "other"),
      source(feed, kind, code, { getUnhandledSequences: undefined }),
      source(feed, kind, code, { backendName: "libvterm" }),
      source(feed, kind, code, { runtimeIdentity: { ...identity, engineVersion: "0.16.3" } }),
      source(feed, kind, code, {
        runtimeIdentity: {
          ...identity,
          adapterSources: identity.adapterSources?.map((s) => ({ ...s, blobOid: "0".repeat(40) })),
        },
      }),
      {
        ...source(feed, kind, code),
        ...reportingSource({ boldApplies: false, records: [{ match: /\x1b\[6n/, code: { kind, code } }] }),
        backendName: "vt100-rust",
      },
      {
        ...source(feed, kind, code),
        ...reportingSource({
          records: [
            { match: /\x1b\[6n/, code: { kind, code } },
            { match: /\x1b\[6n/, code: { kind, code: "other" } },
          ],
        }),
        backendName: "vt100-rust",
      },
    ]) {
      const result = lib(ctx)
      expect(result.observation?.outcome).not.toBe("unsupported")
      expect(JSON.stringify(result)).not.toContain(REASON)
    }
  })

  test("a reported OSC is a No only beside a made-up one the same report names", () => {
    const read = (...codes: string[]) =>
      definition("extensions.osc7501-query").lib!({
        ...source("", "osc", "7501"),
        ...reportingSource({ records: codes.map(recordsOsc), madeUp: false }),
        backendName: "vt100-rust",
        runtimeIdentity: identity,
      }).observation?.outcome
    expect(read("7501", "1234567")).toBe("unsupported")
    expect(read("7501")).not.toBe("unsupported")
  })

  test("vt100 0.18.1 reports the scroll speed without its space, like a made-up command beside it", () => {
    const read = (...lost: [match: RegExp, code: string][]) =>
      definition("modes.decsscls").lib!({
        ...source("\x1b[9 p", "csi", "9p"),
        ...reportingSource({
          records: lost.map(([match, code]) => ({ match, code: { kind: "csi", code } })),
          madeUp: false,
        }),
        backendName: "vt100-rust",
        runtimeIdentity: {
          ...identity,
          engineVersion: "0.18.1",
          loadedBinary: {
            ...identity.loadedBinary,
            sha256: "b17c063866c4bb91ad7be9e97843dcfa2e8db5d822b7cf1b1508a5c9e89fca8f",
          },
          provenance: {
            ...identity.provenance,
            lockSha256: "456265508405c99fa14696707aca4e48b7dc2162c86300058a969b967c61713d",
          },
          adapterSources: identity.adapterSources!.map((file) =>
            file.path.endsWith("backend.ts") ? { ...file, blobOid: "3c2e50ae43f2621d80d400a53486dcb7bec4418f" } : file,
          ),
        },
      }).observation?.outcome
    const speed: [RegExp, string] = [/\x1b\[9 p/, "9p"]
    expect(read(speed, [/\x1b\[12345 ~/, "12345~"])).toBe("unsupported")
    expect(read(speed), "nothing shows that the report loses a space").not.toBe("unsupported")
    expect(read(speed, [/\x1b\[12345 ~/, " 12345~"]), "this report keeps it").not.toBe("unsupported")
    expect(read([/\x1b\[12345 ~/, "12345~"])).not.toBe("unsupported")
  })

  test("a decided reply survives the report and reader-owned OSC cells stay outside declarations", () => {
    const target = source("\x1b[6n", "csi", "6n", {
      feedCapture: () => "\x1b[3;5R",
      getCursor: () => ({ x: 4, y: 2, visible: true, style: null }),
    })
    expect(definition("cursor.position-report").lib!(target).observation?.outcome).toBe("supported")
    for (const id of ["extensions.osc22-pointer", "extensions.osc52-read"]) {
      const result = definition(id).lib!(target)
      expect(isDeclaredUntestable(result)).toBe(false)
      expect(JSON.stringify(result)).not.toContain(REASON)
    }
  })
})

describe("vterm 0.13.1 D2 nine-cell interface-absence declarations", () => {
  const sourceIntegrity = {
    kind: "source" as const,
    revision: "7b39f49e8a6bc03ce695c5ab7c143c2cc7379eb0",
    treeOid: "3d58d29a8265aafd928e0736dde6723e2bac2007",
    sharedTreeOid: "936076a1588a519e4d9e2cd625b80b2d6a92cfe9",
    cleanTree: true,
    repository: "git@github.com:beorn/vterm.git",
  }
  const identity: HeadlessRuntimeIdentity = {
    kind: "js",
    runtimeFormat: "js",
    adapterVersion: "0.10.2",
    termlessRevision: "ce3e783b6536df0cc4e0a11d4567f1cdd96bafee",
    engineVersion: "0.13.1",
    resolvedPath: "vendor/vterm/packages/vterm/src/index.ts",
    integrity: sourceIntegrity,
  }
  const declared = [
    "modes.decsscls",
    "extensions.osc22-pointer",
    "extensions.osc9-progress",
    "extensions.osc133-d",
    "extensions.osc633-d",
    "extensions.osc633-e",
    "extensions.semantic-prompts",
    "extensions.osc-633-vscode",
    "input.kitty-click-events",
  ] as const
  const shellDeclared = new Set([
    "extensions.osc133-d",
    "extensions.osc633-d",
    "extensions.osc633-e",
    "extensions.semantic-prompts",
    "extensions.osc-633-vscode",
  ])
  const definition = (id: string) => ALL_PROBES.find((p) => p.id === id)!
  const vtermSource = (overrides: Partial<LibProbeSource> = {}): LibProbeSource => {
    const base = inertLibProbeSource()
    return {
      ...base,
      backendName: "vterm",
      runtimeIdentity: identity,
      getSemanticMarks: () => [{ type: "prompt", startRow: 0, startCol: 0 }],
      capabilities: {
        ...base.capabilities,
        semanticPrompts: true,
        extensions: new Set(["semantic-marks"]),
      },
      ...overrides,
    }
  }

  test.each(declared)("%s declares Untestable only for the audited vterm 0.13.1 subject", (id) => {
    const lib = definition(id).lib!
    const result = lib(vtermSource())
    expect(isDeclaredUntestable(result)).toBe(true)
    expect(
      isDeclaredUntestable(
        lib(
          vtermSource({
            runtimeIdentity: {
              ...identity,
              integrity: {
                ...sourceIntegrity,
                treeOid: "656da900d83e7c41af13b7ca679f8e1e31481537",
                sharedTreeOid: "936076a1588a519e4d9e2cd625b80b2d6a92cfe9",
              },
            },
          }),
        ),
      ),
    ).toBe(true)
    // Moving the engine pin must retain these public-interface absences at the new exact tree.
    for (const treeOid of [
      "8eae12c15ce34e7e3b6c86a005990f1bb0f53af5",
      "3cca402276f5d6b3e4ee9030f7b5e6d5be75667e",
      "fbee854e249c4046bd8800ff3c8ead25381a8977",
      "d0d81c90794d45e51d4f5c9e70d5556b02ed5067",
    ]) {
      expect(
        isDeclaredUntestable(
          lib(
            vtermSource({
              runtimeIdentity: {
                ...identity,
                engineVersion: "0.13.2",
                integrity: { ...sourceIntegrity, treeOid },
              },
            }),
          ),
        ),
      ).toBe(true)
    }
    expect(JSON.stringify(result)).toContain("vterm.js ")
    if (shellDeclared.has(id)) {
      expect(JSON.stringify(result)).toContain("generic parser tap")
    }
    if (id === "extensions.osc9-progress") {
      expect(JSON.stringify(result)).toContain("tapParser")
    }
    if (id === "input.kitty-click-events") {
      expect(JSON.stringify(result)).toContain("Termless")
    }
    expect(result.observation?.outcome).not.toBe("unsupported")
    for (const overrides of [
      { runtimeIdentity: undefined },
      { backendName: "libvterm" },
      { runtimeIdentity: { ...identity, engineVersion: "0.13.0" } },
      {
        runtimeIdentity: {
          ...identity,
          integrity: {
            ...sourceIntegrity,
            treeOid: "d0e3d3fe4e893b70bd3f7d95725b4e10c1f6d99d",
            sharedTreeOid: "936076a1588a519e4d9e2cd625b80b2d6a92cfe9",
          },
        },
      },
      {
        runtimeIdentity: {
          ...identity,
          integrity: { ...sourceIntegrity, cleanTree: false },
        },
      },
      {
        runtimeIdentity: {
          ...identity,
          integrity: { ...sourceIntegrity, repository: "https://example.invalid/vterm.git" },
        },
      },
      {
        runtimeIdentity: {
          ...identity,
          integrity: { kind: "registry" as const, lockIntegrity: "unreviewed" as const },
        },
      },
    ]) {
      expect(isDeclaredUntestable(lib(vtermSource(overrides)))).toBe(false)
    }
  })

  test("command-end capability, unhandled-sequence report and decided outcomes take precedence", () => {
    const base = vtermSource()
    for (const id of declared) {
      const lib = definition(id).lib!
      expect(
        isDeclaredUntestable(
          lib(
            vtermSource({
              capabilities: {
                ...base.capabilities,
                extensions: new Set(["semantic-marks", "semantic-command-end"]),
              },
            }),
          ),
        ),
      ).toBe(false)
      expect(isDeclaredUntestable(lib(vtermSource({ getUnhandledSequences: () => [] })))).toBe(false)
    }
    let leaked = false
    const leakedDecsscls = definition("modes.decsscls").lib!(
      vtermSource({
        feed: (input) => {
          if (input === "\x1b[9 pQ") leaked = true
        },
        getText: () => (leaked ? "9 pQ" : ""),
        getCursor: () => ({ x: leaked ? 4 : 0, y: 0, visible: true, style: null }),
      }),
    )
    expect(isDeclaredUntestable(leakedDecsscls)).toBe(false)
    expect(leakedDecsscls.observation?.outcome).toBe("unsupported")
  })

  // The six pass-through OSCs are now declared separately in declared-untestable.test.ts.
  test("OSC 133 start marks and default osc-absence probes stay outside vterm-d2", () => {
    for (const id of [
      "extensions.osc133-a",
      "extensions.osc133-b",
      "extensions.osc133-c",
      "extensions.osc133-p",
      "extensions.osc7-cwd",
      "extensions.notifications",
    ]) {
      expect(isDeclaredUntestable(definition(id).lib!(vtermSource()))).toBe(false)
    }
  })
})

// The Ghostty source census declares semantic absence, not parser recognition.
// Existing vterm/Alacritty cases do not cover its native source-and-lock cohort.
describe("Ghostty native 1.3.1 D2 interface-absence declarations and observed highlight setup", () => {
  const identity: HeadlessRuntimeIdentity = {
    kind: "native",
    engineVersion: "1.3.1",
    adapterVersion: "0.10.2",
    termlessRevision: "f540232e22ba0ccb4005dba5ba2d8de10cb129c5",
    loadedBinary: {
      path: "vendor/termless/packages/ghostty-native/termless-ghostty-native.node",
      sha256: "263e32f284d2399fda5e99df5bea125ed6248979516d309b15f3fd7dbbe836dd",
    },
    provenance: {
      sha256: "263e32f284d2399fda5e99df5bea125ed6248979516d309b15f3fd7dbbe836dd",
      sourceCommit: "332b2aefc6e72d363aa93ab6ecfc86eeeeb5ed28",
      buildHash: "a4404e07f3746b45a9a813fd0cda0aa4156e5753b75f1ecda66722abd4d68d1a",
      toolchain: "zig 0.15.2",
      lockSha256: "3ec775507556db01d08055836b26183f629a9cbb0b5802a1566661e95988d74a",
    },
  }
  const declared = [
    "extensions.osc1-icon",
    "extensions.osc113-reset-pointer-fg",
    "extensions.osc114-reset-pointer-bg",
    "modes.decsscls",
  ] as const
  const definition = (id: string) => ALL_PROBES.find((entry) => entry.id === id)!
  const nativeSource = (overrides: Partial<LibProbeSource> = {}): LibProbeSource => ({
    ...inertLibProbeSource(),
    backendName: "ghostty-native",
    runtimeIdentity: identity,
    ...overrides,
  })

  // #31398: source identity cannot replace the reset callback's same-run control.
  test.each(["extensions.osc117-reset-highlight-bg", "extensions.osc119-reset-highlight-fg"])(
    "%s keeps missing control Open and controlled missing setup Untestable",
    (id) => {
      const lib = definition(id).lib!
      const missingControl = lib(nativeSource())
      expect(isDeclaredUntestable(missingControl)).toBe(false)
      expect(missingControl.notTested).toMatchObject({ reason: "no-semantic-observable" })
      const controlled = lib(
        nativeSource({
          queryWithSentinelOutcome: () => ({
            match: null,
            reason: "sentinel",
            raw: "\x1b[?1;2c",
            rawBase64: btoa("\x1b[?1;2c"),
            sentinel: { atMs: 0, graceMs: 250 },
          }),
        }),
      )
      expect(isDeclaredUntestable(controlled)).toBe(true)
      expect(controlled.tests?.[0]?.reason).toMatch(/^Untestable \(no setup\):/)
    },
  )

  test.each(declared)("%s declares only at the audited native source and lock", (id) => {
    const lib = definition(id).lib!
    const result = lib(nativeSource())
    expect(isDeclaredUntestable(result)).toBe(true)
    expect(JSON.stringify(result)).toContain("Ghostty 1.3.1")
    expect(result.observation?.outcome).not.toBe("unsupported")
    for (const overrides of [
      { runtimeIdentity: undefined },
      { backendName: "ghostty" },
      { runtimeIdentity: { ...identity, engineVersion: "1.3.2" } },
      { runtimeIdentity: { ...identity, provenance: { ...identity.provenance, sourceCommit: "0".repeat(40) } } },
      { runtimeIdentity: { ...identity, provenance: { ...identity.provenance, lockSha256: "0".repeat(64) } } },
    ]) {
      expect(isDeclaredUntestable(lib(nativeSource(overrides)))).toBe(false)
    }
    // Addon builds and adapter sources do not change this audited library absence.
    expect(
      isDeclaredUntestable(
        lib(
          nativeSource({
            runtimeIdentity: {
              ...identity,
              loadedBinary: { ...identity.loadedBinary, sha256: "1".repeat(64) },
              provenance: { ...identity.provenance, sha256: "1".repeat(64), buildHash: "2".repeat(64) },
              adapterSources: [{ path: "packages/ghostty-native/src/backend.ts", blobOid: "3".repeat(40) }],
            },
          }),
        ),
      ),
    ).toBe(true)
    expect(isDeclaredUntestable(lib(nativeSource({ getUnhandledSequences: () => [] })))).toBe(false)
  })

  test("an icon reader and a decided scroll-speed parser outcome retain their measured paths", () => {
    expect(
      isDeclaredUntestable(definition("extensions.osc1-icon").lib!(nativeSource({ getIconLabel: () => "" }))),
    ).toBe(false)
    let leaked = false
    const result = definition("modes.decsscls").lib!(
      nativeSource({
        feed: (input) => {
          if (input === "\x1b[9 pQ") leaked = true
        },
        getText: () => (leaked ? "9 pQ" : ""),
        getCursor: () => ({ x: leaked ? 4 : 0, y: 0, visible: true, style: null }),
      }),
    )
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(result.observation?.outcome).toBe("unsupported")
  })

  test("R3 readers and unaudited host effects remain outside native D2 declarations", () => {
    for (const id of [
      "extensions.osc22-pointer",
      "extensions.osc176-app-id",
      "extensions.osc3008-context",
      "extensions.osc440-audio",
      "extensions.osc555-flash",
      "extensions.osc666-termprop",
      "extensions.osc710-font-normal",
      "extensions.osc133-a",
      "extensions.osc133-d",
      "extensions.semantic-prompts",
    ]) {
      expect(isDeclaredUntestable(definition(id).lib!(nativeSource()))).toBe(false)
    }
  })
})
