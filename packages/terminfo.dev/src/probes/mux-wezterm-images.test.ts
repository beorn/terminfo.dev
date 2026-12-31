/**
 * @failure Through the real app batch caller (`runProbeBatch`), multiplexer image negatives inside WezTerm
 *   (`extensions.iterm2-images` in tmux/Screen/Zellij/Herdr, `extensions.sixel` in Herdr) either stay demoted
 *   when all four conditions hold, OR grade Unsupported when any safeguard fails: outer "wezterm" alone without
 *   a stored control run id, mismatched WezTerm version or start-settings hash, missing feature in the control run,
 *   non-WezTerm outer terminal (e.g. Kitty), missing ordinary SGR colour control change, or blue image disagreeing
 *   with red (#34529 Piece 43 Step 1).
 * @level l1
 * @consumer The real app batch collector (`runProbeBatch`) and `finalizeVisualResult`.
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { OuterImageControlRun } from "@terminfo/probe-defs"
import * as terminalOwnership from "../owned-terminal.ts"
import { readOuterImageControlRecord, runProbeBatch } from "./unified.ts"

const launcherScript = fileURLToPath(new URL("../../../../scripts/linux-container-run.sh", import.meta.url))

const originalWrite = process.stdout.write
const geometry = { cellWidth: 8, cellHeight: 16, textWidth: 640, textHeight: 384 }
const WEZTERM_VERSION = "0-unstable-2026-12-10"
const WEZTERM_CONFIG_HASH = createHash("sha256").update("return {}\n").digest("hex")
const CONTROL_RUN_ID = "wezterm-control-run-20261231"

const VALID_CONTROL: OuterImageControlRun = {
  terminalId: "wezterm",
  version: WEZTERM_VERSION,
  configSha256: WEZTERM_CONFIG_HASH,
  controlRunId: CONTROL_RUN_ID,
  supportedFeatures: ["extensions.iterm2-images", "extensions.sixel"],
}

afterEach(() => {
  process.stdout.write = originalWrite
  process.stdin.removeAllListeners("data")
  vi.restoreAllMocks()
})

function ownedGeometry(rows = 24, cols = 80) {
  const measured = {
    status: "measured" as const,
    at: "2026-12-31T08:00:00.000Z",
    rows,
    cols,
    stdout: `${rows} ${cols}\n`,
    stderr: "",
    source: "stty size on a /proc/self/fd reopen of the verified output device" as const,
  }
  return {
    geometrySource: measured.source,
    geometryAtGrant: measured,
    summary: "{}",
    readGeometry: async () => measured,
    dispose: async () => {},
  }
}

function digestOf(tag: string) {
  return `sha256:${createHash("sha256").update(tag).digest("hex")}`
}

function solidRendering(hex: string) {
  return {
    background: hex,
    inkColour: hex,
    inkCount: 0,
    pixelCount: 128,
    inkCoverage: 0,
    contrast: 0,
    maskDigest: digestOf(`mask:${hex}`),
  }
}

interface ImageSimOptions {
  readonly featureId: "extensions.iterm2-images" | "extensions.sixel"
  readonly subjectKind?: "mux" | "term"
  readonly subjectId?: string
  readonly outerTerminal?: string | null
  readonly outerImageControl?: OuterImageControlRun
  readonly outerImageControlRecordPath?: string
  readonly outerVersion?: string
  readonly outerConfigSha256?: string
  readonly redMode?: "unchanged" | "bytes-as-text" | "supported"
  readonly blueMode?: "unchanged" | "bytes-as-text" | "supported"
  readonly collapseBlueExpected?: boolean
  readonly collapseRedExpected?: boolean
  readonly sixelDa1?: string
}

async function runImageBatch(options: ImageSimOptions) {
  vi.spyOn(terminalOwnership, "ownedTerminalVerifiedFor").mockReturnValue(true)
  const subjectKind = options.subjectKind ?? "mux"
  const subjectId = options.subjectId ?? "herdr"
  const redMode = options.redMode ?? "unchanged"
  const blueMode = options.blueMode ?? "unchanged"
  const da1 = options.sixelDa1 ?? "\x1b[?62;22c"

  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = Buffer.from(chunk).toString("utf8")
    if (text.includes("\x1b[c")) {
      queueMicrotask(() => {
        process.stdin.emit("data", Buffer.from(da1))
      })
    }
    return true
  }) as typeof process.stdout.write

  let witnessTick = 0
  return runProbeBatch({
    ids: [options.featureId],
    ownedTerminal: ownedGeometry(),
    subject: {
      kind: subjectKind,
      id: subjectId,
      os: "linux",
      version: subjectId === "wezterm" ? WEZTERM_VERSION : "0.9.5",
      ...(subjectKind === "mux" ? { outerTerminal: options.outerTerminal ?? "wezterm" } : {}),
    },
    ...(options.outerImageControl ? { outerImageControl: options.outerImageControl } : {}),
    ...(options.outerImageControlRecordPath
      ? { outerImageControlRecordPath: options.outerImageControlRecordPath }
      : {}),
    ...(options.outerVersion !== undefined ? { outerVersion: options.outerVersion } : {}),
    ...(options.outerConfigSha256 !== undefined ? { outerConfigSha256: options.outerConfigSha256 } : {}),
    prepareCapture: async ({ source }) => {
      source.captureGeometry = { geometry, source: "measured by complete raster calibration" }
      if (subjectKind === "mux") {
        source.insideMultiplexer = true
        if (subjectId === "tmux" || subjectId === "screen") source.mux = subjectId
      }
    },
    capture: async ({ role, label, region }) => {
      const isBlue = label.includes("second image (blue)")
      const mode = isBlue ? blueMode : redMode
      const isWitness =
        label.includes("—") ||
        (region !== undefined &&
          region.top === region.bottom &&
          region.left === region.right &&
          label.endsWith("baseline"))
      const rect = region
        ? {
            x: (region.left - 1) * geometry.cellWidth,
            y: (region.top - 1) * geometry.cellHeight,
            width: (region.right - region.left + 1) * geometry.cellWidth,
            height: (region.bottom - region.top + 1) * geometry.cellHeight,
          }
        : { x: 0, y: 0, width: geometry.cellWidth, height: geometry.cellHeight }

      let color = "#212734"
      let tag = label
      if (label.endsWith(": capture stability 1") || label.endsWith(": capture stability 2")) {
        tag = isBlue ? "stable-blue" : "stable-red"
      } else if (isWitness || label.includes("witness")) {
        witnessTick += 1
        tag = `witness-${witnessTick}`
      } else if (label.endsWith(": pre-edit seed")) {
        color = "#212734"
        tag = "seed"
      } else if (label.endsWith(": expected frame")) {
        const collapsed = isBlue ? options.collapseBlueExpected : options.collapseRedExpected
        color = collapsed ? "#212734" : isBlue ? "#0000ff" : "#ff0000"
        tag = collapsed ? "seed" : isBlue ? "expected-blue" : "expected-red"
      } else if (label.endsWith(": ignored-attribute frame")) {
        color = "#212734"
        tag = isBlue ? "ignored-blue" : "ignored-red"
      } else if (label.endsWith(": post-sequence target")) {
        if (mode === "supported") {
          color = isBlue ? "#0000ff" : "#ff0000"
          tag = isBlue ? "expected-blue" : "expected-red"
        } else if (mode === "bytes-as-text") {
          color = "#212734"
          tag = isBlue ? "ignored-blue" : "ignored-red"
        } else {
          color = "#212734"
          tag = "seed"
        }
      } else {
        witnessTick += 1
        tag = `other-${witnessTick}`
      }

      const regionDigest = digestOf(`region:${tag}`)
      const pixelsDigest = digestOf(`whole:${tag}`)
      return {
        frame: {
          kind: "pixels" as const,
          role,
          label,
          capturedAt: Date.now(),
          ref: digestOf(`ref:${tag}:${witnessTick}`),
          pixelsDigest,
          regionDigest,
          regionRectangle: rect,
          rendering: solidRendering(color),
        },
        bytes: Buffer.from("png"),
      }
    },
  })
}

describe("Piece 43 Step 1: mux image negatives with WezTerm outside (5 rows)", () => {
  test.each([
    ["tmux", "extensions.iterm2-images"],
    ["screen", "extensions.iterm2-images"],
    ["zellij", "extensions.iterm2-images"],
    ["herdr", "extensions.iterm2-images"],
    ["herdr", "extensions.sixel"],
  ] as const)(
    "%s %s inside WezTerm grades Unsupported when control run id, version, config hash, SGR color control, and red+blue negative all hold",
    async (muxId, featureId) => {
      const batch = await runImageBatch({
        featureId,
        subjectId: muxId,
        outerTerminal: "wezterm",
        outerImageControl: VALID_CONTROL,
        outerVersion: WEZTERM_VERSION,
        outerConfigSha256: WEZTERM_CONFIG_HASH,
      })
      const result = batch.results.find((entry) => entry.featureId === featureId)
      expect(result?.status).toBe("unsupported")
      expect(result?.reason).toContain(CONTROL_RUN_ID)
      expect(result?.reason).toContain(WEZTERM_VERSION)
      expect(result?.reason).toContain(WEZTERM_CONFIG_HASH.slice(0, 12))
      const raw = JSON.parse(batch.rawReplies[`${featureId}.callbackResponse`]!)
      expect(raw.muxImageNegative).toMatchObject({
        ordinaryColorControlSeen: true,
        red: "unchanged",
        blue: "unchanged",
      })
      const labels = batch.observations.find((o) => o.featureId === featureId)?.frames?.map((f) => f.label) ?? []
      expect(labels).toContain(`${featureId}: post-sequence target`)
      expect(labels).toContain(`${featureId}: second image (blue): post-sequence target`)
    },
  )

  test("bytes-as-text on BOTH red and blue grades Unsupported on a mux", async () => {
    const batch = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectId: "screen",
      outerTerminal: "wezterm",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      redMode: "bytes-as-text",
      blueMode: "bytes-as-text",
    })
    expect(batch.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).toBe("unsupported")
  })

  test("safeguard 1: outerTerminal='wezterm' ALONE without a stored controlRunId stays demoted (probe-todo)", async () => {
    const noControl = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectId: "tmux",
      outerTerminal: "wezterm",
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(noControl.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).toBe("probe-todo")

    const blankRunId = await runImageBatch({
      featureId: "extensions.sixel",
      subjectId: "herdr",
      outerTerminal: "wezterm",
      outerImageControl: { ...VALID_CONTROL, controlRunId: "" },
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(blankRunId.results.find((entry) => entry.featureId === "extensions.sixel")?.status).toBe("probe-todo")
  })

  test("safeguard 2: mismatched WezTerm version or start-settings hash stays demoted (probe-todo)", async () => {
    const wrongVersion = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectId: "zellij",
      outerTerminal: "wezterm",
      outerImageControl: VALID_CONTROL,
      outerVersion: "0-unstable-2026-11-20",
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(wrongVersion.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).toBe(
      "probe-todo",
    )

    const wrongConfigHash = await runImageBatch({
      featureId: "extensions.sixel",
      subjectId: "herdr",
      outerTerminal: "wezterm",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: "f".repeat(64),
    })
    expect(wrongConfigHash.results.find((entry) => entry.featureId === "extensions.sixel")?.status).toBe("probe-todo")
  })

  test("safeguard 3: control run lacking that specific feature stays demoted (probe-todo)", async () => {
    const onlySixelControl = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectId: "herdr",
      outerTerminal: "wezterm",
      outerImageControl: { ...VALID_CONTROL, supportedFeatures: ["extensions.sixel"] },
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    expect(onlySixelControl.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).toBe(
      "probe-todo",
    )
  })

  test("safeguard 4: non-WezTerm outer terminal (Kitty) stays demoted even if control object is supplied", async () => {
    const inKitty = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectId: "tmux",
      outerTerminal: "kitty",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
    })
    const res = inKitty.results.find((entry) => entry.featureId === "extensions.iterm2-images")
    expect(res?.status).toBe("probe-todo")
    expect(res?.reason).toContain("kitty")
  })

  test("safeguard 5: red unchanged or bytes-as-text when blue paints image (or disagrees) stays Open (never Unsupported)", async () => {
    const blueDrawsAfterUnchanged = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectId: "tmux",
      outerTerminal: "wezterm",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      redMode: "unchanged",
      blueMode: "supported",
    })
    const res1 = blueDrawsAfterUnchanged.results.find((entry) => entry.featureId === "extensions.iterm2-images")
    expect(res1?.status).not.toBe("unsupported")
    expect(res1?.status).not.toBe("supported")

    const blueDrawsAfterBytesAsText = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectId: "screen",
      outerTerminal: "wezterm",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      redMode: "bytes-as-text",
      blueMode: "supported",
    })
    const res2 = blueDrawsAfterBytesAsText.results.find((entry) => entry.featureId === "extensions.iterm2-images")
    expect(res2?.status).not.toBe("unsupported")
    expect(res2?.status).not.toBe("supported")
  })

  test("safeguard 6: ordinary SGR colour control failing on red or blue stays Open (never Unsupported)", async () => {
    const blueColorCollapsed = await runImageBatch({
      featureId: "extensions.sixel",
      subjectId: "herdr",
      outerTerminal: "wezterm",
      outerImageControl: VALID_CONTROL,
      outerVersion: WEZTERM_VERSION,
      outerConfigSha256: WEZTERM_CONFIG_HASH,
      collapseBlueExpected: true,
    })
    const res = blueColorCollapsed.results.find((entry) => entry.featureId === "extensions.sixel")
    expect(res?.status).not.toBe("unsupported")
    expect(res?.status).not.toBe("supported")
  })

  test("direct WezTerm control run proves BOTH red and blue images, and stays Open if blue fails", async () => {
    const bothPass = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectKind: "term",
      subjectId: "wezterm",
      redMode: "supported",
      blueMode: "supported",
    })
    expect(bothPass.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).toBe("supported")
    const raw = JSON.parse(bothPass.rawReplies["extensions.iterm2-images.callbackResponse"]!)
    expect(raw.bothColorsVerified).toBe(true)

    const blueFails = await runImageBatch({
      featureId: "extensions.iterm2-images",
      subjectKind: "term",
      subjectId: "wezterm",
      redMode: "supported",
      blueMode: "unchanged",
    })
    expect(blueFails.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).not.toBe(
      "supported",
    )
  })

  test("single stored control-run path via scripts/linux-container-run.sh: extracts id, version, config hash, and both-colors rows with zero fallback", async () => {
    const dir = mkdtempSync(join(tmpdir(), "terminfo-step1-control-"))
    const launchEvidence = "return { enable_kitty_keyboard = true }\n"
    const expectedSha = createHash("sha256").update(launchEvidence).digest("hex")
    const extractFrom = (name: string, payload: unknown): string => {
      const src = join(dir, `${name}.run.json`)
      const out = join(dir, `${name}.control.json`)
      writeFileSync(src, JSON.stringify(payload))
      const res = spawnSync(
        "bash",
        ["-c", 'source "$1"; extract_outer_image_control_record "$2" "$3"', "_", launcherScript, src, out],
        { encoding: "utf8" },
      )
      expect(res.status, res.stderr).toBe(0)
      return out
    }
    try {
      // 1) Valid direct WezTerm control run proving BOTH red and blue images -> lifts demotion through runProbeBatch
      const validOut = extractFrom("valid", {
        runId: "wezterm-stored-control-1234",
        subject: { kind: "term", id: "wezterm", version: WEZTERM_VERSION, outerTerminal: null, mux: null },
        nonDefaultSetting: { setting: "enable_kitty_keyboard", value: "true", launchEvidence },
        results: [
          { featureId: "extensions.iterm2-images", status: "supported" },
          { featureId: "extensions.sixel", status: "supported" },
        ],
        rawReplies: {
          "extensions.iterm2-images.callbackResponse": JSON.stringify({ bothColorsVerified: true }),
          "extensions.sixel.callbackResponse": JSON.stringify({ bothColorsVerified: true }),
        },
      })
      const parsedValid = readOuterImageControlRecord(validOut)
      expect(parsedValid).toEqual({
        terminalId: "wezterm",
        controlRunId: "wezterm-stored-control-1234",
        version: WEZTERM_VERSION,
        configSha256: expectedSha,
        supportedFeatures: ["extensions.iterm2-images", "extensions.sixel"],
      })
      const lifted = await runImageBatch({
        featureId: "extensions.iterm2-images",
        subjectId: "tmux",
        outerTerminal: "wezterm",
        outerImageControlRecordPath: validOut,
        outerVersion: WEZTERM_VERSION,
        outerConfigSha256: expectedSha,
      })
      const liftedRes = lifted.results.find((entry) => entry.featureId === "extensions.iterm2-images")
      expect(liftedRes?.status).toBe("unsupported")
      expect(liftedRes?.reason).toContain("wezterm-stored-control-1234")
      expect(liftedRes?.reason).toContain(expectedSha.slice(0, 12))

      // 2) Red-only stored WezTerm run (no bothColorsVerified: true, like older placed runs) -> demotion STAYS
      const redOnlyOut = extractFrom("red-only", {
        runId: "wezterm-red-only-5678",
        subject: { kind: "term", id: "wezterm", version: WEZTERM_VERSION, outerTerminal: null, mux: null },
        nonDefaultSetting: { setting: "enable_kitty_keyboard", value: "true", launchEvidence },
        results: [{ featureId: "extensions.iterm2-images", status: "supported" }],
        rawReplies: { "extensions.iterm2-images.callbackResponse": JSON.stringify({ seed: "a", after: "b" }) },
      })
      expect(readOuterImageControlRecord(redOnlyOut)).toBeUndefined()
      const stayedRedOnly = await runImageBatch({
        featureId: "extensions.iterm2-images",
        subjectId: "tmux",
        outerTerminal: "wezterm",
        outerImageControlRecordPath: redOnlyOut,
        outerVersion: WEZTERM_VERSION,
        outerConfigSha256: expectedSha,
      })
      expect(stayedRedOnly.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).toBe(
        "probe-todo",
      )

      // 3) Control run missing subject.version -> NO fallback to TERMINFO_TARGET_VERSION -> demotion STAYS
      const prevTargetVersion = process.env.TERMINFO_TARGET_VERSION
      process.env.TERMINFO_TARGET_VERSION = WEZTERM_VERSION
      try {
        const noVersionOut = extractFrom("no-version", {
          runId: "wezterm-no-version",
          subject: { kind: "term", id: "wezterm", outerTerminal: null, mux: null },
          nonDefaultSetting: { launchEvidence },
          results: [{ featureId: "extensions.iterm2-images", status: "supported" }],
          rawReplies: { "extensions.iterm2-images.callbackResponse": JSON.stringify({ bothColorsVerified: true }) },
        })
        expect(readOuterImageControlRecord(noVersionOut)).toBeUndefined()
        const stayedNoVer = await runImageBatch({
          featureId: "extensions.iterm2-images",
          subjectId: "tmux",
          outerTerminal: "wezterm",
          outerImageControlRecordPath: noVersionOut,
          outerConfigSha256: expectedSha,
        })
        expect(stayedNoVer.results.find((entry) => entry.featureId === "extensions.iterm2-images")?.status).toBe(
          "probe-todo",
        )
      } finally {
        if (prevTargetVersion === undefined) delete process.env.TERMINFO_TARGET_VERSION
        else process.env.TERMINFO_TARGET_VERSION = prevTargetVersion
      }

      // 4) Control run missing launchEvidence (no start-settings hash) -> demotion STAYS
      const noConfigOut = extractFrom("no-config", {
        runId: "wezterm-no-config",
        subject: { kind: "term", id: "wezterm", version: WEZTERM_VERSION, outerTerminal: null, mux: null },
        results: [{ featureId: "extensions.iterm2-images", status: "supported" }],
        rawReplies: { "extensions.iterm2-images.callbackResponse": JSON.stringify({ bothColorsVerified: true }) },
      })
      expect(readOuterImageControlRecord(noConfigOut)).toBeUndefined()

      // 5) Control run from a mux or non-term subject (e.g. lib with id wezterm) -> demotion STAYS
      const muxRunOut = extractFrom("mux-run", {
        runId: "mux-run-id",
        subject: { kind: "mux", id: "tmux", version: "3.8a", outerTerminal: "wezterm", mux: "tmux" },
        nonDefaultSetting: { launchEvidence },
        results: [{ featureId: "extensions.iterm2-images", status: "supported" }],
        rawReplies: { "extensions.iterm2-images.callbackResponse": JSON.stringify({ bothColorsVerified: true }) },
      })
      expect(readOuterImageControlRecord(muxRunOut)).toBeUndefined()

      const libRunOut = extractFrom("lib-run", {
        runId: "lib-run-id",
        subject: { kind: "lib", id: "wezterm", version: WEZTERM_VERSION, outerTerminal: null, mux: null },
        nonDefaultSetting: { launchEvidence },
        results: [{ featureId: "extensions.iterm2-images", status: "supported" }],
        rawReplies: { "extensions.iterm2-images.callbackResponse": JSON.stringify({ bothColorsVerified: true }) },
      })
      expect(readOuterImageControlRecord(libRunOut)).toBeUndefined()

      // 6) Nonexistent control-run file -> demotion STAYS
      const missingOut = join(dir, "missing.control.json")
      const missRes = spawnSync(
        "bash",
        [
          "-c",
          'source "$1"; extract_outer_image_control_record "$2" "$3"',
          "_",
          launcherScript,
          join(dir, "does-not-exist.json"),
          missingOut,
        ],
        { encoding: "utf8" },
      )
      expect(missRes.status, missRes.stderr).toBe(0)
      expect(readOuterImageControlRecord(missingOut)).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
