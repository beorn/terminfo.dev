// @failure Piece 126 library probe rules regress: mode 4 passes on a library, xterm.js application keypad passes,
//   real keypad key encoders are ignored, Kitty OSC 99 or vterm private echo values pass, or XTGETXRES falls back
//   to termName on libraries (#34529 Piece 126).
// @level l1
// @consumer ALL_PROBES library arms, modes.ts, device.ts, library-app-rows.ts
import { describe, expect, test } from "vitest"
import { ALL_PROBES, isDeclaredUntestable } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import type { LibKeyEvent, LibProbeSource } from "./types.ts"

const probeOf = (id: string) => {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found) throw new Error(`Missing probe ${id}`)
  return found
}

function decrpmLibrary(backendName: string, knows: readonly number[]): LibProbeSource {
  const on = new Set<number>()
  return {
    ...inertLibProbeSource(),
    backendName,
    feed(text: string) {
      for (const [, mode, action] of text.matchAll(/\x1b\[\?(\d+)([hl])/g)) {
        if (action === "h") on.add(Number(mode))
        else on.delete(Number(mode))
      }
    },
    feedCapture(text: string) {
      const mode = Number(/^\x1b\[\?(\d+)\$p$/.exec(text)?.[1])
      if (!mode) return ""
      const ps = knows.includes(mode) ? (on.has(mode) ? 1 : 2) : 0
      return `\x1b[?${mode};${ps}$y`
    },
    getMode(name: string) {
      if (name === "smoothScroll") return knows.includes(4) ? on.has(4) : null
      if (name === "insertMode") return false
      return null
    },
  }
}

describe("Piece 126 Part A: library results follow the rules", () => {
  test("Item 1: modes.decsclm is Untestable in EVERY library that claims mode 4, while unknown stays Unsupported", () => {
    const decsclm = probeOf("modes.decsclm")
    for (const backend of ["ghostty-native", "vterm", "ghostty", "any-future-lib"] as const) {
      const result = decsclm.lib!(decrpmLibrary(backend, [4, 1006]))
      expect(isDeclaredUntestable(result), backend).toBe(true)
      expect(result.observation, backend).toBeUndefined()
      expect(result.note, backend).toContain("drawn by the app")
    }
    for (const backend of ["alacritty", "kitty", "libvterm", "wezterm", "xterm"] as const) {
      const result = decsclm.lib!(decrpmLibrary(backend, [1000, 1006]))
      expect(isDeclaredUntestable(result), backend).toBe(false)
      expect(result.observation, backend).toMatchObject({
        outcome: "unsupported",
        assertionType: "query_reply",
      })
    }
  })

  test("Item 2a: modes.application-keypad is Untestable on xterm even when getMode toggles", () => {
    let keypad = false
    const source: LibProbeSource = {
      ...inertLibProbeSource(),
      backendName: "xterm",
      feed(text: string) {
        if (text === "\x1b=") keypad = true
        else if (text === "\x1b>") keypad = false
      },
      getMode: (name: string) => (name === "applicationKeypad" ? keypad : null),
    }
    const result = probeOf("modes.application-keypad").lib!(source)
    expect(isDeclaredUntestable(result)).toBe(true)
    expect(result.observation).toBeUndefined()
    expect(result.note).toContain("never uses application keypad mode")
  })

  test("Item 2b: modes.application-keypad uses real keypad encodeKey when available and grades Unsupported if ignored", () => {
    const keypadProbe = probeOf("modes.application-keypad")
    const encoder = new TextEncoder()

    const makeEncoded = (honorsDeckpam: boolean): LibProbeSource => {
      let keypad = false
      return {
        ...inertLibProbeSource(),
        backendName: "ghostty-native",
        feed(text: string) {
          if (text === "\x1b=") keypad = true
          else if (text === "\x1b>") keypad = false
        },
        getMode: (name: string) => (name === "applicationKeypad" ? keypad : null),
        encodeKey(event: LibKeyEvent) {
          if (event.key !== "NumpadAdd") return encoder.encode(event.key)
          return encoder.encode(honorsDeckpam && keypad ? "\x1bOk" : "+")
        },
      }
    }

    const yes = keypadProbe.lib!(makeEncoded(true))
    expect(yes.observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
    expect(yes.assertions?.[0]?.expected).toContain("NumpadAdd")

    // Even when getMode("applicationKeypad") toggles, a real keypad encoder leaving NumpadAdd as '+' grades Unsupported.
    const no = keypadProbe.lib!(makeEncoded(false))
    expect(no.observation).toMatchObject({ outcome: "unsupported", assertionType: "input_bytes" })

    // A Ghostty-like library with mode 1035 (ignore_keypad_with_numlock) on by default passes once mode 1035 is cleared.
    let ghosttyKeypad = false
    let mode1035 = true
    const ghosttyWith1035 = keypadProbe.lib!({
      ...inertLibProbeSource(),
      backendName: "ghostty-native",
      feed(text: string) {
        if (text.includes("\x1b[?1035l")) mode1035 = false
        if (text.includes("\x1b[?1035h")) mode1035 = true
        if (text.includes("\x1b=")) ghosttyKeypad = true
        if (text.includes("\x1b>")) ghosttyKeypad = false
      },
      feedCapture(text: string) {
        return text === "\x1b[?1035$p" ? `\x1b[?1035;${mode1035 ? 1 : 2}$y` : ""
      },
      getMode: (name: string) => (name === "applicationKeypad" ? ghosttyKeypad : null),
      encodeKey(event: LibKeyEvent) {
        if (event.key !== "NumpadAdd") return encoder.encode(event.key)
        return encoder.encode(ghosttyKeypad && !mode1035 ? "\x1bOk" : "+")
      },
    })
    expect(ghosttyWith1035.observation).toMatchObject({ outcome: "supported", assertionType: "input_bytes" })
    expect(mode1035).toBe(true)

    // A library without encodeKey keeps its buffer_state Supported result (paired with "the app sends the keys").
    let plainKeypad = false
    const stateOnly = keypadProbe.lib!({
      ...inertLibProbeSource(),
      backendName: "alacritty",
      feed(text: string) {
        if (text === "\x1b=") plainKeypad = true
        else if (text === "\x1b>") plainKeypad = false
      },
      getMode: (name: string) => (name === "applicationKeypad" ? plainKeypad : null),
    })
    expect(stateOnly.observation).toMatchObject({ outcome: "supported", assertionType: "buffer_state" })

    // An adapter whose encodeKey doesn't map NumpadAdd yet (returns literal "NumpadAdd") falls back cleanly.
    let unmappedKeypad = false
    const unmapped = keypadProbe.lib!({
      ...inertLibProbeSource(),
      backendName: "libvterm",
      feed(text: string) {
        if (text === "\x1b=") unmappedKeypad = true
        else if (text === "\x1b>") unmappedKeypad = false
      },
      getMode: (name: string) => (name === "applicationKeypad" ? unmappedKeypad : null),
      encodeKey: (event: LibKeyEvent) => encoder.encode(event.key),
    })
    expect(unmapped.observation).toMatchObject({ outcome: "supported", assertionType: "buffer_state" })
  })

  test("Item 3: extensions.osc99-kitty-notify is Untestable on kitty even when the adapter answers p=?", () => {
    const osc99 = probeOf("extensions.osc99-kitty-notify")
    const makeSource = (backendName: string): LibProbeSource => ({
      ...inertLibProbeSource(),
      backendName,
      queryWithSentinelOutcome(sequence: string, pattern: RegExp) {
        const id = /i=([^:;]+)/.exec(sequence)?.[1] ?? "id"
        const raw = `\x1b]99;i=${id}:p=?;p=title,body\x1b\\\x1b[?62;4c`
        const match = pattern.exec(raw)
        return { raw, rawBase64: btoa(raw), match: match && [...match], reason: match ? "reply" : "sentinel" }
      },
    })
    const kitty = osc99.lib!(makeSource("kitty"))
    expect(isDeclaredUntestable(kitty)).toBe(true)
    expect(kitty.observation).toBeUndefined()
    expect(kitty.note).toContain("answers the capability question in its place")

    // vterm exposes getNotifications() and stays Supported.
    const vterm = osc99.lib!(makeSource("vterm"))
    expect(isDeclaredUntestable(vterm)).toBe(false)
    expect(vterm.observation?.outcome).toBe("supported")
  })

  test("Item 5: OSC 701, 7770, and 7777 are Untestable on vterm even when it echoes its internal defaults", () => {
    const replies: Readonly<Record<string, string>> = {
      "extensions.osc701-locale": "\x1b]701;en_US.UTF-8\x1b\\\x1b[?62;4c",
      "extensions.osc7770-font-size": "\x1b]7770;12\x1b\\\x1b[?62;4c",
      "extensions.osc7777-font-window-size": "\x1b]7777;12\x1b\\\x1b[?62;4c",
    }
    for (const [id, raw] of Object.entries(replies)) {
      const result = probeOf(id).lib!({
        ...inertLibProbeSource(),
        backendName: "vterm",
        queryWithSentinelOutcome(_sequence: string, pattern: RegExp) {
          const match = pattern.exec(raw)
          return { raw, rawBase64: btoa(raw), match: match && [...match], reason: match ? "reply" : "sentinel" }
        },
      })
      expect(isDeclaredUntestable(result), id).toBe(true)
      expect(result.observation, id).toBeUndefined()
      expect(result.note, id).toContain("fixed internal value that no app can read")
    }
  })
})
