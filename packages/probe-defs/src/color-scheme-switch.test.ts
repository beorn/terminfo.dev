/**
 * @failure Mode 2031 is graded by a reply that only says the mode is known, or a terminal that never saw the switch
 *   between light and dark is called one that doesn't report it (#34529).
 * @level l1
 * @consumer modes.color-scheme-reporting on a run with its own desktop portal, through decrpmModeProbe.
 * @testonly none: the terminal is a stand-in that is told of the switch the way the portal tells a real one.
 */
import { expect, test } from "vitest"
import { parseObservation } from "../../run-parser/src/observations.ts"
import { decrpmModeProbe, decrpmReplyPattern } from "./helpers.ts"
import type { TermProbeSource, TerminalQueryOutcome } from "./types.ts"

const term = decrpmModeProbe("modes.color-scheme-reporting", 2031, null, true).term!

interface Terminal {
  /** Sends the unsolicited report. */
  readonly reports?: "with the mode" | "always" | "wrong value"
  /** Its answer to CSI ? 996 n follows the switch. */
  readonly sees?: boolean
  /** What DECRPM 2031 answers: default normal `2->1`, or `0` (unknown) / `null` (no reply). */
  readonly decrpm?: "normal" | 0 | null
  /** Hosted macOS always-switch flag. */
  readonly alwaysSwitch?: boolean
  /** Stored Mac frame backgrounds per switch `[off(dark), on(light), on(dark), offAgain(light)]`. */
  readonly textBackgrounds?: readonly [string, string, string, string]
  /** Stored Mac whole-window digests per switch `[off(dark), on(light), on(dark), offAgain(light)]`. */
  readonly wholeDigests?: readonly [string, string, string, string]
  /** Omit calibrated captureGeometry even when a capture adapter is present (#34529 12 b). */
  readonly uncalibrated?: boolean
  /** A multiplexer that answers itself, or that hands the question on to the terminal around it. */
  readonly mux?: "answers" | "hands on"
  /** No multiplexer: the terminal's own answer comes after its answer to the end marker. */
  readonly late?: true
}

// Stored Mac frame values from runs 52898376046 (cmux light) and 52887884103 (VS Code dark).
const MAC_LIGHT_BG = "#feffff"
const MAC_DARK_BG = "#191a1b"
const MAC_LIGHT_WHOLE = "sha256:04bac4ddcbed11d9a64b3bb9cb7aa3449f7017aeacbe32751d37fefa95c65b00"
const MAC_DARK_WHOLE = "sha256:f68eae2688e2a5bab2dab94750ccd17ee3422d4f57bb95a486c6700f8ebadf9a"
const MAC_LIGHT_REF = "sha256:69e06cd28cb160651ffce21f8dd3bf02cc365f391204b8ab72eda90389659c75"
const MAC_DARK_REF = "sha256:c9b372cbc9d8950e0c06e9ebadde4fbf7af29d051a49edbfcc504951a2349cdd"

async function run({
  reports,
  sees = true,
  decrpm = "normal",
  alwaysSwitch,
  textBackgrounds,
  wholeDigests,
  uncalibrated,
  mux,
  late,
}: Terminal) {
  let mode = false
  let scheme: "light" | "dark" = "light"
  const switches: string[] = []
  let sent = ""
  let captureIndex = 0
  const captureRequests: Array<{ cells?: unknown; pixelGeometry?: unknown }> = []
  const code = (dark: boolean) => `\x1b[?997;${dark ? 1 : 2}n`
  const outcome = (raw: string, withSentinel = false): TerminalQueryOutcome => {
    const full = withSentinel && raw === "" ? "\x1b[?62;c" : raw
    return {
      match: /\x1b\[\?997;[12]n/.exec(full),
      reason: raw === "" ? (withSentinel ? "sentinel" : "timeout") : "reply",
      raw: full,
      rawBase64: btoa(full),
      ...(withSentinel ? { sentinel: { atMs: 1, graceMs: 100 } } : {}),
    }
  }
  const ctx = {
    rows: 36,
    cols: 94,
    write(text: string) {
      if (text === "\x1b[?2031h") mode = true
      if (text === "\x1b[?2031l") mode = false
    },
    queryWithSentinel: async () => {
      if (decrpm === null) return null
      if (decrpm === 0) return decrpmReplyPattern(2031).exec("\x1b[?2031;0$y")
      return decrpmReplyPattern(2031).exec(`\x1b[?2031;${mode ? 1 : 2}$y`)
    },
    ...(mux && { insideMultiplexer: true, outerColorSchemeSetting: "Kitty: theme files" }),
    queryWithSentinelOutcome: async () => {
      if (!sees) return outcome("", true)
      return {
        ...outcome(code(scheme === "dark")),
        ...((mux === "hands on" || late) && { sentinel: { atMs: 1, graceMs: 0 } }),
      }
    },
    switchColorScheme: async (next: "light" | "dark") => {
      scheme = next
      switches.push(next)
      if (reports === "always" || (reports !== undefined && mode)) {
        sent += code(reports === "wrong value" ? next !== "dark" : next === "dark")
      }
    },
    ...(alwaysSwitch ? { switchColorSchemeAlways: true } : {}),
    readInjected: async (_pattern: RegExp, _timeout: number, inject: () => Promise<void>) => {
      sent = ""
      await inject()
      return outcome(sent)
    },
    ...(textBackgrounds || wholeDigests
      ? {
          captureKind: "pixels" as const,
          ...(!uncalibrated && {
            captureGeometry: {
              status: "measured" as const,
              geometry: { cellWidth: 8, cellHeight: 17, textWidth: 752, textHeight: 612 },
            },
          }),
          capture: async ({
            role,
            label,
            cells,
            pixelGeometry,
          }: {
            role: "control" | "target"
            label: string
            cells?: unknown
            pixelGeometry?: unknown
          }) => {
            captureRequests.push({ cells, pixelGeometry })
            if ((cells === undefined) !== (pixelGeometry === undefined)) {
              throw new Error(
                "Capture modes.color-scheme-reporting was asked for a cell-aligned digest without both cells and the terminal's pixel report",
              )
            }
            const idx = captureIndex++
            const bg = textBackgrounds?.[idx] ?? MAC_LIGHT_BG
            const whole = wholeDigests?.[idx] ?? (bg === MAC_DARK_BG ? MAC_DARK_WHOLE : MAC_LIGHT_WHOLE)
            const ref = bg === MAC_DARK_BG ? MAC_DARK_REF : MAC_LIGHT_REF
            return {
              kind: "pixels" as const,
              role,
              label,
              ref,
              sourceRef: ref,
              capturedAt: Date.now(),
              pixelsDigest: whole,
              regionDigest: `sha256:cell-${bg.slice(1)}`,
              rendering: { background: bg, inkColour: bg, inkCount: 0, contrast: 0 },
            }
          },
        }
      : {}),
  } as unknown as TermProbeSource
  const result = await term(ctx)
  expect(mode).toBe(false)
  return { result, switches, captureRequests }
}

/** What the stored run keeps, through the check that refused cmux's row and with it the whole run 52933218059. */
function storedOutcome(result: Awaited<ReturnType<typeof run>>["result"]) {
  const featureId = "modes.color-scheme-reporting"
  const assertions = result.assertions!.map((assertion) => ({ ...assertion, featureId, rawReplyRef: featureId }))
  return parseObservation(
    { ...result.observation, featureId, rawReplyRef: featureId },
    "run",
    new Set([featureId]),
    { [featureId]: result.response! },
    assertions as never,
    [MAC_DARK_REF, MAC_LIGHT_REF],
    [],
  ).outcome
}

test("a report with the right value on hosted macOS is stored as a Yes, pictures and all", async () => {
  const { result } = await run({
    reports: "with the mode",
    alwaysSwitch: true,
    textBackgrounds: [MAC_DARK_BG, MAC_LIGHT_BG, MAC_DARK_BG, MAC_LIGHT_BG],
  })
  expect(storedOutcome(result)).toBe("supported")
})

test("a report with the right value at each switch, and none while the mode is off, is a Yes", async () => {
  const { result, switches } = await run({ reports: "with the mode" })
  expect(switches).toEqual(["dark", "light", "dark", "light"])
  expect(result.observation).toMatchObject({ outcome: "supported" })
})

test("a terminal that sees each switch via CSI ? 996 n and reports nothing is a No", async () => {
  const { result, switches } = await run({})
  expect(switches).toEqual(["dark", "light", "dark", "light"])
  expect(result.observation).toMatchObject({ outcome: "unsupported" })
  // Without a multiplexer a late answer is still the terminal's own.
  expect((await run({ late: true })).result.observation).toMatchObject({ outcome: "unsupported" })
})

// @failure A multiplexer's row speaks of Kitty's theme files, or Kitty's own answer passes for the multiplexer's.
test("a multiplexer that passes the switch on is a Yes, and only the record names the outer terminal's setting", async () => {
  const { result } = await run({ reports: "with the mode", mux: "answers" })
  expect(result.observation).toMatchObject({
    outcome: "supported",
    note: "The multiplexer tells the program when the terminal around it switches between light and dark.",
  })
  expect(JSON.parse(result.response!)).toMatchObject({ outerTerminalSetting: "Kitty: theme files" })
  expect((await run({ mux: "answers" })).result.observation).toMatchObject({ outcome: "unsupported" })
})

test.each<[string, Terminal]>([
  ["the terminal's own answer never changed, so the switch may not have reached it", { sees: false }],
  ["it also reports while the mode is off", { reports: "always" }],
  ["it reports the wrong value", { reports: "wrong value" }],
  ["the terminal around the multiplexer gave the answer", { mux: "hands on" }],
])("the row stays open when %s", async (_why, terminal) => {
  const { result, switches } = await run(terminal)
  expect(switches).toEqual(["dark", "light", "dark", "light"])
  expect(result.observation?.outcome).not.toBe("supported")
  expect(result.observation?.outcome).not.toBe("unsupported")
  expect(result.assertions ?? []).toEqual([])
})

test.each<0 | null>([0, null])(
  "on hosted macOS (switchColorSchemeAlways), switches even when DECRPM is %s and decides No by alternating text-area background",
  async (decrpm) => {
    const { result, switches } = await run({
      decrpm,
      sees: false,
      alwaysSwitch: true,
      textBackgrounds: [MAC_DARK_BG, MAC_LIGHT_BG, MAC_DARK_BG, MAC_LIGHT_BG],
      wholeDigests: [MAC_DARK_WHOLE, MAC_LIGHT_WHOLE, MAC_DARK_WHOLE, MAC_LIGHT_WHOLE],
    })
    expect(switches).toEqual(["dark", "light", "dark", "light"])
    expect(result.observation?.outcome).toBe("unsupported")
    expect(storedOutcome(result)).toBe("unsupported")
    const { off, on, offAgain } = JSON.parse(result.response!)
    expect([off, ...on, offAgain].map((step) => step.frameRef)).toEqual([
      MAC_DARK_REF,
      MAC_LIGHT_REF,
      MAC_DARK_REF,
      MAC_LIGHT_REF,
    ])
  },
)

test("on Linux (switchColorSchemeAlways absent), DECRPM Ps 0 + silent 996 n stays on colorSchemeAbsence without switching", async () => {
  const { result, switches } = await run({ decrpm: 0, sees: false })
  expect(switches).toEqual([])
  expect(result.observation).toMatchObject({ outcome: "inconclusive", reason: "fenced-silence" })
})

test("when only the window frame changes and the text area keeps its colors, stays open with the exact reason", async () => {
  const { result, switches } = await run({
    decrpm: null,
    sees: false,
    alwaysSwitch: true,
    textBackgrounds: [MAC_LIGHT_BG, MAC_LIGHT_BG, MAC_LIGHT_BG, MAC_LIGHT_BG],
    wholeDigests: [MAC_DARK_WHOLE, MAC_LIGHT_WHOLE, MAC_DARK_WHOLE, MAC_LIGHT_WHOLE],
  })
  expect(switches).toEqual(["dark", "light", "dark", "light"])
  expect(result.observation).toBeUndefined()
  expect(result.notTested?.noObservable).toBe("The app keeps its text colors when macOS switches")
})

test("when text-area background drifts without repeating dark1 === dark2, stays open", async () => {
  const { result, switches } = await run({
    decrpm: null,
    sees: false,
    alwaysSwitch: true,
    textBackgrounds: [MAC_DARK_BG, MAC_LIGHT_BG, "#222324", MAC_LIGHT_BG],
    wholeDigests: [MAC_DARK_WHOLE, MAC_LIGHT_WHOLE, MAC_DARK_WHOLE, MAC_LIGHT_WHOLE],
  })
  expect(switches).toEqual(["dark", "light", "dark", "light"])
  expect(result.observation).toBeUndefined()
})

test("without calibrated captureGeometry, asks for no cells and CSI ? 996 n still decides (#34529 12 b)", async () => {
  const { result, switches, captureRequests } = await run({
    decrpm: 0,
    sees: true,
    alwaysSwitch: true,
    uncalibrated: true,
    textBackgrounds: [MAC_DARK_BG, MAC_LIGHT_BG, MAC_DARK_BG, MAC_LIGHT_BG],
  })
  expect(switches).toEqual(["dark", "light", "dark", "light"])
  expect(captureRequests).toEqual([])
  expect(result.observation?.outcome).toBe("unsupported")
})
