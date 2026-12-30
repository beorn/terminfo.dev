/**
 * @failure Letters that stay the same count as a No although Windows doesn't have the font, or nobody could tell.
 * @level l0
 * @consumer The OSC 710 font test on a Windows terminal.
 */
import { expect, test } from "vitest"
import { readInstalledFont, type WindowsFontOs } from "./windows-fonts.ts"

const MACHINE = [
  "",
  "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
  "    Arial (TrueType)    REG_SZ    arial.ttf",
  "    Cambria & Cambria Math (TrueType)    REG_SZ    cambria.ttc",
  "    Cascadia Mono Regular (TrueType)    REG_SZ    CascadiaMono.ttf",
  "    Courier New (TrueType)    REG_SZ    cour.ttf",
  "    Courier New Bold (TrueType)    REG_SZ    courbd.ttf",
  "",
].join("\r\n")

const fonts = (over: { machine?: string; user?: string; gone?: string } = {}) => {
  const looked: string[] = []
  const os: WindowsFontOs = {
    root: "C:\\Windows",
    registry: (key) => (key.startsWith("HKLM\\") ? ("machine" in over ? over.machine : MACHINE) : over.user),
    exists: (path) => {
      looked.push(path)
      return path !== over.gone
    },
  }
  return { looked, read: (family: string) => readInstalledFont(family, os) }
}

test("a listed font whose file is there is installed", () => {
  const { read, looked } = fonts()
  expect(read("Courier New")).toEqual({
    installed: true,
    basis: "Courier New is listed as cour.ttf, and that file exists",
  })
  expect(looked).toEqual(["C:\\Windows\\Fonts\\cour.ttf"])
  expect(read("courier new").installed).toBe(true)
  expect(read("Cambria Math").installed).toBe(true)
})

test("a font of one user is found by its full path", () => {
  const file = "C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows\\Fonts\\Mine.otf"
  const { read, looked } = fonts({ user: `\r\n    Mine (OpenType)    REG_SZ    ${file}\r\n` })
  expect(read("Mine").installed).toBe(true)
  expect(looked).toEqual([file])
})

test("a font that isn't listed, or whose file is gone, is not installed", () => {
  expect(fonts().read("Menlo")).toEqual({ installed: false, basis: "none of the 5 listed faces is Menlo" })
  expect(fonts({ gone: "C:\\Windows\\Fonts\\cour.ttf" }).read("Courier New")).toEqual({
    installed: false,
    basis: "Courier New is listed as cour.ttf, and that file is gone",
  })
})

test("nothing is claimed when the list can't be read, is empty, or has only a longer name", () => {
  for (const machine of [undefined, "", "ERROR: Access is denied.\r\n"]) {
    expect(
      fonts({ machine, user: "    Courier New (TrueType)    REG_SZ    cour.ttf\r\n" }).read("Courier New"),
    ).toEqual({
      installed: undefined,
      basis: "the machine's font list could not be read",
    })
  }
  expect(fonts().read("Cascadia Mono")).toEqual({
    installed: undefined,
    basis: "only Cascadia Mono Regular is listed, not Cascadia Mono",
  })
})

test.skipIf(process.platform === "win32")("a computer without that list answers that it couldn't read it", () => {
  expect(readInstalledFont("Courier New").installed).toBeUndefined()
})
