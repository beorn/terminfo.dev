/**
 * @failure The site build's self-cap re-exec exists in a pure plan function that no test ever spawns, so a broken spawn (lost arguments, dropped exit code, a loop) reaches hand-runs unnoticed (39537, @cto witness condition).
 * @level l2
 * @consumer Every hand-run `bun scripts/site-build.ts`, whose first act is this re-exec.
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { RAM_CAP_DEFAULT, RAM_CAP_ENV, RAM_CAP_MARKER } from "./site-ram-cap.ts"

const script = join(import.meta.dirname, "site-build.ts")
/** Vitest may run its workers on node, whose execPath cannot read the .ts script; the host's bun can. */
const runtime = process.versions.bun === undefined ? "bun" : process.execPath

/** The real environment with the two cap variables removed, so an inherited value on the test host cannot mask a spawn. */
function uncappedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env[RAM_CAP_ENV]
  delete env[RAM_CAP_MARKER]
  return env
}

function witness(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync(runtime, [script, ...args], { encoding: "utf8", env })
}

function witnessLines(stdout: string): string[] {
  return stdout.split("\n").filter((line) => line.startsWith("cap-witness:"))
}

describe("the site build's real spawn path (39537)", () => {
  it("re-execs once with the declared cap and passes a non-zero exit code back through", () => {
    const run = witness(["--cap-witness=3"], uncappedEnv())
    expect(run.status).toBe(3)
    expect(witnessLines(run.stdout)).toEqual([`cap-witness: ${RAM_CAP_ENV}=${RAM_CAP_DEFAULT} ${RAM_CAP_MARKER}=1`])
  })

  it("exits 0 through the re-exec when the child was asked for 0", () => {
    const run = witness(["--cap-witness"], uncappedEnv())
    expect(run.status).toBe(0)
    expect(witnessLines(run.stdout)).toHaveLength(1)
  })

  it("spawns nothing when a value is already declared, and keeps that exact value", () => {
    const env = uncappedEnv()
    env[RAM_CAP_ENV] = "536870912"
    const run = witness(["--cap-witness=0"], env)
    expect(run.status).toBe(0)
    expect(witnessLines(run.stdout)).toEqual([`cap-witness: ${RAM_CAP_ENV}=536870912 ${RAM_CAP_MARKER}=`])
  })
})
