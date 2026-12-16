/**
 * @failure A re-measure of vt100.js or vt220.js 0.17.0 writes charsets.utf8's generic negative reason over the
 *   DEC-repertoire declared limit that terminfo 229ecc46 hand-edited into both records (#44988), or the declared reason
 *   explains a frame the limit does not produce: another tree, a real regression, or a decoded UTF-8 frame (#45006,
 *   @cto 7f614144).
 * @level l1
 * @consumer The headless library collector's charsets.utf8 reason on the vt100 and vt220 records.
 */
import { expect, test } from "vitest"
import { DEC_REPERTOIRE_UTF8_REASON } from "./charsets.ts"
import { ALL_PROBES } from "./index.ts"
import type { LibProbeSource } from "./types.ts"

const VT100_TREE = "b65220f6ad55a2ff5c1cb94b73bf2c701980c097"
const VT220_TREE = "210825efc543075a62ebab58bae338a76ea2d0af"
const probe = ALL_PROBES.find((candidate) => candidate.id === "charsets.utf8")
if (!probe?.lib) throw new Error("missing lib charsets.utf8")
const lib = probe.lib

const vt100Prints = (ch: string) => ch >= "\x20" && ch <= "\x7e"
const vt220Prints = (ch: string) => vt100Prints(ch) || (ch >= "\xa0" && ch <= "\xff")
const utf8Prints = () => true

/** One screen row that prints what `prints` accepts and ignores everything else, like the DEC engines' guard. */
function engine(prints: (ch: string) => boolean, treeOid: string, engineVersion = "0.17.0"): LibProbeSource {
  const cols = 10
  let cells: string[] = Array.from({ length: cols }, () => "")
  let x = 0
  const feed = (text: string) => {
    const chars = [...text]
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i] ?? ""
      if (ch === "\x0e" || ch === "\x0f") continue
      if (ch === "\x1b") {
        const next = chars[i + 1]
        if (next === "(" || next === ")") {
          i += 2
          continue
        }
        if (next === "[") {
          let j = i + 2
          let params = ""
          while (j < chars.length && !/[A-Za-z]/u.test(chars[j] ?? "")) params += chars[j++]
          const final = chars[j]
          if (final === "H") x = Number(params.split(";")[1] ?? "1") - 1
          if (final === "K") cells = Array.from({ length: cols }, () => "")
          i = j
          continue
        }
        continue
      }
      if (!prints(ch)) continue
      cells[x] = ch
      // U+4E16 is one wide cell: its follower column reads empty.
      if (ch === "世") cells[++x] = ""
      x++
    }
  }
  return {
    backendName: treeOid === VT100_TREE ? "vt100" : "vt220",
    cols,
    rows: 1,
    feed,
    getScrollback: () => ({ viewportOffset: 0, totalLines: 1, screenLines: 1 }),
    getCell: (_row: number, col: number) => ({ char: cells[col] === "" ? " " : (cells[col] ?? " ") }),
    getCursor: () => ({ x, y: 0, visible: true, style: null }),
    runtimeIdentity: {
      kind: "js",
      runtimeFormat: "js",
      engineVersion,
      integrity: {
        kind: "source",
        repository: "git@github.com:beorn/vterm.git",
        treeOid,
        cleanTree: true,
      },
    },
    capabilities: { unicode: "1.0", extensions: new Set<string>() },
  } as unknown as LibProbeSource
}

test.each([
  ["vt100.js 0.17.0 ignores both samples", vt100Prints, VT100_TREE],
  ["vt220.js 0.17.0 prints é and ignores 世", vt220Prints, VT220_TREE],
])("%s: Unsupported with the declared DEC-repertoire reason", (_name, prints, tree) => {
  const result = lib(engine(prints, tree))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
  expect(result.note).toBe(DEC_REPERTOIRE_UTF8_REASON)
  expect(result.observation?.note).toBe(DEC_REPERTOIRE_UTF8_REASON)
})

test("the generated reason is the exact text terminfo 229ecc46 hand-edited into both records", () => {
  expect(DEC_REPERTOIRE_UTF8_REASON).toBe(
    "DEC repertoire: vt100 prints 0x20–0x7E only; vt220 adds 0xA0–0xFF; UTF-8 is outside the declared character set",
  )
})

test("an unaudited tree with the same frame keeps the generic negative, never the declared reason", () => {
  for (const result of [
    lib(engine(vt100Prints, "0000000000000000000000000000000000000000")),
    lib(engine(vt100Prints, VT100_TREE, "0.18.0")),
  ]) {
    expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
    expect(result.note).not.toBe(DEC_REPERTOIRE_UTF8_REASON)
  }
})

test("an audited tree whose frame is not its own declared limit keeps the generic negative", () => {
  // vt100's tree printing vt220's frame: a regression, not the declared limit.
  const result = lib(engine(vt220Prints, VT100_TREE))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("unsupported")
  expect(result.note).not.toBe(DEC_REPERTOIRE_UTF8_REASON)
})

test.each([VT100_TREE, VT220_TREE])("an audited tree (%s) that decodes UTF-8 reads Supported, with no reason", (tree) => {
  const result = lib(engine(utf8Prints, tree))
  expect(result.observation?.outcome, JSON.stringify(result)).toBe("supported")
  expect(result.note).toBeUndefined()
})
