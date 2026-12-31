/**
 * @failure When the inline collector's end check refuses a run because one row is invalid, the raw text is
 *   thrown away instead of saved beside the planned output as <output>.refused.json, or the run appears to succeed,
 *   or an existing .refused.json hides the original refusal error behind a file-exists failure.
 * @level l1
 * @consumer packages/terminfo.dev/src/index.tsx CLI `test --output <file>`.
 * @testonly none: runs the real CLI entrypoint in a child bun process with collectProbeRun returning a refused row.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"
import { initializeRunDraft, type CapturedRunDraft, type ProbeSuiteManifest } from "@terminfo/probe-defs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const REVISION = "4".repeat(40)
const RUN_ID = "a".repeat(32)
const FRAME_A = `sha256:${"1".repeat(64)}`
const FRAME_B = `sha256:${"2".repeat(64)}`

function buildDraftWithRefusedRow(refuseAt: "first-check" | "second-check"): {
  manifest: ProbeSuiteManifest & { schemaVersion: 4 }
  run: CapturedRunDraft
  refusedRun: CapturedRunDraft
} {
  const manifest: ProbeSuiteManifest & { schemaVersion: 4 } = {
    schemaVersion: 4,
    probeHash: "deadbeef1234",
    adapterVersion: "4.0.0",
    catalogIds: ["device.xtversion", "modes.color-scheme-reporting"],
    probes: {
      term: ["device.xtversion", "modes.color-scheme-reporting"],
      lib: [],
      mux: [],
    },
  }
  const base = initializeRunDraft({
    runId: RUN_ID,
    sourceRevision: REVISION,
    source: { kind: "live" },
    intendedSubject: { kind: "term", id: "cmux", os: "darwin" },
    manifest,
  })
  const common: CapturedRunDraft = {
    ...base,
    subject: {
      kind: "term",
      id: "cmux",
      version: "0.63.2",
      os: "darwin",
      osVersion: "15.5",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "unverified",
    measuredAt: "2026-12-31T08:40:00.000Z",
    origin: { kind: "collector" },
    rawReplies: {
      ...base.rawReplies,
      "collector.selection": JSON.stringify({
        ids: ["device.xtversion", "modes.color-scheme-reporting"],
        source: "explicit",
      }),
      "collector.selectionSource": "explicit",
      "collector.collectionAttempt": JSON.stringify({
        ids: ["device.xtversion", "modes.color-scheme-reporting"],
        startedAt: "2026-12-31T08:39:00.000Z",
        result: "completed",
      }),
      "device.xtversion": "\x1bP>|cmux 0.63.2\x1b\\",
      "modes.color-scheme-reporting": "\x1b[?2031;1$y",
    },
    assertions: [
      {
        featureId: "device.xtversion",
        assertionType: "query_reply",
        kind: "positive",
        expected: "XTVERSION reply",
        observed: "\x1bP>|cmux 0.63.2\x1b\\",
        rawReplyRef: "device.xtversion",
      },
      {
        featureId: "modes.color-scheme-reporting",
        assertionType: "query_reply",
        kind: "positive",
        expected: "mode 2031 report",
        observed: "\x1b[?2031;1$y",
        rawReplyRef: "modes.color-scheme-reporting",
      },
    ],
    screenshotRefs: [FRAME_A, FRAME_B],
    results: [
      {
        featureId: "device.xtversion",
        status: "supported",
        assertionType: "query_reply",
        rawReplyRef: "device.xtversion",
        attempt: { scope: "probe", startedAt: "2026-12-31T08:39:01.000Z" },
        tests: [
          {
            id: "criterion",
            status: "supported",
            attempt: { scope: "probe", startedAt: "2026-12-31T08:39:01.000Z" },
            assertionRefs: [0],
            rawReplyRef: "device.xtversion",
          },
        ],
      },
      {
        featureId: "modes.color-scheme-reporting",
        status: "supported",
        assertionType: "query_reply",
        rawReplyRef: "modes.color-scheme-reporting",
        attempt: { scope: "probe", startedAt: "2026-12-31T08:39:02.000Z" },
        tests: [
          {
            id: "criterion",
            status: "supported",
            attempt: { scope: "probe", startedAt: "2026-12-31T08:39:02.000Z" },
            assertionRefs: [1],
            rawReplyRef: "modes.color-scheme-reporting",
          },
        ],
      },
    ],
  }
  const withBadFrames: CapturedRunDraft = {
    ...common,
    results: [
      common.results[0]!,
      {
        ...common.results[1]!,
        frames: [
          { role: "control", ref: FRAME_A, capturedAt: 1, label: "dark" },
          { role: "target", ref: FRAME_B, capturedAt: 2, label: "light" },
        ],
      },
    ],
  }
  return {
    manifest,
    run: refuseAt === "first-check" ? withBadFrames : common,
    refusedRun: withBadFrames,
  }
}

function runInlineCli(dir: string, outputFile: string, refuseAt: "first-check" | "second-check") {
  const { manifest, run, refusedRun } = buildDraftWithRefusedRow(refuseAt)
  const runner = join(dir, `run-${refuseAt}.ts`)
  const fixturePath = join(dir, `fixture-${refuseAt}.json`)
  writeFileSync(fixturePath, JSON.stringify({ manifest, run, refusedRun }))
  const daemonMock =
    refuseAt === "second-check"
      ? `const realDaemon = await import(${JSON.stringify(join(ROOT, "packages/terminfo.dev/src/daemon-client.ts"))});
mock.module(${JSON.stringify(join(ROOT, "packages/terminfo.dev/src/daemon-client.ts"))}, () => ({
  ...realDaemon,
  finalizeCollectedDraft: () => fixture.refusedRun,
}));`
      : ""
  writeFileSync(
    runner,
    `import { mock } from "bun:test";
import { readFileSync } from "node:fs";
const fixture = JSON.parse(readFileSync(${JSON.stringify(fixturePath)}, "utf8"));
mock.module(${JSON.stringify(join(ROOT, "packages/terminfo.dev/src/serve.ts"))}, () => ({
  getCliSuiteProbeHash: () => fixture.manifest.probeHash,
  getTrustedSuiteReceipt: async () => ({ manifest: fixture.manifest, collectorRevision: ${JSON.stringify(REVISION)} }),
  collectProbeRun: async () => fixture.run,
}));
mock.module(${JSON.stringify(join(ROOT, "packages/terminfo.dev/src/probe-output.ts"))}, () => ({
  probeOutputStream: () => process.stdout,
}));
${daemonMock}
await import(${JSON.stringify(join(ROOT, "packages/terminfo.dev/src/index.tsx"))});
`,
  )
  return spawnSync(process.execPath, [runner, "test", "--output", outputFile], {
    cwd: ROOT,
    encoding: "utf8",
  })
}

test("inline collector saves <output>.refused.json (0600) and keeps the refusal error and non-zero exit when one row is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-refused-"))
  try {
    const outputFile = join(dir, "run.json")
    const refusedFile = `${outputFile}.refused.json`
    const result = runInlineCli(dir, outputFile, "first-check")

    expect(result.status).not.toBe(0)
    expect(existsSync(outputFile)).toBe(false)
    expect(existsSync(refusedFile)).toBe(true)
    expect(statSync(refusedFile).mode & 0o777).toBe(0o600)

    const saved = JSON.parse(readFileSync(refusedFile, "utf8")) as CapturedRunDraft
    expect(saved.results.map((row) => row.featureId)).toEqual(["device.xtversion", "modes.color-scheme-reporting"])
    expect(saved.results[0]?.status).toBe("supported")

    expect(result.stderr).toContain(
      "inline collector: invalid frames for modes.color-scheme-reporting; pixels require control and target",
    )
    expect(result.stderr).toContain(refusedFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("inline collector also saves <output>.refused.json when the post-finalization check refuses", () => {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-refused-second-"))
  try {
    const outputFile = join(dir, "run.json")
    const refusedFile = `${outputFile}.refused.json`
    const result = runInlineCli(dir, outputFile, "second-check")

    expect(result.status).not.toBe(0)
    expect(existsSync(outputFile)).toBe(false)
    expect(existsSync(refusedFile)).toBe(true)
    expect(statSync(refusedFile).mode & 0o777).toBe(0o600)

    expect(result.stderr).toContain(
      "inline collector: invalid frames for modes.color-scheme-reporting; pixels require control and target",
    )
    expect(result.stderr).toContain(refusedFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an existing <output>.refused.json is never overwritten and never hides the original refusal error", () => {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-refused-wx-"))
  try {
    const outputFile = join(dir, "run.json")
    const refusedFile = `${outputFile}.refused.json`
    writeFileSync(refusedFile, "prior-refused\n", { mode: 0o600 })

    const result = runInlineCli(dir, outputFile, "first-check")

    expect(result.status).not.toBe(0)
    expect(existsSync(outputFile)).toBe(false)
    expect(readFileSync(refusedFile, "utf8")).toBe("prior-refused\n")
    expect(result.stderr).toContain(
      "inline collector: invalid frames for modes.color-scheme-reporting; pixels require control and target",
    )
    expect(result.stderr).toContain(refusedFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
