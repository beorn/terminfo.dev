/**
 * @failure scrollback.alt-screen reads Supported (or Unsupported) from the visible grid: the row's claim is that the
 *   alternate screen keeps a SEPARATE scrollback, and the old visible-grid readback never read history at all
 *   (#45532 case 3, @cpo/term 22:06 PST Dec 15).
 * @level l1
 * @consumer The headless library collector's alt-screen scrollback evidence.
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import { libProbeSource } from "./testing/group-harness.ts"
import { createSemanticSurface } from "./testing/semantic-surface.ts"

const id = "scrollback.alt-screen"
const probe = ALL_PROBES.find((one) => one.id === id)
if (!probe?.lib) throw new Error(`missing ${id} library probe`)
const REASON = "The capture reads scrollback as line counts only, never as content"

test("a surface whose primary grid comes back still reads To do, naming that history content is unreadable", () => {
  const result = probe.lib!(libProbeSource(createSemanticSurface()))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.observation?.outcome, JSON.stringify(result)).not.toBe("supported")
  expect(result.observation?.outcome, JSON.stringify(result)).not.toBe("unsupported")
  expect(result.note, JSON.stringify(result)).toContain(REASON)
})

test("a surface that ignores 1049 reads To do, never Unsupported, because the grid does not decide this row", () => {
  const result = probe.lib!(libProbeSource(createSemanticSurface({ mutations: ["altscreen-noop"] })))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.observation?.outcome, JSON.stringify(result)).not.toBe("unsupported")
  expect(result.observation?.outcome, JSON.stringify(result)).not.toBe("supported")
  expect(result.note, JSON.stringify(result)).toContain(REASON)
})
