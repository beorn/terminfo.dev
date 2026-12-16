/**
 * @failure modes.altscreen-1047 reads Supported for a library that clears the alternate screen on entry, because the
 *   exit-clear claim was never qualified by alternate retention (#45532 case 4, @cpo/term 519b8d3d).
 * @level l1
 * @consumer The headless library collector's DECRST 1047 exit-clear evidence.
 */
import { resolve as resolveLibvterm } from "@termless/libvterm"
import { createVtermBackend } from "@termless/vterm"
import { createXtermBackend } from "@termless/xtermjs"
import { ALL_PROBES } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { libProbeSource } from "../probe-defs/src/testing/group-harness.ts"
import { createSemanticSurface } from "../probe-defs/src/testing/semantic-surface.ts"
import { collectBatch } from "./headless-batch.ts"

const id = "modes.altscreen-1047"
const TEXT_GONE = "text written to the alternate screen was gone after leaving and re-entering it with mode 47"
const PRIMARY_SHOWN = "CSI ? 47 h left the primary screen visible"
const SEPARATE_BUFFERS = "modes 47 and 1047 showed different alternate screens"

const probe = ALL_PROBES.find((one) => one.id === id)
if (!probe?.lib) throw new Error(`missing ${id} library probe`)

/** The product ruling's three cases, scripted: a library that switches 47/1047 correctly, one that does not clear
 *  on the 1047 exit, and one that clears the alternate screen as it enters. */
const grade = (mutations: string[] = []) =>
  probe.lib!(libProbeSource(createSemanticSurface(mutations.length === 0 ? {} : { mutations })))

function definitions(...ids: string[]) {
  return ids.map((wanted) => {
    const definition = ALL_PROBES.find((entry) => entry.id === wanted)
    if (!definition) throw new Error(`Missing probe ${wanted}`)
    return definition
  })
}

/** A correct 47/1047 switch that also clears the alternate screen as it enters: keeps the primary, loses the alternate. */
function clearsOnEntry() {
  const backend = createXtermBackend()
  const feed = backend.feed.bind(backend)
  const decoder = new TextDecoder()
  const clear = new TextEncoder().encode("\x1b[2J\x1b[H")
  backend.feed = (bytes) => {
    const text = decoder.decode(bytes)
    feed(bytes)
    if (text.includes("\x1b[?47h") || text.includes("\x1b[?1047h")) feed(clear)
  }
  return backend
}

function status(batch: Awaited<ReturnType<typeof collectBatch>>) {
  const result = batch.results[0]!
  return { status: result.status, reason: result.reason ?? "", raw: JSON.stringify(result) }
}

test("a scripted library that keeps text and clears on the 1047 exit reads Supported", () => {
  const result = grade()
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("supported")
})

// #45532 case 4b (@cto 8c2560c8): text written under 1047 must be visible through mode 47 before the exit read.
// The shared-screen fixture above earns Supported; this one keeps 47 on its own buffer and must not.
test("a scripted library that keeps 47 and 1047 on different buffers reads To do, never Supported", () => {
  const result = probe.lib!(libProbeSource(createSemanticSurface({ mutations: ["altscreen-47-separate"] })))
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.observation?.outcome, JSON.stringify(result)).not.toBe("supported")
  expect(result.note, JSON.stringify(result)).toContain(SEPARATE_BUFFERS)
})

test("a scripted library that keeps text and does not clear on the 1047 exit reads Unsupported", () => {
  const result = grade(["altscreen-1047-exit-noop"])
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
})

test("a scripted library that clears on alternate entry reads To do, and names the text it lost", () => {
  const result = grade(["altscreen-entry-clear"])
  expect(result.notTested?.reason, JSON.stringify(result)).toBe("no-semantic-observable")
  expect(result.observation?.outcome, JSON.stringify(result)).not.toBe("supported")
  expect(result.observation?.outcome, JSON.stringify(result)).not.toBe("unsupported")
  expect(result.note, JSON.stringify(result)).toContain(TEXT_GONE)
  expect(result.note, JSON.stringify(result)).not.toContain(PRIMARY_SHOWN)
})

test("a real xterm backend that clears on alternate entry reads To do, never Supported (#45532 case 4)", async () => {
  const graded = status(await collectBatch(async () => clearsOnEntry(), "clear-on-entry-fixture", definitions(id)))
  expect(graded.status, graded.raw).toBe("probe-todo")
  expect(graded.reason, graded.raw).toContain(TEXT_GONE)
})

test("a real xterm backend whose ?47 access loses the text reads To do, and does not claim the primary was shown", async () => {
  const graded = status(await collectBatch(async () => createXtermBackend(), "xtermjs", definitions(id)))
  expect(graded.status, graded.raw).toBe("probe-todo")
  expect(graded.reason, graded.raw).toContain(TEXT_GONE)
  expect(graded.reason, graded.raw).not.toContain(PRIMARY_SHOWN)
})

test("a real libvterm whose ?47 access shows the primary reads To do, and names the primary", async () => {
  const graded = status(await collectBatch(async () => resolveLibvterm(), "libvterm", definitions(id)))
  expect(graded.status, graded.raw).toBe("probe-todo")
  expect(graded.reason, graded.raw).toContain(PRIMARY_SHOWN)
  expect(graded.reason, graded.raw).not.toContain(TEXT_GONE)
})

test("a real vterm that keeps its alternate screen reads Supported", async () => {
  const graded = status(await collectBatch(async () => createVtermBackend(), "vterm", definitions(id)))
  expect(graded.status, graded.raw).toBe("supported")
})
