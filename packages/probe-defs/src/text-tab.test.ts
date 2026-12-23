/**
 * @failure text.tab read Supported for vt100 (Rust) 0.16.2, a library with fixed eight-column tabs. The library arm
 *   set its one stop at column 9, which is also the first default stop, so a library that ignores both "clear all
 *   stops" and "set a stop" passed (run abda7cb6-7eee-42be-a514-8af93e16c349, where text.hts and text.tbc are
 *   Unsupported; #44175).
 * @level l1
 * @consumer text.tab, library arm
 * @testonly none
 */
import { expect, test } from "vitest"
import { libProbeSource } from "./testing/group-harness.ts"
import { createSemanticSurface } from "./testing/semantic-surface.ts"
import { textProbes } from "./text.ts"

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
