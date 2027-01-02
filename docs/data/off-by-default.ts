/**
 * #45920 item 5 (@cpo/term's sheet): a red result whose program ships the switch off names the setting that would turn
 * it on, with the program's own documentation as the link. The result stays Unsupported — we measure the settings a
 * program ships with, so the card says what the documentation says and never promises that switching it on works.
 *
 * The list is @cpo/term's checked read of each program's documentation (round2/settings/checked.json), kept here because
 * the card that says it is built from it. Only an entry whose quote was read in the measured version's own
 * documentation is in it.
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
  /**
   * #48916: a library we ran with the setting on before we measured it as it ships. The day of the run in which the
   * feature then worked, or "no result" when that run gave none. Without it the setting was never on in a run of ours.
   */
  readonly withSetting?: string
  /**
   * What else it takes besides the setting: something the app has to do, or a second setting. vterm.js's Kitty graphics
   * switch only announces images, and VS Code shows them only while it draws on the GPU. A reader who turned on the one
   * setting would have been misled by the card (page reviews of Dec 28, #45888).
   */
  readonly appMust?: string
  /** The program and version the link belongs to, where it isn't the terminal's own: Grok Build ships VS Code's setting. */
  readonly builtOn?: string
}

export interface OffByDefault {
  /** The words a row carries beside its status: "off by default", or which half of a group is. */
  readonly note: string
  /** Who names the setting, up to the link: "iTerm2’s documentation". */
  readonly whoNamesIt: string
  readonly setting: string
  readonly url: string
  /** The day the quote was read, so a reader can see how old the claim is. */
  readonly readOn: string
  /** What the app must do first, if anything, and what a run of ours with the setting on showed. */
  readonly tried: string
}

/** A typings file is where xterm.js documents its options, so only a program's own code counts as source. */
function linkOpens(url: string): "documentation" | "source code" {
  return /\.(?:c|h|rs|m|py|go|zig|plist|(?<!\.d\.)ts)(?:\.html)?$/.test(url) ? "source code" : "documentation"
}

function triedWithSetting(withSetting: string | undefined): string {
  if (withSetting === undefined) return "We haven’t tested it with that setting."
  if (withSetting === "no result") return "We have no result with that setting."
  const day = new Date(`${withSetting}T00:00:00Z`)
  const words = day.toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" })
  return `With that setting it worked in our run of ${words}.`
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
 * "passed with clipboard access allowed" (page review of Dec 26, #45888). Every red member has to say it, and in the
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
  const note = notes.size === 1 ? [...notes][0] : undefined
  // Alacritty copies as it ships: "off by default" alone would say that neither half works.
  return red.length < members.length ? note?.replace(/^off by default/, READING_OFF_NOTE) : note
}

function findOffByDefaultEntry(ask: {
  readonly page: string
  readonly feature: string
  readonly version?: string | undefined
  readonly os?: string | undefined
  readonly alreadyShownWithSetting?: boolean
}): OffByDefaultEntry | undefined {
  if (ask.alreadyShownWithSetting === true || ask.version === undefined) return undefined
  const members = FEATURE_GROUPS[ask.feature]
  const features = members === undefined ? [ask.feature] : [ask.feature, ...members]
  return OFF_BY_DEFAULT.find(
    (one) =>
      one.page === ask.page &&
      features.includes(one.feature) &&
      one.versions.some(
        (v) =>
          sameBuild(v.version, ask.version!) &&
          (v.os === null || (ask.os !== undefined && v.os.toLowerCase() === ask.os.toLowerCase())),
      ),
  )
}

export function offByDefaultFor(ask: {
  readonly page: string
  readonly feature: string
  readonly version?: string | undefined
  readonly os?: string | undefined
  readonly alreadyShownWithSetting?: boolean
}): OffByDefault | undefined {
  const entry = findOffByDefaultEntry(ask)
  return entry === undefined
    ? undefined
    : {
        // Alacritty copies as it ships and only refuses to read: "off by default" beside its group said neither works.
        note:
          entry.feature.endsWith("osc52-read") && ask.feature !== entry.feature
            ? READING_OFF_NOTE
            : OFF_BY_DEFAULT_NOTE,
        whoNamesIt: entry.builtOn
          ? `The ${linkOpens(entry.url)} of ${entry.builtOn}, which ${entry.program} is built on,`
          : `${entry.program}’s ${linkOpens(entry.url)}`,
        setting: entry.setting,
        url: entry.url,
        readOn: entry.readOn,
        tried: [entry.appMust, triedWithSetting(entry.withSetting)].filter(Boolean).join(" "),
      }
}

/** The words a red row carries beside its status, on every page (#45888). */
export const OFF_BY_DEFAULT_NOTE = "off by default"
const READING_OFF_NOTE = "reading is off by default"

interface SettingSubject {
  /** The terminal's page, as the list names it (probes.data.ts); without it nothing is known about its settings. */
  readonly page?: string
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
 * cannot name another version. The terminal's page comes with its results: the pages used to hand it over one by one, and
 * the tables, the bars and the app comparisons forgot to, so 30 cards said a plain "Unsupported" (page review of Dec 28). A
 * setting this run already switched on for this feature, or the result's own supplement, says it on the card itself.
 */
export function offByDefaultOf(
  featureId: string,
  subject: SettingSubject | undefined,
  result: SettingResult | undefined,
): OffByDefault | undefined {
  if (!subject?.page || !result || (result.joined?.status ?? result.status) !== "unsupported") return undefined
  const run = result.origin ? subject.sources?.[result.origin.runId] : undefined
  return offByDefaultFor({
    page: subject.page,
    feature: featureId,
    version: run?.subject?.version,
    os: run?.subject?.os ?? undefined,
    alreadyShownWithSetting: Boolean(
      nonDefaultSettingQualifier(run?.nonDefaultSetting, result.origin?.resultId ?? featureId) || result.supplement,
    ),
  })
}

/**
 * The setting that turns on Kitty image transmission for a library whose display card is Untestable at default
 * settings because no image could be sent (#34529). Never produces an "off by default" row mark.
 */
export function kittyTransmitSettingForDisplay(ask: {
  readonly page?: string
  readonly subjectKind?: string
  readonly featureId: string
  readonly status?: string
  readonly version?: string
  readonly os?: string | null
  readonly nonDefaultSetting?: Parameters<typeof nonDefaultSettingQualifier>[0]
}): string | undefined {
  if (
    ask.subjectKind !== "lib" ||
    ask.featureId !== "extensions.kitty-graphics.display" ||
    ask.status !== "untestable" ||
    !ask.page ||
    ask.nonDefaultSetting !== undefined
  ) {
    return undefined
  }
  const entry = findOffByDefaultEntry({
    page: ask.page,
    feature: "extensions.kitty-graphics.transmit",
    version: ask.version,
    os: ask.os ?? undefined,
  })
  // #34529 Piece 128 B11: a setting with appMust (e.g. vterm.js `kittyGraphicsImages: true`, which only answers `a=q`
  // queries OK without storing or showing images) does not turn image display on.
  if (!entry || entry.appMust) return undefined
  return entry.setting
}

/** The part of the site's data the list is held against. */
export interface OffByDefaultSite {
  readonly features: readonly { readonly id: string }[]
  readonly backends: readonly { readonly name: string }[]
  readonly meta: Readonly<Record<string, { readonly label?: string } | undefined>>
  readonly selectedByBackend: Readonly<
    Record<
      string,
      {
        readonly selected: {
          readonly page?: string
          readonly sources?: Readonly<
            Record<
              string,
              {
                readonly nonDefaultSetting?: { readonly features?: readonly string[] } | null
                readonly subject?: { readonly version?: string | null; readonly os?: string | null }
              }
            >
          >
          readonly featureResults?: Readonly<
            Record<
              string,
              {
                readonly supplement?: unknown
                readonly origin?: { readonly runId: string; readonly resultId?: string }
              }
            >
          >
        }
      }
    >
  >
}

/**
 * What's wrong with the list, measured against the data the site is built from. The build asks this while it holds that
 * data (scripts/generate-analysis.ts) and stops on any answer: loading every stored run a second time for it took a test
 * three minutes.
 */
export function offByDefaultProblems(
  site: OffByDefaultSite,
  entries: readonly OffByDefaultEntry[] = OFF_BY_DEFAULT,
): string[] {
  const problems: string[] = []
  for (const [key, { selected }] of Object.entries(site.selectedByBackend))
    if (selected.page !== key.split("@")[0]!)
      problems.push(`${key}: its results say they belong to ${JSON.stringify(selected.page)}, so no setting would show`)
  const pages = new Set(site.backends.map((one) => one.name))
  const features = new Set(site.features.map((one) => one.id))
  for (const entry of entries) {
    const siteName = site.meta[entry.page]?.label ?? entry.page
    if (!pages.has(entry.page)) problems.push(`${entry.page}: the site has no such page`)
    else if (!siteName.startsWith(entry.program) && !entry.program.startsWith(siteName))
      problems.push(
        `${entry.page}: the site calls it ${JSON.stringify(siteName)}, the list ${JSON.stringify(entry.program)}`,
      )
    if (!features.has(entry.feature)) problems.push(`${entry.feature}: the site has no such feature`)
    for (const [page, { selected }] of Object.entries(site.selectedByBackend)) {
      if (page !== entry.page && !page.startsWith(entry.page + "@")) continue
      const result = selected.featureResults?.[entry.feature]
      if (result === undefined) continue
      const run = result.origin === undefined ? undefined : selected.sources?.[result.origin.runId]
      // #45920 E10 (@cpo/term, 2026-12-25): the row is weighed against the card it stands on — the same system and
      // build — not against another system's run. Alacritty's Linux run switched OSC 52 reading on; the Mac card,
      // whose own run did not, still owes the setting's name.
      const measured = run?.subject?.version ?? ""
      const onThisCard = entry.versions.some(
        (one) =>
          one.os !== null &&
          one.os.toLowerCase() === (run?.subject?.os ?? "").toLowerCase() &&
          (one.version === measured || (dateOf(one.version) ?? "-") === (dateOf(measured) ?? "+")),
      )
      const named = run?.nonDefaultSetting?.features?.includes(result.origin?.resultId ?? entry.feature) === true
      if (onThisCard && (Boolean(result.supplement) || named))
        problems.push(
          `${page} ${entry.feature}: this card's own run already shows it with the setting on, so the row belongs out of the list`,
        )
    }
  }
  return problems
}
