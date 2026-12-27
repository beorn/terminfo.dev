/**
 * #48916 (@cto 429184f6): a library may need one value from the app that uses it, such as a color or the size of a cell,
 * and do the rest itself. That result is the library's own, and its row says which value came from the app. Where the
 * app has to act or write the answer, the row is Untestable instead (probe-defs library-app-rows.ts).
 */
const COLORS = [
  "extensions.osc4-palette",
  "extensions.osc104-reset-palette",
  "extensions.osc110-reset-fg",
  "extensions.osc111-reset-bg",
  "extensions.osc112-reset-cursor",
] as const

const APP_SUPPLIES: Readonly<Record<string, readonly { readonly value: string; readonly ids: readonly string[] }[]>> = {
  alacritty: [
    { value: "the color", ids: COLORS },
    { value: "the cell size", ids: ["device.xtwinops-14"] },
  ],
  "ghostty-native": [{ value: "the size", ids: ["device.xtwinops-14", "device.xtwinops-16", "device.xtwinops-18"] }],
  libvterm: [
    { value: "the clipboard's text", ids: ["extensions.osc52-read", "extensions.osc52-clipboard"] },
    {
      value: "UTF-8 mode",
      ids: ["charsets.utf8", "text.wide.cjk", "text.wide.emoji", "text.combining", "unicode.east-asian-ambiguous"],
    },
  ],
  vterm: [
    {
      value: "the cell size",
      ids: [
        "device.xtwinops-14",
        "device.xtwinops-16",
        "extensions.osc1337-cellsize",
        "extensions.osc776-cell-size",
        "extensions.sixel-geometry-report",
      ],
    },
  ],
  kitty: [{ value: "the cell size", ids: ["device.xtwinops-14", "device.xtwinops-16"] }],
  wezterm: [
    { value: "the name", ids: ["device.xtversion", "device.xtgettcap"] },
    {
      value: "the cell size",
      ids: [
        "device.xtwinops-14",
        "device.xtwinops-16",
        "extensions.osc1337-cellsize",
        "extensions.sixel-geometry-report",
      ],
    },
  ],
}

/** "the app supplies the color", for a library's Supported row; nothing for any other row. */
export function appSuppliesNote(
  subject: { readonly kind?: string | null; readonly id?: string | null } | undefined,
  featureId: string,
  status: string | undefined,
): string | undefined {
  if (status !== "supported" || subject?.kind !== "lib" || !subject.id) return undefined
  const row = APP_SUPPLIES[subject.id]?.find(({ ids }) => ids.includes(featureId))
  if (!row) return undefined
  return row.value === "UTF-8 mode" ? "the app switches UTF-8 on" : `the app supplies ${row.value}`
}

/**
 * #48916 (@cto 98d1ad3b7d): what a reader has to know about how we ran a library, said once at the top of its page.
 * Take a library out of OWN_SETTINGS as soon as its Termless adapter starts it as it ships.
 */
const OWN_SETTINGS: readonly string[] = ["headless-kitty", "vt100-rust", "ghostty-native"]
const OWN_BUILD: readonly string[] = ["wezterm", "libvterm"]

export function libraryRunNote(backendId: string): string | undefined {
  if (OWN_SETTINGS.includes(backendId)) return "We ran this library with our own settings, not the ones it ships with."
  if (OWN_BUILD.includes(backendId)) return "We measured our own build of this library, with a few small changes."
  return undefined
}
