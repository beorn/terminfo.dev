/**
 * @failure A library that stores the mouse encoding but encodes no click itself gets no result, or gets one although
 * its stored encoding never changed (#48916).
 * @level l1
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { LibProbeSource } from "./types.ts"

/** The vt100 crate as shipped: one stored encoding, no answer to a mode question, no click encoder. */
function library(applies: (mode: number) => boolean) {
  let stored = 0
  let tracking = false
  return {
    backendName: "vt100-rust",
    capabilities: { extensions: new Set() },
    feed(text: string) {
      for (const [, digits, to] of text.matchAll(/\x1b\[\?(\d+)([hl])/g)) {
        const mode = Number(digits)
        if (mode === 1000) tracking = to === "h"
        if (applies(mode)) stored = to === "h" ? mode : stored === mode ? 0 : stored
      }
    },
    feedCapture: () => "",
    getMode: (key: string) =>
      key === "sgrMouse"
        ? stored === 1006
        : key === "utf8Mouse"
          ? stored === 1005
          : key === "mouseTracking"
            ? tracking
            : key === "applicationCursor"
              ? false
              : null,
  } as unknown as LibProbeSource
}

const outcome = (id: string, source: LibProbeSource) =>
  ALL_PROBES.find((probe) => probe.id === id)!.lib!(source).observation?.outcome

test.each([
  ["modes.mouse-sgr", 1006],
  ["modes.utf8-mouse-1005", 1005],
])("%s is read from the encoding the library stores", (id, mode) => {
  expect(
    outcome(
      id,
      library((asked) => asked === mode),
    ),
  ).toBe("supported")
  expect(
    outcome(
      id,
      library(() => false),
    ),
  ).toBe("inconclusive")
  // A library that takes any mode for this one: the made-up mode 9999 shows it.
  const anyMode = library((asked) => asked === mode)
  const feed = anyMode.feed.bind(anyMode)
  anyMode.feed = (text) => feed(String(text).replace("9999", String(mode)))
  expect(outcome(id, anyMode)).toBe("inconclusive")
})
