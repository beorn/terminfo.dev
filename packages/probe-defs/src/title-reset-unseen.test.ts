/**
 * @failure A title reader that stopped working was graded as a terminal that ignores the title: iTerm2 3.7.10 in run
 * 823c87e6 showed both control titles, then neither the tested title nor our own reset, and read Unsupported.
 * @level l1
 * @consumer Owned app title callbacks (OSC 2, title stack, OSC 7) -> ctx.readTitle -> the reading with its reset
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const BEFORE = "terminfo initial title"
const RESET = `\x1b]2;${BEFORE}\x07`

type Terminal = {
  /** This many title changes are shown; after that the reader keeps the last one. */
  readerStopsAfter?: number
  /** Our reset is shown only this long after it was written. */
  resetLagMs?: number
  /** Titles this terminal ignores although it shows all others. */
  ignores?: RegExp
}

/** A terminal with OSC 2 titles, no title stack and no folder in its title. */
function terminal({ readerStopsAfter = Infinity, resetLagMs = 0, ignores }: Terminal) {
  let title = BEFORE
  let changes = 0
  let late: { value: string; at: number } | undefined
  const source = {
    readTitleAbsenceDecides: true,
    write: (bytes: string) => {
      const value = /^\x1b\]2;([^\x07]*)\x07$/.exec(bytes)?.[1]
      if (value === undefined || ignores?.test(value) || changes >= readerStopsAfter) return
      changes++
      if (bytes === RESET && resetLagMs > 0) late = { value, at: Date.now() + resetLagMs }
      else title = value
    },
    readTitle: async () => {
      if (late && Date.now() >= late.at) {
        title = late.value
        late = undefined
      }
      return title
    },
  } as unknown as TermProbeSource
  return source
}

async function grade(id: string, options: Terminal) {
  const probe = ALL_PROBES.find((entry) => entry.id === id)!
  const started = Date.now()
  const running = Promise.resolve(probe.term!(terminal(options)))
  await vi.runAllTimersAsync()
  const result = await running
  return { result, restored: JSON.parse(result.response!).restored as string, tookMs: Date.now() - started }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

// How many titles each test shows as its controls, before anything is decided.
const rows = [
  { id: "extensions.osc2-title", controls: 2, options: { ignores: /target/ } },
  { id: "device.xtwinops-22", controls: 6, options: {} },
  { id: "device.xtwinops-23", controls: 6, options: {} },
  { id: "extensions.osc7-cwd", controls: 3, options: {} },
]

test.each(rows)("$id: no result when the reader never shows our own reset", async ({ id, controls, options }) => {
  const { result, restored } = await grade(id, { ...options, readerStopsAfter: controls })
  expect(restored).not.toBe(BEFORE)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toMatch(/^Open: the title never went back/)
})

test.each(rows)("$id: Unsupported when the reset shows", async ({ id, options }) => {
  const { result, restored } = await grade(id, options)
  expect(restored).toBe(BEFORE)
  expect(result.observation?.outcome).toBe("unsupported")
})

test.each(rows)("$id: Unsupported when the reset shows late", async ({ id, options }) => {
  const { result, restored } = await grade(id, { ...options, resetLagMs: 900 })
  expect(restored).toBe(BEFORE)
  expect(result.observation?.outcome).toBe("unsupported")
})

test("extensions.osc2-title: Supported stays when only our reset is missing, and says so", async () => {
  const { result, restored } = await grade("extensions.osc2-title", { readerStopsAfter: 4 })
  expect(restored).toBe("terminfo-title-target-B")
  expect(result.observation?.outcome).toBe("supported")
  expect(result.note).toContain("Owned title restoration mismatch")
})

test("extensions.osc2-title: a title that stops after the first control costs one wait, not a second for our reset", async () => {
  const { result, restored, tookMs } = await grade("extensions.osc2-title", { readerStopsAfter: 1 })
  expect(result.criterionBranch).toBe("app-title-control")
  expect(restored).not.toBe(BEFORE)
  expect(tookMs).toBeLessThanOrEqual(2_000)
})

test("extensions.osc2-title: a terminal that shows no title at all costs one wait, not one per title", async () => {
  const { result, tookMs } = await grade("extensions.osc2-title", { ignores: /./ })
  expect(result.criterionBranch).toBe("app-title-control")
  expect(tookMs).toBeLessThanOrEqual(2_000)
})
