/**
 * @failure A new evidence reader is tested only against a hand-typed fake shape that real stored runs do not match,
 *   or an existing reader drifts from the records already stored in Git (#34529 Piece 75, @cpo/term 81a1d702).
 * @level l1
 * @consumer docs/data/evidence-messages.ts (`evidenceFacts`, `evidenceSentences`) and docs/data/run-trace.ts
 * @testonly none
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { preloadStoredRuns, readingKeyOf, storedRow } from "./stored-row.fixture.ts"

const EVIDENCE_MESSAGES_PATH = resolve(import.meta.dirname, "../docs/data/evidence-messages.ts")

/**
 * Every kind of evidence reading declared in `docs/data/evidence-messages.ts` maps to one real stored Git blob
 * (`content/probes-{apps,libs,mux}/*.json`) and feature id that reaches that exact reading. Loaded via `git cat-file`
 * so no hand-typed shape can satisfy this table.
 */
const REAL_RECORDS: Readonly<Record<string, readonly [gitPath: string, featureId: string]>> = {
  // Top-level EvidenceFacts kinds (besides app-state, listed per read below)
  "byte-reply": [
    "content/probes-apps/kitty-0.49.2-linux-15ae699aa5e02fd3f224b91b72c19f57.json",
    "extensions.osc52-clipboard",
  ],
  environment: [
    "content/probes-apps/conhost-10.0.26100.34029-windows-a563e2d752640e4d61f9d8574ae2c978.json",
    "device.term-features",
  ],
  "library-state": [
    "content/probes-libs/ghostty-0.4.0-linux-a87f88af-d2a8-43fc-93e6-8ca9c01e0468.json",
    "modes.decsscls",
  ],
  "no-reply": [
    "content/probes-apps/conhost-10.0.26100.1-windows-0cbe5294d30368ce91b9b0b6697b827a.json",
    "extensions.osc12-cursor-color",
  ],
  notification: [
    "content/probes-apps/cmux-0.65.2-macos-b2bfa1c8c6e4633834f6f98c93cf249a.json",
    "extensions.notifications",
  ],
  screen: ["content/probes-apps/cmux-0.65.2-macos-c2ad01db2e8cc70fa5106e3b1552e1e4.json", "extensions.osc52-read"],
  "text-readback": [
    "content/probes-apps/windows-terminal-1.25.261109001-windows-9f8119f57a7d39ac36ff4d8107cdf44d.json",
    "editing.sl",
  ],
  untestable: ["content/probes-libs/xtermjs-6.0.0-linux-bb615f1a-216e-458d-af63-b7d7c51a8dd0.json", "modes.decsscls"],

  // ScreenDetail kinds
  "screen-detail:animation": [
    "content/probes-apps/wezterm-0-unstable-2026-11-08-linux-6c020fba1d654590f0dbead38498b67a.json",
    "extensions.kitty-graphics.animation",
  ],
  "screen-detail:blink": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-50ab2e3979758016990c6951123a72c6.json",
    "sgr.blink",
  ],
  "screen-detail:bold-colour": [
    "content/probes-apps/com.microsoft.VSCode-1.151.0-macos-564d9efd5784ab50c6959897fd1067f6.json",
    "extensions.osc5-special-color",
  ],
  "screen-detail:flags": [
    "content/probes-apps/cmux-0.65.2-macos-debfe0a037dc636810018430245d5a87.json",
    "text.wide.emoji-flags",
  ],
  "screen-detail:flash": [
    "content/probes-apps/alacritty-0.17.0-windows-f9f7596f74a202c798abf071b33771d9.json",
    "extensions.osc555-flash",
  ],
  "screen-detail:ligatures": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-fd413941da5ff8bdba4b75e06ad70909.json",
    "extensions.font-ligatures",
  ],
  "screen-detail:nearest-color": [
    "content/probes-apps/terminal-app-2.15-macos-bbf797e7986a7661b6450325822c3cc1.json",
    "erase.el-with-attrs",
  ],
  "screen-detail:own-marks": [
    "content/probes-apps/terminal-app-2.15-macos-16b66ec268e36b8b51739293374658f2.json",
    "extensions.osc133-a",
  ],
  "screen-detail:placeholder": [
    "content/probes-apps/wezterm-0-unstable-2026-12-10-linux-95fe724e2adb3b8eb77246c265b197b9.json",
    "extensions.kitty-graphics.unicode-placeholders",
  ],
  "screen-detail:pointer": [
    "content/probes-apps/wezterm-0-unstable-2026-10-10-linux-0a2dda31ce8560ccad58658c4f5eeb82.json",
    "extensions.osc22-pointer",
  ],
  "screen-detail:reflow": [
    "content/probes-apps/terminal-app-2.15-macos-7b84789048fe5bc7d0475598b8295a9a.json",
    "extensions.reflow",
  ],
  "screen-detail:scroll-rate": [
    "content/probes-apps/terminal-app-2.15-macos-9a6501247c48b307e58687faa0c0a457.json",
    "modes.decsscls",
  ],
  "screen-detail:scroll-up": [
    "content/probes-apps/kitty-0.51.1-linux-ecff8655b0b1e307d3300ae6f500c3d4.json",
    "extensions.osc720-scroll-up",
  ],
  "screen-detail:smooth-scroll": [
    "content/probes-apps/kitty-0.49.2-linux-8a04af6f8377b1c3ddd66746caa30cbf.json",
    "modes.decsscls",
  ],
  "screen-detail:theme-switch": [
    "content/probes-apps/kitty-0.51.1-linux-225c334c154901da25ac02dd6e265386.json",
    "modes.color-scheme-reporting",
  ],
  "screen-detail:viewport-hold": [
    "content/probes-apps/xterm-412-linux-6abba5428f1a7dbeea1bf33f63920e70.json",
    "scrollback.viewport-hold-output",
  ],

  // app-state read variants
  "app-state:animation-source-refusal": [
    "content/probes-apps/cmux-0.65.2-macos-1cc9a1b5cb15142c32d2b8c2eab6ce77.json",
    "extensions.kitty-graphics.animation",
  ],
  "app-state:basic-sync-output": [
    "content/probes-apps/kitty-0.51.1-linux-eee222743d2c6d204325ddedafaea981.json",
    "modes.synchronized-output",
  ],
  "app-state:clipboard-kept": [
    "content/probes-apps/terminal-app-2.15-macos-099a72e976a1aeb7db3d8327eea05d21.json",
    "extensions.osc5522-clipboard",
  ],
  "app-state:color-reset-pictures": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-e8269ef6b1720e2cd7825229ec910ae2.json",
    "extensions.osc111-reset-bg",
  ],
  "app-state:conhost-osc52-read": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-3f3ab41a9906e7799c3d8c9fec6ec93f.json",
    "extensions.osc52-read",
  ],
  "app-state:console-trace": [
    "content/probes-apps/com.microsoft.VSCode-1.151.0-macos-2990e3d845d40f3d6c881db5b502d43f.json",
    "extensions.osc176-app-id",
  ],
  "app-state:counted-alt-screen": [
    "content/probes-mux/zellij-0.46.1-linux-d9d0ffde185af1c055daac5e19a78c2c.json",
    "scrollback.alt-screen",
  ],
  "app-state:counts": [
    "content/probes-apps/wezterm-20240203-110809-5046fc22-macos-67d8532af5b9f316ce76d067749ff5f0.json",
    "scrollback.accumulate",
  ],
  "app-state:cursor": [
    "content/probes-mux/tmux-3.8-linux-5b7d27a5d11594e4d60ff76dfd0831e6.json",
    "extensions.osc7577-silent",
  ],
  "app-state:cursor-hide": [
    "content/probes-apps/iterm2-3.7.10-macos-6762eeb3b3702480078d6a47dd481d55.json",
    "cursor.hide",
  ],
  "app-state:da3-replied-da1": [
    "content/probes-apps/terminal-app-2.15-macos-fbfa93a75b31679f4b7fc2d8c4243186.json",
    "device.tertiary-da",
  ],
  "app-state:decsace-extents": [
    "content/probes-apps/kitty-0.49.2-linux-0f6a17be820e41ecf3404199ff00fbb7.json",
    "editing.decsace",
  ],
  "app-state:decsclm-samples": [
    "content/probes-apps/kitty-0.51.1-linux-eee222743d2c6d204325ddedafaea981.json",
    "modes.decsclm",
  ],
  "app-state:dual-screen-mouse": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-849efe51efb5e1172994d4afca5ea366.json",
    "input.button-event-mouse",
  ],
  "app-state:editor-osc9": [
    "content/probes-apps/com.microsoft.VSCode-1.151.0-macos-61a99c75ab28c5dce6655f28ecdd0b92.json",
    "extensions.notifications",
  ],
  "app-state:held-accumulate": [
    "content/probes-apps/xterm-414-linux-308f83b9e638d744715784db84244231.json",
    "scrollback.accumulate",
  ],
  "app-state:held-alt-screen": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-ac34c09e2237c82cb10455b8f98ad9e5.json",
    "scrollback.alt-screen",
  ],
  "app-state:held-erase": [
    "content/probes-apps/iterm2-3.7.10-macos-bf7251dcb83b6f90b54928dc82a512c8.json",
    "erase.screen.scrollback",
  ],
  "app-state:held-osc720": [
    "content/probes-apps/xterm-414-linux-c0edcfba160c01d06bea27325fc9ff9d.json",
    "extensions.osc720-scroll-up",
  ],
  "app-state:held-total-lines": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-ac34c09e2237c82cb10455b8f98ad9e5.json",
    "scrollback.total-lines",
  ],
  "app-state:held-view": [
    "content/probes-apps/kitty-0.51.1-linux-86923ef79e745b63e06cfff34026a9b5.json",
    "scrollback.viewport-hold-output",
  ],
  "app-state:link-clicks": [
    "content/probes-mux/herdr-0.9.5-linux-59a2591d41379359b47bc5962d6806ef.json",
    "extensions.osc8",
  ],
  "app-state:links": [
    "content/probes-apps/iterm2-3.7.10-macos-67053e0592ec6e89eab99ca31e374c73.json",
    "extensions.osc8",
  ],
  "app-state:mac-flash": [
    "content/probes-apps/iterm2-3.7.10-macos-93a1d1c316fd7e21429b86c2663a6fc1.json",
    "extensions.osc555-flash",
  ],
  "app-state:mac-folder": [
    "content/probes-apps/terminal-app-2.15-macos-a75aebb8bb99c66f33e6b6cd119d05fd.json",
    "extensions.osc7-cwd",
  ],
  "app-state:mac-folder-tab": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-89054c5e9e405ddd5c0f35f2c1fb4852.json",
    "extensions.osc7-cwd",
  ],
  "app-state:mac-icon-title": [
    "content/probes-apps/cmux-0.65.2-macos-66a6d712e8b6faa1b2f8d5ef139631ef.json",
    "extensions.osc1-icon",
  ],
  "app-state:mac-links": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-06ee51a22d19ef6259beeed95ec137d4.json",
    "extensions.osc8",
  ],
  "app-state:mac-pointer": [
    "content/probes-apps/cmux-0.65.2-macos-e9e2ad984126364d5be3f62923a5e1f7.json",
    "extensions.osc22-pointer",
  ],
  "app-state:mac-progress": [
    "content/probes-apps/cmux-0.65.2-macos-8e3e61f353c7719710b099f21065049f.json",
    "extensions.osc9-progress",
  ],
  "app-state:mac-smooth-scroll": [
    "content/probes-apps/cursor-3.35.4-macos-d94aa6886d66b14e81e119e7c37dbfcb.json",
    "modes.decsclm",
  ],
  "app-state:mac-sound": [
    "content/probes-apps/terminal-app-2.15-macos-fbfa93a75b31679f4b7fc2d8c4243186.json",
    "extensions.osc440-audio",
  ],
  "app-state:mac-sync-output": [
    "content/probes-apps/terminal-app-2.15-macos-3e29f12bf3a4b3e9c6cf35db38ce1aee.json",
    "modes.synchronized-output",
  ],
  "app-state:mac-title": [
    "content/probes-apps/cmux-0.65.2-macos-66a6d712e8b6faa1b2f8d5ef139631ef.json",
    "extensions.osc0-icon-title",
  ],
  "app-state:mux-progress": [
    "content/probes-mux/tmux-3.8-linux-ff253e1e0bc50eecfa225d540e8bd6c8.json",
    "extensions.osc9-progress",
  ],
  "app-state:osc112-cursor-reset": [
    "content/probes-apps/alacritty-0.17.0-macos-963376f90d9b81aa82493eb7f4777594.json",
    "extensions.osc112-reset-cursor",
  ],
  "app-state:osc22-pointer-pixels": [
    "content/probes-apps/xterm-411-linux-524cbe6f4f80add55354810f35fd57c7.json",
    "extensions.osc22-pointer",
  ],
  // iTerm2 3.7.9 progress row uses numbered ": stable settle " baseline pictures (not only "stable first"/"stable second").
  "app-state:osc9-progress-window": [
    "content/probes-apps/iterm2-3.7.9-macos-7d24ee678c91285ea9315bb9650c7843.json",
    "extensions.osc9-progress",
  ],
  "app-state:outer-log": [
    "content/probes-mux/tmux-3.8-linux-da5c9844d7510709dfec7ac7ad0cc0b8.json",
    "extensions.osc22-pointer",
  ],
  "app-state:own-trace": [
    "content/probes-apps/ghostty-1.4.0-linux-37bc6aba294c38277ae80edd7fa15b6a.json",
    "extensions.osc-633-vscode",
  ],
  "app-state:prompt-set-needs-a": [
    "content/probes-apps/terminal-app-2.15-macos-16b66ec268e36b8b51739293374658f2.json",
    "extensions.semantic-prompts",
  ],
  "app-state:readings": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-6d9aaf28bd59dbb7a5abbe9bb7ff29b1.json",
    "device.xtwinops-22",
  ],
  "app-state:reflow-ok": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-7fafdc00bcf21cb660754ca6c058a1c1.json",
    "extensions.reflow",
  ],
  "app-state:report": [
    "content/probes-apps/alacritty-0.17.0-linux-6aa2d869450b64bc76da403432e1dc47.json",
    "extensions.osc-633-vscode",
  ],
  "app-state:selected-text": [
    "content/probes-apps/ghostty-1.4.0-linux-0c0cde4739ace14157334951e5ab57b5.json",
    "extensions.osc133-a",
  ],
  "app-state:sequence": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-6d9aaf28bd59dbb7a5abbe9bb7ff29b1.json",
    "extensions.osc2-title",
  ],
  "app-state:silent-osc-screen": [
    "content/probes-apps/ghostty-1.4.0-linux-535e18b5e29a8326488b79a2ace39fe0.json",
    "extensions.osc7577-silent",
  ],
  "app-state:state": [
    "content/probes-mux/zellij-0.46.1-linux-817da9a5ba103fac3e28d7f038cba3fd.json",
    "extensions.osc633-p",
  ],
  "app-state:taskbar-progress": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-a20b7f5ba957120410597e4966c739da.json",
    "extensions.osc9-progress",
  ],
  "app-state:warp-wheel-alt-screen": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-8349966d701446582d00a02b1aa18e53.json",
    "scrollback.alt-screen",
  ],
  "app-state:warp-wheel-erase-painted": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-70163b36ca8d1b1d6f534359ce9ba5a9.json",
    "erase.screen.scrollback",
  ],
  "app-state:warp-wheel-history": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-8349966d701446582d00a02b1aa18e53.json",
    "scrollback.accumulate",
  ],
  // Warp's held view (run 53053762149): bottom and restored pictures differ in Warp's scrollbar alone.
  "app-state:warp-wheel-hold": [
    "content/probes-apps/warp-v0.2026.12.09.08.19.stable_01-macos-8349966d701446582d00a02b1aa18e53.json",
    "scrollback.viewport-hold-output",
  ],
  "app-state:wheel-erase": [
    "content/probes-apps/alacritty-0.17.0-linux-f504922f67f074794c588cf3a14e2114.json",
    "erase.screen.scrollback",
  ],
  "app-state:win-osc8-link": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-4ee39c09e059d44363fa406e17c1afe5.json",
    "extensions.osc8",
  ],
  "app-state:win-sync-output": [
    "content/probes-apps/conhost-10.0.26100.34029-windows-190233bcd2383b0561ebb9962d376275.json",
    "modes.synchronized-output",
  ],
  "app-state:xtgetxres-not-set": [
    "content/probes-apps/iterm2-3.7.10-macos-ef47ab6d7b90c8d2ae6649badfac7562.json",
    "device.xtgetxres",
  ],
}

/**
 * Reading kinds whose stored run is not yet committed in this checkout's Git tree.
 * Each entry names the exact run/batch it waits for. This list may ONLY get shorter as runs are placed in Git.
 */
const WAITS_FOR_PLACEMENT: Readonly<Record<string, string>> = {
  "app-state:outer-reverse": "piece8 runs 150–151 (Zellij modes.reverse-video)",
  "app-state:mux-outer-title":
    "piece85 runs 111/115/117 (Screen, Zellij, Herdr OSC 0/1/2 and XTWINOPS 22/23 via Kitty log)",
  "app-state:mux-animation-first-frame": "piece43 #3 run 269 (Herdr extensions.kitty-graphics.animation)",
  "screen-detail:altscreen-1047-empties":
    "piece49 #3 runs 203–204 (tmux modes.altscreen-1047 with mode 47 also emptying)",
  "screen-detail:tmux-client-sgr":
    "piece85 runs 136–137 (tmux sgr.overline and sgr.underline-color-indexed in Ghostty)",
  "app-state:warp-wheel-erase": "Warp macOS mouse-wheel erase.screen.scrollback run",
  "app-state:herdr-progress": "piece43 #16 (Herdr extensions.osc9-progress)",
  "app-state:herdr-resize-mark": "next Linux Herdr shell marks run (133 A/B/D/P/set and 633 A/B/D/set)",
  "app-state:mux-viewport-hold": "piece43 #12–15 (tmux, Screen, Zellij, Herdr scrollback.viewport-hold-output)",
  "app-state:outer-decsclm": "piece8 runs 150–155 (Zellij, tmux, Herdr modes.decsclm)",
  "app-state:decsclm-pace": "next Linux xterm modes.decsclm 400-line pace Yes run",
  "reply-failure": "stored run with ReplyFailureEvidence on an assertion",
}

/** Parse every declared reading key straight from docs/data/evidence-messages.ts so new readers cannot skip the table. */
function declaredReadingKeys(): string[] {
  const src = readFileSync(EVIDENCE_MESSAGES_PATH, "utf8")
  const screenDetailBlock = src.match(/export type ScreenDetail =([\s\S]*?)export type ScreenOutcome/)?.[1]
  const factsBlock = src.match(/export type EvidenceFacts =([\s\S]*?)export interface StoredQuery/)?.[1]
  if (!screenDetailBlock || !factsBlock) {
    throw new Error("could not locate ScreenDetail / EvidenceFacts type blocks in docs/data/evidence-messages.ts")
  }
  const detailKinds = [...screenDetailBlock.matchAll(/kind:\s*"([^"]+)"/g)].map((m) => `screen-detail:${m[1]!}`)
  const appReads = [...factsBlock.matchAll(/kind:\s*"app-state"[^}]*read:\s*"([^"]+)"/g)].map(
    (m) => `app-state:${m[1]!}`,
  )
  const topKinds: string[] = []
  for (const match of factsBlock.matchAll(/kind:\s*("[^"]+"(?:\s*\|\s*"[^"]+")*)/g)) {
    for (const lit of match[1]!.matchAll(/"([^"]+)"/g)) {
      if (lit[1] !== "app-state") topKinds.push(lit[1]!)
    }
  }
  return [...new Set([...topKinds, ...detailKinds, ...appReads])].sort()
}

describe("every evidence reading is backed by a real stored Git record (#34529 Piece 75)", () => {
  beforeAll(() => {
    preloadStoredRuns(Object.values(REAL_RECORDS))
  })

  it("accounts for every EvidenceFacts and ScreenDetail reading without overlap or local paths", () => {
    const declared = declaredReadingKeys()
    const pinned = Object.keys(REAL_RECORDS)
    const waiting = Object.keys(WAITS_FOR_PLACEMENT)
    const overlap = pinned.filter((k) => k in WAITS_FOR_PLACEMENT)
    expect(overlap, "a reading with a pinned Git record must be removed from WAITS_FOR_PLACEMENT").toEqual([])

    const covered = new Set([...pinned, ...waiting])
    const missing = declared.filter((k) => !covered.has(k))
    const stale = [...covered].filter((k) => !declared.includes(k))
    expect(missing, "new evidence readings must name a real Git record in REAL_RECORDS").toEqual([])
    expect(stale, "table entries whose reading no longer exists in evidence-messages.ts").toEqual([])

    for (const [key, reason] of Object.entries(WAITS_FOR_PLACEMENT)) {
      expect(reason.trim().length, `${key} must name the run it waits for`).toBeGreaterThan(0)
      expect(reason, `${key} must not name a local filesystem path`).not.toMatch(/\/hh\/|\/tmp\/|\/Users\//)
    }
  })

  it("reaches each pinned reading through git cat-file and produces valid sentences", () => {
    for (const [expectedKey, [gitPath, featureId]] of Object.entries(REAL_RECORDS)) {
      const loaded = storedRow(gitPath, featureId)
      expect(readingKeyOf(loaded.facts), `${expectedKey} (${gitPath} ${featureId})`).toBe(expectedKey)
      expect(loaded.sentences.length, `${expectedKey}: sentence count`).toBeGreaterThanOrEqual(1)
      expect(loaded.sentences.length, `${expectedKey}: sentence count`).toBeLessThanOrEqual(2)
      for (const sentence of loaded.sentences) {
        expect(sentence, `${expectedKey}: sentence format`).toMatch(/^[A-Z].*[.]$/s)
      }
    }
  })

  it("refuses local paths, missing Git blobs, and missing feature ids, and exposes currentTrace cells", () => {
    expect(() => storedRow("/tmp/fake.json", "sgr.bold")).toThrow(/requires a Git path/)
    expect(() => storedRow("content/probes-apps/does-not-exist-0000.json", "sgr.bold")).toThrow(/not found/)
    const [samplePath, sampleFeature] = REAL_RECORDS["app-state:outer-log"]!
    expect(() => storedRow(samplePath, "no.such.feature")).toThrow(/has no result for no\.such\.feature/)
    const cell = storedRow(samplePath, sampleFeature).traceCell()
    expect(cell.evidence?.length).toBeGreaterThanOrEqual(1)

    // Externalized >256 KB raw-replies/<sha256>.txt JSON string literal unwraps identically to resolveRawReplyArtifacts.
    const kitty133p = storedRow(
      "content/probes-apps/kitty-0.51.1-linux-cf97aa77de8011cddd0b7204fa493e75.json",
      "extensions.osc133-p",
    )
    expect(readingKeyOf(kitty133p.facts)).toBe("app-state:state")
    expect(kitty133p.sentences).toEqual([
      "Read the app's own record of the command before and after it.",
      "It did not change, though a known command did change it.",
    ])
  })
})
