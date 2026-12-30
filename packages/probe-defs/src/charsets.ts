import { regionReadbackProbes, type RegionReadbackRow } from "./region-readback-kind.ts"
import type { LibProbeSource, ProbeCallbackResult, ProbeDefinition } from "./types.ts"

/**
 * The Character Sets family, as one region-readback kind table (@cto A2; 28450 slice B).
 *
 * Each row is seed / sequence / expected over one row of cells, and BOTH arms derive from it: the
 * lib arm reads the seed, the steps and the target cells against the parser, and the kind builds
 * the capture-region oracle's seed / edit / expected frames from the same fields. The row holds the
 * claim once, and a probe that needs more than this adds a KIND, not a callback.
 *
 * The app arm no longer paints its own control/target fixture: the region oracle's verdict already
 * decided every one of these rows, so those fixtures were unreachable writes kept alive by their own
 * maintenance cost (and one of them disagreed with the oracle's own geometry).
 */

/** The 4 Character Sets features, one row each: seed, the sequence under test, and its cells. */
export const charsetReadbackRows: readonly RegionReadbackRow[] = [
  {
    id: "charsets.dec-special",
    textClaim: "characters",
    expected: "ASCII q controls flank DEC Special Graphics q mapped to U+2500",
    seed: "\x0f\x1b(B\x1b)B\x1b[1;1H\x1b[2Kqqq",
    before: [["q", "q", "q"]],
    steps: [
      { write: "\x1b[1;2H", cursor: { x: 1, y: 0, note: "Target CUP did not reach DEC graphics cell" } },
      // DEC Special Graphics q paints U+2500 into the middle cell. The flanks are the seed's own
      // ASCII qs and the sequence never writes them, so they are real controls.
      { write: "\x1b(0q\x1b(B", tested: true },
    ],
    after: [["q", "\u2500", "q"]],
    controls: [
      { row: 0, col: 0, char: "q" },
      { row: 0, col: 2, char: "q" },
    ],
    seedNote: "ASCII seed was not measured before DEC designation",
    controlNote: "ASCII flank control changed after DEC designation",
    reset: "\x0f\x1b(B\x1b)B",
    // The expected frame writes U+2500 plainly, so this row's claim assumes the run decodes plain
    // UTF-8 (#28752): an 8-bit run paints a different string and the row names that, not a negative.
    requiresUtf8: true,
  },
  {
    id: "charsets.utf8",
    expected: "Sampled Unicode characters \u00e9 and \u4e16 occupy their target cells with ASCII controls intact",
    seed: "\x1b[1;1H\x1b[2KAxy Z",
    before: [["A", "x", "y", " ", "Z"]],
    steps: [
      { write: "\x1b[1;2H", cursor: { x: 1, y: 0, note: "First target CUP did not reach Unicode sample cell" } },
      { write: "\u00e9" },
      { write: "\x1b[1;3H", cursor: { x: 2, y: 0, note: "Second target CUP did not reach Unicode sample cell" } },
      { write: "\u4e16" },
    ],
    // U+4E16 is one WIDE cell: it claims column 3 and its follower column 4. The seed leaves column 4 blank, so
    // the row claims the decoding only: whether a wide glyph clears its follower is text.wide.*'s claim, and the
    // vt220 library that kept a seeded `?` there decoded both samples correctly (#38772).
    after: [["A", "\u00e9", "\u4e16", "", "Z"]],
    controls: [
      { row: 0, col: 0, char: "A" },
      { row: 0, col: 4, char: "Z" },
    ],
    seedNote: "ASCII seed was not measured before Unicode samples",
    controlNote: "ASCII control changed after Unicode samples",
    reset: "\x0f\x1b(B\x1b)B",
    requiresUtf8: true,
  },
  {
    // G0/G1 switching via SI/SO with independent ASCII flank controls.
    id: "charsets.g0-g1-switching",
    textClaim: "characters",
    expected: "G0 ASCII l, SO-selected G1 DEC l\u2192U+250C, then SI-selected G0 ASCII l, within A/Z controls",
    seed: "\x0f\x1b(B\x1b)B\x1b[1;1H\x1b[2KAlllZ",
    before: [["A", "l", "l", "l", "Z"]],
    steps: [
      { write: "\x1b[1;2H", cursor: { x: 1, y: 0, note: "Target CUP did not reach G0/G1 switching cells" } },
      // G0 l, SO-selected G1 DEC l -> U+250C, then SI-selected G0 ASCII l.
      { write: "\x1b(B\x1b)0l\x0el\x0fl", tested: true },
    ],
    after: [["A", "l", "\u250c", "l", "Z"]],
    controls: [
      { row: 0, col: 0, char: "A" },
      { row: 0, col: 4, char: "Z" },
    ],
    seedNote: "ASCII seed was not measured before G0/G1 switching",
    controlNote: "ASCII A/Z control changed after G0/G1 switching",
    reset: "\x0f\x1b(B\x1b)B",
    requiresUtf8: true,
  },
  {
    // DEC line drawing — six box-drawing samples.
    id: "charsets.dec-line-drawing",
    textClaim: "characters",
    expected: "DEC jklmqx map exactly to \u2518\u2510\u250c\u2514\u2500\u2502 while trailing ASCII j remains unchanged",
    seed: "\x0f\x1b(B\x1b)B\x1b[1;1H\x1b[2Kjklmqxj",
    before: [["j", "k", "l", "m", "q", "x", "j"]],
    steps: [
      { write: "\x1b[1;1H", cursor: { x: 0, y: 0, note: "Target CUP did not reach line-drawing start cell" } },
      { write: "\x1b(0jklmqx\x1b(B", tested: true },
    ],
    after: [["\u2518", "\u2510", "\u250c", "\u2514", "\u2500", "\u2502", "j"]],
    controls: [{ row: 0, col: 6, char: "j" }],
    seedNote: "ASCII seed was not measured before line drawing",
    controlNote: "Trailing ASCII j control changed after DEC line drawing",
    reset: "\x0f\x1b(B\x1b)B",
    requiresUtf8: true,
  },
]

/**
 * The DEC repertoire vt100.js and vt220.js print from 0.17.0 (@cto ruling 5d781149 Q1 (1A), #41643): vt100 prints
 * 0x20-0x7E only, vt220 adds the DEC Multinational right half 0xA0-0xFF, and UTF-8 outside that set is ignored. One
 * table per audited 0.17.0 package tree (the trees extensions.ts audits for #41643): the frame that limit leaves after
 * charsets.utf8's samples, and the declared-limit reason. vt100 ignores both samples; vt220 prints é (0xE9) and
 * ignores 世. #45006: this generates the reason that terminfo 229ecc46 (#44988) hand-edited into the two records.
 */
export const DEC_REPERTOIRE_UTF8_REASON =
  "DEC repertoire: vt100 prints 0x20–0x7E only; vt220 adds 0xA0–0xFF; UTF-8 is outside the declared character set"
const DEC_REPERTOIRE_UTF8_LIMITS: Readonly<Record<string, { readonly frame: string; readonly reason: string }>> = {
  // vt100.js 0.17.0
  b65220f6ad55a2ff5c1cb94b73bf2c701980c097: {
    frame: JSON.stringify([["A", "x", "y", " ", "Z"]]),
    reason: DEC_REPERTOIRE_UTF8_REASON,
  },
  // vt100.js 0.17.1 caps the numbers of a control sequence (#48690) and prints the same characters.
  "9c50019802c9662a0178b6f32c74f56abd7b8dc7": {
    frame: JSON.stringify([["A", "x", "y", " ", "Z"]]),
    reason: DEC_REPERTOIRE_UTF8_REASON,
  },
  // vt220.js 0.17.1, likewise
  "7195720d6b2adca146a8f8b735c56031f2de1ff1": {
    frame: JSON.stringify([["A", "é", "y", " ", "Z"]]),
    reason: DEC_REPERTOIRE_UTF8_REASON,
  },
  // vt220.js 0.17.0
  "210825efc543075a62ebab58bae338a76ea2d0af": {
    frame: JSON.stringify([["A", "é", "y", " ", "Z"]]),
    reason: DEC_REPERTOIRE_UTF8_REASON,
  },
}

/**
 * The charsets.utf8 reason when the measured negative is exactly the engine's declared repertoire limit (#45006), so
 * a re-measure writes it instead of a hand edit. Same shape as noHostHistoryResult: the grade stays the measured
 * Unsupported and only the reason names the limit; another tree, or any other frame, keeps its own grade and reason.
 */
export function decRepertoireUtf8Result(ctx: LibProbeSource, result: ProbeCallbackResult): ProbeCallbackResult {
  const identity = ctx.runtimeIdentity
  if (
    result.observation?.outcome !== "unsupported" ||
    identity?.kind !== "js" ||
    identity.integrity.kind !== "source" ||
    !identity.integrity.cleanTree ||
    identity.integrity.repository !== "git@github.com:beorn/vterm.git" ||
    (identity.engineVersion !== "0.17.0" && identity.engineVersion !== "0.17.1")
  ) {
    return result
  }
  const limit = DEC_REPERTOIRE_UTF8_LIMITS[identity.integrity.treeOid]
  let after: unknown
  try {
    after = (JSON.parse(result.response ?? "") as { after?: unknown }).after
  } catch {
    return result
  }
  if (limit === undefined || JSON.stringify(after) !== limit.frame) return result
  return { ...result, note: limit.reason, observation: { ...result.observation, note: limit.reason } }
}

function withDecRepertoireLimit(probe: ProbeDefinition): ProbeDefinition {
  const lib = probe.lib
  if (probe.id !== "charsets.utf8" || lib === null) return probe
  return { ...probe, lib: (ctx) => decRepertoireUtf8Result(ctx, lib(ctx)) }
}

export const charsetsProbes = regionReadbackProbes(charsetReadbackRows).map(withDecRepertoireLimit)
