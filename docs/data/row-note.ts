/**
 * The condition a Supported result carries: "only with enable_kitty_keyboard = true", "asks first (…)", "the app
 * supplies the colors". One function for the row on a terminal page, the opened card, the comparison pages and the
 * bars. The terminal page used to build it itself, and the card had a second copy that knew less, so a condition the
 * row named was missing in the card and in every comparison (page review of Dec 28, #45888).
 */
import type { RunNonDefaultSetting } from "@terminfo/probe-defs"
import { appSuppliesNote } from "./app-supplies.ts"
import { outerDependentNote } from "./mux-outer-demotion.ts"
import {
  evenWithSettingNote,
  filledSupportNote,
  nonDefaultSettingQualifier,
  rowSettingQualifier,
} from "./non-default-setting.ts"
import { offByDefaultOf, profileNoteOf } from "./off-by-default.ts"

const SAME_STYLE_ANSWER = "answers the scroll region; gives the same answer for every text style"

/** Supported means one setting was answered; these refuse the one most programs ask for. Seen in each one's own run. */
const REFUSES_THE_STYLE: Readonly<Record<string, string>> = {
  vterm: "answers only the conformance level; refuses the text style",
  wezterm: "answers the scroll region; refuses the text style",
  tmux: "answers only the cursor shape; refuses the text style",
  xtermjs: SAME_STYLE_ANSWER,
  "com.microsoft.VSCode": SAME_STYLE_ANSWER,
  cursor: SAME_STYLE_ANSWER,
}

/**
 * VS Code and Grok Build put a program's title and progress on the terminal's tab only when a setting asks for it. Our runs set
 * "${sequence}${separator}${progress}" (packages/admin/src/app.ts); without it a reader sees neither (#34529).
 * https://code.visualstudio.com/updates/v1_97: "To view the progress in terminal tabs, add ${progress} to …".
 */
const seenInTheTab = (part: "sequence" | "progress"): Readonly<Record<string, string>> => {
  const note = `seen in the tab, with \${${part}} in the setting terminal.integrated.tabs.title`
  return { "com.microsoft.VSCode": note, cursor: note }
}

/** Apps we test on macOS only, where a window has a title and no icon name of its own (#34529). */
const MAC_APPS = ["terminal-app", "iterm2", "cmux", "warp"] as const

/** Supported, but not quite as a reader expects, seen in the run itself: a brighter color (#45872), another last letter. */
const LOOKS_DIFFERENT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "sgr.bold": { conhost: "bold is drawn brighter, not thicker" },
  "extensions.osc0-icon-title": {
    ...seenInTheTab("sequence"),
    conhost: "Windows has one title per window and no icon name",
    ...Object.fromEntries(MAC_APPS.map((app) => [app, "macOS uses the window title for the minimized window too"])),
  },
  "extensions.osc2-title": seenInTheTab("sequence"),
  "extensions.osc9-progress": seenInTheTab("progress"),
  "extensions.osc12-cursor-color": { alacritty: "answers only after a program has set a color" },
  "extensions.kitty-graphics.transmit": { warp: "doesn't answer I=N; the program has to choose the ID (i=…)" },
  "text.wide.emoji-flags": { "terminal-app": "writing over its second column leaves the first letter" },
  "modes.mouse-all": { conhost: "moves without a button end in a small m, like a release" },
  "modes.mouse-tracking": { warp: "reports only together with SGR mouse mode (1006)" },
  // Three runs, the same window and point each time: the click says row 16, the wheel row 21 (@dev/37, #34529).
  "device.xtgettcap": { zellij: "only for Ms (clipboard), not for the name (TN) or the number of colors (Co)" },
  "input.xtest-wheel": { warp: "the wheel names a row five lower than a click at the same spot" },
}

/** What a green result leaves out, in the run's own words: the run writes it only where it is so (#34529). */
const LEFT_OUT =
  /^(?:(?:iTerm2 marks whole lines|Herdr works with whole rows here); )?the column wasn't tested\.$|^mode 47 empties the second screen too, so we can't tell which command did it here\.$|^cmux shows it when it has a title and a body; with a title alone nothing arrived\.$|^takes it in the form its own documentation shows, not in Kitty's$/i

function leftOutNote(status: string | undefined, reason: string | undefined): string | undefined {
  if (status !== "supported" || !reason || !LEFT_OUT.test(reason)) return undefined
  return reason.replace(/^(The|Mode)\b/, (word) => word.toLowerCase()).replace(/\.$/, "")
}

export interface NotedRun {
  readonly subject?: { readonly kind: string; readonly id?: string | null }
  readonly nonDefaultSetting?: RunNonDefaultSetting
}

export function supportNote(input: {
  readonly run: NotedRun | undefined
  readonly featureId: string
  /** The id the run stored the result under, when the page shows it under another one. */
  readonly storedId?: string
  readonly status: string | undefined
  readonly result:
    | {
        readonly status?: string
        readonly reason?: string
        readonly supplement?: Parameters<typeof filledSupportNote>[1]
      }
    | undefined
}): string | undefined {
  const { run, featureId, status, result } = input
  return (
    nonDefaultSettingQualifier(run?.nonDefaultSetting, input.storedId ?? featureId) ??
    rowSettingQualifier(result) ??
    appSuppliesNote(run?.subject as Parameters<typeof appSuppliesNote>[0], featureId, status) ??
    (featureId === "device.decrqss" && status === "supported"
      ? REFUSES_THE_STYLE[run?.subject?.id ?? ""]
      : undefined) ??
    (status === "supported" ? LOOKS_DIFFERENT[featureId]?.[run?.subject?.id ?? ""] : undefined) ??
    outerDependentNote(run?.subject?.kind, featureId, status, run?.subject?.id) ??
    leftOutNote(status, result?.reason) ??
    filledSupportNote(status, result?.supplement)
  )
}

/** The program's own status answer lists blinking text, but our pictures never changed (CLAIM_WITHOUT_EFFECT, #34529). */
function claimNote(featureId: string, status: string | undefined, reason: string | undefined): string | undefined {
  return featureId === "sgr.blink" &&
    status === "unsupported" &&
    reason?.includes("the status answer names this command")
    ? "answers that it knows this command"
    : undefined
}

type Asked = { readonly sources?: Readonly<Record<string, NotedRun>> } & NonNullable<
  Parameters<typeof offByDefaultOf>[1]
> &
  NonNullable<Parameters<typeof profileNoteOf>[3]>
type AskedResult = NonNullable<Parameters<typeof offByDefaultOf>[2]> &
  NonNullable<Parameters<typeof supportNote>[0]["result"]> &
  NonNullable<Parameters<typeof profileNoteOf>[2]>

/**
 * The words beside one result wherever only words fit: a table's mark, a list, a sentence, the small type on a
 * terminal's page. Green: the condition it holds under. Red: the setting that changes it, from our own run with the
 * setting on or else from the checked list, or "even with" the setting that was on. Each surface used to ask its own
 * part of this, so 173 of 10,169 results said less on one page than on another (Dec 28, #45888).
 */
export function resultNote(
  featureId: string,
  subject: Asked | undefined,
  result: AskedResult | undefined,
): string | undefined {
  if (!result) return undefined
  const { origin } = result
  const status = result.joined?.status ?? result.status
  const run = origin && subject?.sources?.[origin.runId]
  const storedId = origin?.resultId
  const own =
    status === "unsupported"
      ? // Red with the setting on is plainly Unsupported: the setting's name alone would sound as if it helped (@cto).
        evenWithSettingNote(status, run?.nonDefaultSetting, storedId ?? featureId)
      : supportNote({ run, featureId, ...(storedId ? { storedId } : {}), status, result })
  return (
    own ??
    profileNoteOf(featureId, status, result, subject) ??
    offByDefaultOf(featureId, subject, result)?.note ??
    claimNote(featureId, status, result.reason)
  )
}
