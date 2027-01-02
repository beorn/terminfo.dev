import type { Cell } from "@termless/core/io"
import type { DECIDED_ON } from "./deciding-calls.ts"

/** A mode readback; null means this source does not expose the requested state. */
export type ModeState = boolean | null

/** A probe ran and retained raw state, but this environment exposes no applicable observable for the claim. */
export interface NoSemanticObservable {
  /** Closed reason for a coverage record. */
  reason: "no-semantic-observable"
  /** The specific semantic observable this environment cannot expose. */
  noObservable: string
}

/** A callback retains a measurement, named coverage, or an execution-only TODO/FAILURE. */
export type ProbeCallbackResult =
  | MeasuredProbeCallbackResult
  | NotTestedCoverageResult
  | ExecutionOnlyProbeCallbackResult

export const HOST_INPUT_NAMES = [
  "foreground-rgb",
  "background-rgb",
  "cursor-rgb",
  "palette-entry-rgb",
  "pixel-geometry",
  "clipboard-read-permission",
] as const
export type HostInputName = (typeof HOST_INPUT_NAMES)[number]
export type HostRecipeName = "color-request" | "text-area-size" | "clipboard-load"
export interface HostRecipeExpectation {
  recipe: HostRecipeName
  query: string
  missing: readonly HostInputName[]
}
export type CallbackHostRecipeCause =
  | { recipe: HostRecipeName; cause: { kind: "observed"; missing: HostInputName; query: string } }
  | {
      recipe: HostRecipeName
      cause: {
        kind: "source-audited" | "unimplemented"
        missing: HostInputName
        artifactSha256: string
        sourceCitation: string
      }
    }
export type RetainedHostRecipeCause =
  | { recipe: HostRecipeName; cause: { kind: "observed"; missing: HostInputName; runId: string; eventRef: string } }
  | {
      recipe: HostRecipeName
      cause: {
        kind: "source-audited"
        missing: HostInputName
        runId: string
        artifactSha256: string
        citation: { inputRecordRef: string; sha256: string; input: HostInputName; sourceLocation: string }
      }
    }
  | {
      recipe: HostRecipeName
      /** The audited artifact has no reply path for the query; the citation names that source, not a host input. */
      cause: {
        kind: "unimplemented"
        missing: HostInputName
        runId: string
        artifactSha256: string
        citation: { sourceLocation: string }
      }
    }

/** Assertion types that parseObservationFrames allows to carry `frames`. */
export type FrameBearingAssertionType = "screenshot" | "buffer_state"

/**
 * Callback-returned observation. `parseObservationFrames` accepts `frames` only for `"screenshot"` and
 * `"buffer_state"`; every other assertionType forbids `frames` at compile time.
 */
export type MeasuredObservation =
  | (Omit<Observation, "featureId" | "rawReplyRef" | "assertionType" | "frames"> & {
      assertionType: FrameBearingAssertionType
      frames?: ObservationFrame[]
    })
  | (Omit<Observation, "featureId" | "rawReplyRef" | "assertionType" | "frames"> & {
      assertionType: Exclude<AssertionType, FrameBearingAssertionType>
      frames?: never
    })

export interface MeasuredProbeCallbackResult extends ProbeExecutionTests {
  /** Callback-only intent; producers append actual request evidence to these failure reasons. */
  readonly replyFailureTestIds?: readonly string[]
  hostRecipeCauses?: readonly CallbackHostRecipeCause[]
  /** Historical raw documents carry it; the live collector reads only observation. */
  pass: boolean
  note?: string
  response?: string
  /** The explicit measured result. Never promoted from pass. */
  observation: MeasuredObservation
  assertions?: CallbackAssertion[]
  notTested?: never
}

export interface NotTestedCoverageResult extends ProbeExecutionTests {
  readonly replyFailureTestIds?: never
  hostRecipeCauses?: readonly CallbackHostRecipeCause[]
  pass: boolean
  note?: string
  response?: string
  observation?: never
  assertions?: never
  /** Per-result coverage: the probe ran and captured raw state, but no applicable observable exists here. */
  notTested: NoSemanticObservable
}

/** No deciding observation was retained. Legacy pass belongs only to the diagnostic runner (#30929). */
export interface ExecutionOnlyProbeCallbackResult {
  /** Callback-only intent; producers append actual request evidence to these failure reasons. */
  readonly replyFailureTestIds?: readonly string[]
  hostRecipeCauses?: readonly CallbackHostRecipeCause[]
  pass: boolean
  note?: string
  response?: string
  observation?: never
  assertions?: never
  notTested?: never
  tests: [
    ProbeTestInput & { status: "probe-todo" | "probe-invalid"; reason: string },
    ...Array<ProbeTestInput & { status: "probe-todo" | "probe-invalid"; reason: string }>,
  ]
  criterionBranch?: string
}

/**
 * Execution-owned disposition; historical ObservationOutcome is never a current result.
 * `probe-conflict` says one run's own evidence contradicts itself — the capture and the parser
 * reply for the same feature name opposite outcomes (#39295, @cto 151d2fce c) — so neither decides
 * the row. The feature join uses the same word when two probes disagree.
 */
export const PROBE_STATUSES = [
  "supported",
  "unsupported",
  "untestable",
  "probe-todo",
  "probe-invalid",
  "probe-conflict",
] as const
export type ProbeStatus = (typeof PROBE_STATUSES)[number]
/** The feature join's statuses: exactly the probe statuses, because a conflict inside one run and a
 * conflict between two probes are one word (@cto 151d2fce c). */
export const FEATURE_RESULT_STATUSES = PROBE_STATUSES
export type FeatureResultStatus = (typeof FEATURE_RESULT_STATUSES)[number]
export type ProbeAttempt =
  | { scope: "none" }
  | {
      scope: "collection" | "probe"
      startedAt: string
      diagnosticRef?: string
      /** On a run whose app declares a launch settle (37225): ms from the end of that wait to this start. */
      msAfterLaunchSettle?: number
    }

/**
 * Where a run's probe schedule came from (#45070). `cohort` took the suite's own list for the subject kind;
 * `explicit` was handed an id list, so it can omit cohort ids. `unknown` is a stored run recorded before
 * the source was retained: it is named, never guessed into one of the other two.
 */
export type CollectorSelectionSource = "cohort" | "explicit" | "unknown"

/** Resolved callback intent; an empty list explicitly schedules no work. */
export interface CollectorSelection {
  ids: string[]
  source: CollectorSelectionSource
  /** `explicit` only: cohort ids the handed list omitted, by name. */
  cohortMissingIds?: string[]
}

/** Retained collection lifecycle. An absent result preserves a historical recorded start. */
export type CollectorAttempt = {
  ids: string[]
  startedAt?: string
  hostInputs?: Record<string, string>
} & (
  | { result: "started" | "completed"; startedAt: string; error?: never }
  | { result: "empty"; error?: never }
  | { result: "cancelled" | "failed"; error: string }
  | { result?: undefined; startedAt: string; error?: never }
)

export const REPLY_FAILURE_MATCH_STATES = ["matched", "timeout", "no-match"] as const
export type ReplyFailureMatchState = (typeof REPLY_FAILURE_MATCH_STATES)[number]

/** Structured fields for one query attempt on a marked reply-failure test (#37342). */
export interface ReplyFailureAttempt {
  sent: string
  received: string | null
  timeoutMs: number | null
  matchState: ReplyFailureMatchState
}

/** Structured producer evidence attached to a marked reply-failure test (#37342). */
export interface ReplyFailureEvidence {
  producer: "TTY" | "headless"
  attempts: ReplyFailureAttempt[]
}

/** The still-required tests for the frozen criterion branch, retained at execution. */
export interface ProbeTestResult {
  id: string
  status: ProbeStatus
  attempt: ProbeAttempt
  assertionRefs?: number[]
  rawReplyRef?: string
  reviewRef?: string
  reason?: string
  replyFailure?: ReplyFailureEvidence
}
/** Callback criterion facts; the producer supplies actual attempt timestamps and global evidence refs. */
export type ProbeTestInput = Pick<ProbeTestResult, "id" | "status" | "reason" | "assertionRefs" | "replyFailure">
interface ProbeExecutionTests {
  tests?: ProbeTestInput[]
  criterionBranch?: string
  /** #45070 (@cto d54497f6): the host refusal this result records, when one caused it. Typed, never free text. */
  hostGap?: HostGap
}

/** A reading that says the harness did not finish, not what the terminal did. */
export const HARNESS_OUTCOMES = [
  "probe-exceeded",
  "unfinished-calls",
  "capture-refused",
  // 34675: the pre-callback geometry gate refused this row, so its callback never ran.
  "geometry-refused",
  // Written by the 33048 expiry path, not by this package.
  "killed-mid-probe",
  "never-started",
] as const
export type HarnessOutcome = (typeof HARNESS_OUTCOMES)[number]
export function isHarnessOutcome(value: unknown): value is HarnessOutcome {
  return typeof value === "string" && (HARNESS_OUTCOMES as readonly string[]).includes(value)
}

/**
 * #45070 (@cto d54497f6): the closed set of refusals that name our own host's missing route, fixture or capture
 * window rather than the terminal's behaviour. A projection keeps the last decided verdict across one of these,
 * naming the refusal, and withdraws for every other undecided outcome.
 */
export const HOST_GAPS = [
  // #30723: this context installed no owned input route for the probe.
  "no-owned-input-route",
  // #30723: the context has a pointer route, but its hosted qualification has not run yet.
  "pointer-not-qualified",
  // The OSC 52 family: no owned clipboard fixture on this run.
  "no-clipboard-fixture",
  // OSC 9/777: no owned desktop notification observer on this run.
  "no-notification-observer",
  // The row exceeded its wall while its own captures filled it at the measured cadence (#39690).
  "capture-window",
] as const
export type HostGap = (typeof HOST_GAPS)[number]
export function isHostGap(value: unknown): value is HostGap {
  return typeof value === "string" && (HOST_GAPS as readonly string[]).includes(value)
}

export interface ProbeResult {
  featureId: string
  status: ProbeStatus
  attempt: ProbeAttempt
  /** Set only when this result is a harness outcome. Absent means the status is the terminal's. */
  harnessOutcome?: HarnessOutcome
  /** #45070: set only when a host gap, not the terminal, left this row undecided. */
  hostGap?: HostGap
  tests: ProbeTestResult[]
  criterionBranch?: string
  rawReplyRef?: string
  reviewRef?: string
  reason?: string
  frames?: ObservationFrame[]
  screenshotRef?: string
  host?: ConsoleBufferOwner
  assertionType?: AssertionType
}

/** The short allowlist of observer-only switches a run's `observers` field may record (#37780, @cto e81def55). */
export const KNOWN_OBSERVERS = ["iterm2: EnableAPIServer true"] as const
export type KnownObserver = (typeof KNOWN_OBSERVERS)[number]

/** A setting the run's launch config turned on that the app ships otherwise (#44175, @cto f8672cfd). */
export interface NonDefaultSetting {
  readonly setting: string
  readonly value: string
  readonly default: "off" | "asks-first"
}

/**
 * The one declaration of a non-default setting, next to the launch that applies it (@cto bad6bc50): the
 * exact catalog feature ids it qualifies, never a glob, so a future row the setting does not affect stays plain.
 */
export interface NonDefaultSettingDeclaration extends NonDefaultSetting {
  readonly features: readonly string[]
}

/** What a run file records: the declaration plus the launch text that applied it, which the parser checks. */
export interface RunNonDefaultSetting extends NonDefaultSettingDeclaration {
  /** The config file text or launch argv that turned the setting on; must contain "<setting> = <value>" or "<setting>=<value>". */
  readonly launchEvidence: string
}

/** Whether launch text shows the setting applied, as a Lua config line or a --config argv value. */
export function launchEvidenceApplies(setting: NonDefaultSetting, launchEvidence: string): boolean {
  const name = setting.setting.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const value = setting.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return (
    new RegExp(`(^|[\\s{,=])${name}\\s*=\\s*${value}(\\s|[,}]|$)`).test(launchEvidence) ||
    new RegExp(`"${name}"\\s*:\\s*${value}(\\s|[,}]|$)`).test(launchEvidence)
  )
}

/** A private in-flight run; intended subject is never measured identity/provenance. */
export interface RunDraft {
  schemaVersion: 4
  source:
    | { kind: "live" }
    | {
        kind: "trace"
        trace: { path: string; sha256: string }
        captureRunId: string
        captureSuiteId: string
        captureSourceRevision: string
      }
  runId: string
  suiteId: string
  probeHash: string
  sourceRevision: string
  intendedSubject: Partial<ProbeSubject>
  subject?: ProbeSubject
  /** Observer-only switches this run turned on (#37780, @cto e81def55); outside subject identity. */
  observers?: string[]
  /** A setting this run's launch config turned on that the app ships off or behind a prompt (#44175). */
  nonDefaultSetting?: RunNonDefaultSetting
  identity?: "verified" | "unverified" | "disputed"
  runtimeIdentity?: HeadlessRuntimeIdentity
  provenance?: RunProvenance
  outerApp?: OuterAppProof
  measuredAt?: string
  origin?: RunOrigin
  rawReplies: Record<string, string>
  assertions: ProbeAssertion[]
  screenshotRefs: string[]
  textSnapshotRefs?: string[]
  textQualification?: TextQualification
  results: ProbeResult[]
  /** Wall time of a live collection. Absent on runs written before the field existed. */
  collectorDurationMs?: number
}

/** Captured identity is present, but HTTP/intent/app-launch enrichment and review can still run. */
export type CapturedRunDraft = RunDraft & Required<Pick<RunDraft, "subject" | "identity" | "measuredAt" | "origin">>

/** Final status bytes are immutable after all legitimate enrichment and required review. */
export interface CurrentRun extends Omit<RunDraft, "subject" | "identity" | "measuredAt" | "origin"> {
  subject: ProbeSubject
  identity: "verified" | "unverified" | "disputed"
  measuredAt: string
  origin: RunOrigin
}

/** A proposition's measured outcome. Missing catalog IDs mean not tested. */
export const OBSERVATION_OUTCOMES = ["supported", "unsupported", "inconclusive", "error"] as const
export type ObservationOutcome = (typeof OBSERVATION_OUTCOMES)[number]

export const OBSERVATION_REASONS = [
  "no-response",
  "timeout",
  "permission",
  "policy-refused",
  "collector-error",
  "invalid-reply",
  /** A valid consumption or state was observed, but it cannot establish the tested result. */
  "insufficient-evidence",
  /**
   * The DA1 fence answered with nothing before it (#33165). The callback decides nothing: the recorder maps it
   * through the feature row's declared silence rule (`SilenceDeclaration`; absent means Unsupported).
   */
  "fenced-silence",
] as const
export type ObservationReason = (typeof OBSERVATION_REASONS)[number]

/**
 * The non-default silence rules a content/features.json row may declare (#33165, @cto be3fb080). A row that
 * declares none takes the default: a fenced silence is Unsupported.
 * - `switchable`: the terminal can answer once something is enabled, so silence is PROBE INVALID; the reason names it.
 */
export const SILENCE_RULES = ["switchable"] as const
export type SilenceRule = (typeof SILENCE_RULES)[number]

/** A row's declared silence rule, `"silence": { "rule", "reason" }` on its content/features.json entry. */
export interface SilenceDeclaration {
  readonly rule: SilenceRule
  readonly reason: string
}

/** Class of the retained deciding observation, independent of assertion polarity and capture payload kind. */
export const ASSERTION_TYPES = [
  "query_reply",
  "buffer_state",
  "screenshot",
  "input_bytes",
  "clipboard",
  "process_environment",
  "notification",
] as const
export type AssertionType = (typeof ASSERTION_TYPES)[number]
/** Source identity is retained by schema 4 without changing historical run formats. */
export type ProbeSourceKind = RunDraft["source"]["kind"]

/** The program whose console buffer a TEXT read returned. */
export interface ConsoleBufferOwner {
  image: string
  executablePath: string
  executableSha256: string
}

export interface Observation {
  featureId: string
  outcome: ObservationOutcome
  reason?: ObservationReason
  assertionType: AssertionType
  rawReplyRef?: string
  screenshotRef?: string
  frames?: ObservationFrame[]
  /** Present only on a text read whose buffer had a console host (Windows): image, path, digest.
   * `pid` and `ppid` stay in the run artifact, because they name one process instance rather than a
   * host a reader can check (30055 AC4; @cto ruling 6255e75d). */
  host?: ConsoleBufferOwner
  note?: string
}

/** Collector-owned capture checkpoint, with the published PNG bound by its digest. */
export interface ObservationFrameBase {
  role: "control" | "target"
  ref: string
  /** Epoch ms recorded right before screencapture started on a timed series (#34529). */
  captureStartedAt?: number
  capturedAt: number
  label: string
  /**
   * Original capture source, retained with the raw run receipt: the digest of the stored artifact,
   * which for an X window dump is its zstd-compressed copy (`.xwd.zst`, 34127) and decompresses to
   * the exact dump.
   */
  sourceRef?: string
}

/**
 * A frame read from the screen's PIXELS. Its digests are over raw bytes, so two frames are
 * comparable only when their rectangles match.
 */
/**
 * The rendering axes of one cropped pixel frame, measured from the same bytes its `regionDigest`
 * hashed (osc104). Two frames that agree on `background`, whose per-pixel coverage agrees within the
 * tolerance the reader names, and whose ink colour differs, differ in INK COLOUR and nothing else —
 * a result the terminal's colour rows can be graded on instead of refusing it as "some rendering
 * axis differed".
 *
 * `coverage` is each pixel's distance from the frame's own modal background as a fraction of that
 * frame's own modal ink distance, scaled to 0..255. Normalising by the frame's OWN ink is what keeps
 * a brighter ink's footprint equal to a dimmer one's: at raw byte level one antialiasing pixel of the
 * same glyph crosses the "differs from background" line when the ink colour changes (measured: 198
 * vs 197 background pixels on Warp's retained osc104 pair).
 */
export interface CaptureRenderingAxes {
  /** Modal background colour of the crop, as `#rrggbb`. */
  background: string
  /** Modal ink colour of the crop, as `#rrggbb`; equal to `background` when the crop carries no ink. */
  inkColour: string
  /** Pixels that differ from the modal background. A crop with no ink carries 0. */
  inkCount: number
  /** Largest channel distance between the modal ink and the modal background, 0..255. */
  contrast: number
  /**
   * One byte per pixel, row-major, of the coverage these axes were measured from. IN MEMORY ONLY:
   * the capture adapter defines it non-enumerable, so it never reaches a stored run record — a
   * full-run record holds millions of compared pixels and the retained PNGs already carry them.
   * Absent on every frame read back from a record, which is why the reader refuses rather than
   * guesses when it is missing.
   */
  readonly coverage?: Uint8Array
  /**
   * Three bytes per pixel, row-major, of the crop's own RGB. IN MEMORY ONLY, exactly as `coverage`:
   * the underline-band reader (#37240, @cto 5dd1c2ee) compares exact colours inside a band of rows,
   * which a coverage fraction cannot do, and it refuses when this is missing.
   */
  readonly rgb?: Uint8Array
}

export interface PixelObservationFrame extends ObservationFrameBase {
  /**
   * Optional HERE on purpose: every frame written before text frames existed is a pixel frame and every one of
   * them parses as exactly that. A text frame is the only frame that must say so, and the `never`
   * fields below make the two kinds mutually exclusive, so no reader can treat one as the other.
   */
  kind?: "pixels"
  cellDigest?: never
  frameDigest?: never
  cellRectangle?: never
  /**
   * Raw-pixel digest of the cell-aligned region named by the request's `cells`, taken in-run from
   * the same buffer as `pixelsDigest`. Present exactly when the request named cells.
   */
  regionDigest?: string
  /** The answer to a request's `layoutGuard` with `against` (#34932): present only on such a frame. */
  layoutGuardComparison?: CaptureLayoutGuard
  /** Exact pixel changes against a retained whole-window baseline. */
  /**
   * Whole-window comparison against an earlier retained frame of this row (#33204, #34529 Piece 17b).
   * When calibrated text-area bounds are known, `changedInsideTextArea` and `changedOutsideTextArea`
   * split the diff cleanly so window chrome outside the text area stays recorded with its rectangle
   * instead of being hidden or poisoning an in-grid hold check.
   */
  windowComparison?: {
    against: string
    changedPixels: number
    totalPixels: number
    textArea?: CaptureRectangle
    changedInsideTextArea?: number
    changedOutsideTextArea?: number
    outsideChangedBounds?: CaptureRectangle
  }
  /**
   * Raw-pixel digest of the whole captured window, over raw pixel bytes at a fixed depth and
   * colorspace — never the encoded container, whose text chunks differ between identical frames.
   * It separates "the frame moved while the witness cell stood still" from "nothing moved at all".
   */
  pixelsDigest?: string
  /**
   * The screen rectangle the cell-aligned region was cropped from, in the captured window's own
   * pixels. Carried beside `regionDigest`, which was computed over exactly this crop, so a reader
   * can tell whether two frames' region digests were taken from the same screen position at all:
   * the capture arm places the text area per frame, and two frames cropped 26 px apart are not the
   * same cells (29580). Present exactly when `regionDigest` is; a request that named no cells
   * carries neither.
   */
  regionRectangle?: CaptureRectangle
  /**
   * The rendering axes of exactly this crop, taken from the same pixels as `regionDigest`. Present
   * exactly when `regionDigest` is. Recorded whether or not a colour verdict is reached, so a reader
   * of the record can see the background, ink colour, ink count and contrast the run measured.
   */
  rendering?: CaptureRenderingAxes
  /**
   * Raw-pixel digest of the second cell-aligned region named by the request's `controlCells`,
   * cropped from the SAME captured image as `regionDigest` and `pixelsDigest`, so the two
   * regions are simultaneous rather than one capture apart. Present exactly when the request
   * named control cells and the arm could crop both regions from its one shot.
   */
  controlRegionDigest?: string
  /**
   * The screen rectangle the control region was cropped from, in the captured window's own
   * pixels. Carried beside `controlRegionDigest` exactly as `regionRectangle` is carried beside
   * `regionDigest`. Present exactly when `controlRegionDigest` is.
   */
  controlRegionRectangle?: CaptureRectangle
  /**
   * Where the request's `locate` colour sits in this decoded frame: the bounding box of every pixel
   * of exactly that colour, in the captured window's own pixels, and how many pixels matched.
   * `null` means the colour is absent from the whole frame. Absent (undefined) when the request
   * named no colour, or when the arm could not decode its frame; undefined is never read as null.
   */
  located?: CaptureLocated | null
  /**
   * What this frame measured about the grid its rectangle was mapped from (33982). Present exactly
   * when the frame carries a `regionRectangle`, which the arm maps from that origin. A comparison
   * that needs a proved grid move reads it here; a frame without it refuses as before.
   */
  cellCrop?: PixelCellCrop
}

/**
 * A frame read from the terminal's OWN TEXT: exact cells, never pixels.
 * It exists as a separate kind so no reader can mistake a text snapshot for a pixel witness — the
 * pixel-only fields are not present here at all, and a digest that is absent has exactly one
 * meaning in each kind.
 */
export interface TextCellsObservationFrame extends ObservationFrameBase {
  kind: "text-cells"
  regionDigest?: never
  rendering?: never
  pixelsDigest?: never
  regionRectangle?: never
  controlRegionDigest?: never
  controlRegionRectangle?: never
  located?: never
  cellCrop?: never
  layoutGuardComparison?: never
  windowComparison?: never
  /** Digest over the named cells' characters, and their attributes where the arm reports them. */
  cellDigest: string
  /** Digest over the whole visible rect, so "the screen moved while the cells stood still" is
   * still separable, exactly as `pixelsDigest` does for a pixel frame. */
  frameDigest: string
  /** The compared rectangle in CELLS: the text frame's twin of `regionRectangle`. */
  cellRectangle: CaptureCells
}

/** Run-owned mapping witnesses, never a stored qualification verdict. */
export type TextQualificationShape =
  | "mid-line-gap"
  | "trailing-gap"
  | "soft-wrap"
  | "prior-scrollback"
  | "empty-last-row"
  | "console-host-ownership"

/** New suites declare version 2 recipes. Historical and future single-recipe declarations remain
 * readable; qualification separately checks which version and recipe the observer implements. */
export type TextQualificationSpec = { version: number; recipe: string } | { version: 2; recipes: readonly string[] }

/** One cell written as U+0001 straight into the console host's buffer, then read from both
 * buffers. The host keeps the control character; a terminal-owned observer never shows it. */
export interface TextQualificationOwnership {
  cell: { row: number; col: number }
  /** The console host buffer's character at `cell`. */
  host: string
  /** The observer's whole row as it read it, before any cell mapping refuses the control character. */
  observerRow: string
}

/** What a refused text snapshot's reply stated about the rows it returned, in the one shape that
 * travels into a run. Exactly these fields travel: the reply's raw `contents` is not one of them, so
 * a refused read cannot carry a whole screen into a run record. Every field is optional-nothing: a
 * reply that states only some of them has no diagnostic at all (the read says how many it dropped). */
export interface TextSnapshotDiagnostic {
  readonly tty: string
  readonly appCols: number
  readonly appRows: number
  readonly splitRows: number
  readonly terminatorRemoved: boolean
  readonly rowsAfterPop: number
  /** Each returned line's length in characters, bounded to the measured screen plus a small margin. */
  readonly lineLengths: readonly number[]
  /** True when `lineLengths` stopped at that bound, so the lengths past it are not recorded. */
  readonly lineLengthsTruncated: boolean
}

export interface TextQualification {
  version: number
  recipe: string
  grid: { rows: number; cols: number }
  shapes: Array<
    | { shape: TextQualificationShape; frames: TextCellsObservationFrame[]; reason?: never; ownership?: never }
    | {
        shape: TextQualificationShape
        reason: string
        frames?: never
        ownership?: never
        /** What the refused reply stated, when it stated a diagnostic this read could type. */
        diagnostic?: TextSnapshotDiagnostic
        /** How many stated diagnostics this read could not type. Present only when one was dropped,
         * so a malformed payload is visible in the record instead of reading as "no diagnostic". */
        diagnosticDropped?: number
      }
    | { shape: "console-host-ownership"; ownership: TextQualificationOwnership; frames?: never; reason?: never }
  >
}

/** One checkpoint, in the one kind it was actually read in. */
export type ObservationFrame = PixelObservationFrame | TextCellsObservationFrame

/** The two digests every frame carries, whichever kind it is: the cells that were compared, and
 * the whole screen they sat in. This is the ONLY way a comparison should reach them, so the
 * three-frame path is one path for both kinds. */
export function frameDigests(frame: ObservationFrame): { cells: string | undefined; whole: string | undefined } {
  // "Not text-cells" is a pixel frame: that is what every frame written before text frames existed is.
  return frame.kind === "text-cells"
    ? { cells: frame.cellDigest, whole: frame.frameDigest }
    : { cells: frame.regionDigest, whole: frame.pixelsDigest }
}

/** A rectangle in the captured window's own pixels: zero-based edges, positive sizes, integers. */
export interface CaptureRectangle {
  /** Left edge, in pixels from the window's left. */
  x: number
  /** Top edge, in pixels from the window's top. */
  y: number
  /** Width, in pixels. */
  width: number
  /** Height, in pixels. */
  height: number
}

/** A cell-aligned region in the run's measured grid: 1-based and inclusive on all four edges. */
export interface CaptureCells {
  top: number
  left: number
  bottom: number
  right: number
}

/**
 * Positive integer cell geometry from usable own replies or a complete witnessed raster in this
 * run. Window dimensions divided by cell counts never establish a raster geometry.
 */
export interface CapturePixelGeometry {
  cellWidth: number
  cellHeight: number
  textWidth: number
  textHeight: number
}

/**
 * What one pixel frame measured about the grid its region rectangle was mapped from (33982). Carried
 * beside `regionRectangle` so a later frame's crop that differs from the first by WHOLE ROWS reads as
 * the grid moving — Warp repaints its text area 35 rows lower after a reset — instead of as two
 * frames cropped from unrelated positions. Absent on a hand-built frame, and a comparison over such
 * frames refuses exactly as it did before this field existed.
 */
export interface PixelCellCrop {
  /** The text-area origin this frame's rectangle was mapped from, in the captured image's pixels. */
  origin: { x: number; y: number }
  /**
   * How the origin was measured, as a short settled name, and the arm's own prose beside it. Two
   * frames are compared only when the NAME agrees: a calibrated origin and a sentinel-derived one are
   * different measurements, and treating them as one would count one measurement twice (33982, @cto).
   */
  basis?: string
  basisDetail?: string
  /** The measured surface the text area sits on, when the arm names one. */
  surface?: CaptureRectangle
  /** The cell pitch the rectangle was mapped at. */
  cell: { width: number; height: number }
  /**
   * The measured text-area grid, in cells. A move that comes with a resize refuses: the same rows at
   * a different column count is a different screen, not the same screen further down.
   */
  grid?: { columns: number; rows: number }
  /** The captured image's own size, so a moved rectangle is checked against pixels that exist. */
  image: { width: number; height: number }
  /**
   * The sentinel pair this frame located: the two painted cells and the boxes they actually changed.
   * The origin is derived from ONE of these boxes, so "the origins differ by N rows" alone is that
   * one measurement restated. The PAIR is the independent half: its two boxes must sit exactly one
   * cell pitch apart per row and column their cells differ by, which is what proves this frame's cell
   * size and that the origin it implies lands on the grid the read asked for.
   */
  witness?: {
    a: { cell: { row: number; col: number }; box: { x: number; y: number } }
    b: { cell: { row: number; col: number }; box: { x: number; y: number } }
  }
  /**
   * Pixels that changed between this frame's pre-paint frame and the frame itself, outside the
   * located pair. Under a proven row move (`acceptedRowMove`), counts only pixels inside the moved
   * grid's rectangle (`y >= derived.y` and within its columns), while `changedOutsideGrid` records
   * changed pixels outside that moved grid (app chrome). With no proven row move, keeps its
   * whole-frame meaning. Absent means the read made no such comparison, never zero
   * (33982, #37701, @cto).
   */
  changedOutside?: number
  /**
   * Non-sentinel pixels that changed outside the moved grid's rectangle under a proven whole-row
   * move (#37701, @cto 548edef1). Present only when a proven row move scoped `changedOutside` to
   * the moved grid's rectangle, so app chrome activity outside the terminal grid stays visible.
   */
  changedOutsideGrid?: number
  /**
   * The whole-row displacement this read accepted, in rows and pixels (33982). Present only when a
   * MEASURED bound licensed it, so a reader can count accepted moves without parsing prose.
   */
  acceptedRowMove?: { rows: number; px: number }
  /**
   * The row delta a DECLARED hold produced between the settled origin and where the painted pair
   * actually landed (34163). An observation only: no grade or published cell may read it until the
   * XTest wheel event's effective displacement is measured, because "one notch" is not yet a row
   * count in this codebase.
   */
  scrolledRows?: { rows: number; direction: "up" | "down"; notches: number }
  /**
   * The witnessed screen mode this frame was cropped under (#37701, @cto be5f14e5). Present only
   * when calibration witnessed that mode live in the same capture session; absent for primary reads.
   */
  screenMode?: CaptureScreenMode
}

/** Alternate-screen modes whose raster origin calibration can witness live in-session (#37701). */
export type AlternateScreenMode = "alternate-1049" | "alternate-47"

/** Non-primary screen modes whose paint/origin calibration can witness live in-session (#34932, #37701). */
export type CaptureScreenMode = "reverse" | AlternateScreenMode

/** A portable viewport step; the subject's owner maps it to that app's own input (34313). */
export type ViewportStep = "pageUp" | "pageDown" | "top" | "bottom"

/**
 * A subject owner's viewport scroll route (34313, @cto cf1ffd6d). Probe definitions name only the
 * portable step; the owner holds the platform key names. `press` resolves once the owner's input posted
 * the step under its own delivery proof, and rejects by name when the route's input is not installed.
 * Resolution says the step was posted, never that the viewport moved: the caller observes that.
 */
export interface ViewportScroll {
  /** Names the route and its mapping in every result that used it. */
  readonly route: string
  press(step: ViewportStep): Promise<void>
  /**
   * Put the viewport back at the bottom (34645, @cto e1cfff79 items 2-3): first settle every step this route
   * dispatched, so none can land afterwards, then post `bottom` once if a non-bottom step was dispatched since
   * the last bottom settled; a step that landed and then rejected counts as dispatched. `bottom-pressed` says
   * the step was posted, never that the view moved. Rejects by name when asked from a row abandoned at its wall
   * (the wall owns it then), or when the bottom step itself fails. Absent on a route that installed no input.
   */
  returnToBottom?(): Promise<"not-held" | "bottom-pressed">
  /**
   * Record that the view is held by something other than this route's keys (an OSC 720 trigger the caller wrote),
   * so `returnToBottom` and the row wall return it once like a hold the route dispatched (34680, @cto 1359).
   * Throws by name when asked from a row abandoned at its wall. Present wherever `returnToBottom` is.
   */
  adoptHold?(): void
  /**
   * Empty the history with the program's own command. Present where CSI 3 J leaves it alone: iTerm2 keeps its history
   * until the person allows that. Posted like a step, so the caller looks at the view afterwards.
   */
  clearHistory?(): Promise<void>
}

/** Why a held-viewport read returned no candidate (34645). Each names the first check that failed. */
export type HeldViewportUnavailable =
  | "no-trace-scope" // not inside a live row's TTY trace
  | "replay" // the row replays a recorded trace
  | "trace-unsettled" // a query or callback was still pending at a bracket mark
  | "trace-moved" // a TTY operation started inside the bracket
  | "trace-abandoned" // the row's wall fired
  | "route-missing" // this source has no viewport route
  | "route-rejected" // a viewport step rejected (its own message kept)
  | "no-bound-reference" // "already-held" without a bottom reference this reader recorded for this row
  | "capture-failed" // no calibrated origin, or a raw capture threw (message kept)
  | "geometry-changed" // the owned window's identity or bounds changed during a capture
  | "no-unique-shift" // the held crops are unstable, or show no unique full-height row shift
  | "reference-mismatch" // the bottom reference after the hold is not the one before it
  | "deadline" // the read's one deadline passed

/**
 * One raw frame the reader took, exactly as the capture record stored it (@cto e1cfff79 item 4): `ref` and
 * `capturedAt` come from that recorded result, and `regionDigest` is derived from the same decoded bytes at
 * `regionRectangle`. Never a looked-up or synthesized frame.
 */
export interface HeldViewportFrame {
  readonly ref: string
  readonly capturedAt: number
  readonly regionDigest: string
  readonly regionRectangle: CaptureRectangle
  /** The frame the capture record stored: held crops are `target`, bottom references `control`. */
  readonly recorded: ObservationFrame
}

/** The trace bracket around the hold and its observation: one per read. */
export interface HeldViewportBracket {
  readonly id: string
  /** TTY operations started by the bracket's opening mark; equal at its closing mark. */
  readonly started: number
  readonly openedAt: number
  readonly closedAt: number
}

/**
 * What one read saw: a bottom reference, two held crops with one unique full-height row shift against it, and
 * the bottom reference again after `bottom`. A candidate is evidence, never a grade (`qualified: false`): only
 * the row's grader may qualify it against its own observed reference.
 */
export interface HeldViewportCandidate {
  readonly kind: "held-viewport-candidate"
  readonly featureId: string
  readonly label: string
  readonly route: string
  readonly hold: Exclude<ViewportStep, "bottom"> | "already-held"
  readonly geometry: {
    readonly origin: { readonly x: number; readonly y: number }
    readonly cell: { readonly width: number; readonly height: number }
    readonly cols: number
    readonly rows: number
    readonly window: string
  }
  readonly bracket: HeldViewportBracket
  readonly b0: HeldViewportFrame
  readonly held: readonly [HeldViewportFrame, HeldViewportFrame]
  readonly b1: HeldViewportFrame
  /** Text rows the held view sits above the bottom: held row r shows bottom row r - shift. */
  readonly shift: number
  /** Set only on Warp `erase.screen.scrollback` when post-ED3 foreign rows above our screen were painted over in memory (#34529 Piece 78). */
  readonly redactedEraseAbove?: RedactedEraseAboveSummary
  readonly qualified: false
}

/**
 * Warp `erase.screen.scrollback` post-ED3 foreign-block check (#34529 Piece 78): when wheeling up after
 * CSI 3 J shows an earlier Warp block above our own shifted screen, verify our own shifted screen and zero
 * hits against our pre-ED3 older lines in memory, paint over everything above our first own row in memory,
 * and store only the painted-over pictures after the bottom returns.
 */
export interface RedactedEraseAboveRequest {
  /** Reference taken right after `fixture.prepare()`, whose top `initialHistoryRows` were pushed into history. */
  readonly initialScreenRef: string
  /** Number of top rows of `initialScreenRef` pushed into history before CSI 3 J (`GROWTH = 10`). */
  readonly initialHistoryRows: number
  /** Both held frames from the pre-ED3 wheel control (`control.held[0]`, `control.held[1]`). */
  readonly preHeldRefs: readonly [string, string]
  /** Shift in text rows measured by the pre-ED3 wheel control. */
  readonly preHeldShift: number
}

/** Numbers-only summary of a post-ED3 held view whose rows above our own screen were painted over in memory (#34529 Piece 78). */
export interface RedactedEraseAboveSummary {
  /** Unique pixel shift dy >= cellHeight of our own bottom rows in the held view. */
  readonly shiftPx: number
  /** Whole text rows shifted down (`Math.floor(shiftPx / cellHeight)`). */
  readonly shiftRows: number
  /** Full consecutive non-blank own bottom rows matched from row 0 down to the bottom of the grid. */
  readonly matchedOwnRows: number
  /** Number of cellHeight-tall integer-y bands checked above our first own row (`shiftPx - cellHeight + 1`). */
  readonly bandsAboveChecked: number
  /** How many of those bands above our first own row were non-blank (must be >= 1). */
  readonly nonBlankBandsAbove: number
  /** How many bands above our first own row matched any pre-ED3 history line (must be 0). */
  readonly matchedHistoryRows: number
  /** Exact scope of what was compared (#34529 Piece 78b). */
  readonly comparison: "exact comparison of the text area without the scrollbar strip"
  /** Fixed confirmation that every pixel above our first own row was painted over before storage. */
  readonly paintedOver: "rows above ours painted over"
}

export type HeldViewportReading =
  | { readonly status: "candidate"; readonly candidate: HeldViewportCandidate }
  | {
      readonly status: "unavailable"
      readonly reason: HeldViewportUnavailable
      readonly detail: string
      /** The frames recorded before the read stopped. */
      readonly frames: readonly HeldViewportFrame[]
      /** `bottom-pressed` proves only that the step was posted; `left-to-wall` means the row's wall owns it. */
      readonly restored: "not-held" | "bottom-pressed" | "restore-failed" | "left-to-wall"
    }

/**
 * Read a held viewport (34645, @cto e1cfff79). With a step, the reader takes the bottom reference itself,
 * then holds with that step. With `"already-held"`, the caller has triggered the hold, and `bottom` must be a
 * reference this reader recorded earlier in the same row, taken before the trigger: the reader then writes
 * nothing to the TTY before its held crops. Without one, it reports `no-bound-reference` before any step.
 */
/** A reference crop with no key and no TTY write, recorded so this row's reads can bind to it (34645). */
export type HeldViewportReferenceReading =
  | { readonly status: "reference"; readonly frame: HeldViewportFrame }
  | { readonly status: "unavailable"; readonly reason: HeldViewportUnavailable; readonly detail: string }

export type ReadViewportReference = (
  label: string,
  options?: ReadHeldViewportOptions,
) => Promise<HeldViewportReferenceReading>

export interface ReadHeldViewportOptions {
  /**
   * When set, every picture of this read, the return to the bottom included, is checked in memory against these
   * region digests before it is stored or recorded. Used by Warp `erase.screen.scrollback` (#34529 Piece 68 Rule 6) so scrolling into an
   * earlier Warp shell block never stores that block's picture.
   */
  readonly allowedHeldDigests?: readonly string[]
  /**
   * Warp `erase.screen.scrollback` pre-ED3 control only (#34529 Piece 78b): hold the pre-ED3 control pictures in
   * memory via `acquireRaw` and store them ONLY if every row of the settled held view is one of the
   * `initialHistoryRows` distinct non-blank top rows of `initialScreenRef` or a row of the bottom screen.
   */
  readonly guardOwnRowsOnly?: {
    readonly initialScreenRef: string
    readonly initialHistoryRows: number
  }
  /**
   * Warp `erase.screen.scrollback` post-ED3 only (#34529 Piece 78): when wheeling up after CSI 3 J shows rows
   * above our own shifted screen, check our own rows and pre-ED3 history in memory, paint over everything above
   * our first own row in memory, and commit only the painted-over pictures after the bottom returns.
   */
  readonly redactEraseAbove?: RedactedEraseAboveRequest
}

export type ReadHeldViewport = (
  hold: Exclude<ViewportStep, "bottom"> | "already-held",
  label: string,
  bottom?: HeldViewportFrame,
  options?: ReadHeldViewportOptions,
) => Promise<HeldViewportReading>

/**
 * The viewport hold a probe declares on its capture request (34163). A held viewport renders the
 * painted sentinel pair N rows off the calibrated grid, so a declared read crops at the settled
 * origin and records N as an observation; undeclared, that move refuses by name.
 */
export interface DeclaredViewportHold {
  /** "up" means the viewport is held above the bottom; the pair then renders LOW (positive rows). */
  direction: "up" | "down"
  /** Notches the probe injected since it last returned to the bottom. */
  notches: number
  /** The most rows that hold can have scrolled, from the fixture's own construction. */
  maxRows: number
}

/** Starts the message of a capture refused for `noOtherWindow`. */
export const OTHER_WINDOW_OPENED = "The program opened a window of its own"

/**
 * A capture checkpoint. `cells` asks the collector to digest one cell-aligned region of the same
 * capture; `ref`, `sourceRef`, `capturedAt` and `label` keep their shape either way, so a request
 * without `cells` is byte for byte the previous path.
 */
export interface CaptureRequest {
  role: ObservationFrame["role"]
  label: string
  /**
   * Fixture-owned state restoration after every observer paint and clear, including retries and
   * failure cleanup. Supplying these bytes prevents the observer from using the fixture's DECSC
   * slot. Must be nonempty and must not repaint the measured region or replay the target.
   */
  restoreAfterPaint?: string
  /**
   * Bytes the COLLECTOR writes once, from its own terminal writer, while this capture settles and before
   * it reads the screen (#33204, @cto 14ecc7a0). A probe never writes from a timer: such a call lands while
   * the capture is in flight, the call log records an interleaved call, and the whole scope is dropped as
   * Incomplete. The write is therefore part of the capture request, logged as an ordered step inside it.
   * Supplying bytes a route cannot send is refused BY NAME, never ignored. Must be nonempty.
   */
  duringSettle?: string
  /**
   * #39364 (@cto 08997476): this read waits this many ms before it takes the frame, instead of the
   * adapter's own fixed wait (`ProbeCapture.captureSettleMs`). Legal only on a route whose adapter writes
   * `duringSettle` bytes inside that same wait (`ProbeCapture.captureDuringSettle`), because the shortened
   * wait is sound only where the write's ordering is the adapter's own fact; refused BY NAME on every other
   * route, exactly as `duringSettle` is. A read that omits it keeps the adapter's constant byte for byte.
   * The adapter records what was asked, what the clock did, and when the frame was taken.
   */
  settleMs?: number
  /**
   * The Mac capture then refuses, as OTHER_WINDOW_OPENED, when the program has a visible window it did not have at the
   * start, and keeps a picture of that window. For a query the program may answer with a question of its own.
   */
  noOtherWindow?: true
  /**
   * The one other background the window may show, for a test that has set it itself (OSC 11). The calibrated one stays
   * allowed, and a picture with any third background is still refused.
   */
  otherBackground?: readonly [number, number, number]
  /** The region to digest, in cells. `pixelGeometry` is required with it. */
  cells?: CaptureCells
  /**
   * A second region to digest from the SAME captured image, in cells: the control beside the
   * target, simultaneous with it rather than one capture later. Only alongside `cells`, under
   * the same `pixelGeometry`. An arm that cannot crop both regions from one shot returns a
   * frame without the control digest, and the consumer names that absence.
   */
  controlCells?: CaptureCells
  /**
   * Regions this shot measures elsewhere and the calibration mark must not paint on, including the
   * cell the mark's trailing space lands in. They are not cropped and not digested. Optional: a
   * request without the list is the previous path (34240, @cto 55e9ad34).
   */
  keepClear?: readonly CaptureCells[]
  /**
   * Cells the probe's own output may cover beyond what it digests (an inline image's footprint,
   * 33985). A read that paints calibration's sentinel never paints it here: a terminal that draws the
   * image over text hides the sentinel, and the crop cannot be anchored.
   */
  avoid?: CaptureCells
  /**
   * The viewport hold this read is taken under, declared by the probe that created it (34163). A
   * held viewport renders the painted sentinel pair N rows BELOW the calibrated grid, so a declared
   * read crops at the settled origin and records N as an observation; without the declaration a
   * moved pair is a refusal naming the delta. `maxRows` bounds what the fixture can have scrolled —
   * a hold can never exceed one screen — so a delta outside it is not a hold and refuses.
   */
  scroll?: DeclaredViewportHold
  /** The run's measured pixel geometry, required alongside `cells`. */
  pixelGeometry?: CapturePixelGeometry
  /**
   * An exact RGB colour to find in the whole decoded frame; the frame answers `located`. Optional:
   * a request without it is byte for byte the previous path. Needs no `cells`.
   */
  locate?: { rgb: readonly [number, number, number] }
  /**
   * A layout guard over `cells` (#34932, @cto 34932-five-criteria-ruling-2216 item 5). Without `against`
   * the collector keeps this crop for one later comparison; with `against` (the `ref` of that earlier
   * frame) it compares this crop to it and answers `layoutGuardComparison`. Optional: a request without it is
   * byte for byte the previous path. A frame whose arm cropped no cells answers nothing.
   */
  layoutGuard?: CaptureLayoutGuardRequest
  /** Keep this whole frame as a baseline, or compare it to the named baseline. */
  windowComparison?: { against?: string }
  /**
   * Read this frame under a non-primary screen mode the probe's own write left set (#34932,
   * @cto 34932-reverse-seam-ruling-2325 item 1; #37701, @cto be5f14e5). Selects the background,
   * sentinel paint, and (for alternate-screen modes) origin witnessed live by this run's calibration
   * under that mode. Absent keeps the normal primary path. A collector with no live witness for the
   * requested mode refuses by name; it never reads it as normal.
   */
  screenMode?: CaptureScreenMode
  /**
   * Keep sentinel cells off the first and last column for this read even without a calibrated
   * `screenMode` (e.g. `modes.altscreen-1047` on an alternate screen where edge-column backgrounds
   * bleed into the side margins, #34529).
   */
  insetEdgeColumns?: true
}

export interface CaptureLayoutGuardRequest {
  /** The `ref` of the earlier frame, taken with `layoutGuard: {}` over the same cells, to compare against. */
  readonly against?: string
}

/**
 * A layout guard's bounded comparison of two crops of the same cells (#34932, @cto 2216 item 5). It holds
 * only when the dimensions are equal, alpha is exact, no RGB channel differs by more than 1, and every
 * coordinate keeps its background/ink class under the run's witnessed background members. No
 * neighbourhood matching, resampling or changed-pixel allowance. Only a layout guard uses it.
 */
export interface CaptureLayoutGuard {
  /** The earlier frame's `ref`. */
  against: string
  holds: boolean
  /** Why the guard does not hold; absent exactly when it holds. */
  reason?: string
  width: number
  height: number
  /** Pixels whose RGBA differs at all between the two crops. */
  changedPixels: number
  maxChannelDelta: number
  alphaExact: boolean
  /** Coordinates whose background/ink class differs between the two crops. */
  maskChangedPixels: number
  /** How many witnessed background colours classified the mask; 0 means none were supplied. */
  backgroundMembers: number
}

/** Calibration's witnessed solid paint: which SGR form painted it and the exact colour it measured. */
export interface CalibrationSentinel {
  form: "basic" | "reverse" | "block"
  rgb: readonly [number, number, number]
}

/** One colour's footprint in a decoded frame: its bounding box and its matching-pixel count. */
export interface CaptureLocated {
  box: CaptureRectangle
  pixels: number
}

export interface ProbeSubject {
  kind: "term" | "lib" | "mux"
  id: string
  version: string
  os: string | null
  osVersion: string | null
  outerTerminal: string | null
  mux: string | null
  config: string | null
  permissions: string | null
}

export interface RunOrigin {
  kind: "collector" | "community-issue" | "manual-capture"
  url?: string
  /** Captured by the process-owning app launcher, separate from terminal replies. */
  appLaunch?: AppLaunchReceipt
}

export interface WindowsMesaRendererDllReceipt {
  name: string
  path: string
  sha256: string
}

export interface WindowsMesaRendererReceipt {
  upstream: string
  version: string
  archivePath: string
  archiveSha256: string
  dlls: WindowsMesaRendererDllReceipt[]
}

export type AppLaunchReceipt =
  | {
      platform?: never
      bundlePath: string
      cfBundleShortVersionString: string
      cfBundleVersion: string
      /**
       * The defined transformed invocation array this process received, argv[0] first. The invoked
       * binary may differ from executablePath (WezTerm, Cursor and VS Code). Absent, never empty,
       * when the route used a wrapper or did not observe the array; the trace names why.
       *
       * Guarantee boundary, not an entropy detector: only a value following a secret-shaped flag
       * name or an argument the launcher declares sensitive is redacted. A secret in an unflagged
       * positional argument, URL or config path may appear verbatim. The fixed [redacted] sentinel
       * reveals neither the value nor its reuse. Redaction precedes persistence; environment is never captured.
       */
      argv?: string[]
      /**
       * How this launch differs from the app's stock configuration, and why, in one plain sentence
       * a reader of a published result can see (33601). Absent when the app ran as shipped.
       */
      launchDeviation?: string
      executablePath: string
      executableSha256: string
      sourceArtifact: AppSourceArtifact
    }
  | {
      platform: "win32"
      /**
       * The defined transformed invocation array this process received, argv[0] first. The invoked
       * binary may differ from executablePath (WezTerm, Cursor and VS Code). Absent, never empty,
       * when the route used a wrapper or did not observe the array; the trace names why.
       *
       * Guarantee boundary, not an entropy detector: only a value following a secret-shaped flag
       * name or an argument the launcher declares sensitive is redacted. A secret in an unflagged
       * positional argument, URL or config path may appear verbatim. The fixed [redacted] sentinel
       * reveals neither the value nor its reuse. Redaction precedes persistence; environment is never captured.
       */
      argv?: string[]
      executablePath: string
      productVersion: string
      executableSha256: string
      sourceArtifact:
        | { kind: "portable-zip" | "portable-exe"; path: string; sha256: string }
        | { kind: "preinstalled-exe"; path: string; sha256: string; imageOS: string; imageVersion: string }
      mesaRenderer?: WindowsMesaRendererReceipt
    }

/**
 * A source artifact DERIVED from an upstream tree: a deterministic tar of a recursive `src`, flat
 * hashed, with the tree hash it was made from (@cto 2026-10-06, 27892). `narSri` is the trust root -
 * the tree hash nixpkgs pins for the source - and `sha256` is the derived tar's flat hash, the one
 * the image re-measures. Its presence is NAMED by `kind`; an absent kind keeps the flat-archive.
 */
export interface DerivedSourceTreeArtifact {
  kind: "derived-source-tree"
  url: string
  revision: string
  narSri: string
  sha256: string
}

/**
 * An installed app may come from a retained file, a measured sealed macOS system volume, or a source
 * tree this repo derived a flat artifact from, or an installed Developer ID signed bundle.
 * The signed-bundle alternative records the measured signature and separate executable digest;
 * it does not establish installer/upstream provenance, notarization or running-image identity.
 */
export type AppSourceArtifact =
  | { path: string; sha256: string }
  | {
      kind: "sealed-macos-system-volume"
      macOSBuild: string
      snapshotUUID: string
      snapshotName: string
      sealed: true
      codeSignature: { identifier: string; cdHash: string; strictVerified: true }
    }
  | {
      kind: "developer-id-signed-bundle"
      codeSignature: { identifier: string; cdHash: string; strictVerified: true }
    }
  | DerivedSourceTreeArtifact

/**
 * Immutable declaration of the probes available in one suite revision.
 *
 * `probeHash`, `adapterVersion` and `probes` are the DERIVED record: a pure function of the suite
 * sources (27832 manifest direction (2)). `sourceRevision` and `generatedAt` are legacy provenance
 * that only old manifests carry. They are BOTH-OR-NEITHER: a manifest is legacy-complete (both,
 * validated as today) or new-minimal (neither). A half-present pair can only come from a hand edit
 * or corruption, so the parser refuses it by name.
 */
export interface ProbeSuiteManifest {
  /** Absent only on normalized historical declarations; every current writer emits 4. */
  schemaVersion?: 4
  probeHash: string
  sourceRevision?: string
  generatedAt?: string
  adapterVersion: string
  /** Complete frozen membership, distinct from callback schedules. Absent only in historical suites. */
  catalogIds?: string[]
  /** Whole raw catalogue entries at collection time; absent only in historical declarations. */
  catalogEntrySha256?: Record<string, string>
  probes: Record<ProbeSubject["kind"], string[]>
  /** Source execution facts. Missing historical facts and explicitly unaccounted kinds never match. */
  probeExecution?: {
    version: 1
    sha256: Record<
      ProbeSubject["kind"],
      { state: "recorded"; byProbe: Record<string, string> } | { state: "unknown"; reason: string; evidence: string }
    >
  }
  textClaims?: string[]
  textQualification?: TextQualificationSpec
}

/** Proof a negative assertion was decided on. A union on `kind`, so the next witness adds a member
 * rather than a field on ProbeAssertion. Added 2026-11-10 (#33041); optional and additive, so
 * schemaVersion stays 4 and runs written before this parse unchanged. */
export type ProbeWitness = ColourSiblingSeparationWitness | ColourNoAttributeWitness

/**
 * The underline-colour negative witnessed by this row's own frames (#33054, moved from prose): the
 * seed frame shows the underline, and the expected frame equals the no-attribute (plain text)
 * frame after the sequence ran. The parser checks the three digests are this row's frames, that
 * expected equals noAttribute while the seed differs, and the rectangle against those frames.
 */
export interface ColourNoAttributeWitness {
  kind: "colour-no-attribute-witness"
  rowId: string
  /** The SGR parameters under test, e.g. `58;2;255;0;128`. */
  encoding: string
  rectangle: { x: number; y: number; width: number; height: number }
  frames: { seed: string; expected: string; noAttribute: string }
}

/**
 * The same-channel sibling that proves this capture can show a colour in this rectangle.
 * The parser checks the hashes and the rectangle against this run's frames. It does not check
 * `outerTerminal.recordPath` or `recordRunId` (those name another file) or the colour assumption
 * (that is declared, not measured).
 */
export interface ColourSiblingSeparationWitness {
  kind: "colour-sibling-separation"
  requestedRowId: string
  requestedEncoding: string
  siblingRowId: string
  siblingEncoding: string
  channel: "fg" | "bg"
  runId: string
  rectangle: { x: number; y: number; width: number; height: number }
  requested: { seed: string; target: string; expected: string; ignored: string }
  sibling: { seed: string; target: string }
  colour: { requested: string; assumption: string; harnessProfile: string; muxConfig: string }
  outerTerminal: {
    id: string
    version: string
    rowId: string
    status: "supported"
    recordPath: string
    recordRunId: string
  }
}

/**
 * The two recorded calls a check was decided on (#48558, @cto 59fc1651): the one that sent the command and the one that
 * read its effect, by the `id` each has in the call log its `rawReplyRef` names (`callLogKey`). One call that did both
 * stands there twice. Only the collector writes it, from the replayed log. Absent when the run does not prove which
 * calls decided: a reader then names no step.
 */
export interface DecidingCalls {
  sent: number
  read: number
}

/**
 * What a verdict compared, as the code that writes it holds it: the value a context call returned, or an object inside
 * it, and the exact text it sent for that. Leave `sent` out when the reading call asked its own question. Never an id:
 * the collector finds the two calls itself (`withDecidingCalls`).
 */
export interface DecidedOn {
  read: object | string | number
  sent?: string
}

/** A callback's check: the stored one before the collector binds it to its feature, its reply and its deciding calls. */
export type CallbackAssertion = Omit<ProbeAssertion, "featureId" | "rawReplyRef"> & { [DECIDED_ON]?: DecidedOn }

export interface ProbeAssertion {
  featureId: string
  kind: "positive" | "negative"
  assertionType: AssertionType
  rawReplyRef?: string
  /** The predicate/expected state and the actually observed bytes or serialized state. */
  expected: string
  observed: string
  /** Required for interaction evidence; names the action actually performed. */
  action?: string
  note?: string
  /** Structured proof for one negative branch. Absent on every other assertion. */
  witness?: ProbeWitness
  decidingCalls?: DecidingCalls
}

export interface DiagnosticObservationFrame {
  readonly role: "diagnostic"
  readonly ref: string
  readonly capturedAt: number
  readonly label: string
  readonly sourceRef?: string
}

export type UngradedDiagnostic =
  /**
   * HISTORICAL ONLY. Raised by the collector before the one-probe-result-path refactor (27832) and
   * still present in immutable run documents, which the parser must keep reading. No collector path
   * produces it any more: a result that is neither a measurement nor a coverage record is refused
   * as a `collector-error` instead.
   */
  | { kind: "legacy-callback"; pass: boolean; note?: string; response?: string }
  | {
      kind: "collector-error"
      name: string
      message?: string
      /**
       * What the refused read measured before it refused (33982). A moved frame throws before any
       * frame record exists, so this is the only place its evidence can survive. Present only for
       * refusals that produce it; absent is "the read produced none", never a zero.
       */
      evidence?: {
        changedOutside: number
        changedOutsideGrid?: number
        rowShift?: { rows: number; px: number }
        changedBox?: CaptureRectangle
        diagnosticFrames?: readonly DiagnosticObservationFrame[]
      }
    }

/**
 * One named coverage record: the probe ran and its raw state is retained, but the environment exposes
 * no applicable observable for the feature. Additive; disjoint from observations and assertions.
 */
export interface NotTestedCoverage {
  featureId: string
  reason: "no-semantic-observable"
  /** The specific semantic observable this environment cannot expose. */
  noObservable: string
  /** Points at the retained nonempty raw trace for this feature. */
  rawReplyRef: string
}

/** Captured from the module/binary actually loaded by a headless run. */
export interface LoadedEngineBinary {
  path: string
  sha256: string
}

export type EngineIntegrity =
  | { kind: "registry"; lockIntegrity: string }
  | {
      kind: "source"
      repository: string
      revision: string
      /** The loaded package directory's tree at revision. */
      treeOid: string
      /**
       * The repository's shared/ tree at revision, which the vterm engines import from outside their package
       * trees (#41684); null when the repository has no shared/. Absent only in a recorded result whose revision
       * run-parser cannot derive it for: unknown, so no exact declaration matches it.
       */
      sharedTreeOid?: string | null
      /** Neither the package directory nor shared/ has uncommitted changes. */
      cleanTree: boolean
      /** A source-siblings.json sibling's packed install: provenance beside the content key, never matched (#41708). */
      pack?: { directory: string; sha256: string }
    }

interface HeadlessRuntimeBase {
  /** Verified by current collectors; absent in historical captures. */
  adapterSources?: readonly { readonly path: string; readonly blobOid: string }[]
  engineVersion: string
  adapterVersion: string
  termlessRevision: string
}

export type HeadlessRuntimeIdentity =
  | (HeadlessRuntimeBase & {
      kind: "js"
      runtimeFormat: "js"
      resolvedPath: string
      integrity: EngineIntegrity
    })
  | (HeadlessRuntimeBase & {
      kind: "js"
      runtimeFormat: "wasm"
      resolvedPath: string
      integrity: EngineIntegrity
      loadedBinary: LoadedEngineBinary
    })
  | (HeadlessRuntimeBase & {
      kind: "native"
      loadedBinary: LoadedEngineBinary
      provenance: {
        /** Sidecar output digest must equal loadedBinary.sha256. */
        sha256: string
        sourceCommit: string
        buildHash: string
        toolchain: string
        lockSha256: string
      }
    })

/** One app preflight measured before attaching a mux. */
export interface OuterAppProof {
  subject: ProbeSubject & { kind: "term" }
  rawReplies: Record<string, string>
  provenance?: RunProvenance
  appLaunch?: AppLaunchReceipt
}

/** Snapshot verified by the live Linux owner, retained for historical joins without live PID queries. */
export interface LinuxMuxAttachmentProof {
  platform: "linux"
  mux: "tmux" | "screen" | "herdr" | "zellij"
  bootId: string
  receiptSha256: string
  launchRunId: string
  captureRunId: string
  preflightCollector: { pid: number; startTicks: string }
  outerShell: { pid: number; startTicks: string; ttyRdev: number }
  outerTerminal: { pid: number; startTicks: string }
  collector: { pid: number; startTicks: string; ttyRdev: number }
  attachedClient: { pid: number; startTicks: string; ttyRdev: number }
  chain: { pid: number; startTicks: string; executablePath: string; ttyRdev: number }[]
  executable: { path: string; sha256: string; version: string }
  config: { path: string; sha256: string }
  socketPath: string
  session: string
}

/** The Darwin arm, written from a measured macOS process chain (#30518 D4). Birth is
 * `startedAtEpochSeconds` (D3); the root hop is the measured `/usr/bin/login`, and every row names a TTY. */
export interface DarwinMuxAttachmentProof {
  platform: "darwin"
  mux: "tmux" | "screen"
  bootId: string
  receiptSha256: string
  launchRunId: string
  captureRunId: string
  preflightCollector: { pid: number; startedAtEpochSeconds: number }
  outerShell: { pid: number; startedAtEpochSeconds: number; ttyRdev: number }
  outerTerminal: { pid: number; startedAtEpochSeconds: number }
  collector: { pid: number; startedAtEpochSeconds: number; ttyRdev: number }
  attachedClient: { pid: number; startedAtEpochSeconds: number; ttyRdev: number }
  chain: {
    pid: number
    ppid: number
    uid: number
    startedAtEpochSeconds: number
    executablePath: string
    /** r13 measured no controlling terminal on the outer terminal (a GUI process), so the last row —
     * and only the last row — may be null. Every other row names one. */
    ttyRdev: number | null
  }[]
  executable: { path: string; sha256: string; version: string }
  config: { path: string; sha256: string }
  socketPath: string
  session: string
}

/** One arm per platform, keyed by `platform` (#30518 D4). */
export type MuxAttachmentProof = LinuxMuxAttachmentProof | DarwinMuxAttachmentProof

/** Raw run records are immutable (schemaVersion 2). */
export interface HistoricalRun {
  schemaVersion: 2
  runId: string
  subject: ProbeSubject
  source?: never
  identity: "verified" | "unverified" | "disputed"
  runtimeIdentity?: HeadlessRuntimeIdentity
  /** Measured in the running native-app environment before the run is sealed. */
  provenance?: RunProvenance
  /** Independently measured app preflight before attaching the mux; never another probe run. */
  outerApp?: OuterAppProof
  suiteId: string
  probeHash: string
  suiteComplete: boolean
  sourceRevision: string
  measuredAt: string
  origin: RunOrigin
  /**
   * Raw replies and traces by feature id. In a headless run, a callback result the collector refuses
   * still keeps its response here under its feature id; its refused observation and assertions survive
   * only as text in the collector-error note or message, never as claims. A late reply adds `<id>.late`.
   */
  rawReplies: Record<string, string>
  assertions: Array<Omit<ProbeAssertion, "assertionType"> & { assertionType?: AssertionType }>
  screenshotRefs: string[]
  /** Retained TEXT snapshots, the text-frame twin of `screenshotRefs` and a separate list because
   * every consumer of that one assumes a PNG. Absent in runs written before it existed. */
  textSnapshotRefs?: string[]
  textQualification?: TextQualification
  observations: Array<Omit<Observation, "assertionType"> & { assertionType?: AssertionType }>
  /** Named coverage records for features with no applicable observable here; disjoint from observations. */
  notTested?: NotTestedCoverage[]
  ungradedDiagnostics?: Record<string, UngradedDiagnostic>
}

/** One native-app receipt, independent of which OS executed the collector. */
export interface RunProvenance {
  executable: { path: string; sha256: string; version: string }
  sourceArtifact: { url: string; sha256: string } | DerivedSourceTreeArtifact
  runtime: {
    imageId: string
    imageTarSha256: string
    arch: string
    nixLockRevision: string
    sourceRevision: string
    cleanTree: boolean
    suiteHash: string
  }
  fixture: { definition: string; config: string; font: string; geometry: string; display: string; gl: string }
}

/**
 * One sequence a library reported as passed through unhandled. The binding records the number only:
 * an OSC command number, the library's own normalized CSI values with the final byte ("5m", "4:3m", "?5m"),
 * or the initial APC payload byte ("G"), without the remaining payload.
 */
export interface UnhandledSequence {
  readonly kind: "osc" | "csi" | "apc"
  readonly code: string
}

/** What the run read as its locale without modifying the environment (#34529 Piece 71). */
export interface LocaleReading {
  readonly source: "env" | "windows-os"
  readonly locale: string | null
  readonly languageTag?: string | null
  readonly outputCodePage?: number | null
  readonly reason?: string
}

/** Source for library probing (synchronous cell-state access) */
export interface LibProbeSource {
  /**
   * The locale of the process that owns this run (LC_ALL, else LC_CTYPE, else LANG): the one a program laying out
   * text in this context reads its wcwidth from (#38772). null: none is set; absent: this source does not read it.
   */
  locale?: () => string | null
  /** Own keys of a live native cell before adapter normalization. A failed read throws. */
  nativeCellKeys?(row: number, col: number): readonly string[]
  /** Existing adapter name, retained only for human-readable binding diagnostics. */
  readonly backendName: string
  readonly kind: ProbeSourceKind
  /** The collector's measured loaded module/engine, never inferred from capabilities or versions. */
  readonly runtimeIdentity?: HeadlessRuntimeIdentity
  /** Existing HyperlinkExtension method; present only for exposed parser metadata. */
  getHyperlinkAt?(row: number, col: number): string | null
  /** Current engine defaults; null is an observed unset slot. Available for all three slots or absent. */
  getDefaultColors?(): {
    fg: { r: number; g: number; b: number } | null
    bg: { r: number; g: number; b: number } | null
    cursor: { r: number; g: number; b: number } | null
  }
  /** Effective instance reflow setting; absent: backend does not report. */
  getReflowState?(): { enabled: boolean }
  /** Icon name. Present only when the backend reports it separately from the window title. */
  getIconLabel?(): string
  /** Exact OSC 7 URI; null is an observed unset slot, absent means no reader. */
  getCwd?(): string | null
  /** Copied parser notification payloads; this does not observe OS notification delivery. */
  getNotifications?(): readonly string[]
  /** Copied OSC 777 payloads after "777;", verbatim and in order, notify or not; absent means no reader. */
  getOsc777Payloads?(): readonly string[]
  /** Engine-stored OSC 9;4 state/value; null means no report where known. WezTerm initial/clear/pause are state0/null. */
  getProgress?(): { state: number; value: number | null } | null
  /** Copied parsed OSC 9/777 toasts, engine fields verbatim, in order; the store does not say which OSC made one. */
  getToasts?(): readonly { title: string | null; body: string }[]
  /** Sequences this library reported as passed through without acting on them, in order; absent means no report on
   * this adapter, which stays missing evidence rather than a negative (@cto 2026-11-05 07:25 appendix, Case 1). */
  getUnhandledSequences?(): readonly UnhandledSequence[]
  /** Every event the library sent to its app since the start, by the library's own name; absent means no reader. */
  getEngineEvents?(): readonly { readonly name: string; readonly count: number }[]
  /** Copied entries selected by semantic-marks (starts) or semantic-command-end (raw completion); absent means no reader. */
  getSemanticMarks?(): readonly (
    | {
        readonly type: "prompt" | "command" | "output"
        readonly startRow: number
        readonly startCol: number
      }
    | {
        readonly type: "command-end"
        readonly rawStatus: string
      }
  )[]
  /** Actual stored type at getCell coordinates, declared by semantic-cells; never mark history. */
  getCellSemanticType?(row: number, col: number): "prompt" | "input" | "output"
  /** Stored image attachments at getCell coordinates, declared by cell-images; not rendered pixels. */
  getCellImageCount?(row: number, col: number): number
  /** Current logical pointer shape from the library, declared by mouse-shape; not text-caret style. */
  getMouseShape?(): string
  /** Copied raw payloads and DCS start positions, without raster rendering or cell geometry. */
  getSixelImages?(): readonly {
    readonly data: string
    readonly row: number
    readonly col: number
  }[]
  /** Present only when the backend exposes the engine's clipboard callback state. */
  getClipboardState?(): {
    writes: { selector: string; payload: string; text?: string; decodeError?: string }[]
    pasteSelector?: string
    /** The engine's effective clipboard_control, when it reports one (Termless kitty) */
    control?: readonly string[]
  }
  /** Width read back from the backend after initialization, never inferred from cursor behavior. */
  readonly cols: number
  /** Controlled engine resize. Production sources always forward the required backend operation. */
  resize?(cols: number, rows: number): void
  feed(text: string): void
  feedCapture(text: string): string
  /**
   * F1 (27832) on a headless engine (#30554). Present only when the collector holds a proof that this
   * adapter's complete reply-delivery declaration matches its loaded source and engine; an
   * arm that finds it absent keeps its plain capture, so a silent query stays inconclusive there. It
   * captures `sequence`, then a DA1 query in a capture of its own, and reads the two with the live
   * collector's rule (readSentinelReply): DA1 answered in its own capture with no reply is the
   * `sentinel` outcome live records, a measured negative only when nothing preceded the answer.
   */
  queryWithSentinelOutcome?(sequence: string, pattern: RegExp): TerminalQueryOutcome
  /**
   * Shared cell attributes; probes do not require continuation or metadata.
   * Absent hyperlink: unreported; null: reported unlinked; string: exact URI.
   */
  getCell(
    row: number,
    col: number,
  ): Omit<Cell, "continuation" | "hyperlink" | "underlineColor" | "underline"> &
    Partial<Pick<Cell, "hyperlink" | "underlineColor">> & {
      /** true and null are probe-only readings in addition to the canonical styles. */
      underline: Cell["underline"] | true | null
    }
  getCursor(): { x: number; y: number; visible: boolean | null; style: string | null }
  getMode(mode: string): ModeState
  getText(): string
  getScrollback(): {
    viewportOffset: number
    totalLines: number
    screenLines: number
    alternateRows?: number | undefined
  }
  /**
   * Viewport scroll control, present only when the adapter can drive the backend's documented
   * `scrollViewport(delta)`. Both directions are needed to qualify a viewport observation: backends
   * disagree on the sign that scrolls up (measured 2026-10-29 on termless 06340a5c — ghostty-native
   * and xtermjs scroll up on -1; alacritty, vt100, vt220 and vterm on +1), and a backend with no
   * viewport scroll state ignores both. Absent, a viewport reading cannot qualify a negative.
   */
  scrollViewport?(delta: number): void
  /**
   * Library mouse-event encoder delegate, wired by `createLibProbeSource` only when
   * `capabilities.extensions.has("mouse-encoding")` and `typeof backend.encodeMouse === "function"` (#31798, @cto C3).
   */
  encodeMouse?(event: LibMouseEvent): Uint8Array | null
  /**
   * Library-native paste encoder, wired only when `capabilities.extensions.has("paste-encoding")`
   * and `typeof backend.encodePaste === "function"`. Returns this instance's bytes in its current mode.
   */
  encodePaste?(text: string): Uint8Array
  /** Library-native key bytes in this instance's modes; absent for host-encoded adapters. */
  encodeKey?(event: LibKeyEvent): Uint8Array
  /**
   * A fresh identifier this run generated, named as Web Crypto names it. Probes never call `crypto.randomUUID`
   * directly: the collector's call log records each draw as a call, so a replay hands back the same values in the
   * same order, and a draw the log does not hold refuses by name instead of drawing a fresh one (#30932 AC1).
   */
  randomUUID(): string
  getTitle(): string
  reset(): void
  capabilities: {
    truecolor: boolean
    kittyKeyboard: boolean
    kittyGraphics: boolean
    sixel: boolean
    osc8Hyperlinks: boolean
    semanticPrompts: boolean
    reflow: boolean
    /** Audited library-interface absence; undefined is undeclared. Retain the reason in capture state. */
    productViewport?: { available: false; reason: string }
    /**
     * Audited absence: the engine keeps no host history (vt100.js and vt220.js from 0.17.0; hh #34453, #41708). Undefined
     * is undeclared. A probe grades from what it measures; this only names a measured empty history as the engine's own.
     */
    hostHistory?: { available: false; reason: string }
    unicode: string
    extensions: Set<string>
  }
}

/**
 * How the run's terminal decodes a plainly written two-byte UTF-8 character, MEASURED by the
 * owning collector through one DSR 6n round trip: a UTF-8 context advances the cursor one cell per
 * code point, an 8-bit (ISO-8859-1) context advances one cell per BYTE. A pixel oracle that
 * compares a sequence's pixels with the same terminal's rendering of the literal glyph assumes
 * the first, so the second is a fact about the SUBJECT CONFIGURATION, never a terminal feature (#28752).
 */
export type Utf8Decoding = "utf8" | "8-bit"

/**
 * A measured decode context, or the NAMED reason this run could not measure one (#28752, review2):
 * `silent` is a terminal that answered no cursor report, and `unusable` is a terminal that answered
 * at a coordinate the measurement cannot read. Neither is a decoding and neither is claimed to be
 * silence, so a record can say which happened. A context with no collector measuring it at all is
 * absent, which is the launcher's own `not-measured`.
 */
export type Utf8DecodingReading = Utf8Decoding | "silent" | "unusable"

/** A measured width, or the exact missing/wrong fixture readback that prevents one. */
export type RenderedWidthResult =
  | number
  | { kind: "no-reply"; step: "origin" | "ascii" | "sample" | "trailing" }
  | {
      kind: "control-mismatch"
      step: "origin" | "ascii" | "sample" | "trailing"
      observed: { row: number; col: number }
    }
  | { kind: "wrapped"; observed: { row: number; col: number } }

/** Source for terminal probing (async TTY I/O) */
export interface TerminalQueryOutcome {
  match: string[] | null
  reason: "reply" | "sentinel" | "timeout"
  raw: string
  rawBase64: string
  /**
   * The DA1 sentinel's arrival, in ms measured from the query write, with the grace window that
   * followed it. Present exactly when DA1 was answered before this query's reply: a later reply is
   * a late reply graded by the reply, and a grace window with nothing before the sentinel's answer
   * and nothing after it is the measured negative that the grader records as "negative by
   * sentinel". Absent when nothing answered DA1.
   */
  sentinel?: { atMs: number; graceMs: number }
}

/** Library key-event input; the collector translates only these named fields. */
export interface LibKeyEvent {
  key: string
  action?: "press" | "release"
  shift?: boolean
  ctrl?: boolean
  alt?: boolean
  super?: boolean
}

/** Library mouse-event input matching `@termless/core` `MouseEvent` (#31798). */
export interface LibMouseEvent {
  x: number
  y: number
  /**
   * Zero-based integer pixel offsets from the terminal-content top-left, in caller-supplied pixel space.
   * Both axes must be in 0..Number.MAX_SAFE_INTEGER-1; SGR-pixel wire coordinates add 1 to each axis.
   * Other mouse formats ignore this field.
   */
  pixel?: { x: number; y: number }
  button: "left" | "middle" | "right" | "none" | "wheelUp" | "wheelDown"
  action: "press" | "release" | "move"
  shift?: boolean
  ctrl?: boolean
  alt?: boolean
}

/** A terminal's reviewed default paste action, bound to this run's verified window. */
export interface PasteRoute {
  readonly selection: "clipboard" | "primary"
  /** The key or menu command named in the evidence. */
  readonly label: string
  press(): Promise<void>
  /** The terminal's own source, menu or manual that binds the action to this selection. */
  readonly binding: string
}

/** Independently observed text selection in an owned disposable display. */
export interface ClipboardFixture {
  /** Owned transaction baseline verified before the callback starts. */
  readonly baseline?: string
  /**
   * The clipboard-read setting this run's owned configuration applied, when it applied one (@cto 2026-11-13): a
   * record names its profile and the exact setting, so a profile reading is never mistaken for the default
   * configuration a person gets when they open the app. Absent on a default-configuration reading, and absent in
   * older Mac ordinary-open records, where the app kept its own settings.
   */
  readonly readProfile?: { readonly profile: string; readonly setting: string }
  /**
   * The clipboard profile this run launched under ("default", "allow" or "deny-read"), when the collector knows it.
   * An allow launch whose app has no clipboard-read setting (WezTerm) applies no setting and so carries no
   * `readProfile`; this field still tells it apart from a default launch (#48560).
   */
  readonly launchProfile?: "default" | "allow" | "deny-read"
  /**
   * The app's pinned default for a clipboard read at this run's version, with its source (@cto 2026-11-13): "ask"
   * means a read waits on a person, so a silent query cannot tell "no" from "waiting" and grades nothing; "deny" or
   * "absent" means the silence is the default answer, so it grades unsupported. Absent when the default is not pinned
   * from the app's own documentation — a run then names that, never a guess.
   */
  readonly readDefault?: { readonly posture: "ask" | "deny" | "absent"; readonly source: string }
  /** This tree's citation is for another app version: the row names both, and no default is applied. */
  readonly readDefaultRefusal?: string
  /** True only when the collector verified a disposable session that sets and restores 2004 blind (#32164). */
  readonly disposableSession?: boolean
  /** Verified tmux server `set-clipboard` option read before the callback (#32164). */
  readonly tmuxSetClipboard?: string
  /** Bounded post-CPR wait window in ms for OSC 52 write selection settlement (default 1000, max 2000). */
  readonly writeDeadlineMs?: number
  /** Polling interval in ms for post-CPR OSC 52 write selection settlement (default 25). */
  readonly writePollMs?: number
  /**
   * The App's default paste action, chosen by the collector (#32164, @cto a4ec8fe2): readText/writeText act on
   * `selection`, and `press` pastes it. Present only on a paste fixture.
   */
  readonly paste?: PasteRoute
  readText(): Promise<string>
  writeText(text: string): Promise<void>
  /**
   * X selection fixtures only: one real key event (shift press and release) on the owned window, recorded in the
   * clipboard trace. A terminal stamps its OSC 52 selection claim with its last input-event time, and X ignores a
   * claim older than the current owner's, so a terminal that never saw input loses to the fixture's own writer
   * (#33145). The OSC 52 write and roundtrip probes call it before their write, inside a PTY read.
   */
  realKeyEvent?(): Promise<void>
}

/** Independent desktop delivery readback on an owned private notification bus. */
export interface NotificationFixture {
  readonly control: { readonly nonce: string; readonly id: number }
  readonly recordPath: string
  readonly deadlineMs: number
  readonly terminalBus: { readonly state: "same" | "different" | "unknown"; readonly reason: string }
  /**
   * A control Notify sent from the terminal's OWN process environment and recorded inside the same window
   * (#33333, @cto a6fddd6e). Absent means the path from the terminal's side was never proven, so a silent
   * target write stays inconclusive and never becomes a "not supported" for that terminal.
   */
  readonly terminalSideControl?: { readonly nonce: string; readonly id: number; readonly latencyMs: number }
  /** Why the terminal-side control is absent, when the run tried and failed: named, never silent. */
  readonly terminalSideControlRefusal?: string
  /**
   * Sends the same control once more, after the wait for the target. A recorder that stopped after its first controls
   * writes nothing down either, so an empty record counts only when this one still arrives (#34529).
   */
  closingControl(): Promise<
    { readonly nonce: string; readonly id: number; readonly latencyMs: number } | { readonly refusal: string }
  >
  readonly profile: { readonly state: "default" | "non-default" | "unknown"; readonly reason: string }
  /**
   * The hosting terminal's own measurement of this row, named, when it reads supported (#33333 condition 3).
   * Absent means the mux may not carry a negative; `outerTerminalRecordRefusal` says which fact is missing.
   */
  readonly outerTerminalRecord?: string
  readonly outerTerminalRecordRefusal?: string
  cursor(): number
  readSince(cursor: number): {
    readonly entries: readonly {
      readonly id: number
      readonly appName: string
      readonly summary: string
      readonly body: string
    }[]
    readonly problems: readonly string[]
  }
}

/** OS-level XTEST key/click/wheel/drag injection into the focused owned window. */
export interface InputFixture {
  /**
   * The injection mechanism this adapter drives, as the adapter's own label: "XTEST" on X11 and
   * "CGEvent" on macOS. A row that names a mechanism must name this one — "OS-level XTEST" on a Mac
   * named a thing the run never used (#31741 item 4).
   */
  readonly mechanism?: string
  injectKey(keys: string): Promise<void>
  /** The app acts on this key itself, so it never reaches the program. Such a key is refused before it is sent. */
  keepsForItself?(keys: string): boolean
  /**
   * Move focus to the owned helper window and back, verifying every X focus read. The middle read
   * must be the helper: GTK reports no focus change to the display root (#33305). Await optional
   * work while the helper has focus, then restore the owned window even if the work fails.
   */
  focusRoundTrip?(work?: (readFocus: () => Promise<string>) => Promise<void>): Promise<{
    ownedWindowId: string
    helperWindowId: string
    focusedWindowIds: [string, string, string]
  }>
  injectClick(button: 1 | 4 | 5, position?: { x: number; y: number }): Promise<void>
  /** Resize the owned disposable window, returning its previous pixel size. */
  resizeWindow?(width: number, height: number): Promise<{ width: number; height: number }>
  /** Hides the app's own side bar, or shows it again, with the app's own key. Only where the screen is too narrow. */
  toggleSideBar?(): Promise<void>
  /** Buttonless motion in owned-window pixels; absent adapters stay click-only. */
  injectMove?(x: number, y: number): Promise<void>
  /** Button-event (1002) motion. Absent adapters stay click-only. */
  injectDrag?(button: 1): Promise<void>
  /** Ctrl+primary-click in owned-window pixels (e.g. Windows OSC 8 link test). */
  injectCtrlClick?(position: { readonly x: number; readonly y: number }): Promise<void>
}

export type TermFeaturesReading =
  | {
      status: "measured"
      present: boolean
      value: string
      runId: string
      launchMarker: string
      pid: number
      tty: string
      /** The multiplexer this child runs inside (#32569): a present value may come from the outer terminal. */
      mux?: "tmux" | "screen" | "herdr" | "zellij"
    }
  | { status: "unavailable"; reason: string }
  | { status: "invalid"; reason: string }

/**
 * OSC 7577 program resume, spec revision 0.5 (#38699): a supporting terminal puts `OSC7577_TOKEN` in each pane's first
 * process. The token is that pane's secret, so a reading keeps its presence, its length and the spec rule a malformed
 * one broke, never its bytes (@cto ee6b7fd9). Bound to the same clean-launch marker and run control as TERM_FEATURES.
 */
export type ProgramResumeTokenReading =
  | {
      status: "measured"
      present: boolean
      length: number
      /** The spec rule a present token breaks: 22-64 characters, all from [A-Za-z0-9_-]. Absent when well formed. */
      malformed?: "length" | "charset"
      runId: string
      launchMarker: string
      pid: number
      tty: string
      /** As for TERM_FEATURES (#32569): inside a multiplexer a present token may be the outer terminal's. */
      mux?: "tmux" | "screen" | "herdr" | "zellij"
      /**
       * Comparison in memory against the test-only sentinel planted in the multiplexer's launch environment
       * (#38754, @cto 953d6a6c): "equal" means the mux passed the outer sentinel on (breaks R7577-059); "different"
       * means the mux replaced it with its own token (R7577-060); "absent" means the mux did not pass it on and did
       * not set one. Absent when no sentinel was planted.
       */
      sentinel?: "equal" | "different" | "absent"
    }
  | { status: "unavailable"; reason: string }
  | { status: "invalid"; reason: string }

/**
 * The collector's one outer command reader (@cto 1818f9ec): what the outer terminal's command record
 * showed for this callback's own writes. `target` is the record line or parameter the matcher looked
 * for; `outer` names the run's qualified outer terminal. A missing expected line is `unavailable`.
 */
export type OuterCommandRead =
  | {
      status: "measured"
      target: string
      targetSent: boolean
      outer: { app: string; version: string }
      /** What the multiplexer passed on after the target, besides drawing the printed text (#34529). */
      passedOn?: "title" | "title-by-setting"
      /** A row whose grade needs more than `targetSent`: what its matcher saw, by name. */
      findings?: Readonly<Record<string, boolean>>
      /** Custody of the retained window: the bytes this read kept, never the row's evidence by itself. */
      trace?: { sha256: string; lines: number; window: { offset: number; endOffset?: number } }
      detail: object
    }
  | {
      status: "unavailable"
      reason: string
      /** Whether this run's mux config forwards a title to the outer terminal. Absent when the reader cannot tell. */
      titlesForwarded?: boolean
      /** The reader is not made for this run's outer terminal or its version, so nothing was read: not tested. */
      noReader?: boolean
      /** The log lacks the printed text, or any command passed on beside it: it can't show a gap, so not tested. */
      noPrintedControl?: boolean
      detail?: object
    }

/** Same-row observations from the owned App reader; no App identity enters probe definitions. */
export type AppSemanticReading =
  | {
      status: "measured"
      reader: "state"
      runId: string
      unknown: { before: string; after: string }
      handled: { before: string; after: string; expected: string }
      target: { before: string; after: string; expected: string }
      note?: string
      detail: object
    }
  | {
      status: "measured"
      reader: "report"
      runId: string
      unknown: { code: string; reports: string[]; kind?: "made-up" | "unimplemented-real" }
      handled: { applied: boolean; reports: string[] }
      target: { code: string; reports: string[] }
      detail: object
    }
  | {
      status: "measured"
      reader: "link-click"
      runId: string
      bare: string
      unknown: string
      beside: string
      target: { opened: string; expected: string }
      visible?: { opened: string; expected: string }
      detail: object
    }
  | {
      status: "measured"
      reader: "mac-osc0"
      runId: string
      editorOnly: boolean
      controls: {
        before: string
        first: string
        second: string
        expectedFirst: string
        expectedSecond: string
      }
      unknown: { after: string }
      target: { after: string; expected: string }
      detail: object
    }
  | {
      status: "measured"
      reader: "mac-osc1"
      runId: string
      editorOnly: boolean
      titleA: string
      payloadB: string
      unknown: { code: string; after: string }
      windowTitle: { afterA: string; afterB: string }
      tabTitle: {
        hasPlace: boolean
        source: string
        afterA: string | null
        afterB: string | null
        matchedA: boolean
        matchedB: boolean
        /** True for picture-checked custom tab bars (Warp, cmux) when outside-text-area pixels changed after B. */
        chromeChangedAfterB?: boolean
        unreadableReason?: string
      }
      minimizedTitle: {
        oursA?: "yes" | "no"
        ourTextA?: "whole" | "part" | "none"
        oursB?: "yes" | "no"
        ourTextB?: "whole" | "part" | "none"
        afterA?: string | null
        afterB?: string | null
        matchedA: boolean
        matchedB: boolean
        matchMode: "exact" | "substring" | "none"
        unreadableReason?: string
      }
      /** The title bar of the open window as shown, where the app puts more into it than the title (Terminal.app). */
      shownTitle?: { afterA: string; afterB: string }
      outerWindowTitle?: {
        afterA: string | null
        afterB: string | null
        matchedB: boolean
        unreadableReason?: string
      }
      detail: object
    }
  | {
      status: "measured"
      reader: "mac-osc7"
      runId: string
      surface: "terminal-app-axdocument" | "iterm2-session-path"
      programFolderUnchanged: "yes" | "no"
      expectedA: string
      expectedB: string
      before: readonly [string | null, string | null]
      unknown: readonly [string | null, string | null]
      targetA: readonly [string | null, string | null]
      targetB: readonly [string | null, string | null]
      routeControl: { readonly kind: string; readonly verified: boolean; readonly detail?: string }
      detail: object
    }
  | {
      status: "measured"
      reader: "warp-new-tab-osc7"
      runId: string
      programFolderUnchanged: "yes" | "no"
      sameAsOurTab: "yes" | "no"
      control: "start folder" | "A" | "B" | "another"
      unknown: "start folder" | "A" | "B" | "another"
      targetA: "start folder" | "A" | "B" | "another"
      targetB: "start folder" | "A" | "B" | "another"
      controlShellAppearMs: number
      controlCwdSettleMs: number
      allStepsOurTabActive: boolean
      allTabsClosedBySighup: boolean
      detail: object
    }
  | {
      status: "unavailable" | "invalid"
      reason: string
      detail?: object
      reader?: "report" | "link-click" | "mac-osc0" | "mac-osc1" | "mac-osc7" | "warp-new-tab-osc7"
    }

/** One traced parser sequence from the classic Windows console's ETW trace. */
export type ConsoleTraceEntry = {
  readonly handled: boolean
  readonly text: string
}

/** One OSC or CSI command in a terminal parser's trace: OSC has BEL and ESC \ verdicts; CSI has one verdict. Absent: not there. */
export type TracedCommand = {
  readonly body: string
  readonly bel?: "OK" | "FAIL"
  readonly st?: "OK" | "FAIL"
  readonly csi?: "OK" | "FAIL"
  readonly trace?: readonly ConsoleTraceEntry[]
}

/** What a terminal's own parser trace or log reported about a row's commands and its two controls (#34529). */
export type ParserTraceReading =
  | {
      readonly unavailable: string
      /** Explicitly `false` when this app's log was never asked about this row's commands (#34529 Piece 139). */
      readonly asked?: false
    }
  | {
      /** Human-facing name of the traced terminal ("VS Code", "Cursor"); absent for the classic Windows console. */
      readonly source?: string
      /** Card sentence when a command is unsupported; absent uses the classic console's sentence. */
      readonly cardNote?: string
      /** ETW lost-event count reported by tracerpt, when traced on Windows conhost. */
      readonly lost?: number
      /** Made-up bare-number OSC control (e.g. OSC 7779 with no ';') and its exact trace slice for bare-number commands. */
      readonly bareControl?: {
        readonly body: string
        readonly trace: readonly ConsoleTraceEntry[]
      }
      /** The known command, and whether its effect was read back as well. */
      readonly known: TracedCommand & { readonly effect: boolean }
      readonly unknown: TracedCommand
      readonly commands: readonly TracedCommand[]
    }

/** Same-session terminal report. Unreported fields are absent, never inferred. */
export type TerminalScrollbackReading = Readonly<{
  totalLines: number
  screenLines?: number
  /** Top-relative, as in the library reading. */
  viewportOffset?: number
  /** Maximum retained scrollback history lines, when known by the reader. */
  capacity?: number
  /**
   * The reader's own identity receipt, when it produces one: which pane or surface this count came from,
   * its listed tty, this run's measured tty and whether the two match, whether a socket was named, and the
   * reader's executable — each by name or basename, never a path. A count without it says which program
   * ran, not which pane was read (@cto 238ed303, 41fcd747).
   */
  receipt?: string
}>

/** Post-reset receipt from an owned multiplexer window history reset (#32874). */
export type TerminalScrollbackReset = Readonly<{
  status: "reset"
  capacity: number
}>

export type CmuxNotificationTextField = "title" | "subtitle" | "body"

export type CmuxNotificationStepKey = "7999" | "99" | "99-title-body" | "99-doc-3part" | "99-doc-simple" | "777" | "9"

/** Which field held this run's own text and whether the whole field equaled it (never stores raw text). */
export interface CmuxNotificationFieldMatch {
  readonly field: CmuxNotificationTextField
  readonly exact: boolean
}

/** One matched entry from cmux's `notification.list` control socket (#34529 Piece 38c/38d). */
export interface CmuxNotificationMatch {
  readonly id: string
  readonly surfaceId: string | null
  readonly isRead: boolean
  /** Field holding this step's text (`body` for 777/99-title-body/99-doc-3part; step nonce for 7999/99/99-doc-simple/9) and whether the whole field matched. */
  readonly textMatch: CmuxNotificationFieldMatch | null
  /** For OSC 777, Kitty title+body OSC 99, and cmux documented three-part OSC 99, field holding the title text and whether the whole field matched. */
  readonly titleMatch?: CmuxNotificationFieldMatch | null
  /** For cmux documented three-part OSC 99, field holding the subtitle text and whether the whole field matched. */
  readonly subtitleMatch?: CmuxNotificationFieldMatch | null
}

/** Second attempt of a retryable cmux notification step (`9`, `99`, `99-title-body`, `99-doc-3part`, `99-doc-simple`) with fresh text (#34529). */
export interface CmuxNotificationRetryReading {
  readonly sequence: string
  readonly nonce: string
  readonly titleNonce?: string
  readonly subtitleNonce?: string
  readonly positionAnswered: boolean
  readonly beforeCount: number
  readonly afterCount: number
  readonly matchedEntry: CmuxNotificationMatch | null
  readonly arrivalMs: number | null
  readonly waitedMs: number
  readonly totalWaitedMs: number
  readonly otherNewEntries: number
  /** Quiet cooldown elapsed before this retry was sent. */
  readonly cooldownWaitedMs: number
}

/** One step of the ordered cmux notification sequence (`7999 -> 99 -> 99-title-body -> 99-doc-3part -> 99-doc-simple -> 777 -> 9`). */
export interface CmuxNotificationStepReading {
  readonly selector: CmuxNotificationStepKey
  readonly sequence: string
  readonly nonce: string
  readonly titleNonce?: string
  readonly subtitleNonce?: string
  readonly positionAnswered: boolean
  readonly beforeCount: number
  readonly afterCount: number
  readonly matchedEntry: CmuxNotificationMatch | null
  readonly arrivalMs: number | null
  readonly waitedMs: number
  readonly totalWaitedMs: number
  /** Count of new notification entries appearing during this step that carried none of this run's sent nonces. */
  readonly otherNewEntries: number
  /** Quiet cooldown elapsed after an entry arrived on this step before sending the next command. */
  readonly postArrivalCooldownMs?: number
  /** Present only when the first try of a retryable step brought nothing and a second try with fresh text was sent. */
  readonly retry?: CmuxNotificationRetryReading
}

export interface CmuxUnexpectedWindow {
  readonly owner: string
  readonly ownerPid?: number | null
  readonly windowNumber: number
  readonly width: number
  readonly height: number
}

/** The cmux `notification.list` reading taken through the `cmuxOnly` control socket, window focused. */
export type CmuxNotificationReading =
  | {
      readonly unavailable: string
      readonly macOsPromptDetected?: boolean
      readonly focused?: boolean
      readonly unexpectedWindow?: CmuxUnexpectedWindow
      readonly dismissedIds?: readonly string[]
      readonly cleanupErrors?: readonly string[]
    }
  | {
      readonly channel: "terminal-only"
      readonly surface: string
      readonly configGuard: "unchanged" | "changed"
      readonly focused: boolean
      readonly macOsPromptDetected: boolean
      readonly promptOwner?: string
      readonly unexpectedWindow?: CmuxUnexpectedWindow
      readonly order: readonly CmuxNotificationStepKey[]
      readonly minWaitMs: number
      readonly cooldownMs?: number
      readonly longestArrivalMs: number
      readonly requiredWaitMs: number
      readonly baselineCount: number
      readonly steps: {
        readonly "7999": CmuxNotificationStepReading
        readonly "99": CmuxNotificationStepReading
        readonly "99-title-body": CmuxNotificationStepReading
        readonly "99-doc-3part": CmuxNotificationStepReading
        readonly "99-doc-simple": CmuxNotificationStepReading
        readonly "777": CmuxNotificationStepReading
        readonly "9": CmuxNotificationStepReading
      }
      readonly dismissedIds: readonly string[]
      readonly cleanupErrors: readonly string[]
    }

/** Stored direct outer-terminal control run proving the outer terminal draws images (red + blue) and/or hides text (`sgr.hidden`) (#34529 Piece 43 Step 1 & Piece 49 Part 3). */
export interface OuterImageControlRun {
  readonly terminalId: "wezterm"
  readonly version: string
  /** SHA-256 of the outer terminal's start settings (`wezterm-config.lua`), matching this run's start settings. */
  readonly configSha256: string
  /** Stored direct control run id where this WezTerm (same version + start-settings hash) proved those features directly. */
  readonly controlRunId: string
  /** Features verified Supported directly in that stored control run (`bothColorsVerified` for images, `supported` for `sgr.hidden`). */
  readonly supportedFeatures: readonly ("extensions.iterm2-images" | "extensions.sixel" | "sgr.hidden")[]
}

/** Attribution witness passed to `finalizeVisualResult` for mux image negatives inside WezTerm (#34529 Piece 43 Step 1). */
export interface MuxOuterImageContext {
  readonly control?: OuterImageControlRun
  readonly outerVersion?: string
  readonly outerConfigSha256?: string
  readonly redAndBlueVerified?: boolean
}

/** Stored direct outer-terminal control run proving the outer terminal plays Kitty animation (#34529 Piece 43 Step 3). */
export interface OuterKittyAnimationControl {
  readonly terminalId: string
  readonly version: string
  readonly controlRunId: string
}

/** One phase (ordinary or synchronized) of a multiplexer viewport-hold reading (#34529 Piece 43 Step 5). */
export interface MuxViewportHoldPhaseReading {
  readonly phase: "ordinary" | "synchronized"
  readonly bottomBeforeFirstLine: number | null
  readonly controlScrolledFirstLine: number | null
  readonly controlRestoredFirstLine: number | null
  readonly beforeOutputFirstLine: number | null
  readonly beforeOutputRowIndex: number | null
  readonly quietFirstLine: number | null
  readonly quietWaitMs: number
  readonly positionAnswered: boolean
  readonly afterOutputFirstLine: number | null
  readonly afterOutputRowIndex: number | null
  readonly afterOutputFirstLineConfirm: number | null
  readonly bottomAfterFirstLine: number | null
}

/** Multiplexer `scrollback.viewport-hold-output` reading across ordinary and synchronized output (#34529 Piece 43 Step 5). */
export type MuxViewportHoldReading =
  | { readonly unavailable: string; readonly route?: string }
  | {
      readonly mux: "tmux" | "screen" | "zellij" | "herdr"
      readonly route: string
      readonly phases: {
        readonly ordinary: MuxViewportHoldPhaseReading
        readonly synchronized: MuxViewportHoldPhaseReading
      }
    }

export interface TermProbeSource {
  readonly kind: ProbeSourceKind
  /**
   * Wall-clock milliseconds, exactly `Date.now()` on a live source (#30932 S2). A callback's deadline and
   * schedule reads go through this method rather than the global clock, so the source recorder keeps each
   * value and an offline replay asks for the same polls the live row asked for. Read it only through
   * `sourceNow`, which refuses a source without one: a log recorded before this method existed has no clock to
   * give, and nothing falls back to the replaying machine's time.
   */
  now?: () => number
  /**
   * Fresh identifier drawn by the live source, named as Web Crypto names it (#30932 AC1). Term callbacks draw
   * nonces and ids through `sourceRandomUUID`, so the source recorder keeps every draw and an offline replay
   * hands back the exact same values in order; a log recorded before this method existed refuses loudly rather
   * than drawing a fresh identifier.
   */
  randomUUID?: () => string
  /** Verified multiplexer identity when this run's subject is a multiplexer (#32774). */
  mux?: "tmux" | "screen"
  /**
   * Present when the run is inside a multiplexer of any kind (#44175 row 3). `mux` names only the two with test
   * paths of their own; this says only that another terminal stands behind the one that answers.
   */
  insideMultiplexer?: true
  /** This row's outer command log is ready to read: a multiplexer run in the Kitty the reader is made for (#34529). */
  outerCommandLog?: true
  /**
   * True only when this multiplexer run's outer WezTerm version and start-settings hash match a stored direct
   * WezTerm control run proving `sgr.hidden` (#34529 Piece 131 (d)). Allows two equal pictures (with focus key
   * check) to decide No against a mux's own DECRQSS `0;8` claim; absent when no verified control exists.
   */
  outerHiddenTextControlVerified?: true
  /**
   * True when the collector already verified disposable-terminal ownership for this row (a verified disposable
   * receipt or a verified run-scoped process owner whose scope covers this row's footprint). Absent in an
   * unowned user terminal (`npx terminfo.dev test`), so query-first probes (OSC 10/11/12) stay read-only there.
   */
  disposableTerminal?: true
  /**
   * The run subject's own id as the collector measured it ("wezterm", "xterm", …): the name an app-only rule may
   * read. Absent on a run whose subject names no app.
   */
  readonly backendName?: string
  /** That app's version, for a rule somebody checked in the source of exactly one version (#34529). */
  readonly backendVersion?: string
  /** The background color, as rgb:, that this run started the terminal around the multiplexer with (#34529). */
  outerBackground?: string
  /** Same-session owned history. Absent when the terminal exposes no complete reading. */
  getScrollback?: () => Promise<TerminalScrollbackReading>
  /** Reset owned window history to empty at the run's configured capacity before baseline read (#32801, #32874). */
  resetScrollback?: () => Promise<TerminalScrollbackReset>
  /** This run's owned public title surface; empty is a title, and a failed read throws its cause. */
  readTitle?: () => Promise<string>
  /** Re-reads a stale title may spend while it settles; the owner says how patient its surface is (20 in a real run). */
  titleRereads?: number
  /** One cell's link from the terminal's own store (iTerm2 3.7.9's CellStyle.url); same meaning as the
   * library reader: absent = no reader, null = unlinked, string = URI. A failed read throws its cause. */
  getHyperlinkAt?: (row: number, col: number) => Promise<string | null>
  /** A tmux pane's stored OSC 9;4 progress (`#{pane_pb_state}`/`#{pane_pb_progress}`, #44175 B6); null is a
   * measured unreadable report, absent means no reader. Only the mux that exposes these fields installs it. */
  readMuxProgress?: () => Promise<{ state: number; value: number | null } | null>
  /** The terminal around a tmux as tmux has recognized it, and the features it gives it (#34529). Absent: no reader. */
  readMuxClient?: () => Promise<{ terminal: string; features: string[] } | null>
  /** The size the system gives this terminal's device: the collector's stty read on an owned terminal, else the
   * size of the run's own output stream (#44175 row 5). Undefined or absent: not read. Writes nothing. */
  readSystemSize?: () => Promise<{ rows: number; cols: number } | undefined>
  /**
   * True only for a subject whose title route has an established deciding negative: a title that does not carry
   * the OSC 7 path then reads Unsupported instead of leaving the row open (#33375, @cto 2026-11-11 04:36Z step 4).
   * The title path is one-sided everywhere else, and installing a reader never depends on this flag — the run's
   * own OSC 2 controls qualify it.
   */
  readTitleAbsenceDecides?: boolean
  /** Set where the system gives a window one title and no icon name: the document that says so (Windows, #34529). */
  oneWindowTitle?: string
  /** The console parser's trace of this run, taken before the tests, for these commands. */
  readParserTrace?: (commands: readonly string[]) => Promise<ParserTraceReading>
  /** cmux's `notification.list` reading over the `cmuxOnly` control socket (#34529 Piece 38). */
  readCmuxNotifications?: () => Promise<CmuxNotificationReading>
  /** Owned Linux multiplexer viewport-hold reader reading exact first visible line numbers (#34529 Piece 43 Step 5). */
  readMuxViewportHold?: () => Promise<MuxViewportHoldReading>
  /** One allowlisted export, qualified by the fresh launch and this child's run/PID/TTY. */
  readTermFeatures?: () => Promise<TermFeaturesReading>
  /** OSC7577_TOKEN from the same child read as TERM_FEATURES; never carries the token itself. */
  readProgramResumeToken?: () => Promise<ProgramResumeTokenReading>
  /** Writes use the callback's recorder; reads bind to this run's verified App or mux. */
  readAppSemanticState?: (featureId: string, write: (text: string) => void) => Promise<AppSemanticReading>
  /** Complete same-run raster geometry, installed only after witnessed paint and restore. */
  captureGeometry?: {
    geometry: CapturePixelGeometry
    source: "measured by complete raster calibration"
    /**
     * The solid paint calibration witnessed, and the exact colour it measured for it. A later
     * layout check repaints with this form and looks for this colour; absent on a run calibrated
     * before the check existed.
     */
    sentinel?: CalibrationSentinel
    /**
     * The same sentinel paint and the colour calibration measured for it while the reverse screen mode
     * was set (#34932, @cto 34932-reverse-seam-ruling-2325 item 2). Present only when that witness succeeded; a layout check
     * of a read under the mode repaints with it.
     */
    reverseSentinel?: CalibrationSentinel
    /**
     * Live alternate-screen calibration results witnessed in this capture session (#37701, @cto be5f14e5).
     * Never cached across runs. Unavailable entries carry the refusal reason so alt-screen rows stay
     * probe-todo naming "alternate screen not calibrated: <reason>".
     */
    alternateScreens?: Partial<
      Record<
        AlternateScreenMode,
        | { status: "witnessed"; sentinel: CalibrationSentinel; origin: { x: number; y: number } }
        | { status: "unavailable"; reason: string }
      >
    >
  }
  /**
   * This row changed the default text colour and no picture shows it back. The collector then refuses every later
   * capture of the run with this reason; rows that need no picture go on (#44175, OSC 110 on conhost).
   */
  refuseLaterCaptures?: (reason: string) => void
  /**
   * Re-measure this run's pixel origin after a frame that re-lays-out the window. A full reset (RIS)
   * re-renders a block terminal's shell-integration block, so every absolute row after it renders
   * elsewhere while the grid size and the calibrated footprint stay identical — a move the footprint
   * check cannot see (#33774; Warp runs 43285337469 and 43597976383, 560 px = 35 rows, stable).
   *
   * A collector installs this only when it can re-run its own calibration arm, and the caller writes
   * the frame again afterwards because calibration paints the whole grid. Absent on a text arm or a
   * collector with no arm to re-run, where a moved window still refuses by name exactly as it does
   * today. Returns the reading now installed, or undefined when this arm had nothing to renew.
   *
   * `row` is the probe id that asked, and the collector records it with the origin it moved FROM and
   * the one it moved TO. That record is what makes a later row's origin readable: a run that renewed
   * states each renewal and the row it happened under, so no grade is left standing on an origin the
   * artifact does not name (#34306 AC1).
   */
  renewCaptureGeometry?: (row: string) => Promise<
    | {
        geometry: CapturePixelGeometry
        source: "measured by complete raster calibration"
        sentinel?: CalibrationSentinel
        reverseSentinel?: CalibrationSentinel
        alternateScreens?: Partial<
          Record<
            AlternateScreenMode,
            | { status: "witnessed"; sentinel: CalibrationSentinel; origin: { x: number; y: number } }
            | { status: "unavailable"; reason: string }
          >
        >
      }
    | undefined
  >
  write(text: string): void
  queryCursorPosition(): Promise<{ row: number; col: number } | null>
  measureRenderedWidth(text: string): Promise<RenderedWidthResult>
  query(sequence: string, pattern: RegExp, timeoutMs?: number): Promise<string[] | null>
  queryWithSentinel(sequence: string, pattern: RegExp, timeoutMs?: number): Promise<string[] | null>
  queryOutcome(sequence: string, pattern: RegExp, timeoutMs?: number): Promise<TerminalQueryOutcome>
  queryWithSentinelOutcome(sequence: string, pattern: RegExp, timeoutMs?: number): Promise<TerminalQueryOutcome>
  queryMode(modeNum: number): Promise<"set" | "reset" | "unknown" | null>
  /**
   * The decoding this run gives a plainly written two-byte UTF-8 character, measured at most once
   * per run by the collector that owns the terminal (see Utf8DecodingReading). `silent` means no
   * cursor report arrived and `unusable` that one arrived this measurement cannot read, so an
   * answered-but-unreadable reply is never recorded as silence; absent means this context has no
   * collector that measures it. A row whose oracle compares plainly written glyphs reads it before
   * grading, so a Latin-1 context is named as the cause instead of being read as a terminal
   * feature negative (#28752).
   */
  utf8Decoding?: () => Promise<Utf8DecodingReading>
  /**
   * The locale of the process that owns this run (LC_ALL, else LC_CTYPE, else LANG): the one a program laying out
   * text in this context reads its wcwidth from (#38772). null: none is set; absent: this source does not read it.
   */
  locale?: () => string | null
  /** Full locale reading including Windows OS language tag and console output code page (#34529 Piece 71). */
  localeReading?: () => LocaleReading
  /**
   * Present exactly when this run's owned capture pre-flight measured the cell-to-pixel geometry and
   * REFUSED it, by name (28785): a row that finds no capture adapter names this cause — the terminal
   * whose own numbers do not fit a cell, or one that answered DA1 and then stayed silent — instead of
   * claiming the run never had a capture path. Absent when an adapter was installed, and absent when
   * this context has no capture path at all. Named captureGeometryRefusal because probe-defs already
   * uses `captureRefusal` for a row's own refusal to capture an undersized terminal (modes.ts:6,
   * reset.ts:54); one name carries one concept (@cto, 28785 REVISE round 2, must 4).
   */
  captureGeometryRefusal?: string
  /** An owned Linux collector installs this only after verifying the launch receipt. */
  withClipboardFixture?: (
    work: (fixture: ClipboardFixture) => Promise<ProbeCallbackResult>,
  ) => Promise<ProbeCallbackResult>
  /**
   * Present exactly when this run RECORDED a clipboard fixture and the admission gate declined to hand
   * it to this subject (#31741). A row that finds no fixture names this cause instead of claiming the
   * run had none — the same shape as `captureGeometryRefusal`, and for the same reason: the old text
   * named a missing thing that the run's own artifact recorded as present.
   */
  clipboardFixtureRefusal?: string
  /**
   * Present when this run has no read of the app's retained history (8c084f05, A0). The history rows return it as
   * their PROBE TODO reason, so the row names what is missing instead of silently falling back to a screenshot arm.
   * Never Untestable: that needs a declaration with its own review (#34529).
   */
  scrollbackProbeTodo?: string
  /**
   * The viewport scroll route this run's subject owner installed (34313, @cto cf1ffd6d): present exactly
   * when the route APPLIES to the qualified subject, whether or not its input installed. A failed install
   * keeps the field and its `press` rejects by name, so the history rows report an apparatus TODO instead of
   * falling back to `scrollbackProbeTodo`. Only the viewport-history callbacks read it; it is not an
   * input fixture and grants no other callback a route.
   */
  viewportScroll?: ViewportScroll
  /**
   * The held-viewport reader (34645): installed only beside a viewport route on a calibrated raw-capture
   * arm. Absent means the history rows keep their apparatus TODO.
   */
  readHeldViewport?: ReadHeldViewport
  /** Installed with `readHeldViewport`: the grid as it stands, recorded as a reference for this row's reads. */
  readViewportReference?: ReadViewportReference
  /** Receipt and independent control are qualified before the callback; missing negative evidence stays explicit. */
  withNotificationObserver?: (
    work: (fixture: NotificationFixture) => Promise<ProbeCallbackResult>,
  ) => Promise<ProbeCallbackResult>
  /** Switches the desktop this run's terminal reads, never a person's own (#34529). Only modes.color-scheme-reporting. */
  switchColorScheme?: (scheme: "light" | "dark") => Promise<void>
  /**
   * When true (hosted disposable macOS runs, #34529), `modes.color-scheme-reporting` always switches light/dark
   * regardless of what the terminal answered to DECRPM 2031 (including Ps 0 + silence on CSI ? 996 n and no reply).
   * Absent on Linux so existing Linux DECRPM-gated behavior stays unchanged.
   */
  switchColorSchemeAlways?: boolean
  /** Stored direct outer-terminal control run proving Kitty animation playback for mux runs (#34529 Piece 43 Step 3). */
  outerKittyAnimationControl?: OuterKittyAnimationControl
  /**
   * Installed only on Herdr's `extensions.osc9-progress` run (#34529 Piece 43 Step 6, Piece 131 (b)): requires
   * whole-window capture unchanged + same-run printed text and window title in Kitty's outer log.
   */
  herdrProgressOuterCheck?: true
  /** Stored direct WezTerm control run proving red and blue images for mux image rows (#34529 Piece 43 Step 1). */
  outerImageControl?: OuterImageControlRun
  /** In a multiplexer: the setting that lets the terminal around it follow that switch. Recorded, never a condition. */
  outerColorSchemeSetting?: string
  /** Color emoji font verified via fc-match before launch for `text.wide.emoji-flags` (#34529 Piece 86 B). */
  emojiFont?: {
    readonly family: string
    readonly version: string
    readonly path?: string
    readonly sha256?: string
  }
  /**
   * The ligature-capable font configured in the setup for `extensions.font-ligatures` (#34529), always recorded
   * in the row's evidence even on a Yes (where the pair itself proves ligatures without a shape check).
   */
  configuredLigatureFont?: string
  /**
   * Same-run macOS font-in-use and CoreText ligature verifier (#34529). Called by `extensions.font-ligatures`
   * ONLY on a candidate No (0/10 operator cells changed) after capturing the plain "0gQ1&" fingerprint.
   */
  verifyLigatureFont?: (args: {
    readonly ref: string
    readonly cellWidth: number
    readonly cellHeight: number
  }) => Promise<{
    readonly font: string
    readonly qualified: boolean
    readonly qualifiedLigatureFont?: string
    readonly reason: string
    readonly proof: Record<string, unknown>
  }>
  /** Present only when an owned OS capture adapter is installed for this run. */
  capture?: (request: CaptureRequest) => Promise<ObservationFrame>
  /**
   * Timed series capture on the same window (used ONLY by `sgr.blink` and `modes.synchronized-output`
   * on macOS, #34529): checks the window once before and once after the whole series, optionally writes
   * each shot's `write` bytes right before that shot is taken, and converts the retained PNGs at the end.
   */
  captureSeries?: (
    requests: readonly { offsetMs: number; write?: string; request: CaptureRequest }[],
  ) => Promise<ObservationFrame[]>
  /**
   * 34899 (@cto REVISE 1, r2 C1-C5): set only for a subject whose frame shows each prompt mark as a boundary of its
   * own — Warp's command-block chrome. That subject's App rows answer the OSC 133/633 mark cells from a same-run
   * differential (mark, mark omitted, mark moved, plus a stability pair) instead of the cursor-position arm. Every
   * other subject keeps the cursor arm, and the flag is the collector's statement about the frame, not a grade.
   */
  promptMarkBoundaryRendering?: true
  /**
   * #34529 Piece 45 point 2: Terminal.app 2.15 prompt-mark visual reader using whole-window captures and
   * Terminal's delivered `Command-U` (`super+u`) mark key as opening and closing positive controls.
   */
  terminalAppPromptMark?: {
    readonly markKey: "super+u"
    readonly postMarkKey: () => Promise<void>
  }
  /**
   * #34529 Piece 64 Commit 1: fast macOS ScreenCaptureKit stream driver for `extensions.osc555-flash`.
   */
  macOsc555Stream?: {
    readonly run: (
      execute: (session: {
        readonly startedAtEpochMs: number
        readonly mark: (phase: "still" | "own-flash" | "osc7999" | "osc555" | "idle") => void
      }) => Promise<{
        readonly stillStartMs: number
        readonly stillEndMs: number
        readonly rounds: readonly {
          readonly round: number
          readonly ownFlashBeforeStartMs: number
          readonly ownFlashBeforeClearMs: number
          readonly ownFlashBeforeEndMs: number
          readonly osc7999SentMs: number
          readonly osc7999PositionAnswered: boolean
          readonly osc7999EndMs: number
          readonly osc555SentMs: number
          readonly osc555PositionAnswered: boolean
          readonly osc555EndMs: number
          readonly ownFlashAfterStartMs: number
          readonly ownFlashAfterClearMs: number
          readonly ownFlashAfterEndMs: number
        }[]
      }>,
    ) => Promise<{
      readonly permission: boolean
      readonly promptDetected: boolean | null
      readonly streamStopped: boolean
      readonly errorCode: number | null
      readonly refusal: string | null
      readonly stillSha256: string | null
      readonly startedAtEpochMs?: number
      readonly stillStartMs: number
      readonly stillEndMs: number
      readonly frames: readonly {
        readonly index: number
        readonly status:
          | "complete"
          | "idle"
          | "blank"
          | "suspended"
          | "started"
          | "stopped"
          | "decode-failed"
          | "unknown"
        readonly tMs: number
        readonly tBeforeMs?: number
        readonly tAfterMs?: number
        readonly displayMs: number | null
        readonly receivedMs: number
        readonly sha256: string | null
      }[]
      readonly rounds: readonly {
        readonly round: number
        readonly ownFlashBeforeStartMs: number
        readonly ownFlashBeforeClearMs: number
        readonly ownFlashBeforeEndMs: number
        readonly osc7999SentMs: number
        readonly osc7999PositionAnswered: boolean
        readonly osc7999EndMs: number
        readonly osc555SentMs: number
        readonly osc555PositionAnswered: boolean
        readonly osc555EndMs: number
        readonly ownFlashAfterStartMs: number
        readonly ownFlashAfterClearMs: number
        readonly ownFlashAfterEndMs: number
      }[]
      readonly stillPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly ownFlashPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly effectPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
    }>
    /** Register the final observation frames (2 on No, 3 on Yes) into the run's screenshotRefs and captures. */
    readonly commitFrames?: (frames: readonly ObservationFrame[]) => void | Promise<void>
    /** Both go through the driver: a row is replayed from its recorded calls, and a clock read past it would differ. */
    readonly waitMs: (ms: number) => Promise<void>
    readonly epochNow: () => number
    readonly ownFlashMs?: number
    readonly targetWindowMs?: number
    readonly unknownWindowMs?: number
    readonly settleMs?: number
    readonly stillSettleMs?: number
  }
  /**
   * #34529 Piece 64 Commit 2: fast macOS ScreenCaptureKit stream driver for `modes.decsclm` (smooth scrolling, mode 4).
   */
  macSmoothScrollStream?: {
    /** Read the hosted Mac terminal grid rows/cols without adding `termNeedsGeometry` to Linux/Windows runs. */
    readonly readGrid: () => Promise<{ readonly rows: number; readonly cols: number } | null>
    readonly run: (
      execute: (session: {
        readonly startedAtEpochMs: number
        readonly mark: (phase: "blank" | "before" | "after" | "scroll-on" | "scroll-off" | "idle") => void
      }) => Promise<{
        readonly blankStartMs: number
        readonly blankEndMs: number
        readonly beforeStartMs: number
        readonly beforeEndMs: number
        readonly afterStartMs: number
        readonly afterEndMs: number
        readonly afterSet: 0 | 1 | 2 | 3 | 4 | null
        readonly afterSetEndAnswered: boolean
        readonly trials: readonly {
          readonly pair: number
          readonly modeOn: boolean
          readonly orderIndex: 0 | 1
          readonly beforeSettleStartMs: number
          readonly sentMs: number
          readonly posBeforeAnswered: boolean
          readonly posAfterAnswered: boolean
          readonly endMs: number
        }[]
      }>,
    ) => Promise<{
      readonly permission: boolean
      readonly promptDetected: boolean | null
      readonly streamStopped: boolean
      readonly errorCode: number | null
      readonly refusal: string | null
      readonly startedAtEpochMs?: number
      readonly afterSet: 0 | 1 | 2 | 3 | 4 | null
      readonly afterSetEndAnswered: boolean
      readonly blankStartMs: number
      readonly blankEndMs: number
      readonly beforeStartMs: number
      readonly beforeEndMs: number
      readonly afterStartMs: number
      readonly afterEndMs: number
      readonly beforeY: number | null
      readonly afterY: number | null
      readonly frames: readonly {
        readonly index: number
        readonly status:
          | "complete"
          | "idle"
          | "blank"
          | "suspended"
          | "started"
          | "stopped"
          | "decode-failed"
          | "unknown"
        readonly tMs: number
        readonly tBeforeMs?: number
        readonly tAfterMs?: number
        readonly displayMs: number | null
        readonly receivedMs: number
        readonly sha256: string | null
        readonly markerY: number | null
        readonly markerPixels: number | null
      }[]
      readonly trials: readonly {
        readonly pair: number
        readonly modeOn: boolean
        readonly orderIndex: 0 | 1
        readonly beforeSettleStartMs: number
        readonly sentMs: number
        readonly posBeforeAnswered: boolean
        readonly posAfterAnswered: boolean
        readonly endMs: number
      }[]
      readonly beforePicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly afterPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly midOnPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly midOffPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
    }>
    /** Register the final observation frames (2 on No, 3 on Yes) into the run's screenshotRefs and captures. */
    readonly commitFrames?: (frames: readonly ObservationFrame[]) => void | Promise<void>
    /** Both go through the driver: a row is replayed from its recorded calls, and a clock read past it would differ. */
    readonly waitMs: (ms: number) => Promise<void>
    readonly epochNow: () => number
    readonly settleMs?: number
    readonly trialWindowMs?: number
  }
  /**
   * #34529 Piece 67: fast macOS ScreenCaptureKit stream driver for `modes.synchronized-output` (mode 2026, Terminal & Warp).
   */
  macSyncOutputStream?: {
    /** Display label for T record wording (e.g. "Warp", "Terminal", "Windows Console"). */
    readonly appLabel?: string
    /** Reader tag recorded in evidence (defaults to "scstream-sync-output"). */
    readonly reader?: "scstream-sync-output" | "win32-printwindow-sync-output"
    /** Require a 50 ms self-check flash before and after the series (#34529 Piece 74 Condition 1). */
    readonly requireFlashChecks?: boolean
    /** Skip cursor-position queries inside the hold; ask only after CSI ? 2026 l (#34529 Piece 74 Warp lesson). */
    readonly noQueryInsideHold?: boolean
    readonly flashDurationMs?: number
    /** Maximum self-check flash tries per side before/after the series (#34529 Piece 79, Windows only). */
    readonly flashMaxTries?: number
    /** Read the hosted terminal grid rows/cols without adding `termNeedsGeometry` to Linux/Windows runs. */
    readonly readGrid: () => Promise<{ readonly rows: number; readonly cols: number } | null>
    readonly run: (
      execute: (session: {
        readonly startedAtEpochMs: number
        readonly mark: (
          phase: "sync-blank" | "sync-probe" | "sync-control" | "sync-held" | "sync-released" | "idle",
        ) => void
        /** Query the live helper for the first marker frame timestamp during `sync-probe` (null if none). */
        readonly queryMarkerTMs: () => Promise<number | null>
        /** Verify owned window before/after each round and flash try; purges all in-memory frames on failure. */
        readonly checkOwnership?: (step: string) => Promise<void>
        /** Check live whether a completed self-check flash try was caught (#34529 Piece 79, Windows only). */
        readonly checkFlashCaught?: (flash: {
          readonly sentMs: number
          readonly flashEndMs: number
          readonly clearSentMs: number
          readonly clearPosAnswered: boolean
          readonly clearEndMs: number
        }) => Promise<boolean>
      }) => Promise<{
        readonly blankStartMs: number
        readonly blankEndMs: number
        readonly flashBefore?:
          | {
              readonly tryNumber?: number
              readonly sentMs: number
              readonly flashEndMs: number
              readonly clearSentMs: number
              readonly clearPosAnswered: boolean
              readonly clearEndMs: number
              readonly caught?: boolean
            }
          | readonly {
              readonly tryNumber?: number
              readonly sentMs: number
              readonly flashEndMs: number
              readonly clearSentMs: number
              readonly clearPosAnswered: boolean
              readonly clearEndMs: number
              readonly caught?: boolean
            }[]
        readonly flashAfter?:
          | {
              readonly tryNumber?: number
              readonly sentMs: number
              readonly flashEndMs: number
              readonly clearSentMs: number
              readonly clearPosAnswered: boolean
              readonly clearEndMs: number
              readonly caught?: boolean
            }
          | readonly {
              readonly tryNumber?: number
              readonly sentMs: number
              readonly flashEndMs: number
              readonly clearSentMs: number
              readonly clearPosAnswered: boolean
              readonly clearEndMs: number
              readonly caught?: boolean
            }[]
        readonly probeSentMs: number
        readonly probePosAnswered: boolean
        readonly probeEndMs: number
        readonly probeClearSentMs: number
        readonly probeClearPosAnswered: boolean
        readonly probeClearEndMs: number
        readonly rounds: readonly {
          readonly round: number
          readonly heldFirst: boolean
          readonly controlSentMs: number
          readonly controlPosAnswered: boolean
          readonly controlEndMs: number
          readonly controlClearSentMs: number
          readonly controlClearPosAnswered: boolean
          readonly controlClearEndMs: number
          readonly heldSentMs: number
          readonly releaseSentMs: number
          readonly releasePosAnswered: boolean
          readonly releaseEndMs: number
          readonly heldClearSentMs: number
          readonly heldClearPosAnswered: boolean
          readonly heldClearEndMs: number
        }[]
      }>,
    ) => Promise<{
      readonly permission: boolean
      readonly promptDetected: boolean | null
      readonly streamStopped: boolean
      readonly errorCode: number | null
      readonly refusal: string | null
      readonly startedAtEpochMs?: number
      readonly reader?: "scstream-sync-output" | "win32-printwindow-sync-output"
      readonly requireFlashChecks?: boolean
      readonly flashBefore?:
        | {
            readonly tryNumber?: number
            readonly sentMs: number
            readonly flashEndMs: number
            readonly clearSentMs: number
            readonly clearPosAnswered: boolean
            readonly clearEndMs: number
            readonly caught?: boolean
          }
        | readonly {
            readonly tryNumber?: number
            readonly sentMs: number
            readonly flashEndMs: number
            readonly clearSentMs: number
            readonly clearPosAnswered: boolean
            readonly clearEndMs: number
            readonly caught?: boolean
          }[]
      readonly flashAfter?:
        | {
            readonly tryNumber?: number
            readonly sentMs: number
            readonly flashEndMs: number
            readonly clearSentMs: number
            readonly clearPosAnswered: boolean
            readonly clearEndMs: number
            readonly caught?: boolean
          }
        | readonly {
            readonly tryNumber?: number
            readonly sentMs: number
            readonly flashEndMs: number
            readonly clearSentMs: number
            readonly clearPosAnswered: boolean
            readonly clearEndMs: number
            readonly caught?: boolean
          }[]
      readonly ownershipChecks?: readonly { readonly step: string; readonly ok: boolean }[]
      readonly blankStartMs: number
      readonly blankEndMs: number
      readonly probeSentMs: number
      readonly probePosAnswered: boolean
      readonly probeEndMs: number
      readonly probeClearSentMs: number
      readonly probeClearPosAnswered: boolean
      readonly probeClearEndMs: number
      readonly frames: readonly {
        readonly index: number
        readonly status:
          | "complete"
          | "idle"
          | "blank"
          | "suspended"
          | "started"
          | "stopped"
          | "decode-failed"
          | "unknown"
        readonly tMs: number
        readonly tBeforeMs?: number
        readonly tAfterMs?: number
        readonly displayMs: number | null
        readonly receivedMs: number
        readonly sha256: string | null
        readonly markerY: number | null
        readonly markerPixels: number | null
      }[]
      readonly rounds: readonly {
        readonly round: number
        readonly heldFirst: boolean
        readonly controlSentMs: number
        readonly controlPosAnswered: boolean
        readonly controlEndMs: number
        readonly controlClearSentMs: number
        readonly controlClearPosAnswered: boolean
        readonly controlClearEndMs: number
        readonly heldSentMs: number
        readonly releaseSentMs: number
        readonly releasePosAnswered: boolean
        readonly releaseEndMs: number
        readonly heldClearSentMs: number
        readonly heldClearPosAnswered: boolean
        readonly heldClearEndMs: number
      }[]
      readonly blankPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly controlPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly heldPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
      readonly releasedPicture: {
        readonly ref: string
        readonly pixelsSha256: string
        readonly tMs: number
        readonly capturedAt: number
      } | null
    }>
    /** Register the final observation frames (3 on No, 4 on Yes) into the run's screenshotRefs and captures. */
    readonly commitFrames?: (frames: readonly ObservationFrame[]) => void | Promise<void>
    /** Both go through the driver: a row is replayed from its recorded calls, and a clock read past it would differ. */
    readonly waitMs: (ms: number) => Promise<void>
    readonly epochNow: () => number
    readonly longHoldMs?: number
    readonly controlWindowMs?: number
    readonly releaseWindowMs?: number
    readonly clearSettleMs?: number
    readonly blankSettleMs?: number
  }
  /**
   * #34529 Piece 74 Part C: fast Windows PrintWindow reader for `modes.synchronized-output` (mode 2026, classic conhost).
   */
  windowsSyncOutputStream?: TermProbeSource["macSyncOutputStream"]
  /**
   * #34529 Piece 45 point 6: four-surface OSC 9;4 progress reader (window, tab bar, title bar, Dock icon)
   * for Terminal.app and Warp on macOS (read-only on the Dock).
   */
  macOsc9Progress?: {
    readonly readAuxSurfaces: (label: string) => Promise<{
      readonly windowReadable: boolean
      readonly windowMissingReason?: string
      readonly titleBar: string | null
      readonly tabBar: string
      readonly dockReadable: boolean
      readonly dockFound: boolean
      readonly dockFrame: {
        readonly x: number
        readonly y: number
        readonly width: number
        readonly height: number
      } | null
      readonly dockDigest: string | undefined
      readonly dockOccluded: boolean
      readonly dockOccludingWindows: readonly { readonly number: number; readonly layer: number }[]
      readonly dockStatusLabelPresent: boolean
      readonly dockStatusLabelEqualToStart: boolean
      readonly dockProgressValues: readonly string[]
      readonly dockMissingReason?: string
    }>
    readonly waitMs?: (ms: number) => Promise<void>
  }
  /**
   * #34529 Piece 59: cmux 0.65.2 whole-window sidebar + `cmuxOnly` control-socket OSC 9;4 progress driver.
   */
  cmuxOsc9Progress?: {
    readonly checkOwnershipAndFocus: () => Promise<{
      readonly configOk: boolean
      readonly configReason?: string
      readonly focused: boolean
      readonly promptOwner: string | null
    }>
    readonly readSidebarProgress: () => Promise<{
      readonly readable: boolean
      readonly present: boolean
      readonly value: number | null
      readonly error?: string
    }>
    readonly setProgressControl: (fraction: number) => Promise<{ readonly ok: boolean; readonly error?: string }>
    readonly clearProgressControl: () => Promise<{ readonly ok: boolean; readonly error?: string }>
    readonly waitMs?: (ms: number) => Promise<void>
  }
  /**
   * #34529 Piece 80 point 6: generic hosted Windows OSC 8 picture + pointer + Ctrl+click +
   * direct-catcher-last verification driver.
   */
  windowsOsc8Link?: {
    readonly injectMove: (x: number, y: number) => Promise<void>
    readonly injectClick: (button: 1, position: { readonly x: number; readonly y: number }) => Promise<void>
    readonly injectCtrlClick: (position: { readonly x: number; readonly y: number }) => Promise<void>
    readonly injectKey: (keys: string) => Promise<void>
    /**
     * Send one guarded key after Ctrl+click and read stdin back WITHOUT asking for the cursor (`CSI 6n`) first
     * (#34529 Piece 89 A): with QuickEdit on, a mouse click with reports off may start a console selection
     * (`CONSOLE_SELECTING`) that holds back every console write until a key arrives, so `readPressed`'s pre-press
     * `CSI 6n` would hang before the key is sent.
     */
    readonly readKeyAfterClick: (
      key: string,
      timeoutMs: number,
    ) => Promise<{ readonly raw: string; readonly reason: string }>
    /** Write a plain diagnostic line to stderr (`collector.log`), never to the console. */
    readonly logWarning?: (line: string) => void
    readonly listVisibleWindows: () => Promise<
      readonly {
        readonly className: string
        readonly height: number
        readonly hwnd: string
        readonly own: boolean
        readonly ownerPid: number
        readonly width: number
      }[]
    >
    readonly startCatcher: () => Promise<{ readonly baseUrl: string }>
    readonly readCatcherHits: () => Promise<readonly { readonly atMs: number; readonly pathname: string }[]>
    readonly openDirect: (
      pathname: string,
      timeoutMs: number,
    ) => Promise<{ readonly arrived: boolean; readonly elapsedMs: number }>
    readonly closeCatcher: () => Promise<void>
    readonly sleepMs?: (ms: number) => Promise<void>
    readonly settleAfterWriteMs?: number
    readonly waitAfterCtrlClickMs?: number
    readonly directOpenTimeoutMs?: number
  }
  /**
   * #34529 Piece 80 point 5: Windows visible-window and console-ownership check for classic `conhost`
   * `extensions.osc52-read` (write invented text, read it back, ask twice BEL+ST with CPR, verify clipboard
   * unchanged and no new window appeared).
   */
  conhostOsc52ReadWindowCheck?: {
    readonly assertOwned: () => void
    readonly listVisibleWindows: () => Promise<
      readonly {
        readonly hwnd: string
        readonly own: boolean
        readonly ownerPid: number
        readonly className: string
        readonly width: number
        readonly height: number
      }[]
    >
  }
  conhostTaskbarProgress?: (w: (s: string) => void, q: () => Promise<unknown>) => Promise<ProbeCallbackResult>
  /**
   * #34529 Piece 80 point 4: read-only macOS visible-window check for VS Code and Cursor whole-window
   * OSC 9 notification picture probe (OSC 99 opening/closing controls + two OSC 9 sends, zero clicks).
   */
  editorOsc9Notification?: {
    readonly listVisibleWindows: () => Promise<
      readonly {
        readonly owner: string
        readonly ownerPid?: number | null
        readonly windowNumber: number
        readonly width?: number
        readonly height?: number
      }[]
    >
    readonly sleepMs?: (ms: number) => Promise<void>
    readonly appearTimeoutMs?: number
    readonly closeTimeoutMs?: number
    readonly minSilentWaitMs?: number
    readonly pollIntervalMs?: number
  }
  /**
   * #34529 Piece 45 point 5: read-only macOS CoreAudio output-running probe for OSC 440
   * (`kAudioDevicePropertyDeviceIsRunningSomewhere` + `kAudioHardwarePropertyProcessObjectList`, zero TCC).
   */
  macOsc440Audio?: {
    readonly readOutputDevices: () => Promise<{
      readonly outputDeviceCount: number
      readonly outputDevices: readonly {
        readonly id: number
        readonly name: string
        readonly channels: number
        readonly isDefault: boolean
        readonly runningSomewhere: boolean
      }[]
      readonly defaultOutputId: number | null
      readonly defaultRunningSomewhere: boolean
      readonly anyRunningSomewhere: boolean
      readonly runningOutputBundles: readonly string[]
    }>
    readonly pollOutputRunning: (
      intervalMs: number,
      durationMs: number,
    ) => Promise<{
      readonly outputDeviceCount: number
      readonly outputDevices: readonly {
        readonly id: number
        readonly name: string
        readonly channels: number
        readonly isDefault: boolean
        readonly runningSomewhere: boolean
      }[]
      readonly sampleCount: number
      readonly anyRunningSomewhere: boolean
      readonly runningSampleCount: number
      readonly runningOutputBundles: readonly string[]
      readonly firstRunningOffsetMs: number | null
    }>
    readonly waitOutputSilent: (
      intervalMs: number,
      maxWaitMs: number,
    ) => Promise<{
      readonly silent: boolean
      readonly waitedMs: number
      readonly sampleCount: number
      readonly runningOutputBundles: readonly string[]
    }>
    readonly soundFileExists: (path: string) => Promise<boolean>
  }
  /**
   * #34529 Piece 45 point 7: hosted macOS OSC 5522 write probe driver for Terminal.app & iTerm2
   * (app's own Copy control + Kitty OSC 5522 write + CSI c + pbpaste + dialog check).
   */
  macOsc5522Write?: {
    readonly copyFromApp: () => Promise<void>
    readonly inspectDialogs: () => Promise<{
      readonly frontmostOwnedApp: boolean
      readonly focusedOwnedWindow: boolean
      readonly ownedWindowInFront: boolean
      readonly sheets: number | null
      readonly otherWindowsCount: number | null
      readonly excludedOtherWindowsCount?: number | null
      readonly hasQuestion: boolean | null
    }>
    readonly waitMs?: (ms: number) => Promise<void>
  }
  /**
   * #34529 Piece 46 Step 4: hosted macOS `NSCursor.currentSystem` pointer-shape driver for `extensions.osc22-pointer`
   * (moving only inside our own window, zero PNGs, refused off a disposable GitHub-hosted Mac).
   */
  macOsc22Pointer?: {
    readonly readPointerShape: () => Promise<{
      readonly readable: boolean
      readonly reason?: string
      readonly frontmostOwnedApp: boolean
      readonly ownedWindowInFront: boolean
      readonly pointerInsideOwnedWindow: boolean
      readonly width: number | null
      readonly height: number | null
      readonly hotSpot: { readonly x: number; readonly y: number } | null
      readonly imageDigest: string | null
      readonly matchedStandard: string | null
      readonly windowFrame: {
        readonly x: number
        readonly y: number
        readonly width: number
        readonly height: number
      } | null
      readonly pointer: { readonly x: number; readonly y: number } | null
    }>
    readonly movePointer: (x: number, y: number) => Promise<void>
    readonly waitMs?: (ms: number) => Promise<void>
  }
  /** The owned synchronized-output route can attempt the hold-and-release comparison with captured pixels. */
  syncOutputRenderedHold?: true
  /**
   * 33204 (@cto 1bae68f6 / 739d3e63): the audited flush timeout of this run's own build, in ms, installed only on
   * modes.synchronized-output from the run subject's audited-build data. The effect arm uses it as the bar for
   * "the capture landed inside the held window", and records it in the evidence; absent means no audit covers this
   * build, and the row keeps the reply criterion's open reason instead of borrowing another build's number.
   */
  syncOutputFlushMs?: number
  /**
   * The run's pixel capture waits this many ms before it reads the screen (the collector's own number,
   * #33032). Set for every row of a run whose adapter declares a fixed wait, whether or not the row
   * itself is handed the adapter; absent where the adapter declares none.
   */
  captureSettleMs?: number
  /**
   * #33204 (@cto 14ecc7a0 item B): this run's capture adapter writes a request's `duringSettle` bytes once,
   * from its own terminal writer, inside the same fixed wait `captureSettleMs` names — so a read whose
   * request carried the write is provably at least that wait after it. True only where the adapter
   * declares such a writer; absent (or false) means the field is refused by name, and a row that needs
   * the write must stay open rather than send it.
   */
  captureDuringSettle?: true
  /** The terminal's OWN CELLS, on a text arm. Separate from `capture` because only the region
   * readback can decide a row from cells: every other consumer reads pixels, so a text run hands it
   * no adapter and the consumer takes its own named no-capture branch. */
  cells?: (request: CaptureRequest) => Promise<ObservationFrame>
  /** What the adapter reads: the screen's pixels, or the terminal's own text. Absent when
   * no adapter is installed, and absent in every run recorded before text frames existed, where the
   * only adapter that could have been installed was a pixel one. */
  captureKind?: "pixels" | "text-cells"
  /**
   * The run's capture kind, set for every row whether or not this row gets an adapter (34675, like
   * `captureSettleMs`). `captureKind` above says what THIS row's adapter reads and is absent without
   * one; this says what the run captures, so a pixel branch on a text run can tell that its missing
   * adapter is the run's kind, not a refused calibration.
   */
  runCaptureKind?: "pixels" | "text-cells"
  /** Present only when an owned OS input adapter is installed for this run. */
  input?: InputFixture
  /**
   * The mechanism this platform's owned input route uses, present even when no input adapter was
   * installed, so a row never names another platform's mechanism (#31741 item 4).
   */
  inputMechanism?: string
  /** Whether the machine has a font family installed; undefined when that could not be read. */
  installedFont?: (family: string) => Promise<boolean | undefined>
  /** Read unsolicited stdin. `inject` runs after the stdin listener is attached. */
  readInput?: (pattern: RegExp, timeoutMs?: number, inject?: () => Promise<void>) => Promise<string[] | null>
  /** Like readInput, but returns the raw bytes. The listener is armed before inject runs. */
  readInjected?: (pattern: RegExp, timeoutMs: number, inject: () => Promise<void>) => Promise<TerminalQueryOutcome>
  cols: number
  rows: number
}

export interface ProbeDefinition {
  libHostRecipes?: readonly HostRecipeExpectation[]
  id: string
  lib: ((ctx: LibProbeSource) => ProbeCallbackResult) | null
  term: ((ctx: TermProbeSource) => Promise<ProbeCallbackResult>) | null
  /** Harness wall for this probe's app callback, in milliseconds. Absent uses the runner's 30s default. */
  wallMs?: number
  /**
   * A multiplexer arm that returns `branch` asks the collector's outer command reader, and `grade`
   * decides from that reading (@cto 1818f9ec). No terminal or multiplexer name enters `grade`. `callback` is the
   * arm's own result, for a row whose record must agree with its own pixels (#33630 reverse video, @cto 7cacdfb5).
   * `callback` may only make a grade invalid (record and pixels disagree); it never chooses or upgrades a route, which
   * comes from the record alone (@cto c8d99c61). Pinned by the record-pixel disagreement cases, both ways, in
   * packages/terminfo.dev/src/outer-command-reverse-video.test.ts.
   */
  outerCommands?: {
    branch: string
    grade: (read: OuterCommandRead, callback?: ProbeCallbackResult) => ProbeCallbackResult
  }
  /** Only an explicitly reviewed report request may run without a disposable terminal. */
  termWrites?: "query"
  /**
   * This callback may MUTATE the terminal and read the state back, so it needs a verified
   * disposable-ownership receipt or a verified run-scoped process owner. Shared application
   * ownership alone never authorizes it; absent, forged or foreign authority leaves the terminal untouched.
   */
  termNeedsDisposable?: true
  /**
   * What this mutation may touch. A process-scoped owner basis admits it; a window-scoped basis and
   * an absence refuse by name (#34148). Populated from `term-footprints.ts`, so the 27 declarations
   * stay one reviewable table.
   */
  termFootprint?: import("./term-footprints.ts").TermFootprint
  /** App callback requires measured geometry from its owned output stream. */
  termNeedsGeometry?: true
  /**
   * This row reads frames under a non-primary screen mode, so the run's capture calibration also
   * witnesses the paint/origin under it live in-session (#34932, #37701). It asks for a calibration
   * capability only; it does not say the callback runs exclusively in that mode.
   */
  termScreenMode?: CaptureScreenMode
  /** This callback decides at least one row through the region readback, so a text-cells run hands
   * it the cells adapter. Every other probe is handed nothing on such a run. */
  cellReadback?: true
  /** Reviewed character-only claim; adapter routing alone never implies eligibility. */
  textClaim?: "characters"
  /** A null term arm is absent. A null declaration means the running arm retains no typed deciding
   * observable; undefined is temporarily undeclared (#28801), never equivalent to null. */
  termAssertionType?: AssertionType | null
  /** Same declaration contract as termAssertionType, for the library callback. */
  libAssertionType?:
    | AssertionType
    | null
    | {
        readonly when: (
          source: Pick<
            LibProbeSource,
            | "runtimeIdentity"
            | "getTitle"
            | "getIconLabel"
            | "getUnhandledSequences"
            | "getCellImageCount"
            | "getMouseShape"
            | "capabilities"
          >,
        ) => boolean
        readonly then: readonly [AssertionType, ...AssertionType[]]
        readonly otherwise: readonly [AssertionType, ...AssertionType[]]
      }
}

/** The only live run contract; v1/v2 are historical reader inputs. */
export type Run = CurrentRun
