/**
 * Cells a window-scoped owner basis must refuse even though their footprint is `window`, with the
 * sentence each refusal gives. A footprint says how far an effect reaches; it cannot say the reach is
 * provable, and these are the cases where it is not (@cto 69ad9f37).
 *
 * Hand-written on purpose: these are rulings and traces that do not exist, not facts derived from the
 * content tree. The derived half lives in `window-basis-table.ts`.
 */

/** A reviewed replacement of named historical traces for one cell; source files remain immutable. */
export interface WindowTraceSupersession {
  readonly cell: string
  readonly supersededPaths: readonly string[]
  readonly witnessPath: string
  readonly decision: string
  readonly reason: string
}

/** Populate only after the referenced witness is committed and its equivalence is reviewed. */
export const WINDOW_BASIS_TRACE_SUPERSESSIONS: readonly WindowTraceSupersession[] = [
  {
    cell: "extensions.osc112-reset-cursor",
    supersededPaths: [
      "content/probes-apps/alacritty-0.17.0-linux-4828c88a9bd250a9d8ed53793526662d.json",
      "content/probes-apps/alacritty-0.17.0-linux-5bffa3a9fd20e9f91f1b08bd10d5d9dc.json",
      "content/probes-apps/alacritty-0.17.0-linux-730f063abacdd82c88b8b8c312f6f38d.json",
      "content/probes-apps/alacritty-0.17.0-linux-a52256703b7137423fecb0f9f182b943.json",
      "content/probes-apps/alacritty-0.17.0-linux-c2049b254fd896cfe77287b24d4b1046.json",
      "content/probes-apps/alacritty-0.17.0-linux-e6e3df432db03bf7c07ff1d769a27e89.json",
    ],
    witnessPath: "content/probes-apps/alacritty-0.17.0-linux-adb37c28a743c9dc2638cb712fff889c.json",
    decision: "CTO 73306a06 (request 517b36da), 00b4d058 (request afcd0023), record shape 03b7b1e9; 2026-12-04",
    reason:
      "Corrected Terminfo d23e057e08310d7dd9ae707f9a088574d4012ac5 completed an OSC112 probe attempt with " +
      "23 callback writes, no ESC 7/8 or CSI s/u, and two reset frames matching the baseline cursor colour. " +
      "All six retain Alacritty 0.17.0 on Linux 7.0.0-43-generic, source artifact " +
      "bdf9fb64baa49d09198e46c227b75cbbb4d33d4a8920943c4cd6a613baca2a33, JetBrains Mono 2.304 font bytes " +
      "1d848b58d5834f3ad4689580a977cf6384fe0ad653f134bb7274b3ab908c5ebc, identical font/config arguments, " +
      "800x600 window and 1920x1080 display at 100 DPI. Only approved executable and collector paths differ. " +
      "Historical executable SHA-256 groups are a8f1f2a8389e16d08a2279fde76526bbdf8edc88edbe354d38695db83d54e134, " +
      "e496e2ecd49b3b76950627c1d525fc7cfabbd60187a43d0aa147dffc8a5aa966 (also the witness), and " +
      "368e1942d3295e19cf1be41afce5d14237f8260abf98983c7ff4a3be28774ed3; the same source artifact makes " +
      "these build differences immaterial to OSC112 under the ruling. Historical Mesa 26.3.0/26.3.1 differ; " +
      "the pixel witness uses required Mesa 26.3.1 llvmpipe LLVM 21.1.8. TERM_FEATURES is absent/empty " +
      "throughout; historical 730f063 has a foreign callback run marker, not same-run environment proof. " +
      "All records retain identity=unverified. Replace only the six named OSC112 selections; retain their " +
      "source files and other cells. This ruling changes trace selection, not feature grades.",
  },
]

/** Cells refused on a window basis by a ruling, with the sentence the refusal gives. */
export const WINDOW_BASIS_RULING_EXCLUSIONS: Readonly<Record<string, string>> = {
  "reset.soft":
    "DECSTR clears the saved cursor and the charset tables as well as the modes; neither has a readback, so the restore cannot be proven and reading the defaults back after the reset proves the reset, not the restore",
  "modes.application-cursor":
    "no retained trace: the collector recorded no write events for this cell, so the attributes it touches cannot be derived and there is nothing to pre-seed",
  // #41691: the OSC silence rows took a window footprint when their missing declaration was found; no App run has
  // retained their writes yet, so they refuse here exactly as the other untraced cells do until one does.
  "extensions.osc7501-silent":
    "no retained trace: the collector recorded no write events for this cell, so the attributes it touches cannot be derived and there is nothing to pre-seed",
  "extensions.osc7577-silent":
    "no retained trace: the collector recorded no write events for this cell, so the attributes it touches cannot be derived and there is nothing to pre-seed",
  "extensions.osc88-silent":
    "no retained trace: the collector recorded no write events for this cell, so the attributes it touches cannot be derived and there is nothing to pre-seed",
  "modes.mouse-all":
    "no retained trace: the collector recorded no write events for this cell, so the attributes it touches cannot be derived and there is nothing to pre-seed",
  "modes.mouse-sgr":
    "no retained trace: the collector recorded no write events for this cell, so the attributes it touches cannot be derived and there is nothing to pre-seed",
  "modes.mouse-tracking":
    "no retained trace: the collector recorded no write events for this cell, so the attributes it touches cannot be derived and there is nothing to pre-seed",
}
