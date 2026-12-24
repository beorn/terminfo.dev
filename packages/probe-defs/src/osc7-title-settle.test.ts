/**
 * @failure #44175 12: Ghostty showed the second folder one read late (run b6aa860f read A, A, B), so the OSC 7
 * title clause blamed the made-up code for a title that had merely not caught up.
 * @level l1
 * @consumer Owned app OSC 7 cwd callback -> ctx.readTitle -> settled title reads
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc7-cwd")!
const BEFORE = "terminfo initial title"

/**
 * A terminal that owns a public title. `lagReads` is Ghostty in run b6aa860f, where every write showed one read
 * late; `lagMs` is the same delay in wall time; `carriesPaths` is a terminal whose title never carries an OSC 7
 * path, and `negativeChanges` is a terminal the made-up OSC 7654 does change.
 */
function ownedTitle(options: { lagReads?: number; lagMs?: number; carriesPaths?: boolean; negativeChanges?: boolean } = {}) {
  const carriesPaths = options.carriesPaths ?? true
  let title = BEFORE
  let pending: { value: string; at: number; reads: number } | null = null
  const queue = (value: string) => {
    pending = { value, at: Date.now() + (options.lagMs ?? 0), reads: options.lagReads ?? 0 }
  }
  const read = async () => {
    if (!pending) return title
    if (Date.now() < pending.at) return title
    if (pending.reads > 0) {
      pending.reads -= 1
      return title
    }
    title = pending.value
    pending = null
    return title
  }
  const write = (sequence: string) => {
    const titleWrite = /^\x1b\]2;(.*)\x07$/.exec(sequence)
    if (titleWrite) return queue(titleWrite[1]!)
    const cwdWrite = /^\x1b\]7;file:\/\/localhost(.*)\x07$/.exec(sequence)
    if (cwdWrite) return carriesPaths ? queue(cwdWrite[1]!) : undefined
    if (sequence === "\x1b]7;\x07") return undefined
    if (/^\x1b\]7654;/.test(sequence)) return options.negativeChanges ? queue("/terminfo-cwd-made-up") : undefined
    if (/^\x1b\]633;/.test(sequence)) return undefined
    throw new Error(`Unexpected write ${JSON.stringify(sequence)}`)
  }
  return { readTitle: read, write, feed: () => {} } as unknown as TermProbeSource
}

test("reads a folder that arrives one read late as the folder (Ghostty's b6aa860f read A, A, B)", async () => {
  const result = await probe.term!(ownedTitle({ lagReads: 1 }))
  expect(result.observation?.outcome).toBe("supported")
  expect(JSON.parse(result.response!).restored).toBe(BEFORE)
}, 30_000)

test("gives no result when the title carries neither folder, and the made-up code leaves it alone", async () => {
  const result = await probe.term!(ownedTitle({ carriesPaths: false }))
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("carried neither OSC 7 path")
}, 30_000)

test("gives no result when the made-up code changes the title", async () => {
  const result = await probe.term!(ownedTitle({ negativeChanges: true }))
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.tests?.[0]?.status).not.toBe("supported")
}, 30_000)

test("a control title that arrives 300 ms late does not stop the test", async () => {
  const result = await probe.term!(ownedTitle({ lagMs: 300 }))
  expect(result.observation?.outcome).toBe("supported")
}, 30_000)
