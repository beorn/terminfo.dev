/**
 * @failure A launch hands its collector a capture directory no recipe declared, or the two launchers
 *          drift on the serve command's identity variables, or a GUI worker inherits a stale capture identity.
 * @level l1
 * @consumer The owned app route and the mux route, through the one builder both call.
 * @testonly none
 * @reach none <fixture command prints its environment and reads no repo files>
 */
import { spawnSync } from "node:child_process"
import { afterEach, expect, test, vi } from "vitest"
import type { Run } from "../../terminfo.dev/src/daemon-client.ts"
import { serveCommand } from "./serve-command.ts"

vi.mock("../versions.ts", () => ({
  sourceSuiteEnvironment: () => ({ TERMINFO_PROBE_HASH: "suite", TERMINFO_SOURCE_REVISION: "source" }),
}))

const run: Run = { id: "run-1", directory: "/private/run", scriptPath: "/private/run/serve.sh" }
afterEach(() => vi.unstubAllEnvs())

test("an owned capture launch carries the declared signing identity into its collector, while a plain launch does not", () => {
  const identity = "ab".repeat(20)
  vi.stubEnv("TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY", identity)
  expect(serveCommand(run, "/private/run/artifacts")).toContain(`TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY='${identity}'`)
  expect(serveCommand(run)).not.toContain("TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY")
})

test("the serve command carries run and suite identity, and a capture directory only when one is handed in", () => {
  // No recipe declares a capture route here, so nothing is retained and no arm is asked for a frame.
  // Exact text, with the collector path taken from this module rather than the process cwd (@cto 72e4b60b).
  const plain = serveCommand(run)
  expect(plain).toBe(
    `TERMINFO_RUN_ID=run-1 TERMINFO_PROBE_HASH=suite TERMINFO_SOURCE_REVISION=source exec '${process.execPath}' --no-env-file ` +
      `'${import.meta.dirname}/index.ts' probe server --start`,
  )
  expect(plain).not.toContain("TERMINFO_CAPTURE_DIRECTORY")
  expect(serveCommand(run, "/private/run/artifacts")).toContain("TERMINFO_CAPTURE_DIRECTORY='/private/run/artifacts'")
})

test("a Terminal.app worker command overrides both ambient run identities", () => {
  const runId = "a".repeat(32)
  const command = serveCommand({ ...run, id: runId }, "/private/run/artifacts", { bindCaptureRunId: true })
  const result = spawnSync(
    "/bin/bash",
    ["-c", `exec() { /usr/bin/printenv TERMINFO_RUN_ID TERMINFO_CAPTURE_RUN_ID; }\n${command}`],
    { encoding: "utf8", env: { TERMINFO_RUN_ID: "b".repeat(32), TERMINFO_CAPTURE_RUN_ID: "c".repeat(32) } },
  )
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout.trim().split("\n")).toEqual([runId, runId])
})
