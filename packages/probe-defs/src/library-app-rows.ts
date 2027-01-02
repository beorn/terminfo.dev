import { declaredUntestableResult, isFencedSilence, reportsDecidedOutcome } from "./helpers.ts"
import type { LibProbeSource, ProbeCallbackResult, ProbeDefinition } from "./types.ts"

/**
 * Rows a library leaves to the app that uses it (#48916, @cto 429184f6): the app has to write, store or delete
 * something itself, so neither a yes nor a no would be the library's own. Data the app only hands over (a color, a
 * size) is no such row.
 *
 * `stands` says which measured results are the library's own all the same: a yes; a yes or a no, where only the
 * library's own mode report can decide; all but silence, where only a question that got no reply between two
 * answered ones is the app's, so a wrong reply or a broken test stays what it is; or neither, where the adapter
 * can't run its library as shipped yet and answers in its place.
 */
type AppRows = {
  readonly reason: string
  readonly ids: readonly string[]
  readonly stands: "yes" | "yes or no" | "all but silence" | "neither"
}

/** Said by the write too (extensions.ts appJobHandoff). */
export const XTERM_NO_CLIPBOARD =
  "Untestable: @xterm/headless has no clipboard and leaves both writing and reading it to the app."

export const LIBRARY_APP_ROWS: Readonly<Record<string, readonly AppRows[]>> = {
  xterm: [
    {
      reason: "Untestable (headless package): @xterm/headless raises a color event and answers nothing itself.",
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
        "Untestable (headless package, once the app allows it): @xterm/headless only raises an event for this size.",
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
    {
      // #34529 Piece 124 item 1: InputHandler.ts:123,2948-2954 stores _iconName privately ("Note: Icon name is not
      // exposed.") with no event or public getter; Termless reads _core._inputHandler._iconName.
      reason:
        "Untestable: @xterm/headless stores the icon name in a private field and exposes no API for an app to read it.",
      ids: ["extensions.osc1-icon"],
      stands: "neither",
    },
    {
      // #34529 Piece 124 (@cpo/term b793c1f2): OSC 0 requires both labels; InputHandler.ts:292 fires public
      // onTitleChange for the title half, while the icon half stays in private _iconName and cannot be read.
      reason:
        "Untestable: @xterm/headless changes the window title on OSC 0, but stores the icon name in a private field that no app can read.",
      ids: ["extensions.osc0-icon-title"],
      stands: "neither",
    },
    {
      // Like the write, which the package hands to the app: it has no clipboard to read from (page review of Dec 27).
      reason: XTERM_NO_CLIPBOARD,
      ids: ["extensions.osc52-read"],
      stands: "all but silence",
    },
    {
      // #34529 Piece 126 item 2: @xterm/headless sends no keys, and @xterm/xterm's own keyboard encoder
      // (CoreBrowserTerminal.ts:1043 -> Keyboard.ts:38-40 evaluateKeyboardEvent) never reads applicationKeypad.
      reason:
        "Untestable: @xterm/headless sends no keys, and xterm.js's own key handling never uses application keypad mode.",
      ids: ["modes.application-keypad"],
      stands: "neither",
    },
  ],
  "ghostty-native": [
    // stream_terminal.zig, Effects: functions of the app's, null by default; our adapter gives reply delivery and the
    // size only, as DA1's row already says. "(app, no reply)" is the mark by which the collector keeps an answer that
    // only its two repeat passes could prove (headless-batch.ts).
    {
      reason:
        "Untestable (app, no reply): libghostty-vt asks the app for this answer, and our test's app gives it none.",
      ids: ["device.secondary-da", "device.tertiary-da", "device.dsr-996-color-scheme"],
      stands: "all but silence",
    },
    {
      reason:
        "Untestable (app, no reply): libghostty-vt answers this only when the app takes the reports, and our test's doesn't.",
      ids: ["extensions.osc7501-query"],
      stands: "all but silence",
    },
    {
      // #34529 Piece 124 item 2: libghostty-vt 1.1.0 implements OSC 5522 (stream_terminal.zig:1168-1649) and marks
      // mode 5522 .not_recognized at stream_terminal.zig:2028-2034 only because headless main.zig leaves
      // effects.clipboard_read == null.
      reason:
        "Untestable: libghostty-vt reports mode 5522 as not recognized unless the app supplies a clipboard reader, and our adapter gives it none.",
      ids: ["extensions.osc5522-clipboard"],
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
    {
      reason:
        "Untestable (no setup): libvterm ships with its alternate screen off, and this mode turns the wheel into arrow keys only there.",
      ids: ["modes.alt-scroll-1007"],
      stands: "yes or no",
    },
  ],
  kitty: [
    {
      reason: "Untestable: Kitty's library keeps no title stack; its app does.",
      ids: ["device.xtwinops-22", "device.xtwinops-23"],
      stands: "neither",
    },
    {
      // #34529 Piece 124 item 1: screen.c:3849 invokes callbacks.icon_changed and kitty/window.py:1741-1742 is `pass`;
      // Termless bridge.py stores self.icon_label in the app's place.
      reason:
        "Untestable: Kitty's library passes icon changes to the app, whose handler does nothing; our adapter stores the label in its place.",
      ids: ["extensions.osc1-icon"],
      stands: "neither",
    },
    {
      // #34529 Piece 124 (@cpo/term b793c1f2): OSC 0 requires both labels; Kitty's Window.title_changed updates the
      // title, while Window.icon_changed is `pass` so the icon name cannot be read.
      reason:
        "Untestable: Kitty's library changes the window title on OSC 0, but passes icon changes to an app handler that does nothing; our adapter stores the icon name in its place.",
      ids: ["extensions.osc0-icon-title"],
      stands: "neither",
    },
    {
      // #48916 (@cto ee7eb947, 6010b286) & #34529 Piece 80 point 1: kitty/options/definition.py:3243-3244 ships
      // clipboard_control with read-clipboard-ask (clipboard.py:624-635 asks a human), while our adapter pre-grants reads.
      reason:
        "Untestable: Kitty's library asks a person before answering a clipboard read, and our adapter grants reads in the app's place.",
      ids: ["extensions.osc52-clipboard", "extensions.osc52-read"],
      stands: "neither",
    },
    {
      // #34529 Piece 126 item 3: Kitty's C Screen delegates OSC 99 to the desktop host; Termless bridge.py wires a
      // synthetic DesktopIntegration(None) solely for p=? capability queries and drops every real notification.
      reason:
        "Untestable: Kitty's app shows notifications; our adapter answers the capability question in its place and drops real notifications.",
      ids: ["extensions.osc99-kitty-notify"],
      stands: "neither",
    },
  ],
  vterm: [
    {
      // #34529 Piece 126 item 5: vterm 0.17.1 screen.ts:1758-1762 keeps locale, fontSize and fontWindowSize in private
      // closure variables with no getters, callbacks, signals, or snapshot fields; setting them changes nothing.
      reason:
        "Untestable: vterm.js answers with a fixed internal value that no app can read, and setting it changes nothing.",
      ids: ["extensions.osc701-locale", "extensions.osc7770-font-size", "extensions.osc7777-font-window-size"],
      stands: "neither",
    },
  ],
  vt100: [
    {
      // Same no-setup rule as xterm above (#34529 Piece 80 point 1): vt100/src/screen.ts:598-616 ignores all OSCs (no
      // OSC 4 palette), :253-259 drops #-intermediate CSIs, and :586-587 only reports hardcoded #P/#Q (fails CSI 12345 # Z).
      reason:
        "Untestable (no setup): OSC 4 colour setup does not work on this library, so this command has nothing to act on.",
      ids: ["modes.xtpushcolors", "modes.xtpopcolors"],
      stands: "yes or no",
    },
  ],
  vt220: [
    {
      // Same no-setup rule as xterm above (#34529 Piece 80 point 1): vt220/src/screen.ts:793-811 ignores all OSCs (no
      // OSC 4 palette), :412-423 drops #-intermediate CSIs, and :763-764 only reports hardcoded #P/#Q (fails CSI 12345 # Z).
      reason:
        "Untestable (no setup): OSC 4 colour setup does not work on this library, so this command has nothing to act on.",
      ids: ["modes.xtpushcolors", "modes.xtpopcolors"],
      stands: "yes or no",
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
      if (!row || (row.stands !== "neither" && result.pass === true)) return result
      if (row.stands === "yes or no" && reportsDecidedOutcome(result)) return result
      if (row.stands === "all but silence" && !isFencedSilence(result.observation)) return result
      const declared = declaredUntestableResult(row.reason, { backend: ctx.backendName, featureId: definition.id })
      return result.hostRecipeCauses ? { ...declared, hostRecipeCauses: result.hostRecipeCauses } : declared
    },
  }
}
