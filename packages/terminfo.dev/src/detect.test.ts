/**
 * @failure A Mac terminal isn't known by its own bundle id, because detect.ts kept a second list: WezTerm stood there as
 *   org.wezfurlong.wezterm, while the app says com.github.wez.wezterm (#34529).
 * @level l1
 * @consumer detectTerminal, which names the terminal a run is sent in for
 * @testonly none
 */
import { afterEach, expect, test, vi } from "vitest"
import { APP_BUNDLE_IDS } from "./app-bundles.ts"
import { detectTerminal } from "./detect.ts"

// Only a Mac has sw_vers and mdfind.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFileSync: (file: string) => {
    if (file === "/usr/bin/sw_vers") return "26.1\n"
    throw new Error(`${file} isn't here`)
  },
}))

const platform = Object.getOwnPropertyDescriptor(process, "platform")!
afterEach(() => {
  Object.defineProperty(process, "platform", platform)
  vi.unstubAllEnvs()
})

test.each(Object.entries(APP_BUNDLE_IDS))("on a Mac, %s is known by its bundle id %s", (name, bundleId) => {
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" })
  for (const mux of ["TMUX", "STY"]) vi.stubEnv(mux, undefined)
  vi.stubEnv("__CFBundleIdentifier", bundleId)
  expect(detectTerminal().name).toBe(name)
})
