import { declaredUntestableResult, reportsDecidedOutcome } from "./helpers.ts"
import type { LibProbeSource, ProbeCallbackResult, ProbeDefinition } from "./types.ts"

/**
 * Rows a library leaves to the app that uses it (#48916, @cto 429184f6): the app has to write, store or delete
 * something itself, so neither a yes nor a no would be the library's own. Data the app only hands over (a color, a
 * size) is no such row. A yes the library gives itself always stands. `adapterAnswers` marks an adapter that can't
 * run its library as shipped yet and gives the answer itself: there even a yes is ours, so the row never keeps it.
 */
type AppRows = { readonly reason: string; readonly ids: readonly string[]; readonly adapterAnswers?: true }

const MOUSE: AppRows = {
  reason: "Untestable: the library keeps the mouse setting and has no mouse encoder; the app writes the report.",
  ids: ["input.button-event-mouse", "input.pixel-mouse", "input.urxvt-mouse", "input.x10-mouse"],
}

export const LIBRARY_APP_ROWS: Readonly<Record<string, readonly AppRows[]>> = {
  xterm: [
    {
      reason: "Untestable (headless package): @xterm/headless 6.0.0 raises a color event and answers nothing itself.",
      ids: [
        "extensions.osc4-palette",
        "extensions.osc10-fg-color",
        "extensions.osc11-bg-color",
        "extensions.osc12-cursor-color",
        "extensions.osc104-reset-palette",
        "extensions.osc110-reset-fg",
        "extensions.osc111-reset-bg",
        "extensions.osc112-reset-cursor",
      ],
    },
    {
      reason:
        "Untestable (headless package, once the app allows it): @xterm/headless 6.0.0 only raises an event for this size.",
      ids: ["device.xtwinops-14", "device.xtwinops-16"],
    },
  ],
  vterm: [MOUSE],
  alacritty: [MOUSE],
  "vt100-rust": [
    {
      ...MOUSE,
      ids: ["input.button-event-mouse", "input.x10-mouse", "modes.mouse-sgr", "modes.utf8-mouse-1005"],
      adapterAnswers: true,
    },
  ],
  libvterm: [
    {
      reason: "Untestable: libvterm hands lines that scroll off to the app and keeps no history of its own.",
      ids: ["scrollback.accumulate", "scrollback.total-lines", "erase.screen.scrollback"],
    },
  ],
  kitty: [
    {
      reason: "Untestable: Kitty's library keeps no title stack; its app does.",
      ids: ["device.xtwinops-22", "device.xtwinops-23"],
      adapterAnswers: true,
    },
  ],
}

function appRow(backend: string, id: string): AppRows | undefined {
  return LIBRARY_APP_ROWS[backend]?.find((rows) => rows.ids.includes(id))
}

/** Applied to every definition, so a live run and a later reading of the stored run decide alike. */
export function withLibraryAppRows(definition: ProbeDefinition): ProbeDefinition {
  const lib = definition.lib
  if (!lib || !Object.keys(LIBRARY_APP_ROWS).some((backend) => appRow(backend, definition.id))) return definition
  return {
    ...definition,
    lib(ctx: LibProbeSource): ProbeCallbackResult {
      const result = lib(ctx)
      const row = appRow(ctx.backendName, definition.id)
      if (!row || (!row.adapterAnswers && reportsDecidedOutcome(result) && result.pass)) return result
      const declared = declaredUntestableResult(row.reason, { backend: ctx.backendName, featureId: definition.id })
      return result.hostRecipeCauses ? { ...declared, hostRecipeCauses: result.hostRecipeCauses } : declared
    },
  }
}
