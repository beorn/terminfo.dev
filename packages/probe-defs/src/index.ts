export {
  MAC_OSC555_STREAM_ROUNDS,
  MAC_OSC555_OWN_FLASH_MS,
  MAC_OSC555_TARGET_WINDOW_MS,
  MAC_OSC555_UNKNOWN_WINDOW_MS,
  MAC_OSC555_SETTLE_MS,
  MAC_OSC555_MAX_GAP_MS,
  MAC_OSC555_STILL_SETTLE_MS,
  gradeMacOsc555Stream,
  macOsc555StreamResult,
  type MacStreamFrameStatus,
  type MacStreamFrameSummary,
  type MacOsc555RoundTiming,
  type MacOsc555RetainedPicture,
  type MacOsc555StreamInput,
  type MacOsc555RoundEvaluation,
  type MacOsc555StreamVerdict,
} from "./mac-osc555-stream.ts"
export {
  MAC_SMOOTH_SCROLL_PAIRS,
  MAC_SMOOTH_SCROLL_LINES,
  MAC_SMOOTH_SCROLL_MAX_GAP_MS,
  MAC_SMOOTH_SCROLL_MIN_INTERMEDIATE,
  MAC_SMOOTH_SCROLL_MIN_MOVE_PX,
  MAC_SMOOTH_SCROLL_POS_TOL_PX,
  MAC_SMOOTH_SCROLL_SETTLE_MS,
  MAC_SMOOTH_SCROLL_TRIAL_WINDOW_MS,
  MAC_SMOOTH_SCROLL_MARKER_RGB,
  MAC_SMOOTH_SCROLL_PAIR_ORDERS,
  gradeMacSmoothScrollStream,
  macSmoothScrollStreamResult,
  type MacSmoothScrollDecrpmPs,
  type MacSmoothScrollFrameSummary,
  type MacSmoothScrollTrialTiming,
  type MacSmoothScrollStreamInput,
  type MacSmoothScrollTrialEvaluation,
  type MacSmoothScrollVerdict,
} from "./mac-smooth-scroll-stream.ts"
export {
  MAC_SYNC_OUTPUT_ROUNDS,
  MAC_SYNC_OUTPUT_MIN_HELD_FRAMES,
  MAC_SYNC_OUTPUT_LONG_HOLD_MS,
  MAC_SYNC_OUTPUT_CAP_HOLD_WAIT_MS,
  MAC_SYNC_OUTPUT_HALF_THRESHOLD_MS,
  MAC_SYNC_OUTPUT_RELEASE_MARGIN_MS,
  MAC_SYNC_OUTPUT_NO_MAX_MS,
  MAC_SYNC_OUTPUT_NO_HOLD_WAIT_MS,
  MAC_SYNC_OUTPUT_MAX_GAP_MS,
  MAC_SYNC_OUTPUT_CONTROL_WINDOW_MS,
  MAC_SYNC_OUTPUT_RELEASE_WINDOW_MS,
  MAC_SYNC_OUTPUT_CLEAR_SETTLE_MS,
  MAC_SYNC_OUTPUT_BLANK_SETTLE_MS,
  MAC_SYNC_OUTPUT_MARKER_RGB,
  MAC_SYNC_OUTPUT_ROUND_HELD_FIRST,
  SYNC_OUTPUT_FLASH_DURATION_MS,
  SYNC_OUTPUT_FLASH_MAX_TRIES,
  isSyncOutputFlashTryCaught,
  gradeMacSyncOutputStream,
  macSyncOutputStreamResult,
  type SyncOutputFlashTiming,
  type SyncOutputFlashTrySummary,
  type SyncOutputFlashInput,
  type MacSyncOutputRoundTiming,
  type MacSyncOutputStreamInput,
  type MacSyncOutputRoundEvaluation,
  type MacSyncOutputVerdict,
} from "./mac-sync-output-stream.ts"
export { evidenceRuntimeIdentity } from "./runtime-identity.ts"
export {
  XTERM_TRACE_RECORD_NOTE,
  XTERM_TRACE_OSC555_RECORD_NOTE,
  XTERM_TRACE_KNOWN_OSC2,
  XTERM_TRACE_UNKNOWN_7999,
  XTERM_TRACE_BARE_7999,
  XTERM_TRACE_BARE_KNOWN_4,
  XTERM_TRACE_OSC555_WITH_TEXT,
  XTERM_TRACE_CONTROL_PAYLOADS,
  XTERM_TRACE_ROW_COMMANDS,
  XTERM_TRACE_WHOLE_SET_MEMBERS,
  XTERM_TRACE_ALL_PAYLOADS,
  parseXtermTraceOsc,
  configureFlagsDifferOnlyByEnableTrace,
  validateXtermTraceControlBuild,
  checkXtermTraceControlVerdict,
  checkXtermTraceOsc555Verdict,
  exactCprOnly,
  type XtermTraceEndingVerdict,
  type XtermTraceCommandVerdict,
  type XtermTraceControlRecord,
  type XtermDeliveredBuild,
} from "./xterm-trace.ts"
export { SOURCE_CLOCK_MISSING, SOURCE_RANDOM_MISSING, sourceNow, sourceRandomUUID } from "./source-clock.ts"
export { sourceAnswerKey, parseSourceAnswerKey } from "./source-answers.ts"
export {
  ALACRITTY_0_17_VIEWPORT_ROUTE,
  GHOSTTY_1_4_VIEWPORT_ROUTE,
  HOSTED_PAGE_ROUTES,
  monitoredViewportKey,
  LINUX_ALACRITTY_0_17_VIEWPORT_ROUTE,
  LINUX_GHOSTTY_1_4_VIEWPORT_ROUTE,
  LINUX_KITTY_HOLD_ROUTE,
  LINUX_WEZTERM_HOLD_ROUTE,
  XTERM_411_VIEWPORT_ROUTE,
  WINDOWS_CONHOST_VIEWPORT_ROUTE,
  WARP_WHEEL_VIEWPORT_ROUTE,
  isEditorOsc720ObserverGap,
} from "./held-viewport-rows.ts"
export {
  CAPTURE_BINDING_FORMAT,
  CAPTURE_BINDING_SUFFIX,
  CAPTURE_BINDING_VERSION,
  CaptureBindingMalformed,
  captureBinding,
  parseCaptureBinding,
  type CaptureBinding,
} from "./capture-binding.ts"
export type { SourceAnswerSubject } from "./source-answers.ts"
export type {
  HostInputName,
  HostRecipeName,
  HostRecipeExpectation,
  CallbackHostRecipeCause,
  RetainedHostRecipeCause,
  ProbeDefinition,
  ProbeCallbackResult,
  PixelCellCrop,
  FrameBearingAssertionType,
  MeasuredObservation,
  MeasuredProbeCallbackResult,
  ExecutionOnlyProbeCallbackResult,
  ProbeSourceKind,
  NoSemanticObservable,
  LibMouseEvent,
  LibKeyEvent,
  LibProbeSource,
  LocaleReading,
  ModeState,
  TermProbeSource,
  TerminalScrollbackReading,
  TerminalScrollbackReset,
  TermFeaturesReading,
  ProgramResumeTokenReading,
  CmuxNotificationFieldMatch,
  CmuxNotificationMatch,
  CmuxNotificationReading,
  CmuxNotificationRetryReading,
  CmuxNotificationStepKey,
  CmuxNotificationStepReading,
  CmuxNotificationTextField,
  CmuxUnexpectedWindow,
  MuxOuterImageContext,
  MuxViewportHoldPhaseReading,
  MuxViewportHoldReading,
  OuterImageControlRun,
  OuterKittyAnimationControl,
  ParserTraceReading,
  TracedCommand,
  AppSemanticReading,
  RenderedWidthResult,
  TerminalQueryOutcome,
  ClipboardFixture,
  PasteRoute,
  InputFixture,
  Utf8Decoding,
  Utf8DecodingReading,
  CaptureCells,
  CapturePixelGeometry,
  CaptureRectangle,
  CaptureRenderingAxes,
  CaptureRequest,
  AlternateScreenMode,
  CaptureScreenMode,
  DeclaredViewportHold,
  ViewportScroll,
  ViewportStep,
  HeldViewportBracket,
  HeldViewportCandidate,
  HeldViewportFrame,
  HeldViewportReading,
  HeldViewportUnavailable,
  RedactedEraseAboveRequest,
  RedactedEraseAboveSummary,
  ReadHeldViewport,
  ReadHeldViewportOptions,
  ReadViewportReference,
  HeldViewportReferenceReading,
  CaptureLayoutGuard,
  CaptureLayoutGuardRequest,
  CaptureLocated,
  CalibrationSentinel,
} from "./types.ts"
export {
  OBSERVATION_OUTCOMES,
  OBSERVATION_REASONS,
  ASSERTION_TYPES,
  HOST_INPUT_NAMES,
  SILENCE_RULES,
  KNOWN_OBSERVERS,
  REPLY_FAILURE_MATCH_STATES,
  frameDigests,
  launchEvidenceApplies,
  type NonDefaultSetting,
  type NonDefaultSettingDeclaration,
  type RunNonDefaultSetting,
  type SilenceDeclaration,
  type SilenceRule,
  type KnownObserver,
  type ReplyFailureMatchState,
  type ReplyFailureAttempt,
  type ReplyFailureEvidence,
} from "./types.ts"
export type {
  ObservationOutcome,
  ObservationReason,
  AssertionType,
  Observation,
  ConsoleBufferOwner,
  ObservationFrame,
  DiagnosticObservationFrame,
  TextCellsObservationFrame,
  TextQualification,
  TextQualificationOwnership,
  TextQualificationShape,
  TextQualificationSpec,
  TextSnapshotDiagnostic,
  ProbeSubject,
  ProbeSuiteManifest,
  RunOrigin,
  AppLaunchReceipt,
  WindowsMesaRendererReceipt,
  WindowsMesaRendererDllReceipt,
  AppSourceArtifact,
  DerivedSourceTreeArtifact,
  ProbeAssertion,
  CallbackAssertion,
  DecidedOn,
  DecidingCalls,
  ProbeWitness,
  ColourSiblingSeparationWitness,
  ColourNoAttributeWitness,
  UngradedDiagnostic,
  NotTestedCoverage,
  HeadlessRuntimeIdentity,
  Run,
  HistoricalRun,
  CapturedRunDraft,
  OuterAppProof,
  MuxAttachmentProof,
  LinuxMuxAttachmentProof,
  DarwinMuxAttachmentProof,
  RunProvenance,
} from "./types.ts"
export { callLogKey, DECIDED_ON, decidingCallsProblem, storedAssertion, withDecidingCalls } from "./deciding-calls.ts"
export {
  SOURCE_NEGATIVE_REVIEW,
  SEMANTIC_PROMPT_SOURCE_REVIEW,
  REPLY_PATH_AUDIT_REVIEW,
  HARNESS_INCOMPLETE_TEST,
  HEADLESS_OBSERVABLE_REVIEW,
  UNTESTABLE_ONLY_REVIEW_BRANCHES,
  DECLARED_UNTESTABLE_TEST,
  withGuardedTerminalGeometry,
  restoreRefused,
  isRestoreRefused,
  FENCED_SILENCE,
  declaredUntestableResult,
  notTestedResult,
  parserStateResult,
  reportsDecidedOutcome,
  fencedSilenceResult,
  fencedSilenceStatus,
  isDeclaredUntestable,
  isFencedSilence,
  SOURCE_ONLY_NEGATIVE_REVIEW_BRANCHES,
  sgrProbe,
  cursorProbe,
  decrpmModeProbe,
  decrpmPs,
  decrpmReading,
  decrpmReplyPattern,
  decrpmResult,
  DECRQSS_SGR_QUERY,
  DECRQSS_SGR_REPLY,
  DECRQSS_DECSCUSR_QUERY,
  DECRQSS_DECSCUSR_REPLY,
  decrpmStatus,
  headlessDecrpmArm,
  queryDecrpm,
  sweepCellWidth,
  cellWidthTransition,
  type CellWidthSweep,
  type CellWidthTransitionReads,
  isBlank,
  readHyperlinkMetadata,
  readSentinelReply,
  probe,
  sentinelAnswer,
  sentinelGraceMs,
  utf8DecodingRefusal,
  localeOf,
  withReplyFailureEvidence,
  type SentinelRead,
} from "./helpers.ts"
export {
  beginCaptureLifecycle,
  endCaptureLifecycle,
  captureRegionReadbackDecision,
  colourOnlyAttempts,
  UNDERLINE_BAND_ROWS,
  underlineBandAttempts,
  underlineBandVerdict,
  colourOnlyMismatch,
  captureRegionCallbackResult,
  collectorRegionRead,
  queryPixelGeometry,
  DEFAULT_TIMEOUT_MS,
  originFromSentinel,
  sentinelCellsInFrame,
  sentinelBlockRefusal,
  cropPositionRefusal,
  frameBackground,
  frameCellBlank,
  gridMoveExemption,
  originFollowsFromBoxA,
  witnessProvesPitch,
  pairMeasuredNoRowHeight,
  CELL_EDGE_TOLERANCE_PX,
  SENTINEL_BOX_SLACK_PX,
  sentinelBoxDeficit,
  sentinelFillClause,
  type GridMove,
  type ComparedCrop,
  type CellRegion,
  type PixelGeometrySource,
  type PixelGeometry,
  type PixelGeometryQuerySource,
  type PixelGeometryRefusal,
  type RegionCapture,
  type RegionRead,
  type RegionReadback,
} from "./region-readback.ts"
export {
  assertCalibratedCaptureGeometry,
  CALIBRATION_SENTINEL_FORMS,
  CALIBRATION_SOLID_PAINT,
  type CalibrationSentinelForm,
  type CalibratedGeometrySource,
} from "./calibrated-capture-geometry.ts"

// The kind tables, so a real-backend test (packages/probes) can run every kind row's parser arm
// against a terminal that actually implements the sequences (@cto 28450 must-fix 1, 2026-10-12).
// The list is COMPLETE, and `region-readback-xterm.test.ts` fails when a table declared under src/
// is not exported here: a family this list drops is invisible to that test, which is how must-fix 1's
// protection skipped four charsets rows (@cto 28450 census check, 2026-10-12).
export { regionReadbackProbes, type RegionReadbackRow } from "./region-readback-kind.ts"
export {
  attachRetainedPixels,
  retainedPixelsRefusal,
  setRetainedPixelSource,
  RetainedPixelRefusal,
  type RetainedCropPixels,
  type RetainedPixelSource,
} from "./retained-pixels.ts"
export { sgrPixelsOf, type SgrPixels } from "./sgr-attribute-pixels.ts"
export { charsetReadbackRows } from "./charsets.ts"
export { editingReadbackRows } from "./editing.ts"
export { eraseReadbackRows } from "./erase.ts"
export { modesReadbackRows } from "./modes.ts"
export { textReadbackRows } from "./text.ts"
export { scrollbackReadbackRows, ScrollbackReadingUnavailable } from "./scrollback.ts"

import { sgrProbes } from "./sgr.ts"
import { cursorProbes } from "./cursor.ts"
import { textProbes } from "./text.ts"
import { eraseProbes } from "./erase.ts"
import { editingProbes } from "./editing.ts"
import { modesProbes } from "./modes.ts"
import { deviceProbes } from "./device.ts"
import { extensionsProbes, withD2LibraryObservation } from "./extensions.ts"
import { withLibraryAppRows } from "./library-app-rows.ts"
import { termFootprintFor } from "./term-footprints.ts"
export {
  basisScopeAdmits,
  basisScopeRefusal,
  termFootprintFor,
  TERM_FOOTPRINTS,
  TERM_FOOTPRINT_NOTES,
} from "./term-footprints.ts"
export type { OwnerBasisScope, TermFootprint } from "./term-footprints.ts"
import { inputProbes } from "./input.ts"
import { resetProbes } from "./reset.ts"
import { scrollbackProbes } from "./scrollback.ts"
import { charsetsProbes } from "./charsets.ts"
import { unicodeProbes } from "./unicode.ts"

const clipboardProbes = extensionsProbes.filter((probe) => probe.id.startsWith("extensions.osc52-"))

/** The ordered registration and declaring modules used by collection and execution identity. */
export const PROBE_FAMILIES = [
  // Clipboard probes run after all pixel checkpoints, including when an owned fixture is installed.
  { module: "extensions.ts", probes: extensionsProbes.filter((probe) => !probe.id.startsWith("extensions.osc52-")) },
  { module: "sgr.ts", probes: sgrProbes },
  { module: "cursor.ts", probes: cursorProbes },
  { module: "text.ts", probes: textProbes },
  { module: "erase.ts", probes: eraseProbes },
  { module: "editing.ts", probes: editingProbes },
  { module: "modes.ts", probes: modesProbes },
  { module: "device.ts", probes: deviceProbes },
  { module: "input.ts", probes: inputProbes },
  { module: "reset.ts", probes: resetProbes },
  { module: "scrollback.ts", probes: scrollbackProbes },
  { module: "charsets.ts", probes: charsetsProbes },
  { module: "unicode.ts", probes: unicodeProbes },
  { module: "extensions.ts", probes: clipboardProbes },
] as const

export const ALL_PROBES = PROBE_FAMILIES.flatMap(({ probes }) => probes)
  .map(withTermFootprint)
  .map(withD2LibraryObservation)
  .map(withLibraryAppRows)

/** Carry each probe's declared mutation footprint onto the definition (#34148).
 * The declaration itself lives in `term-footprints.ts` so the 27 cells stay one reviewable table;
 * an id absent from it keeps no `termFootprint`, and admission refuses it as undeclared. */
function withTermFootprint(probe: import("./types.ts").ProbeDefinition): import("./types.ts").ProbeDefinition {
  const termFootprint = termFootprintFor(probe.id)
  return termFootprint === undefined ? probe : { ...probe, termFootprint }
}

/** Resolve execution inputs without changing the full catalogue or suite membership. */
export function resolveProbeIds(
  ids: readonly string[],
):
  | { result: "resolved" | "empty"; probes: import("./types.ts").ProbeDefinition[] }
  | { result: "invalid"; unknownIds: string[]; duplicateIds: string[] } {
  const known = new Set(ALL_PROBES.map((probe) => probe.id))
  const seen = new Set<string>()
  const unknownIds = new Set<string>()
  const duplicateIds = new Set<string>()
  for (const id of ids) {
    if (!known.has(id)) unknownIds.add(id)
    if (seen.has(id)) duplicateIds.add(id)
    seen.add(id)
  }
  if (unknownIds.size || duplicateIds.size) {
    return { result: "invalid", unknownIds: [...unknownIds], duplicateIds: [...duplicateIds] }
  }
  return { result: ids.length ? "resolved" : "empty", probes: ALL_PROBES.filter((probe) => seen.has(probe.id)) }
}

export { collectorIds } from "./helpers.ts"
export { BLINK_CLASS_MAX_PERIOD_MS, BLINK_CLASS_MIN_PERIOD_MS } from "./blink-coverage.ts"
export {
  finalizeVisualResult,
  fontLigatureMuxCoverage,
  hasVerifiedWezTermHiddenControl,
  MUX_FONT_LIGATURE_NO_OBSERVABLE,
} from "./sgr.ts"
export {
  colourSiblingSeparation,
  type ColourSiblingDecision,
  type OuterColourControl,
  type OuterColourRecord,
} from "./sgr-colour-capture.ts"

export {
  sgrProbes,
  cursorProbes,
  textProbes,
  eraseProbes,
  editingProbes,
  modesProbes,
  deviceProbes,
  extensionsProbes,
  inputProbes,
  resetProbes,
  scrollbackProbes,
  charsetsProbes,
  unicodeProbes,
}

export {
  HERDR_OSC9_PROGRESS_SOURCE_NOTE,
  MUX_OUTER_DECRQ_UNREADABLE,
  MUX_OUTER_DECRQ_UNREADABLE_BRANCH,
  MUX_ALT_SCROLL_ROW,
  SCREEN_SINGLE_SCREEN_ALT_SCROLL_NOTE,
  MUX_BACKGROUND_ROW,
  MUX_CHECKSUM_MADE_UP,
  MUX_CHECKSUM_ROW,
  MUX_CLIPBOARD_READ_ROW,
  MUX_COLOR_STACK_ROWS,
  MUX_CURSOR_COLOR_ROW,
  MUX_FOCUS_ROW,
  MUX_OSC633E_ROW,
  MUX_OSC5522_ROW,
  SCREEN_KITTY_LOG_NOTE,
  SCREEN_KITTY_LOG_SOURCE,
  SCREEN_KITTY_LOG_133_SOURCE,
  SCREEN_KITTY_LOG_ROWS,
  screenKittyLogGrade,
  withScreenKittyLogRows,
  MUX_CONTROLLED_KITTY_LOG_ROWS,
  muxControlledKittyLogGrade,
  withMuxControlledKittyLogRows,
  type MuxControlledKittyLogRow,
  MUX_OSC720_ROW,
  MUX_SMOOTH_SCROLL_ROW,
  MUX_SCREEN_SYNC_OUTPUT_ROW,
  SCREEN_SYNC_OUTPUT_SOURCE,
  muxScreenSyncOutputGrade,
  MUX_SCREEN_COLOR_SCHEME_ROW,
  muxScreenColorSchemeGrade,
  MUX_OUTER_LOG_ROWS,
  MUX_OUTER_NO_RECORD,
  MUX_OUTER_ROWS,
  MUX_OUTER_REVERSE_VIDEO_ROW,
  MUX_OUTER_UNDERLINE_COLOUR_ROWS,
  MUX_OUTER_ROW_CONTROL_WRITE,
  MUX_PRINTED_CONTROL_WRITE,
  MUX_TITLE_CONTROL_WRITE,
  muxOsc9ProgressGrade,
  muxOuterRowGrade,
  muxReverseVideoGrade,
  muxTitleControlNonce,
  muxTitleControlWrite,
  withMuxOuterRows,
  withMuxOuterUnreadableRow,
  type MuxOuterRow,
  type MuxReverseVideoFindings,
} from "./mux-outer-rows.ts"
export { MUX_TITLE_ROWS, MUX_TITLE_STEPS, muxTitleStepName, type MuxTitleStep } from "./mux-title-rows.ts"

export { OSC22_CURRENT_QUERY, OSC22_SHAPE_REPLY } from "./extensions.ts"
export { settledTitle } from "./title-settle.ts"
export {
  gradeMuxViewportHold,
  MUX_VIEWPORT_HOLD_ROUTES,
  MUX_VIEWPORT_MIN_HISTORY_LINES,
  MUX_VIEWPORT_QUIET_MIN_MS,
  parseFirstVisibleLineNumber,
} from "./mux-viewport-hold.ts"
export {
  CMUX_DOC_OSC99_ONLY_NOTE,
  CMUX_TITLE_BODY_OSC99_ONLY_NOTE,
  CMUX_NOTIFICATION_COOLDOWN_MS,
  CMUX_NOTIFICATION_MIN_WAIT_MS,
  CMUX_NOTIFICATION_ORDER,
  CMUX_NOTIFICATION_PROBES,
  CMUX_NOTIFICATION_RETRY_STEPS,
  gradeCmuxNotification,
} from "./cmux-notifications.ts"
export {
  ALACRITTY_LOG_NOT_HANDLED,
  ALACRITTY_LOG_SWITCH,
  ALACRITTY_MACOS_DEBUG_LOG_PROBES,
  BACKGROUND_NOT_CALIBRATED,
  EDITOR_LOG_NOT_HANDLED,
  EDITOR_LOG_TRACED_PROBES,
  BARE_NUMBER_IGNORED,
  CONHOST_BARE_OSC_COMMANDS,
  ITERM2_DEBUG_LOG_PROBES,
  ITERM2_LOG_NOT_HANDLED,
  ONE_WINDOW_TITLE,
  TRACED_COMMANDS,
  WARP_DEBUG_LOG_PROBES,
  WARP_LOG_NOT_HANDLED,
  WARP_LOG_SWITCH,
  WARP_SEMANTIC_PROMPTS_NOT_HANDLED,
} from "./console-facts.ts"
export {
  REVIEWED_TERMINAL_APP_VERSIONS,
  TERMINAL_APP_COMMAND_END_FEATURES,
  TERMINAL_APP_NO_MARK_CARD,
  TERMINAL_APP_PROMPT_MARK_FEATURES,
  gradeTerminalAppCommandEnd,
  gradeTerminalAppPromptMark,
  type ReviewedTerminalAppVersion,
  type TerminalAppCommandEndReading,
} from "./terminal-app-prompt-marks.ts"
export {
  MAC_OSC9_PROGRESS_APPS,
  MAC_OSC9_PROGRESS_SURFACES,
  gradeMacOsc9Progress,
  type MacOsc9ProgressDriver,
} from "./mac-osc9-progress.ts"
export {
  EDITOR_OSC9_NOTIFICATION_APPS,
  EDITOR_OSC9_CONTROL_AUTOCLOSE_MS,
  EDITOR_OSC9_LONGEST_GAP_MS,
  EDITOR_OSC9_APPEAR_TIMEOUT_MS,
  EDITOR_OSC9_CLOSE_TIMEOUT_MS,
  EDITOR_OSC9_MIN_SILENT_WAIT_MS,
  editorOsc9NotificationResult,
  type EditorVisibleWindow,
  type EditorOsc9NotificationDriver,
  type EditorOsc9NotificationReading,
  type EditorOsc9SendSummary,
} from "./editor-osc9-notifications.ts"
export {
  MAC_OSC440_AUDIO_APPS,
  MAC_NO_SOUND_OUTPUT_REASON,
  MAC_AUDIO_POLL_INTERVAL_MS,
  MAC_AUDIO_POLL_DURATION_MS,
  gradeMacOsc440Audio,
  type MacAudioDevicesSnapshot,
  type MacAudioPollSample,
  type MacOsc440AudioDriver,
} from "./mac-osc440-audio.ts"
export {
  MAC_OSC5522_WRITE_APPS,
  gradeMacOsc5522Write,
  kittyOsc5522WriteFrames,
  parseOsc5522ReplyBeforeDa1,
  type MacOsc5522WriteDriver,
} from "./mac-osc5522-write.ts"
export {
  MAC_OSC22_POINTER_SETTLE_MS,
  gradeMacOsc22Pointer,
  type MacPointerShapeSnapshot,
  type MacOsc22PointerReading,
  type MacOsc22PointerDriver,
} from "./mac-osc22-pointer.ts"
export {
  OSC7577_2048_BYTE_64_ARGV_REPORT,
  OSC7577_CUT_SHORT_REPORT,
  OSC7577_MUX_SENTINEL_TOKEN,
  OSC7577_OVER_8KIB_REPORT,
  OSC7577_REPORTS,
  OSC7577_RESERVED_QUERY_REPORT,
} from "./program-resume.ts"
export { splitDecidableBasis } from "./decidable-basis.ts"
export type { DecidableBasis } from "./decidable-basis.ts"
export { ENVIRONMENT_GROUP_IDS, scoredFeatureIds, isEnvironmentGroup } from "./environment-groups.ts"
export type { EnvironmentGroupId } from "./environment-groups.ts"

export { TEXT_QUALIFICATION_SPEC, TEXT_QUALIFICATION_SHAPES, textQualificationFixtures } from "./text-qualification.ts"

export {
  PROBE_STATUSES,
  FEATURE_RESULT_STATUSES,
  HARNESS_OUTCOMES,
  isHarnessOutcome,
  HOST_GAPS,
  isHostGap,
} from "./types.ts"
export { OTHER_WINDOW_OPENED } from "./types.ts"
export type { HostGap } from "./types.ts"
export type {
  ProbeStatus,
  FeatureResultStatus,
  ProbeAttempt,
  CollectorSelection,
  CollectorSelectionSource,
  CollectorAttempt,
  ProbeResult,
  HarnessOutcome,
  ProbeTestResult,
  ProbeTestInput,
  RunDraft,
  CurrentRun,
} from "./types.ts"
export {
  graphemeModeQualifier,
  initializeRunDraft,
  finalizeProbeResult,
  POINTER_NOT_QUALIFIED,
  POSITION_UNANSWERED,
  RECOGNIZED_NOT_TESTED_PREFIX,
} from "./helpers.ts"

export {
  recordExecutedProbe,
  recordCollectionFailure,
  readCollectorSelection,
  describeCollectorSelection,
  readCollectorAttempt,
  recordCollectorSelection,
  recordCollectorAttempt,
  collectorAttemptDigest,
} from "./helpers.ts"

export {
  assessTextQualification,
  admitsTextObservation,
  textQualificationRecipeFor,
  textQualificationRecipeMatchesSubject,
  TEXT_QUALIFICATION_RECIPES,
  TEXT_QUALIFICATION_OWNERSHIP_CELL,
  type TextQualificationRecipe,
  type TextQualificationAssessment,
} from "./text-qualification.ts"
export { HOST_PATH, isRetainedPath, relativizeHostPath, relativizeHostPathsInPlace } from "./host-paths.ts"
export {
  CMUX_OSC9_SIDEBAR_MIN_ORIGIN_X,
  CMUX_OSC9_SETTLE_MS,
  CMUX_OSC9_BASELINE_READINGS,
  CMUX_OSC9_POLL_ATTEMPTS,
  CMUX_OSC9_EFFECT_LOOKS,
  gradeCmuxOsc9Progress,
  cmuxOsc9ProgressResult,
  type CmuxSidebarProgressState,
  type CmuxProgressSnapshot,
  type CmuxOwnershipGuardState,
  type CmuxProgressControlReading,
  type CmuxOsc9ProgressReading,
  type CmuxOsc9ProgressDriver,
} from "./cmux-osc9-progress.ts"
export {
  GHOSTTY_PARSER_RECORD_NOTE,
  GHOSTTY_PARSER_UNKNOWN_MAX_BYTES,
  GHOSTTY_PARSER_KNOWN_OSC2,
  GHOSTTY_PARSER_KNOWN_OSC8,
  GHOSTTY_PARSER_UNKNOWN_7999,
  GHOSTTY_PARSER_ROW_COMMANDS,
  validateGhosttyParserControlBuild,
  checkGhosttyParserControlVerdict,
  type GhosttyOscEndingResult,
  type GhosttyOscCommandResult,
  type GhosttyOscParserControlRecord,
  type GhosttyDeliveredBuild,
} from "./ghostty-osc-parser.ts"
export {
  WINDOWS_OSC8_WORD,
  WINDOWS_OSC8_SETTLE_MS,
  WINDOWS_OSC8_CLICK_WAIT_MS,
  WINDOWS_OSC8_DIRECT_OPEN_TIMEOUT_MS,
  windowsOpenedBetween,
  windowsOsc8LinkResult,
  type WindowsOsc8VisibleWindow,
  type WindowsOsc8CatcherHit,
  type WindowsOsc8LinkDriver,
} from "./windows-osc8-link.ts"
