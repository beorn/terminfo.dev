/**
 * @failure An app run is placed whose origin.appLaunch carries neither the launch argv nor a named reason
 *   the collector could not observe one (#30725 Acceptance 3), so a reader cannot tell which argv the app
 *   ran under. argv is optional by design: Terminal.app's AppleScript wrapper and the hosted wrapper or
 *   unpromoted routes record no array, but each says why in collector.appLaunchTrace.argvAbsentReason.
 * @level l2
 * @consumer Readers of origin.appLaunch: the #30711 Ghostty argv row, run pages and admission review
 * @reach fs-walk content/probes-apps/*.json
 * @testonly none
 */
import { readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { readStoredRunText } from "../../admin/corpus-placement.ts"

const CONTENT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "content")
const APPS = join(CONTENT, "probes-apps")

/**
 * Runs measured 2026-10-28 at source 2a43222b, before the argv producer merged (2026-11-04, fd6b72a0).
 * Closed list: it may only shrink. No other run may lack both argv and an absence reason.
 */
const PRE_FIELD_RUNS = new Set([
  "baafb08bace3486d4f97bacbae912412", // iterm2 3.6.11 macos
  "404cc558e74169b209dae16f8e365373", // terminal-app 2.15 macos
  "41ab1e8a4a9bf9c0e92f66af36479f39", // warp 2026.10.14 macos
])

type Accounting = "no-app-launch" | "argv" | "absent-with-reason" | "unaccounted"

/** How one stored app run accounts for its launch argv. */
function argvAccounting(run: {
  origin?: { appLaunch?: { argv?: unknown } }
  rawReplies?: Record<string, unknown>
}): Accounting {
  const launch = run.origin?.appLaunch
  if (launch === undefined) return "no-app-launch"
  if (Array.isArray(launch.argv) && launch.argv.length > 0) return "argv"
  const raw = run.rawReplies?.["collector.appLaunchTrace"]
  if (typeof raw !== "string") return "unaccounted"
  const trace = JSON.parse(raw) as { argvAbsentReason?: unknown }
  return typeof trace.argvAbsentReason === "string" && trace.argvAbsentReason.trim() !== ""
    ? "absent-with-reason"
    : "unaccounted"
}

describe("app run launch argv accounting (#30725)", () => {
  const launch = { executablePath: "/Applications/X.app/Contents/MacOS/x" }

  it("refuses an app launch that carries neither argv nor an absence reason", () => {
    expect(argvAccounting({ origin: { appLaunch: launch }, rawReplies: {} })).toBe("unaccounted")
    expect(argvAccounting({ origin: { appLaunch: { ...launch, argv: [] } }, rawReplies: {} })).toBe("unaccounted")
    expect(
      argvAccounting({
        origin: { appLaunch: launch },
        rawReplies: { "collector.appLaunchTrace": JSON.stringify({ argvAbsentReason: " " }) },
      }),
    ).toBe("unaccounted")
  })

  it("accepts recorded argv, or a named absence reason", () => {
    expect(argvAccounting({ origin: { appLaunch: { ...launch, argv: [launch.executablePath] } } })).toBe("argv")
    expect(
      argvAccounting({
        origin: { appLaunch: launch },
        rawReplies: {
          "collector.appLaunchTrace": JSON.stringify({
            argvAbsentReason: "AppleScript wrapper does not observe the Terminal.app invocation array",
          }),
        },
      }),
    ).toBe("absent-with-reason")
  })

  // Walks the committed corpus; zero runs is a legitimate state between a delete and the next admission.
  it("every committed app run accounts for its launch argv", { timeout: 120_000 }, () => {
    const unaccounted: string[] = []
    const staleExemptions: string[] = []
    for (const name of readdirSync(APPS).filter((f) => f.endsWith(".json"))) {
      const run = JSON.parse(readStoredRunText(join(APPS, name), CONTENT)) as Parameters<typeof argvAccounting>[0] & {
        runId: string
      }
      const verdict = argvAccounting(run)
      const exempt = PRE_FIELD_RUNS.has(run.runId)
      if (verdict === "unaccounted" && !exempt) unaccounted.push(name)
      if (verdict !== "unaccounted" && exempt) staleExemptions.push(name)
    }
    expect(unaccounted).toEqual([])
    expect(staleExemptions).toEqual([])
  })
})
