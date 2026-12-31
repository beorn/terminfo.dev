/**
 * @failure The six Kitty keyboard rows read Supported as soon as the terminal stored the pushed flag: no key was
 *   pressed, so a terminal that stores a flag and keeps sending keys in their old form read Supported
 *   (#44175 row 9, 116 stored results).
 * @level l1
 * @consumer the six extensions.kitty-keyboard rows and input.csi-u, which share one key check per pushed flags
 * @testonly none
 */
import { expect, test, vi } from "vitest"
import { ALL_PROBES } from "./index.ts"
import { inertLibProbeSource, libProbeSource } from "./testing/group-harness.ts"
import { createSemanticSurface } from "./testing/semantic-surface.ts"
import type { ProbeCallbackResult, TerminalQueryOutcome, TermProbeSource } from "./types.ts"

const DA1 = "\x1b[?62;22c"
const ALL = 31
const STORED_NO_KEY = "The terminal stored the setting; no key was pressed."
const KEY_MISSING = "The key pressed after the setting did not arrive, so nothing shows how the terminal sends it"

type Terminal = {
  /** The flag bits the terminal stores and reports back. Default: all five. */
  stores?: number
  /** The flag bits whose effect shows in the keys it sends. Default: all five. */
  acts?: number
  /** The key the app acts on itself. */
  keeps?: string
  /** This run has no key route. */
  noKeys?: true
  /** A key pressed while flags are pushed never arrives. */
  muteAfterPush?: true
  /** Only the first press of the row's key is lost, or every press before the push. */
  lostBefore?: "once" | "always"
  /** Sends every key as if this row's flags were on, without any command, as Ghostty does with Ctrl+I. */
  unasked?: number
  /** What plain a arrives as while flags are pushed, for a form the check does not know. */
  plainAUnderFlags?: string
  /** Writes the modifier field out when no modifier is held, as Alacritty does: CSI 97;1;97u. */
  writesModifier?: true
  /** Ctrl is still held when the letter is let go, as the Mac key route does. The Linux route lets go of Ctrl first. */
  ctrlHeldAtRelease?: true
  /** Every key arrives this long after it is pressed, as the Mac route's 0.3 s sleep after each key makes them. */
  keyDelayMs?: number
}

/** A pretend terminal that keeps its pushed Kitty keyboard flags and sends each key as those flags tell it to. */
function terminal(kind: Terminal) {
  const stores = kind.stores ?? ALL
  const acts = kind.acts ?? ALL
  let pushed = 0
  let waiting = ""
  let arrivalAt = 0
  const writes: string[] = []
  const pressed: string[] = []
  let lost = 0
  const bytesFor = (key: string): string => {
    if (pushed !== 0 && kind.muteAfterPush) return ""
    if (pushed === 0 && kind.lostBefore && pressed.length > 1) {
      // Both keys of a press that ends on Enter.
      if (kind.lostBefore === "always" || lost < 2) return (lost++, "")
    }
    const on = pushed === 0 && pressed.length > 1 ? (kind.unasked ?? 0) : pushed & acts
    if (key === "Escape") return on & 1 ? "\x1b[27u" : "\x1b"
    if (key === "a") {
      if (pushed !== 0 && kind.plainAUnderFlags !== undefined) return kind.plainAUnderFlags
      // Under flag 2 a letter's release is reported too, after the letter.
      const release = on & 2 ? "\x1b[97;1:3u" : ""
      const none = kind.writesModifier ? "1" : ""
      const report = on & 16 ? `\x1b[97;${none};97u` : none ? "\x1b[97;1u" : "\x1b[97u"
      return `${on & 8 ? report : "a"}${release}`
    }
    // Enter keeps its byte under flag 1 and has no release report without flag 8.
    if (key === "Return") return "\r"
    if (key === "ctrl+i") {
      const release = on & 2 ? `\x1b[105;${kind.ctrlHeldAtRelease ? 5 : 1}:3u` : ""
      return on & 1 ? `\x1b[105;5u${release}` : "\x09"
    }
    if (key === "ctrl+shift+g") return on & 1 ? (on & 4 ? "\x1b[103:71;6u" : "\x1b[103;6u") : "\x07"
    if (key === "ctrl+shift+d") return on & 1 ? (on & 4 ? "\x1b[100:68;6u" : "\x1b[100;6u") : "\x04"
    throw new Error(`fixture: no bytes for the key ${key}`)
  }
  const source = {
    write: (bytes: string) => {
      writes.push(bytes)
      const push = /^\x1b\[>(\d+)u$/.exec(bytes)
      if (push) pushed = Number(push[1]) & stores
      if (bytes === "\x1b[<u") pushed = 0
    },
    queryWithSentinelOutcome: async (_question: string, pattern: RegExp): Promise<TerminalQueryOutcome> => {
      const raw = `\x1b[?${pushed}u${DA1}`
      const match = pattern.exec(raw)
      return { match: match && [...match], reason: "reply", raw, rawBase64: Buffer.from(raw).toString("base64") }
    },
    ...(!kind.noKeys && {
      input: {
        ...(kind.keeps && { keepsForItself: (key: string) => key === kind.keeps }),
        injectKey: async (key: string) => {
          pressed.push(key)
          const bytes = bytesFor(key)
          if (kind.keyDelayMs === undefined) waiting += bytes
          else {
            arrivalAt = Math.max(arrivalAt, Date.now()) + kind.keyDelayMs
            setTimeout(() => {
              waiting += bytes
            }, arrivalAt - Date.now())
          }
        },
      },
      readInput: async (pattern: RegExp, timeoutMs = 1000, inject?: () => Promise<void>) => {
        waiting = ""
        const deadline = Date.now() + timeoutMs
        await inject?.()
        for (;;) {
          const match = pattern.exec(waiting)
          if (match) {
            waiting = ""
            return [...match]
          }
          if (Date.now() >= deadline) return null
          await new Promise<void>((resolve) => setTimeout(resolve, 5))
        }
      },
    }),
  }
  return { source: source as unknown as TermProbeSource, writes, pressed }
}

const definition = (id: string) => {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found?.term || !found.lib) throw new Error(`${id} needs both arms`)
  return { term: found.term, lib: found.lib }
}

async function run(id: string, kind: Terminal = {}) {
  const { source, writes, pressed } = terminal(kind)
  const result: ProbeCallbackResult = await definition(id).term(source)
  return { result, writes, pressed }
}

// Each row: the flags it pushes, its own bit, the key that shows that bit's effect, and whether the read is closed
// by Enter pressed after the key.
const ROWS = [
  { id: "extensions.kitty-keyboard", flags: 1, bit: 1, key: "Escape", closed: true },
  { id: "extensions.kitty-keyboard.disambiguate", flags: 1, bit: 1, key: "Escape", closed: true },
  { id: "extensions.kitty-keyboard.report-events", flags: 3, bit: 2, key: "ctrl+i", closed: true },
  { id: "extensions.kitty-keyboard.report-alternate", flags: 5, bit: 4, key: "ctrl+shift+d" },
  { id: "extensions.kitty-keyboard.report-all-keys", flags: 9, bit: 8, key: "a" },
  { id: "extensions.kitty-keyboard.report-text", flags: 25, bit: 16, key: "a" },
]

test.each([
  [ALL, "supported"],
  [ALL & ~4, "unsupported"],
  [0, "unsupported"],
])(
  "an app that keeps Ctrl+Shift+D gets Ctrl+Shift+G, and the record names it (acts on %s: %s)",
  async (acts, outcome) => {
    const { result, pressed } = await run("extensions.kitty-keyboard.report-alternate", { acts, keeps: "ctrl+shift+d" })
    expect(result.observation?.outcome).toBe(outcome)
    expect(pressed).toEqual(["a", "ctrl+shift+g", "ctrl+shift+g"])
    expect(JSON.parse(result.response!)).toMatchObject({ key: "ctrl+shift+g", before: "\x07" })
    expect(result.assertions?.[0]?.expected).toContain("ctrl+shift+g arrives as CSI 103:71;6u")
  },
)

test.each(ROWS)("$id: a stored setting whose key still arrives in its old form is Unsupported", async ({ id, bit }) => {
  // Acting on no flag at all, and acting on every flag but this row's own.
  for (const acts of [0, ALL & ~bit]) {
    const { result } = await run(id, { acts })
    expect(result.observation, `acts ${acts}`).toMatchObject({ outcome: "unsupported", assertionType: "input_bytes" })
    expect(result.assertions?.[0]).toMatchObject({ kind: "negative" })
  }
})

test.each(ROWS)(
  "$id: the key in its changed form is Supported, with plain a first as the control",
  async ({ id, flags, key, closed }) => {
    const { result, writes, pressed } = await run(id)
    expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
    // Plain a, the key without the setting (plain a itself where that is the key), and the key with it.
    const press = closed ? [key, "Return"] : [key]
    expect(pressed).toEqual(["a", ...(key === "a" ? [] : press), ...press])
    // The flags question pushes and pops; the key is pressed under a push of its own.
    expect(writes).toEqual([`\x1b[>${flags}u`, "\x1b[<u", `\x1b[>${flags}u`, "\x1b[<u"])
  },
)

// Ghostty sends CSI 105;5u for Ctrl+I without any command: the same bytes both times prove nothing (@dev/53 d771b587).
test.each(ROWS.filter((row) => row.key !== "a"))(
  "$id: a key that arrives in its changed form without the setting too is no result",
  async ({ id, flags }) => {
    const { result, writes } = await run(id, { unasked: flags })
    expect(result.observation).toBeUndefined()
    expect(result.assertions ?? []).toEqual([])
    expect(result.tests?.[0]).toMatchObject({ status: "probe-todo" })
    expect(result.tests?.[0]?.reason).toContain("the same way without the setting")
    expect(writes.at(-1)).toBe("\x1b[<u")
  },
)

test("a key lost once before the setting is pressed again; lost twice, the record says that nothing came", async () => {
  const id = "extensions.kitty-keyboard.disambiguate"
  // A lost key costs its whole read, so the clock is a fake one.
  const quick = async (kind: Terminal) => {
    vi.useFakeTimers()
    try {
      const [read] = await Promise.all([run(id, kind), vi.runAllTimersAsync()])
      return read
    } finally {
      vi.useRealTimers()
    }
  }
  const once = await quick({ lostBefore: "once" })
  expect(once.pressed.filter((key) => key === "Escape")).toHaveLength(3)
  expect(JSON.parse(once.result.response!)).toMatchObject({ before: "\x1b", report: "\x1b[27u" })
  expect(once.result.observation?.outcome).toBe("supported")
  const always = await quick({ lostBefore: "always" })
  expect(JSON.parse(always.result.response!)).toMatchObject({ before: null, report: "\x1b[27u" })
})

test.each(ROWS)("$id: a stored setting in a run with no key route is no result", async ({ id, flags }) => {
  const { result } = await run(id, { noKeys: true })
  expect(result.observation).toBeUndefined()
  expect(result).toMatchObject({
    pass: false,
    hostGap: "no-owned-input-route",
    notTested: { noObservable: STORED_NO_KEY },
    response: `\x1b[?${flags}u${DA1}`,
  })
})

test("a changed form that arrives in two pieces isn't read as the old single byte", async () => {
  const { source } = terminal({})
  const whole = source.readInput!
  let pieces = 0
  const split = {
    ...source,
    // Hands the read Escape's first byte alone before the rest, as a slow line does.
    readInput: async (pattern: RegExp, timeoutMs?: number, inject?: () => Promise<void>) => {
      if (pattern.test("\x1b")) pieces += 1
      return pattern.test("\x1b") ? ["\x1b"] : whole(pattern, timeoutMs, inject)
    },
  } as unknown as TermProbeSource
  const result = await definition("extensions.kitty-keyboard.disambiguate").term(split)
  expect(pieces).toBe(0)
  expect(result.observation?.outcome).toBe("supported")
})

test.each(ROWS)("$id: a key that never arrives after the push is no result, not a no", async ({ id }) => {
  const { result, writes } = await run(id, { muteAfterPush: true })
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([{ id: "criterion", status: "probe-todo", reason: KEY_MISSING }])
  expect(writes.at(-1)).toBe("\x1b[<u")
})

test.each(ROWS)(
  "$id: a setting the terminal does not store stays Unsupported, with no key pressed",
  async ({ id, bit }) => {
    const { result, pressed } = await run(id, { stores: ALL & ~bit })
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
    expect(pressed).toEqual([])
  },
)

test("the protocol and its disambiguate setting press the same keys and agree", async () => {
  for (const acts of [ALL, 0]) {
    const outcomes: unknown[] = []
    for (const id of ["extensions.kitty-keyboard", "extensions.kitty-keyboard.disambiguate"]) {
      const { result, pressed, writes } = await run(id, { acts })
      expect(pressed, id).toEqual(["a", "Escape", "Return", "Escape", "Return"])
      expect(writes.slice(-2), id).toEqual(["\x1b[>1u", "\x1b[<u"])
      outcomes.push(result.observation?.outcome)
    }
    expect(outcomes).toEqual(Array(2).fill(acts === ALL ? "supported" : "unsupported"))
  }
})

// #45888 (@cto 48e073eb): input.csi-u presses the same key and, when Kitty's flags push brings only the old form,
// asks xterm's own pair too.
test("input.csi-u presses the same key and falls back to xterm's two commands", async () => {
  const kitty = await run("input.csi-u", { acts: ALL })
  expect(kitty.pressed).toEqual(["a", "ctrl+i", "ctrl+i"])
  expect(kitty.writes.slice(-2)).toEqual(["\x1b[>1u", "\x1b[<u"])
  expect(kitty.result.observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
  expect(JSON.parse(kitty.result.response!).command).toBe("Kitty's")

  const old = await run("input.csi-u", { acts: 0 })
  expect(old.pressed).toEqual(["a", "ctrl+i", "ctrl+i", "ctrl+i"])
  expect(old.writes.slice(-6)).toEqual(["\x1b[>1u", "\x1b[>4;1f", "\x1b[>4;2m", "\x1b[>4;0m", "\x1b[>4;0f", "\x1b[<u"])
  expect(old.result.observation).toMatchObject({ outcome: "unsupported", assertionType: "input_bytes" })

  // Already CSI u without a command: a Yes, but no command brought it and none is sent.
  const unasked = await run("input.csi-u", { unasked: 1 })
  expect(unasked.result.observation).toMatchObject({ outcome: "supported" })
  expect(JSON.parse(unasked.result.response!)).toMatchObject({ command: null, report: "\x1b[105;5u" })
  expect(unasked.writes).toEqual([])
})

test.each([
  ["extensions.kitty-keyboard.report-all-keys", "CSI 97;1u"],
  ["extensions.kitty-keyboard.report-text", "CSI 97;1;97u"],
])("%s: a modifier field written out as 1 is the same report (%s)", async (id) => {
  const { result } = await run(id, { writesModifier: true })
  expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
})

test("report-text: every key reported, modifier written out, but no text is still the old form", async () => {
  const { result } = await run("extensions.kitty-keyboard.report-text", { writesModifier: true, acts: ALL & ~16 })
  expect(result.response).toContain("[97;1u")
  expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "input_bytes" })
})

test("report-events: the release counts with Ctrl already let go, or still held", async () => {
  for (const [kind, release] of [
    [{}, "[105;1:3u"],
    [{ ctrlHeldAtRelease: true }, "[105;5:3u"],
  ] as const) {
    const { result } = await run("extensions.kitty-keyboard.report-events", kind)
    expect(result.response, release).toContain(release)
    expect(result.observation, release).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
  }
})

test("a form the check does not know is named and decides nothing", async () => {
  const { result } = await run("extensions.kitty-keyboard.report-all-keys", { plainAUnderFlags: "\x1b[97;3u" })
  expect(result.observation).toBeUndefined()
  expect(result.tests).toEqual([
    {
      id: "criterion",
      status: "probe-invalid",
      reason: 'a arrived as "\\u001b[97;3u", which is neither its old form nor its changed form, CSI 97u or CSI 97;1u',
    },
  ])
})

test("a failed plain a control stops the test before anything is pushed for the key", async () => {
  const { source, writes } = terminal({})
  const silent = { ...source, readInput: async () => null } as unknown as TermProbeSource
  await expect(definition("extensions.kitty-keyboard.report-text").term(silent)).rejects.toThrow(
    "XTEST delivery control failed: plain a did not reach the app",
  )
  expect(writes).toEqual(["\x1b[>25u", "\x1b[<u"])
})

test("a library that already sends CSI u needs no keyboard command", () => {
  const writes: string[] = []
  const result = definition("input.csi-u").lib({
    ...inertLibProbeSource(),
    feed(data) {
      writes.push(data)
    },
    encodeKey(event) {
      return new TextEncoder().encode(event.key === "a" ? "a" : "\x1b[105;5u")
    },
  })
  expect(result.observation?.outcome).toBe("supported")
  expect(JSON.parse(result.response!)).toMatchObject({ command: null, report: "\x1b[105;5u" })
  expect(writes).toEqual([])
})

test.each([
  ["\x1b[105;5u", "\t", "supported"],
  ["\t", "\x1b[105;5u", "supported"],
  ["\t", "\x1b[27;5;105~", "unsupported"],
  ["", "\x1b[105;5u", undefined],
  ["\t", "", undefined],
  ["\t", "?", undefined],
] as const)("library CSI u checks Ctrl+I with Kitty %j and xterm %j", (kitty, xterm, outcome) => {
  const writes: string[] = []
  const read = (control: string) =>
    definition("input.csi-u").lib({
      ...inertLibProbeSource(),
      feed(data) {
        writes.push(data)
      },
      encodeKey(event) {
        const key = event.key === "a" ? control : !writes.length ? "\t" : writes.at(-1) === "\x1b[>4;2m" ? xterm : kitty
        if (event.key !== "a") expect(event).toMatchObject({ key: "i", ctrl: true })
        return new TextEncoder().encode(key)
      },
    })
  expect(read("").observation?.outcome).toBeUndefined()
  expect(writes).toEqual([])
  const result = read("a")
  expect(result.observation?.outcome).toBe(outcome)
  if (outcome) expect(result.assertions?.[0]?.assertionType).toBe("input_bytes")
  expect(writes.at(-1)).toBe("\x1b[<u")
  expect(writes.includes("\x1b[>4;1f")).toBe(kitty === "\t")
  if (kitty === "\t") expect(writes.slice(-3)).toEqual(["\x1b[>4;0m", "\x1b[>4;0f", "\x1b[<u"])
})

test.each(ROWS)("$id measures the library's own key bytes after it stores the setting", ({ id, flags, key }) => {
  const read = (works: boolean, missing = false, always = false) => {
    const source = libProbeSource(createSemanticSurface({ mutations: [] }))
    const writes: string[] = []
    const result = definition(id).lib({
      ...source,
      feed(data) {
        writes.push(data)
        source.feed(data)
      },
      encodeKey(event) {
        const bytes = (text: string) => new TextEncoder().encode(text)
        // Plain a, then the key itself, both before the setting.
        if (writes.at(-1) === "\x1b[<u" && (event.key === "a" ? !always || !control++ : !always)) {
          return bytes(event.action === "release" ? "" : event.key === "a" ? "a" : flags === 1 ? "\x1b" : "\t")
        }
        if (!always) expect(writes.at(-1)).toBe("\x1b[>" + flags + "u")
        if (flags === 1) expect(event).toEqual({ key: "Escape" })
        else if (key === "ctrl+i") expect(event).toMatchObject({ key: "i", ctrl: true })
        if (key === "ctrl+shift+d") expect(event).toMatchObject({ key: "D", shift: true, ctrl: true })
        if (key === "a") expect(event.key).toBe("a")
        if (missing) return bytes("")
        if (event.action === "release") return bytes(works && flags === 3 ? "\x1b[105;5:3u" : "")
        if (flags === 3) return bytes("\x1b[105;5u")
        if (flags === 5) return bytes(works ? "\x1b[100:68;6u" : "\x1b[100;6u")
        if (flags === 9) return bytes(works ? "\x1b[97u" : "a")
        if (flags === 25) return bytes(works ? "\x1b[97;;97u" : "\x1b[97u")
        return bytes(works ? "\x1b[27u" : "\x1b")
      },
    })
    expect(writes.at(-1)).toBe("\x1b[<u")
    return result
  }
  let control = 0
  expect(read(true).observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
  expect(read(false).observation).toMatchObject({ outcome: "unsupported", assertionType: "input_bytes" })
  expect(read(true, true).observation).toBeUndefined()
  // The same bytes without the setting prove nothing about it.
  const unchanged = read(true, false, true)
  expect(unchanged.observation).toBeUndefined()
  expect(unchanged.notTested?.noObservable).toContain("the same way without the setting")
})

test.each([
  ["\x1b[105;5u\x1b[105;5:3u", ""],
  ["\x1b[105;5u", "\x1b[105;5u"],
  ["\x1b[105;", "5u\x1b[105;5:3u"],
])("a release must come from a separate event (%j, %j)", (press, release) => {
  const result = definition("extensions.kitty-keyboard.report-events").lib({
    ...libProbeSource(createSemanticSurface({ mutations: [] })),
    encodeKey(event) {
      return new TextEncoder().encode(event.key === "a" ? "a" : event.action === "release" ? release : press)
    },
  })
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("unrecognized key report")
})

test.each(ROWS)("$id: a library that stores the setting without a key route gets no result", ({ id }) => {
  const { lib } = definition(id)
  const stored = lib(libProbeSource(createSemanticSurface({ mutations: [] })))
  expect(stored.observation).toBeUndefined()
  expect(stored.notTested?.noObservable).toBe(STORED_NO_KEY)
  expect(stored.hostGap).toBeUndefined()
  expect(lib(inertLibProbeSource()).observation?.outcome).not.toBe("supported")
})

test.each([
  ["extensions.kitty-keyboard.disambiguate", "kitty-disambiguate-noop"],
  ["extensions.kitty-keyboard.report-events", "kitty-report-events-noop"],
  ["extensions.kitty-keyboard.report-alternate", "kitty-report-alternate-noop"],
  ["extensions.kitty-keyboard.report-all-keys", "kitty-report-all-keys-noop"],
  ["extensions.kitty-keyboard.report-text", "kitty-report-text-noop"],
])("%s: a library that does not store the setting stays Unsupported", (id, mutation) => {
  const result = definition(id).lib(libProbeSource(createSemanticSurface({ mutations: [mutation] })))
  expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "query_reply" })
})

// GitHub's Macs run every key through a helper that sleeps 0.3 s after each one, so report-events' second key, the
// Enter that ends the read, arrives after the one-key second had already closed (@cpo/term 2026-12-24, run 51633010904).
test("report-events: the Enter that ends the read arrives a Mac route's sleep after the key, and it still reads Supported", async () => {
  const { result, pressed } = await run("extensions.kitty-keyboard.report-events", { keyDelayMs: 550 })
  expect(pressed).toEqual(["a", "ctrl+i", "Return", "ctrl+i", "Return"])
  expect(result.observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
  expect(JSON.parse(result.response!).report).toBe("\x1b[105;5u\x1b[105;1:3u")
})
