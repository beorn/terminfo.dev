import { PROBE_STATUSES, SILENCE_RULES, frameDigests } from "./types.ts"
import { createHash } from "node:crypto"
import type { NotTestedCoverageResult, ProbeTestInput, SilenceDeclaration } from "./types.ts"
import type {
  ProbeAttempt,
  Observation,
  NotTestedCoverage,
  ProbeAssertion,
  UngradedDiagnostic,
  ProbeResult,
  ProbeSuiteManifest,
  RunDraft,
  CollectorSelection,
  CollectorAttempt,
} from "./types.ts"
import type {
  AssertionType,
  CaptureLocated,
  CaptureRequest,
  ObservationFrame,
  ObservationOutcome,
  ProbeDefinition,
  ProbeCallbackResult,
  MeasuredProbeCallbackResult,
  ExecutionOnlyProbeCallbackResult,
  TerminalQueryOutcome,
  LibProbeSource,
  TermProbeSource,
  UnhandledSequence,
  HostGap,
} from "./types.ts"
import { evidenceRuntimeIdentity } from "./runtime-identity.ts"
import { raiseRefusedCapture } from "./refused-capture.ts"
import { CALIBRATION_SOLID_PAINT } from "./calibrated-capture-geometry.ts"
import { DECIDED_ON, decidedOn } from "./deciding-calls.ts"
import { graphemeModeQualifier } from "./grapheme-mode-qualifier.ts"
import { MUX_SMOOTH_SCROLL_ROW, waitingForOuterLog, writeMuxOuterControls } from "./mux-outer-rows.ts"
import { macSmoothScrollStreamResult } from "./mac-smooth-scroll-stream.ts"
import { macSyncOutputStreamResult } from "./mac-sync-output-stream.ts"
import { sourceNow } from "./source-clock.ts"

/** Translate a screen row into the absolute buffer retained by the library source. */
export function activeScreenRow(ctx: LibProbeSource, row: number): number {
  const { totalLines, screenLines } = ctx.getScrollback()
  return Math.max(0, totalLines - screenLines) + row
}

export async function focusWithPlainKeyReadback(ctx: TermProbeSource): Promise<ProbeCallbackResult | null> {
  if (!ctx.input || !ctx.readInput) {
    return notTestedResult("Focus needs owned key injection and stdin readback", { key: "a" })
  }
  const input = ctx.input
  const readback = await ctx.readInput(/(a)/, 2000, () => input.injectKey("a"))
  if (readback?.[1] !== "a") {
    return notTestedResult("The row's injected plain focus key a was not read back", { key: "a", readback })
  }
  return null
}

export const ADAPTER_SOURCE_AUDITS = {
  ghosttyNativeH4: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "d15e83634be3aa1bf2df9b58eb2f6376af800808",
  },
  // R3's qualified native rebuild retains the earlier H4 adapter cohort above.
  ghosttyNativeR3: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "9bda39988b0af9c66fcc342ca477cf9daab2f5ac",
  },
  ghosttyNativeR372ef06ec: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "72ef06ecf72f2509c097aff3260914d098ff010a",
  },
  // Ghostty 1.4.0 (v1.4.0, 83fb9562): backend.ts moves only capabilities.version 1.3.1 -> 1.4.0.
  ghosttyNative140: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "c9956493fc132c3ef6b133544f329d51b7ded5a4",
  },
  // Termless a505a2a8 forwards Ghostty's native replies and uses host geometry for window and mouse reports.
  ghosttyNativeA505a2a8: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "1e04ee4c4836a1fe80d75c05fb9c12de04ad12ad",
  },
  // #44173: audited against libghostty-vt 1.1.0 and the measured native bridge.
  ghosttyNativeVt110: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "3cf300e48453e1c9b501b5778fda2f25a31846d2",
  },
  // Termless 0.15.1 wires libghostty-vt's unknown-sequence report.
  ghosttyNativeVt110R0151: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "0a9cad4948474be7720c15bb8b1e6fce35eeaeec",
  },
  kittyH4: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "4cfc0a1707e4c92211c501cd27d8e1944ebe66db",
    "packages/kitty/build/bridge.py": "c78e427917d4e22453414db76c4d52509cc8b82f",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "20b976ba87de032248a787fcb8b5adc64c640f07",
    "packages/kitty/build/native-mode-layout.receipt.json": "1e1e450aa08538ffb2d7ba80d45015aae4d86921",
  },
  kittyPixel: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "e62a355791eb48369620caa44fe60a989a7c2501",
    "packages/kitty/build/bridge.py": "473d25a335c4e739f915a254625607f617ed9d1e",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "20b976ba87de032248a787fcb8b5adc64c640f07",
    "packages/kitty/build/native-mode-layout.receipt.json": "1e1e450aa08538ffb2d7ba80d45015aae4d86921",
  },
  // termless 343c2e5d (e62a3557..f8c227b9): backend.ts differs only in two OSC 133 B comment lines above semanticPrompts.
  kittyF8c227b9: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "f8c227b927b805a3415efcc64968577848115033",
    "packages/kitty/build/bridge.py": "473d25a335c4e739f915a254625607f617ed9d1e",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "20b976ba87de032248a787fcb8b5adc64c640f07",
    "packages/kitty/build/native-mode-layout.receipt.json": "1e1e450aa08538ffb2d7ba80d45015aae4d86921",
  },
  // termless 1738b811 (vs 343c2e5d): layout.json moves only nativeModuleSha256 and the receipt only its build
  // record (sha256, recipe and flake-lock hashes, gcc 16.2.0, python 3.14.10); offsets, widths and adapter code
  // are unchanged (@cto bef7054c condition 4).
  kitty1738b811: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "f8c227b927b805a3415efcc64968577848115033",
    "packages/kitty/build/bridge.py": "473d25a335c4e739f915a254625607f617ed9d1e",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "b131e26069edf2129b4ff70aa2ce88c154dea811",
    "packages/kitty/build/native-mode-layout.receipt.json": "3e2dfd878a701eba5430a31948bc26a372ebdcfc",
  },
  // termless 3da7fd0e (34034, 34051), read against kitty1738b811: index.ts, backend.ts and layout.c unchanged.
  // bridge.py (473d25a3..94e5f97e, @cto read at 3da7fd0e) only replaces the hand-typed native module sha with the
  // build's kitty-native-identity.json, matched to the reviewed archive hash. native-mode-layout.json renames one field,
  // nativeModuleSha256 -> reviewedArchiveHash. The receipt moves its embedded copy of that field, the layout's sha256,
  // and recipeSha256 (layout.nix changed in 34034); compiler, python and flake-lock lines are 1738b811's. Same source
  // commit b2cb8712, same headers.
  kitty3da7fd0e: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "f8c227b927b805a3415efcc64968577848115033",
    "packages/kitty/build/bridge.py": "94e5f97e5933625355b5c988721027f684f9f204",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "37594baca0cbd3ebf847478a47db999d937506ba",
    "packages/kitty/build/native-mode-layout.receipt.json": "189dd4fdd9780f841756928e237490f75dfbb947",
  },
  // Kitty 0.51.1 (v0.51.1, 1dadc793): backend.ts moves only version/diagnostic guard 0.49.2 -> 0.51.1;
  // native-mode-layout.json + receipt rebuilt from pinned v0.51.1 headers (Screen size 7688).
  kitty0511: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "e00e156284a10096634cf86a8fea3aceefdae05d",
    "packages/kitty/build/bridge.py": "94e5f97e5933625355b5c988721027f684f9f204",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "fa207e9738a883bcbaa8933cfcdcd8d8417efa4c",
    "packages/kitty/build/native-mode-layout.receipt.json": "879e8c8d67f03be52055baa9eb7204d3eaf820e8",
  },
  // Termless 0.15.1 adds packages/kitty/src/diagnostics.ts.
  kitty0151: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "7b0d08f9d6e8e71c02d36429156015bac262eb99",
    "packages/kitty/src/diagnostics.ts": "d1c49d63e55be0f1b73bd88c0b05bf110c6c4fe0",
    "packages/kitty/build/bridge.py": "94e5f97e5933625355b5c988721027f684f9f204",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "fa207e9738a883bcbaa8933cfcdcd8d8417efa4c",
    "packages/kitty/build/native-mode-layout.receipt.json": "879e8c8d67f03be52055baa9eb7204d3eaf820e8",
  },
  // Termless 0.15.2 changes only diagnostics.ts: the prose rejection reader.
  kitty0152: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "7b0d08f9d6e8e71c02d36429156015bac262eb99",
    "packages/kitty/src/diagnostics.ts": "9d01171cda9fab58b1b823bb63dc91a827deb8b1",
    "packages/kitty/build/bridge.py": "94e5f97e5933625355b5c988721027f684f9f204",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "fa207e9738a883bcbaa8933cfcdcd8d8417efa4c",
    "packages/kitty/build/native-mode-layout.receipt.json": "879e8c8d67f03be52055baa9eb7204d3eaf820e8",
  },
  vt100: {
    "packages/vt100/src/index.ts": "99833d737402f9d1d8e3e257e3a255d8aa1facc3",
    "packages/vt100/src/backend.ts": "cdb8be8c5ebbba68a5920cfa4df27c9deb31745a",
  },
  vt220: {
    "packages/vt220/src/index.ts": "601dd26eb7e753a5396ebdf72f1ef8ee2cc4355f",
    "packages/vt220/src/backend.ts": "7369e3710e36aa649372fd09011ecfdd6ba47c73",
  },
  vterm: {
    "packages/vterm/src/index.ts": "cb5719799dcdd5ae24e6fcf0dcad9965035ce54c",
    "packages/vterm/src/backend.ts": "5d27c551161fe41af00ac587bd9484d6becbbc7a",
  },
  xtermjs: {
    "packages/xtermjs/src/index.ts": "550e10110ec2baaf326d2958319b03ee8208feba",
    "packages/xtermjs/src/backend.ts": "72dc827b2026af7736de722f7ff986a04f3fe883",
  },
  // These four backends were rebuilt at Termless 74b5c9c8 (#33939): each now declares
  // adapter-sources, osc-metadata and paste-encoding, and reply-delivery is gone. The cohorts above
  // stay declared so a run recorded before that pin still binds one.
  xtermjsAt74b5c9c8: {
    "packages/xtermjs/src/index.ts": "550e10110ec2baaf326d2958319b03ee8208feba",
    "packages/xtermjs/src/backend.ts": "82aac9a4eba3e3c013c587081853d0ddff4828db",
  },
  vt100At74b5c9c8: {
    "packages/vt100/src/index.ts": "99833d737402f9d1d8e3e257e3a255d8aa1facc3",
    "packages/vt100/src/backend.ts": "0368b2926f6bb8007a610a0a0e19f4f0cd86030e",
  },
  vt220At74b5c9c8: {
    "packages/vt220/src/index.ts": "601dd26eb7e753a5396ebdf72f1ef8ee2cc4355f",
    "packages/vt220/src/backend.ts": "1bbbbc6f44f99171bddd08d0a0731199be84684e",
  },
  vtermAt74b5c9c8: {
    "packages/vterm/src/index.ts": "cb5719799dcdd5ae24e6fcf0dcad9965035ce54c",
    "packages/vterm/src/backend.ts": "57f73e60c2a52c16147a6000b7c823be66afbd95",
  },
  // Read at Termless 0.15.1 (backend e1bbe2ea): getCwd, getNotifications and getOsc777Payloads are filled
  // only by the parser.registerOscHandler(7/9/777) callbacks this adapter registers; xterm.js keeps no such store,
  // so those rows stay "passed to the app". OSC 10/11/12 instead arrive on xterm.js's own typed onColor events and
  // already grade from the report request's answer. index.ts is the audited 550e1011.
  xtermjsR0151: {
    "packages/xtermjs/src/index.ts": "550e10110ec2baaf326d2958319b03ee8208feba",
    "packages/xtermjs/src/backend.ts": "e1bbe2ea971368fff2f977eccc216f2f1e75f356",
  },
  // #38825: the adapter records vterm.js's onClipboardWrite as the OSC 52 write witness; nothing else changed.
  vtermClipboardWrites: {
    "packages/vterm/src/index.ts": "cb5719799dcdd5ae24e6fcf0dcad9965035ce54c",
    "packages/vterm/src/backend.ts": "b22cb3efdb99aaa2a2af390c163b0eefe9752988",
  },
  // #41852, read against vt100At74b5c9c8 (0368b292..06031ba5, Termless 7d6d22b2 and after): backend.ts moves only
  // capabilities.version 0.13.1 -> 0.17.0 and declares hostHistory unavailable ("a DEC terminal keeps no lines that
  // scroll off the top"); no feed, parser, reply or encoding change. index.ts is the audited 99833d73.
  vt100HostHistory: {
    "packages/vt100/src/index.ts": "99833d737402f9d1d8e3e257e3a255d8aa1facc3",
    "packages/vt100/src/backend.ts": "06031ba57339d68d7c6c252c2baaea66df7331ea",
  },
  // #41852, read against vt220At74b5c9c8 (1bbbbc6f..ca67d652): the same two lines as vt100HostHistory.
  vt220HostHistory: {
    "packages/vt220/src/index.ts": "601dd26eb7e753a5396ebdf72f1ef8ee2cc4355f",
    "packages/vt220/src/backend.ts": "ca67d652812c593b5210f9d3516631e0ee1b37e4",
  },
  // Read against vt100HostHistory (06031ba5..e6de329b, Termless 0.15.1): backend.ts changes only
  // getCursor().style, "block" -> null (vt100.js keeps no cursor-style state); feed, parser, the forwarded
  // unhandled-sequence report and paste encoding are unchanged. index.ts is the audited 99833d73.
  vt100R0151: {
    "packages/vt100/src/index.ts": "99833d737402f9d1d8e3e257e3a255d8aa1facc3",
    "packages/vt100/src/backend.ts": "e6de329b050149923f6bb8dd66965ec2644ce89b",
  },
  // Read against vt220HostHistory (ca67d652..badf868a, Termless 0.15.1): the same one-line getCursor().style
  // change as vt100R0151. index.ts is the audited 601dd26e.
  vt220R0151: {
    "packages/vt220/src/index.ts": "601dd26eb7e753a5396ebdf72f1ef8ee2cc4355f",
    "packages/vt220/src/backend.ts": "badf868a9543a38c26a5f1f2866e173b76ff7802",
  },
  // #41852, read against xtermjsAt74b5c9c8 (82aac9a4..3038734b, Termless 642d6de0, which predates 74b5c9c8): the
  // adapter still declares reply-delivery. backend.ts imports adapterDeclaration and replyDelivery from
  // reply-delivery.ts (which never binds itself) instead of adapter-sources.ts, adds ReplyDeliveryExtension to its
  // type, "reply-delivery" to extensions and the replyDelivery field; feed, getCursor and onResponse are unchanged.
  xtermjsReplyDelivery: {
    "packages/xtermjs/src/index.ts": "550e10110ec2baaf326d2958319b03ee8208feba",
    "packages/xtermjs/src/backend.ts": "3038734b7e267c72f5aec90ab5366d2ab995ce6e",
  },
  ghostty: {
    "packages/ghostty/src/index.ts": "f4b9d9f3e13cc515b23abc739cab21bf971e8585",
    // Historical cohort retained for existing API/reply and source-review consumers.
    "packages/ghostty/src/backend.ts": "560146d5f929f31a8f973f809d97f91cf0e23fd6",
  },
  // Read at Termless 0.15.1 (backend 46d2a075): getToasts, getProgress and getCwd return the loaded
  // ghostty-web terminal's own stores, and getUnhandledSequences derives its entries from the engine's
  // "[ghostty-vt] warning(osc): …" diagnostics; the adapter registers no OSC handlers.
  ghosttyR0151: {
    "packages/ghostty/src/index.ts": "f4b9d9f3e13cc515b23abc739cab21bf971e8585",
    "packages/ghostty/src/backend.ts": "46d2a07575c8a35866a4621fd328133a5fad52da",
    "packages/ghostty/src/load-native.ts": "56f1eb8218a5d450635d8ab7ff0ec507eddd960c",
    "vendor/ghostty-web/dist/ghostty-web.js": "dc4d7cab5e0629d17d352cf114a4ffee91aed890",
  },
  libvterm: {
    "packages/libvterm/src/index.ts": "2b4708b1081e701b99893ca055ded781dc46cf25",
    "packages/libvterm/src/backend.ts": "eb513ccd443e30c7a869a8ba41f8126e1c0ddf00",
    "packages/libvterm/src/wasm-bindings.ts": "2bbd4d5cf59b8d53db8f5c0329d2ed7853c43e45",
    "packages/libvterm/wasm/libvterm.js": "1e784be87614ab924b96844009919b7c21ce150e",
  },
  libvterm3b7c0232: {
    "packages/libvterm/src/index.ts": "2b4708b1081e701b99893ca055ded781dc46cf25",
    "packages/libvterm/src/backend.ts": "d6db3f41fb255cbb3822238432ad3c535757c697",
    "packages/libvterm/src/wasm-bindings.ts": "9ff9e59c30efe03ca0ee6ec18faf9521d045323b",
    "packages/libvterm/wasm/libvterm.js": "a57d8193c36702e3d9f72e446a0677f5d0e83e2a",
  },
  libvterm712298af: {
    "packages/libvterm/src/index.ts": "2b4708b1081e701b99893ca055ded781dc46cf25",
    "packages/libvterm/src/backend.ts": "f0431b2b3b1824d3028e7a039d55278d2cddc0e8",
    "packages/libvterm/src/wasm-bindings.ts": "55ddc684464e525e63cd523d2d6a638c4c6dbcd9",
    "packages/libvterm/wasm/libvterm.js": "d28bc97333d33129c7c9764a331a3d47f088f7b3",
  },
  libvtermR1: {
    "packages/libvterm/src/index.ts": "2b4708b1081e701b99893ca055ded781dc46cf25",
    "packages/libvterm/src/backend.ts": "336a217c3d806caf47c34b355e0c081e45bdeb4b",
    "packages/libvterm/src/wasm-bindings.ts": "a983fb2cd6fc9a97c0d035a3a4bccb967f0bcfd4",
    "packages/libvterm/wasm/libvterm.js": "35ae07fbdb0fc67ee1a73477fe53ea6cff89a985",
    "src/terminal/key-mapping.ts": "a687ff18768ae42b315f689122bcef07244b036e",
  },
  // #38825: R1 plus a clipboard write log in the selection host, drained after each feed as the OSC 52 write witness.
  libvtermClipboardWrites: {
    "packages/libvterm/src/index.ts": "2b4708b1081e701b99893ca055ded781dc46cf25",
    "packages/libvterm/src/backend.ts": "bb82c5f62b1165f59bf65162d60c7e60145bdc88",
    "packages/libvterm/src/wasm-bindings.ts": "3b978073c42aed6d43cd8005ed3a924fc48deeb6",
    "packages/libvterm/wasm/libvterm.js": "5307346de664255376bc9565a0ac134a54777fac",
    "src/terminal/key-mapping.ts": "a687ff18768ae42b315f689122bcef07244b036e",
  },
  // Conceal forwarding changes the backend blob; exact native receipt and artifact audits bind the rebuilt Zig.
  ghosttyNative: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "427b9d4782a9924135ff0c32e2406b117df9cf22",
  },
  ghosttyNative0effe403: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "f403717f7c063d799c5de994b3ccc095edbcacd1",
  },
  ghosttyNative2d5e53cf: {
    "packages/ghostty-native/src/index.ts": "35c9e35a5d60625ce1135b65ff38ae9278495a18",
    "packages/ghostty-native/src/backend.ts": "f403717f7c063d799c5de994b3ccc095edbcacd1",
  },
  alacritty: {
    "packages/alacritty/src/index.ts": "b4154cbd6ef4a83ce2cbf3dcf26ff13d645efd05",
    // Cell.hidden readback (termless 2f73fc28, #31901) changes backend and native blobs; index and loader are unchanged.
    "packages/alacritty/src/backend.ts": "27b78b1264cd5d2ed72705ba36c9735b29e874c5",
    "packages/alacritty/native/src/lib.rs": "1779ff4f042f7f285ab3d396da039408b492be10",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  // Current Term/EventProxy/Processor cohort audited for OSC 7 and OSC 9 interface absence.
  alacritty23b6874c: {
    "packages/alacritty/src/index.ts": "b4154cbd6ef4a83ce2cbf3dcf26ff13d645efd05",
    "packages/alacritty/src/backend.ts": "fb86b6283d4ecaac4b97223bd6c9856c60aa7bbc",
    "packages/alacritty/native/src/lib.rs": "23b6874c921b03ab2ae99bfec61cd9f00b8cb5a8",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  alacritty0110: {
    "packages/alacritty/src/index.ts": "b4154cbd6ef4a83ce2cbf3dcf26ff13d645efd05",
    "packages/alacritty/src/backend.ts": "9ee6e4044b2a084b7181552362b7ee76f234dc14",
    "packages/alacritty/native/src/lib.rs": "23b6874c921b03ab2ae99bfec61cd9f00b8cb5a8",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  alacrittyClipboardReads: {
    "packages/alacritty/src/index.ts": "b4154cbd6ef4a83ce2cbf3dcf26ff13d645efd05",
    "packages/alacritty/src/backend.ts": "0de71779cb2e8edd52b3dfb68a6072ef82d1cf81",
    "packages/alacritty/native/src/lib.rs": "ff610d0d58e337627b81277856f63f5c6d263395",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  // Termless 0.13.0 enables Kitty keyboard in the native config. The OSC 7/9 interfaces are unchanged.
  alacrittyKittyKeyboard: {
    "packages/alacritty/src/index.ts": "b4154cbd6ef4a83ce2cbf3dcf26ff13d645efd05",
    "packages/alacritty/src/backend.ts": "0de71779cb2e8edd52b3dfb68a6072ef82d1cf81",
    "packages/alacritty/native/src/lib.rs": "5d3a2c69d4f8e2160097c4fdde6389e166593854",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  // Termless 0.15.0 adds getUnhandledSequences over the native unhandled-OSC collector.
  alacritty0150: {
    "packages/alacritty/src/index.ts": "b4154cbd6ef4a83ce2cbf3dcf26ff13d645efd05",
    "packages/alacritty/src/backend.ts": "e7bab44b6fa2dec41539c03dab3e164e6805b14f",
    "packages/alacritty/native/src/lib.rs": "2b210d6b9b8b9cdc493e4e8fe90e1c319049e157",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  wezterm: {
    "packages/wezterm/src/index.ts": "512606c5270ffd0cff55c1b70f5b3eda18a92df0",
    "packages/wezterm/src/backend.ts": "4b376877280d09535bc67a6f99fc5d68b40529e3",
    "packages/wezterm/native/src/lib.rs": "69a9d1ebc4fd86d46c131a378a9d897cdd6824b3",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  wezterm0110: {
    "packages/wezterm/src/index.ts": "512606c5270ffd0cff55c1b70f5b3eda18a92df0",
    "packages/wezterm/src/backend.ts": "e7b9d32395b3209ef48247c2e3d7f7f21cbd10a6",
    "packages/wezterm/native/src/lib.rs": "69a9d1ebc4fd86d46c131a378a9d897cdd6824b3",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  weztermSemanticCells: {
    "packages/wezterm/src/index.ts": "512606c5270ffd0cff55c1b70f5b3eda18a92df0",
    "packages/wezterm/src/backend.ts": "a260d3df32acf13ee7aedfbd4eabfc99c69330b9",
    "packages/wezterm/native/src/lib.rs": "7040dba8959e01fb6fde625e426b6059a5ef65f3",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  weztermClipboardImages: {
    "packages/wezterm/src/index.ts": "512606c5270ffd0cff55c1b70f5b3eda18a92df0",
    "packages/wezterm/src/backend.ts": "ce6d42d0617e899e608232f472b15d7185729d3b",
    "packages/wezterm/native/src/lib.rs": "924186a9a828d5545997086b424a20ea08f2b737",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  weztermPixelMouse: {
    "packages/wezterm/src/index.ts": "512606c5270ffd0cff55c1b70f5b3eda18a92df0",
    "packages/wezterm/src/backend.ts": "f88f15399ccff55caafbdc1f6ec0fb0ed70335a5",
    "packages/wezterm/native/src/lib.rs": "78ee118e3ae1ada92196bceb4c19022cffa9e474",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  // Termless 0.15.0 adds getUnhandledSequences.
  wezterm0150: {
    "packages/wezterm/src/index.ts": "512606c5270ffd0cff55c1b70f5b3eda18a92df0",
    "packages/wezterm/src/backend.ts": "e228a74cb68ff9d0c287cb45ade9822105882876",
    "packages/wezterm/native/src/lib.rs": "3671fa118d6c21e1504fbb27bce9ce6be5e0c893",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  // #41852, read against wezterm (Termless 642d6de0, before the mouse binding): backend.ts (4b376877..6d6b31c9) only
  // drops encodeMouse, its MouseEvent/MouseEncodingExtension types and "mouse-encoding"; lib.rs (69a9d1eb..a4ef23cf)
  // drops encode_mouse and inlines key_down and send_paste where the later encode_input helper factored them out,
  // with the same writer-boundary split (sync replies, take the buffer length, encode, sync, split_off the encoder's
  // bytes) so queued replies stay in order. index.ts and load-native.ts are the audited blobs. No row bound to the
  // wezterm cohorts by name accepts this one.
  weztermNoMouse: {
    "packages/wezterm/src/index.ts": "512606c5270ffd0cff55c1b70f5b3eda18a92df0",
    "packages/wezterm/src/backend.ts": "6d6b31c9c39ac866140dd704e440b7944e594a91",
    "packages/wezterm/native/src/lib.rs": "a4ef23cf46fb3d2fb6d554f8952adb3c5dc3293d",
    "src/load-native.ts": "34e142550085450ab02138184626716ad0d6b546",
  },
  vt100Rust: {
    "packages/vt100-rust/src/index.ts": "3ddb74f3ae1f79bb356952103853232f69211268",
    // Mouse-state binding (termless 286fddf6, #31295) changes the backend blob; parser and callbacks are unchanged.
    "packages/vt100-rust/src/backend.ts": "9b3477c0fedf8586430781e8f4d17019569af98b",
  },
  vt100RustDdabecd4: {
    "packages/vt100-rust/src/index.ts": "3ddb74f3ae1f79bb356952103853232f69211268",
    "packages/vt100-rust/src/backend.ts": "ddabecd4881be4f6b63f1c35f9c2265b53d35df4",
  },
  // Termless 0.13.0 returns null for an unreported cursor style. OSC metadata and reply handling are unchanged.
  vt100RustNullableCursor: {
    "packages/vt100-rust/src/index.ts": "3ddb74f3ae1f79bb356952103853232f69211268",
    "packages/vt100-rust/src/backend.ts": "1b4544712ef27c5f7f5432d1488352e9735b3140",
  },
  // #44173: audited against vt100 0.18.1 and the measured NAPI bridge.
  vt100Rust0181: {
    "packages/vt100-rust/src/index.ts": "3ddb74f3ae1f79bb356952103853232f69211268",
    "packages/vt100-rust/src/backend.ts": "3e6ede56a092046ee7af2ef1b6bca5cffbb49c63",
  },
  kitty: {
    "packages/kitty/src/index.ts": "3f207f911646613cdc3d8b04f155f0686a96a077",
    "packages/kitty/src/backend.ts": "88dd0f299e059457946b92edfc6eb324ac3c7e30",
    "packages/kitty/build/bridge.py": "95a46fee6da18621bf9293f5acddc18ff357d349",
    "packages/kitty/build/layout.c": "f58c0e943ad60daf20d54360184e039e16ff3826",
    "packages/kitty/build/native-mode-layout.json": "20b976ba87de032248a787fcb8b5adc64c640f07",
    "packages/kitty/build/native-mode-layout.receipt.json": "1e1e450aa08538ffb2d7ba80d45015aae4d86921",
  },
} as const

/**
 * The next version of an audited adapter, read against it: only these files changed, and every reading the entry
 * stands for still holds. One line here instead of a new entry in every check, where a forgotten one silently costs
 * results (#48888).
 *
 * Termless 3dcc6dce, read 2026-12-27 (#48916): the backends take or refuse asShipped, which leaves out what the
 * adapter adds. Besides, Alacritty answers clipboard questions up to 8 MiB per feed, WezTerm caps the size of a picture
 * and takes none from a file, and vt100.js and vt220.js name
 * version 0.17.1.
 *
 * Termless c7678e53, read 2026-12-29: Ghostty native and vt100 (Rust) start as shipped too, so what only the adapter adds
 * is gone (vt100: mouse reports, notifications, the current folder, the history); Kitty only words a refusal differently.
 */
type AdapterUpdates = Partial<Record<keyof typeof ADAPTER_SOURCE_AUDITS, Readonly<Record<string, string>>>>
const ADAPTER_SOURCE_SUCCESSORS: readonly AdapterUpdates[] = [
  {
    xtermjsR0151: { "packages/xtermjs/src/backend.ts": "9b74928b1bf49050d74a11efb72205268631fc46" },
    vtermClipboardWrites: { "packages/vterm/src/backend.ts": "a2d8ba73693b7fe99e4959fc018df6ff3fc9c759" },
    vt100R0151: { "packages/vt100/src/backend.ts": "51eb7e8fac77fb61691358260992ed839aa69efc" },
    vt220R0151: { "packages/vt220/src/backend.ts": "b4f2b13acef8a0fca56481a43009b50931372b67" },
    libvtermClipboardWrites: { "packages/libvterm/src/backend.ts": "554e8b013bb7666f1923730ac4791c7aabe8c5a9" },
    ghosttyNativeVt110R0151: {
      "packages/ghostty-native/src/backend.ts": "75af562d0fe47ee82215c0505ced8fcebee65c1e",
    },
    // The bridge refuses pictures from this machine's files and shared memory; everything else reads as before.
    kitty0152: {
      "packages/kitty/src/backend.ts": "cb36837c16ae1be1d6ab0d01a8c2cb7afb2760a2",
      "packages/kitty/build/bridge.py": "fed68cdca68397d054faaac16f04eb9b3d80b93b",
    },
    vt100Rust0181: { "packages/vt100-rust/src/backend.ts": "3c2e50ae43f2621d80d400a53486dcb7bec4418f" },
    alacritty0150: {
      "packages/alacritty/src/backend.ts": "53a5a00e024a9250be4b6b4b0ee9caf9f230a794",
      "packages/alacritty/native/src/lib.rs": "cb69abceb921b5e8db24f474f8d9bd1600033cc4",
    },
    wezterm0150: {
      "packages/wezterm/src/backend.ts": "d9f0672d0e1bb1771d9465f70d8098e82a948daa",
      "packages/wezterm/native/src/lib.rs": "67deaf12f63fd9bd937d5621f669d7a48b698e38",
    },
  },
  // Compare each complete build separately. A bridge from one build paired with another's
  // backend is not an audited adapter. Key events now carry press/release, and Kitty forwards
  // shifted capitals. Alacritty advertises the existing OSC report. Ghostty-web still refuses
  // asShipped because the bundled runtime includes patches.
  {
    ghosttyR0151: { "packages/ghostty/src/backend.ts": "e4fc6ded987eecf2de2d7b2ff22dfcffc28a138c" },
    ghosttyNativeVt110R0151: {
      "packages/ghostty-native/src/backend.ts": "479973288aae3a120ccd2143b2aba2c5e8c382b6",
    },
    kitty0152: {
      "packages/kitty/src/backend.ts": "43e56f69e3f103a1860be89c11d9608b082906cf",
      "packages/kitty/build/bridge.py": "e618273129ddf3ab94df514d661ff0832b7b7690",
    },
    libvtermClipboardWrites: {
      "packages/libvterm/src/backend.ts": "7655ac8ece18bd22b562b925deeca9f389e34018",
      "src/terminal/key-mapping.ts": "3e7191aaab30aae1781526628f7be09b96a59ab1",
    },
    alacritty0150: {
      "packages/alacritty/src/backend.ts": "3cf1381c6c99a7bbd021a950b2c1ce7410b85572",
      "packages/alacritty/native/src/lib.rs": "cb69abceb921b5e8db24f474f8d9bd1600033cc4",
    },
    wezterm0150: {
      "packages/wezterm/src/backend.ts": "c13768b31e5070ce781a2b69c00c06eb8e339478",
      "packages/wezterm/native/src/lib.rs": "bf57a1ee66b72ae83b06435e881dd95af9de03e0",
    },
  },
  // The as-shipped reset calls the library directly. Neither adapter changes its OSC readers.
  {
    xtermjsR0151: { "packages/xtermjs/src/backend.ts": "3b06d1a42071f62ef15d049f64a1e7eb3aa9b6fb" },
    libvtermClipboardWrites: {
      "packages/libvterm/src/backend.ts": "55e08dac73e495a7e4f742630a92296c3804c459",
      "src/terminal/key-mapping.ts": "3e7191aaab30aae1781526628f7be09b96a59ab1",
    },
  },
  // Reads DECSCUSR from xterm.js private modes. The host callbacks and OSC readers are unchanged.
  { xtermjsR0151: { "packages/xtermjs/src/backend.ts": "c2207b6d8c15aceb3355fc5e7e732e394aaee878" } },
  // xterm.js reports its public alternate buffer length alongside the active row count.
  { xtermjsR0151: { "packages/xtermjs/src/backend.ts": "7e93aabda440843df0bce7175733f6d9c60b4e2f" } },
  // Termless 60310992: xterm.js reads an underline's form and color in the cell's own row, with history in front too.
  // libvterm, as shipped, hands a clipboard question to the app. The OSC readers of both are unchanged.
  {
    xtermjsR0151: { "packages/xtermjs/src/backend.ts": "ed0935673561f96d69f9b48cea17ad86cf840dcb" },
    libvtermClipboardWrites: {
      "packages/libvterm/src/backend.ts": "220820a3d396ec91bc14e44e1ca41d506421cab5",
      "packages/libvterm/src/wasm-bindings.ts": "2581bb4a6896a1e798bc9b54083ac950f0d10db5",
      "packages/libvterm/wasm/libvterm.js": "9040de781f32756bf07d0fef4df88991a09ced56",
      "src/terminal/key-mapping.ts": "3e7191aaab30aae1781526628f7be09b96a59ab1",
    },
  },
  // Termless 7c45fcd1: both name refused control sequences too, and Alacritty lists the events it sends.
  {
    alacritty0150: {
      "packages/alacritty/src/backend.ts": "a68d293ca2516359b7582ac1225a4ffd20239fb3",
      "packages/alacritty/native/src/lib.rs": "cfa0ff9a0e8acbc0a81db3774d3fad3a47f7ab05",
    },
    wezterm0150: {
      "packages/wezterm/src/backend.ts": "c13768b31e5070ce781a2b69c00c06eb8e339478",
      "packages/wezterm/native/src/lib.rs": "266a071740cf68ee46a6a3070fbcb7389fb908fd",
    },
  },
  // Termless 5382c87d: Kitty's own window code answers OSC 7501.
  {
    kitty0152: {
      "packages/kitty/src/backend.ts": "43e56f69e3f103a1860be89c11d9608b082906cf",
      "packages/kitty/build/bridge.py": "acb2676d90dad3116aa986c688761616f8354bed",
    },
  },
  // Termless d4705535: these report every command their library names only in its own log. Their other readers are unchanged.
  {
    ghosttyR0151: { "packages/ghostty/src/backend.ts": "7429bec98f58972ad747a2f1d18dea309aa39da0" },
    xtermjsR0151: { "packages/xtermjs/src/backend.ts": "35e249ffddd8460aa55aeb64d2ab31663e3ecdcb" },
    ghosttyNativeVt110R0151: {
      "packages/ghostty-native/src/backend.ts": "71e015ec9c433ac7ddf9e52f87083d55e6e3e00e",
    },
  },
]

export function auditedAdapterSources(
  identity: LibProbeSource["runtimeIdentity"],
  engine: keyof typeof ADAPTER_SOURCE_AUDITS,
): boolean {
  const audited: Readonly<Record<string, string>> = ADAPTER_SOURCE_AUDITS[engine]
  const sources = evidenceRuntimeIdentity(identity)?.adapterSources
  const matches = (blobs: Readonly<Record<string, string>>) =>
    sources?.length === Object.keys(blobs).length && sources.every((source) => blobs[source.path] === source.blobOid)
  return (
    matches(audited) ||
    ADAPTER_SOURCE_SUCCESSORS.some((updates) => {
      const successor = updates[engine]
      return successor !== undefined && matches({ ...audited, ...successor })
    })
  )
}

/**
 * libvterm R1's audited adapter, before or after the OSC 52 write witness (#38825). The witness adds only a clipboard
 * write log, so every R1 reading (pixel mouse, the native OSC report route) holds for both.
 */
export function auditedLibvtermR1Sources(identity: LibProbeSource["runtimeIdentity"]): boolean {
  return auditedAdapterSources(identity, "libvtermR1") || auditedAdapterSources(identity, "libvtermClipboardWrites")
}

/**
 * The audited kitty library, 0.49.2 or 0.51.1: the engine version, the upstream commit the run read from the loaded binary
 * (KITTY_VCS_REV), and an audited adapter cohort. kitty-official is upstream's prebuilt archive with only
 * interpreter and runpath fixups, so its binary bytes move with every derivation edit while the engine does not;
 * the binary sha stays in the record and decides nothing (@cto bef7054c, the vt100-rust shape of 90d6183a).
 */
export function auditedKittyIdentity(identity: LibProbeSource["runtimeIdentity"]): boolean {
  if (identity?.kind !== "native") return false
  if (
    identity.engineVersion === "0.49.2" &&
    identity.provenance.sourceCommit === "b2cb871254fbdac19a085188813c8dfb258b95cd"
  ) {
    return (["kittyH4", "kittyPixel", "kittyF8c227b9", "kitty1738b811", "kitty3da7fd0e"] as const).some((cohort) =>
      auditedAdapterSources(identity, cohort),
    )
  }
  if (
    identity.engineVersion === "0.51.1" &&
    identity.provenance.sourceCommit === "1dadc7931b7ccfa1b05d2fbe044e1c094e766862"
  ) {
    return (
      auditedAdapterSources(identity, "kitty0511") ||
      auditedAdapterSources(identity, "kitty0151") ||
      auditedAdapterSources(identity, "kitty0152")
    )
  }
  return false
}

export function unauditedAdapterSourceDiagnostic(
  backend: string,
  identity: LibProbeSource["runtimeIdentity"],
): string | undefined {
  const sources = evidenceRuntimeIdentity(identity)?.adapterSources
  if (!sources?.length) return undefined
  const cohorts = Object.keys(ADAPTER_SOURCE_AUDITS) as (keyof typeof ADAPTER_SOURCE_AUDITS)[]
  if (cohorts.some((cohort) => auditedAdapterSources(identity, cohort))) return undefined
  const unmatched = sources.filter(
    (source) =>
      !cohorts.some((cohort) => {
        const expected = ADAPTER_SOURCE_AUDITS[cohort] as Record<string, string>
        return expected[source.path] === source.blobOid
      }),
  )
  const detail =
    unmatched.length > 0
      ? `unmatched blob(s): ${unmatched.map((source) => `${source.path}@${source.blobOid}`).join(", ")}`
      : `declared blob(s): ${sources.map((source) => `${source.path}@${source.blobOid}`).join(", ")}`
  return `[unaudited-adapter-sources] ${backend}: adapterSources matches no ADAPTER_SOURCE_AUDITS cohort (${detail})`
}

/** What one push/pop stack fixture's final read shows (#31904). */
export type StackReading = "restored" | "earlier" | "persisted" | "other"

/**
 * Per-operation verdict over two stack fixtures (#31904, @cto 6e4f7300). The POP fixture (set A,
 * push, set B, pop) and the PUSH fixture (set A, set B, push, set C, pop) run in every arm, and each
 * row grades only its own operation:
 * - POP passes when its fixture restores the pushed non-default A and the PUSH fixture restored a
 *   saved state; PUSH passes when its fixture restores B, the state current at push time, and the
 *   POP fixture shows pop restores.
 * - PUSH alone is negative when an earlier state returns while the POP fixture shows pop restores:
 *   push saved no snapshot of the current state.
 * - Nothing restored in either fixture is the joint negative both rows carry: push then pop
 *   restored no earlier state. Any other combination, including fixtures that disagree, is null.
 */
export function decideStackOperation(
  operation: "push" | "pop",
  pop: StackReading,
  push: StackReading,
): { pass: boolean | null; note?: string } {
  if (pop === "persisted" && push === "persisted") {
    return { pass: false, note: "push then pop restored no earlier state" }
  }
  if (operation === "pop") {
    return pop === "restored" && (push === "restored" || push === "earlier")
      ? { pass: true }
      : { pass: null, note: `POP fixture ${pop}, PUSH fixture ${push}: no pop-only observation` }
  }
  if (pop === "restored" && push === "restored") return { pass: true }
  if (pop === "restored" && push === "earlier") {
    return { pass: false, note: "an earlier state returned while pop restores: push saved no current snapshot" }
  }
  return { pass: null, note: `POP fixture ${pop}, PUSH fixture ${push}: no push-only observation` }
}

/**
 * A stack row's headless result. A null verdict observed neither operation, so it is a coverage
 * record (PROBE TODO, the review the ruling names), never a PROBE INVALID: nothing in the harness
 * failed (@cto 19664c4c). A broken measurement keeps its own parserStateResult(null, ...) failure.
 */
export function stackStateResult(
  verdict: { pass: boolean | null; note?: string | undefined },
  expected: string,
  state: object,
  assertionType: AssertionType = "buffer_state",
): ProbeCallbackResult {
  if (verdict.pass === null) return notTestedResult(verdict.note ?? "no stack operation was observed", state)
  return parserStateResult(verdict.pass, expected, state, verdict.note, undefined, assertionType)
}

/** Mark an absent-reply failure without deciding producer absence from silence. */
export function replyFailure(reason: string): ExecutionOnlyProbeCallbackResult {
  return {
    pass: false,
    note: reason,
    tests: [{ id: "criterion", status: "probe-invalid", reason }],
    replyFailureTestIds: ["criterion"],
  }
}

/**
 * Mark a read-method gap: the probe ran, but this terminal gave it no way to read the answer here — it has no
 * owned reader, or a control the probe injected did not read back. The row stays open (probe-todo); only a
 * broken fixture is probe-invalid (@cto 91ec1211, 2026-11-13).
 */
export function methodUnavailable(reason: string): ExecutionOnlyProbeCallbackResult {
  return {
    pass: false,
    note: reason,
    tests: [{ id: "criterion", status: "probe-todo", reason }],
    replyFailureTestIds: ["criterion"],
  }
}

/**
 * Read the starting window title before a title probe mutates it. When the hosted runner declares no title
 * reader for this app ("Hosted Darwin title read..."), that is a missing read method (probe-todo), not a
 * broken fixture (#39486, @cto 91ec1211).
 */
export async function readOwnedTitleOrUnavailable(
  read: () => Promise<string>,
): Promise<{ ok: true; title: string } | { ok: false; result: ExecutionOnlyProbeCallbackResult }> {
  try {
    return { ok: true, title: await read() }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/^Hosted Darwin title read\b/i.test(message)) {
      return { ok: false, result: methodUnavailable(message) }
    }
    throw error
  }
}

/** An operational cleanup failure replaces reply intent on the object already being returned. */
export function cancelReplyFailure(result: ProbeCallbackResult): ProbeCallbackResult {
  const unmarked = result as { replyFailureTestIds?: readonly string[] }
  delete unmarked.replyFailureTestIds
  return result
}

/**
 * A fixture that could not restore the surface after its controls records that on the reading it produced
 * (@cto 1676cf8a, slice 2): the reading is the measurement, the restore is our own hygiene. The cleanup
 * supersedes reply absence, so a reply marker is never attached to a failure the probe caused itself.
 */
export function cleanupReading(result: ProbeCallbackResult, cleanup: string): ProbeCallbackResult {
  const carried = cancelReplyFailure({ ...result })
  return { ...carried, note: carried.note ? `${carried.note}; ${cleanup}` : cleanup }
}

/**
 * A title test's reading when our own reset of the title was not read back. The same reader shows the reset and the
 * tested title, so a title that "didn't change" may only mean that the reader stopped (iTerm2 3.7.10, run 823c87e6):
 * Unsupported becomes no result. A title that did change was seen, so Supported stays and carries the note.
 */
export function titleResetUnseen(result: ProbeCallbackResult, cleanup: string, state: object): ProbeCallbackResult {
  if (result.observation?.outcome !== "unsupported") return cleanupReading(result, cleanup)
  return notTestedResult(
    `Open: the title never went back to the one from before the test, so our reader may have stopped, and an unchanged title doesn't decide the result. ${cleanup}`,
    state,
  )
}

/** The reading a callback produced. Reaching a callback's return without one is a bug in its control flow. */
export function callbackReading(result: ProbeCallbackResult | undefined): ProbeCallbackResult {
  if (result === undefined) throw new Error("A probe callback reached its return without a reading")
  return result
}

/**
 * The failure a probe is already propagating, carrying one more fact: the restore the fixture could not
 * complete. An Error is returned as the same object, so its type, identity and message survive and only the
 * detail is appended; anything else thrown is wrapped, because a primitive or plain object cannot carry the
 * detail at all. The caller throws the result from `finally` — assigning it to a local would leave the
 * original value propagating and silently drop the detail (that is why a wrapper only works when thrown).
 */
export function withCleanupDetail(failure: unknown, cleanup: string): unknown {
  if (failure instanceof Error) {
    if (!failure.message.includes(cleanup)) failure.message = `${failure.message}; ${cleanup}`
    return failure
  }
  return new Error(`${String(failure)}; ${cleanup}`)
}

/** Add completed producer evidence only where the callback explicitly requested it. */
export function withReplyFailureEvidence(
  featureId: string,
  result: ProbeCallbackResult,
  evidence:
    | {
        producer: "TTY"
        attempts: readonly {
          sequence: string
          received: string
          timeoutMs: number
          match: readonly string[] | null
          reason: TerminalQueryOutcome["reason"]
        }[]
      }
    | {
        producer: "headless"
        attempts: readonly { sequence: string; received: string; timeoutMs: null }[]
      },
): ProbeCallbackResult {
  if (!("replyFailureTestIds" in result) || !result.replyFailureTestIds?.length) return result
  const marked = new Set(result.replyFailureTestIds)
  for (const id of marked) {
    if (
      !result.tests?.some((test) => test.id === id && (test.status === "probe-todo" || test.status === "probe-invalid"))
    ) {
      throw new Error(
        `Callback ${featureId} reply marker ${id} must name an open or invalid test; fix the callback builder use`,
      )
    }
  }
  const attempts =
    evidence.producer === "TTY"
      ? evidence.attempts.map((entry) => ({
          sent: entry.sequence,
          received: entry.received === "" ? null : entry.received,
          timeoutMs: entry.timeoutMs,
          matchState:
            entry.match !== null
              ? ("matched" as const)
              : entry.reason === "timeout"
                ? ("timeout" as const)
                : ("no-match" as const),
        }))
      : evidence.attempts.map((entry) => ({
          sent: entry.sequence,
          received: entry.received === "" ? null : entry.received,
          timeoutMs: null,
          matchState: "no-match" as const,
        }))
  const replyFailure = { producer: evidence.producer, attempts }
  return {
    ...result,
    tests: result.tests?.map((test) =>
      marked.has(test.id) && (test.status === "probe-invalid" || test.status === "probe-todo")
        ? { ...test, replyFailure }
        : test,
    ) as ExecutionOnlyProbeCallbackResult["tests"],
  }
}

function collectorRecord(rawReplies: Record<string, string>, key: string): Record<string, unknown> | undefined {
  const raw = rawReplies[key]
  if (raw === undefined) return undefined
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (cause) {
    throw new Error(`Invalid ${key}: retained record is not JSON`, { cause })
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${key}: expected a retained object`)
  }
  return value as Record<string, unknown>
}

export function collectorIds(value: unknown, key: string): string[] {
  if (!Array.isArray(value) || !value.every((id): id is string => typeof id === "string" && id.length > 0)) {
    throw new Error(`Invalid ${key}: expected resolved probe ids`)
  }
  return [...value]
}

const SELECTION_SOURCE_KEY = "collector.selectionSource"
const COHORT_MISSING_KEY = "collector.cohortMissingIds"

/**
 * Absence is legacy evidence, never an inferred full selection. A stored run that records a selection
 * but no source reads `source: "unknown"` (#45070): the reader names what it does not know instead of
 * guessing `cohort`. A malformed source or missing-id list is refused by name.
 */
export function readCollectorSelection(rawReplies: Record<string, string>): CollectorSelection | undefined {
  const value = collectorRecord(rawReplies, "collector.selection")
  if (value === undefined) return undefined
  const ids = collectorIds(value.ids, "collector.selection")
  const rawSource = rawReplies[SELECTION_SOURCE_KEY]
  const source: CollectorSelection["source"] | undefined =
    rawSource === undefined ? "unknown" : rawSource === "cohort" || rawSource === "explicit" ? rawSource : undefined
  if (source === undefined) {
    throw new Error(`Invalid ${SELECTION_SOURCE_KEY}: expected "cohort" or "explicit"`)
  }
  const rawMissing = rawReplies[COHORT_MISSING_KEY]
  let cohortMissingIds: string[] | undefined
  if (rawMissing !== undefined) {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawMissing)
    } catch (cause) {
      throw new Error(`Invalid ${COHORT_MISSING_KEY}: retained record is not JSON`, { cause })
    }
    cohortMissingIds = collectorIds(parsed, COHORT_MISSING_KEY)
    if (source !== "explicit") {
      throw new Error(`Invalid ${COHORT_MISSING_KEY}: only an explicit selection omits cohort ids`)
    }
  }
  return { ids, source, ...(cohortMissingIds !== undefined && { cohortMissingIds }) }
}

/**
 * One line naming a recorded selection for a reader (#45070): its source, and for an explicit list the
 * cohort ids it omitted. A stored run from before the source was retained reads "unknown", never a
 * guessed cohort.
 */
export function describeCollectorSelection(selection: CollectorSelection): string {
  if (selection.source === "unknown") {
    return `selection source unknown (${selection.ids.length} ids; predates collector.selectionSource)`
  }
  if (selection.source === "cohort") return `cohort, ${selection.ids.length} ids`
  const missing = selection.cohortMissingIds ?? []
  if (missing.length === 0) return `explicit, ${selection.ids.length} ids (no cohort id omitted)`
  return `explicit, ${selection.ids.length} of ${selection.ids.length + missing.length}, missing ${missing.join(", ")}`
}

/** Decode the retained start/outcome without manufacturing a time or a successful result. */
export function readCollectorAttempt(rawReplies: Record<string, string>): CollectorAttempt | undefined {
  const value = collectorRecord(rawReplies, "collector.collectionAttempt")
  if (value === undefined) return undefined
  const ids = collectorIds(value.ids, "collector.collectionAttempt")
  const result = value.result
  if (
    result !== undefined &&
    (typeof result !== "string" || !["started", "completed", "empty", "cancelled", "failed"].includes(result))
  ) {
    throw new Error("Invalid collector.collectionAttempt: unknown result")
  }
  if (
    (value.startedAt !== undefined &&
      (typeof value.startedAt !== "string" || !Number.isFinite(Date.parse(value.startedAt)))) ||
    ((result === undefined || result === "started" || result === "completed") && value.startedAt === undefined)
  ) {
    throw new Error("Invalid collector.collectionAttempt: recorded start required for a started attempt")
  }
  if ((result === "failed" || result === "cancelled") && typeof value.error !== "string") {
    throw new Error("Invalid collector.collectionAttempt: original error required")
  }
  if (result !== "failed" && result !== "cancelled" && value.error !== undefined) {
    throw new Error("Invalid collector.collectionAttempt: error requires a failed or cancelled result")
  }
  if (
    value.hostInputs !== undefined &&
    (typeof value.hostInputs !== "object" ||
      value.hostInputs === null ||
      Array.isArray(value.hostInputs) ||
      !Object.values(value.hostInputs).every((entry) => typeof entry === "string"))
  ) {
    throw new Error("Invalid collector.collectionAttempt: invalid retained host inputs")
  }
  return { ...value, ids } as CollectorAttempt
}

const UNSTARTED_PROBE_REASON = "Required probe test has not started"
const UNSELECTED_PROBE_REASON = "Not selected for this collection; no test was attempted."

/**
 * Record the schedule a run will follow, and where it came from (#45070). A bare id list with no
 * `cohort` is the suite's own cohort; passing the cohort names an explicit list and keeps the cohort
 * ids it omitted, by name. An already-read selection is copied as it stands, `unknown` included.
 */
export function recordCollectorSelection(
  draft: RunDraft,
  selection: readonly string[] | CollectorSelection,
  cohort?: readonly string[],
): void {
  const record: CollectorSelection = Array.isArray(selection)
    ? cohort === undefined
      ? { ids: [...selection], source: "cohort" }
      : { ids: [...selection], source: "explicit", cohortMissingIds: cohort.filter((id) => !selection.includes(id)) }
    : { ...selection, ids: [...selection.ids] }
  draft.rawReplies["collector.selection"] = JSON.stringify({ ids: record.ids })
  draft.rawReplies[SELECTION_SOURCE_KEY] = record.source
  if (record.source === "explicit") {
    draft.rawReplies[COHORT_MISSING_KEY] = JSON.stringify(record.cohortMissingIds ?? [])
  } else {
    delete draft.rawReplies[COHORT_MISSING_KEY]
  }
  const selected = new Set(record.ids)
  for (const result of draft.results) {
    if (
      result.status === "probe-todo" &&
      result.attempt.scope === "none" &&
      result.tests.length === 0 &&
      (result.reason === UNSTARTED_PROBE_REASON || result.reason === UNSELECTED_PROBE_REASON)
    ) {
      result.reason = selected.has(result.featureId) ? UNSTARTED_PROBE_REASON : UNSELECTED_PROBE_REASON
    }
  }
}

export function recordCollectorAttempt(draft: Pick<RunDraft, "rawReplies">, attempt: CollectorAttempt): void {
  draft.rawReplies["collector.collectionAttempt"] = JSON.stringify(attempt)
}

/** Host-cause citations bind the whole retained input record, including its collection outcome. */
export function collectorAttemptDigest(raw: string): string {
  return createHash("sha256").update(raw).digest("hex")
}

/** Keep the serialized state alongside the exact assertion that used it. */
export function parserStateResult(
  pass: boolean | null,
  expected: string,
  state: object,
  note?: string,
  sourceReviewReason?: string,
  assertionType: AssertionType = "buffer_state",
): ProbeCallbackResult {
  if (sourceReviewReason !== undefined && pass === true) {
    throw new Error("A positive parser state cannot require source review")
  }
  // A former source-negative verdict: source code never grades a probe (@cto 9fad23d7, #32246).
  if (sourceReviewReason !== undefined) {
    return notTestedResult(NO_SAME_PATH_CONTROL, state)
  }
  const response = JSON.stringify(state)
  const assertions: NonNullable<ProbeCallbackResult["assertions"]> | undefined =
    pass === null ? undefined : [{ assertionType, kind: pass ? "positive" : "negative", expected, observed: response }]
  return {
    pass: pass === true,
    response,
    ...(note && { note }),
    observation: {
      outcome: pass === null ? "inconclusive" : pass ? "supported" : "unsupported",
      ...(pass === null && { reason: "insufficient-evidence" as const }),
      assertionType,
      ...(note && { note }),
    },
    ...(assertions && { assertions }),
  }
}

/** The one reason text a library's own unhandled report may print (@cto 2026-11-05 07:25 appendix, condition 6). */
export const UNHANDLED_SEQUENCE_REASON = "library reported this sequence as unhandled"

/** The To do sentence when the library's unhandled-sequence report throws instead of answering. */
export const UNHANDLED_REPORT_THROWS =
  "To do: the library's unhandled-sequence report threw instead of answering, so no control in this run could read it."

/** The handled OSC 2 the report's control uses; its title reader proves the library acted on it. */
export const UNHANDLED_OSC_CONTROL_TITLE = "terminfo-unhandled-report-control"

/**
 * True when a library result already carries a decided outcome. Only an undecided result may be
 * replaced by the unhandled report, so no Supported or Unsupported answer changes because of it
 * (@cto 2026-11-05 07:25 appendix, condition 5). A pass without an observation counts as decided.
 * A marked fenced silence counts as decided too: the row's silence rule decides it in the recorder,
 * and no later fallback may replace that measurement (#33165).
 */
export function reportsDecidedOutcome(result: ProbeCallbackResult): boolean {
  const outcome = result.observation?.outcome
  return (
    result.pass === true ||
    outcome === "supported" ||
    outcome === "unsupported" ||
    outcome === "error" ||
    isFencedSilence(result.observation)
  )
}

/**
 * The made-up command a library's own report must name too, in the form it reports the measured one: a report that names
 * only commands from a list says nothing about support. None of these libraries reports a DCS or an ESC command.
 */
function madeUpBeside(backend: string, { kind, code }: UnhandledSequence) {
  if (kind === "osc") return { feed: "\x1b]1234567;control\x07", kind, code: "1234567", label: "OSC 1234567" }
  if (kind === "apc") return { feed: "\x1b_Zcontrol\x1b\\", kind, code: "Z", label: "APC Z" }
  // These three name a mode and an SGR number each by a branch of its own.
  if (["vt100", "vt100-rust", "vt220"].includes(backend)) {
    if (/^\?\d+[hl]$/.test(code)) return { feed: "\x1b[?12345h", kind, code: "?12345h", label: "CSI ? 12345 h" }
    if (/^[\d:;]+m$/.test(code)) return { feed: "\x1b[12345m", kind, code: "12345m", label: "SGR 12345" }
  }
  // Kitty and both Ghosttys leave the numbers out of what they name; the vt100 crate leaves out the space.
  const unnumbered = ["kitty", "ghostty", "ghostty-native"].includes(backend)
  if (code.startsWith("#")) {
    return { feed: "\x1b[12345#Z", kind, code: unnumbered ? "#Z" : "#12345Z", label: "CSI 12345 # Z" }
  }
  if (unnumbered) return { feed: "\x1b[12345%p", kind, code: "%p", label: "CSI 12345 % p" }
  return {
    feed: "\x1b[12345 ~",
    kind,
    code: backend === "vt100-rust" ? "12345~" : " 12345~",
    label: "CSI 12345 SP ~",
  }
}

/**
 * Case 1 consumer (@cto 2026-11-05 07:25 appendix): a library's own unhandled report decides a STATE cell
 * Unsupported only when the same run proves both controls on the same reader — a handled sequence adds no
 * entry and its own reader shows it applied, then the target adds one or more entries all carrying its
 * exact code, or the approved exact ordered list.
 * Anything else returns undefined, so the calling probe keeps its undecided branch; a source without the
 * member never reaches here, which keeps today's exact path (missing evidence, never a negative).
 *
 * Case 2 fallback (@cto 09:00 plan ruling R1): an engine that handles no OSC can never qualify the handled
 * OSC 2 control, so its own report could never decide an OSC cell. `fallback` may qualify an OSC target
 * with a handled non-OSC sequence — SGR 1 and bold — only in the same run that shows the OSC 2 control
 * added exactly one entry carrying `fallback.proves` while the title stayed unapplied: the engine reports
 * the OSC path and handles none of it. The fallback then reads its own baseline, so the control's entry is
 * never counted against the target's exact delta. A Case 1 engine whose title read answered never
 * reaches it, and every report length is compared exactly, so a bounded history that rolled decides
 * nothing rather than a wrong grade.
 */
export function unhandledSequenceVerdict(
  ctx: LibProbeSource,
  target: { readonly feed: string; readonly cleanup?: string; readonly note?: string } & (
    | { readonly code: UnhandledSequence; readonly codes?: never }
    | { readonly codes: readonly UnhandledSequence[]; readonly code?: never }
  ),
  control: {
    readonly feed: string
    readonly applied: () => boolean
    readonly cleanup?: string
  },
  evidence: object,
  fallback?: {
    readonly proves: UnhandledSequence
    /** Called only when the primary control's own entry proves the engine handles none of this path. */
    readonly arm: () => { readonly feed: string; readonly applied: () => boolean; readonly cleanup?: string }
  },
  preFed?: readonly UnhandledSequence[] | { readonly error: string },
): ProbeCallbackResult | undefined {
  if (preFed && "error" in preFed) return notTestedResult(UNHANDLED_REPORT_THROWS, { ...evidence, error: preFed.error })
  const codes = target.code !== undefined ? [target.code] : target.codes
  const first = codes[0]
  if (first === undefined) return undefined
  const read = ctx.getUnhandledSequences?.bind(ctx)
  if (!read) return undefined
  let reportFailed = false
  let reportError: string | undefined
  const readReport = (): readonly UnhandledSequence[] => {
    try {
      return read()
    } catch (error) {
      reportFailed = true
      reportError ??= error instanceof Error ? error.message : String(error)
      return []
    }
  }
  const reportFailedResult = () => notTestedResult(UNHANDLED_REPORT_THROWS, { ...evidence, error: reportError })
  const feedCleanup = (cleanup: string | undefined) => {
    if (cleanup !== undefined) ctx.feed(cleanup)
  }
  const label = codes
    .map((code) => `${code.kind === "osc" ? "OSC" : /^[\d:;]+m$/.test(code.code) ? "SGR" : "CSI"} ${code.code}`)
    .join(", ")
  const graded = (
    report: readonly UnhandledSequence[],
    baseline: readonly UnhandledSequence[],
    controlFeed: string,
  ): ProbeCallbackResult | undefined => {
    const added = report.slice(baseline.length)
    const matches =
      target.code !== undefined
        ? added.length > 0 && added.every((actual) => actual.kind === first.kind && actual.code === first.code)
        : added.length === codes.length &&
          codes.every((code, index) => {
            const actual = added[index]
            return actual !== undefined && actual.kind === code.kind && actual.code === code.code
          })
    if (!matches) return undefined
    const madeUp = madeUpBeside(ctx.backendName, first)
    const beforeUnknown = readReport().length
    if (reportFailed) return reportFailedResult()
    ctx.feed(madeUp.feed)
    const afterUnknown = readReport()
    if (reportFailed) return reportFailedResult()
    const unknown = afterUnknown[beforeUnknown]
    if (afterUnknown.length !== beforeUnknown + 1 || unknown?.kind !== madeUp.kind || unknown.code !== madeUp.code) {
      return notTestedResult(`The same parser did not report the made-up ${madeUp.label}`, {
        ...evidence,
        added,
        afterUnknown,
      })
    }
    return decidedOn(
      { sent: target.feed, read: report },
      parserStateResult(
        false,
        `${label}: the library's own report carries this exact code, with both same-run controls qualified`,
        { evidence, unhandled: { control: controlFeed, target: target.code ?? target.codes, added, unknown } },
        target.note ?? UNHANDLED_SEQUENCE_REASON,
      ),
    )
  }
  if (preFed !== undefined) {
    const afterBody = readReport()
    if (reportFailed) return reportFailedResult()
    let targetRead = afterBody
    if (targetRead.length === preFed.length) {
      ctx.feed(target.feed)
      targetRead = readReport()
      if (reportFailed) return reportFailedResult()
    }
    ctx.feed(control.feed)
    const afterControl = readReport()
    const controlApplied = control.applied()
    feedCleanup(control.cleanup)
    if (reportFailed) return reportFailedResult()
    if (afterControl.length !== targetRead.length || !controlApplied) return undefined
    return graded(targetRead, preFed, control.feed)
  }
  const before = readReport()
  if (reportFailed) return reportFailedResult()
  ctx.feed(control.feed)
  const afterControl = readReport()
  if (reportFailed) {
    feedCleanup(control.cleanup)
    return reportFailedResult()
  }
  const controlApplied = control.applied()
  feedCleanup(control.cleanup)
  let qualifying: { readonly feed: string; readonly baseline: readonly UnhandledSequence[] } | undefined
  if (afterControl.length === before.length && controlApplied) {
    qualifying = { feed: control.feed, baseline: afterControl }
  } else if (
    fallback !== undefined &&
    first.kind === "osc" &&
    !controlApplied &&
    afterControl.length === before.length + 1
  ) {
    const proved = afterControl[before.length]
    if (proved !== undefined && proved.kind === fallback.proves.kind && proved.code === fallback.proves.code) {
      const fallbackControl = fallback.arm()
      const baseline = readReport()
      if (reportFailed) return reportFailedResult()
      ctx.feed(fallbackControl.feed)
      const afterFallback = readReport()
      if (reportFailed) {
        feedCleanup(fallbackControl.cleanup)
        return reportFailedResult()
      }
      const fallbackHeld = afterFallback.length === baseline.length && fallbackControl.applied()
      feedCleanup(fallbackControl.cleanup)
      if (fallbackHeld) qualifying = { feed: fallbackControl.feed, baseline: afterFallback }
    }
  }
  if (qualifying === undefined) return undefined
  const afterTarget = (() => {
    try {
      ctx.feed(target.feed)
      return readReport()
    } finally {
      if (target.cleanup !== undefined) ctx.feed(target.cleanup)
    }
  })()
  if (reportFailed) return reportFailedResult()
  return graded(afterTarget, qualifying.baseline, qualifying.feed)
}

/**
 * Two captures of the same screen can carry different `ref`s — that id names the encoded container,
 * whose text chunks differ between identical frames — while their pixels agree. `pixelsDigest` is the
 * pixel truth (29580); `ref` stays the fallback for frames that name no digest.
 */
export function sameFrame(left: ObservationFrame, right: ObservationFrame): boolean {
  if (left.pixelsDigest !== undefined && right.pixelsDigest !== undefined) {
    return left.pixelsDigest === right.pixelsDigest
  }
  return left.ref === right.ref
}

/** Channel-exact equality of two reported cell colors. */
export function sameRgb(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b
}

/**
 * A history row that measured an empty history on a source declaring it keeps none (vt100.js and vt220.js from 0.17.0):
 * the engine's own limit, so Unsupported with the declaration's reason (#43042, extending #41708's reflow rule,
 * @cto f5c8857d). The reason names the engine's own declaration (#43083, @cto 5a6bd322). An undeclared source, or one
 * that retained any other count than zero, gets undefined and keeps its own grade.
 */
export function noHostHistoryResult(
  ctx: LibProbeSource,
  expected: string,
  retained: number,
  state: object,
): ProbeCallbackResult | undefined {
  const declared = ctx.capabilities.hostHistory
  if (declared === undefined || retained !== 0) return undefined
  return parserStateResult(
    false,
    expected,
    { ...state, hostHistory: declared },
    `engine keeps no host history: ${declared.reason}`,
  )
}

/**
 * The probe ran and retained raw state, but this environment exposes no applicable observable for
 * the claim. This is a coverage/applicability record, never a fifth measurement outcome.
 */
export function notTestedResult(noObservable: string, state: object, hostGap?: HostGap): NotTestedCoverageResult {
  return {
    pass: false,
    response: JSON.stringify(state),
    note: noObservable,
    ...(hostGap !== undefined && { hostGap }),
    notTested: { reason: "no-semantic-observable", noObservable },
  }
}

export const SOURCE_NEGATIVE_REVIEW = "source-negative-review"
export const SEMANTIC_PROMPT_SOURCE_REVIEW = "semantic-prompt-source-review"
/**
 * The reason a former source-audit site records (@cto 9fad23d7, #32246): the probe ran and saw something, but no
 * control in this run showed the same observation path can report the state, so the cell stays PROBE TODO (rule 4).
 * Source code never decides it; a probe owner adds the same-path control per feature.
 */
export const NO_SAME_PATH_CONTROL =
  "Open: no control in this run showed that our test can read this feature, so the observations do not decide the result."

/**
 * A criterion this context has no observable for: the same coverage record and raw state as
 * notTestedResult, with the explicit branch naming its PROBE TODO row. The position stays
 * PROBE TODO with its named cause; nothing here grades support, delivery or
 * Untestable.
 */
export function reviewResult(branch: string, reason: string, noObservable: string, state: object): ProbeCallbackResult {
  return {
    ...notTestedResult(noObservable, state),
    criterionBranch: branch,
    tests: [{ id: "review", status: "probe-todo", reason }],
  }
}

/**
 * The headless arm of a criterion that needs OS-level input. An app context without an input
 * adapter keeps its plain coverage record.
 */
export function osInputReviewResult(
  noObservable: string,
  state: object,
  reason = "Library probe source injects no OS-level input, so this run cannot decide it",
): ProbeCallbackResult {
  return reviewResult("os-input-review", reason, noObservable, state)
}

/**
 * A headless colour criterion missing its initial readback. Reset/stack probes send no mutation
 * when that prerequisite is absent (#30547, @cto D-B). Initial-query probes require a disposable
 * set/query/reset control before selecting this branch. Never a sentinel negative (C10) and never
 * graded from a source read (C7); the caller names the missing observable.
 */
export function colorReadbackReviewResult(noObservable: string, state: object): ProbeCallbackResult {
  return reviewResult("color-readback-review", `${noObservable}, so this run cannot decide it`, noObservable, state)
}

/** The locale a process's environment names, by POSIX precedence; null when none is set (#38772). */
export function localeOf(env: Readonly<Record<string, string | undefined>>): string | null {
  for (const name of ["LC_ALL", "LC_CTYPE", "LANG"]) {
    const value = env[name]
    if (value) return value
  }
  return null
}

/**
 * The width an East Asian Ambiguous glyph takes under a locale's wcwidth (#38772, @cpo/term 448f3c70): one column in a
 * UTF-8 locale that is not Chinese, Japanese or Korean. Any other locale gets the reason it cannot be graded, because
 * C libraries disagree there and this probe states no width for them.
 */
export function ambiguousWidthUnder(locale: string | null | undefined): { expected: 1 } | { untestable: string } {
  if (!locale) return { untestable: "The run does not name its locale, so the width a program expects is unknown" }
  if (!/\.utf-?8(@|$)/i.test(locale)) {
    return { untestable: `${locale} is not a UTF-8 locale, so wcwidth gives no width for this sample` }
  }
  if (/^(ja|ko|zh)([-_.@]|$)/i.test(locale)) {
    return { untestable: `${locale} is a CJK locale, where C libraries disagree on ambiguous width` }
  }
  return { expected: 1 }
}

/**
 * A row whose claim compares plainly written glyphs against a sequence of pixels assumes the
 * terminal decodes plain UTF-8 — a CONTEXT, measured once per run and never assumed (#28752). A
 * measured 8-bit (ISO-8859-1) decoding means the expected frame paints a different string from the
 * one the row claims, so the row cannot be decided in this context: it is inconclusive and NAMES
 * the cause. The run is NOT refused — a refusal is a new gate, and a named cause loses nothing.
 * The two named non-measurements — `silent` (no cursor report arrived) and `unusable` (one arrived
 * the measurement cannot read) — involve no measured decoding and claim none, so they leave the row
 * to its own oracle: a context that cannot answer this round trip already fails its geometry and
 * width reads by name (@dev/review2).
 */
export async function utf8DecodingRefusal(ctx: TermProbeSource, id: string): Promise<ProbeCallbackResult | null> {
  if (!ctx.utf8Decoding) return null
  if ((await ctx.utf8Decoding()) !== "8-bit") return null
  return {
    pass: false,
    criterionBranch: "utf8-prerequisite",
    tests: [
      {
        id: "utf8-context",
        status: "probe-todo",
        reason: "Measured decoding is ISO-8859-1; correct the pinned locale and rerun this UTF-8 criterion",
      },
    ],
    observation: {
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      assertionType: "query_reply",
      note: `${id}: this run decodes plain-written UTF-8 as ISO-8859-1 (measured: the Neutral-width sample ë advanced the cursor two cells, not one), so the expected frame paints a different string from the one this row claims; the pinned locale is the context to correct, not a capability of this terminal`,
    },
  }
}

/** Selective erase must remove unprotected cells and retain a protected control. */
export function selectiveEraseResult(ctx: LibProbeSource, sequence: string, rectangular: boolean): ProbeCallbackResult {
  const expected = "DECSCA-protected P survives while selective erase clears ABCD"
  if (!Number.isSafeInteger(ctx.cols) || ctx.cols < 6) {
    return parserStateResult(null, expected, { cols: ctx.cols }, "Need six measured columns")
  }
  try {
    ctx.feed('\x1b[1;1H\x1b[1"qP\x1b[0"qABCDZ')
    const before = Array.from({ length: 6 }, (_, col) => ctx.getCell(0, col).char)
    if (before.join("") !== "PABCDZ") {
      return parserStateResult(null, expected, { before }, "Selective erase seed was not measured")
    }
    ctx.feed(sequence)
    const after = Array.from({ length: 6 }, (_, col) => ctx.getCell(0, col).char)
    if (after[0] !== "P") {
      // The DECSCA-protected P is the row's discriminator: an erase that takes it ignored the
      // protection the claim rests on, a measured negative (@chief 2026-10-11T22:58Z). Reporting
      // "cannot attribute" here would name the one shape the claim is about as unmeasured.
      return parserStateResult(
        false,
        expected,
        { before, after },
        "The DECSCA-protected P was erased: protection ignored",
      )
    }
    const outsideControl = !rectangular || after[5] === "Z"
    return parserStateResult(
      outsideControl ? after.slice(1, rectangular ? 5 : 6).every(isBlank) : null,
      expected,
      { before, after },
      outsideControl ? undefined : "Outside-rectangle control failed; cannot attribute selective erase",
    )
  } finally {
    ctx.feed('\x1b[0"q')
  }
}

/** CPR cannot establish changed cells, styling, or scrollback contents. */
export function unmeasuredCellResult(
  position: { row: number; col: number } | null,
  feature: string,
): ProbeCallbackResult {
  if (position) {
    const reason = `Cursor response does not measure ${feature}`
    return {
      ...reviewResult(HEADLESS_OBSERVABLE_REVIEW, reason, reason, { position }),
      response: `${position.row};${position.col}`,
    }
  }
  return replyFailure(
    `no parsable cursor position reply after ${feature}; the public projection returned null and retained no bytes`,
  )
}

/** Internal callback mapping for a nonnumeric width reading; numeric criteria stay with each probe. */
export function renderedWidthFailure(
  reading: unknown,
  probeId: string,
  stage: string,
  response: string,
): ProbeCallbackResult {
  const unknownKind = (kind: unknown): never => {
    throw new Error(`${probeId}: width transport: unknown kind ${String(kind)}`)
  }
  if (!reading || typeof reading !== "object" || Array.isArray(reading)) return unknownKind(undefined)
  const value = reading as Record<string, unknown>
  if (value.kind === "no-reply" && typeof value.step === "string" && value.step.length > 0) {
    return {
      pass: false,
      response,
      tests: [
        {
          id: "criterion",
          status: "probe-todo",
          reason: `${stage} width: no cursor-position readback at ${value.step}`,
        },
      ],
    }
  }
  if (value.kind === "control-mismatch" || value.kind === "wrapped") {
    const observed = value.observed
    if (!observed || typeof observed !== "object" || Array.isArray(observed)) return unknownKind(value.kind)
    const position = observed as Record<string, unknown>
    if (
      typeof position.row !== "number" ||
      typeof position.col !== "number" ||
      !Number.isFinite(position.row) ||
      !Number.isFinite(position.col)
    ) {
      return unknownKind(value.kind)
    }
    if (value.kind === "control-mismatch" && (typeof value.step !== "string" || value.step.length === 0)) {
      return unknownKind(value.kind)
    }
    const reason = `${stage} width ${value.kind}${value.kind === "control-mismatch" ? ` at ${String(value.step)}` : ""}: observed ${position.row};${position.col}`
    return { pass: false, response, tests: [{ id: "criterion", status: "probe-invalid", reason }] }
  }
  return unknownKind(value.kind)
}

/**
 * SGR parameters a DECRQSS reply must carry (and, for a reset, must not), plus exact tokens.
 * `require`/`forbid` match a parameter's leading code; `requireTokens` distinguishes the
 * sub-parameter families that share a code, such as the underline styles under 4 (`4:3`).
 */
export interface SgrReadback {
  require: readonly number[]
  forbid?: readonly number[]
  requireTokens?: readonly string[]
}

/**
 * DECRQSS `$ q m` — the SGR parameter tokens the terminal itself reports as active, sub-parameters
 * preserved (`4:3`, `58:2:255:0:128`).
 * A complete `DCS 1 $ r <Ps> m ST` reply is parsed; a timeout, a DA1 sentinel, or a
 * `DCS 0 $ r ST` "request not recognized" reply all return null. A missing readback is
 * never a negative.
 */
export const DECRQSS_SGR_QUERY = "\x1bP$qm\x1b\\"
export const DECRQSS_SGR_REPLY = /\x1bP1\$r([0-9;:]*)m\x1b\\/

export async function querySgrState(ctx: TermProbeSource): Promise<string[] | null> {
  const outcome = await ctx.queryWithSentinelOutcome(DECRQSS_SGR_QUERY, DECRQSS_SGR_REPLY)
  if (outcome.reason !== "reply") return null
  const payload = outcome.match?.[1]
  if (payload === undefined) return null
  if (payload === "") return []
  return payload.split(";")
}

/** The leading code of a DECRQSS parameter token (`4:3` -> 4). */
function leadingSgrCode(token: string): number {
  return Number(token.split(":")[0])
}

/** The DECRPM reply to one DECRQM: `CSI ? Pd ; Ps $ y` for a DEC private mode, `CSI Pd ; Ps $ y` for an ANSI mode. */
export function decrpmReplyPattern(modeNumber: number, kind: "private" | "ansi" = "private"): RegExp {
  return new RegExp(`\\x1b\\[${kind === "private" ? "\\?" : ""}${modeNumber};([0-4])\\$y`)
}

/** A DECRPM Ps kept distinct (#30557): 0 not recognized, 1 set, 2 reset, 3 permanently set, 4 permanently reset. */
export type DecrpmPs = 0 | 1 | 2 | 3 | 4

/** The one reading of Ps for every DECRPM consumer; anything outside 0–4 is no readback. */
export function decrpmPs(ps: string | undefined): DecrpmPs | null {
  if (ps === undefined || ps === "") return null
  const status = Number(ps)
  return status === 0 || status === 1 || status === 2 || status === 3 || status === 4 ? status : null
}

/**
 * The fold over decrpmPs, 1/3 set, 2/4 reset, 0 not recognized, for tty.ts queryMode and the readers that only
 * save, restore or compare a prior state: the cursor-visibility and autowrap equality tests
 * (text-qualification.ts, capture-calibration.ts), the DECSCLM restore (modes.ts) and the DECAWM gate (text.ts).
 * No grader reads this word: it hides Ps 4 behind "reset", so a grader reads the Ps through queryDecrpm (#30557).
 */
export function decrpmStatus(ps: string | undefined): "set" | "reset" | "unknown" | null {
  const reading = decrpmPs(ps)
  if (reading === null) return null
  if (reading === 0) return "unknown"
  return reading === 1 || reading === 3 ? "set" : "reset"
}

/** xterm's grapheme cluster mode, DECSET 2027 (#45557, @cpo/term ef7ef92c, @cto 80c74184). */
export const GRAPHEME_MODE_NUMBER = 2027
export const GRAPHEME_MODE_ON = "\x1b[?2027h"
export const GRAPHEME_MODE_OFF = "\x1b[?2027l"
export { graphemeModeQualifier }

/** An app's miss stands only when the try with the mode on missed too. */
const GRAPHEME_MODE_TRY_UNREAD =
  "The emoji doesn't join as delivered. The app knows mode 2027, but the try with it on could not be read."

/** One attempt: a reading, or the reason the sample could not be measured at all. */
export type GraphemeAttempt<T> = { readonly reading: T } | { readonly unmeasured: string }

export type GraphemeModeOutcome<T> =
  | { readonly kind: "passed"; readonly reading: T; readonly retried: boolean; readonly decrpm: string | null }
  | {
      readonly kind: "failed"
      readonly reading: T
      readonly retried: boolean
      readonly decrpm: string | null
      readonly why: string
    }
  | { readonly kind: "unmeasured"; readonly why: string; readonly decrpm: string | null }

/** Spells a small count as a word for a reader-facing sentence, and leaves larger counts as digits. */
export function countWord(n: number): string {
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]
  return words[n] ?? String(n)
}

/** "one column", "two columns": the count and its singular rule for a reader-facing sentence. */
export function columnsWord(n: number): string {
  return `${countWord(n)} column${n === 1 ? "" : "s"}`
}

/**
 * Measure a declared-width sample in the terminal's default mode first, and try DECSET 2027 only after a miss
 * (@cpo/term ef7ef92c, @cto 80c74184). The mode is read with DECRQM `CSI ? 2027 $ p` and restored exactly to the
 * Ps read: a reset (2) is turned on and turned off again, a set (1/3) is left alone, a permanent reset (4) is never
 * turned on, and an unread or 0 reply is "mode not known" and never turned on blind. A second try that cannot be
 * measured stays unmeasured.
 */
export function measureUnderGraphemeMode<T>(
  ctx: LibProbeSource,
  measure: () => GraphemeAttempt<T>,
  passed: (reading: T) => boolean,
): GraphemeModeOutcome<T> {
  const first = measure()
  if ("unmeasured" in first) return { kind: "unmeasured", why: first.unmeasured, decrpm: null }
  if (passed(first.reading)) return { kind: "passed", reading: first.reading, retried: false, decrpm: null }
  const query = `\x1b[?${GRAPHEME_MODE_NUMBER}$p`
  const decrpm =
    ctx.queryWithSentinelOutcome?.(query, decrpmReplyPattern(GRAPHEME_MODE_NUMBER)).raw ?? ctx.feedCapture(query)
  const ps = decrpmPs(decrpmReplyPattern(GRAPHEME_MODE_NUMBER).exec(decrpm)?.[1])
  if (ps === null || ps === 0) {
    return {
      kind: "failed",
      reading: first.reading,
      retried: false,
      decrpm,
      why: `the terminal does not recognise DEC private mode 2027 (DECRQM answered ${ps === null ? "nothing readable" : "0"}), so it is neither known nor turned on`,
    }
  }
  if (ps === 1 || ps === 3) {
    return {
      kind: "failed",
      reading: first.reading,
      retried: false,
      decrpm,
      why: "mode 2027 was already set in the default measurement, and the sample still did not join",
    }
  }
  if (ps === 4) {
    return {
      kind: "failed",
      reading: first.reading,
      retried: false,
      decrpm,
      why: "mode 2027 is permanently reset (DECRQM answered 4), so it is not turned on",
    }
  }
  ctx.feed(GRAPHEME_MODE_ON)
  let second: GraphemeAttempt<T>
  try {
    second = measure()
  } finally {
    ctx.feed(GRAPHEME_MODE_OFF)
  }
  if ("unmeasured" in second) {
    return {
      kind: "unmeasured",
      why: `the second try under mode 2027 could not be measured: ${second.unmeasured}`,
      decrpm,
    }
  }
  return passed(second.reading)
    ? { kind: "passed", reading: second.reading, retried: true, decrpm }
    : {
        kind: "failed",
        reading: second.reading,
        retried: true,
        decrpm,
        why: "the sample still did not join with mode 2027 on",
      }
}

/**
 * The same rule on the app arm: `measure` runs as the app is delivered, and only a miss asks for mode 2027. Known and
 * off, it is turned on for the whole measurement once more, controls included, and off again. Any other answer, or none,
 * leaves the miss as it stands. (WezTerm answers 3, so its own Unicode switch inside a measurement never runs under this.)
 */
export function triedUnderGraphemeMode(
  measure: (ctx: TermProbeSource) => Promise<ProbeCallbackResult>,
): (ctx: TermProbeSource) => Promise<ProbeCallbackResult> {
  return async (ctx) => {
    const delivered = await measure(ctx)
    if (delivered.observation?.outcome !== "unsupported") return delivered
    if ((await queryDecrpm(ctx, GRAPHEME_MODE_NUMBER)) !== 2) return delivered
    ctx.write(GRAPHEME_MODE_ON)
    let withMode: ProbeCallbackResult
    try {
      withMode = await measure(ctx)
    } finally {
      ctx.write(GRAPHEME_MODE_OFF)
    }
    const readings = { default: delivered.response, withMode: withMode.response }
    if (withMode.observation?.outcome === "unsupported") return delivered
    if (withMode.observation === undefined || withMode.observation.outcome !== "supported")
      return notTestedResult(GRAPHEME_MODE_TRY_UNREAD, readings)
    const note = graphemeModeQualifier.text
    return {
      ...withMode,
      note,
      response: JSON.stringify(readings),
      observation: { ...withMode.observation, note },
    }
  }
}

/**
 * One DECRQM on the app arm, read by the shared parser with Ps kept distinct: `CSI ? Ps $ p` for a DEC private mode
 * (the same bytes queryMode folds), `CSI Ps $ p` for an ANSI mode such as IRM.
 */
export async function queryDecrpm(
  ctx: TermProbeSource,
  modeNum: number,
  kind: "private" | "ansi" = "private",
): Promise<DecrpmPs | null> {
  const query = kind === "private" ? `\x1b[?${modeNum}$p` : `\x1b[${modeNum}$p`
  const match = await ctx.queryWithSentinel(query, decrpmReplyPattern(modeNum, kind))
  return decrpmPs(match?.[1])
}

/**
 * DECRQSS `$ q SP q` — the terminal's own DECSCUSR cursor-style setting. A complete
 * `DCS 1 $ r <Ps> SP q ST` reply yields `<Ps>`; a timeout, a DA1 sentinel, or a `DCS 0 $ r ST`
 * "request not recognized" reply all return null. A missing readback is never a negative.
 */
export const DECRQSS_DECSCUSR_QUERY = "\x1bP$q q\x1b\\"
export const DECRQSS_DECSCUSR_REPLY = /\x1bP1\$r([0-9]+) q\x1b\\/

export async function queryCursorStyle(ctx: TermProbeSource): Promise<number | null> {
  const outcome = await ctx.queryWithSentinelOutcome(DECRQSS_DECSCUSR_QUERY, DECRQSS_DECSCUSR_REPLY)
  if (outcome.reason !== "reply") return null
  const payload = outcome.match?.[1]
  if (payload === undefined) return null
  const ps = Number(payload)
  return Number.isInteger(ps) ? ps : null
}

/**
 * The terminal's own DECRQSS report may spell a style as a colon sub-parameter of the code we
 * require: measured, kitty-0.49.2 reports SGR 21 (doubly underlined) as `4:2`, and `4:1` is the
 * single underline `4` spelled out. Fold those equivalences into the reported codes so the
 * terminal's chosen encoding cannot decide the claim.
 */
const SGR_CODE_ALIASES: Readonly<Record<string, number>> = { "4:1": 4, "4:2": 21 }

/** Internal fixture wording; retain the transmitted separators rather than a normalized reply token. */
export function sgrColourEncoding(sequence: string): string {
  return [
    ...new Set([...sequence.matchAll(/\x1b\[(?:38|48|58)[;:][0-9;:]*m/g)].map(([encoded]) => encoded.slice(2, -1))),
  ]
    .map((parameters) => `SGR ${parameters} (${parameters.includes(":") ? "colon" : "semicolon"} form)`)
    .join(" and ")
}

/**
 * Decide an SGR claim from the terminal own DECRQSS report. A style-qualified underline claim
 * needs its own style token in a valid reply. A collapsed or omitted style is coverage (PROBE
 * TODO), never a negative; malformed replies remain failed observations.
 */
export function sgrReadbackResult(
  id: string,
  sequence: string,
  state: readonly string[],
  readback: SgrReadback,
): ProbeCallbackResult {
  return evaluateSgrReadback(id, sequence, state, readback, false)
}

function evaluateSgrReadback(
  id: string,
  sequence: string,
  state: readonly string[],
  readback: SgrReadback,
  setupVerified: boolean,
): ProbeCallbackResult {
  const encoding = sgrColourEncoding(sequence)
  // Extended-color operands are one parameter, never independent attributes. Keep the raw state
  // below, but compare equivalent legacy semicolon and colon reports as complete color tokens.
  const parameters: string[] = []
  let unmeasured: string | undefined
  const remaining = [...state]
  for (let token = remaining.shift(); token !== undefined; token = remaining.shift()) {
    const selector = leadingSgrCode(token)
    // Underline reports have one style subparameter, from 0 (off) through 5 (dashed).
    // "4:" is a collapsed style: no token. It is coverage and falls through to not-tested so
    // the capture arm can run. A style outside 0 to 5, or extra subparameters, stays malformed
    // (@cto 429f006d).
    if (selector === 4 && token.includes(":") && token !== "4:" && !/^4:[0-5]$/.test(token)) {
      unmeasured = `DECRQSS underline parameter ${token} has an unqualified style or extra subparameters`
      break
    }
    if (![38, 48, 58].includes(selector)) {
      parameters.push(token)
      continue
    }
    let parts = token.split(":")
    if (parts.length === 1) {
      const mode = remaining.shift()
      const operands = mode === "2" ? 3 : mode === "5" ? 1 : 0
      parts = [token, ...(mode === undefined ? [] : [mode]), ...remaining.splice(0, operands)]
    }
    // iTerm2 also writes slot 1 followed by the stored RGB for foreground and background.
    const colorSpace = parts[2]
    const itermRgb = colorSpace === "1" && (selector === 38 || selector === 48)
    if (parts[1] === "2" && parts.length === 6 && (colorSpace === "" || colorSpace === "0" || itermRgb)) {
      parts.splice(2, 1)
    }
    const values = parts.slice(2)
    const complete = (parts[1] === "2" && values.length === 3) || (parts[1] === "5" && values.length === 1)
    if (!complete || values.some((value) => !/^\d+$/.test(value) || Number(value) > 255)) {
      unmeasured = `DECRQSS color parameter ${parts.join(":")} is incomplete or has an unqualified encoding`
      break
    }
    if (parameters.some((parameter) => leadingSgrCode(parameter) === selector)) {
      unmeasured = `DECRQSS reports more than one color parameter for ${selector}`
      break
    }
    parameters.push(parts.map(Number).join(":"))
  }
  for (const expected of readback.requireTokens ?? []) {
    const selector = leadingSgrCode(expected)
    if (![38, 48, 58].includes(selector)) continue
    const actual = parameters.find((parameter) => leadingSgrCode(parameter) === selector)
    if (actual && actual.split(":")[1] !== expected.split(":")[1]) {
      unmeasured = `DECRQSS reports ${actual}, which cannot establish requested color representation ${expected}`
    }
  }
  const observed = state.length === 0 ? "0" : state.join(";")
  if (unmeasured) {
    if (encoding) unmeasured = `Selected ${encoding}; ${unmeasured}`
    return {
      pass: false,
      response: JSON.stringify({ sgr: observed }),
      note: unmeasured,
      observation: {
        outcome: "inconclusive",
        assertionType: "query_reply",
        reason: "insufficient-evidence",
        note: unmeasured,
      },
    }
  }
  // SGR 21 is double underline's legacy code; 4:2 is the same style in the colon form. A reply
  // that names none of the requested styles leaves the claim unobserved (@cto 37277973, option i).
  const underlineStyles = (readback.requireTokens ?? []).filter((token) => /^4:[1-5]$/.test(token))
  const doubleStyle = readback.require.includes(21)
  const styleReported =
    underlineStyles.some((token) => parameters.includes(token)) ||
    (doubleStyle && (parameters.includes("21") || parameters.includes("4:2")))
  if ((underlineStyles.length > 0 || doubleStyle) && !styleReported) {
    const wanted = [...underlineStyles, ...(doubleStyle ? ["21"] : [])].join(" or ")
    return notTestedResult(`DECRQSS reported ${observed} without the requested underline style ${wanted}`, {
      sgr: observed,
    })
  }
  const codes = parameters.flatMap((token) => {
    // Style zero explicitly disables underline; its leading 4 is not an active attribute.
    if (token === "4:0") return [24]
    const alias = SGR_CODE_ALIASES[token]
    return alias === undefined ? [leadingSgrCode(token)] : [leadingSgrCode(token), alias]
  })
  const required = readback.require.every((code) => codes.includes(code))
  const forbidden = readback.forbid?.some((code) => codes.includes(code)) ?? false
  const tokensRequired = readback.requireTokens?.every((token) => parameters.includes(token)) ?? true
  // A missing selector cannot distinguish an unsupported attribute from an unreported one.
  // A different value of that selector, a forbidden code, or this attempt's verified reset setup can.
  const absent =
    readback.require.some(
      (code) => !codes.includes(code) && !parameters.some((token) => leadingSgrCode(token) === code),
    ) ||
    (readback.requireTokens ?? []).some(
      (token) => !parameters.some((actual) => leadingSgrCode(actual) === leadingSgrCode(token)),
    )
  if (absent && !forbidden && !setupVerified) {
    return notTestedResult(encoding ? `Selected ${encoding}; ${NO_SAME_PATH_CONTROL}` : NO_SAME_PATH_CONTROL, {
      sgr: observed,
    })
  }
  const ok = required && !forbidden && tokensRequired
  const requiredCodes = [...readback.require.map(String), ...(readback.requireTokens ?? [])]
  // A forbid-only claim (reset.sgr, sgr.reset, sgr.fg.default, sgr.bg.default) requires nothing, so its
  // expected text names what it forbids instead of storing an empty token.
  const expected =
    requiredCodes.length > 0
      ? requiredCodes.join(";")
      : readback.forbid !== undefined && readback.forbid.length > 0
        ? `none of ${readback.forbid.join(";")}`
        : "0"
  const note = encoding
    ? `Selected ${encoding}; DECRQSS reports ${observed}; this status reply does not verify the painted colour`
    : undefined
  return {
    pass: ok,
    response: JSON.stringify({ sgr: observed }),
    ...(note && { note }),
    observation: {
      outcome: ok ? "supported" : "unsupported",
      assertionType: "query_reply",
      ...(note && { note }),
    },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: ok ? "positive" : "negative",
        expected: `${id}: DECRQSS reports ${expected} after ${sequence}`,
        observed,
      },
    ],
  }
}

/**
 * Read the terminal's SGR report, using the supplied owned visual oracle for valid nonvisual
 * results. Malformed replies and failed prerequisites retain failure. Silence returns null for
 * the caller's existing evidence path; missing readback is never a negative.
 */
export async function sgrReadbackDecision(
  ctx: TermProbeSource,
  id: string,
  sequence: string,
  readback: SgrReadback,
  setup?: { sequence: string; baseline: SgrReadback; readback: SgrReadback },
  independentCapture?: () => ReturnType<SgrCapture>,
): Promise<ProbeCallbackResult | null> {
  const observed: Record<string, string> = {}
  const captureReadback = async (reply: Record<string, string>, phase: "setup" | "visual") => {
    const captured = await independentCapture?.()
    if (!captured) return null
    const instrument =
      phase === "setup"
        ? `${id}: the independent capture oracle supplies this result because the terminal's SGR report did not establish setup`
        : `${id}: the independent capture oracle supplies the visual result`
    const retainedNote = `${instrument}; DECRQSS ${JSON.stringify(reply)}`
    const note = captured.note ? `${captured.note}; ${retainedNote}` : retainedNote
    const retained = { response: JSON.stringify({ ...reply, capture: captured.response }), note }
    if (captured.observation) {
      return {
        ...captured,
        ...retained,
        observation: {
          ...captured.observation,
          note: captured.observation.note ? `${captured.observation.note}; ${retainedNote}` : retainedNote,
        },
      }
    }
    return { ...captured, ...retained }
  }
  try {
    ctx.write("\x1b[0m")
    if (setup) {
      // A final neutral reply cannot prove a reset unless the same transaction first established
      // a neutral baseline and the requested setup. Keep all phases inside the cleanup lifetime.
      for (const [phase, bytes, criterion] of [
        ["baseline", "", setup.baseline],
        ["setup", setup.sequence, setup.readback],
      ] as const) {
        if (bytes) ctx.write(bytes)
        const state = await querySgrState(ctx)
        if (state === null) return null
        observed[phase] = state.join(";")
        const qualified = sgrReadbackResult(id, bytes, state, criterion)
        if (!qualified.pass) {
          if (
            phase === "setup" &&
            (qualified.observation?.outcome === "unsupported" || qualified.notTested !== undefined) &&
            independentCapture
          ) {
            const captured = await captureReadback(observed, "setup")
            if (captured) {
              const { effectSeen: _, ...picture } = captured
              return picture
            }
          }
          const colourSetup = sgrColourEncoding(setup.sequence)
          const target = `SGR ${sequence.slice(2, -1)}`
          const attempt = colourSetup
            ? `Selected ${target} after setup ${colourSetup}; ${phase === "baseline" ? "setup bytes not sent; " : "setup bytes sent; "}${target} not sent; `
            : ""
          const note = `${id}: ${attempt}${phase} prerequisite was not established${qualified.note ? `: ${qualified.note}` : ""}`
          if (qualified.notTested) {
            return {
              ...qualified,
              notTested: { ...qualified.notTested, noObservable: note },
              response: JSON.stringify({ phase, ...observed }),
              note,
            }
          }
          return {
            pass: false,
            response: JSON.stringify({ phase, ...observed }),
            note,
            observation: {
              outcome: "inconclusive",
              assertionType: "query_reply",
              reason: "insufficient-evidence",
              note,
            },
          }
        }
      }
    }
    ctx.write(sequence)
    const state = await querySgrState(ctx)
    if (state === null) return null
    const evaluated = evaluateSgrReadback(id, sequence, state, readback, setup !== undefined)
    const reply = { sgr: state.length === 0 ? "0" : state.join(";"), ...observed }
    const result = setup ? { ...evaluated, response: JSON.stringify(reply) } : evaluated
    // Invalid replies keep their failure; valid state reports do not decide a visual claim.
    if (
      ctx.capture &&
      independentCapture &&
      (result.notTested || result.observation?.outcome === "supported" || result.observation?.outcome === "unsupported")
    ) {
      const captured = await captureReadback(reply, "visual")
      if (captured) {
        const { effectSeen, ...picture } = captured
        const conflict = sgrCaptureReplyConflict(id, reply, result.observation?.outcome, picture)
        if (!conflict) return picture
        // #34529 Piece 131 (d): when a mux (Herdr) claims DECRQSS 0;8 while drawing visible text, two equal pictures
        // may decide No against the mux's own answer ONLY when a verified direct WezTerm control run proved hidden
        // text for this exact outer WezTerm version/config AND a key reached the window. Without that control, stay open.
        const hasHiddenControl = id === "sgr.hidden" && ctx.outerHiddenTextControlVerified === true
        if ((!effectSeen && !hasHiddenControl) || picture.observation?.outcome !== "unsupported") return conflict
        const unreached = await keyMissesWindow(ctx)
        return unreached ? withNote(conflict, unreached) : withNote(picture, CLAIM_WITHOUT_EFFECT)
      }
    }
    return result
  } finally {
    ctx.write("\x1b[0m")
  }
}

/**
 * A status answer may name a command that shows nothing (Ghostty 1.4.0 stores blinking and keeps the text
 * still). Its pictures then decide No, if the same reading saw such an effect elsewhere in the run and a key pressed
 * after the pictures arrived, so the window was in front with the focus (#34529).
 */
export const CLAIM_WITHOUT_EFFECT = "the status answer names this command, and a key reached the window"

/** Why a key pressed now does not prove that the app's window has the focus; undefined when the key arrived. */
export async function keyMissesWindow(ctx: TermProbeSource): Promise<string | undefined> {
  const { input, readInput } = ctx
  if (!input || !readInput) return "this run cannot press a key to prove the window's focus"
  try {
    const key = (await readInput(/^a$/, 1000, () => input.injectKey("a")))?.[0]
    return key === "a" ? undefined : "a key pressed after the pictures did not arrive"
  } catch (error) {
    return `a key pressed after the pictures failed: ${String(error)}`
  }
}

function withNote(result: ProbeCallbackResult, addition: string): ProbeCallbackResult {
  const note = [result.note, addition].filter(Boolean).join("; ")
  if (!result.observation) return { ...result, note }
  return { ...result, note, observation: { ...result.observation, note } }
}

/** Outcomes that decide a row, as opposed to a reading that leaves it open. */
const SGR_DECIDED_OUTCOMES = new Set<ObservationOutcome>(["supported", "unsupported"])

/**
 * #39295 (@cto 151d2fce c): one run of one feature whose capture and whose SGR report name opposite
 * outcomes is a fact about the PROBE, not a tie to break. The capture is the paint row's deciding
 * assertion (a58ca2b5) and the report is retained beside it, so neither decides the row and the
 * result grades PROBE CONFLICT. Agreement, a report that names nothing, or a report that could not
 * be established leave the capture deciding, exactly as before. {@link CLAIM_WITHOUT_EFFECT} is the one exception.
 */
function sgrCaptureReplyConflict(
  id: string,
  reply: Record<string, string>,
  replyOutcome: ObservationOutcome | undefined,
  captured: ProbeCallbackResult,
): MeasuredProbeCallbackResult | undefined {
  const observation = captured.observation
  const captureOutcome = observation?.outcome
  if (observation === undefined || replyOutcome === undefined || captureOutcome === undefined) return undefined
  if (!SGR_DECIDED_OUTCOMES.has(replyOutcome) || !SGR_DECIDED_OUTCOMES.has(captureOutcome)) return undefined
  if (replyOutcome === captureOutcome) return undefined
  const note = `${id}: the pixels say ${captureOutcome} and the SGR report says ${replyOutcome}; neither decides this row`
  const replyAssertion = {
    assertionType: "query_reply" as const,
    kind: replyOutcome === "supported" ? ("positive" as const) : ("negative" as const),
    expected: `${id}: the SGR report names the requested style`,
    observed: JSON.stringify(reply),
    note,
  }
  const capturedRefs = (captured.tests ?? []).flatMap((test) => test.assertionRefs ?? [])
  return {
    pass: false,
    note,
    response: JSON.stringify({
      ...reply,
      capture: captured.response,
      conflict: { pixels: captureOutcome, reply: replyOutcome },
    }),
    tests: [
      {
        id: "capture",
        status: "probe-conflict",
        reason: note,
        ...(capturedRefs.length === 0 ? {} : { assertionRefs: capturedRefs }),
      },
    ],
    observation: { ...observation, outcome: "inconclusive", reason: "insufficient-evidence", note },
    assertions: [...(captured.assertions ?? []), replyAssertion],
  }
}

/**
 * SGR probe — feed SGR sequence + "X", verify cell attribute (termless) or cursor position (term).
 *
 * A capture fixture renders at row 3 column 3; a smaller measured terminal clamps CUP or
 * wraps/scrolls the sample, so the shared guard refuses before any bytes.
 *
 * Termless: positive cell state establishes parser support. Adapters may omit
 * attributes or collapse styles, so a mismatch cannot establish non-support.
 * Term: cursor advance only proves the sequence was consumed, not that its style rendered.
 */
export const SGR_CAPTURE_MIN_ROWS = 3
export const SGR_CAPTURE_MIN_COLS = 34

/**
 * The 1x2 floor the plain SGR fixture refuses BEFORE any bytes: the sequence plus the X sample need
 * two cells, and a terminal below that cannot answer the cursor read the fixture grades. A caller
 * whose arm writes before falling back (the DECRQSS readback) still calls this first, so the refusal
 * is never preceded by bytes of its own.
 */
export function sgrPlainFixtureTooSmall(ctx: TermProbeSource): ExecutionOnlyProbeCallbackResult | undefined {
  const { rows, cols } = ctx
  if (Number.isSafeInteger(rows) && Number.isSafeInteger(cols) && rows >= 1 && cols >= 2) return undefined
  return {
    pass: false,
    tests: [
      { id: "criterion", status: "probe-todo", reason: `SGR fixture needs at least 1x2, measured ${rows}x${cols}` },
    ],
  }
}

/** Refuse an SGR capture fixture before any bytes when the measured geometry is too small. */
export function sgrCaptureTooSmall(
  ctx: TermProbeSource,
  feature = "SGR capture",
): ExecutionOnlyProbeCallbackResult | undefined {
  if (!ctx.capture) return undefined
  const { rows, cols } = ctx
  if (
    Number.isSafeInteger(rows) &&
    Number.isSafeInteger(cols) &&
    rows >= SGR_CAPTURE_MIN_ROWS &&
    cols >= SGR_CAPTURE_MIN_COLS
  ) {
    return undefined
  }
  return {
    pass: false,
    tests: [
      {
        id: "criterion",
        status: "probe-todo",
        reason: `${feature} needs at least ${SGR_CAPTURE_MIN_ROWS}x${SGR_CAPTURE_MIN_COLS}, measured ${rows}x${cols}`,
      },
    ],
  }
}

/** Render a control screen and a target screen and return both frames as inconclusive pixel evidence. */
export async function sgrCaptureFrames(
  ctx: TermProbeSource,
  control: string,
  target: string,
  targetLabel: string,
  meta: Record<string, unknown> = {},
  note = "Control and target pixels captured; no same-run pixel check decides the visual effect",
  controlLabel = `${targetLabel} control`,
): Promise<MeasuredProbeCallbackResult> {
  if (!ctx.capture) throw new Error(`${targetLabel}: SGR pixel capture requires a capture callback`)
  ctx.write(control)
  const controlFrame = await ctx.capture({ role: "control", label: controlLabel })
  ctx.write(target)
  const targetFrame = await ctx.capture({ role: "target", label: targetLabel })
  return {
    pass: false,
    response: JSON.stringify({ ...meta, control: controlFrame.label, target: targetFrame.label }),
    criterionBranch: "visual-review",
    tests: [
      { id: "capture", status: "supported", assertionRefs: [0] },
      {
        id: "review",
        status: "probe-todo",
        reason: "Valid control and target capture; no same-run pixel check decides it",
      },
    ],
    assertions: [
      {
        assertionType: "screenshot" as const,
        kind: "positive",
        expected: `${targetLabel} compared with ${controlLabel}`,
        observed: JSON.stringify({ control: controlFrame, target: targetFrame }),
      },
    ],
    observation: {
      outcome: "inconclusive",
      reason: "insufficient-evidence",
      assertionType: "screenshot",
      screenshotRef: targetFrame.ref,
      frames: [controlFrame, targetFrame],
      note,
    },
  }
}

/**
 * The observation frames a capture may cite: one complete control/target pair, or nothing (#33563, #33639).
 * The run parser refuses any other list outright, taking the whole run with it, so a writer whose capture can
 * stop before its second frame keeps its screenshotRef and cites no frames.
 */
export function completeFramePair(frames: readonly ObservationFrame[]): ObservationFrame[] | undefined {
  const roles = new Set(frames.map((frame) => frame.role))
  return frames.length >= 2 && roles.has("control") && roles.has("target") ? [...frames] : undefined
}

/** The SGR pixel fixture: the attribute's sequence and the text sample it styles at a 1-based row and column. */
export type SgrCaptureFixture = Readonly<{ sequence: string; sample: string; row: number; col: number }>

/**
 * A probe-owned pixel capture, for an attribute one control/target pair cannot show (sgr.blink, #31812).
 * Null says this run has no owned pixel capture, so the caller's existing capture path stays in force
 * (#39295: the same-run attribute arms fall back to the two-shot frames capture on a text-cells run).
 * `effectSeen`: the same reading saw an effect of this kind in this run, which {@link CLAIM_WITHOUT_EFFECT} needs.
 */
export type SgrCapture = (
  ctx: TermProbeSource,
  fixture: SgrCaptureFixture,
) => Promise<(ProbeCallbackResult & { effectSeen?: boolean }) | null>

// These checked public types do not expose the null attribute. A matching engine version binds
// the audit. The approved hidden/overline no-observable arms declare no way; other entries remain
// diagnostic prerequisites and never decide support (#32329, CTO open14 rows1–9).
const SGR_ATTRIBUTE_READER_ABSENCE: Readonly<Record<string, string>> = {
  "vt100:0.10.1:dim": "vt100.js 0.10.1 public ScreenCell has no dim field",
  "vt100:0.10.1:italic": "vt100.js 0.10.1 public ScreenCell has no italic field",
  "vt100:0.10.1:strikethrough": "vt100.js 0.10.1 public ScreenCell has no strikethrough field",
  "vt220:0.10.1:dim": "vt220.js 0.10.1 public ScreenCell has no dim field",
  "vt220:0.10.1:italic": "vt220.js 0.10.1 public ScreenCell has no italic field",
  "vt220:0.10.1:strikethrough": "vt220.js 0.10.1 public ScreenCell has no strikethrough field",
  "alacritty:0.26.0:blink": "alacritty_terminal 0.26.0 public term::cell::Flags has no blink flag",
  "vt100-rust:0.16.2:blink": "vt100 0.16.2 public Cell has no blink reader",
  "vt100-rust:0.16.2:strikethrough": "vt100 0.16.2 public Cell has no strikethrough reader",
  "alacritty:0.26.0:overline": "alacritty_terminal 0.26.0 public term::cell::Flags has no overline flag",
  "kitty:0.49.2:overline": "Kitty 0.49.2 public cursor has no overline field or SGR 53 reader",
  "kitty:0.49.2:hidden": "Kitty 0.49.2 public cursor has no hidden field or SGR 8 reader",
  "kitty:0.51.1:overline": "Kitty 0.51.1 public cursor has no overline field or SGR 53 reader",
  "kitty:0.51.1:hidden": "Kitty 0.51.1 public cursor has no hidden field or SGR 8 reader",
  "libvterm:0.3.3:overline":
    "libvterm 0.3.3 public VTermScreenCellAttrs has no overline attribute; SGR 53 has only a debug log, not a public rejection report",
  "ghostty:0.4.0:overline":
    "ghostty-web 0.4.0 public CellFlags has no overline bit; this web cell interface cannot expose the attribute",
}

/**
 * The only SGR cells a library's own unhandled report may move (@cto 2026-11-05 07:25 appendix and
 * 07:38 addendum, Case 1; faint and italic added by the 09:00 Case 2 ruling R2): blink, faint, italic,
 * strikethrough and the four underline styles; CTO open14 rows1–4 adds hidden and overline.
 * Every other SGR cell keeps its own reader's path, so no unnamed row can move.
 */
const UNHANDLED_CSI_CELLS: ReadonlySet<string> = new Set([
  "sgr.blink",
  "sgr.faint",
  "sgr.italic",
  "sgr.strikethrough",
  "sgr.hidden",
  "sgr.overline",
  "sgr.underline.double",
  "sgr.underline.curly",
  "sgr.underline.dotted",
  "sgr.underline.dashed",
])

/**
 * The CSI arm's control (@cto 2026-11-05 07:37 status): SGR 1 must add no report entry while the same
 * cell reader shows bold applied, then the target must add exactly its expected code or ordered codes.
 * Missing, different, extra or reordered entries keep the body's result. Explicit colour targets
 * may consult this fallback only when the body's cell reader does not expose underline colour;
 * exposed-but-uncalibrated observations retain their unresolved result.
 * sgr.underline-color-reset calls it directly for "59m" (@cto routes-32 section 1, 23:02 PST Nov 5 2026).
 */
// Alacritty and native Ghostty record each unknown OSC code once. WezTerm and kitty rebuild the report from the whole log.
// Take the baseline before the probe itself can send the target.
export function reportBeforeTarget(ctx: LibProbeSource) {
  if (!["alacritty", "ghostty-native", "wezterm", "kitty"].includes(ctx.backendName) || !ctx.getUnhandledSequences)
    return undefined
  try {
    return ctx.getUnhandledSequences()
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export function withUnhandledSgrReport(
  id: string,
  sequence: string,
  body: (ctx: LibProbeSource) => ProbeCallbackResult,
  target?: Parameters<typeof unhandledSequenceVerdict>[1],
): (ctx: LibProbeSource) => ProbeCallbackResult {
  return (ctx) => {
    // Alacritty names a code once, and the body sends it.
    const before = ctx.backendName === "alacritty" ? reportBeforeTarget(ctx) : undefined
    const result = body(ctx)
    if (reportsDecidedOutcome(result)) return result
    if (target !== undefined && result.notTested?.reason !== "no-semantic-observable") return result
    const cursor = ctx.getCursor()
    const reported = unhandledSequenceVerdict(
      ctx,
      target ?? { feed: sequence, code: { kind: "csi", code: sequence.slice(2) } },
      {
        feed: "\x1b[0m\x1b[1mC",
        applied: () => ctx.getCell(cursor.y, cursor.x).bold === true,
        cleanup: "\x1b[0m",
      },
      { sequence, ...(result.response !== undefined && { body: result.response }) },
      undefined,
      before,
    )
    if (!reported && target === undefined) return result
    const selected = reported ?? result
    // Retain selected colour bytes beside the measured report, including normalized RGB codes.
    if (target === undefined && (id !== "sgr.underline-color-reset" || result.note === undefined)) return selected
    // A declared Untestable result is terminal, so it never takes the Open clause (#34000).
    const openClause = isDeclaredUntestable(result)
      ? undefined
      : "Open: no qualified unhandled report for the selected codes; a handled SGR 1 must apply without a report and the target must add exactly the expected codes, with no missing, different or extra entries"
    const reportNote =
      target === undefined
        ? reported?.note
        : reported
          ? `measured: library reported the code unhandled; ${reported.note}`
          : openClause
    const note = reported ? (reportNote ?? "") : [result.note, reportNote].filter(Boolean).join("; ")
    if (selected.notTested) {
      return { ...selected, note, notTested: { ...selected.notTested, noObservable: note } }
    }
    if (selected.observation) return { ...selected, note, observation: { ...selected.observation, note } }
    return { ...selected, note }
  }
}

export function sgrProbe(
  id: string,
  sequence: string,
  check: (cell: ReturnType<LibProbeSource["getCell"]>) => boolean | null,
  noObservableWhen?: (cell: ReturnType<LibProbeSource["getCell"]>) => string | null,
  readback?: SgrReadback,
  sourceReviewReason?: string,
  capture?: SgrCapture,
): ProbeDefinition {
  const definition: ProbeDefinition = {
    id,
    termNeedsGeometry: true,
    // #33165 (@cto f2adcbf3): the capture decides a paint row; a DECRQSS readback is supporting detail only.
    termAssertionType: readback ? "screenshot" : null,
    lib(ctx) {
      const targetInput = sequence + "X"
      ctx.feed(targetInput)
      const cell = ctx.getCell(0, 0)
      const fromCell = (result: ProbeCallbackResult) => decidedOn({ sent: targetInput, read: cell }, result)
      if (cell.char === "X") {
        const noObservable = noObservableWhen?.(cell)
        if (noObservable) {
          // #34529 Piece 128 C5/C6: when a cell does not expose this attribute (e.g. libvterm overline, headless-kitty
          // hidden/overline), try bold-qualified DECRQSS m BEFORE falling back to SGR_ATTRIBUTE_READER_ABSENCE.
          if (readback && ctx.queryWithSentinelOutcome) {
            const query = "\x1bP$qm\x1b\\"
            const pattern = /\x1bP1\$r([0-9;:]*)m\x1b\\/
            const readbackControlInput = "\x1b[0m\x1b[1m"
            ctx.feed(readbackControlInput)
            const controlReply = ctx.queryWithSentinelOutcome(query, pattern)
            const controlParameters = controlReply.match?.[1]
            if (
              controlParameters !== undefined &&
              sgrReadbackResult(id, "\x1b[1m", controlParameters.split(";"), { require: [1] }).observation?.outcome ===
                "supported"
            ) {
              const readbackTargetInput = `\x1b[0m${sequence}`
              ctx.feed(readbackTargetInput)
              const targetReply = ctx.queryWithSentinelOutcome(query, pattern)
              const targetParameters = targetReply.match?.[1]
              if (targetParameters !== undefined) {
                const evidence = {
                  ...cell,
                  input: { target: targetInput },
                  sgrReadback: {
                    controlInput: readbackControlInput,
                    targetInput: readbackTargetInput,
                    query,
                    control: controlReply.raw,
                    target: targetReply.raw,
                  },
                }
                const result = evaluateSgrReadback(id, sequence, targetParameters.split(";"), readback, true)
                if (reportsDecidedOutcome(result)) {
                  const response = JSON.stringify(evidence)
                  result.response = response
                  if (result.assertions) {
                    result.assertions = result.assertions.map((assertion) => ({ ...assertion, observed: response }))
                  }
                  return result
                }
              }
            }
          }
          const absence =
            SGR_ATTRIBUTE_READER_ABSENCE[
              `${ctx.backendName}:${ctx.runtimeIdentity?.engineVersion}:${id.slice("sgr.".length)}`
            ]
          return absence
            ? declaredUntestableResult(`Untestable: no way: ${absence}.`, {
                cell,
                runtimeIdentity: evidenceRuntimeIdentity(ctx.runtimeIdentity),
              })
            : notTestedResult(noObservable, cell)
        }
      }
      const measured = cell.char === "X" && check(cell) === true
      if (sourceReviewReason !== undefined && cell.char === "X") {
        const underline = id.startsWith("sgr.underline.")
        const controlInput = `\x1b[0m${underline ? "\x1b[4m" : "\x1b[1m"}C\x1b[0m`
        ctx.feed(controlInput)
        const control = ctx.getCell(0, 1)
        const state = { ...cell, control, input: { target: targetInput, control: controlInput } }
        // A positive effect witnesses its own reader. A negative needs the same-run control,
        // and a nullable attribute is missing readback even when the control works (#32318).
        if (measured) return fromCell(parserStateResult(true, `${id}: attribute applied to the rendered X cell`, state))
        if (check(cell) === null) {
          const field = id === "sgr.faint" ? "dim" : id.slice("sgr.".length)
          const prerequisite =
            SGR_ATTRIBUTE_READER_ABSENCE[`${ctx.backendName}:${ctx.runtimeIdentity?.engineVersion}:${field}`]
          const missingReader = `Open: our test could not read ${field} from the screen cells and found no qualified alternative in this run.${prerequisite ? ` ${prerequisite}.` : ""}`
          // The reply is used only after this same SGR m reader reports the bold control.
          // A facility-wide DECRQSS/DECSTBM answer does not qualify it (#32318).
          if (readback && ctx.queryWithSentinelOutcome) {
            const query = "\x1bP$qm\x1b\\"
            const pattern = /\x1bP1\$r([0-9;:]*)m\x1b\\/
            const readbackControlInput = "\x1b[0m\x1b[1m"
            ctx.feed(readbackControlInput)
            const controlReply = ctx.queryWithSentinelOutcome(query, pattern)
            const controlParameters = controlReply.match?.[1]
            if (
              controlParameters !== undefined &&
              sgrReadbackResult(id, "\x1b[1m", controlParameters.split(";"), { require: [1] }).observation?.outcome ===
                "supported"
            ) {
              const readbackTargetInput = `\x1b[0m${sequence}`
              ctx.feed(readbackTargetInput)
              const targetReply = ctx.queryWithSentinelOutcome(query, pattern)
              const targetParameters = targetReply.match?.[1]
              const evidence = {
                ...state,
                sgrReadback: {
                  controlInput: readbackControlInput,
                  targetInput: readbackTargetInput,
                  query,
                  control: controlReply.raw,
                  target: targetReply.raw,
                },
              }
              if (targetParameters !== undefined) {
                const result = evaluateSgrReadback(id, sequence, targetParameters.split(";"), readback, true)
                const response = JSON.stringify(evidence)
                result.response = response
                if (result.assertions) {
                  result.assertions = result.assertions.map((assertion) => ({ ...assertion, observed: response }))
                }
                return result
              }
              return notTestedResult(missingReader, evidence)
            }
            return notTestedResult(missingReader, {
              ...state,
              sgrReadback: { controlInput: readbackControlInput, query, control: controlReply.raw },
            })
          }
          return notTestedResult(missingReader, state)
        }
        const qualified = control.char === "C" && (underline ? control.underline === "single" : control.bold === true)
        if (!qualified) return notTestedResult(NO_SAME_PATH_CONTROL, state)
        if (underline) {
          // On/off readers normalize every enabled style to "single". A negative needs
          // another non-single style to read back as itself in this run (#32318).
          const style = id === "sgr.underline.double" ? "curly" : "double"
          const styleControlInput = `\x1b[0m\x1b[4:${style === "curly" ? 3 : 2}mD\x1b[0m`
          ctx.feed(styleControlInput)
          const styleControl = ctx.getCell(0, 2)
          const styleState = { ...state, styleControl, input: { ...state.input, styleControl: styleControlInput } }
          if (styleControl.char !== "D" || styleControl.underline !== style) {
            if (
              (id === "sgr.underline.curly" || id === "sgr.underline.dotted" || id === "sgr.underline.dashed") &&
              (ctx.backendName === "vt100" || ctx.backendName === "vt220") &&
              (ctx.runtimeIdentity?.engineVersion === "0.13.1" ||
                ctx.runtimeIdentity?.engineVersion === "0.13.2" ||
                ctx.runtimeIdentity?.engineVersion === "0.14.0" ||
                // #38966: vt100 and vt220 0.15.0 src is identical to 0.14.0.
                ctx.runtimeIdentity?.engineVersion === "0.15.0" ||
                // #41591: 0.16.0 adds only HTS/TBC tab stops; SGR parsing is unchanged.
                ctx.runtimeIdentity?.engineVersion === "0.16.0" ||
                // #41643: 0.17.0 drops host history and prints only the DEC repertoire; SGR parsing is unchanged.
                ctx.runtimeIdentity?.engineVersion === "0.17.0" ||
                // #48690: 0.17.1 caps numbers and ignores a non-SGR sequence with ":"; SGR parsing is unchanged.
                ctx.runtimeIdentity?.engineVersion === "0.17.1") &&
              cell.underline === false &&
              styleControl.char === "D" &&
              styleControl.underline === false
            ) {
              return fromCell(
                parserStateResult(
                  false,
                  `${id}: the colon form left X plain with a qualified single underline control`,
                  styleState,
                  `${ctx.backendName}: ordinary SGR 4 sets the public underline flag; this colon form leaves it off and the cell has no style field`,
                ),
              )
            }
            return notTestedResult(
              style === "double" && styleControl.char === "D" && styleControl.underline === "single"
                ? "Open: our test tells underline styles apart by comparing with double underline, its control. On this library double underline read the same as plain underline, so this style cannot be judged yet."
                : `Open: our test compares underline styles with a ${style}-underline control, but that control did not read as ${style} underline, so this style cannot be judged yet.`,
              styleState,
            )
          }
          return fromCell(
            parserStateResult(
              false,
              `${id}: attribute applied to the rendered X cell with qualified single and ${style} underline style readers`,
              styleState,
            ),
          )
        }
        return fromCell(
          parserStateResult(
            false,
            `${id}: attribute applied to the rendered X cell with a qualified bold reader`,
            state,
          ),
        )
      }
      return fromCell(
        parserStateResult(
          measured ? true : null,
          `${id}: attribute applied to the rendered X cell`,
          cell,
          cell.char !== "X"
            ? "No rendered X cell to evaluate"
            : measured || sourceReviewReason !== undefined
              ? undefined
              : "Cell readback cannot distinguish unsupported styling from unreported attributes or collapsed styles, so it cannot decide a negative",
          cell.char === "X" && !measured ? sourceReviewReason : undefined,
        ),
      )
    },
    async term(ctx) {
      const refusal = sgrPlainFixtureTooSmall(ctx)
      if (refusal) return refusal
      if (ctx.capture) {
        const refusal = sgrCaptureTooSmall(ctx, "SGR fixture")
        if (refusal) return refusal
      }
      const captureResult = async (): ReturnType<SgrCapture> => {
        if (!ctx.capture) return null
        const sample = "AaBb 0123456789 - terminal text"
        try {
          if (capture) {
            const captured = await capture(ctx, { sequence, sample, row: 3, col: 3 })
            if (captured) return captured
          }
          return await sgrCaptureFrames(
            ctx,
            "\x1b[0m\x1b[2J\x1b[3;3H" + sample,
            "\x1b[0m\x1b[2J\x1b[3;3H" + sequence + sample,
            id,
            { sample, startRow: 3, startCol: 3, sampleCells: sample.length },
            undefined,
            "Unstyled text sample",
          )
        } finally {
          ctx.write("\x1b[0m")
        }
      }
      if (readback) {
        const decided = await sgrReadbackDecision(
          ctx,
          id,
          sequence,
          readback,
          undefined,
          ctx.capture ? captureResult : undefined,
        )
        if (decided) return decided
      }
      const captured = await captureResult()
      if (captured) {
        const { effectSeen: _, ...picture } = captured
        return picture
      }
      ctx.write("\x1b[1;1H\x1b[2K") // clear line
      ctx.write(sequence + "X\x1b[0m")
      const pos = await ctx.queryCursorPosition()
      if (!pos) {
        return replyFailure(
          "no parsable cursor position reply; the public projection returned null and retained no bytes",
        )
      }
      // 34675: only a cursor that reached its column is a passed control; a wrong position stays untagged.
      if (pos.col === 2) raiseRefusedCapture(ctx, "Cursor advance does not verify SGR styling")
      // Cursor should be at col 2 (wrote 1 char "X")
      return {
        pass: pos.col === 2,
        note: pos.col === 2 ? undefined : `cursor at col ${pos.col}, expected 2`,
        response: `${pos.row};${pos.col}`,
        tests: [
          {
            id: "criterion",
            status: "probe-todo",
            reason: `Cursor advance does not verify SGR styling${ctx.captureGeometryRefusal ? `; Pixel capture unavailable: ${ctx.captureGeometryRefusal}` : ""}`,
          },
        ],
      }
    },

    // A configured SGR readback may qualify the alternate reader when a cell field is absent.
    libAssertionType: {
      when: () => readback !== undefined,
      then: ["buffer_state", "query_reply"],
      otherwise: ["buffer_state"],
    },
  }
  const body = definition.lib
  return {
    ...definition,
    lib: body && UNHANDLED_CSI_CELLS.has(id) ? withUnhandledSgrReport(id, sequence, body) : body,
  }
}

/**
 * Cursor probe — move cursor, verify position.
 * Termless uses 0-based coordinates, term DSR uses 1-based.
 */
export function cursorProbe(
  id: string,
  setup: string,
  move: string,
  expected: { row: number; col: number },
  setupExpected?: { row: number; col: number },
): ProbeDefinition {
  const inconclusive = (
    origin: object | null,
    setupPosition: object | null,
    final: object | null,
    assertionType: AssertionType,
    reason: "no-response" | "insufficient-evidence",
    note: string,
  ): ProbeCallbackResult => ({
    pass: false,
    response: JSON.stringify({ origin, setup: setupPosition, final }),
    ...(reason === "no-response"
      ? replyFailure("no parsable cursor position reply; the public projection returned null and retained no bytes")
      : { observation: { outcome: "inconclusive", reason, assertionType, note } }),
    note,
  })
  return {
    id,
    termNeedsGeometry: true,
    termAssertionType: "query_reply",
    lib(ctx) {
      ctx.feed("\x1b[1;1H")
      const origin = ctx.getCursor()
      if (origin.x !== 0 || origin.y !== 0) {
        return inconclusive(
          origin,
          null,
          null,
          "buffer_state",
          "insufficient-evidence",
          `Cursor origin measured ${origin.y};${origin.x}, expected 0;0`,
        )
      }
      if (setup) ctx.feed(setup)
      const setupPosition = setup ? ctx.getCursor() : origin
      if (setup && !setupExpected) {
        return inconclusive(
          origin,
          setupPosition,
          null,
          "buffer_state",
          "insufficient-evidence",
          "Cursor setup has no expected position",
        )
      }
      const wantedSetup = setupExpected ?? { row: 0, col: 0 }
      if (setupPosition.x !== wantedSetup.col || setupPosition.y !== wantedSetup.row) {
        return inconclusive(
          origin,
          setupPosition,
          null,
          "buffer_state",
          "insufficient-evidence",
          `Cursor setup measured ${setupPosition.y};${setupPosition.x}, expected ${wantedSetup.row};${wantedSetup.col}`,
        )
      }
      ctx.feed(move)
      const final = ctx.getCursor()
      return decidedOn(
        { sent: move, read: final },
        parserStateResult(
          final.x === expected.col && final.y === expected.row,
          `cursor row=${expected.row}, col=${expected.col} (0-based) after ${JSON.stringify(move)}`,
          { origin, setup: setupPosition, final },
        ),
      )
    },
    async term(ctx) {
      const minRows = Math.max(1, expected.row + 1, (setupExpected?.row ?? 0) + 1)
      const minCols = Math.max(1, expected.col + 1, (setupExpected?.col ?? 0) + 1)
      if (ctx.rows < minRows || ctx.cols < minCols) {
        const note = `Cursor fixture needs at least ${minRows} rows and ${minCols} columns; measured ${ctx.rows}x${ctx.cols}`
        return {
          pass: false,
          note,
          tests: [{ id: "criterion", status: "probe-todo", reason: note }],
        }
      }
      ctx.write("\x1b[1;1H")
      const origin = await ctx.queryCursorPosition()
      if (!origin) {
        return inconclusive(null, null, null, "query_reply", "no-response", "Cursor origin readback returned null")
      }
      if (origin.row !== 1 || origin.col !== 1) {
        return inconclusive(
          origin,
          null,
          null,
          "query_reply",
          "insufficient-evidence",
          `Cursor origin measured ${origin.row};${origin.col}, expected 1;1`,
        )
      }
      if (setup) ctx.write(setup)
      const setupPosition = setup ? await ctx.queryCursorPosition() : origin
      if (!setupPosition) {
        return inconclusive(origin, null, null, "query_reply", "no-response", "Cursor setup readback returned null")
      }
      if (setup && !setupExpected) {
        return inconclusive(
          origin,
          setupPosition,
          null,
          "query_reply",
          "insufficient-evidence",
          "Cursor setup has no expected position",
        )
      }
      const wantedSetup = setupExpected ?? { row: 0, col: 0 }
      if (setupPosition.row !== wantedSetup.row + 1 || setupPosition.col !== wantedSetup.col + 1) {
        return inconclusive(
          origin,
          setupPosition,
          null,
          "query_reply",
          "insufficient-evidence",
          `Cursor setup measured ${setupPosition.row};${setupPosition.col}, expected ${wantedSetup.row + 1};${wantedSetup.col + 1}`,
        )
      }
      ctx.write(move)
      const final = await ctx.queryCursorPosition()
      if (!final) {
        return inconclusive(
          origin,
          setupPosition,
          null,
          "query_reply",
          "no-response",
          "Cursor movement readback returned null",
        )
      }
      const response = JSON.stringify({ origin, setup: setupPosition, final })
      const pass = final.row === expected.row + 1 && final.col === expected.col + 1
      return {
        pass,
        response,
        ...(pass
          ? {}
          : { note: `Cursor measured ${final.row};${final.col}, expected ${expected.row + 1};${expected.col + 1}` }),
        observation: { outcome: pass ? "supported" : "unsupported", assertionType: "query_reply" },
        assertions: [
          {
            assertionType: "query_reply" as const,
            kind: pass ? "positive" : "negative",
            expected: `cursor row=${expected.row + 1}, col=${expected.col + 1} after ${JSON.stringify(move)}`,
            observed: response,
            [DECIDED_ON]: { sent: move, read: final },
          },
        ],
      }
    },

    libAssertionType: "buffer_state",
  }
}

/**
 * How long the no-set control, the release and the restored clear may each take to show on screen (33628). It bounds
 * those three reads only. The held phase has no wait of its own: it lasts as long as the control took to appear.
 */
export const SYNC_OUTPUT_PAINT_WAIT_MS = 2000

/**
 * 33628 (@cto ruling 1957), 34568: synchronized-output App/mux row graded by its same-run rendered hold.
 *
 * Why not DECRPM:
 * - WezTerm (snapshot === 2): its mux keeps parsing while mode 2026 is held and buffers parsed actions until reset, so
 *   every in-band reply is withheld together with the paint and a DECRPM read after DECSET cannot decide the row.
 * - No-DECRPM subjects such as GNU Screen (snapshot === null): DECRPM 2026 gets no reply at all, so the mode must be
 *   tested by its rendered hold rather than graded Unsupported on silence alone.
 *
 * What it reads: one cell is painted with calibration's own solid sentinel, and every frame is read by that exact
 * colour alone (`locate`, no cells). Such a read paints nothing in-band, so nothing is written, queried or reset while
 * the mode is held.
 *
 * Supported needs all of this, in one bounded sequence:
 * - the colour is absent at baseline;
 * - a no-set control paint appears, and its clear leaves the colour absent;
 * - the held paint is absent from every frame up to one requested later than the control took to appear, and each of
 *   those frames equals the cleared baseline;
 * - the reset paint appears with the control's footprint;
 * - after the final reset, the colour is gone and DECRPM reads Ps 2 (when snapshot === 2) or stays silent/Ps 2
 *   (when snapshot === null).
 *
 * A direct app needs three matching visible paint pairs inside 100 ms to establish a missing hold, and a key that
 * arrives afterwards if it reports the mode available ({@link CLAIM_WITHOUT_EFFECT}). A silent Screen session cannot distinguish a dropped marker from an outer app
 * that ignores it. The callback runs only on a disposable terminal and leaves the painted cell blank.
 */
async function syncOutputRenderedHold(ctx: TermProbeSource, snapshot: DecrpmPs | null): Promise<ProbeCallbackResult> {
  const open = (reason: string, evidence?: object): ProbeCallbackResult => ({
    pass: false,
    ...(evidence === undefined ? {} : { response: JSON.stringify(evidence) }),
    note: reason,
    tests: [{ id: "criterion", status: "probe-todo", reason }],
  })
  const capture = ctx.capture
  const sentinel = ctx.captureGeometry?.sentinel
  // #34961 (@cto 34961-hold-geometry-go-0603): this definition declares no terminal geometry, so `ctx.cols` is
  // refused for every subject. The hold paints at the last column of the grid this run's complete-raster calibration
  // measured, the same raster the sentinel comes from; nothing is rounded or defaulted.
  const raster = ctx.captureGeometry?.geometry
  const cols =
    raster === undefined ||
    !(Number.isFinite(raster.textWidth) && raster.textWidth > 0) ||
    !(Number.isFinite(raster.cellWidth) && raster.cellWidth > 0)
      ? undefined
      : raster.textWidth / raster.cellWidth
  const missing = !capture
    ? "no capture adapter"
    : ctx.captureKind === "text-cells"
      ? "only a text-cells capture"
      : !sentinel
        ? "no calibration sentinel"
        : cols === undefined || !Number.isSafeInteger(cols) || cols < 1
          ? `no measured width (calibrated text width ${String(raster?.textWidth)} px over cell width ${String(raster?.cellWidth)} px)`
          : undefined
  if (missing !== undefined || !capture || !sentinel || cols === undefined) {
    if (snapshot === 4) return decrpmResult(snapshot, 2026)
    return open(`synchronized-output rendered hold unmeasured: this run offers ${missing}, so the hold cannot be read`)
  }
  const cell = { row: 1, col: cols }
  const at = `\x1b[${cell.row};${cell.col}H`
  const paint = `\x1b7${at}\x1b[0m${CALIBRATION_SOLID_PAINT[sentinel.form]}\x1b[0m\x1b8`
  const blank = `\x1b7${at}\x1b[0m \x1b8`
  const start = sourceNow(ctx)
  const elapsed = () => sourceNow(ctx) - start
  const frames: ObservationFrame[] = []
  const writes: { phase: string; atMs: number; bytes: string }[] = []
  const reads: {
    phase: string
    ref: string
    requestedMs: number
    capturedMs: number
    returnedMs: number
    located: CaptureLocated | null
    windowComparison?: Extract<ObservationFrame, { kind?: "pixels" }>["windowComparison"]
  }[] = []
  const evidence: {
    snapshot: DecrpmPs | null
    cell: { row: number; col: number }
    rgb: readonly [number, number, number]
    form: typeof sentinel.form
    controlLatencyMs?: number
    controlLatencyBasis?: "capturedAt" | "returnedMs"
    writes: typeof writes
    reads: typeof reads
  } = { snapshot, cell, rgb: sentinel.rgb, form: sentinel.form, writes, reads }
  const direct = !ctx.mux && !ctx.insideMultiplexer
  const seriesCapture = ctx.captureSeries
  const allowEarlyPaintNo = direct || Boolean(seriesCapture)
  const claimed = allowEarlyPaintNo && snapshot === 2
  let checkEarlyPaint = allowEarlyPaintNo && (snapshot === null || snapshot === 0)
  type Read = { frame: ObservationFrame; requestedMs: number; returnedMs: number; located: CaptureLocated | null }
  type HoldMeasure =
    | { kind: "held"; held: Read; control: Read; controlAt: number; heldAt: number; latency: number }
    | { kind: "not-held"; held: Read; control: Read; controlAt: number; heldAt: number }
    | { kind: "unresolved"; reason: string }
  const write = (phase: string, bytes: string) => {
    const atMs = elapsed()
    writes.push({ phase, atMs, bytes })
    ctx.write(bytes)
    return atMs
  }
  const read = async (phase: string, windowComparison?: { against?: string }): Promise<Read | string> => {
    const requestedMs = elapsed()
    const frame = await capture({
      role: phase === "held" ? "target" : "control",
      label: `synchronized-output ${phase}`,
      locate: { rgb: sentinel.rgb },
      ...(windowComparison === undefined ? {} : { windowComparison }),
      ...(checkEarlyPaint && ctx.captureDuringSettle && (phase === "held" || phase === "control") && { settleMs: 0 }),
    })
    const returnedMs = elapsed()
    if (frame.located === undefined) return `the capture arm returned no located field for the ${phase} frame`
    frames.push(frame)
    const pixelWindowComparison = frame.kind === "text-cells" ? undefined : frame.windowComparison
    reads.push({
      phase,
      ref: frame.ref,
      requestedMs,
      capturedMs: frame.capturedAt - start,
      returnedMs,
      located: frame.located,
      ...(pixelWindowComparison === undefined ? {} : { windowComparison: pixelWindowComparison }),
    })
    return { frame, requestedMs, returnedMs, located: frame.located }
  }
  // Read until the colour is present (or absent), within SYNC_OUTPUT_PAINT_WAIT_MS of `since`.
  const until = async (
    phase: string,
    present: boolean,
    since: number,
    windowComparison?: { against?: string },
  ): Promise<Read | string> => {
    for (;;) {
      const r = await read(phase, windowComparison)
      if (typeof r === "string" || (r.located !== null) === present) return r
      if (elapsed() - since >= SYNC_OUTPUT_PAINT_WAIT_MS) {
        return `the ${phase} frame did not ${present ? "show" : "clear"} the sentinel within ${SYNC_OUTPUT_PAINT_WAIT_MS} ms`
      }
    }
  }
  const whole = (r: Read) => frameDigests(r.frame).whole
  let seriesFailed = false
  let measured: HoldMeasure
  const earlyPaintMs: number[] = []
  const capturedAfter = (r: Read, at: number) => r.frame.capturedAt - start - at
  const heldMatchesCleared = (held: Read, cleared: Read): boolean => {
    const cmp = held.frame.kind === "text-cells" ? undefined : held.frame.windowComparison
    const textAreaChecked =
      cmp !== undefined &&
      cmp.against === cleared.frame.ref &&
      cmp.textArea !== undefined &&
      cmp.changedInsideTextArea !== undefined
    return textAreaChecked ? cmp.changedInsideTextArea! === 0 : whole(held) === whole(cleared)
  }
  // A blinking cursor would make two frames of one unchanged screen differ.
  write("hide cursor", "\x1b[?25l")
  try {
    const measureSeries = async (runSeries: NonNullable<TermProbeSource["captureSeries"]>): Promise<HoldMeasure> => {
      const takeSeries = async (
        steps: readonly {
          phase: string
          writePhase?: string
          write?: string
          offsetMs: number
          request: CaptureRequest
        }[],
      ): Promise<Read[] | string> => {
        let taken: ObservationFrame[]
        try {
          taken = await runSeries(
            steps.map(({ offsetMs, write: stepWrite, request }) => ({
              offsetMs,
              ...(stepWrite !== undefined ? { write: stepWrite } : {}),
              request,
            })),
          )
        } catch (error) {
          seriesFailed = true
          return error instanceof Error ? error.message : String(error)
        }
        const returnedMs = elapsed()
        if (taken.length !== steps.length) {
          seriesFailed = true
          return `the series capture returned ${taken.length} frames; expected ${steps.length}`
        }
        const out: Read[] = []
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i]!
          const frame = taken[i]!
          if (frame.located === undefined)
            return `the capture arm returned no located field for the ${step.phase} frame`
          if (frame.captureStartedAt === undefined) {
            return `the series capture returned no captureStartedAt timestamp for the ${step.phase} frame`
          }
          if (frame.capturedAt < frame.captureStartedAt) {
            return `the ${step.phase} frame ended before it started`
          }
          const requestedMs = frame.captureStartedAt - start
          if (i > 0 && frame.captureStartedAt < taken[i - 1]!.capturedAt) {
            return `the ${step.phase} frame started before the previous series frame ended`
          }
          if (step.write !== undefined) {
            writes.push({ phase: step.writePhase ?? step.phase, atMs: requestedMs, bytes: step.write })
          }
          frames.push(frame)
          const pixelWindowComparison = frame.kind === "text-cells" ? undefined : frame.windowComparison
          reads.push({
            phase: step.phase,
            ref: frame.ref,
            requestedMs,
            capturedMs: frame.capturedAt - start,
            returnedMs,
            located: frame.located,
            ...(pixelWindowComparison === undefined ? {} : { windowComparison: pixelWindowComparison }),
          })
          out.push({ frame, requestedMs, returnedMs, located: frame.located })
        }
        return out
      }

      // Control arm: all pictures of the arm in one series (window check before, baseline, write paint + two control
      // pictures, write blank + two cleared pictures, window check after). The first control showing the sentinel and
      // the first cleared frame without it decide; neither showing/clearing stays open.
      const controlArm = await takeSeries([
        {
          phase: "baseline",
          offsetMs: 0,
          request: { role: "control", label: "synchronized-output baseline", locate: { rgb: sentinel.rgb } },
        },
        {
          phase: "control",
          writePhase: "control",
          write: paint,
          offsetMs: 0,
          request: { role: "control", label: "synchronized-output control", locate: { rgb: sentinel.rgb } },
        },
        {
          phase: "control",
          offsetMs: 0,
          request: { role: "control", label: "synchronized-output control", locate: { rgb: sentinel.rgb } },
        },
        {
          phase: "control cleared",
          writePhase: "control clear",
          write: blank,
          offsetMs: 0,
          request: {
            role: "control",
            label: "synchronized-output control cleared",
            locate: { rgb: sentinel.rgb },
            windowComparison: {},
          },
        },
        {
          phase: "control cleared",
          offsetMs: 0,
          request: {
            role: "control",
            label: "synchronized-output control cleared",
            locate: { rgb: sentinel.rgb },
            windowComparison: {},
          },
        },
      ])
      if (typeof controlArm === "string") return { kind: "unresolved", reason: controlArm }
      const [baseline, control1, control2, cleared1, cleared2] = controlArm as [Read, Read, Read, Read, Read]
      if (baseline.located !== null) {
        return { kind: "unresolved", reason: "the sentinel colour was already on screen before any paint" }
      }
      const control = control1.located !== null ? control1 : control2.located !== null ? control2 : undefined
      if (!control) {
        return { kind: "unresolved", reason: "neither control frame showed the sentinel" }
      }
      const cleared = cleared1.located === null ? cleared1 : cleared2.located === null ? cleared2 : undefined
      if (!cleared) {
        return { kind: "unresolved", reason: "neither control cleared frame cleared the sentinel" }
      }
      if (whole(cleared) === undefined) {
        return { kind: "unresolved", reason: "the cleared baseline frame carries no whole-frame digest" }
      }
      const controlAt = control1.requestedMs
      const controlCapturedMs = capturedAfter(control, controlAt)
      const controlReturnedMs = control.returnedMs - controlAt
      const useCapturedAt =
        control.frame.capturedAt >= start + controlAt &&
        control.frame.capturedAt <= start + control.returnedMs &&
        controlCapturedMs >= 0
      const latency = useCapturedAt ? controlCapturedMs : controlReturnedMs
      evidence.controlLatencyMs = latency
      evidence.controlLatencyBasis = useCapturedAt ? "capturedAt" : "returnedMs"

      // Held arm: all pictures of the arm in one series (window check before, mode on + paint, two held pictures
      // with the second starting strictly after control latency, mode off + two released pictures, window check after).
      // The held pair stays fixed at two (no third, no waiting); the first released picture showing the sentinel decides.
      const heldArm = await takeSeries([
        {
          phase: "held",
          writePhase: "held",
          write: `\x1b[?2026h${paint}`,
          offsetMs: 0,
          request: {
            role: "target",
            label: "synchronized-output held",
            locate: { rgb: sentinel.rgb },
            windowComparison: { against: cleared.frame.ref },
          },
        },
        {
          phase: "held",
          offsetMs: latency + 5,
          request: {
            role: "target",
            label: "synchronized-output held",
            locate: { rgb: sentinel.rgb },
            windowComparison: { against: cleared.frame.ref },
          },
        },
        {
          phase: "released",
          writePhase: "release",
          write: "\x1b[?2026l",
          offsetMs: 0,
          request: {
            role: "control",
            label: "synchronized-output released",
            locate: { rgb: sentinel.rgb },
          },
        },
        {
          phase: "released",
          offsetMs: 0,
          request: {
            role: "control",
            label: "synchronized-output released",
            locate: { rgb: sentinel.rgb },
          },
        },
      ])
      if (typeof heldArm === "string") return { kind: "unresolved", reason: heldArm }
      const [held1, held2, released1, released2] = heldArm as [Read, Read, Read, Read]
      const heldAt = held1.requestedMs
      if (held1.located !== null) {
        if (checkEarlyPaint && !sameFrame(cleared.frame, baseline.frame)) {
          return { kind: "unresolved", reason: "the control did not return to its blank baseline" }
        }
        return { kind: "not-held", held: held1, control, controlAt, heldAt }
      }
      if (!heldMatchesCleared(held1, cleared)) {
        return { kind: "unresolved", reason: "a held frame differs from the cleared baseline" }
      }
      if (held2.located !== null) {
        return {
          kind: "unresolved",
          reason: `the second held picture ended ${capturedAfter(held2, heldAt)} ms after DECSET 2026 and already showed the paint`,
        }
      }
      if (!heldMatchesCleared(held2, cleared)) {
        return { kind: "unresolved", reason: "a held frame differs from the cleared baseline" }
      }
      if (held2.requestedMs - heldAt <= latency) {
        return {
          kind: "unresolved",
          reason: `the second held picture started ${held2.requestedMs - heldAt} ms after DECSET 2026, not strictly after the ${latency} ms control latency`,
        }
      }
      const released = released1.located !== null ? released1 : released2.located !== null ? released2 : undefined
      if (!released) {
        return { kind: "unresolved", reason: "neither released frame showed the sentinel after DECRST 2026" }
      }
      if (JSON.stringify(released.located) !== JSON.stringify(control.located)) {
        return { kind: "unresolved", reason: "the released paint does not have the control's footprint" }
      }
      return { kind: "held", held: held2, control, controlAt, heldAt, latency }
    }

    const measure = async (): Promise<HoldMeasure> => {
      if (seriesCapture) return measureSeries(seriesCapture)
      const baseline = await read("baseline")
      if (typeof baseline === "string") return { kind: "unresolved", reason: baseline }
      if (baseline.located !== null) {
        return { kind: "unresolved", reason: "the sentinel colour was already on screen before any paint" }
      }
      const controlAt = write("control", paint)
      const control = await until("control", true, controlAt)
      if (typeof control === "string") return { kind: "unresolved", reason: control }
      const clearedAt = write("control clear", blank)
      const cleared = await until("control cleared", false, clearedAt, {})
      if (typeof cleared === "string") return { kind: "unresolved", reason: cleared }
      if (whole(cleared) === undefined) {
        return { kind: "unresolved", reason: "the cleared baseline frame carries no whole-frame digest" }
      }
      // The held phase lasts until a frame is requested strictly later after its write than the control took to
      // appear: a frame requested exactly at that latency does not meet the criterion, so the loop takes another
      // (34938, @cto 2026-11-18). All three platform adapters (darwin, linux, windows) record `capturedAt`
      // immediately after the picture is made (before post-capture restore/convert), so when `capturedAt` falls
      // within `[start + requestedMs, start + returnedMs]` we use write-to-picture latency; otherwise we keep
      // `returnedMs - controlAt` (#34529 Piece 17b).
      const controlCapturedMs = capturedAfter(control, controlAt)
      const controlReturnedMs = control.returnedMs - controlAt
      const useCapturedAt =
        control.frame.capturedAt >= start + control.requestedMs &&
        control.frame.capturedAt <= start + control.returnedMs &&
        controlCapturedMs >= 0
      const latency = useCapturedAt ? controlCapturedMs : controlReturnedMs
      evidence.controlLatencyMs = latency
      evidence.controlLatencyBasis = useCapturedAt ? "capturedAt" : "returnedMs"
      const heldAt = write("held", `\x1b[?2026h${paint}`)
      let held: Read
      let count = 0
      do {
        const r = await read("held", { against: cleared.frame.ref })
        if (typeof r === "string") return { kind: "unresolved", reason: r }
        held = r
        count++
        if (held.located !== null) {
          if (checkEarlyPaint && !sameFrame(cleared.frame, baseline.frame)) {
            return { kind: "unresolved", reason: "the control did not return to its blank baseline" }
          }
          return { kind: "not-held", held, control, controlAt, heldAt }
        }
        if (!heldMatchesCleared(held, cleared)) {
          return { kind: "unresolved", reason: "a held frame differs from the cleared baseline" }
        }
      } while (count < 2 || held.requestedMs - heldAt <= latency)
      const releasedAt = write("release", "\x1b[?2026l")
      const released = await until("released", true, releasedAt)
      if (typeof released === "string") return { kind: "unresolved", reason: released }
      if (JSON.stringify(released.located) !== JSON.stringify(control.located)) {
        return { kind: "unresolved", reason: "the released paint does not have the control's footprint" }
      }
      return { kind: "held", held, control, controlAt, heldAt, latency }
    }
    measured = await measure()
    // An app that reports the mode is first read with ordinary pictures. They come too late for a missing hold, because
    // an app may let go by itself; only then are the pictures taken without waiting.
    let mayBeLate = claimed && (!seriesCapture || Boolean(ctx.captureDuringSettle))
    while ((checkEarlyPaint || claimed) && measured.kind === "not-held") {
      const { held, heldAt, control, controlAt } = measured
      const timely = (r: Read, at: number) =>
        r.requestedMs >= at &&
        r.frame.capturedAt >= start + r.requestedMs &&
        r.frame.capturedAt <= start + r.returnedMs &&
        capturedAfter(r, at) <= 100
      const early =
        timely(held, heldAt) &&
        timely(control, controlAt) &&
        sameFrame(held.frame, control.frame) &&
        JSON.stringify(held.located) === JSON.stringify(control.located)
      if (!early && !mayBeLate) break
      mayBeLate = false
      checkEarlyPaint = true
      if (early) earlyPaintMs.push(capturedAfter(held, heldAt))
      if (earlyPaintMs.length === 3) break
      write("clear before repeat", `\x1b[?2026l${blank}`)
      measured = await measure()
    }
  } finally {
    write("restore", `${blank}\x1b[?2026l\x1b[?25h`)
  }
  const restoredAt = elapsed()
  const afterRestore = await queryDecrpm(ctx, 2026)
  const restored = seriesFailed ? undefined : await until("restored", false, restoredAt)
  const response = { ...evidence, afterRestore }
  if (seriesFailed && measured.kind === "unresolved") {
    return open(`synchronized-output rendered hold unresolved: ${measured.reason}`, response)
  }
  if (snapshot === 4) {
    if (afterRestore !== snapshot) return open("The mode 2026 reply changed after reset", response)
    if (measured.kind === "held") {
      return open("The picture shows a hold but the terminal reports mode 2026 permanently reset", response)
    }
    return { ...decrpmResult(snapshot, 2026), response: JSON.stringify(response) }
  }
  if (measured.kind === "unresolved") {
    return open(`synchronized-output rendered hold unresolved: ${measured.reason}`, response)
  }
  if (measured.kind === "not-held" && earlyPaintMs.length !== 3) {
    return open(
      `The picture ${capturedAfter(measured.held, measured.heldAt)} ms after DECSET 2026 showed the paint. Three matching controls within 100 ms ${claimed ? "" : "and an unrecognized or unavailable mode "}are required to rule out a hold.`,
      response,
    )
  }
  const restoreDecrpmOk = afterRestore === snapshot || (snapshot === null && afterRestore === 2)
  if (!restoreDecrpmOk) {
    return open(
      `synchronized-output restoration unproven: DECRPM 2026 read ${String(afterRestore)} after the reset`,
      response,
    )
  }
  if (typeof restored === "string") return open(`synchronized-output restoration unproven: ${restored}`, response)
  if (measured.kind === "not-held" || earlyPaintMs.length > 0) {
    if (
      earlyPaintMs.length !== 3 ||
      measured.kind !== "not-held" ||
      afterRestore !== snapshot ||
      reads.some((reading, i) => i > 0 && reading.capturedMs <= reads[i - 1]!.capturedMs)
    )
      return open("The repeated holds, picture times or mode replies disagreed", response)
    const unreached = claimed ? await keyMissesWindow(ctx) : undefined
    if (unreached) return open(`The paint was not held, but the status answer names mode 2026; ${unreached}`, response)
    const note =
      `Before release, the paint matched the ordinary paint after ${earlyPaintMs.join(", ")} ms in three trials.` +
      (claimed ? ` Yet ${CLAIM_WITHOUT_EFFECT}.` : "")
    const observed = JSON.stringify(response)
    return {
      pass: false,
      note,
      response: observed,
      observation: {
        outcome: "unsupported",
        assertionType: "screenshot",
        note,
        frames,
        screenshotRef: measured.held.frame.ref,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: "negative",
          expected: "The new paint stays hidden until release",
          observed,
        },
      ],
    }
  }
  const { held, heldAt, latency } = measured
  const decrpmClause = snapshot === null ? " (no DECRPM 2026 reply; decided by same-run paint pair)" : ""
  const note =
    `synchronized-output rendered hold observed${decrpmClause}: the no-set control painted ${latency} ms after its write, ` +
    `the held paint stayed off screen for ${held.requestedMs - heldAt} ms, and DECRST 2026 released it with the control's footprint; ` +
    "tearing and scroll cadence unmeasured"
  const observed = JSON.stringify(response)
  return {
    pass: true,
    response: observed,
    note,
    observation: { outcome: "supported", assertionType: "screenshot", note, frames, screenshotRef: held.frame.ref },
    assertions: [
      {
        assertionType: "screenshot",
        kind: "positive",
        expected:
          "a no-set paint shows, the same paint after DECSET 2026 stays off every frame for longer than the control took, and DECRST 2026 shows it with the control's footprint",
        observed,
      },
    ],
  }
}

/**
 * 33204 (@cto 1bae68f6 / 739d3e63): synchronized output graded by a held-window capture, where the reply criterion
 * cannot decide because DECSET 2026 is answered with a reset reply both before and after it.
 *
 * Why a fixed-wait capture cannot do this: this run's adapter waits `captureSettleMs` and then pays its own
 * xwd/convert cost, hundreds of ms in total (adapter acquisition 235 ms in #34261), while Alacritty flushes a held
 * update 150 ms after the begin marker. A read that starts at or past that floor cannot be placed inside the window.
 *
 * The arm therefore measures the run's own floor and says which of the three outcomes its evidence supports
 * (#33204 live-run ruling, 2026-11-28: a setInterval keep-alive cannot be used, because a call issued while a
 * capture is in flight is an interleaved call the probe runtime's TTY log rejects as Incomplete):
 * - baseline: the calibration sentinel colour is absent;
 * - control: the paint WITHOUT any marker shows on the FIRST read after its write, and that read's cost from
 *   request to decoded frame is this run's capture floor. Where the adapter honours a per-request wait (#39364,
 *   @cto 08997476) the SMALLEST wait at which it shows is chosen and recorded (`controlSettleMs`), because a
 *   read a few ms after a write can show no paint just because the terminal has not drawn yet;
 * - held: DECSET 2026 plus the same paint, read twice; every frame reads the colour ABSENT, differs from the
 *   control baseline and equals the cleared baseline digest;
 * - released: DECRST 2026 shows the paint pixel-identical to the control (pixels changed 0) with the control's
 *   footprint;
 * - restored: DECRPM 2026 reads Ps 2 and the colour is gone.
 *
 * This arm is used when the terminal reports mode 2026 available. Paint seen before release leaves that
 * disagreement open even when the control shows an ordinary paint at the same cadence.
 */
async function syncOutputHeldWindow(ctx: TermProbeSource, flushMs: number): Promise<ProbeCallbackResult> {
  const open = (reason: string, evidence?: object): ProbeCallbackResult => ({
    pass: false,
    ...(evidence === undefined ? {} : { response: JSON.stringify(evidence) }),
    note: reason,
    tests: [{ id: "criterion", status: "probe-todo", reason }],
  })
  const capture = ctx.capture
  const sentinel = ctx.captureGeometry?.sentinel
  const raster = ctx.captureGeometry?.geometry
  const cols =
    raster === undefined ||
    !(Number.isFinite(raster.textWidth) && raster.textWidth > 0) ||
    !(Number.isFinite(raster.cellWidth) && raster.cellWidth > 0)
      ? undefined
      : raster.textWidth / raster.cellWidth
  const missing = !capture
    ? "no capture adapter"
    : ctx.captureKind === "text-cells"
      ? "only a text-cells capture"
      : !sentinel
        ? "no calibration sentinel"
        : cols === undefined || !Number.isSafeInteger(cols) || cols < 1
          ? `no measured width (calibrated text width ${String(raster?.textWidth)} px over cell width ${String(raster?.cellWidth)} px)`
          : undefined
  if (missing !== undefined || !capture || !sentinel || cols === undefined) {
    return open(`synchronized-output held window unmeasured: this run offers ${missing}, so the hold cannot be read`)
  }
  const cell = { row: 1, col: cols }
  const at = `\x1b[${cell.row};${cell.col}H`
  const paint = `\x1b7${at}\x1b[0m${CALIBRATION_SOLID_PAINT[sentinel.form]}\x1b[0m\x1b8`
  const blank = `\x1b7${at}\x1b[0m \x1b8`
  const beginMarker = "\x1b[?2026h"
  const endMarker = "\x1b[?2026l"
  const start = sourceNow(ctx)
  const elapsed = () => sourceNow(ctx) - start
  const frames: ObservationFrame[] = []
  const writes: { phase: string; atMs: number; bytes: string }[] = []
  const markerWrites: { atMs: number; kind: "hold-write" }[] = []
  const reads: {
    phase: string
    ref: string
    requestedMs: number
    returnedMs: number
    located: CaptureLocated | null
    whole: string | undefined
    changedPixels: number | undefined
    /** #39364: this read's own wait before the frame, absent when it took the run's constant. */
    settleMs?: number
  }[] = []
  const evidence = {
    snapshot: 2,
    cell,
    rgb: sentinel.rgb,
    form: sentinel.form,
    declaredFlushMs: flushMs,
    // #33204: which arm produced these frames. `duringSettle` means the run's own capture adapter wrote the
    // held marker and paint inside its settle, so `reads.held.requestedMs` is the closest probe-side fact.
    arm: ctx.captureDuringSettle === true ? ("adapter-during-settle" as const) : ("probe-write" as const),
    captureSettleMs: ctx.captureSettleMs ?? null,
    // #39364 (@cto 08997476): the wait the no-set control's paint actually showed at, reused by both held
    // reads. Null when no such wait was chosen (the arm that writes from the probe, or a terminal too slow
    // to show the paint inside any wait this run can certify).
    controlSettleMs: null as number | null,
    captureFloorMs: null as number | null,
    writes,
    markerWrites,
    reads,
  }
  const write = (phase: string, bytes: string) => {
    const atMs = elapsed()
    writes.push({ phase, atMs, bytes })
    ctx.write(bytes)
    return atMs
  }
  interface Read {
    requestedMs: number
    returnedMs: number
    located: CaptureLocated | null
    whole: string | undefined
    changedPixels: number | undefined
    /** #39364: the per-request wait this read asked for, absent when it took the adapter's constant. */
    settleMs: number | undefined
    frame: ObservationFrame
  }
  const read = async (
    phase: string,
    extra?: { windowComparison?: { against?: string }; duringSettle?: string; settleMs?: number },
  ): Promise<Read | string> => {
    const requestedMs = elapsed()
    const frame = await capture({
      role: phase === "held" ? "target" : "control",
      label: `synchronized-output ${phase}`,
      locate: { rgb: sentinel.rgb },
      ...(extra?.windowComparison === undefined ? {} : { windowComparison: extra.windowComparison }),
      // #33204 (@cto 14ecc7a0 item B): the adapter writes these bytes once, inside its own settle, so
      // the read that follows is at least that settle after them. A probe-side write cannot do this.
      ...(extra?.duringSettle === undefined ? {} : { duringSettle: extra.duringSettle }),
      // #39364 (@cto 08997476): this read's own wait before the frame, legal only on the route that
      // also writes the bytes above (refused by name everywhere else, never ignored).
      ...(extra?.settleMs === undefined ? {} : { settleMs: extra.settleMs }),
    })
    const returnedMs = elapsed()
    if (frame.located === undefined) return `the capture arm returned no located field for the ${phase} frame`
    const whole = frameDigests(frame).whole
    const changedPixels = frame.windowComparison?.changedPixels
    frames.push(frame)
    reads.push({
      phase,
      ref: frame.ref,
      requestedMs,
      returnedMs,
      located: frame.located,
      whole,
      changedPixels,
      settleMs: extra?.settleMs,
    })
    return { requestedMs, returnedMs, located: frame.located, whole, changedPixels, settleMs: extra?.settleMs, frame }
  }
  type Measured = {
    /**
     * #39407: the last held (target) read, which a supported observation cites as its screenshot. The no-set
     * control frame is role "control", and the run-parser refuses a control frame as a screenshot primary.
     */
    heldRef: string
    control: Read
    controlAt: number
    heldMs: number
    floorMs: number
    /** #39364: the wait at which the control's paint showed, reused by both held reads. */
    controlSettleMs: number | undefined
  }
  // #33204 (@cto 14ecc7a0 item B): where the run's adapter writes a request's duringSettle bytes, the
  // marker and the paint travel with the READ, and the adapter writes them at the start of its own
  // settle - so the frame is taken at least the settle after the write, by construction. Where it
  // cannot, the probe writes them itself and this run's capture floor decides what an appearance means.
  const adapterWrites = ctx.captureDuringSettle === true
  const settleMs = ctx.captureSettleMs
  /**
   * #39364 (@cto 08997476): a read taken a few ms after a write can show no paint simply because the terminal
   * has not drawn yet, with or without synchronized output. Absence on a held read is therefore only readable
   * at a cadence where a PLAIN paint is already on screen, so the control's cadence is chosen first and the
   * held reads reuse exactly it. The margin is the adapter's own preflight (assertOwned, focus identity,
   * geometry, focus clear, xwd: 12-16 ms on the AC3 run) with room to spare, so the frame at the chosen wait
   * is provably inside the declared flush window instead of on its boundary.
   */
  const FRAME_BUDGET_MS = 40
  /**
   * The no-set control read, at the cadence the held reads will reuse. Where the adapter honours a
   * per-request wait (#39364), the smallest such wait at which a PLAIN paint is already on screen is chosen
   * and recorded: that is the only cadence at which absence on a held read is about the hold rather than
   * about the terminal not having drawn yet. Where it cannot, this is the run's own constant read, unchanged.
   */
  const readControlAtChosenCadence = async (): Promise<
    { control: Read; controlAt: number; controlSettleMs: number | undefined } | string
  > => {
    if (!adapterWrites) {
      const controlAt = write("control", paint)
      const painted = await read("control")
      if (typeof painted === "string") return painted
      if (painted.located === null) {
        return `the no-set control paint did not show on the first read after its write (${painted.returnedMs - controlAt} ms)`
      }
      return { control: painted, controlAt, controlSettleMs: undefined }
    }
    const candidates =
      settleMs === undefined
        ? []
        : [0, 20, 50, 100].filter((wait) => wait <= settleMs && wait + FRAME_BUDGET_MS <= flushMs)
    if (candidates.length === 0) {
      return (
        `the adapter's own ${String(settleMs)} ms settle leaves no wait at which a frame lands inside the declared ` +
        `${flushMs} ms flush timeout, so a held read this run can place in the window cannot be taken`
      )
    }
    for (const [index, candidate] of candidates.entries()) {
      if (index > 0) {
        // A refused attempt may still be drawing. The clear goes out in write order and is read at the run's
        // own full wait: a clear that has not drawn is named below rather than assumed away.
        write("control clear", blank)
        const clear = await read("control cleared")
        if (typeof clear === "string") return clear
        if (clear.located !== null) {
          return `the cleared baseline before the ${candidate} ms control still shows the sentinel colour`
        }
      }
      const controlAt = write("control", paint)
      const painted = await read("control", { settleMs: candidate })
      if (typeof painted === "string") return painted
      if (painted.located === null) continue
      return { control: painted, controlAt, controlSettleMs: candidate }
    }
    return (
      `the no-set control paint never showed at any wait from ${candidates[0] ?? 0} to ${String(candidates[candidates.length - 1])} ms, so a read ` +
      `this run can place inside the declared ${flushMs} ms flush timeout is too early to judge`
    )
  }
  // A blinking cursor would make two frames of one unchanged screen differ.
  write("hide cursor", "\x1b[?25l")
  const measured = await (async (): Promise<Measured | string> => {
    const baseline = await read("baseline")
    if (typeof baseline === "string") return baseline
    if (baseline.located !== null) return "the sentinel colour was already on screen before any paint"
    const chosen = await readControlAtChosenCadence()
    if (typeof chosen === "string") return chosen
    const { control, controlAt, controlSettleMs } = chosen
    if (controlSettleMs !== undefined) evidence.controlSettleMs = controlSettleMs
    const retained = await read("control retained", { windowComparison: {} })
    if (typeof retained === "string") return retained
    if (retained.located === null) return "the retained control baseline found no sentinel colour"
    if (retained.changedPixels !== undefined) {
      return "the retained control baseline answered a comparison it must only store"
    }
    const controlRef = retained.frame.ref
    write("control clear", blank)
    const cleared = await read("control cleared")
    if (typeof cleared === "string") return cleared
    if (cleared.located !== null) return "the cleared baseline still shows the sentinel colour"
    if (cleared.whole === undefined) return "the cleared baseline frame carries no whole-frame digest"
    // This run's capture floor: one acquisition from request to decoded frame. A paint held for the declared timeout
    // can only be seen by a read that starts inside the window, so the floor decides what an appearance means.
    const floorMs = control.returnedMs - controlAt
    evidence.captureFloorMs = floorMs
    let heldAt = 0
    let heldMs = 0
    let heldRef = ""
    for (let attempt = 1; attempt <= 2; attempt++) {
      let held: Read | string
      if (adapterWrites) {
        held = await read("held", {
          windowComparison: { against: controlRef },
          // #39364: the held read reuses the control's chosen cadence, so its absence is measured against a
          // paint this same run proved the terminal draws at that cadence.
          ...(controlSettleMs === undefined ? {} : { settleMs: controlSettleMs }),
          ...(attempt === 1 ? { duringSettle: `${beginMarker}${paint}` } : {}),
        })
        if (attempt === 1) {
          // The write is the adapter's, inside the settle this read waits out: the request time is the
          // closest fact the probe holds, and the adapter's own trace carries the write's offset.
          heldAt = typeof held === "string" ? 0 : held.requestedMs
          markerWrites.push({ atMs: heldAt, kind: "hold-write" })
        }
      } else {
        if (attempt === 1) {
          heldAt = write("held", `${beginMarker}${paint}`)
          markerWrites.push({ atMs: heldAt, kind: "hold-write" })
        }
        held = await read("held", { windowComparison: { against: controlRef } })
      }
      if (typeof held === "string") return held
      heldRef = held.frame.ref
      heldMs = held.returnedMs - heldAt
      if (held.located !== null) {
        return "the paint appeared before release but the terminal reports mode 2026 available"
      }
      if (held.whole === undefined) return "a held frame carries no whole-frame digest"
      if (held.whole !== cleared.whole) return "a held frame differs from the cleared baseline"
      if (held.changedPixels !== undefined && held.changedPixels <= 0) {
        return "a held frame is pixel-identical to the control baseline, so the paint never reached the screen"
      }
    }
    const releasedAt = write("release", endMarker)
    const released = await read("released")
    if (typeof released === "string") return released
    if (released.located === null) {
      return `the released paint did not show on the first read after DECRST 2026 (${released.returnedMs - releasedAt} ms)`
    }
    const compared = await read("released against control", { windowComparison: { against: controlRef } })
    if (typeof compared === "string") return compared
    if (compared.changedPixels === undefined) return "the released frame answered no whole-window comparison"
    if (compared.changedPixels !== 0) {
      return `the released frame is not pixel-identical to the control (${compared.changedPixels} pixels changed)`
    }
    if (JSON.stringify(released.located) !== JSON.stringify(control.located)) {
      return "the released paint does not have the control's footprint"
    }
    return { heldRef, control, controlAt, heldMs, floorMs, controlSettleMs }
  })().finally(() => write("restore", `${blank}${endMarker}\x1b[?25h`))
  const afterRestore = await queryDecrpm(ctx, 2026)
  const response = { ...evidence, afterRestore }
  const restored = await read("restored")
  if (typeof measured === "string") return open(`synchronized-output held window unresolved: ${measured}`, response)
  if (afterRestore !== 2) {
    return open(
      `synchronized-output restoration unproven: DECRPM 2026 read ${String(afterRestore)} after the reset`,
      response,
    )
  }
  if (typeof restored === "string") return open(`synchronized-output restoration unproven: ${restored}`, response)
  if (restored.located !== null) {
    return open(
      "synchronized-output restoration unproven: the sentinel colour is still on screen after the reset",
      response,
    )
  }
  // #33204 (@cto 14ecc7a0 item B) with #39364 (@cto 08997476): where the adapter writes inside its own
  // settle, the absence of the paint on both held reads is read at a cadence the SAME RUN proved a plain
  // paint already shows at, so the absence is the marker deferring it and not a frame taken too early.
  // A run that could not certify such a cadence keeps its numbers and stays open.
  if (adapterWrites && measured.controlSettleMs === undefined) {
    return open(
      `synchronized-output held window unresolved: the paint stayed off screen across two reads, but this run could ` +
        `not certify a wait at which the no-set control's paint shows, so the hold is not placed inside the declared ` +
        `${flushMs} ms flush timeout`,
      response,
    )
  }
  const { control, controlAt, heldMs, floorMs, controlSettleMs, heldRef } = measured
  const note =
    `synchronized-output held window observed: the no-set control painted ${control.returnedMs - controlAt} ms after its write, ` +
    (adapterWrites
      ? `the adapter wrote the held marker and paint inside its own ${String(controlSettleMs)} ms settle and the paint ` +
        `stayed off screen for ${heldMs} ms across two reads taken at that same cadence, `
      : `the held paint stayed off screen for ${heldMs} ms across two reads (this run's capture floor ${floorMs} ms), `) +
    `and DECRST 2026 showed it pixel-identical to the control; declared flush timeout ${flushMs} ms; ` +
    "tearing and scroll cadence unmeasured"
  const observed = JSON.stringify(response)
  const heldFrames = frames.filter((_frame, index) => reads[index]?.phase === "held")
  return {
    pass: true,
    response: observed,
    note,
    observation: {
      outcome: "supported",
      assertionType: "screenshot",
      note,
      frames: heldFrames.length > 0 ? heldFrames : frames,
      // #39407: the cited screenshot is one of this observation's own target frames. The no-set control is role
      // "control", so citing it made every supported run refuse at parse (`primary screenshotRef ... must be a
      // target frame`) and lose its numbers; the control stays in the note and in the pixel-identity comparison.
      screenshotRef: heldRef,
    },
    assertions: [
      {
        assertionType: "screenshot",
        kind: "positive",
        expected:
          "a no-set paint shows at the chosen cadence, the same paint after DECSET 2026 stays absent from both held reads taken at that cadence inside the declared timeout, and DECRST 2026 restores it pixel-identical to the control",
        observed,
      },
    ],
  }
}

/**
 * Apps and multiplexers that name mode 4 in their status answer, and whose own source was read for it (@cpo/term
 * 086872f5, 7422e370). Only here do equal times make a No; any other version is open until somebody has read it.
 */
const SCROLL_MODE_READ: readonly { app: string; version: string; read: string }[] = [
  {
    app: "ghostty",
    version: "1.4.0",
    read: "v1.4.0 src/terminal/modes.zig:367 stores and reports slow_scroll, and nothing acts on it",
  },
  {
    app: "herdr",
    version: "0.9.5",
    read: "v0.9.5 vendor/libghostty-vt/src/terminal/modes.zig:292 and stream_terminal.zig:1504-1516, 1563-1648 store and report slow_scroll, and nothing acts on it",
  },
  {
    app: "cmux",
    version: "0.65.2",
    read: "v0.65.2 pins ghostty cb1ef7091cde, whose src/terminal/modes.zig:247 stores and reports slow_scroll, and nothing in it or in cmux acts on it",
  },
]

const scrollModeSourceRead = (ctx: TermProbeSource): string | undefined =>
  SCROLL_MODE_READ.find(({ app, version }) => app === ctx.backendName && version === ctx.backendVersion)?.read

/** Lines in one write for the time measurement, and how much longer they must take with the mode on. */
const PACE_LINES = 400
const PACE = { slower: 2, same: 1.5, leastMs: 20 }

/**
 * Smooth scrolling without a pause between the lines (#34529, xterm 414): with mode 4 on it draws every line of a scroll
 * by itself, too fast for a picture in between, and without it many lines in one jump. So the same long scroll takes
 * longer with the mode on. Three pairs, each timed until the cursor question written after the lines is answered.
 */
async function scrollPace(ctx: TermProbeSource, off: string, on: string) {
  const pairs: { off: number; on: number }[] = []
  const time = async (mode: string) => {
    ctx.write(mode)
    if (!(await ctx.queryCursorPosition())) return undefined
    const sent = sourceNow(ctx)
    ctx.write("line\r\n".repeat(PACE_LINES))
    return (await ctx.queryCursorPosition()) ? sourceNow(ctx) - sent : undefined
  }
  for (let pair = 0; pair < 3; pair++) {
    const jump = await time(off)
    const paced = await time(on)
    if (jump === undefined || paced === undefined) return { pairs, verdict: "unclear" as const }
    pairs.push({ off: jump, on: paced })
  }
  const slower = pairs.every((pair) => pair.on >= PACE.slower * pair.off && pair.on - pair.off >= PACE.leastMs)
  const same = pairs.every((pair) => pair.on < PACE.same * pair.off || pair.on - pair.off < PACE.leastMs)
  return { pairs, verdict: slower ? ("slower" as const) : same ? ("same" as const) : ("unclear" as const) }
}

/** Follow the same painted cell through a paced control and three pairs of nine-line scrolls. */
async function scrollCadence(ctx: TermProbeSource, snapshot: DecrpmPs | null): Promise<ProbeCallbackResult> {
  const capture = ctx.capture
  const sentinel = ctx.captureGeometry?.sentinel
  const raster = ctx.captureGeometry?.geometry
  const frames: ObservationFrame[] = []
  const samples: { label: string; ref: string; afterMs: number; y?: number }[] = []
  let afterSet: DecrpmPs | null | undefined
  let sawMotion = false
  let focus: string | undefined
  let pace: Awaited<ReturnType<typeof scrollPace>> | undefined
  const evidence = () => JSON.stringify({ snapshot, afterSet, focus, ...(pace && { pace }), samples })
  // Late or missing pictures cannot invalidate a permanent refusal. Even a single
  // intermediate position during a nine-line scroll, or a changed reply, contradicts it.
  const unresolved = (reason: string): ProbeCallbackResult => {
    if (snapshot === 4 && !sawMotion && (afterSet === undefined || afterSet === snapshot)) {
      return { ...decrpmResult(snapshot, 4), response: evidence() }
    }
    return {
      pass: false,
      note: reason,
      response: evidence(),
      tests: [{ id: "criterion", status: "probe-todo", reason }],
    }
  }
  if (ctx.outerCommandLog === true && (ctx.mux || ctx.insideMultiplexer)) {
    const off = "\x1b[?4l"
    const on = "\x1b[?4h"
    try {
      ctx.write(on)
      afterSet = await queryDecrpm(ctx, 4)
      pace = await scrollPace(ctx, off, on)
      ctx.write(on)
      const fence = await ctx.queryCursorPosition()
      writeMuxOuterControls(ctx)
      const { pairs, verdict } = pace
      const times = pairs.map((pair) => `${pair.on} ms on, ${pair.off} ms off`).join("; ")
      if (verdict === "slower") {
        const note = "With the mode on, the text moves one line at a time."
        const observed = evidence()
        return {
          pass: true,
          note: `${note} ${PACE_LINES} lines took ${times}`,
          response: observed,
          observation: { outcome: "supported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply",
              kind: "positive",
              expected: `${PACE_LINES} lines take at least twice as long with mode 4 on, in all three pairs`,
              observed,
            },
          ],
        }
      }
      const claimed = [snapshot, afterSet].some((ps) => ps === 1 || ps === 2 || ps === 3)
      const documented = claimed ? scrollModeSourceRead(ctx) : undefined
      return waitingForOuterLog(MUX_SMOOTH_SCROLL_ROW, {
        snapshot,
        afterSet,
        claimed,
        ...(documented && { documented }),
        pace,
        fence,
      })
    } finally {
      ctx.write(off)
    }
  }
  if (!capture || ctx.captureKind === "text-cells" || !sentinel || !raster || ctx.mux || ctx.insideMultiplexer) {
    return unresolved("Measuring scroll cadence needs calibrated pictures of the app's own window")
  }
  const rows = raster.textHeight / raster.cellHeight
  if (!Number.isSafeInteger(rows) || rows < 10 || !(raster.cellHeight > 0))
    return unresolved("No room to follow nine lines of scrolling")
  const paint = `\x1b[2J\x1b[${rows};1H${CALIBRATION_SOLID_PAINT[sentinel.form]}\x1b[0m\r`
  let validTimes = true
  const shot = async (label: string, role: "control" | "target", sent?: number) => {
    const requested = sourceNow(ctx)
    const frame = await capture({
      label,
      role,
      locate: { rgb: sentinel.rgb },
      ...(ctx.captureDuringSettle && { settleMs: 60 }),
    })
    const afterMs = frame.capturedAt - (sent ?? requested)
    validTimes &&=
      Number.isFinite(afterMs) &&
      requested >= (sent ?? requested) &&
      frame.capturedAt >= requested &&
      frame.capturedAt <= sourceNow(ctx) &&
      (frames.length === 0 || frame.capturedAt > frames[frames.length - 1]!.capturedAt)
    frames.push(frame)
    samples.push({ label, ref: frame.ref, afterMs, y: frame.located?.box.y })
    return { frame, afterMs }
  }
  const off = "\x1b[?4l"
  const on = "\x1b[?4h"
  try {
    ctx.write(`\x1b[?25l\x1b[0m${off}\x1b[2J`)
    if ((await shot("blank", "control")).frame.located !== null)
      return unresolved("The marker colour was already visible or could not be located")
    ctx.write(paint)
    const first = (await shot("marker at bottom", "control")).frame.located
    if (!first || first.pixels <= 0) return unresolved("The painted marker did not appear")
    const distance = (frame: ObservationFrame) => {
      const mark = frame.located
      if (
        !mark ||
        mark.pixels !== first.pixels ||
        mark.box.x !== first.box.x ||
        mark.box.width !== first.box.width ||
        mark.box.height !== first.box.height
      )
        return NaN
      return (first.box.y - mark.box.y) / raster.cellHeight
    }
    for (const [lines, expected] of [
      [3, 3],
      [6, 9],
    ] as const) {
      ctx.write("\n".repeat(lines))
      if (distance((await shot(`paced control at ${expected} lines`, "control")).frame) !== expected) {
        return unresolved(`The paced control did not show the marker ${expected} lines up`)
      }
    }
    const motion: boolean[] = []
    for (let trial = 1; trial <= 3; trial++) {
      for (const enabled of [false, true]) {
        const label = `trial ${trial}, mode ${enabled ? "on" : "off"}`
        ctx.write(enabled ? on : off)
        if (trial === 1 && enabled) afterSet = await queryDecrpm(ctx, 4)
        ctx.write(paint)
        if (distance((await shot(`${label}: bottom`, "control")).frame) !== 0)
          return unresolved(`${label}: the marker did not return to the bottom`)
        const sent = sourceNow(ctx)
        ctx.write("\n".repeat(9))
        let previous = 0
        let intermediate = false
        for (;;) {
          const { frame, afterMs } = await shot(`${label}: scroll`, enabled ? "target" : "control", sent)
          const moved = distance(frame)
          if (validTimes && moved > 0 && moved < 9) sawMotion = true
          if (!validTimes || !Number.isFinite(moved) || moved < previous || moved > 9 || afterMs > 2000) {
            return unresolved(`${label}: the marker or picture time was inconsistent`)
          }
          if (moved === 9) {
            if (!intermediate && afterMs > 250)
              return unresolved(`${label}: the full jump was visible only after ${afterMs} ms`)
            break
          }
          if (!enabled || moved === 0)
            return unresolved(`${label}: the scroll did not show a clear jump or progression`)
          intermediate = true
          previous = moved
        }
        if (enabled) motion.push(intermediate)
      }
    }
    const smooth = motion.every(Boolean)
    if (snapshot === 4 || afterSet === 4) {
      return unresolved("The pictures or replies disagree with the permanently reset report for mode 4")
    }
    if (!smooth && motion.some(Boolean)) return unresolved("The pictures disagree about smooth scrolling")
    const claimed = !smooth && [snapshot, afterSet].some((ps) => ps === 1 || ps === 2 || ps === 3)
    const unreached = smooth ? undefined : await keyMissesWindow(ctx)
    if (!smooth) focus = unreached ?? "a key reached the window"
    if (claimed && unreached) return unresolved(`The text jumped, but the status answer names mode 4; ${unreached}`)
    if (claimed) {
      pace = await scrollPace(ctx, off, on)
      const { pairs, verdict } = pace
      const times = pairs.map((pair) => `${pair.on} ms on, ${pair.off} ms off`).join("; ")
      // A No against the app's own claim needs someone who has read its documentation (@cpo/term, Dec 30).
      const documented = verdict === "same" && scrollModeSourceRead(ctx)
      if (documented) {
        const note = `The text jumped, and ${PACE_LINES} lines took about as long with the mode on (${times}). The app names mode 4 without acting on it.`
        const observed = JSON.stringify({ ...JSON.parse(evidence()), documented })
        return {
          pass: false,
          note,
          response: observed,
          observation: {
            outcome: "unsupported",
            assertionType: "screenshot",
            frames,
            screenshotRef: frames.find((frame) => frame.role === "target")?.ref,
            note,
          },
          assertions: [
            {
              assertionType: "screenshot",
              kind: "negative",
              expected: "Only mode 4 shows intermediate motion, or takes longer for a long scroll",
              observed,
            },
          ],
        }
      }
      if (verdict !== "slower") {
        const found =
          verdict === "same" ? "took about as long with the mode on" : "didn't settle whether the mode works"
        return unresolved(
          `The text jumped, but the status answer names mode 4, and the time for ${PACE_LINES} lines ${found} (${times})`,
        )
      }
      const note = "With the mode on, the text moves one line at a time."
      const observed = evidence()
      return {
        pass: true,
        note: `${note} ${PACE_LINES} lines took ${times}`,
        response: observed,
        observation: { outcome: "supported", assertionType: "query_reply", note },
        assertions: [
          {
            assertionType: "query_reply",
            kind: "positive",
            expected: `${PACE_LINES} lines take at least twice as long with mode 4 on, in all three pairs`,
            observed,
          },
        ],
      }
    }
    const note = smooth
      ? "Only with mode 4 on did all three scrolls show intermediate positions."
      : "The text jumped, with the mode on just as without it. All nine lines moved within 250 ms in all three pairs."
    const observed = evidence()
    return {
      pass: smooth,
      note,
      response: observed,
      observation: {
        outcome: smooth ? "supported" : "unsupported",
        assertionType: "screenshot",
        frames,
        screenshotRef: frames.find((frame) => frame.role === "target")?.ref,
        note,
      },
      assertions: [
        {
          assertionType: "screenshot",
          kind: smooth ? "positive" : "negative",
          expected: "Only mode 4 shows intermediate motion while scrolling nine lines",
          observed,
        },
      ],
    }
  } finally {
    ctx.write(`${snapshot === 1 || snapshot === 3 ? on : off}\x1b[0m\x1b[2J\x1b[H\x1b[?25h`)
  }
}

const MODE_EFFECT_GAPS: Readonly<Partial<Record<number, string>>> = {
  4: "Timed captures of scroll cadence in smooth and jump modes remain unmeasured.",
  2031: "An unsolicited scheme-change report (CSI ? 997 ; Ps n) after a light or dark theme switch remains unmeasured.",
}

/** The color scheme reporting extension's own scheme question, and its answer (#44175). */
const COLOR_SCHEME_QUERY = "\x1b[?996n"
const COLOR_SCHEME_REPLY = /\x1b\[\?997;[12]n/

/**
 * DECRPM said "mode 2031 not recognized" (Ps 0). That alone is not a negative (#44175, @cto 301a89be): VS Code and
 * Cursor answer 0 for 2031 and do answer the extension's own scheme question, so 0 alone was false for them. Ask
 * `CSI ? 996 n` and let a measured silence decide with the 0 — device attributes answered, nothing else said, is
 * Unsupported; any answer to 996 n (or a silence that was not clean) keeps the row open. The no-answer half of the
 * same rule (Ps null) is not built here.
 */
async function colorSchemeAbsence(ctx: TermProbeSource, ps: 0, state: object): Promise<ProbeCallbackResult> {
  const note = `Doesn't know mode 2031 (Ps ${String(ps)}) and doesn't answer the color scheme question (CSI ? 996 n)`
  const scheme = await ctx.queryWithSentinelOutcome(COLOR_SCHEME_QUERY, COLOR_SCHEME_REPLY)
  const seen = { ...state, scheme: scheme.raw }
  const response = JSON.stringify(seen)
  // #44175 row 3, review (@dev/25, verdict-row3.txt): "sentinel" only says the device attributes answer came, not that
  // nothing else did. Bytes beside it — an unreadable `CSI ? 997 ; 3 n`, a cut-off frame, a late `0 n` after the
  // answer — are the terminal saying something, and the plan keeps such a row open. sentinelNegativeResult answers
  // null for exactly those captures, and for a partial frame, so the mark comes from the capture and not the reason.
  const silent = sentinelNegativeResult(scheme.raw, scheme.sentinel, "mode 2031 known, or an answer to CSI ? 996 n")
  if (silent !== null) {
    // The observation keeps this row's sentence (the card's words) while the assertion keeps the sentinel's own measured
    // text, so a reader can see both what was decided and when the answer came.
    const marked = silent.observation
    // The mode's 0 and this silence decide together, so the check names neither question as the deciding one (#48558).
    return decidedOn(undefined, {
      ...silent,
      response,
      note,
      ...(marked === undefined ? {} : { observation: { ...marked, note } }),
    })
  }
  return notTestedResult(
    scheme.match
      ? "Answers the color scheme question, but says it doesn't know mode 2031; no theme switch was watched"
      : "No usable answer to the color scheme question after mode 2031 came back not recognized",
    seen,
  )
}

/** How long an unsolicited color scheme report may take after the switch (ms). */
const COLOR_SCHEME_REPORT_MS = 2000

/**
 * Mode 2031 on its effect (#34529): the desktop switches between light and dark, twice with the mode on, and once
 * before and once after that with it off. Yes needs both reports with the right value and none while the mode was off.
 * No needs a terminal that saw each switch — either its own answer to `CSI ? 996 n` followed all four switches, or the
 * background of plain cells in the text area alternated cleanly (`dark1 === dark2`, `light1 === light2`,
 * `dark1 !== light1`) — and still reported nothing. Changing only the window frame proves nothing and stays open.
 * A multiplexer is told of the switch by the terminal around it. An answer that came after its own answer to the end
 * marker is that terminal's, so it doesn't show that the multiplexer saw the switch (@cpo/term, Dec 30).
 */
async function colorSchemeSwitch(
  ctx: TermProbeSource,
  state: object,
  switchTo: NonNullable<TermProbeSource["switchColorScheme"]>,
  readInjected: NonNullable<TermProbeSource["readInjected"]>,
): Promise<ProbeCallbackResult> {
  const value = (raw: string) => /\x1b\[\?997;([12])n/.exec(raw)?.[1]
  const pixelGeometry = ctx.captureGeometry?.geometry
  const canCaptureTextArea =
    ctx.capture !== undefined && ctx.captureKind !== "text-cells" && pixelGeometry !== undefined
  const sampleCells = canCaptureTextArea ? { top: 2, left: 2, bottom: 3, right: 5 } : undefined
  if (canCaptureTextArea) {
    ctx.write("\x1b[0m\x1b[?25l\x1b[2J\x1b[H")
  }
  const turn = async (phase: string, scheme: "light" | "dark") => {
    const report = await readInjected(COLOR_SCHEME_REPLY, COLOR_SCHEME_REPORT_MS, () => switchTo(scheme))
    const answer = await ctx.queryWithSentinelOutcome(COLOR_SCHEME_QUERY, COLOR_SCHEME_REPLY)
    const handedOn = ctx.insideMultiplexer && answer.match !== null && answer.sentinel !== undefined
    let textBackground: string | undefined
    let regionDigest: string | undefined
    let wholeDigest: string | undefined
    let frameRef: string | undefined
    if (sampleCells && pixelGeometry && ctx.capture) {
      const frame = await ctx.capture({
        role: "control",
        label: `modes.color-scheme-reporting: ${phase} (${scheme})`,
        cells: sampleCells,
        pixelGeometry,
      })
      if (frame.kind === "pixels") {
        textBackground = frame.rendering?.background
        regionDigest = frame.regionDigest
        wholeDigest = frameDigests(frame).whole
        frameRef = frame.ref
      }
    }
    return {
      scheme,
      expected: scheme === "dark" ? "1" : "2",
      report: report.raw,
      answer: value(answer.raw),
      ...(handedOn && { answeredBy: "the terminal around the multiplexer" }),
      ...(textBackground !== undefined ? { textBackground } : {}),
      ...(regionDigest !== undefined ? { regionDigest } : {}),
      ...(wholeDigest !== undefined ? { wholeDigest } : {}),
      ...(frameRef !== undefined ? { frameRef } : {}),
    }
  }
  let off: Awaited<ReturnType<typeof turn>>
  const on: Awaited<ReturnType<typeof turn>>[] = []
  let offAgain: Awaited<ReturnType<typeof turn>>
  try {
    off = await turn("off-before", "dark")
    try {
      ctx.write("\x1b[?2031h")
      on.push(await turn("on-light", "light"), await turn("on-dark", "dark"))
    } finally {
      ctx.write("\x1b[?2031l")
    }
    offAgain = await turn("off-after", "light")
  } finally {
    if (canCaptureTextArea) ctx.write("\x1b[?25h")
  }
  const outer = ctx.insideMultiplexer ? ctx.outerColorSchemeSetting : undefined
  const seen = { ...state, ...(outer && { outerTerminalSetting: outer }), off, on, offAgain }
  const response = JSON.stringify(seen)
  const quietOff = seen.off.report === "" && seen.offAgain.report === ""
  const reported = seen.on.every((step) => value(step.report) === step.expected)
  const silent = seen.on.every((step) => step.report === "")
  const noticedBy996 = [seen.off, ...seen.on, seen.offAgain].every(
    (step) => step.answer === step.expected && step.answeredBy === undefined,
  )
  const darkBg1 = seen.off.textBackground
  const lightBg1 = seen.on[0]?.textBackground
  const darkBg2 = seen.on[1]?.textBackground
  const lightBg2 = seen.offAgain.textBackground
  const noticedByTextArea =
    darkBg1 !== undefined &&
    lightBg1 !== undefined &&
    darkBg1 === darkBg2 &&
    lightBg1 === lightBg2 &&
    darkBg1 !== lightBg1
  const textAreaFixed = darkBg1 !== undefined && darkBg1 === lightBg1 && darkBg1 === darkBg2 && darkBg1 === lightBg2
  const wholeWindowChanged =
    seen.off.wholeDigest !== undefined &&
    [seen.on[0]?.wholeDigest, seen.on[1]?.wholeDigest, seen.offAgain.wholeDigest].some(
      (digest) => digest !== undefined && digest !== seen.off.wholeDigest,
    )
  const noticed = noticedBy996 || noticedByTextArea
  if (!quietOff || !(reported || (silent && noticed))) {
    return notTestedResult(
      !quietOff
        ? "The terminal sent something at a light or dark switch while mode 2031 was off"
        : silent && textAreaFixed && wholeWindowChanged
          ? "The app keeps its text colors when macOS switches"
          : silent
            ? "No report after a light or dark switch, and neither CSI ? 996 n nor the text-area background showed that the terminal saw the switch"
            : "The reports after a light or dark switch don't match the switches",
      seen,
    )
  }
  const note = reported
    ? ctx.insideMultiplexer
      ? "The multiplexer tells the program when the terminal around it switches between light and dark."
      : "Reports each switch between light and dark while mode 2031 is on, and none while it is off"
    : noticedBy996
      ? "Sees the switch between light and dark, but sends no report while mode 2031 is on"
      : "Changes its text-area background between light and dark, but sends no report while mode 2031 is on"
  return {
    pass: reported,
    response,
    note,
    observation: {
      outcome: reported ? "supported" : "unsupported",
      assertionType: "query_reply",
      note,
      // No frames here: a stored result judged by replies may not carry them, and one refused row costs the whole run
      // (cmux, run 52933218059). Each switch names its picture in the response, and the run keeps every picture.
    },
    assertions: [
      {
        assertionType: "query_reply",
        kind: reported ? "positive" : "negative",
        expected:
          "CSI ? 997 ; 2 n after the switch to light and CSI ? 997 ; 1 n after the switch to dark, only with the mode on",
        observed: response,
      },
    ],
  }
}

/**
 * DECRPM mode probe. Responsiveness after enabling a mode does not prove that mode,
 * and blindly disabling it could change a mode the user already had enabled.
 */
export function decrpmModeProbe(
  id: string,
  modeNum: number,
  termlessFn: ((ctx: LibProbeSource) => ProbeCallbackResult) | null,
  verifySet = false,
): ProbeDefinition {
  return {
    id,
    ...(verifySet ? { termNeedsDisposable: true as const } : { termWrites: "query" as const }),
    termAssertionType: verifySet && (modeNum === 4 || modeNum === 2026) ? "screenshot" : "query_reply",
    lib: termlessFn && zeroReplyUndecided(termlessFn),
    async term(ctx) {
      if (!verifySet) return decrpmResult(await queryDecrpm(ctx, modeNum), modeNum)
      if (modeNum === 4 && ctx.macSmoothScrollStream && !ctx.mux && !ctx.insideMultiplexer) {
        const snapOutcome = await ctx.queryWithSentinelOutcome("\x1b[?4$p", decrpmReplyPattern(4, "private"))
        const snapshot = decrpmPs(snapOutcome.match?.[1])
        const snapshotEndAnswered = snapOutcome.reason === "reply" || snapOutcome.reason === "sentinel"
        return macSmoothScrollStreamResult(ctx, snapshot, snapshotEndAnswered, scrollModeSourceRead(ctx))
      }
      if (modeNum === 2026 && (ctx.macSyncOutputStream || ctx.windowsSyncOutputStream) && !ctx.mux && !ctx.insideMultiplexer) {
        const snapOutcome = await ctx.queryWithSentinelOutcome("\x1b[?2026$p", decrpmReplyPattern(2026, "private"))
        const snapshot = decrpmPs(snapOutcome.match?.[1])
        const snapshotEndAnswered = snapOutcome.reason === "reply" || snapOutcome.reason === "sentinel"
        if (snapshot === 4) {
          return { ...decrpmResult(snapshot, modeNum), response: JSON.stringify({ snapshot, snapshotEndAnswered }) }
        }
        return macSyncOutputStreamResult(ctx, snapshot, snapshotEndAnswered)
      }
      const snapshot = await queryDecrpm(ctx, modeNum)
      if (modeNum === 4) return scrollCadence(ctx, snapshot)
      if (modeNum === 2026) {
        if (snapshot === 4 && (ctx.mux || ctx.insideMultiplexer || !ctx.syncOutputRenderedHold)) {
          return { ...decrpmResult(snapshot, modeNum), response: JSON.stringify({ snapshot }) }
        }
        if (snapshot === 2 && ctx.syncOutputFlushMs !== undefined) {
          return syncOutputHeldWindow(ctx, ctx.syncOutputFlushMs)
        }
        if (snapshot !== 1 && snapshot !== 3 && ctx.syncOutputRenderedHold) {
          return syncOutputRenderedHold(ctx, snapshot)
        }
        return notTestedResult(
          `${decrpmEffectNote(snapshot, modeNum)}. The rendered hold and release remain unmeasured.`,
          {
            snapshot,
          },
        )
      }
      let ps = snapshot
      if (snapshot === 2) {
        try {
          ctx.write(`\x1b[?${modeNum}h`)
          ps = await queryDecrpm(ctx, modeNum)
        } finally {
          ctx.write(`\x1b[?${modeNum}l`)
        }
      }
      const state = {
        snapshot,
        ...(snapshot === 2 ? { afterSet: ps } : {}),
      }
      // On hosted macOS (`switchColorSchemeAlways`), always switch regardless of what the app answered to DECRPM 2031
      // (including Ps 0 + silence on CSI ? 996 n and no DECRPM reply). On Linux (`switchColorSchemeAlways` absent),
      // keep existing DECRPM-gated behavior unchanged (#34529).
      if (
        modeNum === 2031 &&
        ctx.switchColorScheme &&
        ctx.readInjected &&
        (ctx.switchColorSchemeAlways || (snapshot === 2 && ps === 1))
      ) {
        return colorSchemeSwitch(ctx, state, ctx.switchColorScheme, ctx.readInjected)
      }
      // "Mode not recognized" (Ps 0) never decides alone for the color scheme reporting extension: its own second
      // question decides with it (#44175, @cpo/term 895a76bf, @cto 301a89be).
      if (modeNum === 2031 && ps === 0) return colorSchemeAbsence(ctx, ps, state)
      if (ps === null) {
        return {
          pass: false,
          response: JSON.stringify(state),
          note: "no DECRPM reply",
          tests: [{ id: "criterion", status: "probe-todo", reason: "no DECRPM reply" }],
        }
      }
      const effectGap = MODE_EFFECT_GAPS[modeNum]
      if (effectGap) return ps === 4 ? noEffectRoute(ps, modeNum, effectGap) : notTestedResult(effectGap, state)
      const response = JSON.stringify(state)
      const supported = ps === 1 || ps === 3
      const reading = decrpmReading(ps)
      const facet =
        modeUnmeasuredFacet(modeNum) ??
        "presentation (tearing, scroll cadence, inverted frame) unmeasured; protocol measured"
      const note = `${snapshot === 2 && ps === 2 ? "recognized but DECSET refused (mode kept reset)" : `DECRPM mode ${modeNum}: ${reading}`}; ${facet}`
      return {
        pass: supported,
        response,
        note,
        observation: { outcome: supported ? "supported" : "unsupported", assertionType: "query_reply", note },
        assertions: [
          {
            assertionType: "query_reply",
            kind: supported ? "positive" : "negative",
            expected: `DECRPM mode ${modeNum} set or permanently set`,
            observed: response,
          },
        ],
      }
    },
  }
}

/**
 * What a library itself says about a private mode, beside a made-up one in the same run (#48916, @cto 38ce2aac).
 * "keeps": off, on and off again can be read, while the made-up mode stays unknown. "unknown": the library has the same
 * words for this mode as for the made-up one. Neither, or no words at all: undefined, and silence never decides.
 */
export function libraryModeAnswer(
  ctx: LibProbeSource,
  modeNum: number,
):
  | { readonly says: "keeps" | "unknown"; readonly how: "query_reply" | "buffer_state"; readonly observed: object }
  | undefined {
  /** Off, on and off again, one reading each. */
  const turn = <T>(mode: number, read: () => T): readonly [T, T, T] => {
    const set = (to: "h" | "l") => ctx.feed(`\x1b[?${mode}${to}`)
    try {
      set("l")
      const before = read()
      set("h")
      const on = read()
      set("l")
      return [before, on, read()]
    } catch (error) {
      set("l")
      throw error
    }
  }
  // The vt100 crate answers no mode question. It names each command it doesn't handle, and it keeps the mouse mode.
  if (ctx.getUnhandledSequences) {
    const read = ctx.getUnhandledSequences.bind(ctx)
    const named = (mode: number) => {
      const count = read().length
      const state = turn(mode, () => ctx.getMode("mouseTracking"))
      const unhandled = read()
        .slice(count)
        .some(({ kind, code }) => kind === "csi" && code === `?${mode}h`)
      return { state, unhandled }
    }
    const target = named(modeNum)
    // Named as unhandled: the library's own report decides (withUnhandledModeReport).
    if (target.unhandled) return undefined
    if (target.state.join() === "false,true,false") {
      const madeUp = named(9999)
      const [initial, setMode, resetMode] = target.state
      if (madeUp.unhandled)
        return { says: "keeps", how: "buffer_state", observed: { initial, setMode, resetMode, madeUp } }
    }
  }
  const ask = (mode: number) => turn(mode, () => ctx.feedCapture(`\x1b[?${mode}$p`))
  const says = (mode: number, replies: readonly string[]) => {
    const values = replies.map((reply) => decrpmPs(decrpmReplyPattern(mode).exec(reply)?.[1])).join()
    return values === "2,1,2" ? "keeps" : values === "0,0,0" ? "unknown" : undefined
  }
  const known = modeNum === 1006 ? 1000 : 1006
  const target = ask(modeNum)
  const verdict = says(modeNum, target)
  if (!verdict) return undefined
  const control = ask(known)
  const madeUp = ask(9999)
  if (says(known, control) !== "keeps" || says(9999, madeUp) !== "unknown") return undefined
  // The whole answers, under the names a mode card reads them by.
  return {
    says: verdict,
    how: "query_reply",
    observed: { before: target[0], setReply: target[1], resetReply: target[2], control, madeUp },
  }
}

/**
 * A mode whose effect we can't see in a library: red once the library itself calls it unknown and nothing we can read
 * changed (@cto 38ce2aac). An effect beside that answer (WezTerm's reverse video) keeps the row as measured.
 */
function modeUnknownToLibrary(ctx: LibProbeSource, modeNum: number, setMode: unknown): ProbeCallbackResult | undefined {
  if (setMode === true) return undefined
  const answer = libraryModeAnswer(ctx, modeNum)
  if (answer?.says !== "unknown") return undefined
  // VS Code calls mode 2031 unknown and still answers the extension's own question (@cto 301a89be).
  const scheme = modeNum === 2031 ? ctx.feedCapture(COLOR_SCHEME_QUERY) : undefined
  if (scheme) return undefined
  return parserStateResult(
    false,
    `mode ${modeNum} known to the library`,
    { ...answer.observed, ...(scheme !== undefined && { scheme }) },
    `The library calls mode ${modeNum} unknown, as it does the made-up mode 9999; it knows mode 1006`,
    undefined,
    answer.how,
  )
}

/**
 * The headless arm of a DECRQM mode criterion (#30543): the engine's own DECRPM reply, read by the same parser and
 * graded by the same decrpmResult as the app arm, whenever the adapter delivers one.
 * Default callers retain getMode as context only. The six-mode requireReadback opt-in requires the
 * engine's set/reset reply pair and independently agreeing adapter reads; a binding gap stays TODO.
 * Only the eight stateReadback callers may use controlled public state or effect when that reply is absent.
 * The reply stays primary; the synchronized-output effect arm is scoped to Alacritty.
 */
type HeadlessDecrpmOptions =
  | { requireReadback?: true; stateReadback: true; psZeroStateFallback?: true }
  | { requireReadback: true; stateReadback?: true; psZeroStateFallback?: true }

export function headlessDecrpmArm(
  modeNum: number,
  modeName: string,
  options: HeadlessDecrpmOptions,
): (ctx: LibProbeSource) => ProbeCallbackResult
export function headlessDecrpmArm(modeNum: number, modeName?: string): (ctx: LibProbeSource) => ProbeCallbackResult
export function headlessDecrpmArm(
  ...args: [modeNum: number, modeName?: string] | [modeNum: number, modeName: string, options: HeadlessDecrpmOptions]
): (ctx: LibProbeSource) => ProbeCallbackResult {
  const [modeNum, modeName] = args
  return (ctx) => {
    // Retain the existing reader's same-path DA1 control where the collector has proved delivery.
    // Transport responsiveness does not replace this criterion's own DECRPM reply.
    const ask = () =>
      ctx.queryWithSentinelOutcome?.(`\x1b[?${modeNum}$p`, decrpmReplyPattern(modeNum)) ??
      ctx.feedCapture(`\x1b[?${modeNum}$p`)
    const text = (answer: ReturnType<typeof ask>) => (typeof answer === "string" ? answer : answer.raw)
    const capture = () => text(ask())
    if (args[2]?.requireReadback === true && modeName !== undefined) {
      // The strict overload requires a mode key; the name is display-only, never an engine selector.
      const key = modeName
      const insertBefore = modeNum === 4 ? ctx.getMode("insertMode") : undefined
      let resetSent = false
      try {
        ctx.feed(`\x1b[?${modeNum}h`)
        const insertAfter = modeNum === 4 ? ctx.getMode("insertMode") : undefined
        const setMode = ctx.getMode(key)
        const setReply = capture()
        ctx.feed(`\x1b[?${modeNum}l`)
        resetSent = true
        const resetMode = ctx.getMode(key)
        const resetReply = capture()
        const state = { setReply, resetReply, setMode, resetMode, insertBefore, insertAfter }
        const response = JSON.stringify(state)
        const setPs = decrpmPs(decrpmReplyPattern(modeNum).exec(setReply)?.[1])
        const resetPs = decrpmPs(decrpmReplyPattern(modeNum).exec(resetReply)?.[1])
        if (modeNum === 2026) {
          if (
            ctx.backendName === "alacritty" ||
            ((ctx.backendName === "libvterm" || ctx.backendName === "wezterm") && (setPs !== 1 || resetPs !== 2))
          )
            return modeStateReadback(ctx, modeNum, key, state)
          const note = `Mode ${modeNum} returned ${setPs ?? "no reply"} after set and ${resetPs ?? "no reply"} after reset. The buffered output hold and release remains unmeasured.`
          return setPs === 1 && resetPs === 2
            ? parserStateResult(
                true,
                `Mode ${modeNum} reports Ps 1 after set and Ps 2 after reset`,
                state,
                note,
                undefined,
                "query_reply",
              )
            : notTestedResult(note, state)
        }
        if (modeNum === 4 && insertBefore !== null && insertAfter !== null && insertBefore !== insertAfter) {
          const note = "DEC private4 changed ANSI insertMode"
          return {
            pass: false,
            response,
            note,
            observation: { outcome: "unsupported", assertionType: "buffer_state", note },
            assertions: [
              {
                assertionType: "buffer_state",
                kind: "negative",
                expected: "DEC private4 leaves ANSI insertMode unchanged",
                observed: response,
              },
            ],
          }
        }
        const effectGap = MODE_EFFECT_GAPS[modeNum]
        if (effectGap) {
          if (setPs === 4) {
            const note = `DECRPM mode ${modeNum} reported permanently reset after the set attempt: the terminal states this mode cannot be enabled`
            return {
              pass: false,
              response,
              note,
              observation: { outcome: "unsupported", assertionType: "query_reply", note },
              assertions: [
                {
                  assertionType: "query_reply",
                  kind: "negative",
                  expected: `DECRPM mode ${modeNum} not permanently reset after DECSET`,
                  observed: setReply,
                },
              ],
            }
          }
          return setPs === 1 && resetPs === 2
            ? parserStateResult(
                true,
                `Mode ${modeNum} reports Ps 1 after set and Ps 2 after reset`,
                state,
                effectGap,
                undefined,
                "query_reply",
              )
            : (modeUnknownToLibrary(ctx, modeNum, setMode) ?? notTestedResult(effectGap, state))
        }
        const facet = modeUnmeasuredFacet(modeNum)
        const presentation = facet === undefined ? "" : `; ${facet}`
        // A present negative cannot decide engine absence when the same set was observed enabled.
        // Let that disagreement reach the strict report/readback criterion below.
        const psZeroFallback = setPs === 0 && args[2]?.psZeroStateFallback === true
        if ((setPs === 0 || setPs === 2 || setPs === 4) && setMode !== true && !psZeroFallback) {
          const note = `DECRPM mode ${modeNum} after DECSET: ${decrpmReading(setPs)}${presentation}`
          return {
            pass: false,
            response,
            note,
            observation: { outcome: "unsupported", assertionType: "query_reply", note },
            assertions: [
              {
                assertionType: "query_reply",
                kind: "negative",
                expected: `DECRPM mode ${modeNum} set after DECSET`,
                observed: setReply,
              },
            ],
          }
        }
        if (setPs === null) {
          if (args[2]?.stateReadback) {
            return modeStateReadback(ctx, modeNum, key, state)
          }
          return osInputReviewResult(
            `DECRPM reply to CSI ? ${modeNum} $ p`,
            state,
            "Open: our test received no usable reply to the mode query (DECRPM), and this run has no qualified control for that reply, so it cannot tell whether the mode works.",
          )
        }
        const bindingGap = setMode !== true || resetMode !== false
        const psZeroPair = setPs === 0 && resetPs === 0
        if (psZeroPair && args[2]?.psZeroStateFallback === true && !bindingGap) {
          const readback = modeStateReadback(ctx, modeNum, key, state)
          if (readback.pass && readback.note !== undefined) {
            const facet = modeUnmeasuredFacet(modeNum)
            const note = `DECRPM mode ${modeNum}: set Ps 0, reset Ps 0; ${key} state measured; ${
              facet ?? "presentation unmeasured"
            }`
            readback.note = note
            if (readback.observation) readback.observation.note = note
          }
          return readback
        }
        const unknown = psZeroPair ? modeUnknownToLibrary(ctx, modeNum, setMode) : undefined
        if (unknown) return unknown
        if (bindingGap || setPs !== 1 || resetPs !== 2) {
          const reply =
            psZeroPair && args[2]?.psZeroStateFallback === true ? `DECRPM mode ${modeNum}: set Ps 0, reset Ps 0; ` : ""
          const reason = bindingGap
            ? `${reply}adapter binding ${ctx.backendName} ${key}`
            : `DECRPM mode ${modeNum}: set Ps ${setPs}, reset Ps ${resetPs}`
          return {
            pass: false,
            response,
            note: reason + presentation,
            observation: {
              outcome: "inconclusive",
              assertionType: "query_reply",
              reason: "insufficient-evidence",
              note: reason + presentation,
            },
            tests: [{ id: "criterion", status: "probe-todo", reason }],
          }
        }
        const note = `DECRPM mode ${modeNum}: set/reset replies and getMode agree${presentation}`
        return {
          pass: true,
          response,
          note,
          observation: { outcome: "supported", assertionType: "query_reply", note },
          assertions: [
            {
              assertionType: "query_reply",
              kind: "positive",
              expected: `DECRPM mode ${modeNum} Ps1/Ps2 with agreeing getMode`,
              observed: response,
            },
          ],
        }
      } finally {
        if (!resetSent) ctx.feed(`\x1b[?${modeNum}l`)
      }
    }
    ctx.feed(`\x1b[?${modeNum}h`)
    // Read the adapter's mode view before the query. vt100 and vt220 used to run `CSI ? 1 $ p` as a DECCKM
    // reset, so a getMode read after the query reported the mode already reset; since #30558 they ignore a
    // query they do not have, and the order no longer changes the reading. Reading first still keeps the
    // context independent of how any engine treats an unknown query.
    const mode = modeName === undefined ? undefined : ctx.getMode(modeName)
    const answer = ask()
    const reply = text(answer)
    const state = modeName === undefined ? { reply } : { reply, mode }
    ctx.feed(`\x1b[?${modeNum}l`)
    const ps = decrpmPs(decrpmReplyPattern(modeNum).exec(reply)?.[1])
    if (ps === null) {
      if (args[2]?.stateReadback && modeName !== undefined) return modeStateReadback(ctx, modeNum, modeName, state)
      return osInputReviewResult(
        `DECRPM reply to CSI ? ${modeNum} $ p`,
        state,
        "Open: our test received no usable reply to the mode query (DECRPM), and this run has no qualified control for that reply, so it cannot tell whether the mode works.",
      )
    }
    return decidedOn({ read: answer }, { ...decrpmResult(ps, modeNum), response: JSON.stringify(state) })
  }
}

/** The opted-in state criterion applies only after the existing DECRPM reader found no reply. */
function modeStateReadback(ctx: LibProbeSource, number: number, key: string, prior: object): ProbeCallbackResult {
  if (number === 2026) {
    const expected = "synchronized output defers X until reset; ordinary and unknown-mode writes appear immediately"
    try {
      ctx.feed("\x1b[?2026l\x1b[1;1H\x1b[2KA")
      const ordinary = ctx.getCell(0, 0).char
      const initial = ctx.getCell(0, 1).char
      ctx.feed("\x1b[?2026hX")
      const during = ctx.getCell(0, 1).char
      ctx.feed("\x1b[?2026l")
      const after = ctx.getCell(0, 1).char
      ctx.feed("\x1b[?9999hY")
      const unknown = ctx.getCell(0, 2).char
      const qualified =
        ordinary === "A" && isBlank(initial) && after === "X" && unknown === "Y" && (isBlank(during) || during === "X")
      const observed = { prior, ordinary, initial, during, after, unknown }
      if (qualified && during === "X" && ctx.backendName === "wezterm") {
        // tattoy-wezterm-term's terminalstate/mod.rs leaves both commands to the mux.
        if (ctx.runtimeIdentity?.engineVersion !== "0.1.0-fork.5")
          return notTestedResult(
            "X appeared before release. Check which component handles mode 2026 in this version.",
            observed,
          )
        return declaredUntestableResult(
          "X appeared in the grid before release. WezTerm’s multiplexer holds the output before it reaches this library.",
          observed,
        )
      }
      return parserStateResult(
        qualified ? isBlank(during) : null,
        expected,
        observed,
        !qualified
          ? "The ordinary write, release or unknown-mode control failed"
          : isBlank(during)
            ? "The library held X until release. This checks its grid only."
            : "X appeared in the library grid before release. The app may still defer painting.",
      )
    } finally {
      ctx.feed("\x1b[?9999l\x1b[?2026l")
    }
  }
  const otherKey =
    key === "applicationCursor"
      ? ctx.getMode("reverseVideo") === null
        ? "applicationKeypad"
        : "reverseVideo"
      : "applicationCursor"
  const otherBefore = ctx.getMode(otherKey)
  const encoding = number === 1005 || number === 1006
  const mouseBefore = encoding ? ctx.getMode("mouseTracking") : null
  const encoded: (number[] | null)[] = []
  const read = () => {
    // A library as shipped may store the encoding and leave the click to its app (vt100 Rust, #48916).
    if (!encoding || !ctx.encodeMouse) return ctx.getMode(key)
    const bytes = ctx.encodeMouse({ x: number === 1005 ? 95 : 1, y: 1, button: "left", action: "press" })
    encoded.push(bytes ? Array.from(bytes) : null)
    if (!bytes) return null
    const actual = Array.from(bytes).join(",")
    const enabled = number === 1005 ? "27,91,77,32,194,128,34" : "27,91,60,48,59,50,59,50,77"
    const disabled = number === 1005 ? "27,91,77,32,128,34" : "27,91,77,32,34,34"
    return actual === enabled ? true : actual === disabled ? false : null
  }
  try {
    if (encoding) ctx.feed("\x1b[?1000h")
    ctx.feed(`\x1b[?${number}l`)
    const initial = read()
    ctx.feed(`\x1b[?${number}h`)
    const set = read()
    const otherSet = ctx.getMode(otherKey)
    ctx.feed(`\x1b[?${number}l`)
    const reset = read()
    const otherReset = ctx.getMode(otherKey)
    ctx.feed("\x1b[?9999h")
    const unknown = read()
    const otherUnknown = ctx.getMode(otherKey)
    const state = {
      prior,
      initial,
      set,
      reset,
      unknown,
      otherKey,
      otherBefore,
      otherSet,
      otherReset,
      otherUnknown,
      ...(encoding && { encoded }),
    }
    const qualified =
      initial === false &&
      set === true &&
      reset === false &&
      unknown === false &&
      otherBefore !== null &&
      otherSet === otherBefore &&
      otherReset === otherBefore &&
      otherUnknown === otherBefore
    const facet = number === 1 ? "key encoding unmeasured" : "presentation unmeasured"
    const label = key === "applicationCursor" ? "cursor-keys" : key === "reverseVideo" ? "reverse-video" : key
    const note = qualified
      ? `${key} state measured; ${facet}`
      : initial !== false || set !== true || reset !== false || unknown !== false
        ? `Open: setting and resetting ${label} mode did not give the expected readings.`
        : otherBefore === null || otherSet === null || otherReset === null || otherUnknown === null
          ? key === "applicationCursor"
            ? "Open: cursor-keys mode set and reset as expected, but our adapter returns no on/off state for reverse video on this library, and reverse video is the second mode we use to show the two modes are independent."
            : `Open: ${label} mode set and reset as expected, but the second mode we use to show they are independent cannot be read here.`
          : `Open: the second mode changed while we set or reset ${label} mode, so this test cannot show they are independent.`
    return {
      ...parserStateResult(qualified ? true : null, `${key} state measured; ${facet}`, state, note),
      ...(!qualified && { tests: [{ id: "criterion", status: "probe-todo" as const, reason: note }] }),
    }
  } finally {
    ctx.feed(`\x1b[?${number}l`)
    if (encoding && mouseBefore === false) ctx.feed("\x1b[?1000l")
  }
}

function modeUnmeasuredFacet(modeNum: number): string | undefined {
  return modeNum === 5
    ? "presentation (inverted frame) unmeasured; protocol measured"
    : modeNum === 2026
      ? "presentation (tearing, scroll cadence) unmeasured; protocol measured"
      : undefined
}

const DECRPM_WORDS: Record<DecrpmPs, string> = {
  0: "not recognized",
  1: "set",
  2: "reset",
  3: "permanently set",
  4: "permanently reset",
}

/** A DECRPM reading as a cell stores it: the word and the numeric Ps, so a stored "reset" never hides a Ps 4 (#30557). */
export function decrpmReading(ps: DecrpmPs): string {
  return `${DECRPM_WORDS[ps]} (Ps ${ps})`
}

/**
 * The DECRPM reading a mode's effect route names beside its own result (#38772): the answer is context for the
 * effect, never the verdict.
 */
export function decrpmEffectNote(ps: DecrpmPs | null, modeNum: number): string {
  if (ps === null) return `No usable DECRPM reply for mode ${modeNum}`
  return ps === 0 ? `DECRPM mode ${modeNum} returned Ps 0` : `DECRPM mode ${modeNum} returned ${decrpmReading(ps)}`
}

/**
 * The one prefix of a recognized mode whose effect our test has not checked (#44175, @cto 63037797). The probe
 * writes it and the site projection reads stored Untestable rows by it, so both import this constant.
 */
export const RECOGNIZED_NOT_TESTED_PREFIX = "Recognized; effect not tested: "

/**
 * The terminal says it knows the mode, but our test has not checked the effect: our gap, so PROBE TODO with the
 * reading kept in the reason (#44175, @cpo/term 895a76bf, replacing rule A 56269cef, which graded it Untestable).
 * Never Supported: a pass has to mean the effect happened.
 */
export function recognizedNotTestedResult(detail: string, state: object): NotTestedCoverageResult {
  return notTestedResult(`${RECOGNIZED_NOT_TESTED_PREFIX}${detail}`, state)
}

/**
 * A context with no route to a mode's effect (#38772). When the terminal said it knows the mode (Ps 1, 2 or 3),
 * the cell is a recognized PROBE TODO, never Supported; otherwise it stays the open probe it was. "Always off" (Ps 4)
 * decides nothing here either: iTerm2 3.7.10 says it of a mode it can do (#45888, @cto b265a4eb).
 */
export function noEffectRoute(
  ps: DecrpmPs | null,
  modeNum: number,
  missing: string,
  query = "DECRPM",
): ProbeCallbackResult {
  if (ps === 1 || ps === 2 || ps === 3) {
    const reading =
      query === "DECRPM" ? decrpmEffectNote(ps, modeNum) : `${query} mode ${modeNum} returned ${decrpmReading(ps)}`
    return recognizedNotTestedResult(`${reading}, and ${missing}`, { decrpm: decrpmReading(ps) })
  }
  if (ps === 4) {
    return notTestedResult(`The terminal says mode ${modeNum} is always off, and nothing tried it: ${missing}`, {
      decrpm: ps,
    })
  }
  return methodUnavailable(`${decrpmEffectNote(ps, modeNum)}; ${missing}`)
}

/**
 * The one grader of a DECRPM reading, shared by the app arm and the headless arm (#30557, @cto 254dd9cf):
 * Ps 1, 2 and 3 grade supported; Ps 4 grades unsupported, because the terminal says it knows the mode and
 * that the mode cannot be set (xterm.js answers exactly that for 1005). The three
 * protocol-only criteria below also grade an explicit Ps 0 as unsupported;
 * other modes retain their existing inconclusive Ps 0 result.
 */
export function decrpmResult(ps: DecrpmPs | null, modeNum: number): ProbeCallbackResult {
  if (ps === null) {
    return replyFailure("no usable DECRPM reply; the public projection returned null and retained no bytes")
  }
  const reading = decrpmReading(ps)
  // CTO 62ab5adc: modes 5, 2026 and 2031 grade protocol recognition; their named effects remain unmeasured.
  const unmeasuredFacet = modeUnmeasuredFacet(modeNum)
  if (ps === 0) {
    if (unmeasuredFacet) {
      const note = `DECRPM mode ${modeNum}: ${reading}; ${unmeasuredFacet}`
      return {
        pass: false,
        note,
        response: reading,
        observation: { outcome: "unsupported", assertionType: "query_reply", note },
        assertions: [
          {
            assertionType: "query_reply",
            kind: "negative",
            expected: `DECRPM mode ${modeNum} recognized (set or reset)`,
            observed: reading,
          },
        ],
      }
    }
    return {
      pass: false,
      note: `DECRPM mode ${modeNum}: not recognized; mode behavior unmeasured`,
      response: reading,
      observation: {
        outcome: "inconclusive",
        reason: "insufficient-evidence",
        assertionType: "query_reply",
        note: `DECRPM mode ${modeNum}: not recognized; mode behavior unmeasured`,
      },
    }
  }
  if (ps === 4) {
    const note = `DECRPM mode ${modeNum}: ${reading}; the terminal knows the mode and cannot set it${unmeasuredFacet ? `; ${unmeasuredFacet}` : ""}`
    return {
      pass: false,
      note,
      response: reading,
      observation: { outcome: "unsupported", assertionType: "query_reply", note },
      assertions: [
        {
          assertionType: "query_reply" as const,
          kind: "negative",
          expected: `DECRPM mode ${modeNum} can be set`,
          observed: reading,
        },
      ],
    }
  }
  const note = `DECRPM mode ${modeNum}: ${reading}${unmeasuredFacet ? `; ${unmeasuredFacet}` : ""}`
  return {
    pass: true,
    note,
    response: reading,
    observation: { outcome: "supported", assertionType: "query_reply", ...(unmeasuredFacet && { note }) },
    assertions: [
      {
        assertionType: "query_reply" as const,
        kind: "positive",
        expected: `DECRPM mode ${modeNum} recognized (set or reset)`,
        observed: reading,
      },
    ],
  }
}

/**
 * The width a re-seeded `X` sweep proves from the engine's own cursor, or the named reason it proves
 * none (#31381, @cto cee6d003). The deciding observation is buffer state: no reply writer, no CPR.
 */
export type CellWidthSweep =
  | { kind: "width"; width: 80 | 132; cursor: { x: number; y: number } }
  | {
      kind: "unmeasured"
      reason: "autowrap off" | "133rd X did not wrap" | "width outside 80/132"
      cursor: { x: number; y: number }
    }

const CELL_WIDTH_SEED = "\x1b[0m\x1b[2J\x1b[H"

/**
 * Re-seed, then write 133 `X`s. The 133rd `X` is what separates the two admitted widths: at 80 the
 * cursor lands at row 1 col 53, at 132 the 133rd wraps and lands at row 1 col 1 — 132 is proven
 * exactly and never rounded up from `W >= 132`. A terminal that never wrapped reads row 0: col 79 or
 * 131 is the named `autowrap off` control (the cursor parks at the last column), col 132 or more is
 * `133rd X did not wrap` (at least 133 wide); every other reading is `width outside 80/132`. The
 * sweep decides from buffer state alone: no reply writer, no CPR.
 */
export function sweepCellWidth(ctx: Pick<LibProbeSource, "feed" | "getCursor">): CellWidthSweep {
  ctx.feed(CELL_WIDTH_SEED)
  ctx.feed("X".repeat(133))
  const cursor = ctx.getCursor()
  if (cursor.y === 1 && cursor.x === 53) return { kind: "width", width: 80, cursor }
  if (cursor.y === 1 && cursor.x === 1) return { kind: "width", width: 132, cursor }
  if (cursor.y === 0 && (cursor.x === 79 || cursor.x === 131)) {
    return { kind: "unmeasured", reason: "autowrap off", cursor }
  }
  if (cursor.y === 0 && cursor.x >= 132) return { kind: "unmeasured", reason: "133rd X did not wrap", cursor }
  return { kind: "unmeasured", reason: "width outside 80/132", cursor }
}

/** One DECCOLM measurement: both gate controls, the roundtrip, and the reply that only corroborates. */
export interface CellWidthTransitionReads {
  /** `?40` closed, mode 3 untouched: the baseline the transition is measured from. */
  initial: CellWidthSweep
  /** Gate control A: `?40` still closed and the mode set; the gate must hold the `initial` width. */
  gateBefore: CellWidthSweep
  /** `?40` opened, then the mode set in the direction the baseline implies. */
  enabled: CellWidthSweep
  /** After the mode was restored. */
  restored: CellWidthSweep
  /** Gate control B: `?40` closed again and the mode re-set; the gate must hold the `restored` width. */
  gateAfter: CellWidthSweep
  /** DECRPM `Ps` for mode 3; `null` when the engine answered nothing. */
  decrpm: DecrpmPs | null
  /** Columns an answering `18 t` reported for each phase; `null` = silent, which is not a datum. */
  reply18t: { initial: number | null; enabled: number | null; restored: number | null }
}

/** A named inconclusive: its typed test row carries the observed reading that named it. */
function cellWidthNamed(
  response: string,
  name: string,
  observed: object,
  assertions?: Array<Omit<ProbeAssertion, "featureId" | "rawReplyRef">>,
): ProbeCallbackResult {
  return {
    pass: false,
    response,
    observation: {
      outcome: "inconclusive",
      assertionType: "buffer_state",
      reason: "insufficient-evidence",
      note: name,
    },
    ...(assertions && { assertions }),
    tests: [{ id: "criterion", status: "probe-invalid", reason: `${name}: ${JSON.stringify(observed)}` }],
  }
}

/** The gate control's own assertion when ?40 closed did not hold the width (cee6d003). */
function gateNotHonoured(response: string, held: number, phase: string, sweep: { width: number }): ProbeCallbackResult {
  return cellWidthNamed(response, "gate not honoured", { [phase]: sweep }, [
    {
      assertionType: "buffer_state",
      kind: "negative",
      expected: `?40 closed holds the width at ${held} when mode 3 is set`,
      observed: response,
    },
  ])
}

/**
 * The DECCOLM decision (#31381, @cto cee6d003, 9e841266). The measured sweep decides: unchanged width
 * with ?40 held is Unsupported whatever DECRPM reads. Refusing Ps 0/4 readings remain in the note.
 * A silent `18 t` decides by width; an answering `18 t` disagreement is a named FAILURE. `set` is the command that
 * sets the mode: a width that stays after it decides No by itself, while a Yes needs every sweep.
 */
export function cellWidthTransition(reads: CellWidthTransitionReads, set?: string): ProbeCallbackResult {
  const response = JSON.stringify(reads)
  const unmeasured = [reads.initial, reads.gateBefore, reads.enabled, reads.restored, reads.gateAfter].find(
    (sweep) => sweep.kind === "unmeasured",
  )
  if (unmeasured?.kind === "unmeasured") {
    const name =
      unmeasured === reads.initial && unmeasured.reason === "width outside 80/132"
        ? "initial width outside 80/132"
        : unmeasured.reason
    return cellWidthNamed(response, name, unmeasured)
  }
  if (
    reads.initial.kind !== "width" ||
    reads.enabled.kind !== "width" ||
    reads.restored.kind !== "width" ||
    reads.gateBefore.kind !== "width" ||
    reads.gateAfter.kind !== "width"
  ) {
    return cellWidthNamed(response, "width outside 80/132", reads)
  }
  const initial = reads.initial.width
  const target = initial === 80 ? 132 : 80
  if (reads.gateBefore.width !== initial) return gateNotHonoured(response, initial, "gateBefore", reads.gateBefore)
  if (reads.gateAfter.width !== reads.restored.width) {
    return gateNotHonoured(response, reads.restored.width, "gateAfter", reads.gateAfter)
  }
  const corroboration: ReadonlyArray<readonly [string, Extract<CellWidthSweep, { kind: "width" }>, number | null]> = [
    ["initial", reads.initial, reads.reply18t.initial],
    ["enabled", reads.enabled, reads.reply18t.enabled],
    ["restored", reads.restored, reads.reply18t.restored],
  ]
  for (const [phase, sweep, claimed] of corroboration) {
    if (claimed !== null && claimed !== sweep.width) {
      return {
        pass: false,
        response,
        tests: [
          {
            id: "criterion",
            status: "probe-invalid",
            reason: `18t/sweep disagreement W=${sweep.width} vs ${claimed} (${phase})`,
          },
        ],
      }
    }
  }
  const moved = reads.enabled.width === target && reads.restored.width === initial
  // The measured sweep decides support; retain a refusing DECRPM reading as corroboration.
  const decrpmNote =
    reads.decrpm === 0 || reads.decrpm === 4
      ? `DECRPM mode 3 reads ${decrpmReading(reads.decrpm)} while the sweep measured ${initial} -> ${reads.enabled.width} -> ${reads.restored.width}`
      : undefined
  const partialTransition =
    reads.enabled.width === target && reads.restored.width !== initial
      ? `set moved width to ${target}, reset did not restore ${initial}`
      : undefined
  return {
    pass: moved,
    response,
    observation: {
      outcome: moved ? "supported" : "unsupported",
      assertionType: "buffer_state",
      note: [
        `initial=${initial}, enabled=${reads.enabled.width}, restored=${reads.restored.width}`,
        decrpmNote,
        partialTransition,
      ]
        .filter((part) => part !== undefined)
        .join("; "),
    },
    assertions: [
      {
        assertionType: "buffer_state",
        kind: moved ? "positive" : "negative",
        expected: `DECCOLM changes measured columns ${initial} -> ${target} -> ${initial} with ?40 honoured`,
        observed: response,
        ...(set !== undefined &&
          reads.enabled.width === initial && { [DECIDED_ON]: { sent: set, read: reads.enabled.cursor } }),
      },
      ...(moved
        ? [
            {
              assertionType: "buffer_state",
              kind: "positive",
              expected: `?40 closed holds the width at ${initial} when mode 3 is set, before and after the transition`,
              observed: response,
            } as const,
          ]
        : []),
    ],
  }
}

/** Check if a cell character is blank (empty or space). */
export function isBlank(char: string): boolean {
  return char === "" || char === " "
}

export function validSize(value: number, minimum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum
}

export function tooSmall(
  ctx: TermProbeSource,
  rows: number,
  cols: number,
  fixture = "Text fixture",
): ProbeCallbackResult | undefined {
  if (validSize(ctx.rows, rows) && validSize(ctx.cols, cols)) return undefined
  return {
    pass: false,
    tests: [
      {
        id: "criterion",
        status: "probe-todo",
        reason: `${fixture} needs at least ${rows}x${cols}; measured ${ctx.rows}x${ctx.cols}`,
      },
    ],
  }
}

/**
 * Simple probe — for probes that need custom logic on both sides.
 */
export function probe(
  id: string,
  lib: ((ctx: LibProbeSource) => ProbeCallbackResult) | null,
  term: ((ctx: TermProbeSource) => Promise<ProbeCallbackResult>) | null,
  termAssertionType?: AssertionType | null,
): ProbeDefinition {
  return {
    id,
    lib: lib && zeroReplyUndecided(lib),
    term,
    ...(termAssertionType !== undefined ? { termAssertionType } : {}),
  }
}

export const REPLY_PATH_AUDIT_REVIEW = "reply-path-audit-review"
export const HEADLESS_OBSERVABLE_REVIEW = "headless-observable-review"
export const UNTESTABLE_ONLY_REVIEW_BRANCHES: ReadonlySet<string> = new Set([HEADLESS_OBSERVABLE_REVIEW])

/**
 * The one test id the Untestable route admits: the operator's Nov 4 16:55 declaration (@cto ruling 2026-11-04) and D160
 * (operator delegation recorded on #32762, @cto ruling bf695ddc) for multiplexer font ligatures.
 */
export const DECLARED_UNTESTABLE_TEST = "declared-untestable"

/**
 * The named PROBE TODO for a run whose context installed no input route (#30723). A missing route is the
 * harness's gap, not the terminal's, so it never grades Untestable (@cto 1870a1b3, superseding @chief ab9fa8aa
 * now that the SendInput and CGEvent routes exist); a per-app declaration still wins where one exists.
 */
export const NO_INPUT_ROUTE = "no installed input route for this context (#30723)"

/** The phrase every keys-only pointer refusal carries (windows-input.ts builds its message from it). A run whose route
 * is qualified for keys but not yet for the pointer declines pointer posts by design, so the grader reads that refusal
 * as the named PROBE TODO, never a broken reading (@cto 6f02561b, run 46158937517). */
export const POINTER_NOT_QUALIFIED = "pointer posts wait for this context's hosted qualification (#30723)"

/**
 * #44175 A (@cto de6e7fa1): a key or click goes through the window system and can overtake what a test wrote just
 * before it. So the collector asks the cursor position before it presses, and presses only once the terminal has
 * answered, which shows it has read everything written so far. This is the phrase of its refusal when no answer
 * comes: the grader reads it as PROBE TODO with this reason, never a broken reading and never Unsupported.
 */
export const POSITION_UNANSWERED = "The terminal didn't answer the position question, so nothing was pressed"

/** Ends the whole run: something this run switched on may still be on, so no later test could be trusted. */
export function restoreRefused(reason: string, cause?: unknown): Error {
  return Object.assign(new Error(reason, { cause }), { name: "MutationRestoreRefused" })
}

export const isRestoreRefused = (error: unknown): boolean =>
  error instanceof Error && error.name === "MutationRestoreRefused"

/**
 * The exact geometry access guard `createTermProbeSource` runs in live collection (#34529 Piece 98): any callback
 * that reads `ctx.rows` or `ctx.cols` without `termNeedsGeometry: true` (or without measured geometry) throws
 * `UndeclaredTerminalGeometry`. Shared by live collection and test sources so fakes refuse what live runs refuse.
 */
export function withGuardedTerminalGeometry<T extends object>(
  source: T,
  probe: Pick<ProbeDefinition, "id" | "termNeedsGeometry">,
  geometry?: { readonly rows: number; readonly cols: number },
): T & { readonly rows: number; readonly cols: number } {
  const size = () => {
    if (probe.termNeedsGeometry !== true || !geometry) {
      const error = new Error(`App callback ${probe.id} accessed undeclared or unavailable terminal geometry`)
      error.name = "UndeclaredTerminalGeometry"
      throw error
    }
    return geometry
  }
  return Object.defineProperties(source, {
    cols: { configurable: true, enumerable: true, get: () => size().cols },
    rows: { configurable: true, enumerable: true, get: () => size().rows },
  }) as T & { readonly rows: number; readonly cols: number }
}

/**
 * A library or multiplexer result the operator declared Untestable (Nov 4 16:55 PST: no library can show it; D160 on
 * #32762: a multiplexer only emits text cells and shapes no glyphs). The calling probe writes its reason once, in its
 * own definition, and names any exception there; this carries no source reference.
 */
export function declaredUntestableResult(reason: string, state: object): NotTestedCoverageResult {
  if (!reason.trim()) throw new Error("A declared Untestable result needs its reason")
  return {
    ...notTestedResult(reason, state),
    criterionBranch: HEADLESS_OBSERVABLE_REVIEW,
    tests: [{ id: DECLARED_UNTESTABLE_TEST, status: "untestable", reason }],
  }
}

/**
 * The four viewport-history rows on a subject whose viewport route applies (34313, @cto held-reader correction
 * 2026-11-17 10:49): no capture read returns a qualified scrolled-back frame today (the declared-hold reader
 * refuses every hold), so the rows are a named apparatus PROBE TODO, checked BEFORE the app's declared Untestable,
 * and they press no key and write nothing. A held-frame reader replaces this branch with the measurement.
 */
export function heldViewportReadTodo(ctx: TermProbeSource): NotTestedCoverageResult | undefined {
  const route = ctx.viewportScroll
  if (!route) return undefined
  return notTestedResult(
    `held-viewport read not available: viewport route "${route.route}" applies, but no capture read returns a ` +
      "qualified scrolled-back frame (CaptureHoldUnresolved)",
    {
      viewportRoute: route.route,
      readHeldViewport: Boolean(ctx.readHeldViewport),
      readViewportReference: Boolean(ctx.readViewportReference),
    },
  )
}

/** Internal fallback after a caller has qualified its own missing-setup controls. */
export function noSetupResult(result: ProbeCallbackResult, reason: string, state: object): ProbeCallbackResult {
  if (reportsDecidedOutcome(result) || result.tests?.some((test) => test.status === "probe-invalid")) return result
  return declaredUntestableResult(reason, state)
}

/** Shared declared-absent viewport branch; callers retain their actuator contradiction check. */
export function productViewportAbsenceResult(ctx: LibProbeSource, reason: string, state: object): ProbeCallbackResult {
  const version = ctx.runtimeIdentity?.engineVersion
  if (!(
    (ctx.backendName === "libvterm" && version === "0.3.3") ||
    (ctx.backendName === "wezterm" && version === "0.1.0-fork.5")
  )) {
    return reviewResult(HEADLESS_OBSERVABLE_REVIEW, reason, "scrollback viewport scroll control", state)
  }
  return declaredUntestableResult(`${reason} Library version: ${version}.`, state)
}

/** The only admitted route to Untestable, used by finalizeProbeResult and the run reader alike. */
export function isDeclaredUntestable(result: {
  readonly criterionBranch?: string
  readonly reviewRef?: unknown
  readonly tests?: readonly {
    readonly id: string
    readonly status: string
    readonly reason?: string
    readonly reviewRef?: unknown
  }[]
}): boolean {
  const test = result.tests?.length === 1 ? result.tests[0] : undefined
  return (
    result.criterionBranch === HEADLESS_OBSERVABLE_REVIEW &&
    result.reviewRef === undefined &&
    test !== undefined &&
    test.id === DECLARED_UNTESTABLE_TEST &&
    test.status === "untestable" &&
    test.reviewRef === undefined &&
    typeof test.reason === "string" &&
    test.reason.trim().length > 0
  )
}

/**
 * The branches whose review is a source-only negative: there is no event to assert, so a cell on one of these
 * carries neither an assertion type nor assertionRefs. A colour-readback cell is deliberately not in this set —
 * its branch records no observable channel, so the probe chooses a branch that carries an answer rather than
 * the reader admitting one that does not (@cto 32f3d0c1, 93c86660).
 */
export const SOURCE_ONLY_NEGATIVE_REVIEW_BRANCHES: ReadonlySet<string> = new Set([
  SOURCE_NEGATIVE_REVIEW,
  REPLY_PATH_AUDIT_REVIEW,
])

/** The collector's test row for a capture that reached an engine callback its adapter does not reproduce. */
export const HARNESS_INCOMPLETE_TEST = "harness"

/**
 * A library probe on any engine (native, wasm or pure JS) whose every reply capture returned zero bytes has no same-path control in
 * this run, so silence alone never grades it (@cto 9fad23d7, #32246): the cell is PROBE TODO. Observed buffers,
 * replies and callbacks that already carry a pass, a not-tested record or a PROBE TODO keep their measured result.
 */
function zeroReplyUndecided(
  lib: (ctx: LibProbeSource) => ProbeCallbackResult,
): (ctx: LibProbeSource) => ProbeCallbackResult {
  return (ctx) => {
    const identity = ctx.runtimeIdentity
    if (identity === undefined) return lib(ctx)
    const captures: { text: string; reply: string }[] = []
    const recorded = new Proxy(ctx, {
      get(target, key): unknown {
        if (key === "queryWithSentinelOutcome") {
          const query = target.queryWithSentinelOutcome
          if (query === undefined) return undefined
          return (text: string, pattern: RegExp) => {
            const outcome = query.call(target, text, pattern)
            captures.push({ text, reply: outcome.raw })
            return outcome
          }
        }
        if (key !== "feedCapture") {
          const value: unknown = Reflect.get(target, key, target)
          return value
        }
        return (text: string) => {
          const reply = target.feedCapture(text)
          captures.push({ text, reply })
          return reply
        }
      },
    })
    const measured = lib(recorded)
    if (
      captures.length === 0 ||
      captures.some(({ reply }) => reply.length > 0) ||
      measured.pass ||
      measured.observation?.assertionType === "buffer_state" ||
      measured.notTested ||
      measured.tests?.some((test) => test.status === "probe-todo")
    ) {
      return measured
    }
    const undecided = notTestedResult(NO_SAME_PATH_CONTROL, {
      queries: captures.map(({ text }) => text),
      replyBytes: 0,
      measuredResponse: measured.response ?? null,
    })
    // The observed host-recipe causes are measurements of this run; they stay with the undecided cell.
    return measured.hostRecipeCauses ? { ...undecided, hostRecipeCauses: measured.hostRecipeCauses } : undecided
  }
}

/** Feature support is independent of whether an observer can inspect link metadata. */
export function readHyperlinkMetadata(
  available: boolean,
  readLink: LibProbeSource["getHyperlinkAt"],
  row: number,
  col: number,
  backendName: string,
): string | null | undefined {
  if (!available) return undefined
  if (typeof readLink !== "function") {
    throw new Error(`${backendName} declares OSC 8 metadata but has no getHyperlinkAt method at ${row},${col}`)
  }
  const hyperlink = readLink(row, col)
  if (hyperlink !== null && typeof hyperlink !== "string") {
    throw new Error(`${backendName} declares OSC 8 metadata but returned an invalid value at ${row},${col}`)
  }
  return hyperlink
}

/** A complete DA1 answer, as the live collector has always matched it. */
const DA1_ANSWER = /\x1b\[\?[0-9;]+c/gu

/**
 * F1 (27832): which DA1 answer in a read is the sentinel's (#30559, @cto 86260f80 rule 1). The sentinel
 * is written after the query, so its answer is the LAST DA1-shaped answer in the read, and every byte
 * before it is the query's reply, even a reply shaped like a DA1 answer (Terminal.app answers DA3 that
 * way). Null until a DA1 answer has arrived. Every reader that asks which DA1 answer ends the query
 * asks here.
 */
export function sentinelAnswer(raw: string): { start: number; end: number } | null {
  let last: { start: number; end: number } | null = null
  for (const found of raw.matchAll(DA1_ANSWER)) last = { start: found.index, end: found.index + found[0].length }
  return last
}

/**
 * True when a read holds the sentinel's DA1 answer and nothing else: no byte before it and only whitespace after
 * it. Only then did the terminal say nothing to the query. Anything more is an answer, readable or not, so no
 * reader may call it "no reply" (#30559; #44175 row 14 for the OSC 52 read, which had its own looser check).
 */
export function onlySentinelAnswered(raw: string): boolean {
  const answer = sentinelAnswer(raw)
  return answer !== null && answer.start === 0 && raw.slice(answer.end).trim() === ""
}

/**
 * F1 (27832): a DA1 sentinel answered on time with nothing else said through the grace window is a
 * measured fact, not an unknown — the terminal was alive and did not answer the query. `sentinel`
 * carries the measured ordering (its arrival and the window that followed), which the negative cites
 * so a reader can tell it from an explicit negative reply without a new evidence member.
 *
 * #33165 (@cto be3fb080): this marks the fenced silence and decides nothing. The observation is
 * `inconclusive` with reason `fenced-silence`; `recordExecutedProbe` maps it once, through the feature
 * row's declared silence rule (absent: Unsupported, with this negative assertion).
 *
 * Returns null when the collector measured no sentinel, when any byte precedes the sentinel's own
 * answer (a DA1-shaped reply included: the terminal said something, #30559), or when anything but
 * whitespace follows it (a partial frame is the site's own `invalid-reply`, not a silent terminal),
 * so the caller keeps its existing inconclusive grade.
 */
export function sentinelNegativeResult(
  raw: string,
  sentinel: { atMs: number; graceMs: number } | undefined,
  expected: string,
): ProbeCallbackResult | null {
  const cpr = /^(?:\x1b\[[0-9]+;[0-9]+R){2}$/.test(raw)
  if (!sentinel || (!cpr && !onlySentinelAnswered(raw))) return null
  const silence =
    sentinel.graceMs === 0
      ? "no reply at control; no grace wait"
      : `no reply through the ${String(sentinel.graceMs)} ms window`
  const observed = `${cpr ? "CPR brackets" : "DA1"} answered at +${String(sentinel.atMs)}ms; ${silence}`
  // The query that got no answer sent itself: the sentinel's own reading is its one call.
  return decidedOn({ read: sentinel }, fencedSilenceResult(raw, observed, expected, observed))
}

/**
 * The one shape of a marked fenced silence (#33165, @cto be3fb080 and 767c9bcd): a DA1 answer with no feature reply
 * before it. It decides nothing; `recordExecutedProbe` grades it through the row's rule. `sentinelNegativeResult`
 * builds it from a measured sentinel window; a probe that reads the same DA1-only capture by its own parser (Kitty
 * keyboard detection) builds it here, with its own note, so both reach the recorder by one path.
 */
export function fencedSilenceResult(
  response: string,
  note: string,
  expected: string,
  observed: string,
): ProbeCallbackResult & { pass: false } {
  return {
    pass: false,
    response,
    observation: { outcome: "inconclusive", reason: FENCED_SILENCE, assertionType: "query_reply", note },
    assertions: [{ assertionType: "query_reply" as const, kind: "negative", expected, observed }],
  }
}

/** The observation reason a fenced silence carries until the recorder applies the row's rule (#33165). */
export const FENCED_SILENCE = "fenced-silence" as const

/** True for an observation that is a marked fenced silence (`sentinelNegativeResult`). */
export function isFencedSilence(observation: Pick<Observation, "outcome" | "reason"> | undefined): boolean {
  return observation?.outcome === "inconclusive" && observation.reason === FENCED_SILENCE
}

/**
 * The one mapping from a marked fenced silence to a status, by the row's declared rule (#33165, @cto be3fb080):
 * no rule is the default, Unsupported; `switchable` is PROBE INVALID.
 */
export function fencedSilenceStatus(): "unsupported"
export function fencedSilenceStatus(silence?: SilenceDeclaration): "unsupported" | "probe-invalid"
export function fencedSilenceStatus(silence?: SilenceDeclaration): "unsupported" | "probe-invalid" {
  if (silence === undefined) return "unsupported"
  return "probe-invalid"
}

/**
 * F4 (#30699): a hand-written probe's headless arm reads a bare capture, so on a proven engine a query
 * the terminal ignores looks the same as one the collector never delivered. Ask the sentinel member
 * first: an answered DA1 with no matching frame is the marked fenced silence, graded exactly as live
 * grades it, through the row's rule in `recordExecutedProbe` (#33165). Every other outcome returns null and the probe keeps its own capture
 * reading, so an engine off the proven list is unchanged.
 */
export function sentinelSilenceResult(outcome: TerminalQueryOutcome, expected: string): ProbeCallbackResult | null {
  if (outcome.reason !== "sentinel") return null
  return sentinelNegativeResult(outcome.raw, outcome.sentinel, expected)
}

/**
 * Whether a query's silence was measured: a wait that ran out with nothing on the wire, or the DA1 fence
 * came back with nothing that matched it. A timeout that still carried bytes is not silence, and neither
 * are bytes the pattern could not read — both are an answer we failed to read, and the caller keeps
 * treating those as its own defect (#30559).
 */
export function measuredSilence(outcome: TerminalQueryOutcome, expected: string): boolean {
  const timedOutEmpty = outcome.reason === "timeout" && outcome.raw === ""
  return timedOutEmpty || sentinelSilenceResult(outcome, expected) !== null
}

/** The ordering note a reply carries when it arrived after the DA1 sentinel rather than before it. */
export const REPLY_AFTER_SENTINEL_NOTE = "reply after sentinel"

/** The frame a query grader reads from an outcome: a reply's match, never bytes that arrived without one. */
export function replyFrame(outcome: TerminalQueryOutcome): string | null {
  return outcome.reason === "reply" ? (outcome.match?.[0] ?? null) : null
}

/** What the bytes read so far say about a query that carried a DA1 sentinel. */
export type SentinelRead =
  | { kind: "pending"; match: string[] | null }
  | { kind: "reply"; match: string[] }
  | { kind: "unmatched"; match: string[] | null }
  | { kind: "answered"; match: string[] | null }

/**
 * F1 (27832) has one reading rule for both collectors (#30554, @cto 452bc032 condition 3). Until a DA1
 * answer arrives the read is `pending`. The sentinel's answer is the last DA1-shaped one
 * (`sentinelAnswer`, #30559), and a frame ahead of it is a plain `reply` with no sentinel facts.
 * Bytes ahead of it that match nothing are `unmatched`: the terminal said something, so it was not
 * silent (@cto 67840412 R1). Only a DA1 answer with nothing before it is `answered`. Both of those
 * carry any frame that followed the answer. The live collector reads every chunk this way and decides
 * at the end of the grace window, on the whole read; the headless member reads its two captures once.
 */
export function readSentinelReply(buffer: string, pattern: RegExp): SentinelRead {
  const found = buffer.match(pattern)
  const match = found ? [...found] : null
  const answer = sentinelAnswer(buffer)
  if (!answer) return { kind: "pending", match }
  if (match && (found?.index ?? 0) < answer.start) return { kind: "reply", match }
  if (answer.start > 0) return { kind: "unmatched", match }
  return { kind: "answered", match }
}

/**
 * F1 (27832): how long the collector keeps reading after a DA1 sentinel before it calls a missing
 * reply a measured negative. Sized by measurement, once: re-run the sentinel-fired features on every
 * Release 1 terminal with a 1 s post-DA1 read and record any late reply and its delay, then
 * grace = max(250 ms, 2 x the largest observed delay). 250 ms is the floor until that measurement
 * lands; the issue names any terminal that answers late and the features it answers late for.
 */
const SENTINEL_GRACE_MS = 250

/**
 * The window is a measured value, so the one-time sizing pass may widen it without a code change:
 * TERMINFO_SENTINEL_GRACE_MS sets the post-DA1 read for that pass only. An unset or empty value is
 * the floor. Anything that is not a positive whole number of milliseconds falls back to the same
 * floor and says so on stderr: a typo here must never be silent, and a mistyped sizing value does
 * not justify refusing the pass (28385, 30255). The live and headless collectors read this one value
 * (#30554).
 */
export function sentinelGraceMs(
  raw: string | undefined = typeof process !== "undefined" ? process.env.TERMINFO_SENTINEL_GRACE_MS : undefined,
  warn: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
): number {
  if (raw === undefined || raw === "") return SENTINEL_GRACE_MS
  const value = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN
  if (!Number.isSafeInteger(value) || value < 1) {
    warn(
      `TERMINFO_SENTINEL_GRACE_MS ${JSON.stringify(raw)} is not a positive whole number of milliseconds; ` +
        `using the ${SENTINEL_GRACE_MS} ms floor for this run`,
    )
    return SENTINEL_GRACE_MS
  }
  return value
}

/** Initialize actual work before preflight; a callback-only schedule cannot stand in for the catalogue. */
export function initializeRunDraft(input: {
  runId: string
  sourceRevision: string
  manifest: ProbeSuiteManifest & { schemaVersion: 4 }
  source: RunDraft["source"]
  intendedSubject: RunDraft["intendedSubject"]
}): RunDraft {
  if (input.manifest.schemaVersion !== 4) {
    throw new Error("Current run writer requires a schemaVersion 4 suite manifest")
  }
  assertCurrentSource(input.source)
  if (input.source.kind === "trace" && input.source.captureRunId === input.runId) {
    throw new Error("Trace source capture runId must differ from the assertion runId")
  }
  const ids = input.manifest.catalogIds
  if (!ids || ids.length === 0 || new Set(ids).size !== ids.length) {
    throw new Error(`Suite ${input.manifest.probeHash} requires a nonempty unique frozen catalogIds set`)
  }
  return {
    schemaVersion: 4,
    source: input.source.kind === "live" ? { kind: "live" } : { ...input.source, trace: { ...input.source.trace } },
    runId: input.runId,
    suiteId: input.manifest.probeHash,
    probeHash: input.manifest.probeHash,
    sourceRevision: input.sourceRevision,
    intendedSubject: { ...input.intendedSubject },
    results: ids.map((featureId) => ({
      featureId,
      status: "probe-todo",
      attempt: { scope: "none" },
      tests: [],
      reason: UNSTARTED_PROBE_REASON,
    })),
    rawReplies: {},
    assertions: [],
    screenshotRefs: [],
  }
}

/** Fold only the tests still required by the frozen probe's explicitly selected criterion branch. */
export function finalizeProbeResult(input: Omit<ProbeResult, "status">): ProbeResult {
  // A probe result is graded from this run's observation alone; a stored source answer never decides it (#32246).
  if (input.reviewRef !== undefined || input.tests.some((test) => test.reviewRef !== undefined)) {
    throw new Error(`${input.featureId} carries a source-answer reference; source answers no longer grade (#32246)`)
  }
  const tests = input.tests
  const failed = tests.find((test) => test.status === "probe-invalid")
  const conflicted = tests.find((test) => test.status === "probe-conflict")
  const pending = tests.find((test) => test.status === "probe-todo")
  const impossible = tests.find((test) => test.status === "untestable")
  let status: ProbeResult["status"]
  let reason = input.reason
  if (failed) {
    status = "probe-invalid"
    reason ??= failed.reason ?? "Required test failed after its attempt"
  } else if (conflicted) {
    // #39295 (@cto 151d2fce c): this run's own evidence contradicts itself, so the probe has no
    // decidable result. A conflict outranks a pending sibling: the contradiction was observed.
    status = "probe-conflict"
    reason = conflicted.reason ?? reason ?? "This run's evidence contradicts itself"
  } else if (pending || tests.length === 0) {
    status = "probe-todo"
    reason ??= pending?.reason ?? "Required feature implementation has not run"
  } else if (impossible && isDeclaredUntestable(input)) {
    // The one route to Untestable: the operator's Nov 4 16:55 declaration, written in the probe (@cto ruling 2026-11-04).
    status = "untestable"
    reason ??= impossible.reason
  } else if (impossible) {
    // Any other untestable test folds to PROBE TODO: source answers no longer grade (#32246).
    status = "probe-todo"
    reason ??= impossible.reason ?? "untestable without the operator's declaration"
  } else {
    status = tests.some((test) => test.status === "unsupported") ? "unsupported" : "supported"
  }
  const stored = { ...input } as typeof input & { replyFailureTestIds?: unknown }
  delete stored.replyFailureTestIds
  return { ...stored, status, ...(reason === undefined ? {} : { reason }) }
}

function assertCurrentSource(source: unknown): asserts source is RunDraft["source"] {
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value)
  const keys = (value: Record<string, unknown>, expected: string[]) =>
    Object.keys(value).length === expected.length && expected.every((key) => Object.hasOwn(value, key))
  const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0
  if (!object(source)) throw new Error("Current run writer requires an explicit probe source")
  if (source.kind === "live" && keys(source, ["kind"])) return
  if (source.kind !== "trace") throw new Error("Current run writer requires exactly { kind: live } or a trace source")
  if (
    !keys(source, ["kind", "trace", "captureRunId", "captureSuiteId", "captureSourceRevision"]) ||
    !object(source.trace) ||
    !keys(source.trace, ["path", "sha256"]) ||
    !nonempty(source.trace.path) ||
    /^(?:[\\/]|[a-z]:)/i.test(source.trace.path) ||
    source.trace.path.split(/[\\/]/).includes("..") ||
    typeof source.trace.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(source.trace.sha256) ||
    !nonempty(source.captureRunId) ||
    !nonempty(source.captureSuiteId) ||
    typeof source.captureSourceRevision !== "string" ||
    !/^[0-9a-f]{40}$/.test(source.captureSourceRevision)
  ) {
    throw new Error(
      "Invalid trace probe source: require relative artifact path/SHA256 and capture run, suite and source revision",
    )
  }
}

/**
 * Execute the declared callback's proposition once; readers consume this recorded result.
 *
 * #33165 (@cto be3fb080): a marked fenced silence (`isFencedSilence`) is mapped here and nowhere else, through
 * `silence`, the feature row's declared rule from content/features.json. Absent is the default: Unsupported, with
 * the callback's negative assertion, exactly as the helpers graded it before. `switchable` is PROBE INVALID with
 * the row's reason.
 */
/** Observed text longer than this is cut, and the cut says how many bytes it dropped (@cto d03af07e). */
const OBSERVED_REASON_LIMIT = 160
const UNSUPPORTED_WITHOUT_EVIDENCE =
  "writer default: unsupported without a reason or negative assertion; callback defect"
const warnedUnsupportedDefaults = new Set<string>()

/** Shows control bytes escaped, never raw: ESC as \e, other C0 as ^X, DEL and C1 as \xNN. */
export function escapeControlBytes(text: string): string {
  const escaped = text.replace(/\\u00([0-1][0-9a-fA-F]|7[fF])/g, (_match, hex: string) =>
    controlForm(Number.parseInt(hex, 16)),
  )
  let out = ""
  for (const ch of escaped) {
    const code = ch.codePointAt(0) ?? 0
    out += code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f) ? controlForm(code) : ch
  }
  return out
}

function controlForm(code: number): string {
  if (code === 0x1b) return "\\e"
  if (code < 0x20) return `^${String.fromCharCode(code + 64)}`
  return `\\x${code.toString(16).padStart(2, "0")}`
}

/** The observed half of a derived reason: escaped, "no reply" when empty, and cut with the dropped byte count. */
export function observedSummary(observed: string): string {
  if (observed === "") return "no reply"
  const points = Array.from(escapeControlBytes(observed))
  if (points.length <= OBSERVED_REASON_LIMIT) return points.join("")
  const dropped = new TextEncoder().encode(points.slice(OBSERVED_REASON_LIMIT).join("")).length
  return `${points.slice(0, OBSERVED_REASON_LIMIT).join("")}… (${dropped} more bytes)`
}

/**
 * An unsupported result that names no other reason states what it expected and what it observed, from
 * its first negative assertion, so a reader can check the grade (#33594; @cto 62894cc9, d03af07e).
 * With no such assertion the writer default names the defect, and stderr names the probe once per run.
 */
export function unsupportedReason(featureId: string, assertions: readonly ProbeAssertion[]): string {
  const deciding = assertions.find((entry) => entry.featureId === featureId && entry.kind === "negative")
  if (deciding !== undefined) {
    return `Expected: ${escapeControlBytes(deciding.expected)}. Observed: ${observedSummary(deciding.observed)}`
  }
  if (!warnedUnsupportedDefaults.has(featureId) && typeof process !== "undefined") {
    warnedUnsupportedDefaults.add(featureId)
    process.stderr.write(`${featureId}: ${UNSUPPORTED_WITHOUT_EVIDENCE}\n`)
  }
  return UNSUPPORTED_WITHOUT_EVIDENCE
}

export function recordExecutedProbe(input: {
  featureId: string
  attempt: Exclude<ProbeAttempt, { scope: "none" }>
  observation?: Observation
  diagnostic?: UngradedDiagnostic
  coverage?: NotTestedCoverage
  rawReplyRef?: string
  assertions: readonly ProbeAssertion[]
  tests?: ProbeTestInput[]
  criterionBranch?: string
  harnessOutcome?: ProbeResult["harnessOutcome"]
  /** #45070: the host refusal this probe recorded, when one caused it. */
  hostGap?: ProbeResult["hostGap"]
  /** The row's declared silence rule; absent is the default rule. */
  silence?: SilenceDeclaration
}): ProbeResult {
  const { featureId, attempt, observation, diagnostic, coverage, silence } = input
  if (silence !== undefined && (!SILENCE_RULES.includes(silence.rule) || !silence.reason.trim())) {
    throw new Error(`${featureId} declares an invalid silence rule ${JSON.stringify(silence)}`)
  }
  const fenced = !diagnostic && isFencedSilence(observation)
  if (fenced && silence !== undefined && input.tests) {
    throw new Error(
      `${featureId}: a fenced silence arrived with callback tests, so the row's ${silence.rule} rule cannot be applied`,
    )
  }
  const fencedStatus = fenced ? fencedSilenceStatus(silence) : undefined
  if (!observation && !coverage && input.tests && !diagnostic) {
    if (
      input.tests.length === 0 ||
      input.tests.some((test) => !["probe-todo", "probe-invalid"].includes(test.status) || !test.reason?.trim())
    ) {
      throw new Error(`Execution-only callback ${featureId} requires nonempty TODO/FAILURE tests with reasons`)
    }
  }
  const assertionRefs = input.assertions.flatMap((entry, index) => (entry.featureId === featureId ? [index] : []))
  // FrameUnavailable is this run's capture failing, not a terminal that has no capture route.
  const missingCapture = diagnostic?.kind === "collector-error" && diagnostic.name === "FrameUnavailable"
  // Matched by the shared phrase, because the refusal reaches here bare or wrapped by the TTY trace (IncompleteReplay).
  const unqualifiedPointer =
    diagnostic?.kind === "collector-error" && (diagnostic.message ?? "").includes(POINTER_NOT_QUALIFIED)
  // Matched by its phrase for the same reason: nothing was pressed, so there is nothing to grade.
  const nothingPressed =
    diagnostic?.kind === "collector-error" && (diagnostic.message ?? "").includes(POSITION_UNANSWERED)
  const unfinishedCalls =
    !unqualifiedPointer &&
    !nothingPressed &&
    diagnostic?.kind === "collector-error" &&
    diagnostic.name === "IncompleteReplay"
  // A harness outcome says the reading is unfinished, never that the terminal failed the feature
  // (`ProbeResult.harnessOutcome`). A callback cut off at its wall has no observation to grade.
  const harnessStopped = !diagnostic && input.harnessOutcome !== undefined
  const status =
    missingCapture || unqualifiedPointer || nothingPressed
      ? "probe-todo"
      : diagnostic || observation?.outcome === "error"
        ? "probe-invalid"
        : harnessStopped
          ? "probe-todo"
          : (fencedStatus ??
            (observation?.outcome === "supported" || observation?.outcome === "unsupported"
              ? observation.outcome
              : coverage
                ? "probe-todo"
                : "probe-invalid"))
  const diagnosticReason =
    diagnostic?.kind === "collector-error"
      ? unqualifiedPointer
        ? `pointer route not yet qualified for this context (#30723): ${diagnostic.message}`
        : nothingPressed
          ? POSITION_UNANSWERED
          : diagnostic.message
      : diagnostic?.note
  // A reason the writer supplied outranks the writer default, which fires only when nothing else names the cause.
  // The generic observation word names nothing: a recorded test's own sentence reaches the row through
  // finalizeProbeResult instead (@cto 32ad122f; #32058, #32060).
  const writerDefault = !input.tests && !diagnostic && !coverage && !fenced && observation?.outcome === "inconclusive"
  // A probe cut off at its wall still needs a reason of its own when nothing else names one.
  const harnessStoppedReason =
    harnessStopped && input.tests === undefined && coverage === undefined && !observation?.note && !observation?.reason
      ? input.harnessOutcome === "probe-exceeded"
        ? "The callback exceeded its wall; the harness abandoned it before it recorded a result"
        : "The harness did not finish this probe; no result was recorded"
      : undefined
  const genericYieldsToTests =
    input.tests !== undefined &&
    !diagnostic &&
    observation?.outcome === "inconclusive" &&
    observation.reason === "insufficient-evidence"
  const silenceReason =
    fenced && silence !== undefined ? `${silence.reason}; ${observation?.note ?? "fenced silence"}` : undefined
  const namedReason =
    diagnosticReason ??
    silenceReason ??
    observation?.note ??
    coverage?.noObservable ??
    (writerDefault
      ? "writer default: inconclusive observation without test rows; callback defect"
      : genericYieldsToTests
        ? undefined
        : observation?.reason) ??
    harnessStoppedReason
  const reason = namedReason ?? (status === "unsupported" ? unsupportedReason(featureId, input.assertions) : undefined)
  const rawReplyRef = observation?.rawReplyRef ?? coverage?.rawReplyRef ?? input.rawReplyRef
  return finalizeProbeResult({
    featureId,
    attempt,
    ...(input.hostGap !== undefined
      ? { hostGap: input.hostGap }
      : unqualifiedPointer
        ? { hostGap: "pointer-not-qualified" as const }
        : {}),
    ...(input.harnessOutcome
      ? { harnessOutcome: input.harnessOutcome }
      : missingCapture
        ? { harnessOutcome: "capture-refused" as const }
        : unfinishedCalls
          ? { harnessOutcome: "unfinished-calls" as const }
          : {}),
    tests:
      input.tests && !diagnostic && observation?.outcome !== "error"
        ? input.tests.map((test) => {
            if (!test.id || !PROBE_STATUSES.includes(test.status)) {
              throw new Error(`Invalid callback test for ${featureId}`)
            }
            const refs =
              test.assertionRefs === undefined
                ? test.status === "probe-todo"
                  ? []
                  : assertionRefs
                : test.assertionRefs.map((index) => {
                    const globalIndex = assertionRefs[index]
                    if (globalIndex === undefined) {
                      throw new Error(`Callback test ${featureId}/${test.id} names an absent assertion`)
                    }
                    return globalIndex
                  })
            return {
              id: test.id,
              status: test.status,
              attempt: test.status === "probe-todo" ? { scope: "none" } : attempt,
              assertionRefs: refs,
              ...(rawReplyRef && { rawReplyRef }),
              ...(test.reason && { reason: test.reason }),
              ...(test.replyFailure && { replyFailure: test.replyFailure }),
            }
          })
        : [
            {
              id: "criterion",
              status,
              attempt: status === "probe-todo" ? { scope: "none" } : attempt,
              assertionRefs,
              ...(rawReplyRef && { rawReplyRef }),
              ...(reason && { reason }),
            },
          ],
    ...(input.criterionBranch && { criterionBranch: input.criterionBranch }),
    ...(observation?.assertionType && { assertionType: observation.assertionType }),
    ...(rawReplyRef && { rawReplyRef }),
    ...(observation?.frames && { frames: observation.frames }),
    ...(observation?.screenshotRef && { screenshotRef: observation.screenshotRef }),
    ...(observation?.host && { host: observation.host }),
    ...(reason && { reason }),
  })
}

/** The execution owner records an aborted collection against affected unfinished features. */
export function recordCollectionFailure(
  draft: RunDraft,
  startedAt: string,
  diagnostic: string,
  delegatedIds: readonly string[],
): void {
  const delegated = new Set(delegatedIds)
  const diagnosticRef = "collector.failure"
  draft.rawReplies[diagnosticRef] = diagnostic
  const attempt = { scope: "collection" as const, startedAt, diagnosticRef }
  draft.results = draft.results.map((result) =>
    result.status === "probe-todo" && delegated.has(result.featureId)
      ? finalizeProbeResult({
          ...result,
          attempt,
          reason: diagnostic,
          tests: [
            ...result.tests.filter((test) => test.id !== "collection"),
            { id: "collection", status: "probe-invalid", attempt, reason: diagnostic },
          ],
        })
      : result,
  )
}

/** Only these own commands may use the existing measured-report criterion. */
const UNHANDLED_MODE_COMMANDS: Readonly<Record<string, string>> = {
  "modes.alt-screen.exit": "?1049l",
  "modes.decsclm": "?4h",
  "input.pixel-mouse": "?1016h",
  "input.urxvt-mouse": "?1015h",
  "input.x10-mouse": "?9h",
  "input.button-event-mouse": "?1002h",
  "input.xtest-click": "?1000h",
  "input.xtest-wheel": "?1000h",
  "modes.bracketed-paste": "?2004h",
  "modes.focus-tracking": "?1004h",
  "modes.mouse-all": "?1003h",
  "modes.mouse-sgr": "?1006h",
  "modes.mouse-tracking": "?1000h",
  "modes.utf8-mouse-1005": "?1005h",
  "modes.alt-scroll-1007": "?1007h",
  "modes.synchronized-output": "?2026h",
  "modes.color-scheme-reporting": "?2031h",
  "modes.xtpushcolors": "#P",
  "modes.xtpopcolors": "#Q",
}

/** Retain decided observations; otherwise measure one exact target against a handled mode. */
export function withUnhandledModeReport(definition: ProbeDefinition): ProbeDefinition {
  const code = UNHANDLED_MODE_COMMANDS[definition.id]
  const original = definition.lib
  if (code === undefined || !original) return definition
  return {
    ...definition,
    // The prior arm can decide input_bytes/query_reply; this report observes buffer_state.
    libAssertionType: undefined,
    lib(ctx) {
      const prior = original(ctx)
      if (reportsDecidedOutcome(prior) || !ctx.getUnhandledSequences) return prior
      try {
        return (
          unhandledSequenceVerdict(
            ctx,
            { feed: "\x1b[" + code, code: { kind: "csi", code } },
            { feed: "\x1b[?7l", applied: () => ctx.getMode("autoWrap") === false, cleanup: "\x1b[?7h" },
            { ...(prior.response !== undefined && { body: prior.response }) },
          ) ?? prior
        )
      } finally {
        // Reset is outside the verdict's exact one-entry target window.
        if (code.startsWith("?")) ctx.feed("\x1b[" + code.slice(0, -1) + "l")
      }
    },
  }
}
