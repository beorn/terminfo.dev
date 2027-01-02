// @failure A page credits a library with what our adapter or the app that uses it does (#48916).
// @level l1
import { describe, expect, test } from "vitest"
import { fencedSilenceResult, notTestedResult, parserStateResult } from "./helpers.ts"
import { ALL_PROBES, isDeclaredUntestable } from "./index.ts"
import { inertLibProbeSource } from "./testing/group-harness.ts"
import { LIBRARY_APP_ROWS, withLibraryAppRows } from "./library-app-rows.ts"
import type { LibProbeSource, ProbeCallbackResult, ProbeDefinition } from "./types.ts"

const yes = parserStateResult(true, "applied", { value: 1 })
const no = parserStateResult(false, "applied", { value: 0 })
const open = notTestedResult("nobody could tell", {})

function graded(
  backendName: string,
  id: string,
  result: ProbeCallbackResult,
  extensions: readonly string[] = [],
): ProbeCallbackResult {
  const definition = withLibraryAppRows({ id, lib: () => result } as unknown as ProbeDefinition)
  return definition.lib!({
    backendName,
    capabilities: { extensions: new Set(extensions) },
  } as unknown as LibProbeSource)
}

describe("rows a library leaves to its app", () => {
  test("names only library tests that exist", () => {
    const ids = new Set(ALL_PROBES.filter((probe) => probe.lib).map((probe) => probe.id))
    const named = Object.values(LIBRARY_APP_ROWS).flatMap((rows) => rows.flatMap((row) => row.ids))
    expect(named.length).toBeGreaterThan(20)
    expect(named.filter((id) => !ids.has(id))).toEqual([])
  })

  test("silence from xterm.js about a color is no answer of its own; a real answer stands", () => {
    expect(isDeclaredUntestable(graded("xterm", "extensions.osc11-bg-color", no))).toBe(true)
    expect(graded("xterm", "extensions.osc11-bg-color", yes)).toBe(yes)
  })

  test("an adapter that answers in its library's place never decides the row", () => {
    expect(isDeclaredUntestable(graded("kitty", "device.xtwinops-22", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc1-icon", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc1-icon", no))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc0-icon-title", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc0-icon-title", no))).toBe(true)
    expect(isDeclaredUntestable(graded("xterm", "extensions.osc1-icon", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("xterm", "extensions.osc1-icon", no))).toBe(true)
    expect(isDeclaredUntestable(graded("xterm", "extensions.osc0-icon-title", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("xterm", "extensions.osc0-icon-title", no))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc52-clipboard", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc52-read", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc52-clipboard", no))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc52-read", no))).toBe(true)
    expect(isDeclaredUntestable(graded("ghostty-native", "extensions.osc5522-clipboard", no))).toBe(true)
    expect(isDeclaredUntestable(graded("ghostty-native", "extensions.osc5522-clipboard", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("xterm", "modes.application-keypad", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("xterm", "modes.application-keypad", no))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc99-kitty-notify", yes))).toBe(true)
    expect(isDeclaredUntestable(graded("kitty", "extensions.osc99-kitty-notify", no))).toBe(true)
    for (const id of [
      "extensions.osc701-locale",
      "extensions.osc7770-font-size",
      "extensions.osc7777-font-window-size",
    ] as const) {
      expect(isDeclaredUntestable(graded("vterm", id, yes)), id).toBe(true)
      expect(isDeclaredUntestable(graded("vterm", id, no)), id).toBe(true)
    }
  })

  test("vt100 and vt220 colour-stack rows read Untestable (no setup) when open, while decided results stand", () => {
    for (const backend of ["vt100", "vt220"] as const) {
      for (const id of ["modes.xtpushcolors", "modes.xtpopcolors"] as const) {
        const result = graded(backend, id, open)
        expect(isDeclaredUntestable(result), `${backend} ${id}`).toBe(true)
        expect(result.note).toContain("OSC 4 colour setup does not work")
        expect(graded(backend, id, yes)).toBe(yes)
        expect(graded(backend, id, no)).toBe(no)
      }
    }
  })

  test("only a question that got no reply at all is the app's; every other result stands", () => {
    const silent = fencedSilenceResult("\x1b[1;1R\x1b[1;1R", "no reply", "a reply", "no reply")
    // A reply our reader can't use, as the shared reader records it (an answer, but not the one the row asks for).
    const wrong = parserStateResult(false, "a reply", { value: 0 })
    const rows = [
      ["ghostty-native", "device.secondary-da"],
      ["ghostty-native", "device.tertiary-da"],
      ["ghostty-native", "device.dsr-996-color-scheme"],
      ["ghostty-native", "extensions.osc7501-query"],
      ["xterm", "extensions.osc52-read"],
    ] as const
    for (const [backend, id] of rows) {
      expect(isDeclaredUntestable(graded(backend, id, silent)), id).toBe(true)
      for (const result of [yes, wrong, open]) expect(graded(backend, id, result), id).toBe(result)
    }
    // Alacritty ships with reading off; WezTerm answers DA2 itself. Ghostty's OSC 5522 is gated by the app's
    // clipboard_read effect (stream_terminal.zig:2028-2034) and is tested under stands: "neither" above.
    expect(graded("alacritty", "extensions.osc52-read", silent)).toBe(silent)
    expect(graded("wezterm", "device.secondary-da", silent)).toBe(silent)
  })

  // Answers of the real libraries, asked on Dec 27 (library-rule-1227/modes-try.txt).
  describe("what a library says about a mode, beside a made-up one (@cto 38ce2aac)", () => {
    /** `knows`: modes it answers 2, 1, 2 for; every other mode gets 0. `effect`: a readable change on set. */
    const library = (knows: readonly number[], extra: Partial<LibProbeSource> = {}, effect?: string) => {
      const on = new Set<number>()
      return {
        ...inertLibProbeSource(),
        capabilities: { extensions: new Set<string>() },
        backendName: "alacritty",
        feed: (text: string) => {
          for (const [, mode, set] of text.matchAll(/\x1b\[\?(\d+)([hl])/g))
            if (set === "h") on.add(Number(mode))
            else on.delete(Number(mode))
        },
        feedCapture: (text: string) => {
          const mode = Number(/^\x1b\[\?(\d+)\$p$/.exec(text)?.[1])
          return mode ? `\x1b[?${mode};${knows.includes(mode) ? (on.has(mode) ? 1 : 2) : 0}$y` : ""
        },
        getMode: (name: string) => (name === effect ? on.has(5) : null),
        ...extra,
      } as unknown as LibProbeSource
    }
    const run = (id: string, ctx: LibProbeSource) => ALL_PROBES.find((probe) => probe.id === id)!.lib!(ctx).observation

    test("a mouse mode the library keeps is its own yes; one it calls unknown is a no", () => {
      const ctx = () => library([1000, 1002, 1006])
      expect(run("input.button-event-mouse", ctx())?.outcome).toBe("supported")
      expect(run("input.x10-mouse", ctx())?.outcome).toBe("unsupported")
    })

    test("an unknown mode whose click still comes out right stays a yes (Kitty's mode 1015)", () => {
      const kitty = (writes: boolean) => {
        const plain = library([1000, 1006])
        const on = new Set<string>()
        return {
          ...plain,
          capabilities: { extensions: new Set(["mouse-encoding"]) },
          backendName: "kitty",
          feed: (text: string) => {
            plain.feed(text)
            for (const [, modes, set] of text.matchAll(/\x1b\[\?([\d;]+)([hl])/g))
              for (const mode of modes!.split(";")) set === "h" ? on.add(mode) : on.delete(mode)
          },
          getMode: (name: string) => (name === "mouseTracking" ? on.has("1000") : null),
          encodeMouse: ({ action }: { action: string }) => {
            const report = on.has("1006") ? "\x1b[<0;5;3M" : on.has("1015") && writes ? "\x1b[32;5;3M" : null
            return on.has("1000") && action === "press" && report ? new TextEncoder().encode(report) : null
          },
        } as unknown as LibProbeSource
      }
      expect(run("input.urxvt-mouse", kitty(true))?.outcome).toBe("supported")
      expect(run("input.urxvt-mouse", kitty(false))).toMatchObject({
        outcome: "unsupported",
        note: expect.stringContaining("calls mouse mode 1015 unknown"),
      })
    })

    test("without a known mode that works, or with a made-up mode that works, nothing is decided", () => {
      expect(run("input.x10-mouse", library([]))?.outcome).not.toBe("unsupported")
      expect(run("input.button-event-mouse", library([1002, 1006, 9999]))?.outcome).not.toBe("supported")
    })

    test("the vt100 crate answers no question: its mouse mode counts only while its report names the made-up one", () => {
      const crate = (names: boolean) => {
        const report: { kind: "csi"; code: string }[] = []
        let tracking = false
        return library([], {
          backendName: "vt100-rust",
          feedCapture: () => "",
          getUnhandledSequences: () => [...report],
          getMode: (name: string) => (name === "mouseTracking" ? tracking : null),
          feed: (text: string) => {
            if (text === "\x1b[?1002h") tracking = true
            else if (text === "\x1b[?1002l") tracking = false
            else if (names && text === "\x1b[?9999h") report.push({ kind: "csi", code: "?9999h" })
          },
        } as Partial<LibProbeSource>)
      }
      expect(run("input.button-event-mouse", crate(true))?.outcome).toBe("supported")
      expect(run("input.button-event-mouse", crate(false))?.outcome).not.toBe("supported")
    })

    test("a picture mode called unknown is red, unless the screen changed all the same (WezTerm)", () => {
      for (const id of ["modes.reverse-video", "modes.decsclm", "modes.color-scheme-reporting"])
        expect(run(id, library([1000, 1006])), id).toMatchObject({
          outcome: "unsupported",
          assertionType: "query_reply",
        })
      expect(run("modes.reverse-video", library([1000, 1006], {}, "reverseVideo"))?.outcome).not.toBe("unsupported")
    })

    test("mode 2031 called unknown stays open where the library answers the color question (@cto 301a89be)", () => {
      const ctx = library([1000, 1006])
      const plain = ctx.feedCapture.bind(ctx)
      const answers = { ...ctx, feedCapture: (text: string) => (text === "\x1b[?996n" ? "\x1b[?997;1n" : plain(text)) }
      expect(run("modes.color-scheme-reporting", answers as LibProbeSource)?.outcome).not.toBe("unsupported")
    })
  })

  test("other libraries and other rows keep their result", () => {
    expect(graded("wezterm", "extensions.osc11-bg-color", no)).toBe(no)
    expect(graded("xterm", "extensions.osc133-a", no)).toBe(no)
  })
})
