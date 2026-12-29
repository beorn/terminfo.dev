import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { TerminalBackend, TerminalOptions } from "@termless/core"
import { HOST_INPUT_NAMES, type HostInputName } from "@terminfo/probe-defs"

/**
 * The one terminal this harness declares to every headless engine: 80x24 cells of 10x20 pixels, an 800x480 text area.
 * The pixel geometry is a declared host input, not a measured metric; no backend holds a default for it.
 */
export const HEADLESS_TERMINAL = {
  cols: 80,
  rows: 24,
  pixelGeometry: { cellWidth: 10, cellHeight: 20 },
} as const satisfies TerminalOptions

/**
 * A library whose normal start can't be called without the number of history lines gets one from us, as it gets the size
 * (#48916, @cto c28a7652). vt100 0.18.1, src/parser.rs: Parser::new demands it; the short start, Parser::default(),
 * keeps none. A number the normal start fills in itself never belongs here: that is the library's own setting.
 */
export const HISTORY_LINES_FROM_APP: Readonly<Record<string, number>> = { "vt100-rust": 1000 }

/**
 * Start a library as it ships (#48916): our adapter then adds nothing to it. An adapter that can't leave its additions
 * out refuses, and starts as before; the run records which of the two it was, and library-app-rows.ts names the rows
 * where that adapter would answer in the library's place.
 */
export function startAsShipped(
  backend: Pick<TerminalBackend, "init" | "name">,
): "yes" | `yes, with ${number} history lines from the app` | "refused by the adapter" {
  const lines = HISTORY_LINES_FROM_APP[backend.name]
  const history = lines === undefined ? {} : { scrollbackLimit: lines }
  try {
    backend.init({ ...HEADLESS_TERMINAL, ...history, asShipped: true } as TerminalOptions)
    return lines === undefined ? "yes" : `yes, with ${lines} history lines from the app`
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("asShipped is not supported")) throw error
    backend.init(HEADLESS_TERMINAL)
    return "refused by the adapter"
  }
}

/** A Termless from before `asShipped` ignores the option without a word, and the run would claim what it didn't do. */
export function requireAsShippedOption(checkout: string): void {
  const file = join(checkout, "src/terminal/types.ts")
  if (!/\basShipped\?: boolean\b/.test(readFileSync(file, "utf8"))) {
    throw new Error(
      `This Termless can't start a library as it ships: ${file} has no asShipped. Update vendor/termless.`,
    )
  }
}

/**
 * The host inputs collector.collectionAttempt declares supplied, read from the same object every engine is initialized
 * with, so the record and the engine's input cannot disagree. A clipboard read permission is supplied only when the
 * loaded engine itself reports an option that grants it (Kitty clipboard_control or Alacritty osc52); the collector passes that
 * engine-reported control, never a value of its own.
 */
export function declaredHostInputs(
  asShipped: "not started" | ReturnType<typeof startAsShipped>,
  clipboardControl?: readonly string[],
): Record<HostInputName | "as-shipped", string> {
  const readPermission = clipboardControl?.includes("osc52=CopyPaste")
    ? "osc52=CopyPaste"
    : clipboardControl?.includes("read-clipboard")
      ? `clipboard_control ${clipboardControl.join(" ")}`
      : "not-supplied"
  const inputs = Object.fromEntries(
    HOST_INPUT_NAMES.map((name) => [
      name,
      name === "pixel-geometry"
        ? JSON.stringify(HEADLESS_TERMINAL.pixelGeometry)
        : name === "clipboard-read-permission"
          ? readPermission
          : "not-supplied",
    ]),
  ) as Record<HostInputName, string>
  return { ...inputs, "as-shipped": asShipped }
}
