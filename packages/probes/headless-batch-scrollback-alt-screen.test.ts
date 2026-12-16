/**
 * @failure scrollback.alt-screen reads Supported for a library whose reader cannot count the lines it keeps, or
 *   reads anything but Supported for a real engine that keeps the alternate screen's lines out of its history.
 * @level l1
 * @consumer The headless library collector's alternate-screen scrollback evidence (#45532 case 3).
 */
import { createVt100Backend } from "@termless/vt100"
import { createXtermBackend } from "@termless/xtermjs"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { collectBatch } from "./headless-batch.ts"

const id = "scrollback.alt-screen"
const probe = ALL_PROBES.find((one) => one.id === id)
if (!probe) throw new Error(`missing probe ${id}`)

function definitions(...ids: string[]) {
  return ids.map((wanted) => {
    const definition = ALL_PROBES.find((entry) => entry.id === wanted)
    if (!definition) throw new Error(`Missing probe ${wanted}`)
    return definition
  })
}

function status(batch: Awaited<ReturnType<typeof collectBatch>>) {
  const result = batch.results[0]!
  return { status: result.status, reason: result.reason ?? "", raw: JSON.stringify(result) }
}

test("a real xtermjs keeps the alternate screen's lines out of its history and reads Supported", async () => {
  const graded = status(await collectBatch(async () => createXtermBackend(), "xtermjs", definitions(id)))
  expect(graded.status, graded.raw).toBe("supported")
  expect(graded.reason, graded.raw).toContain("one more primary line added one history line")
})

// vt100 keeps no history at all: after 60 lines its reader still reports totalLines == screenLines == 24, and its
// adapter declares hostHistory { available: false } ("a DEC terminal keeps no lines that scroll off the top").
// With no history there is no separate one, so it reads Unsupported, as erase.screen.scrollback does (@cpo/term 555a0116).
test("a real vt100 declares it keeps no history, so it reads Unsupported and never Supported", async () => {
  const graded = status(await collectBatch(async () => createVt100Backend(), "vt100", definitions(id)))
  expect(graded.status, graded.raw).toBe("unsupported")
  expect(graded.reason, graded.raw).toContain("engine keeps no host history")
})
