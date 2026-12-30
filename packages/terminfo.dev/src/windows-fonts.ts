/**
 * Whether Windows has a font family, read from the machine's own font list before a test draws a conclusion from
 * letters that stay the same (#34529). Windows keeps that list in the registry: one line per face, with the file it
 * comes from. A line whose file is gone doesn't count.
 */
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { win32 } from "node:path"

const FONT_LIST = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"

export interface WindowsFontOs {
  /** What `reg query` prints for one key, or undefined when it failed. */
  registry(key: string): string | undefined
  exists(path: string): boolean
  /** The Windows folder; the list names its files relative to `Fonts` in it. */
  readonly root: string
}

/** `installed` is undefined when the list could not be read or has only a similar name. `basis` says what was found. */
export interface InstalledFontReading {
  readonly installed: boolean | undefined
  readonly basis: string
}

const root = process.env.SystemRoot ?? "C:\\Windows"
const system: WindowsFontOs = {
  root,
  exists: existsSync,
  registry(key) {
    const read = spawnSync(win32.join(root, "System32", "reg.exe"), ["query", key], {
      encoding: "utf8",
      // It never touches the console the test is drawing in.
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
      windowsHide: true,
    })
    return read.status === 0 ? read.stdout : undefined
  },
}

/** One line per face: `Courier New (TrueType)    REG_SZ    cour.ttf`. A collection names its families with `&`. */
function faces(list: string) {
  return [...list.matchAll(/^[ \t]+(\S.*?)[ \t]+REG_(?:EXPAND_)?SZ[ \t]+(\S.*?)[ \t]*\r?$/gmu)].map(
    ([, name, file]) => ({
      names: name!.replace(/ \((?:TrueType|OpenType)\)$/u, "").split(" & "),
      file: file!,
    }),
  )
}

export function readInstalledFont(family: string, os: WindowsFontOs = system): InstalledFontReading {
  const machine = os.registry(`HKLM\\${FONT_LIST}`)
  const listed = machine === undefined ? [] : faces(machine)
  if (listed.length === 0) return { installed: undefined, basis: "the machine's font list could not be read" }
  // Fonts that one user installed; most accounts have no such key.
  const all = [...listed, ...faces(os.registry(`HKCU\\${FONT_LIST}`) ?? "")]
  const wanted = family.toLowerCase()
  const face = all.find(({ names }) => names.some((name) => name.toLowerCase() === wanted))
  if (face) {
    const file = win32.isAbsolute(face.file) ? face.file : win32.join(os.root, "Fonts", face.file)
    const installed = os.exists(file)
    return {
      installed,
      basis: `${family} is listed as ${face.file}, and that file ${installed ? "exists" : "is gone"}`,
    }
  }
  const similar = all.find(({ names }) => names.some((name) => name.toLowerCase().startsWith(`${wanted} `)))
  if (similar) return { installed: undefined, basis: `only ${similar.names.join(" & ")} is listed, not ${family}` }
  return { installed: false, basis: `none of the ${all.length} listed faces is ${family}` }
}
