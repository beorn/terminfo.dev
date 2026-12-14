/**
 * @failure An engine that keeps only the DEC repertoire drops a combining mark or an emoji scalar, and the probe
 *   reads the drop as Supported (text.combining) or as "can't tell" (emojiWidthResult); two one-column cells pass
 *   as one two-column grapheme. #41761, @cto 5d781149 (1B + Q2).
 * @level l2
 * @consumer text.combining and every emojiWidthResult probe, on a real engine through the production lib source.
 * @testonly none
 */
import { resolve as resolveLibvterm } from "@termless/libvterm"
import type { TerminalBackend } from "@termless/core"
import { createVt100Backend } from "@termless/vt100"
import { createVtermBackend } from "@termless/vterm"
import { ALL_PROBES, type LibProbeSource, type ProbeDefinition } from "@terminfo/probe-defs"
import { expect, test } from "vitest"
import { createLibProbeSource } from "./headless-batch.ts"

const EMOJI = ["text.wide.emoji-flags", "text.wide.emoji-vs16", "text.wide.emoji-zwj"] as const
const SAMPLES: Record<(typeof EMOJI)[number], string> = {
  "text.wide.emoji-flags": "\u{1F1FA}\u{1F1F8}",
  "text.wide.emoji-vs16": "☺️",
  "text.wide.emoji-zwj": "\u{1F468}‍\u{1F469}‍\u{1F467}",
}

function definition(id: string): ProbeDefinition {
  const found = ALL_PROBES.find((entry) => entry.id === id)
  if (!found?.lib) throw new Error(`Missing library probe ${id}`)
  return found
}

/** Run one probe on a real engine (vterm unless named), with its input optionally rewritten before the engine sees it. */
async function grade(
  id: string,
  rewrite: (text: string) => string = (text) => text,
  create: () => Promise<TerminalBackend> | TerminalBackend = createVtermBackend,
) {
  const value = await create()
  try {
    await value.init({ cols: 80, rows: 24 })
    const source = createLibProbeSource(value, undefined, undefined, undefined)
    const controlled: LibProbeSource = { ...source, feed: (text) => source.feed(rewrite(text)) }
    return definition(id).lib!(controlled)
  } finally {
    value.destroy()
  }
}

/** What vt100.js and vt220.js 0.17.0 keep (@cto 5d781149 Q1): printable ASCII, plus 0xA0-0xFF on the vt220. */
function decRepertoire(engine: "vt100" | "vt220") {
  return (text: string) =>
    Array.from(text)
      .filter((char) => {
        const code = char.codePointAt(0)!
        return code <= 0x7e || (engine === "vt220" && code >= 0xa0 && code <= 0xff)
      })
      .join("")
}

test.each(["text.combining", ...EMOJI])("a real wide-emoji engine still passes %s", async (id) => {
  const result = await grade(id)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
})

test.each(
  (["vt100", "vt220"] as const).flatMap((engine) => ["text.combining", ...EMOJI].map((id) => ({ engine, id }))),
)("$engine's repertoire drops the non-DEC scalar, so $id grades Unsupported", async ({ engine, id }) => {
  const result = await grade(id, decRepertoire(engine))
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(result.assertions?.map((assertion) => assertion.kind)).toContain("negative")
})

test.each(EMOJI)("two one-column cells never pass as one two-column grapheme: %s", async (id) => {
  const result = await grade(id, (text) => text.replaceAll(SAMPLES[id], "ab"))
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
})

// libvterm keeps the mark, but its Termless screen cell exposes only the first scalar; the row text still holds it.
test("an engine that keeps the accent passes even when its cell shows only the base: libvterm", async () => {
  const result = await grade("text.combining", undefined, resolveLibvterm)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
})

// #43032 (@cto 2df3fe09): the same rule for the single-scalar wide probes. A dropped scalar (no cell written, the cursor
// still home) is Unsupported and says so; a scalar drawn at width 1 keeps the existing width verdict, never "dropped".
const WIDE = ["text.wide.emoji", "text.wide.cjk"] as const
const WIDE_SCALAR: Record<(typeof WIDE)[number], string> = {
  "text.wide.emoji": "\u{1f389}",
  "text.wide.cjk": "\u4e2d",
}

test.each(WIDE)("a real wide engine still passes %s", async (id) => {
  const result = await grade(id)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("supported")
})

test.each((["vt100", "vt220"] as const).flatMap((engine) => WIDE.map((id) => ({ engine, id }))))(
  "$engine's repertoire drops the scalar, so $id grades Unsupported as a drop",
  async ({ engine, id }) => {
    const result = await grade(id, decRepertoire(engine))
    expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
    expect(result.assertions?.map((assertion) => assertion.kind)).toContain("negative")
    expect(JSON.stringify(result)).toContain("dropped")
  },
)

// @termless/vt100 0.13.0 pins vt100.js 0.17.0, which drops a wide scalar whole: no cell written, the cursor stays
// home. The verdict is still Unsupported, and the note names the drop rather than a width-1 draw (@cto 2df3fe09).
test.each(WIDE)("0.13.0's vt100 drops the scalar, so %s grades Unsupported as a drop", async (id) => {
  const result = await grade(id, undefined, createVt100Backend)
  expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
  expect(JSON.stringify(result)).toContain("dropped")
})

// No registry engine draws a wide scalar at width 1 any more (vt100.js and vt220.js 0.17.0 both drop it), so the
// #43032 rule - a scalar the engine did draw at width 1 keeps the width verdict and is never called a drop - is
// proven against a source that exhibits that behavior, not against an engine version.
test.each(WIDE)("a scalar drawn at width 1 keeps the width verdict, not a drop: %s", async (id) => {
  const value = await createVtermBackend()
  try {
    await value.init({ cols: 80, rows: 24 })
    const source = createLibProbeSource(value, undefined, undefined, undefined)
    const sample = WIDE_SCALAR[id]
    let drew = false
    const narrow: LibProbeSource = {
      ...source,
      feed: (text) => {
        if (text.includes(sample)) drew = true
        source.feed(text.replaceAll(sample, "n"))
      },
      getCell: (x, y) => {
        const cell = source.getCell(x, y)
        return drew && x === 0 && y === 0 && cell.char === "n" ? { ...cell, char: sample, wide: false } : cell
      },
    }
    const result = definition(id).lib!(narrow)
    expect(result.observation?.outcome, result.note ?? result.response).toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain("dropped")
  } finally {
    value.destroy()
  }
})

// A cursor that never moves cannot show that the scalar left it home, so a blank cell stays "can't tell" (#43032 review).
test.each(WIDE)("a cursor that never moves keeps a blank cell inconclusive: %s", async (id) => {
  const value = await createVtermBackend()
  try {
    await value.init({ cols: 80, rows: 24 })
    const source = createLibProbeSource(value, undefined, undefined, undefined)
    const frozen: LibProbeSource = {
      ...source,
      feed: (text) => source.feed(decRepertoire("vt100")(text)),
      getCursor: () => ({ ...source.getCursor(), x: 0, y: 0 }),
    }
    const result = definition(id).lib!(frozen)
    expect(result.observation?.outcome, result.note ?? result.response).not.toBe("unsupported")
    expect(JSON.stringify(result)).not.toContain("dropped")
  } finally {
    value.destroy()
  }
})
