// @failure A run measures our adapter's additions as the library's, or doesn't say which of the two it measured (#48916).
// @level l1
import { expect, test } from "vitest"
import { declaredHostInputs, HEADLESS_TERMINAL, startAsShipped } from "./headless-terminal.ts"

function recorder(refusal?: string) {
  const starts: unknown[] = []
  return {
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
