import { declaredUntestableResult, reportsDecidedOutcome } from "./helpers.ts"
import type { LibProbeSource, ProbeCallbackResult, ProbeDefinition } from "./types.ts"

/**
 * Rows a library leaves to the app that uses it (#48916, @cto 429184f6): the app has to write, store or delete
 * something itself, so neither a yes nor a no would be the library's own. Data the app only hands over (a color, a
 * size) is no such row.
 *
 * `stands` says which measured results are the library's own all the same: a yes; a yes or a no, where only the
 * library's own mode report can decide; or neither, where the adapter can't run its library as shipped yet and
 * answers in its place.
 */
type AppRows = {
  readonly reason: string
  readonly ids: readonly string[]
  readonly stands: "yes" | "yes or no" | "neither"
  /** Where the row is the app's only in one kind of run; a broken test there stays open. */
  readonly when?: (ctx: LibProbeSource) => boolean
}

const MOUSE: AppRows = {
  reason: "Untestable: the library keeps the mouse setting and has no mouse encoder; the app writes the report.",
  ids: ["input.button-event-mouse", "input.pixel-mouse", "input.urxvt-mouse", "input.x10-mouse"],
  stands: "yes or no",
  when: (ctx) => !ctx.capabilities.extensions.has("mouse-encoding"),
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
      stands: "yes",
    },
    {
      reason:
        "Untestable (headless package, once the app allows it): @xterm/headless 6.0.0 only raises an event for this size.",
      ids: ["device.xtwinops-14", "device.xtwinops-16"],
      stands: "yes",
    },
    {
      // The same words as noSetupResult writes for OSC 30001 and 30101.
      reason:
        "Untestable (no setup): OSC 4 colour setup does not work on this library, so this command has nothing to act on.",
      ids: ["modes.xtpushcolors", "modes.xtpopcolors"],
      stands: "yes or no",
    },
  ],
  vterm: [MOUSE],
  alacritty: [MOUSE],
  "vt100-rust": [
    {
      reason: MOUSE.reason,
      ids: ["input.button-event-mouse", "input.x10-mouse", "modes.mouse-sgr", "modes.utf8-mouse-1005"],
      stands: "neither",
    },
  ],
  libvterm: [
    {
      reason: "Untestable: libvterm hands lines that scroll off to the app and keeps no history of its own.",
      ids: ["scrollback.accumulate", "scrollback.total-lines", "scrollback.alt-screen", "erase.screen.scrollback"],
      stands: "yes",
    },
    {
      // modes.alt-screen.enter measures the missing second screen itself, in the same run.
      reason:
        "Untestable (no setup): libvterm ships with its alternate screen off, so modes.alt-screen.enter shows no second screen to leave.",
      ids: ["modes.alt-screen.exit"],
      stands: "yes",
    },
  ],
  kitty: [
    {
      reason: "Untestable: Kitty's library keeps no title stack; its app does.",
      ids: ["device.xtwinops-22", "device.xtwinops-23"],
      stands: "neither",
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
      if (!row || row.when?.(ctx) === false || (row.stands !== "neither" && result.pass === true)) return result
      if (row.stands === "yes or no" && reportsDecidedOutcome(result)) return result
      const declared = declaredUntestableResult(row.reason, { backend: ctx.backendName, featureId: definition.id })
      return result.hostRecipeCauses ? { ...declared, hostRecipeCauses: result.hostRecipeCauses } : declared
    },
  }
}
