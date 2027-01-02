// @failure Piece 124 library rows regress to adapter-invented passes, false annotations, or untested absences,
//   or the multiplexer SGR 59 probe stops drawing characters between SGR 58 and SGR 59 (#34529 Piece 124).
// @level l1
// @consumer ALL_PROBES library arms, library-app-rows.ts, MUX_OUTER_UNDERLINE_COLOUR_ROWS, content/annotations.json
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { ALL_PROBES, isDeclaredUntestable, MUX_OUTER_UNDERLINE_COLOUR_ROWS } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import type { LibKeyEvent, LibProbeSource, UnhandledSequence } from "./types.ts"

const probeOf = (id: string) => {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found) throw new Error(`Missing probe ${id}`)
  return found
}

const base = inertLibProbeSource()

describe("Piece 124 Part A: library rows that are Untestable or corrected annotations", () => {
  test("Item 1: OSC 1 and OSC 0 are Untestable on xterm and kitty even when an adapter fabricates getIconLabel; OSC 2 stays Supported", () => {
    for (const backendName of ["xterm", "kitty"] as const) {
      let title = ""
      let icon = ""
      const source: LibProbeSource = {
        ...inertLibProbeSource(),
        backendName,
        feed(text: string) {
          for (const [, code, value] of text.matchAll(/\x1b\]([012]);([^\x07]*)\x07/g)) {
            if (code === "0") {
              title = value!
              icon = value!
            } else if (code === "1") {
              icon = value!
            } else if (code === "2") {
              title = value!
            }
          }
        },
        getTitle: () => title,
        getIconLabel: () => icon,
      }
      const osc1 = probeOf("extensions.osc1-icon").lib!(source)
      expect(isDeclaredUntestable(osc1), `${backendName} osc1`).toBe(true)
      expect(osc1.observation, `${backendName} osc1`).toBeUndefined()

      const osc0 = probeOf("extensions.osc0-icon-title").lib!(source)
      expect(isDeclaredUntestable(osc0), `${backendName} osc0`).toBe(true)
      expect(osc0.observation, `${backendName} osc0`).toBeUndefined()
      expect(osc0.note, `${backendName} osc0`).toContain("title")
      expect(osc0.note, `${backendName} osc0`).toContain("icon")

      expect(probeOf("extensions.osc2-title").lib!(source).observation?.outcome, backendName).toBe("supported")
    }
  })

  test("Item 2: OSC 5522 on ghostty-native is Untestable even when mode 5522 answers Ps 0 (no clipboard_read effect)", () => {
    const source: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "ghostty-native",
      queryWithSentinelOutcome(sequence: string, pattern: RegExp) {
        const raw = sequence === "\x1b[?5522$p" ? "\x1b[?5522;0$y\x1b[?62;22c" : "\x1b[?62;22c"
        const match = pattern.exec(raw)
        return { raw, rawBase64: btoa(raw), match: match && [...match], reason: match ? "reply" : "sentinel" }
      },
    }
    const result = probeOf("extensions.osc5522-clipboard").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(true)
    expect(result.observation).toBeUndefined()
    expect(result.note).toContain("mode 5522")
    expect(result.note).toContain("clipboard reader")
  })

  test("Item 3: WezTerm Kitty graphics annotations no longer falsely claim 'Not implemented'", () => {
    const root = join(import.meta.dirname, "..", "..", "..")
    const annotations = JSON.parse(readFileSync(join(root, "content/annotations.json"), "utf8")) as Record<
      string,
      { readonly note?: string }
    >
    for (const id of [
      "wezterm:extensions.kitty-graphics",
      "wezterm:extensions.kitty-graphics.transmit",
      "wezterm:extensions.kitty-graphics.display",
      "wezterm:extensions.kitty-graphics.animation",
      "wezterm:extensions.kitty-graphics.unicode-placeholders",
    ]) {
      expect(annotations[id]?.note, id).toBe("Built in, but switched off as shipped (enable_kitty_graphics).")
    }
  })
})

describe("Piece 124 Part B: testable library rows", () => {
  test("Item 4: xterm.js grades OSC 52 write/read, CSI u, and modifyOtherKeys 2/3 Unsupported from its own unhandled log", () => {
    const makeXtermSource = (): LibProbeSource => {
      const unhandled: UnhandledSequence[] = []
      let title = ""
      let cursorStyle: string | null = "block"
      return {
        ...inertLibProbeSource(),
        backendName: "xterm",
        feed(text: string) {
          for (const match of text.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) {
            const code = match[1]!
            if (code === "2") title = match[2]!
            else if (code === "52" || code === "1234567") unhandled.push({ kind: "osc", code })
          }
          for (const match of text.matchAll(/\x1b\[([0-9;> ]*)([a-zA-Z~])/g)) {
            const body = match[1]!
            const final = match[2]!
            if (final === "q" && body === "4 ") cursorStyle = "underline"
            else if (final === "q" && body === "0 ") cursorStyle = "block"
            else if (body.startsWith(">") && (final === "u" || final === "f" || final === "m")) {
              unhandled.push({ kind: "csi", code: `${body}${final}` })
            } else if (body === "12345 " && final === "~") {
              unhandled.push({ kind: "csi", code: " 12345~" })
            }
          }
        },
        getTitle: () => title,
        getCursor: () => ({ x: 0, y: 0, visible: true, style: cursorStyle }),
        getUnhandledSequences: () => [...unhandled],
      }
    }

    for (const id of [
      "extensions.osc52-write",
      "extensions.osc52-read",
      "input.csi-u",
      "input.modify-other-keys",
      "input.modify-other-keys-3",
    ]) {
      const definition = probeOf(id)
      const source = makeXtermSource()
      const allowed =
        typeof definition.libAssertionType === "object" && definition.libAssertionType !== null
          ? definition.libAssertionType.when(source)
            ? definition.libAssertionType.then
            : definition.libAssertionType.otherwise
          : [definition.libAssertionType]
      expect(allowed, id).toContain("buffer_state")
      const result = definition.lib!(source)
      expect(result.observation, id).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
      if (id === "extensions.osc52-write" || id === "extensions.osc52-read") {
        expect(result.note, id).toContain("official clipboard add-on")
        expect(result.response, id).toContain("addons/addon-clipboard")
      }
    }
  })

  test("Item 5: ghostty-native OSC 10/11/12 grade Supported via set-then-ask when the library answers and resets itself", () => {
    for (const [id, code, resetCode] of [
      ["extensions.osc10-fg-color", "10", "110"],
      ["extensions.osc11-bg-color", "11", "111"],
      ["extensions.osc12-cursor-color", "12", "112"],
    ] as const) {
      let setColor = false
      const source: LibProbeSource = {
        ...inertLibProbeSource(),
        backendName: "ghostty-native",
        feedCapture(seq: string) {
          if (seq === `\x1b]${code};rgb:aa/bb/cc\x07`) {
            setColor = true
            return ""
          }
          if (seq === `\x1b]${resetCode}\x07`) {
            setColor = false
            return ""
          }
          if (seq === `\x1b]${code};?\x07`) {
            return setColor ? `\x1b]${code};rgb:aaaa/bbbb/cccc\x07` : ""
          }
          return ""
        },
      }
      const result = probeOf(id).lib!(source)
      expect(result.pass, id).toBe(true)
      expect(result.observation, id).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
      expect(result.observation?.note, id).toContain("color")
      expect(result.observation?.note, id).not.toContain("colour")
      expect(isDeclaredUntestable(result), id).toBe(false)
    }
  })

  test("Item 6: ghostty-native input.modify-other-keys-3 runs encodeKey and grades Unsupported when level 3 leaves 'i' unchanged", () => {
    let appCursor = false
    const encode = new TextEncoder()
    const source: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "ghostty-native",
      capabilities: { ...base.capabilities, extensions: new Set(["key-encoding"]) },
      feed(text: string) {
        if (text.includes("\x1b[?1h")) appCursor = true
        if (text.includes("\x1b[?1l")) appCursor = false
      },
      feedCapture(text: string) {
        return text === "\x1b[6n" ? "\x1b[1;1R" : ""
      },
      encodeKey(event: LibKeyEvent) {
        if (event.key === "ArrowUp") return encode.encode(appCursor ? "\x1bOA" : "\x1b[A")
        if (event.key === "a" && event.ctrl) return encode.encode("\x01")
        if (event.key === "i" && event.ctrl) return encode.encode("\t")
        return encode.encode(event.key)
      },
    }
    const result = probeOf("input.modify-other-keys-3").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(false)
    expect(result.observation).toMatchObject({ outcome: "unsupported", assertionType: "input_bytes" })
  })

  test("Item 7: alacritty grades OSC 7 and OSC 9 notifications Unsupported from vte's own unhandled osc_dispatch report", () => {
    for (const [id, expectedCode] of [
      ["extensions.osc7-cwd", "7"],
      ["extensions.notifications", "9"],
    ] as const) {
      const unhandled: UnhandledSequence[] = []
      let title = ""
      const source: LibProbeSource = {
        ...inertLibProbeSource(),
        backendName: "alacritty",
        feed(text: string) {
          for (const match of text.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) {
            const code = match[1]!
            if (code === "2") title = match[2]!
            else if (code === expectedCode || code === "1234567") unhandled.push({ kind: "osc", code })
          }
        },
        getTitle: () => title,
        getUnhandledSequences: () => [...unhandled],
      }
      const result = probeOf(id).lib!(source)
      expect(result.observation, id).toMatchObject({ outcome: "unsupported", assertionType: "buffer_state" })
      expect(isDeclaredUntestable(result), id).toBe(false)
    }
  })
})

describe("Piece 124 Part C & Piece 131 (a): multiplexer SGR 58/59 probes draw characters so cell-based muxes cannot coalesce them", () => {
  test("Item 8 & Piece 131 (a): MUX_OUTER_UNDERLINE_COLOUR_ROWS paints after SGR 58 and before/after SGR 59", () => {
    const resetWrite = MUX_OUTER_UNDERLINE_COLOUR_ROWS["sgr.underline-color-reset"]!.write
    expect(resetWrite).toMatch(/\x1b\[58:2::255:0:128m[^\x1b]+\x1b\[59m[^\x1b]+/)
    for (const id of ["sgr.underline-color-indexed", "sgr.underline-color-rgb", "sgr.underline.color"] as const) {
      const write = MUX_OUTER_UNDERLINE_COLOUR_ROWS[id]!.write
      expect(write, id).toMatch(/\x1b\[58:[0-9:]+m[^\x1b]+/)
    }
  })
})
