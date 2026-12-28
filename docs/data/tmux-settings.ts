/**
 * The tmux settings our runs turn on and tmux ships off. Pure, so the loader, the page's header and its rows read the
 * same words: the header named set-titles for every result when six of 251 had it, and kept a newer run's settings when
 * a reader picked an older one (page review of Dec 28, #45888).
 */
const OFF_IN_TMUX = ["focus-events", "set-titles"]

/** The settings every one of these runs turned on. One that only some had on stands on the cards measured with it. */
export function tmuxSettingsOf(configs: readonly (string | null | undefined)[]): string[] {
  const settings = configs.map((config) => new Set((config ?? "").replace(/^tmux:\s*/u, "").split(/;\s*/u)))
  return settings.length === 0 ? [] : OFF_IN_TMUX.filter((name) => settings.every((one) => one.has(`${name} on`)))
}

/** "focus-events on (off by default)"; nothing for runs that record no setting. */
export function tmuxVariant(configs: readonly (string | null | undefined)[]): string | undefined {
  const names = tmuxSettingsOf(configs)
  return names.length === 0 ? undefined : `${names.join(" and ")} on (off by default)`
}

/** Focus tracking is the one row focus-events decides: our older runs without it got no focus reports. */
export function tmuxRowNote(
  subject: { readonly kind?: string | null; readonly id?: string | null; readonly config?: string | null } | undefined,
  featureId: string,
  status: string | undefined,
): string | undefined {
  if (status !== "supported" || subject?.kind !== "mux" || subject.id !== "tmux") return undefined
  if (featureId !== "modes.focus-tracking" || !tmuxSettingsOf([subject.config]).includes("focus-events"))
    return undefined
  // Not "only with": tmux 3.8a was never asked with it off.
  return "tested with focus-events on"
}
