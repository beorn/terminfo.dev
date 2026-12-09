import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { shellQuote, type Run } from "../../terminfo.dev/src/daemon-client.ts"
import { sourceSuiteEnvironment } from "../versions.ts"
import { DARWIN_INPUT_SIGNING_IDENTITY_ENV } from "../../terminfo.dev/src/darwin-input.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, "..", "..", "..")
const BUN = process.execPath // use the same bun that's running us
const CLI_ENTRY = join(ROOT, "packages", "admin", "src", "index.ts")

/**
 * The ONE serve command every launcher writes (#30518 D4.6/D5). Two copies of this string existed
 * (app.ts and mux.ts); one builder means the run identity, the suite identity and the capture
 * directory can never drift between the owned route and the mux route.
 *
 * `captureDirectory` is set by every owned Mac launch (31743), and it is the artifact directory the
 * launch receipt hands the collector (`serve.ts` reads it as TERMINFO_CAPTURE_DIRECTORY). Passing
 * nothing, as the mux route does, keeps that route's behaviour exactly: the arm names the absent
 * adapter rather than retaining a frame it cannot keep.
 */
export function serveCommand(run: Run, captureDirectory?: string, options?: { bindCaptureRunId?: boolean }): string {
  const suite = sourceSuiteEnvironment()
  const signingIdentity = process.env[DARWIN_INPUT_SIGNING_IDENTITY_ENV]
  return [
    `TERMINFO_RUN_ID=${run.id}`,
    ...(options?.bindCaptureRunId ? [`TERMINFO_CAPTURE_RUN_ID=${run.id}`] : []),
    `TERMINFO_PROBE_HASH=${suite.TERMINFO_PROBE_HASH}`,
    `TERMINFO_SOURCE_REVISION=${suite.TERMINFO_SOURCE_REVISION}`,
    ...(captureDirectory === undefined ? [] : [`TERMINFO_CAPTURE_DIRECTORY=${shellQuote(captureDirectory)}`]),
    ...(captureDirectory === undefined || signingIdentity === undefined
      ? []
      : [`${DARWIN_INPUT_SIGNING_IDENTITY_ENV}=${shellQuote(signingIdentity)}`]),
    `exec ${shellQuote(BUN)} --no-env-file ${shellQuote(CLI_ENTRY)} probe server --start`,
  ].join(" ")
}

/** Read-only witness window B command for Terminal.app window-scoped ownership (#34080 Slice 2). */
export function witnessCommand(run: Run, registrationPath: string): string {
  return [
    `TERMINFO_RUN_ID=${run.id}`,
    `exec ${shellQuote(BUN)} --no-env-file ${shellQuote(CLI_ENTRY)} probe witness --run-id ${shellQuote(run.id)} --registration ${shellQuote(registrationPath)}`,
  ].join(" ")
}
