/**
 * @failure text.tbc read Unsupported for a library whose Tab does not move once every stop is cleared: column 1 was
 *   counted as an old stop, though it only says that no stop was found (#34529).
 * @failure text.cht or text.cbt read Unsupported for a terminal that only lacks "set a tab stop" (#34529).
 * @failure text.tab read Supported for vt100 (Rust) 0.16.2, a library with fixed eight-column tabs. The library arm
 *   set its one stop at column 9, which is also the first default stop, so a library that ignores both "clear all
 *   stops" and "set a stop" passed (run abda7cb6-7eee-42be-a514-8af93e16c349, where text.hts and text.tbc are
 *   Unsupported; #44175).
 * @level l1
 * @consumer text.tab and text.tbc, library arm; text.cht and text.cbt, both arms
 * @testonly none
 */
import { expect, test } from "vitest"
import { libProbeSource } from "./testing/group-harness.ts"
import { createSemanticSurface } from "./testing/semantic-surface.ts"
import { textProbes } from "./text.ts"
import type { TermProbeSource } from "./types.ts"

const probe = textProbes.find((definition) => definition.id === "text.tab")!

/** The library arm on the shared pretend terminal, with the named tab commands switched off. */
function library(ignored: readonly string[]) {
  const surface = createSemanticSurface({ mutations: ignored })
  const result = probe.lib!(libProbeSource(surface))
  return { result, surface, read: JSON.parse(result.response!) as { cell: { char: string } } }
}

test("a library that honours the stop we set reads Supported, with X at column 6", () => {
  const { result, read } = library([])
  expect(result.observation?.outcome).toBe("supported")
  expect(read.cell.char).toBe("X")
  expect(result.assertions?.[0]).toMatchObject({
    kind: "positive",
    expected: "HT moves X to the owned stop at column 6",
  })
})

test("a library with fixed eight-column tabs reads Unsupported: the tab passes our stop and X lands at column 9", () => {
  const { result, surface, read } = library(["tbc-noop", "hts-noop"])
  expect(surface.getCell(0, 8).char).toBe("X")
  expect(read.cell.char).not.toBe("X")
  expect(result.observation?.outcome).toBe("unsupported")
})

test("a library that clears stops but sets none reads Unsupported: the tab runs on to the right edge", () => {
  const { result, surface } = library(["hts-noop"])
  expect(surface.getCell(0, surface.cols - 1).char).toBe("X")
  expect(result.observation?.outcome).toBe("unsupported")
})

/** "Clear all stops" and one Tab on the shared pretend terminal, with that one write changed on its way in. */
function clearAllStops(ignored: readonly string[], change = (write: string) => write) {
  const surface = createSemanticSurface({ mutations: ignored })
  const source = libProbeSource(surface)
  const clear = textProbes.find((definition) => definition.id === "text.tbc")!.lib!
  return clear({
    ...source,
    feed: (write) => source.feed(write.startsWith("\x1b[3g\x1b[1;1H\t") ? change(write) : write),
  })
}

test.each([
  ["runs to the right margin", [], undefined, "supported"],
  ["stops at column 9, where a stop was", ["tbc-noop"], undefined, "unsupported"],
  ["does not move", [], (write: string) => write.replace("\t", ""), "inconclusive"],
] as const)("after all stops are cleared, a Tab that %s", (_name, ignored, change, outcome) => {
  const result = clearAllStops(ignored, change)
  expect(result.observation?.outcome, result.response).toBe(outcome)
  if (outcome === "inconclusive") expect(result.observation?.note).toContain("column 1: neither an old stop")
})

/** A test on the shared pretend terminal as a library or as an app, with the named commands switched off. */
async function moveByTabs(id: string, arm: "library" | "app", ignored: readonly string[]) {
  const source = libProbeSource(createSemanticSurface({ mutations: ignored }))
  const { lib, term } = textProbes.find((definition) => definition.id === id)!
  if (arm === "library") return lib!(source)
  const queryCursorPosition = async () => {
    const { x, y } = source.getCursor()
    return { row: y + 1, col: x + 1 }
  }
  const write = (sequence: string) => source.feed(sequence)
  return term!({ cols: 80, rows: 24, write, queryCursorPosition } as unknown as TermProbeSource)
}

test.each(["library", "app"] as const)("CHT and CBT say No only where the stops are there: %s", async (arm) => {
  for (const [id, ignored] of [
    ["text.cht", "cht-noop"],
    ["text.cbt", "cbt-noop"],
  ] as const) {
    expect((await moveByTabs(id, arm, [])).observation?.outcome, id).toBe("supported")
    expect((await moveByTabs(id, arm, [ignored])).observation?.outcome, id).toBe("unsupported")
    for (const faults of [["hts-noop"], ["hts-noop", ignored]]) {
      const withoutStops = await moveByTabs(id, arm, faults)
      expect(withoutStops.observation, `${id} ${faults.join(" ")}`).toMatchObject({
        outcome: "inconclusive",
        note: expect.stringContaining("the stops may be missing"),
      })
      expect(withoutStops.assertions).toBeUndefined()
    }
  }
})
