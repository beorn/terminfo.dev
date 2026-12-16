/**
 * @failure An urxvt 1015 report without the +32 button offset is graded as support, or SGR is still on when 1015 is set.
 * @level l1
 * @consumer input.urxvt-mouse app arm (#45557, LIST-C)
 * @testonly none
 */
import { expect, test } from "vitest"
import { isUrxvtMouse, URXVT_CLICK_SETUP } from "./input.ts"

test("an urxvt report must carry the 32 button offset", () => {
  expect(isUrxvtMouse("\x1b[32;5;3M")).toBe(true)
  expect(isUrxvtMouse("\x1b[35;5;3M")).toBe(true)
  expect(isUrxvtMouse("\x1b[0;5;3M")).toBe(false)
  expect(isUrxvtMouse("\x1b[1;5;3M")).toBe(false)
  expect(isUrxvtMouse("\x1b[<0;5;3M")).toBe(false)
})

test("SGR is switched off before 1015 is switched on", () => {
  expect(URXVT_CLICK_SETUP).toBe("\x1b[?1006l\x1b[?1015h")
})
