/**
 * Hosted macOS window-title and icon-name readers (#34529 Piece 14).
 *
 * Commit 1: `extensions.osc0-icon-title` across the six Mac apps (cmux, Warp, iTerm2, Terminal.app,
 * VS Code, Cursor). Per @cpo/term's rule (Dec 30, 21:30 PST) and Apple's `NSWindow.title` docs
 * ("Setting this property also sets the title of the window's miniaturized window"), setting the
 * window title (or editor terminal tab title for VS Code/Cursor) is sufficient for OSC 0 on macOS.
 */
import { settledTitle, type AppSemanticReading } from "@terminfo/probe-defs"

const OSC0_FEATURE = "extensions.osc0-icon-title"
const OSC0_CONTROL_A = "terminfo-osc0-control-A"
const OSC0_CONTROL_B = "terminfo-osc0-control-B"
const OSC0_NEGATIVE = "terminfo-osc0-negative"
const OSC0_TARGET = "osc0-icon-title"

export type MacTitleAppId = "cmux" | "warp" | "iterm2" | "terminal-app" | "com.microsoft.VSCode" | "cursor"

const MAC_TITLE_APPS: ReadonlySet<string> = new Set<MacTitleAppId>([
  "cmux",
  "warp",
  "iterm2",
  "terminal-app",
  "com.microsoft.VSCode",
  "cursor",
])

export function isMacTitleAppId(appId: string | undefined): appId is MacTitleAppId {
  return appId !== undefined && MAC_TITLE_APPS.has(appId)
}

export function isMacEditorTitleAppId(appId: MacTitleAppId): boolean {
  return appId === "com.microsoft.VSCode" || appId === "cursor"
}

export interface MacOsc0Driver {
  readonly appId: MacTitleAppId
  readonly readTitle: () => Promise<string>
  readonly settleRereads?: number
}

export async function readMacOsc0(
  featureId: string,
  runId: string,
  write: (bytes: string) => void,
  driver: MacOsc0Driver,
): Promise<AppSemanticReading> {
  const editorOnly = isMacEditorTitleAppId(driver.appId)
  const detail: Record<string, unknown> = {
    runId,
    appId: driver.appId,
    editorOnly,
  }
  const unavailable = (reason: string): AppSemanticReading => ({
    status: "unavailable",
    reader: "mac-osc0",
    reason,
    detail,
  })
  const invalid = (reason: string): AppSemanticReading => ({
    status: "invalid",
    reader: "mac-osc0",
    reason,
    detail,
  })

  if (featureId !== OSC0_FEATURE || !runId) {
    return unavailable("Missing the OSC 0 row or run id")
  }

  let before: string
  try {
    before = await driver.readTitle()
  } catch (error) {
    return unavailable(
      `Owned macOS title reader unavailable before OSC 0: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  detail.before = before

  let first = ""
  let second = ""
  let negative = ""
  let after = ""
  let outcome: AppSemanticReading | undefined
  let failure: unknown

  try {
    write(`\x1b]2;${OSC0_CONTROL_A}\x07`)
    const s1 = await settledTitle(driver.readTitle, OSC0_CONTROL_A, before, driver.settleRereads)
    first = s1.value

    write(`\x1b]2;${OSC0_CONTROL_B}\x07`)
    const s2 = await settledTitle(driver.readTitle, OSC0_CONTROL_B, [before, first], driver.settleRereads)
    second = s2.value
    detail.controls = { before, first, second, rereads: [s1.rereads, s2.rereads] }

    if (first !== OSC0_CONTROL_A || second !== OSC0_CONTROL_B) {
      outcome = unavailable("Owned title reader failed the OSC 2 positive controls before OSC 0")
    } else {
      write(`\x1b]7999;${OSC0_NEGATIVE}\x07`)
      negative = await driver.readTitle()
      detail.unknown = { code: "7999", sent: OSC0_NEGATIVE, after: negative }
      if (negative !== OSC0_CONTROL_B) {
        outcome = invalid(`Made-up OSC 7999 changed the title to ${JSON.stringify(negative)}`)
      } else {
        write(`\x1b]0;${OSC0_TARGET}\x07`)
        const s3 = await settledTitle(driver.readTitle, OSC0_TARGET, OSC0_CONTROL_B, driver.settleRereads)
        after = s3.value
        detail.target = { expected: OSC0_TARGET, after, rereads: s3.rereads }
        outcome = {
          status: "measured",
          reader: "mac-osc0",
          runId,
          editorOnly,
          controls: {
            before,
            first,
            second,
            expectedFirst: OSC0_CONTROL_A,
            expectedSecond: OSC0_CONTROL_B,
          },
          unknown: { after: negative },
          target: { after, expected: OSC0_TARGET },
          detail,
        }
      }
    }
  } catch (error) {
    failure = error
    return unavailable(
      `Owned macOS title read failed during OSC 0: ${error instanceof Error ? error.message : String(error)}`,
    )
  } finally {
    try {
      write(`\x1b]2;${before}\x07`)
      const restored = await settledTitle(
        driver.readTitle,
        before,
        [OSC0_CONTROL_A, OSC0_CONTROL_B, OSC0_TARGET],
        driver.settleRereads,
      )
      detail.restored = restored.value
      if (restored.value !== before && failure === undefined && outcome?.status === "measured") {
        outcome = unavailable(
          `Owned title restoration was not read back after OSC 0: expected ${JSON.stringify(before)}, saw ${JSON.stringify(restored.value)}`,
        )
      }
    } catch (restoreError) {
      detail.restoreError = restoreError instanceof Error ? restoreError.message : String(restoreError)
      if (failure === undefined && outcome?.status === "measured") {
        outcome = unavailable(`Owned title restoration failed after OSC 0: ${String(detail.restoreError)}`)
      }
    }
  }

  return outcome ?? unavailable("OSC 0 produced no reading")
}
