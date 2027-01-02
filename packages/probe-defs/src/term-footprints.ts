/**
 * What a mutation probe may touch, declared once per probe id.
 *
 * A process-scoped owner basis is the only one a collector issues, and it admits every footprint. A
 * window-scoped basis refuses every cell by name: the window arm and its restore ledger are gone, so no
 * basis can prove it contains a mutation (#34148, @cto a4fc490d condition 1). A probe that needs a
 * disposal grant and is missing here has an UNDECLARED footprint and refuses at admission — never a
 * default.
 *
 * The split is decided from what the callback does, not the feature's name. Two entries were checked
 * against their bodies because their names suggest wider effects:
 * - `modes.color-scheme-reporting` sets and resets reporting mode 2031 on this surface
 *   (`helpers.ts` decrpmModeProbe). It switches light and dark only where the run brought its own desktop portal
 *   (`switchColorScheme`), never a person's own setting.
 * - `modes.focus-tracking` moves OS focus to a helper window and back, proven by its own focus
 *   witness (`input.ts` focusTracking1004); it writes no preference.
 *
 * `app-instance` is refused pending measurement: Terminal.app may hold one colour table per app
 * instance, so a throwaway window may still mutate shared state. The OSC 4 cross-window read decides
 * it (@cto condition 4). `machine` is refused outright.
 */
export type TermFootprint = "window" | "app-instance" | "machine"

/**
 * What a verified owner basis covers. The process arm (a terminal process this run started) covers
 * its whole app instance and admits every footprint, exactly as it does today. `window` stays in the
 * type only so stored runs that name it still load; no arm may issue it, and it admits nothing.
 */
export type OwnerBasisScope = "process" | "window"

/** Why a footprint is not `window`, where that is not obvious from the id alone. */
export const TERM_FOOTPRINT_NOTES: Readonly<Record<string, string>> = {
  "modes.color-scheme-reporting":
    "sets then resets reporting mode 2031 on this surface only; switches light and dark only on the run's own portal",
  "modes.focus-tracking": "moves OS focus to a helper window and back, proven by its focus witness",
  "extensions.osc22-pointer":
    "pointer shape per surface; pointer position is a transient global effect with a readback restore",
  "modes.bracketed-paste": "reaches the pasteboard; clipboard custody is not window custody",
}

export const TERM_FOOTPRINTS: Readonly<Record<string, TermFootprint>> = {
  // Window-confined: mode state, own grid, own window geometry.
  "cursor.cup-boundaries": "window",
  "modes.alt-screen.enter": "window",
  "modes.alt-scroll-1007": "window",
  "modes.application-cursor": "window",
  "modes.auto-wrap": "window",
  "modes.deccolm": "window",
  "modes.decsclm": "window",
  "modes.reverse-video": "window",
  "modes.synchronized-output": "window",
  "reset.soft": "window",
  "extensions.reflow": "window",
  "text.wrap": "window",
  "scrollback.viewport-hold-output": "window",
  "modes.color-scheme-reporting": "window",
  "modes.focus-tracking": "window",
  "modes.mouse-tracking": "window",
  "modes.mouse-sgr": "window",
  "modes.mouse-all": "window",
  "modes.utf8-mouse-1005": "window",
  "extensions.osc22-pointer": "window",

  // Window-confined colour resets (@cto 03d0efca, #34080): live Terminal.app 2.15 Window A/B/C + plist XML diff
  // proved OSC 4/10/11/12 mutate strictly per-window with exact restoration via 104/110/111/112 and zero profile
  // writes (other Terminal.app versions do not inherit without their own reading).
  "extensions.osc104-reset-palette": "window",
  "extensions.osc110-reset-fg": "window",
  "extensions.osc111-reset-bg": "window",
  "extensions.osc112-reset-cursor": "window",
  // The OSC 10, 11 and 12 queries set and reset the colour slot on a silent first read (#44175 B2 / #45888 Piece 122),
  // the same window-confined colour slots and restorations that OSC 110, 111 and 112 proved above.
  "extensions.osc10-fg-color": "window",
  "extensions.osc11-bg-color": "window",
  "extensions.osc12-cursor-color": "window",

  // Window-confined highlight reset (#39336): live Terminal.app 2.15 two-window probe 2026-11-28 10:01 PST (#39207 event):
  // window 1 set OSC 17 to rgb:3030/6060/9090 while window 2 kept its own rgb:3370/4e03/5eba, and OSC 117
  // restored window 1. Other Terminal.app versions do not inherit without their own reading.
  "extensions.osc117-reset-highlight-bg": "window",

  // Window-confined OSC silence rows (#41691): each clears its own grid, prints its unknown OSC reports and reads its
  // own cells back (osc-silence.ts silentOscProbe). Its disposal grant (d690f486) covers the grid it overwrites; no
  // report is a control the terminal is known to apply beyond that window.
  "extensions.osc7501-silent": "window",
  "extensions.osc7577-silent": "window",
  "extensions.osc88-silent": "window",

  // App-instance: pointer/highlight tables that may be shared across windows.
  "extensions.osc113-reset-pointer-fg": "app-instance",
  "extensions.osc114-reset-pointer-bg": "app-instance",
  "extensions.osc119-reset-highlight-fg": "app-instance",

  // Machine: shared pasteboard.
  "modes.bracketed-paste": "machine",
}

/** The footprint a probe declares, or undefined when it declares none. */
export function termFootprintFor(id: string): TermFootprint | undefined {
  return TERM_FOOTPRINTS[id]
}

/**
 * Does a basis with this scope cover this cell's footprint?
 * - no scope on the basis refuses (a basis must say what it covers)
 * - an undeclared footprint refuses
 * - `process` covers everything the run's own terminal process owns, which is the whole instance —
 *   the behaviour every existing process-owned run has today, unchanged
 * - `window` admits nothing: no arm issues it, and a window-scoped basis cannot prove it contains a cell
 */
export function basisScopeAdmits(scope: OwnerBasisScope | undefined, id: string): boolean {
  if (scope === undefined) return false
  const footprint = TERM_FOOTPRINTS[id]
  if (footprint === undefined) return false
  return scope === "process"
}

/** The refusal sentence names the cell, its declared footprint and the basis scope it met. */
export function basisScopeRefusal(scope: OwnerBasisScope | undefined, id: string): string {
  const footprint = TERM_FOOTPRINTS[id]
  const what = footprint === undefined ? `footprint undeclared for ${id}` : `${id} declares footprint ${footprint}`
  if (scope === undefined) return `${what}; this owner basis declares no scope, so it covers nothing`
  if (scope === "window") {
    return `${what}; no collector issues a window-scoped owner basis, so it covers nothing`
  }
  return `${what}; a ${scope}-scoped owner basis does not cover it`
}
