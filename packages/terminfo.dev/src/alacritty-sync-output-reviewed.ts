/**
 * Audited Alacritty Linux builds for the synchronized-output effect arm (#33204, @cto 1bae68f6 / 739d3e63).
 *
 * Exact versions only — a new build is refused loudly until its own source is audited and added here with the
 * revision the audit read. This file is DATA: the probe never names a terminal, it reads the run's declared flush
 * timeout (`syncOutputFlushMs`) and nothing else.
 */

export interface ReviewedAlacrittySyncOutputBuild {
  readonly version: string
  /**
   * How long this build holds a synchronized update before flushing it, read from its own renderer source. The
   * effect arm uses it as the bar for "the capture landed inside the window" and records it in the evidence.
   */
  readonly flushMs: number
  readonly audit: string
}

const BUILD_0_17_0_LINUX: ReviewedAlacrittySyncOutputBuild = {
  version: "0.17.0",
  flushMs: 150,
  audit:
    "33204 source audit: alacritty 0.17.0 (tag v0.17.0) renders through vte 0.15.0, whose ansi.rs:36 sets the " +
    "150 ms synchronized-update flush timeout and ansi.rs:409-412 restarts that timer on each new begin marker " +
    "(ESC[?2026h)",
}

export const ALACRITTY_LINUX_SYNC_OUTPUT_BUILDS: readonly ReviewedAlacrittySyncOutputBuild[] = [BUILD_0_17_0_LINUX]

/**
 * The declared flush timeout for this exact Linux build, or undefined when no audit covers it — an unaudited build
 * keeps the reply criterion's open reason rather than borrowing another build's number.
 */
export function declaredAlacrittySyncOutputFlushMs(
  subject: { kind: "term" | "lib" | "mux"; id: string; os: string; version?: string } | undefined,
): number | undefined {
  if (
    subject?.kind !== "term" ||
    subject.id !== "alacritty" ||
    subject.os !== "linux" ||
    subject.version === undefined
  ) {
    return undefined
  }
  return ALACRITTY_LINUX_SYNC_OUTPUT_BUILDS.find((build) => build.version === subject.version)?.flushMs
}
