/**
 * #44173: one Bun version everywhere. Every place this repository declares the Bun it runs on names the same
 * release, so CI, the measurement and deploy workflows, the package manager field, the vendor kit and the Nix
 * devshell cannot drift apart again (before this test they read 1.4.2, 1.4.3, 1.4.4 and `latest`).
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const BUN = "1.4.5"
const root = join(import.meta.dirname, "..")
const read = (path: string): string => readFileSync(join(root, path), "utf8")
const workflows = readdirSync(join(root, ".github/workflows"))
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => `.github/workflows/${name}`)

describe("one Bun version everywhere (#44173)", () => {
  it.each(workflows)("%s pins Bun 1.4.5 wherever it sets Bun up", (path) => {
    const text = read(path)
    const pins = [...text.matchAll(/bun-version:\s*["']?([^\s"']+)/g)].map((match) => match[1])
    expect(pins).toEqual(pins.map(() => BUN))
    // A version file must be the one this test pins (packageManager), never another source.
    const files = [...text.matchAll(/bun-version-file:\s*["']?([^\s"']+)/g)].map((match) => match[1])
    expect(files).toEqual(files.map(() => "package.json"))
  })

  it("the workflows that set up Bun are found, so the scan above is not vacuous", () => {
    expect(workflows.filter((path) => /bun-version/.test(read(path))).length).toBeGreaterThanOrEqual(6)
  })

  it("package.json's packageManager names the same Bun", () => {
    expect((JSON.parse(read("package.json")) as { packageManager?: string }).packageManager).toBe(`bun@${BUN}`)
  })

  it("vendor-kit.json, which generates the kit workflows, names the same Bun", () => {
    expect((JSON.parse(read("vendor-kit.json")) as { vars: { bunVersion: string } }).vars.bunVersion).toBe(BUN)
  })

  it("the Nix devshell pins the same Bun", () => {
    expect(read("flake.nix")).toContain(`safeBunVersion = "${BUN}";`)
  })
})
