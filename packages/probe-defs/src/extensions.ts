import { sourceNow, sourceRandomUUID } from "./source-clock.ts"
import { DECIDED_ON, decidedOn } from "./deciding-calls.ts"
import {
  OSC5522_READ_REPLY_PATTERN,
  OSC5522_WRITE_REPLY_PATTERN,
  decodeOsc5522ReadReply,
  decodeOsc5522WriteReply,
  osc5522ReadRequest,
  osc5522WriteFrames,
  type Osc5522ReadReply,
  type Osc5522WriteReply,
} from "./osc5522.ts"
import { OSC720_SCROLL_UP, heldOsc720, heldViewportReader } from "./held-viewport-rows.ts"
import { warpPromptMarkAppResult, type WarpMarkKind } from "./warp-prompt-marks.ts"
import {
  TERMINAL_APP_COMMAND_END_FEATURES,
  TERMINAL_APP_PROMPT_MARK_FEATURES,
  terminalAppCommandEndObservation,
  terminalAppPromptMarkResult,
} from "./terminal-app-prompt-marks.ts"
import { macOsc9ProgressResult } from "./mac-osc9-progress.ts"
import { macOsc555StreamResult } from "./mac-osc555-stream.ts"
import { cmuxOsc9ProgressResult } from "./cmux-osc9-progress.ts"
import { macOsc440AudioResult } from "./mac-osc440-audio.ts"
import { editorOsc9NotificationResult } from "./editor-osc9-notifications.ts"
import { windowsOpenedBetween, windowsOsc8LinkResult } from "./windows-osc8-link.ts"
import { macOsc5522WriteResult } from "./mac-osc5522-write.ts"
import { macOsc22PointerResult } from "./mac-osc22-pointer.ts"
import { createHash } from "node:crypto"
import { frameDigests, OTHER_WINDOW_OPENED } from "./types.ts"
import { withAppSemanticObservation } from "./app-semantic-state.ts"
import { gradeCmuxNotification } from "./cmux-notifications.ts"
import { withConsoleFacts } from "./console-facts.ts"
import { settledTitle, TITLE_SETTLE_REREADS } from "./title-settle.ts"
import { programResumeProbes } from "./program-resume.ts"
import { programStatusProbes } from "./program-status.ts"
import {
  MUX_BACKGROUND_ROW,
  MUX_CLIPBOARD_READ_ROW,
  MUX_CURSOR_COLOR_ROW,
  MUX_OSC633E_ROW,
  MUX_OSC5522_ROW,
  MUX_OSC720_ROW,
  MUX_OUTER_LOG_ROWS,
  MUX_OUTER_NO_READER,
  MUX_OUTER_ROWS,
  muxBackgroundGrade,
  muxClipboardReadGrade,
  muxCursorColorGrade,
  muxOsc633eGrade,
  muxOsc5522Grade,
  muxOsc720Grade,
  muxOsc9ProgressGrade,
  muxOuterProof,
  waitingForOuterLog,
  withMuxOuterRows,
  withScreenKittyLogRows,
  withMuxControlledKittyLogRows,
  writeMuxOuterControls,
  writeMuxOuterRow,
} from "./mux-outer-rows.ts"
import { withMuxTitleRows } from "./mux-title-rows.ts"
import {
  inputMechanism,
  KITTY_KEY_CHECKS,
  KITTY_STORED_NO_KEY,
  keyUnderKittyFlags,
  libraryKeyUnderFlags,
} from "./input.ts"
import type {
  CaptureRequest,
  ProbeDefinition,
  ProbeCallbackResult,
  LibProbeSource,
  TermProbeSource,
  TerminalQueryOutcome,
  TerminalScrollbackReading,
  CallbackHostRecipeCause,
  CaptureLayoutGuardRequest,
  HostInputName,
  HostRecipeName,
  ObservationFrame,
  UnhandledSequence,
  OuterCommandRead,
} from "./types.ts"
import {
  REPLY_AFTER_SENTINEL_NOTE,
  HEADLESS_OBSERVABLE_REVIEW,
  SEMANTIC_PROMPT_SOURCE_REVIEW,
  decrpmPs,
  type DecrpmPs,
  decrpmReplyPattern,
  decrpmReading,
  decrpmResult,
  notTestedResult,
  noSetupResult,
  NO_SAME_PATH_CONTROL,
  colorReadbackReviewResult,
  parserStateResult,
  noHostHistoryResult,
  probe,
  readHyperlinkMetadata,
  readSentinelReply,
  sentinelAnswer,
  onlySentinelAnswered,
  replyFrame,
  replyFailure,
  methodUnavailable,
  readOwnedTitleOrUnavailable,
  cancelReplyFailure,
  callbackReading,
  withCleanupDetail,
  reviewResult,
  declaredUntestableResult,
  noEffectRoute,
  isDeclaredUntestable,
  completeFramePair,
  productViewportAbsenceResult,
  auditedAdapterSources,
  auditedLibvtermR1Sources,
  auditedKittyIdentity,
  sameFrame,
  sameRgb as sameRgbCells,
  fencedSilenceResult,
  isFencedSilence,
  sentinelNegativeResult,
  sentinelSilenceResult,
  measuredSilence,
  sgrCaptureTooSmall,
  tooSmall,
  unmeasuredCellResult,
  stackStateResult,
  titleResetUnseen,
  decideStackOperation,
  reportsDecidedOutcome,
  unhandledSequenceVerdict,
  UNHANDLED_OSC_CONTROL_TITLE,
  UNHANDLED_REPORT_THROWS,
  reportBeforeTarget,
  type StackReading,
  heldViewportReadTodo,
  NO_INPUT_ROUTE,
  keyMissesWindow,
} from "./helpers.ts"
import { XTERM_NO_CLIPBOARD } from "./library-app-rows.ts"
import { measureAlternateReflow } from "./modes.ts"
import { sgrTermReadback } from "./sgr.ts"
import { unavailableScrollbackReading } from "./scrollback.ts"
import { COLOUR_UMBRELLAS } from "./sgr-colour-capture.ts"
import {
  awaitPaintWitness,
  beginCaptureLifecycle,
  captureRegionGeometry,
  captureRegionCallbackResult,
  captureStabilityPair,
  captureSameRunPhases,
  cropPositionRefusal,
  collectorRegionRead,
  endCaptureLifecycle,
  THIRD_DISTINCT_FRAME,
  type SameRunCapture,
  type SameRunPhase,
} from "./region-readback.ts"
import {
  KITTY_BOUNDS,
  KITTY_CLEAR,
  KITTY_FIRST_FRAME_ONLY,
  KITTY_FIRST_FRAME_ONLY_BRANCH,
  kittyAnimationSourceRefusal,
  KITTY_FRAME_TWO_ONLY,
  KITTY_FRAME_TWO_ONLY_BRANCH,
  KITTY_ROW_IMAGES,
  type KittyImageRow,
  type KittyRgb,
  KITTY_GAP_MS,
  KITTY_GUARD_REGION,
  KITTY_GUARD_TEXT,
  KITTY_LOOP_FOREVER,
  KITTY_PLACEHOLDER_BOUNDS,
  KITTY_PLAYBACK_SAMPLES,
  KITTY_REGION,
  KITTY_WAIT_FACTOR,
  decideKittyAnimation,
  decideKittyDisplayPixels,
  decideKittyPlaceholders,
  kittyBlockOrigin,
  kittyBlockPixels,
  kittyClientIdTransfer,
  kittyDeleteImage,
  kittyDeletePlacements,
  kittyFrameTransfer,
  kittyImageNumber,
  kittyPark,
  kittyPlace,
  kittyPlaceholderNumber,
  kittyPlaceholderText,
  kittyRootGap,
  kittySelectFrame,
  sampleKittyPlayback,
  kittyStartPlayback,
  kittyStopPlayback,
  kittyVirtualPlacement,
  kittyWait,
} from "./kitty-capture.ts"
import {
  decideImageWithTwoColorNearest,
  readbackPlaneDigest,
  ITERM2_IMAGES_BOUNDS,
  ITERM2_IMAGES_LAYOUT,
  ITERM2_IMAGES_REGION,
  ITERM2_IMAGES_TOP,
  SIXEL_BOUNDS,
  SIXEL_REGION,
  sixelReadback,
} from "./sixel-capture.ts"
import { evaluateTwoColorImages, solidFrameColor, type TwoColorImageRecord } from "./nearest-solid-color.ts"
import { evidenceRuntimeIdentity } from "./runtime-identity.ts"
import { raiseRefusedCapture } from "./refused-capture.ts"

// #41684: vt100.js, vt220.js and vterm.js import ../../../shared/*.ts, outside the package tree a declaration's
// treeOid names. Each audited beorn/vterm package tree is valid only with a shared/ tree it was read with: every
// shared/ tree vterm's history carries beside it. 936076a1 holds shared/paste.ts, 21e7fd29 an earlier paste.ts,
// and 1d91d20d adds shared/tab-stops.ts (0.16.0; 0.17.0 keeps it).
const AUDITED_SHARED_TREES: Readonly<Record<string, readonly string[]>> = {
  "9101c7b098d0901231720524b979b99d591a4edc": ["946dd90f916da9221c00ba3428d9e34dacb16725"], // vterm/vterm 0.17.1
  "9c50019802c9662a0178b6f32c74f56abd7b8dc7": ["946dd90f916da9221c00ba3428d9e34dacb16725"], // vterm/vt100 0.17.1
  "7195720d6b2adca146a8f8b735c56031f2de1ff1": ["946dd90f916da9221c00ba3428d9e34dacb16725"], // vterm/vt220 0.17.1
  "077db6829a322150b5ec197eec028b7ec6f01791": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
  "0db06083bfe1f65e53f556469c45983789e0d272": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  "12283b14668a92872f97bd8eecffe5307fc1cab8": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  "210825efc543075a62ebab58bae338a76ea2d0af": ["1d91d20d0b15fb9dfba76206e4852dbb0fa51351"], // vterm/vt220
  "232e7bd71913340475d283b313f67a4e624057be": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  "2a2536134a2a45982cfd27f892fe71e5078a8730": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  "2be318e95259ec0a116eb8869a4264a5f8fe8787": ["1d91d20d0b15fb9dfba76206e4852dbb0fa51351"], // vterm/vterm
  "2f873a308a3751f7c021580ec3b97b6340113416": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  "3626701d45583fd422546e8eedbe6147d61a999c": ["1d91d20d0b15fb9dfba76206e4852dbb0fa51351"], // vterm/vterm
  "3cca402276f5d6b3e4ee9030f7b5e6d5be75667e": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
  "3d58d29a8265aafd928e0736dde6723e2bac2007": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
  "4c490d55a36aea132819d38c09a305a765720ffb": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  "4c946bbce73a95093ed16bab183b17032c622e21": [
    "936076a1588a519e4d9e2cd625b80b2d6a92cfe9",
    "21e7fd293eef57cded8b01665ed2d94fc4604def",
  ], // vterm/vt220
  "506d9de4a8dc144d72c99cbef2333abd64fd1b54": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  "5162719d063ab59d2905d588df3e127d38b110d1": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  "5486c34f7fc6bbd10284ea68a504eec2c38a061f": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  "60088603eff12a69d1c810fa2ee699a821e29d0f": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  "656da900d83e7c41af13b7ca679f8e1e31481537": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
  "6b22dcb3365f8ee2045c5cdb5fc0b4f41990ee1d": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  "723ec7e65bf02c3dad97cf03c57aed097676d9a1": ["1d91d20d0b15fb9dfba76206e4852dbb0fa51351"], // vterm/vt220
  "72b03cdc69980e98fe83eb9ecd51a5b01bbc4ccb": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  "89dac5839077e57249405ab6673b996918c03f04": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
  "8e082c695f238ec87dd22a496b836e5b1ef56458": [
    "936076a1588a519e4d9e2cd625b80b2d6a92cfe9",
    "21e7fd293eef57cded8b01665ed2d94fc4604def",
  ], // vterm/vt100
  "8eae12c15ce34e7e3b6c86a005990f1bb0f53af5": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
  "96b1a890bf64164af924b48e7d84d3d5f6e91617": ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  b65220f6ad55a2ff5c1cb94b73bf2c701980c097: ["1d91d20d0b15fb9dfba76206e4852dbb0fa51351"], // vterm/vt100
  c091ab1d825649c02314320a47f9a796e57e1eed: ["1d91d20d0b15fb9dfba76206e4852dbb0fa51351"], // vterm/vt100
  c7c4dd7c37882a37ae336490eb42ef784c0b7045: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  ce4a64f5517083815ce02892d3f6458ef1128906: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  d0d81c90794d45e51d4f5c9e70d5556b02ed5067: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
  d0e3d3fe4e893b70bd3f7d95725b4e10c1f6d99d: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  dee664e0e0554a5465a0c78cf760f437a360b0f2: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  e94b7948e9ad7871d57addfb23f0e9cc57dc6928: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt100
  f11c935e06882887a41a9cc8e7bbb0fc6aa7b209: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vt220
  fbee854e249c4046bd8800ff3c8ead25381a8977: ["936076a1588a519e4d9e2cd625b80b2d6a92cfe9"], // vterm/vterm
}

function auditedSharedTree(integrity: { treeOid: string; sharedTreeOid?: string | null }): boolean {
  const shared = integrity.sharedTreeOid
  return typeof shared === "string" && (AUDITED_SHARED_TREES[integrity.treeOid]?.includes(shared) ?? false)
}

// The OSC 7/9 public-interface census qualifies these exact sources, not every
// version carrying the same backend name. Real readers take precedence at each caller.
export function hasAuditedOscInterfaceAbsence(
  ctx: LibProbeSource,
  cohort:
    | "osc-absence"
    | "vt100-rust-d2"
    | "vterm-d2"
    | "osc-tap"
    | "ghostty-native-d2"
    | "host-effect-h4"
    | "wezterm-d2"
    | "ghostty-web-d2"
    | "libvterm-r1" = "osc-absence",
): boolean {
  const identity = ctx.runtimeIdentity
  if (cohort === "libvterm-r1") {
    return ctx.backendName === "libvterm" && identity?.engineVersion === "0.3.3"
  }
  if (cohort === "osc-tap") {
    // Operator Nov 5 / CTO 4ab79b2f: these are engine identities. Adapter-only
    // releases do not change the library's generic pass-through behavior.
    if (ctx.backendName === "vterm") return hasAuditedOscInterfaceAbsence(ctx, "vterm-d2")
    if (ctx.backendName === "xterm") {
      return (
        identity?.kind === "js" &&
        identity.runtimeFormat === "js" &&
        identity.engineVersion === "6.0.0" &&
        identity.integrity.kind === "registry" &&
        identity.integrity.lockIntegrity ===
          "sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw=="
      )
    }
    return false
  }
  if (cohort === "ghostty-web-d2") {
    // CTO 8be19f1f: the web build is a different engine from Ghostty native, so it carries its own
    // gate. WASM binary and vendored tree together, because either alone admits another build.
    // Values measured 2026-11-06 from the natural run under root 656126a2117 and from the
    // collector read. The previous pair appears in no live run, so the gate could not fire (#32443).
    return (
      ctx.backendName === "ghostty" &&
      identity?.kind === "js" &&
      identity.runtimeFormat === "wasm" &&
      identity.engineVersion === "0.4.0" &&
      identity.loadedBinary.sha256 === "aaf8ce18ad92e98b1233d85b5f71043aceccf3abbc75dea07e1c704cd3ae690a" &&
      identity.integrity.kind === "source" &&
      identity.integrity.repository === "git@github.com:beorn/termless.git" &&
      identity.integrity.treeOid === "5b2708cb4ee7b99b0a80c8970ec13c7ac673cbe4" &&
      // #41684: beorn/termless has never had a shared/ tree.
      identity.integrity.sharedTreeOid === null &&
      identity.integrity.cleanTree
    )
  }
  if (cohort === "ghostty-native-d2") {
    return (
      ctx.backendName === "ghostty-native" &&
      identity?.kind === "native" &&
      ((identity.engineVersion === "1.3.1" &&
        identity.provenance.sourceCommit === "332b2aefc6e72d363aa93ab6ecfc86eeeeb5ed28" &&
        identity.provenance.lockSha256 === "3ec775507556db01d08055836b26183f629a9cbb0b5802a1566661e95988d74a") ||
        (identity.engineVersion === "1.4.0" &&
          identity.provenance.sourceCommit === "83fb95624b0439ee660c2679b43b38c8b63769cd" &&
          identity.provenance.lockSha256 === "a3e96c782b93644d8588495f9882e73f58711d650e7eedc0738a682651c199c6") ||
        (identity.engineVersion === "1.1.0" &&
          identity.provenance.sourceCommit === "58deb5fb92503433c9da25047f9e7932b0ef1a2c" &&
          identity.provenance.lockSha256 === "76d929387472fd90df87c87b452c5fba49b09e8248acb0c4afb4c75e5849d204" &&
          ((identity.loadedBinary.sha256 === "e8cd0370aafd9141a5feccae4f592461f3292899c473eed8b6a87ea3084ecffc" &&
            auditedAdapterSources(identity, "ghosttyNativeVt110")) ||
            // Termless 0.15.1 wires libghostty's unknown-sequence report, which names OSC numbers only.
            // The rebuild of Termless 0.15.4 (000ac885) frees the text of a read and reads the same text.
            // The one of Termless 332e1b9e adds the start as shipped; it has no reader for an icon name or DECSACE either.
            ((identity.loadedBinary.sha256 === "8260843aaf3be400b0c5d9ed6b6b5ec96322b2dcd4b123db38a01d4ba965c017" ||
              identity.loadedBinary.sha256 === "a73336ab6b1180ba6052f2a50c8c9455f729e0d7c3af37a9b1b1251f667162d9" ||
              identity.loadedBinary.sha256 === "3950a57f66c12a82283111b9ed780c5b61d62e49ce7c1e44b0018e30ed85466e" ||
              // The key action reaches the encoder. The parser and OSC callback are unchanged.
              identity.loadedBinary.sha256 === "84733298acf68f765352d55cc7a47cefbd2605bac520b21943c936ae45cea82f" ||
              // Termless d4705535 reads the library's log and counts what it hands over. The library itself is unchanged.
              identity.loadedBinary.sha256 === "bed0bcbc0a4a1df53a97f3ebcd458b2180f344808762968f60b2acfa6da98c63") &&
              auditedAdapterSources(identity, "ghosttyNativeVt110R0151")))))
    )
  }
  if (cohort === "host-effect-h4") {
    if (identity?.kind !== "native") return false
    if (ctx.backendName === "ghostty-native") {
      return (
        (identity.engineVersion === "1.3.1" &&
          identity.provenance.sourceCommit === "332b2aefc6e72d363aa93ab6ecfc86eeeeb5ed28" &&
          identity.provenance.lockSha256 === "3ec775507556db01d08055836b26183f629a9cbb0b5802a1566661e95988d74a" &&
          ((identity.loadedBinary.sha256 === "263e32f284d2399fda5e99df5bea125ed6248979516d309b15f3fd7dbbe836dd" &&
            auditedAdapterSources(identity, "ghosttyNativeH4")) ||
            (identity.loadedBinary.sha256 === "bb0c0c6a34997fc4850756e095d1ae978fb9fa046d87eb91847d9e0e6bdfb207" &&
              (auditedAdapterSources(identity, "ghosttyNativeR3") ||
                auditedAdapterSources(identity, "ghosttyNativeR372ef06ec"))))) ||
        (identity.engineVersion === "1.4.0" &&
          identity.provenance.sourceCommit === "83fb95624b0439ee660c2679b43b38c8b63769cd" &&
          identity.provenance.lockSha256 === "a3e96c782b93644d8588495f9882e73f58711d650e7eedc0738a682651c199c6" &&
          identity.loadedBinary.sha256 === "160031b6610f4ed7f2f462a3257e74301f6dd5d7f7d45f554387dbe01f8a4004" &&
          auditedAdapterSources(identity, "ghosttyNative140"))
      )
    }
    return ctx.backendName === "kitty" && auditedKittyIdentity(identity)
  }
  if (cohort === "wezterm-d2") {
    return (
      ctx.backendName === "wezterm" &&
      identity?.kind === "native" &&
      identity.engineVersion === "0.1.0-fork.5" &&
      ((identity.provenance.lockSha256 === "69f92e2bb6cf16b891ba30b213958c34e17c84ee57fa96b42e02e7e477218d58" &&
        ((identity.loadedBinary.sha256 === "4753e20984ab7e15ea7ef8d4ddf9bd11237f79146087939e9c37771aaadbf186" &&
          identity.provenance.sourceCommit === "f8f48853438f5fb6c43abbbb081162506d14f167" &&
          (auditedAdapterSources(identity, "wezterm") || auditedAdapterSources(identity, "wezterm0110"))) ||
          (identity.loadedBinary.sha256 === "74adefb8d3579e58480130efa7672b6c3d2d9006aa2f897bde52791ccf7c1eeb" &&
            identity.provenance.sourceCommit === "e4d7316cd1f187be48f3c44087e60dad0f785159" &&
            auditedAdapterSources(identity, "weztermSemanticCells")))) ||
        (identity.provenance.lockSha256 === "c692daca661c77d06ab3c864317b15b6ea56226019a97e4e523ee4309e9ea886" &&
          identity.loadedBinary.sha256 === "cce8a7d931bf7694891067b4b64062d64df853e7c23e5054521cf5c98a7f67b6" &&
          identity.provenance.sourceCommit === "1ee22567769a6aa27765e76eafb675e1d7197cef" &&
          auditedAdapterSources(identity, "weztermClipboardImages")) ||
        (identity.provenance.lockSha256 === "c692daca661c77d06ab3c864317b15b6ea56226019a97e4e523ee4309e9ea886" &&
          identity.loadedBinary.sha256 === "ff7d2eb1021ac1a5629a151ea4b2b6f510312af36245377dc92ffb56508ca746" &&
          identity.provenance.sourceCommit === "17d0ee52ebdfdfc4589d453cd6bed8a8af96fa2e" &&
          auditedAdapterSources(identity, "weztermPixelMouse")) ||
        // CTO c4c00007: a same-source rebuild of the 17d0ee52 build. packages/wezterm/native is tree f49f22f6 at
        // both 17d0ee52 and 3ace861, and the lock is unchanged (c692daca), so the audited code is identical.
        (identity.provenance.lockSha256 === "c692daca661c77d06ab3c864317b15b6ea56226019a97e4e523ee4309e9ea886" &&
          identity.loadedBinary.sha256 === "067bbc8ffe35b6ec9a6e7be047ae8aa68ffba8940e1d01b0821b882ab24d9130" &&
          identity.provenance.sourceCommit === "3ace861dbc73a6db51e3a8fe88ba47a0c268d62b" &&
          auditedAdapterSources(identity, "weztermPixelMouse")) ||
        auditedWezTerm0150Addon(identity))
    )
  }
  if (cohort === "vt100-rust-d2") {
    // CTO 90d6183a: engine and audited adapter identity survive build-only dependency bumps.
    return (
      ctx.backendName === "vt100-rust" &&
      identity?.kind === "native" &&
      ((identity.engineVersion === "0.16.2" &&
        (auditedAdapterSources(identity, "vt100RustDdabecd4") ||
          auditedAdapterSources(identity, "vt100RustNullableCursor"))) ||
        // The bytes of the binary name the build; the same ones carry a new receipt at Termless 332e1b9e (#48916).
        (identity.engineVersion === "0.18.1" &&
          identity.provenance.lockSha256 === "456265508405c99fa14696707aca4e48b7dc2162c86300058a969b967c61713d" &&
          identity.loadedBinary.sha256 === "b17c063866c4bb91ad7be9e97843dcfa2e8db5d822b7cf1b1508a5c9e89fca8f" &&
          auditedAdapterSources(identity, "vt100Rust0181")))
    )
  }
  if (cohort === "vterm-d2") {
    return (
      ctx.backendName === "vterm" &&
      identity?.kind === "js" &&
      identity.runtimeFormat === "js" &&
      identity.integrity.kind === "source" &&
      identity.integrity.cleanTree &&
      auditedSharedTree(identity.integrity) &&
      identity.integrity.repository === "git@github.com:beorn/vterm.git" &&
      ((identity.engineVersion === "0.14.0" &&
        identity.integrity.treeOid === "89dac5839077e57249405ab6673b996918c03f04") ||
        // #38970: 0.15.0 changes only OSC 52 over 0.14.0 (a set calls onClipboardWrite and is no longer echoed,
        // #38825). OSC 52 never reaches this cohort (appJobHandoff returns before it for every engine but xterm),
        // so each audited absence holds.
        (identity.engineVersion === "0.15.0" &&
          identity.integrity.treeOid === "077db6829a322150b5ec197eec028b7ec6f01791") ||
        // #41591: 0.16.0 changes only tab stops over 0.15.0. vterm.js's own tab-stop code moved, unchanged, to the
        // repository's shared/tab-stops.ts; HTS/TBC were already honoured. No OSC path changed, so each audited
        // absence holds. Its shared/ tree is checked above (#41684).
        (identity.engineVersion === "0.16.0" &&
          identity.integrity.treeOid === "3626701d45583fd422546e8eedbe6147d61a999c") ||
        // #41643: vterm.js 0.17.0 changes only its version over 0.16.0 (the release is vt100.js and vt220.js's),
        // and shared/ is the same tree, so each audited absence holds.
        (identity.engineVersion === "0.17.0" &&
          identity.integrity.treeOid === "2be318e95259ec0a116eb8869a4264a5f8fe8787") ||
        // #48690: 0.17.1 caps the numbers of a control sequence and ignores one with other characters in it. No OSC
        // path and no public function changed, so each audited absence holds.
        (identity.engineVersion === "0.17.1" &&
          identity.integrity.treeOid === "9101c7b098d0901231720524b979b99d591a4edc") ||
        (identity.engineVersion === "0.13.1" &&
          (identity.integrity.treeOid === "3d58d29a8265aafd928e0736dde6723e2bac2007" ||
            identity.integrity.treeOid === "656da900d83e7c41af13b7ca679f8e1e31481537")) ||
        (identity.engineVersion === "0.13.2" &&
          (identity.integrity.treeOid === "8eae12c15ce34e7e3b6c86a005990f1bb0f53af5" ||
            identity.integrity.treeOid === "3cca402276f5d6b3e4ee9030f7b5e6d5be75667e" ||
            identity.integrity.treeOid === "fbee854e249c4046bd8800ff3c8ead25381a8977" ||
            identity.integrity.treeOid === "d0d81c90794d45e51d4f5c9e70d5556b02ed5067")))
    )
  }
  if (identity?.kind === "native") {
    return (
      identity.engineVersion === "0.26.0" &&
      (auditedAdapterSources(identity, "alacritty23b6874c") ||
        auditedAdapterSources(identity, "alacritty0110") ||
        auditedAdapterSources(identity, "alacrittyClipboardReads") ||
        auditedAdapterSources(identity, "alacrittyKittyKeyboard") ||
        (auditedAdapterSources(identity, "alacritty0150") &&
          // The 0.15.1 adapter's addon; the rows were measured on these bytes.
          (identity.loadedBinary.sha256 === "3a6dbf2b24a552af65596a351104a2b0b5ab39d71bc8eb0586817cf38dbef995" ||
            // Termless 3dcc6dce, with asShipped (#48916).
            identity.loadedBinary.sha256 === "476f881e715618c4680261d57eedd0778685d3563a6cbb2af97201bd6a076cd5" ||
            // Termless 7c45fcd1 names refused control sequences too, and lists the events the library sends.
            identity.loadedBinary.sha256 === "df7757bdec8aaabdb83de607624cb56dfc6108e2238a3bf258c9c791f7151ca1")))
    )
  }
  if (
    !identity ||
    identity.kind !== "js" ||
    identity.runtimeFormat !== "js" ||
    identity.integrity.kind !== "source" ||
    !identity.integrity.cleanTree ||
    identity.integrity.repository !== "git@github.com:beorn/vterm.git"
  ) {
    return false
  }
  const tree = identity.integrity.treeOid
  if (!auditedSharedTree(identity.integrity)) return false
  return (
    (identity.engineVersion === "0.10.1" &&
      (tree === "8e082c695f238ec87dd22a496b836e5b1ef56458" ||
        tree === "c7c4dd7c37882a37ae336490eb42ef784c0b7045" ||
        tree === "4c946bbce73a95093ed16bab183b17032c622e21")) ||
    (identity.engineVersion === "0.11.0" &&
      (tree === "72b03cdc69980e98fe83eb9ecd51a5b01bbc4ccb" || tree === "6b22dcb3365f8ee2045c5cdb5fc0b4f41990ee1d")) ||
    (identity.engineVersion === "0.12.0" &&
      (tree === "5486c34f7fc6bbd10284ea68a504eec2c38a061f" || tree === "dee664e0e0554a5465a0c78cf760f437a360b0f2")) ||
    (identity.engineVersion === "0.13.0" &&
      (tree === "2a2536134a2a45982cfd27f892fe71e5078a8730" || tree === "96b1a890bf64164af924b48e7d84d3d5f6e91617")) ||
    (identity.engineVersion === "0.13.1" &&
      (tree === "d0e3d3fe4e893b70bd3f7d95725b4e10c1f6d99d" || tree === "5162719d063ab59d2905d588df3e127d38b110d1")) ||
    (identity.engineVersion === "0.13.2" &&
      (tree === "ce4a64f5517083815ce02892d3f6458ef1128906" ||
        tree === "232e7bd71913340475d283b313f67a4e624057be" ||
        tree === "60088603eff12a69d1c810fa2ee699a821e29d0f" ||
        tree === "0db06083bfe1f65e53f556469c45983789e0d272")) ||
    (identity.engineVersion === "0.14.0" &&
      // The vterm repository carries vterm.js and the two strict DEC engines beside it. vt100 and
      // vt220 expose no OSC 7/9 state on their public surface and no image interface, so the two
      // engine package trees join the same audited absence census (#37960).
      (tree === "e94b7948e9ad7871d57addfb23f0e9cc57dc6928" ||
        tree === "f11c935e06882887a41a9cc8e7bbb0fc6aa7b209" ||
        tree === "12283b14668a92872f97bd8eecffe5307fc1cab8" ||
        tree === "4c490d55a36aea132819d38c09a305a765720ffb")) ||
    (identity.engineVersion === "0.15.0" &&
      // #38966: the vt100 and vt220 package trees only. Their src is identical to 0.14.0 (README and version
      // changed), so the audited absence carries over. vterm.js 0.15.0 changed screen.ts and is not re-read here.
      (tree === "506d9de4a8dc144d72c99cbef2333abd64fd1b54" || tree === "2f873a308a3751f7c021580ec3b97b6340113416")) ||
    (identity.engineVersion === "0.16.0" &&
      // #41591: the vt100 and vt220 package trees only. 0.16.0 adds HTS/TBC tab stops (and vt220's snapshot v2
      // tabStops) and touches no OSC or image surface, so the audited absence carries over. vterm.js is not re-read.
      (tree === "c091ab1d825649c02314320a47f9a796e57e1eed" || tree === "723ec7e65bf02c3dad97cf03c57aed097676d9a1")) ||
    (identity.engineVersion === "0.17.0" &&
      // #41643: the vt100 and vt220 package trees only. 0.17.0 keeps no host history and ignores characters outside
      // the DEC repertoire in ground state; the OSC parser and the public surface are unchanged, so the audited
      // absence carries over.
      (tree === "b65220f6ad55a2ff5c1cb94b73bf2c701980c097" || tree === "210825efc543075a62ebab58bae338a76ea2d0af")) ||
    (identity.engineVersion === "0.17.1" &&
      // #48690: the vt100 and vt220 package trees only. 0.17.1 caps the numbers of a control sequence; the OSC parser
      // and the public surface are unchanged, so the audited absence carries over.
      (tree === "9c50019802c9662a0178b6f32c74f56abd7b8dc7" || tree === "7195720d6b2adca146a8f8b735c56031f2de1ff1"))
  )
}

/** Minimal solid-red and solid-blue 8x8 PNGs; OSC 1337 inline image target renders them as reviewable pixels. */
const ITERM2_RED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mP4z8CAFTEMLQkAKP8/wc53yE8AAAAASUVORK5CYII="
const ITERM2_BLUE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGNgYPiPAw0pCQCpcD/BFMrqcwAAAABJRU5ErkJggg=="

/**
 * The OSC 1337 File= header our image test writes. `size=` is the decoded byte count, and the xterm.js image add-on
 * drops a file header without it (#45557, LIST-C extensions.iterm2-images).
 */
export function iterm2ImageBody(png: string): string {
  return `1337;File=inline=1;width=3;height=3;preserveAspectRatio=0;size=${Buffer.from(png, "base64").length}:${png}`
}

/**
 * Font-ligature sample: one line fits the minimum capture geometry; two isolated-character
 * controls use these same cell positions without putting an operator pair together.
 */
const FONT_LIGATURE_TARGET = "!= -> => <= =="

function queryOnly(definition: ProbeDefinition): ProbeDefinition {
  return { ...definition, termWrites: "query" }
}

/** Q16: the recognition reading, used where the live clipboard effect does not run. */
function osc5522DetectionResult(reply: TerminalQueryOutcome): ProbeCallbackResult {
  return decidedOn(
    { read: reply },
    osc5522ReplyResult(reply.raw, replyFrame(reply) !== null, reply.sentinel !== undefined),
  )
}

function osc5522ReplyResult(raw: string, replyMatched: boolean, afterSentinel = false): ProbeCallbackResult {
  const window = readSentinelReply(raw, decrpmReplyPattern(5522))
  const ps = replyMatched ? decrpmPs(window.match?.[1]) : null
  const unorderedLate = !afterSentinel && (window.kind === "answered" || window.kind === "unmatched")
  if (ps === null || unorderedLate) {
    const note = "OSC5522 detection has no complete matching reply in the deciding window"
    if (raw === "") return replyFailure(note)
    return { pass: false, note, tests: [{ id: "criterion", status: "probe-invalid", reason: note }] }
  }
  // #38800 (ruling 56269cef, @cto 0bd4d1a5): a reply alone is not the effect. Set, reset or permanently set is
  // recognition; the clipboard effect needs an OSC 5522 write read back through OSC 52 and OSC 5522.
  if (ps === 1 || ps === 2 || ps === 3) {
    return {
      ...noEffectRoute(ps, 5522, "the clipboard effect needs an OSC 5522 write read back through OSC 52 and OSC 5522"),
      response: decrpmReading(ps),
    }
  }
  // Only an on-time detector reply makes Ps0 negative; measured-late replies use the shared criterion.
  if (ps !== 0 || afterSentinel) {
    const result = decrpmResult(ps, 5522)
    return afterSentinel && result.observation
      ? { ...result, observation: { ...result.observation, note: REPLY_AFTER_SENTINEL_NOTE } }
      : result
  }
  const reading = decrpmReading(ps)
  return {
    pass: false,
    response: reading,
    note: "OSC5522 protocol detection: mode 5522 is not recognized",
    observation: { outcome: "unsupported", assertionType: "query_reply" },
    assertions: [
      {
        assertionType: "query_reply",
        kind: "negative",
        expected: "OSC5522 protocol detection is recognized",
        observed: reading,
      },
    ],
  }
}

/** Current library DECRQM siblings in device.ts/modes.ts; one silent mode is insufficient. */
const OSC5522_DECRPM_SIBLINGS = [7, 2004, 1, 1000, 1004, 5, 2026, 1006, 1003, 1007, 1005, 3, 4, 2031] as const

/**
 * What one sibling mode query measured: a readable DECRPM reply, a measured fence with nothing
 * before it, or neither (a timeout, or bytes we could not read). Only the first is an answer.
 */
function osc5522ControlOutcome(control: TerminalQueryOutcome): "reply" | "fenced-silence" | "other" {
  if (replyFrame(control) !== null) return "reply"
  return sentinelSilenceResult(control, "DECRPM prerequisite reply") !== null ? "fenced-silence" : "other"
}

/**
 * What a measured-silent OSC 5522 detector means, from its DECRPM siblings, on both arms (#32569). When every sibling
 * is silent too, a library leaves recognition untested (PROBE TODO), and a terminal has no report to read, so it is
 * Untestable through the one declared route, its reason built from this run's silent control query (#32582, @cto
 * fd9e55b1). An answering sibling keeps the detector's own reading. Every reading retains the detector and sibling
 * replies.
 */
function osc5522AfterSiblings(
  replier: "library" | "terminal",
  reply: TerminalQueryOutcome,
  controls: { mode: number; raw: string; outcome: "reply" | "fenced-silence" | "other" }[],
  allSilent: boolean,
): ProbeCallbackResult {
  const evidence = { detection: reply.raw, decrpmSiblings: controls }
  const response = JSON.stringify(evidence)
  if (allSilent && replier === "terminal") {
    const modes = controls.map(({ mode }) => mode).join(", ")
    return declaredUntestableResult(
      `Untestable (no way to tell): no mode query in this run got a DECRPM reply. CSI ? 5522 $ p and its control query CSI ? Pm $ p for modes ${modes} all went unanswered, so this terminal has no report to read.`,
      evidence,
    )
  }
  if (allSilent) {
    const reason =
      "Open: this test judges OSC 5522 by whether the library replies. Its control is a mode query (DECRPM), which should always get a reply, sent the same way. Some control replies did not come back in this run, so silence on OSC 5522 proves nothing."
    return { pass: false, response, note: reason, tests: [{ id: "criterion", status: "probe-todo", reason }] }
  }
  const answered = controls.filter((control) => control.outcome === "reply").map(({ mode }) => mode)
  const silent = controls.filter((control) => control.outcome === "fenced-silence")
  // "other" is a control that neither answered nor was measured silent: a timeout, or bytes the
  // reporter sent that we could not read. Counting those as answers would put a claim in the note
  // that the run did not see (@dev/15 on d35467098), so they are named for what they are.
  const other = controls.filter((control) => control.outcome === "other").map(({ mode }) => mode)
  // A reporter that answers some modes but not the one under test has not told us anything about
  // 5522: its silence there decides nothing, and calling that a probe fault would blame the wrong
  // party (@cto b15bd58a-e70c-44f7-8c86-19fb354fd5b7). It is not a second declared-Untestable reason beside the
  // all-silent net above: nothing the protocol could report went missing, the observer did. So this
  // states what it measured and names the missing observer as PROBE TODO (@cpo/term 2ddb8d2a: keep
  // existing Untestable reasons, add no new ones), the same class the OSC 0 unknown already uses.
  if (replier === "terminal" && silent.length > 0) {
    const unreadable =
      other.length === 0
        ? ""
        : `; ${String(other.length)} of ${String(controls.length)} controls neither answered nor were measured silent (timeout or unreadable bytes: ${other.join(", ")}) and say nothing`
    return notTestedResult(
      `CSI ? 5522 $ p and ${String(silent.length)} of ${String(controls.length)} controls were a measured silence with the fence answered${unreadable}; that silence decides nothing, so the mode's recognition is unknown and the OSC 5522 write with its OSC 52 and OSC 5522 read-back wait on a recognizing reply. The mode reporter answered ${answered.length === 0 ? "nothing" : answered.join(", ")}.`,
      evidence,
    )
  }
  return { ...osc5522DetectionResult(reply), response }
}

/** How long one OSC 5522 reply read waits on the PTY before the row is left open (ms). */
const OSC5522_REPLY_TIMEOUT_MS = 2000

function osc5522ProbeTodo(reason: string): ProbeCallbackResult {
  return { pass: false, note: reason, tests: [{ id: "criterion", status: "probe-todo", reason }] }
}

function osc5522ProbeInvalid(reason: string): ProbeCallbackResult {
  return { pass: false, note: reason, tests: [{ id: "criterion", status: "probe-invalid", reason }] }
}

function osc5522Unsupported(note: string, observed: string): ProbeCallbackResult {
  return {
    pass: false,
    note,
    observation: { outcome: "unsupported", assertionType: "clipboard", note },
    assertions: [
      {
        assertionType: "clipboard" as const,
        kind: "negative" as const,
        expected: "OSC 5522 write is read back equal through OSC 52 and OSC 5522",
        observed,
      },
    ],
  }
}

function osc5522WriteFailure(reply: Osc5522WriteReply): ProbeCallbackResult {
  if (reply.kind === "invalid") return osc5522ProbeInvalid(`OSC 5522 write reply is not a valid reply: ${reply.reason}`)
  if (reply.kind === "incomplete")
    return osc5522ProbeTodo("no OSC 5522 write status reply came back inside the read window")
  const code = reply.error ?? "EIO"
  const note = `the terminal answered the OSC 5522 write with status=${code}`
  if (code === "EINVAL") return osc5522ProbeInvalid(`${note}; the probe's own write frames are invalid`)
  if (code === "EBUSY" || code === "EIO") return osc5522ProbeTodo(`${note}; the terminal reported a temporary failure`)
  if (code === "EPERM") return osc5522ProbeTodo(`${note}; refused by permission`)
  return osc5522Unsupported(note, `status=${code}`)
}

function clipboardMismatchNote(replyName: string, text: string): string {
  const sha256 = createHash("sha256").update(text).digest("hex")
  return `${replyName} returned a value other than the nonce written through OSC 5522 (length=${Buffer.byteLength(text)}, sha256=${sha256})`
}

/**
 * #48560 slice (c): write a nonce through OSC 5522 and read it back through OSC 52 and through OSC 5522. The
 * control writes a second, different nonce and reads it back through both. Only a read-granting (allow) run
 * reaches the effect; a default or deny-read run says so rather than guessing what a read would have answered.
 * A write needs no read grant, so "always off" (Ps 4) is tried in every run: iTerm2 3.6.11 answers that for each mode
 * it has no line for (#45888).
 */
async function liveOsc5522ClipboardEffect(
  ctx: TermProbeSource,
  ps: Exclude<DecrpmPs, 0>,
): Promise<ProbeCallbackResult> {
  if (!ctx.withClipboardFixture) {
    return noEffectRoute(ps, 5522, "the clipboard effect needs an OSC 5522 write read back through OSC 52 and OSC 5522")
  }
  const readInjected = ctx.readInjected
  if (!readInjected) {
    return osc5522ProbeTodo(
      "OSC 5522 clipboard effect needs the PTY read that waits for the terminal's answer; this source has none",
    )
  }
  return ctx.withClipboardFixture(async (fixture) => {
    // As shipped, where the documentation says the app asks first: ask once and keep the picture. Nothing answers the
    // question, so the row stays open whatever comes back (#34529).
    if (ps !== 4 && !fixture.readProfile && fixture.readDefault?.posture === "ask" && ctx.capture) {
      const text = `terminfo-osc52-${sourceRandomUUID(ctx)}`
      const write = await readInjected(OSC5522_WRITE_REPLY_PATTERN, OSC5522_REPLY_TIMEOUT_MS, async () => {
        ctx.write(osc5522WriteFrames(text))
      })
      const written = decodeOsc5522WriteReply(write.raw)
      if (written.kind !== "done") return osc5522WriteFailure(written)
      const read = await readInjected(OSC5522_READ_REPLY_PATTERN, OSC5522_REPLY_TIMEOUT_MS, async () => {
        ctx.write(osc5522ReadRequest())
      })
      if (read.raw !== "") {
        return osc5522ProbeTodo(
          "with no clipboard setting the terminal answered the OSC 5522 read itself, though its documentation says it asks first",
        )
      }
      const frame = await ctx.capture({ role: "target", label: "After an OSC 5522 read with no clipboard setting" })
      const reason = "the OSC 5522 write was accepted; the read got no reply, and the documented default asks the user"
      return {
        pass: false,
        note: reason,
        tests: [{ id: "criterion", status: "probe-todo", reason }],
        observation: {
          outcome: "inconclusive",
          reason: "no-response",
          assertionType: "screenshot",
          screenshotRef: frame.ref,
          note: `${reason}; the picture shows the window at that moment, and this run answers no question`,
        },
      }
    }
    const noReadGrant = () => {
      if (fixture.readProfile?.profile === "allow") return undefined
      const applied =
        fixture.readProfile !== undefined
          ? `this run applied the ${fixture.readProfile.profile} profile (${fixture.readProfile.setting})`
          : fixture.launchProfile === "allow"
            ? "this run's allow profile sets no clipboard read setting for this terminal"
            : "this run applied no clipboard read setting (default profile)"
      return osc5522ProbeTodo(
        `OSC 5522 clipboard effect needs a clipboard read grant; ${applied}, so a read can wait on a person or stay refused`,
      )
    }
    const refusedBefore = ps === 4 ? undefined : noReadGrant()
    if (refusedBefore) return refusedBefore
    if (fixture.realKeyEvent) {
      const refused = await realKeyEventBeforeWrite(ctx, fixture.realKeyEvent, "OSC 5522")
      if (refused) return refused
    }
    const deadlineMs = Math.min(Math.max(fixture.writeDeadlineMs ?? 1000, 0), 2000)
    const pollMs = Math.max(fixture.writePollMs ?? 25, 1)
    const pause = (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms)
      })

    const writeThrough5522 = async (text: string): Promise<Osc5522WriteReply> => {
      const outcome = await readInjected(OSC5522_WRITE_REPLY_PATTERN, OSC5522_REPLY_TIMEOUT_MS, async () => {
        ctx.write(osc5522WriteFrames(text))
      })
      return decodeOsc5522WriteReply(outcome.raw)
    }

    const readThrough5522 = async (): Promise<Osc5522ReadReply> => {
      const outcome = await readInjected(OSC5522_READ_REPLY_PATTERN, OSC5522_REPLY_TIMEOUT_MS, async () => {
        ctx.write(osc5522ReadRequest())
      })
      return decodeOsc5522ReadReply(outcome.raw)
    }

    const readThroughOsc52 = async (
      nonce: string,
      earlier: string | undefined,
    ): Promise<ProbeCallbackResult | undefined> => {
      const settled = await settledClipboardReply(() => ctx.queryWithSentinelOutcome("\x1b]52;c;?\x07", osc52Reply), {
        ownEarlierNonce: earlier,
        deadlineMs,
        pollMs,
        now: () => sourceNow(ctx),
      })
      const decoded = decodedOsc52Reply(settled.outcome)
      if (decoded === nonce) return undefined
      if (decoded !== undefined) return osc5522ProbeTodo(clipboardMismatchNote("OSC 52 read", decoded))
      if (osc52Frame(settled.outcome) !== undefined) {
        return osc5522ProbeTodo("the OSC 52 reply is not canonical base64")
      }
      if (settled.outcome.reason === "sentinel" && onlySentinelAnswered(settled.outcome.raw)) {
        return osc5522ProbeTodo("the text came back through OSC 5522; OSC 52 gave no second look")
      }
      return osc5522ProbeTodo("the OSC 52 read got no complete reply after the OSC 5522 write")
    }

    const readThroughOsc5522 = async (
      nonce: string,
      earlier: string | undefined,
    ): Promise<ProbeCallbackResult | undefined> => {
      const startedAt = sourceNow(ctx)
      let reply = await readThrough5522()
      let requeries = 0
      while (
        earlier !== undefined &&
        reply.kind === "ok" &&
        reply.text === earlier &&
        sourceNow(ctx) - startedAt < deadlineMs
      ) {
        await pause(pollMs)
        reply = await readThrough5522()
        requeries += 1
      }
      if (reply.kind === "ok") {
        if (reply.text === nonce) return undefined
        if (reply.text === undefined) return osc5522ProbeTodo("the OSC 5522 read reply carried no text/plain data")
        return osc5522ProbeTodo(clipboardMismatchNote("OSC 5522 read", reply.text))
      }
      if (reply.kind === "error") {
        if (reply.error === "EBUSY")
          return osc5522ProbeTodo("the terminal answered the OSC 5522 read with status=EBUSY (busy)")
        if (reply.error === "EPERM")
          return osc5522ProbeTodo("the terminal answered the OSC 5522 read with status=EPERM; refused by permission")
        return osc5522Unsupported(
          `the terminal answered the OSC 5522 read with status=${String(reply.error)}`,
          `osc5522=status=${String(reply.error)}`,
        )
      }
      if (reply.kind === "invalid") {
        return osc5522ProbeInvalid(`the OSC 5522 read reply is not valid: ${String(reply.reason)}`)
      }
      return osc5522ProbeTodo(
        requeries > 0
          ? `the OSC 5522 read reply still carried the earlier nonce after ${requeries} re-queries and did not reach status=DONE`
          : "the OSC 5522 read reply did not reach status=DONE",
      )
    }

    const firstNonce = `terminfo-osc52-${sourceRandomUUID(ctx)}`
    const firstWrite = await writeThrough5522(firstNonce)
    if (ps === 4 && firstWrite.kind === "incomplete") {
      const next = await ctx.queryWithSentinelOutcome("\x1b[?5522$p", decrpmReplyPattern(5522))
      if (replyFrame(next) !== null) {
        return osc5522Unsupported(
          "The terminal says mode 5522 is always off, and it answered our next question but not the OSC 5522 write",
          "no write status",
        )
      }
    }
    if (firstWrite.kind !== "done") return osc5522WriteFailure(firstWrite)
    const refusedRead = noReadGrant()
    if (refusedRead) return refusedRead
    const firstOsc5522 = await readThroughOsc5522(firstNonce, undefined)
    if (firstOsc5522) return firstOsc5522
    const firstOsc52 = await readThroughOsc52(firstNonce, undefined)
    if (firstOsc52) return firstOsc52

    const controlNonce = `terminfo-osc52-${sourceRandomUUID(ctx)}`
    if (controlNonce === firstNonce) {
      return osc5522ProbeInvalid(
        "the control text is not different from the first text; the source returned the same identifier twice",
      )
    }
    const controlWrite = await writeThrough5522(controlNonce)
    if (controlWrite.kind !== "done") return osc5522WriteFailure(controlWrite)
    const controlOsc5522 = await readThroughOsc5522(controlNonce, firstNonce)
    if (controlOsc5522) return controlOsc5522
    const controlOsc52 = await readThroughOsc52(controlNonce, firstNonce)
    if (controlOsc52) return controlOsc52

    return {
      pass: true,
      observation: {
        outcome: "supported",
        assertionType: "clipboard",
        note: "OSC 5522 write is read back equal through OSC 52 and OSC 5522; a second, different nonce is too",
      },
      assertions: [
        {
          assertionType: "clipboard" as const,
          kind: "positive" as const,
          expected: "OSC 5522 write is read back equal through OSC 52 and OSC 5522",
          observed: firstNonce,
        },
        {
          assertionType: "clipboard" as const,
          kind: "positive" as const,
          expected: "a second, different OSC 5522 write is read back equal through OSC 52 and OSC 5522",
          observed: controlNonce,
        },
      ],
    }
  })
}

/**
 * The same effect in a library, whose clipboard is its own memory: two different texts, each written through OSC 5522 and
 * read back through OSC 5522 and OSC 52 (#34529). A library that names its clipboard_control asks a person before a read:
 * there the text is looked up in the library's own clipboard. Undefined when the library doesn't answer the write at all.
 */
function libraryOsc5522ClipboardEffect(ctx: LibProbeSource): ProbeCallbackResult | undefined {
  const query = ctx.queryWithSentinelOutcome
  if (!query) return undefined
  const texts = [`terminfo-osc5522-${sourceRandomUUID(ctx)}`, `terminfo-osc5522-${sourceRandomUUID(ctx)}`]
  if (texts[0] === texts[1]) return osc5522ProbeInvalid("the source returned the same identifier twice")
  const readsAskAPerson = ctx.getClipboardState?.().control !== undefined
  for (const text of texts) {
    const before = ctx.getClipboardState?.().writes.length ?? 0
    const written = decodeOsc5522WriteReply(query(osc5522WriteFrames(text), OSC5522_WRITE_REPLY_PATTERN).raw)
    if (written.kind === "incomplete" && text === texts[0]) return undefined
    if (written.kind !== "done") return osc5522WriteFailure(written)
    if (readsAskAPerson) {
      const stored = ctx.getClipboardState!().writes.slice(before)
      if (stored.length === 1 && stored[0]?.selector === "c" && stored[0].text === text) continue
      return osc5522ProbeTodo("the library answered the OSC 5522 write; its clipboard does not hold exactly that text")
    }
    const read = decodeOsc5522ReadReply(query(osc5522ReadRequest(), OSC5522_READ_REPLY_PATTERN).raw)
    if (read.kind !== "ok" || read.text === undefined) {
      return osc5522ProbeTodo(`the OSC 5522 read gave no text back: ${read.error ?? read.reason ?? read.kind}`)
    }
    if (read.text !== text) return osc5522ProbeTodo(clipboardMismatchNote("OSC 5522 read", read.text))
    const plain = decodedOsc52Reply(query("\x1b]52;c;?\x07", osc52Reply))
    if (plain === undefined) {
      return osc5522ProbeTodo("the text came back through OSC 5522; OSC 52 gave no second look")
    }
    if (plain !== text) return osc5522ProbeTodo(clipboardMismatchNote("OSC 52 read", plain))
  }
  const expected = readsAskAPerson
    ? "OSC 5522 write is answered and stands in the library's own clipboard"
    : "OSC 5522 write is read back equal through OSC 52 and OSC 5522"
  return {
    pass: true,
    observation: {
      outcome: "supported",
      assertionType: "query_reply",
      note: `${expected}; a second, different text ${readsAskAPerson ? "does" : "is"} too`,
    },
    assertions: texts.map((observed) => ({
      assertionType: "query_reply" as const,
      kind: "positive" as const,
      expected,
      observed,
    })),
  }
}

/**
 * Bind a complete reply from this query; a prefix or unrelated output is not a result. When the
 * collector measured a DA1 sentinel before the reply, the ordering rides along as a note.
 */
function oscReplyResult(
  raw: string,
  frame: string | null,
  expected: string,
  sentinel?: { atMs: number; graceMs: number },
): ProbeCallbackResult {
  if (frame) {
    return {
      pass: true,
      response: raw,
      observation: {
        outcome: "supported",
        assertionType: "query_reply",
        ...(sentinel && { note: REPLY_AFTER_SENTINEL_NOTE }),
      },
      assertions: [{ assertionType: "query_reply" as const, kind: "positive", expected, observed: frame }],
    }
  }
  const silent = sentinelNegativeResult(raw, sentinel, expected)
  if (silent) return silent
  if (raw.length === 0) {
    return { ...replyFailure("no-response"), response: raw }
  }
  const note = `Malformed OSC reply: ${JSON.stringify(raw)}`
  return {
    pass: false,
    response: raw,
    observation: {
      outcome: "inconclusive",
      reason: "invalid-reply",
      assertionType: "query_reply",
      note,
    },
    tests: [{ id: "criterion", status: "probe-invalid", reason: note }],
  }
}

const REPLY_PASSED_ON =
  "The answer came after the multiplexer's own answer to the end marker, so it came from the terminal around it"

/**
 * #44175 row 3: a multiplexer answers the end marker itself, at once. A reply that comes after that answer was not
 * made while the multiplexer handled the question: it was handed on, and the terminal around it answered. That says
 * nothing about the multiplexer. A reply before the marker's answer, and any reply outside a multiplexer, is not
 * touched. Null: the reply is the terminal's own.
 */
function passedOnReply(
  ctx: Pick<TermProbeSource, "insideMultiplexer">,
  reply: TerminalQueryOutcome,
): ProbeCallbackResult | null {
  if (!ctx.insideMultiplexer || !reply.sentinel || replyFrame(reply) === null) return null
  return notTestedResult(REPLY_PASSED_ON, { reply: reply.raw, markerAnsweredAtMs: reply.sentinel.atMs })
}

/**
 * Live's reading of one OSC query outcome. A library probe source on a proven reply path offers the same
 * outcome through `queryWithSentinelOutcome` (#30554), so both arms read through here. An app arm hands in its
 * source, so a reply a multiplexer passed on decides nothing.
 */
function oscOutcomeResult(
  reply: TerminalQueryOutcome,
  expected: string,
  app?: Pick<TermProbeSource, "insideMultiplexer">,
): ProbeCallbackResult {
  const passedOn = app && passedOnReply(app, reply)
  if (passedOn) return passedOn
  return decidedOn({ read: reply }, oscReplyResult(reply.raw, replyFrame(reply), expected, reply.sentinel))
}

function unverifiedEffect(ctx: TermProbeSource, note: string, response?: string): ProbeCallbackResult {
  return {
    pass: false,
    ...(response !== undefined && { response }),
    note,
    tests: [
      {
        id: "criterion",
        status: "probe-todo",
        reason: `${note}${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
      },
    ],
  }
}

function unmeasuredStateEffect(feature: string): ProbeCallbackResult {
  const note = `${feature} was not attempted; this probe has no effect readback or prior-state restoration`
  return {
    pass: false,
    note,
    tests: [{ id: "criterion", status: "probe-todo", reason: note }],
  }
}

const sixelDa1Reply = /\x1b\[\?([0-9]+(?:;[0-9]+)*);?c/

function sixelDa1Result(raw: string, frame: string | null): ProbeCallbackResult {
  const match = frame ? sixelDa1Reply.exec(frame) : null
  if (!match) {
    if (raw.length === 0) {
      return { ...replyFailure("no-response"), response: raw }
    }
    const note = `Malformed DA1 reply: ${JSON.stringify(raw)}`
    return {
      pass: false,
      response: raw,
      observation: {
        outcome: "inconclusive",
        reason: "invalid-reply",
        assertionType: "query_reply",
        note,
      },
      tests: [{ id: "criterion", status: "probe-invalid", reason: note }],
    }
  }
  const advertised = (match[1]?.split(";") ?? []).includes("4")
  return {
    pass: advertised,
    response: raw,
    observation: { outcome: advertised ? "supported" : "unsupported", assertionType: "query_reply" },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: advertised ? "positive" : "negative",
        expected: "Complete DA1 advertises Sixel attribute 4",
        observed: match[0],
      },
    ],
  }
}

/** XTSMGRAPHICS item 2, read: the current Sixel geometry in pixels. */
const SIXEL_GEOMETRY_QUERY = "\x1b[?2;1;0S"
const SIXEL_GEOMETRY_REPLY = /\x1b\[\?2;[0-9;]*S/
const SIXEL_GEOMETRY_REFUSED = /\x1b\[\?2;3(?:;[0-9;]*)?S/
const SIXEL_GEOMETRY_EXPECTED = "XTSMGRAPHICS item 2 read returns status 0 and two positive pixel dimensions"

function sixelGeometryResult(
  raw: string,
  frame: string | null,
  sentinel?: { atMs: number; graceMs: number },
  da1?: string,
): ProbeCallbackResult {
  // xterm replies with CSI ? Pi ; Ps ; Pv S, but omits the value on failure, so the
  // measured failure frame is two parameters (CSI ? 2 ; 3 S). Requiring a third
  // parameter read that documented failure as a malformed geometry.
  const reply = frame ? /\x1b\[\?2;([0-9]+)(?:;([0-9;]*))?S/.exec(frame) : null
  if (!reply) {
    const malformed = frame !== null
    const note =
      raw.length > 0
        ? `Malformed Sixel geometry reply: ${JSON.stringify(raw)}`
        : "No Sixel geometry response for item 2"
    if (!malformed) {
      const silent = sentinelNegativeResult(raw, sentinel, "Complete Sixel geometry response for item 2")
      if (silent) return silent
    }
    if (raw.length === 0) {
      return { ...replyFailure(note), response: raw }
    }
    return {
      pass: false,
      response: raw,
      note,
      observation: {
        outcome: "inconclusive",
        assertionType: "query_reply",
        reason: "invalid-reply",
        note,
      },
      tests: [{ id: "criterion", status: "probe-invalid", reason: note }],
    }
  }
  const status = Number(reply[1])
  if (status === 3) {
    const note = "Sixel geometry query returned status 3: the terminal refused the geometry read"
    return {
      pass: false,
      response: JSON.stringify({ geometry: raw, da1 }),
      note,
      observation: { outcome: "unsupported", assertionType: "query_reply", note },
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "negative",
          expected: SIXEL_GEOMETRY_EXPECTED,
          observed: reply[0],
        },
      ],
    }
  }
  if (status !== 0) {
    const validFailure = status === 1 || status === 2
    const note = validFailure
      ? `Sixel geometry query reported protocol status ${status}`
      : `Unknown Sixel geometry protocol status ${reply[1]}`
    return {
      pass: false,
      response: raw,
      note,
      observation: {
        outcome: "inconclusive",
        assertionType: "query_reply",
        reason: validFailure ? "insufficient-evidence" : "invalid-reply",
        note,
      },
    }
  }
  const dimensions = reply[2]?.split(";") ?? []
  const width = Number(dimensions[0])
  const height = Number(dimensions[1])
  if (
    dimensions.length !== 2 ||
    dimensions.some((value) => !/^[0-9]+$/.test(value)) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height)
  ) {
    const note = "Successful Sixel geometry response lacked two numeric pixel dimensions"
    return {
      pass: false,
      response: raw,
      note,
      observation: { outcome: "inconclusive", assertionType: "query_reply", reason: "invalid-reply", note },
    }
  }
  if (width === 0 || height === 0) {
    const note = `Sixel geometry reported ${width}×${height} pixels; usable dimensions were not established`
    return {
      pass: false,
      response: raw,
      note,
      observation: { outcome: "inconclusive", assertionType: "query_reply", reason: "insufficient-evidence", note },
    }
  }
  const note = `Current Sixel geometry reported as ${width}×${height} pixels`
  return {
    pass: true,
    response: raw,
    note,
    observation: { outcome: "supported", assertionType: "query_reply", note },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: "positive",
        expected: SIXEL_GEOMETRY_EXPECTED,
        observed: reply[0],
      },
    ],
  }
}

// One non-ANSI current-colour control shared by initial-query and stack criteria.
const seededCurrentColor = "rgb:aa/bb/cc"

function seedColorReadback(capture: (write: string) => string, slot: string, pattern: RegExp) {
  const setterRaw = capture(`\x1b]${slot};${seededCurrentColor}\x07`)
  const seededRaw = capture(`\x1b]${slot};?\x07`)
  const frame = pattern.exec(seededRaw)?.[0]
  const color = frame?.slice(`\x1b]${slot};`.length).replace(/(?:\x07|\x1b\\)$/, "") ?? null
  return {
    setterRaw,
    seededRaw,
    color,
    verified: setterRaw === "" && frame === seededRaw && color !== null && sameRgbText(color, seededCurrentColor),
  }
}

/** A disposable seed owns its reset even when setting or reading it throws. */
function seedColorReadbackAndReset(capture: (write: string) => string, slot: string, pattern: RegExp, reset: string) {
  let control: ReturnType<typeof seedColorReadback>
  let resetRaw: string
  let primary: { error: unknown } | undefined
  try {
    control = seedColorReadback(capture, slot, pattern)
  } catch (error) {
    primary = { error }
    throw error
  } finally {
    try {
      resetRaw = capture(reset)
    } catch (cleanup) {
      if (primary) {
        const message = primary.error instanceof Error ? primary.error.message : String(primary.error)
        throw new AggregateError([primary.error, cleanup], `${message}; colour reset cleanup failed`, {
          cause: primary.error,
        })
      }
      throw cleanup
    }
  }
  return { control, resetRaw }
}

/** OSC color query probe — feedCapture + regex (termless), sentinel query (term). */
/** The card for OSC 4 on the Alacritty library: it answers once set, and its embedder owns the starting palette. */
const ALACRITTY_PALETTE_NOTE = "Answers once a colour is set; the embedding app supplies the starting palette"

function oscColorQueryProbe(id: string, oscCode: number, index?: number): ProbeDefinition {
  const slot = `${oscCode}${index === undefined ? "" : `;${index}`}`
  const querySeq = `\x1b]${slot};?\x07`
  const pattern = new RegExp(`\\x1b\\]${slot};rgb:[0-9a-f]{1,4}/[0-9a-f]{1,4}/[0-9a-f]{1,4}(?:\\x07|\\x1b\\\\)`, "i")
  const expected = `Complete OSC ${oscCode}${index === undefined ? "" : ` index-${index}`} color reply`
  const reviewInitialValue = oscCode === 10 || oscCode === 11 || oscCode === 12 || (oscCode === 4 && index === 0)
  const hostInput: HostInputName | undefined =
    oscCode === 10
      ? "foreground-rgb"
      : oscCode === 11
        ? "background-rgb"
        : oscCode === 12
          ? "cursor-rgb"
          : oscCode === 4 && index === 0
            ? "palette-entry-rgb"
            : undefined
  return {
    ...queryOnly(
      probe(
        id,
        (ctx) => {
          let silence: ProbeCallbackResult | null = null
          if (ctx.queryWithSentinelOutcome) {
            const outcome = ctx.queryWithSentinelOutcome(querySeq, pattern)
            silence = sentinelSilenceResult(outcome, expected)
            if (!reviewInitialValue || !silence) return oscOutcomeResult(outcome, expected)
          }
          const raw = silence ? "" : ctx.feedCapture(querySeq)
          const answer = (result: ProbeCallbackResult) =>
            hostInput === undefined
              ? result
              : observedHostCause(ctx, result, "color-request", hostInput, querySeq, raw === "")
          if (raw !== "" || !reviewInitialValue) {
            return answer(decidedOn({ read: raw }, oscReplyResult(raw, pattern.exec(raw)?.[0] ?? null, expected)))
          }

          const reset = `\x1b]${oscCode + 100}${index === undefined ? "" : `;${index}`}\x07`
          const controls: { write: string; response: string }[] = []
          const capture = (write: string) => {
            const response = ctx.feedCapture(write)
            controls.push({ write, response })
            return response
          }
          const { control, resetRaw } = seedColorReadbackAndReset(capture, slot, pattern, reset)
          const restoredRaw = capture(querySeq)
          const state = { query: querySeq, initialRaw: raw, controls }
          if (control.verified && resetRaw === "" && restoredRaw === "") {
            if (ctx.backendName === "alacritty" && hasAuditedOscInterfaceAbsence(ctx) && oscCode === 4) {
              // #38772 (@cpo/term f281df2f): a library row grades what the library does. The seeded set-then-query
              // answers the exact colour, and the starting palette is the embedding app's, so OSC 4 is Supported here.
              return answer({
                pass: true,
                response: JSON.stringify(state),
                observation: { outcome: "supported", assertionType: "query_reply", note: ALACRITTY_PALETTE_NOTE },
                assertions: [{ assertionType: "query_reply", kind: "positive", expected, observed: control.seededRaw }],
              })
            }
            if (ctx.backendName === "ghostty-native" && (oscCode === 10 || oscCode === 11 || oscCode === 12)) {
              // #34529 Piece 124 item 5: libghostty-vt formats and writes OSC 10/11/12 replies itself from
              // terminal.colors via writePty (stream_terminal.zig:2202-2322, Terminal.zig:193-212), with no
              // color-request adapter callback (unlike alacritty_terminal Event::ColorRequest).
              return answer({
                pass: true,
                response: JSON.stringify(state),
                observation: {
                  outcome: "supported",
                  assertionType: "query_reply",
                  note: "Answers once a color is set; the library writes the reply itself and resets it to unset",
                },
                assertions: [{ assertionType: "query_reply", kind: "positive", expected, observed: control.seededRaw }],
              })
            }
            if (ctx.backendName === "alacritty" && hasAuditedOscInterfaceAbsence(ctx)) {
              return answer(
                declaredUntestableResult(
                  "Untestable: Alacritty keeps no starting colour. Its public colour table holds nothing until a colour is set. Setting one works, so this limit is only about the starting value.",
                  state,
                ),
              )
            }
            return answer(
              colorReadbackReviewResult(
                `Open: the colour query (OSC ${slot}) got no answer before setting a colour or after resetting it. The set-colour control did work, but it cannot show the original default`,
                state,
              ),
            )
          }
          if (silence) return answer(silence)
          return answer({
            ...oscReplyResult(raw, null, expected),
            response: JSON.stringify(state),
          })
        },
        oscCode === 10 || oscCode === 11 || oscCode === 12
          ? (ctx) => oscColorQueryApp(ctx, oscCode, querySeq, pattern, expected)
          : async (ctx) => {
              const reply = await ctx.queryWithSentinelOutcome(querySeq, pattern)
              const result = oscOutcomeResult(reply, expected, ctx)
              if (
                oscCode === 4 &&
                index === 0 &&
                result.observation?.outcome === "supported" &&
                canVerifyColourByPicture(ctx)
              ) {
                return colorSetupAppCapture(ctx, id, 4, 104, "\x1b]104;240\x07", result, false, undefined, {
                  mode: "set",
                })
              }
              return result
            },
        "query_reply",
      ),
    ),
    ...(oscCode === 11 && { outerCommands: { branch: MUX_BACKGROUND_ROW.branch, grade: muxBackgroundGrade } }),
    ...(oscCode === 12 && { outerCommands: { branch: MUX_CURSOR_COLOR_ROW.branch, grade: muxCursorColorGrade } }),
    libAssertionType: "query_reply",
    // #44175 B2 / #45888 Piece 122 pt 1: OSC 10, 11 and 12 stay query-first (`termWrites: "query"`) so the initial
    // read-only `?` always runs (including in `npx terminfo.dev test`). Setting a color after silence checks the
    // collector's existing disposable-terminal ownership (`ctx.disposableTerminal`) and stays open without writing
    // in somebody else's terminal.
    ...(hostInput === undefined
      ? {}
      : { libHostRecipes: [{ recipe: "color-request" as const, query: querySeq, missing: [hostInput] }] }),
  }
}

/**
 * Candidate test colours for the highlight-reset probes, tried in order. They differ from each other,
 * so at most one can equal the colour a run starts on and a distinct change is always available.
 */
const HIGHLIGHT_TEST_COLOURS = ["3030/6060/9090", "9090/3030/6060", "6060/9090/3030"] as const
const OSC17_QUERY = "\x1b]17;?\x07"
const OSC17_REPLY = /\x1b\]17;(rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4})(?:\x07|\x1b\\)/i

/**
 * Same-run positive control for colour-reset rows whose query answers a fixed colour that setting does not move
 * (#34529 Piece 21 b): proves this run can set and read back a colour the terminal DOES accept (OSC 17) in the same
 * way, then restores OSC 17 and proves restoration. Without this control, our own set path could be at fault, so the
 * reset row stays open rather than reading Untestable.
 */
async function proveOsc17SetControl(ctx: TermProbeSource): Promise<{
  readonly ok: boolean
  readonly reason?: string
  readonly initial?: string
  readonly target?: string
  readonly applied?: string
  readonly restored?: string
}> {
  const read17 = async () => {
    const outcome = await ctx.queryWithSentinelOutcome(OSC17_QUERY, OSC17_REPLY)
    return { outcome, rgb: outcome.match?.[1] ?? null }
  }
  const initial = await read17()
  if (!initial.rgb || initial.outcome.reason !== "reply" || passedOnReply(ctx, initial.outcome)) {
    return { ok: false, reason: "OSC 17 initial query did not answer directly" }
  }
  const targetShort = HIGHLIGHT_TEST_COLOURS.find((c) => !sameRgbText(`rgb:${c}`, initial.rgb!))
  if (!targetShort) return { ok: false, reason: "No distinct OSC 17 test colour available" }
  const target = `rgb:${targetShort}`
  let mutated = false
  let appliedRgb: string | null = null
  let appliedPassedOn = false
  let restoredRgb: string | null = null
  try {
    ctx.write(`\x1b]17;${target}\x07`)
    mutated = true
    const applied = await read17()
    appliedRgb = applied.rgb
    appliedPassedOn = applied.outcome.reason === "reply" && Boolean(passedOnReply(ctx, applied.outcome))
  } finally {
    if (mutated) {
      ctx.write(`\x1b]17;${initial.rgb}\x07`)
      const restored = await read17()
      restoredRgb = restored.rgb
      if (!restored.rgb || !sameRgbText(restored.rgb, initial.rgb)) {
        throw colourRestoreRefused(
          `OSC 17 control cleanup could not restore starting colour ${initial.rgb}; read back ${JSON.stringify(restored.outcome.raw)}`,
        )
      }
    }
  }
  if (!appliedRgb || appliedPassedOn || !sameRgbText(appliedRgb, target)) {
    return {
      ok: false,
      reason: "OSC 17 set did not read back the requested colour in the same run",
      initial: initial.rgb,
      target,
      ...(appliedRgb !== null ? { applied: appliedRgb } : {}),
      ...(restoredRgb !== null ? { restored: restoredRgb } : {}),
    }
  }
  return {
    ok: true,
    initial: initial.rgb,
    target,
    applied: appliedRgb,
    ...(restoredRgb !== null ? { restored: restoredRgb } : {}),
  }
}

function noColorSetupResult(
  ctx: LibProbeSource | TermProbeSource,
  sequence: string,
  setCode: number,
  query: TerminalQueryOutcome | undefined,
  result: ProbeCallbackResult,
): ProbeCallbackResult {
  const library = "feed" in ctx ? ctx : undefined
  const code = /^\x1b\](\d+)/.exec(sequence)?.[1]
  const reported =
    library && code && UNHANDLED_REPORT_COLOUR_RESETS.includes(code)
      ? unhandledOscReportResult(library, sequence, result)
      : result
  if (reportsDecidedOutcome(reported) || !query || !sentinelSilenceResult(query, `OSC ${setCode} colour setup`)) {
    return reported
  }
  // A duplicate or otherwise unqualified report is still a report, not absent setup.
  if (library?.getUnhandledSequences) {
    library.feed(sequence)
    let report: readonly { readonly kind: "osc" | "csi"; readonly code: string }[]
    try {
      report = library.getUnhandledSequences()
    } catch (error) {
      return notTestedResult(UNHANDLED_REPORT_THROWS, {
        sequence,
        code,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    if (report.some((entry) => entry.kind === "osc" && entry.code === code)) return reported
  }
  return noSetupResult(
    reported,
    `Untestable (no setup): OSC ${setCode} colour setup does not work on this ${library ? "library" : "app"}, so this command has nothing to act on.`,
    { query, body: reported.response },
  )
}

/**
 * A highlight-colour RESET decides only against the colour the run started from — "the default" is
 * not a known constant. So: query the initial value, set a known colour and confirm the terminal
 * reports it, write the reset, query again, and compare that reading with the initial one. The
 * initial value is restored from a finally, so the run leaves the slot as it found it. A silent
 * initial read is inconclusive: without it a reset has nothing to be compared against. The set colour
 * is chosen to differ from the observed initial one, so a terminal that starts on the usual test
 * value still gets an observable change to check the reset against.
 */
function highlightResetProbe(id: string, setCode: number, resetCode: number): ProbeDefinition {
  const querySeq = `\x1b]${setCode};?\x07`
  const pattern = new RegExp(
    `\\x1b\\]${setCode};rgb:([0-9a-f]{1,4})/([0-9a-f]{1,4})/([0-9a-f]{1,4})(?:\\x07|\\x1b\\\\)`,
    "i",
  )
  const read = async (ctx: TermProbeSource) => {
    const reply = await ctx.queryWithSentinelOutcome(querySeq, pattern)
    const match = reply.match
    if (reply.reason !== "reply" || !match) return { reply, colour: null }
    const r = match[1]
    const g = match[2]
    const b = match[3]
    if (r === undefined || g === undefined || b === undefined) return { reply, colour: null }
    return { reply, colour: { raw: match[0] ?? "", rgb: `${r}/${g}/${b}` } }
  }
  const inconclusive = (note: string, reply?: TerminalQueryOutcome): ProbeCallbackResult => ({
    ...(reply?.raw === "" ? replyFailure(note) : {}),
    pass: false,
    note: undefined,
    tests: [{ id: "criterion", status: "probe-invalid", reason: note }] as [
      { id: string; status: "probe-invalid"; reason: string },
    ],
  })
  const body = async (ctx: TermProbeSource): Promise<ProbeCallbackResult> => {
    const initialRead = await read(ctx)
    const initial = initialRead.colour
    if (!initial) {
      if (initialRead.reply.reason === "sentinel") {
        return noColorSetupResult(ctx, `\x1b]${resetCode}\x07`, setCode, initialRead.reply, {
          pass: false,
          response: JSON.stringify({ query: querySeq, initialSentinel: initialRead.reply }),
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: `Open: the highlight-colour query (OSC ${setCode}) got no reply, though the control did. A silent highlight query says nothing about whether the reset works.`,
            },
          ],
        })
      }
      return inconclusive(
        `${id}: OSC ${setCode} did not report a colour, so the initial highlight colour is unknown and a reset cannot be compared with it`,
        initialRead.reply,
      )
    }
    // A set that the terminal reports back as the initial colour would let both readings agree
    // while the reset is ignored, so the changed state has to be distinct from the initial one.
    const known = HIGHLIGHT_TEST_COLOURS.find((candidate) => !sameRgbText(`rgb:${candidate}`, `rgb:${initial.rgb}`))
    if (!known) {
      return inconclusive(
        `${id}: every candidate test colour equals the initial ${initial.rgb}, so no observable change is available to grade a reset against`,
      )
    }
    try {
      ctx.write(`\x1b]${setCode};rgb:${known}\x07`)
      const appliedRead = await read(ctx)
      const applied = appliedRead.colour
      if (!applied) {
        return inconclusive(
          `${id}: the known colour was not read back after OSC ${setCode}; a reset cannot be graded against a set that did not apply`,
          appliedRead.reply,
        )
      }
      if (!sameRgbText(`rgb:${applied.rgb}`, `rgb:${known}`)) {
        // #34529 Piece 21 b): for OSC 19, if the app answers before and after with the exact old colour across two
        // clearly different test colours AND OSC 17 changes and reads back in the same run, there is nothing to reset
        // (Untestable, no setup). Otherwise stay open as today.
        if (
          setCode === 19 &&
          appliedRead.reply.reason === "reply" &&
          sameRgbText(`rgb:${applied.rgb}`, `rgb:${initial.rgb}`) &&
          !passedOnReply(ctx, initialRead.reply) &&
          !passedOnReply(ctx, appliedRead.reply)
        ) {
          const known2 = HIGHLIGHT_TEST_COLOURS.find(
            (candidate) =>
              !sameRgbText(`rgb:${candidate}`, `rgb:${initial.rgb}`) &&
              !sameRgbText(`rgb:${candidate}`, `rgb:${known}`),
          )
          if (known2) {
            ctx.write(`\x1b]${setCode};rgb:${known2}\x07`)
            const secondRead = await read(ctx)
            const second = secondRead.colour
            if (
              second &&
              secondRead.reply.reason === "reply" &&
              sameRgbText(`rgb:${second.rgb}`, `rgb:${initial.rgb}`) &&
              !passedOnReply(ctx, secondRead.reply)
            ) {
              const osc17Control = await proveOsc17SetControl(ctx)
              const detail = {
                initial: initial.raw,
                set: applied.raw,
                known,
                secondSet: second.raw,
                known2,
                osc17Control,
              }
              if (osc17Control.ok) {
                return noSetupResult(
                  colourNotChangedFirstResult(JSON.stringify(detail)),
                  `Untestable (no setup): OSC ${setCode} colour setup does not work on this app, so this command has nothing to act on.`,
                  detail,
                )
              }
              return colourNotChangedFirstResult(JSON.stringify(detail))
            }
          }
        }
        // The query kept answering a colour other than the one just set: this run never had a change to reset.
        return colourNotChangedFirstResult(JSON.stringify({ initial: initial.raw, set: applied.raw, known }))
      }
      ctx.write(`\x1b]${resetCode}\x07`)
      const resetRead = await read(ctx)
      const afterReset = resetRead.colour
      if (!afterReset) {
        return inconclusive(`${id}: OSC ${setCode} did not answer after OSC ${resetCode}`, resetRead.reply)
      }
      const ok = afterReset.rgb === initial.rgb
      // #44175 row 3: a starting colour that returns in a passed-on reply was reset by the terminal around.
      const passedOn = ok && passedOnReply(ctx, resetRead.reply)
      if (passedOn) return passedOn
      return {
        pass: ok,
        response: JSON.stringify({ initial: initial.raw, set: applied.raw, afterReset: afterReset.raw }),
        observation: { outcome: ok ? "supported" : "unsupported", assertionType: "query_reply" },
        assertions: [
          {
            assertionType: "query_reply" as const,
            kind: (ok ? "positive" : "negative") as "positive" | "negative",
            expected: `${id}: OSC ${setCode} reports the initial ${initial.rgb} after OSC ${resetCode}`,
            observed: afterReset.raw,
            [DECIDED_ON]: { sent: `\x1b]${resetCode}\x07`, read: resetRead.reply },
          },
        ],
      }
    } finally {
      // Restore what the run found; a probe never leaves a known test colour behind.
      ctx.write(`\x1b]${setCode};rgb:${initial.rgb}\x07`)
    }
  }
  return {
    ...probe(id, colorResetProbe(id, setCode, resetCode), body, "query_reply"),
    // The callback mutates the highlight slot, so the collector must hold a disposable receipt:
    // the same classification the OSC 10-14 reset probes carry.
    termNeedsDisposable: true,
    // For OSC 17/19 the lib arm is query-reply only: its parser-state branch serves OSC 13/14 alone.
    // The declaration stays undeclared under #28801 (@cto batch8 item 6: comment, not a new API).
  }
}

type Osc5BoldColourStatus = "supported" | "unsupported" | "probe-todo" | "probe-invalid"

/**
 * OSC 5 index 0 can paint the bold colour without answering the query. One
 * same-run capture draws a bold sample and a plain sample, sets the colour, and repaints: the bold sample
 * must change, plain text must not, a made-up OSC must change nothing, and OSC 105;0 must return the bold
 * sample to its default frame.
 */
function osc5BoldColourResult(run: SameRunCapture, digest: (name: string) => string): ProbeCallbackResult {
  const samples = {
    bold: digest("bold"),
    plain: digest("plain"),
    madeUp: digest("made-up"),
    target: digest("target"),
    after: digest("after"),
    restored: digest("restored"),
  }
  const response = JSON.stringify({ stability: run.stability, samples })
  const target = run.measured.find((entry) => entry.name === "target")
  const frame = target?.capture.frame
  const compared = samples.target === samples.bold ? target : run.measured.find((entry) => entry.name === "after")
  const result = (status: Osc5BoldColourStatus, note: string): ProbeCallbackResult => {
    const decided = status === "supported" || status === "unsupported"
    return {
      pass: status === "supported",
      note,
      response,
      tests: [{ id: "criterion", status, ...(decided ? { assertionRefs: [0] } : { reason: note }) }],
      observation: {
        outcome: decided ? status : "inconclusive",
        assertionType: "screenshot",
        ...(decided ? {} : { reason: "insufficient-evidence" as const }),
        screenshotRef: frame?.ref,
        frames: run.frames,
        note,
      },
      ...(decided
        ? {
            assertions: [
              {
                assertionType: "screenshot" as const,
                kind: status === "supported" ? ("positive" as const) : ("negative" as const),
                expected:
                  "OSC 5;0 set repaints a bold sample and leaves a plain sample unchanged, with a made-up OSC and OSC 105;0 as controls",
                observed: response,
                ...(target && compared && { [DECIDED_ON]: { sent: target.sent, read: compared.capture.frame } }),
              },
            ],
          }
        : {}),
    }
  }
  if (samples.bold === samples.plain) {
    return result("probe-todo", "This capture draws bold and plain text identically, so a bold-only color cannot show.")
  }
  if (samples.madeUp !== samples.bold) {
    return result("probe-invalid", "A made-up command changed the bold sample; Test broken.")
  }
  if (samples.target === samples.bold) {
    return result(
      "unsupported",
      "The bold text kept its default color after the command, while plain text stayed unchanged and a made-up command changed nothing.",
    )
  }
  if (samples.after !== samples.plain) {
    return result("unsupported", "The command changed the color of normal text too, not only of bold text.")
  }
  const cleanup =
    samples.restored === samples.bold
      ? ""
      : " The reset did not return the bold sample to its default frame, so later rows may see the set color."
  return result(
    "supported",
    `The bold text kept the color the command set, while plain text stayed unchanged.${cleanup}`,
  )
}

async function osc5BoldColourCapture(
  ctx: TermProbeSource,
  fallback: ProbeCallbackResult,
): Promise<ProbeCallbackResult> {
  const id = "extensions.osc5-special-color"
  const bold = "\x1b[1mX"
  const plain = "X"
  const phases: SameRunPhase[] = [
    { name: "bold", sequence: "", sample: bold },
    { name: "plain", sequence: "", sample: plain },
    { name: "made-up", sequence: "\x1b]9999;terminfo-os5\x07", sample: bold },
    { name: "target", sequence: "\x1b]5;0;rgb:12/34/56\x07", sample: bold, role: "target" },
    // OSC 5;0 survives SGR 0, so the plain sample drawn after the set shows whether non-bold text changed.
    { name: "after", sequence: "", sample: plain },
    { name: "restored", sequence: "\x1b]105;0\x07", sample: bold },
  ]
  const captured = await captureSameRunPhases(
    ctx,
    id,
    1,
    phases,
    (run, note) => notTestedResult(note, { stability: run.stability }),
    (run, digest) => osc5BoldColourResult(run, digest),
  )
  return captured ?? fallback
}

function oscSimpleQueryProbe(
  id: string,
  query: string,
  pattern: RegExp,
  expected: string,
  unmeasuredEffect?: string,
  effectCapture?: (ctx: TermProbeSource, fallback: ProbeCallbackResult) => Promise<ProbeCallbackResult>,
): ProbeDefinition {
  // Silence alone leaves the effect open. A library can explicitly reject the command, or an app can paint it.
  const retainEffectGap = (ctx: LibProbeSource, result: ProbeCallbackResult) => {
    // Ghostty 1.1.0's adapter captures a silent OSC 5 as zero reply bytes, not a fenced silence.
    const zeroReplySilence =
      ctx.runtimeIdentity?.kind === "native" &&
      ctx.runtimeIdentity.engineVersion === "1.1.0" &&
      hasAuditedOscInterfaceAbsence(ctx, "ghostty-native-d2") &&
      (result.response ?? "") === ""
    if (!unmeasuredEffect || (!isFencedSilence(result.observation) && !zeroReplySilence)) return result
    return notTestedResult(unmeasuredEffect, { raw: result.response, replyNote: result.note })
  }
  return {
    ...queryOnly(
      probe(
        id,
        (ctx) => {
          const before = unmeasuredEffect ? reportBeforeTarget(ctx) : undefined
          const outcome = ctx.queryWithSentinelOutcome?.(query, pattern)
          const raw = outcome ? outcome.raw : ctx.feedCapture(query)
          const result = outcome
            ? oscOutcomeResult(outcome, expected)
            : decidedOn({ read: raw }, oscReplyResult(raw, pattern.exec(raw)?.[0] ?? null, expected))
          const zeroGeometry =
            (id === "extensions.osc1337-cellsize" &&
              /^\x1b\]1337;ReportCellSize=0;0\x1b\\(?:\x1b\[\?[0-9]+(?:;[0-9]+)*c)?$/.test(raw)) ||
            (id === "extensions.osc776-cell-size" &&
              /^\x1b\]776;0;0;0\x1b\\(?:\x1b\[\?[0-9]+(?:;[0-9]+)*c)?$/.test(raw))
          if (id === "extensions.osc1337-cellsize" || id === "extensions.osc776-cell-size") {
            // #32476 (NC-R3b + routes-16 row 5): vterm.js 0.13.1 replies 0;0 / 0;0;0 while DA1 answers in the same run.
            if (zeroGeometry && result.observation?.outcome === "inconclusive") {
              if (hasAuditedOscInterfaceAbsence(ctx, "vterm-d2") && sentinelAnswer(raw) !== null) {
                const note =
                  id === "extensions.osc1337-cellsize"
                    ? "vterm.js has no cell pixel-size metrics and replied 0;0 while DA1 answered in the same run"
                    : "vterm.js has no font cell metrics and replied 0;0;0 (0;0) while DA1 answered in the same run"
                return {
                  pass: false,
                  response: raw,
                  note,
                  observation: { outcome: "unsupported", assertionType: "query_reply", note },
                  assertions: [
                    {
                      assertionType: "query_reply" as const,
                      kind: "negative",
                      expected,
                      observed: raw,
                    },
                  ],
                }
              }
              return notTestedResult(NO_SAME_PATH_CONTROL, { query: query, raw })
            }
          }
          const gap = retainEffectGap(ctx, result)
          return gap === result ? result : unhandledOscReportResult(ctx, query, gap, before)
        },
        async (ctx) => {
          const reading = oscOutcomeResult(await ctx.queryWithSentinelOutcome(query, pattern), expected, ctx)
          const silent = retainEffectGap(ctx, reading)
          // A fenced silence is the effect gap: a program can paint this colour without answering. The
          // capture decides it where the run can photograph the sample; otherwise the gap stays open.
          return effectCapture && isFencedSilence(reading.observation) ? effectCapture(ctx, silent) : silent
        },
        "query_reply",
      ),
    ),
    libAssertionType: "query_reply",
    // The effect capture paints and reads a screen region, so it needs the measured grid; without this
    // declaration the collector refuses the first cell read and the row grades Test broken.
    ...(effectCapture ? { termNeedsGeometry: true, wallMs: 45_000 } : {}),
  }
}

/**
 * A Capabilities reply has to list something (#44175): vterm.js 0.17.0 always answers "Capabilities=" with nothing
 * after the equals sign, and any complete frame read Supported. The complete empty reply is the measured negative;
 * the reply itself shows the question got through.
 */
function osc1337CapabilitiesProbe(): ProbeDefinition {
  const expected = "Complete OSC 1337 Capabilities reply that lists at least one capability"
  const base = oscSimpleQueryProbe(
    "extensions.osc1337-capabilities",
    "\x1b]1337;Capabilities\x07",
    /\x1b\]1337;Capabilities=[^\x07\x1b]*(?:\x07|\x1b\\)/,
    expected,
  )
  const { lib, term } = base
  if (!lib || !term) throw new Error(`${base.id} needs both library and live callbacks`)
  const listed = (result: ProbeCallbackResult): ProbeCallbackResult => {
    const frame = result.assertions?.[0]?.observed
    if (result.observation?.outcome !== "supported" || typeof frame !== "string") return result
    if (!/^\x1b\]1337;Capabilities=(?:\x07|\x1b\\)$/.test(frame)) return result
    const note = ["The reply lists no capability", result.observation.note]
      .filter((part): part is string => part !== undefined)
      .join("; ")
    return {
      pass: false,
      ...(result.response !== undefined && { response: result.response }),
      note,
      observation: { outcome: "unsupported", assertionType: "query_reply", note },
      assertions: [{ assertionType: "query_reply" as const, kind: "negative", expected, observed: frame }],
    }
  }
  return { ...base, lib: (ctx) => listed(lib(ctx)), term: async (ctx) => listed(await term(ctx)) }
}

const DEFAULT_COLOUR_RESETS = new Set([104, 110, 111, 112])

function colorResetProbe(id: string, setCode: number, resetCode: number, index?: number): ProbeDefinition["lib"] {
  const hostColorSlot = [4, 10, 11, 12].includes(setCode)
  const highlightColorSlot = setCode === 17 || setCode === 19
  const indexPart = index === undefined ? "" : `${index};`
  const query = `\x1b]${setCode};${indexPart}?\x07`
  const hostInput: HostInputName =
    setCode === 10
      ? "foreground-rgb"
      : setCode === 11
        ? "background-rgb"
        : setCode === 12
          ? "cursor-rgb"
          : "palette-entry-rgb"
  const replyPattern = new RegExp(
    `\\x1b\\]${setCode};${indexPart}(rgb:[0-9a-f]{1,4}/[0-9a-f]{1,4}/[0-9a-f]{1,4})(?:\\x07|\\x1b\\\\)`,
    "i",
  )
  const body = (ctx: LibProbeSource): ProbeCallbackResult => {
    if (index === undefined && [10, 11, 12].includes(setCode) && resetCode === setCode + 100 && ctx.getDefaultColors) {
      type Colors = ReturnType<NonNullable<LibProbeSource["getDefaultColors"]>>
      const slots = ["fg", "bg", "cursor"] as const
      const slot = setCode === 10 ? "fg" : setCode === 11 ? "bg" : "cursor"
      const state: {
        slot: typeof slot
        baseline?: Colors
        seeded?: Colors
        restored?: Colors
        seed?: NonNullable<Colors["fg"]>
        writes: string[]
        errors: string[]
      } = { slot, writes: [], errors: [] }
      const readColors = ctx.getDefaultColors.bind(ctx)
      const read = (): { colors: Colors } | { error: string } => {
        try {
          const colors = readColors()
          if (typeof colors !== "object" || colors === null) {
            throw new Error("default colors must report all three slots")
          }
          for (const key of slots) {
            const color = colors[key]
            if (
              color !== null &&
              (typeof color !== "object" ||
                !color ||
                ![color.r, color.g, color.b].every(
                  (channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255,
                ))
            ) {
              throw new Error(`default colors ${key} must be RGB or null`)
            }
          }
          return { colors: globalThis.structuredClone(colors) }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          state.errors.push(message)
          return { error: message }
        }
      }
      const review = (reason: string) => colorReadbackReviewResult(`OSC ${resetCode}: ${reason}`, state)
      const baselineRead = read()
      if ("error" in baselineRead) return review("default-color baseline could not be read")
      const baseline = (state.baseline = baselineRead.colors)
      const equal = (a: Colors["fg"], b: Colors["fg"]) => (a === null || b === null ? a === b : sameRgbCells(a, b))
      const first = { r: 170, g: 187, b: 204 }
      state.seed = equal(baseline[slot], first) ? { r: 18, g: 52, b: 86 } : first
      const write = (bytes: string) => {
        state.writes.push(bytes)
        ctx.feed(bytes)
      }
      const seedRgb = [state.seed.r, state.seed.g, state.seed.b]
        .map((channel) => channel.toString(16).padStart(2, "0"))
        .join("/")
      write(`\x1b]${setCode};rgb:${seedRgb}\x07`)
      const seededRead = read()
      if ("colors" in seededRead) state.seeded = seededRead.colors
      write(`\x1b]${resetCode}\x07`)
      const restoredRead = read()
      if ("colors" in restoredRead) state.restored = restoredRead.colors
      const { seeded, restored } = state
      if (!seeded || !restored) return review("seeded or restored default colors could not be read")
      if (!equal(seeded[slot], state.seed)) return review("distinct seed was not verified")
      if (
        slots.some(
          (key) => key !== slot && (!equal(seeded[key], baseline[key]) || !equal(restored[key], baseline[key])),
        )
      ) {
        return review("a non-target default-color slot moved")
      }
      const expected = `OSC ${resetCode} restores the measured ${slot} default after a verified distinct seed`
      if (equal(restored[slot], baseline[slot])) return parserStateResult(true, expected, state)
      if (equal(restored[slot], state.seed)) return parserStateResult(false, expected, state)
      return review("reset produced neither the baseline nor the verified seed")
    }
    let silence: ProbeCallbackResult | null = null
    let initialSentinel: TerminalQueryOutcome | undefined
    if (ctx.queryWithSentinelOutcome) {
      initialSentinel = ctx.queryWithSentinelOutcome(query, replyPattern)
      silence = sentinelSilenceResult(initialSentinel, `Complete OSC ${setCode} color reply`)
      if (silence && !hostColorSlot && !highlightColorSlot) {
        return noColorSetupResult(
          ctx,
          `\x1b]${resetCode}\x07`,
          setCode,
          initialSentinel,
          colorReadbackReviewResult(
            `Open: the colour query (OSC ${setCode}) got no answer, though the reply control came back. The query is silent and the reset itself stays unseen`,
            { query, initialSentinel },
          ),
        )
      }
    }
    const originalRaw = silence ? "" : ctx.feedCapture(query)
    const original = replyPattern.exec(originalRaw)?.[1]
    if (!original) {
      if (highlightColorSlot) {
        if (originalRaw === "" && !silence) {
          return notTestedResult(NO_SAME_PATH_CONTROL, { query, originalRaw, initialSentinel })
        }
        // An unanswered initial colour query is a missing prerequisite reading: PROBE TODO. Bytes that arrived but do
        // not parse are data the probe cannot trust: PROBE INVALID (@cto 0db5ad54 refined rule 4, #32246).
        const note = `OSC ${setCode} initial highlight colour was not read back, so OSC ${resetCode} cannot be compared with it`
        if (originalRaw === "" && initialSentinel?.reason === "sentinel") {
          return noColorSetupResult(ctx, `\x1b]${resetCode}\x07`, setCode, initialSentinel, {
            pass: false,
            response: JSON.stringify({ query, originalRaw, initialSentinel }),
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `Open: the highlight-colour query (OSC ${setCode}) got no reply, though the control did. A silent highlight query says nothing about whether the reset works.`,
              },
            ],
          })
        }
        return {
          pass: false,
          note: undefined,
          response: JSON.stringify({ query, originalRaw, initialSentinel }),
          tests: [
            {
              id: "criterion",
              status: originalRaw === "" ? "probe-todo" : "probe-invalid",
              reason: note,
            },
          ],
        }
      }
      if (originalRaw === "") {
        if (!hostColorSlot) {
          if (
            index === undefined &&
            (setCode === 13 || setCode === 14) &&
            resetCode === setCode + 100 &&
            ctx.getDefaultColors
          ) {
            return notTestedResult(
              `Open: our test cannot read the mouse pointer colour (OSC ${setCode}). On this library it can only read text, background and cursor colours.`,
              { query, originalRaw, defaultColors: ctx.getDefaultColors() },
            )
          }
          return colorReadbackReviewResult(
            `OSC ${setCode} colour query before OSC ${resetCode} answered nothing, so the reset effect cannot be read back`,
            { query, originalRaw },
          )
        }
        const answer = (result: ProbeCallbackResult) =>
          observedHostCause(ctx, result, "color-request", hostInput, query, true)
        const controls: { write: string; response: string }[] = []
        // Capture-only sources cannot provide the additional cell witness; keep their existing query criterion.
        const indexed = setCode === 4 && resetCode === 104 && index === 0 && typeof ctx.getCell === "function"
        type Cell = ReturnType<LibProbeSource["getCell"]>
        const cells = {
          writes: [] as string[],
          before: null as Cell | null,
          seeded: null as Cell | null,
          same: null as Cell | null,
          fresh: null as Cell | null,
        }
        const paint = (col: number, char: string) => {
          const write = `\x1b[1;${col + 1}H\x1b[38;5;0m${char}\x1b[0m`
          cells.writes.push(write)
          ctx.feed(write)
          return globalThis.structuredClone(ctx.getCell(0, col))
        }
        if (indexed) cells.before = paint(0, "D")
        const reset = `\x1b]${resetCode}${index === undefined ? "" : `;${index}`}\x07`
        const alacrittyReset =
          ctx.backendName === "alacritty" &&
          index === undefined &&
          [10, 11, 12].includes(setCode) &&
          resetCode === setCode + 100 &&
          hasAuditedOscInterfaceAbsence(ctx)
        let unknownRaw: string | undefined
        const capture = (write: string) => {
          const response = ctx.feedCapture(write)
          controls.push({ write, response })
          const read = write === query ? replyPattern.exec(response)?.[1] : undefined
          if (alacrittyReset && unknownRaw === undefined && read && sameRgbText(read, seededCurrentColor)) {
            const unknown = "\x1b]7110\x07"
            controls.push({ write: unknown, response: ctx.feedCapture(unknown) })
            unknownRaw = ctx.feedCapture(query)
            controls.push({ write: query, response: unknownRaw })
          }
          if (indexed && write === `\x1b]4;0;${seededCurrentColor}\x07`) cells.seeded = paint(1, "S")
          if (indexed && write === reset) {
            cells.same = globalThis.structuredClone(ctx.getCell(0, 1))
            cells.fresh = paint(2, "F")
          }
          return response
        }
        const { control, resetRaw } = seedColorReadbackAndReset(
          capture,
          `${setCode}${index === undefined ? "" : `;${index}`}`,
          replyPattern,
          reset,
        )
        const restoredRaw = capture(query)
        const state = { query, originalRaw, controls, ...(indexed && { cells }), ...(silence && { initialSentinel }) }
        const response = JSON.stringify(state)
        const rgb = (cell: Cell | null, char: string) =>
          cell?.char === char &&
          cell.fg &&
          [cell.fg.r, cell.fg.g, cell.fg.b].every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
            ? cell.fg
            : null
        const before = rgb(cells.before, "D"),
          seeded = rgb(cells.seeded, "S")
        const same = rgb(cells.same, "S"),
          fresh = rgb(cells.fresh, "F")
        const seed = { r: 170, g: 187, b: 204 }
        const restored = replyPattern.exec(restoredRaw)?.[1]
        // On @xterm/headless, the per-instance palette array mirrors _core._inputHandler.onColor
        // events, so OSC 4 grades the engine-delivered (index, rgb) event and OSC 104 grades the
        // typed restore event rather than the restored default value, which is ours (#31735, @cto 863bef67).
        if (indexed && before && seeded && !sameRgbCells(before, seed) && sameRgbCells(seeded, seed)) {
          if (
            same &&
            fresh &&
            sameRgbCells(fresh, before) &&
            !(restored && sameRgbText(restored, seededCurrentColor))
          ) {
            return answer(
              parserStateResult(
                true,
                "OSC 104 restores palette index 0 for a fresh indexed cell",
                state,
                sameRgbCells(same, before)
                  ? "Indexed colour resolved at read"
                  : sameRgbCells(same, seed)
                    ? "Cell RGB resolved at paint; fresh cell proves reset"
                    : "Stored cell RGB differs from default and seed; fresh cell proves reset",
              ),
            )
          }
          if (same && fresh && sameRgbCells(fresh, seed) && sameRgbCells(same, seed)) {
            return answer(
              parserStateResult(
                false,
                "OSC 104 restores palette index 0 for a fresh indexed cell",
                state,
                "Verified seed remains in the fresh cell after reset",
              ),
            )
          }
          return answer(
            colorReadbackReviewResult("OSC 104 post-reset indexed readings are missing or contradictory", state),
          )
        }
        if (control.verified && resetRaw === "" && restoredRaw === "") {
          const unknown = unknownRaw === undefined ? undefined : replyPattern.exec(unknownRaw)?.[1]
          if (alacrittyReset && unknown && sameRgbText(unknown, seededCurrentColor)) {
            return answer(
              parserStateResult(
                true,
                `OSC ${resetCode} restores the initial silent default after a verified seed; unknown OSC 7110 preserves the seed`,
                state,
                undefined,
                undefined,
                "query_reply",
              ),
            )
          }
          return answer(
            colorReadbackReviewResult(
              `Open: setting a colour worked, but our adapter cannot read back the default after the reset (OSC ${resetCode}), leaving the reset itself unseen`,
              state,
            ),
          )
        }
        if (control.verified && restored && sameRgbText(restored, seededCurrentColor)) {
          return answer({
            pass: false,
            response,
            observation: { outcome: "unsupported", assertionType: "query_reply" },
            assertions: [
              {
                assertionType: "query_reply",
                kind: "negative",
                expected: `OSC ${resetCode} changes the verified seeded colour back to its default`,
                observed: response,
              },
            ],
          })
        }
        if (silence) {
          // A verified control established a live path, so the initial silence no longer decides (@cto 758ee3b5).
          if (control.verified) {
            return answer(
              colorReadbackReviewResult(
                `OSC ${resetCode}: reset produced neither the baseline nor the verified seed`,
                state,
              ),
            )
          }
          return answer(
            index === undefined
              ? noColorSetupResult(
                  ctx,
                  reset,
                  setCode,
                  initialSentinel,
                  colorReadbackReviewResult(
                    `Open: the colour query (OSC ${setCode}) did not confirm the colour we set, leaving the reset (OSC ${resetCode}) with no verified setup`,
                    state,
                  ),
                )
              : colorReadbackReviewResult(
                  `Open: the colour query (OSC ${setCode}) did not confirm the colour we set, leaving the reset (OSC ${resetCode}) with no verified setup`,
                  state,
                ),
          )
        }
        if (control.setterRaw === "" && control.seededRaw === "" && resetRaw === "" && restoredRaw === "") {
          return answer(
            colorReadbackReviewResult(
              `Open: the colour query (OSC ${setCode}) got no answer before or after we set a colour, and no reply control worked in this test. The reset stays unseen`,
              state,
            ),
          )
        }
        return answer({
          ...oscReplyResult(originalRaw, null, `OSC ${setCode} color before reset`),
          response,
        })
      }
      return oscReplyResult(originalRaw, null, `OSC ${setCode} color before reset`)
    }
    const requested = probeForeground(original)
    let mustReset = false
    let primary: { error: unknown } | undefined
    try {
      mustReset = true
      ctx.feed(`\x1b]${setCode};${indexPart}${requested}\x07`)
      const changedRaw = ctx.feedCapture(query)
      const changed = replyPattern.exec(changedRaw)?.[1]
      const reset = `\x1b]${resetCode}${index === undefined ? "" : `;${index}`}\x07`
      ctx.feed(reset)
      mustReset = false
      const restoredRaw = ctx.feedCapture(query)
      const restored = replyPattern.exec(restoredRaw)?.[1]
      const state = { originalRaw, changedRaw, restoredRaw }
      const response = JSON.stringify(state)
      if (!changed || !restored) {
        return {
          pass: false,
          response,
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "query_reply",
            note: "Color mutation or readback control was not established",
          },
        }
      }
      if (!sameRgbText(changed, requested)) {
        // A library's own colour state answered both reads, so an unchanged read is the set being ignored.
        return highlightColorSlot ? colourNotChangedFirstResult(response) : colourSetIgnoredResult(response, true)
      }
      const pass = sameRgbText(restored, original)
      if (!pass && DEFAULT_COLOUR_RESETS.has(resetCode) && !sameRgbText(restored, changed)) {
        return colorReadbackReviewResult(
          `OSC ${resetCode} produced a third colour that could be the configured default`,
          state,
        )
      }
      return {
        pass,
        response,
        observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
        assertions: [
          {
            assertionType: "query_reply" as const,
            kind: pass ? "positive" : "negative",
            expected: `OSC ${resetCode} restores the prior OSC ${setCode} color after a verified change`,
            observed: response,
            [DECIDED_ON]: { sent: reset, read: restoredRaw },
          },
        ],
      }
    } catch (error) {
      primary = { error }
      throw error
    } finally {
      if (mustReset || highlightColorSlot) {
        try {
          ctx.feed(
            highlightColorSlot
              ? `\x1b]${setCode};${original}\x07`
              : `\x1b]${resetCode}${index === undefined ? "" : `;${index}`}\x07`,
          )
        } catch (cleanup) {
          if (primary) {
            const message = primary.error instanceof Error ? primary.error.message : String(primary.error)
            throw new AggregateError([primary.error, cleanup], `${message}; colour reset cleanup failed`, {
              cause: primary.error,
            })
          }
          throw cleanup
        }
      }
    }
  }
  return (ctx) => {
    const result = body(ctx)
    // Case 1 names the ledger's eight colour-reset cells (2a adds 104, 110, 111, 112); every other reset keeps its own body.
    if (isDeclaredUntestable(result) || !UNHANDLED_REPORT_COLOUR_RESETS.includes(String(resetCode))) return result
    const reset = `\x1b]${resetCode}${index === undefined ? "" : `;${index}`}\x07`
    return unhandledOscReportResult(ctx, reset, result)
  }
}

const foregroundQuery = "\x1b]10;?\x07"
const foregroundReply = /\x1b\]10;(rgb:[a-f\d]{1,4}\/[a-f\d]{1,4}\/[a-f\d]{1,4})(?:\x07|\x1b\\)/i
const colorPush = "\x1b]30001\x1b\\"
const colorPop = "\x1b]30101\x1b\\"

function foregroundValue(response: string): string | null {
  return foregroundReply.exec(response)?.[1] ?? null
}

/**
 * A reset row whose own set step never changed the colour. Two readings, and the run decides which one it earned:
 * when this run's own controls prove the set was ignored, the program does not let programs change the colour at
 * all, so the reset itself is untested (no setup) and says there is nothing to reset. A query-only arm that merely
 * saw the colour stay put cannot tell whether the program changed what it draws, so it stays To do. Neither
 * sentence is decided from another run's result, and neither grades the reset Unsupported: only a change that
 * demonstrably worked and did not come back is Unsupported.
 */
export const NO_COLOUR_TO_RESET = "This terminal doesn't let programs change this color, so there is nothing to reset."
export const NO_COLOUR_TO_RESET_LIBRARY =
  "This library doesn't let programs change this color, so there is nothing to reset."
export const COLOUR_NOT_CHANGED_FIRST =
  "The test couldn't change the color first, so this run doesn't show whether the reset works."

/** The same-run controls saw the set ignored: there is no colour change for the reset to undo. */
function colourSetIgnoredResult(response: string, library: boolean): ProbeCallbackResult {
  return declaredUntestableResult(library ? NO_COLOUR_TO_RESET_LIBRARY : NO_COLOUR_TO_RESET, { response })
}

/** The run never saw the set take: the reset stays open rather than graded on a setup that did nothing. */
function colourNotChangedFirstResult(response: string): ProbeCallbackResult {
  return {
    pass: false,
    response,
    tests: [{ id: "criterion", status: "probe-todo", reason: COLOUR_NOT_CHANGED_FIRST }],
  }
}

const UNDECIDED_COLOR_PICTURE_NOTE =
  "The picture check did not settle this color; the result stays on the app's answer."

/**
 * #34529 Piece 130: after a positive query reply, only a picture check that decides
 * (`supported` or `unsupported` with `assertionType: "screenshot"`) changes the result.
 * Any undecided picture keeps the app's query-reply Supported result, preserves the
 * captured pictures in the callback record, and notes in one plain sentence that the
 * picture did not settle it so cards never claim a screenshot.
 */
function keepReplyWhenPictureUndecided(
  fallback: ProbeCallbackResult,
  pictureResult: ProbeCallbackResult,
  capturedFrames: readonly ObservationFrame[],
): ProbeCallbackResult {
  if (
    fallback.pass !== true ||
    fallback.notTested !== undefined ||
    fallback.observation === undefined ||
    fallback.observation.outcome !== "supported" ||
    fallback.observation.assertionType !== "query_reply"
  ) {
    return pictureResult
  }
  const outcome = pictureResult.observation?.outcome
  if (pictureResult.observation?.assertionType === "screenshot" && (outcome === "supported" || outcome === "unsupported")) {
    return pictureResult
  }
  const pictureFrames =
    capturedFrames.length > 0 ? [...capturedFrames] : [...(pictureResult.observation?.frames ?? [])]
  const pictureReason =
    pictureResult === fallback
      ? "The color picture check returned no decided screenshot."
      : (pictureResult.observation?.note ?? pictureResult.note ?? pictureResult.tests?.find((t) => t.reason)?.reason)
  const response = JSON.stringify({
    initial: fallback.response,
    pictureUndecided: UNDECIDED_COLOR_PICTURE_NOTE,
    pictureOutcome:
      pictureResult === fallback ? "undecided" : (outcome ?? pictureResult.tests?.[0]?.status ?? "undecided"),
    ...(pictureReason !== undefined && { pictureReason }),
    ...(pictureFrames.length > 0 && { pictureFrames }),
    ...(pictureResult !== fallback && pictureResult.response !== undefined && { pictureResponse: pictureResult.response }),
  })
  return {
    ...fallback,
    pass: true,
    note: UNDECIDED_COLOR_PICTURE_NOTE,
    response,
    observation: {
      outcome: "supported",
      assertionType: "query_reply",
      note: UNDECIDED_COLOR_PICTURE_NOTE,
      ...(fallback.observation.host !== undefined && { host: fallback.observation.host }),
    },
  }
}

/**
 * #34529 Piece 130: confirm colour query/reset replies with screenshots whenever a calibrated pixel
 * capture adapter and verified disposable terminal ownership are both present.
 */
function canVerifyColourByPicture(ctx: TermProbeSource): boolean {
  return (
    ctx.capture !== undefined &&
    ctx.captureKind !== "text-cells" &&
    ctx.disposableTerminal === true &&
    ctx.captureGeometry?.geometry !== undefined
  )
}

/**
 * #44175 B2 / #45888 Piece 122 pt 1 / #34529 Piece 130: Query-first rule for OSC 10, OSC 11 and OSC 12.
 * Supported requires an actual RGB reply to `?` — either on the first query, or after seeding a known colour
 * (for terminals like Alacritty that stay silent until a colour is set). When a calibrated pixel capture
 * adapter and disposable terminal ownership are present, a positive reply is then verified by picture so a
 * Yes rests on visible screen pixels rather than the app's answer alone.
 */
async function oscColorQueryApp(
  ctx: TermProbeSource,
  oscCode: 10 | 11 | 12,
  query: string,
  pattern: RegExp,
  expected: string,
): Promise<ProbeCallbackResult> {
  const verifyPicture = (result: ProbeCallbackResult, restoreColor?: string) => {
    if (result.observation?.outcome !== "supported" || !canVerifyColourByPicture(ctx)) return result
    return oscCode === 12
      ? cursorColorSetupAppCapture(ctx, result, "extensions.osc12-cursor-color", restoreColor)
      : colorSetupAppCapture(
          ctx,
          oscCode === 10 ? "extensions.osc10-fg-color" : "extensions.osc11-bg-color",
          oscCode,
          oscCode + 100,
          `\x1b]${oscCode + 100}\x07`,
          result,
          false,
          undefined,
          { mode: "set", ...(restoreColor && { restoreColor }) },
        )
  }
  const first = await ctx.queryWithSentinelOutcome(query, pattern)
  // Handed on by the multiplexer and answered with the color this run gave the terminal around it: the log
  // then shows whether the question got there (@cpo/term f649c457).
  if (oscCode === 11) {
    const handedOn = ctx.outerCommandLog === true && passedOnReply(ctx, first) !== null
    const answered = /rgb:([0-9a-f/]+)/i.exec(replyFrame(first) ?? "")?.[1]?.toLowerCase()
    if (handedOn && ctx.outerBackground !== undefined && answered === ctx.outerBackground.toLowerCase()) {
      writeMuxOuterControls(ctx)
      return waitingForOuterLog(MUX_BACKGROUND_ROW, { reply: first.raw, startedWith: ctx.outerBackground })
    }
  }
  if (first.match) {
    const matchedRgb = /rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4}/i.exec(first.match[0])?.[0]
    return verifyPicture(oscOutcomeResult(first, expected, ctx), matchedRgb)
  }
  const silence = sentinelSilenceResult(first, expected)
  if (!silence) return oscOutcomeResult(first, expected, ctx)
  if (ctx.disposableTerminal !== true) {
    return colorReadbackReviewResult(
      `Open: OSC ${oscCode} stayed silent on the first query; we don't change your colors to find out`,
      { initial: first.raw },
    )
  }
  const seed = "rgb:12/34/56"
  const reset = `\x1b]${oscCode + 100}\x07`
  let resetSent = false
  const sendReset = () => {
    if (resetSent) return
    resetSent = true
    ctx.write(reset)
  }
  ctx.write(`\x1b]${oscCode};${seed}\x07`)
  let seededResult: ProbeCallbackResult
  try {
    const after = await ctx.queryWithSentinelOutcome(query, pattern)
    const passedOn = passedOnReply(ctx, after)
    if (passedOn) return passedOn
    // The OSC reply pattern has no capture group; read the colour out of the whole matched reply (@dev/3 fbaa6ebc).
    const colour = after.match
      ? /rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4}/i.exec(after.match[0])?.[0]
      : undefined
    if (!colour || !sameRgbText(colour, seed)) {
      if (oscCode === 12 && after.reason === "sentinel" && ctx.outerCommandLog === true) {
        sendReset()
        writeMuxOuterControls(ctx)
        return waitingForOuterLog(MUX_CURSOR_COLOR_ROW, { initial: first.raw, set: after.raw })
      }
      if (after.match) {
        return colorReadbackReviewResult(
          `OSC ${oscCode} answered ${colour ?? "an unreadable colour"} instead of the seeded ${seed}`,
          { initial: first.raw, set: after.raw },
        )
      }
      const afterSilence = sentinelSilenceResult(after, expected)
      if (afterSilence) {
        return {
          ...afterSilence,
          response: JSON.stringify({ initial: first.raw, set: after.raw }),
        }
      }
      return oscOutcomeResult(after, expected, ctx)
    }
    seededResult = {
      pass: true,
      response: JSON.stringify({ initial: first.raw, set: after.raw }),
      observation: {
        outcome: "supported",
        assertionType: "query_reply",
        note: `Answers OSC ${oscCode} once a colour is set; the starting colour is not reported`,
      },
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "positive" as const,
          expected: `OSC ${oscCode} reports ${seed} after a colour is set`,
          observed: after.raw,
        },
      ],
    }
  } finally {
    sendReset()
  }
  return verifyPicture(seededResult)
}

function sameRgbText(left: string, right: string): boolean {
  const channels = (color: string) =>
    color
      .slice(4)
      .split("/")
      .map((channel) => Math.round((parseInt(channel, 16) / (16 ** channel.length - 1)) * 65535))
  const actual = channels(left)
  const expected = channels(right)
  return actual.every((channel, index) => channel === expected[index])
}

function probeForeground(before: string): string {
  return sameRgbText(before, "rgb:aa/bb/cc") ? "rgb:12/34/56" : "rgb:aa/bb/cc"
}

/**
 * #44175 (conhost, @cpo/term): palette entry 0 is the console's own window background, and its OSC 104 does not put
 * a background back, so a set on 0 repaints every later frame of the run. The capture fixture seeds an entry no
 * program uses and resets that same entry, so the painted sample still proves the set without touching entry 0.
 */
const PALETTE_SAMPLE_INDEX = 240

/** The two pictures of a region decision: its first frame, and the one after its edit. */
function regionDigests(result: ProbeCallbackResult | null): { seed?: string; after?: string } {
  return (JSON.parse(result?.response ?? "null") as { seed?: string; after?: string } | null) ?? {}
}

/**
 * #44175 (@cto 54745d85): a colour reset decided by pictures of the same cells in one run. `before` is the sample
 * ahead of the set, `set` the sample in the test colour, `after` the sample painted again behind the reset: a
 * terminal that keeps the colour in cells it already drew would look unreset in old text. Back to `before` is
 * Supported, exactly `set` is Unsupported, anything else decides nothing. The caller has proved the set visible and
 * the made-up OSC inert, and passes only pictures its own controls accepted. `laterText` is the crop of cells
 * that stay empty until the reset is sent. Inside a multiplexer the terminal around
 * it can be the one that took the colour, so a colour that stays decides nothing there. A colour that goes is Supported
 * for OSC 104, whoever put it back: `madeUp`, the sample behind a made-up command, still shows the set colour, and the
 * last picture has the later text (@cpo/term 7522f0bd).
 */
function resetPictureResult(
  ctx: Pick<TermProbeSource, "insideMultiplexer">,
  resetCode: number,
  pictures: {
    before?: string | undefined
    set?: string | undefined
    after?: string | undefined
    madeUp?: string | undefined
  },
  laterText: { set: string | undefined; after: string | undefined },
  evidence: { response: string; screenshotRef: string | undefined; frames: ObservationFrame[] },
): ProbeCallbackResult | null {
  const { before, set, after } = pictures
  if (!before || !set || !after || before === set) return null
  if (after !== before && after !== set) return null
  const pass = after === before
  // An old picture that came late would look like a No. Text written behind the reset shows that this one is new.
  const fresh = laterText.set && laterText.after && laterText.set !== laterText.after
  if (!pass && !fresh) return null
  if (ctx.insideMultiplexer && !(pass && fresh && pictures.madeUp === set)) return null
  const note = pass
    ? `OSC ${resetCode} put the picture back to the one from before the colour was set`
    : `OSC ${resetCode} left the set colour in place: the picture after it is exactly the one with the colour set`
  return {
    pass,
    note,
    response: evidence.response,
    tests: [{ id: "reset", status: pass ? "supported" : "unsupported", assertionRefs: [0] }],
    assertions: [
      {
        assertionType: "screenshot",
        kind: pass ? "positive" : "negative",
        expected: `The picture after OSC ${resetCode} matches the one from before the colour was provably set`,
        observed: evidence.response,
      },
    ],
    observation: {
      outcome: pass ? "supported" : "unsupported",
      assertionType: "screenshot",
      ...(evidence.screenshotRef !== undefined && { screenshotRef: evidence.screenshotRef }),
      frames: evidence.frames,
      note,
    },
  }
}

/** Empty in every picture up to the reset, and written right behind it. */
const LATER_TEXT_CELLS = { top: 5, left: 2, bottom: 5, right: 4 }
const LATER_TEXT = `\x1b[${LATER_TEXT_CELLS.top};${LATER_TEXT_CELLS.left}HNEW`

const picture = (result: ProbeCallbackResult | null, label: string) =>
  result?.observation?.frames?.find((frame) => frame.label.endsWith(`: ${label}`))
const laterTextIn = (frame: ObservationFrame | undefined) =>
  frame && "controlRegionDigest" in frame ? frame.controlRegionDigest : undefined

/** Original App colour rows: query silence is only the prerequisite, never the no-setup proof. */
async function colorSetupAppCapture(
  ctx: TermProbeSource,
  id: string,
  setCode: number,
  resetCode: number,
  reset: string,
  fallback: ProbeCallbackResult,
  /** The row's own query exchange already set the text colour, and its reply cannot show whether that landed. */
  textColourSet = false,
  stack?: "push" | "pop",
  options?: { readonly mode?: "reset" | "set"; readonly restoreColor?: string },
): Promise<ProbeCallbackResult> {
  if (!ctx.capture) raiseRefusedCapture(ctx, `${id}: the colour set needs a picture`)
  if (!ctx.capture || ctx.captureKind === "text-cells") return fallback
  const setOnly = options?.mode === "set"
  const palette = setCode === 4
  const kittyFg = setCode === 21
  const index = palette ? `${PALETTE_SAMPLE_INDEX};` : ""
  const writeSet = (rgb: string) => (kittyFg ? `\x1b]21;foreground=${rgb}\x1b\\` : `\x1b]${setCode};${index}${rgb}\x07`)
  // Match the same-run stack crop so the starting sample rules out a pop to the default.
  const left = stack ? 3 : 2
  const at = `\x1b[0m\x1b[3;${left}H`
  const paint = `${at}${palette ? `\x1b[38;5;${PALETTE_SAMPLE_INDEX}m` : ""}XX\x1b[0m`
  const background = setCode === 11
  const expected = `${at}\x1b[${background ? "48;2;18;52;86" : "38;5;12"}mXX\x1b[0m`
  const restoreSeq =
    !palette && options?.restoreColor
      ? kittyFg
        ? `\x1b]21;foreground=${options.restoreColor}\x1b\\`
        : `\x1b]${setCode};${options.restoreColor}\x07`
      : ""
  // The row's own reset names entry 0; this fixture resets the entry it seeded, and no other.
  const baseReset = palette ? `\x1b]${resetCode};${PALETTE_SAMPLE_INDEX}\x07` : reset
  const cleanup = setOnly && restoreSeq ? `${restoreSeq}${baseReset}` : baseReset
  const spec = {
    region: { top: 3, left, bottom: 3, right: left + 1 },
    sentinel: { row: 1, col: 1 },
    cursorRow: 2,
    seed: paint,
    expected,
    cleanup,
    timeoutMs: 5000,
    controlCells: LATER_TEXT_CELLS,
    ...(background && { otherBackground: [18, 52, 86] as const }),
  }
  // The same independent SGR contrast must distinguish both the unknown control and the setter.
  const unknown = { ...spec, edit: `\x1b]7110;rgb:12/34/56\x07${paint}` }
  let control: ProbeCallbackResult | null = null
  const captured: ProbeCallbackResult[] = []
  const track = (res: ProbeCallbackResult | null): ProbeCallbackResult | null => {
    if (res) captured.push(res)
    return res
  }
  let setupTried = false
  let usedFallbackColour = false
  // The first picture shows the starting colour only if this row's own exchange has not already set and reset it.
  const startsUntouched = !textColourSet
  // The setup capture ends with the reset, so this sample is painted behind it; one capture serves both readers.
  let repainted: Promise<ProbeCallbackResult | null> | undefined
  const paintAgain = () =>
    (repainted ??= captureRegionCallbackResult(
      ctx,
      id,
      {
        ...unknown,
        seed: `${paint}${LATER_TEXT}`,
        // On a background that stayed set, a sample in that color would show nothing.
        ...(background && {
          expected: usedFallbackColour ? `${at}\x1b[48;2;18;52;86mXX\x1b[0m` : `${at}\x1b[48;2;192;64;32mXX\x1b[0m`,
          otherBackground: usedFallbackColour ? ([192, 64, 32] as const) : ([18, 52, 86] as const),
        }),
      },
      true,
    ))
  /**
   * #44175 (Alacritty on Windows, run 1262eb02): OSC 110 left the default text on this fixture's colour, and both
   * colour-stack rows after it painted in it. No reply shows that here, so the same default-text sample is painted
   * again and must match the one from before the set.
   */
  const proveTextColourBack = async () => {
    let cause = "no picture shows default text from before the colour was set"
    try {
      const before = setupTried ? regionDigests(control).seed : undefined
      if (before !== undefined) {
        if (regionDigests(await paintAgain()).seed === before) return
        cause = "the picture of default text differs from the one taken before the colour was set"
      }
    } catch (error) {
      cause = `the picture of default text failed: ${error instanceof Error ? error.message : String(error)}`
    }
    const reason = `${id} set the ${background ? "background" : "text"} color and could not show that it was put back: ${cause}`
    if (!ctx.refuseLaterCaptures) throw colourRestoreRefused(reason)
    ctx.refuseLaterCaptures(reason)
  }
  const didSetupChange = (res: ProbeCallbackResult | null) => {
    const thirdColour =
      res?.observation?.outcome === "unsupported" &&
      (res.observation.note ?? "").includes("the target paints a third colour")
    const changed =
      res?.observation?.outcome === "supported" ||
      thirdColour ||
      (res?.observation?.outcome === "inconclusive" && (res.observation.note ?? "").includes(THIRD_DISTINCT_FRAME))
    const ignored = res?.observation?.outcome === "unsupported" && !thirdColour
    return { changed, ignored }
  }
  try {
    const raw = await (async (): Promise<ProbeCallbackResult> => {
      let setup: ProbeCallbackResult | null = null
      let setup2: ProbeCallbackResult | null = null
      let madeUp: ProbeCallbackResult | null = null
      let again: ProbeCallbackResult | null = null
      control = track(await captureRegionCallbackResult(ctx, id, unknown, true))
      if (control?.observation?.outcome === "supported") {
        return {
          pass: false,
          response: JSON.stringify({ initial: fallback.response, control }),
          tests: [
            {
              id: "criterion",
              status: "probe-invalid",
              reason:
                "Made-up OSC colour control changed the sample into the reference; this run cannot qualify colour setup",
            },
          ],
        }
      }
      if (control?.observation?.outcome !== "unsupported") {
        return control ?? fallback
      }
      setupTried = true
      textColourSet ||= !palette
      setup = track(
        await captureRegionCallbackResult(
          ctx,
          id,
          {
            ...spec,
            edit: `${writeSet("rgb:12/34/56")}${paint}`,
          },
          true,
        ),
      )
      const firstCheck = didSetupChange(setup)
      let activeSetup = setup
      let activeColour = "rgb:12/34/56"
      let setterChanged = firstCheck.changed
      if (firstCheck.ignored) {
        // #34529 Piece 130: if the starting colour already happened to be #123456, try a distinct second colour
        // (#c04020) before concluding that OSC set had no visual effect on screen.
        setup2 = track(
          await captureRegionCallbackResult(
            ctx,
            id,
            {
              ...spec,
              ...(background && {
                expected: `${at}\x1b[48;2;192;64;32mXX\x1b[0m`,
                otherBackground: [192, 64, 32] as const,
              }),
              edit: `${writeSet("rgb:c0/40/20")}${paint}`,
            },
            true,
          ),
        )
        const secondCheck = didSetupChange(setup2)
        if (secondCheck.changed) {
          usedFallbackColour = true
          activeSetup = setup2
          activeColour = "rgb:c0/40/20"
          setterChanged = true
        } else if (secondCheck.ignored) {
          // The made-up OSC control stayed stable and the SGR reference painted distinctly, so the painted cells
          // prove neither test colour changed the sample on screen.
          textColourSet = false
          if (setOnly) {
            const label = palette ? `palette entry ${PALETTE_SAMPLE_INDEX}` : background ? "background" : "text"
            const subject = ctx.insideMultiplexer ? "The multiplexer" : "The terminal"
            const note = `${subject} answered OSC ${setCode}, but pictures showed neither #123456 nor #c04020 changed the painted ${label} cells while the SGR reference did.`
            const response = JSON.stringify({ setCode, initial: fallback.response, control, setup, setup2 })
            return {
              pass: false,
              note,
              response,
              tests: [{ id: "color", status: "unsupported", assertionRefs: [0] }],
              assertions: [
                {
                  assertionType: "screenshot",
                  kind: "negative",
                  expected: `OSC ${setCode} changes the painted ${label} cells on screen`,
                  observed: response,
                },
              ],
              observation: {
                outcome: "unsupported",
                assertionType: "screenshot",
                ...(setup2?.observation?.screenshotRef !== undefined && {
                  screenshotRef: setup2.observation.screenshotRef,
                }),
                frames: [control, setup, setup2].flatMap((result) => result?.observation?.frames ?? []),
                note,
              },
            }
          }
          return colourSetIgnoredResult(
            JSON.stringify({ resetCode, initial: fallback.response, control, setup, setup2 }),
            false,
          )
        } else {
          return setup2 ?? fallback
        }
      }
      if (!setterChanged) return setup ?? fallback
      if (setOnly) {
        const label = palette ? `palette entry ${PALETTE_SAMPLE_INDEX}` : background ? "background" : "text"
        const note = `OSC ${setCode} changed the painted ${label} cells on screen; the made-up command changed nothing.`
        const response = JSON.stringify({
          setCode,
          initial: fallback.response,
          control,
          setup,
          ...(setup2 && { setup2 }),
        })
        return {
          pass: true,
          note,
          response,
          tests: [{ id: "color", status: "supported", assertionRefs: [0] }],
          assertions: [
            {
              assertionType: "screenshot",
              kind: "positive",
              expected: `OSC ${setCode} changes the painted ${label} cells on screen`,
              observed: response,
            },
          ],
          observation: {
            outcome: "supported",
            assertionType: "screenshot",
            ...(activeSetup?.observation?.screenshotRef !== undefined && {
              screenshotRef: activeSetup.observation.screenshotRef,
            }),
            frames: [control, setup, setup2].flatMap((result) => result?.observation?.frames ?? []),
            note,
          },
        }
      }
      const before = regionDigests(control).seed
      if (stack && startsUntouched && before && !ctx.insideMultiplexer) {
        const frames = [control, setup, setup2].flatMap((result) => result?.observation?.frames ?? [])
        const decided = await colorStackPictures(ctx, id, stack, reset, before, frames)
        if (decided) return decided
      }
      // The reset rows decide from the sample painted again behind their reset, when that capture passed its own crop,
      // stability and made-up OSC controls.
      if (startsUntouched && id === `extensions.osc${resetCode}`) {
        // Inside a multiplexer the set colour first has to outlast a made-up command in the reset's place
        // (#34529 Piece 130: extended from OSC 104 palette to OSC 110 text and OSC 111 background as well).
        const madeUpReset = `\x1b]${7000 + resetCode}${palette ? `;${PALETTE_SAMPLE_INDEX}` : ""}\x07`
        madeUp =
          ctx.insideMultiplexer && (palette || setCode === 10 || setCode === 11)
            ? track(
                await captureRegionCallbackResult(
                  ctx,
                  id,
                  {
                    ...spec,
                    ...(background && usedFallbackColour
                      ? {
                          expected: `${at}\x1b[48;2;192;64;32mXX\x1b[0m`,
                          otherBackground: [192, 64, 32] as const,
                        }
                      : {}),
                    edit: `${writeSet(activeColour)}${madeUpReset}${paint}`,
                  },
                  true,
                ),
              )
            : null
        again = track(await paintAgain())
        const decided = resetPictureResult(
          ctx,
          resetCode,
          {
            before: regionDigests(control).seed,
            set: regionDigests(activeSetup).after,
            after: again?.observation?.outcome === "unsupported" ? regionDigests(again).seed : undefined,
            madeUp: regionDigests(madeUp).after,
          },
          {
            set: laterTextIn(picture(activeSetup, "post-sequence target")),
            after: laterTextIn(picture(again, "pre-edit seed")),
          },
          {
            response: JSON.stringify({
              initial: fallback.response,
              control,
              setup,
              ...(setup2 && { setup2 }),
              ...(madeUp && { madeUp }),
              again,
            }),
            screenshotRef: again?.observation?.screenshotRef,
            frames: [control, setup, setup2, madeUp, again].flatMap((result) => result?.observation?.frames ?? []),
          },
        )
        if (decided) return decided
      }
      return notTestedResult(
        `Open: OSC ${setCode} colour setup was not proved absent; the reset or colour-stack effect still needs its own readback`,
        {
          initial: fallback.response,
          control,
          setup,
          ...(setup2 && { setup2 }),
          ...(madeUp && { madeUp }),
          ...(again && { again }),
        },
      )
    })()
    const collectedFrames = captured.flatMap((entry) => entry.observation?.frames ?? [])
    return keepReplyWhenPictureUndecided(fallback, raw, collectedFrames)
  } finally {
    if (textColourSet) await proveTextColourBack()
  }
}

/** Two names: the alias most systems map, and a font every Mac has that is no terminal's default. Windows is asked. */
const FONT_MESSAGE_NAMES = ["monospace", "Courier New"]
const FONT_STAYED =
  "Text drawn after OSC 710 asked for monospace and Courier New looks exactly as before. The same picture shows bold text differently."
const FONT_CHANGED = "Text drawn after OSC 710 looks different. A made-up command with the same fonts changed nothing."

/** The same text drawn before and after the font message. Bold text proves that the picture would show other letters. */
async function fontMessageApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const id = "extensions.osc710-font-normal"
  const open = unmeasuredStateEffect("OSC 710 font selection")
  // Around a multiplexer another program draws.
  const fontsInstalled = ctx.inputMechanism === "CGEvent" || ctx.inputMechanism === "SendInput"
  if (!fontsInstalled || ctx.insideMultiplexer) return open
  if (!ctx.capture) raiseRefusedCapture(ctx, `${id}: the font change needs a picture`)
  if (!ctx.capture || ctx.captureKind === "text-cells") return open
  const at = "\x1b[0m\x1b[3;2H"
  const text = "WiMgWiMg"
  const spec = {
    region: { top: 3, left: 2, bottom: 3, right: 9 },
    sentinel: { row: 1, col: 1 },
    cursorRow: 2,
    seed: `${at}${text}`,
    expected: `${at}\x1b[1m${text}\x1b[0m`,
    timeoutMs: 5000,
  }
  const drawnAfter = (code: number) => {
    const messages = FONT_MESSAGE_NAMES.map((name) => `\x1b]${code};${name}\x07`).join("")
    return captureRegionCallbackResult(ctx, id, { ...spec, edit: `${messages}${spec.seed}` }, true)
  }
  const control = await drawnAfter(7110)
  const quiet = regionDigests(control)
  if (control?.observation?.outcome !== "unsupported" || quiet.seed === undefined || quiet.seed !== quiet.after) {
    return notTestedResult("A made-up command, or the bold control, did not leave a picture this test can compare", {
      control,
    })
  }
  const installed = ctx.inputMechanism === "SendInput" ? await ctx.installedFont?.("Courier New") : true
  const target = await drawnAfter(710)
  const drawn = regionDigests(target)
  const frames = target?.observation?.frames
  const screenshotRef = target?.observation?.screenshotRef
  if (drawn.seed !== quiet.seed || drawn.after === undefined || !frames || !screenshotRef) {
    return notTestedResult("The text before the font message did not look as in the control", { control, target })
  }
  const changed = drawn.after !== drawn.seed
  if (changed) ctx.refuseLaterCaptures?.(`${id} changed the font and cannot put it back`)
  if (!changed && installed !== true) {
    return notTestedResult(
      installed === false
        ? "Courier New isn't installed here, so the unchanged text decides nothing"
        : "Could not find out whether Courier New is installed here, so the unchanged text decides nothing",
      { control, target },
    )
  }
  const note = changed ? FONT_CHANGED : FONT_STAYED
  const response = JSON.stringify({ fonts: FONT_MESSAGE_NAMES, control: quiet, drawn })
  return {
    pass: changed,
    note,
    response,
    tests: [{ id: "font", status: changed ? "supported" : "unsupported", assertionRefs: [0] }],
    assertions: [
      {
        assertionType: "screenshot",
        kind: changed ? "positive" : "negative",
        expected: "Text drawn after OSC 710 has other letters than the same text drawn before it",
        observed: response,
      },
    ],
    observation: {
      outcome: changed ? "supported" : "unsupported",
      assertionType: "screenshot",
      screenshotRef,
      frames,
      note,
    },
  }
}

const CURSOR_COLOR_SET = "The cursor takes the color OSC 12 asks for. The terminal does not report its cursor color."
const CURSOR_COLOR_IGNORED =
  "The cursor looks the same after OSC 12 asked for another color. A cell drawn in that color looks different."

/** OSC112 keeps the cursor visible at its measured cell, as cursor.shape does. The OSC 12 row reads the set alone. */
async function cursorColorSetupAppCapture(
  ctx: TermProbeSource,
  fallback: ProbeCallbackResult,
  id: "extensions.osc112-reset-cursor" | "extensions.osc12-cursor-color" = "extensions.osc112-reset-cursor",
  restoreColor?: string,
): Promise<ProbeCallbackResult> {
  const setOnly = id === "extensions.osc12-cursor-color"
  const read = collectorRegionRead(ctx)
  if (!ctx.capture || ctx.captureKind === "text-cells" || !read) return fallback
  const region = { top: 2, left: 3, bottom: 2, right: 3 }
  const measured = await captureRegionGeometry(ctx, id, { region, sentinel: { row: 1, col: 1 }, cursorRow: 3 }, true)
  if ("pass" in measured) return keepReplyWhenPictureUndecided(fallback, measured, [])
  const capturedFrames: ObservationFrame[] = []
  try {
    const raw = await (async (): Promise<ProbeCallbackResult> => {
      ctx.write("\x1b[0m\x1b[2J\x1b[2;1HL  R\x1b[2;3H\x1b[2 q\x1b[?25h")
      const cursor = await ctx.queryCursorPosition()
      if (cursor?.row !== 2 || cursor.col !== 3) {
        return notTestedResult("Cursor-colour fixture CPR did not locate row 2 column 3", { cursor })
      }
      // #39207: the CPR-proven cell is the restore. Without these bytes the collector's sentinel paint
      // saves and restores the cursor with ESC 7/ESC 8, which no closed write list admits.
      const restoreAfterPaint = `\x1b[${cursor.row};${cursor.col}H`
      const capture = async (label: string, role: "control" | "target" = "control") => {
        const reading = await read({
          role,
          label: `${id}: ${label}`,
          region,
          pixelGeometry: measured.geometry,
          restoreAfterPaint,
          ...(!setOnly && { controlCells: LATER_TEXT_CELLS }),
        })
        capturedFrames.push(reading.frame)
        return reading
      }
      const pair = await captureStabilityPair(
        id,
        "screenshot",
        () => capture("shown first"),
        () => capture("shown second"),
      )
      if (pair.refusal) return pair.refusal
      ctx.write("\x1b[?25l")
      const hidden = await capture("hidden")
      let drawn: typeof hidden | undefined
      if (setOnly) {
        ctx.write(`\x1b[48;2;192;64;32m \x1b[0m${restoreAfterPaint}`)
        drawn = await capture("cell drawn in the asked color")
        ctx.write(` ${restoreAfterPaint}`)
      }
      ctx.write("\x1b[?25h")
      const restored = await capture("shown restored")
      ctx.write("\x1b]7110;rgb:12/34/56\x07")
      const unknown = await capture("made-up OSC")
      ctx.write(`\x1b]12;rgb:${setOnly ? "c0/40/20" : "12/34/56"}\x07`)
      const target = await capture("colour set", "target")
      const readings = [pair.second, hidden, ...(drawn ? [drawn] : []), restored, unknown, target]
      const frames = readings.map((entry) => entry.frame)
      const state = { initial: fallback.response, cursor, stability: pair.stability, frames }
      const cropped = cropPositionRefusal({
        id,
        compared: frames.map((frame) => ({
          role: frame.label,
          rectangle: frame.regionRectangle,
          ...(frame.kind === "text-cells" || frame.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
        })),
        response: JSON.stringify(state),
        frames,
        screenshotRef: target.frame.ref,
      })
      if (cropped) return cropped
      if (frames.some((frame) => !frame.regionRectangle)) {
        return notTestedResult("Cursor-colour capture lacks registered crop rectangles", state)
      }
      const before = pair.second.regionDigest
      if (hidden.regionDigest === before || restored.regionDigest !== before || unknown.regionDigest !== before) {
        return notTestedResult(
          "Cursor-colour shown/hidden/restored or made-up OSC controls failed; no visible unchanged cursor was qualified",
          state,
        )
      }
      if (setOnly) {
        let activeSetTarget = target
        let activeSetFrames = frames
        if (activeSetTarget.regionDigest === before) {
          // #34529 Piece 130: if the cursor already started at #c04020, try a distinct second colour (#123456)
          // before concluding that OSC 12 left the cursor cell unchanged.
          ctx.write("\x1b]12;rgb:12/34/56\x07")
          const fallbackSetTarget = await capture("colour set (second colour)", "target")
          activeSetFrames = [...frames, fallbackSetTarget.frame]
          const fallbackSetState = { ...state, frames: activeSetFrames }
          const fallbackSetCropped = cropPositionRefusal({
            id,
            compared: activeSetFrames.map((frame) => ({
              role: frame.label,
              rectangle: frame.regionRectangle,
              ...(frame.kind === "text-cells" || frame.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
            })),
            response: JSON.stringify(fallbackSetState),
            frames: activeSetFrames,
            screenshotRef: fallbackSetTarget.frame.ref,
          })
          if (fallbackSetCropped) return fallbackSetCropped
          if (!fallbackSetTarget.frame.regionRectangle) {
            return notTestedResult("Cursor-colour capture lacks registered crop rectangles", fallbackSetState)
          }
          activeSetTarget = fallbackSetTarget
        }
        if (activeSetTarget.regionDigest === hidden.regionDigest) {
          return notTestedResult("The cursor went away after OSC 12, so its color was not seen", {
            ...state,
            frames: activeSetFrames,
          })
        }
        const pass = activeSetTarget.regionDigest !== before
        // Around a multiplexer another program draws the cursor, and nothing here shows that it could take a color.
        if (!pass && (drawn?.regionDigest === before || ctx.insideMultiplexer)) {
          return notTestedResult(
            fallback.pass
              ? "The cursor looks the same after OSC 12 despite the query reply, and no control shows another color here"
              : "The cursor looks the same after OSC 12, and no control shows another color here",
            { ...state, frames: activeSetFrames },
          )
        }
        const note = pass
          ? fallback.pass
            ? "The cursor takes the color OSC 12 asks for, confirmed by picture and query reply."
            : CURSOR_COLOR_SET
          : fallback.pass
            ? "The terminal answered OSC 12, but pictures showed neither #c04020 nor #123456 changed the cursor cell while a cell drawn in that color looked different."
            : CURSOR_COLOR_IGNORED
        const response = JSON.stringify({ ...state, frames: activeSetFrames })
        return {
          pass,
          note,
          response,
          tests: [{ id: "color", status: pass ? "supported" : "unsupported", assertionRefs: [0] }],
          assertions: [
            {
              assertionType: "screenshot" as const,
              kind: pass ? ("positive" as const) : ("negative" as const),
              expected: "The cursor is drawn in another color after OSC 12",
              observed: response,
            },
          ],
          observation: {
            outcome: pass ? ("supported" as const) : ("unsupported" as const),
            assertionType: "screenshot" as const,
            screenshotRef: activeSetTarget.frame.ref,
            frames: activeSetFrames,
            note,
          },
        }
      }
      let activeTarget = target
      let activeFrames = frames
      if (activeTarget.regionDigest === before) {
        // #34529 Piece 128 B5 (conhost OSC 112): if the cursor already had #123456 before this test started, try a
        // distinct second RGB (#c04020) before concluding that OSC 12 cannot change the cursor colour.
        ctx.write("\x1b]12;rgb:c0/40/20\x07")
        const fallbackTarget = await capture("colour set (second colour)", "target")
        activeFrames = [...frames, fallbackTarget.frame]
        const fallbackState = { ...state, frames: activeFrames }
        const fallbackCropped = cropPositionRefusal({
          id,
          compared: activeFrames.map((frame) => ({
            role: frame.label,
            rectangle: frame.regionRectangle,
            ...(frame.kind === "text-cells" || frame.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
          })),
          response: JSON.stringify(fallbackState),
          frames: activeFrames,
          screenshotRef: fallbackTarget.frame.ref,
        })
        if (fallbackCropped) return fallbackCropped
        if (!fallbackTarget.frame.regionRectangle) {
          return notTestedResult("Cursor-colour capture lacks registered crop rectangles", fallbackState)
        }
        if (fallbackTarget.regionDigest === before) {
          // Every visible-cursor control passed and both OSC 12 colours left the cursor cell unchanged: nothing to reset.
          return colourSetIgnoredResult(JSON.stringify(fallbackState), false)
        }
        activeTarget = fallbackTarget
      }
      // 33102: the reset is written before the read that judges it. Written only in cleanup, every app that DID
      // colour its cursor stopped at "restoration remains unmeasured" with the changed frame already in hand.
      ctx.write(`\x1b]112\x07${LATER_TEXT}${restoreAfterPaint}`)
      const resetReads: Array<typeof hidden> = []
      const takeReset = (label: string) => async () => {
        const readback = await capture(label)
        resetReads.push(readback)
        return readback
      }
      const reset = await captureStabilityPair(
        id,
        "screenshot",
        takeReset("reset after OSC 112 first"),
        takeReset("reset after OSC 112 second"),
      )
      if (reset.refusal) return reset.refusal
      const afterReset = {
        ...state,
        frames: activeFrames,
        reset: { stability: reset.stability, digest: reset.second.regionDigest },
      }
      // 33442: the reset reads are compared with `before`, so they must have been cropped from the same cells as the
      // pre-colour frames. A digest taken over another screen position is not the same measurement, whatever it says.
      const comparedFrames = [...activeFrames, ...resetReads.map((entry) => entry.frame)]
      const resetCropped = cropPositionRefusal({
        id,
        compared: comparedFrames.map((frame) => ({
          role: frame.label,
          rectangle: frame.regionRectangle,
          ...(frame.kind === "text-cells" || frame.cellCrop === undefined ? {} : { crop: frame.cellCrop }),
        })),
        response: JSON.stringify(afterReset),
        frames: comparedFrames,
        screenshotRef: activeTarget.frame.ref,
      })
      if (resetCropped) return resetCropped
      if (comparedFrames.some((frame) => !frame.regionRectangle)) {
        return notTestedResult("OSC 112 reset capture lacks registered crop rectangles", afterReset)
      }
      if (reset.second.regionDigest !== before) {
        const kept = resetPictureResult(
          ctx,
          112,
          { before, set: activeTarget.regionDigest, after: reset.second.regionDigest },
          { set: laterTextIn(activeTarget.frame), after: laterTextIn(reset.second.frame) },
          {
            response: JSON.stringify(afterReset),
            screenshotRef: activeTarget.frame.ref,
            frames: [...activeFrames, ...resetReads.map((entry) => entry.frame)],
          },
        )
        if (kept) return kept
        return notTestedResult(
          "OSC 112 left the cursor colour changed: the frame after the reset still differs from the pre-colour frame",
          afterReset,
        )
      }
      const response = JSON.stringify(afterReset)
      const note = "OSC 112 restored the cursor cell to the frame it had before OSC 12 coloured it"
      return {
        pass: true,
        note,
        response,
        tests: [{ id: "reset", status: "supported", assertionRefs: [0] }],
        assertions: [
          {
            assertionType: "screenshot" as const,
            kind: "positive" as const,
            expected: "The cursor cell after OSC 112 matches the pre-colour frame, after OSC 12 provably changed it",
            observed: response,
          },
        ],
        observation: {
          outcome: "supported" as const,
          assertionType: "screenshot" as const,
          // The primary names the frame this row decided on: the changed cursor cell. The reset reads
          // are the control that proves it returned, and a screenshot row's primary is never a control.
          screenshotRef: activeTarget.frame.ref,
          frames: [...activeFrames, ...resetReads.map((entry) => entry.frame)],
          note,
        },
      }
    })()
    return keepReplyWhenPictureUndecided(fallback, raw, capturedFrames)
  } finally {
    ctx.write(`${restoreColor ? `\x1b]12;${restoreColor}\x07` : ""}\x1b]112\x07\x1b[0 q\x1b[?25h`)
  }
}

/** The collector selects the reviewed App tuples; this recipe reads only their owned pixels. */
async function osc22PointerAppCapture(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const id = "extensions.osc22-pointer"
  const frames: ObservationFrame[] = []
  const geometry = ctx.captureGeometry?.geometry
  const capture = ctx.capture
  const input = ctx.input
  const move = input?.injectMove?.bind(input)
  const coordinates = geometry
    ? { x: Math.floor(geometry.textWidth / 2), y: Math.floor(geometry.textHeight / 2) }
    : undefined
  // The Linux window is about textWidth plus padding wide on a 1920x1080 Xvfb screen
  // (scripts/linux-container-run.sh), so this point is off the owned window but still on the screen.
  const outside = geometry ? { x: geometry.textWidth + 400, y: geometry.textHeight + 300 } : undefined
  const controls: {
    mouseModes: Array<{ mode: number; reading: string | null }>
    visibility?: string | null
  } = { mouseModes: [] }
  const state = () => ({ frames, geometry, coordinates, controls })
  const pending = (reason: string, invalid = false): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state()),
    tests: [{ id: "criterion", status: invalid ? "probe-invalid" : "probe-todo", reason }],
  })
  if (!capture || ctx.captureKind === "text-cells" || !input || !move || !coordinates || !outside) {
    return pending(`${id}: owned pointer pixels, motion and measured geometry are required`)
  }
  // DECRQM's unknown means this App does not recognize that mode. Silence cannot establish OFF.
  for (const mode of [9, 1000, 1001, 1002, 1003]) {
    const reading = await ctx.queryMode(mode)
    controls.mouseModes.push({ mode, reading })
    if (reading !== "reset" && reading !== "unknown") {
      return pending(`${id}: mouse reporting mode ${mode} is not measured off`)
    }
  }
  const visibleCursor = await ctx.queryMode(25)
  controls.visibility = visibleCursor
  if (visibleCursor !== "set" && visibleCursor !== "reset") {
    return pending(`${id}: incoming text-cursor visibility cannot be restored`)
  }
  const { x, y } = coordinates
  // An actual motion event is needed even when the pointer is already at the requested position.
  const position = async () => {
    await move(x + 1, y)
    await move(x, y)
  }
  const shoot = async (label: string, role: "control" | "target" = "control") => {
    const frame = await capture({ role, label: `${id}: ${label}` })
    const digest = frameDigests(frame).whole
    if (frame.kind === "text-cells" || !digest) throw new Error(`${id}: capture has no decoded pointer pixel digest`)
    frames.push(frame)
    return { frame, pixelsDigest: digest }
  }
  let baseline: string | undefined
  let pointerWritten = false
  let result: ProbeCallbackResult
  beginCaptureLifecycle(ctx)
  try {
    ctx.write("\x1b[2J\x1b[H")
    await position()
    const measure = async (): Promise<ProbeCallbackResult> => {
      // In xterm even ?__current__ is a setter; no OSC22 precedes these two initial images.
      const stable = await captureStabilityPair(
        id,
        "screenshot",
        () => shoot("baseline first"),
        () => shoot("baseline second"),
      )
      if (stable.refusal) return stable.refusal
      baseline = stable.second.pixelsDigest
      // The control depends on no terminal setting: a pointer outside the owned window leaves its pixels.
      // Without that change a crosshair no-change proves nothing, so the result stays Open.
      await move(outside.x, outside.y)
      const away = await shoot("pointer outside the owned window")
      await position()
      const shown = await shoot("motion restores pointer")
      if (away.pixelsDigest === baseline) {
        return pending(`${id}: moving the pointer off the window did not change the capture`)
      }
      if (shown.pixelsDigest !== baseline) {
        return pending(`${id}: motion did not restore the initial pointer image`, true)
      }
      pointerWritten = true
      ctx.write("\x1b]22;terminfo-unknown-shape\x07")
      const unknown = await shoot("made-up name at baseline")
      if (unknown.pixelsDigest !== baseline) {
        return pending(`${id}: made-up pointer name changed the baseline image`, true)
      }
      ctx.write("\x1b]22;crosshair\x07")
      // An unchanged pointer says nothing about a command the terminal hasn't read yet.
      if (!(await ctx.queryCursorPosition())) {
        return pending(`${id}: no position answer after the crosshair command, so it may be unread`)
      }
      const target = await captureStabilityPair(
        id,
        "screenshot",
        () => shoot("crosshair first", "target"),
        () => shoot("crosshair second", "target"),
      )
      if (target.refusal) return target.refusal
      const supported = target.second.pixelsDigest !== baseline
      return {
        pass: supported,
        observation: {
          outcome: supported ? "supported" : "unsupported",
          assertionType: "screenshot",
          frames,
          screenshotRef: target.second.frame.ref,
        },
        assertions: [
          {
            assertionType: "screenshot",
            kind: supported ? "positive" : "negative",
            expected:
              "OSC22 crosshair changes the pointer after an off-window pointer move and made-up-name controls, with exact restoration",
            observed: JSON.stringify(state()),
          },
        ],
      }
    }
    result = await measure()
  } catch (error) {
    result = pending(error instanceof Error ? error.message : String(error), true)
  } finally {
    try {
      // xterm411's compiled pointerShape is xterm (charproc.c550); equality proves this launch's default.
      if (pointerWritten) ctx.write("\x1b]22;xterm\x07")
      await position()
      if (baseline !== undefined) {
        const first = await shoot("restored first")
        const second = await shoot("restored second")
        if (first.pixelsDigest !== baseline || second.pixelsDigest !== baseline) {
          result = pending(`${id}: final pointer image does not equal the initial image`, true)
        }
      }
    } catch (error) {
      result = pending(
        `${id}: pointer restoration failed: ${error instanceof Error ? error.message : String(error)}`,
        true,
      )
    } finally {
      endCaptureLifecycle(ctx)
      if (visibleCursor === "reset") ctx.write("\x1b[?25l")
    }
  }
  // Include restoration frames in pending responses and graded assertion payloads.
  if (result.response !== undefined) {
    result.response = JSON.stringify({ ...(JSON.parse(result.response) as Record<string, unknown>), ...state() })
  }
  for (const assertion of result.assertions ?? []) assertion.observed = JSON.stringify(state())
  return result
}

export const OSC9_PROGRESS_APP_NO_OBSERVER =
  "The captured window showed no OSC 9;4 progress. The tab, title bar or taskbar needs a qualified progress read."

const FLASH_WINDOW_MAJORITY = 0.5
const FLASH_SAMPLE_MS = 2000
// Foot 1.27's OSC 555 handler calls term_flash(term, 50).
const FLASH_FIRST_FRAME_DEADLINE_MS = 50

function flashTodo(reason: string, evidence: object): ProbeCallbackResult {
  return {
    ...notTestedResult(reason, evidence),
    tests: [{ id: "criterion", status: "probe-todo", reason }],
  }
}

function windowChangedFraction(frame: ObservationFrame, against: string): number | undefined {
  const comparison = frame.windowComparison
  if (
    comparison?.against !== against ||
    !Number.isSafeInteger(comparison.totalPixels) ||
    comparison.totalPixels <= 0 ||
    !Number.isSafeInteger(comparison.changedPixels) ||
    comparison.changedPixels < 0 ||
    comparison.changedPixels > comparison.totalPixels
  ) {
    return undefined
  }
  return comparison.changedPixels / comparison.totalPixels
}

type Osc94Reading = { state: number; value: number | null } | null

interface Osc94Readings {
  before: Osc94Reading
  control: Osc94Reading
  secondControl: Osc94Reading
  indeterminate: Osc94Reading
  cleared: Osc94Reading
  restored: Osc94Reading
  writes: string[]
}

/** Grade an OSC 9;4 sequence once both arms (stored engine state and a mux's stored fields) have their readings. */
function osc94ProgressResult(readings: Osc94Readings, controlsPassed: boolean): ProbeCallbackResult {
  if (!controlsPassed) {
    return notTestedResult(
      `${NO_SAME_PATH_CONTROL}: two distinct OSC 9;4 percentage controls did not read back; this reader is not shown to observe the OSC 9;4 path`,
      readings,
    )
  }
  return parserStateResult(
    readings.indeterminate?.state === 3 && readings.cleared?.state === 0,
    "OSC 9;4 stores the last report's state: 3 after 9;4;3, then 0, never no report, after 9;4;0",
    readings,
    "Measures stored OSC 9;4 state, not progress display; states 2/4, 100%, stored values for 0/3 and never-reported history are not graded. Incoming reported state is restored; an unset report is left cleared because OSC cannot restore absent history",
  )
}

/**
 * OSC 9;4 measured through a mux's own stored pane-progress fields (#44175 B6). tmux parses 9;4 and exposes
 * `#{pane_pb_state}`/`#{pane_pb_progress}`, so a tmux pane that stores the controls is Supported even though it draws
 * no progress bar in the attached terminal — the picture of the outer window said nothing about the pane's own state.
 */
export async function measureMuxOsc94Progress(
  ctx: Pick<TermProbeSource, "write" | "queryCursorPosition">,
  readField: () => Promise<Osc94Reading>,
): Promise<ProbeCallbackResult> {
  // The field is read from outside the pane. Only a reply from the pane says it has handled what was written before.
  let answeredEachTime = true
  const readProgress = async () => {
    if (!(await ctx.queryCursorPosition())) answeredEachTime = false
    return readField()
  }
  const before = await readProgress()
  // Both controls must change this reader, including when the incoming value is already 37.
  const firstValue = before?.state === 1 && before.value === 37 ? 73 : 37
  const secondValue = firstValue === 37 ? 73 : 37
  const writes: string[] = []
  const feed = (state: number, value: number | null = null) => {
    const sequence = `\x1b]9;4;${state}${value === null ? "" : `;${value}`}\x07`
    writes.push(sequence)
    ctx.write(sequence)
  }
  let control: Osc94Reading = null
  let secondControl: Osc94Reading = null
  let indeterminate: Osc94Reading = null
  let cleared: Osc94Reading = null
  let restored: Osc94Reading = null
  let controlsPassed = false
  let failed = false
  let primaryError: unknown
  try {
    feed(1, firstValue)
    control = await readProgress()
    feed(1, secondValue)
    secondControl = await readProgress()
    controlsPassed =
      control?.state === 1 &&
      control.value === firstValue &&
      secondControl?.state === 1 &&
      secondControl.value === secondValue
    if (controlsPassed) {
      feed(3)
      indeterminate = await readProgress()
      feed(0)
      cleared = await readProgress()
    }
  } catch (error) {
    failed = true
    primaryError = error
  } finally {
    try {
      // A mux's own field cannot restore "never reported" history; that case retains the prior clear cleanup.
      feed(before?.state ?? 0, before?.value ?? null)
      restored = await readProgress()
      if (before && (restored?.state !== before.state || restored.value !== before.value)) {
        throw new Error(`OSC 9;4 incoming progress restoration failed: ${JSON.stringify({ before, restored })}`)
      }
    } catch (error) {
      if (failed) throw new AggregateError([primaryError, error], "OSC 9;4 measurement and restoration failed")
      throw error
    }
  }
  if (failed) throw primaryError
  const readings = { before, control, secondControl, indeterminate, cleared, restored, writes }
  if (!answeredEachTime)
    return notTestedResult("a cursor-position reply before each reading of the pane's progress", readings)
  return osc94ProgressResult(readings, controlsPassed)
}

/** Original whole-window recipes: qualify capture sensitivity before progress/flash no-change. */
async function wholeWindowOscAppCapture(
  ctx: TermProbeSource,
  kind: "progress" | "flash",
): Promise<ProbeCallbackResult> {
  const id = kind === "progress" ? "extensions.osc9-progress" : "extensions.osc555-flash"
  if (kind === "progress" && ctx.macOsc9Progress) {
    return macOsc9ProgressResult(ctx, () =>
      wholeWindowOscAppCapture({ ...ctx, macOsc9Progress: undefined }, "progress"),
    )
  }
  if (kind === "progress" && ctx.cmuxOsc9Progress) {
    return cmuxOsc9ProgressResult(ctx, () =>
      wholeWindowOscAppCapture({ ...ctx, cmuxOsc9Progress: undefined }, "progress"),
    )
  }
  // #34529 Piece 64 Commit 1: fast macOS ScreenCaptureKit stream for OSC 555.
  // Never falls back to single-picture capture on stream failure.
  if (kind === "flash" && ctx.macOsc555Stream) {
    return macOsc555StreamResult(ctx)
  }
  const fallback: ProbeCallbackResult = {
    pass: false,
    tests: [
      { id: "criterion", status: "probe-todo", reason: `${id}: no owned whole-window pixel capture for this effect` },
    ],
  }
  if (!ctx.capture || ctx.captureKind === "text-cells" || ctx.rows < 3 || ctx.cols < 3) return fallback
  const capture = ctx.capture
  const frames: ObservationFrame[] = []
  const early = kind === "flash" && ctx.captureDuringSettle && !ctx.mux && !ctx.insideMultiplexer
  const shoot = async (
    label: string,
    role: "control" | "target" = "control",
    windowComparison?: CaptureRequest["windowComparison"],
    immediate = false,
  ) => {
    const frame = await capture({
      role,
      label: `${id}: ${label}`,
      ...(windowComparison && { windowComparison }),
      ...(immediate && { settleMs: 0 }),
    })
    const digest = frameDigests(frame).whole
    if (frame.kind === "text-cells" || !digest) {
      throw new Error(`${id}: whole-window pixel capture returned no pixel digest`)
    }
    frames.push(frame)
    return { frame, pixelsDigest: digest, regionDigest: digest }
  }
  const clear = kind === "progress" ? "\x1b]9;4;0\x07" : ""
  beginCaptureLifecycle(ctx)
  try {
    ctx.write(`${clear}\x1b[2J\x1b[H`)
    // macOS overlay scrollbars and Electron/VS Code chrome transitions woken by earlier probes can
    // fade out across ~1.5 s (VS Code 1.147.0 run 3764c54d reached its static frame 413ddc4ee79 on
    // capture #4 at +1446 ms, one capture short of retry <= 2, #38149 / #38522). Allow up to 5
    // settling captures (~3 s) so a fading chrome element can finish while still requiring two
    // consecutive byte-identical captures before continuing.
    const keepBaseline = kind === "flash" ? {} : undefined
    const first = await shoot("stable first", "control", keepBaseline)
    let prev = first
    let pair = await captureStabilityPair(
      id,
      "screenshot",
      () => Promise.resolve(prev),
      () => shoot("stable second", "control", keepBaseline),
    )
    for (let retry = 1; pair.refusal && retry <= 5; retry += 1) {
      prev = pair.second
      pair = await captureStabilityPair(
        id,
        "screenshot",
        () => Promise.resolve(prev),
        () => shoot(`stable settle ${retry}`, "control", keepBaseline),
      )
    }
    if (pair.refusal) return pair.refusal
    let baseline = pair.second.pixelsDigest
    const baselineRef = pair.second.frame.ref
    const compare = kind === "flash" ? { against: baselineRef } : undefined
    // #44175 11: VS Code needed 6bb918d3 to clear where the start picture was e0f2301e (run b77f37d5), so one
    // capture after a clear read a window that was still fading and the row failed although the progress had been
    // seen. A clear is read until the exact start picture comes back, five pictures at most; the start of the test
    // already allows such extra pictures for the same reason.
    const backToStartDetailed = async (label: string) => {
      let shot = await shoot(label)
      let repeated = false
      for (let more = 1; shot.pixelsDigest !== baseline && more < 5; more += 1) {
        const next = await shoot(`${label} ${more}`)
        repeated = next.pixelsDigest === shot.pixelsDigest
        shot = next
      }
      return { shot, repeated }
    }
    const backToStart = async (label: string) => (await backToStartDetailed(label)).shot
    // The other way round: Kitty 0.51.1 on Linux had not drawn its progress yet when the only picture was taken 0.2 s
    // after the command (run 94e94517), and six other runs saw it. Five pictures at most look for the change.
    const untilChanged = async (label: string) => {
      let shot = await shoot(label, "target")
      for (let more = 1; shot.pixelsDigest === baseline && more < 5; more += 1)
        shot = await shoot(`${label} ${more}`, "target")
      return shot
    }
    // The ordinary Linux settle alone exceeds a 50 ms flash. Test the same
    // short read on a visible write before trusting a flat first sample.
    const paintStart = early ? sourceNow(ctx) : undefined
    ctx.write("\x1b[2;2HX")
    const painted = await shoot("plain paint sensitivity", "control", undefined, early)
    const paintMs = paintStart === undefined ? undefined : painted.frame.capturedAt - paintStart
    ctx.write("\x1b[2;2H \x1b[H")
    const restored = await shoot("plain paint restored")
    // A top-level unknown OSC for both kinds (34624, @cto 34624-cmux-ruling-1024): OSC 9;99999 is a text notification,
    // and cmux drew a badge for it that no terminal reset clears, so every later row calibrated against that scene.
    ctx.write("\x1b]99999\x07")
    const unknown = await shoot("made-up OSC control", "control", compare)
    let retryFromSettled: { readonly firstBaseline: string; readonly settledBaseline: string } | undefined
    const state = () => ({ stability: pair.stability, frames, ...(retryFromSettled && { retryFromSettled }) })
    if (
      painted.pixelsDigest === baseline ||
      restored.pixelsDigest !== baseline ||
      (kind === "progress" && unknown.pixelsDigest !== baseline)
    ) {
      const reason = `${id}: whole-window paint/restore or made-up OSC controls failed; no effect was qualified`
      return kind === "flash" ? flashTodo(reason, state()) : notTestedResult(reason, state())
    }
    const tolerance = kind === "flash" ? windowChangedFraction(unknown.frame, baselineRef) : undefined
    if (kind === "flash" && (tolerance === undefined || tolerance > FLASH_WINDOW_MAJORITY)) {
      return flashTodo("OSC 555 requires a measured inert whole-window command control", { ...state(), tolerance })
    }
    const flashStart = kind === "flash" ? sourceNow(ctx) : undefined
    ctx.write(kind === "progress" ? "\x1b]9;4;1;50\x07" : "\x1b]555\x07")
    const targets: (typeof first)[] = []
    const start = flashStart ?? sourceNow(ctx)
    // The existing blink recipe's finite capture schedule, without adding a sampler API.
    for (const offset of kind === "flash" ? [0, 250, 500, 750, 1000, 1250, 1500, 1750, FLASH_SAMPLE_MS] : [0]) {
      const wait = start + offset - sourceNow(ctx)
      if (wait > 0) await kittyWait(wait)
      const label = `effect sample +${offset}ms`
      targets.push(
        kind === "progress" ? await untilChanged(label) : await shoot(label, "target", compare, early && offset === 0),
      )
    }
    if (tolerance !== undefined) {
      const firstCapturedAt = targets[0]?.frame.capturedAt
      const firstSampleMs = firstCapturedAt === undefined ? null : firstCapturedAt - start
      const measurements = { ...state(), tolerance, firstSampleMs, paintMs }
      const slowCapture = `OSC 555 capture too slow to observe a ${FLASH_FIRST_FRAME_DEADLINE_MS} ms flash`
      const samples = targets
        .map(({ frame }) => ({
          frame,
          fraction: windowChangedFraction(frame, baselineRef),
          ms: frame.capturedAt - start,
        }))
        .filter(({ ms }) => ms >= 0 && ms <= FLASH_SAMPLE_MS)
      const measured = samples.flatMap(({ frame, fraction, ms }) =>
        fraction === undefined ? [] : [{ frame, fraction, ms }],
      )
      const firstSample = measured[0]
      if (firstSample === undefined || measured.length !== samples.length) {
        const reason =
          firstSampleMs !== null && firstSampleMs > FLASH_SAMPLE_MS
            ? slowCapture
            : "OSC 555 requires comparable whole-window samples within two seconds"
        return flashTodo(reason, { ...measurements, changedFraction: null, restoreMs: null })
      }
      const peak = measured.reduce((highest, sample) => (sample.fraction > highest.fraction ? sample : highest))
      const changedFraction = peak.fraction
      const firstChange = measured.findIndex(({ fraction }) => fraction > tolerance)
      const restoreAfter = changedFraction > FLASH_WINDOW_MAJORITY ? measured.indexOf(peak) : firstChange
      const restoreMs =
        firstChange < 0 ? null : (measured.slice(restoreAfter + 1).find(({ fraction }) => fraction === 0)?.ms ?? null)
      const evidence = { ...measurements, changedFraction, restoreMs }
      if (firstChange >= 0 && (changedFraction <= FLASH_WINDOW_MAJORITY || restoreMs === null)) {
        return flashTodo(
          "OSC 555 did not show a majority-window change followed by restoration within two seconds",
          evidence,
        )
      }
      const supported = firstChange >= 0
      if (!supported && paintMs !== undefined && !(paintMs >= 0 && paintMs <= FLASH_FIRST_FRAME_DEADLINE_MS)) {
        return flashTodo("OSC 555 plain paint was not witnessed within 50 ms", evidence)
      }
      if (!supported && firstSample.ms > FLASH_FIRST_FRAME_DEADLINE_MS) {
        return flashTodo(slowCapture, evidence)
      }
      return {
        pass: supported,
        response: JSON.stringify(evidence),
        observation: {
          outcome: supported ? "supported" : "unsupported",
          assertionType: "screenshot",
          frames,
          screenshotRef: peak.frame.ref,
        },
        assertions: [
          {
            assertionType: "screenshot",
            kind: supported ? "positive" : "negative",
            expected: "OSC 555 changes more than half the window pixels and restores the baseline within two seconds",
            observed: JSON.stringify(evidence),
          },
        ],
      }
    }
    ctx.write(clear)
    const clearedRun = await backToStartDetailed("effect cleared")
    let cleared = clearedRun.shot
    let effectChanged = targets.some((sample) => sample.pixelsDigest !== baseline)
    const firstEffectDigest = targets[0]?.pixelsDigest
    // #34529 (VS Code run 52900912952): when osc9-progress runs first after inputInstall, a transient
    // Activity Bar/Terminal sash grip can stay lit through stable+effect and fade out by effect cleared.
    // When the post-clear frame differs from both the first baseline and the effect and settles byte-stable,
    // allow at most one retry from that settled post-clear baseline while retaining all first-try frames.
    if (
      kind === "progress" &&
      ctx.mux === undefined &&
      effectChanged &&
      cleared.pixelsDigest !== baseline &&
      cleared.pixelsDigest !== firstEffectDigest
    ) {
      let settled = clearedRun.repeated
      if (!settled) {
        const confirm = await shoot("effect cleared settle confirm")
        settled = confirm.pixelsDigest === cleared.pixelsDigest
        cleared = confirm
      }
      if (settled) {
        const firstBaseline = baseline
        baseline = cleared.pixelsDigest
        retryFromSettled = { firstBaseline, settledBaseline: baseline }
        ctx.write("\x1b[2;2HX")
        const retryPainted = await shoot("retry plain paint sensitivity")
        ctx.write("\x1b[2;2H \x1b[H")
        const retryRestored = await shoot("retry plain paint restored")
        ctx.write("\x1b]99999\x07")
        const retryUnknown = await shoot("retry made-up OSC control")
        if (
          retryPainted.pixelsDigest === baseline ||
          retryRestored.pixelsDigest !== baseline ||
          retryUnknown.pixelsDigest !== baseline
        ) {
          return notTestedResult(
            `${id}: whole-window paint/restore or made-up OSC controls failed on retry; no effect was qualified`,
            state(),
          )
        }
        ctx.write("\x1b]9;4;1;50\x07")
        const retryEffect = await untilChanged("retry effect sample +0ms")
        ctx.write(clear)
        cleared = await backToStart("retry effect cleared")
        effectChanged = retryEffect.pixelsDigest !== baseline
      }
    }
    if (kind === "progress" && ctx.mux === undefined && cleared.pixelsDigest === baseline && effectChanged) {
      // OSC9 also carries text notifications. A numbered text payload must not explain this image change.
      ctx.write("\x1b]9;terminfo-progress-control-37\x07")
      const notification = await shoot("numbered text-notification control")
      if (notification.pixelsDigest !== baseline) {
        return notTestedResult(`${id}: numbered OSC9 text notification changed the captured window`, state())
      }
      const samples: { frame: ObservationFrame; pixelsDigest: string }[] = []
      for (const [index, value] of [37, 73, 37].entries()) {
        const phase = `normal ${value}${index === 2 ? " replay" : ""}`
        ctx.write(`\x1b]9;4;1;${value}\x07`)
        const sample = await captureStabilityPair(
          id,
          "screenshot",
          () => untilChanged(`${phase} first`),
          () => shoot(`${phase} second`, "target"),
        )
        ctx.write(clear)
        const restored = await backToStart(`${phase} cleared`)
        if (sample.refusal) {
          return notTestedResult(`${id}: ${phase} captures were not byte-stable`, state())
        }
        if (restored.pixelsDigest !== baseline) {
          return notTestedResult(`${id}: ${phase} clear did not restore the exact baseline`, state())
        }
        samples.push(sample.second)
      }
      const [first, second, replay] = samples
      if (
        first === undefined ||
        second === undefined ||
        replay === undefined ||
        first.pixelsDigest === baseline ||
        second.pixelsDigest === baseline ||
        first.pixelsDigest === second.pixelsDigest ||
        replay.pixelsDigest !== first.pixelsDigest
      ) {
        return notTestedResult(`${id}: normal 37/73/37 did not produce distinct, repeatable window images`, state())
      }
      return {
        pass: true,
        response: JSON.stringify(state()),
        observation: {
          outcome: "supported",
          assertionType: "screenshot",
          frames,
          screenshotRef: first.frame.ref,
        },
        assertions: [
          {
            assertionType: "screenshot",
            kind: "positive",
            expected:
              "OSC9 normal 37/73/37 produces stable, distinct and repeatable captured-window changes after paint, made-up and numbered text-notification controls, with exact clear restoration",
            observed: JSON.stringify(state()),
          },
        ],
      }
    }
    if (cleared.pixelsDigest !== baseline || effectChanged || retryFromSettled !== undefined) {
      return notTestedResult(
        `${id}: the whole-window effect changed or did not restore its baseline; this no-change branch does not decide that effect`,
        state(),
      )
    }
    if (kind === "progress" && ctx.herdrProgressOuterCheck === true) {
      if (ctx.outerCommandLog !== true) {
        return notTestedResult(OSC9_PROGRESS_APP_NO_OBSERVER, state())
      }
      // #34529 Piece 131 (b): Herdr writes OSC 52 locally to X11 and never passes it on to outer Kitty, so prove
      // outer forwarding with the same printed text and OSC 2 title controls the other outer-log rows use.
      writeMuxOuterControls(ctx)
      const fence = await ctx.queryCursorPosition()
      return waitingForOuterLog(MUX_OUTER_LOG_ROWS["extensions.osc9-progress"]!, {
        ...state(),
        herdrProgressCheck: true,
        wholeWindowUnchanged: true,
        fenceAnswered: fence !== null,
      })
    }
    if (ctx.mux === undefined) return notTestedResult(OSC9_PROGRESS_APP_NO_OBSERVER, state())
    return declaredUntestableResult(
      "Untestable (no setup): OSC 9;4 clear/set-50/clear left the whole window unchanged after plain paint/restore and made-up OSC command controls; no progress display was observable in this run.",
      state(),
    )
  } finally {
    endCaptureLifecycle(ctx, clear)
  }
}

/**
 * App-side reset exchange (27832): read the colour, set it, read the change back, reset it, read
 * the restoration back — the termless restore discipline against a real terminal. The collector
 * runs this only with a verified disposable receipt or a verified run-scoped process owner, so
 * mutation is confined to that disposable machine or process; a failed restore is recorded, never retried into a pass.
 */
async function colorResetAppProbe(
  ctx: TermProbeSource,
  spec: { id: string; setCode: number; resetCode: number; index?: number },
): Promise<ProbeCallbackResult> {
  const indexPart = spec.index === undefined ? "" : `${spec.index};`
  const query = `\x1b]${spec.setCode};${indexPart}?\x07`
  const reply = new RegExp(
    `\\x1b\\]${spec.setCode};${indexPart}(rgb:[0-9a-f]{1,4}/[0-9a-f]{1,4}/[0-9a-f]{1,4})(?:\\x07|\\x1b\\\\)`,
    "i",
  )
  const read = async () => {
    const outcome = await ctx.queryWithSentinelOutcome(query, reply)
    return { outcome, rgb: outcome.match?.[1] ?? null }
  }
  const reset = `\x1b]${spec.resetCode}${spec.index === undefined ? "" : `;${spec.index}`}\x07`
  const before = await read()
  if (!before.rgb) {
    if (before.outcome.reason === "sentinel") {
      const result = notTestedResult(
        `Open: the colour query (OSC ${spec.setCode}) got no answer, though the reply control came back. The query is silent and the reset itself stays unseen`,
        { query, initialReadback: before.outcome },
      )
      return spec.setCode === 13 || spec.setCode === 14
        ? noColorSetupResult(ctx, reset, spec.setCode, before.outcome, result)
        : spec.setCode === 12
          ? cursorColorSetupAppCapture(ctx, result)
          : spec.setCode === 4 || spec.setCode === 10 || spec.setCode === 11
            ? colorSetupAppCapture(ctx, `extensions.osc${spec.resetCode}`, spec.setCode, spec.resetCode, reset, result)
            : result
    }
    return oscReplyResult(before.outcome.raw, null, `Complete OSC ${spec.setCode} color reply`, before.outcome.sentinel)
  }
  const requested = probeForeground(before.rgb)
  // 34532: the probe owns its seed. A reset that does not restore (Screen Linux 2026-11-17 kept
  // OSC 11 aa/bb/cc) would paint every later frame on it, so put back the colour read before the
  // seed and prove it; an unproved put-back names this cell and fails it, never a grade.
  const start = before.rgb
  const putBack = `\x1b]${spec.setCode};${indexPart}${start}\x07`
  const putBackAndProve = async () => {
    let proof: Awaited<ReturnType<typeof read>>
    try {
      ctx.write(putBack)
      proof = await read()
    } catch (cause) {
      // 34558: a put-back that throws is unproved cleanup too; it stops the run like a mismatch.
      throw colourRestoreRefused(
        `${spec.id}: cleanup could not restore the starting OSC ${spec.setCode} colour ${start}; putting it back threw; the run stops here rather than grading later rows on a polluted colour`,
        [cause],
      )
    }
    if (!proof.rgb || !sameRgbText(proof.rgb, start)) {
      throw colourRestoreRefused(
        `${spec.id}: cleanup could not restore the starting OSC ${spec.setCode} colour ${start}; the readback after putting it back was ${JSON.stringify(proof.outcome.raw)}; the run stops here rather than grading later rows on a polluted colour`,
      )
    }
  }
  let changed: Awaited<ReturnType<typeof read>>
  let restored: Awaited<ReturnType<typeof read>>
  try {
    ctx.write(`\x1b]${spec.setCode};${indexPart}${requested}\x07`)
    changed = await read()
    ctx.write(reset)
    restored = await read()
  } catch (primary) {
    try {
      await putBackAndProve()
    } catch (cleanup) {
      throw colourRestoreRefused(`${spec.id}: colour exchange and its cleanup both failed`, [primary, cleanup])
    }
    throw primary
  }
  if (!restored.rgb || !sameRgbText(restored.rgb, start)) await putBackAndProve()
  const state = {
    originalRaw: before.outcome.raw,
    changedRaw: changed.outcome.raw,
    restoredRaw: restored.outcome.raw,
  }
  const response = JSON.stringify(state)
  if (!changed.rgb || !restored.rgb) {
    return {
      pass: false,
      response,
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "query_reply",
        note: "Color mutation or readback control was not established",
      },
    }
  }
  if (!sameRgbText(changed.rgb, requested)) {
    // The query can be answered by something other than the program under test — a multiplexer forwards it to
    // the outer terminal, the Windows console layer answers it — so an unchanged queried colour is only the
    // starting point. A pixel capture decides: a set the paint proves the terminal ignored leaves nothing to
    // reset and reads Untestable, and every arm without that proof stays To do.
    const notChanged = colourNotChangedFirstResult(response)
    // #34529 Piece 21 b): for OSC 13 / 14, if the app answers before and after with the exact old colour across two
    // clearly different test colours AND OSC 17 changes and reads back in the same run, there is nothing to reset
    // (Untestable, no setup). Otherwise stay open as today.
    if (
      (spec.setCode === 13 || spec.setCode === 14) &&
      before.outcome.reason === "reply" &&
      changed.outcome.reason === "reply" &&
      sameRgbText(changed.rgb, start) &&
      !passedOnReply(ctx, before.outcome) &&
      !passedOnReply(ctx, changed.outcome)
    ) {
      const requested2Short = HIGHLIGHT_TEST_COLOURS.find(
        (candidate) => !sameRgbText(`rgb:${candidate}`, start) && !sameRgbText(`rgb:${candidate}`, requested),
      )
      if (requested2Short) {
        const requested2 = `rgb:${requested2Short}`
        ctx.write(`\x1b]${spec.setCode};${indexPart}${requested2}\x07`)
        const changed2 = await read()
        if (
          changed2.rgb &&
          changed2.outcome.reason === "reply" &&
          sameRgbText(changed2.rgb, start) &&
          !passedOnReply(ctx, changed2.outcome)
        ) {
          const osc17Control = await proveOsc17SetControl(ctx)
          const detail = {
            ...state,
            requested,
            requested2,
            secondChangedRaw: changed2.outcome.raw,
            osc17Control,
          }
          if (osc17Control.ok) {
            return noSetupResult(
              colourNotChangedFirstResult(JSON.stringify(detail)),
              `Untestable (no setup): OSC ${spec.setCode} colour setup does not work on this app, so this command has nothing to act on.`,
              detail,
            )
          }
          return colourNotChangedFirstResult(JSON.stringify(detail))
        }
        // If the second attempt unexpectedly mutated the colour, restore start before staying open.
        if (!changed2.rgb || !sameRgbText(changed2.rgb, start)) await putBackAndProve()
      }
    }
    if ((spec.setCode === 4 || spec.setCode === 10) && ctx.capture && ctx.captureKind !== "text-cells") {
      // #44175 (conhost, @cpo/term): a console that answers this query from its own table cannot see that the set
      // landed, so its ignored reset leaves palette entry 0 — the console's window background — showing the
      // exchange colour for the rest of the run. Entry 0 goes back before the painted sample decides.
      if (spec.setCode === 4) await putBackAndProve()
      return colorSetupAppCapture(
        ctx,
        `extensions.osc${spec.resetCode}`,
        spec.setCode,
        spec.resetCode,
        reset,
        notChanged,
        spec.setCode === 10,
      )
    }
    return notChanged
  }
  const pass = sameRgbText(restored.rgb, before.rgb)
  if (!pass && DEFAULT_COLOUR_RESETS.has(spec.resetCode) && !sameRgbText(restored.rgb, changed.rgb)) {
    return colorReadbackReviewResult(
      `OSC ${spec.resetCode} produced a third colour that could be the configured default`,
      state,
    )
  }
  // #44175 row 3: a starting colour that returns in a passed-on reply was reset by the terminal around.
  const passedOn = pass && passedOnReply(ctx, restored.outcome)
  if (passedOn) return passedOn
  const queryReplyResult: ProbeCallbackResult = {
    pass,
    response,
    observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: pass ? "positive" : "negative",
        expected: `OSC ${spec.resetCode} restores the prior OSC ${spec.setCode} color after a verified change`,
        observed: response,
        [DECIDED_ON]: { sent: reset, read: restored.outcome },
      },
    ],
  }
  // #34529 Piece 130: when a positive reset reply comes from a calibrated pixel-capture run, verify the
  // colour set and reset visually on screen instead of resting on the app's answer alone.
  if (pass && [4, 10, 11, 12].includes(spec.setCode) && canVerifyColourByPicture(ctx)) {
    return spec.setCode === 12
      ? cursorColorSetupAppCapture(ctx, queryReplyResult, "extensions.osc112-reset-cursor", before.rgb)
      : colorSetupAppCapture(ctx, `extensions.osc${spec.resetCode}`, spec.setCode, spec.resetCode, reset, queryReplyResult)
  }
  return queryReplyResult
}

/**
 * An unproved colour put-back leaves the terminal on the seed. The collector stops the run on this
 * name (unified.ts, #34148 fold 2) instead of grading later cells on that state (34532).
 */
function colourRestoreRefused(message: string, errors?: unknown[]): Error {
  const error = errors ? new AggregateError(errors, message) : new Error(message)
  error.name = "MutationRestoreRefused"
  return error
}

/** The reset features mutate and read back, so they require verified disposable authority. */
function resetProbe(id: string, setCode: number, resetCode: number, index?: number): ProbeDefinition {
  return {
    ...probe(
      id,
      colorResetProbe(id, setCode, resetCode, index),
      (ctx) => colorResetAppProbe(ctx, { id, setCode, resetCode, index }),
      "query_reply",
    ),
    termNeedsDisposable: true,
    ...([4, 10, 11, 12].includes(setCode) ? { termNeedsGeometry: true } : {}),
    ...([4, 10, 11, 12].includes(setCode)
      ? {
          libHostRecipes: [
            {
              recipe: "color-request" as const,
              query: `\x1b]${setCode};${index === undefined ? "" : `${index};`}?\x07`,
              missing: [
                setCode === 10
                  ? ("foreground-rgb" as const)
                  : setCode === 11
                    ? ("background-rgb" as const)
                    : setCode === 12
                      ? ("cursor-rgb" as const)
                      : ("palette-entry-rgb" as const),
              ],
            },
          ],
        }
      : {}),
  }
}

/** Three distinct foregrounds, none equal to the current one, so every pass value is non-default (#31904). */
function colorStackColors(before: string): { a: string; b: string; c: string } {
  const [a = "", b = "", c = ""] = ["rgb:12/34/56", "rgb:aa/bb/cc", "rgb:65/43/21", "rgb:de/ad/be"].filter(
    (color) => !sameRgbText(color, before),
  )
  // Four candidates and one excluded current colour always leave three.
  return { a, b, c }
}

/**
 * Per-operation colour-stack decision (#31904, @cto 6e4f7300). The POP fixture (set A, push, set B,
 * pop) and the PUSH fixture (set A, set B, push, set C, pop) both run; none of A, B or C is the
 * foreground the run started with. A set the reply does not show leaves the stack unobservable: a
 * coverage record (PROBE TODO, null review), never a negative, as the palette arm treats a failed
 * OSC 4 calibration (#32242, @cto 4115d1bf).
 */
function colorStackResult(
  operation: "push" | "pop",
  before: string,
  colors: { a: string; b: string; c: string },
  popFixture: { changed: string; restored: string },
  pushFixture: { changed: string; restored: string },
): ProbeCallbackResult {
  const id = operation === "push" ? "extensions.osc30001-color-stack-push" : "extensions.osc30101-color-stack-pop"
  const expected =
    operation === "push"
      ? `OSC 30001 color-stack push saves the foreground current at push time: after set ${colors.a}, set ${colors.b}, push, set ${colors.c}, pop, ${colors.b} is restored`
      : `OSC 30101 color-stack pop restores the pushed foreground: after set ${colors.a}, push, set ${colors.b}, pop, ${colors.a} is restored`
  const state = { id, before, colors, popFixture, pushFixture }
  if (!sameRgbText(popFixture.changed, colors.b) || !sameRgbText(pushFixture.changed, colors.c)) {
    return notTestedResult("an OSC 10 foreground set reflected in the queried color", state)
  }
  const pop: StackReading = sameRgbText(popFixture.restored, colors.a)
    ? "restored"
    : sameRgbText(popFixture.restored, colors.b)
      ? "persisted"
      : "other"
  const push: StackReading = sameRgbText(pushFixture.restored, colors.b)
    ? "restored"
    : sameRgbText(pushFixture.restored, colors.a)
      ? "earlier"
      : sameRgbText(pushFixture.restored, colors.c)
        ? "persisted"
        : "other"
  const stackDecision = decideStackOperation(operation, pop, push)
  return stackStateResult(stackDecision, expected, { ...state, pop, push }, "query_reply")
}

/**
 * A former source-negative site (#32246, @cto 9fad23d7): feed the sequence and an X sentinel at home and keep both, but
 * no control in this run shows the same path can report the effect, so the cell stays PROBE TODO.
 */
function noSamePathControl(sequence: string) {
  return (ctx: LibProbeSource): ProbeCallbackResult => {
    const fed = "\x1b[1;1H\x1b[2K" + sequence + "X"
    ctx.feed(fed)
    return notTestedResult(NO_SAME_PATH_CONTROL, { fed, sentinel: ctx.getCell(0, 0) })
  }
}

type ParsedToast = { title: string | null; body: string }
type ToastStep = { write: string; before: number; added: ParsedToast[] | null }

/**
 * Check one OSC toast family through the engine's parsed-toast store (@cto 3cc4a3ae, #32272). The store does not say
 * which OSC made a toast, so each step feeds one sequence and reads only what it added: the current family's no-toast
 * control must add nothing, the other family's toast (the cross control) must add exactly itself, and the current feed
 * must add exactly one verbatim toast. Unsupported needs the cross control; without it the cell stays PROBE TODO.
 */
function parsedToastResult(
  ctx: LibProbeSource,
  readToasts: NonNullable<LibProbeSource["getToasts"]>,
  family: {
    label: string
    noToast: string
    cross: { write: string; matches(toast: ParsedToast): boolean }
    graded: { write: string; matches(toast: ParsedToast): boolean }
    expected: string
  },
): ProbeCallbackResult {
  const read = () => readToasts.call(ctx).map((toast) => ({ title: toast.title, body: toast.body }))
  const step = (write: string): ToastStep => {
    const before = read()
    ctx.feed(write)
    const after = read()
    // Entries already stored must stay as they were; a rewritten list adds nothing attributable to this feed.
    const kept = JSON.stringify(after.slice(0, before.length)) === JSON.stringify(before)
    return { write, before: before.length, added: kept ? after.slice(before.length) : null }
  }
  const addsOnly = (result: ToastStep, matches: (toast: ParsedToast) => boolean) => {
    const [toast, ...rest] = result.added ?? []
    return toast !== undefined && rest.length === 0 && matches(toast)
  }
  const noToast = step(family.noToast)
  if (noToast.added?.length !== 0) {
    return notTestedResult(
      `${NO_SAME_PATH_CONTROL}: ${family.label} no-toast control changed the toast store; this reader is not shown to add only toasts`,
      { noToast },
    )
  }
  const cross = step(family.cross.write)
  const toastStep = step(family.graded.write)
  const pass = addsOnly(toastStep, family.graded.matches)
  const state = { noToast, cross, graded: toastStep }
  if (!pass && !addsOnly(cross, family.cross.matches)) {
    return notTestedResult(
      `${NO_SAME_PATH_CONTROL}: ${family.label} cross control did not add exactly its own toast; this reader is not shown to observe toasts`,
      state,
    )
  }
  return parserStateResult(
    pass,
    family.expected,
    state,
    "Measures the engine's parsed-toast store, not OS notification delivery",
  )
}

/** A source exposing both icon-label and title readers takes the controlled buffer-state read. */
function readsIconTitleState(
  source: Pick<LibProbeSource, "runtimeIdentity" | "getTitle" | "getIconLabel">,
): source is Pick<LibProbeSource, "runtimeIdentity" | "getTitle" | "getIconLabel"> & { getIconLabel(): string } {
  return typeof source.getTitle === "function" && typeof source.getIconLabel === "function"
}

/**
 * Record the measured cause of an empty reply to a host-owned query on a native artifact: this run captured the
 * empty target response while the collector supplied no such host input. It is an observation, never a source
 * citation, and it does not change the callback result (#32246).
 */
function observedHostCause(
  ctx: LibProbeSource,
  result: ProbeCallbackResult,
  recipe: HostRecipeName,
  missing: HostInputName,
  query: string,
  empty: boolean,
): ProbeCallbackResult {
  if (!empty || ctx.runtimeIdentity?.kind !== "native") return result
  const claim: CallbackHostRecipeCause = { recipe, cause: { kind: "observed", missing, query } }
  return { ...result, hostRecipeCauses: [...(result.hostRecipeCauses ?? []), claim] }
}

/**
 * A former native host-audit site (#32246): an empty clipboard reply on a native artifact has no same-path control in
 * this run, so it stays PROBE TODO with its capture and its observed cause, never a source-cited cause.
 */
function emptyNativeHostReply(
  ctx: LibProbeSource,
  result: ProbeCallbackResult,
  query: string,
  empty: boolean,
): ProbeCallbackResult {
  if (!empty || ctx.runtimeIdentity?.kind !== "native") return result
  // A pass observed independently of the silent read (the engine's retained OSC 52 write) keeps its observed outcome.
  return observedHostCause(
    ctx,
    result.pass || result.notTested
      ? result
      : notTestedResult(NO_SAME_PATH_CONTROL, { query, response: result.response ?? "" }),
    "clipboard-load",
    "clipboard-read-permission",
    query,
    true,
  )
}

function promptConsumptionResult(consumed: boolean | null): ProbeCallbackResult {
  const note =
    consumed === null
      ? "No cursor reply after semantic prompt marker"
      : consumed
        ? "Marker was consumed; shell prompt integration was not observed"
        : "Marker consumption was not confirmed; shell prompt integration was not observed"
  return {
    pass: false,
    note,
    tests: [{ id: "criterion", status: consumed === null ? "probe-invalid" : "probe-todo", reason: note }],
  }
}

/** CTO54bf1c9c — Cwd-only metadata, qualified by two same-run OSC7 readbacks. */
function promptCwdPropertyResult(ctx: LibProbeSource): ProbeCallbackResult {
  if (!ctx.getCwd) {
    const reason =
      "Open: our adapter for this library cannot read back the shell properties a shell sends (OSC 633 P, used by VS Code) yet."
    return {
      ...parserStateResult(null, "OSC633 P Cwd property readback", {}, reason),
      tests: [{ id: "criterion", status: "probe-todo", reason }],
    }
  }
  const read = ctx.getCwd.bind(ctx)
  const path = (value: string | null) =>
    value?.startsWith("file:") ? decodeURIComponent(new URL(value).pathname) : value
  const before = read()
  let current = path(before)
  const state = {
    before,
    controls: [] as { sent: string; raw: string | null; value: string | null }[],
    targets: [] as { sent: string; before: string | null; raw: string | null; value: string | null }[],
    restored: before,
  }
  let qualified = false
  try {
    for (const sent of ["/terminfo-osc7-control-A", "/terminfo-osc7-control-B"]) {
      ctx.feed(`\x1b]7;file://localhost${sent}\x07`)
      const raw = read()
      current = path(raw)
      state.controls.push({ sent, raw, value: current })
    }
    qualified = state.controls.every(({ sent, value }) => sent === value)
    if (qualified) {
      for (const sent of ["/terminfo-633-cwd-A", "/terminfo-633-cwd-B"]) {
        const prior = current
        ctx.feed(`\x1b]633;P;Cwd=${sent}\x07`)
        const raw = read()
        current = path(raw)
        state.targets.push({ sent, before: prior, raw, value: current })
      }
    }
  } finally {
    ctx.feed(`\x1b]7;${before ?? ""}\x07`)
  }
  state.restored = read()
  const restored = path(state.restored) === path(before)
  const supported = qualified && state.targets.every(({ sent, value }) => sent === value)
  const unsupported = qualified && state.targets.every(({ before: prior, value }) => prior === value)
  const inert = !qualified && state.controls.every(({ value }) => value === path(before))
  const failed = !restored || (!inert && !supported && !unsupported)
  const expected = "Two distinct OSC633 P Cwd paths match the qualified reader, or both leave it unchanged"
  const result = parserStateResult(
    failed || inert ? null : supported,
    expected,
    state,
    inert ? "Cwd reader is inert to two distinct OSC7 controls" : undefined,
  )
  if (inert) {
    result.tests = [
      { id: "criterion", status: "probe-todo", reason: "Cwd reader is inert to two distinct OSC7 controls" },
    ]
  }
  if (failed) {
    result.observation = {
      outcome: "error",
      reason: "invalid-reply",
      assertionType: "buffer_state",
      note: "Cwd control, target or restored readback did not match its expected path",
    }
  }
  return result
}

function semanticCellResult(ctx: LibProbeSource, target: "A" | "B" | "C" | "P"): ProbeCallbackResult {
  const read = ctx.getCellSemanticType?.bind(ctx)
  if (!read) throw new Error(`${ctx.backendName} declares semantic-cells without getCellSemanticType`)
  if (ctx.cols < 8) return notTestedResult("semantic-cell readback requires eight columns", { cols: ctx.cols })
  ctx.reset()
  ctx.feed("\x1b[1;1H0")
  const seed = { char: ctx.getCell(0, 0).char, type: read(0, 0) }
  type CellType = ReturnType<typeof read>
  const steps: { letter: string; before: CellType; after: CellType; char: string; cursor: { x: number; y: number } }[] =
    []
  let before = seed.type
  for (const [index, letter] of (["A", "Z", "B", "Z", "C", "P"] as const).entries()) {
    // A may start a fresh line. Place the witness explicitly after the mark;
    // cursor movement must not be mistaken for a missing semantic cell.
    ctx.feed(`\x1b]133;${letter}\x07\x1b[1;${index + 2}HX`)
    const after = read(0, index + 1)
    const cursor = ctx.getCursor()
    steps.push({ letter, before, after, char: ctx.getCell(0, index + 1).char, cursor: { x: cursor.x, y: cursor.y } })
    before = after
  }
  const retained = [read(0, 0), ...steps.map((_, index) => read(0, index + 1))]
  const state = { target, seed, steps, retained }
  const consumed =
    seed.char === "0" &&
    steps.every((step, index) => step.char === "X" && step.cursor.x === index + 2 && step.cursor.y === 0)
  const stable = retained[0] === seed.type && steps.every((step, index) => retained[index + 1] === step.after)
  const unknownsInert = steps.filter((step) => step.letter === "Z").every((step) => step.after === step.before)
  if (!consumed || seed.type !== "output" || !stable || !unknownsInert) {
    return notTestedResult("semantic-cell text, stored-type or unknown-letter controls did not qualify", state)
  }
  const expected = { A: "prompt", B: "input", C: "output", P: "prompt" } as const
  const selected = steps.find((step) => step.letter === target)
  if (!selected) throw new Error(`Missing semantic-cell target ${target}`)
  if (selected.before !== expected[target] && selected.after === expected[target]) {
    return parserStateResult(true, `OSC133 ${target} changes the stored cell type; unknown Z keeps it`, state)
  }
  const anotherMoves = steps.some(
    (step) =>
      step.letter !== target &&
      step.letter !== "Z" &&
      step.after !== step.before &&
      step.after === expected[step.letter as keyof typeof expected],
  )
  if (selected.before !== expected[target] && selected.after === selected.before && anotherMoves) {
    return parserStateResult(
      false,
      `OSC133 ${target} changes the stored cell type; other handled letters move it`,
      state,
    )
  }
  return notTestedResult(`OSC133 ${target} cell-type transition lacks a deciding same-run control`, state)
}

/**
 * C154 — a consumed semantic prompt mark proves consumption, not that the mark registered.
 * Read the measured home / target / control sequence from the real cursor and cell state so a
 * provider that answers a constant cursor position cannot satisfy all three positions; only a
 * qualified sequence can witness new start markers through an exposed reader. Without one it
 * retains the applicable named review. A consumed-but-unqualified read, and a missing cell, stay
 * a real consumption observation — never not-tested.
 */
function promptMarkBody(
  ctx: LibProbeSource,
  sequence: string,
  noObservable: string,
  sourceReview?: { probeId: string; selector: number | "133;D"; markType?: "prompt" | "command" | "output" },
): ProbeCallbackResult {
  if (ctx.capabilities.extensions.has("semantic-cells")) {
    switch (sourceReview?.probeId) {
      case "extensions.osc133-a":
        return semanticCellResult(ctx, "A")
      case "extensions.osc133-b":
        return semanticCellResult(ctx, "B")
      case "extensions.osc133-c":
        return semanticCellResult(ctx, "C")
      case "extensions.osc133-p":
        return semanticCellResult(ctx, "P")
    }
  }
  ctx.feed("\x1b[1;1H")
  if (
    sourceReview?.probeId === "extensions.semantic-prompts" &&
    ctx.capabilities.extensions.has("semantic-marks") &&
    ctx.capabilities.extensions.has("semantic-command-end")
  ) {
    const declared =
      ctx.capabilities.extensions.has("semantic-marks") && ctx.capabilities.extensions.has("semantic-command-end")
    const readMarks = declared ? ctx.getSemanticMarks?.bind(ctx) : undefined
    if (!readMarks) {
      return notTestedResult("OSC 133 lifecycle requires the declared prompt/output and command-end reader", {
        declared,
      })
    }
    const before = readMarks()
    const feeds = ["\x1b]133;A\x07", "\x1b[2;3H\x1b]133;C\x07", "\x1b]133;D;17\x07", "\x1b]133;Z\x07"] as const
    ctx.feed(feeds[0])
    const prompt = readMarks()
    ctx.feed(feeds[1])
    const output = readMarks()
    ctx.feed(feeds[2])
    const end = readMarks()
    ctx.feed(feeds[3])
    const unknown = readMarks()
    const promptMark = prompt[before.length]
    const outputMark = output[prompt.length]
    const endMark = end[output.length]
    const supported =
      prompt.length === before.length + 1 &&
      promptMark?.type === "prompt" &&
      promptMark.startRow === 0 &&
      promptMark.startCol === 0 &&
      output.length === prompt.length + 1 &&
      outputMark?.type === "output" &&
      outputMark.startRow === 1 &&
      outputMark.startCol === 2 &&
      end.length === output.length + 1 &&
      endMark?.type === "command-end" &&
      endMark.rawStatus === "17" &&
      before.every((mark, index) => JSON.stringify(mark) === JSON.stringify(prompt[index])) &&
      prompt.every((mark, index) => JSON.stringify(mark) === JSON.stringify(output[index])) &&
      output.every((mark, index) => JSON.stringify(mark) === JSON.stringify(end[index])) &&
      JSON.stringify(end) === JSON.stringify(unknown)
    const state = { feeds, before, prompt, output, end, unknown }
    ctx.feed("\x1b[1;1H")
    return supported
      ? parserStateResult(
          true,
          "OSC 133 appends prompt, output and command-end marks; an unknown letter adds nothing",
          state,
        )
      : notTestedResult(
          "OSC 133 lifecycle did not retain fresh prompt/output/end marks and an inert unknown letter",
          state,
        )
  }
  const osc633End = sourceReview?.probeId === "extensions.osc633-d"
  const home = ctx.getCursor()
  const markType = sourceReview?.markType
  const commandEnd = sourceReview?.selector === "133;D" || osc633End
  const readerKey = markType ? "semantic-marks" : commandEnd ? "semantic-command-end" : undefined
  const declared = readerKey !== undefined && ctx.capabilities.extensions.has(readerKey)
  const readMarks = declared ? ctx.getSemanticMarks?.bind(ctx) : undefined
  const kittyInput = ctx.backendName === "kitty" && sourceReview?.probeId === "extensions.osc133-b"
  const controlMarkType = kittyInput ? "prompt" : markType
  if (osc633End && !readMarks) {
    const reason = 'Open: our adapter for this library cannot read the shell\'s "command finished" mark.'
    return {
      ...parserStateResult(null, "OSC633 D command-end status readback", {}, reason),
      tests: [{ id: "criterion", status: "probe-todo", reason }],
    }
  }
  const endControl =
    readMarks && (osc633End || commandEnd || markType)
      ? (() => {
          const before = readMarks()
          const namespace = kittyInput
            ? 133
            : osc633End || sourceReview?.selector === 633 || sourceReview?.probeId === "extensions.osc133-p"
              ? 133
              : 633
          const selector = commandEnd
            ? "D"
            : controlMarkType === "prompt"
              ? "A"
              : controlMarkType === "command"
                ? "B"
                : "C"
          ctx.feed(`\x1b]${namespace};${selector}${commandEnd ? ";0" : ""}\x07`)
          const first = readMarks()
          if (kittyInput) ctx.feed("\x1b[2;3H")
          ctx.feed(`\x1b]${namespace};${selector}${commandEnd ? ";17" : ""}\x07`)
          const second = readMarks()
          if (kittyInput) ctx.feed("\x1b[1;1H")
          return { before, first, second, ...(kittyInput && { feeds: ["\x1b]133;A\x07", "\x1b[2;3H\x1b]133;A\x07"] }) }
        })()
      : undefined
  let readerQualified = false
  if (endControl) {
    const { before, first, second } = endControl
    const firstControl = first[before.length]
    const secondControl = second[first.length]
    const qualified =
      first.length === before.length + 1 &&
      second.length === first.length + 1 &&
      firstControl?.type === (commandEnd ? "command-end" : controlMarkType) &&
      secondControl?.type === (commandEnd ? "command-end" : controlMarkType) &&
      (!kittyInput ||
        (firstControl?.type === "prompt" &&
          firstControl.startRow === 0 &&
          firstControl.startCol === 0 &&
          secondControl?.type === "prompt" &&
          secondControl.startRow === 1 &&
          secondControl.startCol === 2)) &&
      (!commandEnd ||
        (firstControl?.type === "command-end" &&
          firstControl.rawStatus === "0" &&
          secondControl?.type === "command-end" &&
          secondControl.rawStatus === "17")) &&
      before.every((mark, index) => JSON.stringify(mark) === JSON.stringify(first[index])) &&
      first.every((mark, index) => JSON.stringify(mark) === JSON.stringify(second[index]))
    readerQualified = qualified
    if (!qualified && osc633End) {
      const inert = JSON.stringify(before) === JSON.stringify(first) && JSON.stringify(first) === JSON.stringify(second)
      const result = parserStateResult(
        null,
        "OSC133 D 0 and 17 qualify the same command-end reader",
        endControl,
        "Command-end reader did not report the two OSC133 controls",
      )
      if (inert) {
        result.tests = [
          {
            id: "criterion",
            status: "probe-todo",
            reason: "Command-end reader did not report the two OSC133 controls",
          },
        ]
      }
      if (!inert) {
        result.observation = {
          outcome: "error",
          reason: "invalid-reply",
          assertionType: "buffer_state",
          note: "Command-end reader changed to an unexpected control status or altered earlier history",
        }
      }
      return result
    }
  }
  const before = readMarks ? readMarks() : undefined
  ctx.feed(sequence + "X")
  const first = readMarks ? readMarks() : undefined
  const cell = ctx.getCell(0, 0)
  const target = ctx.getCursor()
  ctx.feed("\x1b[1;1H")
  const control = ctx.getCursor()
  const consumed = cell.char === "X"
  const qualified =
    consumed && home.x === 0 && home.y === 0 && target.x === 1 && target.y === 0 && control.x === 0 && control.y === 0
  if (!qualified) return promptConsumptionResult(consumed)
  if (commandEnd && readMarks && before && first) {
    ctx.feed("\x1b[2;3H")
    const secondBefore = readMarks()
    const secondSequence = `\x1b]${osc633End ? 633 : 133};D;17\x07`
    ctx.feed(secondSequence + "X")
    const second = readMarks()
    const secondCell = ctx.getCell(1, 2)
    const secondCursor = ctx.getCursor()
    ctx.feed("\x1b[1;1H")
    const firstMark = first[before.length]
    const secondMark = second[secondBefore.length]
    const supported =
      first.length === before.length + 1 &&
      firstMark?.type === "command-end" &&
      firstMark.rawStatus === "0" &&
      second.length === secondBefore.length + 1 &&
      secondMark?.type === "command-end" &&
      secondMark.rawStatus === "17" &&
      before.every((mark, index) => JSON.stringify(mark) === JSON.stringify(first[index])) &&
      first.length === secondBefore.length &&
      first.every((mark, index) => JSON.stringify(mark) === JSON.stringify(secondBefore[index])) &&
      secondBefore.every((mark, index) => JSON.stringify(mark) === JSON.stringify(second[index])) &&
      secondCell.char === "X" &&
      secondCursor.x === 3 &&
      secondCursor.y === 1
    const state = {
      sequence,
      secondSequence,
      home,
      target,
      control,
      cell: cell.char,
      before,
      first,
      secondBefore,
      second,
      secondCell: secondCell.char,
      secondCursor,
      ...(endControl && { endControl }),
    }
    const result = parserStateResult(
      supported,
      "Each target feed appends exactly one command-end with its exact raw status and preserves earlier history",
      state,
    )
    if (!supported && !readerQualified) return notTestedResult(NO_SAME_PATH_CONTROL, { ...state, endControl })
    if (osc633End) {
      const unchanged =
        JSON.stringify(before) === JSON.stringify(first) &&
        JSON.stringify(first) === JSON.stringify(secondBefore) &&
        JSON.stringify(secondBefore) === JSON.stringify(second)
      const consumed = secondCell.char === "X" && secondCursor.x === 3 && secondCursor.y === 1
      if (!consumed) {
        const reason = "Second command-end target consumption was not qualified"
        return {
          ...parserStateResult(null, "Both OSC633 D target feeds have qualified screen consumption", state, reason),
          tests: [{ id: "criterion", status: "probe-todo", reason }],
        }
      }
      if (!supported && !unchanged) {
        result.observation = {
          outcome: "error",
          reason: "invalid-reply",
          assertionType: "buffer_state",
          note: "OSC633 D reader changed to the wrong status or altered earlier history",
        }
      }
    }
    return result
  }
  if (markType && readMarks && before && first) {
    ctx.feed("\x1b[2;3H")
    const secondBefore = readMarks()
    ctx.feed(sequence + "X")
    const second = readMarks()
    const secondCell = ctx.getCell(1, 2)
    const secondCursor = ctx.getCursor()
    ctx.feed("\x1b[1;1H")
    const firstMark = first[before.length]
    const secondMark = second[secondBefore.length]
    const result = parserStateResult(
      first.length === before.length + 1 &&
        firstMark?.type === markType &&
        firstMark.startRow === 0 &&
        firstMark.startCol === 0 &&
        before.every((mark, index) => JSON.stringify(mark) === JSON.stringify(first[index])) &&
        first.length === secondBefore.length &&
        first.every((mark, index) => JSON.stringify(mark) === JSON.stringify(secondBefore[index])) &&
        second.length === secondBefore.length + 1 &&
        secondMark?.type === markType &&
        secondMark.startRow === 1 &&
        secondMark.startCol === 2 &&
        secondBefore.every((mark, index) => JSON.stringify(mark) === JSON.stringify(second[index])) &&
        secondCell.char === "X" &&
        secondCursor.x === 3 &&
        secondCursor.y === 1,
      `Each target feed appends exactly one ${markType} start at its observed screen position`,
      {
        sequence,
        home,
        target,
        control,
        cell: cell.char,
        before,
        first,
        secondBefore,
        second,
        secondCell: secondCell.char,
        secondCursor,
        endControl,
      },
    )
    if (!result.pass && !readerQualified) {
      return notTestedResult(NO_SAME_PATH_CONTROL, { endControl, observed: result.response })
    }
    if (
      kittyInput &&
      !result.pass &&
      (JSON.stringify(before) !== JSON.stringify(first) ||
        JSON.stringify(first) !== JSON.stringify(secondBefore) ||
        JSON.stringify(secondBefore) !== JSON.stringify(second))
    ) {
      return notTestedResult("OSC 133 B changed the semantic reader without the requested input mark", {
        endControl,
        observed: result.response,
      })
    }
    return result
  }
  if (declared) {
    const note = `${noObservable}: ${readerKey} getSemanticMarks readback is unavailable`
    return reviewResult(HEADLESS_OBSERVABLE_REVIEW, `${note}, so this run cannot decide it`, note, {
      home,
      target,
      control,
      cell: cell.char,
      declared: true,
    })
  }
  return reviewResult(
    SEMANTIC_PROMPT_SOURCE_REVIEW,
    readerKey === undefined
      ? "Open: the library did not print the shell property and command-line marks (OSC 133 P, 633 E) as text, but our test cannot read them back."
      : "Open: the shell's prompt mark (OSC 133 / 633) did not show up on screen as stray text, but our test has no way to read marks back, so we cannot tell whether the library kept it.",
    readerKey === undefined ? noObservable : NO_SAME_PATH_CONTROL,
    { home, target, control, cell: cell.char },
  )
}

/**
 * The Case 1 colour-reset cells (@cto 2026-11-05 07:25 appendix: "up to 8 colour reset (4 each)"), the
 * ledger's `colour reset` group. Every other reset code keeps its own body's outcome.
 */
const UNHANDLED_REPORT_COLOUR_RESETS: readonly string[] = ["104", "110", "111", "112", "113", "114", "117", "119"]

/**
 * Case 1 consumer, OSC arm (@cto 2026-11-05 07:25 appendix, conditions 3 and 5): the library's own
 * unhandled report decides a state cell Unsupported only where the body left the cell undecided, and
 * only when the same run shows a handled OSC 2 adding no report entry while the title reader reports
 * it applied, then the target adding one or more entries all carrying its number. A decided outcome is
 * returned untouched, and a source without the member keeps today's exact path.
 *
 * Case 2 (@cto 09:00 plan ruling R1): an engine that handles no OSC — VT100.js, VT220.js — reports the
 * OSC 2 control as an ignored entry and never sets the title. That same run is the proof that its OSC
 * path reports and handles nothing, so SGR 1 with a bold cell may qualify the control instead, with the
 * fallback reading its own baseline.
 */
export function unhandledOscReportResult(
  ctx: LibProbeSource,
  sequence: string,
  result: ProbeCallbackResult,
  preFed?: ReturnType<typeof reportBeforeTarget>,
): ProbeCallbackResult {
  if (reportsDecidedOutcome(result)) return result
  const code = /^\x1b\](\d+)/.exec(sequence)?.[1]
  if (code === undefined) return result
  return (
    unhandledSequenceVerdict(
      ctx,
      // Kitty reports "Ignoring OSC 5/105" as one message. Require the exact ordered pair.
      ctx.backendName === "kitty" && code === "5"
        ? {
            feed: sequence,
            codes: [
              { kind: "osc", code },
              { kind: "osc", code: "105" },
            ],
          }
        : { feed: sequence, code: { kind: "osc", code } },
      {
        feed: `\x1b]2;${UNHANDLED_OSC_CONTROL_TITLE}\x07`,
        applied: () => ctx.getTitle() === UNHANDLED_OSC_CONTROL_TITLE,
      },
      { sequence, ...(result.response !== undefined && { body: result.response }) },
      {
        // The control feed above is OSC 2, so its own ignored entry is this code.
        proves: { kind: "osc", code: "2" },
        arm: () => {
          // Read the cell this control paints only when the fallback is actually reached.
          const cursor = ctx.getCursor()
          return {
            feed: "\x1b[0m\x1b[1mC",
            applied: () => ctx.getCell(cursor.y, cursor.x).bold === true,
            cleanup: "\x1b[0m",
          }
        },
      },
      preFed,
    ) ?? result
  )
}

/** vt100, vt220 and alacritty expose no reader for these commands; their own parser report decides them. */
function vt100ReportResult(ctx: LibProbeSource, sequence: string, result: ProbeCallbackResult): ProbeCallbackResult {
  return ctx.backendName === "vt100" || ctx.backendName === "vt220" || ctx.backendName === "alacritty"
    ? unhandledOscReportResult(ctx, sequence, result)
    : result
}

/** The OSC 133 / 633 shell marks, through the report arm above. */
function promptMarkResult(
  ctx: LibProbeSource,
  sequence: string,
  noObservable: string,
  sourceReview?: { probeId: string; selector: number | "133;D"; markType?: "prompt" | "command" | "output" },
): ProbeCallbackResult {
  const before = reportBeforeTarget(ctx)
  return unhandledOscReportResult(ctx, sequence, promptMarkBody(ctx, sequence, noObservable, sourceReview), before)
}

/**
 * C154 app arm (§3.1/§3.2) — the callback's CPR JSON is recorded only when a measured home / target /
 * control sequence read from the real terminal qualifies it; a provider answering one constant position
 * cannot satisfy all three. `notTestedResult` carries the CPR JSON as the callback response, which the
 * collector keeps in `<probe>.callbackResponse`, apart from the serialized transport trace it binds
 * `rawReplyRef` to — no not-tested coverage is claimed from CPR alone. A null read, or a mark that never
 * advanced, stays a real consumption observation, never not-tested.
 */
async function promptMarkCursorAppResult(
  ctx: TermProbeSource,
  sequence: string,
  noObservable: string,
): Promise<ProbeCallbackResult> {
  ctx.write("\x1b[1;1H\x1b[2K")
  const home = await ctx.queryCursorPosition()
  ctx.write(sequence + "X")
  const target = await ctx.queryCursorPosition()
  ctx.write("\x1b[1;1H")
  const control = await ctx.queryCursorPosition()
  if (home === null || target === null || control === null) return promptConsumptionResult(null)
  const consumed = target.row === home.row && target.col === home.col + 1
  const qualified =
    consumed &&
    home.row === 1 &&
    home.col === 1 &&
    target.row === 1 &&
    target.col === 2 &&
    control.row === 1 &&
    control.col === 1
  if (!qualified) {
    const result = promptConsumptionResult(consumed)
    // Only this native nonnull fallback previously carried the consumed observation. Its lib
    // sibling and missing-CPR failure never acquired the native capture diagnostic.
    return {
      ...result,
      tests: [
        {
          id: "criterion",
          status: "probe-todo",
          reason: `${result.note}${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
        },
      ],
    }
  }
  return notTestedResult(noObservable, { home, target, control })
}

/**
 * 34899 (@cto REVISE 1, r2 C5): one owner per row. A subject whose frame shows the mark as its own boundary (Warp)
 * answers from the same-run differential; every other subject keeps the cursor-position arm above, unchanged.
 */
async function promptMarkAppResult(
  ctx: TermProbeSource,
  sequence: string,
  noObservable: string,
  spec: { id: string; kind: WarpMarkKind },
): Promise<ProbeCallbackResult> {
  const cursorArm = () => promptMarkCursorAppResult(ctx, sequence, noObservable)
  if (ctx.terminalAppPromptMark && TERMINAL_APP_PROMPT_MARK_FEATURES.has(spec.id)) {
    const unknownMark = spec.id.startsWith("extensions.osc633") ? "\x1b]633;Z\x07" : "\x1b]133;Z\x07"
    return terminalAppPromptMarkResult(ctx, { id: spec.id, mark: sequence, unknownMark }, cursorArm)
  }
  if (ctx.backendName === "terminal-app" && TERMINAL_APP_COMMAND_END_FEATURES.has(spec.id) && ctx.capture) {
    const is633 = spec.id.startsWith("extensions.osc633")
    return terminalAppCommandEndObservation(
      ctx,
      {
        id: spec.id,
        markZero: is633 ? "\x1b]633;D;0\x07" : "\x1b]133;D;0\x07",
        markNonZero: is633 ? "\x1b]633;D;17\x07" : "\x1b]133;D;17\x07",
        unknownMark: is633 ? "\x1b]633;Z\x07" : "\x1b]133;Z\x07",
      },
      cursorArm,
    )
  }
  if (ctx.promptMarkBoundaryRendering !== true) return cursorArm()
  return warpPromptMarkAppResult(ctx, { id: spec.id, mark: sequence, kind: spec.kind }, cursorArm)
}

function colorStackError(actionKind: "query" | "behavior", action: string, error: unknown): ProbeCallbackResult {
  if (!(error instanceof Error)) throw error
  const note = `${action} (${actionKind}) failed: ${error.name}: ${error.message}`
  return { pass: false, note, tests: [{ id: "criterion", status: "probe-invalid", reason: note }] }
}

function colorStackProbe(ownSequence: typeof colorPush | typeof colorPop): ProbeDefinition["lib"] {
  const body: ProbeDefinition["lib"] = (ctx) => {
    const operation = ownSequence === colorPush ? "push" : "pop"
    let initialReadback: TerminalQueryOutcome | undefined
    if (ctx.queryWithSentinelOutcome) {
      initialReadback = ctx.queryWithSentinelOutcome(foregroundQuery, foregroundReply)
      if (
        sentinelSilenceResult(initialReadback, "Complete OSC 10 foreground color reply") &&
        ctx.runtimeIdentity?.kind !== "native"
      ) {
        return noColorSetupResult(
          ctx,
          ownSequence,
          10,
          initialReadback,
          colorReadbackReviewResult(
            "Open: the text-colour query (OSC 10) got no answer, leaving saving and restoring colours unseen",
            {
              query: foregroundQuery,
              initialReadback,
            },
          ),
        )
      }
    }
    let result: ProbeCallbackResult | undefined
    let primaryError: unknown
    let originalRaw: string | undefined
    let foregroundRaw = ""
    let seedAttempted = false
    let fixtureVerified = false
    let readbackUnavailable = false
    let comparison: object | undefined
    const trace: Array<{ write: string; response?: string; error?: string }> = []
    const capture = (write: string, entry: (typeof trace)[number] = { write }) => {
      trace.push(entry)
      try {
        const response = ctx.feedCapture(write)
        entry.response = response
        return response
      } catch (error) {
        entry.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        throw error
      }
    }
    const queryForeground = (action: string): string | ProbeCallbackResult | null => {
      let response: string
      try {
        response = seedAttempted ? capture(foregroundQuery) : ctx.feedCapture(foregroundQuery)
      } catch (error) {
        primaryError = error
        return colorStackError("query", action, error)
      }
      originalRaw ??= response
      foregroundRaw = response
      return foregroundValue(response)
    }
    const feed = (sequence: string, action: string): ProbeCallbackResult | undefined => {
      try {
        if (seedAttempted) capture(sequence)
        else ctx.feed(sequence)
        return undefined
      } catch (error) {
        primaryError = error
        return colorStackError("behavior", action, error)
      }
    }
    let before = queryForeground("Original foreground query")
    if (before !== null && typeof before !== "string") return before
    if (!before && originalRaw !== "") {
      const note = `Malformed OSC 10 reply: ${JSON.stringify(originalRaw)}`
      return {
        pass: false,
        response: JSON.stringify({ query: foregroundQuery, originalRaw }),
        note,
        tests: [{ id: "criterion", status: "probe-invalid", reason: note }],
      }
    }
    let pushed = false
    let unexpectedlyFailed = false
    try {
      if (!before) {
        trace.push({ write: foregroundQuery, response: originalRaw })
        // The setter can mutate and then throw: cleanup ownership precedes the attempt.
        seedAttempted = true
        let setupKind: "query" | "behavior" = "behavior"
        let setupAction = "Fixture foreground setter"
        let control: ReturnType<typeof seedColorReadback>
        try {
          control = seedColorReadback(
            (write) => {
              setupKind = write === foregroundQuery ? "query" : "behavior"
              setupAction = write === foregroundQuery ? "Fixture foreground query" : "Fixture foreground setter"
              return capture(write)
            },
            "10",
            foregroundReply,
          )
        } catch (error) {
          primaryError = error
          result = colorStackError(setupKind, setupAction, error)
          return result
        }
        if (!control.verified || control.color === null) {
          if (control.setterRaw === "" && control.seededRaw === "") {
            result = colorReadbackReviewResult(
              "Open: the text-colour query (OSC 10) got no answer before or after we set a colour, and no reply control worked in this test. Saving and restoring colours stays unseen",
              { query: foregroundQuery, originalRaw, initialReadback, trace },
            )
          } else {
            const note = "Current-colour fixture setter or exact seeded readback was not established"
            result = { pass: false, note, tests: [{ id: "criterion", status: "probe-invalid", reason: note }] }
          }
          readbackUnavailable = true
          return result
        }
        before = control.color
        fixtureVerified = true
      }
      const colors = colorStackColors(before)
      // One fixture: optional earlier sets, push, a mutation, pop; each read after the mutation and
      // after the pop (#31904). The POP fixture sets A; the PUSH fixture sets A then B.
      const fixture = (
        label: string,
        sets: readonly string[],
        mutation: string,
      ): { changed: string; restored: string } | ProbeCallbackResult => {
        for (const color of sets) {
          const failed = feed(`\x1b]10;${color}\x07`, `${label} foreground set`)
          if (failed !== undefined) return failed
        }
        const pushFailed = feed(colorPush, `${label} color-stack push`)
        if (pushFailed !== undefined) return pushFailed
        pushed = true
        const mutationFailed = feed(`\x1b]10;${mutation}\x07`, `${label} foreground mutation`)
        if (mutationFailed !== undefined) return mutationFailed
        const changed = queryForeground(`${label} foreground query after mutation`)
        const changedRaw = foregroundRaw
        if (changed !== null && typeof changed !== "string") return changed
        const popFailed = feed(colorPop, `${label} color-stack pop`)
        if (popFailed !== undefined) return popFailed
        pushed = false
        const restored = queryForeground(`${label} foreground query after pop`)
        const restoredRaw = foregroundRaw
        if (restored !== null && typeof restored !== "string") return restored
        if (changed && restored) return { changed, restored }
        const malformed =
          !changed && changedRaw !== "" ? changedRaw : !restored && restoredRaw !== "" ? restoredRaw : null
        if (malformed === null) return replyFailure("No OSC 10 reply after changing or popping color")
        const note = `Malformed OSC 10 reply: ${JSON.stringify(malformed)}`
        return { pass: false, note, tests: [{ id: "criterion", status: "probe-invalid", reason: note }] }
      }
      const popFixture = fixture("POP fixture", [colors.a], colors.b)
      if ("pass" in popFixture) {
        result = popFixture
        return result
      }
      const pushFixture = fixture("PUSH fixture", [colors.a, colors.b], colors.c)
      if ("pass" in pushFixture) {
        result = pushFixture
        return result
      }
      comparison = { before, colors, popFixture, pushFixture }
      result = colorStackResult(operation, before, colors, popFixture, pushFixture)
      return result
    } catch (error) {
      unexpectedlyFailed = true
      primaryError = error
      throw error
    } finally {
      const cleanupFailures: Array<{ action: string; error: unknown }> = []
      try {
        if (pushed) {
          if (seedAttempted) capture(colorPop)
          else ctx.feed(colorPop)
        }
      } catch (error) {
        cleanupFailures.push({ action: "Color-stack cleanup pop", error })
      } finally {
        if (seedAttempted) {
          try {
            capture("\x1b]110\x07")
          } catch (error) {
            cleanupFailures.push({ action: "Foreground cleanup reset", error })
          } finally {
            try {
              capture(foregroundQuery)
            } catch (error) {
              cleanupFailures.push({ action: "Foreground cleanup query", error })
            }
          }
        } else {
          try {
            ctx.feed(`\x1b]10;${before}\x07`)
          } catch (error) {
            cleanupFailures.push({ action: "Foreground cleanup restore", error })
          }
        }
      }
      if (cleanupFailures.length > 0) {
        const cleanupNote = cleanupFailures
          .map(({ action, error }) =>
            error instanceof Error
              ? `${action} (behavior) failed: ${error.name}: ${error.message}`
              : `${action} (behavior) threw unexpectedly: ${String(error)}`,
          )
          .join("; ")
        const primaryNote = unexpectedlyFailed
          ? `Color-stack callback threw unexpectedly: ${primaryError instanceof Error ? `${primaryError.name}: ${primaryError.message}` : String(primaryError)}`
          : result?.tests?.some((test) => test.status === "probe-invalid")
            ? result.note
            : undefined
        const note = primaryNote ? `${primaryNote}; ${cleanupNote}` : cleanupNote
        if (unexpectedlyFailed || cleanupFailures.some(({ error }) => !(error instanceof Error))) {
          throw new AggregateError(
            [
              ...(unexpectedlyFailed || result?.tests?.some((test) => test.status === "probe-invalid")
                ? [primaryError]
                : []),
              ...cleanupFailures.map(({ error }) => error),
            ],
            note,
            { cause: primaryError },
          )
        }
        if (result) {
          // Cleanup failure supersedes reply absence; do not attach reply evidence to that failure.
          cancelReplyFailure(result)
          result.pass = false
          result.note = note
          result.tests = [{ id: "criterion", status: "probe-invalid", reason: note }]
          delete result.observation
          delete result.response
          delete result.assertions
        }
      }
      if (readbackUnavailable && cleanupFailures.length === 0) {
        // Keep the early measurement, but retain this probe's own attempt after its foreground cleanup.
        // capture records response bytes or the error; a failed attempt cannot establish a parser negative.
        const attempt: (typeof trace)[number] = { write: ownSequence }
        try {
          capture(ownSequence, attempt)
        } catch (error) {
          // Retain the failed attempt without replacing the readback result.
          attempt.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
        }
      }
      if (seedAttempted && result) {
        const response = JSON.stringify({
          query: foregroundQuery,
          originalRaw,
          initialReadback,
          ...comparison,
          ...(fixtureVerified && { fixture: { name: "verified seeded current", color: seededCurrentColor } }),
          trace,
        })
        result.response = response
        if (fixtureVerified) {
          result.note = `${result.note ?? "Stack fixture"}; measured on verified seeded current ${seededCurrentColor}`
          if (result.observation) result.observation.note = result.note
        }
        for (const assertion of result.assertions ?? []) assertion.observed = response
      }
      if (result && originalRaw === "") {
        const observed = observedHostCause(ctx, result, "color-request", "foreground-rgb", foregroundQuery, true)
        if (observed.hostRecipeCauses) result.hostRecipeCauses = observed.hostRecipeCauses
      }
    }
  }
  return (ctx) => unhandledOscReportResult(ctx, ownSequence, body(ctx))
}

// Paint after each change, not just after each pop. A console that ignores the intervening set
// would otherwise look like a working stack. Use the same two fixtures as the query path.
async function colorStackPictures(
  ctx: TermProbeSource,
  id: string,
  operation: "push" | "pop",
  reset: string,
  before: string,
  setupFrames: ObservationFrame[],
): Promise<ProbeCallbackResult | null> {
  const a = "\x1b]10;rgb:12/34/56\x07"
  const b = "\x1b]10;rgb:ea/25/94\x07"
  const c = "\x1b]10;rgb:2d/e0/31\x07"
  const phases: SameRunPhase[] = [
    { name: "A", sequence: a, sample: "XX" },
    { name: "changedPop", sequence: colorPush + b, sample: "XX" },
    { name: "pop", sequence: colorPop, sample: "XX", role: operation === "pop" ? "target" : "control" },
    { name: "earlier", sequence: a, sample: "XX" },
    { name: "B", sequence: b, sample: "XX" },
    { name: "changedPush", sequence: colorPush + c, sample: "XX" },
    { name: "push", sequence: colorPop, sample: "XX", role: operation === "push" ? "target" : "control" },
    { name: "C", sequence: c, sample: "XX" },
  ]
  let pushed = false
  const write = (text: string) => {
    ctx.write(text)
    if (text.includes(colorPush)) pushed = true
    if (text.includes(colorPop)) pushed = false
  }
  const tracked: TermProbeSource = Object.create(ctx, { write: { value: write } })
  try {
    return await captureSameRunPhases(
      tracked,
      id,
      2,
      phases,
      (run, note) => notTestedResult(note, { stability: run.stability }),
      (run, digest) => {
        const samples = Object.fromEntries(phases.map(({ name }) => [name, digest(name)]))
        const { A, B, C, changedPop, changedPush } = samples
        if (new Set([before, A, B, C]).size !== 4 || samples.earlier !== A || changedPop !== B || changedPush !== C) {
          return notTestedResult(
            "The pictures did not show three distinct non-default colours and both changes before pop",
            samples,
          )
        }
        const pop = samples.pop === A ? "restored" : samples.pop === B ? "persisted" : "other"
        const push =
          samples.push === B ? "restored" : samples.push === A ? "earlier" : samples.push === C ? "persisted" : "other"
        const expected =
          operation === "push" ? "OSC 30001 saves the current foreground" : "OSC 30101 restores the saved foreground"
        const result = stackStateResult(
          decideStackOperation(operation, pop, push),
          expected,
          { before, samples, pop, push },
          "screenshot",
        )
        if (result.observation) {
          result.observation.frames = [...setupFrames, ...run.frames]
          result.observation.screenshotRef = run.measured.find(({ name }) => name === operation)!.capture.frame.ref
        }
        return result
      },
    )
  } finally {
    try {
      if (pushed) ctx.write(colorPop)
    } finally {
      ctx.write(reset)
    }
  }
}

async function colorStackTermProbe(
  ctx: Parameters<NonNullable<ProbeDefinition["term"]>>[0],
  operation: "push" | "pop",
): Promise<ProbeCallbackResult> {
  const originalReply = await ctx.queryWithSentinelOutcome(foregroundQuery, foregroundReply)
  const before = foregroundValue(originalReply.match?.[0] ?? "")
  if (!before && originalReply.reason === "sentinel") {
    return colorSetupAppCapture(
      ctx,
      `extensions.osc${operation === "push" ? "30001" : "30101"}`,
      10,
      110,
      "\x1b]110\x07",
      notTestedResult(
        "Open: the text-colour query (OSC 10) got no answer, leaving saving and restoring colours unseen",
        { query: foregroundQuery, initialReadback: originalReply },
      ),
      false,
      operation,
    )
  }
  if (!before) return unansweredQuery(originalReply, "No original OSC 10 foreground reply; color stack was not changed")
  let pushed = false
  let answer = originalReply
  const colors = colorStackColors(before)
  const read = async (missing: string) => {
    const reply = await ctx.queryWithSentinelOutcome(foregroundQuery, foregroundReply)
    answer = reply
    const value = foregroundValue(reply.match?.[0] ?? "")
    if (!value && reply.reason === "sentinel") {
      return notTestedResult(`${missing}; no answered effect readback`, { query: foregroundQuery, readback: reply })
    }
    return value ? value : unansweredQuery(reply, missing)
  }
  // The same two fixtures as the headless arm (#31904): POP sets A, PUSH sets A then B.
  const fixture = async (sets: readonly string[], mutation: string) => {
    for (const color of sets) ctx.write(`\x1b]10;${color}\x07`)
    ctx.write(colorPush)
    pushed = true
    ctx.write(`\x1b]10;${mutation}\x07`)
    const changed = await read("No OSC 10 reply after changing foreground")
    if (typeof changed !== "string") return changed
    ctx.write(colorPop)
    pushed = false
    const restored = await read("No OSC 10 reply after color-stack pop")
    if (typeof restored !== "string") return restored
    return { changed, restored }
  }
  try {
    const popFixture = await fixture([colors.a], colors.b)
    if ("pass" in popFixture) return popFixture
    const popped = answer
    const pushFixture = await fixture([colors.a, colors.b], colors.c)
    if ("pass" in pushFixture) return pushFixture
    const deciding = operation === "push" ? { sent: colorPush, read: answer } : { sent: colorPop, read: popped }
    const result = colorStackResult(operation, before, colors, popFixture, pushFixture)
    // #44175 row 3: a saved colour that returns in a passed-on reply was put back by the terminal around.
    const passedOn = result.pass && passedOnReply(ctx, deciding.read)
    return passedOn || decidedOn(deciding, result)
  } finally {
    try {
      if (pushed) ctx.write(colorPop)
    } finally {
      ctx.write(`\x1b]10;${before}\x07`)
    }
  }
}

const OSC720_CLAIM = "OSC 720 moves the scrollback viewport up"
const OSC720_HISTORY_LINES = 30

type ScrollbackReading = ReturnType<LibProbeSource["getScrollback"]>

function sameViewport(reading: ScrollbackReading, other: ScrollbackReading): boolean {
  return (
    reading.viewportOffset === other.viewportOffset &&
    reading.totalLines === other.totalLines &&
    reading.screenLines === other.screenLines
  )
}

function sameGeometry(reading: ScrollbackReading, other: ScrollbackReading): boolean {
  return reading.totalLines === other.totalLines && reading.screenLines === other.screenLines
}

function feedScrollbackHistory(ctx: LibProbeSource): void {
  for (let i = 0; i < OSC720_HISTORY_LINES; i++) ctx.feed(`scroll-${i}\r\n`)
}

function osc720ScrollProbe(): ProbeDefinition["lib"] {
  return (ctx) => {
    const declared = ctx.capabilities.productViewport
    if (declared?.available === false) {
      const state = { productViewport: declared }
      if (ctx.scrollViewport) {
        return parserStateResult(
          null,
          OSC720_CLAIM,
          state,
          "Product viewport declared absent but scroll control is present",
        )
      }
      // #34529 Piece 128 C10: libvterm and wezterm report OSC 720 as unhandled alongside working OSC 2 + canary;
      // check that direct refusal before declaring Untestable on missing viewport.
      return unhandledOscReportResult(ctx, "\x1b]720;1\x07", productViewportAbsenceResult(ctx, declared.reason, state))
    }
    feedScrollbackHistory(ctx)
    const before = ctx.getScrollback()
    if (before.totalLines <= before.screenLines || before.viewportOffset <= 0) {
      return (
        noHostHistoryResult(ctx, OSC720_CLAIM, before.totalLines - before.screenLines, { before }) ??
        parserStateResult(null, OSC720_CLAIM, { before }, "No scrollback viewport available")
      )
    }
    // A reading only qualifies the measurement below when the backend's viewport channel can move at
    // all: a row derived as totalLines - screenLines reads the live bottom forever, so an unchanged
    // row there is absence of an observer, never evidence that the engine ignored OSC 720. Both
    // deltas are tried because the sign that scrolls up differs per backend, and the reading is
    // restored (and the restoration checked) before the measured sequence runs.
    if (!ctx.scrollViewport) {
      return notTestedResult("scrollback viewport scroll control", { before })
    }
    ctx.scrollViewport(-1)
    const afterMinus = ctx.getScrollback()
    ctx.scrollViewport(1)
    const afterPlus = ctx.getScrollback()
    // Only the position may qualify the observer, and only while the history count and screen height
    // hold: a control that changes totalLines or screenLines has said nothing about whether the
    // viewport position can move, so it must stay unqualified however the counts changed.
    const controlGeometryFixed = sameGeometry(afterMinus, before) && sameGeometry(afterPlus, before)
    const controlPositionMoved =
      afterMinus.viewportOffset !== before.viewportOffset || afterPlus.viewportOffset !== afterMinus.viewportOffset
    ctx.reset()
    feedScrollbackHistory(ctx)
    const control = {
      afterMinus,
      afterPlus,
      geometryFixed: controlGeometryFixed,
      positionMoved: controlPositionMoved,
      restored: ctx.getScrollback(),
    }
    if (!sameViewport(control.restored, before)) {
      return parserStateResult(
        null,
        OSC720_CLAIM,
        { before, control },
        "Viewport control did not restore the measured baseline",
      )
    }
    // A control that moved something other than the position is an irregular instrument, not an
    // absence of one: the readings are kept and the result stays inconclusive rather than becoming a
    // coverage record (CTO ruling on 31752). Only a control that moved nothing at fixed extents is
    // evidence that this backend has no viewport scroll state.
    if (!controlGeometryFixed) {
      return parserStateResult(null, OSC720_CLAIM, { before, control }, "Viewport control changed the buffer geometry")
    }
    if (!controlPositionMoved) {
      return notTestedResult("scrollback viewport state", { before, control })
    }
    ctx.feed(OSC720_SCROLL_UP)
    const after = ctx.getScrollback()
    const state = { command: OSC720_SCROLL_UP, before, after, control }
    if (!sameGeometry(after, before)) {
      return parserStateResult(null, OSC720_CLAIM, state, "The measured sequence changed the buffer geometry")
    }
    const pass = after.viewportOffset < before.viewportOffset
    return decidedOn({ sent: OSC720_SCROLL_UP, read: after }, parserStateResult(pass, OSC720_CLAIM, state))
  }
}

/** Screen has no reader for its own history position, so the row stays open (TODO), never Untestable (@cto 870b3dad). */
const OSC720_SCREEN_OPEN =
  "screen reports no viewport offset, so a scroll of its own history cannot be read; anything seen on screen would grade the outer terminal"
/** The must-not-move control: a made-up OSC no terminal defines. */
const OSC720_MUX_MADE_UP = "\x1b]7207\x07"

/**
 * tmux decides OSC 720 from its own viewport offset (#32785, @cto 870b3dad). Seed history and record the line
 * count; read the baseline; a made-up OSC that must not move it; OSC 720; then the known-to-move control last (copy
 * mode: prefix, [, Page Up, by XTEST keys) so it cannot leave the pane scrolled for the reading that grades. Every
 * reading is fenced by a cursor-position reply and kept in the evidence. The pane is then restored (leave copy mode)
 * and must read its baseline offset again, or the row stays open.
 */
async function osc720ScrollUpTmux(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const read = ctx.getScrollback
  const input = ctx.input
  if (!read) return notTestedResult("owned tmux scrollback reader", {})
  // The reader qualifies before anything is written: a reader with no reading this run throws its named
  // reason here (ScrollbackReadingUnavailable), which the probe records as unmeasured.
  const beforeSeed = await read()
  if (!input) return notTestedResult("XTEST key input for the tmux copy-mode control", { beforeSeed })
  const historyLinesWritten = ctx.rows + OSC720_HISTORY_LINES
  const readings: Record<string, TerminalScrollbackReading> = { beforeSeed }
  const state = { route: "tmux viewport offset", historyLinesWritten, readings }
  const open = (note: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    note,
    tests: [{ id: "criterion", status: "probe-todo", reason: note }],
  })
  const step = async (label: string): Promise<TerminalScrollbackReading | undefined> => {
    if (!(await ctx.queryCursorPosition())) return undefined
    const reading = await read()
    readings[label] = reading
    return reading
  }
  const sameExtent = (a: TerminalScrollbackReading, b: TerminalScrollbackReading) =>
    a.totalLines === b.totalLines && a.screenLines === b.screenLines

  ctx.write("\x1b[2J\x1b[H")
  for (let i = 0; i < historyLinesWritten; i++) ctx.write(`scroll-${i}\r\n`)
  const baseline = await step("baseline")
  if (!baseline) return open("no cursor-position reply to fence the baseline reading")
  const base = baseline.viewportOffset
  if (base === undefined || baseline.screenLines === undefined) {
    return notTestedResult("tmux reports no viewport offset", state)
  }
  const history = baseline.totalLines - baseline.screenLines
  if (history <= 0) {
    return open(`wrote ${historyLinesWritten} lines but tmux history reads ${history}, so there is nothing to scroll`)
  }

  ctx.write(OSC720_MUX_MADE_UP)
  const madeUp = await step("afterMadeUpOsc")
  if (!madeUp) return open("no cursor-position reply to fence the made-up OSC control")
  if (madeUp.viewportOffset !== base || !sameExtent(madeUp, baseline)) {
    return open(`the made-up OSC control moved tmux's viewport: offset ${base} -> ${madeUp.viewportOffset}`)
  }

  ctx.write(OSC720_SCROLL_UP)
  const afterOsc720 = await step("afterOsc720")
  if (!afterOsc720) return open("no cursor-position reply to fence OSC 720")

  await input.injectKey("ctrl+b")
  await input.injectKey("bracketleft")
  await input.injectKey("Prior")
  const afterControl = await step("afterCopyModeControl")
  if (!afterControl) return open("no cursor-position reply to fence the copy-mode control")

  // Leave copy mode. Entering it first makes q a copy-mode key, never input that reaches the probe.
  await input.injectKey("ctrl+b")
  await input.injectKey("bracketleft")
  await input.injectKey("q")
  const restored = await step("restored")
  if (!restored) return open("no cursor-position reply to fence the viewport restore")

  const osc = afterOsc720.viewportOffset
  const control = afterControl.viewportOffset
  const summary =
    `tmux viewport offset ${base} -> ${osc} after OSC 720 (history ${history} lines; made-up OSC held ${base}; ` +
    `copy-mode control ${osc} -> ${control}; restored ${restored.viewportOffset})`
  if (restored.viewportOffset !== base) {
    return open(`the pane did not return to its baseline viewport after the controls: ${summary}`)
  }
  if (osc === undefined || control === undefined) return open(`a reading lost its viewport offset: ${summary}`)
  if (!sameExtent(afterOsc720, baseline)) return open(`OSC 720 changed the buffer geometry: ${summary}`)
  const decided = { sent: OSC720_SCROLL_UP, read: afterOsc720 }
  if (osc < base) return decidedOn(decided, parserStateResult(true, OSC720_CLAIM, state, summary))
  if (control < osc) return decidedOn(decided, parserStateResult(false, OSC720_CLAIM, state, summary))
  return open(`the copy-mode control did not move tmux's viewport, so an unchanged offset shows nothing: ${summary}`)
}

/**
 * App extensions.osc720-scroll-up (#32785, @cto a4c6f79d, 85d819da, 870b3dad):
 * 1. Route order: Screen stays open with its reason; tmux decides from its own viewport offset
 *    (osc720ScrollUpTmux); then wheel plus capture; otherwise today's code, unchanged.
 * 2. Multiplexers never use the wheel arm: tmux's first wheel-up only enters copy mode and Screen
 *    ignores the wheel.
 */
async function osc720ScrollUpApp(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  if (ctx.outerCommandLog === true) {
    const rows = Number.isSafeInteger(ctx.rows) && ctx.rows >= 5 ? ctx.rows : 24
    const mark = Math.min(Number.isSafeInteger(ctx.cols) && ctx.cols >= 5 ? ctx.cols : 40, 40)
    ctx.write("\x1b[2J\x1b[H")
    ctx.write(`${"H".repeat(mark)}\r\n`.repeat(rows + 2))
    ctx.write("B".repeat(mark))
    ctx.write(OSC720_SCROLL_UP)
    const fence = await ctx.queryCursorPosition()
    writeMuxOuterControls(ctx)
    return waitingForOuterLog(MUX_OSC720_ROW, { command: OSC720_SCROLL_UP, fence })
  }
  if (ctx.mux === "screen") {
    const reading = ctx.getScrollback ? await ctx.getScrollback() : null
    return notTestedResult(OSC720_SCREEN_OPEN, { reading })
  }
  if (ctx.mux === "tmux") return osc720ScrollUpTmux(ctx)
  // An applicable viewport route (34313) is our missing held-frame reader: TODO first.
  const heldReader = heldViewportReader(ctx)
  if (heldReader) return heldOsc720(ctx, heldReader)
  const heldTodo = heldViewportReadTodo(ctx)
  if (heldTodo) return heldTodo

  const capture = ctx.capture
  const input = ctx.input
  const readInput = ctx.readInput
  if (capture && ctx.captureKind !== "text-cells" && input && readInput) {
    if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 5 || ctx.cols < 5) {
      const reason = `wheel+capture route: OSC 720 fixture needs at least 5x5, measured ${ctx.rows}x${ctx.cols}`
      return {
        pass: false,
        note: reason,
        tests: [{ id: "criterion", status: "probe-todo", reason }],
      }
    }
    const control = (await readInput(/^a/, 1000, () => input.injectKey("a")))?.[0]
    if (!control) {
      const reason = "wheel+capture route: XTEST delivery control failed (plain a did not reach the app)"
      return {
        pass: false,
        note: reason,
        tests: [{ id: "criterion", status: "probe-todo", reason }],
      }
    }
    try {
      beginCaptureLifecycle(ctx)
      const mark = Math.min(ctx.cols, 40)
      ctx.write("\x1b[2J\x1b[H")
      ctx.write(`${"H".repeat(mark)}\r\n`.repeat(ctx.rows + 2))
      ctx.write("B".repeat(mark))
      const bottom = await capture({ role: "control", label: "Bottom of seeded buffer" })
      await input.injectClick(4)
      const history = await capture({ role: "control", label: "After wheel-up control" })
      if (sameFrame(history, bottom)) {
        const targetHistory: ObservationFrame = { ...history, role: "target" }
        const frames = [bottom, targetHistory]
        const note = "wheel+capture route: wheel-up control did not change the captured frame"
        const observed = { route: "wheel+capture", control, bottom: bottom.ref, history: targetHistory.ref }
        return {
          pass: false,
          note,
          response: JSON.stringify(observed),
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "screenshot",
            screenshotRef: targetHistory.ref,
            frames,
            note,
          },
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        }
      }
      await input.injectClick(5)
      const restored = await capture({ role: "control", label: "After wheel-down control" })
      if (!sameFrame(restored, bottom)) {
        const targetRestored: ObservationFrame = { ...restored, role: "target" }
        const frames = [bottom, history, targetRestored]
        const note = "wheel+capture route: wheel-down control did not return to the bottom frame"
        const observed = {
          route: "wheel+capture",
          control,
          bottom: bottom.ref,
          history: history.ref,
          restored: targetRestored.ref,
        }
        return {
          pass: false,
          note,
          response: JSON.stringify(observed),
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "screenshot",
            screenshotRef: targetRestored.ref,
            frames,
            note,
          },
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        }
      }
      ctx.write(OSC720_SCROLL_UP)
      const fence = await ctx.queryCursorPosition()
      const afterOsc720 = await capture({ role: "target", label: "After OSC 720" })
      if (!fence) {
        const frames = [bottom, history, restored, afterOsc720]
        const note = "wheel+capture route: no cursor-position fence reply after OSC 720"
        const observed = {
          route: "wheel+capture",
          control,
          bottom: bottom.ref,
          history: history.ref,
          restored: restored.ref,
          afterOsc720: afterOsc720.ref,
        }
        return {
          pass: false,
          note,
          response: JSON.stringify(observed),
          observation: {
            outcome: "inconclusive",
            reason: "insufficient-evidence",
            assertionType: "screenshot",
            screenshotRef: afterOsc720.ref,
            frames,
            note,
          },
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        }
      }
      if (sameFrame(afterOsc720, bottom)) {
        const frames = [bottom, history, restored, afterOsc720]
        const note = "wheel+capture route: frame after OSC 720 equals bottom with wheel controls held"
        const observed = {
          route: "wheel+capture",
          control,
          fence,
          bottom: bottom.ref,
          history: history.ref,
          restored: restored.ref,
          afterOsc720: afterOsc720.ref,
        }
        const response = JSON.stringify(observed)
        return {
          pass: false,
          note,
          response,
          observation: {
            outcome: "unsupported",
            assertionType: "screenshot",
            screenshotRef: afterOsc720.ref,
            frames,
            note,
          },
          assertions: [
            {
              assertionType: "screenshot",
              kind: "negative",
              expected: OSC720_CLAIM,
              observed: response,
              [DECIDED_ON]: { sent: OSC720_SCROLL_UP, read: afterOsc720 },
              action: "extensions.osc720-scroll-up:osc720",
            },
          ],
        }
      }
      await input.injectClick(5)
      const afterWheelDown = await capture({ role: "target", label: "After wheel-down following OSC 720" })
      const frames = [bottom, history, restored, afterOsc720, afterWheelDown]
      const observed = {
        route: "wheel+capture",
        control,
        fence,
        bottom: bottom.ref,
        history: history.ref,
        restored: restored.ref,
        afterOsc720: afterOsc720.ref,
        afterWheelDown: afterWheelDown.ref,
      }
      const response = JSON.stringify(observed)
      if (sameFrame(afterWheelDown, bottom)) {
        const note = "wheel+capture route: frame after OSC 720 differed from bottom and wheel-down returned to bottom"
        return {
          pass: true,
          note,
          response,
          observation: {
            outcome: "supported",
            assertionType: "screenshot",
            screenshotRef: afterOsc720.ref,
            frames,
            note,
          },
          assertions: [
            {
              assertionType: "screenshot",
              kind: "positive",
              expected: OSC720_CLAIM,
              observed: response,
              [DECIDED_ON]: { sent: OSC720_SCROLL_UP, read: afterOsc720 },
              action: "extensions.osc720-scroll-up:osc720",
            },
          ],
        }
      }
      const note =
        "wheel+capture route: frame after OSC 720 changed from bottom, but wheel-down did not restore the bottom frame"
      return {
        pass: false,
        note,
        response,
        observation: {
          outcome: "inconclusive",
          reason: "insufficient-evidence",
          assertionType: "screenshot",
          screenshotRef: afterWheelDown.ref,
          frames,
          note,
        },
        tests: [{ id: "criterion", status: "probe-todo", reason: note }],
      }
    } finally {
      // #44175 15: a refused click (a hosted Mac) threw out of this restore and skipped the lifecycle, so the
      // cursor stayed hidden for every test after it. The restore's own refusal still propagates, but the
      // lifecycle closes either way.
      try {
        await input.injectClick(5)
      } finally {
        endCaptureLifecycle(ctx)
      }
    }
  }

  // Check scrollbackProbeTodo only after wheel+capture (@cto 0321468c): wheel+capture decides
  // OSC 720 from frame diffs without a scrollback reader, so a missing Linux history arm (e.g.
  // Ghostty) must not shadow it before reaching the scrollback-reader fallback below.
  if (ctx.scrollbackProbeTodo) return notTestedResult(ctx.scrollbackProbeTodo, {})

  if (ctx.getScrollback) {
    const reading = await ctx.getScrollback()
    if (reading.viewportOffset === undefined || reading.screenLines === undefined) {
      return notTestedResult("terminal reports no viewport offset", reading)
    }
  }
  return unverifiedEffect(ctx, "Scrollback viewport was not measured")
}

/** A complete DA1 reply (CSI ? <params> c); a truncated `\x1b[?62;` is not a reply. */
const DA1_COMPLETE = /\x1b\[\?[0-9;]+c/
/** The Kitty keyboard flags reply (CSI ? <flags> u). */
const KITTY_FLAGS = /\x1b\[\?(\d+)u/
/** Any flags-shaped reply (CSI ? <params> u), including malformed and empty params. */
const KITTY_FLAGS_SHAPED = /\x1b\[\?[0-9;]*u/
/** A `CSI ?` sequence that never reaches a final byte before the next escape or the end of the capture. */
const KITTY_FLAGS_TRUNCATED = /\x1b\[\?[0-9;]*(?=\x1b|$)/
const KITTY_FLAGS_MISSING = "No Kitty keyboard reply; key events were not tested"

type KittyDetection =
  | { readonly kind: "answered" }
  | { readonly kind: "absent" }
  | { readonly kind: "inconclusive"; readonly reason: "no-response" | "invalid-reply" }

/**
 * Kitty protocol-support detection (spec "Detection of support for this protocol"): the unmutating flags query
 * (CSI ? u) is followed by DA1 (CSI c). A complete flags reply answers for the protocol. Absence is proven only by a
 * complete DA1 reply that is the ENTIRE retained capture; any other byte around it (a malformed, truncated or
 * colon-parameter flags reply, a duplicate DA1, noise, or a DA1 that precedes the flags reply) means a reply came
 * back that cannot be read, so absence is unproven and the observation is inconclusive — as is neither reply at all.
 * For a per-enhancement id this negative proves only the necessary condition (the protocol is absent), never that key
 * events work.
 */
function kittyDetection(raw: string): KittyDetection {
  const flags = KITTY_FLAGS.exec(raw)
  const da1 = DA1_COMPLETE.exec(raw)
  if (flags !== null && da1 !== null && da1.index < flags.index) {
    return { kind: "inconclusive", reason: "invalid-reply" }
  }
  if (flags !== null) return { kind: "answered" }
  // A flags-shaped reply that is not the complete digits-only form, or a `CSI ?` that never terminates, is a
  // malformed observation: the protocol's own answer was attempted but cannot be read, so absence is unproven.
  if (KITTY_FLAGS_SHAPED.test(raw) || KITTY_FLAGS_TRUNCATED.test(raw)) {
    return { kind: "inconclusive", reason: "invalid-reply" }
  }
  if (da1 !== null) {
    // The documented DA1-only negative holds only when the DA1 reply is the whole capture. A leading or trailing byte
    // (colon-parameter flags the digits-only shape misses, a duplicate DA1, noise) is unread output, not absence.
    return da1.index === 0 && da1[0].length === raw.length
      ? { kind: "absent" }
      : { kind: "inconclusive", reason: "invalid-reply" }
  }
  return { kind: "inconclusive", reason: "no-response" }
}

/**
 * A DA1 answer that is the whole capture: the marked fenced silence, graded by the row's rule in recordExecutedProbe
 * like every other DA1-fenced query (#33165, @cto 767c9bcd). The default rule records Unsupported with this note and
 * assertion, the same result this function decided itself before.
 */
function kittyProtocolAbsent(response: string, read: object | string = response): ProbeCallbackResult {
  const note =
    "DA1 answered without any Kitty keyboard flags reply; the protocol is not supported (necessary-condition negative; key-event conformance was not tested)"
  const silence = fencedSilenceResult(
    response,
    note,
    "A complete Kitty keyboard flags reply answers before the DA1 reply",
    response,
  )
  return { ...decidedOn({ read }, silence), note }
}

function kittyInconclusive(
  detection: Extract<KittyDetection, { kind: "inconclusive" }>,
  reason: "no-response" | "invalid-reply" | "timeout",
  response: string,
): ProbeCallbackResult {
  const note =
    detection.reason === "invalid-reply"
      ? "Unreadable or out-of-order Kitty keyboard flags / DA1 reply (malformed, truncated, duplicate or residual bytes); no support conclusion"
      : "No answer to the Kitty keyboard flags query or the DA1 follow-up; no support conclusion"
  return {
    pass: false,
    response,
    note,
    ...(response.length === 0
      ? replyFailure(note)
      : { observation: { outcome: "inconclusive", assertionType: "query_reply", reason, note } }),
  }
}

/**
 * Kitty keyboard flag probe — detect protocol support with an unmutating CSI ? u + DA1 capture, then push the
 * requested flags, query, and check one bit. The detection step never pushes, so a pre-detection return pops nothing.
 *
 * #44175 row 9 (@cto ef86f327): a stored bit shows only that the terminal stored the setting. An app then presses
 * the setting's key and a library encodes it. A bit that is not stored stays Unsupported without a key.
 */
export function kittyKeyboardFlagProbe(
  id: string,
  pushValue: keyof typeof KITTY_KEY_CHECKS,
  flagBit: number,
): ProbeDefinition {
  const flags = kittyKeyboardFlagsQuestion(id, pushValue, flagBit)
  const { lib, term } = flags
  if (!lib || !term) throw new Error(`${id} needs both library and live callbacks`)
  const isStored = (result: ProbeCallbackResult) => result.observation?.outcome === "supported"
  // The flags reply stays in the record as what was read.
  const storedNoKey = (stored: ProbeCallbackResult, hostGap?: "no-owned-input-route"): ProbeCallbackResult => ({
    ...notTestedResult(KITTY_STORED_NO_KEY, {}, hostGap),
    response: stored.response,
  })
  return {
    ...flags,
    termAssertionType: "input_bytes",
    libAssertionType: {
      when: (ctx) => typeof ctx.getUnhandledSequences === "function",
      then: ["query_reply", "input_bytes", "buffer_state"],
      otherwise: ["query_reply", "input_bytes"],
    },
    lib: (ctx) => {
      const stored = lib(ctx)
      return isStored(stored) ? libraryKeyUnderFlags(ctx, KITTY_KEY_CHECKS[pushValue], stored) : stored
    },
    term: async (ctx) => {
      const stored = await term(ctx)
      if (!isStored(stored)) return stored
      const pressed = await keyUnderKittyFlags(ctx, KITTY_KEY_CHECKS[pushValue])
      return pressed ?? storedNoKey(stored, "no-owned-input-route")
    },
  }
}

/** The flags question alone: Supported here means the terminal stored the bit, nothing more. */
function kittyKeyboardFlagsQuestion(id: string, pushValue: number, flagBit: number): ProbeDefinition {
  const definition = probe(
    id,
    (ctx) => {
      const detectionRaw = ctx.feedCapture(`\x1b[?u\x1b[c`)
      const detection = kittyDetection(detectionRaw)
      if (detection.kind !== "answered") {
        return detection.kind === "absent"
          ? kittyProtocolAbsent(detectionRaw)
          : kittyInconclusive(detection, detection.reason, detectionRaw)
      }
      ctx.feed(`\x1b[>${pushValue}u`) // explicit push; a throw here pops nothing
      try {
        if (ctx.queryWithSentinelOutcome) {
          return matchedReplyResult(
            ctx.queryWithSentinelOutcome(`\x1b[?u`, KITTY_FLAGS),
            KITTY_FLAGS_MISSING,
            (frame) => keyboardFlagsResult(frame, flagBit),
          )
        }
        return keyboardFlagsResult(ctx.feedCapture(`\x1b[?u`), flagBit)
      } finally {
        ctx.feed("\x1b[<u") // pop the mode pushed for this probe, even if the query fails
      }
    },
    async (ctx) => {
      // queryWithSentinelOutcome appends the DA1 follow-up, so this write is exactly CSI ? u + CSI c, unmutating.
      const detection = await ctx.queryWithSentinelOutcome(`\x1b[?u`, KITTY_FLAGS)
      const protocolDetection = kittyDetection(detection.raw)
      if (protocolDetection.kind !== "answered") {
        if (protocolDetection.kind === "absent") return kittyProtocolAbsent(detection.raw, detection)
        const reason =
          protocolDetection.reason === "invalid-reply"
            ? "invalid-reply"
            : detection.reason === "timeout"
              ? "timeout"
              : "no-response"
        return kittyInconclusive(protocolDetection, reason, detection.raw)
      }
      ctx.write(`\x1b[>${pushValue}u`) // explicit push; a throw here pops nothing
      try {
        return matchedReplyResult(
          await ctx.queryWithSentinelOutcome(`\x1b[?u`, KITTY_FLAGS),
          KITTY_FLAGS_MISSING,
          (frame) => keyboardFlagsResult(frame, flagBit),
        )
      } finally {
        ctx.write("\x1b[<u") // pop the mode pushed for this probe, even if the query fails
      }
    },
  )
  return { ...definition, termAssertionType: "query_reply", libAssertionType: "query_reply" }
}

/** Wrap captured library text without inventing measured DA1 timing or changing its matched frame. */
function rawQueryOutcome(raw: string, match: string[] | null): TerminalQueryOutcome {
  return { match, reason: "sentinel", raw, rawBase64: Buffer.from(raw).toString("base64") }
}

function unansweredQuery(reply: TerminalQueryOutcome, note: string): ProbeCallbackResult {
  // A measured sentinel with nothing beside it is a decisive negative, not an unknown; a timeout
  // never answered DA1 at all, so it stays inconclusive.
  const silent = sentinelNegativeResult(reply.raw, reply.sentinel, note)
  if (silent) return silent
  if (reply.raw.length === 0) {
    return {
      ...replyFailure(note),
      response: reply.raw,
    }
  }
  return {
    pass: false,
    response: reply.raw,
    note,
    observation: {
      outcome: "inconclusive",
      assertionType: "query_reply",
      reason: reply.reason === "timeout" ? "timeout" : "no-response",
      note,
    },
  }
}

/** OSC 99's capability reply, whichever side of the second semicolon a terminal puts its list on (#44175 2). */
const osc99Reply = (id: string) =>
  new RegExp(`\\x1b\\]99;i=${id}:p=\\?([^;\\x07\\x1b]*);([^\\x07\\x1b]*)(?:\\x07|\\x1b\\\\)`)

/** OSC99 capability detection only; neither arm displays a desktop notification. */
function notificationQueryResult(reply: TerminalQueryOutcome, id: string, fallback = false): ProbeCallbackResult {
  if (!reply.match) {
    const note = "No matching notification query reply; OS display was not tested"
    if (!fallback) return unansweredQuery(reply, note)
    return {
      pass: false,
      response: reply.raw,
      note,
      observation: { outcome: "inconclusive", assertionType: "query_reply", reason: "no-response", note },
    }
  }
  const payloadFields = `${reply.match[1] ?? ""}:${reply.match[2] ?? ""}`
    .split(":")
    .filter((field) => field.startsWith("p="))
  const pass = payloadFields.length === 1 && payloadFields[0]?.slice(2).split(",").includes("title") === true
  const note = pass
    ? "Notification capabilities acknowledge title payloads; OS display, activation and close events were not tested"
    : "Notification reply does not advertise the required title payload; no support conclusion"
  return {
    pass,
    response: reply.match[0],
    note,
    observation: {
      outcome: pass ? "supported" : "inconclusive",
      assertionType: "query_reply",
      ...(!pass && { reason: "invalid-reply" as const }),
      note,
    },
    ...(pass && {
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "positive" as const,
          expected: `OSC 99 echoes i=${id}, p=? and advertises p=title`,
          observed: reply.match[0] ?? "",
        },
      ],
    }),
  }
}

/**
 * Live's reading of one query outcome handled by a result callback: no matched frame is handled by unansweredQuery, a
 * matched frame through the site's result callback. A library probe source on a proven reply path offers the same
 * outcome through `queryWithSentinelOutcome` (#30554), so both arms read it here. The result callback reads only the
 * frame; the result keeps the whole read window, DA1 answer included, as the observed evidence.
 */
function matchedReplyResult(
  reply: TerminalQueryOutcome,
  missingNote: string,
  resultForFrame: (frame: string) => ProbeCallbackResult,
): ProbeCallbackResult {
  if (!reply.match) return unansweredQuery(reply, missingNote)
  return decidedOn({ read: reply }, { ...resultForFrame(reply.match[0] ?? ""), response: reply.raw })
}

function keyboardFlagsResult(response: string, flagBits: number): ProbeCallbackResult {
  const match = /\x1b\[\?(\d+)u/.exec(response)
  if (!match?.[1]) {
    return unansweredQuery(rawQueryOutcome(response, null), KITTY_FLAGS_MISSING)
  }
  const flags = Number(match[1])
  const pass = (flags & flagBits) === flagBits
  const note = pass
    ? `Queried enhancement flags=${flags}; actual key press, repeat and release events were not tested`
    : `Queried enhancement flags=${flags} (missing required flag mask ${flagBits}); actual key press, repeat and release events were not tested`
  return {
    pass,
    response,
    note,
    observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply", note },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: pass ? "positive" : "negative",
        expected: `Acknowledged flags include mask ${flagBits}`,
        observed: `flags=${flags}`,
      },
    ],
  }
}

function graphicsQueryResult(
  response: string,
  imageId: number,
  acceptedNote = "Graphics query accepted RGB pixel data; visible rendering was not tested",
): ProbeCallbackResult {
  const match = kittyReplyFrame({ i: String(imageId) }).exec(response)
  if (!match) {
    return unansweredQuery(
      rawQueryOutcome(response, null),
      "No matching graphics query reply; image rendering was not tested",
    )
  }
  const pass = match[2] === "OK"
  const note = pass ? acceptedNote : `Graphics query returned ${match[2]}; no support conclusion`
  return {
    pass,
    response,
    note,
    observation: {
      outcome: pass ? "supported" : "inconclusive",
      assertionType: "query_reply",
      ...(!pass && { reason: "invalid-reply" as const }),
      note,
    },
    ...(pass && {
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "positive" as const,
          expected: `Graphics reply i=${imageId};OK`,
          observed: match[0],
        },
      ],
    }),
  }
}

/**
 * A kitty graphics reply frame, APC G <control data> ; <message> ST, whose control data carries every key in `keys`
 * at the given value pattern, in any order. The protocol defines control data as a comma-separated list of key=value
 * pairs; WezTerm answers an allocation with `I=<number>,i=<id>` where kitty writes `i=<id>,I=<number>` (27915).
 * Group 1 is the control data and group 2 the message.
 */
function kittyReplyFrame(keys: Readonly<Record<string, string>>): RegExp {
  const lookaheads = Object.entries(keys)
    .map(([key, value]) => `(?=(?:[^;\\x1b]*,)?${key}=${value}[,;])`)
    .join("")
  return new RegExp(`\\x1b_G${lookaheads}([^;\\x1b]*);([^\\x1b]+)\\x1b\\\\`)
}

/** The value of `key` in a kitty reply's control data. */
function kittyControlValue(control: string, key: string): string | undefined {
  return control
    .split(",")
    .map((pair) => pair.split("="))
    .find(([name]) => name === key)?.[1]
}

/** The allocation reply to an `I=<imageNumber>` transfer: a fresh numeric `i` with the echoed `I`, in any order. */
function allocationReply(imageNumber: number): RegExp {
  return kittyReplyFrame({ I: String(imageNumber), i: "\\d+" })
}

function imageTransferRequest(imageNumber: number, row: KittyImageRow): string {
  // I requests a new image; a fixed i would overwrite somebody else's image. One pixel in the row's own colour
  // (#33034), so no two rows ever send a terminal the same image bytes.
  const pixel = Buffer.from(KITTY_ROW_IMAGES[row].image).toString("base64")
  return `\x1b_Ga=t,f=24,s=1,v=1,t=d,I=${imageNumber};${pixel}\x1b\\`
}

function clientIdImageTransferRequest(imageId: number, row: KittyImageRow): string {
  const pixel = Buffer.from(KITTY_ROW_IMAGES[row].image).toString("base64")
  return `\x1b_Ga=t,f=24,s=1,v=1,t=d,i=${imageId};${pixel}\x1b\\`
}

function allocatedImageResult(
  response: string,
  imageNumber: number,
): { imageId: number | null; result: ProbeCallbackResult } {
  const match = allocationReply(imageNumber).exec(response)
  const imageId = match ? Number(kittyControlValue(match[1] ?? "", "i")) : 0
  if (!match || imageId < 1 || imageId > 0xffffffff) {
    return {
      imageId: null,
      result: unansweredQuery(
        rawQueryOutcome(response, null),
        "No matching image allocation reply; no image ownership or transmission conclusion",
      ),
    }
  }
  const pass = match[2] === "OK"
  const note = pass
    ? "RGB image transmission acknowledged; display was not tested"
    : `Image transmission returned ${match[2]}; no support conclusion`
  return {
    imageId: pass ? imageId : null,
    result: {
      pass,
      response,
      note,
      observation: {
        outcome: pass ? "supported" : "inconclusive",
        assertionType: "query_reply",
        ...(!pass && { reason: "invalid-reply" as const }),
        note,
      },
      ...(pass && {
        assertions: [
          {
            assertionType: "query_reply" as const,
            kind: "positive" as const,
            expected: `A fresh image ID and I=${imageNumber};OK acknowledge the transmitted RGB pixel`,
            observed: match[0],
          },
        ],
      }),
    },
  }
}

/** The specified query action: it replies before the DA1 sentinel and stores no image. */
const GRAPHICS_QUERY = "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\"
const GRAPHICS_QUERY_REPLY = /\x1b_Gi=31;([^\x1b]+)\x1b\\/

/** Live's reading of the graphics query outcome, shared by both arms (#30554). */
function graphicsQueryOutcomeResult(reply: TerminalQueryOutcome): ProbeCallbackResult {
  return matchedReplyResult(reply, "No matching graphics query reply; image rendering was not tested", (frame) => {
    const match = kittyReplyFrame({ i: "31" }).exec(frame)
    const message = match?.[2]
    // Only the canonical a=q direct RGB request has this criterion; placement keeps its own OK-only grader.
    if (!match || !message || !/^[\x20-\x7e]+$/.test(message)) return graphicsQueryResult(frame, 31)
    const pass = message === "OK"
    const note = pass
      ? "Canonical direct RGB graphics query accepted; visible rendering was not tested"
      : `Canonical direct RGB graphics query refused: ${message}; protocol recognized, visible rendering was not tested`
    return {
      pass,
      note,
      observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply", note },
      assertions: [
        {
          assertionType: "query_reply",
          kind: pass ? "positive" : "negative",
          expected: "Canonical direct RGB graphics query i=31 acknowledged with OK",
          observed: match[0],
          note: JSON.stringify({ protocolRecognized: true, message }),
        },
      ],
    }
  })
}

function kittyGraphicsRefused(response: string, code: string): ProbeCallbackResult {
  const note = `library refused the canonical graphics query: ${code}`
  return {
    pass: false,
    response,
    note,
    observation: { outcome: "unsupported", assertionType: "query_reply", note },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: "negative",
        expected: "The canonical Kitty graphics query is acknowledged rather than refused",
        observed: response,
      },
    ],
  }
}

/** A Kitty graphics ERROR frame in this run's reply window: an explicit refusal, not an absence. */
function kittyGraphicsRefusalCode(raw: string): string | null {
  const frame = /\x1b_G[^;\x1b]*;([A-Z][A-Z0-9]{2,})\x1b\\/.exec(raw)
  return frame ? (frame[1] ?? null) : null
}

/**
 * Display has no setup when this row's transmit is refused explicitly or by both controlled App windows.
 */
function kittyDisplayWithoutTransmit(code: string | null, imageNumber: number): ProbeCallbackResult {
  return declaredUntestableResult(
    `Untestable (no setup): Kitty graphics transmit ${code ? `is refused by this library (${code})` : "has no reply to either a=t or a=q after their DA1 controls"}, so the display cell has no image to place`,
    { imageNumber, refusal: code },
  )
}

/** Same-run image prerequisite for the two pixel rows; successful allocation is released immediately. */
async function kittyPixelPrerequisite(ctx: TermProbeSource, row: KittyImageRow): Promise<ProbeCallbackResult | null> {
  const imageNumber = kittyImageNumber(ctx)
  const transfer = await ctx.queryWithSentinelOutcome(
    imageTransferRequest(imageNumber, row),
    allocationReply(imageNumber),
  )
  const uploaded = allocationOutcomeResult(transfer, imageNumber)
  if (uploaded.silent) {
    const query = await ctx.queryWithSentinelOutcome(GRAPHICS_QUERY, GRAPHICS_QUERY_REPLY)
    const transferNegative = sentinelSilenceResult(transfer, "The RGB image transfer is acknowledged")
    const queryNegative = sentinelSilenceResult(query, "The canonical RGB graphics query is acknowledged")
    if (transferNegative?.observation && queryNegative?.observation) {
      return {
        ...kittyDisplayWithoutTransmit(null, imageNumber),
        response: JSON.stringify({ imageNumber, transfer, query }),
      }
    }
    // #34529 Piece 46 Step 2: if uppercase I= stays silent while lowercase a=q,i=31 answers OK, verify
    // client-chosen lowercase i= transmission so animation and unicode-placeholders can run their picture probes.
    if (query.match?.[1] === "OK") {
      const clientTransfer = await ctx.queryWithSentinelOutcome(
        clientIdImageTransferRequest(imageNumber, row),
        kittyReplyFrame({ i: String(imageNumber) }),
      )
      if (clientTransfer.reason === "reply" && clientTransfer.match?.[2] === "OK") {
        ctx.write(kittyDeleteImage(imageNumber))
        return null
      }
      return notTestedResult(
        `Open: Kitty graphics answered a=q,i=31 with OK, but client-id a=t,i=${String(imageNumber)} did not return OK (${clientTransfer.match?.[2] ?? clientTransfer.reason})`,
        { imageNumber, transfer, query, clientTransfer },
      )
    }
    return { ...uploaded.result, response: JSON.stringify({ imageNumber, transfer, query }) }
  }
  if (!uploaded.imageId) return uploaded.result
  ctx.write(kittyDeleteImage(uploaded.imageId))
  return null
}

/** Each pixel row qualifies its own opaque image colour against an independently painted cell rectangle. */
function kittyPaintReference(ctx: TermProbeSource, rgb: KittyRgb): void {
  ctx.write(KITTY_CLEAR)
  ctx.write(`\x1b[48;2;${rgb.join(";")}m`)
  for (let row = KITTY_REGION.top; row <= KITTY_REGION.bottom; row++) {
    ctx.write(`\x1b[${row};${KITTY_REGION.left}H${" ".repeat(KITTY_REGION.right - KITTY_REGION.left + 1)}`)
  }
  ctx.write(`\x1b[0m${kittyPark()}`)
}

/**
 * Live's reading of an allocation outcome, shared by both arms (#30554); the result keeps the whole read window.
 *
 * `silent` means the window answered nothing decidable — no matching reply and no refusal frame — not that the
 * collector reported one particular shape of silence. The library arm asks its canonical graphics question when
 * this is set, so keying it on `reason` would make the query count depend on whether the pass met a sentinel or a
 * timeout; fresh-instance passes disagree on that, and headless-batch's repeated-consistency guard then grades a
 * correct pair probe-invalid (32473, ghostty-native, natural run 2026-11-06T08-34).
 */
function allocationOutcomeResult(
  reply: TerminalQueryOutcome,
  imageNumber: number,
): { imageId: number | null; refusal: string | null; silent: boolean; result: ProbeCallbackResult } {
  if (!reply.match) {
    if (reply.reason === "sentinel") {
      // A refusal decides; silence does not. Only a graphics ERROR frame in the same window moves
      // this cell off "not observed", because a library that refuses the query has answered it.
      const refusal = kittyGraphicsRefusalCode(reply.raw)
      if (refusal) {
        return { imageId: null, refusal, silent: false, result: kittyGraphicsRefused(reply.raw, refusal) }
      }
      return {
        imageId: null,
        refusal: null,
        silent: true,
        result: notTestedResult(
          "Open: our test cannot see whether the library stored the image. The device reply (DA) that does come back says nothing about images.",
          {
            imageNumber,
            readback: reply,
          },
        ),
      }
    }
    return {
      imageId: null,
      refusal: null,
      silent: true,
      result: unansweredQuery(
        reply,
        "No matching image allocation reply; no image ownership or transmission conclusion",
      ),
    }
  }
  const uploaded = allocatedImageResult(reply.match[0] ?? "", imageNumber)
  return { ...uploaded, refusal: null, silent: false, result: { ...uploaded.result, response: reply.raw } }
}

function placementRequest(imageId: number): string {
  return `\x1b_Ga=p,i=${imageId},c=2,r=1,C=1\x1b\\`
}

/** Live's reading of a placement outcome, shared by both arms (#30554). */
function placementOutcomeResult(
  placement: TerminalQueryOutcome,
  imageId: number,
  cells?: {
    row: number
    col: number
    before: number
    unknown: number
    after: number
    unknownImageId: number
    control: TerminalQueryOutcome
  },
): ProbeCallbackResult {
  if (!placement.match && placement.reason === "sentinel") {
    if (cells) {
      const state = { imageId, ...cells, readback: placement }
      if (
        cells.before === 0 &&
        cells.unknown === 0 &&
        Number.isSafeInteger(cells.after) &&
        cells.after > 0 &&
        (cells.control.reason === "sentinel" || (cells.control.match && cells.control.match[2] !== "OK"))
      ) {
        return parserStateResult(
          true,
          "An unknown image leaves the cell empty; the allocated image attaches to that cell",
          state,
          "Image placement stored in the cell; visible pixels were not tested",
        )
      }
      return notTestedResult("Image placement or unknown-image cell control did not qualify", state)
    }
    return notTestedResult("No placement readback or image-state observation; DA1 does not observe display", {
      imageId,
      readback: placement,
    })
  }
  // The probe grades the acknowledgement, never rendering: WezTerm places silently (27915).
  return matchedReplyResult(placement, "No placement acknowledgement; visible pixels were not tested", (frame) =>
    graphicsQueryResult(frame, imageId, "Image placement acknowledged; visible pixels were not tested"),
  )
}

const KITTY_DISPLAY_ID = "extensions.kitty-graphics.display"

/**
 * The display row's positive pixel arm (#34932, @cto 34932-five-criteria-ruling-2216 item 2), reached only
 * after a controlled-silent placement. It places the already-allocated image over the owned block, reads it
 * twice, and compares it to an independent SGR painting of the image's colour taken AFTER the target. Only
 * Supported is decided here; every other reading stays open, and the caller frees only its own image.
 */
async function kittyDisplayPixels(
  ctx: TermProbeSource,
  imageId: number,
  silentPlacement: TerminalQueryOutcome,
): Promise<ProbeCallbackResult> {
  const id = KITTY_DISPLAY_ID
  const capture = ctx.capture
  // @dev/6 peer F1 on #34932 (6b7e48cb): this row declares no terminal geometry, so its protocol answer
  // decides on every run exactly as before. Only this branch needs a grid, and it takes the one this row's
  // complete-raster capture calibration measured, which the capture adapter re-asserts on every capture.
  // A run without that calibration keeps the protocol result.
  const calibrated = ctx.captureGeometry?.geometry
  if (!capture || !calibrated) return placementOutcomeResult(silentPlacement, imageId)
  const grid = Object.create(ctx, {
    rows: { value: calibrated.textHeight / calibrated.cellHeight },
    cols: { value: calibrated.textWidth / calibrated.cellWidth },
  }) as TermProbeSource
  const refusal = sgrCaptureTooSmall(grid, id)
  if (refusal) return refusal
  const reported = await captureRegionGeometry(grid, id, { region: { ...KITTY_REGION }, ...KITTY_BOUNDS })
  if ("pass" in reported) return reported
  const geometry = reported.geometry
  if (!geometry) {
    return kittyUnobservableResult(
      id,
      "this pixel arm reported no cell-to-pixel geometry, so the placement block cannot be aligned to cells",
    )
  }
  const frames: ObservationFrame[] = []
  const shoot = async (role: "control" | "target", label: string) => {
    const frame = await capture({ role, label, cells: { ...KITTY_REGION }, pixelGeometry: geometry })
    frames.push(frame)
    return frame
  }
  beginCaptureLifecycle(ctx)
  try {
    // The silent placement sat at the cursor; remove it, keep the allocation, and start from a blank block.
    ctx.write(kittyDeletePlacements(imageId))
    ctx.write(KITTY_CLEAR)
    ctx.write(kittyPark())
    const blank = await shoot("control", "Blank block captured before the placement")
    ctx.write(kittyBlockOrigin())
    const blockPlacement = await ctx.queryWithSentinelOutcome(
      kittyPlace(imageId),
      kittyReplyFrame({ i: String(imageId) }),
    )
    ctx.write(kittyPark())
    const first = await shoot("target", `Allocated image ${String(imageId)} placed over the block with a=p`)
    await kittyWait(KITTY_GAP_MS * KITTY_WAIT_FACTOR)
    const second = await shoot("target", "The same placement re-captured after a delayed interval and no write since")
    ctx.write(kittyDeletePlacements(imageId))
    kittyPaintReference(ctx, KITTY_ROW_IMAGES[id].image)
    const reference = await shoot("control", "Independent SGR reference in the row's own image colour, same block")
    const blockMessage = blockPlacement.match?.[2]
    const decision = decideKittyDisplayPixels({
      blank: blank.regionDigest,
      target: [first.regionDigest, second.regionDigest],
      reference: reference.regionDigest,
      ...(blockPlacement.reason === "reply" && blockMessage !== undefined && blockMessage !== "OK"
        ? { placementError: blockMessage }
        : {}),
    })
    const observed = JSON.stringify({
      id,
      region: KITTY_REGION,
      imageId,
      placement: { reason: silentPlacement.reason, raw: silentPlacement.raw },
      blockPlacement: { reason: blockPlacement.reason, raw: blockPlacement.raw },
      blank: blank.regionDigest,
      target: [first.regionDigest, second.regionDigest],
      reference: reference.regionDigest,
      frames: frames.map((frame) => frame.ref),
    })
    const note = `${decision.note}; the a=p placement had no acknowledgement or error before its DA1 control`
    return {
      pass: decision.outcome === "supported",
      response: observed,
      observation: {
        outcome: decision.outcome,
        ...(decision.outcome === "inconclusive" ? { reason: "insufficient-evidence" as const } : {}),
        assertionType: "screenshot",
        screenshotRef: second.ref,
        frames,
        note,
      },
      ...(decision.decidedBy === "a missing region digest"
        ? {
            criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
            tests: [{ id: "review" as const, status: "probe-todo" as const, reason: note }],
          }
        : {}),
      ...(decision.outcome === "supported"
        ? {
            assertions: [
              {
                assertionType: "screenshot" as const,
                kind: "positive" as const,
                expected:
                  "The allocated image placed over the block is pixel-identical, in two captures, to an independent SGR painting of its colour that differs from blank",
                observed,
                note: `decided by ${decision.decidedBy}`,
              },
            ],
          }
        : {}),
    }
  } finally {
    endCaptureLifecycle(ctx)
  }
}

/**
 * Client-chosen lowercase `i=` pixel arm for transmit and display (#34529 Piece 46 Step 2), reached ONLY when
 * uppercase `I=` allocation stayed silent AND `a=q,i=31` returned `OK` (e.g. Warp).
 * Transmits and displays the row's own colour block with lowercase `i=`, then grades Supported ONLY when two
 * captures of the placed block match an independent SGR painting of the same colour distinct from blank — NEVER
 * from `;OK` alone. Every other reading stays Open (`probe-todo`).
 */
async function kittyClientIdImagePixels(
  ctx: TermProbeSource,
  id: KittyImageRow,
  imageId: number,
  silentTransfer: TerminalQueryOutcome,
  graphicsQuery: TerminalQueryOutcome,
): Promise<ProbeCallbackResult> {
  const capture = ctx.capture
  const calibrated = ctx.captureGeometry?.geometry
  if (!capture || ctx.captureKind === "text-cells" || !calibrated) {
    return kittyUnobservableResult(
      id,
      "a=q,i=31 answered OK after silent I= transfer, but client-id (i=) transmit/display is graded Yes only by captured pixels, never by OK alone",
    )
  }
  const grid = Object.create(ctx, {
    rows: { value: calibrated.textHeight / calibrated.cellHeight },
    cols: { value: calibrated.textWidth / calibrated.cellWidth },
  }) as TermProbeSource
  const refusal = sgrCaptureTooSmall(grid, id)
  if (refusal) return refusal
  const reported = await captureRegionGeometry(grid, id, { region: { ...KITTY_REGION }, ...KITTY_BOUNDS })
  if ("pass" in reported) return reported
  const geometry = reported.geometry
  if (!geometry) {
    return kittyUnobservableResult(
      id,
      "this client-id (i=) pixel arm reported no cell-to-pixel geometry, so the placement block cannot be aligned to cells",
    )
  }
  const size = kittyBlockPixels(geometry)
  const frames: ObservationFrame[] = []
  const shoot = async (role: "control" | "target", label: string) => {
    const frame = await capture({ role, label, cells: { ...KITTY_REGION }, pixelGeometry: geometry })
    frames.push(frame)
    return frame
  }
  beginCaptureLifecycle(ctx)
  try {
    ctx.write(KITTY_CLEAR)
    ctx.write(kittyPark())
    const blank = await shoot("control", "Blank block captured before client-id (i=) transmit and placement")
    const clientTransfer = await ctx.queryWithSentinelOutcome(
      kittyClientIdTransfer(imageId, { ...size, rgb: KITTY_ROW_IMAGES[id].image }),
      kittyReplyFrame({ i: String(imageId) }),
    )
    const transferMsg = clientTransfer.match?.[2]
    const transferError =
      clientTransfer.reason === "reply" && transferMsg !== undefined && transferMsg !== "OK" ? transferMsg : undefined
    ctx.write(kittyBlockOrigin())
    const blockPlacement = await ctx.queryWithSentinelOutcome(
      kittyPlace(imageId),
      kittyReplyFrame({ i: String(imageId) }),
    )
    ctx.write(kittyPark())
    const first = await shoot("target", `Client-id (i=${String(imageId)}) image placed over the block with a=p`)
    await kittyWait(KITTY_GAP_MS * KITTY_WAIT_FACTOR)
    const second = await shoot("target", "The same client-id (i=) placement re-captured after a delayed interval")
    ctx.write(kittyDeletePlacements(imageId))
    kittyPaintReference(ctx, KITTY_ROW_IMAGES[id].image)
    const reference = await shoot("control", "Independent SGR reference in the row's own image colour, same block")
    const placementMsg = blockPlacement.match?.[2]
    const placementError =
      transferError ??
      (blockPlacement.reason === "reply" && placementMsg !== undefined && placementMsg !== "OK"
        ? placementMsg
        : undefined)
    const decision = decideKittyDisplayPixels({
      blank: blank.regionDigest,
      target: [first.regionDigest, second.regionDigest],
      reference: reference.regionDigest,
      ...(placementError !== undefined ? { placementError } : {}),
    })
    const observed = JSON.stringify({
      id,
      region: KITTY_REGION,
      imageId,
      mode: "client-id-i",
      uppercaseI: { reason: silentTransfer.reason, raw: silentTransfer.raw },
      query: { reason: graphicsQuery.reason, raw: graphicsQuery.raw },
      clientTransfer: { reason: clientTransfer.reason, raw: clientTransfer.raw },
      blockPlacement: { reason: blockPlacement.reason, raw: blockPlacement.raw },
      blank: blank.regionDigest,
      target: [first.regionDigest, second.regionDigest],
      reference: reference.regionDigest,
      frames: frames.map((frame) => frame.ref),
    })
    const note = `${decision.note}; transmitted and placed with client-chosen i= after a=q,i=31 answered OK`
    return {
      pass: decision.outcome === "supported",
      response: observed,
      observation: {
        outcome: decision.outcome,
        ...(decision.outcome === "inconclusive" ? { reason: "insufficient-evidence" as const } : {}),
        assertionType: "screenshot",
        screenshotRef: second.ref,
        frames,
        note,
      },
      ...(decision.decidedBy === "a missing region digest"
        ? {
            criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
            tests: [{ id: "review" as const, status: "probe-todo" as const, reason: note }],
          }
        : {}),
      ...(decision.outcome === "supported"
        ? {
            assertions: [
              {
                assertionType: "screenshot" as const,
                kind: "positive" as const,
                expected:
                  "The client-id (i=) image transmitted and placed over the block is pixel-identical, in two captures, to an independent SGR painting of its colour that differs from blank",
                observed,
                note: `decided by ${decision.decidedBy}`,
              },
            ],
          }
        : {}),
    }
  } finally {
    ctx.write(kittyDeleteImage(imageId))
    endCaptureLifecycle(ctx)
  }
}

/**
 * A named inconclusive for a run that cannot see pixels at all. No image is cited because none was
 * taken, and the note says which measurement is missing rather than implying a negative.
 */
function kittyUnobservableResult(id: string, note: string): ProbeCallbackResult {
  return {
    pass: false,
    criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
    tests: [{ id: "review", status: "probe-todo", reason: `${id}: ${note}` }],
    response: JSON.stringify({ id, note }),
    observation: {
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      assertionType: "query_reply",
      note: `${id}: ${note}`,
    },
  }
}

// WezTerm's library acknowledged both a=t and a=q in the runs with graphics switched on, and ships them off (#48916).
const LIBRARY_GRAPHICS_REPLY_PROBES = new Set([
  "alacritty",
  "ghostty",
  "vt100",
  "vt100-rust",
  "vt220",
  "wezterm",
  "xterm",
])

function quietGraphicsTransfer(
  transfer: TerminalQueryOutcome,
  query: TerminalQueryOutcome,
): ProbeCallbackResult | null {
  const transferNegative = sentinelSilenceResult(transfer, "The RGB image transfer is acknowledged")
  const queryNegative = sentinelSilenceResult(query, "The canonical RGB graphics query is acknowledged")
  if (!transferNegative?.observation || !queryNegative?.observation) return null
  return {
    pass: false,
    observation: queryNegative.observation,
    response: JSON.stringify({ transfer, query }),
    assertions: [...(transferNegative.assertions ?? []), ...(queryNegative.assertions ?? [])],
  }
}

function kittyImageTransferProbe(id: KittyImageRow, display: boolean): ProbeDefinition {
  // The library arm draws through the source (#30932 AC1), so its call log holds the number and a replay hands it
  // back; the live terminal arm draws directly, since no replay speaks for it.
  const newNumber = (draw: () => string) => (Number.parseInt(draw().slice(0, 8), 16) % 0xfffffffe) + 1
  return {
    ...probe(
      id,
      (ctx) => {
        const imageNumber = newNumber(() => ctx.randomUUID())
        let imageId: number | null = null
        try {
          if (ctx.queryWithSentinelOutcome) {
            // The library arm's own transfer request is a=t, and a library that answers only a=q stays
            // silent on it. When that silent read decides nothing, one same-run canonical query asks
            // whether graphics is refused at all. The audited reply routes can also grade two fenced silences.
            const transfer = ctx.queryWithSentinelOutcome(
              imageTransferRequest(imageNumber, id),
              allocationReply(imageNumber),
            )
            const uploaded = allocationOutcomeResult(transfer, imageNumber)
            imageId = uploaded.imageId
            if (uploaded.silent) {
              const graphics = ctx.queryWithSentinelOutcome(GRAPHICS_QUERY, GRAPHICS_QUERY_REPLY)
              const refusal = kittyGraphicsRefusalCode(graphics.raw)
              if (refusal) {
                return display
                  ? kittyDisplayWithoutTransmit(refusal, imageNumber)
                  : kittyGraphicsRefused(graphics.raw, refusal)
              }
              if (LIBRARY_GRAPHICS_REPLY_PROBES.has(ctx.backendName)) {
                const negative = quietGraphicsTransfer(transfer, graphics)
                if (negative) return display ? kittyDisplayWithoutTransmit(null, imageNumber) : negative
              }
            }
            if (uploaded.refusal && display) {
              return kittyDisplayWithoutTransmit(uploaded.refusal, imageNumber)
            }
            if (!imageId || !display) return uploaded.result
            const readImages = ctx.getCellImageCount?.bind(ctx)
            let cells: Omit<NonNullable<Parameters<typeof placementOutcomeResult>[2]>, "after"> | undefined
            if (readImages) {
              const cursor = ctx.getCursor()
              const scrollback = ctx.getScrollback()
              const row = scrollback.totalLines - scrollback.screenLines + cursor.y
              const col = cursor.x
              const before = readImages(row, col)
              const unknownImageId = imageId === 0xffffffff ? 0xfffffffe : 0xffffffff
              const control = ctx.queryWithSentinelOutcome(
                placementRequest(unknownImageId),
                kittyReplyFrame({ i: String(unknownImageId) }),
              )
              cells = { row, col, before, unknown: readImages(row, col), unknownImageId, control }
            }
            const placement = ctx.queryWithSentinelOutcome(
              placementRequest(imageId),
              kittyReplyFrame({ i: String(imageId) }),
            )
            return placementOutcomeResult(
              placement,
              imageId,
              cells && readImages ? { ...cells, after: readImages(cells.row, cells.col) } : undefined,
            )
          }
          const uploaded = allocatedImageResult(ctx.feedCapture(imageTransferRequest(imageNumber, id)), imageNumber)
          imageId = uploaded.imageId
          if (!imageId || !display) return uploaded.result
          const response = ctx.feedCapture(placementRequest(imageId))
          return graphicsQueryResult(response, imageId, "Image placement acknowledged; visible pixels were not tested")
        } finally {
          if (imageId) ctx.feed(`\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`)
        }
      },
      async (ctx) => {
        const imageNumber = newNumber(() => sourceRandomUUID(ctx))
        let imageId: number | null = null
        try {
          const transfer = await ctx.queryWithSentinelOutcome(
            imageTransferRequest(imageNumber, id),
            allocationReply(imageNumber),
          )
          const uploaded = allocationOutcomeResult(transfer, imageNumber)
          imageId = uploaded.imageId
          if (uploaded.silent) {
            const query = await ctx.queryWithSentinelOutcome(GRAPHICS_QUERY, GRAPHICS_QUERY_REPLY)
            const negative = quietGraphicsTransfer(transfer, query)
            if (negative) {
              if (display) return kittyDisplayWithoutTransmit(null, imageNumber)
              return negative
            }
            // #34529 Piece 46 Step 2: if uppercase I= stayed silent while lowercase a=q,i=31 answered OK,
            // transmit and display using client-chosen lowercase i= and grade Yes ONLY by captured pixels.
            if (query.match?.[1] === "OK") {
              return await kittyClientIdImagePixels(ctx, id, imageNumber, transfer, query)
            }
          }
          if (uploaded.refusal && display) {
            return kittyDisplayWithoutTransmit(uploaded.refusal, imageNumber)
          }
          if (!imageId || !display) return uploaded.result
          const placement = await ctx.queryWithSentinelOutcome(
            placementRequest(imageId),
            kittyReplyFrame({ i: String(imageId) }),
          )
          // #34932 (@cto 34932-five-criteria-ruling-2216 item 2): a placement answered by neither an
          // acknowledgement nor an error before its DA1 control reads pixels when this run owns them.
          if (!placement.match && placement.reason === "sentinel" && ctx.capture && ctx.captureKind !== "text-cells") {
            return await kittyDisplayPixels(ctx, imageId, placement)
          }
          return placementOutcomeResult(placement, imageId)
        } finally {
          // Free only the image the terminal explicitly allocated for this probe.
          if (imageId) ctx.write(`\x1b_Ga=d,d=I,i=${imageId},q=2\x1b\\`)
        }
      },
      "query_reply",
    ),
    libAssertionType: display
      ? {
          when: (source) =>
            typeof source.getCellImageCount === "function" || typeof source.getUnhandledSequences === "function",
          then: ["query_reply", "buffer_state"],
          otherwise: ["query_reply"],
        }
      : "query_reply",
  }
}

const OSC21_FOREGROUND_QUERY = "\x1b]21;foreground=?\x1b\\"
const OSC21_REPLY = /\x1b\]21;([^\x07\x1b]*)(?:\x07|\x1b\\)/
const OSC21_RGB = /^rgb:([a-f\d]{1,4})\/([a-f\d]{1,4})\/([a-f\d]{1,4})$/i
/** A color no terminal starts with, and a second one for a library that happens to hold the first. */
const OSC21_SEEDS = ["rgb:12/34/56", "rgb:65/43/21"] as const

/** The one foreground value in an OSC 21 reply. Undefined: no such field, or several. */
function osc21Foreground(reply: string): string | undefined {
  const values =
    OSC21_REPLY.exec(reply)?.[1]
      ?.split(";")
      .filter((field) => field.startsWith("foreground=")) ?? []
  return values.length === 1 ? values[0]?.slice("foreground=".length) : undefined
}

/** Each channel's leading byte, so rgb:12/34/56 and rgb:1212/3434/5656 read as one color. */
function osc21Channels(value: string): string | undefined {
  return OSC21_RGB.exec(value)
    ?.slice(1)
    .map((part) => (part.length === 1 ? part + part : part.slice(0, 2)).toLowerCase())
    .join("/")
}

/** Live's reading of the OSC 21 outcome, shared by both arms (#30554). */
function kittyForegroundOutcomeResult(reply: TerminalQueryOutcome): ProbeCallbackResult {
  return matchedReplyResult(reply, "No OSC 21 reply; color rendering was not tested", kittyForegroundResult)
}

/** A query establishes recognition; this does not test changed colors or pixels. */
function kittyForegroundResult(response: string): ProbeCallbackResult {
  const match = OSC21_REPLY.exec(response)
  if (!match) {
    return unansweredQuery(rawQueryOutcome(response, null), "No OSC 21 reply; color rendering was not tested")
  }
  const value = osc21Foreground(match[0])
  // Kitty's specification: a color that "does not have a defined value" answers with the key and an empty value.
  // That names no color, so asking alone decides nothing (#44175); the library arm sets one first.
  if (value === "") {
    return notTestedResult(
      "The reply carries the key and no value: the foreground color has no defined value. The app form sets no color first, so nothing is decided.",
      { query: OSC21_FOREGROUND_QUERY, raw: response },
    )
  }
  // Kitty replies with RGB. Other encodings are left inconclusive rather than labelled unsupported.
  const pass = value !== undefined && OSC21_RGB.test(value)
  const note = pass
    ? "Foreground query recognized; setting colors and visible rendering were not tested"
    : "OSC 21 replied without one verifiable foreground value; no support conclusion"
  return {
    pass,
    response,
    note,
    observation: { outcome: pass ? "supported" : "inconclusive", assertionType: "query_reply", note },
    ...(pass && {
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "positive" as const,
          expected: "OSC 21 foreground query returns an RGB value",
          observed: match[0],
        },
      ],
    }),
  }
}

/**
 * The library arm sets a color before it asks (#44175, @cpo/term 72cb73cc). libghostty-vt (native) 1.4.0 answered
 * "foreground=" with no value and read Supported. The feature is the whole protocol, set and ask, so the color we
 * set has to come back. The app arm stays ask-only: a set there changes the terminal and needs an ownership grant.
 */
function kittyForegroundSetAndAsk(ctx: LibProbeSource): ProbeCallbackResult {
  const ask = () => {
    const outcome = ctx.queryWithSentinelOutcome?.(OSC21_FOREGROUND_QUERY, OSC21_REPLY)
    const raw = outcome ? outcome.raw : ctx.feedCapture(OSC21_FOREGROUND_QUERY)
    const frame = outcome ? replyFrame(outcome) : (OSC21_REPLY.exec(raw)?.[0] ?? null)
    return {
      result: outcome ? kittyForegroundOutcomeResult(outcome) : kittyForegroundResult(raw),
      raw,
      frame,
      value: frame === null ? undefined : osc21Foreground(frame),
    }
  }
  const first = ask()
  const before = first.value
  // No reply, several values or another encoding: there is no value to put back, so nothing is set.
  if (before === undefined || (before !== "" && !OSC21_RGB.test(before))) return first.result
  const seed = OSC21_SEEDS.find((color) => osc21Channels(color) !== osc21Channels(before)) ?? OSC21_SEEDS[0]
  let second: ReturnType<typeof ask>
  try {
    ctx.feed(`\x1b]21;foreground=${seed}\x1b\\`)
    second = ask()
  } finally {
    // The value from before goes back; an empty one restores "no defined value".
    ctx.feed(`\x1b]21;foreground=${before}\x1b\\`)
  }
  const graded = (pass: boolean | null, note: string): ProbeCallbackResult => ({
    pass: pass === true,
    response: second.raw,
    note,
    observation: {
      outcome: pass === null ? "inconclusive" : pass ? "supported" : "unsupported",
      ...(pass === null && { reason: "insufficient-evidence" as const }),
      assertionType: "query_reply",
      note,
    },
    ...(pass !== null &&
      second.frame !== null && {
        assertions: [
          {
            assertionType: "query_reply" as const,
            kind: pass ? ("positive" as const) : ("negative" as const),
            expected: `OSC 21 reports the foreground color we set, ${seed}`,
            observed: second.frame,
          },
        ],
      }),
  })
  const after = second.value
  if (after === undefined) return graded(null, "No single foreground value came back after we set a color")
  if (after === "") {
    return graded(false, "After we set a color the reply carried the key and no value: the set had no effect")
  }
  const reported = osc21Channels(after)
  if (reported === undefined) {
    return graded(null, "After we set a color the reply used an encoding this test does not read")
  }
  if (reported === osc21Channels(seed)) {
    return graded(true, "The color we set came back; visible rendering was not tested")
  }
  if (reported === osc21Channels(before)) {
    return graded(false, "After we set a color the reply still gave the color from before: the set had no effect")
  }
  return graded(null, "After we set a color the reply gave neither that color nor the one from before")
}

const OSC66_WIDTH = "\x1b]66;w=2; \x07"
const OSC66_SCALE = "\x1b]66;s=2; \x07"

function textSizingResult(
  before: { row: number; col: number },
  { read: widthRead, ...width }: { row: number; col: number; read: object },
  { read: scaleRead, ...scale }: { row: number; col: number; read: object },
  assertionType: "query_reply" | "buffer_state",
): ProbeCallbackResult {
  const widthWorks = width.row === before.row && width.col === before.col + 2
  const scaleWorks = scale.row === width.row && scale.col === width.col + 2
  const pass = widthWorks && scaleWorks
  const note = `Cursor advance: width ${widthWorks ? "verified" : "not verified"}; scale ${scaleWorks ? "verified" : "not verified"}. Glyph appearance needs a visual check.`
  const response = JSON.stringify({ before, width, scale })
  return {
    pass,
    note,
    response,
    observation: { outcome: pass ? "supported" : "unsupported", assertionType, note },
    assertions: [
      {
        assertionType: assertionType,
        kind: pass ? "positive" : "negative",
        expected: "Each OSC 66 width/scale sequence advances two columns without changing row",
        observed: response,
        // Either size alone can say no. A yes needs both, and the scale is asked last.
        [DECIDED_ON]: widthWorks ? { sent: OSC66_SCALE, read: scaleRead } : { sent: OSC66_WIDTH, read: widthRead },
      },
    ],
  }
}

/**
 * Only an isolated headless backend may receive this disposable OSC 52 nonce.
 * A loaded artifact that answers the write query with no bytes, and has no host-recipe cause,
 * has no engine-callback witness for the clipboard. That silence stays not-tested.
 * A pass, a host-recipe cause, an observation, a nonempty reply, or a callback with no loaded
 * binary keeps the measured roundtrip. A listed reply-path audit still replaces an empty capture.
 */
const ENGINE_CLIPBOARD_NOTE = "engine copy_to_clipboard callback read via getClipboardState, no reply bytes"

function headlessOsc52Write(ctx: LibProbeSource): ProbeCallbackResult {
  if (typeof ctx.getClipboardState !== "function") return headlessOsc52WriteWithoutWitness(ctx)
  const control = btoa(`terminfo-osc52-control-${ctx.randomUUID()}`)
  ctx.feed(`\x1b]52;c;${control}\x07`)
  const controlled = ctx.getClipboardState().writes
  const controlVerified = controlled.some((write) => write.selector === "c" && write.payload === control)
  const priorWrites = new Set(controlled.map((write) => JSON.stringify([write.selector, write.payload])))
  const nonce = `terminfo-osc52-${ctx.randomUUID()}`
  const encoded = btoa(nonce)
  ctx.feed(`\x1b]52;c;${encoded}\x07`)
  const retained = ctx.getClipboardState()
  // #32091: the declared clipboard-load recipe query still runs, so a native host route retains its capture. The
  // callback result below reads only the engine's retained write; the query's reply or silence does not decide it, and a
  // silent read carries the audited host-input cause (kitty's default read-clipboard-ask waits on a human).
  const query = "\x1b]52;c;?\x07"
  const outcome = ctx.queryWithSentinelOutcome?.(query, osc52Reply)
  const raw = outcome ? outcome.raw : ctx.feedCapture(query)
  const readEmpty = outcome
    ? sentinelSilenceResult(outcome, "OSC 52 c query returns the exact written nonce") !== null || raw === ""
    : raw === ""
  const explain = (result: ProbeCallbackResult) => emptyNativeHostReply(ctx, result, query, readEmpty)
  const targetWrites = retained.writes.filter(
    (write) => !priorWrites.has(JSON.stringify([write.selector, write.payload])),
  )
  const writes = targetWrites.map((write) => ({ selector: write.selector, payload: write.payload }))
  const match = targetWrites.find((write) => write.selector === "c" && write.payload === encoded)
  const note = [
    ENGINE_CLIPBOARD_NOTE,
    match?.text !== undefined ? `text ${match.text}` : undefined,
    match?.decodeError !== undefined ? `decodeError ${match.decodeError}` : undefined,
    retained.pasteSelector !== undefined ? `paste ${retained.pasteSelector}` : undefined,
    match === undefined && writes.length > 0
      ? `retained selectors ${writes.map((write) => write.selector).join(",")} did not match`
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join("; ")
  const expected = JSON.stringify({ selector: "c", payload: encoded })
  const state = { writes }
  if (!controlVerified) return explain(notTestedResult(NO_SAME_PATH_CONTROL, { control, controlled, ...state }))
  if (match) {
    return explain(
      parserStateResult(
        true,
        expected,
        { selector: match.selector, payload: match.payload },
        note,
        undefined,
        "query_reply",
      ),
    )
  }
  if (writes.length === 0) {
    return explain(
      notTestedResult("control OSC 52 c write recorded but the probe write was not; same-run observations disagree", {
        control,
        controlled,
        ...state,
      }),
    )
  }
  return explain(parserStateResult(null, expected, state, note, undefined, "query_reply"))
}

const OSC52_WRITE_NO_WITNESS =
  "Open: no clipboard state to read the write from. This library hands its clipboard writes to no hook our test watches, and reading them back would grade OSC 52 read, not the write."

/**
 * #38772 (@cpo/term f281df2f, 3ad6dc0e): OSC 52 write grades only the write direction. With no clipboard-state witness
 * the only evidence is the read-back, which is the read's, so a write the read-back would decide stays open, keeping
 * its bytes. An undecided read-back and a harness fault keep their own records.
 */
function headlessOsc52WriteWithoutWitness(ctx: LibProbeSource): ProbeCallbackResult {
  const measured = headlessClipboardRoundtrip(ctx)
  if ((measured.hostRecipeCauses?.length ?? 0) > 0) return measured
  const outcome = measured.observation?.outcome
  if (measured.pass || outcome === "supported" || outcome === "unsupported") {
    return {
      pass: false,
      response: measured.response ?? "",
      note: OSC52_WRITE_NO_WITNESS,
      tests: [{ id: "criterion", status: "probe-todo", reason: OSC52_WRITE_NO_WITNESS }],
    }
  }
  const identity = ctx.runtimeIdentity
  const unauditedSilence =
    !measured.pass &&
    measured.observation === undefined &&
    (measured.response ?? "") === "" &&
    identity !== undefined &&
    "loadedBinary" in identity
  if (!unauditedSilence) return measured
  return notTestedResult("clipboard write state", { response: "" })
}

/**
 * Name the engine-reported permission under which the read ran, including how its default differs.
 */
function withClipboardControlNote(ctx: LibProbeSource, result: ProbeCallbackResult): ProbeCallbackResult {
  const control = typeof ctx.getClipboardState === "function" ? ctx.getClipboardState().control : undefined
  // Only a measured observation carries the note; a not-tested result keeps its own reason.
  const observation = result.observation
  if (control === undefined || observation === undefined || control.includes("osc52=OnlyCopy")) return result
  const note = control.includes("osc52=CopyPaste")
    ? "read under harness-supplied osc52=CopyPaste; Alacritty's default OnlyCopy disables clipboard reads"
    : `read under harness-supplied clipboard_control ${control.join(" ")}; kitty's default read-clipboard-ask asks a human before answering a read`
  const join = (prior: string | undefined) => (prior ? `${prior}; ${note}` : note)
  return { ...result, note: join(result.note), observation: { ...observation, note: join(observation.note) } }
}

/**
 * A library that ships with clipboard reads off (#48916): Alacritty's default OnlyCopy. Its silence is a no only with
 * the controls of this same run beside it: the engine reports that setting, stored the text just written, and still
 * answers DA1.
 */
function clipboardReadsOffAsShipped(
  ctx: LibProbeSource,
  nonce: string,
  query: string,
  raw: string,
): ProbeCallbackResult | null {
  const clipboard = ctx.getClipboardState?.()
  if (raw !== "" || !clipboard?.control?.includes("osc52=OnlyCopy")) return null
  const stored = clipboard.writes?.some((write) => write.selector === "c" && write.text === nonce) === true
  const da1 = ctx.feedCapture("\x1b[c")
  if (!stored || !/\x1b\[\?[\d;]+c/.test(da1)) return null
  return observedHostCause(
    ctx,
    parserStateResult(
      false,
      "OSC 52 c query returns the exact written nonce",
      { query, response: raw, setting: clipboard.control, stored, da1 },
      "The library ships with osc52=OnlyCopy: it stored the text written in this run and answered DA1, and sent nothing for the clipboard read",
      undefined,
      "query_reply",
    ),
    "clipboard-load",
    "clipboard-read-permission",
    query,
    true,
  )
}

function headlessClipboardRoundtrip(ctx: LibProbeSource): ProbeCallbackResult {
  const nonce = `terminfo-osc52-${ctx.randomUUID()}`
  const encoded = btoa(nonce)
  const pasteBefore = ctx.getClipboardState?.().pasteSelector
  ctx.feed(`\x1b]52;c;${encoded}\x07`)
  const query = "\x1b]52;c;?\x07"
  const outcome = ctx.queryWithSentinelOutcome?.(query, osc52Reply)
  const raw = outcome ? outcome.raw : ctx.feedCapture(query)
  // CTO d5f41664: unmatched/partial bytes lose the old per-capture empty attribution deliberately.
  // A qualified read negative leaves the write unobservable unless a clipboard-state witness is wired.
  const readNegative = outcome
    ? sentinelSilenceResult(outcome, "OSC 52 c query returns the exact written nonce") !== null
    : false
  const empty = readNegative || raw === ""
  const writeUnobservable = readNegative && typeof ctx.getClipboardState !== "function"
  const reason =
    "Open: our test cannot see the clipboard. Asking for it back (OSC 52) got no answer, and nothing else in our test watches the clipboard."
  const result: ProbeCallbackResult = writeUnobservable
    ? { pass: false, note: reason, tests: [{ id: "criterion", status: "probe-todo", reason }] }
    : headlessClipboardResult(empty ? "" : raw, nonce)
  const handoff = empty ? clipboardPasteHandoff(ctx, pasteBefore) : null
  if (handoff) return handoff
  const off = clipboardReadsOffAsShipped(ctx, nonce, query, raw)
  if (off) return off
  return withClipboardControlNote(ctx, emptyNativeHostReply(ctx, { ...result, response: raw }, query, empty))
}

/**
 * routes-16 row 1 (32472): vt100 0.16.2 hands an OSC 52 read to its `paste_from_clipboard` callback and
 * keeps no clipboard of its own, so the read has no reply to grade. The witness the backend already
 * exposes is the engine's own paste selector: absent before the read and "c" after it. A selector that
 * was already set, or one that stays absent, proves nothing and keeps the existing inconclusive result.
 */
function clipboardPasteHandoff(ctx: LibProbeSource, before: string | undefined): ProbeCallbackResult | null {
  const after = ctx.getClipboardState?.().pasteSelector
  if (before !== undefined || after !== "c") return null
  return declaredUntestableResult(
    "Untestable (passed to the app): the library sent no reply and handed this read to the app through its clipboard callback, seen in this run.",
    { pasteSelector: { before: null, after } },
  )
}

/** A read negative needs a qualified reply path; a fresh typed app handoff does not grade reply support. */
function headlessClipboardRead(ctx: LibProbeSource): ProbeCallbackResult {
  const nonce = `terminfo-osc52-${ctx.randomUUID()}`
  const pasteBefore = ctx.getClipboardState?.().pasteSelector
  ctx.feed(`\x1b]52;c;${btoa(nonce)}\x07`)
  if (ctx.queryWithSentinelOutcome) {
    const outcome = ctx.queryWithSentinelOutcome("\x1b]52;c;?\x07", osc52Reply)
    const expected = "OSC 52 c query returns the exact written nonce"
    const silence = sentinelSilenceResult(outcome, expected)
    const empty = measuredSilence(outcome, expected)
    const handoff = empty ? clipboardPasteHandoff(ctx, pasteBefore) : null
    if (handoff) return handoff
    const off = clipboardReadsOffAsShipped(ctx, nonce, "\x1b]52;c;?\x07", outcome.raw)
    if (off) return off
    return withClipboardControlNote(
      ctx,
      emptyNativeHostReply(
        ctx,
        silence ?? { ...headlessClipboardResult(outcome.raw, nonce), response: outcome.raw },
        "\x1b]52;c;?\x07",
        silence !== null,
      ),
    )
  }
  const raw = ctx.feedCapture("\x1b]52;c;?\x07")
  const handoff = raw === "" ? clipboardPasteHandoff(ctx, pasteBefore) : null
  if (handoff) return handoff
  const off = clipboardReadsOffAsShipped(ctx, nonce, "\x1b]52;c;?\x07", raw)
  if (off) return off
  return withClipboardControlNote(
    ctx,
    emptyNativeHostReply(ctx, headlessClipboardResult(raw, nonce), "\x1b]52;c;?\x07", raw === ""),
  )
}

function headlessClipboardResult(response: string, nonce: string): ProbeCallbackResult {
  const frames = response.matchAll(/\x1b\]52;c;([^\x07\x1b]*)(?:\x07|\x1b\\)/g)
  let sawCompleteFrame = false
  let sawInvalidFrame = false
  for (const frame of frames) {
    sawCompleteFrame = true
    const data = frame[1] ?? ""
    try {
      if (btoa(atob(data)) !== data) {
        sawInvalidFrame = true
        continue
      }
      if (atob(data) === nonce) {
        const note = "Isolated backend returned the exact OSC 52 clipboard nonce"
        return {
          pass: true,
          response,
          note,
          observation: { outcome: "supported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: "positive",
              expected: "OSC 52 c query returns the exact written nonce",
              observed: frame[0],
            },
          ],
        }
      }
    } catch {
      sawInvalidFrame = true
    }
  }
  const reason =
    sawInvalidFrame || (response.length > 0 && !sawCompleteFrame)
      ? "invalid-reply"
      : sawCompleteFrame
        ? "insufficient-evidence"
        : "no-response"
  const note =
    reason === "invalid-reply"
      ? "No complete, canonical OSC 52 c reply was received from the isolated backend"
      : reason === "insufficient-evidence"
        ? "OSC 52 c replied with data other than the written nonce"
        : "No OSC 52 c query response from the isolated backend"
  if (response.length === 0) {
    return { ...replyFailure(note), response, note }
  }
  return {
    pass: false,
    response,
    note,
    observation: { outcome: "inconclusive", reason, assertionType: "query_reply", note },
  }
}

function liveClipboardNotTested(refusal?: string): ProbeCallbackResult {
  const note = refusal ?? "No owned clipboard fixture on this run for this probe; OSC 52 was not sent"
  return {
    pass: false,
    note,
    hostGap: "no-clipboard-fixture" as const,
    tests: [{ id: "criterion", status: "probe-todo", reason: note }],
  }
}

const osc52Reply = /\x1b\]52;c;([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/

/**
 * #44175 row 14: a terminal that fetches the clipboard while it already answers the DA1 sentinel sends its OSC 52
 * reply with that one DA1 answer inside it. xterm 414 sends ESC ] 52 ; c ; then ESC [ ? 64 ; ... c, then the text
 * and BEL. The reply pattern cannot match across the DA1 answer, so the shared reader reports a sentinel outcome
 * with no match, and the read took that for silence.
 */
const osc52ReplyAroundSentinel = /\x1b\]52;c;([A-Za-z0-9+/=]*)\x1b\[\?[0-9;]+c([A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/

/**
 * The one complete OSC 52 c reply in a read: its bytes as they arrived and its base64 text. A matched reply is read
 * as before; a sentinel outcome is read with one complete DA1 answer taken out of the reply's middle.
 */
function osc52Frame(outcome: TerminalQueryOutcome): { readonly bytes: string; readonly encoded: string } | undefined {
  if (outcome.reason === "reply" && outcome.match) {
    const plain = osc52Reply.exec(outcome.raw)
    return plain ? { bytes: plain[0], encoded: plain[1] ?? "" } : undefined
  }
  if (outcome.reason !== "sentinel") return undefined
  const around = osc52ReplyAroundSentinel.exec(outcome.raw)
  return around ? { bytes: around[0], encoded: `${around[1] ?? ""}${around[2] ?? ""}` } : undefined
}

/**
 * The decoded text of a well-formed canonical OSC 52 c reply; undefined for anything else, which
 * clipboardQueryResult then grades by name (no reply, invalid reply).
 */
function decodedOsc52Reply(outcome: TerminalQueryOutcome): string | undefined {
  const encoded = osc52Frame(outcome)?.encoded
  // A base64 alphabet and length check first, so atob cannot throw and no catch hides a reply.
  if (encoded === undefined || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return undefined
  const decoded = atob(encoded)
  return btoa(decoded) === encoded ? decoded : undefined
}

interface SettledClipboardReply {
  readonly outcome: TerminalQueryOutcome
  readonly ownEarlierNonce?: string
  readonly requeries: number
  readonly elapsedMs: number
  /** Each reply in order: ms since the first query and whether it carried the probe's own earlier nonce. */
  readonly replies: readonly { atMs: number; own: boolean }[]
}

/**
 * #33145 (@cto 7fd99ad2): a terminal may answer OSC 52 read from its own earlier write for a moment after another
 * client takes the selection (Ghostty 1.4.0, under 0.5 s). Re-query only while the reply is well-formed and equals
 * the probe's OWN earlier nonce, on the write leg's deadline and poll; any other reply decides at once.
 */
async function settledClipboardReply(
  query: () => Promise<TerminalQueryOutcome>,
  options: {
    readonly ownEarlierNonce?: string
    readonly deadlineMs: number
    readonly pollMs: number
    readonly now: () => number
  },
): Promise<SettledClipboardReply> {
  const own = options.ownEarlierNonce
  const startedAt = options.now()
  const replies: { atMs: number; own: boolean }[] = []
  let outcome = await query()
  let isOwn = own !== undefined && decodedOsc52Reply(outcome) === own
  replies.push({ atMs: 0, own: isOwn })
  let requeries = 0
  while (isOwn && options.now() - startedAt < options.deadlineMs) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, options.pollMs)
    })
    const atMs = options.now() - startedAt
    outcome = await query()
    requeries += 1
    isOwn = decodedOsc52Reply(outcome) === own
    replies.push({ atMs, own: isOwn })
  }
  return {
    outcome,
    ...(own !== undefined && { ownEarlierNonce: own }),
    requeries,
    elapsedMs: replies.at(-1)?.atMs ?? 0,
    replies,
  }
}

function clipboardQueryResult(
  outcome: TerminalQueryOutcome,
  expected: string,
  settled?: SettledClipboardReply,
): ProbeCallbackResult {
  const frame = osc52Frame(outcome)
  if (!frame) {
    const reason = outcome.raw ? "invalid-reply" : "no-response"
    if (outcome.raw.length === 0) {
      return replyFailure("No complete OSC 52 c reply")
    }
    return {
      pass: false,
      observation: {
        outcome: "inconclusive",
        reason,
        assertionType: "query_reply",
        note: "No complete OSC 52 c reply",
      },
    }
  }
  const encoded = frame.encoded
  let decoded: string
  try {
    decoded = atob(encoded)
    if (btoa(decoded) !== encoded) throw new Error("Noncanonical base64")
  } catch {
    return {
      pass: false,
      observation: {
        outcome: "inconclusive",
        reason: "invalid-reply",
        assertionType: "query_reply",
        note: "The clipboard text in the reply is not valid base64",
      },
    }
  }
  const pass = decoded === expected
  if (!pass) {
    const requeries = settled?.requeries ?? 0
    const note =
      settled?.ownEarlierNonce !== undefined && decoded === settled.ownEarlierNonce
        ? `OSC 52 reply carried own earlier nonce for ${settled.elapsedMs} ms (${requeries} re-queries)`
        : `OSC 52 reply carried a value other than the independently written nonce (length=${Buffer.byteLength(decoded)}, sha256=${createHash("sha256").update(decoded).digest("hex")})`
    return {
      pass: false,
      response: frame.bytes,
      note,
      observation: { outcome: "inconclusive", reason: "insufficient-evidence", assertionType: "query_reply", note },
      // Undecided, not broken: the fixture verified by independent read that the selection held the nonce before
      // this query, so neither a stale own write nor a foreign value means the test failed (#33145, @cto 0fc1f5db).
      tests: [{ id: "criterion", status: "probe-todo", reason: note }],
    }
  }
  const settleNote =
    settled && settled.requeries > 0
      ? `OSC 52 read returned the probe's own earlier write nonce for ${settled.elapsedMs} ms before the independently written nonce (${settled.requeries} re-queries; replies at ${settled.replies.map((reply) => `+${reply.atMs}ms ${reply.own ? "own" : "written"}`).join(", ")})`
      : undefined
  return {
    pass: true,
    response: frame.bytes,
    observation: {
      outcome: "supported",
      assertionType: "query_reply",
      ...(settleNote && { note: settleNote }),
    },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: "positive" as const,
        expected: "OSC 52 c returns the independently written nonce",
        observed: frame.bytes,
      },
    ],
  }
}

export const NOTIFICATION_UNREAD =
  "The terminal didn't answer the position question sent after the notification command, so nothing shows that it had read the command"

/**
 * One notification command, read back from the desktop service of this run. Silence is a No only when the terminal had
 * read the command and the record still worked afterwards: a position question goes out behind the command and the
 * wait starts at its answer, and one more control notification must arrive after the wait (#34529).
 */
async function liveNotificationProbe(ctx: TermProbeSource, selector: "9" | "99" | "777"): Promise<ProbeCallbackResult> {
  if (selector === "9" && !ctx.withNotificationObserver && ctx.editorOsc9Notification) {
    return editorOsc9NotificationResult(ctx)
  }
  if (!ctx.withNotificationObserver && ctx.readCmuxNotifications) {
    return gradeCmuxNotification(await ctx.readCmuxNotifications(), selector)
  }
  if (!ctx.withNotificationObserver) {
    const note = `No owned desktop notification observer for OSC ${selector}`
    return {
      pass: false,
      note,
      hostGap: "no-notification-observer" as const,
      tests: [{ id: "criterion", status: "probe-todo", reason: note }],
    }
  }
  type NotificationFixtureArg = Parameters<Parameters<NonNullable<TermProbeSource["withNotificationObserver"]>>[0]>[0]
  let capturedFixture: NotificationFixtureArg | undefined
  let nonce = ""
  let sequence = ""
  let deadlineMs = 0
  let focusedBefore: string | undefined
  let focusedAfter: string | undefined
  let ownedWindowId: string | undefined
  let helperWindowId: string | undefined
  let focusError: string | undefined
  let position: Awaited<ReturnType<TermProbeSource["queryCursorPosition"]>> = null
  let closing: Awaited<ReturnType<NotificationFixtureArg["closingControl"]>> = {
    refusal: "No control notification was sent after the wait",
  }
  let observed: ReturnType<NotificationFixtureArg["readSince"]> = {
    entries: [],
    problems: [],
  }
  // Return a constant ProbeCallbackResult from the observer callback so viprobe verifies call order and completion
  // without comparing JSON.stringify(fixture.*) strings whose key order changes under viprobe canonical encoding (#30932).
  await ctx.withNotificationObserver(async (fixture): Promise<ProbeCallbackResult> => {
    capturedFixture = fixture
    nonce = `terminfo-notify-${sourceRandomUUID(ctx)}`
    sequence =
      selector === "9"
        ? `\x1b]9;${nonce}\x07`
        : selector === "99"
          ? `\x1b]99;;${nonce}\x1b\\`
          : `\x1b]777;notify;${nonce};${nonce}\x07`
    deadlineMs = Math.min(fixture.deadlineMs, 2000)
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      throw new Error("Notification observation needs a positive deadline")
    }
    let wrote = false
    const observe = async (readFocus?: () => Promise<string>): Promise<void> => {
      const cursor = fixture.cursor()
      focusedBefore = await readFocus?.()
      ctx.write(sequence)
      wrote = true
      position = await ctx.queryCursorPosition()
      focusedAfter = await readFocus?.()
      const deadline = sourceNow(ctx) + deadlineMs
      for (;;) {
        observed = fixture.readSince(cursor)
        const remaining = deadline - sourceNow(ctx)
        if (remaining <= 0) break
        await new Promise<void>((resolve) => {
          setTimeout(resolve, Math.min(25, remaining))
        })
      }
      closing = await fixture.closingControl()
      observed = fixture.readSince(cursor)
    }
    if (ctx.input?.focusRoundTrip) {
      try {
        const focus = await ctx.input.focusRoundTrip(observe)
        ownedWindowId = focus.ownedWindowId
        helperWindowId = focus.helperWindowId
      } catch (error) {
        focusError = error instanceof Error ? error.message : String(error)
        // A failed move may still permit positive delivery; never repeat a target write.
        if (!wrote) await observe()
      }
    } else {
      await observe()
      focusError = "No owned fixture can hold the terminal unfocused"
    }
    return {
      pass: false,
      tests: [{ id: "criterion", status: "probe-todo", reason: "notification observer completed" }],
    }
  })
  if (!capturedFixture) {
    throw new Error(`Notification observer did not invoke its callback for OSC ${selector}`)
  }
  const fixture = capturedFixture
  const matches = observed.entries.filter((entry) => entry.body.includes(nonce) || entry.summary.includes(nonce))
  const unfocusedAtWrite =
    helperWindowId !== undefined &&
    helperWindowId !== ownedWindowId &&
    focusedBefore === helperWindowId &&
    focusedAfter === helperWindowId
  const missing = [
    ...(fixture.terminalSideControl === undefined
      ? [
          fixture.terminalSideControlRefusal ??
            "No control Notify sent from the terminal's own process environment was recorded in this window",
        ]
      : []),
    ...(fixture.terminalBus.state !== "same" ? [fixture.terminalBus.reason] : []),
    ...(fixture.profile.state !== "default" ? [fixture.profile.reason] : []),
    ...(!unfocusedAtWrite
      ? [focusError ?? "Terminal was not proven unfocused immediately before and after the target write"]
      : []),
    ...(ctx.mux && !fixture.outerTerminalRecord
      ? [fixture.outerTerminalRecordRefusal ?? "No matching outer-terminal record for this multiplexer"]
      : []),
    ...observed.problems,
  ]
  // Silence that shows nothing about the terminal: it hadn't read the command, or the record no longer worked.
  const gap = position === null ? NOTIFICATION_UNREAD : "refusal" in closing ? closing.refusal : undefined
  // A parse loss makes notification rows Open even if another recorded call happens to match.
  const supported = matches.length > 0 && observed.problems.length === 0
  const unsupported = matches.length === 0 && missing.length === 0 && gap === undefined
  const outcome = supported ? "supported" : unsupported ? "unsupported" : "inconclusive"
  const response = JSON.stringify({
    selector,
    nonce,
    sequence,
    deadlineMs,
    recordPath: fixture.recordPath,
    busInTerminalEnvironment: fixture.terminalBus,
    controlRecorded: fixture.control,
    terminalSideControl: fixture.terminalSideControl,
    positionAnswer: position,
    closingControl: closing,
    defaultProfile: fixture.profile,
    noNonceCallByDeadline: matches.length === 0,
    unfocusedAtWrite: {
      verified: unfocusedAtWrite,
      ownedWindowId,
      helperWindowId,
      focusedBefore,
      focusedAfter,
      error: focusError,
    },
    outerTerminalRecord: fixture.outerTerminalRecord,
    notifications: observed.entries,
    problems: observed.problems,
    missing,
  })
  const note = supported
    ? `OSC ${selector} delivered the run nonce to the owned desktop service`
    : unsupported
      ? `OSC ${selector} sent no nonce Notify within ${deadlineMs}ms after ${ctx.insideMultiplexer ? "the multiplexer" : "the terminal"} had read it, on the qualified default, unfocused run`
      : `OSC ${selector} delivery remains open: ${missing.join("; ")}`
  // Not tested rather than invalid: this attempt says nothing against an earlier result of the same terminal.
  if (!supported && gap !== undefined) {
    return { pass: false, response, note: gap, tests: [{ id: "criterion", status: "probe-todo", reason: gap }] }
  }
  if (
    !supported &&
    matches.length === 0 &&
    ownedWindowId !== undefined &&
    (focusedBefore === ownedWindowId || focusedAfter === ownedWindowId)
  ) {
    const reason = "Notification negative trial invalid: the terminal was focused at the target write"
    return { pass: false, response, note: reason, tests: [{ id: "criterion", status: "probe-invalid", reason }] }
  }
  return {
    pass: supported,
    response,
    note,
    observation: {
      outcome,
      assertionType: "notification",
      note,
      ...(outcome === "inconclusive" ? { reason: "insufficient-evidence" as const } : {}),
    },
    ...(supported || unsupported
      ? {
          assertions: [
            {
              assertionType: "notification" as const,
              kind: supported ? ("positive" as const) : ("negative" as const),
              expected: "The terminal sends a Notify carrying the target OSC nonce to the owned desktop service",
              observed: response,
              [DECIDED_ON]: { sent: sequence, read: observed },
            },
          ],
        }
      : {}),
  }
}

/** PTY bytes seen this long after the press refuse the sample; a bare shift sends none in any default key mode. */
const REAL_KEY_SILENCE_MS = 200

/**
 * #33145 (@cto 70645b74): the owned X display gives the terminal one real key event before an OSC 52 write, as
 * on any used terminal, because its selection claim carries its last input-event time. The press must reach the
 * application as zero bytes (a report-all-keys keyboard mode would send one for shift), so it runs inside a PTY
 * read and anything that arrives refuses the sample by name.
 */
async function realKeyEventBeforeWrite(
  ctx: TermProbeSource,
  press: () => Promise<void>,
  label: "OSC 52" | "OSC 5522" = "OSC 52",
): Promise<ProbeCallbackResult | undefined> {
  const invalid = (note: string): ProbeCallbackResult => ({
    pass: false,
    note,
    tests: [{ id: "criterion", status: "probe-invalid", reason: note }],
  })
  if (!ctx.readInjected) {
    return invalid(
      `Real key event before the ${label} write needs the PTY read that proves it sent the application no bytes; this source has none`,
    )
  }
  let outcome: TerminalQueryOutcome
  try {
    outcome = await ctx.readInjected(/[\s\S]/, REAL_KEY_SILENCE_MS, press)
  } catch (error) {
    return invalid(error instanceof Error ? error.message : String(error))
  }
  if (outcome.match || outcome.raw.length > 0) {
    return invalid(
      `Real key event before the ${label} write put ${Buffer.byteLength(outcome.raw)} bytes into the application (base64 ${outcome.rawBase64}); sample refused`,
    )
  }
  return undefined
}

const QUESTION_WAIT_MS = 1000
// Wait 1,000 ms after the last OSC 52 read answer before taking the final list of visible windows so a
// permission dialog that opens a moment later is not missed (#34529 Piece 93).
const CONHOST_OSC52_LATE_WINDOW_WAIT_MS = 1_000

/**
 * Pictures of the empty screen around a clipboard query, for an app whose own answer to a silent read is written down
 * nowhere. A question inside the window changes the picture; one in a window of its own makes the picture step refuse.
 * The returned step says whether nothing appeared, with the frames, or which window did.
 */
async function pictureBeforeQuestion(ctx: TermProbeSource, id: string) {
  const read = collectorRegionRead(ctx)
  if (!read || ctx.captureKind === "text-cells") return undefined
  const region = { top: 3, left: 1, bottom: ctx.rows, right: ctx.cols }
  const measured = await captureRegionGeometry(ctx, id, { region, sentinel: { row: 1, col: 1 }, cursorRow: 2 }, true)
  if ("pass" in measured) return undefined
  ctx.write("\x1b[2J\x1b[H")
  beginCaptureLifecycle(ctx)
  const picture = (role: "control" | "target", label: string) =>
    read({
      role,
      label: `${id}: ${label}`,
      region,
      noOtherWindow: true,
      ...(measured.geometry && { pixelGeometry: measured.geometry }),
    })
  const pair = await captureStabilityPair(
    id,
    "screenshot",
    () => picture("control", "before the clipboard query, first"),
    () => picture("control", "before the clipboard query, second"),
  )
  if (pair.refusal) return undefined
  return async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, QUESTION_WAIT_MS)
    })
    let after: Awaited<ReturnType<typeof picture>>
    try {
      after = await picture("target", "after the clipboard query")
    } catch (error) {
      if (error instanceof Error && error.message.startsWith(OTHER_WINDOW_OPENED)) return { opened: error.message }
      throw error
    }
    return {
      unchanged: after.regionDigest !== undefined && after.regionDigest === pair.second.regionDigest,
      before: pair.second.regionDigest,
      after: after.regionDigest,
      frames: [pair.second.frame, after.frame],
    }
  }
}

async function liveClipboardProbe(
  ctx: TermProbeSource,
  kind: "write" | "read" | "roundtrip",
): Promise<ProbeCallbackResult> {
  if (!ctx.withClipboardFixture) return liveClipboardNotTested(ctx.clipboardFixtureRefusal)
  // On a replay the fixture call gives back its stored result, a copy that names no reading; so it is named out here.
  let answer: TerminalQueryOutcome | undefined
  const graded = await ctx.withClipboardFixture(async (fixture) => {
    const mux = ctx.mux
    if (
      mux === "tmux" &&
      (typeof fixture.tmuxSetClipboard !== "string" || fixture.tmuxSetClipboard.trim().length === 0)
    ) {
      return notTestedResult("tmux set-clipboard server option readback", { mux: "tmux" })
    }
    const muxContextNote =
      mux === "tmux" ? `tmux set-clipboard=${fixture.tmuxSetClipboard}` : mux === "screen" ? "mux=screen" : undefined
    const muxDefaultNegativeEligible = mux === "screen" || (mux === "tmux" && fixture.tmuxSetClipboard === "external")
    const deadlineMs = Math.min(Math.max(fixture.writeDeadlineMs ?? 1000, 0), 2000)
    const pollMs = Math.max(fixture.writePollMs ?? 25, 1)
    let ownWriteNonce: string | undefined
    if (kind !== "read") {
      if (fixture.realKeyEvent) {
        const refused = await realKeyEventBeforeWrite(ctx, fixture.realKeyEvent)
        if (refused) return refused
      }
      const nonce = `terminfo-osc52-${sourceRandomUUID(ctx)}`
      ownWriteNonce = nonce
      ctx.write(`\x1b]52;c;${btoa(nonce)}\x07`)
      // A reply on the same TTY confirms the terminal processed the preceding write.
      // The independent clipboard read below is still the evidence of its effect.
      const cursor = await ctx.queryCursorPosition()
      if (!cursor) {
        return replyFailure(
          "no parsable cursor position reply; the public projection returned null and retained no bytes",
        )
      }
      const baseline = fixture.baseline
      const startedAt = sourceNow(ctx)
      let measured = await fixture.readText()
      let allBaseline = typeof baseline === "string" && baseline.length > 0 && measured === baseline
      while (measured !== nonce && allBaseline && sourceNow(ctx) - startedAt < deadlineMs) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, pollMs)
        })
        measured = await fixture.readText()
        if (measured !== nonce && measured !== baseline) {
          allBaseline = false
        }
      }
      if (kind === "write" && measured === nonce) {
        return {
          pass: true,
          observation: {
            outcome: "supported",
            assertionType: "clipboard",
            ...(muxContextNote && { note: `OSC 52 write observed on OS clipboard (${muxContextNote})` }),
          },
          assertions: [
            {
              assertionType: "clipboard" as const,
              kind: "positive",
              expected: "Independent clipboard text equals OSC 52 write nonce",
              observed: measured,
            },
          ],
        }
      }
      if (measured !== nonce) {
        // Both `write` (!mux || mux) and `roundtrip` (mux; clipboard-observations.test.ts:269) share one baseline check.
        const baselineNegativeEligible =
          kind === "write" ? !mux || muxDefaultNegativeEligible : Boolean(mux && muxDefaultNegativeEligible)
        if (allBaseline && typeof baseline === "string") {
          if (baselineNegativeEligible) {
            return {
              pass: false,
              observation: {
                outcome: "unsupported",
                assertionType: "clipboard",
                note: muxContextNote
                  ? `OSC 52 bytes went to the run's own session PTY and the selection still held the run's own sentinel unchanged through the post-CPR deadline: the application did not write under this configuration (${muxContextNote})`
                  : "OSC 52 bytes went to the run's own session PTY and the selection still held the run's own sentinel unchanged through the post-CPR deadline: the application did not write under this configuration",
              },
              assertions: [
                {
                  assertionType: "clipboard" as const,
                  kind: "negative",
                  expected: "Independent clipboard text equals OSC 52 write nonce",
                  observed: baseline,
                },
              ],
            }
          }
          if (mux) {
            return {
              pass: false,
              observation: {
                outcome: "inconclusive",
                reason: "insufficient-evidence",
                assertionType: "clipboard",
                note: `OSC 52 bytes went to the run's own session PTY and the selection still held the run's own sentinel unchanged through the post-CPR deadline, but this configuration's set-clipboard is not the default required for a negative grade (${muxContextNote}; default set-clipboard=external required)`,
              },
            }
          }
          const reason = "Open: this run can't check the terminal's clipboard on its own. No result yet."
          return { pass: false, note: reason, tests: [{ id: "criterion", status: "probe-todo", reason }] }
        }
        const byteLength = Buffer.byteLength(measured)
        const sha256 = createHash("sha256").update(measured).digest("hex")
        // @cto 41cd2559 condition 5: a pasteboard that now holds a value this run wrote NEITHER as its
        // baseline NOR as its payload cannot be graded at all - the apparatus can no longer attribute
        // the selection - so it is probe-invalid with the reason, never "did not write".
        const unattributable =
          `Independent clipboard read returned neither the OSC 52 write nonce nor the run's own baseline ` +
          `(length=${byteLength}, sha256=${sha256})${muxContextNote ? ` (${muxContextNote})` : ""}`
        return {
          pass: false,
          note: unattributable,
          tests: [{ id: "criterion", status: "probe-invalid" as const, reason: unattributable }],
        }
      }
    }
    // Zellij and Herdr: without an answer their log decides, and a No also needs a write that worked in this run.
    const readsThroughMux =
      kind === "read" && !mux && ctx.outerCommandLog === true && fixture.readProfile?.profile === "allow"
    if (readsThroughMux) {
      if (fixture.realKeyEvent) {
        const refused = await realKeyEventBeforeWrite(ctx, fixture.realKeyEvent)
        if (refused) return refused
      }
      const written = `terminfo-osc52-${sourceRandomUUID(ctx)}`
      ctx.write(`\x1b]52;c;${btoa(written)}\x07`)
      const startedAt = sourceNow(ctx)
      while ((await fixture.readText()) !== written && sourceNow(ctx) - startedAt < deadlineMs) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, pollMs)
        })
      }
      if ((await fixture.readText()) === written) ownWriteNonce = written
    }
    if (kind === "read" && !mux && ctx.conhostOsc52ReadWindowCheck) {
      // #34529 Piece 80 point 5 (@cpo/term 046284f0): set invented text on the Windows clipboard, read it back,
      // ask OSC 52;c;? twice (BEL and ESC \) with CPR answered after each, and verify the clipboard still holds
      // that exact text and no new visible window appeared. Pre-existing clipboard contents are never read or stored.
      const windowCheck = ctx.conhostOsc52ReadWindowCheck
      windowCheck.assertOwned()
      const beforeWindows = await windowCheck.listVisibleWindows()
      const conhostNonce = `terminfo-osc52-${sourceRandomUUID(ctx)}`
      await fixture.writeText(conhostNonce)
      const readBackBefore = await fixture.readText()
      if (readBackBefore !== conhostNonce) {
        return notTestedResult(
          "Open: Windows clipboard did not read back our invented text before asking OSC 52",
          { clipboardMatchedBefore: false, beforeWindowCount: beforeWindows.length },
        )
      }
      // Only what kind of reply came goes on, never its bytes. Any reply but the cursor position alone stays Open.
      const ask = async (end: string) => {
        const outcome = await ctx.queryOutcome(`\x1b]52;c;?${end}\x1b[6n`, /\x1b\[\d+;\d+R/)
        answer = outcome
        const text = osc52Reply.exec(outcome.raw)
        const reply =
          outcome.raw.length === 0
            ? "silent"
            : /^\x1b\[\d+;\d+R$/.test(outcome.raw)
              ? "cursor only"
              : text && osc52Frame({ ...outcome, match: text, reason: "reply" })?.encoded === btoa(conhostNonce)
                ? "our text"
                : "other"
        return { bytes: outcome.raw.length, reply }
      }
      const bel = await ask("\x07")
      const st = await ask("\x1b\\")
      const readBackAfter = await fixture.readText()
      await new Promise<void>((resolve) => {
        setTimeout(resolve, CONHOST_OSC52_LATE_WINDOW_WAIT_MS)
      })
      windowCheck.assertOwned()
      const afterWindows = await windowCheck.listVisibleWindows()
      const { incomplete, opened: newWindows } = windowsOpenedBetween(beforeWindows, afterWindows)
      const summary = {
        bel,
        st,
        clipboardMatchedBefore: true,
        clipboardMatchedAfter: readBackAfter === conhostNonce,
        beforeWindowCount: beforeWindows.length,
        afterWindowCount: afterWindows.length,
        newWindows,
      }
      if (incomplete) return notTestedResult(`Open: ${incomplete}`, summary)
      for (const [asked, name] of [
        [bel, "BEL"],
        [st, "ESC \\"],
      ] as const) {
        if (asked.reply === "cursor only") continue
        const what = {
          silent: "cursor position was not answered",
          "our text": "our text came back; look at the run",
          other: "unexpected reply bytes arrived beside cursor position",
        }[asked.reply as "silent" | "our text" | "other"]
        return notTestedResult(`Open: ${what} after OSC 52 read (${name})`, summary)
      }
      if (readBackAfter !== conhostNonce) {
        return notTestedResult("Open: Windows clipboard no longer held our invented text after OSC 52 read", summary)
      }
      if (newWindows.length > 0) {
        const described = newWindows
          .map((win) => `${win.className || "window"} (${win.hwnd}, pid ${win.ownerPid}, ${win.width}x${win.height})`)
          .join("; ")
        return notTestedResult(`Open: a new Windows window appeared during OSC 52 read (${described})`, summary)
      }
      const note =
        "Invented text was written to and read back from the Windows clipboard, both OSC 52 read queries (BEL and ESC \\) returned only the cursor-position reply behind them, the clipboard still held that text afterwards, and the list of visible windows then held no new one."
      return {
        pass: false,
        response: JSON.stringify(summary),
        note,
        observation: { outcome: "unsupported", assertionType: "query_reply", note },
        assertions: [
          {
            assertionType: "query_reply" as const,
            kind: "negative" as const,
            expected: "OSC 52 c returns the independently written invented text",
            observed: `clipboard=verified-before-and-after; bel=${bel.reply}; st=${st.reply}; newWindows=0`,
          },
        ],
      }
    }
    const nonce = `terminfo-osc52-${sourceRandomUUID(ctx)}`
    await fixture.writeText(nonce)
    const settleOptions = { ownEarlierNonce: ownWriteNonce, deadlineMs, pollMs, now: () => sourceNow(ctx) }
    // @cto 2026-11-13: a read's feature IS the query, so a control must prove this TTY answers queries at all before
    // silence can mean anything. Control fails = probe-todo naming the control; control passes and the query is
    // silent = unsupported. A profile reading names its profile and exact setting; a default reading names nothing.
    const profileNote = fixture.readProfile
      ? `${fixture.readProfile.profile}: ${fixture.readProfile.setting}`
      : undefined
    // #34932 (@cto scope ruling Nov 18): the combined row reaches this point only after the independent clipboard read
    // saw its own OSC 52 write (every other write outcome returned above), so outside a mux its read takes the read
    // row's one decision below, control included. A failed or unmeasured write never reaches it.
    const readsAfterWrite = kind === "roundtrip" && !mux
    const writeLead = readsAfterWrite ? "OSC 52 write observed on the independent clipboard; " : ""
    if (kind === "read" || readsAfterWrite) {
      const control = await ctx.queryCursorPosition()
      // probe-todo, never the declared-untestable shape: the channel was not measured, nothing was declared absent.
      if (!control) {
        const reason = `${writeLead}cursor-position control before the OSC 52 read`
        return { pass: false, note: reason, tests: [{ id: "criterion", status: "probe-todo", reason }] }
      }
    }
    if (mux) {
      const settled = await settledClipboardReply(
        async () => ctx.queryWithSentinelOutcome("\x1b]52;c;?\x07", osc52Reply),
        settleOptions,
      )
      const outcome = settled.outcome
      answer = outcome
      if (osc52Frame(outcome)) {
        const result = clipboardQueryResult(outcome, nonce, settled)
        if (result.observation && muxContextNote) {
          result.observation = {
            ...result.observation,
            note: result.observation.note ? `${result.observation.note} (${muxContextNote})` : muxContextNote,
          }
        }
        return result
      }
      // #44175 row 14: "zero reply bytes" only when the DA1 answer is all that came. A reply that started and
      // cannot be read goes to clipboardQueryResult below, which records an invalid reply: no result.
      if (outcome.reason === "sentinel" && !outcome.match && onlySentinelAnswered(outcome.raw)) {
        if (muxDefaultNegativeEligible) {
          const note = `DA1 sentinel answered with zero OSC 52 reply bytes (${muxContextNote})`
          return {
            pass: false,
            response: outcome.raw,
            note,
            observation: {
              outcome: "unsupported",
              assertionType: "query_reply",
              note,
            },
            assertions: [
              {
                assertionType: "query_reply",
                kind: "negative",
                expected: "OSC 52 c returns the independently written nonce",
                observed: `sentinel=${JSON.stringify(outcome.raw)}; osc52=none; ${muxContextNote}`,
              },
            ],
          }
        }
        const note = `DA1 sentinel answered with zero OSC 52 reply bytes (${muxContextNote}; default set-clipboard=external required for negative grade)`
        return {
          pass: false,
          response: outcome.raw,
          note,
          observation: {
            outcome: "inconclusive",
            reason: "no-response",
            assertionType: "query_reply",
            note,
          },
        }
      }
      return clipboardQueryResult(outcome, nonce, settled)
    }
    // Some X11 terminals answer clipboard reads only while focused. Read a positive reply either way,
    // but require the owned window's focus before silence under a granting profile can decide anything.
    let focusRefusal: string | undefined
    if (fixture.readProfile?.profile === "allow" && fixture.realKeyEvent !== undefined) {
      try {
        const focus = await ctx.input?.focusRoundTrip?.()
        if (!focus || focus.focusedWindowIds[2] !== focus.ownedWindowId) {
          focusRefusal = "Owned terminal focus was not verified before the OSC 52 read"
        }
      } catch (error) {
        focusRefusal = `Owned terminal focus check failed before the OSC 52 read: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    const watched = kind === "read" && !fixture.readDefault && !fixture.readProfile && ctx.inputMechanism === "CGEvent"
    const pictureAfter = watched ? await pictureBeforeQuestion(ctx, "extensions.osc52-read") : undefined
    let settled: Awaited<ReturnType<typeof settledClipboardReply>>
    let pictures: Awaited<ReturnType<NonNullable<typeof pictureAfter>>> | undefined
    try {
      settled = await settledClipboardReply(
        () => ctx.queryWithSentinelOutcome("\x1b]52;c;?\x07", osc52Reply),
        settleOptions,
      )
      if (pictureAfter && settled.outcome.reason === "sentinel") pictures = await pictureAfter()
    } finally {
      if (pictureAfter) endCaptureLifecycle(ctx)
    }
    const outcome = settled.outcome
    answer = outcome
    // An answer the terminal around a multiplexer gave counts here (@cpo/term ce0e07ec): the clipboard is the same one,
    // and a write that is passed on counts too. Only questions about the program itself stay open.
    // @cto 2026-11-13 & #33200 (@cto 87076838): the control answered, and a DA1-fenced silence proves the terminal
    // processed the OSC 52 query without replying. A raw timeout without a DA1 fence cannot establish silence and
    // stays probe-todo. What a fenced silence MEANS depends on the configuration the run measured (@dev/16 peer 18:43:
    // a granting profile is its own case, and the default decides only default-configuration runs):
    //  - a read-granting profile (a profile that set read-clipboard and is not deny-read): nothing can hold the
    //    query behind a prompt, so silence is the feature's absence — unsupported, with the section named;
    //  - the app's pinned default "ask": a person may be holding the query, and nothing here answers a prompt or
    //    injects an answer, so the silence grades nothing;
    //  - pinned "deny"/"absent": silence is the default answer — unsupported;
    //  - no citation at all: the row names the missing citation instead of guessing.
    //
    // #44175 row 14: silence means the DA1 answer is all that came. A reply that started and cannot be read is an
    // answer we failed to read; it goes to clipboardQueryResult below, which records an invalid reply: no result.
    const silent = outcome.reason !== "sentinel" || onlySentinelAnswered(outcome.raw)
    if ((kind === "read" || readsAfterWrite) && !osc52Frame(outcome) && silent) {
      if (outcome.reason !== "sentinel") {
        const reason = `${writeLead}OSC 52 c query timed out without a DA1 fence`
        if (ctx.capture) {
          const frame = await ctx.capture({ role: "target", label: "Clipboard query after no response" })
          return {
            pass: false,
            response: outcome.raw,
            note: reason,
            tests: [{ id: "criterion", status: "probe-todo", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "no-response",
              assertionType: "screenshot",
              screenshotRef: frame.ref,
              note: `${reason}; the frame is attached in case a prompt is visible, and this run does not answer one`,
            },
          }
        }
        return {
          pass: false,
          response: outcome.raw,
          note: reason,
          tests: [{ id: "criterion", status: "probe-todo", reason }],
        }
      }
      if (focusRefusal !== undefined) {
        const reason = `${writeLead}${focusRefusal}`
        return {
          pass: false,
          response: outcome.raw,
          note: reason,
          tests: [{ id: "criterion", status: "probe-todo", reason }],
        }
      }
      // A deny-read profile configured the refusal this run measured, so its silence is this run's own setting
      // talking, not a statement about the app's default (@dev/16 peer).
      if (fixture.readProfile?.profile === "deny-read") {
        const reason = `${writeLead}deny-read profile: refusal configured by this run; grades nothing about the default`
        return { pass: false, note: reason, tests: [{ id: "criterion", status: "probe-todo", reason }] }
      }
      if (readsThroughMux) {
        if (ownWriteNonce === undefined) {
          const reason =
            "Open: writing to the clipboard didn't work in this run either, so a missing answer says nothing."
          return {
            pass: false,
            response: outcome.raw,
            note: reason,
            tests: [{ id: "criterion", status: "probe-todo", reason }],
          }
        }
        writeMuxOuterControls(ctx)
        return {
          pass: false,
          response: outcome.raw,
          criterionBranch: MUX_CLIPBOARD_READ_ROW.branch,
          tests: [
            {
              id: "outer-command-record",
              status: "probe-todo",
              reason: `Waiting for the outer terminal's command record for ${MUX_CLIPBOARD_READ_ROW.label}.`,
            },
          ],
        }
      }
      if (!mux && ctx.insideMultiplexer) {
        const reason = `${writeLead}Open: no answer came back, and this run can't show whether the question left the multiplexer.`
        return {
          pass: false,
          response: outcome.raw,
          note: reason,
          tests: [{ id: "criterion", status: "probe-todo", reason }],
        }
      }
      const granting = fixture.readProfile !== undefined
      const posture = fixture.readDefault?.posture
      if (granting) {
        const note = `${writeLead}cursor-position control answered; OSC 52 c returned no reply under a read-granting profile${
          profileNote ? ` (${profileNote})` : ""
        }`
        return {
          pass: false,
          response: outcome.raw,
          note,
          observation: { outcome: "unsupported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply" as const,
              kind: "negative" as const,
              expected: "OSC 52 c returns the independently written payload",
              observed: `${readsAfterWrite ? "write=observed; " : ""}control=answered; osc52=none${profileNote ? ` (${profileNote})` : ""}`,
            },
          ],
        }
      }
      if (pictures?.opened !== undefined) {
        const reason = `${pictures.opened}. If that is its question, a person decides; nothing here pressed anything.`
        return {
          pass: false,
          response: outcome.raw,
          note: reason,
          tests: [{ id: "criterion", status: "probe-todo", reason }],
        }
      }
      if (posture === undefined && pictures?.unchanged) {
        const note =
          "The terminal answered the position question before and the identity question after, but not the clipboard query. It showed no question either: the window looked the same before and after."
        const response = JSON.stringify({ raw: outcome.raw, before: pictures.before, after: pictures.after })
        return {
          pass: false,
          response,
          note,
          observation: {
            outcome: "unsupported",
            assertionType: "screenshot",
            frames: pictures.frames,
            screenshotRef: pictures.frames.at(-1)!.ref,
            note,
          },
          assertions: [
            {
              assertionType: "screenshot" as const,
              kind: "negative" as const,
              expected: "OSC 52 c returns the independently written payload, or the terminal asks the person first",
              observed: response,
            },
          ],
        }
      }
      if (posture === undefined || posture === "ask") {
        // @cto 2026-11-13: a citation from another version never grades this run — for a "deny" citation that would
        // write a wrong negative — so the adapter refuses it and the row names BOTH versions instead of claiming no
        // citation exists.
        let reason: string
        if (posture === "ask") {
          reason = `${writeLead}default asks the user; the prompt was not answered`
        } else if (fixture.readDefaultRefusal !== undefined) {
          reason = `${writeLead}cursor-position control answered; OSC 52 c returned no reply; ${fixture.readDefaultRefusal}`
        } else {
          reason = `${writeLead}cursor-position control answered; OSC 52 c returned no reply; default not established (the app's pinned default for a clipboard read is not cited)`
        }
        // @dev/16 peer, and @cto's "attach an existing capture, do not add one": a frame the run already takes is kept
        // next to an undecided row, in case the prompt is visible in it. Nothing here answers the prompt.
        if (ctx.capture) {
          const frame = await ctx.capture({ role: "target", label: "Clipboard query after no response" })
          return {
            pass: false,
            note: reason,
            tests: [{ id: "criterion", status: "probe-todo", reason }],
            observation: {
              outcome: "inconclusive",
              reason: "no-response",
              assertionType: "screenshot",
              screenshotRef: frame.ref,
              note: `${reason}; the frame is attached in case a prompt is visible, and this run does not answer one`,
            },
          }
        }
        return { pass: false, note: reason, tests: [{ id: "criterion", status: "probe-todo", reason }] }
      }
      // The cited default is the configuration evidence this negative rests on, so the row carries it (#34932).
      const cited = fixture.readDefault ? `; default ${fixture.readDefault.posture}: ${fixture.readDefault.source}` : ""
      const note = `${writeLead}cursor-position control answered; OSC 52 c returned no reply${
        profileNote ? ` (${profileNote})` : ""
      }${cited}`
      return {
        pass: false,
        response: outcome.raw,
        note,
        observation: { outcome: "unsupported", assertionType: "query_reply", note },
        assertions: [
          {
            assertionType: "query_reply" as const,
            kind: "negative" as const,
            expected: "OSC 52 c returns the independently written payload",
            observed: `${readsAfterWrite ? "write=observed; " : ""}control=answered; osc52=none${profileNote ? ` (${profileNote})` : ""}`,
          },
        ],
      }
    }
    const result = clipboardQueryResult(outcome, nonce, settled)
    if (!outcome.raw && ctx.capture) {
      const frame = await ctx.capture({ role: "target", label: "Clipboard query after no response" })
      return {
        pass: result.pass,
        tests: result.tests,
        observation: {
          outcome: "inconclusive",
          reason: "no-response",
          assertionType: "screenshot",
          screenshotRef: frame.ref,
          note: "No OSC 52 reply; the run does not interact with a possible prompt, so nothing it observes decides whether one appeared",
        },
      }
    }
    return profileNote && kind === "read" && result.observation
      ? {
          ...result,
          observation: {
            ...result.observation,
            note: result.observation.note ? `${result.observation.note} (${profileNote})` : profileNote,
          },
        }
      : result
  })
  return decidedOn(answer && { read: answer }, graded)
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Reviewed public library absences; a provided encoder always takes precedence. */
const NO_LIBRARY_PASTE_ENCODER: Readonly<Record<string, string>> = {
  alacritty:
    "alacritty_terminal exports Term and public TermMode::BRACKETED_PASTE state, but no paste or bracketed-paste encoder; application paste wrapping is outside this library",
  "vt100-rust":
    "The vt100 crate exports Parser and Screen with public Screen::bracketed_paste() state and input-mode serialization, but no paste or bracketed-paste encoder",
  xterm:
    "@xterm/headless exports Terminal and public modes.bracketedPasteMode state; input() takes already encoded bytes and onData reports output; it has no paste or bracketed-paste encoder",
  ghostty:
    "Untestable: ghostty-web 0.4.0 exports no paste encoder. Its exports are the terminal and render-state calls only.",
}

/** Observe the same library instance's native paste encoder; no OS clipboard or injected framing. */
function headlessClipboardPaste(ctx: LibProbeSource): ProbeCallbackResult {
  const encodePaste = ctx.encodePaste
  if (!encodePaste) {
    const declared = NO_LIBRARY_PASTE_ENCODER[ctx.backendName]
    if (declared && (ctx.backendName !== "ghostty" || hasAuditedOscInterfaceAbsence(ctx, "ghostty-web-d2"))) {
      return declaredUntestableResult(declared, { backend: ctx.backendName, encodePaste: false })
    }
    const reason =
      ctx.backendName === "ghostty" || ctx.backendName === "ghostty-native"
        ? "Open: our Ghostty adapter has no hook for sending pastes, and our test has not tried Ghostty's own paste function."
        : `Open: our ${ctx.backendName} adapter has no hook for sending pastes, and our test has not tried the library's own paste function.`
    return reviewResult("paste-encoding", reason, reason, { backend: ctx.backendName, encodePaste: false })
  }
  const samples: { phase: string; text: string; bytes: number[]; raw: string }[] = []
  const calls: { method: string; input: string }[] = []
  const sample = (phase: string) => {
    const text = `terminfo-paste-${ctx.randomUUID()}`
    calls.push({ method: "encodePaste", input: text })
    const bytes = encodePaste(text)
    const raw = new TextDecoder().decode(bytes)
    samples.push({ phase, text, bytes: Array.from(bytes), raw })
    const plain = new TextEncoder().encode(text)
    const framed = new TextEncoder().encode(`\x1b[200~${text}\x1b[201~`)
    const equals = (expected: Uint8Array) =>
      bytes.length === expected.length && bytes.every((byte, index) => byte === expected[index])
    return equals(plain) ? "raw" : equals(framed) ? "bracketed" : "unknown"
  }
  const setMode = (enabled: boolean) => {
    const input = enabled ? "\x1b[?2004h" : "\x1b[?2004l"
    calls.push({ method: "feed", input })
    ctx.feed(input)
  }
  const modeReads: Record<string, unknown>[] = []
  let unavailableModeReason = "Incoming bracketedPaste mode readback is unavailable"
  const readMode = () => {
    calls.push({ method: "getMode", input: "bracketedPaste" })
    const getter = ctx.getMode("bracketedPaste")
    if (getter !== null) {
      modeReads.push({ getter })
      return getter
    }
    const query = "\x1b[?2004$p"
    const pattern = decrpmReplyPattern(2004)
    let raw: string
    let frame: string | null
    let outcome: TerminalQueryOutcome | undefined
    let sequence: string
    if (ctx.queryWithSentinelOutcome) {
      sequence = query
      calls.push({ method: "queryWithSentinelOutcome", input: sequence })
      outcome = ctx.queryWithSentinelOutcome(sequence, pattern)
      raw = outcome.raw
      frame = replyFrame(outcome)
    } else if (typeof ctx.feedCapture === "function") {
      sequence = `${query}\x1b[c`
      calls.push({ method: "feedCapture", input: sequence })
      raw = ctx.feedCapture(sequence)
      frame = pattern.exec(raw)?.[0] ?? null
    } else {
      modeReads.push({ getter, query, reason: "no native mode query observable" })
      return null
    }
    const control = sentinelAnswer(raw)
    const ps = decrpmPs(frame === null ? undefined : pattern.exec(frame)?.[1])
    modeReads.push({
      getter,
      query: sequence,
      raw,
      frame,
      ps,
      control: control ? raw.slice(control.start, control.end) : null,
      ...(outcome && { outcome }),
    })
    if (!control) {
      unavailableModeReason = "Incoming bracketedPaste mode query lacks a successful same-feed DA1 control"
      return null
    }
    if (ps === null || ps === 0) return null
    return ps === 1 || ps === 3
  }
  const expected = "two exact raw native paste controls with 2004 off, then two exact bracketed nonces with 2004 on"
  const incomingMode = readMode()
  const incomingPs = modeReads[0]?.ps
  const state = { mode: "clipboard-paste", backend: ctx.backendName, incomingMode, modeReads, samples, calls }
  if (incomingMode === null) {
    const reason = unavailableModeReason
    return {
      ...parserStateResult(null, expected, state, reason, undefined, "input_bytes"),
      tests: [{ id: "criterion", status: "probe-todo", reason }],
    }
  }
  const initial = sample("initial")
  if (initial === "unknown") {
    return parserStateResult(
      null,
      expected,
      state,
      "Incoming native paste bytes are silent or malformed",
      undefined,
      "input_bytes",
    )
  }
  let pass: boolean | null = null
  let note: string | undefined
  let controlsQualified = false
  const controlFailureReason = "Native paste raw controls did not both qualify; enabled framing cannot be decided"
  let failed = false
  let primary: unknown
  try {
    setMode(false)
    const controls = [sample("off-1"), sample("off-2")]
    controlsQualified = controls.every((value) => value === "raw")
    if (!controlsQualified) {
      note = controlFailureReason
    } else {
      setMode(true)
      const enabled = [sample("on-1"), sample("on-2")]
      if (enabled.every((value) => value === "bracketed")) pass = true
      else if (enabled.every((value) => value === "raw")) pass = false
      else note = "Native paste enabled samples are silent, malformed or inconsistent"
    }
  } catch (error) {
    failed = true
    primary = error
    throw error
  } finally {
    try {
      setMode(incomingMode)
      const restoredEncoding = sample("restore")
      const restoredMode = readMode()
      if (
        restoredMode !== incomingMode ||
        restoredEncoding !== initial ||
        (incomingPs !== undefined && modeReads.at(-1)?.ps !== incomingPs)
      ) {
        throw new Error("Native paste 2004 restoration verification failed")
      }
    } catch (cleanup) {
      if (failed) throw new AggregateError([primary, cleanup], "Native paste measurement and restoration failed")
      throw cleanup
    }
  }
  const result = parserStateResult(pass, expected, state, note, undefined, "input_bytes")
  if (!controlsQualified) {
    result.tests = [{ id: "criterion", status: "probe-todo", reason: controlFailureReason }]
  }
  for (const assertion of result.assertions ?? []) {
    assertion.action = "native paste with 2004 off, on, then restored"
  }
  return result
}

/**
 * OS selection → app through the App's default paste action. The collector chooses the route (the selection that
 * action reads and how to trigger it), so the probe stays blind to which App it runs in.
 * Distinct from OSC 52 (app → clipboard) and DECRPM 2004.
 */
async function clipboardPaste(ctx: TermProbeSource): Promise<ProbeCallbackResult> {
  const input = ctx.input
  const readInput = ctx.readInput
  if (!input || !readInput) {
    return notTestedResult(NO_INPUT_ROUTE, { input: false }, "no-owned-input-route")
  }
  // #31741's argument, one line further: when the gate refused for a named reason, the row says that reason rather
  // than "no fixture" — the run's own artifact records the fixture as present. #44175 11 is such a case: a mux over a
  // terminal that does not bind Kitty's paste key.
  if (!ctx.withClipboardFixture)
    return notTestedResult(ctx.clipboardFixtureRefusal ?? "owned disposable clipboard paste", { clipboard: false })
  return ctx.withClipboardFixture(async (fixture) => {
    const route = fixture.paste
    if (!route) return notTestedResult("a reviewed default paste route for this App", { paste: false })
    const mechanism = inputMechanism(ctx)
    const action = `clipboard-paste:${route.selection}:${route.label}`
    const incomingMode = await ctx.queryMode(2004)
    const blindDisposableReset = incomingMode === null && fixture.disposableSession === true
    if (!blindDisposableReset && incomingMode !== "set" && incomingMode !== "reset") {
      return notTestedResult("DECRPM 2004 readback for incoming paste-mode restoration", { incomingMode })
    }
    const control = (await readInput(/^a/, 1000, () => input.injectKey("a")))?.[0]
    if (!control) throw new Error(`${mechanism} delivery control failed: plain a did not reach the app`)
    const nonce = `terminfo-paste-${sourceRandomUUID(ctx)}`
    await fixture.writeText(nonce)
    const readPaste = async (enabled: boolean): Promise<string | null> => {
      ctx.write(enabled ? "\x1b[?2004h" : "\x1b[?2004l")
      // #44175 A1: with 2004 on, a frame may arrive split across reads. Accepting the bare nonce lets the
      // matcher fire before ESC[201~ and keep only the match, losing the prefix and publishing a working
      // paste as Unsupported. Only a nonce that did NOT follow an opening marker may decide on its own.
      const arrival = enabled
        ? new RegExp(`\\x1b\\[200~${escapeRegex(nonce)}\\x1b\\[201~|(?<!\\x1b\\[200~)${escapeRegex(nonce)}`)
        : new RegExp(`\\x1b\\[200~[\\s\\S]*?\\x1b\\[201~|${escapeRegex(nonce)}`)
      return (await readInput(arrival, 1000, () => route.press()))?.[0] ?? null
    }
    let failed = false
    let primary: unknown
    try {
      const reset = await readPaste(false)
      if (reset === null) {
        throw new Error(
          `${mechanism} ${route.selection} paste ${route.label} did not reach the app after a successful delivery control`,
        )
      }
      const report = await readPaste(true)
      const resetAgain = await readPaste(false)
      if (resetAgain === null) {
        throw new Error(
          `${mechanism} ${route.selection} paste ${route.label} did not reach the app after a successful delivery control`,
        )
      }
      if (report === null) {
        // #44175 A1: a frame that opened before the deadline and never closed is an invalid measurement,
        // not evidence that paste is unsupported.
        return {
          ...methodUnavailable(
            "Paste with 2004 on produced no complete frame before the deadline; a frame opened with ESC[200~ and never closed is invalid, not Unsupported",
          ),
          response: JSON.stringify({ reset, report, resetAgain }),
        }
      }
      if (reset !== nonce || resetAgain !== nonce || (report !== nonce && report !== `\x1b[200~${nonce}\x1b[201~`)) {
        return {
          ...methodUnavailable("Paste framing lacks exact raw reset controls or a complete target nonce"),
          response: JSON.stringify({ reset, report, resetAgain }),
        }
      }
      const observed = {
        mode: "clipboard-paste",
        selection: route.selection,
        key: route.label,
        binding: route.binding,
        control,
        reset,
        report,
        resetAgain,
        ...(blindDisposableReset && { modeSetup: "blind-disposable-2004-reset" as const }),
      }
      const blindModeNote = blindDisposableReset
        ? "DECRPM 2004 returned null; mode 2004 was set blind on the verified disposable session and restored with CSI ? 2004 l"
        : undefined
      const expected = `OS ${mechanism} ${route.label} paste of ${route.selection} nonce as CSI 200~nonce201~ after plain-a delivery control`
      const encoding = new RegExp(`\\x1b\\[200~${escapeRegex(nonce)}\\x1b\\[201~`)
      if (encoding.test(report)) {
        return {
          pass: true,
          response: JSON.stringify(observed),
          ...(blindModeNote && { note: blindModeNote }),
          observation: {
            outcome: "supported" as const,
            assertionType: "input_bytes" as const,
            ...(blindModeNote && { note: blindModeNote }),
          },
          assertions: [
            {
              assertionType: "input_bytes" as const,
              kind: "positive" as const,
              expected,
              observed: JSON.stringify(observed),
              action,
            },
          ],
        }
      }
      return {
        pass: false,
        response: JSON.stringify(observed),
        ...(blindModeNote && { note: blindModeNote }),
        observation: {
          outcome: "unsupported" as const,
          assertionType: "input_bytes" as const,
          ...(blindModeNote && { note: blindModeNote }),
        },
        assertions: [
          {
            assertionType: "input_bytes" as const,
            kind: "negative" as const,
            expected,
            observed: JSON.stringify(observed),
            action,
          },
        ],
      }
    } catch (error) {
      failed = true
      primary = error
      throw error
    } finally {
      try {
        ctx.write(incomingMode === "set" ? "\x1b[?2004h" : "\x1b[?2004l")
        if (!blindDisposableReset && (await ctx.queryMode(2004)) !== incomingMode) {
          throw new Error("Clipboard paste incoming 2004 restoration verification failed")
        }
      } catch (error) {
        if (failed) throw new AggregateError([primary, error], "Clipboard paste measurement and restoration failed")
        throw error
      }
    }
  })
}

// OSC 0 sets both labels. Library readers prefer controlled effects; exact positive replies also
// supply evidence. One observed false clause disproves the conjunction, while a missing observation
// never proves a negative. The application callback retains its existing two-query route.
const OSC0_PAYLOAD = "osc0-icon-title"
const OSC0_ICON_QUERY = "\x1b[20t"
const OSC0_TITLE_QUERY = "\x1b[21t"
const OSC0_ICON_REPLY = /\x1b\]L([^\x07\x1b]*)(?:\x07|\x1b\\)/
const OSC0_TITLE_REPLY = /\x1b\]l([^\x07\x1b]*)(?:\x07|\x1b\\)/

/**
 * The OSC 0 icon and window-title clauses share one result builder, and each `silence` field is positional:
 * `silence.icon` grades the icon-label query (CSI 20 t) and `silence.title` grades the window-title query
 * (CSI 21 t). They are never interchangeable — an icon/title swap here would report an unreadable reply as a
 * measured silence and open a row that our own instrument failed.
 */
function osc0IconTitleResult(
  iconLabel: string | null,
  windowTitle: string | null,
  raw: { icon: string; title: string },
  reasons: Record<
    "icon" | "title",
    TerminalQueryOutcome["reason"] | "feedCapture boundary" | "owned public title read"
  >,
  silence: { icon: boolean; title: boolean },
): ProbeCallbackResult {
  const response = JSON.stringify({ ...raw, iconLabel, windowTitle })
  if (iconLabel === null || windowTitle === null) {
    const missing = [
      ...(iconLabel === null ? [`icon label (CSI 20 t): ${reasons.icon}`] : []),
      ...(windowTitle === null ? [`window title (CSI 21 t): ${reasons.title}`] : []),
    ]
    const note = `no complete OSC 0 target reply: ${missing.join("; ")}`
    const unread = (iconLabel === null && !silence.icon) || (windowTitle === null && !silence.title)
    if (!unread) {
      // The target queries are this surface's read-back instrument, so a measured silence says we could not
      // read the label, not that OSC 0 failed (@cto 1676cf8a Q3). The clause we did read stays in `response`.
      return {
        ...methodUnavailable(note),
        response,
        criterionBranch: "app-query-instrument",
      }
    }
    return {
      response,
      note,
      ...replyFailure(note),
    }
  }
  const iconMatches = iconLabel === OSC0_PAYLOAD
  const titleMatches = windowTitle === OSC0_PAYLOAD
  const pass = iconMatches && titleMatches
  const note = pass ? undefined : `both replies must return the OSC 0 payload ${OSC0_PAYLOAD}`
  return {
    pass,
    response,
    ...(note && { note }),
    observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply", ...(note && { note }) },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: iconMatches ? "positive" : "negative",
        expected: `CSI 20 t returns ${OSC0_PAYLOAD}`,
        observed: iconLabel,
      },
      {
        assertionType: "query_reply" as const,
        kind: titleMatches ? "positive" : "negative",
        expected: `CSI 21 t returns ${OSC0_PAYLOAD}`,
        observed: windowTitle,
      },
    ],
  }
}

/** #45557 (@cto 0eb89a90): the visible screen decides extensions.reflow, for apps and libraries alike. */
export function reflowScreenVerdict(
  growReflowed: boolean,
  shrinkReflowed: boolean,
): "supported" | "unsupported" | "invalid" {
  if (growReflowed !== shrinkReflowed) return "invalid"
  return growReflowed ? "supported" : "unsupported"
}

/** @cto 0eb89a90: history is its own note, exactly four words, and never feeds the status. */
export type ReflowHistory = "re-wrapped" | "not-re-wrapped" | "left-to-the-host" | "not-measured"
/**
 * #45557 (@cpo/term cf8bec6a): engines that hand their scrolled rows to the host and keep none themselves. libvterm's
 * adapter says so in its own declaration ("libvterm supplies history callbacks; this adapter retains rows for readback
 * without an application viewport"), so the rows our probe reads there are the host's and the library re-wraps nothing.
 * vterm.js keeps its own scrollback (`getScrollbackLength()`), so its preserved rows are the library's: "not re-wrapped".
 */
const HISTORY_LEFT_TO_THE_HOST: ReadonlySet<string> = new Set(["libvterm"])
export function reflowHistoryVerdict(phases: ReadonlyArray<{ outcome: string }>, backend?: string): ReflowHistory {
  if (backend !== undefined && HISTORY_LEFT_TO_THE_HOST.has(backend)) return "left-to-the-host"
  const outcomes = phases.map((phase) => phase.outcome)
  if (outcomes.length === 0) return "not-measured"
  if (outcomes.every((outcome) => outcome === "reflow")) return "re-wrapped"
  if (outcomes.every((outcome) => outcome === "no-host-history")) return "left-to-the-host"
  if (outcomes.every((outcome) => outcome === "preserved-wraps" || outcome === "truncated")) return "not-re-wrapped"
  return "not-measured"
}

/** The note people read: the data keeps the four field values, the sentence says them in words (@cpo/term cf8bec6a). */
export function reflowHistoryWords(history: ReflowHistory): string {
  return history === "not-re-wrapped"
    ? "not re-wrapped"
    : history === "left-to-the-host"
      ? "left to the host"
      : history === "not-measured"
        ? "not measured"
        : "re-wrapped"
}

function mainScreenReflow(ctx: LibProbeSource): ProbeCallbackResult {
  const note = "No controlled resize and cell-content readback to measure reflow"
  const reflowEvidence = {
    declaredReflow: ctx.capabilities.reflow === true,
    ...(ctx.getReflowState && { reflowSetting: ctx.getReflowState() }),
  }
  const resizeSource = ctx.resize
  if (!resizeSource) return notTestedResult(note, reflowEvidence)
  const initial = { cols: ctx.cols, scrollback: ctx.getScrollback() }
  const height = initial.scrollback.screenLines
  if (
    !Number.isSafeInteger(height) ||
    height < 8 ||
    initial.scrollback.totalLines !== height ||
    initial.scrollback.viewportOffset !== 0
  ) {
    return {
      pass: false,
      response: JSON.stringify({ ...reflowEvidence, initial }),
      note: "Reflow fixture needs a fresh bottom main buffer with at least eight screen rows",
      tests: [
        {
          id: "criterion",
          status: "probe-invalid",
          reason: "Reflow fixture has invalid geometry or pre-existing history",
        },
      ],
    }
  }
  type Frame = {
    sampleColumns: number
    cells: string[][]
    cursor: ReturnType<LibProbeSource["getCursor"]>
    scrollback: ReturnType<LibProbeSource["getScrollback"]>
    invalid?: string
  }
  type Phase = {
    id: string
    from: number
    to: number
    outcome: "reflow" | "preserved-wraps" | "truncated" | "invalid"
    reason: string
  }
  type HistoryPhase = Omit<Phase, "outcome"> & {
    outcome: Phase["outcome"] | "not-retained" | "no-host-history"
    status: "supported" | "unsupported" | "probe-todo" | "probe-invalid"
  }
  type AlternatePhase = NonNullable<ReturnType<typeof measureAlternateReflow>["measurement"]>
  const state = {
    ...reflowEvidence,
    initial,
    fixture: { soft: "ABCDEFGHIJKLMNOPQR", hard: ["HARD-a", "HARD-b"] },
    actions: [] as Array<
      | { kind: "feed"; text: string }
      | { kind: "resize"; cols: number; rows: number }
      | { kind: "read"; name: string }
      | { kind: "reset" }
    >,
    reads: {} as Record<string, Frame>,
    phases: [] as Phase[],
    historyPhases: [] as HistoryPhase[],
    alternatePhases: [] as AlternatePhase[],
    alternateRoundtrips: {} as Record<
      string,
      {
        roundtrip: ProbeCallbackResult
        measurement?: AlternatePhase
        measurementError?: string
        identity: Record<string, boolean | null>
      }
    >,
  }
  const feed = (text: string) => {
    state.actions.push({ kind: "feed", text })
    ctx.feed(text)
  }
  const resize = (cols: number) => {
    state.actions.push({ kind: "resize", cols, rows: height })
    resizeSource.call(ctx, cols, height)
  }
  let readBound = height
  const read = (name: string, sampleColumns: number): Frame => {
    const scrollback = ctx.getScrollback()
    const invalid =
      !Number.isSafeInteger(scrollback.totalLines) ||
      scrollback.screenLines !== height ||
      scrollback.totalLines < height ||
      scrollback.totalLines > readBound
        ? `Invalid buffer counts: totalLines=${scrollback.totalLines}, screenLines=${scrollback.screenLines}, expected screenLines=${height}, maximum totalLines=${readBound}`
        : undefined
    const frame = {
      sampleColumns,
      scrollback,
      cursor: ctx.getCursor(),
      ...(invalid && { invalid }),
      cells: invalid
        ? []
        : Array.from({ length: scrollback.totalLines }, (_, row) =>
            Array.from({ length: sampleColumns }, (_, col) => ctx.getCell(row, col).char),
          ),
    }
    state.reads[name] = frame
    state.actions.push({ kind: "read", name })
    return frame
  }
  const matchesCells = (frame: Frame, lines: string[], start = 0, count = frame.cells.length) =>
    !frame.invalid &&
    frame.cells.length >= start + count &&
    lines.length <= count &&
    lines.every((line) => line.length <= frame.sampleColumns) &&
    frame.cells.slice(start, start + count).every((row, index) => {
      const expected = lines[index] ?? ""
      return row.every((char, col) => (col < expected.length ? char === expected[col] : char === "" || char === " "))
    })
  const matches = (frame: Frame, lines: string[]) =>
    frame.scrollback.totalLines === height && frame.scrollback.viewportOffset === 0 && matchesCells(frame, lines)
  const clear = (alternate = false, history = false) =>
    feed(`${alternate ? "" : "\x1b[?1049l"}\x1b[?7h\x1b[2J${alternate || history ? "" : "\x1b[3J"}\x1b[H`)
  const widthControl = (name: string, columns: number, history = false, alternate = false) => {
    clear(alternate, history)
    feed("W".repeat(columns) + "Z")
    const frame = read(name, columns)
    const lines = ["W".repeat(columns), "Z"]
    return history
      ? matchesCells(frame, lines, frame.scrollback.totalLines - frame.scrollback.screenLines, height)
      : matches(frame, lines)
  }
  const layout = (columns: number) =>
    columns === 12 ? ["ABCDEFGHIJKL", "MNOPQR", ...state.fixture.hard] : [state.fixture.soft, ...state.fixture.hard]
  let primary: { error: unknown } | undefined
  const measurementFailures: unknown[] = []
  try {
    for (const [id, from, to] of [
      ["main-grow", 12, 20],
      ["main-shrink", 20, 12],
    ] as const) {
      resize(from)
      if (!widthControl(`${id}.control-before`, from)) {
        state.phases.push({
          id,
          from,
          to,
          outcome: "invalid",
          reason: "Initial width control did not wrap at the requested column",
        })
        continue
      }
      clear()
      feed(`${state.fixture.soft}\r\n${state.fixture.hard.join("\r\n")}\r\n`)
      feed(`\x1b[${height - 2};1H`)
      const before = read(`${id}.before`, from)
      const parked =
        before.cursor.x === 0 &&
        Number.isSafeInteger(before.cursor.y) &&
        before.cursor.y >= layout(from).length &&
        before.cursor.y < height
      if (!matches(before, layout(from)) || !parked) {
        state.phases.push({
          id,
          from,
          to,
          outcome: "invalid",
          reason: "Soft-wrap and explicit-newline seed cells or cursor exclusion did not qualify",
        })
        continue
      }
      const reflowGrowth = Math.max(0, layout(to).length - layout(from).length)
      readBound = height + reflowGrowth
      resize(to)
      const after = read(`${id}.after`, to)
      readBound = height
      const control = widthControl(`${id}.control-after`, to)
      const matchesReflowed =
        matches(after, layout(to)) ||
        (reflowGrowth > 0 &&
          after.scrollback.totalLines === height + reflowGrowth &&
          (after.scrollback.viewportOffset === 0 ||
            after.scrollback.viewportOffset === after.scrollback.totalLines - after.scrollback.screenLines) &&
          matchesCells(after, layout(to)))
      const outcome = !control
        ? "invalid"
        : matchesReflowed
          ? "reflow"
          : matches(
                after,
                layout(from).map((line) => line.slice(0, to)),
              )
            ? to < from
              ? "truncated"
              : "preserved-wraps"
            : "invalid"
      const reason = !control
        ? "Post-resize width control did not wrap at the requested column"
        : outcome === "invalid"
          ? "Resize produced neither the reflowed layout nor the expected physical rows clipped to the new width"
          : outcome === "reflow"
            ? id === "main-grow"
              ? "Pre-existing soft wraps joined; explicit newlines and all target characters were preserved"
              : "The pre-existing long line wrapped at the narrower width; explicit newlines and all target characters were preserved"
            : outcome === "truncated"
              ? "Each pre-existing physical row was clipped to the narrower width without reflow; explicit newline rows stayed in place"
              : "Pre-existing physical wrap boundaries remained with all target characters preserved"
      state.phases.push({ id, from, to, outcome, reason })
    }
    for (const [id, from, to] of [
      ["history-grow", 12, 20],
      ["history-shrink", 20, 12],
    ] as const) {
      // Reset alone need not clear retained history (libvterm preserves it).
      // Issue the existing explicit clear before checking the fresh fixture.
      state.actions.push({ kind: "reset" })
      ctx.reset()
      readBound = height
      resize(from)
      clear()
      const fresh = read(`${id}.fresh`, from)
      const record = (outcome: HistoryPhase["outcome"], reason: string) => {
        state.historyPhases.push({
          id,
          from,
          to,
          outcome,
          reason,
          status:
            outcome === "not-retained"
              ? "probe-todo"
              : outcome === "invalid"
                ? "probe-invalid"
                : outcome === "reflow"
                  ? "supported"
                  : "unsupported",
        })
      }
      if (!matches(fresh, []) || !widthControl(`${id}.control-before`, from)) {
        record("invalid", fresh.invalid ?? "Fresh history fixture or initial width control did not qualify")
        continue
      }
      const witnesses = Array.from({ length: 2 * height }, (_, index) => `R${String(index).padStart(3, "0")}`)
      const beforeLines = [...layout(from), ...witnesses]
      // Include the screen extent (and any post-resize reflow growth before the ED2 width control) in the
      // feed-derived bound, but never allocate from unchecked counts.
      readBound = Math.max(beforeLines.length, layout(to).length + witnesses.length) + height
      clear()
      feed([state.fixture.soft, ...state.fixture.hard, ...witnesses].join("\r\n"))
      const before = read(`${id}.before`, from)
      const retained = before.scrollback.totalLines - before.scrollback.screenLines
      if (before.invalid) {
        record("invalid", before.invalid)
        continue
      }
      // Starting at a fresh buffer, every scroll must still be retained to keep the first target row.
      // H >= target height alone is insufficient: bounded engines can already have evicted the target.
      const requiredHistory = beforeLines.length - height
      if (retained < requiredHistory) {
        if (!matchesCells(before, beforeLines.slice(-before.scrollback.totalLines))) {
          record("invalid", "Retained buffer does not match the fed tail; target retention is unresolved")
        } else if (retained === 0 && ctx.capabilities.hostHistory !== undefined) {
          // A measured empty history is a read gap or the engine's own limit; only the source's audited declaration
          // tells them apart, and a declaring source that retains rows grades by its rows (@cto f5c8857d, #41708).
          record("no-host-history", "engine keeps no host history")
        } else {
          record(
            "not-retained",
            retained === 0
              ? "engine retained no history"
              : `target not fully retained (H=${retained}, need ${requiredHistory})`,
          )
        }
        continue
      }
      if (before.scrollback.totalLines !== beforeLines.length || !matchesCells(before, beforeLines)) {
        record("invalid", "Complete retained seed, hard witnesses or blank tails did not qualify")
        continue
      }
      resize(to)
      // Preserve the target before the destructive control; control uses this same resized state.
      const after = read(`${id}.after`, to)
      const control = widthControl(`${id}.control-after`, to, true)
      const invalidControl = state.reads[`${id}.control-after`]?.invalid
      const reflowed = [...layout(to), ...witnesses]
      const preserved = beforeLines.map((line) => line.slice(0, to))
      const outcome =
        !control || after.invalid
          ? "invalid"
          : after.scrollback.totalLines === reflowed.length && matchesCells(after, reflowed)
            ? "reflow"
            : after.scrollback.totalLines === preserved.length && matchesCells(after, preserved)
              ? to < from
                ? "truncated"
                : "preserved-wraps"
              : "invalid"
      record(
        outcome,
        after.invalid ??
          invalidControl ??
          (!control
            ? "Post-resize width control did not wrap at the requested column"
            : outcome === "invalid"
              ? "Resize matched neither complete retained layout; loss or eviction is unresolved"
              : outcome === "reflow"
                ? "Retained soft line reflowed; all explicit boundaries, hard witnesses and blank tails were conserved"
                : "Retained physical rows were preserved or clipped; all hard witnesses and blank tails were conserved"),
      )
    }
    for (const [id, from, to] of [
      ["alternate-grow", 12, 20],
      ["alternate-shrink", 20, 12],
    ] as const) {
      state.actions.push({ kind: "reset" })
      ctx.reset()
      readBound = height
      resize(from)
      clear()
      const fresh = read(`${id}.fresh`, from)
      const phase = (outcome: AlternatePhase["outcome"], reason: string): AlternatePhase => ({
        id,
        from,
        to,
        outcome,
        reason,
        status:
          outcome === "identity-unavailable" || outcome === "not-entered"
            ? "probe-todo"
            : outcome === "invalid"
              ? "probe-invalid"
              : outcome === "reflow"
                ? "supported"
                : "unsupported",
      })
      if (!matches(fresh, [])) {
        state.alternatePhases.push(phase("invalid", fresh.invalid ?? "Fresh alternate fixture did not qualify"))
        continue
      }
      const identity: Record<string, boolean | null> = { before: ctx.getMode("altScreen") }
      // Log the shared roundtrip's feeds as well as the fixture's. Read actual mode state immediately
      // after its measured enter/leave; the declaration bit is never a buffer-identity witness.
      const roundtripSource = Object.create(ctx) as LibProbeSource
      roundtripSource.feed = (text) => {
        feed(text)
        if (text === "\x1b[?1049h") identity.entered = ctx.getMode("altScreen")
        if (text === "\x1b[?1049l") identity.restored = ctx.getMode("altScreen")
      }
      let slotFailure: { error: unknown } | undefined
      const evidence = measureAlternateReflow(roundtripSource, () => {
        try {
          if (identity.before === true || identity.entered === false) {
            return phase("invalid", "Alternate identity contradicts the measured primary isolation")
          }
          if (identity.before !== false || identity.entered !== true) {
            return phase("identity-unavailable", "alternate buffer identity unavailable")
          }
          if (!widthControl(`${id}.control-before`, from, false, true)) {
            return phase("invalid", "Initial alternate width control did not wrap at the requested column")
          }
          clear(true)
          feed(`${state.fixture.soft}\r\n${state.fixture.hard.join("\r\n")}\r\n`)
          feed(`\x1b[${height - 2};1H`)
          const before = read(`${id}.before`, from)
          const parked =
            before.cursor.x === 0 &&
            Number.isSafeInteger(before.cursor.y) &&
            before.cursor.y >= layout(from).length &&
            before.cursor.y < height
          identity.seed = ctx.getMode("altScreen")
          if (!matches(before, layout(from)) || !parked || identity.seed === false) {
            return phase("invalid", "Alternate seed cells, blank tails, geometry, cursor or identity did not qualify")
          }
          if (identity.seed !== true) return phase("identity-unavailable", "alternate buffer identity unavailable")
          resize(to)
          const after = read(`${id}.after`, to)
          identity.target = ctx.getMode("altScreen")
          // Destructive control stays on this same resized alternate state, after target readback.
          const control = widthControl(`${id}.control-after`, to, false, true)
          identity.control = ctx.getMode("altScreen")
          const layoutOutcome = matches(after, layout(to))
            ? "reflow"
            : matches(
                  after,
                  layout(from).map((line) => line.slice(0, to)),
                )
              ? to < from
                ? "truncated"
                : "preserved-wraps"
              : "invalid"
          const outcome =
            !control || layoutOutcome === "invalid" || identity.target === false || identity.control === false
              ? "invalid"
              : identity.target !== true || identity.control !== true
                ? "identity-unavailable"
                : layoutOutcome
          return phase(
            outcome,
            !control
              ? "Post-resize alternate width control did not wrap at the requested column"
              : identity.target === false || identity.control === false
                ? "Alternate buffer identity changed during target or width-control readback"
                : outcome === "identity-unavailable"
                  ? "alternate buffer identity unavailable"
                  : outcome === "invalid"
                    ? "Alternate resize matched neither complete layout, including hard rows and blank tails"
                    : outcome === "reflow"
                      ? "Alternate soft line reflowed; explicit boundaries and complete blank tails were conserved"
                      : "Alternate physical rows were preserved or clipped; all hard rows and blank tails were conserved",
          )
        } catch (error) {
          slotFailure = { error }
          throw error
        }
      })
      // Keep original causes outside the JSON evidence. A later cleanup failure must not hide a
      // slot error merely because the shared leaves succeeded and returned its invalid phase.
      if (slotFailure) measurementFailures.push(slotFailure.error)
      identity.after = ctx.getMode("altScreen")
      state.alternateRoundtrips[id] = { ...evidence, identity }
      let result: AlternatePhase
      if (evidence.measurementError !== undefined) {
        result = phase("invalid", `Alternate measurement failed: ${evidence.measurementError}`)
      } else if (evidence.measurement) {
        result = evidence.measurement
        if (!evidence.roundtrip.pass || identity.restored === true || identity.after === true) {
          result = phase(
            "invalid",
            `Primary restoration after alternate measurement did not qualify: ${evidence.roundtrip.note ?? evidence.roundtrip.response}`,
          )
        } else if (result.outcome !== "invalid" && (identity.restored !== false || identity.after !== false)) {
          result = phase("identity-unavailable", "alternate buffer identity unavailable")
        }
      } else if (
        evidence.roundtrip.observation?.outcome === "unsupported" &&
        identity.before === false &&
        identity.entered === false
      ) {
        result = phase("not-entered", "alternate buffer not entered")
      } else if (
        evidence.roundtrip.observation?.outcome === "unsupported" &&
        identity.entered !== undefined &&
        (identity.before === null || identity.entered === null)
      ) {
        result = phase("identity-unavailable", "alternate buffer identity unavailable")
      } else {
        result = phase(
          "invalid",
          `Alternate isolation did not qualify: ${evidence.roundtrip.note ?? evidence.roundtrip.response}`,
        )
      }
      state.alternatePhases.push(result)
    }
  } catch (error) {
    primary = { error }
    throw error
  } finally {
    const failures: unknown[] = [...measurementFailures, ...(primary ? [primary.error] : [])]
    const beforeCleanup = failures.length
    for (const cleanup of [
      () => feed("\x1b[?1049l"),
      () => resize(initial.cols),
      () => {
        state.actions.push({ kind: "reset" })
        ctx.reset()
      },
    ]) {
      try {
        cleanup()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > beforeCleanup || (primary && measurementFailures.length > 0)) {
      const messages = failures.map((error) => (error instanceof Error ? error.message : String(error))).join("; ")
      throw new AggregateError(failures, `Reflow cleanup failed: ${messages}`, { cause: failures[0] })
    }
  }
  // #45557 (@cto 0eb89a90): the visible screen decides the status; history is its own note, never the status.
  const history = reflowHistoryVerdict(state.historyPhases, ctx.backendName)
  const resultNote = [
    state.phases.every((phase) => phase.outcome === "reflow")
      ? `ASCII reflow measured on the visible screen; history ${reflowHistoryWords(history)}; wide characters, cursor on a wrapped line and terminal-app resize unmeasured`
      : `Visible-screen ASCII reflow attempted; history ${reflowHistoryWords(history)}; wide characters, cursor on a wrapped line and terminal-app resize unmeasured`,
    ...state.phases.map((phase) => `${phase.id}: ${phase.reason}`),
    ...state.historyPhases.map((phase) => `${phase.id}: ${phase.reason}`),
    `Alternate screen (reported, not graded): ${state.alternatePhases.map((phase) => `${phase.id}: ${phase.reason}`).join("; ")}`,
  ].join("; ")
  const response = JSON.stringify({ ...state, history })
  const assertedPhases = [...state.phases, ...state.historyPhases, ...state.alternatePhases].filter(
    (phase) => phase.outcome === "reflow" || phase.outcome === "preserved-wraps" || phase.outcome === "truncated",
  )
  const assertions = assertedPhases.map((phase) => ({
    assertionType: "buffer_state" as const,
    kind: phase.outcome === "reflow" ? ("positive" as const) : ("negative" as const),
    expected: `${phase.id}: reflow at the new width with conserved content and explicit newline boundaries`,
    observed: response,
  }))
  return {
    pass: false,
    response,
    note: resultNote,
    observation: {
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      assertionType: "buffer_state",
      note: resultNote,
    },
    ...(assertions.length > 0 && { assertions }),
    tests: [
      ...state.phases.map((phase) => ({
        id: phase.id,
        status:
          phase.outcome === "invalid"
            ? ("probe-invalid" as const)
            : phase.outcome === "reflow"
              ? ("supported" as const)
              : ("unsupported" as const),
        reason: phase.reason,
        assertionRefs: assertedPhases.flatMap((asserted, index) => (asserted.id === phase.id ? [index] : [])),
      })),
      ...(state.phases.every((phase) => phase.outcome !== "invalid") &&
      new Set(state.phases.map((phase) => phase.outcome === "reflow")).size > 1
        ? [
            {
              id: "criterion",
              status: "probe-invalid" as const,
              reason:
                "Growth and shrink have different reflow outcomes; the combined main-screen criterion is unresolved",
              assertionRefs: assertedPhases.flatMap((phase, index) =>
                phase.id === "main-grow" || phase.id === "main-shrink" ? [index] : [],
              ),
            },
          ]
        : []),
    ],
  }
}

export const OSC22_CURRENT_QUERY = "\x1b]22;?__current__\x07"
/**
 * The same-run control every OSC 22 read must pass first: a CPR asked by this process is answered by whatever
 * terminal is reading this session, so it separates "the app has no shape read method" from "nothing here was
 * reading at all" (@cto 91ec1211, 2026-11-13). It is a control, not evidence about pointer shapes.
 */
const OSC22_CONTROL_QUERY = "\x1b[6n"
const OSC22_CONTROL_REPLY = /^\x1b\[\d+;\d+R$/u
/**
 * A terminal that does not answer the OSC 22 query form, in the criterion's terms (@cto a7fb82cc). Kept as the
 * one written home of this sentence: 15 stored probe records already carry it as their
 * extensions.osc22-pointer reason (15 of the 189 records under content/, parsed 2026-11-13; each writes it
 * twice, as the row's reason and its criterion's). No code reads this export by name.
 */
export const OSC22_SILENT_TERMINAL =
  "Open: the terminal gave no OSC 22 selected-shape reply, and silence on the query form is not unsupported, because a terminal can set pointer shapes without answering the query; with no reply, a cursor query cannot show the shape, and the visible pointer is outside this run's evidence."
/** Control answered, shape query silent: this app offers no read method for the shape here (@cto 91ec1211). */
export const OSC22_READ_METHOD_UNAVAILABLE =
  "Open: this run's control was answered and the OSC 22 selected-shape query was not, so this app offers no read method for the shape in this run; a silent read-back is a read-method gap, never an unsupported."
/** Nothing answered, control included: no observation exists, so nothing is decided (@cto 91ec1211). */
export const OSC22_NO_CONTROL_REPLY =
  "Open: neither this run's control nor the OSC 22 selected-shape query was answered, so nothing here shows the terminal was reading this session at all; with no observation the row is not decided."
/** A multiplexer stays open by design: the pointer is the outer terminal's (@cto a7fb82cc). */
export function osc22SilentMultiplexer(): string {
  return "Open by design only for a run with no command record from the outer terminal: without that record nothing shows what the multiplexer sent."
}
/** The answer to the shape query. In an app the answer to the end marker follows it. */
export const OSC22_SHAPE_REPLY = /^\x1b\]22;([a-z0-9_-]+)(?:\x07|\x1b\\)/u

/**
 * Through a multiplexer, OSC 22 reads only the outer terminal's command record (@cto 5c25b17f, 1818f9ec):
 * the pane sends plain OSC 22 pointer, then an OSC 2 forwarding control carrying this invocation's nonce.
 * The target goes first because a multiplexer forwards a title when it next redraws, never at the instant the
 * pane writes it (@cto 33919 condition 3): only a control that arrives AFTER the target proves that anything
 * the multiplexer forwarded before it is already in the record, so a missing target line is a real negative.
 * No made-up name, put-back write or shape query runs on this arm.
 */
export const OSC22_MUX_OUTER_BRANCH = "osc22-mux-outer-command"
export const OSC22_MUX_TARGET_WRITE = "\x1b]22;pointer\x1b\\"
/** @cpo/term 10077051 reasons (1)-(3), verbatim. */
export const OSC22_MUX_NOT_SENT =
  "The multiplexer did not send OSC 22 to the outer terminal; its forwarding control arrived, so the path was open."
export function osc22MuxSent(outer: string): string {
  return `The multiplexer sent OSC 22 to the outer terminal (${outer}); whether the outer terminal applied the shape was not read.`
}
export const OSC22_MUX_NO_RECORD =
  "No command record from the outer terminal, or the forwarding control is missing from it, so what the multiplexer sent was not read."

/**
 * Grades only the outer command reading; a missing control or record arrives as `unavailable`. Three outcomes:
 * the target line means the multiplexer forwarded it (Open); a measured record with the control and no target is
 * the criterion's Unsupported; a record without the controls is not tested, and any other unmeasured one is
 * probe-invalid with the reader's own reason. The decided negative asserts on the outer command record
 * (`buffer_state`, the kind every outer-record grade in this package uses), never on query bytes this arm
 * never asks for (@cto 33920).
 */
export function osc22MuxGrade(read: OuterCommandRead): ProbeCallbackResult {
  const state = { outerCommands: read }
  const open = (status: "probe-todo" | "probe-invalid", reason: string): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify(state),
    criterionBranch: OSC22_MUX_OUTER_BRANCH,
    tests: [{ id: "outer-command-record", status, reason }],
  })
  if (read.status !== "measured") {
    if (read.noReader) return open("probe-todo", MUX_OUTER_NO_READER)
    if (read.noPrintedControl) return open("probe-todo", read.reason)
    return open("probe-invalid", OSC22_MUX_NO_RECORD + " " + read.reason)
  }
  if (read.targetSent) return open("probe-todo", osc22MuxSent(`${read.outer.app} ${read.outer.version}`))
  return {
    ...parserStateResult(
      false,
      `the outer terminal's command record shows ${muxOuterProof(read)}, and no ${read.target} line`,
      state,
      read.passedOn === undefined
        ? OSC22_MUX_NOT_SENT
        : `The multiplexer did not send OSC 22 to the outer terminal; its command record shows ${muxOuterProof(read)}.`,
    ),
    criterionBranch: OSC22_MUX_OUTER_BRANCH,
  }
}

/** A library gets no end marker, so the answer must be all it sends. */
function readOsc22Shape(raw: string) {
  const match = OSC22_SHAPE_REPLY.exec(raw)
  return { raw, shape: match?.[0] === raw ? match[1] : undefined }
}

type Osc22Reading = ReturnType<typeof readOsc22Shape>
type Osc22QueryEvidence = {
  query: string
  controlWrite: string
  targetWrite: string
  restoreWrite: string
  readings: {
    initial: Osc22Reading
    control?: Osc22Reading
    target?: Osc22Reading
    restored?: Osc22Reading
  }
}

function osc22QueryResult(controlShape: string, evidence: Osc22QueryEvidence, note?: string): ProbeCallbackResult {
  const { readings } = evidence
  const target = readings.target?.shape
  const missing =
    readings.control?.shape !== controlShape
      ? "control shape was not reported"
      : target === undefined
        ? "target shape was not reported"
        : readings.restored?.shape !== readings.initial.shape
          ? "incoming shape was not restored and read back"
          : undefined
  if (missing) {
    const result = notTestedResult(NO_SAME_PATH_CONTROL, evidence)
    return note ? { ...result, note: `${note}; ${missing}` } : result
  }
  const pass = target === "pointer" ? true : target === controlShape ? false : null
  return parserStateResult(
    pass,
    "OSC 22 pointer query reports pointer after a distinct same-path control and restores the incoming shape",
    evidence,
    note && (pass === null ? `${note}; unexpected target shape ${JSON.stringify(target)}` : note),
    undefined,
    "query_reply",
  )
}

/**
 * The positive witness the OSC 7 title path looks for: both written paths, unchanged, on this run's public title.
 */
const OSC7_TITLE_EXPECTED =
  "OSC 7 localhost targets appear as their exact raw paths on the qualified public title surface"

/**
 * A run whose public title carried neither OSC 7 path. The title is the only surface this route reads, so a title
 * without the path cannot show the terminal lacks anything: the row stays open (#33375, @cto 04:36Z step 3).
 */
const OSC7_TITLE_ABSENT_OPEN =
  "Open: this run's public title carried neither OSC 7 path, and the title is the only surface this route reads, so the observation does not decide the result."

/** A run whose public title did not hold the arm's own OSC 2 controls: nothing here witnessed OSC 7. */
const OSC7_TITLE_CONTROL_OPEN =
  "Open: this run's public title did not hold the OSC 2 control titles, so the title could not witness OSC 7 and the observation does not decide the result."

const extensionDefinitions: ProbeDefinition[] = [
  // Truecolor — exact foreground cell RGB (library) or the foreground pixel controls (App).
  {
    ...probe(
      "extensions.truecolor",
      (ctx) => {
        const encoding =
          "extensions.truecolor: SGR 38;2;255;128;0 (semicolon form); SGR 38;2;17;97;201 (semicolon form) is the secondary contrasting library sample"
        // Use the same independent controls and two RGB samples as sgr.fg.truecolor.
        const first = { r: 255, g: 128, b: 0 }
        const second = { r: 17, g: 97, b: 201 }
        ctx.feed("C\x1b[31mA\x1b[34mB\x1b[38;2;255;128;0mX\x1b[38;2;17;97;201mY")
        const baseline = ctx.getCell(0, 0)
        const controlFirst = ctx.getCell(0, 1)
        const controlSecond = ctx.getCell(0, 2)
        const targetFirst = ctx.getCell(0, 3)
        const targetSecond = ctx.getCell(0, 4)
        const state = { baseline, controlFirst, controlSecond, targetFirst, targetSecond }
        const expected = `${encoding}; two distinct direct-RGB foreground samples match their requested values`
        const same = (a: typeof first | null, b: typeof first) =>
          a !== null && a !== undefined && a.r === b.r && a.g === b.g && a.b === b.b
        const framed =
          baseline.char === "C" &&
          controlFirst.char === "A" &&
          controlSecond.char === "B" &&
          targetFirst.char === "X" &&
          targetSecond.char === "Y"
        if (framed && (!targetFirst.fg || !targetSecond.fg)) {
          // #30701, @cto ruling C: an RGB target that reads no color is a measured ignore while the
          // independent controls show two distinct colors; without them the channel is not shown.
          if (controlFirst.fg && controlSecond.fg && !sameRgbCells(controlFirst.fg, controlSecond.fg)) {
            return parserStateResult(
              false,
              expected,
              state,
              `${encoding}; RGB targets exposed no color while the independent controls showed distinct colors`,
            )
          }
          return notTestedResult(
            `${encoding}; independent foreground controls did not establish color readback; ${NO_SAME_PATH_CONTROL}`,
            state,
          )
        }
        if (
          baseline.char !== "C" ||
          controlFirst.char !== "A" ||
          controlSecond.char !== "B" ||
          targetFirst.char !== "X" ||
          targetSecond.char !== "Y" ||
          !targetFirst.fg ||
          !targetSecond.fg
        ) {
          return parserStateResult(null, expected, state, `${encoding}; RGB targets or controls were not exposed`)
        }
        if (!controlSecond.fg || same(controlSecond.fg, first)) {
          return parserStateResult(
            null,
            expected,
            state,
            `${encoding}; the preceding color can mimic an ignored RGB request`,
          )
        }
        if (same(targetFirst.fg, first) && same(targetSecond.fg, second)) {
          return parserStateResult(true, expected, state, `${encoding}; both requested foreground RGB samples matched`)
        }
        if (controlFirst.fg && !sameRgbCells(controlFirst.fg, controlSecond.fg)) {
          return parserStateResult(
            false,
            expected,
            state,
            `${encoding}; requested foreground RGB samples did not match despite distinct independent color controls`,
          )
        }
        return parserStateResult(null, expected, state, `${encoding}; independent color-channel calibration was absent`)
      },
      // COLOUR_UMBRELLAS gives this row the pixel controls and screenshot requirement of
      // sgr.fg.truecolor. The status reply alone cannot show what the terminal painted.
      sgrTermReadback(
        "extensions.truecolor",
        "\x1b[38;2;255;128;0m",
        { require: [38], requireTokens: ["38:2:255:128:0"] },
        async (ctx) => {
          const encoding =
            "extensions.truecolor: SGR 38;2;255;128;0 (semicolon form); SGR 38;2;17;97;201 (semicolon form) is the secondary contrasting library sample"
          ctx.write("\x1b[1;1H\x1b[2K")
          ctx.write("\x1b[38;2;255;128;0mX\x1b[0m")
          const pos = await ctx.queryCursorPosition()
          if (!pos) return unverifiedEffect(ctx, `${encoding}; no cursor response; RGB color was not measured`)
          if (pos.col === 2) raiseRefusedCapture(ctx, `${encoding}; SGR was consumed; RGB cell color was not measured`)
          return unverifiedEffect(
            ctx,
            pos.col === 2
              ? `${encoding}; SGR was consumed; RGB cell color was not measured`
              : `${encoding}; cursor at col ${pos.col}; RGB color was not measured`,
          )
        },
      ),
      null,
    ),
    termNeedsGeometry: true,
    libAssertionType: "buffer_state",
  },

  // Font ligatures compare contiguous operators with two isolated same-cell controls.
  // A changed-character control qualifies sensitivity; headless parsers shape no glyphs.
  {
    ...probe(
      "extensions.font-ligatures",
      () => {
        // Declared Untestable for every library (operator Nov 4 16:55): no library shapes glyphs.
        const note = "Font ligatures are renderer glyph shaping; the headless parser shapes no glyphs"
        return declaredUntestableResult(note, {
          ligatureSample: FONT_LIGATURE_TARGET,
        })
      },
      async (ctx) => {
        const id = "extensions.font-ligatures"
        if (!ctx.capture || ctx.captureKind === "text-cells") {
          if (!ctx.capture) raiseRefusedCapture(ctx, "Font ligatures need rendered pixels")
          return notTestedResult(
            "Font ligatures need rendered pixels; this context exposes no pixel capture callback",
            {
              ligatureSample: FONT_LIGATURE_TARGET,
            },
          )
        }
        const refusal = sgrCaptureTooSmall(ctx, id)
        if (refusal) return refusal
        const region = { top: 3, left: 3, bottom: 3, right: 16 }
        const reported = await captureRegionGeometry(ctx, id, {
          region,
          sentinel: { row: 1, col: 1 },
          cursorRow: 2,
          minRows: 3,
          minCols: 16,
        })
        if ("pass" in reported) return reported
        const pixelGeometry = reported.geometry
        if (!pixelGeometry) return notTestedResult("Font ligatures need measured pixel geometry", {})
        // Glyph shaping is never a text-cell comparison, even if a collector offers both arms.
        const read = collectorRegionRead({ ...ctx, cells: undefined })
        if (!read) return notTestedResult("Font ligatures need an owned pixel reader", {})
        const columns = [3, 4, 6, 7, 9, 10, 12, 13, 15, 16]
        const fontReply = await ctx.queryWithSentinelOutcome(
          "\x1b]50;?\x07",
          /\x1b\]50;([^\x07\x1b]+)(?:\x07|\x1b\\)/,
          1000,
        )
        const font = fontReply.match?.[1] ?? "unreported"
        const { qualifiedLigatureFont, configuredLigatureFont, verifyLigatureFont } = ctx as typeof ctx & {
          qualifiedLigatureFont?: string
        }
        let resolvedQualifiedLigatureFont = qualifiedLigatureFont
        let fontProof: Record<string, unknown> | undefined
        const phases = [
          { name: "first", text: "!  -  =  <  = ", columns: [3, 6, 9, 12, 15] },
          { name: "second", text: " =  >  >  =  =", columns: [4, 7, 10, 13, 16] },
          { name: "positive", text: "-  -  =  <  = ", columns: [3] },
          { name: "target", text: FONT_LIGATURE_TARGET, columns },
          // Underscores span the advance and put ink at the shared edge, unlike H's
          // side bearings. Any contextual alternate can only refuse this control.
          // Terminal-drawn blocks/boxes would hide font bleed by clipping to the cell.
          { name: "bleed-first", text: "!_ -_ =_ <_ =_", columns: [3, 6, 9, 12, 15] },
          { name: "bleed-second", text: "_= _> _> _= _=", columns: [4, 7, 10, 13, 16] },
        ]
        const frames: ObservationFrame[] = []
        const samples: Array<{ phase: string; column: number; digest: string; frame: ObservationFrame }> = []
        const finish = (outcome: "supported" | "unsupported" | "inconclusive", note: string): ProbeCallbackResult => {
          const decided = outcome !== "inconclusive"
          const pair = completeFramePair(frames)
          const response = JSON.stringify({
            font,
            fontReply,
            ...(configuredLigatureFont ? { configuredLigatureFont } : {}),
            qualifiedLigatureFont: resolvedQualifiedLigatureFont,
            ...(fontProof ? { fontProof } : {}),
            pixelGeometry,
            geometrySource: reported.source,
            samples,
          })
          return {
            pass: outcome === "supported",
            note,
            response,
            criterionBranch: "font-ligatures-same-cell",
            tests: [
              {
                id: "ligatures",
                status: decided ? outcome : "probe-todo",
                ...(decided ? { assertionRefs: [0] } : { reason: note }),
              },
            ],
            observation: {
              outcome,
              assertionType: "screenshot",
              ...(decided ? {} : { reason: "insufficient-evidence" as const }),
              ...(pair ? { frames: pair } : {}),
              screenshotRef: samples.find((sample) => sample.phase === "target")?.frame.ref,
              note,
            },
            ...(decided
              ? {
                  assertions: [
                    {
                      assertionType: "screenshot" as const,
                      kind: outcome === "supported" ? ("positive" as const) : ("negative" as const),
                      expected:
                        "Underscore neighbours match all ten isolated same-cell controls; a changed character changes pixels; target operator pairs alone may change them through shaping",
                      observed: response,
                    },
                  ],
                }
              : {}),
          }
        }
        try {
          beginCaptureLifecycle(ctx)
          for (const phase of phases) {
            const label = id + ": " + phase.name
            // This cell was blank in the preceding phase even if the clear has not painted yet.
            const witnessColumn = phase.name === "second" || phase.name === "target" ? 4 : 3
            // Each extra control uses a different previously blank marker cell. Its target
            // region must also pass the existing stability pair before any cell is compared.
            const bleedMarker = phase.name === "bleed-first" ? 1 : phase.name === "bleed-second" ? 2 : undefined
            const witnessRow = bleedMarker === undefined ? 3 : 1
            const witnessCol = bleedMarker ?? witnessColumn
            const witnessCell = { top: witnessRow, left: witnessCol, bottom: witnessRow, right: witnessCol }
            ctx.write("\x1b[0m\x1b[2J\x1b[2;1H")
            const baseline = await read({
              role: "control",
              label: label + " cleared",
              region: witnessCell,
              pixelGeometry,
            })
            frames.push(baseline.frame)
            const paint =
              (bleedMarker === undefined ? "" : "\x1b[1;" + bleedMarker + "HH") + "\x1b[3;3H" + phase.text + "\x1b[2;1H"
            ctx.write(paint)
            const options = {
              read,
              now: () => sourceNow(ctx),
              id,
              label,
              witnessCell,
              pixelGeometry,
              geometrySource: reported.source,
              baseline,
              timeoutMs: 5000,
              pollMs: 250,
              requireSameCrop: true,
            }
            const painted = await awaitPaintWitness(options)
            if (!("witness" in painted)) {
              return finish("inconclusive", painted.observation?.note ?? label + ": no paint witness")
            }
            frames.push(painted.witness.frame)
            // Reuse the shared space/glyph roundtrip: clearing alone must not impersonate the paint.
            ctx.write("\x1b[" + witnessRow + ";" + witnessCol + "H \x1b[2;1H")
            const cleared = await awaitPaintWitness({ ...options, expectedDigest: baseline.regionDigest })
            if (!("witness" in cleared)) {
              return finish("inconclusive", cleared.observation?.note ?? label + ": no clear witness")
            }
            frames.push(cleared.witness.frame)
            ctx.write(paint)
            const returned = await awaitPaintWitness({ ...options, expectedDigest: painted.witness.regionDigest })
            if (!("witness" in returned)) {
              return finish("inconclusive", returned.observation?.note ?? label + ": no paint return")
            }
            frames.push(returned.witness.frame)
            const stable = async () => {
              const value = await read({ role: "control", label: label + " stability", region, pixelGeometry })
              frames.push(value.frame)
              return value
            }
            const pair = await captureStabilityPair(id, "screenshot", stable, stable)
            if (pair.refusal) {
              return finish("inconclusive", pair.refusal.observation?.note ?? label + ": unstable pixels")
            }
            for (const column of phase.columns) {
              const captured = await read({
                role: phase.name === "target" ? "target" : "control",
                label: label + " cell " + column,
                region: { top: 3, left: column, bottom: 3, right: column },
                pixelGeometry,
              })
              frames.push(captured.frame)
              if (captured.frame.kind === "text-cells" || !captured.frame.regionRectangle) {
                return finish("inconclusive", label + ": missing registered pixel crop")
              }
              samples.push({ phase: phase.name, column, digest: captured.regionDigest, frame: captured.frame })
            }
          }
          const first = samples.filter((sample) => sample.phase === "first")
          const second = samples.filter((sample) => sample.phase === "second")
          const positive = samples.filter((sample) => sample.phase === "positive")
          const target = samples.filter((sample) => sample.phase === "target")
          const bleed = samples.filter((sample) => sample.phase.startsWith("bleed-"))
          let positiveChanged = false
          let changed = 0
          const bleedColumns: number[] = []
          for (const sample of [...bleed, ...target, ...positive]) {
            const control = [...first, ...second].find((entry) => entry.column === sample.column)
            if (!control) {
              return finish("inconclusive", "Missing isolated same-cell control for column " + sample.column)
            }
            const moved = cropPositionRefusal({
              id,
              compared: [
                {
                  role: "isolated character",
                  rectangle: control.frame.regionRectangle,
                  ...(control.frame.kind === "text-cells" || control.frame.cellCrop === undefined
                    ? {}
                    : { crop: control.frame.cellCrop }),
                },
                {
                  role: sample.phase,
                  rectangle: sample.frame.regionRectangle,
                  ...(sample.frame.kind === "text-cells" || sample.frame.cellCrop === undefined
                    ? {}
                    : { crop: sample.frame.cellCrop }),
                },
              ],
              response: JSON.stringify({ samples }),
              frames,
              screenshotRef: sample.frame.ref,
            })
            if (moved) return moved
            if (sample.phase.startsWith("bleed-")) {
              if (sample.digest !== control.digest && !bleedColumns.includes(sample.column)) {
                bleedColumns.push(sample.column)
              }
            } else if (sample.phase === "positive") positiveChanged = sample.digest !== control.digest
            else if (sample.digest !== control.digest) changed++
          }
          if (!positiveChanged) {
            return finish("inconclusive", "Changed-character positive control did not change the same-cell pixels")
          }
          // #37240 (@cto 3cd2c588): neighbouring overhang can only add pixels and fake a positive
          // ("supported"), never cancel shaping byte-for-byte across all 10 operator cells.
          // Keep the bleed refusal whenever any operator cell changed; at 0/10 with a moving
          // positive control, record the bleed columns inline and decide unsupported.
          if (changed > 0 && bleedColumns.length > 0) {
            return finish(
              "inconclusive",
              "Underscore neighbour changed same-cell pixels at column " +
                bleedColumns[0] +
                "; glyph bleed is not shaping evidence",
            )
          }
          if (changed > 0) {
            return finish(
              "supported",
              "Contiguous operators changed " + changed + " of ten same-cell character digests",
            )
          }
          if (!resolvedQualifiedLigatureFont && verifyLigatureFont) {
            // #34529 condition 1 & 2: only needed for a No. Draw the plain "0gQ1&" fingerprint,
            // verify paint + stability, capture the 5-cell strip, and prove both CoreText ligature
            // shaping and ±1px ink-shape closeness to JetBrains Mono over every usual macOS font.
            const fpRegion = { top: 3, left: 3, bottom: 3, right: 7 }
            const fpWitnessCell = { top: 3, left: 3, bottom: 3, right: 3 }
            const fpLabel = id + ": font-fingerprint"
            ctx.write("\x1b[0m\x1b[2J\x1b[2;1H")
            const fpBaseline = await read({
              role: "control",
              label: fpLabel + " cleared",
              region: fpWitnessCell,
              pixelGeometry,
            })
            frames.push(fpBaseline.frame)
            const fpPaint = "\x1b[3;3H0gQ1&\x1b[2;1H"
            ctx.write(fpPaint)
            const fpOptions = {
              read,
              now: () => sourceNow(ctx),
              id,
              label: fpLabel,
              witnessCell: fpWitnessCell,
              pixelGeometry,
              geometrySource: reported.source,
              baseline: fpBaseline,
              timeoutMs: 5000,
              pollMs: 250,
              requireSameCrop: true,
            }
            const fpPainted = await awaitPaintWitness(fpOptions)
            if (!("witness" in fpPainted)) {
              return finish("inconclusive", fpPainted.observation?.note ?? fpLabel + ": no paint witness")
            }
            frames.push(fpPainted.witness.frame)
            const fpStable = async () => {
              const value = await read({
                role: "control",
                label: fpLabel + " stability",
                region: fpRegion,
                pixelGeometry,
              })
              frames.push(value.frame)
              return value
            }
            const fpPair = await captureStabilityPair(id, "screenshot", fpStable, fpStable)
            if (fpPair.refusal) {
              return finish("inconclusive", fpPair.refusal.observation?.note ?? fpLabel + ": unstable pixels")
            }
            const fpShot = await read({
              role: "control",
              label: fpLabel + " 0gQ1&",
              region: fpRegion,
              pixelGeometry,
            })
            frames.push(fpShot.frame)
            const verified = await verifyLigatureFont({
              ref: fpShot.frame.ref,
              cellWidth: pixelGeometry.cellWidth,
              cellHeight: pixelGeometry.cellHeight,
            })
            fontProof = verified.proof
            if (!verified.qualified || !verified.qualifiedLigatureFont) {
              return finish("inconclusive", verified.reason)
            }
            resolvedQualifiedLigatureFont = verified.qualifiedLigatureFont
          }
          if (!resolvedQualifiedLigatureFont) {
            return finish(
              "inconclusive",
              "The operator cells matched the isolated controls. This run did not verify a ligature-capable font with shaping enabled.",
            )
          }
          if (bleedColumns.length > 0) {
            return finish(
              "unsupported",
              "0/10 operator cells differ from isolated controls; positive control changed; bleed controls tripped (cols " +
                bleedColumns.join(", ") +
                "), which cannot produce a false negative",
            )
          }
          return finish(
            "unsupported",
            "All ten same-cell character digests matched isolated controls; changed-character control changed",
          )
        } finally {
          endCaptureLifecycle(ctx)
        }
      },
      "screenshot",
    ),
    termNeedsGeometry: true,
    libAssertionType: null,
    // 72 captures with the 0gQ1& font check plus CoreText control on hosted macOS.
    wallMs: 150_000,
  },

  // Kitty keyboard protocol
  kittyKeyboardFlagProbe("extensions.kitty-keyboard", 1, 1),

  // Kitty keyboard: individual progressive enhancement flags
  // Each probe pushes+queries in a single write to avoid race conditions,
  // then pops after response is received.
  kittyKeyboardFlagProbe("extensions.kitty-keyboard.disambiguate", 1, 1), // Flag 1: DISAMBIGUATE
  kittyKeyboardFlagProbe("extensions.kitty-keyboard.report-events", 3, 2), // Flag 2: REPORT_EVENTS
  kittyKeyboardFlagProbe("extensions.kitty-keyboard.report-alternate", 5, 4), // Flag 4: REPORT_ALTERNATE
  kittyKeyboardFlagProbe("extensions.kitty-keyboard.report-all-keys", 9, 8), // Flag 8: REPORT_ALL_KEYS
  kittyKeyboardFlagProbe("extensions.kitty-keyboard.report-text", 25, 24), // REPORT_TEXT requires REPORT_ALL_KEYS.

  // The specified query action replies before the DA1 sentinel and stores no image.
  // A cursor movement is never evidence that pixels were rendered.
  {
    ...queryOnly(
      probe(
        "extensions.kitty-graphics",
        (ctx) => {
          if (ctx.queryWithSentinelOutcome) {
            return graphicsQueryOutcomeResult(ctx.queryWithSentinelOutcome(GRAPHICS_QUERY, GRAPHICS_QUERY_REPLY))
          }
          const raw = ctx.feedCapture(GRAPHICS_QUERY)
          return graphicsQueryOutcomeResult(rawQueryOutcome(raw, GRAPHICS_QUERY_REPLY.exec(raw)))
        },
        async (ctx) => {
          const reply = await ctx.queryWithSentinelOutcome(GRAPHICS_QUERY, GRAPHICS_QUERY_REPLY)
          return passedOnReply(ctx, reply) ?? graphicsQueryOutcomeResult(reply)
        },
        "query_reply",
      ),
    ),
    libAssertionType: "query_reply",
  },

  // Transmission and placement acknowledgements are separate from rendered pixels.
  kittyImageTransferProbe("extensions.kitty-graphics.transmit", false),
  kittyImageTransferProbe("extensions.kitty-graphics.display", true),

  {
    ...probe(
      "extensions.kitty-graphics.animation",
      (ctx) => {
        // Declared Untestable for every library (operator Nov 4 16:55): no library plays timed frames.
        const note = "Declared Kitty graphics capability does not establish timed animation playback"
        return declaredUntestableResult(note, {
          declared: ctx.capabilities.kittyGraphics === true,
        })
      },
      async (ctx) => {
        const id = "extensions.kitty-graphics.animation"
        const colours = KITTY_ROW_IMAGES[id]
        const prerequisite = await kittyPixelPrerequisite(ctx, id)
        if (prerequisite) return prerequisite
        const capture = ctx.capture
        if (!capture) {
          // No pixel adapter: an instrument limit, named before a byte, never a support conclusion.
          const note =
            "Kitty animation is pixels over time; this arm has no pixel capture, so the missing adapter is pixel capture and playback is not observable here"
          return {
            pass: false,
            note,
            tests: [{ id: "criterion", status: "probe-todo", reason: note }],
          }
        }
        if (ctx.captureKind === "text-cells") {
          return kittyUnobservableResult(id, "a text snapshot has no pixels, so timed playback cannot be seen")
        }
        const refusal = sgrCaptureTooSmall(ctx, id)
        if (refusal) return refusal
        const reported = await captureRegionGeometry(ctx, id, { region: { ...KITTY_REGION }, ...KITTY_BOUNDS })
        if ("pass" in reported) return reported
        const geometry = reported.geometry
        if (!geometry) {
          return kittyUnobservableResult(
            id,
            "this pixel arm reported no cell-to-pixel geometry, so the compared rectangle cannot be aligned to cells",
          )
        }
        const size = kittyBlockPixels(geometry)
        const frames: ObservationFrame[] = []
        const ids: number[] = []
        const shoot = async (role: "control" | "target", label: string) => {
          const frame = await capture({ role, label, cells: { ...KITTY_REGION }, pixelGeometry: geometry })
          frames.push(frame)
          return frame
        }
        const whole = async (role: "control" | "target", label: string) => {
          const frame = await capture({ role, label })
          frames.push(frame)
          return frame
        }
        beginCaptureLifecycle(ctx)
        try {
          ctx.write(KITTY_CLEAR)
          ctx.write(kittyPark())
          const blank = await shoot("control", "Blank rectangle before the static image control")
          kittyPaintReference(ctx, colours.image)
          const reference = await shoot(
            "control",
            "Independent SGR reference in the row's own image colour, same rectangle",
          )
          kittyPaintReference(ctx, colours.second)
          const secondReference = await shoot(
            "control",
            "Independent SGR reference in the second frame's own colour, same rectangle",
          )
          // Arm 3 — a one-frame image over the same intervals must hold still.
          const stillId = kittyImageNumber(ctx)
          ids.push(stillId)
          ctx.write(KITTY_CLEAR)
          ctx.write(kittyPark())
          ctx.write(kittyFrameTransfer(stillId, { ...size, rgb: colours.image }, { root: true }))
          ctx.write(kittyBlockOrigin())
          await ctx.queryWithSentinelOutcome(kittyPlace(stillId), kittyReplyFrame({ i: String(stillId) }))
          ctx.write(kittyPark())
          const stillFirst = await shoot("control", "One-frame image, first capture over the playback intervals")
          await kittyWait(KITTY_GAP_MS * KITTY_WAIT_FACTOR)
          const stillSecond = await shoot("control", "One-frame image, second capture over the same interval")
          // Arm 4 — the cursor-only control. Both captures keep the cursor OUTSIDE the compared
          // rectangle and differ only by which outside row it parks on, so a change here would mean
          // the cursor is inside the rectangle and the comparison is contaminated.
          const cursorFirst = await shoot("control", "Cursor-only control, cursor parked on the parking row")
          ctx.write("\x1b[1;1H")
          const cursorSecond = await shoot(
            "control",
            "Cursor-only control, cursor moved to row 1, still outside the rectangle",
          )
          // Arm 5 — one ordinary glyph outside the rectangle must change the captured screen.
          const redrawFirst = await whole("control", "Redraw control, whole window before one ordinary glyph")
          ctx.write("\x1b[1;1HQ")
          const redrawSecond = await whole(
            "control",
            "Redraw control, whole window after one ordinary glyph outside the rectangle",
          )
          ctx.write(kittyDeleteImage(stillId))
          ctx.write(KITTY_CLEAR)
          ctx.write(kittyPark())
          const playbackId = kittyImageNumber(ctx)
          ids.push(playbackId)
          const replies: Array<{ label: string; readback: TerminalQueryOutcome }> = []
          const replyForId = kittyReplyFrame({ i: String(playbackId) })
          // Match either a reply keyed with our playbackId OR a bare-key refusal (`ESC _ G ; <non-OK> ST`),
          // so an unimplemented-action error that omits `i=` is still captured as an exact refusal.
          const animationReplyPattern = new RegExp(`${replyForId.source}|\\x1b_G();(?!OK\\x1b\\\\)([^\\x1b]+)\\x1b\\\\`)
          const command = async (label: string, bytes: string) => {
            const readback = await ctx.queryWithSentinelOutcome(bytes, animationReplyPattern)
            replies.push({ label, readback })
          }
          await command(
            "base image",
            kittyFrameTransfer(playbackId, { ...size, rgb: colours.image }, { root: true, quiet: false }),
          )
          await command("second frame", kittyFrameTransfer(playbackId, { ...size, rgb: colours.second }))
          // The root frame carries no gap at transfer time; its gap is set by the control code.
          await command("root frame gap", kittyRootGap(playbackId))
          ctx.write(kittyBlockOrigin())
          const placement = await ctx.queryWithSentinelOutcome(
            kittyPlace(playbackId),
            kittyReplyFrame({ i: String(playbackId) }),
          )
          ctx.write(kittyPark())
          await command("start playback", kittyStartPlayback(playbackId))
          // 34792: up to KITTY_PLAYBACK_SAMPLES captures with no write between them, each wait measured from the
          // previous capture's completion and chosen from its duration, so capture latency cannot alias the loop.
          // Every completion time and duration travels in the response; a reader never infers them from the gap.
          const playbackRead = await sampleKittyPlayback({
            shoot: (index) =>
              shoot(
                "target",
                index === 0
                  ? `Terminal-driven playback, first frame of a ${String(KITTY_GAP_MS)} ms gap, loop v=${String(KITTY_LOOP_FOREVER)}`
                  : `Terminal-driven playback, sample ${String(index + 1)} of at most ${String(KITTY_PLAYBACK_SAMPLES)}, no write since the first`,
              ),
            wait: kittyWait,
            now: () => sourceNow(ctx),
          })
          const playbackLast = playbackRead.last.frame
          const playbackElapsedMs = playbackRead.elapsedMs
          const retry = playbackRead.retry
          // Hand selection qualifies moving playback. A negative also needs an exact animation refusal.
          await command("stop playback", kittyStopPlayback(playbackId))
          await command("select frame 1", kittySelectFrame(playbackId, 1))
          const clientFirst = await shoot("control", "Client-driven frame selection, frame 1 of a stopped animation")
          await command("select frame 2", kittySelectFrame(playbackId, 2))
          const clientSecond = await shoot(
            "control",
            "Client-driven frame selection, frame 2 of the same stopped animation",
          )
          ctx.write(kittyDeleteImage(playbackId))
          const errors = replies.flatMap(({ label, readback }) => {
            const message = readback.match?.[2] ?? readback.match?.[4]
            return readback.reason === "reply" && message && message !== "OK" ? [{ label, message }] : []
          })
          const animationRefusal = errors
            .filter(
              ({ label }) =>
                label === "second frame" ||
                label === "root frame gap" ||
                label === "start playback" ||
                label === "stop playback" ||
                label === "select frame 1" ||
                label === "select frame 2",
            )
            .map(({ label, message }) => `${label}: ${message}`)
            .join("; ")
          const isMux = Boolean(ctx.mux || ctx.insideMultiplexer)
          const outerPlaysAnimation =
            ctx.outerKittyAnimationControl && (isMux || ctx.backendName !== "kitty")
              ? ctx.outerKittyAnimationControl
              : undefined
          const sourceRefusal = isMux ? undefined : kittyAnimationSourceRefusal(ctx.backendName, ctx.backendVersion)
          const captureDecision = decideKittyAnimation({
            playback: playbackRead.playback,
            retry,
            playbackWhole: playbackRead.playbackWhole,
            playbackTotalElapsedMs: playbackRead.totalElapsedMs,
            clientFrame: [clientFirst.regionDigest, clientSecond.regionDigest],
            clientFrameWhole: [clientFirst.pixelsDigest, clientSecond.pixelsDigest],
            still: [stillFirst.regionDigest, stillSecond.regionDigest],
            blank: blank.regionDigest,
            reference: reference.regionDigest,
            secondReference: secondReference.regionDigest,
            cursorOnly: [cursorFirst.regionDigest, cursorSecond.regionDigest],
            redraw: [redrawFirst.pixelsDigest, redrawSecond.pixelsDigest],
            playbackElapsedMs,
            refusal: animationRefusal,
            isMux,
            ...(outerPlaysAnimation ? { outerPlaysAnimation } : {}),
            ...(sourceRefusal ? { sourceRefusal } : {}),
          })
          const replyNotes = replies
            .map(({ label, readback }) => {
              const message = readback.match?.[2] ?? readback.match?.[4]
              return `${label}: ${message ?? readback.reason} (${readback.reason}), raw ${JSON.stringify(readback.raw)}`
            })
            .join("; ")
          const note = `${captureDecision.note}; observed replies: ${replyNotes}`
          // A refusal decides from the terminal's reply; pixel-only negatives decide from screenshots.
          const pixelOnlyNegative =
            captureDecision.decidedBy === KITTY_FRAME_TWO_ONLY || captureDecision.decidedBy === KITTY_FIRST_FRAME_ONLY
          const assertionType =
            captureDecision.outcome === "unsupported" && !pixelOnlyNegative
              ? ("query_reply" as const)
              : ("screenshot" as const)
          const observed = JSON.stringify({
            id,
            region: KITTY_REGION,
            gapMs: KITTY_GAP_MS,
            loop: KITTY_LOOP_FOREVER,
            playbackElapsedMs,
            playbackTotalElapsedMs: playbackRead.totalElapsedMs,
            playbackSamples: playbackRead.samples.map(({ digest, wholeDigest, completedAtMs, captureMs }) => ({
              digest,
              wholeDigest,
              completedAtMs,
              captureMs,
            })),
            playback: captureDecision.outcome,
            ...(outerPlaysAnimation ? { outerPlaysAnimation } : {}),
            ...(sourceRefusal ? { sourceRefusal } : {}),
            placementAck: placement.raw,
            replies,
            digests: {
              blank: blank.regionDigest,
              reference: reference.regionDigest,
              secondReference: secondReference.regionDigest,
              still: [stillFirst.regionDigest, stillSecond.regionDigest],
              playback: playbackRead.playback,
              retry,
              playbackWhole: playbackRead.playbackWhole,
              clientFrame: [clientFirst.regionDigest, clientSecond.regionDigest],
              clientFrameWhole: [clientFirst.pixelsDigest, clientSecond.pixelsDigest],
            },
            frames: frames.map((frame) => ({ role: frame.role, ref: frame.ref, label: frame.label })),
          })
          return {
            pass: captureDecision.outcome === "supported",
            response: observed,
            observation:
              assertionType === "screenshot"
                ? {
                    outcome: captureDecision.outcome,
                    ...(captureDecision.outcome === "inconclusive" ? { reason: "insufficient-evidence" as const } : {}),
                    assertionType,
                    screenshotRef: playbackLast.ref,
                    frames,
                    note,
                  }
                : {
                    outcome: captureDecision.outcome,
                    ...(captureDecision.outcome === "inconclusive" ? { reason: "insufficient-evidence" as const } : {}),
                    assertionType,
                    screenshotRef: playbackLast.ref,
                    note,
                  },
            // The publication gate keys on this branch (docs/data/held-negatives.ts, @cto edab7573).
            ...(captureDecision.decidedBy === KITTY_FRAME_TWO_ONLY
              ? { criterionBranch: KITTY_FRAME_TWO_ONLY_BRANCH }
              : captureDecision.decidedBy === KITTY_FIRST_FRAME_ONLY
                ? { criterionBranch: KITTY_FIRST_FRAME_ONLY_BRANCH }
                : {}),
            ...(captureDecision.decidedBy === "a missing region digest"
              ? {
                  criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
                  tests: [{ id: "review" as const, status: "probe-todo" as const, reason: note }],
                }
              : {}),
            ...(captureDecision.outcome === "inconclusive"
              ? {}
              : {
                  assertions: [
                    {
                      assertionType,
                      kind: captureDecision.outcome === "supported" ? ("positive" as const) : ("negative" as const),
                      expected:
                        "The static image matches the independent nonblank reference and holds still; the cursor-only pair is equal and redraw differs. Moving playback requires differing hand-selected frames. A negative requires either an exact animation-command refusal, an equal retry and initial playback matching the static image, or frame 2 matching its own reference with neither timed playback nor hand selection bringing frame 1 back",
                      observed,
                      note: `decided by ${captureDecision.decidedBy}`,
                    },
                  ],
                }),
          }
        } finally {
          for (const imageId of ids) ctx.write(kittyDeleteImage(imageId))
          endCaptureLifecycle(ctx)
        }
      },
      "screenshot",
    ),
    termNeedsGeometry: true,
  },

  {
    ...probe(
      "extensions.kitty-graphics.unicode-placeholders",
      (ctx) => {
        // Declared Untestable for every library (operator Nov 4 16:55): no library renders placeholder images.
        const note = "Declared Kitty graphics capability does not establish Unicode placeholder rendering"
        return declaredUntestableResult(note, {
          declared: ctx.capabilities.kittyGraphics === true,
        })
      },
      async (ctx) => {
        const id = "extensions.kitty-graphics.unicode-placeholders"
        const colours = KITTY_ROW_IMAGES[id]
        const prerequisite = await kittyPixelPrerequisite(ctx, id)
        if (prerequisite) return prerequisite
        const capture = ctx.capture
        if (!capture) {
          const note =
            "Kitty unicode placeholders are a composited image over cells; this arm has no pixel capture, so the missing adapter is pixel capture and the placeholder rendering is not observable here"
          return {
            pass: false,
            note,
            tests: [{ id: "criterion", status: "probe-todo", reason: note }],
          }
        }
        if (ctx.captureKind === "text-cells") {
          return kittyUnobservableResult(
            id,
            "this run reads the terminal's cells and no pixels, so a composited image cannot be seen; the cell readback alone never decides this row",
          )
        }
        const refusal = sgrCaptureTooSmall(ctx, id)
        if (refusal) return refusal
        const reported = await captureRegionGeometry(ctx, id, {
          region: { ...KITTY_REGION },
          ...KITTY_PLACEHOLDER_BOUNDS,
        })
        if ("pass" in reported) return reported
        const geometry = reported.geometry
        if (!geometry) {
          return kittyUnobservableResult(
            id,
            "this pixel arm reported no cell-to-pixel geometry, so the placeholder rectangle cannot be aligned to cells",
          )
        }
        const size = kittyBlockPixels(geometry)
        const frames: ObservationFrame[] = []
        const ids: number[] = []
        const shoot = async (
          role: "control" | "target",
          label: string,
          region: {
            readonly top: number
            readonly left: number
            readonly bottom: number
            readonly right: number
          } = KITTY_REGION,
          layoutGuard?: CaptureLayoutGuardRequest,
        ) => {
          const frame = await capture({
            role,
            label,
            cells: { ...region },
            pixelGeometry: geometry,
            ...(layoutGuard === undefined ? {} : { layoutGuard }),
          })
          frames.push(frame)
          return frame
        }
        // A cell adapter, when the run exposes one, can only VETO: two states that read back different
        // text compared two different screens. A pixel run exposes none, and that absence is recorded.
        const readCells = async (label: string) => {
          if (!ctx.cells) return undefined
          const frame = await ctx.cells({ role: "control", label, cells: { ...KITTY_REGION }, pixelGeometry: geometry })
          frames.push(frame)
          return frame.cellDigest
        }
        beginCaptureLifecycle(ctx)
        try {
          ctx.write(KITTY_CLEAR)
          const placeholderId = kittyPlaceholderNumber(ctx)
          ids.push(placeholderId)
          // Text FIRST, then the virtual placement (#33033, @cto fd7747d9). The protocol's own order is
          // placement then text, but in Kitty 0.49.2 on our Linux container that order is a paint race:
          // placement q=0 then text painted 0 of 8, q=2 4 of 6, q=1 2 of 4, and Kitty's own
          // `kitten icat --unicode-placeholder` bytes 0 of 2. Text first painted 14 of 14. The q=0 reply
          // is kept so a refusal still reads as one.
          ctx.write(kittyPlaceholderText(placeholderId))
          const virtualPlacement = await ctx.queryWithSentinelOutcome(
            kittyVirtualPlacement(placeholderId, { ...size, rgb: colours.image }),
            kittyReplyFrame({ i: String(placeholderId) }),
          )
          const withImageFirst = await shoot(
            "target",
            `Placeholder grid with image ${String(placeholderId)} composited over U+10EEEE cells`,
          )
          // A single equal pair is never a negative: the with-image state is re-read after a delay
          // before any unsupported observation (the same delayed-capture shape reset.decaln uses).
          await kittyWait(KITTY_GAP_MS * KITTY_WAIT_FACTOR)
          const withImageSecond = await shoot(
            "target",
            "Placeholder grid with the image, re-captured after a delayed interval and no write since",
          )
          // Control 1: the same guard bytes beside the grid and on the row below it, captured in the
          // with-image state. A terminal that reflows when the image arrives moves this text.
          const guardWithImage = await shoot(
            "control",
            `Layout guard "${KITTY_GUARD_TEXT}" beside the placeholder grid and on the row below it, with the image`,
            KITTY_GUARD_REGION,
            {},
          )
          const cellsWithImage = await readCells("Placeholder rectangle cells with the image composited")
          ctx.write(kittyDeleteImage(placeholderId))
          ctx.write(KITTY_CLEAR)
          ctx.write(kittyPlaceholderText(placeholderId))
          const withoutImage = await shoot(
            "control",
            "The same placeholder characters and foreground colour with the image deleted",
          )
          const guardWithoutImage = await shoot(
            "control",
            "Layout guard beside the placeholder grid and on the row below it, with the image deleted",
            KITTY_GUARD_REGION,
            // #34932 (@cto 2216 item 5): compared to the with-image guard under the bounded layout rule.
            { against: guardWithImage.ref },
          )
          const cellsWithoutImage = await readCells("Placeholder rectangle cells with the image deleted")
          // Qualify the ordinary placement against independently painted pixels. A changed rectangle
          // alone can be leaked protocol text, as in the retained Screen control.
          ctx.write(KITTY_CLEAR)
          ctx.write(kittyPark())
          const ordinaryId = kittyPlaceholderNumber(ctx)
          ids.push(ordinaryId)
          const blank = await shoot("control", "Blank rectangle captured before the ordinary placement")
          ctx.write(kittyFrameTransfer(ordinaryId, { ...size, rgb: colours.image }, { root: true }))
          ctx.write(kittyBlockOrigin())
          const placement = await ctx.queryWithSentinelOutcome(
            kittyPlace(ordinaryId),
            kittyReplyFrame({ i: String(ordinaryId) }),
          )
          ctx.write(kittyPark())
          const ordinary = await shoot("control", "Ordinary a=p placement of the same pixels in the same rectangle")
          ctx.write(kittyDeleteImage(ordinaryId))
          kittyPaintReference(ctx, colours.image)
          const reference = await shoot(
            "control",
            "Independent SGR reference in the row's own image colour, same rectangle",
          )
          // #34529 Piece 33 rule a + note 2: ONLY when exact ordinary === reference fails on a third distinct
          // frame (e.g. app colour-space shift on iTerm2 #00c000/#00c400 and cmux #00c400/#00c000), qualify the
          // ordinary-placement control with a second colour ([0, 0, 192]) by the nearest-solid-colour rule.
          // The row's own question stays exact: placeholder === ordinary cell by cell.
          let ordinarySecond: ObservationFrame | undefined
          let referenceSecond: ObservationFrame | undefined
          let ordinaryNearest: TwoColorImageRecord | undefined
          if (
            reference.regionDigest !== blank.regionDigest &&
            ordinary.regionDigest !== blank.regionDigest &&
            ordinary.regionDigest !== reference.regionDigest
          ) {
            ctx.write(KITTY_CLEAR)
            ctx.write(kittyPark())
            const secondId = kittyPlaceholderNumber(ctx)
            ids.push(secondId)
            ctx.write(kittyFrameTransfer(secondId, { ...size, rgb: colours.second }, { root: true }))
            ctx.write(kittyBlockOrigin())
            await ctx.queryWithSentinelOutcome(kittyPlace(secondId), kittyReplyFrame({ i: String(secondId) }))
            ctx.write(kittyPark())
            ordinarySecond = await shoot("control", "Second ordinary a=p placement in contrast colour, same rectangle")
            ctx.write(kittyDeleteImage(secondId))
            kittyPaintReference(ctx, colours.second)
            referenceSecond = await shoot(
              "control",
              "Independent SGR reference in the second image colour, same rectangle",
            )
            ordinaryNearest = evaluateTwoColorImages({
              first: {
                label: "first",
                afterAxes: ordinary.kind !== "text-cells" ? ordinary.rendering : undefined,
                refAxes: reference.kind !== "text-cells" ? reference.rendering : undefined,
              },
              second: {
                label: "second",
                afterAxes: ordinarySecond.kind !== "text-cells" ? ordinarySecond.rendering : undefined,
                refAxes: referenceSecond.kind !== "text-cells" ? referenceSecond.rendering : undefined,
              },
              seedAxes: blank.kind !== "text-cells" ? blank.rendering : undefined,
            })
          }
          const virtualMessage = virtualPlacement.match?.[2]
          const refused = virtualPlacement.reason === "reply" && virtualMessage !== undefined && virtualMessage !== "OK"
          const unfocused = refused
            ? "no key was needed after the refusal"
            : ctx.mux || ctx.insideMultiplexer
              ? "a multiplexer stands between the test and the window"
              : ((await keyMissesWindow(ctx)) ?? null)
          const captureDecision = decideKittyPlaceholders({
            withImage: [withImageFirst.regionDigest, withImageSecond.regionDigest],
            withoutImage: withoutImage.regionDigest,
            guard: [guardWithImage.regionDigest, guardWithoutImage.regionDigest],
            ...(guardWithoutImage.layoutGuardComparison === undefined
              ? {}
              : { guardComparison: guardWithoutImage.layoutGuardComparison }),
            blank: blank.regionDigest,
            ordinary: ordinary.regionDigest,
            reference: reference.regionDigest,
            ...(ordinaryNearest ? { ordinaryNearest } : {}),
            cellReadback:
              cellsWithImage === undefined || cellsWithoutImage === undefined
                ? null
                : [cellsWithImage, cellsWithoutImage],
            refusal: refused ? virtualMessage : undefined,
            unfocused,
          })
          const note = `${captureDecision.note}; observed replies: virtual placement: ${virtualPlacement.reason}, raw ${JSON.stringify(virtualPlacement.raw)}`
          const assertionType =
            captureDecision.outcome === "unsupported" && refused ? ("query_reply" as const) : ("screenshot" as const)
          const ordinaryControl = ordinaryNearest ?? {
            decidedBy: "exact",
            found: { first: ordinary.kind !== "text-cells" ? solidFrameColor(ordinary.rendering) : undefined },
            references: {
              first: reference.kind !== "text-cells" ? solidFrameColor(reference.rendering) : undefined,
              seed: blank.kind !== "text-cells" ? solidFrameColor(blank.rendering) : undefined,
            },
          }
          const observed = JSON.stringify({
            id,
            unfocused,
            region: KITTY_REGION,
            guardRegion: KITTY_GUARD_REGION,
            placeholderId,
            ordinaryId,
            placementAck: placement.raw,
            virtualPlacement,
            guard: {
              withImage: guardWithImage.regionDigest,
              withoutImage: guardWithoutImage.regionDigest,
              comparison: guardWithoutImage.layoutGuardComparison ?? null,
            },
            ordinaryControl,
            digests: {
              withImage: [withImageFirst.regionDigest, withImageSecond.regionDigest],
              withoutImage: withoutImage.regionDigest,
              blank: blank.regionDigest,
              ordinary: ordinary.regionDigest,
              reference: reference.regionDigest,
              ...(ordinarySecond ? { ordinarySecond: ordinarySecond.regionDigest } : {}),
              ...(referenceSecond ? { referenceSecond: referenceSecond.regionDigest } : {}),
            },
            cellReadback:
              cellsWithImage === undefined ? "unavailable: this pixel arm exposes no cell adapter" : "compared",
            frames: frames.map((frame) => ({ role: frame.role, ref: frame.ref, label: frame.label })),
          })
          return {
            pass: captureDecision.outcome === "supported",
            response: observed,
            observation:
              assertionType === "screenshot"
                ? {
                    outcome: captureDecision.outcome,
                    ...(captureDecision.outcome === "inconclusive" ? { reason: "insufficient-evidence" as const } : {}),
                    assertionType,
                    screenshotRef: withImageSecond.ref,
                    frames,
                    note,
                  }
                : {
                    outcome: captureDecision.outcome,
                    ...(captureDecision.outcome === "inconclusive" ? { reason: "insufficient-evidence" as const } : {}),
                    assertionType,
                    screenshotRef: withImageSecond.ref,
                    note,
                  },
            ...(captureDecision.decidedBy === "a missing region digest"
              ? {
                  criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
                  tests: [{ id: "review" as const, status: "probe-todo" as const, reason: note }],
                }
              : {}),
            ...(captureDecision.outcome === "inconclusive"
              ? {}
              : {
                  assertions: [
                    {
                      assertionType,
                      kind: captureDecision.outcome === "supported" ? ("positive" as const) : ("negative" as const),
                      expected:
                        "The placeholder rectangle differs from the same characters with the image deleted, is pixel-identical to an ordinary placement of the same opaque image over the same cells, and the identical layout guard beside it did not move; the ordinary placement matches an independent SGR-painted reference that differs from blank. A negative requires equal with/without-image pixels, and an exact virtual-placement refusal or a key that reached the window after the pictures",
                      observed,
                      note: `decided by ${captureDecision.decidedBy}`,
                    },
                  ],
                }),
          }
        } finally {
          for (const imageId of ids) ctx.write(kittyDeleteImage(imageId))
          endCaptureLifecycle(ctx)
        }
      },
      "screenshot",
    ),
    termNeedsGeometry: true,
  },

  // Sixel — rendering remains unmeasured without pixel readback.
  {
    ...probe(
      "extensions.sixel",
      (ctx) => {
        const note = "Declared Sixel capability does not establish rendered pixels"
        if (ctx.getSixelImages) {
          ctx.feed("\x1b[1;1H")
          const before = ctx.getSixelImages()
          const firstData = "#1;2;100;0;0~"
          ctx.feed(`\x1bPq${firstData}\x1b\\`)
          const first = ctx.getSixelImages()
          ctx.feed("\x1b[2;3H")
          const secondBefore = ctx.getSixelImages()
          const secondData = "#2;2;0;100;0!2~"
          ctx.feed(`\x1bPq${secondData}\x1b\\`)
          const second = ctx.getSixelImages()
          const firstImage = first[before.length]
          const secondImage = second[secondBefore.length]
          const retained =
            first.length === before.length + 1 &&
            firstImage?.data === firstData &&
            firstImage.row === 0 &&
            firstImage.col === 0 &&
            second.length === secondBefore.length + 1 &&
            secondImage?.data === secondData &&
            secondImage.row === 1 &&
            secondImage.col === 2
          if (!retained) {
            const staleNote =
              "Sixel payload/position readback did not show new stored records; no raster; cell geometry unmeasured"
            return reviewResult(HEADLESS_OBSERVABLE_REVIEW, staleNote, staleNote, {
              declared: ctx.capabilities.sixel === true,
              storage: { retained, before, first, secondBefore, second },
            })
          }
          // Declared Untestable with retained payload in evidence (CTO phase2-ruling.md:41, #32485): the cell's check
          // is rendered pixels and vterm renders none.
          return declaredUntestableResult(note, {
            declared: ctx.capabilities.sixel === true,
            storage: { retained, before, first, secondBefore, second },
          })
        }
        // Declared Untestable for every library without Sixel storage (operator Nov 4 16:55): no library rasterises
        // Sixel.
        return declaredUntestableResult(note, {
          declared: ctx.capabilities.sixel === true,
        })
      },
      async (ctx) => {
        // Sixel paints outside the cell grid. On an arm that reads cells there is nothing to
        // compare, and the missing adapter is pixel capture — named before a byte, as an
        // instrument limit in the 3a8bddd5 shape, never a support conclusion.
        if (!ctx.capture || ctx.captureKind === "text-cells") {
          const note =
            "Sixel paints pixels outside the cell grid; this arm has no pixel capture, so the missing adapter is pixel capture and the rendering is not observable here"
          return {
            pass: false,
            note,
            tests: [{ id: "criterion", status: "probe-todo", reason: note }],
          }
        }
        const refusal = sgrCaptureTooSmall(ctx, "extensions.sixel")
        if (refusal) return refusal
        // Geometry first: the tile's size is a function of THIS run's report, so the frame cannot be
        // built before it is known. A missing or unusable report is refused by name, not guessed.
        const reported = await captureRegionGeometry(ctx, "extensions.sixel", {
          region: { ...SIXEL_REGION },
          ...SIXEL_BOUNDS,
        })
        if ("pass" in reported) return reported
        const geometry = reported.geometry
        if (!geometry) {
          const note =
            "extensions.sixel: this pixel arm reported no cell-to-pixel geometry, so the tile cannot be sized"
          return {
            pass: false,
            note,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note,
            },
          }
        }
        const read = collectorRegionRead(ctx)
        if (!read) throw new Error("extensions.sixel: a pixel arm reached the region oracle without an owned capture")
        try {
          const decided = await decideImageWithTwoColorNearest(
            ctx,
            "extensions.sixel",
            (background) => ({
              ...sixelReadback(geometry, background, undefined, "red"),
              pixelGeometry: geometry,
              geometrySource: reported.source,
            }),
            (background) => ({
              ...sixelReadback(geometry, background, undefined, "blue"),
              pixelGeometry: geometry,
              geometrySource: reported.source,
            }),
            read,
          )
          const digest = (plane: string) => readbackPlaneDigest(decided, "extensions.sixel", plane)
          const seed = digest("pre-edit seed")
          if (decided) {
            const after = digest("post-sequence target")
            if (
              decided.observation?.outcome === "unsupported" &&
              after !== undefined &&
              after === digest("ignored-attribute frame")
            ) {
              const note =
                "the post-sequence frame equals the sixel's own bytes written as plain text, so this terminal drew no image and passed none on"
              decided.note = note
              decided.observation.note = note
            } else if (
              decided.observation?.outcome === "unsupported" &&
              !decided.tests?.some((test) => test.status === "probe-invalid") &&
              seed &&
              after === seed
            ) {
              const reply = await ctx.queryOutcome("\x1b[c", sixelDa1Reply)
              const claim = sixelDa1Result(reply.raw, reply.reason === "reply" ? (reply.match?.[0] ?? null) : null)
              if (claim.pass) {
                const note = "DA1 in this run advertises sixel (attribute 4) and the rectangle did not change"
                decided.note = note
                decided.observation.note = note
                decided.criterionBranch = "sixel-advertised-unchanged"
              } else if (ctx.mux || ctx.insideMultiplexer) {
                decided.criterionBranch = "sixel-no-change"
              }
            }
            return decided
          }
          const note =
            "extensions.sixel: the region oracle answered nothing for this arm, so the rendering was not compared"
          return {
            pass: false,
            note,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note,
            },
          }
        } finally {
          // SGR 0 alone does not remove a drawn sixel graphic; clear the owned disposable surface.
          ctx.write("\x1b[0m\x1b[2J\x1b[H")
        }
      },
    ),
    termNeedsGeometry: true,
  },

  // OSC 8 — hyperlinks
  {
    ...probe(
      "extensions.osc8",
      (ctx) => {
        const uri = "https://example.com/osc8-proof"
        ctx.feed(`\x1b[1;1H\x1b[2KA\x1b]8;;${uri}\x07LINK\x1b]8;;\x07Z`)
        const cells = Array.from({ length: 6 }, (_, col) => {
          const { hyperlink: _unreported, ...cell } = ctx.getCell(0, col)
          const hyperlink = readHyperlinkMetadata(
            ctx.capabilities.extensions.has("hyperlinks"),
            ctx.getHyperlinkAt,
            0,
            col,
            "OSC 8 context",
          )
          return { ...cell, ...(hyperlink !== undefined && { hyperlink }) }
        })
        const expectedChars = "ALINKZ"
        const links = cells.map((cell) =>
          cell.hyperlink !== undefined ? { reported: true, uri: cell.hyperlink } : { reported: false },
        )
        const response = JSON.stringify({ chars: cells.map((cell) => cell.char), links })
        const expected = JSON.stringify({
          chars: [...expectedChars],
          links: [null, uri, uri, uri, uri, null].map((link) => ({ reported: true, uri: link })),
        })
        const reported = links.every((link) => link.reported)
        const charsMatch = cells.every((cell, index) => cell.char === expectedChars[index])
        if (charsMatch && !reported) {
          const identity = ctx.runtimeIdentity
          const adapter = identity
            ? `Engine ${identity.engineVersion}, adapter ${identity.adapterVersion}`
            : "Adapter (runtime identity unavailable)"
          const note = `Open: our adapter for this library version does not read a link's address back (OSC 8; ${adapter})`
          // @cto 8c79b122: one open only; the verdict needs a report delta of exactly one entry.
          return unhandledOscReportResult(
            ctx,
            `\x1b]8;;${uri}\x07`,
            reviewResult(HEADLESS_OBSERVABLE_REVIEW, `${note}, so this run cannot decide it`, note, {
              chars: cells.map((cell) => cell.char),
              links,
            }),
          )
        }
        if (!charsMatch) {
          return {
            pass: false,
            response,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "buffer_state",
              note: !reported ? "Backend did not report OSC 8 link metadata" : "Linked text was not observable",
            },
          }
        }
        if (links.every((link) => link.uri === null)) {
          return notTestedResult(NO_SAME_PATH_CONTROL, { chars: cells.map((cell) => cell.char), links })
        }
        const observed = response
        const pass = observed === expected
        return {
          pass,
          response,
          observation: {
            outcome: pass ? "supported" : "unsupported",
            assertionType: "buffer_state",
            ...(!pass && { note: "OSC 8 cell URI differs from the exact requested link or leaked past close" }),
          },
          assertions: [
            { assertionType: "buffer_state" as const, kind: pass ? "positive" : "negative", expected, observed },
          ],
        }
      },
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 1 || ctx.cols < 7) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `OSC 8 fixture needs at least 1x7, measured ${ctx.rows}x${ctx.cols}`,
              },
            ],
          }
        }
        const uri = "https://example.com/osc8-proof"
        ctx.write("\x1b[1;1H\x1b[2K")
        ctx.write(`A\x1b]8;;${uri}\x07LINK\x1b]8;;\x07Z`)
        // An app store that returns the cell's link decides the row on the library arm's table; all-null stays No result.
        if (ctx.getHyperlinkAt !== undefined) {
          const links: { reported: true; uri: string | null }[] = []
          for (let col = 0; col < 6; col++) links.push({ reported: true, uri: await ctx.getHyperlinkAt(0, col) })
          if (links.every((link) => link.uri === null)) return notTestedResult(NO_SAME_PATH_CONTROL, { links })
          const expected = JSON.stringify({
            links: [null, uri, uri, uri, uri, null].map((link) => ({ reported: true, uri: link })),
          })
          const observed = JSON.stringify({ links })
          const pass = observed === expected
          return {
            pass,
            response: observed,
            observation: {
              outcome: pass ? "supported" : "unsupported",
              assertionType: "buffer_state",
              ...(!pass && { note: "OSC 8 cell URI differs from the exact requested link or leaked past close" }),
            },
            assertions: [
              { assertionType: "buffer_state" as const, kind: pass ? "positive" : "negative", expected, observed },
            ],
          }
        }
        if (ctx.windowsOsc8Link) return windowsOsc8LinkResult(ctx)
        const pos = await ctx.queryCursorPosition()
        if (!pos) {
          return {
            pass: false,
            note: "No cursor response",
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: ctx.captureGeometryRefusal
                  ? `Pixel capture unavailable: ${ctx.captureGeometryRefusal}`
                  : "No cursor response",
              },
            ],
          }
        }
        return {
          pass: false,
          response: `${pos.row};${pos.col}`,
          tests: [
            {
              id: "criterion",
              status: "probe-todo",
              reason: `Cursor movement cannot verify OSC 8 link metadata or click behavior${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
            },
          ],
        }
      },
      null,
    ),
    termNeedsGeometry: true,
    // 60 s Safari warm-up, 10 s self-test, and five 3x click waits with re-fronts.
    wallMs: 270_000,

    libAssertionType: "buffer_state",
  },

  {
    ...probe("extensions.reflow", mainScreenReflow, async (ctx): Promise<ProbeCallbackResult> => {
      const mux = ctx.mux === "tmux" || ctx.mux === "screen" ? ctx.mux : undefined
      const resizeWindow = ctx.input?.resizeWindow
      const capture = ctx.capture
      const renewGeometry = ctx.renewCaptureGeometry
      if (mux && (!resizeWindow || !capture || ctx.captureKind === "text-cells" || !renewGeometry)) {
        const missing = [
          !resizeWindow && "owned window resize",
          (!capture || ctx.captureKind === "text-cells") && "pixel capture",
          !renewGeometry && "resized pane raster calibration",
        ].filter(Boolean)
        return declaredUntestableResult(
          `${mux} pane re-wrap unread because the collector has no ${missing.join(", ")}`,
          { mux, missing },
        )
      }
      if (!resizeWindow || !capture || ctx.captureKind === "text-cells") {
        const note = "No controlled resize and cell-content readback to measure reflow"
        return {
          pass: false,
          note,
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        }
      }
      const sizeGuard = tooSmall(ctx, 6, 20, "Reflow fixture")
      if (sizeGuard) return sizeGuard
      const baseGeometry = ctx.captureGeometry?.geometry
      if (!baseGeometry || baseGeometry.cellWidth <= 0 || baseGeometry.cellHeight <= 0) {
        const note = "No cell pixel geometry to crop reflow observation region"
        return {
          pass: false,
          note,
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        }
      }
      const readVerifiedSize = async (
        timeoutMs = 1000,
        allowCursorMove = true,
      ): Promise<{ rows: number; cols: number; via: "csi18t" | "cpr" } | null> => {
        const csi18t = await ctx.queryWithSentinelOutcome("\x1b[18t", /\x1b\[8;(\d+);(\d+)t/, timeoutMs)
        const rows18 = Number(csi18t.match?.[1])
        const cols18 = Number(csi18t.match?.[2])
        if (!mux && Number.isInteger(rows18) && rows18 > 0 && Number.isInteger(cols18) && cols18 > 0) {
          return { rows: rows18, cols: cols18, via: "csi18t" }
        }
        if (!allowCursorMove) return null
        ctx.write("\x1b[?7h\x1b[999;999H")
        const cpr = await ctx.queryCursorPosition()
        ctx.write("\x1b[H")
        if (cpr && Number.isInteger(cpr.row) && cpr.row > 0 && Number.isInteger(cpr.col) && cpr.col > 0) {
          return { rows: cpr.row, cols: cpr.col, via: "cpr" }
        }
        return null
      }
      const pollSize = async (accept: (reading: { rows: number; cols: number }) => boolean, allowCursorMove = true) => {
        const deadline = sourceNow(ctx) + 2000
        let count = 0
        let reading: Awaited<ReturnType<typeof readVerifiedSize>> = null
        while (sourceNow(ctx) < deadline) {
          const nextPoll = sourceNow(ctx) + 100
          reading = await readVerifiedSize(Math.max(1, Math.min(200, deadline - sourceNow(ctx))), allowCursorMove)
          count++
          if (reading && accept(reading)) return { reading, count, matched: true }
          const remaining = deadline - sourceNow(ctx)
          const pause = Math.min(nextPoll - sourceNow(ctx), remaining)
          if (pause > 0) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, pause)
            })
          }
        }
        return { reading, count, matched: false }
      }
      const initial = await readVerifiedSize()
      if (!initial || initial.rows < 6 || initial.cols < 20) {
        const reason = "Reflow probe needs verified initial terminal size of at least 6x20; history not measured"
        return {
          pass: false,
          note: reason,
          response: JSON.stringify({ initial }),
          tests: [{ id: "criterion", status: "probe-todo", reason }],
        }
      }
      const targetNarrowCols = Math.max(10, Math.min(initial.cols - 6, Math.floor((initial.cols * 2) / 3)))
      const colsDelta = initial.cols - targetNarrowCols
      const provisionalNarrowWidthPx = Math.max(
        baseGeometry.cellWidth * 10,
        Math.round(baseGeometry.textWidth - colsDelta * baseGeometry.cellWidth),
      )
      let narrowWidthPx = provisionalNarrowWidthPx
      let original: { width: number; height: number } | undefined
      let restored = false
      const frames: ObservationFrame[] = []
      const observed: Record<string, unknown> = {
        ...(mux ? { mux } : {}),
        initial,
        targetNarrowCols,
        provisionalNarrowWidthPx,
        narrowWidthPx,
        history: "not-measured",
      }
      const resetHistory = mux ? ctx.resetScrollback : undefined
      const todoResult = (reason: string): ProbeCallbackResult => {
        const fullReason = `${reason}; history not measured`
        return {
          pass: false,
          note: fullReason,
          response: JSON.stringify(observed),
          tests: [{ id: "criterion", status: "probe-todo", reason: fullReason }],
        }
      }
      const verifyRaster = async (label: string, cols: number) => {
        if (!renewGeometry) return undefined
        const paneSize = await pollSize((reading) => reading.rows === initial.rows && reading.cols === cols)
        observed[`${label}PaneSize`] = paneSize
        if (!paneSize.matched) return undefined
        const renewed = await renewGeometry("extensions.reflow")
        const geometry = renewed?.geometry
        observed[label] = geometry ?? null
        return geometry &&
          geometry.textWidth === cols * geometry.cellWidth &&
          geometry.textHeight === initial.rows * geometry.cellHeight
          ? geometry
          : undefined
      }
      const restoreWindow = async () => {
        if (!original || restored) return true
        ctx.write("\x1b[?7h\x1b[?25h\x1b[0m\x1b[2J\x1b[3J\x1b[H")
        await resizeWindow(original.width, original.height)
        const afterRestore = await pollSize((reading) => reading.rows === initial.rows && reading.cols === initial.cols)
        observed.afterRestore = afterRestore
        restored = afterRestore.matched && (!mux || (await verifyRaster("restoredRaster", initial.cols)) !== undefined)
        return afterRestore.matched
      }
      const measure = async (): Promise<ProbeCallbackResult> => {
        ctx.write("\x1b[?7h\x1b[?25l\x1b[0m\x1b[2J\x1b[3J\x1b[H")
        original = await resizeWindow(provisionalNarrowWidthPx, baseGeometry.textHeight)
        const horizontalExtraPx = Math.max(0, original.width - baseGeometry.textWidth)
        narrowWidthPx = Math.max(
          baseGeometry.cellWidth * 10 + horizontalExtraPx,
          Math.round(original.width - colsDelta * baseGeometry.cellWidth),
        )
        observed.originalWindow = original
        observed.narrowWidthPx = narrowWidthPx
        if (narrowWidthPx !== provisionalNarrowWidthPx || original.height !== baseGeometry.textHeight) {
          await resizeWindow(narrowWidthPx, original.height)
        }
        const preShrunk = await pollSize(
          (reading) =>
            reading.rows === initial.rows &&
            (mux ? reading.cols === targetNarrowCols : reading.cols >= 10 && reading.cols <= initial.cols - 4),
        )
        observed.preShrunk = preShrunk
        if (!preShrunk.matched || !preShrunk.reading) {
          return todoResult("Pre-shrink resize did not settle to a verified narrower width with unchanged rows")
        }
        const narrowCols = preShrunk.reading.cols
        const wideCols = initial.cols
        const growCols = mux ? wideCols : narrowCols + 4
        const regionRows = 5
        const growCells = { top: 1, left: 1, bottom: regionRows, right: growCols }
        const shrinkCells = { top: 1, left: 1, bottom: regionRows, right: narrowCols }
        // Both bands this probe compares are declared on EVERY shot, so calibration's own mark can
        // never land on a cell one width reads and the other does not (@cto a5f7b29c, 34242): the
        // compared band spans both, and naming only the arm's own cells left the wide width's tail
        // eligible for a mark the narrow arm would then read as text.
        const comparedBands = [growCells, shrinkCells]
        let geometry = baseGeometry
        const grab = async (
          role: "control" | "target",
          label: string,
          cells: typeof growCells,
        ): Promise<ObservationFrame> => {
          const captured = await capture({
            role,
            label,
            cells,
            pixelGeometry: geometry,
            keepClear: comparedBands,
          })
          const digest = frameDigests(captured).cells
          if (!digest?.trim()) {
            throw new Error(`Reflow capture ${label} is missing cell-region digest`)
          }
          frames.push(captured)
          return captured
        }
        const growRow1 = "G1-alpha".padEnd(narrowCols, "x")
        const growRow2 = "G2-Z"
        const growSoft = growRow1 + growRow2
        if (resetHistory) observed.growSeedHistory = await resetHistory()
        // iTerm2 keeps its history through CSI 3 J until the person allows it, and fills the row a rejoined line frees
        // with the last line of it. A blank line up there makes that row blank, not the text of an earlier row.
        else ctx.write(`\x1b[0m\x1b[2J\x1b[H${"\r\n".repeat(initial.rows)}`)
        ctx.write(`\x1b[?7h\x1b[0m\x1b[2J\x1b[3J\x1b[H${growSoft}\r\nHARD-a\r\nHARD-b\r\n`)
        const growSeedCpr = await ctx.queryCursorPosition()
        observed.growSeedCpr = growSeedCpr
        if (growSeedCpr?.row !== 5 || growSeedCpr?.col !== 1) {
          return todoResult("Main-grow seed did not wrap onto the expected rows before resize")
        }
        if (mux) frames.push(await capture({ role: "control", label: "main-grow seed" }))
        await resizeWindow(original.width, original.height)
        if (!mux) {
          const grown = await pollSize((reading) => reading.rows === initial.rows && reading.cols === wideCols)
          observed.grown = grown
          if (!grown.matched) {
            return todoResult("Main-grow resize did not settle to the verified original width with unchanged rows")
          }
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 1000)
        })
        const growSettle1 = await grab("control", "main-grow settle 1", growCells)
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 100)
        })
        const growSettle2 = await grab("control", "main-grow settle 2", growCells)
        if (frameDigests(growSettle1).cells !== frameDigests(growSettle2).cells) {
          return todoResult("Main-grow post-resize captures did not stabilize")
        }
        const growAfter = await grab("target", "main-grow after", growCells)
        if (mux) {
          if (frameDigests(growAfter).cells !== frameDigests(growSettle2).cells) {
            return todoResult("Main-grow target differed from the settled frames")
          }
          const grownRaster = await verifyRaster("grownRaster", wideCols)
          if (!grownRaster) return todoResult("Main-grow raster did not verify the original pane width and rows")
          geometry = grownRaster
          ctx.write("\x1b[?25l")
        }
        if (resetHistory) observed.growReferenceHistory = await resetHistory()
        ctx.write(`\x1b[?7h\x1b[0m\x1b[2J\x1b[3J\x1b[H${growSoft}\r\nHARD-a\r\nHARD-b\r\n`)
        if (!(await ctx.queryCursorPosition())) {
          return todoResult("No cursor-position reply after painting main-grow ref reflowed")
        }
        const growReflowed = await grab("control", "main-grow ref reflowed", growCells)
        // A mux or an app that keeps the last hard row anchored shows one blank row above the rejoined line.
        ctx.write(`\x1b[?7h\x1b[0m\x1b[2J\x1b[3J\x1b[H\r\n${growSoft}\r\nHARD-a\r\nHARD-b\r\n`)
        if (!(await ctx.queryCursorPosition())) {
          return todoResult("No cursor-position reply after painting main-grow ref reflowed one row lower")
        }
        const growReflowedAnchored = await grab("control", "main-grow ref reflowed one row lower", growCells)
        ctx.write(`\x1b[?7h\x1b[0m\x1b[2J\x1b[3J\x1b[H${growRow1}\r\n${growRow2}\r\nHARD-a\r\nHARD-b\r\n`)
        if (!(await ctx.queryCursorPosition())) {
          return todoResult("No cursor-position reply after painting main-grow ref preserved")
        }
        const growPreserved = await grab("control", "main-grow ref preserved", growCells)
        ctx.write(`\x1b[?7h\x1b[0m\x1b[2J\x1b[3J\x1b[H${growRow1}\r\nHARD-a\r\nHARD-b\r\n`)
        if (!(await ctx.queryCursorPosition())) {
          return todoResult("No cursor-position reply after painting main-grow ref clipped")
        }
        const growClipped = await grab("control", "main-grow ref clipped", growCells)
        const growRefs = {
          reflowed: growReflowed,
          "reflowed one row lower": growReflowedAnchored,
          preserved: growPreserved,
          clipped: growClipped,
        }

        // When only one direction rewraps, one line is taken through both, twice.
        // Use identical text in both sets of reference pictures so it can reuse them.
        const sameLine = !mux && !ctx.insideMultiplexer
        const shrinkRow1 = sameLine ? growRow1 : "S1-alpha".padEnd(narrowCols, "y")
        const shrinkRow2 = sameLine ? growRow2 : "S2-Z"
        const shrinkSoft = shrinkRow1 + shrinkRow2
        if (mux) {
          await resizeWindow(narrowWidthPx, original.height)
          const narrowRaster = await verifyRaster("narrowRaster", narrowCols)
          if (!narrowRaster) return todoResult("Main-shrink raster did not verify the narrow pane width and rows")
          geometry = narrowRaster
          await resizeWindow(original.width, original.height)
          const seedSize = await pollSize((reading) => reading.rows === initial.rows && reading.cols === wideCols)
          observed.shrinkSeedSize = seedSize
          if (!seedSize.matched) return todoResult("Main-shrink seed width did not settle to the original pane size")
          ctx.write("\x1b[?25l")
        }
        if (resetHistory) observed.shrinkSeedHistory = await resetHistory()
        ctx.write(`\x1b[?7h\x1b[0m\x1b[2J\x1b[3J\x1b[H${shrinkSoft}\r\nHARD-a\r\nHARD-b\r\n`)
        const shrinkSeedCpr = await ctx.queryCursorPosition()
        observed.shrinkSeedCpr = shrinkSeedCpr
        if (shrinkSeedCpr?.row !== 4 || shrinkSeedCpr?.col !== 1) {
          return todoResult("Main-shrink seed did not stay on a single row before resize")
        }
        if (mux) frames.push(await capture({ role: "control", label: "main-shrink seed" }))
        await resizeWindow(narrowWidthPx, original.height)
        if (!mux) {
          const shrunk = await pollSize((reading) => reading.rows === initial.rows && reading.cols === narrowCols)
          observed.shrunk = shrunk
          if (!shrunk.matched) {
            return todoResult("Main-shrink resize did not settle to the verified narrow width with unchanged rows")
          }
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 1000)
        })
        const shrinkSettle1 = await grab("control", "main-shrink settle 1", shrinkCells)
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 100)
        })
        const shrinkSettle2 = await grab("control", "main-shrink settle 2", shrinkCells)
        if (frameDigests(shrinkSettle1).cells !== frameDigests(shrinkSettle2).cells) {
          return todoResult("Main-shrink post-resize captures did not stabilize")
        }
        const shrinkAfter = await grab("target", "main-shrink after", shrinkCells)
        if (mux) {
          if (frameDigests(shrinkAfter).cells !== frameDigests(shrinkSettle2).cells) {
            return todoResult("Main-shrink target differed from the settled frames")
          }
          const shrunkRaster = await verifyRaster("shrunkRaster", narrowCols)
          if (!shrunkRaster) return todoResult("Main-shrink raster did not verify the narrow pane width and rows")
          geometry = shrunkRaster
          ctx.write("\x1b[?25l")
        }
        if (resetHistory) observed.shrinkReferenceHistory = await resetHistory()
        ctx.write(
          mux
            ? `\x1b[?7h\x1b[0m\x1b[2J\x1b[3J\x1b[H${shrinkSoft}\r\nHARD-a\r\nHARD-b\r\n`
            : `\x1b[?7l\x1b[0m\x1b[2J\x1b[3J\x1b[H${shrinkRow1}\r\n${shrinkRow2}\r\nHARD-a\r\nHARD-b\r\n\x1b[?7h`,
        )
        if (!(await ctx.queryCursorPosition())) {
          return todoResult("No cursor-position reply after painting main-shrink ref reflowed")
        }
        const shrinkReflowed = await grab("control", "main-shrink ref reflowed", shrinkCells)
        // Known miss-only limit: reflowed-history is painted with empty scrollback, while a
        // shrink target that pushed shrinkRow1 has 1 scrollback line; a terminal that draws a
        // history-only scrollbar/overlay inside shrinkCells (e.g. Ghostty at ~527px) stays TODO.
        ctx.write(`\x1b[?7l\x1b[0m\x1b[2J\x1b[3J\x1b[H${shrinkRow2}\r\nHARD-a\r\nHARD-b\r\n\x1b[?7h`)
        if (!(await ctx.queryCursorPosition())) {
          return todoResult("No cursor-position reply after painting main-shrink ref reflowed-history")
        }
        const shrinkReflowedHistory = await grab("control", "main-shrink ref reflowed-history", shrinkCells)
        ctx.write(`\x1b[?7l\x1b[0m\x1b[2J\x1b[3J\x1b[H${shrinkRow1}\r\nHARD-a\r\nHARD-b\r\n\x1b[?7h`)
        if (!(await ctx.queryCursorPosition())) {
          return todoResult("No cursor-position reply after painting main-shrink ref clipped")
        }
        const shrinkClipped = await grab("control", "main-shrink ref clipped", shrinkCells)
        const shrinkRefs = {
          reflowed: shrinkReflowed,
          "reflowed-history": shrinkReflowedHistory,
          clipped: shrinkClipped,
        }

        const growTargetDigest = frameDigests(growAfter).cells ?? ""
        const shrinkTargetDigest = frameDigests(shrinkAfter).cells ?? ""
        const growMatches = (Object.keys(growRefs) as (keyof typeof growRefs)[]).filter((key) => {
          const frame = growRefs[key]
          return frame !== undefined && frameDigests(frame).cells === growTargetDigest
        })
        const shrinkMatches = (Object.keys(shrinkRefs) as (keyof typeof shrinkRefs)[]).filter(
          (key) => frameDigests(shrinkRefs[key]).cells === shrinkTargetDigest,
        )
        const growOutcome = growMatches[0]
        const shrinkOutcome = shrinkMatches[0]
        if (mux) {
          const uniqueReflowed = (refs: typeof growRefs | typeof shrinkRefs) =>
            Object.values(refs).filter((frame) => frameDigests(frame).cells === frameDigests(refs.reflowed).cells)
              .length === 1
          if (!uniqueReflowed(growRefs) || !uniqueReflowed(shrinkRefs)) {
            return todoResult(`${mux} pane capture did not distinguish the inner re-emit from another layout`)
          }
        }
        const matchedGrowRef = growOutcome && growRefs[growOutcome]
        if (
          growMatches.length !== 1 ||
          shrinkMatches.length !== 1 ||
          !growOutcome ||
          !matchedGrowRef ||
          !shrinkOutcome
        ) {
          observed.mainGrow = { matches: growMatches, targetCellsDigest: growTargetDigest }
          observed.mainShrink = { matches: shrinkMatches, targetCellsDigest: shrinkTargetDigest }
          return todoResult("Main-screen reflow captures did not uniquely match a candidate reference layout")
        }
        const matchedShrinkRef = shrinkRefs[shrinkOutcome]
        observed.mainGrow = {
          ...(mux ? { innerWrites: [], innerRepaintFrameRef: growReflowed.ref } : {}),
          outcome: growOutcome,
          matches: growMatches,
          targetFrameRef: growAfter.ref,
          targetCellsDigest: growTargetDigest,
          matchedReferenceFrameRef: matchedGrowRef.ref,
          matchedReferenceDigest: frameDigests(matchedGrowRef).cells,
        }
        observed.mainShrink = {
          ...(mux ? { innerWrites: [], innerRepaintFrameRef: shrinkReflowed.ref } : {}),
          outcome: shrinkOutcome,
          matches: shrinkMatches,
          targetFrameRef: shrinkAfter.ref,
          targetCellsDigest: shrinkTargetDigest,
          matchedReferenceFrameRef: matchedShrinkRef.ref,
          matchedReferenceDigest: frameDigests(matchedShrinkRef).cells,
        }
        // The first pair alone cannot decide a split. A line first drawn on the
        // narrow grid may behave differently from one the window itself wrapped.
        const rewrapped = (outcome: string) => outcome.startsWith("reflowed")
        const wraps = rewrapped(shrinkOutcome)
        let verdict = reflowScreenVerdict(rewrapped(growOutcome), wraps)
        let pairedReason: string | undefined
        if (sameLine && verdict === "invalid") {
          const window = original
          const rounds: object[] = []
          observed.sameLineRounds = rounds
          const resize = async (cols: number) => {
            await resizeWindow(cols === wideCols ? window.width : narrowWidthPx, window.height)
            // CPR fallback parks the cursor at home, next to the line under test.
            return (await pollSize((size) => size.rows === initial.rows && size.cols === cols, false)).matched
          }
          const readLayout = async (label: string, cols: number, refs: Record<string, ObservationFrame>) => {
            if (!(await resize(cols))) return undefined
            const cells = cols === wideCols ? growCells : shrinkCells
            await new Promise<void>((resolve) => setTimeout(resolve, 1000))
            const still = await grab("control", label + " settle", cells)
            await new Promise<void>((resolve) => setTimeout(resolve, 100))
            const target = await grab("target", label + " after", cells)
            const digest = frameDigests(target).cells
            if (digest !== frameDigests(still).cells) return undefined
            const matches = Object.entries(refs).filter(([, ref]) => frameDigests(ref).cells === digest)
            if (matches.length !== 1) return undefined
            const [outcome, reference] = matches[0]!
            return { cols, outcome, target: target.ref, still: still.ref, reference: reference.ref, digest }
          }
          // The blank lines keep an earlier row in the history from filling a row that a rejoined line frees.
          const seedLine = async (label: string, cells: typeof growCells, same: ObservationFrame) => {
            ctx.write(
              `\x1b[?7h\x1b[0m\x1b[2J\x1b[H${"\r\n".repeat(initial.rows)}\x1b[2J\x1b[3J\x1b[H${growSoft}\r\nHARD-a\r\nHARD-b\r\n\x1b[6;1H`,
            )
            const cursor = await ctx.queryCursorPosition()
            const seed = await grab("control", label, cells)
            const matched = frameDigests(seed).cells === frameDigests(same).cells
            return { cursor, seed: seed.ref, below: cursor?.row === 6 && cursor.col === 1, matched }
          }
          let first: boolean | undefined
          for (const n of [1, 2]) {
            const label = `same line ${n}`
            if (!(await resize(wideCols))) return todoResult("The original width could not be verified")
            const { below, matched, ...seed } = await seedLine(label + " wide seed", growCells, growReflowed)
            if (!below) return todoResult("Cursor did not stay below the test line")
            if (
              !matched ||
              [growPreserved, growClipped].some((ref) => frameDigests(ref).cells === frameDigests(growReflowed).cells)
            ) {
              return todoResult("The wide line did not match its unbroken reference")
            }
            const narrow = await readLayout(label + " shrink", narrowCols, shrinkRefs)
            if (!narrow || rewrapped(narrow.outcome) !== wraps) {
              return todoResult(`The same line did not ${wraps ? "wrap" : "stay cut off"} again when narrowed`)
            }
            // A line that was cut off has nothing to rejoin, so this half starts from one the app wrapped itself.
            const narrowSeed = wraps ? undefined : await seedLine(label + " narrow seed", shrinkCells, shrinkReflowed)
            if (narrowSeed && !(narrowSeed.below && narrowSeed.matched)) {
              return todoResult("The narrow line did not match its wrapped reference")
            }
            const wide = await readLayout(label + " grow", wideCols, growRefs)
            if (!wide || wide.outcome === "clipped") {
              return todoResult("The widened line did not give one stable joined or split picture")
            }
            rounds.push({ n, ...seed, narrow, ...(narrowSeed && { narrowSeed: narrowSeed.seed }), wide })
            const joins = rewrapped(wide.outcome)
            if (!wraps && !joins) return todoResult("The same line did not rejoin again when widened")
            if (first !== undefined && first !== joins) {
              return todoResult("The two widenings of the same line disagreed")
            }
            first = joins
          }
          verdict = wraps && first ? "supported" : "unsupported"
          pairedReason = !wraps
            ? "The line rejoined when widened but was cut off when narrowed in both trials. History was not measured."
            : first
              ? "The same line wrapped when narrowed and rejoined when widened in both trials. History was not measured."
              : "The same line wrapped when narrowed and stayed broken when widened in both trials. History was not measured."
        }
        const subject = mux ? `${mux} pane` : "main-screen"
        const device = mux ? " while the inner program stayed silent" : ""
        const reason =
          pairedReason ??
          (verdict === "invalid"
            ? `${subject} reflow disagreed between shrink (${shrinkOutcome}) and grow (${growOutcome})${device}; invalid, not unsupported; history not measured`
            : `${subject} ${verdict === "supported" ? "reflow measured" : "did not reflow"} on the visible screen across shrink (${shrinkOutcome}) and grow (${growOutcome})${device}; history not measured; wide characters, alternate screen and cursor on a wrapped line unmeasured`)
        const response = JSON.stringify(observed)
        if (verdict === "invalid") {
          return {
            pass: false,
            note: reason,
            response,
            tests: [{ id: "criterion", status: "probe-invalid", reason }],
          }
        }
        const supported = verdict === "supported"
        return {
          pass: supported,
          note: reason,
          response,
          tests: [{ id: "criterion", status: supported ? "supported" : "unsupported", reason }],
          observation: {
            outcome: supported ? "supported" : "unsupported",
            assertionType: "screenshot",
            frames,
            screenshotRef: pairedReason ? frames.at(-1)!.ref : shrinkAfter.ref,
            note: reason,
          },
          assertions: [
            {
              assertionType: "screenshot",
              kind: supported ? "positive" : "negative",
              expected: "Main screen rewraps soft-wrapped lines across verified window shrink and grow",
              observed: response,
              action: "extensions.reflow",
            },
          ],
        }
      }
      let result: ProbeCallbackResult
      try {
        result = await measure()
      } finally {
        if (original) {
          await restoreWindow()
        }
      }
      if (!restored) {
        const reason = "Reflow probe could not restore original terminal size"
        return {
          pass: false,
          note: reason,
          response: JSON.stringify(observed),
          tests: [{ id: "criterion", status: "probe-invalid", reason }],
        }
      }
      if (mux || observed.sameLineRounds) {
        const response = JSON.stringify(observed)
        result.response = response
        for (const assertion of result.assertions ?? []) assertion.observed = response
      }
      return result
    }),
    libAssertionType: "buffer_state",
    termNeedsGeometry: true,
    termNeedsDisposable: true,
  },

  // Semantic prompts (OSC 133)
  {
    ...probe(
      "extensions.semantic-prompts",
      // A declared start/end reader qualifies the lifecycle; other libraries retain the report arm.
      (ctx) =>
        ctx.capabilities.extensions.has("semantic-marks") && ctx.capabilities.extensions.has("semantic-command-end")
          ? promptMarkResult(ctx, "\x1b]133;A\x07", "OSC 133 lifecycle readback", {
              probeId: "extensions.semantic-prompts",
              selector: 133,
            })
          : unhandledOscReportResult(ctx, "\x1b]133;A\x07", {
              pass: false,
              note: "Open: our test saw only some of the shell cycle's steps (prompt start, command start, output start, command end with exit status), so it cannot judge the whole cycle yet.",
              tests: [
                {
                  id: "criterion",
                  status: "probe-todo" as const,
                  reason:
                    "Open: our test saw only some of the shell cycle's steps (prompt start, command start, output start, command end with exit status), so it cannot judge the whole cycle yet.",
                },
              ],
            }),
      () => {
        const note = "No shell prompt integration metadata or behavior readback for OSC 133"
        return Promise.resolve<ProbeCallbackResult>({
          pass: false,
          note,
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        })
      },
    ),
    // Four cmux shell marks (40 triple-click + Cmd+C selections + 4 captures); Ghostty also reads all four marks here.
    wallMs: 210_000,
    libAssertionType: "buffer_state",
  },

  // OSC 2 — window title
  {
    ...probe(
      "extensions.osc2-title",
      (ctx) => {
        const before = ctx.getTitle()
        const beforeIcon = ctx.getIconLabel?.()
        const requested = before === "Test Title" ? "Test Title 2" : "Test Title"
        const control = before === "terminfo-title-control" ? "terminfo-title-control-2" : "terminfo-title-control"
        try {
          ctx.feed(`\x1b]0;${control}\x07`)
          const controlled = ctx.getTitle()
          if (controlled !== control) return notTestedResult(NO_SAME_PATH_CONTROL, { before, control, controlled })
          ctx.feed(`\x1b]2;${requested}\x07`)
          const title = ctx.getTitle()
          return parserStateResult(
            title === requested ? true : title === control ? false : null,
            "OSC 2 sets the exact requested window title",
            {
              before,
              control,
              controlled,
              requested,
              title,
            },
          )
        } finally {
          ctx.feed(`\x1b]0;${before}\x07`)
          if (beforeIcon !== undefined) ctx.feed(`\x1b]1;${beforeIcon}\x07`)
        }
      },
      async (ctx) => {
        const read = ctx.readTitle
        if (!read) return unmeasuredStateEffect("OSC 2 window title")
        const initial = await readOwnedTitleOrUnavailable(read)
        if (!initial.ok) return initial.result
        const before = initial.title
        const values = [
          "terminfo-title-control-A",
          "terminfo-title-control-B",
          "terminfo-title-target-A",
          "terminfo-title-target-B",
        ]
        const readings: string[] = []
        const rereads: number[] = []
        const state = { before, values, readings, rereads, negative: "", restored: "" }
        let result: ProbeCallbackResult | undefined
        let failure: unknown
        try {
          for (const value of values) {
            ctx.write(`\x1b]2;${value}\x07`)
            // A title that stayed put through a whole budget is not late, it is inert: later reads check once, so a
            // terminal without OSC 2 costs one budget, not one per value.
            const inert = rereads.includes(TITLE_SETTLE_REREADS)
            const settled = await settledTitle(read, value, readings.at(-1) ?? before, inert ? 0 : undefined)
            readings.push(settled.value)
            rereads.push(settled.rereads)
          }
          ctx.write("\x1b]7654;terminfo-title-negative\x07")
          state.negative = await read()
          const controls = readings[0] === values[0] && readings[1] === values[1]
          const unexpected = readings
            .slice(2)
            .some((value, index) => value !== values[index + 2] && value !== readings[index + 1])
          result =
            controls && state.negative === readings[3] && !unexpected
              ? parserStateResult(
                  readings[2] === values[2] && readings[3] === values[3],
                  "OSC 2 sets both exact requested titles after two title controls; a made-up OSC is inert",
                  state,
                )
              : {
                  pass: false,
                  tests: [
                    {
                      id: "criterion",
                      status: "probe-invalid",
                      reason: "Owned title positive or negative control failed",
                    },
                  ],
                }
          if (!controls) result.criterionBranch = "app-title-control"
        } catch (error) {
          failure = error
          throw error
        } finally {
          ctx.write(`\x1b]2;${before}\x07`)
          // A reader that showed both controls gets the full wait for our reset, also after a target it never showed:
          // that reset decides whether the reader still works. Without the controls one missed budget is enough.
          const controlled = readings[0] === values[0] && readings[1] === values[1]
          const inert = !controlled && rereads.includes(TITLE_SETTLE_REREADS)
          state.restored = (await settledTitle(read, before, [...values, ...readings], inert ? 0 : undefined)).value
          if (state.restored !== before) {
            // A cleanup failure is recorded on the reading, or on the error already propagating, never in place of
            // either. `result` is undefined here only because the try threw; a plain return added inside that try
            // would leave neither, so this branch names that invariant instead of assuming it.
            const cleanup = `Owned title restoration mismatch: ${JSON.stringify(state)}`
            if (result) result = titleResetUnseen(result, cleanup, state)
            else if (failure !== undefined) throw withCleanupDetail(failure, cleanup)
            else {
              throw withCleanupDetail(
                new Error("cleanup ran with neither a reading nor a propagating failure"),
                cleanup,
              )
            }
          }
        }
        return { ...callbackReading(result), response: JSON.stringify(state) }
      },
      "buffer_state",
    ),
    libAssertionType: "buffer_state",
  },

  // OSC 0 — icon name and title
  {
    ...probe(
      "extensions.osc0-icon-title",
      (ctx) => {
        if (readsIconTitleState(ctx)) {
          const before = { icon: ctx.getIconLabel(), title: ctx.getTitle() }
          const controls = {
            icon: before.icon === "osc0-icon-control" ? "osc0-icon-control-2" : "osc0-icon-control",
            title: before.title === "osc0-title-control" ? "osc0-title-control-2" : "osc0-title-control",
            secondTitle: "osc0-title-control-next",
          }
          try {
            ctx.feed(`\x1b]1;${controls.icon}\x07`)
            ctx.feed(`\x1b]2;${controls.title}\x07`)
            const firstTitleControl = ctx.getTitle()
            ctx.feed(`\x1b]2;${controls.secondTitle}\x07`)
            const controlled = { icon: ctx.getIconLabel(), title: ctx.getTitle() }
            if (
              controlled.icon !== controls.icon ||
              firstTitleControl !== controls.title ||
              controlled.title !== controls.secondTitle
            ) {
              return {
                response: JSON.stringify({ before, controls, firstTitleControl, controlled }),
                ...methodUnavailable("OSC 0 independent icon/title controls were not both read back"),
              }
            }
            ctx.feed(`\x1b]0;${OSC0_PAYLOAD}\x07`)
            const after = { icon: ctx.getIconLabel(), title: ctx.getTitle() }
            return parserStateResult(
              after.icon === OSC0_PAYLOAD && after.title === OSC0_PAYLOAD,
              "OSC 0 changes both independently controlled icon and title labels to its exact payload",
              { before, controls, firstTitleControl, controlled, requested: OSC0_PAYLOAD, after },
            )
          } finally {
            try {
              ctx.feed(`\x1b]1;${before.icon}\x07`)
            } finally {
              ctx.feed(`\x1b]2;${before.title}\x07`)
            }
          }
        }
        const before = ctx.getTitle()
        const controls = [
          before === "osc0-title-control" ? "osc0-title-control-2" : "osc0-title-control",
          "osc0-title-control-next",
        ]
        try {
          ctx.feed(`\x1b]2;${controls[0]}\x07`)
          const firstControl = ctx.getTitle()
          ctx.feed(`\x1b]2;${controls[1]}\x07`)
          const secondControl = ctx.getTitle()
          const controlled = firstControl === controls[0] && secondControl === controls[1]
          ctx.feed(`\x1b]0;${OSC0_PAYLOAD}\x07`)
          const observedTitle = ctx.getTitle()
          const state = { before, controls, firstControl, secondControl, requested: OSC0_PAYLOAD, observedTitle }
          if (controlled && observedTitle !== OSC0_PAYLOAD) {
            return parserStateResult(
              false,
              "OSC 0 sets both icon and window title to its payload",
              state,
              "OSC 0 did not set the window title after two OSC 2 controls passed",
            )
          }
          // A positive exact-payload reply remains evidence; absent/unqualified replies do not prove a negative.
          const iconOutcome = ctx.queryWithSentinelOutcome?.(OSC0_ICON_QUERY, OSC0_ICON_REPLY)
          const titleOutcome = ctx.queryWithSentinelOutcome?.(OSC0_TITLE_QUERY, OSC0_TITLE_REPLY)
          const icon = iconOutcome ? iconOutcome.raw : ctx.feedCapture(OSC0_ICON_QUERY)
          const title = titleOutcome ? titleOutcome.raw : ctx.feedCapture(OSC0_TITLE_QUERY)
          const iconLabel = iconOutcome ? (iconOutcome.match?.[1] ?? null) : (OSC0_ICON_REPLY.exec(icon)?.[1] ?? null)
          const windowTitle = controlled
            ? observedTitle
            : titleOutcome
              ? (titleOutcome.match?.[1] ?? null)
              : (OSC0_TITLE_REPLY.exec(title)?.[1] ?? null)
          const iconReason = iconOutcome ? iconOutcome.reason : "feedCapture boundary"
          const titleReason = titleOutcome ? titleOutcome.reason : "feedCapture boundary"
          if (iconLabel !== OSC0_PAYLOAD || windowTitle !== OSC0_PAYLOAD) {
            const iconControl = iconOutcome && sentinelSilenceResult(iconOutcome, "OSC 0 icon name")
            const titleControl = titleOutcome && sentinelSilenceResult(titleOutcome, "OSC 0 window title")
            const missing = [
              ...(iconLabel !== OSC0_PAYLOAD
                ? [
                    iconControl
                      ? "asking for the icon name (CSI 20 t, a short window name) got no answer, though the reply control did come back"
                      : iconReason === "timeout" && icon === ""
                        ? "asking for the icon name (CSI 20 t, a short window name) got no answer within our wait, and no reply control worked in this test"
                        : "the icon-name query (CSI 20 t) did not return the name we set",
                  ]
                : []),
              ...(windowTitle !== OSC0_PAYLOAD
                ? [
                    titleControl
                      ? "asking for the window title (CSI 21 t) got no answer, though the reply control did come back"
                      : titleReason === "timeout" && title === ""
                        ? "asking for the window title (CSI 21 t) got no answer within our wait, and no reply control worked in this test"
                        : "the window-title query (CSI 21 t) did not return the title we set",
                  ]
                : []),
            ]
            const undecided = notTestedResult(
              `Open: ${missing.join("; ")}. With these readings, our test cannot tell whether OSC 0 set both names.`,
              {
                ...state,
                icon,
                title,
                iconLabel,
                windowTitle,
                iconReason,
                titleReason,
              },
            )
            // DEC-additions-five N-TITLE (@cto routes-48): vt100 and vt220 have no title or icon
            // reader at all, and their own report carries OSC 0. The report decides only with its
            // same-run OSC 2 and SGR 1 controls; every other engine keeps its prior reading.
            return ctx.backendName === "vt100" || ctx.backendName === "vt220"
              ? unhandledOscReportResult(ctx, `\x1b]0;${OSC0_PAYLOAD}\x07`, undecided)
              : undecided
          }
          const result = osc0IconTitleResult(
            iconLabel,
            windowTitle,
            { icon, title },
            {
              icon: iconOutcome ? iconOutcome.reason : "feedCapture boundary",
              title: titleOutcome ? titleOutcome.reason : "feedCapture boundary",
            },
            {
              icon: iconOutcome ? measuredSilence(iconOutcome, "OSC 0 icon name") : false,
              title: titleOutcome ? measuredSilence(titleOutcome, "OSC 0 window title") : false,
            },
          )
          const response = JSON.stringify({ ...state, icon, title, iconLabel, windowTitle, iconReason, titleReason })
          if (controlled && result.observation) {
            return {
              ...result,
              assertions: result.assertions?.map((assertion, index) =>
                index === 1 ? { ...assertion, assertionType: "buffer_state" as const } : assertion,
              ),
              response,
            }
          }
          return { ...result, response }
        } finally {
          ctx.feed(`\x1b]2;${before}\x07`)
        }
      },
      async (ctx) => {
        if (ctx.readTitle) {
          const read = ctx.readTitle
          const initial = await readOwnedTitleOrUnavailable(read)
          if (!initial.ok) return initial.result
          const before = initial.title
          const controls = ["terminfo-osc0-control-A", "terminfo-osc0-control-B"]
          const readings: string[] = []
          const state = { before, controls, readings, title: "", icon: "", restored: "" }
          let result: ProbeCallbackResult | undefined
          let failure: unknown
          try {
            for (const control of controls) {
              ctx.write(`\x1b]2;${control}\x07`)
              // #44175 13: iTerm2's public title caught up one read late in run 823c87e6 (the OSC 0 read and the
              // restoring OSC 2 both still showed the control title). Every read in this clause settles first, the
              // same way the OSC 2 clause does, so a late title is late rather than unchanged.
              readings.push((await settledTitle(read, control, [before, ...readings])).value)
            }
            if (readings[0] !== controls[0] || readings[1] !== controls[1]) {
              result = methodUnavailable("Owned title reader failed the OSC 0 title-clause controls")
            } else {
              ctx.write(`\x1b]0;${OSC0_PAYLOAD}\x07`)
              state.title = (await settledTitle(read, OSC0_PAYLOAD, readings.at(-1) ?? before)).value
              if (state.title === controls[1]) {
                result = parserStateResult(false, "OSC 0 sets both icon and window title", state)
              } else if (state.title !== OSC0_PAYLOAD) {
                result = replyFailure("OSC 0 changed the public title to an unexpected value")
              } else {
                const icon = await ctx.queryWithSentinelOutcome(OSC0_ICON_QUERY, OSC0_ICON_REPLY)
                state.icon = icon.raw
                const iconLabel = icon.match?.[1] ?? null
                // "sentinel" also covers bytes that arrived ahead of the DA1 answer without matching
                // the label pattern (tty.ts matchResponse, #30559), so only a measured emptiness — or
                // a timeout — is a silence. Anything the terminal did say keeps the old refusal path,
                // because "got no answer" would be false for it.
                const silent = measuredSilence(icon, "OSC 0 icon-label reply")
                if (iconLabel === null && silent) {
                  // The owned read has already proved the title clause. A terminal that answers DA1
                  // yet stays silent on the icon-label report has limited what it will tell us; that
                  // is not a failure of this probe, so the icon half stays an explicit unknown
                  // instead of refusing the whole row.
                  result = notTestedResult(
                    `Open: the owned title read proved OSC 0 sets the window title, and the icon-label query (CSI 20 t) got no answer (${icon.reason}). With these readings, our test cannot tell whether OSC 0 also set an icon label.`,
                    state,
                  )
                } else {
                  result = osc0IconTitleResult(
                    iconLabel,
                    state.title,
                    { icon: icon.raw, title: state.title },
                    { icon: icon.reason, title: "owned public title read" },
                    { icon: silent, title: false },
                  )
                  if (result.assertions) {
                    result.assertions = result.assertions.map((assertion, index) =>
                      index === 1 ? { ...assertion, assertionType: "buffer_state" as const } : assertion,
                    )
                  }
                }
              }
            }
          } catch (error) {
            failure = error
            throw error
          } finally {
            ctx.write(`\x1b]2;${before}\x07`)
            state.restored = (await settledTitle(read, before, [controls[0], controls[1], OSC0_PAYLOAD])).value
            if (state.restored !== before) {
              // #44175 13: a restore the reader never shows again leaves the surface changed, so the reading above
              // measured a surface we could not put back — iTerm2's 823c87e6 restore still showed the control title —
              // and says nothing about OSC 0. On the error path the detail joins the failure already propagating;
              // `result` is undefined there only because the try threw, so that branch names the invariant.
              const cleanup = `Owned title restoration was not read back: ${JSON.stringify(state)}`
              if (result) result = notTestedResult(cleanup, state)
              else if (failure !== undefined) throw withCleanupDetail(failure, cleanup)
              else {
                throw withCleanupDetail(
                  new Error("cleanup ran with neither a reading nor a propagating failure"),
                  cleanup,
                )
              }
            }
          }
          return { ...callbackReading(result), response: JSON.stringify(state) }
        }
        ctx.write(`\x1b]0;${OSC0_PAYLOAD}\x07`)
        const icon = await ctx.queryWithSentinelOutcome(OSC0_ICON_QUERY, OSC0_ICON_REPLY)
        const title = await ctx.queryWithSentinelOutcome(OSC0_TITLE_QUERY, OSC0_TITLE_REPLY)
        return osc0IconTitleResult(
          icon.match?.[1] ?? null,
          title.match?.[1] ?? null,
          { icon: icon.raw, title: title.raw },
          { icon: icon.reason, title: title.reason },
          {
            icon: measuredSilence(icon, "OSC 0 icon-label reply"),
            title: measuredSilence(title, "OSC 0 window-title reply"),
          },
        )
      },
      "query_reply",
    ),
    // Two exhausted 40-read title settles on cmux census plus controls and restore.
    wallMs: 60_000,
    libAssertionType: { when: readsIconTitleState, then: ["buffer_state"], otherwise: ["buffer_state", "query_reply"] },
  },

  // OSC 52 — clipboard
  {
    ...probe(
      "extensions.osc52-clipboard",
      headlessClipboardRoundtrip,
      (ctx) => liveClipboardProbe(ctx, "roundtrip"),
      "query_reply",
    ),
    libAssertionType: "query_reply",
    libHostRecipes: [{ recipe: "clipboard-load", query: "\x1b]52;c;?\x07", missing: ["clipboard-read-permission"] }],
  },

  // OSC 52 write — set clipboard (most terminals support this)
  {
    ...probe("extensions.osc52-write", headlessOsc52Write, (ctx) => liveClipboardProbe(ctx, "write"), "query_reply"),
    libAssertionType: "query_reply",
    libHostRecipes: [{ recipe: "clipboard-load", query: "\x1b]52;c;?\x07", missing: ["clipboard-read-permission"] }],
  },

  // OSC 52 read — query clipboard back (fewer terminals support this)
  {
    ...probe("extensions.osc52-read", headlessClipboardRead, (ctx) => liveClipboardProbe(ctx, "read"), "query_reply"),
    termNeedsGeometry: true,
    outerCommands: { branch: MUX_CLIPBOARD_READ_ROW.branch, grade: muxClipboardReadGrade },
    libAssertionType: "query_reply",
    libHostRecipes: [{ recipe: "clipboard-load", query: "\x1b]52;c;?\x07", missing: ["clipboard-read-permission"] }],
  },

  probe("extensions.clipboard-paste", headlessClipboardPaste, clipboardPaste, "input_bytes"),

  // OSC 10 — foreground color query
  oscColorQueryProbe("extensions.osc10-fg-color", 10),

  // OSC 11 — background color query
  oscColorQueryProbe("extensions.osc11-bg-color", 11),

  // OSC 7 — current working directory
  {
    ...probe(
      "extensions.osc7-cwd",
      (ctx) => {
        if (!ctx.getCwd) {
          const identity = ctx.runtimeIdentity
          if (identity && hasAuditedOscInterfaceAbsence(ctx)) {
            const note = `${ctx.backendName} ${identity.engineVersion}: the audited library exposes no working-directory state or OSC 7 callback`
            return vt100ReportResult(
              ctx,
              "\x1b]7;file://localhost/terminfo-cwd\x07",
              declaredUntestableResult(note, {
                backend: ctx.backendName,
                runtimeIdentity: evidenceRuntimeIdentity(ctx.runtimeIdentity),
                getCwd: false,
              }),
            )
          }
          const note = "Declared OSC 7 capability does not establish working-directory metadata delivery"
          return vt100ReportResult(
            ctx,
            "\x1b]7;file://localhost/terminfo-cwd\x07",
            reviewResult(HEADLESS_OBSERVABLE_REVIEW, `${note}, so this run cannot decide it`, note, {
              declared: ctx.capabilities.extensions.has("osc7"),
            }),
          )
        }
        const sameUrl = (observed: string | null, expected: string): boolean =>
          observed !== null &&
          URL.canParse(observed) &&
          URL.canParse(expected) &&
          new URL(observed).href === new URL(expected).href
        const before = ctx.getCwd()
        const controlUri = "file://localhost/terminfo-cwd-control"
        const firstUri = "file://localhost/terminfo-cwd-A"
        const secondUri = "file://localhost/terminfo-cwd-B"
        const writes = [`\x1b]7;${firstUri}\x07`, `\x1b]7;${secondUri}\x07`, `\x1b]7;${before ?? ""}\x07`] as const
        let first: string | null
        let second: string | null
        let controlled: string | null
        try {
          ctx.feed(`\x1b]633;P;Cwd=${controlUri}\x07`)
          controlled = ctx.getCwd()
          ctx.feed(writes[0])
          first = ctx.getCwd()
          ctx.feed(writes[1])
          second = ctx.getCwd()
        } finally {
          ctx.feed(writes[2])
          if (ctx.getCwd() !== before) ctx.feed(`\x1b]633;P;Cwd=${before ?? ""}\x07`)
        }
        const restored = ctx.getCwd()
        const supported = sameUrl(first, firstUri) && sameUrl(second, secondUri)
        if (!supported && !sameUrl(controlled, controlUri) && restored === before) {
          return notTestedResult(NO_SAME_PATH_CONTROL, { before, controlUri, controlled, first, second, restored })
        }
        const result = parserStateResult(
          restored === before ? supported : null,
          `OSC 7 stores successive URI values equal to ${firstUri}, ${secondUri} after WHATWG URL serialization and restores the original URI`,
          { before, controlUri, controlled, first, second, restored, writes },
        )
        if (restored !== before) {
          result.observation = {
            outcome: "error",
            reason: "invalid-reply",
            assertionType: "buffer_state",
            note: "Cwd restored readback did not match the original URI",
          }
        }
        return result
      },
      async (ctx) => {
        const read = ctx.readTitle
        if (read) {
          const initial = await readOwnedTitleOrUnavailable(read)
          if (!initial.ok) return initial.result
          const before = initial.title
          // #44175 12: Ghostty showed the second folder one read late in run b6aa860f ('/terminfo-cwd-A',
          // '/terminfo-cwd-A', '/terminfo-cwd-B'), and this clause blamed the made-up code for a title that had
          // simply not caught up. Every read here settles first, the made-up code's included, on a one-second
          // ceiling: 20 reads 50 ms apart, fewer when the owned run asks for fewer (settledTitle's default is two seconds).
          const settle = async (written: string, previous: readonly string[]) =>
            (await settledTitle(read, written, previous, ctx.titleRereads ?? 20)).value
          const controls = ["terminfo-cwd-title-control-A", "terminfo-cwd-title-control-B"]
          const paths = ["/terminfo-cwd-A", "/terminfo-cwd-B"]
          const controlReadings: string[] = []
          const readings: string[] = []
          const state = { before, controls, controlReadings, paths, readings, empty: "", negative: "", restored: "" }
          let result: ProbeCallbackResult | undefined
          let failure: unknown
          try {
            for (const control of controls) {
              ctx.write(`\x1b]2;${control}\x07`)
              controlReadings.push(await settle(control, [before, ...controlReadings]))
            }
            if (controlReadings[0] !== controls[0] || controlReadings[1] !== controls[1]) {
              // #33375: the run's own OSC 2 controls are what qualify this title surface. Where an absent title
              // decides (Ghostty), a failed control still means this reader broke. Everywhere else the title may
              // simply not be holdable on this route, so the cell stays open naming the control it could not
              // hold (@cto 2026-11-11 04:46Z condition A).
              result = ctx.readTitleAbsenceDecides
                ? replyFailure("OSC 7 public title reader failed its handled OSC 2 controls")
                : reviewResult("app-title-control", OSC7_TITLE_CONTROL_OPEN, OSC7_TITLE_CONTROL_OPEN, state)
            } else {
              ctx.write("\x1b]2;\x07")
              state.empty = await settle("", controls)
              for (const path of paths) {
                ctx.write(`\x1b]7;file://localhost${path}\x07`)
                readings.push(await settle(path, [state.empty, ...readings]))
              }
              ctx.write("\x1b]7654;file://localhost/terminfo-cwd-negative\x07")
              state.negative = await settle("/terminfo-cwd-negative", readings)
              const unexpected = readings.some(
                (value, index) => value !== paths[index] && value !== (index === 0 ? state.empty : readings[index - 1]),
              )
              const carried = readings[0] === paths[0] && readings[1] === paths[1]
              // #33375: this path is one-sided. A title that does not carry the path decides nothing, and only a
              // subject with an established negative (Ghostty, through readTitleAbsenceDecides) reads Unsupported.
              result =
                state.negative !== readings[1] || unexpected
                  ? replyFailure("Made-up OSC changed the OSC 7 public title surface")
                  : carried
                    ? parserStateResult(true, OSC7_TITLE_EXPECTED, state)
                    : ctx.readTitleAbsenceDecides
                      ? parserStateResult(false, OSC7_TITLE_EXPECTED, state)
                      : notTestedResult(OSC7_TITLE_ABSENT_OPEN, state)
            }
          } catch (error) {
            failure = error
            throw error
          } finally {
            ctx.write("\x1b]7;\x07")
            ctx.write(`\x1b]2;${before}\x07`)
            state.restored = await settle(before, [...controls, state.empty, ...readings, state.negative])
            if (state.restored !== before) {
              // A cleanup failure is recorded on the reading, or on the error already propagating, never in place of
              // either. `result` is undefined here only because the try threw; a plain return added inside that try
              // would leave neither, so this branch names that invariant instead of assuming it.
              const cleanup = `OSC 7 title restoration mismatch: ${JSON.stringify(state)}`
              if (result) result = titleResetUnseen(result, cleanup, state)
              else if (failure !== undefined) throw withCleanupDetail(failure, cleanup)
              else {
                throw withCleanupDetail(
                  new Error("cleanup ran with neither a reading nor a propagating failure"),
                  cleanup,
                )
              }
            }
          }
          return { ...callbackReading(result), response: JSON.stringify(state) }
        }
        const note = "No working-directory metadata readback for OSC 7"
        return {
          pass: false,
          note,
          tests: [{ id: "criterion", status: "probe-todo" as const, reason: note }],
        }
      },
      "buffer_state",
    ),
    // #34529 Piece 21 c): Terminal.app AXDocument & iTerm2 session path read twice 1 s apart across 4 phases + restore.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 633 — VS Code shell integration
  {
    ...probe(
      "extensions.osc-633-vscode",
      // Case 1's twelfth shell cell on the 633 side: the umbrella read falls to the library's own report.
      (ctx) =>
        unhandledOscReportResult(ctx, "\x1b]633;A\x07", {
          pass: false,
          note: "Open: our test saw only some of the shell cycle's steps (prompt start, command start, output start, command end with exit status), so it cannot judge the whole cycle yet.",
          tests: [
            {
              id: "criterion",
              status: "probe-todo" as const,
              reason:
                "Open: our test saw only some of the shell cycle's steps (prompt start, command start, output start, command end with exit status), so it cannot judge the whole cycle yet.",
            },
          ],
        }),
      () => {
        const note = "No VS Code shell integration metadata or behavior readback for OSC 633"
        return Promise.resolve<ProbeCallbackResult>({
          pass: false,
          note,
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        })
      },
    ),
    // Three cmux 633 marks (30 triple-click + Cmd+C selections + 3 captures); Herdr also reads three marks here.
    wallMs: 150_000,
    libAssertionType: "buffer_state",
  },

  // OSC 133 sub-commands — semantic prompt markers (FinalTerm)
  // Each probe sends the marker followed by "X" and verifies "X" landed at cell (0,0),
  // proving the OSC sequence was silently consumed (not printed literally).

  // OSC 133;A — prompt start (FTCS_PROMPT)
  {
    ...probe(
      "extensions.osc133-a",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]133;A\x07", "OSC 133;A prompt-start mark registration", {
          probeId: "extensions.osc133-a",
          selector: 133,
          markType: "prompt",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]133;A\x07", "OSC 133;A prompt-start mark registration", {
          id: "extensions.osc133-a",
          kind: "prompt-start",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 133;B — command start (FTCS_COMMAND_START)
  {
    ...probe(
      "extensions.osc133-b",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]133;B\x07", "OSC 133;B command-start mark registration", {
          probeId: "extensions.osc133-b",
          selector: 133,
          markType: "command",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]133;B\x07", "OSC 133;B command-start mark registration", {
          id: "extensions.osc133-b",
          kind: "command-start",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 133;C — command executed (FTCS_COMMAND_EXECUTED)
  {
    ...probe(
      "extensions.osc133-c",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]133;C\x07", "OSC 133;C command-executed mark registration", {
          probeId: "extensions.osc133-c",
          selector: 133,
          markType: "output",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]133;C\x07", "OSC 133;C command-executed mark registration", {
          id: "extensions.osc133-c",
          kind: "output-start",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 133;D — command finished with exit code (FTCS_COMMAND_FINISHED)
  {
    ...probe(
      "extensions.osc133-d",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]133;D;0\x07", "OSC 133;D command-finished mark registration", {
          probeId: "extensions.osc133-d",
          selector: "133;D",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]133;D;0\x07", "OSC 133;D command-finished mark registration", {
          id: "extensions.osc133-d",
          kind: "command-finished",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 133;P — secondary prompt start
  {
    ...probe(
      "extensions.osc133-p",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]133;P\x07", "OSC 133;P secondary prompt start", {
          probeId: "extensions.osc133-p",
          selector: 133,
          markType: "prompt",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]133;P\x07", "OSC 133;P secondary prompt start", {
          id: "extensions.osc133-p",
          kind: "secondary-prompt",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 633 sub-commands — VS Code shell integration markers
  // VS Code's parallel namespace to OSC 133, with VS Code-specific extensions (E, P).

  // OSC 633;A — prompt start (mirrors 133;A)
  {
    ...probe(
      "extensions.osc633-a",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]633;A\x07", "OSC 633;A prompt-start mark registration", {
          probeId: "extensions.osc633-a",
          selector: 633,
          markType: "prompt",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]633;A\x07", "OSC 633;A prompt-start mark registration", {
          id: "extensions.osc633-a",
          kind: "prompt-start",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 633;B — prompt end (mirrors 133;B)
  {
    ...probe(
      "extensions.osc633-b",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]633;B\x07", "OSC 633;B prompt-end mark registration", {
          probeId: "extensions.osc633-b",
          selector: 633,
          markType: "command",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]633;B\x07", "OSC 633;B prompt-end mark registration", {
          id: "extensions.osc633-b",
          kind: "command-start",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 633;C — pre-execution (mirrors 133;C)
  {
    ...probe(
      "extensions.osc633-c",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]633;C\x07", "OSC 633;C pre-execution mark registration", {
          probeId: "extensions.osc633-c",
          selector: 633,
          markType: "output",
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]633;C\x07", "OSC 633;C pre-execution mark registration", {
          id: "extensions.osc633-c",
          kind: "output-start",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 633;D — command finished with exit code (mirrors 133;D)
  {
    ...probe(
      "extensions.osc633-d",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]633;D;0\x07", "OSC 633;D command-finished mark registration", {
          probeId: "extensions.osc633-d",
          selector: 633,
        }),
      (ctx) =>
        promptMarkAppResult(ctx, "\x1b]633;D;0\x07", "OSC 633;D command-finished mark registration", {
          id: "extensions.osc633-d",
          kind: "command-finished",
        }),
    ),
    // Ten cmux triple-click + Cmd+C selections plus origin capture.
    wallMs: 60_000,
    libAssertionType: "buffer_state",
  },

  // OSC 633;E — set commandline with verification nonce (unique to OSC 633)
  {
    ...probe(
      "extensions.osc633-e",
      (ctx) =>
        promptMarkResult(ctx, "\x1b]633;E;ls -la;nonce123\x07", "OSC 633;E commandline-with-nonce mark registration", {
          probeId: "extensions.osc633-e",
          selector: 633,
        }),
      async (ctx) => {
        if (ctx.outerCommandLog === true) {
          ctx.write(MUX_OSC633E_ROW.write)
          const fence = await ctx.queryCursorPosition()
          writeMuxOuterControls(ctx)
          return waitingForOuterLog(MUX_OSC633E_ROW, { command: MUX_OSC633E_ROW.write, fence })
        }
        return promptMarkAppResult(
          ctx,
          "\x1b]633;E;ls -la;nonce123\x07",
          "OSC 633;E commandline-with-nonce mark registration",
          { id: "extensions.osc633-e", kind: "text" },
        )
      },
    ),
    outerCommands: { branch: MUX_OSC633E_ROW.branch, grade: muxOsc633eGrade },
    libAssertionType: "buffer_state",
  },

  // OSC 633;P — VS Code-specific properties (Cwd, IsWindows, git status)
  {
    ...probe("extensions.osc633-p", promptCwdPropertyResult, (ctx) =>
      promptMarkAppResult(ctx, "\x1b]633;P;Cwd=/tmp\x07", "OSC 633;P properties mark registration", {
        id: "extensions.osc633-p",
        kind: "properties",
      }),
    ),
    libAssertionType: "buffer_state",
  },

  // OSC 9 — desktop notifications
  {
    ...probe(
      "extensions.notifications",
      (ctx) => {
        // A parsed-toast store keeps no OSC code, so it is checked by single-sequence deltas (@cto 3cc4a3ae).
        if (!ctx.getNotifications && ctx.getToasts) {
          const body = "terminfo-9-toast"
          return parsedToastResult(ctx, ctx.getToasts, {
            label: "OSC 9",
            noToast: "\x1b]9;4;0\x07",
            cross: {
              write: "\x1b]777;notify;terminfo-9-cross-title;terminfo-9-cross-body\x07",
              matches: (toast) => toast.title === "terminfo-9-cross-title" && toast.body === "terminfo-9-cross-body",
            },
            // OSC 9 carries a body only: the title the engine stores is recorded, never checked.
            graded: { write: `\x1b]9;${body}\x07`, matches: (toast) => toast.body === body },
            expected: `OSC 9 adds exactly one parsed toast with body ${body}`,
          })
        }
        if (!ctx.getNotifications) {
          const identity = ctx.runtimeIdentity
          if (identity && hasAuditedOscInterfaceAbsence(ctx)) {
            const reason = `${ctx.backendName} ${identity.engineVersion} exposes no public completed OSC 9 notification callback or ordered event state on its existing parser instance`
            return vt100ReportResult(
              ctx,
              "\x1b]9;terminfo-notification\x07",
              declaredUntestableResult(reason, {
                backend: ctx.backendName,
                runtimeIdentity: evidenceRuntimeIdentity(identity),
              }),
            )
          }
          const note = "Declared OSC 9 capability does not establish desktop notification delivery"
          return vt100ReportResult(
            ctx,
            "\x1b]9;terminfo-notification\x07",
            reviewResult(HEADLESS_OBSERVABLE_REVIEW, `${note}, so this run cannot decide it`, note, {
              declared: ctx.capabilities.extensions.has("osc9"),
            }),
          )
        }
        const before = [...ctx.getNotifications()]
        const firstMessage = "terminfo-notification-A"
        const secondMessage = "terminfo-notification-B"
        const writes = [`\x1b]9;${firstMessage}\x07`, `\x1b]9;${secondMessage}\x07`] as const
        ctx.feed(writes[0])
        const first = [...ctx.getNotifications()]
        ctx.feed(writes[1])
        const second = [...ctx.getNotifications()]
        return parserStateResult(
          JSON.stringify(first) === JSON.stringify([...before, firstMessage]) &&
            JSON.stringify(second) === JSON.stringify([...before, firstMessage, secondMessage]),
          "OSC 9 appends each exact notification payload in order and preserves earlier payloads",
          { before, first, second, writes },
          "Measures the parser notification sink, not OS notification delivery or OSC 9;4 progress",
        )
      },
      (ctx) => liveNotificationProbe(ctx, "9"),
      "notification",
    ),
    libAssertionType: "buffer_state",
  },

  // OSC 1337 — iTerm2 inline images
  {
    ...probe(
      "extensions.iterm2-images",
      (ctx) => {
        // Declared Untestable for every library (operator Nov 4 16:55): no library renders image pixels.
        const note = "Declared iTerm2 image capability does not establish rendered image pixels"
        return declaredUntestableResult(note, {
          declared: ctx.capabilities.extensions.has("iterm2Images"),
        })
      },
      async (ctx) => {
        if (!ctx.capture || ctx.captureKind === "text-cells") {
          if (!ctx.capture) raiseRefusedCapture(ctx, "iTerm2 inline images need rendered pixels")
          const note =
            "iTerm2 inline images paint pixels outside the cell grid; this arm has no pixel capture, so the missing adapter is pixel capture and the rendering is not observable here"
          return {
            pass: false,
            note,
            tests: [{ id: "criterion", status: "probe-todo", reason: note }],
          }
        }
        const refusal = sgrCaptureTooSmall(ctx, "extensions.iterm2-images")
        if (refusal) return refusal
        const reported = await captureRegionGeometry(ctx, "extensions.iterm2-images", {
          region: { ...ITERM2_IMAGES_REGION },
          ...ITERM2_IMAGES_BOUNDS,
        })
        if ("pass" in reported) return reported
        const geometry = reported.geometry
        if (!geometry) {
          const note =
            "extensions.iterm2-images: this pixel arm reported no cell-to-pixel geometry, so the interior cell cannot be mapped"
          return {
            pass: false,
            note,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note,
            },
          }
        }
        const read = collectorRegionRead(ctx)
        if (!read) {
          throw new Error("extensions.iterm2-images: a pixel arm reached the region oracle without an owned capture")
        }
        try {
          const redBody = iterm2ImageBody(ITERM2_RED_PNG)
          const blueBody = iterm2ImageBody(ITERM2_BLUE_PNG)
          const iterm2Spec = (body: string, color: "red" | "blue") => (background?: string) => {
            const base = sixelReadback(geometry, background, ITERM2_IMAGES_LAYOUT, color)
            const park = `\x1b[${base.cursorRow};1H`
            return {
              ...base,
              edit: `\x1b[0m\x1b[2J\x1b[H\x1b[${ITERM2_IMAGES_TOP};3H\x1b]${body}\x07${park}`,
              ignored: `\x1b[0m\x1b[2J\x1b[H\x1b[${ITERM2_IMAGES_TOP};3H${body}${park}`,
              pixelGeometry: geometry,
              geometrySource: reported.source,
            }
          }
          const decided = await decideImageWithTwoColorNearest(
            ctx,
            "extensions.iterm2-images",
            iterm2Spec(redBody, "red"),
            iterm2Spec(blueBody, "blue"),
            read,
          )
          if (decided) {
            const digest = (plane: string) => readbackPlaneDigest(decided, "extensions.iterm2-images", plane)
            const after = digest("post-sequence target")
            if (decided.observation?.outcome === "unsupported" && after !== undefined) {
              if (after === digest("ignored-attribute frame")) {
                const note =
                  "the post-sequence frame equals the OSC 1337 body written as plain text, so this terminal drew no image and passed none on"
                decided.note = note
                decided.observation.note = note
              } else if (after === digest("pre-edit seed")) {
                const note = "the cell did not change"
                decided.note = note
                decided.observation.note = note
                decided.criterionBranch = "iterm2-images-no-change"
              }
            }
            return decided
          }
          const note =
            "extensions.iterm2-images: the region oracle answered nothing for this arm, so the rendering was not compared"
          return {
            pass: false,
            note,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note,
            },
          }
        } finally {
          // SGR 0 alone does not remove a drawn inline image; clear the owned disposable surface.
          ctx.write("\x1b[0m\x1b[2J\x1b[H")
        }
      },
    ),
    termNeedsGeometry: true,
  },

  // OSC 1337 ReportCellSize — query cell dimensions in points, plus optional pixels-per-point scale
  oscSimpleQueryProbe(
    "extensions.osc1337-cellsize",
    "\x1b]1337;ReportCellSize\x07",
    // iTerm2 documents both forms: height;width, and the newer height;width;scale (pixels per point). WezTerm sends the
    // newer one (27915: `ReportCellSize=16.5;7.5;1.3`).
    /\x1b\]1337;ReportCellSize=[1-9][0-9]*(?:\.[0-9]+)?;[1-9][0-9]*(?:\.[0-9]+)?(?:;[0-9]+(?:\.[0-9]+)?)?(?:\x07|\x1b\\)/,
    "Complete OSC 1337 ReportCellSize reply with two positive dimensions and an optional scale",
  ),

  // OSC 1337 Capabilities — query terminal capabilities
  osc1337CapabilitiesProbe(),

  // OSC 9;4 — progress bar (ConEmu protocol, adopted by Ghostty, iTerm2, Windows Terminal, etc.)
  {
    ...probe(
      "extensions.osc9-progress",
      (ctx) => {
        // Without a progress reader, feed the ConEmu form only; consumption alone does not measure progress.
        const readProgress = ctx.getProgress
        if (!readProgress) {
          // #34529 Piece 128 B8: vterm.js routes every OSC 9 payload (including ConEmu 9;4;...) verbatim into
          // getNotifications() instead of handling progress state; verify with a plain notification control first.
          if (ctx.getNotifications) {
            const before = [...ctx.getNotifications()]
            const controlMessage = "terminfo-progress-control"
            ctx.feed(`\x1b]9;${controlMessage}\x07`)
            const afterControl = [...ctx.getNotifications()]
            if (afterControl.length === before.length + 1 && afterControl.at(-1) === controlMessage) {
              ctx.feed("\x1b]9;4;1;50\x07")
              const afterSet = [...ctx.getNotifications()]
              ctx.feed("\x1b]9;4;0\x07")
              const afterClear = [...ctx.getNotifications()]
              if (
                afterSet.length === afterControl.length + 1 &&
                afterSet.at(-1) === "4;1;50" &&
                afterClear.length === afterSet.length + 1 &&
                afterClear.at(-1) === "4;0"
              ) {
                return parserStateResult(
                  false,
                  "OSC 9;4 updates progress state instead of appending plain notifications",
                  { before, afterControl, afterSet, afterClear },
                  "OSC 9;4 progress commands were stored verbatim as plain OSC 9 notifications instead of progress state",
                )
              }
            }
          }
          const sequence = "\x1b]9;4;1;50\x07"
          const before = ctx.backendName === "alacritty" ? reportBeforeTarget(ctx) : undefined
          return unhandledOscReportResult(ctx, sequence, noSamePathControl(sequence)(ctx), before)
        }
        const read = () => {
          const report = readProgress.call(ctx)
          return report && { state: report.state, value: report.value }
        }
        const before = read()
        // Both controls must change this reader, including when the incoming value is already 37.
        const firstValue = before?.state === 1 && before.value === 37 ? 73 : 37
        const secondValue = firstValue === 37 ? 73 : 37
        const writes: string[] = []
        const feed = (state: number, value: number | null = null) => {
          const sequence = `\x1b]9;4;${state}${value === null ? "" : `;${value}`}\x07`
          writes.push(sequence)
          ctx.feed(sequence)
        }
        let control: ReturnType<typeof read> = null
        let secondControl: ReturnType<typeof read> = null
        let indeterminate: ReturnType<typeof read> = null
        let cleared: ReturnType<typeof read> = null
        let restored: ReturnType<typeof read> = null
        let controlsPassed = false
        let failed = false
        let primaryError: unknown
        try {
          feed(1, firstValue)
          control = read()
          feed(1, secondValue)
          secondControl = read()
          controlsPassed =
            control?.state === 1 &&
            control.value === firstValue &&
            secondControl?.state === 1 &&
            secondControl.value === secondValue
          if (controlsPassed) {
            feed(3)
            indeterminate = read()
            feed(0)
            cleared = read()
          }
        } catch (error) {
          failed = true
          primaryError = error
        } finally {
          try {
            // A protocol cannot restore "never reported" history; that case retains the prior clear cleanup.
            feed(before?.state ?? 0, before?.value ?? null)
            restored = read()
            if (before && (restored?.state !== before.state || restored.value !== before.value)) {
              throw new Error(`OSC 9;4 incoming progress restoration failed: ${JSON.stringify({ before, restored })}`)
            }
          } catch (error) {
            if (failed) throw new AggregateError([primaryError, error], "OSC 9;4 measurement and restoration failed")
            throw error
          }
        }
        if (failed) throw primaryError
        return osc94ProgressResult(
          { before, control, secondControl, indeterminate, cleared, restored, writes },
          controlsPassed,
        )
      },
      // #44175 B6: a tmux pane reads its own stored 9;4 state instead of the outer window's picture;
      // Screen/Zellij read Kitty's outer log directly; Herdr runs whole-window capture + printed/title outer log
      // (#34529 Piece 43 Step 6, Piece 131 (b)); other terminal apps keep the pixel capture.
      (ctx) => {
        if (ctx.conhostTaskbarProgress) return ctx.conhostTaskbarProgress(ctx.write, ctx.queryCursorPosition)
        if (ctx.readMuxProgress) return measureMuxOsc94Progress(ctx, ctx.readMuxProgress)
        if (ctx.outerCommandLog === true && ctx.herdrProgressOuterCheck !== true) {
          const row = MUX_OUTER_LOG_ROWS["extensions.osc9-progress"]!
          writeMuxOuterRow(ctx, row.write)
          return Promise.resolve(waitingForOuterLog(row, {}))
        }
        return wholeWindowOscAppCapture(ctx, "progress")
      },
      null,
    ),
    outerCommands: {
      branch: MUX_OUTER_LOG_ROWS["extensions.osc9-progress"]!.branch,
      grade: muxOsc9ProgressGrade,
    },
    termNeedsGeometry: true,
    wallMs: 90_000,
    libAssertionType: "buffer_state",
  },

  // OSC 66 — text sizing protocol (Kitty, sets text scale/cell width)
  {
    ...probe(
      "extensions.osc66-text-sizing",
      (ctx) => {
        ctx.feed("\x1b[1;1H\x1b[2K\r")
        const before = { ...ctx.getCursor() }
        if (before.x !== 0 || before.y !== 0) {
          const note = `OSC 66 baseline cursor did not reach home: ${before.y};${before.x}`
          return {
            pass: false,
            response: JSON.stringify({ row: before.y, col: before.x }),
            note,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "buffer_state",
              note,
            },
          }
        }
        ctx.feed(OSC66_WIDTH)
        const width = ctx.getCursor()
        ctx.feed(OSC66_SCALE)
        const scale = ctx.getCursor()
        return textSizingResult(
          { row: before.y, col: before.x },
          { row: width.y, col: width.x, read: width },
          { row: scale.y, col: scale.x, read: scale },
          "buffer_state",
        )
      },
      async (ctx) => {
        if (!Number.isSafeInteger(ctx.rows) || !Number.isSafeInteger(ctx.cols) || ctx.rows < 1 || ctx.cols < 5) {
          return {
            pass: false,
            tests: [
              {
                id: "criterion",
                status: "probe-todo",
                reason: `OSC 66 fixture needs at least 1x5, measured ${ctx.rows}x${ctx.cols}`,
              },
            ],
          }
        }
        // The protocol defines detection by cursor movement, not an OSC query.
        ctx.write("\x1b[1;1H\x1b[2K\r")
        const before = await ctx.queryCursorPosition()
        if (!before) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        if (before.row !== 1 || before.col !== 1) {
          const note = `OSC 66 baseline cursor did not reach home: ${before.row};${before.col}`
          return {
            pass: false,
            response: JSON.stringify(before),
            note,
            observation: {
              outcome: "inconclusive",
              reason: "insufficient-evidence",
              assertionType: "query_reply",
              note,
            },
          }
        }
        ctx.write(OSC66_WIDTH)
        const width = await ctx.queryCursorPosition()
        ctx.write(OSC66_SCALE)
        const scale = await ctx.queryCursorPosition()
        if (!width || !scale) {
          return replyFailure(
            "no parsable cursor position reply; the public projection returned null and retained no bytes",
          )
        }
        return textSizingResult(before, { ...width, read: width }, { ...scale, read: scale }, "query_reply")
      },
      "query_reply",
    ),
    termNeedsGeometry: true,

    libAssertionType: "buffer_state",
  },

  // OSC 5522 — advanced clipboard (Kitty protocol, MIME-aware paste events)
  {
    ...probe(
      "extensions.osc5522-clipboard",
      (ctx) => {
        const pattern = decrpmReplyPattern(5522)
        if (ctx.queryWithSentinelOutcome) {
          const reply = ctx.queryWithSentinelOutcome("\x1b[?5522$p", pattern)
          if (sentinelSilenceResult(reply, "OSC5522 detection reply") !== null) {
            const controls = []
            let allSilent = true
            for (const mode of OSC5522_DECRPM_SIBLINGS) {
              const control = ctx.queryWithSentinelOutcome(`\x1b[?${mode}$p`, decrpmReplyPattern(mode))
              const outcome = osc5522ControlOutcome(control)
              controls.push({ mode, raw: control.raw, outcome })
              if (outcome !== "fenced-silence") {
                allSilent = false
                break
              }
            }
            return osc5522AfterSiblings("library", reply, controls, allSilent)
          }
          const ps = replyFrame(reply) === null ? null : decrpmPs(readSentinelReply(reply.raw, pattern).match?.[1])
          const effect = ps === 1 || ps === 2 || ps === 3 ? libraryOsc5522ClipboardEffect(ctx) : undefined
          return { ...(effect ?? osc5522DetectionResult(reply)), response: reply.raw }
        }
        const raw = ctx.feedCapture("\x1b[?5522$p")
        return { ...decidedOn({ read: raw }, osc5522ReplyResult(raw, true)), response: raw }
      },
      async (ctx) => {
        const reply = await ctx.queryWithSentinelOutcome("\x1b[?5522$p", decrpmReplyPattern(5522))
        // #34529 Piece 45 point 7 (@cpo/term 7b5e5958): on a hosted GitHub Mac for Terminal.app & iTerm2,
        // try Kitty's OSC 5522 write directly against the app's own Copy control + CSI c + pbpaste
        // (an answer "4" or DECRPM silence alone decides nothing).
        if (ctx.macOsc5522Write && ctx.withClipboardFixture) {
          return macOsc5522WriteResult(ctx, reply.raw, () => Promise.resolve(osc5522DetectionResult(reply)))
        }
        // #32569 (@cto third-table ruling 2026-11-06): the same silent-sibling control as the library arm.
        if (sentinelSilenceResult(reply, "OSC5522 detection reply") !== null) {
          if (ctx.outerCommandLog === true) {
            ctx.write(MUX_OSC5522_ROW.write)
            const fence = await ctx.queryCursorPosition()
            writeMuxOuterControls(ctx)
            return waitingForOuterLog(MUX_OSC5522_ROW, {
              decrqmRaw: reply.raw,
              command: MUX_OSC5522_ROW.write,
              fence,
            })
          }
          const controls = []
          let allSilent = true
          for (const mode of OSC5522_DECRPM_SIBLINGS) {
            const control = await ctx.queryWithSentinelOutcome(`\x1b[?${mode}$p`, decrpmReplyPattern(mode))
            const outcome = osc5522ControlOutcome(control)
            controls.push({ mode, raw: control.raw, outcome })
            // The terminal arm asks every control so the note can count what was actually asked;
            // stopping at the first answer would report silence over a partial list.
            if (outcome !== "fenced-silence") {
              allSilent = false
            }
          }
          return osc5522AfterSiblings("terminal", reply, controls, allSilent)
        }
        const matched = replyFrame(reply) !== null
        const window = readSentinelReply(reply.raw, decrpmReplyPattern(5522))
        const ps = matched ? decrpmPs(window.match?.[1]) : null
        // #48560 slice (c): a mode 5522 the terminal has an answer for (Ps 1 to 4, on time) is read for its clipboard effect.
        // A late reply (`sentinel` set, or the frame after the DA1 answer) is graded by the recognition rule only.
        const onTimeReply = reply.sentinel === undefined && window.kind !== "answered" && window.kind !== "unmatched"
        if (ps && onTimeReply) {
          return liveOsc5522ClipboardEffect(ctx, ps)
        }
        if (ps === 4) return noEffectRoute(ps, 5522, "the answer came too late to try a write")
        return osc5522DetectionResult(reply)
      },
      "query_reply",
    ),
    outerCommands: { branch: MUX_OSC5522_ROW.branch, grade: muxOsc5522Grade },
    libAssertionType: "query_reply",
  },

  // OSC 1 — icon name
  {
    ...probe(
      "extensions.osc1-icon",
      (ctx) => {
        if (typeof ctx.getIconLabel !== "function") {
          const before = ctx.getTitle()
          const report = ctx.backendName === "alacritty" ? reportBeforeTarget(ctx) : undefined
          ctx.feed("\x1b]1;test-icon\x07")
          const after = ctx.getTitle()
          return unhandledOscReportResult(
            ctx,
            "\x1b]1;test-icon\x07",
            notTestedResult(NO_SAME_PATH_CONTROL, { before, after }),
            report,
          )
        }
        const before = { icon: ctx.getIconLabel(), title: ctx.getTitle() }
        const requested = before.icon === "test-icon" ? "test-icon-2" : "test-icon"
        const iconControl =
          before.icon === "terminfo-icon-control" ? "terminfo-icon-control-2" : "terminfo-icon-control"
        const control =
          before.title === "terminfo-title-control" ? "terminfo-title-control-2" : "terminfo-title-control"
        try {
          ctx.feed(`\x1b]0;${iconControl}\x07`)
          const controlledIcon = ctx.getIconLabel()
          if (controlledIcon !== iconControl) {
            return notTestedResult(NO_SAME_PATH_CONTROL, { before, iconControl, controlledIcon })
          }
          ctx.feed(`\x1b]2;${control}\x07`)
          const title = ctx.getTitle()
          if (title !== control) {
            return notTestedResult(NO_SAME_PATH_CONTROL, { before, iconControl, controlledIcon, control, title })
          }
          ctx.feed(`\x1b]1;${requested}\x07`)
          const after = { icon: ctx.getIconLabel(), title: ctx.getTitle() }
          return parserStateResult(
            after.icon === requested && after.title === control,
            "OSC 1 sets the icon name without changing the independently verified window title",
            { before, iconControl, controlledIcon, requested, control, after },
          )
        } finally {
          ctx.feed(`\x1b]0;${before.icon}\x07`)
          ctx.feed(`\x1b]2;${before.title}\x07`)
        }
      },
      () => {
        const note = "No icon-name readback for OSC 1"
        return Promise.resolve<ProbeCallbackResult>({
          pass: false,
          note,
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        })
      },
    ),
    // Four 20 s chrome settles (+1 s shot) + two 5.75 s minimize trips + 2 s controls = 97.7 s.
    wallMs: 120_000,
    libAssertionType: "buffer_state",
  },

  // OSC 4 — color palette query for index 0.
  oscColorQueryProbe("extensions.osc4-palette", 4, 0),

  // OSC 5 — special color query for index 0.
  oscSimpleQueryProbe(
    "extensions.osc5-special-color",
    "\x1b]5;0;?\x07",
    /\x1b\]5;0;rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4}(?:\x07|\x1b\\)/i,
    "Complete OSC 5 index-0 color reply",
    "The OSC 5 query was silent. Whether OSC 5 sets the bold colour remains unmeasured.",
    osc5BoldColourCapture,
  ),

  // OSC 12 — cursor color query
  oscColorQueryProbe("extensions.osc12-cursor-color", 12),

  // OSC 104 — reset color palette
  resetProbe("extensions.osc104-reset-palette", 4, 104, 0),

  // OSC 110 — reset foreground color
  resetProbe("extensions.osc110-reset-fg", 10, 110),

  // OSC 111 — reset background color
  resetProbe("extensions.osc111-reset-bg", 11, 111),

  // OSC 112 — reset cursor color
  resetProbe("extensions.osc112-reset-cursor", 12, 112),

  // OSC 117 — reset highlight background
  highlightResetProbe("extensions.osc117-reset-highlight-bg", 17, 117),

  // OSC 119 — reset highlight foreground
  highlightResetProbe("extensions.osc119-reset-highlight-fg", 19, 119),

  // OSC 17 — highlight background color query
  oscColorQueryProbe("extensions.osc17-highlight-bg", 17),

  // OSC 19 — highlight foreground color query
  oscColorQueryProbe("extensions.osc19-highlight-fg", 19),

  // OSC 22 — pointer shape
  // Logical pointer state is queryable in the library; visible app appearance remains separate.
  {
    ...probe(
      "extensions.osc22-pointer",
      (ctx) => {
        if (ctx.capabilities.extensions.has("mouse-shape") && typeof ctx.getMouseShape === "function") {
          const read = ctx.getMouseShape.bind(ctx)
          const initial = read()
          const controlShape = initial === "text" ? "wait" : "text"
          const secondShape = controlShape === "text" ? "wait" : "text"
          const readings: {
            initial: string
            control?: string
            second?: string
            target?: string
            unknown?: string
            restored?: string
          } = { initial }
          try {
            ctx.feed(`\x1b]22;${controlShape}\x07`)
            readings.control = read()
            ctx.feed(`\x1b]22;${secondShape}\x07`)
            readings.second = read()
            if (readings.control === controlShape && readings.second === secondShape) {
              ctx.feed("\x1b]22;pointer\x07")
              readings.target = read()
              ctx.feed("\x1b]22;terminfo-unknown-shape\x07")
              readings.unknown = read()
            }
          } finally {
            ctx.feed(`\x1b]22;${initial}\x07`)
            readings.restored = read()
          }
          if (
            readings.control !== controlShape ||
            readings.second !== secondShape ||
            readings.target === undefined ||
            readings.unknown !== readings.target ||
            readings.restored !== initial
          ) {
            return notTestedResult(NO_SAME_PATH_CONTROL, { controlShape, secondShape, readings })
          }
          return parserStateResult(
            readings.target === "pointer" ? true : readings.target === secondShape ? false : null,
            "OSC 22 changes logical pointer state after two accepted controls; an unknown name is inert and the initial state is restored",
            { controlShape, secondShape, readings },
          )
        }
        const undecided = () =>
          unhandledOscReportResult(ctx, "\x1b]22;pointer\x07", noSamePathControl("\x1b]22;pointer\x07")(ctx))
        if (ctx.backendName !== "kitty") return undecided()
        const query = OSC22_CURRENT_QUERY
        const read = () => readOsc22Shape(ctx.feedCapture(query))
        const initial = read()
        if (initial.shape === undefined) return notTestedResult(NO_SAME_PATH_CONTROL, { query, initial })
        const controlShape = initial.shape === "text" ? "wait" : "text"
        const controlWrite = `\x1b]22;${controlShape}\x07`
        const targetWrite = "\x1b]22;pointer\x07"
        // Kitty reports its unset shape as "0"; an empty assignment restores that native default.
        const restoreWrite = `\x1b]22;${initial.shape === "0" ? "" : initial.shape}\x07`
        const readings: {
          initial: typeof initial
          control?: typeof initial
          target?: typeof initial
          restored?: typeof initial
        } = { initial }
        try {
          ctx.feed(controlWrite)
          readings.control = read()
          if (readings.control.shape === controlShape) {
            ctx.feed(targetWrite)
            readings.target = read()
          }
        } finally {
          ctx.feed(restoreWrite)
          readings.restored = read()
        }
        const evidence = { query, controlWrite, targetWrite, restoreWrite, readings }
        return osc22QueryResult(controlShape, evidence)
      },
      async (ctx) => {
        if (ctx.mux !== undefined || ctx.outerCommandLog) {
          // Target first, controls second: their arrival after it is what makes a missing target line mean
          // the multiplexer did not forward the target (@cto 33919 condition 3, 33920 condition 2).
          const controlWrite = writeMuxOuterRow(ctx, OSC22_MUX_TARGET_WRITE)
          // The collector's outer command read grades this branch; without it the cell stays open.
          return {
            ...notTestedResult(osc22SilentMultiplexer(), {
              controlWrite,
              targetWrite: OSC22_MUX_TARGET_WRITE,
            }),
            criterionBranch: OSC22_MUX_OUTER_BRANCH,
          }
        }
        if (ctx.macOsc22Pointer) return macOsc22PointerResult(ctx)
        if (ctx.capture && ctx.captureKind !== "text-cells") return osc22PointerAppCapture(ctx)
        const query = OSC22_CURRENT_QUERY
        // Ask the control first: without a passing control a silent shape query cannot say whether the app has no
        // read method or whether nothing was reading this session (@cto 91ec1211).
        const control = await ctx.queryOutcome(OSC22_CONTROL_QUERY, OSC22_CONTROL_REPLY)
        const controlAnswered = OSC22_CONTROL_REPLY.test(control.raw)
        const read = async () => {
          const outcome = await ctx.queryWithSentinelOutcome(query, OSC22_SHAPE_REPLY)
          return { raw: outcome.raw, shape: outcome.match?.[1], reason: outcome.reason }
        }
        const initial = await read()
        if (initial.shape === undefined) {
          // @cto a7fb82cc (#33100): silence on the query form is never Unsupported, and an answered OSC
          // colour query is no control for OSC 22. Each subject says why it stays open.
          const reason =
            ctx.mux === undefined
              ? controlAnswered
                ? OSC22_READ_METHOD_UNAVAILABLE
                : OSC22_NO_CONTROL_REPLY
              : osc22SilentMultiplexer()
          return {
            ...notTestedResult(reason, { control: { raw: control.raw, reason: control.reason }, query, initial }),
            note: `No initial OSC 22 selected-shape reply; control ${controlAnswered ? "answered" : "unanswered"}; shape untouched, visible pointer not read; ${reason}`,
          }
        }
        const controlShape = initial.shape === "text" ? "wait" : "text"
        const controlWrite = `\x1b]22;${controlShape}\x07`
        const targetWrite = "\x1b]22;pointer\x07"
        const restoreWrite = `\x1b]22;${initial.shape === "0" ? "" : initial.shape}\x07`
        const readings: {
          initial: typeof initial
          control?: typeof initial
          target?: typeof initial
          restored?: typeof initial
        } = { initial }
        try {
          ctx.write(controlWrite)
          readings.control = await read()
          if (readings.control.shape === controlShape) {
            ctx.write(targetWrite)
            readings.target = await read()
          }
        } finally {
          ctx.write(restoreWrite)
          readings.restored = await read()
        }
        return osc22QueryResult(
          controlShape,
          { query, controlWrite, targetWrite, restoreWrite, readings },
          "Selected shape reported; visible pointer not read",
        )
      },
      "query_reply",
    ),
    termNeedsDisposable: true,
    outerCommands: { branch: OSC22_MUX_OUTER_BRANCH, grade: osc22MuxGrade },
    libAssertionType: {
      when: (source: Pick<LibProbeSource, "getUnhandledSequences" | "getMouseShape" | "capabilities">) =>
        typeof source.getUnhandledSequences === "function" ||
        (source.capabilities.extensions.has("mouse-shape") && typeof source.getMouseShape === "function"),
      then: ["query_reply", "buffer_state"],
      otherwise: ["query_reply"],
    },
  },

  // Query capabilities first; the owned desktop observer can measure delivery when the query is silent.
  {
    ...probe(
      "extensions.osc99-kitty-notify",
      (ctx) => {
        const id = ctx.randomUUID()
        const sequence = `\x1b]99;i=${id}:p=?;\x1b\\`
        const pattern = osc99Reply(id)
        if (ctx.queryWithSentinelOutcome) {
          return notificationQueryResult(ctx.queryWithSentinelOutcome(sequence, pattern), id)
        }
        const raw = ctx.feedCapture(sequence)
        return notificationQueryResult(rawQueryOutcome(raw, raw.match(pattern)), id, true)
      },
      async (ctx) => {
        const id = sourceRandomUUID(ctx)
        const reply = await ctx.queryWithSentinelOutcome(`\x1b]99;i=${id}:p=?;\x1b\\`, osc99Reply(id))
        // The answer of the terminal around a multiplexer says nothing about the multiplexer (@cpo/term cc77e2e1). A
        // notification does: it either reaches the desktop through it or it doesn't.
        const passedOn = reply.match === null ? null : passedOnReply(ctx, reply)
        if (reply.match && !passedOn) return notificationQueryResult(reply, id)
        if (ctx.withNotificationObserver) return liveNotificationProbe(ctx, "99")
        if (ctx.readCmuxNotifications) return gradeCmuxNotification(await ctx.readCmuxNotifications(), "99")
        if (passedOn) return passedOn
        // cmux keeps its notifications in its own list, which this row cannot read yet (README: OSC 9/99/777).
        if (ctx.backendName === "cmux") {
          return notTestedResult(
            "cmux shows these notifications in its own list, and this test doesn't read that list yet",
            { reply: reply.raw },
          )
        }
        return notificationQueryResult(reply, id)
      },
      "query_reply",
    ),
    libAssertionType: "query_reply",
  },

  // OSC 777 — rxvt-unicode notifications
  {
    ...probe(
      "extensions.osc777-notify",
      (ctx) => {
        // Without a raw OSC 777 reader the grid is the only witness, and it cannot see a notification.
        const readPayloads = ctx.getOsc777Payloads
        // A parsed-toast store keeps no OSC code, so it is checked by single-sequence deltas (@cto 3cc4a3ae).
        if (!readPayloads && ctx.getToasts) {
          const toast = { title: "terminfo-777-toast-title", body: "terminfo-777-toast-body" }
          return parsedToastResult(ctx, ctx.getToasts, {
            label: "OSC 777",
            noToast: "\x1b]777;preexec\x07",
            // OSC 9 carries a body only: the cross control checks the body, whatever title the engine stores.
            cross: {
              write: "\x1b]9;terminfo-777-cross-body\x07",
              matches: (stored) => stored.body === "terminfo-777-cross-body",
            },
            graded: {
              write: `\x1b]777;notify;${toast.title};${toast.body}\x07`,
              matches: (stored) => stored.title === toast.title && stored.body === toast.body,
            },
            expected: `OSC 777 notify adds exactly one parsed toast with title ${toast.title} and body ${toast.body}`,
          })
        }
        if (!readPayloads) {
          const sequence = "\x1b]777;notify;test;body\x07"
          const before = ctx.backendName === "alacritty" ? reportBeforeTarget(ctx) : undefined
          return unhandledOscReportResult(ctx, sequence, noSamePathControl(sequence)(ctx), before)
        }
        const read = () => [...readPayloads.call(ctx)]
        // Grading rule 2: a non-notify control must read back verbatim on this reader before any Unsupported (@cto cd6b67d9).
        const before = read()
        const controlPayload = "terminfo-777-control"
        const controlWrite = `\x1b]777;${controlPayload}\x07`
        ctx.feed(controlWrite)
        const control = read()
        if (JSON.stringify(control) !== JSON.stringify([...before, controlPayload])) {
          // The cell renders notTested.noObservable, so the specific reason rides there (@cto c3da3964).
          return notTestedResult(
            `${NO_SAME_PATH_CONTROL}: OSC 777 control payload not recorded; this reader is not shown to observe the OSC 777 path`,
            { before, control, writes: [controlWrite] },
          )
        }
        // The reader returns every OSC 777 payload; only the notify subcommand is this criterion (@cto 94631c52).
        const notifies = (payloads: readonly string[]) => payloads.filter((payload) => payload.startsWith("notify;"))
        const firstPayload = "notify;terminfo-777-title-A;terminfo-777-body-A"
        const secondPayload = "notify;terminfo-777-title-B;terminfo-777-body-B"
        const writes = [controlWrite, `\x1b]777;${firstPayload}\x07`, `\x1b]777;${secondPayload}\x07`] as const
        ctx.feed(writes[1])
        const first = read()
        ctx.feed(writes[2])
        const second = read()
        const expectedBefore = notifies(control)
        return parserStateResult(
          JSON.stringify(notifies(first)) === JSON.stringify([...expectedBefore, firstPayload]) &&
            JSON.stringify(notifies(second)) === JSON.stringify([...expectedBefore, firstPayload, secondPayload]),
          "OSC 777 notify appends each exact title and body payload in order and preserves earlier payloads",
          { before, control, first, second, writes },
          "Measures the parser OSC 777 sink, not OS notification delivery",
        )
      },
      (ctx) => liveNotificationProbe(ctx, "777"),
      "notification",
    ),
    libAssertionType: "buffer_state",
  },

  // OSC 666 — VTE termprop
  probe(
    "extensions.osc666-termprop",
    noSamePathControl("\x1b]666;test-prop=value\x07"),
    async (ctx) => {
      ctx.write("\x1b[1;1H\x1b[2K")
      ctx.write("\x1b]666;test-prop=value\x07")
      const pos = await ctx.queryCursorPosition()
      return unmeasuredCellResult(pos, "OSC 666 terminal property")
    },
    null,
  ),

  // The report routes own the write and its cleanup. A cursor position never reads context state.
  // A direct Kitty control run opting into TERMINFO_DUMP_COMMANDS=1 still writes the exact mux
  // target plus its end cleanup so Kitty's --dump-commands log records `osc_context ...` without
  // changing the row's verdict.
  probe(
    "extensions.osc3008-context",
    () => notTestedResult("OSC 3008 has no qualified context or command-report reader", {}),
    async (ctx) => {
      if (typeof process !== "undefined" && process.env.TERMINFO_DUMP_COMMANDS === "1") {
        ctx.write("\x1b]3008;start=terminfo-probe;type=command\x07")
        ctx.write("\x1b]3008;end=terminfo-probe\x07")
        await ctx.queryCursorPosition()
      }
      return notTestedResult("OSC 3008 has no qualified context or command-report reader", {})
    },
    null,
  ),

  // OSC 113 — reset pointer fg color
  resetProbe("extensions.osc113-reset-pointer-fg", 13, 113),

  // OSC 114 — reset pointer bg color
  resetProbe("extensions.osc114-reset-pointer-bg", 14, 114),

  // OSC 21 — require the actual foreground reply, never a subsequent CPR. The library arm sets a color first.
  {
    ...queryOnly(
      probe(
        "extensions.osc21-kitty-color",
        kittyForegroundSetAndAsk,
        async (ctx) => {
          const reply = await ctx.queryWithSentinelOutcome(OSC21_FOREGROUND_QUERY, OSC21_REPLY)
          const result = passedOnReply(ctx, reply) ?? kittyForegroundOutcomeResult(reply)
          if (result.observation?.outcome === "supported" && canVerifyColourByPicture(ctx)) {
            const matchedRgb = /rgb:[0-9a-f]{1,4}\/[0-9a-f]{1,4}\/[0-9a-f]{1,4}/i.exec(reply.match?.[0] ?? "")?.[0]
            return colorSetupAppCapture(
              ctx,
              "extensions.osc21-kitty-color",
              21,
              110,
              "\x1b]110\x07",
              result,
              false,
              undefined,
              { mode: "set", ...(matchedRgb && { restoreColor: matchedRgb }) },
            )
          }
          return result
        },
        "query_reply",
      ),
    ),
    libAssertionType: "query_reply",
  },

  // OSC 30001 — Kitty color stack push
  {
    ...probe(
      "extensions.osc30001-color-stack-push",
      colorStackProbe(colorPush),
      (ctx) => colorStackTermProbe(ctx, "push"),
      "query_reply",
    ),
    wallMs: 90_000,
    termNeedsGeometry: true,
    libHostRecipes: [{ recipe: "color-request", query: foregroundQuery, missing: ["foreground-rgb"] }],
  },

  // OSC 30101 — Kitty color stack pop
  {
    ...probe(
      "extensions.osc30101-color-stack-pop",
      colorStackProbe(colorPop),
      (ctx) => colorStackTermProbe(ctx, "pop"),
      "query_reply",
    ),
    wallMs: 90_000,
    termNeedsGeometry: true,
    libHostRecipes: [{ recipe: "color-request", query: foregroundQuery, missing: ["foreground-rgb"] }],
  },

  // OSC 176 — foot Wayland app-id
  probe(
    "extensions.osc176-app-id",
    noSamePathControl("\x1b]176;terminfo-test\x07"),
    async (ctx) => {
      ctx.write("\x1b[1;1H\x1b[2K")
      ctx.write("\x1b]176;terminfo-test\x07")
      const pos = await ctx.queryCursorPosition()
      return unmeasuredCellResult(pos, "OSC 176 Wayland app-id")
    },
    null,
  ),

  // OSC 555 — foot screen flash (visual bell)
  {
    ...probe(
      "extensions.osc555-flash",
      noSamePathControl("\x1b]555\x07"),
      (ctx) => wholeWindowOscAppCapture(ctx, "flash"),
      null,
    ),
    termNeedsGeometry: true,
  },

  // OSC 440 — mintty audio sound
  probe(
    "extensions.osc440-audio",
    noSamePathControl("\x1b]440;bell.wav\x07"),
    async (ctx) => {
      if (ctx.macOsc440Audio) {
        return macOsc440AudioResult(ctx, async () => {
          ctx.write("\x1b[1;1H\x1b[2K")
          ctx.write("\x1b]440;bell.wav\x07")
          const pos = await ctx.queryCursorPosition()
          return unmeasuredCellResult(pos, "OSC 440 audio playback")
        })
      }
      ctx.write("\x1b[1;1H\x1b[2K")
      ctx.write("\x1b]440;bell.wav\x07")
      const pos = await ctx.queryCursorPosition()
      return unmeasuredCellResult(pos, "OSC 440 audio playback")
    },
    null,
  ),

  // OSC 7770 — mintty font size query/set
  oscSimpleQueryProbe(
    "extensions.osc7770-font-size",
    "\x1b]7770;?\x07",
    /\x1b\]7770;[0-9]+(?:\x07|\x1b\\)/,
    "Complete OSC 7770 font-size reply",
  ),

  // OSC 7777 — mintty font + window size (zoom)
  oscSimpleQueryProbe(
    "extensions.osc7777-font-window-size",
    "\x1b]7777;?\x07",
    /\x1b\]7777;[0-9]+(?:\x07|\x1b\\)/,
    "Complete OSC 7777 window-size reply",
  ),

  // OSC 701 — rxvt-unicode locale query/set
  oscSimpleQueryProbe(
    "extensions.osc701-locale",
    "\x1b]701;?\x07",
    /\x1b\]701;[A-Za-z0-9_.-]+(?:\x07|\x1b\\)/,
    "Complete OSC 701 locale reply",
  ),

  // OSC 702 — rxvt-unicode version query
  oscSimpleQueryProbe(
    "extensions.osc702-version",
    "\x1b]702;?\x07",
    /\x1b\]702;[A-Za-z0-9_.-]+;[A-Za-z0-9_.-]+;[0-9]+;[0-9]+(?:\x07|\x1b\\)/,
    "Complete OSC 702 version reply",
  ),

  // OSC 710 — rxvt-unicode set normal font
  {
    ...probe("extensions.osc710-font-normal", noSamePathControl("\x1b]710;monospace\x07"), fontMessageApp),
    termNeedsGeometry: true,
  },

  // OSC 720 — rxvt-unicode scroll view up
  {
    ...probe("extensions.osc720-scroll-up", osc720ScrollProbe(), async (ctx) => {
      try {
        return await osc720ScrollUpApp(ctx)
      } catch (error) {
        return unavailableScrollbackReading(error)
      }
    }),
    outerCommands: { branch: MUX_OSC720_ROW.branch, grade: muxOsc720Grade },
    libAssertionType: "buffer_state",
    termNeedsGeometry: true,
  },

  // OSC 776 — rxvt-unicode cell size report. rxvt-unicode 9.32 command.C:3473 treats the OSC as a query only when the
  // parameter is exactly "?" (`query = str[0] == '?' && !str[1]`); a bare `ESC ]776` is a set and answers nothing. The
  // reply is `776;<width>;<height>;<base>` (command.C:3641, URxvt_cellinfo).
  oscSimpleQueryProbe(
    "extensions.osc776-cell-size",
    "\x1b]776;?\x07",
    /\x1b\]776;[1-9][0-9]*;[1-9][0-9]*;[0-9]+(?:\x07|\x1b\\)/,
    "Complete OSC 776 cell-size reply with positive width and height",
  ),

  // Sixel support advertised in DA1 response (attribute 4)
  {
    ...queryOnly(
      probe(
        "extensions.sixel-da1",
        (ctx) => {
          const raw = ctx.feedCapture("\x1b[c")
          return decidedOn({ read: raw }, sixelDa1Result(raw, sixelDa1Reply.exec(raw)?.[0] ?? null))
        },
        async (ctx) => {
          const reply = await ctx.queryOutcome("\x1b[c", sixelDa1Reply)
          const frame = reply.reason === "reply" ? (reply.match?.[0] ?? null) : null
          return decidedOn({ read: reply }, sixelDa1Result(reply.raw, frame))
        },
        "query_reply",
      ),
    ),
    libAssertionType: "query_reply",
  },

  // XTSMGRAPHICS item 2 reads current Sixel geometry in pixels; item 1 is only color registers.
  {
    ...queryOnly(
      probe(
        "extensions.sixel-geometry-report",
        (ctx) => {
          const reply = ctx.queryWithSentinelOutcome?.(SIXEL_GEOMETRY_QUERY, SIXEL_GEOMETRY_REPLY)
          const raw = reply ? reply.raw : ctx.feedCapture(SIXEL_GEOMETRY_QUERY)
          const frame = reply ? replyFrame(reply) : (SIXEL_GEOMETRY_REPLY.exec(raw)?.[0] ?? null)
          const da1 = frame && SIXEL_GEOMETRY_REFUSED.test(frame) ? ctx.feedCapture("\x1b[c") : undefined
          return sixelGeometryResult(raw, frame, reply?.sentinel, da1)
        },
        async (ctx) => {
          const reply = await ctx.queryWithSentinelOutcome(SIXEL_GEOMETRY_QUERY, SIXEL_GEOMETRY_REPLY, 1000)
          const passedOn = passedOnReply(ctx, reply)
          if (passedOn) return passedOn
          const frame = replyFrame(reply)
          const da1 =
            frame && SIXEL_GEOMETRY_REFUSED.test(frame)
              ? (await ctx.queryOutcome("\x1b[c", sixelDa1Reply)).raw
              : undefined
          return sixelGeometryResult(reply.raw, frame, reply.sentinel, da1)
        },
        "query_reply",
      ),
    ),
    libAssertionType: "query_reply",
  },

  // OSC 7577 program resume (#38699)
  ...programResumeProbes,

  // OSC 7501 program status (#38743)
  ...programStatusProbes,
]

const MUX_OUTER_LOG_ROWS_WITHOUT_PROGRESS = Object.fromEntries(
  Object.entries(MUX_OUTER_LOG_ROWS).filter(([id]) => id !== "extensions.osc9-progress"),
)

export const extensionsProbes: ProbeDefinition[] = extensionDefinitions
  .map(withAppSemanticObservation)
  .map(withConsoleFacts)
  .map(withMuxOuterRows(MUX_OUTER_ROWS, (ctx) => ctx.mux === "tmux" || ctx.mux === "screen"))
  .map(withMuxOuterRows(MUX_OUTER_LOG_ROWS_WITHOUT_PROGRESS, (ctx) => ctx.outerCommandLog === true))
  .map(withMuxTitleRows)
  .map(withScreenKittyLogRows)
  .map(withMuxControlledKittyLogRows)

// Operator D2 / CTO Nov 5 11:16: these exact feeds and normalized codes were
// measured on the audited real addon. Delivery effects and OSC52 read are not negatives.
const VT100_RUST_D2_NEGATIVES: Readonly<Record<string, Parameters<typeof unhandledSequenceVerdict>[1]>> = {
  "cursor.position-report": { feed: "\u001b[6n", code: { kind: "csi", code: "6n" } },
  "device.decrpm": { feed: "\u001b[?7$p", code: { kind: "csi", code: "?$7p" } },
  "device.dsr-996-color-scheme": { feed: "\u001b[?996n", code: { kind: "csi", code: "?996n" } },
  "device.primary-da": { feed: "\u001b[c", code: { kind: "csi", code: "0c" } },
  "device.secondary-da": { feed: "\u001b[>c", code: { kind: "csi", code: ">0c" } },
  "device.status-report": { feed: "\u001b[5n", code: { kind: "csi", code: "5n" } },
  "device.tertiary-da": { feed: "\u001b[=c", code: { kind: "csi", code: "=0c" } },
  "device.xtreportcolors": { feed: "\u001b[#R", code: { kind: "csi", code: "#0R" } },
  "device.xtversion": { feed: "\u001b[>0q", code: { kind: "csi", code: ">0q" } },
  "device.xtwinops-14": { feed: "\u001b[14t", code: { kind: "csi", code: "14t" } },
  "device.xtwinops-16": { feed: "\u001b[16t", code: { kind: "csi", code: "16t" } },
  "device.xtwinops-18": { feed: "\u001b[18t", code: { kind: "csi", code: "18t" } },
  "device.xtwinops-20": { feed: "\u001b[20t", code: { kind: "csi", code: "20t" } },
  "device.xtwinops-21": { feed: "\u001b[21t", code: { kind: "csi", code: "21t" } },
  "editing.decrqcra": { feed: "\u001b[1;1;1;1;1;5*y", code: { kind: "csi", code: "*1;1;1;1;1;5y" } },
  "extensions.sixel-da1": { feed: "\u001b[c", code: { kind: "csi", code: "0c" } },
  "extensions.sixel-geometry-report": { feed: "\u001b[?2;1;0S", code: { kind: "csi", code: "?2;1;0S" } },
  "modes.decsscls": { feed: "\u001b[9 p", code: { kind: "csi", code: " 9p" } },
  "modes.alt-scroll-1007": { feed: "\u001b[?1007h", code: { kind: "csi", code: "?1007h" } },
  "modes.color-scheme-reporting": { feed: "\u001b[?2031h", code: { kind: "csi", code: "?2031h" } },
  "modes.decsclm": { feed: "\u001b[?4h", code: { kind: "csi", code: "?4h" } },
  "modes.reverse-video": { feed: "\u001b[?5h", code: { kind: "csi", code: "?5h" } },
  "modes.synchronized-output": { feed: "\u001b[?2026h", code: { kind: "csi", code: "?2026h" } },
  "modes.xtpushcolors": { feed: "\u001b[#P", code: { kind: "csi", code: "#0P" } },
  "modes.xtpopcolors": { feed: "\u001b[#Q", code: { kind: "csi", code: "#0Q" } },
  "modes.xtrestore": { feed: "\u001b[?7r", code: { kind: "csi", code: "?7r" } },
  "modes.xtsave": { feed: "\u001b[?7s", code: { kind: "csi", code: "?7s" } },
  "modes.focus-tracking": { feed: "\u001b[?1004h", code: { kind: "csi", code: "?1004h" } },
  "extensions.osc10-fg-color": { feed: "\u001b]10;?\u0007", code: { kind: "osc", code: "10" } },
  "extensions.osc11-bg-color": { feed: "\u001b]11;?\u0007", code: { kind: "osc", code: "11" } },
  "extensions.osc12-cursor-color": { feed: "\u001b]12;?\u0007", code: { kind: "osc", code: "12" } },
  "extensions.osc1337-capabilities": { feed: "\u001b]1337;Capabilities\u0007", code: { kind: "osc", code: "1337" } },
  "extensions.osc1337-cellsize": { feed: "\u001b]1337;ReportCellSize\u0007", code: { kind: "osc", code: "1337" } },
  "extensions.osc17-highlight-bg": { feed: "\u001b]17;?\u0007", code: { kind: "osc", code: "17" } },
  "extensions.osc19-highlight-fg": { feed: "\u001b]19;?\u0007", code: { kind: "osc", code: "19" } },
  "extensions.osc21-kitty-color": { feed: "\u001b]21;foreground=?\u001b\\", code: { kind: "osc", code: "21" } },
  "extensions.osc4-palette": { feed: "\u001b]4;0;?\u0007", code: { kind: "osc", code: "4" } },
  "extensions.osc5-special-color": { feed: "\u001b]5;0;?\u0007", code: { kind: "osc", code: "5" } },
  "extensions.osc701-locale": { feed: "\u001b]701;?\u0007", code: { kind: "osc", code: "701" } },
  "extensions.osc702-version": { feed: "\u001b]702;?\u0007", code: { kind: "osc", code: "702" } },
  "extensions.osc7501-query": { feed: "\u001b]7501;?\u001b\\", code: { kind: "osc", code: "7501" } },
  "extensions.osc776-cell-size": { feed: "\u001b]776;?\u0007", code: { kind: "osc", code: "776" } },
  "extensions.osc7770-font-size": { feed: "\u001b]7770;?\u0007", code: { kind: "osc", code: "7770" } },
  "extensions.osc7777-font-window-size": { feed: "\u001b]7777;?\u0007", code: { kind: "osc", code: "7777" } },
  "extensions.osc99-kitty-notify": { feed: "\u001b]99;i=dev4-census:p=?;\u001b\\", code: { kind: "osc", code: "99" } },
  // @cto routes ruling 947dcd40, slice A. Own probe payloads; the SGR 1 control passes where `?7l` cannot.
  "editing.decsace": { feed: "\u001b[2*x", code: { kind: "csi", code: "*2x" } },
  // #48560 (@cto da06f1c1): this library answers no mode question at all, so the test sends the OSC 5522
  // command itself; the library reports that command as unhandled, and the mode question is never the decider.
  "extensions.osc5522-clipboard": {
    feed: "\u001b]5522;type=write;dGVybWluZm8=\u001b\\",
    code: { kind: "osc", code: "5522" },
  },
  "extensions.kitty-keyboard": { feed: "\u001b[>1u", code: { kind: "csi", code: ">1u" } },
  "extensions.kitty-keyboard.disambiguate": { feed: "\u001b[>1u", code: { kind: "csi", code: ">1u" } },
  "extensions.kitty-keyboard.report-events": { feed: "\u001b[>3u", code: { kind: "csi", code: ">3u" } },
  "extensions.kitty-keyboard.report-alternate": { feed: "\u001b[>5u", code: { kind: "csi", code: ">5u" } },
  "extensions.kitty-keyboard.report-all-keys": { feed: "\u001b[>9u", code: { kind: "csi", code: ">9u" } },
  "extensions.kitty-keyboard.report-text": { feed: "\u001b[>25u", code: { kind: "csi", code: ">25u" } },
  // #45888: the probe asks Kitty's flags push and then xterm's own pair, and the library reports all three.
  "input.csi-u": {
    feed: "\u001b[>1u\u001b[>4;1f\u001b[>4;2m",
    codes: [
      { kind: "csi", code: ">1u" },
      { kind: "csi", code: ">4;1f" },
      { kind: "csi", code: ">4;2m" },
    ],
  },
  // #34529 Piece 128 C9 & C16: vt100-rust reports >4;2m and >4;3m unhandled; alacritty reports >4;3m unhandled.
  "input.modify-other-keys": { feed: "\u001b[>4;2m", code: { kind: "csi", code: ">4;2m" } },
  "input.modify-other-keys-3": { feed: "\u001b[>4;3m", code: { kind: "csi", code: ">4;3m" } },
  "input.pixel-mouse": { feed: "\u001b[?1016h", code: { kind: "csi", code: "?1016h" } },
  "input.urxvt-mouse": { feed: "\u001b[?1015h", code: { kind: "csi", code: "?1015h" } },
  "input.kitty-click-events": { feed: "\u001b]133;A;click_events=1\u0007", code: { kind: "osc", code: "133" } },
}

// Operator D2, exact alacritty_terminal 0.26.0 / VTE 0.15.0 API read:
// The audited dispatcher and event API expose no criterion-bearing state for these sequences.
const ALACRITTY_D2_ABSENCES: Readonly<Record<string, string>> = {
  "extensions.osc0-icon-title":
    "Alacritty alacritty_terminal 0.26.0 stores the OSC 0 title but keeps no icon label, so no public icon state, reply or typed event exists.",
  "extensions.osc1-icon":
    "Alacritty alacritty_terminal 0.26.0 sends OSC 1 to a debug log and keeps no icon label, so no public state, reply or typed event exists.",
  "extensions.osc22-pointer":
    "Alacritty alacritty_terminal 0.26.0 sends OSC 22 to an empty default method, so no public pointer state, reply or typed event exists.",
  "extensions.osc633-p":
    "Alacritty alacritty_terminal 0.26.0 sends OSC 633 P to a debug log, so no public property state, reply or typed event exists.",
  "editing.decsace": "CSI Ps * x (DECSACE) attribute-change extent",
  "modes.decsscls": "CSI 9 SP p (DECSSCLS) scroll-speed state",
  // CTO b6a3c019: blink is handled and dropped, so this entry states its own cause and renders verbatim.
  "sgr.blink":
    "Alacritty alacritty_terminal 0.26.0 handles blink by writing a debug line and keeps no blink flag, so no public state, reply or typed event exists.",
  "extensions.osc9-progress": "OSC 9;4 progress state",
  "input.kitty-click-events": "OSC 133 click-events prompt state (mouse encoding is supplied by Termless)",
  "extensions.osc777-notify": "OSC 777 notification payloads",
  "extensions.osc133-a": "OSC 133 prompt starts",
  "extensions.osc133-b": "OSC 133 command starts",
  "extensions.osc133-c": "OSC 133 output starts",
  "extensions.osc133-d": "OSC 133 command completion",
  "extensions.osc133-p": "OSC 133 prompt markers",
  "extensions.semantic-prompts": "semantic prompt lifecycle",
  "extensions.osc633-a": "OSC 633 prompt starts",
  "extensions.osc633-b": "OSC 633 command starts",
  "extensions.osc633-c": "OSC 633 output starts",
  "extensions.osc633-d": "OSC 633 command completion",
  "extensions.osc633-e": "OSC 633 command lines",
  "extensions.osc-633-vscode": "OSC 633 shell integration",
  "extensions.osc113-reset-pointer-fg": "OSC 113 pointer foreground reset",
  "extensions.osc114-reset-pointer-bg": "OSC 114 pointer background reset",
  "extensions.osc117-reset-highlight-bg": "OSC 117 highlight background reset",
  "extensions.osc119-reset-highlight-fg": "OSC 119 highlight foreground reset",
  "extensions.osc176-app-id": "OSC 176 application identity",
  "extensions.osc3008-context": "OSC 3008 context tags",
  "extensions.osc440-audio": "OSC 440 audio effects",
  "extensions.osc555-flash": "OSC 555 flash effects",
  "extensions.osc666-termprop": "OSC 666 terminal properties",
  "extensions.osc710-font-normal": "OSC 710 font selection",
}

const ALACRITTY_015_REPORTABLE_ROWS: ReadonlySet<string> = new Set([
  "extensions.osc1-icon",
  "extensions.osc7-cwd",
  "extensions.notifications",
  "extensions.osc9-progress",
  "extensions.osc777-notify",
  "extensions.osc133-a",
  "extensions.osc133-b",
  "extensions.osc133-c",
  "extensions.osc133-d",
  "extensions.osc133-p",
  "extensions.semantic-prompts",
  "extensions.osc633-a",
  "extensions.osc633-b",
  "extensions.osc633-c",
  "extensions.osc633-d",
  "extensions.osc633-e",
  "extensions.osc-633-vscode",
  "extensions.osc633-p",
  "input.kitty-click-events",
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc117-reset-highlight-bg",
  "extensions.osc119-reset-highlight-fg",
  "extensions.osc176-app-id",
  "extensions.osc3008-context",
  "extensions.osc440-audio",
  "extensions.osc555-flash",
  "extensions.osc666-termprop",
  "extensions.osc710-font-normal",
])

const ALACRITTY_015_REPORT_UNREAD = "The library can report this since 0.15.0; our adapter doesn't read it yet."

const ALACRITTY_015_LOGGED_ROWS: ReadonlySet<string> = new Set(["editing.decsace", "modes.decsscls", "sgr.blink"])

const ALACRITTY_015_LOG_UNREAD = "The library logs this as unhandled; our adapter doesn't read that message yet."

function adapterVersionAtLeast(version: string, major: number, minor: number): boolean {
  const match = /^(\d+)\.(\d+)\./.exec(version)
  if (!match) return false
  const parsedMajor = Number(match[1])
  const parsedMinor = Number(match[2])
  return parsedMajor > major || (parsedMajor === major && parsedMinor >= minor)
}

function alacrittyUnreadReportResult(
  ctx: LibProbeSource,
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
  id: string,
): ProbeCallbackResult | undefined {
  const adapterVersion = ctx.runtimeIdentity?.adapterVersion
  const reason = ALACRITTY_015_REPORTABLE_ROWS.has(id)
    ? ALACRITTY_015_REPORT_UNREAD
    : ALACRITTY_015_LOGGED_ROWS.has(id)
      ? ALACRITTY_015_LOG_UNREAD
      : undefined
  if (
    reason === undefined ||
    ctx.backendName !== "alacritty" ||
    typeof ctx.getUnhandledSequences === "function" ||
    !hasAuditedOscInterfaceAbsence(ctx, "osc-absence") ||
    adapterVersion === undefined ||
    !adapterVersionAtLeast(adapterVersion, 0, 15)
  ) {
    return undefined
  }
  const result = lib(ctx)
  if (reportsDecidedOutcome(result) || isDeclaredUntestable(result)) return result
  const unread = notTestedResult(reason, {
    backend: ctx.backendName,
    featureId: id,
    runtimeIdentity: evidenceRuntimeIdentity(ctx.runtimeIdentity),
  })
  return result.hostRecipeCauses ? { ...unread, hostRecipeCauses: result.hostRecipeCauses } : unread
}

// NR-H library-job declarations retain their separately reviewed xterm parser-hook reasons.
// The tap sees known and unknown commands alike, so neither "it hands it over" nor "it doesn't know it" is measured.
const TAP_SHOWS_NO_DIFFERENCE =
  "Untestable (no way to tell): the library gives no sign whether it knows this command; its hook receives known and unknown commands alike."
const OSC_PASS_THROUGH_DECLARATIONS: Readonly<
  Record<string, string | { readonly backend: string; readonly reason: string }>
> = {
  // xterm.js's own log now decides what it names (XTERM_LOGGED); this table is for an adapter that reads no log.
  // NC-R3b: the generic parser tap cannot distinguish an implemented pointer feature.
  "extensions.osc22-pointer": {
    backend: "xterm",
    reason:
      "Untestable (no way to tell): xterm.js 6.0.0 registers no OSC 22 handler; its only hook is a parser tap that fires for handled and unknown sequences alike.",
  },
  "editing.decsace": {
    backend: "xterm",
    reason: TAP_SHOWS_NO_DIFFERENCE,
  },
  // xterm.js 6.0.0 registers only " " A and " " q for the " " intermediate, so CSI 9 SP p takes the same tap.
  "modes.decsscls": {
    backend: "xterm",
    reason: TAP_SHOWS_NO_DIFFERENCE,
  },
  "extensions.osc9-progress": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc133-a": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc133-b": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc133-c": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc133-d": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc133-p": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.semantic-prompts": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc633-a": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc633-b": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc633-c": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc633-d": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc633-e": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
  "extensions.osc-633-vscode": { backend: "xterm", reason: TAP_SHOWS_NO_DIFFERENCE },
}

const OSC3008_CONTEXT_START = "3008;start=terminfo-probe;type=command"
const OSC3008_REPORT_TARGET = {
  code: { kind: "osc", code: "3008" } as const,
  feed: `\x1b]${OSC3008_CONTEXT_START}\x1b\\`,
  cleanup: "\x1b]3008;end=terminfo-probe\x1b\\",
}

// The default is the library's job. Phase 1 assigns ten commands to the app;
// the OSC 52 follow-on assigns clipboard/write only on the audited xterm route.
const APP_JOB_OSCS: Readonly<Record<string, string>> = {
  "extensions.osc52-clipboard": "52;c;dGVybWluZm8=",
  "extensions.osc52-write": "52;c;dGVybWluZm8=",
  "extensions.notifications": "9;terminfo-notification",
  "extensions.osc777-notify": "777;notify;terminfo-title;terminfo-body",
  "extensions.osc7-cwd": "7;file://localhost/terminfo-cwd",
  "extensions.osc633-p": "633;P;Cwd=/terminfo-cwd",
  "extensions.osc176-app-id": "176;terminfo-test",
  "extensions.osc3008-context": OSC3008_CONTEXT_START,
  "extensions.osc440-audio": "440;bell.wav",
  "extensions.osc555-flash": "555",
  "extensions.osc666-termprop": "666;test-prop=value",
  "extensions.osc710-font-normal": "710;monospace",
}

const LIBRARY_OSC_HOOKS: Readonly<
  Record<
    string,
    {
      readonly kind: "report" | "tap" | "typed" | "none"
      readonly typed?: readonly string[]
      readonly handoff?: string
    }
  >
> = {
  libvterm: { kind: "report" },
  "vt100-rust": { kind: "report" },
  xterm: { kind: "tap" },
  vterm: { kind: "tap", typed: ["extensions.notifications", "extensions.osc7-cwd", "extensions.osc633-p"] },
  ghostty: { kind: "typed" },
  "ghostty-native": { kind: "typed" },
  wezterm: { kind: "typed" },
  kitty: { kind: "typed", handoff: "extensions.osc3008-context" },
  vt100: { kind: "none" },
  vt220: { kind: "none" },
  alacritty: { kind: "none" },
}

/** Only generic handoffs use this rule; typed stores and library-job reports keep their existing paths. */
function appJobHandoff(
  ctx: LibProbeSource,
  featureId: string,
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
): ProbeCallbackResult | undefined {
  if (
    (featureId === "extensions.osc52-clipboard" || featureId === "extensions.osc52-write") &&
    ctx.backendName !== "xterm"
  ) {
    return undefined
  }
  const target = APP_JOB_OSCS[featureId]
  const hook = LIBRARY_OSC_HOOKS[ctx.backendName]
  if (
    !target ||
    !hook ||
    hook.kind === "none" ||
    (hook.kind === "typed" && hook.handoff !== featureId) ||
    hook.typed?.includes(featureId)
  ) {
    return undefined
  }
  const state = { featureId, backend: ctx.backendName, runtimeIdentity: evidenceRuntimeIdentity(ctx.runtimeIdentity) }
  if (hook.kind === "typed") {
    // H-4's typed OSC 3008 callback hands off text that this exact bridge does not keep.
    return declaredD2InterfaceAbsence(
      ctx,
      lib,
      featureId,
      APP_JOB_OSCS,
      "kitty",
      "host-effect-h4",
      undefined,
      () =>
        "Kitty hands the OSC 3008 text to the app; our bridge does not keep it and exposes no context effect to read.",
      { genericReportIsObservable: false },
    )
  }
  if (hook.kind === "tap") {
    if (!hasAuditedOscInterfaceAbsence(ctx, "osc-tap")) {
      return notTestedResult("Generic OSC tap: this engine identity has no passed-to-the-app declaration", state)
    }
    // Its clipboard lives in an add-on: the same words as the read's (library-app-rows.ts).
    return declaredUntestableResult(
      featureId === "extensions.osc52-clipboard" || featureId === "extensions.osc52-write"
        ? XTERM_NO_CLIPBOARD
        : TAP_SHOWS_NO_DIFFERENCE,
      state,
    )
  }
  const control = {
    feed: `\x1b]2;${UNHANDLED_OSC_CONTROL_TITLE}\x07`,
    applied: () => ctx.getTitle() === UNHANDLED_OSC_CONTROL_TITLE,
  }
  // Keep the existing report reader. Both this command and a made-up command must be reported,
  // while the handled title command applies without adding an entry in this same cell's run.
  const reported = unhandledSequenceVerdict(
    ctx,
    featureId === "extensions.osc3008-context"
      ? OSC3008_REPORT_TARGET
      : { feed: `\x1b]${target}\x07`, code: { kind: "osc", code: target.replace(/;.*/, "") } },
    control,
    state,
  )
  if (!reported) {
    return notTestedResult(
      "Generic OSC report: the command, made-up OSC and handled title controls did not qualify in this run",
      state,
    )
  }
  // The library has the same word for this command as for a made-up one: it doesn't know it (@cto 38ce2aac).
  return reported
}

const VT100_RUST_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "device.decrqss":
    "vt100 0.16.2 exposes Parser, Screen and Callbacks, but no public DCS callback, response writer or device.decrqss result state",
  "device.xtgettcap":
    "vt100 0.16.2 exposes Parser, Screen and Callbacks, but no public DCS callback, response writer or device.xtgettcap result state",
  "device.xtgetxres":
    "vt100 0.16.2 exposes Parser, Screen and Callbacks, but no public DCS callback, response writer or device.xtgetxres result state",
  "extensions.kitty-graphics":
    "vt100 0.16.2 exposes Parser, Screen and Callbacks, but no public APC callback, graphics store or Kitty graphics reply writer",
  "extensions.kitty-graphics.display":
    "vt100 0.16.2 exposes Parser, Screen and Callbacks, but no public APC callback, graphics store or Kitty graphics reply writer",
  "extensions.kitty-graphics.transmit":
    "vt100 0.16.2 exposes Parser, Screen and Callbacks, but no public APC callback, graphics store or Kitty graphics reply writer",
}

// #44173: vt100's vte DCS defaults are empty, and APC stays in the VTE string state.
const VT100_RUST_0181_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "device.decrqss": "vt100 0.18.1 uses empty DCS callbacks and exposes no DECRQSS reply or state reader.",
  "device.xtgettcap": "vt100 0.18.1 uses empty DCS callbacks and exposes no XTGETTCAP reply or state reader.",
  "device.xtgetxres": "vt100 0.18.1 uses empty DCS callbacks and exposes no XTGETXRES reply or state reader.",
  "extensions.kitty-graphics":
    "vt100 0.18.1 exposes no APC callback, and the Termless adapter has no Kitty graphics reader or reply.",
  "extensions.kitty-graphics.display":
    "vt100 0.18.1 exposes no APC callback, and the Termless adapter has no image or placement reader.",
  "extensions.kitty-graphics.transmit":
    "vt100 0.18.1 exposes no APC callback, and the Termless adapter has no image or reply reader.",
}

const VTERM_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "modes.decsscls":
    "vterm.js exposes Screen, Snapshot and TerminalModes, but no public DECSSCLS scroll-speed state, getter or unhandled-sequence report",
  "extensions.osc22-pointer":
    "vterm.js exposes pointerFgColor and pointerBgColor on Snapshot, but no public OSC 22 pointer-shape state, query reply or unhandled-sequence report",
  "extensions.osc133-d":
    "vterm.js exposes prompt, command and output start coordinates in getSemanticZones(), but no public OSC 133;D command-end state or exit status; the payload reaches only the generic parser tap, which cannot observe state application",
  "extensions.osc633-d":
    "vterm.js exposes prompt, command and output start coordinates in getSemanticZones(), but no public OSC 633;D command-end state or exit status; the payload reaches only the generic parser tap, which cannot observe state application",
  "extensions.osc633-e":
    "vterm.js exposes prompt, command and output start coordinates in getSemanticZones(), but no public OSC 633;E command-line or nonce state; the payload reaches only the generic parser tap, which cannot observe state application",
  "extensions.semantic-prompts":
    "vterm.js exposes prompt, command and output start coordinates in getSemanticZones(), but no public OSC 133;D command-end state for the full semantic-prompt lifecycle; the payload reaches only the generic parser tap, which cannot observe state application",
  "extensions.osc-633-vscode":
    "vterm.js exposes prompt, command and output start coordinates in getSemanticZones(), but no public OSC 633;D/E command-end or command-line state for the full VS Code shell-integration lifecycle; these payloads reach only the generic parser tap, which cannot observe state application",
  "input.kitty-click-events":
    "vterm.js drops OSC 133;A click_events parameters in getSemanticZones() and exports no mouse-event encoder; the adapter's encodeMouse is Termless's encodeMouseReport",
}

// CTO 8be19f1f: five libraries expose no public image path, so their Kitty display and transmit
// cells are "no way" at exact identity. Each map names one library's own public surface, because a
// shared string would attribute one library's absence to another. libvterm is absent on purpose: its
// APC hook is public, so it is reader R1, and vterm decides its rows by the refusal reading instead.
const ALACRITTY_IMAGE_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "extensions.kitty-graphics.display":
    "alacritty_terminal 0.26.0 exposes Grid, Term and vte with the event, grid, term, tty and vi_mode modules, but no public APC callback, graphics store or Kitty graphics reply writer",
}

const XTERM_IMAGE_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "extensions.kitty-graphics.display":
    "@xterm/headless 6.0.0 exposes Terminal with the IBuffer and ITerminalOptions typings, but its parser documentation states that APC, PM and SOS are not supported, and it exposes no image store, APC handler or Kitty graphics reply writer",
}

const GHOSTTY_WEB_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "extensions.osc133-a":
    "ghostty-web 0.4.0 exposes no public OSC 133 prompt-start state, semantic-mark reader or report",
  "extensions.osc133-b":
    "ghostty-web 0.4.0 exposes no public OSC 133 input-start state, semantic-mark reader or report",
  "extensions.osc133-c":
    "ghostty-web 0.4.0 exposes no public OSC 133 output-start state, semantic-mark reader or report",
  "extensions.osc133-d": "ghostty-web 0.4.0 exposes no public OSC 133 command-end state, exit status or report",
  "extensions.semantic-prompts":
    "ghostty-web 0.4.0 exposes no public prompt, output or command-end semantic state or report for the shell lifecycle",
  "extensions.osc0-icon-title":
    "ghostty-web 0.4.0 keeps the window title but no icon label, so the icon half of OSC 0 has no public state, reply or report",
  "extensions.osc1-icon": "ghostty-web 0.4.0 ignores OSC 1 and exposes no icon-label state, reply or report",
  "extensions.osc22-pointer": "ghostty-web 0.4.0 exposes no public OSC 22 pointer-shape state, reply or report",
  "extensions.osc52-clipboard":
    "ghostty-web 0.4.0 exposes no clipboard state export, callback hook or query reply for the OSC 52 round trip",
  "extensions.osc52-write":
    "ghostty-web 0.4.0 parses OSC 52 but its package handler drops the request because WASM has no clipboard; the app owns clipboard writes",
  "extensions.kitty-graphics.display":
    "ghostty-web 0.4.0 exposes Ghostty, GhosttyTerminal and CanvasRenderer, and its only Kitty surface is setKittyFlags with KittyKeyFlags, the keyboard protocol; its WebAssembly export interface carries no image, sixel or graphics entry, so it has no public image store or APC callback",
}

const GHOSTTY_NATIVE_MOUSE_READER_ROWS = [
  "input.button-event-mouse",
  "input.pixel-mouse",
  "input.x10-mouse",
  "input.xtest-click",
  "input.xtest-wheel",
  "input.urxvt-mouse",
]

const GHOSTTY_NATIVE_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "extensions.kitty-graphics.display":
    "Untestable (no way): Ghostty 1.3.1 ghostty-vt forces oniguruma off (src/build/GhosttyZig.zig:19-25), which forces kitty_graphics off (src/terminal/build_options.zig:37-46). The loaded native binary reports graphics disabled; our build does not choose this.",
  "extensions.kitty-graphics.transmit":
    "Untestable (no way): Ghostty 1.3.1 ghostty-vt forces oniguruma off (src/build/GhosttyZig.zig:19-25), which forces kitty_graphics off (src/terminal/build_options.zig:37-46). The loaded native binary reports graphics disabled; our build does not choose this.",
  ...Object.fromEntries(
    GHOSTTY_NATIVE_MOUSE_READER_ROWS.map((id) => [
      id,
      "Untestable: Ghostty 1.3.1's library has no mouse encoder; only Surface writes a mouse report, and Surface is the app.",
    ]),
  ),
  "extensions.osc0-icon-title":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 updates the window title but ignores icon names and keeps no icon label.",
  "extensions.osc10-fg-color":
    "Untestable (app): the app supplies Ghostty's initial foreground colour. This headless library starts without one; a colour set later can be read, but it does not reveal the app's default.",
  "extensions.osc11-bg-color":
    "Untestable (app): the app supplies Ghostty's initial background colour. This headless library starts without one; a colour set later can be read, but it does not reveal the app's default.",
  "extensions.osc12-cursor-color":
    "Untestable (app): the app supplies Ghostty's initial cursor colour. This headless library starts without one; a colour set later can be read, but it does not reveal the app's default.",
  "device.primary-da":
    "Untestable (app): Ghostty supplies the primary device-attributes reply (DA1) in its app. The headless library hands the request to the app.",
  "device.xtwinops-14":
    "Untestable (app): this query asks for the app's text-area size in pixels. Ghostty hands the size request to the app; the headless library has no pixel dimensions.",
  "extensions.sixel-da1":
    "Untestable (app): this test checks the DA1 reply for sixel advertising. Ghostty hands the DA1 request to the app, which supplies the reply.",
  "editing.decsace":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 has no DECSACE handler or character-attribute extent state.",
  "extensions.osc633-a":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 has no handler for OSC 633 and keeps no VS Code shell-integration state.",
  "extensions.osc633-b":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 has no handler for OSC 633 and keeps no VS Code shell-integration state.",
  "extensions.osc633-c":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 has no handler for OSC 633 and keeps no VS Code shell-integration state.",
  "extensions.osc633-d":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 has no handler for OSC 633 and keeps no VS Code shell-integration state.",
  "extensions.osc633-e":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 has no handler for OSC 633 and keeps no VS Code shell-integration state.",
  "extensions.osc-633-vscode":
    "Untestable (no way): the library offers no reading or input our test could use for this feature: Ghostty 1.3.1 has no handler for OSC 633 and keeps no VS Code shell-integration state.",
  "extensions.osc1-icon": "Ghostty 1.3.1 parses OSC 1 and ignores it. No icon state or action follows.",
  "extensions.osc113-reset-pointer-fg":
    "Ghostty 1.3.1 parses OSC 113 and does nothing with it. It keeps no pointer colour.",
  "extensions.osc114-reset-pointer-bg":
    "Ghostty 1.3.1 parses OSC 114 and does nothing with it. It keeps no pointer colour.",
  "modes.decsscls": "Ghostty 1.3.1 has no handler for this sequence and no scroll-speed state.",
}

// #44173 requalifies these rows for the standalone VT 1.1.0 engine and its exact bridge.
const GHOSTTY_VT_110_D2_DECLARATIONS: Readonly<Record<string, string>> = {
  "device.primary-da":
    "Untestable (app): libghostty-vt 1.1.0 needs the host device-attributes callback to produce DA1. This adapter supplies reply delivery and size effects only.",
  "extensions.sixel-da1":
    "Untestable (app): libghostty-vt 1.1.0 needs a host device-attributes callback to produce the DA1 reply that would advertise sixel. This adapter does not supply it.",
  "extensions.osc0-icon-title":
    "Untestable (no way): libghostty-vt 1.1.0 sends OSC 0 to window-title handling. The bridge exposes the title and has no icon label to read.",
  "extensions.osc1-icon":
    "Untestable (no way): libghostty-vt 1.1.0 parses OSC 1 and logs that it ignored the icon change. The bridge has no icon label to read.",
  "extensions.osc113-reset-pointer-fg":
    "Untestable (no way): libghostty-vt 1.1.0 recognizes the pointer-foreground reset and discards it. The adapter exposes no pointer-color reader.",
  "extensions.osc114-reset-pointer-bg":
    "Untestable (no way): libghostty-vt 1.1.0 recognizes the pointer-background reset and discards it. The adapter exposes no pointer-color reader.",
}

function declaredD2InterfaceAbsence(
  ctx: LibProbeSource,
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
  id: string,
  table: Readonly<Record<string, string | { readonly backend: string; readonly reason: string }>>,
  backend: string,
  cohort:
    | "osc-absence"
    | "vt100-rust-d2"
    | "vterm-d2"
    | "osc-tap"
    | "ghostty-native-d2"
    | "wezterm-d2"
    | "ghostty-web-d2"
    | "host-effect-h4"
    | "libvterm-r1",
  hasReader: (ctx: LibProbeSource, id: string) => boolean = () => false,
  formatReason: (entry: string) => string = (entry) => entry,
  options: { readonly genericReportIsObservable?: boolean } = {},
): ProbeCallbackResult | undefined {
  const declaration = table[id]
  const entry =
    typeof declaration === "string"
      ? declaration
      : declaration !== undefined && declaration.backend === ctx.backendName
        ? declaration.reason
        : undefined
  if (!entry || ctx.backendName !== backend || !hasAuditedOscInterfaceAbsence(ctx, cohort)) return undefined
  const result = lib(ctx)
  if (
    (options.genericReportIsObservable !== false && typeof ctx.getUnhandledSequences === "function") ||
    hasReader(ctx, id) ||
    reportsDecidedOutcome(result)
  ) {
    return result
  }
  const declared = declaredUntestableResult(formatReason(entry), {
    backend: ctx.backendName,
    featureId: id,
    runtimeIdentity: evidenceRuntimeIdentity(ctx.runtimeIdentity),
  })
  return result.hostRecipeCauses ? { ...declared, hostRecipeCauses: result.hostRecipeCauses } : declared
}

// CTO Kitty 16:50: shell3/reset2 already use the generic OSC report consumer.
// These six uncovered routes use their own literal payload and the same canonical controls.
const KITTY_D2_NEGATIVES: Readonly<
  Record<string, { readonly feed: string; readonly code: UnhandledSequence; readonly cleanup?: string }>
> = {
  "extensions.osc3008-context": OSC3008_REPORT_TARGET,
  "extensions.osc176-app-id": { feed: "\x1b]176;terminfo-test\x07", code: { kind: "osc", code: "176" } },
  "extensions.osc440-audio": { feed: "\x1b]440;bell.wav\x07", code: { kind: "osc", code: "440" } },
  "extensions.osc555-flash": { feed: "\x1b]555\x07", code: { kind: "osc", code: "555" } },
  "extensions.osc666-termprop": { feed: "\x1b]666;test-prop=value\x07", code: { kind: "osc", code: "666" } },
  "extensions.osc710-font-normal": { feed: "\x1b]710;monospace\x07", code: { kind: "osc", code: "710" } },
  "modes.decsscls": { feed: "\x1b[9 p", code: { kind: "csi", code: " p" } },
}

const KITTY_015_LOG_ROWS: ReadonlySet<string> = new Set([
  "extensions.osc113-reset-pointer-fg",
  "extensions.osc114-reset-pointer-bg",
  "extensions.osc440-audio",
])

const KITTY_015_LOG_UNREAD = "The library logs this as unhandled; our adapter doesn't read that message yet."

// Kitty 0.51.1 words OSC 13-18 rejections with prose after the code list.
function kittyUnreadReportResult(
  ctx: LibProbeSource,
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
  id: string,
): ProbeCallbackResult | undefined {
  if (ctx.backendName !== "kitty" || !KITTY_015_LOG_ROWS.has(id)) return undefined
  if (!auditedAdapterSources(ctx.runtimeIdentity, "kitty0151")) return undefined
  const result = lib(ctx)
  if (reportsDecidedOutcome(result)) return result
  return notTestedResult(KITTY_015_LOG_UNREAD, {
    backend: ctx.backendName,
    featureId: id,
    runtimeIdentity: evidenceRuntimeIdentity(ctx.runtimeIdentity),
  })
}

const WEZTERM_D2_ABSENCES: Readonly<Record<string, string>> = {
  "extensions.osc113-reset-pointer-fg":
    "OSC 113 has a recognized empty handler arm; pointer foreground is absent from the public palette, there is no query reply, and PaletteChanged carries no value",
  "extensions.osc114-reset-pointer-bg":
    "OSC 114 has a recognized empty handler arm; pointer background is absent from the public palette, there is no query reply, and PaletteChanged carries no value",
  "extensions.osc22-pointer":
    "OSC 22 has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "extensions.osc176-app-id":
    "OSC 176 has no host route through the public library API; the opt-in log-facade line is off in this embedding",
  "extensions.osc3008-context":
    "OSC 3008 has no host route through the public library API; the opt-in log-facade line is off in this embedding",
  "extensions.osc440-audio":
    "OSC 440 has no host route through the public library API; the opt-in log-facade line is off in this embedding",
  "extensions.osc555-flash":
    "OSC 555 has no host route through the public library API; the opt-in log-facade line is off in this embedding",
  "extensions.osc666-termprop":
    "OSC 666 has no host route through the public library API; the opt-in log-facade line is off in this embedding",
  "extensions.osc710-font-normal":
    "OSC 710 has no host route through the public library API; the opt-in log-facade line is off in this embedding",
  "modes.decsscls": "DECSSCLS has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "editing.decsace": "DECSACE has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "extensions.osc133-d": "OSC 133 D has a recognized empty handler arm and retains no command-exit status",
  "extensions.semantic-prompts":
    "OSC 133 D retains no command-exit status, so the public semantic marks cannot expose a complete prompt-command cycle",
  "extensions.osc633-a": "OSC 633 has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "extensions.osc633-b": "OSC 633 has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "extensions.osc633-c": "OSC 633 has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "extensions.osc633-d": "OSC 633 has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "extensions.osc633-e": "OSC 633 has no handler; its only trace is an opt-in log-facade line, off in this embedding",
  "extensions.osc-633-vscode":
    "OSC 633 has no handler; its only trace is an opt-in log-facade line, off in this embedding",
}

/**
 * tattoy-wezterm-term 0.1.0-fork.5, terminalstate/performer.rs:788: `QuerySelection(_) => {}`. The library drops the
 * request, so no app can answer it either. Silence alone never decides; the source at the measured version does, and
 * the row names the place (@cto 38ce2aac).
 */
function weztermDropsClipboardRead(
  ctx: LibProbeSource,
  id: string,
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
): ProbeCallbackResult | undefined {
  if (id !== "extensions.osc52-read" && id !== "extensions.osc52-clipboard") return undefined
  if (ctx.backendName !== "wezterm" || !hasAuditedOscInterfaceAbsence(ctx, "wezterm-d2")) return undefined
  const result = lib(ctx)
  const deviceAttributes = ctx.feedCapture("\x1b[c")
  // The shared wrapper's mark for "every answer was empty"; any other result stands.
  if (result.notTested?.noObservable !== NO_SAME_PATH_CONTROL || deviceAttributes === "") return result
  const dropped = parserStateResult(
    false,
    "an answer to the request to read the clipboard",
    { empty: result.response, deviceAttributes, source: "terminalstate/performer.rs:788" },
    "The library drops a request to read the clipboard (terminalstate/performer.rs:788) and answered the next question",
    undefined,
    "query_reply",
  )
  return result.hostRecipeCauses ? { ...dropped, hostRecipeCauses: result.hostRecipeCauses } : dropped
}

/** Every gate that trusts the Termless 0.15 WezTerm adapter goes through here. */
function auditedWezTerm0150Addon(identity: LibProbeSource["runtimeIdentity"]): boolean {
  return (
    identity?.kind === "native" &&
    identity.engineVersion === "0.1.0-fork.5" &&
    identity.adapterVersion !== undefined &&
    adapterVersionAtLeast(identity.adapterVersion, 0, 15) &&
    (identity.loadedBinary.sha256 === "c05e1c5ece356c98d3f7f57b3b9ab2b2b7485480e1434a32943ea5061a43aff4" ||
      // Termless 3dcc6dce, with asShipped (#48916).
      identity.loadedBinary.sha256 === "f0680b0dcb8e6f7f61776789614b483c5f8ad1863bf2dab34fddd9b2681b76e6" ||
      // The additional key-up call writes through the same encoder and leaves OSC reports alone.
      identity.loadedBinary.sha256 === "ca78767e86d590418e69d3d70225b4be6f350335723d820423662561a8e03cc2" ||
      // Termless 7c45fcd1 names refused control sequences and OSC 5 too.
      identity.loadedBinary.sha256 === "7c527114d33169aab46db936af80bc8495d1c35c9b279bee1dfc87da3f0c3658") &&
    auditedAdapterSources(identity, "wezterm0150")
  )
}

function wezterm015Adapter(ctx: LibProbeSource): boolean {
  return ctx.backendName === "wezterm" && auditedWezTerm0150Addon(ctx.runtimeIdentity)
}

function weztermReportsUnhandled(ctx: LibProbeSource): boolean {
  return wezterm015Adapter(ctx) && typeof ctx.getUnhandledSequences === "function"
}

const WEZTERM_015_LOG_ROWS: ReadonlySet<string> = new Set(["editing.decsace", "modes.decsscls"])

const WEZTERM_015_LOG_UNREAD = "The library logs this as unhandled; our adapter doesn't read that message yet."

const WEZTERM_D2_TARGETS: Readonly<Record<string, string>> = {
  "extensions.osc22-pointer": "\x1b]22;pointer\x07",
  "extensions.osc176-app-id": "\x1b]176;terminfo-test\x07",
  "extensions.osc3008-context": "\x1b]3008;start=terminfo-probe;type=command\x1b\\",
  "extensions.osc440-audio": "\x1b]440;bell.wav\x07",
  "extensions.osc555-flash": "\x1b]555\x07",
  "extensions.osc633-a": "\x1b]633;A\x07",
  "extensions.osc633-b": "\x1b]633;B\x07",
  "extensions.osc633-c": "\x1b]633;C\x07",
  "extensions.osc633-e": "\x1b]633;E;ls -la;nonce123\x07",
  "extensions.osc666-termprop": "\x1b]666;test-prop=value\x07",
  "extensions.osc710-font-normal": "\x1b]710;monospace\x07",
}

// CTO21:07 Slice C: only these DEC cells gain report routes. Lists are the
// reports from each probe's own payload, not a substituted compound control.
const DEC_COLOUR_REPORTS: Readonly<Record<string, Parameters<typeof unhandledSequenceVerdict>[1]>> = {
  "sgr.fg.standard": { feed: "\x1b[31m", code: { kind: "csi", code: "31m" } },
  "sgr.bg.standard": { feed: "\x1b[41m", code: { kind: "csi", code: "41m" } },
  "sgr.fg.bright": { feed: "\x1b[91m", code: { kind: "csi", code: "91m" } },
  "sgr.bg.bright": { feed: "\x1b[101m", code: { kind: "csi", code: "101m" } },
  "sgr.fg.default": { feed: "\x1b[39m", code: { kind: "csi", code: "39m" } },
  "sgr.bg.default": { feed: "\x1b[49m", code: { kind: "csi", code: "49m" } },
  "extensions.osc2-title": { feed: "\x1b]2;Test Title\x07", code: { kind: "osc", code: "2" } },
  // DEC-additions-five N-5522 (@cto routes-48): vt100 and vt220 report the OSC 5522 command itself and
  // add nothing for the mode query, so the command's own code is the deciding entry. The payload is a
  // representative write; the report carries the code, not the payload.
  "extensions.osc5522-clipboard": {
    feed: "\x1b]5522;type=write;dGVybWluZm8=\x1b\\",
    code: { kind: "osc", code: "5522" },
  },
  "sgr.fg.256": {
    feed: "\x1b[38;5;173m\x1b[0m",
    codes: [
      { kind: "csi", code: "38m" },
      { kind: "csi", code: "173m" },
    ],
  },
  "sgr.bg.256": {
    feed: "\x1b[48;5;173m\x1b[0m",
    codes: [
      { kind: "csi", code: "48m" },
      { kind: "csi", code: "173m" },
    ],
  },
  "sgr.fg.truecolor": {
    feed: "\x1b[38;2;17;97;201m",
    codes: ["38m", "2m", "17m", "97m", "201m"].map((code) => ({ kind: "csi", code })),
  },
  "sgr.bg.truecolor": {
    feed: "\x1b[48;2;17;97;201m",
    codes: ["48m", "2m", "17m", "97m", "201m"].map((code) => ({ kind: "csi", code })),
  },
  "extensions.osc633-p": { feed: "\x1b]633;P;Cwd=/terminfo-633-cwd-A\x07", code: { kind: "osc", code: "633" } },
}

// Rejection of the prerequisite makes the dependent claim untestable in THIS
// run. Versions never stand in for this setup report (CTO ruling6).
const DEC_SETUP_REPORTS: Readonly<Record<string, Parameters<typeof unhandledSequenceVerdict>[1]>> = {
  "erase.el-with-attrs": { feed: "\x1b[42m", code: { kind: "csi", code: "42m" } },
  "device.xtwinops-22": { feed: "\x1b]2;pushed-title\x07", code: { kind: "osc", code: "2" } },
  "device.xtwinops-23": { feed: "\x1b]2;pushed-title\x07", code: { kind: "osc", code: "2" } },
  "modes.alt-screen.exit": { feed: "\x1b[?1049h", code: { kind: "csi", code: "?1049h" } },
  "sgr.selective-reset.italic": { feed: "\x1b[3m", code: { kind: "csi", code: "3m" } },
}

// CTO R1 correction: # returns before libvterm 0.3.3's public fallback.
// editing.decsace is omitted (#34529 Piece 128 B9): editing.ts proves getCell().inverse works and returns
// prereq-deccara-absent directly, which must not be clobbered into lib-no-readback.
const LIBVTERM_R1_ABSENCES: Readonly<Record<string, string>> = Object.fromEntries(
  ["modes.xtpushcolors", "modes.xtpopcolors"].map((id) => [
    id,
    "libvterm 0.3.3 drops CSI with intermediate # or * in on_csi before its public fallback, and has no other hook.",
  ]),
)
const LIBVTERM_R1_NEGATIVES: Readonly<Record<string, { readonly feed: string; readonly code: UnhandledSequence }>> = {
  "modes.decsscls": { feed: "\x1b[9 p", code: { kind: "csi", code: " 9p" } },
  "extensions.kitty-graphics.display": {
    feed: imageTransferRequest(1, "extensions.kitty-graphics.display"),
    code: { kind: "apc", code: "G" },
  },
  "extensions.kitty-graphics.transmit": {
    feed: imageTransferRequest(1, "extensions.kitty-graphics.transmit"),
    code: { kind: "apc", code: "G" },
  },
}

/** The library sets the title from OSC 0 and, in the same run, reports the icon name's own command as unknown. */
function alacrittyIconTitleResult(ctx: LibProbeSource): ProbeCallbackResult | undefined {
  if (ctx.backendName !== "alacritty" || !ctx.getUnhandledSequences || ctx.getIconLabel) return undefined
  const before = ctx.getTitle()
  const sequence = `\x1b]0;${OSC0_PAYLOAD}\x07`
  ctx.feed(sequence)
  const title = ctx.getTitle()
  if (before === OSC0_PAYLOAD || title !== OSC0_PAYLOAD) return undefined
  const osc1 = `\x1b]1;${OSC0_PAYLOAD}\x07`
  const icon = unhandledOscReportResult(ctx, osc1, notTestedResult(NO_SAME_PATH_CONTROL, { osc1 }))
  if (icon.observation?.outcome !== "unsupported") return undefined
  return decidedOn(
    { sent: sequence, read: { title, unknown: "OSC 1" } },
    parserStateResult(
      false,
      "OSC 0 sets the icon name and the window title",
      { sequence, title, iconName: icon.response },
      "The library sets the title from this command and reports the icon name's own command (OSC 1) as unknown.",
    ),
  )
}

/** The library takes OSC 22 and tells its app nothing, while switching mouse reporting on does send an event. */
function alacrittyPointerResult(ctx: LibProbeSource): ProbeCallbackResult | undefined {
  if (ctx.backendName !== "alacritty" || !ctx.getEngineEvents || !ctx.getUnhandledSequences) return undefined
  const read = () => ({ events: ctx.getEngineEvents!(), unknown: ctx.getUnhandledSequences!() })
  const count = (events: ReturnType<typeof read>["events"], name?: string) =>
    events.reduce((sum, event) => sum + (name === undefined || event.name === name ? event.count : 0), 0)
  const sequence = "\x1b]22;pointer\x07"
  try {
    const before = read()
    ctx.feed(sequence)
    const after = read()
    ctx.feed("\x1b[?1000h")
    const mouse = read()
    ctx.feed("\x1b[?1000l\x1b]1234567;control\x07")
    const madeUp = read().unknown.slice(mouse.unknown.length)
    if (
      count(after.events) !== count(before.events) ||
      after.unknown.length !== before.unknown.length ||
      count(mouse.events, "MouseCursorDirty") !== count(after.events, "MouseCursorDirty") + 1 ||
      madeUp.length !== 1 ||
      madeUp[0]?.code !== "1234567"
    ) {
      return undefined
    }
    return decidedOn(
      { sent: sequence, read: after.events },
      parserStateResult(
        false,
        "OSC 22 gives the app a pointer shape",
        { sequence, before, after, mouseReporting: mouse, madeUp },
        "The library reads this command but passes nothing on to the app.",
      ),
    )
  } catch (error) {
    return notTestedResult(UNHANDLED_REPORT_THROWS, { error: error instanceof Error ? error.message : String(error) })
  }
}

/** Ghostty hands OSC 5 to the program's own handler; the handler it comes with drops it. OSC 4 beside it answers. */
function ghosttySpecialColourResult(ctx: LibProbeSource): ProbeCallbackResult | undefined {
  if (ctx.backendName !== "ghostty-native" || !ctx.getEngineEvents || !ctx.getUnhandledSequences) return undefined
  const special = () => ctx.getEngineEvents!().find(({ name }) => name === "color_operation.special")?.count ?? 0
  const unknown = () => ctx.getUnhandledSequences!().length
  const sequence = "\x1b]5;0;rgb:12/34/56\x07\x1b]5;0;?\x07"
  try {
    const before = { special: special(), unknown: unknown() }
    const palette = ctx.feedCapture("\x1b]4;0;?\x07")
    const known = { special: special(), unknown: unknown() }
    const reply = ctx.feedCapture(sequence)
    const after = { special: special(), unknown: unknown() }
    const madeUpReply = ctx.feedCapture("\x1b]1234567;control\x07")
    const madeUp = ctx.getUnhandledSequences().slice(after.unknown)
    if (
      !/\x1b\]4;0;rgb:/.test(palette) ||
      known.special !== before.special ||
      known.unknown !== before.unknown ||
      reply !== "" ||
      after.special !== known.special + 2 ||
      after.unknown !== known.unknown ||
      madeUpReply !== "" ||
      madeUp.length !== 1 ||
      madeUp[0]?.code !== "1234567"
    ) {
      return undefined
    }
    return decidedOn(
      { sent: sequence, read: after },
      parserStateResult(
        false,
        "OSC 5 sets and answers a special colour",
        { sequence, before, palette, known, reply, after, madeUp },
        "The library reads this command and does nothing with it. A program with its own handler gets the command.",
      ),
    )
  } catch (error) {
    return notTestedResult(UNHANDLED_REPORT_THROWS, { error: error instanceof Error ? error.message : String(error) })
  }
}

const XTERM_APP_CAN = "The library names this command as unknown. An app can handle it itself."
/** What xterm.js names in its own log when it doesn't know it. A note marks what our adapter takes itself unless started as shipped. */
const XTERM_LOGGED: Readonly<
  Record<
    string,
    {
      readonly feed: string
      readonly codes: readonly UnhandledSequence[]
      readonly note?: string
      readonly documentation?: string
    }
  >
> = {
  "editing.decsace": { feed: "\x1b[2*x", codes: [{ kind: "csi", code: "*2x" }] },
  "modes.decsscls": { feed: "\x1b[9 p", codes: [{ kind: "csi", code: " 9p" }] },
  "extensions.osc5-special-color": { feed: "\x1b]5;0;?\x07", codes: [{ kind: "osc", code: "5" }] },
  "extensions.osc7-cwd": {
    feed: "\x1b]7;file:///terminfo-test\x07",
    codes: [{ kind: "osc", code: "7" }],
    note: XTERM_APP_CAN,
  },
  "extensions.notifications": {
    feed: "\x1b]9;terminfo-test\x07",
    codes: [{ kind: "osc", code: "9" }],
    note: XTERM_APP_CAN,
  },
  "extensions.osc9-progress": {
    feed: "\x1b]9;4;1;50\x07",
    codes: [{ kind: "osc", code: "9" }],
    note: "The library names this command as unknown. The official progress add-on handles it.",
    documentation: "https://github.com/xtermjs/xterm.js/tree/master/addons/addon-progress",
  },
  // #34529 Piece 124 item 4: @xterm/headless 6.0.0 InputHandler.ts:192-209,321 logs Unknown OSC code 52 and
  // Unknown CSI code (>u, >f, >m) directly through its own LogService; Termless only subscribes to options.logger.
  "extensions.osc52-write": {
    feed: "\x1b]52;c;dGVybWluZm8=\x07",
    codes: [{ kind: "osc", code: "52" }],
    note: "The library names this command as unknown. The official clipboard add-on handles it.",
    documentation: "https://github.com/xtermjs/xterm.js/tree/master/addons/addon-clipboard",
  },
  "extensions.osc52-read": {
    feed: "\x1b]52;c;?\x07",
    codes: [{ kind: "osc", code: "52" }],
    note: "The library names this command as unknown. The official clipboard add-on handles it.",
    documentation: "https://github.com/xtermjs/xterm.js/tree/master/addons/addon-clipboard",
  },
  "input.csi-u": {
    feed: "\x1b[>1u\x1b[>4;1f\x1b[>4;2m",
    codes: [
      { kind: "csi", code: ">1u" },
      { kind: "csi", code: ">4;1f" },
      { kind: "csi", code: ">4;2m" },
    ],
  },
  "input.modify-other-keys": { feed: "\x1b[>4;2m", codes: [{ kind: "csi", code: ">4;2m" }] },
  "input.modify-other-keys-3": { feed: "\x1b[>4;3m", codes: [{ kind: "csi", code: ">4;3m" }] },
  "extensions.osc633-p": {
    feed: "\x1b]633;P;Cwd=/terminfo-test\x07",
    codes: [{ kind: "osc", code: "633" }],
    note: XTERM_APP_CAN,
  },
  "extensions.osc777-notify": {
    feed: "\x1b]777;notify;terminfo;test\x07",
    codes: [{ kind: "osc", code: "777" }],
    note: XTERM_APP_CAN,
  },
  "extensions.osc176-app-id": { feed: "\x1b]176;terminfo-test\x07", codes: [{ kind: "osc", code: "176" }] },
  "extensions.osc440-audio": { feed: "\x1b]440;bell.wav\x07", codes: [{ kind: "osc", code: "440" }] },
  "extensions.osc555-flash": { feed: "\x1b]555\x07", codes: [{ kind: "osc", code: "555" }] },
  // Both ways to end it: BEL and ST.
  "extensions.osc666-termprop": {
    feed: "\x1b]666;test-prop=value\x07\x1b]666;test-prop=value\x1b\\",
    codes: [
      { kind: "osc", code: "666" },
      { kind: "osc", code: "666" },
    ],
  },
  "extensions.osc710-font-normal": { feed: "\x1b]710;monospace\x07", codes: [{ kind: "osc", code: "710" }] },
  "extensions.osc3008-context": {
    feed: OSC3008_REPORT_TARGET.feed + OSC3008_REPORT_TARGET.cleanup,
    codes: [
      { kind: "osc", code: "3008" },
      { kind: "osc", code: "3008" },
    ],
  },
}

/** No only when the log names the command and a made-up one, and is silent on a known one of the same form; otherwise open. */
function xtermLoggedResult(
  ctx: LibProbeSource,
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
  id: string,
): ProbeCallbackResult | undefined {
  const target = ctx.backendName === "xterm" && ctx.getUnhandledSequences ? XTERM_LOGGED[id] : undefined
  if (!target) return undefined
  const result = lib(ctx)
  // What our adapter's own hook received says nothing about the library.
  if (target.note === undefined && reportsDecidedOutcome(result)) return result
  const state = {
    featureId: id,
    ...(target.documentation !== undefined && { documentation: target.documentation }),
    ...(result.response !== undefined && { body: result.response }),
  }
  const control =
    target.codes[0]?.kind === "osc"
      ? {
          feed: `\x1b]2;${UNHANDLED_OSC_CONTROL_TITLE}\x07`,
          applied: () => ctx.getTitle() === UNHANDLED_OSC_CONTROL_TITLE,
        }
      : { feed: "\x1b[4 q", applied: () => ctx.getCursor().style === "underline", cleanup: "\x1b[0 q" }
  return (
    unhandledSequenceVerdict(ctx, target, control, state) ??
    (result.notTested?.noObservable !== undefined
      ? result
      : notTestedResult("The library's log did not name this command, or a command it knows did not work beside it", state))
  )
}

/** Alacritty, WezTerm and Ghostty name a control sequence they refuse in their log. */
function loggedCsiResult(
  ctx: LibProbeSource,
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
  id: string,
): ProbeCallbackResult | undefined {
  if (!ctx.getUnhandledSequences) return undefined
  const ghosttyScrollSpeed = ctx.backendName === "ghostty-native" && id === "modes.decsscls"
  // #34529 Piece 128 C16: vte 0.15.0 logs >4;3m as [Unhandled CSI] and termless alacritty captures it.
  const alacrittyMok3 = ctx.backendName === "alacritty" && id === "input.modify-other-keys-3"
  if (
    !ghosttyScrollSpeed &&
    !alacrittyMok3 &&
    (!["alacritty", "wezterm"].includes(ctx.backendName) || !WEZTERM_015_LOG_ROWS.has(id))
  ) {
    return undefined
  }
  // Before the row's own body: that sends other commands these refuse as well.
  const cursor = ctx.getCursor()
  const report = unhandledSequenceVerdict(
    ctx,
    // Ghostty's log leaves the numbers out.
    ghosttyScrollSpeed ? { feed: "\x1b[9 p", code: { kind: "csi", code: " p" } } : VT100_RUST_D2_NEGATIVES[id]!,
    {
      feed: "\x1b[0m\x1b[1mC",
      applied: () => ctx.getCell(cursor.y, cursor.x).bold === true,
      cleanup: "\x1b[0m",
    },
    { featureId: id },
  )
  if (report?.observation?.outcome !== "unsupported") return undefined
  const result = lib(ctx)
  return reportsDecidedOutcome(result) ? result : report
}

/** One registry consumer; other subjects and decided results retain their existing path. */
export function withD2LibraryObservation(definition: ProbeDefinition): ProbeDefinition {
  const lib = definition.lib
  const decClipboard = definition.id === "extensions.osc52-clipboard" || definition.id === "extensions.osc52-write"
  // An umbrella reads its component's entry, never a copy (#33104).
  const decTarget = DEC_COLOUR_REPORTS[COLOUR_UMBRELLAS[definition.id] ?? definition.id]
  const decSetup = DEC_SETUP_REPORTS[definition.id]
  const decsace = definition.id === "editing.decsace"
  const xtermLoggedTarget = XTERM_LOGGED[definition.id]
  const vt100Target = VT100_RUST_D2_NEGATIVES[definition.id]
  const kittyTarget = KITTY_D2_NEGATIVES[definition.id]
  const libvtermTarget = LIBVTERM_R1_NEGATIVES[definition.id]
  const libvtermAbsence = LIBVTERM_R1_ABSENCES[definition.id]
  const reason = VT100_RUST_D2_DECLARATIONS[definition.id]
  const absence = ALACRITTY_D2_ABSENCES[definition.id]
  const vtermReason = VTERM_D2_DECLARATIONS[definition.id]
  const passThroughReason = OSC_PASS_THROUGH_DECLARATIONS[definition.id]
  const appJob = APP_JOB_OSCS[definition.id]
  const ghosttyNativeReason = GHOSTTY_NATIVE_D2_DECLARATIONS[definition.id]
  const ghosttyWebReason = GHOSTTY_WEB_D2_DECLARATIONS[definition.id]
  const weztermAbsence = WEZTERM_D2_ABSENCES[definition.id]
  const imageDeclared =
    ALACRITTY_IMAGE_D2_DECLARATIONS[definition.id] ?? XTERM_IMAGE_D2_DECLARATIONS[definition.id]
  if (
    !lib ||
    (!decClipboard &&
      definition.id !== "extensions.osc52-read" &&
      !decTarget &&
      !decSetup &&
      !xtermLoggedTarget &&
      !vt100Target &&
      !libvtermTarget &&
      !libvtermAbsence &&
      !kittyTarget &&
      !reason &&
      !absence &&
      !vtermReason &&
      !appJob &&
      !passThroughReason &&
      !ghosttyNativeReason &&
      !ghosttyWebReason &&
      !weztermAbsence &&
      !imageDeclared)
  ) {
    return definition
  }
  return {
    ...definition,
    ...((vt100Target || decClipboard || libvtermTarget || xtermLoggedTarget) &&
    (definition.libAssertionType === "query_reply" || definition.libAssertionType === "input_bytes")
      ? {
          // A report verdict records buffer_state; the probe's own arm keeps its type.
          libAssertionType: {
            when: (source: Pick<LibProbeSource, "getUnhandledSequences">) =>
              typeof source.getUnhandledSequences === "function",
            then: [definition.libAssertionType, "buffer_state"] as const,
            otherwise: [definition.libAssertionType] as const,
          },
        }
      : {}),
    lib(ctx) {
      const xtermLogged = xtermLoggedResult(ctx, lib, definition.id)
      if (xtermLogged) return xtermLogged
      const handoff = appJobHandoff(ctx, definition.id, lib)
      if (handoff) return handoff
      const kittyUnread = kittyUnreadReportResult(ctx, lib, definition.id)
      if (kittyUnread) return kittyUnread
      if ((ctx.backendName === "vt100" || ctx.backendName === "vt220") && decClipboard) {
        return unhandledOscReportResult(ctx, "\x1b]52;c;dGVybWluZm8=\x07", lib(ctx))
      }
      if ((ctx.backendName === "vt100" || ctx.backendName === "vt220") && (decTarget || decSetup)) {
        const result = lib(ctx)
        if (reportsDecidedOutcome(result)) return result
        const target = decTarget ?? decSetup
        if (!target) return result
        const cursor = ctx.getCursor()
        const reported = unhandledSequenceVerdict(
          ctx,
          target,
          {
            feed: "\x1b[0m\x1b[1mC",
            applied: () => ctx.getCell(cursor.y, cursor.x).bold === true,
            cleanup: "\x1b[0m",
          },
          { featureId: definition.id, ...(result.response !== undefined && { body: result.response }) },
        )
        if (decSetup && reported) {
          return declaredUntestableResult(
            `${definition.id}: the library reported its setup sequence as unhandled; the dependent effect cannot be observed in this run.`,
            { setup: target.feed, report: reported.response },
          )
        }
        if (decSetup) {
          return notTestedResult(
            `${definition.id}: setup rejection with a handled SGR 1 control was not qualified in this run`,
            { setup: target.feed, body: result },
          )
        }
        return reported ?? result
      }
      const libvtermDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        LIBVTERM_R1_ABSENCES,
        "libvterm",
        "libvterm-r1",
        undefined,
        undefined,
        { genericReportIsObservable: false },
      )
      if (libvtermDeclared) return libvtermDeclared
      const passThroughDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        OSC_PASS_THROUGH_DECLARATIONS,
        ctx.backendName,
        "osc-tap",
        undefined,
        undefined,
        { genericReportIsObservable: false },
      )
      if (passThroughDeclared) return passThroughDeclared
      const ghosttyVt110 = ctx.runtimeIdentity?.engineVersion === "1.1.0"
      if (
        ghosttyVt110 &&
        (definition.id === "extensions.osc-633-vscode" || definition.id === "extensions.osc633-e") &&
        hasAuditedOscInterfaceAbsence(ctx, "ghostty-native-d2")
      ) {
        const result = lib(ctx)
        if (reportsDecidedOutcome(result)) return result
        return {
          ...result,
          ...notTestedResult(
            typeof ctx.getUnhandledSequences === "function"
              ? "Open: libghostty-vt 1.1.0 can report OSC 633, but only as a number: this adapter has no reader for the mark it carries."
              : "Open: libghostty-vt 1.1.0 can report OSC 633 through its unknown-sequence callback. This adapter leaves that capture disabled.",
            { featureId: definition.id, ...(result.response !== undefined && { body: result.response }) },
          ),
        }
      }
      const ghosttyNativeDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        ghosttyVt110 ? GHOSTTY_VT_110_D2_DECLARATIONS : GHOSTTY_NATIVE_D2_DECLARATIONS,
        "ghostty-native",
        "ghostty-native-d2",
        (source, id) =>
          id === "extensions.kitty-graphics.display" || id === "extensions.kitty-graphics.transmit"
            ? source.runtimeIdentity?.kind === "native" && source.runtimeIdentity.engineVersion === "1.3.1"
              ? source.capabilities.kittyGraphics !== false
              : false
            : ((id === "extensions.osc1-icon" || id === "extensions.osc0-icon-title") &&
                typeof source.getIconLabel === "function") ||
              (GHOSTTY_NATIVE_MOUSE_READER_ROWS.includes(id) &&
                source.capabilities.extensions.has("mouse-encoding") &&
                typeof source.encodeMouse === "function"),
        (entry) => {
          const ver = ctx.runtimeIdentity?.kind === "native" ? ctx.runtimeIdentity.engineVersion : "1.3.1"
          if (ver !== "1.4.0") return entry
          if (
            definition.id === "extensions.kitty-graphics.display" ||
            definition.id === "extensions.kitty-graphics.transmit"
          ) {
            return "Untestable (no way): Ghostty 1.4.0 libghostty-vt compiles kitty_graphics on, but the @termless/ghostty-native adapter exposes no image-store or graphics-reply reader."
          }
          if (GHOSTTY_NATIVE_MOUSE_READER_ROWS.includes(definition.id)) {
            return "Untestable: the adapter in this Ghostty 1.4.0 measurement exposes no mouse-encoding reader."
          }
          return entry.replaceAll("Ghostty 1.3.1", "Ghostty 1.4.0")
        },
        // The 1.1.0 unknown-sequence report carries OSC numbers only; none of the declared rows' codes is one.
        ghosttyVt110 ? { genericReportIsObservable: false } : {},
      )
      if (ghosttyNativeDeclared) return ghosttyNativeDeclared
      const alacrittyUnread = alacrittyUnreadReportResult(ctx, lib, definition.id)
      if (alacrittyUnread) return alacrittyUnread
      if (
        ctx.getUnhandledSequences &&
        ((ctx.backendName === "alacritty" && ALACRITTY_015_REPORTABLE_ROWS.has(definition.id)) ||
          (ctx.backendName === "ghostty-native" && appJob && kittyTarget?.code.kind === "osc"))
      ) {
        // Reuse the command and cleanup from the other libraries' parser reports.
        const target = kittyTarget ?? decTarget ?? vt100Target
        if (target) {
          const before = reportBeforeTarget(ctx)
          try {
            return unhandledOscReportResult(ctx, target.feed, lib(ctx), before)
          } finally {
            if (target.cleanup) ctx.feed(target.cleanup)
          }
        }
      }
      const measured =
        definition.id === "extensions.osc0-icon-title"
          ? alacrittyIconTitleResult(ctx)
          : definition.id === "extensions.osc22-pointer"
            ? alacrittyPointerResult(ctx)
            : definition.id === "extensions.osc5-special-color"
              ? ghosttySpecialColourResult(ctx)
              : loggedCsiResult(ctx, lib, definition.id)
      if (measured) return measured
      const alacrittyDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        ALACRITTY_D2_ABSENCES,
        "alacritty",
        "osc-absence",
        (source, id) =>
          id === "extensions.osc9-progress"
            ? typeof source.getProgress === "function"
            : id === "extensions.osc0-icon-title" || id === "extensions.osc1-icon"
              ? typeof source.getIconLabel === "function"
              : id === "extensions.osc633-p"
                ? typeof source.getCwd === "function"
                : id === "extensions.osc777-notify"
                  ? typeof source.getOsc777Payloads === "function" || typeof source.getToasts === "function"
                  : id.startsWith("extensions.osc133") ||
                      id.startsWith("extensions.osc633") ||
                      id === "extensions.osc-633-vscode" ||
                      id === "extensions.semantic-prompts"
                    ? typeof source.getSemanticMarks === "function"
                    : false,
        (entry) =>
          // Handled or debug-only commands carry their precise cause rather than the unhandled template.
          entry.startsWith("Alacritty ")
            ? entry
            : `Alacritty alacritty_terminal 0.26.0 / VTE 0.15.0 exposes no public state, reply or typed event for ${entry}; this ${
                definition.id === "editing.decsace" || definition.id === "modes.decsscls" ? "CSI" : "OSC"
              } has no handler or public rejection report.`,
      )
      if (alacrittyDeclared) return alacrittyDeclared
      // CTO 8be19f1f: the Kitty image pair. No reader is passed because none of these libraries
      // exposes a public image store or callback; if one ever gains it, its gate stops matching.
      const alacrittyImageDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        ALACRITTY_IMAGE_D2_DECLARATIONS,
        "alacritty",
        "osc-absence",
      )
      if (alacrittyImageDeclared) return alacrittyImageDeclared
      const xtermImageDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        XTERM_IMAGE_D2_DECLARATIONS,
        "xterm",
        "osc-tap",
      )
      if (xtermImageDeclared) return xtermImageDeclared
      const ghosttyWebDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        GHOSTTY_WEB_D2_DECLARATIONS,
        "ghostty",
        "ghostty-web-d2",
        (source, id) =>
          id.startsWith("extensions.osc133") || id === "extensions.semantic-prompts"
            ? typeof source.getSemanticMarks === "function"
            : id === "extensions.osc0-icon-title" || id === "extensions.osc1-icon"
              ? typeof source.getIconLabel === "function"
              : id === "extensions.osc52-clipboard" || id === "extensions.osc52-write"
                ? typeof source.getClipboardState === "function"
                : false,
        undefined,
        { genericReportIsObservable: false },
      )
      if (ghosttyWebDeclared) return ghosttyWebDeclared
      const vtermDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        VTERM_D2_DECLARATIONS,
        "vterm",
        "vterm-d2",
        (source) => source.capabilities.extensions.has("semantic-command-end"),
      )
      if (vtermDeclared) return vtermDeclared
      const weztermFeed = ctx.backendName === "wezterm" ? WEZTERM_D2_TARGETS[definition.id] : undefined
      if (weztermFeed !== undefined && weztermReportsUnhandled(ctx)) {
        const before = reportBeforeTarget(ctx)
        const result = lib(ctx)
        if (reportsDecidedOutcome(result)) return result
        return unhandledOscReportResult(ctx, weztermFeed, result, before)
      }
      if (WEZTERM_015_LOG_ROWS.has(definition.id) && wezterm015Adapter(ctx)) {
        const result = lib(ctx)
        if (reportsDecidedOutcome(result) || isDeclaredUntestable(result)) return result
        const unread = notTestedResult(WEZTERM_015_LOG_UNREAD, {
          backend: ctx.backendName,
          featureId: definition.id,
          runtimeIdentity: evidenceRuntimeIdentity(ctx.runtimeIdentity),
        })
        return result.hostRecipeCauses ? { ...unread, hostRecipeCauses: result.hostRecipeCauses } : unread
      }
      const dropped = weztermDropsClipboardRead(ctx, definition.id, lib)
      if (dropped) return dropped
      const weztermDeclared = declaredD2InterfaceAbsence(
        ctx,
        lib,
        definition.id,
        WEZTERM_D2_ABSENCES,
        "wezterm",
        "wezterm-d2",
        undefined,
        (entry) => `WezTerm tattoy-wezterm-term 0.1.0-fork.5: ${entry}.`,
        weztermReportsUnhandled(ctx) ? { genericReportIsObservable: false } : {},
      )
      if (weztermDeclared) return weztermDeclared
      if (appJob && kittyTarget && ctx.backendName === "ghostty-native") {
        const declared = declaredD2InterfaceAbsence(
          ctx,
          lib,
          definition.id,
          APP_JOB_OSCS,
          "ghostty-native",
          "host-effect-h4",
          undefined,
          () => {
            const ver = ctx.runtimeIdentity?.kind === "native" ? ctx.runtimeIdentity.engineVersion : "1.3.1"
            return `Ghostty ${ver} native bridge exposes no public state, report or payload route for OSC ${kittyTarget.code.code} at this audited engine/bridge identity.`
          },
        )
        if (declared) return declared
      }
      const identity = ctx.runtimeIdentity
      const vt100Audited = hasAuditedOscInterfaceAbsence(ctx, "vt100-rust-d2")
      const vt100Rust0181 = identity?.engineVersion === "0.18.1"
      const vt100Reason = vt100Rust0181 ? VT100_RUST_0181_D2_DECLARATIONS[definition.id] : reason
      if (vt100Audited && vt100Reason) {
        return declaredUntestableResult(vt100Reason, { backend: ctx.backendName, runtimeIdentity: ctx.runtimeIdentity })
      }
      // The 0.18.1 callback drops the space from an unhandled CSI 9 SP p; a made-up command beside it loses its own.
      const vt100Report = !vt100Audited
        ? undefined
        : vt100Rust0181 && definition.id === "modes.decsscls" && vt100Target
          ? { ...vt100Target, code: { kind: "csi" as const, code: "9p" } }
          : vt100Target
      const hostEffectReport = appJob && ["vt100", "vt220", "ghostty"].includes(ctx.backendName)
      const ghosttyCsiReport =
        ctx.backendName === "ghostty" &&
        (decsace || definition.id === "modes.decsscls") &&
        hasAuditedOscInterfaceAbsence(ctx, "ghostty-web-d2")
      const r1Report =
        ctx.backendName === "libvterm" &&
        hasAuditedOscInterfaceAbsence(ctx, "libvterm-r1") &&
        auditedLibvtermR1Sources(identity)
      const target =
        r1Report && libvtermTarget
          ? libvtermTarget
          : hostEffectReport
            ? kittyTarget
            : ghosttyCsiReport && vt100Target
              ? {
                  ...vt100Target,
                  code: { kind: "csi" as const, code: decsace ? "*2x" : " p" },
                }
              : vt100Report
                ? vt100Report
                : ctx.backendName === "kitty" && auditedKittyIdentity(identity)
                  ? kittyTarget
                  : undefined
      if (!target) return lib(ctx)
      const before = reportBeforeTarget(ctx)
      const result = lib(ctx)
      if (reportsDecidedOutcome(result)) return result
      const cursor = ctx.getCursor()
      return (
        unhandledSequenceVerdict(
          ctx,
          target,
          (target.code ?? target.codes[0])?.kind === "osc" || r1Report
            ? {
                feed: "\x1b]2;" + UNHANDLED_OSC_CONTROL_TITLE + "\x07",
                applied: () => ctx.getTitle() === UNHANDLED_OSC_CONTROL_TITLE,
              }
            : {
                feed: "\x1b[0m\x1b[1mC",
                applied: () => ctx.getCell(cursor.y, cursor.x).bold === true,
                cleanup: "\x1b[0m",
              },
          { featureId: definition.id, ...(result.response !== undefined && { body: result.response }) },
          hostEffectReport
            ? {
                proves: { kind: "osc", code: "2" },
                arm: () => ({
                  feed: "\x1b[0m\x1b[1mC",
                  applied: () => ctx.getCell(cursor.y, cursor.x).bold === true,
                  cleanup: "\x1b[0m",
                }),
              }
            : undefined,
          before,
        ) ?? result
      )
    },
  }
}
