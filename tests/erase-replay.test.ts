import { finalizeCollectedDraft } from "../packages/terminfo.dev/src/capture-writer.ts"
/**
 * @failure The real erase family omits observer calls or opens a backend while asserting a retained call log offline.
 * @level l2
 * @consumer Phase0 recorder runner for the eleven existing erase callbacks.
 * @reach captures real xterm.js once and executes the same family twice with native backend creation forbidden.
 * @testonly none
 */
import { createHash, randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir, release } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { initializeRunDraft, type CapturedRunDraft } from "@terminfo/probe-defs"
import { derivedSuiteManifest } from "../packages/admin/versions.ts"
import { headlessRuntimeIdentity } from "../packages/probes/headless-identity.ts"
import { HEADLESS_TERMINAL } from "../packages/probes/headless-terminal.ts"
import { readEraseCapture } from "../packages/probes/erase-capture.ts"
import { expect, test, vi } from "vitest"
import * as xterm from "@termless/xtermjs"
import { readCallLog } from "viprobe"
import { captureEraseCalls, replayEraseCalls } from "../packages/probes/erase-replay.ts"

vi.mock("@termless/xtermjs", async (original) => {
  const actual = await original<typeof import("@termless/xtermjs")>()
  return { ...actual, createXtermBackend: vi.fn(actual.createXtermBackend) }
})

test("real erase calls replay twice without opening a terminal backend", async (context) => {
  const runtimeIdentity = await headlessRuntimeIdentity("xtermjs", "@termless/xtermjs", "js")
  let latestStart: string | undefined
  const openedAt: Array<string | undefined> = []
  const dateString = Date.prototype.toISOString
  const start = Date.now()
  let tick = 0
  const clock = vi.spyOn(Date.prototype, "toISOString").mockImplementation(() => {
    latestStart = dateString.call(new Date(start + tick++))
    return latestStart
  })
  const createBackend = vi.mocked(xterm.createXtermBackend)
  const actualCreateBackend = createBackend.getMockImplementation()
  if (!actualCreateBackend) throw new Error("xterm backend mock lost its original implementation")
  createBackend.mockImplementation(() => {
    openedAt.push(latestStart)
    return actualCreateBackend()
  })
  let captured: ReturnType<typeof captureEraseCalls>
  try {
    captured = captureEraseCalls(context, runtimeIdentity)
    expect(runtimeIdentity.adapterSources?.length).toBeGreaterThan(0)
  } finally {
    clock.mockRestore()
    createBackend.mockImplementation(actualCreateBackend)
  }
  expect(openedAt).toHaveLength(11)
  for (const startedAt of openedAt) expect(startedAt).toEqual(expect.any(String))
  expect(captured.results.map((record) => Reflect.get(record, "startedAt"))).toEqual(openedAt)
  expect(captured.results.map(({ featureId }) => featureId)).toEqual([
    "erase.character",
    "erase.line.right",
    "erase.line.left",
    "erase.line.all",
    "erase.screen.below",
    "erase.screen.above",
    "erase.screen.all",
    "erase.selective",
    "erase.ed-scroll-region",
    "erase.el-with-attrs",
    "erase.screen.scrollback",
  ])
  for (const record of captured.results) {
    expect(record.checks.length, record.featureId).toBeGreaterThan(1)
    expect(
      record.checks.some(({ kind }) => kind === "precondition"),
      record.featureId,
    ).toBe(true)
    expect(record.checks.at(-1)?.kind, record.featureId).toBe("assertion")
    expect(record.checks.map(({ step }) => step)).toEqual(record.checks.map((_, index) => index + 1))
  }
  // Call-log canonicalization sorts object keys. Compare the structured diagnostic
  // evidence, not the incidental key order inside the legacy JSON strings.
  const evidence = (records: typeof captured.results) =>
    records.map(({ featureId, result, checks }) => ({
      featureId,
      checks,
      ...result,
      response: result.response === undefined ? undefined : JSON.parse(result.response),
      assertions: result.assertions?.map((assertion) => ({
        ...assertion,
        observed: JSON.parse(assertion.observed),
      })),
    }))
  expect(captured.results.at(-1)?.result.observation).toEqual({ outcome: "supported", assertionType: "buffer_state" })
  const bytes = JSON.stringify(captured.log)
  const paths: string[] = []
  readCallLog(JSON.parse(bytes), { onOperation: ({ path }) => paths.push(path) })
  for (const method of ["open", "getCell", "getCursor", "getScrollback", "feed", "close"]) {
    expect(
      paths.some((path) => path.endsWith("." + method)),
      method,
    ).toBe(true)
  }
  const manifest = await derivedSuiteManifest()
  const sourceRevision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
  }).trim()
  const subject = {
    kind: "lib" as const,
    id: "xtermjs",
    version: runtimeIdentity.engineVersion,
    os: process.platform,
    osVersion: release(),
    outerTerminal: null,
    mux: null,
    config: "default",
    permissions: null,
  }
  const draft: CapturedRunDraft = {
    ...initializeRunDraft({
      runId: randomUUID(),
      sourceRevision,
      manifest,
      source: { kind: "live" },
      intendedSubject: subject,
    }),
    subject,
    runtimeIdentity,
    identity: "verified",
    measuredAt: new Date().toISOString(),
    origin: { kind: "collector" },
  }
  draft.rawReplies["collector.callLog"] = bytes
  draft.rawReplies["collector.traceManifest"] = JSON.stringify({
    captureKind: "buffer_state",
    geometry: HEADLESS_TERMINAL,
    blobs: [],
  })
  const captureBytes = JSON.stringify(finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0]))
  const directory = mkdtempSync(join(tmpdir(), "erase-capture-binding-"))
  const path = draft.runId + ".json"
  writeFileSync(join(directory, path), captureBytes)
  const source = {
    kind: "trace" as const,
    trace: { path, sha256: createHash("sha256").update(captureBytes).digest("hex") },
    captureRunId: draft.runId,
    captureSuiteId: manifest.probeHash,
    captureSourceRevision: sourceRevision,
  }
  const expected = { manifest, sourceRevision, subject, runtimeIdentity, geometry: HEADLESS_TERMINAL }
  expect(() => readEraseCapture(directory, { ...source, captureRunId: "another-capture" }, expected)).toThrow()
  expect(() =>
    readEraseCapture(directory, source, { ...expected, subject: { ...subject, version: "wrong-version" } }),
  ).toThrow()
  expect(() => readEraseCapture(directory, { ...source, captureSuiteId: "another-suite" }, expected)).toThrow()
  expect(() => readEraseCapture(directory, { ...source, captureSourceRevision: "another-source" }, expected)).toThrow()
  expect(() =>
    readEraseCapture(directory, { ...source, trace: { ...source.trace, sha256: "0".repeat(64) } }, expected),
  ).toThrow(/SHA256/)
  expect(() =>
    readEraseCapture(directory, { ...source, trace: { ...source.trace, path: "../escape.json" } }, expected),
  ).toThrow(/relative path/)
  expect(() =>
    readEraseCapture(directory, source, {
      ...expected,
      runtimeIdentity: { ...runtimeIdentity, engineVersion: "different-runtime" },
    }),
  ).toThrow(/runtime binding/)
  const substituteRaw = (key: string, value: string) => {
    const replacement = structuredClone(finalizeCollectedDraft(draft as Parameters<typeof finalizeCollectedDraft>[0]))
    replacement.rawReplies[key] = value
    const replacementBytes = JSON.stringify(replacement)
    const replacementPath = randomUUID() + ".json"
    writeFileSync(join(directory, replacementPath), replacementBytes)
    return {
      ...source,
      trace: { path: replacementPath, sha256: createHash("sha256").update(replacementBytes).digest("hex") },
    }
  }
  expect(() =>
    readEraseCapture(
      directory,
      substituteRaw(
        "collector.traceManifest",
        JSON.stringify({
          captureKind: "buffer_state",
          geometry: { ...HEADLESS_TERMINAL, rows: 25 },
          blobs: [],
        }),
      ),
      expected,
    ),
  ).toThrow(/geometry/)
  expect(() =>
    readEraseCapture(
      directory,
      substituteRaw(
        "collector.traceManifest",
        JSON.stringify({
          captureKind: "buffer_state",
          geometry: HEADLESS_TERMINAL,
          blobs: [{ path: "missing.bin", sha256: "0".repeat(64) }],
        }),
      ),
      expected,
    ),
  ).toThrow(/ENOENT/)
  writeFileSync(join(directory, "bound.bin"), "bound bytes")
  expect(() =>
    readEraseCapture(
      directory,
      substituteRaw(
        "collector.traceManifest",
        JSON.stringify({
          captureKind: "buffer_state",
          geometry: HEADLESS_TERMINAL,
          blobs: [{ path: "bound.bin", sha256: "0".repeat(64) }],
        }),
      ),
      expected,
    ),
  ).toThrow(/SHA256/)
  const unknownLog = JSON.parse(bytes)
  if (unknownLog === null || typeof unknownLog !== "object" || Array.isArray(unknownLog)) {
    throw new Error("Captured call log is not an object")
  }
  Reflect.set(unknownLog, "version", 999)
  expect(() =>
    readEraseCapture(directory, substituteRaw("collector.callLog", JSON.stringify(unknownLog)), expected),
  ).toThrow(/version/)
  createBackend.mockClear()
  const open = createBackend.mockImplementation(() => {
    throw new Error("Offline erase replay opened a live backend")
  })
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(evidence(replayEraseCalls(readEraseCapture(directory, source, expected).log, context))).toEqual(
        evidence(captured.results),
      )
    }
    expect(open).not.toHaveBeenCalled()
  } finally {
    createBackend.mockImplementation(actualCreateBackend)
    rmSync(directory, { recursive: true, force: true })
  }
})
