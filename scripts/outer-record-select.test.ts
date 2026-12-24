import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

/**
 * @failure A multiplexer run cites the newest placed outer-terminal record even when that record was a
 * hand-picked follow-up that never selected the tests in question, so six rows come back open that the
 * full run of the same version had decided (#44173, Kitty 0.51.1: f492edd0 over 9b85b93a; Screen run
 * 64ab7114's sgr.fg.truecolor, sgr.bg.truecolor, extensions.truecolor, extensions.notifications,
 * extensions.osc777-notify, extensions.osc99-kitty-notify).
 * @level l3
 * @consumer scripts/linux-container-run.sh's outer-colour-record step (@cpo/term 74be4607)
 * @testonly none
 */
const SIX = [
  "sgr.fg.truecolor",
  "sgr.bg.truecolor",
  "extensions.truecolor",
  "extensions.notifications",
  "extensions.osc777-notify",
  "extensions.osc99-kitty-notify",
]

type Record = {
  runId: string
  measuredAt: string
  subject: { kind: string; id: string; version: string; os: string }
  rawReplies: Record<string, unknown>
  results: { featureId: string; status: string }[]
}

function record(input: {
  runId: string
  measuredAt: string
  selectionSource?: string
  selection: string
  openRows: boolean
}): Record {
  return {
    runId: input.runId,
    measuredAt: input.measuredAt,
    subject: { kind: "term", id: "kitty", version: "0.51.1", os: "linux" },
    rawReplies: {
      ...(input.selectionSource === undefined ? {} : { "collector.selectionSource": input.selectionSource }),
      "collector.selection": input.selection,
    },
    results: [
      ...SIX.map((featureId) => ({ featureId, status: input.openRows ? "probe-todo" : "supported" })),
      { featureId: "charsets.dec-special", status: "unsupported" },
    ],
  }
}

const fullSelection = Array.from({ length: 269 }, (_, index) => `row.${index}`).join(",")

function pick(records: readonly Record[], program?: string) {
  const dir = mkdtempSync(join(tmpdir(), "outer-record-select-"))
  const paths = records.map((value, index) => {
    const path = join(dir, `kitty-0.51.1-linux-${value.runId}.json`)
    writeFileSync(path, JSON.stringify(value))
    return path
  })
  const result = spawnSync(
    "jq",
    ["-n", "--arg", "root", `${dir}/`, "-f", program ?? join(__dirname, "outer-record-select.jq"), ...paths],
    { encoding: "utf8" },
  )
  if (result.status !== 0) throw new Error(`jq failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as {
    recordRunId?: string
    recordPath?: string
    selectionSource?: string | null
    statuses?: Record<string, string>
    missing?: string
  }
}

describe("outer-record-select.jq", () => {
  const olderFull = record({
    runId: "9b85b93a",
    measuredAt: "2026-12-23T14:58:42.158Z",
    selectionSource: "cohort",
    selection: fullSelection,
    openRows: false,
  })
  const newerFollowUp = record({
    runId: "f492edd0",
    measuredAt: "2026-12-23T15:53:14.032Z",
    selectionSource: "explicit",
    selection: "sgr.fg.256",
    openRows: true,
  })

  test("cites the full run under a newer hand-picked follow-up, and its own runId", () => {
    const picked = pick([newerFollowUp, olderFull])
    expect(picked.recordRunId).toBe("9b85b93a")
    expect(picked.recordPath).toBe("kitty-0.51.1-linux-9b85b93a.json")
    expect(picked.selectionSource).toBe("cohort")
    for (const id of SIX) expect(picked.statuses?.[id]).toBe("supported")
  })

  test("a follow-up with no selectionSource but a handful of ids is still not a run", () => {
    const invented = record({ runId: "1003146b", measuredAt: "2026-11-26T18:32:17.575Z", selection: "a,b", openRows: true })
    expect(pick([invented, olderFull]).recordRunId).toBe("9b85b93a")
  })

  test("only follow-ups left: the file says why instead of carrying an empty statuses map", () => {
    const picked = pick([newerFollowUp])
    expect(picked.missing).toContain("hand-picked follow-up")
    expect(picked.statuses).toBeUndefined()
  })

  test("the old rule fails this fixture by name", () => {
    const dir = mkdtempSync(join(tmpdir(), "outer-record-old-"))
    const program = join(dir, "old.jq")
    writeFileSync(
      program,
      `[inputs | . + {recordPath: (input_filename | ltrimstr($root))}]\n| max_by(.measuredAt)\n| {recordRunId: .runId, recordPath, statuses: ([.results[] | {key: .featureId, value: .status}] | from_entries)}\n`,
    )
    const picked = pick([newerFollowUp, olderFull], program)
    expect(picked.recordRunId).toBe("f492edd0")
    expect(picked.statuses?.["sgr.fg.truecolor"]).toBe("probe-todo")
  })
})
