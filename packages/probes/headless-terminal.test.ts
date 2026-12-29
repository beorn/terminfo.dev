// @failure A run measures our adapter's additions as the library's, or doesn't say which of the two it measured (#48916).
// @level l1
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"
import { declaredHostInputs, HEADLESS_TERMINAL, requireAsShippedOption, startAsShipped } from "./headless-terminal.ts"

function recorder(refusal?: string, name = "vterm") {
  const starts: unknown[] = []
  return {
    name,
    starts,
    init(options: object) {
      starts.push(options)
      if (refusal !== undefined && "asShipped" in options) throw new Error(refusal)
    },
  }
}

test("a library starts as it ships, and the run says so", () => {
  const backend = recorder()
  expect(startAsShipped(backend)).toBe("yes")
  expect(backend.starts).toEqual([{ ...HEADLESS_TERMINAL, asShipped: true }])
  expect(declaredHostInputs("yes")["as-shipped"]).toBe("yes")
})

test("vt100 (Rust) gets the number of history lines its normal start demands", () => {
  const backend = recorder(undefined, "vt100-rust")
  expect(startAsShipped(backend)).toBe("yes, with 1000 history lines from the app")
  expect(backend.starts).toEqual([{ ...HEADLESS_TERMINAL, scrollbackLimit: 1000, asShipped: true }])
})

test("an adapter that can't do it starts as before, and the run says that", () => {
  // The words are Termless's own, src/terminal/types.ts refuseAsShipped.
  const backend = recorder("kitty backend: asShipped is not supported; this adapter can't yet leave out what it adds")
  expect(startAsShipped(backend)).toBe("refused by the adapter")
  expect(backend.starts.at(-1)).toEqual(HEADLESS_TERMINAL)
})

test("any other failure at the start stays a failure", () => {
  const backend = recorder("alacritty native build is missing")
  expect(() => startAsShipped(backend)).toThrow("native build is missing")
  expect(backend.starts).toHaveLength(1)
})

test("an older Termless, which would ignore the option, is refused before the run", () => {
  const checkout = mkdtempSync(join(tmpdir(), "termless-options-"))
  mkdirSync(join(checkout, "src/terminal"), { recursive: true })
  const types = join(checkout, "src/terminal/types.ts")
  writeFileSync(types, "export interface TerminalOptions {\n  cols: number\n}\n")
  expect(() => requireAsShippedOption(checkout)).toThrow("Update vendor/termless")
  writeFileSync(types, "export interface TerminalOptions {\n  cols: number\n  asShipped?: boolean\n}\n")
  expect(() => requireAsShippedOption(checkout)).not.toThrow()
})
