/**
 * #45557 (@cto 0eb89a90): the visible screen decides extensions.reflow for apps and libraries alike, and history is
 * its own note with exactly four words that never feeds the status.
 * @failure Growth and shrink disagreeing on the visible screen is graded Unsupported, so nobody re-runs it, or the
 *   history note moves the status, so "Supported" reads as covering scrollback.
 * @level l1
 * @consumer extensions.reflow: the app arm's visible-screen verdict and the library arm's history note.
 */
import { expect, test, vi } from "vitest"
import { extensionsProbes, reflowHistoryVerdict, reflowHistoryWords, reflowScreenVerdict } from "./extensions.ts"
import type { TermProbeSource } from "./types.ts"

test("a visible-screen narrow/widen disagreement is invalid, never Unsupported", () => {
  expect(reflowScreenVerdict(true, true)).toBe("supported")
  expect(reflowScreenVerdict(false, false)).toBe("unsupported")
  expect(reflowScreenVerdict(true, false)).toBe("invalid")
  expect(reflowScreenVerdict(false, true)).toBe("invalid")
})

test("history is exactly four words, and an unresolved measurement is not a negative", () => {
  expect(reflowHistoryVerdict([{ outcome: "reflow" }, { outcome: "reflow" }])).toBe("re-wrapped")
  expect(reflowHistoryVerdict([{ outcome: "preserved-wraps" }, { outcome: "truncated" }])).toBe("not-re-wrapped")
  expect(reflowHistoryVerdict([{ outcome: "no-host-history" }, { outcome: "no-host-history" }])).toBe(
    "left-to-the-host",
  )
  expect(reflowHistoryVerdict([{ outcome: "not-retained" }, { outcome: "invalid" }])).toBe("not-measured")
  expect(reflowHistoryVerdict([])).toBe("not-measured")
  // Grow and shrink disagreeing about the history leaves it unmeasured, never a half-word.
  expect(reflowHistoryVerdict([{ outcome: "reflow" }, { outcome: "truncated" }])).toBe("not-measured")
  expect(reflowHistoryVerdict([{ outcome: "reflow" }, { outcome: "no-host-history" }])).toBe("not-measured")
})

test("history says who owns it: libvterm hands rows to the host, vterm keeps its own", () => {
  // #45557 (@cpo/term cf8bec6a): libvterm's adapter retains only for readback ("libvterm supplies history callbacks"),
  // so the few rows the probe reads are the host's and the library re-wraps nothing, whatever those rows measured.
  expect(reflowHistoryVerdict([{ outcome: "preserved-wraps" }, { outcome: "truncated" }], "libvterm")).toBe(
    "left-to-the-host",
  )
  expect(reflowHistoryVerdict([], "libvterm")).toBe("left-to-the-host")
  // vterm.js keeps its own scrollback (getScrollbackLength), so preserved rows there are the library's.
  expect(reflowHistoryVerdict([{ outcome: "preserved-wraps" }, { outcome: "truncated" }], "vterm")).toBe(
    "not-re-wrapped",
  )
  // The data keeps the four values; the note people read spells them out.
  expect(reflowHistoryWords("left-to-the-host")).toBe("left to the host")
  expect(reflowHistoryWords("not-re-wrapped")).toBe("not re-wrapped")
  expect(reflowHistoryWords("not-measured")).toBe("not measured")
  expect(reflowHistoryWords("re-wrapped")).toBe("re-wrapped")
})

const STAYS_BROKEN = "wrapped when narrowed and stayed broken when widened in both trials"
const CUT_OFF = "rejoined when widened but was cut off when narrowed in both trials"
test.each([
  ["wezterm", 80, "joins", "supported", "rejoined when widened in both trials"],
  ["wezterm", 80, "stays broken", "unsupported", STAYS_BROKEN],
  ["wezterm", 80, "different second round", "probe-todo", "disagreed"],
  ["wezterm", 80, "ambiguous", "probe-todo", ""],
  ["wezterm", 80, "moving", "probe-todo", ""],
  ["wezterm", 80, "restore fails", "probe-invalid", ""],
  ["wezterm", 80, "multiplexer", "probe-invalid", ""],
  ["conhost", 120, "joins", "supported", "rejoined when widened in both trials"],
  ["conhost", 120, "stays broken", "unsupported", STAYS_BROKEN],
  ["conhost", 120, "different second round", "probe-todo", "disagreed"],
  ["conhost", 120, "cut off", "unsupported", CUT_OFF],
  ["conhost", 120, "cut off once", "probe-todo", "did not stay cut off again when narrowed"],
  ["conhost", 120, "cut off, joins once", "probe-todo", "did not rejoin again when widened"],
  ["conhost", 120, "cut off, bad narrow seed", "probe-todo", "narrow line did not match"],
])(
  "a single narrow/wide split needs the same line twice (%s at %i, %s)",
  async (backend, wideCols, mode, status, says) => {
    const cutOff = mode.startsWith("cut off")
    const narrowCols = Math.floor((wideCols * 2) / 3)
    let cols = wideCols
    let cursor = 1
    let restore = false
    let live = false
    let seeds = 0
    let clock = 0
    const source = {
      backendName: backend,
      insideMultiplexer: mode === "multiplexer",
      cols,
      rows: 24,
      captureGeometry: { geometry: { cellWidth: 10, cellHeight: 20, textWidth: wideCols * 10, textHeight: 480 } },
      now: () => (clock += 100),
      input: {
        resizeWindow: async (width: number) => {
          cols = restore && mode === "restore fails" ? 52 : width / 10
          return { width: wideCols * 10, height: 480 }
        },
      },
      queryWithSentinelOutcome: async () => ({ match: ["", "24", String(cols)] }),
      queryCursorPosition: async () => ({ row: cursor, col: 1 }),
      write(text: string) {
        restore = text.includes("\x1b[?25h")
        if (!restore) expect(live).toBe(false)
        cursor = cols === wideCols ? 4 : 5
        if (text.includes("\x1b[6;1H")) {
          expect(text).toContain("G1-alpha".padEnd(narrowCols, "x") + "G2-Z\r\nHARD-a")
          cursor = 6
          if (cols === wideCols) seeds++
          else expect(mode, "only a line that was cut off is printed again while narrow").toMatch(/^cut off/)
          live = !cutOff || cols !== wideCols
        }
      },
      capture: async ({ label }: { label: string }) => {
        const grow = cols === wideCols
        let layout = grow === cutOff ? "reflowed" : grow ? "preserved" : "clipped"
        if (mode === "cut off once" && label.startsWith("same line 2 shrink")) layout = "reflowed"
        if (mode === "cut off, joins once" && label.startsWith("same line 2 grow")) layout = "preserved"
        if (label.includes(" ref ")) layout = label.split(" ref ")[1]!
        if (label.includes("wide seed")) layout = "reflowed"
        if (label.includes("narrow seed")) layout = mode === "cut off, bad narrow seed" ? "clipped" : "reflowed"
        if (
          label.includes("same line") &&
          grow &&
          (mode === "joins" || mode === "ambiguous" || (mode === "different second round" && seeds === 2))
        )
          layout = "reflowed"
        if (label === "same line 2 grow after") {
          if (mode === "moving") layout = "reflowed"
        }
        if (mode === "ambiguous" && label === "main-grow ref clipped") layout = "reflowed"
        if (label.includes("same line") && label.endsWith("grow after")) live = false
        return { label, ref: label, regionDigest: cols + layout }
      },
    } as unknown as TermProbeSource
    vi.useFakeTimers()
    try {
      const pending = extensionsProbes.find((probe) => probe.id === "extensions.reflow")!.term!(source)
      await vi.runAllTimersAsync()
      const result = await pending
      expect(result.tests?.[0]?.status).toBe(status)
      expect(result.tests?.[0]?.reason).toContain(says)
      expect(restore).toBe(true)
      if (mode === "multiplexer") expect(seeds).toBe(0)
      if (result.observation) {
        expect(seeds).toBe(2)
        const evidence = JSON.parse(result.assertions![0]!.observed)
        expect(evidence.sameLineRounds).toHaveLength(2)
        expect(evidence.afterRestore.matched).toBe(true)
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

test("iTerm2 fills the row a rejoined line frees from its history, which CSI 3 J leaves alone", async () => {
  // Mac run 52829199341: above the rejoined line stood "WiMgWiMg", the text of the row measured before.
  const history = ["WiMgWiMg"]
  let cols = 80
  let clock = 0
  let cursor = 1
  const source = {
    backendName: "iterm2",
    cols,
    rows: 25,
    captureGeometry: { geometry: { cellWidth: 7, cellHeight: 17, textWidth: 560, textHeight: 425 } },
    now: () => (clock += 100),
    input: {
      resizeWindow: async (width: number) => {
        cols = width / 7
        return { width: 560, height: 425 }
      },
    },
    queryWithSentinelOutcome: async () => ({ match: ["", "25", String(cols)] }),
    queryCursorPosition: async () => ({ row: cursor, col: 1 }),
    write(text: string) {
      if (text.endsWith("\r\n".repeat(25))) history.push("")
      cursor = cols === 80 ? 4 : 5
    },
    capture: async ({ label }: { label: string }) => {
      const pulled = history.at(-1) === "" ? "reflowed one row lower" : "an older line above"
      const layout = label.split(" ref ")[1] ?? (cols === 80 ? pulled : "reflowed-history")
      return { label, ref: label, regionDigest: cols + layout }
    },
  } as unknown as TermProbeSource
  vi.useFakeTimers()
  try {
    const pending = extensionsProbes.find((probe) => probe.id === "extensions.reflow")!.term!(source)
    await vi.runAllTimersAsync()
    const result = await pending
    expect(result.tests?.[0]).toMatchObject({ status: "supported", reason: expect.stringContaining("one row lower") })
  } finally {
    vi.useRealTimers()
  }
})
