/**
 * @failure The OSC 1337 File= header omits size=, so the xterm.js image add-on drops it and an app can never say Yes.
 * @level l1
 * @consumer extensions.iterm2-images app arm (#45557, LIST-C)
 * @testonly none
 */
import { expect, test } from "vitest"
import { iterm2ImageBody } from "./extensions.ts"

test("the OSC 1337 file header carries the decoded byte count in size=", () => {
  expect(iterm2ImageBody("AAECAw==")).toBe("1337;File=inline=1;width=3;height=3;preserveAspectRatio=0;size=4:AAECAw==")
})
