/**
 * @failure An image output scripts/linux-container-run.sh can request is missing from Terminfo's flake, so the Linux
 *   collection route cannot build its image (hh-dev e0b0f73212f4 removed them once and nothing went red, #41606).
 * @level l2 — asks the real launcher which target/preset pairs it accepts, then evaluates the real flake with nix.
 * @consumer scripts/linux-container-run.sh `nix build --impure ".#${target_id}-visual-${preset}-image"`
 * @reach fs-read flake.nix flake.lock nix/** scripts/linux-container-run.sh
 * @reach exec nix (required; its absence fails this test by name)
 * @testonly none
 */

import { spawnSync } from "node:child_process"
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const root = fileURLToPath(new URL("../", import.meta.url))
const launcher = join(root, "scripts/linux-container-run.sh")
// The flake reads only these files. Evaluating a copy of them keeps the guard off the 8 GB checkout tree, which a
// Nix without lazy trees would copy to the store for every `.#` evaluation; a flake that starts reading another
// file fails here by name until this list names it too.
const FLAKE_FILES = ["flake.nix", "flake.lock", "nix"]
const NIX_FLAGS = ["--extra-experimental-features", "nix-command flakes"]

let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "terminfo-linux-flake-"))
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** `nix …`, failing by name when nix is not installed: this guard never skips. */
function nix(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const result = spawnSync("nix", [...NIX_FLAGS, ...args], { encoding: "utf8", env, timeout: 170_000 })
  if (result.error) {
    throw new Error(
      `nix is required to evaluate Terminfo's Linux image outputs and could not run: ${result.error.message}`,
    )
  }
  return result
}

/** Every target/preset pair the real launcher accepts: candidates from its usage line, verdicts from the launcher. */
function acceptedImageOutputs(): string[] {
  const source = readFileSync(launcher, "utf8")
  const usage = /--target (\S+) \[--preset (\S+)\]/.exec(source)
  if (!usage)
    throw new Error("usage line with --target/--preset alternatives not found in scripts/linux-container-run.sh")
  const template = '".#${target_id}-visual-${preset}-image"'
  if (!source.includes(`nix build --impure ${template}`)) {
    throw new Error(`scripts/linux-container-run.sh no longer builds ${template}; update this guard with it`)
  }
  // A checkout with no flake.lock: the launcher validates its arguments first, then refuses at the root check
  // before preparing anything, so that refusal is the launcher's own "this pair is accepted".
  const probeRoot = join(dir, "argument-probe")
  mkdirSync(join(probeRoot, "scripts"), { recursive: true })
  copyFileSync(launcher, join(probeRoot, "scripts/linux-container-run.sh"))
  const accepted: string[] = []
  const targets = usage[1]!.split("|")
  for (const target of targets) {
    for (const preset of usage[2]!.split("|")) {
      const run = spawnSync(
        "bash",
        [
          join(probeRoot, "scripts/linux-container-run.sh"),
          ...["--target", target, "--preset", preset, "--clipboard-profile", "default"],
          join(probeRoot, "runs"),
        ],
        { encoding: "utf8", timeout: 10_000 },
      )
      if (run.stderr.includes("Expected the Terminfo checkout root")) accepted.push(`${target}-visual-${preset}-image`)
    }
  }
  // Every target the launcher names takes at least one preset; none accepted means this probe stopped reading it.
  const silent = targets.filter((target) => !accepted.some((output) => output.startsWith(`${target}-visual-`)))
  if (silent.length > 0) throw new Error(`launcher accepted no preset for target(s) ${silent.join(", ")}`)
  return accepted
}

describe("Terminfo Linux image flake", () => {
  it("evaluates every image output scripts/linux-container-run.sh can request", () => {
    const outputs = acceptedImageOutputs()

    const flake = join(dir, "flake")
    for (const name of FLAKE_FILES) cpSync(join(root, name), join(flake, name), { recursive: true })
    const runner = join(dir, "runner")
    mkdirSync(runner)
    writeFileSync(join(runner, "index.js"), "console.log('linux flake guard runner fixture')\n")
    const hash = nix(["hash", "path", "--type", "sha256", "--sri", runner])
    expect(hash.status, hash.stderr).toBe(0)

    const evaluated = nix(
      [
        "eval",
        "--impure",
        "--no-update-lock-file",
        "--json",
        `path:${flake}#packages.x86_64-linux`,
        "--apply",
        `p: builtins.listToAttrs (map (n: { name = n; value = if p ? \${n} then p.\${n}.drvPath else null; }) (builtins.fromJSON ''${JSON.stringify(outputs)}''))`,
      ],
      {
        ...process.env,
        TERMINFO_LINUX_RUNNER_DIR: runner,
        TERMINFO_LINUX_RUNNER_SHA256: hash.stdout.trim(),
      },
    )
    expect(evaluated.status, `nix eval of ${outputs.join(", ")} failed:\n${evaluated.stderr}`).toBe(0)
    const drvPaths = JSON.parse(evaluated.stdout) as Record<string, string | null>
    const missing = outputs.filter((output) => typeof drvPaths[output] !== "string")
    expect(missing, `flake.nix lacks image outputs the launcher requests: ${missing.join(", ")}`).toEqual([])
    for (const output of outputs) expect(drvPaths[output]).toMatch(/^\/nix\/store\/[0-9a-z]{32}-terminfo-.*\.drv$/)
  }, 180_000)
})
