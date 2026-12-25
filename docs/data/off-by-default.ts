/**
 * #45920 item 5 (@cpo/term's sheet): a red result whose program ships the switch off names the setting that would turn
 * it on, with the program's own documentation as the link. The result stays Unsupported — we measure the settings a
 * program ships with, so the card says what the documentation says and never promises that switching it on works.
 *
 * The list is @cpo/term's checked read of each program's documentation (round2/settings/checked.json), kept here because
 * the card that says it is built from it. Only an entry whose quote was read on the measured version's own page is on
 * the page — Screen's three were not, so Screen's card says nothing yet.
 */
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

/**
 * The pages print a run's version as the run itself wrote it ("dev snapshot 2026-12-10"), while the checked list keeps
 * the upstream name for the same build ("0-unstable-2026-12-10"). Two names are the same build when one starts the
 * other or both carry the same date; nothing else is treated as a match.
 */
function sameBuild(checked: string, measured: string): boolean {
  if (checked === measured || measured.startsWith(checked) || checked.startsWith(measured)) return true
  const date = dateOf(checked)
  return date !== undefined && date === dateOf(measured)
}

export function offByDefaultFor(ask: {
  readonly page: string
  readonly feature: string
  readonly version?: string | undefined
  readonly os?: string | undefined
  readonly alreadyShownWithSetting?: boolean
}): OffByDefault | undefined {
  if (ask.alreadyShownWithSetting === true || ask.version === undefined) return undefined
  const entry = OFF_BY_DEFAULT.find(
    (one) =>
      one.page === ask.page &&
      one.feature === ask.feature &&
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
