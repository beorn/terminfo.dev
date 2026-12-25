/**
 * #45920 (@cpo/term point 9, @dev/36's read of the bar): the bar's two names for one terminal. The popover names the
 * terminal and the system it was measured on ("tmux · Linux"); the card it opens names the terminal, and keeps the
 * platform bracket so two columns of one terminal stay apart. A setting the run was given stays out of both — the
 * page says it once under the name — while a bracket that is part of the name ("libghostty-vt (native)") stays in.
 */
export interface BarNames {
  /** The terminal's own name: the label without the platform bracket and without the run's setting. */
  readonly name: string
  /** The platform the row carries in brackets (" (Linux)"), or "" where the label names none. */
  readonly platform: string
  /** What the opened card calls it: the name with the platform bracket, so two systems of one terminal differ. */
  readonly card: string
}

/** The platform words a row adds where one terminal has more than one system ("(Linux)", probes.data.ts). */
const PLATFORM_BRACKET = / \((?:Linux|macOS|Windows)\)$/u

/** The one bracket that is a run's setting rather than part of the name: its words carry the program's default. */
const SETTING_BRACKET = / \((?=[^()]*\bdefault\b)[^()]*\)$/u

export function barNames(label: string): BarNames {
  const platform = PLATFORM_BRACKET.exec(label)?.[0] ?? ""
  const name = (platform ? label.slice(0, -platform.length) : label).replace(SETTING_BRACKET, "")
  return { name, platform, card: `${name}${platform}` }
}

/** The popover's name: the terminal and the system, the platform said once — or the card's name where no run names one. */
export function barSubject(names: BarNames, system: string): string {
  return system ? `${names.name} · ${system}` : names.card
}
