/**
 * @failure An owned-app probe cut off after admission throws away every finished row instead of retaining a
 *   placeable incomplete run that names its missing probe ids (#45040).
 * @level l1
 * @consumer The app collector's cut-off retention.
 * @testonly none
 */
import { describe, expect, test, vi } from "vitest"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { retainCutOffProbeRun } from "./app.ts"

function cutOffDraft(): Record<string, unknown> {
  return {
    schemaVersion: 4,
    runId: "0123456789abcdef0123456789abcdef",
    suiteId: "8a13490295be",
    probeHash: "8a13490295be",
    sourceRevision: "128fea106ef2a2719f967295a11edff2bd956f19",
    source: { kind: "live" },
    subject: {
      kind: "term",
      id: "alacritty",
      version: "0.17.0",
      os: "macos",
      osVersion: "26.7.3",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "unverified",
    measuredAt: "2026-12-13T20:00:00.000Z",
    origin: { kind: "collector" },
    intendedSubject: { kind: "term", id: "alacritty", version: "0.17.0" },
    rawReplies: {
      "collector.selection": JSON.stringify({ ids: ["sgr.reset", "sgr.italic", "sgr.hidden"] }),
      "collector.collectionAttempt": JSON.stringify({ startedAt: "2026-12-13T20:00:00.000Z" }),
    },
    results: [
      {
        featureId: "sgr.reset",
        status: "supported",
        tests: [{ id: "criterion", status: "supported" }],
        attempt: { scope: "probe" },
      },
      { featureId: "sgr.italic", status: "probe-todo", tests: [], attempt: { scope: "probe" } },
      // Outside collector.selection: the draft's own not-executed row, which must survive untouched.
      { featureId: "device.env-primary", status: "probe-todo", tests: [], attempt: { scope: "none" } },
    ],
    assertions: [],
    screenshotRefs: [],
    textSnapshotRefs: [],
  }
}

describe("retainCutOffProbeRun (#45040)", () => {
  test("keeps every finished row and names each missing id with the retained run", () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), "terminfo-cut-off-run-"))
    const draftPath = join(outputDirectory, "0123456789abcdef0123456789abcdef.draft.json")
    writeFileSync(draftPath, JSON.stringify(cutOffDraft()))
    const errors: string[] = []
    const stderr = vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(String(line))
    })
    let outcome: { retained: string | undefined; detail: string } | undefined
    try {
      outcome = retainCutOffProbeRun({ draftPath, outputDirectory, appId: "alacritty", version: "0.17.0" })
    } finally {
      stderr.mockRestore()
    }
    expect(outcome?.retained).toBeDefined()
    expect(outcome?.detail).toContain(`retained incomplete run ${outcome?.retained} (1 finished, 2 named missing)`)
    const run = JSON.parse(readFileSync(outcome?.retained as string, "utf8")) as {
      subject: Record<string, unknown>
      identity: string
      measuredAt: string
      origin: Record<string, unknown>
      results: { featureId: string; status: string; harnessOutcome?: string }[]
    }
    expect(run.subject).toMatchObject({ kind: "term", id: "alacritty", version: "0.17.0" })
    expect(run.identity).toBe("unverified")
    expect(run.measuredAt).toBe("2026-12-13T20:00:00.000Z")
    expect(run.origin).toEqual({ kind: "collector" })
    expect(run.results.find((row) => row.featureId === "sgr.reset")?.harnessOutcome).toBeUndefined()
    expect(run.results.find((row) => row.featureId === "sgr.italic")).toMatchObject({
      status: "probe-todo",
      harnessOutcome: "killed-mid-probe",
    })
    expect(run.results.find((row) => row.featureId === "sgr.hidden")).toMatchObject({
      status: "probe-todo",
      harnessOutcome: "never-started",
    })
    expect(run.results.find((row) => row.featureId === "device.env-primary")).toMatchObject({
      status: "probe-todo",
      attempt: { scope: "none" },
    })
    expect(run.results.find((row) => row.featureId === "device.env-primary")?.harnessOutcome).toBeUndefined()
    expect(run.results).toHaveLength(4)
    expect(errors.join("")).toContain("1 measured, 2 missing: sgr.italic, sgr.hidden")
  })

  test("says nothing was retained when there is no draft, rather than failing to the old silent error", () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), "terminfo-cut-off-run-"))
    const draftPath = join(outputDirectory, "absent.draft.json")
    expect(retainCutOffProbeRun({ draftPath, outputDirectory, appId: "alacritty", version: "0.17.0" })).toEqual({
      retained: undefined,
      detail: `nothing retained: no draft at ${draftPath}`,
    })
  })

  test("refuses a draft that names no selection rather than guessing its missing ids", () => {
    const outputDirectory = mkdtempSync(join(tmpdir(), "terminfo-cut-off-run-"))
    const draftPath = join(outputDirectory, "unselected.draft.json")
    const draft = cutOffDraft()
    ;(draft.rawReplies as Record<string, string>)["collector.selection"] = "null"
    writeFileSync(draftPath, JSON.stringify(draft))
    expect(() => retainCutOffProbeRun({ draftPath, outputDirectory, appId: "alacritty", version: "0.17.0" })).toThrow(
      /names no probe selection/,
    )
  })
})
