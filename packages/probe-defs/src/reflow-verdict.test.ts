/**
 * #45557 (@cto 0eb89a90): the visible screen decides extensions.reflow for apps and libraries alike, and history is
 * its own note with exactly four words that never feeds the status.
 * @failure Growth and shrink disagreeing on the visible screen is graded Unsupported, so nobody re-runs it, or the
 *   history note moves the status, so "Supported" reads as covering scrollback.
 * @level l1
 * @consumer extensions.reflow: the app arm's visible-screen verdict and the library arm's history note.
 */
import { expect, test } from "vitest"
import { reflowHistoryVerdict, reflowHistoryWords, reflowScreenVerdict } from "./extensions.ts"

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
