/**
 * @failure WezTerm 0-unstable-2026-12-10's 6 OSC 133 rows (`osc133-a/b/c/d/p`, `semantic-prompts`) either fail
 *   to grade via the `return {}` Lua zone reader + `runProbeBatch` + `parseObservation`/`parseRun`, OR grade
 *   Yes/No when a guard fails (non-default options, digest mismatch, wrong pane, 133;Z disturbance, 133;C
 *   control failure, single-place-only change, or mixed whole-set outcomes) (#34529 Piece 56A).
 * @level l1
 * @consumer `readWezTermZones`, `verifyWezTermZonesConfig`, `createFileWezTermZonesClient`, `runProbeBatch`,
 *   `scripts/linux-container-run.sh`, and `@terminfo/run-parser`.
 * @testonly none
 */
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it, vi } from "vitest"
import { parseObservation, parseRun } from "@terminfo/run-parser"
import type { ProbeResult, ProbeSubject } from "@terminfo/probe-defs"
import { derivedSuiteManifest, probeSuiteSnapshot } from "../../../admin/versions.ts"
import { appSemanticDeclarations, declarations } from "../app-semantic-state.ts"
import * as terminalOwnership from "../owned-terminal.ts"
import {
  WEZTERM_ZONES_FEATURES,
  WEZTERM_ZONES_VERSION,
  createFileWezTermZonesClient,
  parseWezTermZoneSnapshot,
  readWezTermZones,
  verifyWezTermZonesConfig,
  type WezTermZone,
  type WezTermZoneKind,
  type WezTermZonePoint,
  type WezTermZonePointReading,
  type WezTermZoneSnapshot,
  type WezTermZonesClient,
  type WezTermZonesFeature,
} from "../wezterm-zones.ts"
import { runProbeBatch } from "./unified.ts"

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const RUN_ID = "56565656565656565656565656565656"
const reviewedEntries = declarations.map((entry) => ({
  ...entry,
  reviewed: { on: "2026-12-31", build: `${entry.id} ${entry.version}` },
}))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function ownedWezTermTerminal(
  readState: NonNullable<Parameters<typeof runProbeBatch>[0]["ownedTerminal"]>["readAppSemanticState"],
) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  vi.spyOn(terminalOwnership, "ownedTerminalProcessBasisFor").mockReturnValue("disposable")
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T19:00:00.000Z",
    rows: 24,
    cols: 80,
    stdout: "24 80\n",
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
    readAppSemanticState: readState,
  }
}

async function verifyBatchThroughRunParser(
  subject: Pick<ProbeSubject, "kind" | "id" | "version" | "os">,
  batch: Awaited<ReturnType<typeof runProbeBatch>>,
  checkedIds: readonly string[],
) {
  const observations = new Map<string, ReturnType<typeof parseObservation>>()
  for (const id of checkedIds) {
    const obs = batch.observations.find((entry) => entry.featureId === id)
    if (obs) {
      observations.set(
        id,
        parseObservation(
          JSON.parse(JSON.stringify(obs)),
          `piece56:${id}`,
          new Set([id]),
          batch.rawReplies,
          JSON.parse(JSON.stringify(batch.assertions.filter((a) => a.featureId === id))),
          batch.screenshotRefs,
          batch.textSnapshotRefs,
        ),
      )
    }
  }
  const snapshot = probeSuiteSnapshot(ROOT)
  const suite = await derivedSuiteManifest(snapshot, ROOT)
  const resultsById = new Map(batch.results.map((entry) => [entry.featureId, entry]))
  const fullResults = suite.catalogIds.map(
    (featureId) =>
      resultsById.get(featureId) ?? {
        featureId,
        status: "probe-todo" as const,
        attempt: { scope: "none" as const },
        tests: [],
        reason: "Required callback has not started",
      },
  )
  const fullSubject = {
    kind: "term" as const,
    id: subject.id,
    version: subject.version,
    os: "linux" as const,
    osVersion: "6.12.0",
    outerTerminal: null,
    mux: null,
    config: "default",
    permissions: null,
  }
  const runDoc = {
    schemaVersion: 4 as const,
    source: { kind: "live" as const },
    runId: RUN_ID,
    suiteId: suite.probeHash,
    probeHash: suite.probeHash,
    sourceRevision: "a".repeat(40),
    intendedSubject: fullSubject,
    subject: fullSubject,
    identity: "verified" as const,
    measuredAt: "2026-12-31T19:00:00.000Z",
    origin: { kind: "collector" as const },
    rawReplies: batch.rawReplies,
    assertions: batch.assertions,
    screenshotRefs: batch.screenshotRefs,
    results: fullResults,
  }
  const parsed = parseRun(
    "piece56-wezterm-zones.json",
    JSON.stringify(runDoc),
    suite.catalogIds,
    new Map([[suite.probeHash, suite]]),
  )
  return { parsed, observations }
}

interface FakeWezTermOptions {
  readonly dSwitchesToOutput?: boolean
  readonly zChangesZone?: boolean
  readonly cFails?: boolean
  readonly aFails?: boolean
  readonly bFailsAtRowAndCol?: { readonly row: number; readonly minCol: number }
  readonly pFailsOnRow?: number
  readonly wrongPaneId?: number
  readonly physicalTop?: number
}

/**
 * Typed stand-in for WezTerm's cell semantic-zone state (performer.rs:867-908, line.rs:426-476,
 * terminalstate/mod.rs:2831-2874, pane.rs:306-363).
 */
function createFakeWezTermPane(opts: FakeWezTermOptions = {}) {
  const cols = 80
  const rows = 24
  const physicalTop = opts.physicalTop ?? 12
  let cursorRow = 0
  let cursorCol = 0
  let pen: WezTermZoneKind = "Output"
  let title = "initial-wezterm-title"
  let cells: Array<Array<{ ch: string; kind: WezTermZoneKind }>> = []

  const clearScreen = () => {
    cells = Array.from({ length: rows }, () =>
      Array.from({ length: cols }, () => ({ ch: " ", kind: "Output" as WezTermZoneKind })),
    )
  }
  clearScreen()

  const feed = (chunk: string) => {
    let i = 0
    while (i < chunk.length) {
      if (chunk[i] === "\x1b" && chunk[i + 1] === "[") {
        const end = chunk.slice(i + 2).search(/[A-Za-z]/)
        if (end >= 0) {
          const params = chunk.slice(i + 2, i + 2 + end)
          const final = chunk[i + 2 + end]
          if (final === "J" && params === "2") {
            clearScreen()
          } else if (final === "H") {
            const [rStr, cStr] = params.split(";")
            cursorRow = Math.max(0, (rStr ? Number(rStr) : 1) - 1)
            cursorCol = Math.max(0, (cStr ? Number(cStr) : 1) - 1)
          }
          i += end + 3
          continue
        }
      }
      if (chunk[i] === "\x1b" && chunk[i + 1] === "]") {
        const st = chunk.indexOf("\x1b\\", i + 2)
        if (st >= 0) {
          const body = chunk.slice(i + 2, st)
          if (body.startsWith("2;")) {
            title = body.slice(2)
          } else if (body === "133;A") {
            if (cursorCol !== 0) {
              cursorRow = Math.min(rows - 1, cursorRow + 1)
              cursorCol = 0
            }
            if (!opts.aFails) {
              pen = "Prompt"
            }
          } else if (body === "133;P") {
            if (opts.pFailsOnRow !== cursorRow) {
              pen = "Prompt"
            }
          } else if (body === "133;B") {
            const failB =
              opts.bFailsAtRowAndCol !== undefined &&
              opts.bFailsAtRowAndCol.row === cursorRow &&
              cursorCol >= opts.bFailsAtRowAndCol.minCol
            if (!failB) {
              pen = "Input"
            }
          } else if (body === "133;C") {
            if (!opts.cFails) {
              pen = "Output"
            }
          } else if (body.startsWith("133;D")) {
            if (opts.dSwitchesToOutput) {
              pen = "Output"
            }
          } else if (body === "133;Z") {
            if (opts.zChangesZone) {
              pen = pen === "Output" ? "Prompt" : "Output"
            }
          }
          i = st + 2
          continue
        }
      }
      if (cursorRow >= 0 && cursorRow < rows && cursorCol >= 0 && cursorCol < cols) {
        cells[cursorRow]![cursorCol] = { ch: chunk[i]!, kind: pen }
        cursorCol++
      }
      i++
    }
  }

  const computeZones = (): WezTermZone[] => {
    const zones: WezTermZone[] = []
    let current: {
      start_x: number
      start_y: number
      end_x: number
      end_y: number
      semantic_type: WezTermZoneKind
    } | null = null
    for (let r = 0; r < rows; r++) {
      const line = cells[r]!
      let lastNonBlank = line.length - 1
      let sawNonBlank = false
      for (let x = 0; x < line.length; x++) {
        if (line[x]!.ch !== " " || line[x]!.kind !== "Output") {
          lastNonBlank = x
          sawNonBlank = true
        }
      }
      const limit = sawNonBlank ? lastNonBlank : line.length - 1
      const stableY = physicalTop + r
      const lineRanges: Array<{ start: number; end: number; kind: WezTermZoneKind }> = []
      for (let x = 0; x <= limit; x++) {
        const kind = line[x]!.kind
        const last = lineRanges[lineRanges.length - 1]
        if (!last || last.kind !== kind) {
          lineRanges.push({ start: x, end: x, kind })
        } else {
          last.end = x
        }
      }
      for (const range of lineRanges) {
        if (!current || current.semantic_type !== range.kind) {
          if (current) zones.push(current)
          current = {
            start_x: range.start,
            start_y: stableY,
            end_x: range.end,
            end_y: stableY,
            semantic_type: range.kind,
          }
        } else {
          current.end_x = range.end
          current.end_y = stableY
        }
      }
    }
    if (current) zones.push(current)
    return zones
  }

  const zoneAt = (zones: readonly WezTermZone[], x: number, y: number): WezTermZone | undefined =>
    zones.find((z) => {
      if (y < z.start_y || y > z.end_y) return false
      if (y === z.start_y && x < z.start_x) return false
      if (y === z.end_y && x > z.end_x) return false
      return true
    })

  const client: WezTermZonesClient = {
    paneId: 7,
    async requestSnapshot(nonce: string, points: readonly WezTermZonePoint[]): Promise<WezTermZoneSnapshot> {
      const zones = computeZones()
      const at: WezTermZonePointReading[] = points.map((pt) => {
        const stableY = physicalTop + pt.row
        const found = zoneAt(zones, pt.x, stableY)
        return {
          x: pt.x,
          row: pt.row,
          stable_y: stableY,
          ...(found ? { zone: found } : {}),
        }
      })
      const snapshot: WezTermZoneSnapshot = {
        nonce,
        pane_id: opts.wrongPaneId ?? 7,
        title,
        dimensions: { cols, viewport_rows: rows, physical_top: physicalTop },
        zones,
        at,
      }
      if (snapshot.pane_id !== client.paneId) {
        throw new Error(`WezTerm zone snapshot pane_id ${snapshot.pane_id} != own pane ${client.paneId}`)
      }
      return snapshot
    },
  }

  return { feed, client, getTitle: () => title }
}

const VALID_LUA_CONFIG = `local wezterm = require "wezterm"\nreturn {}\n`
const VALID_LUA_SHA = createHash("sha256").update(VALID_LUA_CONFIG, "utf8").digest("hex")

describe("Piece 56A: WezTerm 0-unstable-2026-12-10 semantic zones (6 rows)", () => {
  it("removes old Untestable (no way) entries for 0-unstable-2026-12-10 only and keeps older builds intact", () => {
    const missingBus = {
      observedAt: "2026-12-31T19:00:00.000Z",
      address: "absent" as const,
      socket: { path: "/fixture/bus", outcome: "absent" as const, code: "ENOENT" },
    }
    const current = appSemanticDeclarations(
      { kind: "term", id: "wezterm", version: WEZTERM_ZONES_VERSION, os: "linux" },
      missingBus,
      reviewedEntries,
    )
    for (const fid of WEZTERM_ZONES_FEATURES) {
      expect(current[fid]).toBeUndefined()
      expect(
        declarations.find(
          (entry) =>
            entry.id === "wezterm" &&
            entry.version === WEZTERM_ZONES_VERSION &&
            entry.featureId === fid &&
            entry.reader === "wezterm-zones",
        ),
      ).toBeDefined()
    }
    expect(Object.keys(current).sort()).toEqual(["extensions.notifications", "extensions.osc777-notify"])

    for (const older of ["0-unstable-2026-11-08", "0-unstable-2026-11-20"]) {
      const prev = appSemanticDeclarations(
        { kind: "term", id: "wezterm", version: older, os: "linux" },
        missingBus,
        reviewedEntries,
      )
      for (const fid of WEZTERM_ZONES_FEATURES) {
        expect(prev[fid]).toContain("Untestable (no way)")
      }
    }
  })

  it("verifies return {} config from linux-container-run.sh + SHA-256 and rejects non-default options or mismatched digest", () => {
    const dir = mkdtempSync(join(tmpdir(), "wezterm-zones-cfg-"))
    try {
      const launcher = join(ROOT, "scripts", "linux-container-run.sh")
      const luaPath = join(dir, "wezterm-config.lua")
      execFileSync(
        "bash",
        [
          "-euo",
          "pipefail",
          "-c",
          `source <(sed -n '/^write_wezterm_zones_config()/,/^}/p' "$1"); write_wezterm_zones_config "$2"`,
          "_",
          launcher,
          luaPath,
        ],
        { encoding: "utf8" },
      )
      const luaText = readFileSync(luaPath, "utf8")
      const sha = createHash("sha256").update(luaText, "utf8").digest("hex")
      const proof = verifyWezTermZonesConfig({ configPath: luaPath, expectedSha256: sha })
      expect(proof).toEqual({ configFile: "wezterm-config.lua", configSha256: sha })

      // The launcher's own function: only a direct run of the zone rows leaves the keyboard setting out.
      const declJson = readFileSync(join(ROOT, "packages", "admin", "src", "non-default-settings.json"), "utf8")
      const weztermDecl = JSON.stringify((JSON.parse(declJson) as Record<string, unknown>).wezterm)
      const runHostFilter = (probeIdsJson: string, mux = "") =>
        execFileSync(
          "bash",
          [
            "-euo",
            "pipefail",
            "-c",
            `source <(sed -n '/^wezterm_setting_declaration()/,/^}/p' "$1"); wezterm_setting_declaration "$2" "$3" "$4"`,
            "_",
            launcher,
            weztermDecl,
            probeIdsJson,
            mux,
          ],
          { encoding: "utf8" },
        ).trim()
      expect(runHostFilter(JSON.stringify(WEZTERM_ZONES_FEATURES))).toBe("")
      expect(runHostFilter(JSON.stringify(["extensions.osc133-a", "sgr.bold"]))).toBe("")
      expect(runHostFilter(JSON.stringify(["extensions.osc133-a", "extensions.kitty-keyboard"]))).toBe(weztermDecl)
      expect(runHostFilter(JSON.stringify(["extensions.kitty-keyboard"]))).toBe(weztermDecl)
      expect(runHostFilter("null")).toBe(weztermDecl)
      expect(runHostFilter(JSON.stringify(WEZTERM_ZONES_FEATURES), "tmux")).toBe(weztermDecl)
      // Run 217 is the image runs' control: its start file must stay the one the WezTerm around a multiplexer gets.
      const images = JSON.stringify(["extensions.iterm2-images", "extensions.sixel", "sgr.hidden"])
      expect(runHostFilter(images)).toBe(runHostFilter(images, "zellij"))
      expect(runHostFilter(images)).toBe(weztermDecl)

      // Rejects non-empty option table.
      const nonEmptyPath = join(dir, "non-empty.lua")
      const nonEmptyText = `return { enable_kitty_keyboard = true }\n`
      const nonEmptySha = createHash("sha256").update(nonEmptyText, "utf8").digest("hex")
      writeFileSync(nonEmptyPath, nonEmptyText, "utf8")
      expect(() => verifyWezTermZonesConfig({ configPath: nonEmptyPath, expectedSha256: nonEmptySha })).toThrow(
        /return \{\}/,
      )

      // Rejects active nonDefaultSetting.
      expect(() =>
        verifyWezTermZonesConfig({
          configPath: luaPath,
          expectedSha256: sha,
          nonDefaultSetting: '{"setting":"enable_kitty_keyboard","value":"true"}',
        }),
      ).toThrow(/non-default setting/)

      // Rejects SHA-256 mismatch.
      expect(() => verifyWezTermZonesConfig({ configPath: luaPath, expectedSha256: "0".repeat(64) })).toThrow(
        /SHA-256 mismatch/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("file client exchanges atomic request/response JSON and normalizes Lua empty tables {}", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wezterm-zones-ipc-"))
    try {
      const client = createFileWezTermZonesClient({ dir, paneId: 3, timeoutMs: 1000, pollIntervalMs: 5 })
      const responder = setInterval(() => {
        try {
          const req = JSON.parse(readFileSync(join(dir, "request.json"), "utf8")) as {
            nonce: string
            pane_id: number
            points: WezTermZonePoint[]
          }
          const tmp = join(dir, "response.json.tmp")
          writeFileSync(
            tmp,
            JSON.stringify({
              nonce: req.nonce,
              pane_id: req.pane_id,
              title: "fence-ok",
              dimensions: { cols: 80, viewport_rows: 24, physical_top: 0 },
              zones: {},
              at: {},
            }),
            "utf8",
          )
          renameSync(tmp, join(dir, "response.json"))
        } catch {
          // Request not written yet.
        }
      }, 5)
      try {
        const snap = await client.requestSnapshot("n-1", [])
        expect(snap.pane_id).toBe(3)
        expect(snap.zones).toEqual([])
        expect(snap.at).toEqual([])
        expect(parseWezTermZoneSnapshot(snap)).toEqual(snap)
      } finally {
        clearInterval(responder)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("real-caller runProbeBatch: delivered WezTerm grades A/B/C/P Yes, D No, semantic-prompts No with partial-support note (passing parseObservation + parseRun)", async () => {
    const fake = createFakeWezTermPane({ dSwitchesToOutput: false })
    const subject = { kind: "term" as const, id: "wezterm", version: WEZTERM_ZONES_VERSION, os: "linux" as const }
    const ids = [...WEZTERM_ZONES_FEATURES]
    const batch = await runProbeBatch({
      ids,
      subject,
      askReader: true,
      ownedTerminal: ownedWezTermTerminal((featureId, write) =>
        readWezTermZones({
          featureId: featureId as WezTermZonesFeature,
          runId: RUN_ID,
          write: (text) => {
            write(text)
            fake.feed(text)
          },
          configProof: { configFile: "wezterm-config.lua", configSha256: VALID_LUA_SHA },
          client: fake.client,
          timeoutMs: 500,
          pollIntervalMs: 1,
        }),
      ),
    })

    const byId = new Map<string, ProbeResult>(batch.results.map((r) => [r.featureId, r]))
    expect(byId.get("extensions.osc133-a")?.status).toBe("supported")
    expect(byId.get("extensions.osc133-b")?.status).toBe("supported")
    expect(byId.get("extensions.osc133-c")?.status).toBe("supported")
    expect(byId.get("extensions.osc133-p")?.status).toBe("supported")
    expect(byId.get("extensions.osc133-d")?.status).toBe("unsupported")
    expect(byId.get("extensions.semantic-prompts")?.status).toBe("unsupported")
    const expectedSetNote =
      "WezTerm reads the marks for the prompt, the input and the output (A, B, C), but not the one for the end of a command (D)."
    expect(byId.get("extensions.semantic-prompts")?.reason).toBe(expectedSetNote)
    expect(fake.getTitle()).toBe("initial-wezterm-title")

    const { parsed, observations } = await verifyBatchThroughRunParser(subject, batch, ids)
    for (const fid of ["extensions.osc133-a", "extensions.osc133-b", "extensions.osc133-c", "extensions.osc133-p"]) {
      expect(parsed.results?.find((r) => r.featureId === fid)?.status).toBe("supported")
      expect(observations.get(fid)?.outcome).toBe("supported")
    }
    expect(parsed.results?.find((r) => r.featureId === "extensions.osc133-d")?.status).toBe("unsupported")
    expect(observations.get("extensions.osc133-d")?.outcome).toBe("unsupported")
    expect(observations.get("extensions.osc133-d")?.note).toContain("stayed Input")
    expect(observations.get("extensions.osc133-d")?.note).toContain(VALID_LUA_SHA)
    expect(parsed.results?.find((r) => r.featureId === "extensions.semantic-prompts")?.status).toBe("unsupported")
    expect(observations.get("extensions.semantic-prompts")?.outcome).toBe("unsupported")
    expect(observations.get("extensions.semantic-prompts")?.note).toBe(expectedSetNote)

    // Per-mark outcomes and D's own same-reading OSC 133;C control remain in the saved reading.
    const rawSet = JSON.parse(batch.rawReplies["extensions.semantic-prompts.callbackResponse"]!) as {
      target: { before: string; after: string; expected: string }
      detail: {
        outcomes: Record<string, string>
        marks: {
          d: {
            target: { before: string; after: string; expected: string }
            handled: { before: string; after: string; expected: string }
          }
        }
      }
    }
    expect(rawSet.detail.outcomes).toEqual({ a: "yes", b: "yes", c: "yes", d: "no" })
    // The No stands on D's own readings; the record never says "no" for a mark that was read.
    expect(rawSet.target).toEqual(rawSet.detail.marks.d.target)
    expect(rawSet.target.after).toBe(rawSet.target.before)
    expect(rawSet.detail.marks.d.handled.after).toBe(rawSet.detail.marks.d.handled.expected)
    expect(rawSet.detail.marks.d.handled.before).not.toBe(rawSet.detail.marks.d.handled.expected)
  })

  it("keeps semantic-prompts open when any mark in the set is undecided even if another mark is No", async () => {
    const fake = createFakeWezTermPane({ dSwitchesToOutput: false, bFailsAtRowAndCol: { row: 5, minCol: 4 } })
    const subject = { kind: "term" as const, id: "wezterm", version: WEZTERM_ZONES_VERSION, os: "linux" as const }
    const batch = await runProbeBatch({
      ids: ["extensions.semantic-prompts"],
      subject,
      askReader: true,
      ownedTerminal: ownedWezTermTerminal((featureId, write) =>
        readWezTermZones({
          featureId: featureId as WezTermZonesFeature,
          runId: RUN_ID,
          write: (text) => {
            write(text)
            fake.feed(text)
          },
          configProof: { configFile: "wezterm-config.lua", configSha256: VALID_LUA_SHA },
          client: fake.client,
          timeoutMs: 500,
          pollIntervalMs: 1,
        }),
      ),
    })
    const result = batch.results.find((entry) => entry.featureId === "extensions.semantic-prompts")!
    expect(result.status).toBe("probe-todo")
    expect(result.reason).toContain("OSC 133 A was yes, B was open, C was yes, and D was no")
    const { parsed } = await verifyBatchThroughRunParser(subject, batch, ["extensions.semantic-prompts"])
    expect(parsed.results?.find((r) => r.featureId === "extensions.semantic-prompts")?.status).toBe("probe-todo")
  })

  it("real-caller runProbeBatch: when D also switches Input -> Output, D and semantic-prompts both grade Yes (passing parseObservation + parseRun)", async () => {
    const fake = createFakeWezTermPane({ dSwitchesToOutput: true })
    const subject = { kind: "term" as const, id: "wezterm", version: WEZTERM_ZONES_VERSION, os: "linux" as const }
    const ids = ["extensions.osc133-d", "extensions.semantic-prompts"] as const
    const batch = await runProbeBatch({
      ids: [...ids],
      subject,
      askReader: true,
      ownedTerminal: ownedWezTermTerminal((featureId, write) =>
        readWezTermZones({
          featureId: featureId as WezTermZonesFeature,
          runId: RUN_ID,
          write: (text) => {
            write(text)
            fake.feed(text)
          },
          configProof: { configFile: "wezterm-config.lua", configSha256: VALID_LUA_SHA },
          client: fake.client,
          timeoutMs: 500,
          pollIntervalMs: 1,
        }),
      ),
    })
    const { parsed, observations } = await verifyBatchThroughRunParser(subject, batch, ids)
    expect(parsed.results?.find((r) => r.featureId === "extensions.osc133-d")?.status).toBe("supported")
    expect(observations.get("extensions.osc133-d")?.outcome).toBe("supported")
    expect(parsed.results?.find((r) => r.featureId === "extensions.semantic-prompts")?.status).toBe("supported")
    expect(observations.get("extensions.semantic-prompts")?.outcome).toBe("supported")
  })

  it("keeps rows open/invalid when 133;Z disturbs zones, 133;C control fails, pane_id mismatches, or only one place works", async () => {
    const subject = { kind: "term" as const, id: "wezterm", version: WEZTERM_ZONES_VERSION, os: "linux" as const }
    const runOne = async (featureId: WezTermZonesFeature, opts: FakeWezTermOptions) => {
      const fake = createFakeWezTermPane(opts)
      const batch = await runProbeBatch({
        ids: [featureId],
        subject,
        askReader: true,
        ownedTerminal: ownedWezTermTerminal((fid, write) =>
          readWezTermZones({
            featureId: fid as WezTermZonesFeature,
            runId: RUN_ID,
            write: (text) => {
              write(text)
              fake.feed(text)
            },
            configProof: { configFile: "wezterm-config.lua", configSha256: VALID_LUA_SHA },
            client: fake.client,
            timeoutMs: 500,
            pollIntervalMs: 1,
          }),
        ),
      })
      return batch.results.find((entry) => entry.featureId === featureId)!
    }

    const zDisturbed = await runOne("extensions.osc133-p", { zChangesZone: true })
    expect(zDisturbed.status).not.toBe("supported")
    expect(zDisturbed.status).not.toBe("unsupported")

    const cFailed = await runOne("extensions.osc133-d", { cFails: true })
    expect(cFailed.status).not.toBe("supported")
    expect(cFailed.status).not.toBe("unsupported")

    const onePlaceOnly = await runOne("extensions.osc133-p", { pFailsOnRow: 5 })
    expect(onePlaceOnly.status).toBe("probe-todo")

    const wrongPaneFake = createFakeWezTermPane({ wrongPaneId: 99 })
    await expect(
      readWezTermZones({
        featureId: "extensions.osc133-a",
        runId: RUN_ID,
        write: (text) => wrongPaneFake.feed(text),
        configProof: { configFile: "wezterm-config.lua", configSha256: VALID_LUA_SHA },
        client: wrongPaneFake.client,
        timeoutMs: 500,
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow(/pane_id 99 != own pane 7/)
  })
})
