/**
 * #45920 item 5 (@cpo/term's sheet): a red result whose program ships the switch off names the setting that would turn
 * it on, with the program's own documentation as the link. The result stays Unsupported — we measure the settings a
 * program ships with, so the card says what the documentation says and never promises that switching it on works.
 *
 * The list is @cpo/term's checked read of each program's documentation (round2/settings/checked.json), kept here because
 * the card that says it is built from it. Only an entry whose quote was read on the measured version's own page is on
 * the page — Screen's three were not, so Screen's card says nothing yet.
 */
import { nonDefaultSettingQualifier, secondProfileNote } from "./non-default-setting.ts"
import entries from "./off-by-default.json"

export interface OffByDefaultVersion {
  readonly version: string
  readonly os: string | null
}

export interface OffByDefaultEntry {
  /** The terminal page the entry belongs to (its slug). */
  readonly page: string
  /** The program's name as its page says it. */
  readonly program: string
  readonly feature: string
  readonly setting: string
  readonly url: string
  readonly versions: readonly OffByDefaultVersion[]
  /** The day the quote was read on that page; a setting's name or default changes with a version, so the claim has an age. */
  readonly readOn: string
  /** The sentence the documentation prints, kept so the list can be read back without the original file. */
  readonly quote: string
}

export interface OffByDefault {
  readonly program: string
  readonly setting: string
  readonly url: string
  /** The day the quote was read, so a reader can see how old the claim is. */
  readonly readOn: string
}

export const OFF_BY_DEFAULT: readonly OffByDefaultEntry[] = entries as readonly OffByDefaultEntry[]

/**
 * The sentence a card owes, for a red result measured at one version on one system. `alreadyShownWithSetting` keeps it
 * off a row a special run already covers: that run's own link is enough, and a second sentence would say the setting
 * twice.
 */
const dateOf = (version: string) => /(\d{4}-\d{2}-\d{2})/u.exec(version)?.[1]

/** Whether `whole` is `start` with a suffix. "3.7.1" starts "3.7.10" and "3.8" starts "3.8a"; neither is that build. */
function carriesOn(start: string, whole: string): boolean {
  return whole.startsWith(start) && /^[-+ (]/u.test(whole.slice(start.length))
}

/**
 * The pages print a run's version as the run itself wrote it ("dev snapshot 2026-12-10"), while the checked list keeps
 * the upstream name for the same build ("0-unstable-2026-12-10"). Two names are the same build when one starts the
 * other or both carry the same date; nothing else is treated as a match.
 */
function sameBuild(checked: string, measured: string): boolean {
  if (checked === measured || carriesOn(checked, measured) || carriesOn(measured, checked)) return true
  const date = dateOf(checked)
  return date !== undefined && date === dateOf(measured)
}

/**
 * D10 (@cpo/term, repairs-1225-2 part D, 25 Dec): iTerm2's OSC 52 group card names the same setting its write card does —
 * the switch that grants clipboard access at all — so a group feature with no entry of its own reads its members'
 * entries. A group that carries an entry of its own (tmux's) is unaffected.
 */
const FEATURE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  "extensions.osc52-clipboard": ["extensions.osc52-write", "extensions.osc52-read"],
}

type Noted = { readonly status?: string; readonly supplement?: Parameters<typeof secondProfileNote>[1] }

/**
 * What a second profile answered, for a row and its card. A group row has no run of its own with the setting on, so it
 * reads its members: xterm's "Clipboard access" said a flat "Unsupported · Copy does not work" above two rows that are
 * "Supported with clipboard access allowed" (page review of Dec 26, #45888). Every red member has to say it, and in the
 * same words; otherwise the group says nothing.
 */
export function profileNoteOf(
  featureId: string,
  status: string | undefined,
  result: Noted | undefined,
  subject: { readonly featureResults?: Readonly<Record<string, Noted>> } | undefined,
): string | undefined {
  const own = secondProfileNote(status, result?.supplement)
  const members = FEATURE_GROUPS[featureId]
  if (own !== undefined || members === undefined || status !== "unsupported") return own
  const red = members.map((id) => subject?.featureResults?.[id]).filter((one) => one?.status !== "supported")
  const notes = new Set(red.map((one) => secondProfileNote(one?.status, one?.supplement)))
  return notes.size === 1 ? [...notes][0] : undefined
}

export function offByDefaultFor(ask: {
  readonly page: string
  readonly feature: string
  readonly version?: string | undefined
  readonly os?: string | undefined
  readonly alreadyShownWithSetting?: boolean
}): OffByDefault | undefined {
  if (ask.alreadyShownWithSetting === true || ask.version === undefined) return undefined
  const members = FEATURE_GROUPS[ask.feature]
  const features = members === undefined ? [ask.feature] : [ask.feature, ...members]
  const entry = OFF_BY_DEFAULT.find(
    (one) =>
      one.page === ask.page &&
      features.includes(one.feature) &&
      one.versions.some(
        (v) =>
          sameBuild(v.version, ask.version!) &&
          (v.os === null || (ask.os !== undefined && v.os.toLowerCase() === ask.os.toLowerCase())),
      ),
  )
  return entry === undefined
    ? undefined
    : { program: entry.program, setting: entry.setting, url: entry.url, readOn: entry.readOn }
}

/** The words a red row carries beside its status, on every page (#45888). */
export const OFF_BY_DEFAULT_NOTE = "off by default"

interface SettingSubject {
  readonly sources?: Readonly<
    Record<
      string,
      {
        readonly subject?: { readonly version?: string; readonly os?: string | null }
        readonly nonDefaultSetting?: Parameters<typeof nonDefaultSettingQualifier>[0]
      }
    >
  >
}
interface SettingResult {
  readonly status?: string
  readonly joined?: { readonly status?: string }
  readonly origin?: { readonly runId: string; readonly resultId?: string }
  readonly supplement?: unknown
}

/**
 * #45920 item 5, #45888: the setting one red result owes its reader, asked of the run that result came from, so a card
 * cannot name another version. `key` is a page's slug or a system's column ("app-wezterm@macos"). A setting this run
 * already switched on for this feature, or the result's own supplement, says it on the card itself.
 */
export function offByDefaultOf(
  key: string,
  featureId: string,
  subject: SettingSubject | undefined,
  result: SettingResult | undefined,
): OffByDefault | undefined {
  if (!result || (result.joined?.status ?? result.status) !== "unsupported") return undefined
  const run = result.origin ? subject?.sources?.[result.origin.runId] : undefined
  return offByDefaultFor({
    page: key.split("@")[0]!,
    feature: featureId,
    version: run?.subject?.version,
    os: run?.subject?.os ?? undefined,
    alreadyShownWithSetting: Boolean(
      nonDefaultSettingQualifier(run?.nonDefaultSetting, result.origin?.resultId ?? featureId) || result.supplement,
    ),
  })
}
