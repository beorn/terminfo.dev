/**
 * @failure #44175 13: the owned OSC 0 read took the first title it saw, so a title that arrived one read late
 * was graded as unchanged, and a restore the reader never showed again left that grade standing.
 * @level l1
 * @consumer Owned app OSC 0 icon-title callback -> ctx.readTitle -> settled title reads
 */
import { expect, test } from "vitest"
import { ALL_PROBES } from "./index.ts"
import type { TermProbeSource } from "./types.ts"

const probe = ALL_PROBES.find((entry) => entry.id === "extensions.osc0-icon-title")!
const BEFORE = "terminfo initial title"

/**
 * A terminal that owns a public title. A write lands after `lagMs` (iTerm2 in run 823c87e6 caught up one read
 * late), `ignoreOsc0` is a terminal that does not answer OSC 0 at all, and `loseRestore` is a reader that never
 * shows the original title again once OSC 0 has been written.
 */
function ownedTitle(options: { lagMs?: number; ignoreOsc0?: boolean; loseRestore?: boolean } = {}) {
  let title = BEFORE
  let pending: { value: string; at: number } | null = null
  let osc0Written = false
  let payload = ""
  const writes: string[] = []
  const read = async () => {
    if (pending && Date.now() >= pending.at) {
      title = pending.value
      pending = null
    }
    return title
  }
  const write = (sequence: string) => {
    writes.push(sequence)
    const match = /^\x1b\]([02]);(.*)\x07$/.exec(sequence)
    if (!match) throw new Error(`Unexpected title write ${JSON.stringify(sequence)}`)
    const command = match[1]!
    const value = match[2]!
    if (command === "0") {
      osc0Written = true
      payload = value
      if (options.ignoreOsc0) return
    } else if (osc0Written && options.loseRestore) return
    pending = { value, at: Date.now() + (options.lagMs ?? 0) }
  }
  const context = {
    readTitle: read,
    write,
    feed: () => {},
    queryWithSentinelOutcome: async () => {
      const reply = `\x1b]L${payload}\x1b\\`
      return { raw: reply, rawBase64: "", match: [reply, payload], reason: "reply" }
    },
  } as unknown as TermProbeSource
  return { context, writes }
}

test("reads a title that arrives 300 ms late as the title, not as unchanged", async () => {
  const terminal = ownedTitle({ lagMs: 300 })
  const result = await probe.term!(terminal.context)
  expect(result.observation?.outcome).toBe("supported")
  expect(JSON.parse(result.response!).restored).toBe(BEFORE)
  expect(terminal.writes.at(-1)).toBe(`\x1b]2;${BEFORE}\x07`)
}, 30_000)

test("gives Unsupported when OSC 0 never changes the title, with the restore read back", async () => {
  const terminal = ownedTitle({ ignoreOsc0: true })
  const result = await probe.term!(terminal.context)
  expect(result.observation?.outcome).toBe("unsupported")
  expect(JSON.parse(result.response!).restored).toBe(BEFORE)
}, 30_000)

test("gives no result when the restored title is never read back", async () => {
  const terminal = ownedTitle({ loseRestore: true })
  const result = await probe.term!(terminal.context)
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toContain("Owned title restoration was not read back")
}, 30_000)
