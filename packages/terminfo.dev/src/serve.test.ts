/**
 * @failure An unrelated local process or web page can make the daemon emit terminal control bytes.
 * @level l3
 * @consumer Real-terminal daemon HTTP clients
 * @testonly none
 * @reach fs-walk <fixture-only: /tmp/terminfo-serve-*>
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"

/**
 * The owned terminalApp arms run against a fake macOS runtime with no compiled helper and, where the
 * fake names none, no app pid, so the input adapter refuses by name on every collection and says so
 * on stderr - collector.log - exactly as a real run without either does (#33574, 33587). Those lines
 * are claimed facts, not noise: this keeps each arm's stderr assertion loud by naming the only lines
 * it may carry, so any other line still fails. The hosted Windows arm records that its input is off
 * unless a qualification job opts in (#30723); a hosted Darwin arm installs keys-only input, and every fixture here
 * names a run with no helper, so that install refuses by name.
 */
const INPUT_INSTALL_REFUSALS = new Set([
  "collector.inputInstall refused: macOS input requires the built helper: TERMINFO_DARWIN_INPUT_HELPER is unset and no helper path was given",
  "collector.inputInstall refused: the verified terminalApp terminal has no measured app PID",
  "collector.inputInstall refused: the verified darwinHosted terminal has no measured app PID",
  "collector.inputInstall not installed: TERMINFO_WINDOWS_INPUT is not 1, so hosted Windows input is switched off for this run (windows-measurement windows_input=false, #30723)",
])

// #30723 rev 2 (@cto 914b7e68) has a hosted Darwin run install keys-only input, so it now claims one more refusal
// and one install fact; each is asserted by name in its own arm below, never merely tolerated here.
const INPUT_INSTALL_CLAIMS = new Set([
  ...INPUT_INSTALL_REFUSALS,
  "collector.inputInstall refused: keys-only macOS input needs the window its capture install selected, so every key targets the window the run reads (34313)",
  "collector.inputInstall keys only, CGEvent, self-test ok",
  "collector.inputInstall clicks proved: fixture",
])

function stderrWithoutInputInstall(stderr: string): string[] {
  return stderr.split("\n").filter(
    (line) =>
      line.length > 0 &&
      !INPUT_INSTALL_CLAIMS.has(line) &&
      // #48439: the refusal names the run's program, so its own arms assert it by name rather than the set
      // (which holds whole lines) loosening to a prefix for every claim.
      !/^collector\.inputInstall refused: the owned route can prove the tab only in Terminal\.app/.test(line),
  )
}

let child: ChildProcess | undefined
let home: string | undefined
const packageRoot = join(import.meta.dirname, "../../..")

// Requirement: the actual generated extension, native reader, grader, batch and collector must
// retain the same read/capture in the returned run on success and failure. Owner OS custody is
// covered separately; helper-only reader tests cannot detect a missing collector callback.
it.each([
  { app: "com.microsoft.VSCode", failed: false },
  { app: "com.microsoft.VSCode", failed: true },
  { app: "cursor", failed: false },
  { app: "cursor", failed: true },
])("serializes $app native editor evidence (failed=$failed)", ({ app, failed }) => {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-editor-"))
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      String.raw`
    import { mock } from "bun:test"
    import assert from "node:assert/strict"
    import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
    import { join } from "node:path"
    import { createHash } from "node:crypto"
    import { runInNewContext } from "node:vm"
    const app = process.env.EDITOR_APP, failed = process.env.EDITOR_FAILED === "yes"
    const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
    globalThis.__TERMINFO_BUNDLED_SUITE__ = {
      manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
        probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(probe => probe.id).sort(), mux: [], lib: [] } },
      collectorRevision: "b".repeat(40),
    }
    const cursorSetup = await import("./packages/admin/src/cursor-onboarding.ts")
    mock.module("./packages/admin/src/cursor-onboarding.ts", () => ({ ...cursorSetup, assertCursorBundlePinsShipped: () => {} }))
    const runId = "c".repeat(32), directory = join(process.env.HOME, "private-launch")
    mkdirSync(directory)
    const run = { id: runId, directory, scriptPath: join(directory, "serve.sh") }
    const { prepareCliLaunch } = await import("./packages/admin/src/app.ts")
    prepareCliLaunch(app, run)
    const prefix = app === "cursor" ? "cursor" : "vscode"
    let nativeCwd = "file:///native-original"
    const subscriptions = [], captures = []
    const disposable = () => ({ dispose() {} })
    const terminal = {
      name: failed ? "" : "exact native terminal",
      processId: Promise.resolve(process.pid),
      get shellIntegration() { return { cwd: new URL(nativeCwd) } },
      show() {}, dispose() {},
    }
    const vscode = {
      env: { appName: "Native " + app }, version: "native-api-1",
      commands: { executeCommand: async () => {} },
      RelativePattern: class {},
      workspace: { createFileSystemWatcher: () => ({ dispose() {}, onDidCreate: disposable, onDidChange: disposable }) },
      window: {
        createTerminal: options => { Object.assign(process.env, options.env); return terminal },
        onDidCloseTerminal: disposable, onDidChangeTerminalShellIntegration: disposable,
      },
    }
    const exported = {}
    runInNewContext(readFileSync(join(directory, prefix + "-fixture", "extension.cjs"), "utf8"), {
      exports: exported, require: id => id === "vscode" ? vscode : require(id),
      process, Date, setInterval, clearInterval, setTimeout, clearTimeout,
    })
    await exported.activate({ subscriptions })
    process.env.TERMINFO_RUN_ID = runId
    process.env.TERMINFO_MUX_KIND = ""
    const tty = await import("./packages/terminfo.dev/src/tty.ts")
    const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
    const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
    const { readAppSemanticState } = await import("./packages/terminfo.dev/src/app-semantic-state.ts")
    Object.defineProperty(process, "platform", { value: "darwin" })
    const geometry = { status: "measured", rows: 24, cols: 80 }
    mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
      detectTerminal: () => ({ name: app, version: "counted-build", os: "macos", osVersion: "fixture" }),
    }))
    mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt,
      readDisposableReceipt: () => undefined,
    }))
    mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
      ownedTerminalVerifiedFor: () => true, ownedTerminalProcessBasisFor: () => true,
      createOwnedTerminal: async options => ({
        hostedAppId: app, appPid: 4242, geometryAtGrant: geometry, geometrySource: "fixture",
        summary: "owner OS boundary fixture", readGeometry: async () => geometry, dispose: async () => {},
        readAppSemanticState: (featureId, write) => readAppSemanticState({ featureId, write, runId,
          editor: { appId: app, assertProcess: async () => {}, capture: options.appSemanticCapture } }),
      }),
    }))
    mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
      withRawMode: async callback => callback(), drainStdin: async () => {},
      writeTTY: text => {
        const cwd = /\x1b\]633;P;Cwd=([^\x07]*)\x07/u.exec(text)?.[1]
        if (cwd !== undefined) nativeCwd = "file://" + cwd
      },
      queryWithSentinelOutcome: async (sequence, pattern) => {
        const raw = sequence === "\x1b[18t" ? "\x1b[8;24;80t" : sequence === "\x1b[16t" ? "\x1b[6;17;8t" : sequence === "\x1b[14t" ? "\x1b[4;408;640t" : "\x1b[?1;2c"
        return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
      },
    }))
    mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
      calibrateCaptureOrigin: async () => { throw Object.assign(new Error("No crop in native-read fixture"), { name: "CaptureCalibrationRefused" }) },
    }))
    mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
      createDarwinCapture: async (captureDirectory, options) => ({
        // A real capture always returns the census of the window it selected (#34313); keys-only input names that
        // window since #30723 rev 2, so this fixture carries one even though it asks for no pixels.
        installCensus: { window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
        captureRaw: async checkpoint => {
          assert.equal(options.appPid, 4242)
          captures.push({ phase: checkpoint.label, nativeCwd })
          mkdirSync(captureDirectory, { recursive: true })
          const path = join(captureDirectory, "native-window-" + captures.length + ".png")
          const bytes = Buffer.from("owned pixel adapter fixture bytes")
          const sha256 = createHash("sha256").update(bytes).digest("hex")
          writeFileSync(path, bytes)
          options.onRetained({ path, sha256 })
          return { result: { frame: { kind: "pixels", path, sha256 }, trace: { label: checkpoint.label } } }
        },
      }),
    }))
    const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
    try {
      const returned = await collectProbeRun({ ids: ["extensions.osc633-p"], captureRunId: "editor-evidence" })
      // Assert the actual JSON boundary, not the live reading or a helper-built record.
      const record = JSON.parse(JSON.stringify(returned))
      const reading = JSON.parse(record.rawReplies["extensions.osc633-p.callbackResponse"])
      assert.equal(reading.status, failed ? "invalid" : "measured")
      assert.equal(reading.detail.identity.app.name, "Native " + app)
      assert.ok(reading.detail.nativeObservations.length >= (failed ? 1 : 7))
      // The JSON boundary carries a digest of each native reply, never its bytes (34666).
      for (const observation of reading.detail.nativeObservations) {
        assert.equal("raw" in observation, false)
        const retained = readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, observation.artifact))
        assert.equal(createHash("sha256").update(retained).digest("hex"), observation.sha256)
      }
      const publicReading = record.rawReplies["extensions.osc633-p.callbackResponse"]
      for (const secret of ["exact native terminal", directory, '"extensionPid"', '"requestPath"', '"replyDirectory"']) {
        assert.equal(publicReading.includes(secret), false, secret)
      }
      assert.equal(reading.detail.captures.length, 1)
      const frame = reading.detail.captures[0].observation.frame
      assert.equal(createHash("sha256").update(readFileSync(frame.path)).digest("hex"), frame.sha256)
      const blobs = JSON.parse(record.rawReplies["collector.traceManifest"]).blobs
      assert.deepEqual(blobs, [{ path: "artifacts/native-window-1.png", sha256: frame.sha256 }])
      assert.equal(captures.length, 1)
      assert.equal(captures[0].phase, failed ? "Native App failed-read" : "Native App target")
      if (!failed) assert.ok(captures[0].nativeCwd.includes("/terminfo-target-"))
      assert.equal(nativeCwd, "file:///native-original")
      const row = record.results.find(row => row.featureId === "extensions.osc633-p")
      assert.equal(row.status, failed ? "probe-invalid" : "supported")
    } finally {
      for (const subscription of subscriptions) subscription.dispose()
    }
  `,
    ],
    {
      cwd: packageRoot,
      env: {
        ...process.env,
        HOME: home,
        EDITOR_APP: app,
        EDITOR_FAILED: failed ? "yes" : "no",
        TERMINFO_CAPTURE_DIRECTORY: join(home, "job-output", "artifacts"),
        TERMINFO_DISPOSABLE_RECEIPT: "owned-hardware-fixture",
        // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_RUNTIME_PROVENANCE: "",
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
      },
      encoding: "utf8",
      timeout: 15000,
    },
  )
  expect(result.status, result.stderr).toBe(0)
})

// Requirement (34685, @cto 34685-execution-scope-ruling-1435): the actual generated extension, native reader,
// grader and collector qualify OSC 133/633 C, D and 633 E only from execution events that the collector's own
// written marks cause. The native source below fires events solely from the bytes the collector writes, so a
// collector that graded from anything else, or an extension that dropped or relabelled events, would fail here.
// The osc633-p case above has no execution events and cannot see this.
it.each([
  { app: "com.microsoft.VSCode", failed: false },
  { app: "cursor", failed: false },
])(
  "drives $app native execution rows from the collector's own marks",
  ({ app, failed }) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-editor-"))
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        String.raw`
    import { mock } from "bun:test"
    import assert from "node:assert/strict"
    import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
    import { join } from "node:path"
    import { createHash } from "node:crypto"
    import { runInNewContext } from "node:vm"
    const app = process.env.EDITOR_APP, failed = process.env.EDITOR_FAILED === "yes"
    const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
    globalThis.__TERMINFO_BUNDLED_SUITE__ = {
      manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
        probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(probe => probe.id).sort(), mux: [], lib: [] } },
      collectorRevision: "b".repeat(40),
    }
    const cursorSetup = await import("./packages/admin/src/cursor-onboarding.ts")
    mock.module("./packages/admin/src/cursor-onboarding.ts", () => ({ ...cursorSetup, assertCursorBundlePinsShipped: () => {} }))
    const runId = "c".repeat(32), directory = join(process.env.HOME, "private-launch")
    mkdirSync(directory)
    const run = { id: runId, directory, scriptPath: join(directory, "serve.sh") }
    const { prepareCliLaunch } = await import("./packages/admin/src/app.ts")
    prepareCliLaunch(app, run)
    const prefix = app === "cursor" ? "cursor" : "vscode"
    let nativeCwd = "file:///native-original"
    const subscriptions = [], captures = []
    const disposable = () => ({ dispose() {} })
    const executionHandlers = { start: [], end: [] }
    const editorNonce = "vscode-nonce-fixture-34894"
    let current, pendingLine
    const terminal = {
      name: failed ? "" : "exact native terminal",
      processId: Promise.resolve(process.pid),
      get shellIntegration() { return { cwd: new URL(nativeCwd) } },
      show() {}, dispose() {},
    }
    const vscode = {
      env: { appName: "Native " + app }, version: "native-api-1",
      commands: { executeCommand: async () => {} },
      RelativePattern: class {},
      workspace: { createFileSystemWatcher: () => ({ dispose() {}, onDidCreate: disposable, onDidChange: disposable }) },
      window: {
        createTerminal: options => { Object.assign(process.env, options.env, { VSCODE_NONCE: editorNonce }); return terminal },
        onDidCloseTerminal: disposable, onDidChangeTerminalShellIntegration: disposable,
        onDidStartTerminalShellExecution: handler => (executionHandlers.start.push(handler), disposable()),
        onDidEndTerminalShellExecution: handler => (executionHandlers.end.push(handler), disposable()),
      },
    }
    const exported = {}
    runInNewContext(readFileSync(join(directory, prefix + "-fixture", "extension.cjs"), "utf8"), {
      exports: exported, require: id => id === "vscode" ? vscode : require(id),
      process, Date, setInterval, clearInterval, setTimeout, clearTimeout,
    })
    await exported.activate({ subscriptions })
    process.env.TERMINFO_RUN_ID = runId
    process.env.TERMINFO_MUX_KIND = ""
    const tty = await import("./packages/terminfo.dev/src/tty.ts")
    const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
    const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
    const { readAppSemanticState } = await import("./packages/terminfo.dev/src/app-semantic-state.ts")
    Object.defineProperty(process, "platform", { value: "darwin" })
    const geometry = { status: "measured", rows: 24, cols: 80 }
    mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
      detectTerminal: () => ({ name: app, version: "counted-build", os: "macos", osVersion: "fixture" }),
    }))
    mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt,
      readDisposableReceipt: () => undefined,
    }))
    mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
      ownedTerminalVerifiedFor: () => true, ownedTerminalProcessBasisFor: () => true,
      createOwnedTerminal: async options => ({
        hostedAppId: app, appPid: 4242, geometryAtGrant: geometry, geometrySource: "fixture",
        summary: "owner OS boundary fixture", readGeometry: async () => geometry, dispose: async () => {},
        readAppSemanticState: (featureId, write) => readAppSemanticState({ featureId, write, runId,
          editor: { appId: app, assertProcess: async () => {}, capture: options.appSemanticCapture } }),
      }),
    }))
    mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
      withRawMode: async callback => callback(), drainStdin: async () => {},
      writeTTY: text => {
        // The independent native source: shell-integration marks the terminal parsed become execution events.
        for (const [, selector, letter, argument] of text.matchAll(/\x1b\](133|633);([A-E])(?:;([^\x07]*))?\x07/gu)) {
          if (letter === "E" && selector === "633") {
            const [line = "", nonce] = (argument ?? "").split(";")
            const trusted = nonce === editorNonce
            pendingLine = { value: trusted ? line : "", confidence: 2, isTrusted: trusted }
          }
          if (letter === "C") {
            current = { commandLine: pendingLine }
            pendingLine = undefined
            for (const handler of executionHandlers.start) handler({ terminal, execution: current })
          }
          if (letter === "D") {
            const execution = current
            current = undefined
            for (const handler of executionHandlers.end) handler({ terminal, execution, exitCode: Number(argument) })
          }
        }
        const cwd = /\x1b\]633;P;Cwd=([^\x07]*)\x07/u.exec(text)?.[1]
        if (cwd !== undefined) nativeCwd = "file://" + cwd
      },
      queryWithSentinelOutcome: async (sequence, pattern) => {
        const raw = sequence === "\x1b[18t" ? "\x1b[8;24;80t" : sequence === "\x1b[16t" ? "\x1b[6;17;8t" : sequence === "\x1b[14t" ? "\x1b[4;408;640t" : "\x1b[?1;2c"
        return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
      },
    }))
    mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
      calibrateCaptureOrigin: async () => { throw Object.assign(new Error("No crop in native-read fixture"), { name: "CaptureCalibrationRefused" }) },
    }))
    mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
      createDarwinCapture: async (captureDirectory, options) => ({
        installCensus: { window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
        captureRaw: async checkpoint => {
          assert.equal(options.appPid, 4242)
          captures.push({ phase: checkpoint.label, nativeCwd })
          mkdirSync(captureDirectory, { recursive: true })
          const path = join(captureDirectory, "native-window-" + captures.length + ".png")
          const bytes = Buffer.from("owned pixel adapter fixture bytes")
          const sha256 = createHash("sha256").update(bytes).digest("hex")
          writeFileSync(path, bytes)
          options.onRetained({ path, sha256 })
          return { result: { frame: { kind: "pixels", path, sha256 }, trace: { label: checkpoint.label } } }
        },
      }),
    }))
    const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
    try {
      const rows = ["extensions.osc633-c", "extensions.osc133-d", "extensions.osc633-e"]
      const returned = await collectProbeRun({ ids: rows, captureRunId: "editor-execution" })
      const record = JSON.parse(JSON.stringify(returned))
      for (const featureId of rows) {
        const publicReading = record.rawReplies[featureId + ".callbackResponse"]
        const reading = JSON.parse(publicReading)
        assert.equal(reading.status, "measured", featureId + ": " + reading.reason)
        assert.equal(record.results.find(row => row.featureId === featureId).status, "supported", featureId)
        // Digest-only public record: no command text, terminal name, private path or process id (34666 rule).
        for (const secret of ["terminfo-target-", "terminfo-control-", "exact native terminal", directory, '"extensionPid"', editorNonce]) {
          assert.equal(publicReading.includes(secret), false, featureId + " " + secret)
        }
      }
      // The command text exists only in the private run-directory log, recorded by the real extension.
      const logged = readFileSync(join(directory, "editor-executions.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line))
      assert.ok(logged.some(fact => String(fact.commandLineValue).startsWith("terminfo-target-")))
      assert.ok(logged.some(fact => fact.kind === "end" && fact.exitCode.value === 17))
    } finally {
      for (const subscription of subscriptions) subscription.dispose()
    }
  `,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          EDITOR_APP: app,
          EDITOR_FAILED: failed ? "yes" : "no",
          TERMINFO_CAPTURE_DIRECTORY: join(home, "job-output", "artifacts"),
          TERMINFO_DISPOSABLE_RECEIPT: "owned-hardware-fixture",
          // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
          TERMINFO_DARWIN_INPUT_HELPER: "",
          TERMINFO_RUNTIME_PROVENANCE: "",
          TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        },
        encoding: "utf8",
        timeout: 110000,
      },
    )
    expect(result.status, result.stderr).toBe(0)
  },
  120_000,
)

// The owner factory has its own live-custody tests. The collector consumes the owner-level proof:
// Darwin has no clipboard adapter, and a second clipboard home could hide a missing owner proof.
it.each(["tmux", "screen", "darwin-screen"])(
  "collects a %s envelope only when its target agrees with the verified attachment",
  (mux) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-mux-"))
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        String.raw`
    import {mock} from "bun:test"
    import assert from "node:assert/strict"
    import {readFileSync,writeFileSync} from "node:fs"
    import {join} from "node:path"
    const unified=await import("./packages/terminfo.dev/src/probes/unified.ts")
    const tty=await import("./packages/terminfo.dev/src/tty.ts")
    const owned=await import("./packages/terminfo.dev/src/owned-terminal.ts")
    // The real manifest makes the decoder check execution against the captured subject kind.
    // The old fixture omitted those declarations, hiding terminal digests on mux runs.
    const {derivedSuiteManifest,probeSuiteSnapshot}=await import("./packages/admin/versions.ts")
    const manifest=await derivedSuiteManifest(probeSuiteSnapshot(process.cwd()),process.cwd())
    const hash=manifest.probeHash,revision="b".repeat(40)
    globalThis.__TERMINFO_BUNDLED_SUITE__={manifest,collectorRevision:revision}
    const darwin=process.env.TERMINFO_TEST_MUX==="darwin-screen"
    const mux=darwin?"screen":process.env.TERMINFO_TEST_MUX, version=mux==="screen"?(darwin?"4.00.03":"4.09.01"):"3.6"
    if(darwin)Object.defineProperty(process,"platform",{value:"darwin"})
    const preflight=darwin?{pid:95,startedAtEpochSeconds:1792678700}:{pid:95,startTicks:"115"}
    const target={kind:"mux",id:mux,version,os:darwin?"macos":"linux",osVersion:"fixture",outerTerminal:"kitty",mux,config:"/out/mux.conf",permissions:null}
    const outerApp={subject:{...target,kind:"term",id:"kitty",version:"0.49.2",outerTerminal:null,mux:null,config:"--config NONE"},
      rawReplies:{"device.primary-da":"\x1b[?62;52;c","device.xtversion":"kitty(0.49.2)","collector.preflightIdentity":JSON.stringify({...preflight,launchRunId:"a".repeat(32)})},
      provenance:{executable:{path:"/fixture/kitty",sha256:"cd".repeat(32),version:"kitty 0.49.2"},
        sourceArtifact:{url:"https://example.invalid/kitty.tar",sha256:"de".repeat(32)},
        runtime:{imageId:"sha256:"+"ef".repeat(32),imageTarSha256:"12".repeat(32),arch:"amd64",nixLockRevision:"c".repeat(40),sourceRevision:revision,cleanTree:true,suiteHash:hash},
        fixture:{definition:"callbacks",config:"--config NONE",font:"fixture",geometry:"80x24",display:"fixture",gl:"fixture"}}}
    const path=join(process.env.HOME,"runtime.json")
    process.env.TERMINFO_RUNTIME_PROVENANCE=path
    let suppliedTarget=target,hasAttachment=true,hasBinary=true,historyThroughCli=false,verifierCalls=0,custodyFailure,inBatch=false,collectionAttempt,preflightOnly=false
    // 31741 cmux record boundary (@dev/1 peer verdict, F2): the arm's evidence must reach the run the
    // collector persists, so this models the owner's own shape - a live lastRead getter over the last CLI
    // read - and switches arms between collects below.
    const cmuxExecutable="/Applications/cmux.app/Contents/MacOS/cmux"
    const cmuxNonceReceipt=(config)=>JSON.stringify({surface:"surface-uuid-1",ownership:"nonce",markers:null,extras:null,totalLines:41,...config})
    // The owner publishes the last read as facts, never the receipt text: a receipt carries the pane
    // transcript (@cto REVISE 2026-11-13). "grant-only" models a run whose only read was the grant.
    const cmuxFacts=(over)=>({kind:"read",receiptSha256:"cd".repeat(32),receiptLength:120,ownership:"surface",markers:null,extras:1,totalLines:73,screenLines:24,config:{read:"present",sha256:"ef".repeat(32)},...over})
    let cmuxArm,cmuxLast
    const cmuxHistory=()=>cmuxArm==="grant-failed"
      ? {executable:cmuxExecutable,surface:null,grant:"failed",grantRefusal:"cmux-surface-not-owned (reason withheld: names a host path)",grantProof:"cmux-surface-not-owned: cmux CLI /Applications/cmux.app/Contents/MacOS/cmux answered nothing this run may read (exit 1)",lastRead:null}
      : {executable:cmuxExecutable,surface:"surface-uuid-1",grant:"proved",grantRefusal:null,grantProof:cmuxNonceReceipt(cmuxArm==="config-absent"?{config:{read:"absent"}}:{}),
        get lastRead(){return cmuxArm==="grant-only"?cmuxFacts({kind:"grant",ownership:"nonce",extras:2}):(cmuxLast??null)}}
    const verify=async()=>{if(inBatch){verifierCalls++;if(custodyFailure)throw custodyFailure}}
    const write=()=>writeFileSync(path,JSON.stringify({subject:suppliedTarget,outerApp}))
    write()
    mock.module("./packages/terminfo.dev/src/detect.ts",()=>({detectTerminal:()=>({name:preflightOnly?"kitty":mux,version:preflightOnly?"0.49.2":version,os:target.os,osVersion:"fixture"})}))
    mock.module("./packages/terminfo.dev/src/tty.ts",()=>({...tty,withRawMode:async fn=>fn(),drainStdin:async()=>{},
      queryWithSentinelOutcome:async(sequence,pattern)=>{const raw=sequence.includes("[18t")?"\x1b[8;24;80t":preflightOnly?"\x1bP>|kitty(0.49.2)\x1b\\\x1b[?62;52;c":sequence==="\x1b[>c"?"\x1b[>83;"+(darwin?"40003":"40901")+";0c\x1b[?1;2c":mux==="screen"?"\x1b[?1;2c":"\x1bP>|tmux 3.6\x1b\\\x1b[?1;2;4c";return {raw,rawBase64:Buffer.from(raw).toString("base64"),match:pattern.exec(raw),reason:"reply"}}}))
    mock.module("./packages/terminfo.dev/src/owned-terminal.ts",()=>({...owned,createOwnedTerminal:async options=>{
      if(preflightOnly){
        assert.equal(options.darwinPreflight,true)
        return {geometryAtGrant:{status:"measured",rows:24,cols:80},appPid:4242,summary:JSON.stringify({preflightIdentity:{...preflight,launchRunId:"a".repeat(32)}}),readCells:async()=>{throw new Error("No frame requested")},dispose:async()=>{}}
      }
      if(darwin)assert.equal(options.process.asserter,"terminfo-admin")
      else assert.deepEqual(options.linux.executable,{path:"/fixture/kitty",sha256:"cd".repeat(32)})
      const attachment={platform:darwin?"darwin":"linux",mux,captureRunId:options.captureRunId,launchRunId:"a".repeat(32),preflightCollector:preflight,executable:{...(hasBinary?{path:"/fixture/"+mux,sha256:"ab".repeat(32)}:{}),version:darwin?"Screen version 4.00.03 (FAU) 23-Oct-06":version},config:{path:"/out/mux.conf"}}
      return {geometryAtGrant:{status:"measured",rows:24,cols:80},...(darwin?{appPid:4242}:{}),getScrollback:async()=>{cmuxLast=cmuxFacts(cmuxArm==="config-absent"?{config:{read:"absent"}}:{});return {totalLines:24}},summary:JSON.stringify({muxAttachment:attachment}),
        ...(hasAttachment?{muxAttachmentProof:attachment}:{}),
        ...(cmuxArm===undefined?{}:{cmuxHistory:cmuxHistory(),historyReadsThroughCli:true,historyExecutable:{path:cmuxExecutable,sha256:"ab".repeat(32),version:"cmux 0.65.2"}}),
        // 31741 @dev/18: an arm that counts through the terminal's own CLI must never borrow another
        // binary's proof; this flag models that arm with no measured CLI proof.
        ...(historyThroughCli?{historyReadsThroughCli:true}:{}),
        ...(darwin?{textRecipe:"macos-text-cells-v1",readCells:async()=>{throw new Error("This subject-join test does not request a text frame")}}:{}),
        ...(!darwin?{clipboard:{profile:"default",config:"--config NONE",permissions:"fixture",summary:"{}",assertOwned:verify,...(!hasAttachment?{muxAttachmentProof:attachment}:{})}}:{}),dispose:async()=>{}}
    }}))
    if(darwin)mock.module("./packages/terminfo.dev/src/darwin-capture.ts",()=>({createDarwinCapture:async()=>({
      installCensus:{window:{id:791,ownerPid:41,layer:0,bounds:{x:0,y:0,width:120,height:30}},observations:{},ownedWindows:[],takenAt:"2026-12-23T00:00:00.000Z"},
      capture:async()=>{throw new Error("Subject-join fixture requests no pixels")},
      captureRaw:async()=>{throw new Error("Subject-join fixture requests no pixels")}
    })}))
    mock.module("./packages/terminfo.dev/src/probes/unified.ts",()=>({...unified,runProbeBatch:async options=>{
      assert.equal(options.subject.kind,preflightOnly?"term":"mux");assert.equal(options.subject.id,preflightOnly?"kitty":mux)
      // Native SGR attribution needs these facts during callbacks, before the final run subject exists.
      if(!preflightOnly){assert.equal(options.subject.version,version);assert.equal(options.subject.outerTerminal,"kitty")}
      if(!darwin)assert.equal(options.ownedTerminal.clipboard.assertOwned,verify)
      else assert.equal(options.ownedTerminal.clipboard,undefined)
      inBatch=true
      try{if(!darwin)await options.ownedTerminal.clipboard.assertOwned()}finally{inBatch=false}
      // The history probe reads through the owner before the run record exists; a record serialized at
      // grant would carry the grant receipt as its last read (@dev/1 peer verdict, F2).
      if(cmuxArm==="success"||cmuxArm==="config-absent")await options.ownedTerminal.getScrollback()
      // Batch-only coverage cannot see the producer overwrite its persisted collection custody.
      const readDraft=()=>JSON.parse(readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY||join(process.env.HOME,".terminfo-dev","http-responses"),options.captureRunId+".draft.json"),"utf8"))
      collectionAttempt=readDraft().rawReplies["collector.collectionAttempt"]
      const attempt=JSON.parse(collectionAttempt)
      assert.deepEqual(attempt.ids,["device.xtversion"])
      assert.ok(Number.isFinite(Date.parse(attempt.startedAt)))
      assert.equal(attempt.result,"started")
      // #45040: from this moment the wall may fire, so the checkpoint already carries the measured identity
      // the client's finalizer needs; without it the cut-off run cannot be labelled and is discarded.
      const checkpoint=readDraft()
      assert.equal(checkpoint.identity,"unverified")
      assert.deepEqual(checkpoint.origin,{kind:"collector"})
      assert.ok(Number.isFinite(Date.parse(checkpoint.measuredAt)))
      // Every nullable subject key must be present, or the retained cut-off run cannot be placed.
      assert.deepEqual(Object.keys(checkpoint.subject).sort(),["config","id","kind","mux","os","osVersion","outerTerminal","permissions","version"])
      const batch={results:options.draft.results,rawReplies:{"fixture.reply":"batch-reply"},observations:[],assertions:[],notTested:[],ungradedDiagnostics:{},suiteComplete:false,screenshotRefs:[],textSnapshotRefs:[]}
      options.onCheckpoint(batch)
      assert.equal(readDraft().rawReplies["collector.collectionAttempt"],collectionAttempt)
      assert.equal(readDraft().rawReplies["fixture.reply"],"batch-reply")
      return batch
    }}))
    const {collectProbeRun}=await import("./packages/terminfo.dev/src/serve.ts")
    if(darwin)process.env.TERMINFO_CAPTURE_DIRECTORY=join(process.env.HOME,"capture")
    const collect=()=>collectProbeRun({ids:["device.xtversion"],...(darwin?{processOwner:{asserter:"terminfo-admin",launchRunId:"a".repeat(32),workerPid:process.pid,provider:"cli-process",ownerPid:123,executablePath:"/fixture/kitty",basis:{kind:"marker",marker:{flag:"--run",value:"a".repeat(32)}},tty:"/dev/ttys000",intendedVersion:"0.49.2"}}:{})})
    const run=await collect()
    const {decodeCollectorDraft}=await import("./packages/run-parser/src/index.ts")
    assert.equal(decodeCollectorDraft("owned-history fixture",JSON.stringify(run),globalThis.__TERMINFO_BUNDLED_SUITE__.manifest,revision).kind,"captured")
    assert.equal(run.identity,"unverified","placement owns verification; binary proof stays in raw replies")
    assert.deepEqual(JSON.parse(run.rawReplies["collector.historyIdentityCheck"]).executable,{path:"/fixture/"+mux,sha256:"ab".repeat(32),version:darwin?"Screen version 4.00.03 (FAU) 23-Oct-06":version})
    assert.deepEqual(JSON.parse(run.rawReplies["collector.collectionAttempt"]),{...JSON.parse(collectionAttempt),result:"completed"})
    assert.equal(run.rawReplies["fixture.reply"],"batch-reply")
    assert.equal(run.rawReplies["collector.cmuxHistory"],undefined,"a run with no cmux arm writes no history evidence")
    if(!darwin){
    assert.equal(verifierCalls,1)
    custodyFailure=new Error("fixture mux custody revoked at batch")
    await assert.rejects(collect(),error=>error===custodyFailure)
    assert.equal(verifierCalls,2)
    custodyFailure=undefined
    }
    hasBinary=false
    const unverified=await collect()
    assert.equal(unverified.identity,"unverified")
    assert.match(JSON.parse(unverified.rawReplies["collector.historyIdentityCheck"]).reason,/binary path, sha256 and version unavailable/)
    hasBinary=true
    historyThroughCli=true
    const cliArm=await collect()
    const cliCheck=JSON.parse(cliArm.rawReplies["collector.historyIdentityCheck"])
    assert.equal(cliCheck.executable,undefined,"a CLI arm never names the mux or provenance binary")
    assert.match(cliCheck.reason,/CLI proof unmeasured/)
    historyThroughCli=false
    assert.deepEqual(run.subject,target)
    assert.deepEqual(run.outerApp,outerApp)
    assert.equal(run.provenance,undefined)
    assert.equal(JSON.parse(run.rawReplies["collector.terminalOwnership"]).muxAttachment.captureRunId,run.runId)
    suppliedTarget={...target,config:"/foreign.conf"};write()
    await assert.rejects(collect(),/mux.*attachment|attachment.*mux/i)
    suppliedTarget=target;hasAttachment=false;write()
    await assert.rejects(collect(),/mux.*attachment|attachment.*mux/i)
    hasAttachment=true
    suppliedTarget={...target,version:"foreign"};write()
    await assert.rejects(collect(),/mux.*attachment|attachment.*mux/i)
    suppliedTarget=target
    outerApp.rawReplies["collector.preflightIdentity"]=JSON.stringify({...preflight,pid:96,launchRunId:"a".repeat(32)});write()
    await assert.rejects(collect(),/preflight.*attachment/i)
    if(darwin){
      preflightOnly=true;writeFileSync(path,JSON.stringify(outerApp.provenance))
      const outer=await collect()
      assert.equal(decodeCollectorDraft("outer terminal fixture",JSON.stringify(outer),manifest,revision).kind,"captured")
      assert.deepEqual(JSON.parse(outer.rawReplies["collector.preflightIdentity"]),{...preflight,launchRunId:"a".repeat(32)})
      // F2: collect through serve.ts's own record construction and read what the collector persists, so
      // deleting the assignment at serve.ts:1319 fails here instead of leaving a helper test green.
      preflightOnly=false;outerApp.rawReplies["collector.preflightIdentity"]=JSON.stringify({...preflight,launchRunId:"a".repeat(32)});write()
      cmuxArm="success"
      const cmuxRecord=JSON.parse((await collect()).rawReplies["collector.cmuxHistory"])
      assert.equal(cmuxRecord.executable,"cmux","the record names the executable by basename, never the host path")
      assert.equal(JSON.stringify(cmuxRecord).includes("/Applications/"),false,"no host path reaches the record")
      assert.equal(JSON.stringify(cmuxRecord).includes("/"),false,"no path separator reaches the record at all")
      assert.equal(cmuxRecord.surface,"cmux")
      assert.equal(cmuxRecord.pane,"surface-uuid-1")
      assert.equal(cmuxRecord.grant,"proved","the grant's outcome is recorded as a status")
      assert.equal(cmuxRecord.nativeEditorFields.status,"inapplicable")
      assert.match(cmuxRecord.nativeEditorFields.reason,/name.*processId.*shellIntegration.cwd/)
      assert.equal("grantProof" in cmuxRecord,false,"the grant proof stays out of the record")
      assert.equal("grantRefusal" in cmuxRecord,false,"a proved grant has no refusal to record")
      assert.equal(cmuxRecord.lastRead.kind,"read","the record carries the read that happened, not the grant")
      assert.equal(cmuxRecord.lastRead.ownership,"surface")
      assert.equal(cmuxRecord.lastRead.totalLines,73)
      assert.equal(typeof cmuxRecord.lastRead,"object","the last read is facts, never the receipt text")
      cmuxArm="grant-only";cmuxLast=undefined
      const grantOnlyRecord=JSON.parse((await collect()).rawReplies["collector.cmuxHistory"])
      assert.equal(grantOnlyRecord.lastRead.kind,"grant","a run with no later read shows the grant read, not nothing")
      assert.equal(grantOnlyRecord.lastRead.extras,2,"extras is published as a count")
      assert.equal(JSON.stringify(grantOnlyRecord).includes("/"),false,"the grant receipt never reaches the record")
      cmuxArm="grant-failed";cmuxLast=undefined
      const failedRecord=JSON.parse((await collect()).rawReplies["collector.cmuxHistory"])
      assert.equal(failedRecord.pane,null)
      assert.equal(failedRecord.grant,"failed")
      assert.equal(failedRecord.grantRefusal,"cmux-surface-not-owned (reason withheld: names a host path)","a failed grant keeps its code and withholds a reason that names a path")
      assert.equal(JSON.stringify(failedRecord).includes("/"),false,"the withheld reason's path stays out")
      assert.equal(failedRecord.lastRead,null,"a failed grant has no read to show")
      assert.equal("grantProof" in failedRecord,false)
      cmuxArm="config-absent";cmuxLast=undefined
      const absentRecord=JSON.parse((await collect()).rawReplies["collector.cmuxHistory"])
      assert.equal(absentRecord.grant,"proved","a launch with no config still shows the grant's outcome")
      assert.equal(absentRecord.lastRead.ownership,"surface")
      assert.equal(absentRecord.lastRead.config.read,"absent","a launch with no config keeps the absence in the record")
      cmuxArm=undefined
    }
  `,
      ],
      {
        cwd: packageRoot,
        encoding: "utf8",
        timeout: 15000,
        env: {
          ...process.env,
          HOME: home,
          TERMINFO_TEST_MUX: mux,
          TERMINFO_CAPTURE_DIRECTORY: "",
          TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: mux === "darwin-screen" ? "" : "fixture-receipt",
          TERMINFO_DISPOSABLE_RECEIPT: "",
          // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
          TERMINFO_DARWIN_INPUT_HELPER: "",
        },
      },
    )
    expect(result.error, result.stderr).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
  },
  // Child limit below the outer test, so a slow child leaves its result (default 5s outer timed out at load 100, 2026-12-09).
  30_000,
)

// AC1/AC3: the existing capture journeys cannot detect an empty request doing TTY work,
// lost intent before a prerequisite refusal, or cancellation being reported as cell failures.
it.each(["empty", "prerequisite", "completed", "cancelled", "failed", "unknown"])(
  "retains native selection and typed %s outcome through its existing draft custody",
  (mode) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-selection-"))
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        String.raw`
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      import { readFileSync } from "node:fs"
      import { join } from "node:path"
      const mode = process.env.NATIVE_ATTEMPT_FIXTURE
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const actualBatch = unified.runProbeBatch
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const hash = "a".repeat(12), revision = "b".repeat(40)
      const ids = mode === "empty" ? [] : mode === "unknown" ? ["missing.probe"] : ["device.xtversion"]
      const runId = "selected-" + mode
      let detected = 0, raw = 0, batches = 0, owners = 0, unselectedRows
      const original = new Error("fixture " + mode + " diagnostic")
      if (mode === "cancelled") original.name = "AbortError"
      globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: {
        schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd()+"/content")).sort(),
        probeHash: hash, probes: { term: unified.ALL_PROBES.map(probe=>probe.id).sort(), lib: [], mux: [] }
      }, collectorRevision: revision }
      const readDraft = () => JSON.parse(readFileSync(join(process.env.HOME,".terminfo-dev","http-responses",runId+".draft.json"),"utf8"))
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({ detectTerminal: () => {
        detected++
        if (mode !== "empty") assert.equal(readDraft().rawReplies["collector.selection"], JSON.stringify({ ids }))
        unselectedRows = readDraft().results.filter(row=>!ids.includes(row.featureId))
        if (mode === "prerequisite") throw original
        return { name: "kitty", version: "0.49.2", os: "linux", osVersion: "fixture" }
      }}))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        createOwnedTerminal: async () => { owners++; throw new Error("unexpected owner dispatch") }
      }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async callback => {
          raw++
          if (mode === "cancelled" || mode === "failed") throw original
          return callback()
        }, drainStdin: async () => {}
      }))
      mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({ ...unified,
        runProbeBatch: async options => {
          batches++
          assert.deepEqual(options.ids, ids)
          if (mode === "unknown") return actualBatch(options)
          return { results: options.draft.results, rawReplies: { "device.xtversion": "kitty(0.49.2)" },
            observations: [], assertions: [], screenshotRefs: [], ungradedDiagnostics: {}, suiteComplete: false }
        }
      }))
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      if (["prerequisite", "cancelled", "failed"].includes(mode)) {
        await assert.rejects(collectProbeRun({ ids, captureRunId: runId }), error => error === original)
      } else if (mode === "unknown") {
        await assert.rejects(collectProbeRun({ ids, captureRunId: runId }), /Unknown or inapplicable app probe missing.probe/)
      } else {
        const run = await collectProbeRun({ ids, captureRunId: runId })
        if (mode === "empty") {
          assert.equal(detected, 0); assert.equal(raw, 0); assert.equal(batches, 0); assert.equal(owners, 0)
          for (const key of ["subject", "identity", "measuredAt", "origin"]) assert.equal(Object.hasOwn(run,key),false,key)
        }
      }
      const draft = readDraft()
      assert.equal(draft.runId, runId); assert.equal(draft.probeHash, hash); assert.equal(draft.sourceRevision, revision)
      assert.deepEqual(JSON.parse(draft.rawReplies["collector.selection"]), { ids })
      const attempt = JSON.parse(draft.rawReplies["collector.collectionAttempt"])
      const expected = mode === "prerequisite" || mode === "unknown" ? "failed" : mode
      assert.equal(attempt.result, expected); assert.deepEqual(attempt.ids, ids)
      if (mode === "empty" || mode === "prerequisite") assert.equal(Object.hasOwn(attempt,"startedAt"),false)
      else assert.ok(Number.isFinite(Date.parse(attempt.startedAt)))
      if (["prerequisite", "cancelled", "failed"].includes(mode)) assert.equal(attempt.error, original.message)
      assert.equal(draft.results.length, globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length)
      for (const row of draft.results.filter(row=>!ids.includes(row.featureId))) {
        assert.equal(row.status,"probe-todo"); assert.equal(row.attempt.scope,"none")

      }
      if (unselectedRows) assert.deepEqual(draft.results.filter(row=>!ids.includes(row.featureId)), unselectedRows)
      if (mode === "empty" || mode === "cancelled" || mode === "prerequisite") {
        assert.ok(draft.results.every(row=>row.attempt.scope==="none"))
      }
    `,
      ],
      {
        cwd: packageRoot,
        encoding: "utf8",
        timeout: 10_000,
        env: {
          ...process.env,
          HOME: home,
          NATIVE_ATTEMPT_FIXTURE: mode,
          TERMINFO_CAPTURE_DIRECTORY: "",
          TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
          TERMINFO_DISPOSABLE_RECEIPT: "",
          // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
          TERMINFO_DARWIN_INPUT_HELPER: "",
          TERMINFO_RUNTIME_PROVENANCE: "",
          TERMINFO_TARGET_ID: "",
          TERMINFO_TARGET_VERSION: "",
        },
      },
    )
    expect(result.status, result.stderr).toBe(0)
  },
)

it.each([
  "absent",
  "failed to load",
  "inconclusive",
  "source-capable",
  "qualified Alacritty",
  "qualified xterm",
  "Alacritty missing family",
])("retains %s font proof and its named TODO reason in final Linux visual evidence", (proofState) => {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-linux-origin-"))
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      String.raw`
    import { mock } from "bun:test"
    import assert from "node:assert/strict"
    import { readFileSync, writeFileSync } from "node:fs"
    import { join } from "node:path"
    import { createHash } from "node:crypto"
    Object.defineProperty(process, "platform", { value: "linux" })
    const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
    const tty = await import("./packages/terminfo.dev/src/tty.ts")
    const linux = await import("./packages/terminfo.dev/src/linux-capture.ts")
    const hash = "a".repeat(12), revision = "b".repeat(40)
    const pixelGeometry = { cellWidth: 9, cellHeight: 22, textWidth: 720, textHeight: 528 }
    const measured = { origin: { x: 13, y: 57 }, pixelGeometry, basis: "fixture complete raster" }
    const decoded = { width: 800, height: 600, rgba: Buffer.alloc(800 * 600 * 4) }
    const raw = { frame: { role: "control", ref: "sha256:" + "c".repeat(64), sourceRef: "sha256:" + "d".repeat(64),
      capturedAt: 1, label: "origin witness" }, trace: { captureCommand: "fixture raw capture" } }
    const digest = seed => createHash("sha256").update(seed).digest("hex")
    // Synthetic receipt bytes exercise custody, not a claim about installed fonts or HarfBuzz.
    const fixtureCase = process.env.FONT_CONTROL_PROOF_STATE
    const xterm = fixtureCase === "qualified xterm"
    const alacritty = fixtureCase === "qualified Alacritty" || fixtureCase === "Alacritty missing family"
    const [app, version] = alacritty ? ["alacritty", "0.17.0"] : xterm ? ["xterm", "414"] : ["kitty", "0.49.2"]
    const proofState = alacritty || xterm ? "source-capable" : fixtureCase
    const fontReceipt = proofState === "absent" ? "DejaVu Sans Mono | /fixture/dejavu.ttf" : JSON.stringify({
      fixture: "synthetic font-source receipt", proofState, reason: "synthetic source-control state",
      requestedFamily: "JetBrains Mono", face: "/fixture/JetBrainsMono-Regular.ttf",
      sample: "!= -> => <= ==", launch: { path: "/fixture/mono.ttf", matched: "/fixture/mono.ttf",
        args: fixtureCase === "Alacritty missing family" ? [] : xterm ? ["-fa", "JetBrains Mono"]
          : ["--option", 'font.normal.family="JetBrains Mono"'] },
      source: { path: "/fixture/JetBrainsMono-Regular.ttf", sha256: digest("fixture font bytes") },
      usualMono: { family: "DejaVu Sans Mono", path: "/fixture/DejaVuSansMono.ttf" },
      harfbuzz: { version: "fixture", text: "!= -> => <= ==", featuresOn: "liga=1,calt=1",
        featuresOff: "liga=0,calt=0", on: "fixture substituted clusters", off: "fixture separate clusters" } })
    const fontKey = "collector.fontSource", visualId = "extensions.font-ligatures"
    const provenance = { executable: { path: "/fixture/" + app, sha256: digest("fixture executable"), version: app + " " + version },
      sourceArtifact: { url: "https://example.invalid/kitty.tar", sha256: digest("fixture source artifact") },
      runtime: { imageId: "sha256:" + digest("fixture image"), imageTarSha256: digest("fixture image tar"), arch: "amd64",
        nixLockRevision: "2".repeat(40), sourceRevision: revision, cleanTree: true, suiteHash: hash },
      fixture: { definition: "fixture", config: "--config NONE", font: fontReceipt, geometry: "80x24", display: "fixture", gl: "fixture" } }
    writeFileSync(process.env.TERMINFO_RUNTIME_PROVENANCE, JSON.stringify(provenance))
    globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: { schemaVersion: 4,
      catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
      probeHash: hash, probes: { term: unified.ALL_PROBES.map(probe => probe.id).sort(), mux: [], lib: [] }
    }, collectorRevision: revision }
    let calibrations = 0, rawCaptures = 0, source, calibrationFailure
    const checkpoints = [
      { featureId: visualId, role: "control", label: "spaced operator control", cells: { top: 1, left: 1, bottom: 1, right: 1 }, pixelGeometry },
      { featureId: visualId, role: "target", label: "contiguous operator target", cells: { top: 24, left: 80, bottom: 24, right: 80 }, pixelGeometry }
    ]
    const capturedCheckpoints = []
    mock.module("./packages/terminfo.dev/src/detect.ts", () => ({ detectTerminal: () => ({
      name: app, version, os: "linux", osVersion: "fixture"
    }) }))
    mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
      withRawMode: async callback => callback(), drainStdin: async () => {},
      queryWithSentinelOutcome: async (sequence, pattern) => {
        const reply = sequence === "\x1b[16t" ? "\x1b[6;22;9t"
          : sequence === "\x1b[14t" ? "\x1b[4;528;720t"
          : sequence === "\x1b[18t" ? "\x1b[8;24;80t" : "\x1bP>|" + app + "(" + version + ")\x1b\\"
        return { raw: reply, rawBase64: Buffer.from(reply).toString("base64"), match: pattern.exec(reply), reason: "reply" }
      }
    }))
    let declaredResizeHook
    const declareWindowSize = () => {}
    mock.module("./packages/terminfo.dev/src/linux-input.ts", () => ({ createLinuxInput: async (_executable, options) => {
      declaredResizeHook = options?.onResizeWindow
      return undefined
    } }))
    mock.module("./packages/terminfo.dev/src/linux-capture.ts", () => ({ ...linux, createLinuxCapture: async (directory, executable) => {
      assert.equal(directory, process.env.TERMINFO_CAPTURE_DIRECTORY)
      assert.deepEqual(executable, { path: provenance.executable.path, sha256: provenance.executable.sha256 })
      return {
        declareWindowSize,
        captureRaw: async (checkpoint) => {
          rawCaptures++
          assert.match(checkpoint.featureId, /^collector\.captureCalibration(?:\.renewal\.\d+)?$/)
          assert.equal(checkpoint.role, "control")
          assert.equal(checkpoint.label, "origin witness")
          return { result: raw, decoded }
        },
        capture: async (checkpoint, origin) => {
          assert.equal(calibrationFailure, undefined, "graded captures require successful current calibration")
          assert.ok(grantedReadings.includes(origin), "every graded capture receives a reading this run installed")
          assert.strictEqual(origin.pixelGeometry, pixelGeometry)
          capturedCheckpoints.push(checkpoint)
          return { frame: { role: checkpoint.role, label: checkpoint.label, capturedAt: 2,
            ref: "sha256:" + (capturedCheckpoints.length === 1 ? "a" : "b").repeat(64) }, trace: {} }
        }
      }
    } }))
    // Same cell and text dimensions every time, distinct origins: the shape a block terminal makes
    // when it re-lays-out its text area by whole rows, which dimensions alone cannot tell apart.
    const grantedReadings: Array<typeof measured> = []
    const readingAt = index => {
      const stable = { ...measured, origin: { x: 13, y: 57 + (index - 1) * 540 } }
      grantedReadings.push(stable)
      return stable
    }
    mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async options => {
      calibrations++
      if (calibrations === 1) {
        assert.strictEqual(options.ctx, source)
        assert.equal(capturedCheckpoints.length, 0, "initial calibration precedes probe captures")
      }
      if (calibrationFailure) throw calibrationFailure
      assert.strictEqual(await options.captureRaw("origin witness", Date.now() + 1000), decoded)
      // Numbered by SUCCESSFUL installs, so a refused attempt does not consume an origin and the
      // fixture's y values stay one whole-row step apart regardless of how many attempts failed.
      return readingAt(grantedReadings.length + 1)
    } }))
    mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({ ...unified, runProbeBatch: async options => {
      assert.equal(options.qualifiedLigatureFont, fixtureCase === "qualified Alacritty"
        ? "JetBrains Mono (" + digest("fixture font bytes") + ")" : undefined)
      assert.equal(options.linuxLigatureFont?.family, xterm ? "JetBrains Mono" : undefined)
      assert.equal(typeof options.linuxLigatureFont?.verify, xterm ? "function" : "undefined")
      assert.equal(typeof options.prepareCapture, "function", "Linux serve installation must prepare capture before probe callbacks")
      source = { kind: "live", rows: 24, cols: 80 }
      const retained = []
      await assert.rejects(
        () => options.capture(checkpoints[0]),
        { name: "UndeclaredTerminalGeometry", message: "Linux capture calibration refused: no witnessed text-area origin is available" }
      )
      await options.prepareCapture({ source, featureId: "collector.captureCalibration", recordCapture: result => retained.push(result) })
      assert.equal(calibrations, 1)
      assert.strictEqual(source.captureGeometry.geometry, pixelGeometry)
      // 33774: the origin is askable again, so a row whose own frame writes RIS can be measured
      // instead of refused as a moved window. Calibration paints the grid, so the probe re-writes
      // its frame after the renewal — both halves are asserted on the probe side.
      assert.equal(typeof source.renewCaptureGeometry, "function", "a RIS row can ask for the origin again")
      assert.deepEqual(retained, [raw], "raw calibration evidence reaches batch retention")
      await assert.rejects(
        () => options.capture({ ...checkpoints[0], pixelGeometry: { ...pixelGeometry, textWidth: pixelGeometry.textWidth - pixelGeometry.cellWidth } }),
        { name: "UndeclaredTerminalGeometry", message: "Linux capture calibration refused: terminal pixel geometry changed after origin calibration" }
      )
      const visualFrames = []
      for (const checkpoint of checkpoints) visualFrames.push((await options.capture(checkpoint)).frame)
      assert.deepEqual(capturedCheckpoints, checkpoints)
      assert.equal(calibrations, 1, "later checkpoints must reuse the batch measurement")
      // 34306 AC1: the renewal is recorded with the row that asked and both origins, so a later row
      // is never left standing on an origin the artifact does not name. Asked after the retention
      // assertion so this fixture keeps proving one install retained exactly one raw frame.
      const renewed = await source.renewCaptureGeometry("reset.sgr-0")
      assert.deepEqual(renewed.geometry, pixelGeometry)
      // Initial failure tests create a new adapter per run. Only re-entry on this same
      // adapter exposes a stale closure error blocking capture after successful renewal.
      if (proofState === "source-capable") {
        const renewalSource = { kind: "live", rows: 24, cols: 80 }
        calibrationFailure = Object.assign(new Error("renewal fixture refused"), { name: "CaptureCalibrationRefused" })
        await options.prepareCapture({ source: renewalSource, featureId: "collector.captureCalibration.renewal.1", row: "sgr.bg.default", recordCapture: () => {} })
        assert.equal(renewalSource.captureGeometry, undefined)
        assert.equal(renewalSource.captureGeometryRefusal, "renewal fixture refused")
        await assert.rejects(() => options.capture(checkpoints[0]), error => error === calibrationFailure)
        calibrationFailure = undefined
        await options.prepareCapture({ source: renewalSource, featureId: "collector.captureCalibration.renewal.2", row: "sgr.bg.default", recordCapture: () => {} })
        assert.equal(renewalSource.captureGeometryRefusal, undefined, "successful renewal clears its prior refusal")
        assert.strictEqual(renewalSource.captureGeometry.geometry, pixelGeometry)
        await renewalSource.renewCaptureGeometry("editing.delete-chars")
        await options.capture(checkpoints[0])
      }
      const results = options.draft.results.map(row => row.featureId !== visualId ? row : {
        ...row, status: "probe-todo", assertionType: "screenshot", criterionBranch: "visual-review",
        rawReplyRef: visualId, frames: visualFrames,
        tests: [{ id: "capture", status: "supported", attempt: { scope: "probe", startedAt: new Date().toISOString() } },
          { id: "review", status: "probe-todo", attempt: { scope: "none" }, reason: "Valid fixture control and target capture; required visual review pending" }]
      })
      // The mock supplies visual capture output only. Production must retain provenance.font itself.
      const batch = { results, rawReplies: { [visualId]: JSON.stringify({ captures: visualFrames }), "collector.captureCalibration.trace": JSON.stringify({ captures: retained }) },
        observations: [], assertions: [], screenshotRefs: retained.map(result => result.frame.ref), ungradedDiagnostics: {}, suiteComplete: false }
      options.onCheckpoint(batch)
      const persisted = JSON.parse(readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, options.captureRunId + ".draft.json"), "utf8"))
      assert.deepEqual(persisted.screenshotRefs, [raw.frame.ref, raw.frame.ref])
      assert.deepEqual(JSON.parse(persisted.rawReplies["collector.captureCalibration.trace"]).captures, [raw, raw])
      return batch
    } }))
    const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
    const run = await collectProbeRun({ ids: [visualId] })
    assert.strictEqual(declaredResizeHook, declareWindowSize, "serve.ts wires Linux capture resize declaration into createLinuxInput")
    assert.equal(calibrations, proofState === "source-capable" ? 5 : 2)
    assert.equal(rawCaptures, proofState === "source-capable" ? 4 : 2)
    // The renewal re-runs the fixture capture under the same frame, so its evidence is retained twice.
    assert.deepEqual(run.screenshotRefs, [raw.frame.ref, raw.frame.ref])
    // 34306 AC1: the published fact states each renewal — the row and both origins — so no grade
    // stands on an origin the run does not name.
    // 34306 AC1: every renewal the run asked for, in the order it happened. The first one is asked
    // before the refused preparation below, and the old code lost it when that refusal replaced the
    // calibration fact; it must survive, not just the last renewal of the run.
    // The second entry is the row that asked through the preparation production itself uses, and it
    // must survive the refused attempt before it (from is the origin the last successful install left).
    // Dimensions never move here; only the measured y does, by whole rows. So every entry below is
    // unreadable from from/to alone and readable exactly once fromOrigin/toOrigin is present.
    const at = y => ({ x: 13, y })
    const expectedRenewals = proofState === "source-capable"
      ? [
          { row: "reset.sgr-0", from: pixelGeometry, fromOrigin: at(57), to: pixelGeometry, toOrigin: at(597) },
          { row: "sgr.bg.default", from: pixelGeometry, fromOrigin: at(597), to: pixelGeometry, toOrigin: at(1137) },
          { row: "editing.delete-chars", from: pixelGeometry, fromOrigin: at(1137), to: pixelGeometry, toOrigin: at(1677) },
        ]
      : [{ row: "reset.sgr-0", from: pixelGeometry, fromOrigin: at(57), to: pixelGeometry, toOrigin: at(597) }]
    assert.deepEqual(JSON.parse(run.rawReplies["collector.captureCalibration"]).renewals, expectedRenewals)
    // #30932 S1: the fact names the origin of its own installation and, frozen, the run's first one;
    // an in-row renewal moves neither. The pre-flight ran once, through the recorder, under its own key,
    // and each reply keeps the query layer's own match.
    const fact = JSON.parse(run.rawReplies["collector.captureCalibration"])
    assert.deepEqual(fact.initialOrigin, at(57))
    assert.deepEqual(fact.origin, proofState === "source-capable" ? at(1137) : at(57))
    assert.equal(fact.preflight, "collector.captureCalibration.preflight.callLog")
    assert.ok(fact.queries.length > 0)
    for (const query of fact.queries) assert.ok(Array.isArray(query.match), query.sequence + " keeps its match")
    const { readCallLog } = await import("viprobe")
    readCallLog(JSON.parse(run.rawReplies["collector.captureCalibration.preflight.callLog"]))
    assert.deepEqual(JSON.parse(run.rawReplies["collector.captureCalibration.trace"]).captures, [raw, raw])
    const persisted = JSON.parse(readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, run.runId + ".draft.json"), "utf8"))
    assert.deepEqual(JSON.parse(persisted.rawReplies["collector.captureCalibration"]).renewals,
      expectedRenewals, "the checkpoint carries the same renewal record as the final run")
    assert.deepEqual(persisted.screenshotRefs, [raw.frame.ref, raw.frame.ref])
    assert.deepEqual(JSON.parse(persisted.rawReplies["collector.captureCalibration.trace"]).captures, [raw, raw])
    // The stored criterion reference must resolve to the exact retained font receipt.
    assert.equal(run.rawReplies[fontKey], fontReceipt, "validated font-source receipt retained in final raw evidence")
    assert.equal(persisted.rawReplies[fontKey], fontReceipt, "final checkpoint retains identical receipt bytes")
    for (const captured of [run, persisted]) {
      const row = captured.results.find(row => row.featureId === visualId)
      assert.equal(row.status, "probe-todo", "fixture source receipt does not grade the visual result")
      assert.ok(row.reason.includes("#32062 font control") && row.reason.includes(proofState),
        "cell TODO names its control gap and actual proof state")
      assert.equal(row.tests.find(test => test.id === "review").reason, row.reason,
        "review TODO and cell expose the same source-control state")
      assert.equal(row.rawReplyRef, visualId, "retain the probe's own capture trace")
      assert.equal(row.tests.find(test => test.id === "review").rawReplyRef, fontKey,
        "existing review-test reference explicitly binds font-source receipt")
      assert.equal(captured.rawReplies[row.tests.find(test => test.id === "review").rawReplyRef], fontReceipt,
        "the criterion's retained source reference resolves to the exact measured receipt")
    }
  `,
    ],
    {
      cwd: packageRoot,
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        FONT_CONTROL_PROOF_STATE: proofState,
        HOME: home,
        TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
        TERMINFO_RUNTIME_PROVENANCE: join(home, "runtime.json"),
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        TERMINFO_DISPOSABLE_RECEIPT: "",
        // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_TARGET_ID: "",
        TERMINFO_TARGET_VERSION: "",
      },
    },
  )
  expect(result.error, result.stderr).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
})

// #34932 (@cto 34932-reverse-seam-ruling-2325 items 1, 3, 4, 6): the preparation input carries a row's
// declared screen mode to calibration, a read under the mode selects the witnessed reverse classes or fails
// by name, an undeclared read keeps the normal ones, and a renewal never leaves a previous origin's witness.
it("selects a witnessed reverse screen per read and drops it on preparation and renewal", () => {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-reverse-seam-"))
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      String.raw`
    import { mock } from "bun:test"
    import assert from "node:assert/strict"
    import { readFileSync, writeFileSync } from "node:fs"
    import { join } from "node:path"
    import { createHash } from "node:crypto"
    Object.defineProperty(process, "platform", { value: "linux" })
    const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
    const tty = await import("./packages/terminfo.dev/src/tty.ts")
    const linux = await import("./packages/terminfo.dev/src/linux-capture.ts")
    const hash = "a".repeat(12), revision = "b".repeat(40)
    const pixelGeometry = { cellWidth: 9, cellHeight: 22, textWidth: 720, textHeight: 528 }
    const measured = { origin: { x: 13, y: 57 }, pixelGeometry, basis: "fixture complete raster" }
    const decoded = { width: 800, height: 600, rgba: Buffer.alloc(800 * 600 * 4) }
    const raw = { frame: { role: "control", ref: "sha256:" + "c".repeat(64), sourceRef: "sha256:" + "d".repeat(64),
      capturedAt: 1, label: "origin witness" }, trace: { captureCommand: "fixture raw capture" } }
    const digest = seed => createHash("sha256").update(seed).digest("hex")
    // Synthetic receipt bytes exercise custody, not a claim about installed fonts or HarfBuzz.
    const proofState = process.env.FONT_CONTROL_PROOF_STATE
    const fontReceipt = proofState === "absent" ? "DejaVu Sans Mono | /fixture/dejavu.ttf" : JSON.stringify({
      fixture: "synthetic font-source receipt", proofState, reason: "synthetic source-control state",
      requestedFamily: "JetBrains Mono", face: "/fixture/JetBrainsMono-Regular.ttf",
      source: { path: "/fixture/JetBrainsMono-Regular.ttf", sha256: digest("fixture font bytes") },
      usualMono: { family: "DejaVu Sans Mono", path: "/fixture/DejaVuSansMono.ttf" },
      harfbuzz: { version: "fixture", text: "!= -> => <= ==", featuresOn: "liga=1,calt=1",
        featuresOff: "liga=0,calt=0", on: "fixture substituted clusters", off: "fixture separate clusters" } })
    const fontKey = "collector.fontSource", visualId = "extensions.font-ligatures"
    const provenance = { executable: { path: "/fixture/kitty", sha256: digest("fixture executable"), version: "kitty 0.49.2" },
      sourceArtifact: { url: "https://example.invalid/kitty.tar", sha256: digest("fixture source artifact") },
      runtime: { imageId: "sha256:" + digest("fixture image"), imageTarSha256: digest("fixture image tar"), arch: "amd64",
        nixLockRevision: "2".repeat(40), sourceRevision: revision, cleanTree: true, suiteHash: hash },
      fixture: { definition: "fixture", config: "--config NONE", font: fontReceipt, geometry: "80x24", display: "fixture", gl: "fixture" } }
    writeFileSync(process.env.TERMINFO_RUNTIME_PROVENANCE, JSON.stringify(provenance))
    globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: { schemaVersion: 4,
      catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
      probeHash: hash, probes: { term: unified.ALL_PROBES.map(probe => probe.id).sort(), mux: [], lib: [] }
    }, collectorRevision: revision }
    let calibrations = 0, rawCaptures = 0, source, calibrationFailure
    const checkpoints = [
      { featureId: visualId, role: "control", label: "spaced operator control", cells: { top: 1, left: 1, bottom: 1, right: 1 }, pixelGeometry },
      { featureId: visualId, role: "target", label: "contiguous operator target", cells: { top: 24, left: 80, bottom: 24, right: 80 }, pixelGeometry }
    ]
    const capturedCheckpoints = []
    mock.module("./packages/terminfo.dev/src/detect.ts", () => ({ detectTerminal: () => ({
      name: "kitty", version: "0.49.2", os: "linux", osVersion: "fixture"
    }) }))
    mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
      withRawMode: async callback => callback(), drainStdin: async () => {},
      queryWithSentinelOutcome: async (sequence, pattern) => {
        const reply = sequence === "\x1b[16t" ? "\x1b[6;22;9t"
          : sequence === "\x1b[14t" ? "\x1b[4;528;720t"
          : sequence === "\x1b[18t" ? "\x1b[8;24;80t" : "\x1bP>|kitty(0.49.2)\x1b\\"
        return { raw: reply, rawBase64: Buffer.from(reply).toString("base64"), match: pattern.exec(reply), reason: "reply" }
      }
    }))
    let declaredResizeHook
    const declareWindowSize = () => {}
    mock.module("./packages/terminfo.dev/src/linux-input.ts", () => ({ createLinuxInput: async (_executable, options) => {
      declaredResizeHook = options?.onResizeWindow
      return undefined
    } }))
    mock.module("./packages/terminfo.dev/src/linux-capture.ts", () => ({ ...linux, createLinuxCapture: async (directory, executable) => {
      assert.equal(directory, process.env.TERMINFO_CAPTURE_DIRECTORY)
      assert.deepEqual(executable, { path: provenance.executable.path, sha256: provenance.executable.sha256 })
      return {
        declareWindowSize,
        captureRaw: async (checkpoint) => {
          rawCaptures++
          assert.match(checkpoint.featureId, /^collector\.captureCalibration(?:\.renewal\.\d+)?$/)
          assert.equal(checkpoint.role, "control")
          assert.equal(checkpoint.label, "origin witness")
          return { result: raw, decoded }
        },
        capture: async (checkpoint, origin) => {
          assert.equal(calibrationFailure, undefined, "graded captures require successful current calibration")
          assert.ok(
            grantedReadings.includes(origin) || origin.screenMode === "alternate-1049",
            "every graded capture receives a reading this run installed",
          )
          assert.strictEqual(origin.pixelGeometry, pixelGeometry)
          capturedCheckpoints.push({ ...checkpoint, origin })
          return { frame: { role: checkpoint.role, label: checkpoint.label, capturedAt: 2,
            ref: "sha256:" + (capturedCheckpoints.length === 1 ? "a" : "b").repeat(64) }, trace: {} }
        }
      }
    } }))
    // Same cell and text dimensions every time, distinct origins: the shape a block terminal makes
    // when it re-lays-out its text area by whole rows, which dimensions alone cannot tell apart.
    const grantedReadings: Array<typeof measured> = []
    const readingAt = index => {
      const stable = { ...measured, origin: { x: 13, y: 57 + (index - 1) * 540 } }
      grantedReadings.push(stable)
      return stable
    }
    // #34932 reverse seam & #37701 alternate screen seam: calibration returns mode witnesses only when asked.
    const calibrationModes = []
    const calibrationScreenModes = []
    let reverseWitness
    let alt1049Witness
    const normalClasses = { background: { anchor: [0, 0, 0], members: new Set([0]) },
      sentinel: { anchor: [255, 0, 255], members: new Set([0xff00ff]) } }
    const reverseClasses = { background: { anchor: [250, 250, 250], members: new Set([0xfafafa]) },
      sentinel: { anchor: [10, 20, 30], members: new Set([0x0a141e]) } }
    const altClasses = { background: { anchor: [12, 12, 12], members: new Set([0x0c0c0c]) },
      sentinel: { anchor: [200, 100, 200], members: new Set([0xc864c8]) } }
    const reverseSentinel = { form: "basic", rgb: [10, 20, 30] }
    const altSentinel = { form: "basic", rgb: [200, 100, 200] }
    mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async options => {
      calibrations++
      calibrationModes.push(options.screenMode)
      calibrationScreenModes.push(options.screenModes)
      if (calibrationFailure) throw calibrationFailure
      assert.strictEqual(await options.captureRaw("origin witness", Date.now() + 1000), decoded)
      const reading = { ...readingAt(grantedReadings.length + 1), paintClasses: normalClasses }
      if (options.screenMode === "reverse" && reverseWitness) reading.reverseScreen = reverseWitness
      if (options.screenModes?.includes("alternate-1049") && alt1049Witness) {
        reading.alternateScreens = { "alternate-1049": alt1049Witness }
      }
      grantedReadings.push(reading)
      return reading
    } }))
    let checked = false
    mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({ ...unified, runProbeBatch: async options => {
      // No cells: the read goes straight to the adapter, whose checkpoint shows the classes this read selected.
      const guarded = { featureId: "modes.reverse-video", role: "target", label: "reverse read", pixelGeometry, layoutGuard: {} }
      const unwitnessed = error => error.name === "CaptureScreenModeUnwitnessed"
      const source = { kind: "live", rows: 24, cols: 80 }
      // A preparation that did not ask for the mode witnesses nothing, so a reverse read fails by name.
      await options.prepareCapture({ source, featureId: "collector.captureCalibration", recordCapture: () => {} })
      assert.deepEqual(calibrationModes, [undefined])
      assert.equal(source.captureGeometry.reverseSentinel, undefined)
      await assert.rejects(() => options.capture({ ...guarded, screenMode: "reverse" }), unwitnessed)
      // Asked and witnessed: the reverse read selects the reverse classes, and the adapter never sees the mode.
      reverseWitness = { status: "witnessed", sentinel: reverseSentinel, paintClasses: reverseClasses }
      await options.prepareCapture({ source, featureId: "collector.captureCalibration.renewal.1",
        row: "modes.reverse-video", screenMode: "reverse", recordCapture: () => {} })
      assert.deepEqual(calibrationModes, [undefined, "reverse"])
      assert.deepEqual(source.captureGeometry.reverseSentinel, reverseSentinel)
      await options.capture({ ...guarded, screenMode: "reverse" })
      assert.equal("screenMode" in capturedCheckpoints.at(-1), false, "frames are unchanged: the adapter never sees the mode")
      assert.strictEqual(capturedCheckpoints.at(-1).layoutGuardBackground, reverseClasses.background.members)
      // An undeclared read on the same calibration keeps the normal classes.
      await options.capture(guarded)
      assert.strictEqual(capturedCheckpoints.at(-1).layoutGuardBackground, normalClasses.background.members)
      // A refused renewal leaves no witness from the previous origin, on the source or for a read.
      calibrationFailure = Object.assign(new Error("renewal fixture refused"), { name: "CaptureCalibrationRefused" })
      await assert.rejects(() => source.renewCaptureGeometry("modes.reverse-video"), error => error === calibrationFailure)
      calibrationFailure = undefined
      assert.equal(source.captureGeometry.reverseSentinel, undefined)
      await assert.rejects(() => options.capture({ ...guarded, screenMode: "reverse" }), unwitnessed)
      // A successful in-row renewal re-measures the normal paint only, so the reverse witness stays
      // explicitly unavailable until the next preparation, while normal reads keep working.
      const renewed = await source.renewCaptureGeometry("reset.sgr-0")
      assert.equal(calibrationModes.at(-1), undefined)
      assert.equal(renewed.reverseSentinel, undefined)
      await assert.rejects(() => options.capture({ ...guarded, screenMode: "reverse" }),
        error => unwitnessed(error) && error.message.includes("not re-witnessed by an in-row renewal (reset.sgr-0)"))
      await options.capture(guarded)
      assert.strictEqual(capturedCheckpoints.at(-1).layoutGuardBackground, normalClasses.background.members)
      // The next preparation, under the declared requirement, witnesses the reverse paint again.
      const renewedClasses = { background: { anchor: [240, 240, 240], members: new Set([0xf0f0f0]) },
        sentinel: reverseClasses.sentinel }
      reverseWitness = { status: "witnessed", sentinel: reverseSentinel, paintClasses: renewedClasses }
      await options.prepareCapture({ source, featureId: "collector.captureCalibration.renewal.2",
        row: "modes.reverse-video", screenMode: "reverse", recordCapture: () => {} })
      assert.equal(calibrationModes.at(-1), "reverse")
      await options.capture({ ...guarded, screenMode: "reverse" })
      assert.strictEqual(capturedCheckpoints.at(-1).layoutGuardBackground, renewedClasses.background.members)
      // A calibration that left the mode unavailable names its reason on the read.
      reverseWitness = { status: "unavailable", reason: "reverse screen mode ignored: fixture" }
      await options.prepareCapture({ source, featureId: "collector.captureCalibration.renewal.3",
        row: "modes.reverse-video", screenMode: "reverse", recordCapture: () => {} })
      await assert.rejects(() => options.capture({ ...guarded, screenMode: "reverse" }),
        error => unwitnessed(error) && error.message.includes("reverse screen mode ignored: fixture"))
      assert.equal(source.captureGeometry.reverseSentinel, undefined)
      // #37701 alternate-1049 screen mode: live calibration installs alternateScreens and routes reads to alt origin/classes.
      const altGuarded = { featureId: "modes.alt-screen.enter", role: "target", label: "alt read", pixelGeometry, layoutGuard: {} }
      await assert.rejects(() => options.capture({ ...altGuarded, screenMode: "alternate-1049" }), unwitnessed)
      alt1049Witness = {
        status: "witnessed",
        origin: { x: 1, y: 36 },
        pixelGeometry,
        sentinel: altSentinel,
        paintClasses: altClasses,
      }
      await options.prepareCapture({ source, featureId: "collector.captureCalibration.renewal.4",
        row: "modes.alt-screen.enter", screenModes: ["alternate-1049"], recordCapture: () => {} })
      assert.deepEqual(calibrationScreenModes.at(-1), ["alternate-1049"])
      assert.deepEqual(source.captureGeometry.alternateScreens?.["alternate-1049"], {
        status: "witnessed",
        sentinel: altSentinel,
        origin: { x: 1, y: 36 },
      })
      await options.capture({ ...altGuarded, screenMode: "alternate-1049" })
      assert.equal("screenMode" in capturedCheckpoints.at(-1), false)
      assert.strictEqual(capturedCheckpoints.at(-1).layoutGuardBackground, altClasses.background.members)
      assert.deepEqual(capturedCheckpoints.at(-1).origin.origin, { x: 1, y: 36 })
      assert.equal(capturedCheckpoints.at(-1).origin.screenMode, "alternate-1049")
      // Renewal clears alternateScreens to unavailable so no stale alt witness survives.
      const altRenewed = await source.renewCaptureGeometry("reset.sgr-0")
      assert.equal(altRenewed.alternateScreens?.["alternate-1049"]?.status, "unavailable")
      await assert.rejects(() => options.capture({ ...altGuarded, screenMode: "alternate-1049" }),
        error => unwitnessed(error) && error.message.includes("not re-witnessed by an in-row renewal (reset.sgr-0)"))
      checked = true
      throw new Error("reverse seam fixture complete")
    } }))
    const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
    await collectProbeRun({ ids: [visualId] }).catch(error => {
      if (!checked) throw error
    })
    assert.equal(checked, true)
  `,
    ],
    {
      cwd: packageRoot,
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        FONT_CONTROL_PROOF_STATE: "absent",
        HOME: home,
        TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
        TERMINFO_RUNTIME_PROVENANCE: join(home, "runtime.json"),
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        TERMINFO_DISPOSABLE_RECEIPT: "",
        // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_TARGET_ID: "",
        TERMINFO_TARGET_VERSION: "",
      },
    },
  )
  expect(result.error, result.stderr).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
})

it("carries acceptedRowMove chooseOrigin within one probe only and resets on probe change, calibrated return, or prepareCapture (#37701)", () => {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-rowmove-"))
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      String.raw`
import { mock } from "bun:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
Object.defineProperty(process, "platform", { value: "linux" })
const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
const tty = await import("./packages/terminfo.dev/src/tty.ts")
const linux = await import("./packages/terminfo.dev/src/linux-capture.ts")
const sentinelRead = await import("./packages/terminfo.dev/src/sentinel-read.ts")
const provenance = {
  executable: { path: "/usr/bin/warp", sha256: "e".repeat(64), version: "warp 0.2026" },
  sourceArtifact: { url: "https://example.invalid/warp.tar", sha256: "f".repeat(64) },
  runtime: {
    imageId: "sha256:" + "1".repeat(64),
    imageTarSha256: "2".repeat(64),
    arch: "amd64",
    nixLockRevision: "3".repeat(40),
    sourceRevision: "b".repeat(40),
    cleanTree: true,
    suiteHash: "a".repeat(12),
  },
  fixture: { definition: "fixture", config: "--config NONE", font: "DejaVu Sans Mono | /fixture/dejavu.ttf", geometry: "123x39", display: "fixture", gl: "fixture" },
}
writeFileSync(process.env.TERMINFO_RUNTIME_PROVENANCE, JSON.stringify(provenance))
globalThis.__TERMINFO_BUNDLED_SUITE__ = {
  manifest: {
    schemaVersion: 4,
    catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
    probeHash: "a".repeat(12),
    probes: { term: unified.ALL_PROBES.map(probe => probe.id).sort(), mux: [], lib: [] },
  },
  collectorRevision: "b".repeat(40),
}
const pixelGeometry = { cellWidth: 8, cellHeight: 16, textWidth: 984, textHeight: 624 }
const calibratedOrigin = { x: 17, y: 46 }
const movedOrigin = { x: 17, y: 606 }
const normalClasses = {
  background: { anchor: [5, 5, 5], members: new Set([0x050505]) },
  sentinel: { anchor: [255, 143, 253], members: new Set([0xff8ffd]) },
}
const decoded = { width: 1024, height: 674, rgba: new Uint8Array(1024 * 674 * 4) }
const raw = { frame: { kind: "pixels", role: "control", label: "raw", capturedAt: 1, ref: "sha256:" + "0".repeat(64) }, trace: {} }
const calls = []
let nextCrop = { origin: calibratedOrigin }
mock.module("./packages/terminfo.dev/src/sentinel-read.ts", () => ({
  ...sentinelRead,
  readThroughSentinel: async (input) => {
    const { label, reading, chooseOrigin, otherBackground } = input
    calls.push({ label, reading, chooseOrigin, otherBackground })
    return {
      frame: {
        kind: "pixels",
        role: "control",
        label: input.label,
        capturedAt: 2,
        ref: "sha256:" + "a".repeat(64),
        cellCrop: {
          origin: nextCrop.origin,
          cell: { width: 8, height: 16 },
          image: { width: 1024, height: 674 },
          ...(nextCrop.acceptedRowMove !== undefined ? { acceptedRowMove: nextCrop.acceptedRowMove } : {}),
        },
      },
      trace: {},
    }
  },
}))
mock.module("./packages/terminfo.dev/src/tty.ts", () => ({
  ...tty,
  withRawMode: async fn => fn(),
  drainStdin: async () => {},
  queryOutcome: async () => ({ reason: "reply", match: ["\x1b[6n", "1", "1"], raw: "\x1b[1;1R", rawBase64: "" }),
  queryWithSentinelOutcome: async () => ({ reason: "sentinel", match: null, raw: "\x1b[?1;2c", rawBase64: "" }),
  withTTYOperation: async fn => fn(),
}))
mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
  detectTerminal: async () => ({ name: "warp", version: "0.2026", os: "linux", osVersion: "6.0" }),
}))
mock.module("./packages/terminfo.dev/src/linux-input.ts", () => ({ createLinuxInput: async () => undefined }))
mock.module("./packages/terminfo.dev/src/linux-capture.ts", () => ({
  ...linux,
  createLinuxCapture: async () => ({
    declareWindowSize: () => {},
    captureRaw: async () => ({ result: raw, decoded }),
    capture: async () => { throw new Error("readThroughSentinel mocked") },
  }),
}))
mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
  calibrateCaptureOrigin: async () => ({
    origin: calibratedOrigin,
    basis: "collector complete witnessed raster",
    basisKind: "calibration witnessed raster",
    pixelGeometry,
    sentinel: { form: "basic", rgb: [255, 143, 253] },
    paintClasses: normalClasses,
  }),
}))
let checked = false
mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({
  ...unified,
  runProbeBatch: async (options) => {
    const source = { kind: "live", rows: 39, cols: 123, write: () => {} }
    await options.prepareCapture({ source, featureId: "collector.captureCalibration", recordCapture: () => {} })
    const read = (featureId, label, extra = {}) =>
      options.capture({
        ...extra,
        featureId,
        role: "control",
        label,
        cells: { top: 1, left: 1, bottom: 1, right: 1 },
        pixelGeometry,
      })
    // 1. A probe that never proved a move gets no chooseOrigin.
    nextCrop = { origin: calibratedOrigin }
    await read("sgr.bold", "no-move-1")
    // Only the picture that declares another background may be read on it.
    await read("sgr.bold", "no-move-2", { otherBackground: [18, 52, 86] })
    assert.deepEqual(calls.map((call) => call.otherBackground), [undefined, [18, 52, 86]])
    assert.equal(calls[0].chooseOrigin, undefined)
    assert.equal(calls[1].chooseOrigin, undefined)
    // 2. Proved acceptedRowMove carries chooseOrigin into subsequent reads of the SAME probe, while reading stays calibrated.
    nextCrop = { origin: movedOrigin, acceptedRowMove: { rows: 35, px: 560 } }
    await read("sgr.bg.default", "baseline")
    assert.equal(calls[2].chooseOrigin, undefined)
    await read("sgr.bg.default", "paint-witness")
    assert.deepEqual(calls[3].reading, calibratedOrigin)
    assert.deepEqual(calls[3].chooseOrigin, movedOrigin)
    // 3. Probe change resets carried origin.
    nextCrop = { origin: calibratedOrigin }
    await read("sgr.fg.default", "next-probe")
    assert.equal(calls[4].chooseOrigin, undefined)
    // 4. Read returning back to calibrated origin resets carried origin within the same probe.
    nextCrop = { origin: movedOrigin, acceptedRowMove: { rows: 35, px: 560 } }
    await read("sgr.fg.default", "moved")
    nextCrop = { origin: calibratedOrigin }
    await read("sgr.fg.default", "returned-to-calibrated")
    assert.deepEqual(calls[6].chooseOrigin, movedOrigin)
    await read("sgr.fg.default", "after-return")
    assert.equal(calls[7].chooseOrigin, undefined)
    // 5. prepareCapture resets carried origin even for the same probe id.
    nextCrop = { origin: movedOrigin, acceptedRowMove: { rows: 35, px: 560 } }
    await read("sgr.fg.default", "moved-again")
    await options.prepareCapture({ source, featureId: "collector.captureCalibration.renewal.1", row: "sgr.fg.default", recordCapture: () => {} })
    await read("sgr.fg.default", "after-prepare")
    assert.equal(calls[9].chooseOrigin, undefined)
    checked = true
    throw new Error("rowmove fixture complete")
  },
}))
const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
await collectProbeRun({ ids: ["sgr.bg.default"] }).catch((error) => { if (!checked) throw error })
assert.equal(checked, true)
`,
    ],
    {
      cwd: packageRoot,
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        FONT_CONTROL_PROOF_STATE: "absent",
        HOME: home,
        TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
        TERMINFO_RUNTIME_PROVENANCE: join(home, "runtime.json"),
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        TERMINFO_DISPOSABLE_RECEIPT: "",
        // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_TARGET_ID: "",
        TERMINFO_TARGET_VERSION: "",
        TERMINFO_PROBE_HASH: "a".repeat(12),
        TERMINFO_SOURCE_REVISION: "b".repeat(40),
      },
    },
  )
  expect(result.error, result.stderr).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
})

// 34306 AC1, the test the earlier head could not pass: the renewal record has to come out of the
// production path, so this drives the REAL collectProbeRun and the REAL runProbeBatch (neither is
// mocked) with two rows, and reads the published array. Only the custody grant and the terminal's
// own layers are fixtures: detect, tty, linux capture/input, calibration, and the disposable receipt.
// A real xterm screen is fed the run's own writes, so a capture is a reading of what was painted.
it("records a renewal's own origins through a real two-row collectProbeRun batch", () => {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-renewal-real-"))
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      String.raw`
import { mock } from "bun:test"
import assert from "node:assert/strict"
import { writeFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
Object.defineProperty(process, "platform", { value: "linux" })
const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
const tty = await import("./packages/terminfo.dev/src/tty.ts")
const linux = await import("./packages/terminfo.dev/src/linux-capture.ts")
const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
const hash = "a".repeat(12), revision = "5fa93036a8f87bf66d0b98ba96d0a32043775d2a"
const pixelGeometry = { cellWidth: 9, cellHeight: 22, textWidth: 720, textHeight: 528 }
const measured = { origin: { x: 13, y: 57 }, pixelGeometry, basis: "fixture complete raster" }
const decoded = { width: 800, height: 600, rgba: Buffer.alloc(800 * 600 * 4) }
const raw = { frame: { role: "control", ref: "sha256:" + "c".repeat(64), sourceRef: "sha256:" + "d".repeat(64),
  capturedAt: 1, label: "origin witness" }, trace: { captureCommand: "fixture raw capture" } }
const digest = seed => createHash("sha256").update(seed).digest("hex")
const fontReceipt = JSON.stringify({
  fixture: "synthetic font-source receipt", proofState: "source-capable", reason: "synthetic source-control state",
  requestedFamily: "JetBrains Mono", face: "/fixture/JetBrainsMono-Regular.ttf",
  source: { path: "/fixture/JetBrainsMono-Regular.ttf", sha256: digest("fixture font bytes") },
  harfbuzz: { version: "fixture", text: "!= -> => <= ==", featuresOn: "liga=1,calt=1",
    featuresOff: "liga=0,calt=0", on: "fixture substituted clusters", off: "fixture separate clusters" } })
const provenance = { executable: { path: "/fixture/kitty", sha256: digest("fixture executable"), version: "kitty 0.49.2" },
  sourceArtifact: { url: "https://example.invalid/kitty.tar", sha256: digest("fixture source artifact") },
  runtime: { imageId: "sha256:" + digest("fixture image"), imageTarSha256: digest("fixture image tar"), arch: "amd64",
    nixLockRevision: "f2e16882cd75b5180bf14f77740fcb8643b35c10", sourceRevision: revision, cleanTree: true, suiteHash: hash },
  fixture: { definition: "fixture", config: "--config NONE", font: fontReceipt, geometry: "80x24", display: "fixture", gl: "fixture" } }
if (!existsSync(process.env.TERMINFO_CAPTURE_DIRECTORY)) mkdirSync(process.env.TERMINFO_CAPTURE_DIRECTORY)
writeFileSync(process.env.TERMINFO_CLIPBOARD_FIXTURE_RECEIPT, JSON.stringify({ fixture: "clipboard custody" }))
writeFileSync(process.env.TERMINFO_RUNTIME_PROVENANCE, JSON.stringify(provenance))
writeFileSync(process.env.TERMINFO_DISPOSABLE_RECEIPT, JSON.stringify({
  schemaVersion: 1, kind: "linux-xvfb-container", runId: "b".repeat(32), collectedAt: "2026-10-06T22:00:00Z",
  runtime: { imageId: provenance.runtime.imageId, imageTarSha256: provenance.runtime.imageTarSha256,
    arch: "amd64", nixLockRevision: provenance.runtime.nixLockRevision, sourceRevision: revision,
    sourceTreeStatus: "clean", rootRevision: "3ffeb2c8d2a30527990135b610c41b8ba989ccab", suiteHash: hash },
  runnerArtifact: { frozenRunnerSha256: digest("frozen runner"), buildReceiptSha256: digest("build receipt") },
  declaredTarget: { kind: "app", id: "kitty", version: "0.49.2", os: "linux" },
  preset: "current", clipboardProfile: "default" }))

globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: { schemaVersion: 4,
  catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
  probeHash: hash, probes: { term: unified.ALL_PROBES.map(probe => probe.id).sort(), mux: [], lib: [] }
}, collectorRevision: revision }
let calibrations = 0, rawCaptures = 0
const grantedReadings: Array<typeof measured> = []
const granted = []
const readingAt = index => {
  const stable = { ...measured, origin: { x: 13, y: 57 + (index - 1) * 540 } }
  grantedReadings.push(stable)
  return stable
}
const { createXtermBackend } = await import("@termless/xtermjs")
const screen = createXtermBackend()
screen.init({ rows: 24, cols: 80 })
const encoder = new TextEncoder()
// Every byte this run paints goes into the screen, so a capture is a reading of what was written,
// not a constant: the collector's paint witness needs a frame that can change.
process.stdout.write = (chunk) => { screen.feed(encoder.encode(String(chunk))); return true }
const screenText = () => Array.from({ length: 24 }, (_, row) =>
  Array.from({ length: 80 }, (_, col) => screen.getCell(screen.getScrollback().viewportTop + row, col).char || " ").join("")).join("\n")
mock.module("./packages/terminfo.dev/src/detect.ts", () => ({ detectTerminal: () => ({
  name: "kitty", version: "0.49.2", os: "linux", osVersion: "fixture"
}) }))
mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
  withRawMode: async callback => callback(), drainStdin: async () => {},
  queryWithSentinelOutcome: async (sequence, pattern) => {
    const reply = sequence === "\x1b[16t" ? "\x1b[6;22;9t"
      : sequence === "\x1b[14t" ? "\x1b[4;528;720t"
      : sequence === "\x1b[18t" ? "\x1b[8;24;80t" : "\x1bP>|kitty(0.49.2)\x1b\\"
    return { raw: reply, rawBase64: Buffer.from(reply).toString("base64"), match: pattern.exec(reply), reason: "reply" }
  }
}))
mock.module("./packages/terminfo.dev/src/linux-input.ts", () => ({ createLinuxInput: async () => undefined }))
mock.module("./packages/terminfo.dev/src/linux-capture.ts", () => ({ ...linux, createLinuxCapture: async () => ({
  declareWindowSize: () => {},
  captureRaw: async () => { rawCaptures++; return { result: raw, decoded } },
  capture: async (checkpoint, origin) => {
    granted.push({ featureId: checkpoint.featureId, origin })
    const bytes = Buffer.from(screenText())
    const sha256 = createHash("sha256").update(bytes).digest("hex")
    const path = "artifacts/" + checkpoint.featureId.replace(/[^a-z0-9.-]/gi, "_") + ".png"
    const directory = join(process.env.TERMINFO_CAPTURE_DIRECTORY, "artifacts")
    if (!existsSync(directory)) mkdirSync(directory)
    writeFileSync(join(directory, path.replace("artifacts/", "")), bytes)
    return { frame: { kind: "pixels", role: checkpoint.role, label: checkpoint.label, capturedAt: 2,
      ref: "sha256:" + sha256, path, sha256, regionDigest: "sha256:" + sha256,
      pixelsDigest: "sha256:" + sha256,
      regionRectangle: { x: 0, y: 0, width: pixelGeometry.textWidth, height: pixelGeometry.textHeight } },
      trace: { label: checkpoint.label } }
  }
}) }))
const geometryMeasurement = { status: "measured", at: new Date(0).toISOString(), source: "stty",
  rows: 24, cols: 80, stdout: "24 80", stderr: "" }
// Custody is fixture-granted here on purpose: this case proves the renewal RECORD a real batch writes,
// not terminal ownership, which has its own suite. Naming it keeps the grant from reading as measured.
mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
  createOwnedTerminal: async () => ({
    geometryAtGrant: geometryMeasurement, geometrySource: "stty", summary: "fixture owned terminal",
    readGeometry: async () => geometryMeasurement, dispose: async () => {} }),
  ownedTerminalVerifiedFor: () => true, ownedTerminalProcessBasisFor: () => undefined }))
mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async () => {
  calibrations++
  return readingAt(grantedReadings.length + 1)
} }))
const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
let run, failure
try {
  run = await collectProbeRun({ ids: ["sgr.fg.default", "sgr.bg.default"], captureRunId: "real-two-row" })
} catch (error) { failure = String(error && error.stack || error) }

assert.equal(failure, undefined)
// The asking row is the SECOND row: the first row's own install is the one this renewal leaves.
assert.deepEqual(JSON.parse(run.rawReplies["collector.captureCalibration"]).renewals, [{
  row: "sgr.bg.default",
  from: pixelGeometry, fromOrigin: { x: 13, y: 57 },
  to: pixelGeometry, toOrigin: { x: 13, y: 597 },
}])
// Both rows really ran: a renewal recorded beside a row that never reached its callback would prove nothing.
for (const id of ["sgr.fg.default", "sgr.bg.default"]) {
  const row = run.results.find(candidate => candidate.featureId === id)
  assert.equal(row.attempt.scope, "probe", id + " did not start its callback")
}
// The renewal is its own install, published under its own key, not folded into the first calibration.
assert.ok(Object.keys(run.rawReplies).includes("collector.captureCalibration.renewal.1.trace"))
// The checkpoint carries the same renewal record as the completed run.
const persisted = JSON.parse(readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, run.runId + ".draft.json"), "utf8"))
assert.deepEqual(JSON.parse(persisted.rawReplies["collector.captureCalibration"]).renewals,
  JSON.parse(run.rawReplies["collector.captureCalibration"]).renewals)
// Each row was graded against ITS OWN install, not merely somewhere: the first row never saw the
// renewal's origin and the row that asked never fell back to the first one.
for (const [id, expected] of [["sgr.fg.default", 57], ["sgr.bg.default", 597]]) {
  const origins = [...new Set(granted.filter(entry => entry.featureId === id).map(entry => entry.origin.origin.y))]
  assert.deepEqual(origins, [expected], id + " was graded against an origin it did not install")
}

`,
    ],
    {
      cwd: packageRoot,
      encoding: "utf8",
      timeout: 120_000,
      env: {
        ...process.env,
        HOME: home,
        TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
        TERMINFO_RUNTIME_PROVENANCE: join(home, "runtime.json"),
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: join(home, "clipboard.json"),
        TERMINFO_DISPOSABLE_RECEIPT: join(home, "ownership.json"),
        // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_TARGET_ID: "",
        TERMINFO_TARGET_VERSION: "",
      },
    },
  )
  expect(result.error, result.stderr).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
})

async function startTestDaemon(
  source = `import { startDaemon } from "./packages/terminfo.dev/src/serve.ts"; await startDaemon()`,
  environment: Record<string, string | undefined> = {},
) {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-"))
  child = spawn(process.execPath, ["-e", source], {
    cwd: packageRoot,
    env: { ...process.env, HOME: home, TERM: "dumb", TERM_PROGRAM: "", ...environment },
    stdio: ["pipe", "ignore", "pipe"],
  })
  // A daemon that dies before registering used to surface only as "ENOENT: daemons", naming neither
  // the seal nor the line that refused; its stderr belongs in that failure.
  let stderr = ""
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString()
    if (process.env.DEBUG_DAEMON_STDERR) process.stderr.write(chunk)
  })
  let filename!: string
  let registration!: { port: number; token?: string; runId: string; pid: number }
  try {
    await vi.waitFor(
      () => {
        const files = readdirSync(join(home!, ".terminfo-dev/daemons"))
        expect(files).toHaveLength(1)
        filename = join(home!, ".terminfo-dev/daemons", files[0]!)
        registration = JSON.parse(readFileSync(filename, "utf8")) as typeof registration
      },
      { timeout: 2000 },
    )
  } catch (error) {
    throw new Error(`${(error as Error).message}\nDaemon stderr:\n${stderr}`)
  }
  // 34753: a post-admission failure answers by ending the body, so its only record is the daemon's own
  // log; expose it so a row can prove the log names the run and the draft it left behind.
  return { filename, registration, stderr: () => stderr }
}

afterEach(async () => {
  if (child && child.exitCode === null) {
    child.kill()
    await new Promise<void>((resolve) => child!.once("exit", () => resolve()))
  }
  if (home) rmSync(home, { recursive: true, force: true })
  child = undefined
  home = undefined
})

describe("daemon HTTP boundary", () => {
  // The smallest daemon that can answer /probe: a bundled suite to read, a detached terminal to name,
  // and an empty selection so no probe ever runs. Used by the run-identity rows (#34018).
  const suiteDaemon = String.raw`
    import {mock} from "bun:test"
    const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
    globalThis.__TERMINFO_BUNDLED_SUITE__ = {manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash:"a".repeat(12), sourceRevision:"b".repeat(40), generatedAt:"2026-09-28T00:00:00Z", adapterVersion:"test", probes: { term:unified.ALL_PROBES.map(p=>p.id).sort(), lib: [], mux: []}}, collectorRevision:"b".repeat(40)}
    mock.module("./packages/terminfo.dev/src/detect.ts", () => ({detectTerminal:()=>({name:"kitty",version:"0.49.1",os:"macos",osVersion:"fixture"})}))
    const {startDaemon} = await import("./packages/terminfo.dev/src/serve.ts")
    await startDaemon()
  `
  const suiteDaemonEnvironment = {
    TERMINFO_PROBE_HASH: "",
    TERMINFO_SOURCE_REVISION: "",
    TERMINFO_CAPTURE_DIRECTORY: "",
    TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
    TERMINFO_DISPOSABLE_RECEIPT: "",
    // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
    TERMINFO_DARWIN_INPUT_HELPER: "",
    TERMINFO_RUNTIME_PROVENANCE: "",
  }
  // The same daemon, with the probe batch substituted so /probe/single answers in milliseconds.
  const answeringDaemon = String.raw`
    import {mock} from "bun:test"
    const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
    const tty = await import("./packages/terminfo.dev/src/tty.ts")
    globalThis.__TERMINFO_BUNDLED_SUITE__ = {manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash:"a".repeat(12), sourceRevision:"b".repeat(40), generatedAt:"2026-09-28T00:00:00Z", adapterVersion:"test", probes: { term:unified.ALL_PROBES.map(p=>p.id).sort(), lib: [], mux: []}}, collectorRevision:"b".repeat(40)}
    mock.module("./packages/terminfo.dev/src/detect.ts", () => ({detectTerminal:()=>({name:"kitty",version:"0.49.1",os:"macos",osVersion:"fixture"})}))
    mock.module("./packages/terminfo.dev/src/tty.ts", () => ({...tty, withRawMode:async callback=>callback(), drainStdin:async()=>{}}))
    mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({...unified, runProbeBatch:async options=>({results: options.draft.results, rawReplies: {}, observations: [], assertions: [], screenshotRefs: [], ungradedDiagnostics: {}, suiteComplete: false})}))
    const {startDaemon} = await import("./packages/terminfo.dev/src/serve.ts")
    await startDaemon()
  `

  // The daemon minted a second identity for its own draft, so the run the composer handed never reached
  // the draft and the composer refused a complete run one stage later (#34018).
  it("names the draft by the launch identity the run handed it (34018)", async () => {
    const handed = "d".repeat(32)
    const { registration } = await startTestDaemon(suiteDaemon, { ...suiteDaemonEnvironment, TERMINFO_RUN_ID: handed })
    if (!home || !registration.token) throw new Error("Fixture lacks its private home or daemon token")
    expect(registration.runId).toBe(handed)
    const response = await fetch(`http://127.0.0.1:${registration.port}/probe`, {
      method: "POST",
      headers: { Authorization: `Bearer ${registration.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [] }),
    })
    const text = await response.text()
    expect(response.status, text).toBe(200)
    expect((JSON.parse(text) as { runId: string }).runId).toBe(handed)
    expect(readdirSync(join(home, ".terminfo-dev", "http-responses"))).toContain(`${handed}.draft.json`)
  })

  it("refuses a capture identity naming another run before any collection (34018)", async () => {
    const handed = "d".repeat(32)
    const other = "e".repeat(32)
    const { registration } = await startTestDaemon(suiteDaemon, {
      ...suiteDaemonEnvironment,
      TERMINFO_RUN_ID: handed,
      TERMINFO_CAPTURE_RUN_ID: other,
    })
    if (!home || !registration.token) throw new Error("Fixture lacks its private home or daemon token")
    const response = await fetch(`http://127.0.0.1:${registration.port}/probe`, {
      method: "POST",
      headers: { Authorization: `Bearer ${registration.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [] }),
    })
    const text = await response.text()
    expect(response.status, text).toBe(400)
    const failure = JSON.parse(text) as { error: string }
    expect(failure.error).toContain(other)
    expect(failure.error).toContain(handed)
    expect(failure.error).toContain("TERMINFO_CAPTURE_RUN_ID")
    // Named, not "empty as far as I looked": neither run has a draft, and the directory itself was
    // observed rather than assumed absent.
    const drafts = join(home, ".terminfo-dev", "http-responses")
    expect(existsSync(drafts), `draft directory ${drafts} was never created`).toBe(false)
  })

  // 35014: /probe/single reserved its draft but never named the request's run, so a post-admission failure logged
  // "Probe daemon request failed:" with neither run nor draft, breaking 34753's custody line (the /probe twin is 30412).
  it("names the run and its draft when /probe/single fails after admission (35014)", async () => {
    const handed = "d".repeat(32)
    const failing = answeringDaemon.replace(
      "runProbeBatch:async options=>({results: options.draft.results, rawReplies: {}, observations: [], assertions: [], screenshotRefs: [], ungradedDiagnostics: {}, suiteComplete: false})",
      `runProbeBatch:async()=>{throw new Error("fixture batch failure 35014")}`,
    )
    if (failing === answeringDaemon) {
      throw new Error("Fixture: the answering daemon no longer substitutes runProbeBatch as expected")
    }
    const { registration, stderr } = await startTestDaemon(failing, {
      ...suiteDaemonEnvironment,
      TERMINFO_RUN_ID: handed,
    })
    if (!home || !registration.token) throw new Error("Fixture lacks its private home or daemon token")
    await fetch(`http://127.0.0.1:${registration.port}/probe/single?id=sgr.bold`, {
      headers: { Authorization: `Bearer ${registration.token}` },
    })
      .then((response) => response.arrayBuffer())
      .catch(() => undefined) // post-admission: the streamed body is ended, so the read may fail; the log is the record
    const draft = join(home, ".terminfo-dev", "http-responses", `${handed}.draft.json`)
    await vi.waitFor(() => expect(stderr()).toContain("fixture batch failure 35014"), { timeout: 10_000 })
    expect(existsSync(draft), `the reserved draft ${draft}`).toBe(true)
    expect(stderr()).toContain(`Probe daemon request failed for run ${handed}, draft ${draft}:`)
  }, 30_000)

  it("refuses /probe/single a capture identity naming another run before collecting (34018)", async () => {
    const handed = "d".repeat(32)
    const other = "e".repeat(32)
    const { registration } = await startTestDaemon(answeringDaemon, {
      ...suiteDaemonEnvironment,
      TERMINFO_RUN_ID: handed,
      TERMINFO_CAPTURE_RUN_ID: other,
    })
    if (!home || !registration.token) throw new Error("Fixture lacks its private home or daemon token")
    const response = await fetch(`http://127.0.0.1:${registration.port}/probe/single?id=sgr.bold`, {
      headers: { Authorization: `Bearer ${registration.token}` },
    })
    const text = await response.text()
    expect(response.status, text).toBe(400)
    const failure = JSON.parse(text) as { error: string }
    expect(failure.error).toContain(other)
    expect(failure.error).toContain(handed)
    expect(failure.error).toContain("TERMINFO_CAPTURE_RUN_ID")
    expect(existsSync(join(home, ".terminfo-dev", "http-responses", `${other}.draft.json`))).toBe(false)
    expect(existsSync(join(home, ".terminfo-dev", "http-responses", `${handed}.draft.json`))).toBe(false)
  })

  it("names a second collection in one run instead of surfacing the filesystem's EEXIST (34018)", async () => {
    const handed = "d".repeat(32)
    const { registration } = await startTestDaemon(suiteDaemon, { ...suiteDaemonEnvironment, TERMINFO_RUN_ID: handed })
    if (!home || !registration.token) throw new Error("Fixture lacks its private home or daemon token")
    const url = `http://127.0.0.1:${registration.port}/probe`
    const headers = { Authorization: `Bearer ${registration.token}`, "Content-Type": "application/json" }
    const body = JSON.stringify({ ids: [] })
    const first = await fetch(url, { method: "POST", headers, body })
    expect(first.status, await first.clone().text()).toBe(200)
    const second = await fetch(url, { method: "POST", headers, body })
    const text = await second.text()
    expect(second.status, text).toBe(409)
    const failure = JSON.parse(text) as { error: string }
    expect(failure.error).toContain(handed)
    expect(failure.error).toContain("already holds a draft")
    expect(failure.error).not.toContain(".terminfo-dev")
    expect(failure.error).not.toContain(".draft.json")
  })

  // 34995: the failure line named "draft <path>" whenever a draft FILE existed, not when THIS request reserved it.
  // A second request in the same run that fails before admission pointed its reader at the first request's draft.
  // The suite receipt breaks once a marker file exists, so only the second request fails, before its reservation.
  it("a second request that fails before admission does not name the first request's draft (34995)", async () => {
    const handed = "d".repeat(32)
    const breaking = suiteDaemon.replace(
      `probeHash:"a".repeat(12),`,
      `get probeHash(){return require("node:fs").existsSync(process.env.SUITE_BREAK_MARKER) ? "broken" : "a".repeat(12)},`,
    )
    if (breaking === suiteDaemon) throw new Error("Fixture: the suite daemon no longer names probeHash as expected")
    const marker = join(tmpdir(), `terminfo-34995-${process.pid}-${Date.now()}`)
    const { registration, stderr } = await startTestDaemon(breaking, {
      ...suiteDaemonEnvironment,
      TERMINFO_RUN_ID: handed,
      SUITE_BREAK_MARKER: marker,
    })
    if (!home || !registration.token) throw new Error("Fixture lacks its private home or daemon token")
    const url = `http://127.0.0.1:${registration.port}/probe`
    const headers = { Authorization: `Bearer ${registration.token}`, "Content-Type": "application/json" }
    const body = JSON.stringify({ ids: [] })
    const first = await fetch(url, { method: "POST", headers, body })
    expect(first.status, await first.clone().text()).toBe(200)
    const draft = join(home, ".terminfo-dev", "http-responses", `${handed}.draft.json`)
    expect(existsSync(draft), `first request's draft ${draft}`).toBe(true)
    writeFileSync(marker, "")
    try {
      const second = await fetch(url, { method: "POST", headers, body })
      const text = await second.text()
      expect(second.status, text).toBe(500)
      expect(text).toContain("invalid suite or collector revision metadata")
      await vi.waitFor(() => expect(stderr()).toContain(`Probe daemon request failed for run ${handed}`))
      expect(stderr()).toContain(`for run ${handed}, before its draft was reserved:`)
      expect(stderr()).not.toContain(draft)
    } finally {
      rmSync(marker, { force: true })
    }
  })

  // A generic helper test misses both serialization and the client's early non-OK rejection.
  // Only the OS command is substituted: the Darwin census, command callback, HTTP handler and
  // client are real. This fixture establishes byte custody, never a native macOS failure cause.
  it("ends a streamed body and keeps the failed draft when the census command fails (30412)", async () => {
    const { registration, stderr } = await startTestDaemon(
      String.raw`
        import {mock} from "bun:test"
        import assert from "node:assert/strict"
        import {writeFileSync,readFileSync,readdirSync,existsSync} from "node:fs"
        import {join} from "node:path"
        const cp = await import("node:child_process")
        const spawn = cp.spawn
        mock.module("node:child_process", () => ({...cp, spawn: (file, args, options) => {
          assert.equal(file, "/usr/bin/osascript")
          writeFileSync(join(process.env.HOME,"census-invocation.json"), JSON.stringify({file,args}))
          return spawn(process.execPath, ["-e", "process.stderr.write(Buffer.from([100, 0, 255, 10]));process.exit(17)"], options)
        }}))
        const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
        globalThis.__TERMINFO_BUNDLED_SUITE__ = {manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash:"a".repeat(12),probes: { term:unified.ALL_PROBES.map(p=>p.id).sort()}},collectorRevision:"b".repeat(40)}
        const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
        const {createDarwinCapture} = await import("./packages/terminfo.dev/src/darwin-capture.ts")
        mock.module("./packages/terminfo.dev/src/detect.ts", () => ({detectTerminal:()=>({name:"kitty",version:"0.49.1",os:"macos",osVersion:"fixture"})}))
        mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({...owned,createOwnedTerminal:()=>createDarwinCapture(process.env.HOME,{appPid:41,onRetained:()=>{}})}))
        const {startDaemon} = await import("./packages/terminfo.dev/src/serve.ts")
        await startDaemon()
        const directory=join(process.env.HOME,".terminfo-dev","daemons")
        while(!existsSync(directory)||!readdirSync(directory).length) await Bun.sleep(10)
        const registration=JSON.parse(readFileSync(join(directory,readdirSync(directory)[0]),"utf8"))
        const {requestDaemonProbe}=await import("./packages/terminfo.dev/src/daemon-client.ts")
        const processOwner={asserter:"terminfo-admin",launchRunId:registration.runId,workerPid:registration.pid,
          provider:"kitty",ownerPid:900,executablePath:"/Applications/kitty.app/Contents/MacOS/kitty",
          basis:{kind:"marker",marker:{flag:"--instance-group",value:"terminfo-"+registration.runId}},tty:"/dev/ttys004",intendedVersion:"0.49.1"}
        try {
          const response = await requestDaemonProbe(registration,{process:processOwner})
          const body = await response.arrayBuffer()
          writeFileSync(join(process.env.HOME,"client-failure.json"),JSON.stringify({streamedStatus:response.status,bodyBytes:body.byteLength}))
        } catch(error){writeFileSync(join(process.env.HOME,"client-failure.json"),JSON.stringify({
          name:error.name,message:error.message,status:error.status,path:error.path,sha256:error.sha256}))}
      `,
      {
        TERMINFO_PROBE_HASH: "",
        TERMINFO_SOURCE_REVISION: "",
        TERMINFO_CAPTURE_DIRECTORY: "",
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        TERMINFO_DISPOSABLE_RECEIPT: "",
        // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_RUNTIME_PROVENANCE: "",
      },
    )
    if (!home || !registration.token) throw new Error("Diagnostic fixture lacks its private home or daemon token")
    const privateHome = home
    let failure: Record<string, unknown> = {}
    await vi.waitFor(
      () => {
        failure = JSON.parse(readFileSync(join(privateHome, "client-failure.json"), "utf8")) as Record<string, unknown>
      },
      { timeout: 15_000 },
    )
    // The census command really ran, with the same argv the daemon used before 34753.
    expect(JSON.parse(readFileSync(join(privateHome, "census-invocation.json"), "utf8"))).toMatchObject({
      file: "/usr/bin/osascript",
      args: ["-l", "JavaScript", "-e", expect.stringContaining("CGWindowListCopyWindowInfo")],
    })
    // 34753: the run is admitted before the census runs, so this failure is post-header. The daemon ends the
    // streamed body instead of answering HTTP 500, and the client fails while reading it: a 200 status alone
    // never means a captured run (@cto 34753-probe-streaming-go.md, condition 2).
    expect(failure).not.toHaveProperty("streamedStatus")
    expect(failure).toMatchObject({
      name: expect.any(String),
      message: expect.stringMatching(/ECONNRESET|closed unexpectedly|terminated/i),
    })
    // No client-side receipt: a terminated body has no bytes to hash or retain.
    expect(failure).not.toHaveProperty("sha256")
    // Custody survives where the writer left it: one partial draft under the run's own id, and the request
    // log names that run with its draft path (probeDraftPath) rather than dropping the failed collection.
    const drafts = readdirSync(join(privateHome, ".terminfo-dev", "http-responses")).filter((name) =>
      name.endsWith(".draft.json"),
    )
    expect(drafts).toHaveLength(1)
    const draftPath = join(privateHome, ".terminfo-dev", "http-responses", drafts[0]!)
    const draft = JSON.parse(readFileSync(draftPath, "utf8")) as {
      runId: string
      schemaVersion: number
      results: unknown
    }
    expect(drafts[0]).toBe(`${draft.runId}.draft.json`)
    expect(draft).toMatchObject({ schemaVersion: 4 })
    expect(Array.isArray(draft.results)).toBe(true)
    // The log names the run and its draft, so the failed collection is traceable from the daemon alone.
    expect(stderr()).toContain(`for run ${draft.runId}, draft ${draftPath}`)
  }, 30_000)

  // Carrier validation precedes source-suite loading. The old endpoint ignored
  // these bodies and tried to probe; authentication coverage did not detect that.
  it("refuses malformed probe requests with original diagnostics before collection", async () => {
    const { registration } = await startTestDaemon()
    const url = `http://127.0.0.1:${registration.port}/probe`
    const owner = {
      asserter: "terminfo-admin",
      launchRunId: registration.runId,
      workerPid: registration.pid,
      windowId: 791,
      tabTty: "/dev/ttys004",
      intendedVersion: "2.15",
    }
    const processOwner = {
      asserter: "terminfo-admin",
      launchRunId: registration.runId,
      workerPid: registration.pid,
      provider: "kitty",
      ownerPid: 900,
      executablePath: "/Applications/kitty.app/Contents/MacOS/kitty",
      basis: { kind: "marker", marker: { flag: "--instance-group", value: `terminfo-${registration.runId}` } },
      tty: "/dev/ttys004",
      intendedVersion: "0.44.0",
    }
    const headers = { Authorization: `Bearer ${registration.token}`, "Content-Type": "application/json" }
    const unauthenticated = await fetch(url, { method: "POST", body: JSON.stringify({ terminalAppOwner: owner }) })
    expect(unauthenticated.status).toBe(403)
    // The new ids carrier must name its own invalid input; owner-only rejection coverage
    // previously allowed every parse failure to be replaced by an owner-assertion message.
    for (const [body, diagnostic] of [
      [JSON.stringify({ ids: null }), "Invalid probe request ids: expected resolved probe ids"],
      [JSON.stringify({ ids: "cursor.hide" }), "Invalid probe request ids: expected resolved probe ids"],
      [JSON.stringify({ ids: ["cursor.hide", 3] }), "Invalid probe request ids: expected resolved probe ids"],
      ["{malformed", /JSON/],
      [JSON.stringify({ terminalAppOwner: null }), "Invalid Terminal.app owner assertion"],
      [
        JSON.stringify({ terminalAppOwner: { ...owner, launchRunId: "f".repeat(32) } }),
        "Terminal.app owner assertion differs from this daemon's launch run or PID",
      ],
      [
        JSON.stringify({ terminalAppOwner: { ...owner, workerPid: registration.pid + 1 } }),
        "Terminal.app owner assertion differs from this daemon's launch run or PID",
      ],
      [
        JSON.stringify({ terminalAppOwner: { ...owner, token: registration.token } }),
        "Invalid Terminal.app owner assertion",
      ],
      [JSON.stringify({ unexpectedOwner: owner }), "Invalid probe request shape"],
      [JSON.stringify({ processOwner: null }), "Invalid process owner assertion"],
      [
        JSON.stringify({ processOwner: { ...processOwner, launchRunId: "f".repeat(32) } }),
        "Process owner assertion differs from this daemon's launch run or PID",
      ],
      [
        JSON.stringify({ processOwner: { ...processOwner, workerPid: registration.pid + 1 } }),
        "Process owner assertion differs from this daemon's launch run or PID",
      ],
      [JSON.stringify({ processOwner: { ...processOwner, windowId: 791 } }), "Invalid process owner assertion"],
      [
        JSON.stringify({ terminalAppOwner: owner, processOwner: { ...owner, provider: "kitty" } }),
        "Invalid probe request shape",
      ],
    ] as const) {
      const response = await fetch(url, { method: "POST", headers, body })
      expect(response.status).toBe(400)
      const payload = await response.json()
      expect(payload).toEqual({
        error: typeof diagnostic === "string" ? diagnostic : expect.stringMatching(diagnostic),
      })
      expect(JSON.stringify(payload)).not.toContain(registration.token)
    }
  })

  // #34107 retired the owned-Mac app arm: a client still sending its claim must be told so by name,
  // neither a generic shape/parse error nor a silently ignored key.
  it("refuses a retired ownedApp owner claim by name, on the wire and in the client", async () => {
    const refusal = "ownedApp owner assertions were retired in #34107; use the process-owner assertion"
    const { registration } = await startTestDaemon()
    const headers = { Authorization: `Bearer ${registration.token}`, "Content-Type": "application/json" }
    const claim = { asserter: "terminfo-admin", launchRunId: registration.runId, workerPid: registration.pid }
    for (const body of [{ ownedAppOwner: claim }, { ownedApp: claim }]) {
      const response = await fetch(`http://127.0.0.1:${registration.port}/probe`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: refusal })
    }
    const { requestDaemonProbe } = await import("./daemon-client.ts")
    const daemon = { terminal: "test", terminalVersion: "0", ...registration, token: String(registration.token) }
    await expect(requestDaemonProbe(daemon, { ownedApp: claim } as never)).rejects.toThrow(refusal)
    // A daemon spawn plus a cold client import ran 5.02s against the default 5s outer at load 100 (2026-12-09).
  }, 15_000)

  it("refuses v2 collection without a declared source suite", async () => {
    const { registration } = await startTestDaemon()
    const response = await fetch(`http://127.0.0.1:${registration.port}/probe`, {
      headers: { Authorization: `Bearer ${registration.token}` },
    })
    expect(response.status).toBe(500)
    const body: unknown = await response.json()
    expect(body).toEqual({
      name: "Error",
      error: "Current collection requires TERMINFO_PROBE_HASH and TERMINFO_SOURCE_REVISION from a source-tree launcher",
    })
  })

  it("requires its private token and refuses cross-origin mutation", async () => {
    const { registration } = await startTestDaemon()
    const url = `http://127.0.0.1:${registration.port}/query`
    const body = JSON.stringify({ commands: [{ write: "test" }] })
    const unauth = await fetch(url, { method: "POST", body })
    expect(unauth.status).toBe(403)
    expect(registration.token).toMatch(/^[0-9a-f]{64}$/)
    const headers = { Authorization: `Bearer ${registration.token}` }
    const crossOrigin = await fetch(url, {
      method: "POST",
      body,
      headers: { ...headers, Origin: "https://evil.example" },
    })
    expect(crossOrigin.status).toBe(403)
    const authorized = await fetch(url, { method: "POST", body, headers })
    expect(authorized.status).toBe(200)
  }, 5000)

  it("names a malformed registration instead of silently omitting it", () => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-"))
    const dir = join(home, ".terminfo-dev/daemons")
    mkdirSync(dir, { recursive: true })
    const badFile = join(dir, "bad.json")
    writeFileSync(badFile, "{broken")
    const result = spawnSync(
      process.execPath,
      ["-e", `import { listDaemons } from "./packages/terminfo.dev/src/serve.ts"; listDaemons()`],
      {
        cwd: packageRoot,
        env: { ...process.env, HOME: home },
        encoding: "utf8",
      },
    )
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(badFile)
  })

  it("reports failure to remove its own registration on shutdown", async () => {
    const { filename } = await startTestDaemon()
    const stderr: Buffer[] = []
    child!.stderr!.on("data", (chunk: Buffer) => stderr.push(chunk))
    rmSync(filename)
    mkdirSync(filename)
    child!.kill("SIGTERM")
    const exitCode = await new Promise<number | null>((resolve) => child!.once("exit", resolve))
    expect(exitCode).toBe(1)
    expect(Buffer.concat(stderr).toString()).toContain(filename)
  }, 5000)
})

/**
 * Run one inline collector script against the hosted-Darwin capture environment. The capture
 * directory is what makes a run `darwinHosted`, so a script can drop it to collect the same
 * terminal with NO capture adapter at all and compare the two runs row for row.
 */
function runHostedDarwinFixture(script: string, timeoutMs = 10_000) {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-calibration-"))
  return spawnSync(process.execPath, ["-e", script], {
    cwd: packageRoot,
    env: {
      ...process.env,
      HOME: home,
      TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
      TERMINFO_DISPOSABLE_RECEIPT: "hardware-receipt-fixture",
      // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
      TERMINFO_DARWIN_INPUT_HELPER: "",
      TERMINFO_RUNTIME_PROVENANCE: "",
      TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
    },
    encoding: "utf8",
    timeout: timeoutMs,
  })
}

/**
 * Collect through the owned-process arm on Darwin with a capture directory. The real collector and
 * batch run; the owner proof, the capture adapter and the calibration are recording fixtures, so the
 * script reports which app PID the adapter was installed for, how often calibration ran, and any
 * refusal. `ownerPid` is the pid the verified owner reports; undefined is an owner with none.
 */
function runDarwinProcessCaptureFixture(ownerPid: number | undefined, processOwner?: Record<string, unknown>) {
  home = mkdtempSync(join(tmpdir(), "terminfo-serve-process-capture-"))
  const ownerPidField = ownerPid === undefined ? "" : `appPid: ${ownerPid},`
  const windowIdField = processOwner?.provider === "iterm2" ? `expectedWindowId: ${processOwner.windowId},` : ""
  const script = `
    import { mock } from "bun:test"
    Object.defineProperty(process, "platform", { value: "darwin" })
    const tty = await import("./packages/terminfo.dev/src/tty.ts")
    const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
    const geometry = { status: "measured", rows: 24, cols: 80 }
    const appPids = []
    const captureOptions = []
    let calibrationCalls = 0
    mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
      detectTerminal: () => ({ name: "ghostty", version: "1.3.1", os: "macos", osVersion: "fixture" })
    }))
    mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
      ownedTerminalVerifiedFor: () => true,
      createOwnedTerminal: async () => ({ geometryAtGrant: geometry, geometrySource: "fixture", ${ownerPidField} ${windowIdField}
        summary: JSON.stringify({preflightIdentity:{pid:process.pid,startedAtEpochSeconds:1792698257,launchRunId:"a".repeat(32)}}), readGeometry: async () => geometry, dispose: async () => {} })
    }))
    mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
      withRawMode: async callback => callback(), drainStdin: async () => {},
      queryWithSentinelOutcome: async (sequence, pattern) => {
        const raw = sequence.includes("[18t") ? "\\x1b[8;24;80t"
          : sequence.includes("[16t") ? "\\x1b[6;17;8t"
          : sequence.includes("[14t") ? "\\x1b[4;408;640t"
          : "\\x1bP>|ghostty 1.3.1\\x1b\\\\"
        return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
      }
    }))
    mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
      createDarwinCapture: async (_directory, options) => {
        appPids.push(options.appPid)
        captureOptions.push({ expectedWindowId: options.expectedWindowId ?? null })
        const refuse = async () => { throw new Error("capture must retain the calibration refusal") }
        // Keys-only input names the window this install selected (#30723 rev 2), so the census is real here too.
        return {
          installCensus: { window: { id: 791, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
          capture: refuse, captureRaw: refuse,
        }
      }
    }))
    mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
      calibrateCaptureOrigin: async () => {
        calibrationCalls++
        const error = new Error("Capture calibration fixture: refused")
        error.name = "CaptureCalibrationRefused"
        throw error
      }
    }))
    const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
    globalThis.__TERMINFO_BUNDLED_SUITE__ = {
      manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },
      collectorRevision: "b".repeat(40)
    }
    const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
    let refusal
    try {
      await collectProbeRun({ ids: ["extensions.truecolor", "erase.line.all"], processOwner: ${JSON.stringify(processOwner ?? { provider: "ghostty", tty: "/dev/ttys007" })} })
    } catch (error) {
      refusal = error.message
    }
    console.log("RESULT " + JSON.stringify({ appPids, calibrationCalls, refusal, ...(${processOwner !== undefined} && { captureOptions }) }))
  `
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: packageRoot,
    env: {
      ...process.env,
      HOME: home,
      TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
      TERMINFO_DISPOSABLE_RECEIPT: "",
      // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
      TERMINFO_DARWIN_INPUT_HELPER: "",
      TERMINFO_RUNTIME_PROVENANCE: "",
      TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
    },
    encoding: "utf8",
    timeout: 10_000,
  })
  const line = /RESULT (\{.*\})/.exec(result.stdout)?.[1]
  if (!line) throw new Error(`process capture fixture printed no RESULT line; stderr: ${result.stderr}`)
  return { stderr: result.stderr, observed: JSON.parse(line) as unknown }
}

/**
 * #33013: the clipboard-config check lives in the collector, not in its helper, and a hosted Mac
 * run presents one of two provenance shapes beside a null adapter config: no provenance at all, or
 * a provenance whose fixture config is the launcher string. On 2026-11-10 a fix for this check
 * merged without either shape being driven through `collectProbeRun`, so every hosted Mac run
 * still refused at the check before measuring. These cases drive the caller, not the helper.
 */
it.each([
  ["absent", ""],
  ["a launcher string", "--config NONE"],
])(
  "a hosted Darwin run reaches its batch when the provenance is %s and the adapter config is null",
  (_shape, launcherConfig) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-clipboard-"))
    const provenancePath = join(home, "runtime.json")
    if (launcherConfig !== "") {
      writeFileSync(
        provenancePath,
        JSON.stringify({
          executable: { path: "/fixture/ghostty", sha256: "cd".repeat(32), version: "ghostty 1.3.1" },
          sourceArtifact: { url: "https://example.invalid/ghostty.tar", sha256: "de".repeat(32) },
          runtime: {
            imageId: "sha256:" + "ef".repeat(32),
            imageTarSha256: "12".repeat(32),
            arch: "arm64",
            nixLockRevision: "c".repeat(40),
            sourceRevision: "b".repeat(40),
            cleanTree: true,
            suiteHash: "a".repeat(12),
          },
          fixture: {
            definition: "callbacks",
            config: launcherConfig,
            font: "fixture",
            geometry: "80x24",
            display: "fixture",
            gl: "fixture",
          },
        }),
      )
    }
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        [
          'import { mock } from "bun:test"',
          'Object.defineProperty(process, "platform", { value: "darwin" })',
          'const tty = await import("./packages/terminfo.dev/src/tty.ts")',
          'const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")',
          'const geometry = { status: "measured", rows: 24, cols: 80 }',
          'mock.module("./packages/terminfo.dev/src/detect.ts", () => ({ detectTerminal: () => ({ name: "ghostty", version: "1.3.1", os: "macos", osVersion: "fixture" }) }))',
          'mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,',
          "  ownedTerminalVerifiedFor: () => true,",
          '  createOwnedTerminal: async () => ({ geometryAtGrant: geometry, geometrySource: "fixture", appPid: process.pid,',
          '    summary: JSON.stringify({ preflightIdentity: { pid: process.pid, startedAtEpochSeconds: 1792698257, launchRunId: "a".repeat(32) } }),',
          "    readGeometry: async () => geometry,",
          '    clipboard: { profile: "default", config: null, summary: "{}", assertOwned: async () => {} },',
          "    dispose: async () => {} })",
          "}))",
          'mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,',
          "  withRawMode: async callback => callback(), drainStdin: async () => {},",
          "  queryWithSentinelOutcome: async (sequence, pattern) => {",
          '    const raw = sequence.includes("[18t") ? "\\u001b[8;24;80t"',
          '      : sequence.includes("[16t") ? "\\u001b[6;17;8t"',
          '      : sequence.includes("[14t") ? "\\u001b[4;408;640t"',
          '      : "\\u001bP>|ghostty 1.3.1\\u001b\\\\"',
          '    return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }',
          "  }",
          "}))",
          'mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({ createDarwinCapture: async () => ({ installCensus: { window: { id: 791 }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" }, capture: async () => { throw new Error("this fixture requests no frame") }, captureRaw: async () => { throw new Error("this fixture requests no frame") } }) }))',
          'mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async () => ({ origin: { x: 0, y: 0 }, basis: "fixture", pixelGeometry: { scale: 1, rows: 24, cols: 80, width: 640, height: 408 } }) }))',
          'const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")',
          "globalThis.__TERMINFO_BUNDLED_SUITE__ = {",
          '  manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },',
          '  collectorRevision: "b".repeat(40)',
          "}",
          'const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")',
          "let refusal, reached = false",
          "try {",
          '  await collectProbeRun({ ids: ["device.primary-da"], processOwner: { provider: "ghostty" } })',
          "  reached = true",
          "} catch (error) {",
          "  refusal = error instanceof Error ? error.message : String(error)",
          "}",
          'console.log("RESULT " + JSON.stringify({ reached, refusal }))',
        ].join("\n"),
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
          TERMINFO_DISPOSABLE_RECEIPT: "",
          // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
          TERMINFO_DARWIN_INPUT_HELPER: "",
          TERMINFO_RUNTIME_PROVENANCE: launcherConfig === "" ? "" : provenancePath,
          TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        },
        encoding: "utf8",
        timeout: 15_000,
      },
    )
    const line = /RESULT (\{.*\})/.exec(result.stdout)?.[1]
    if (!line) throw new Error(`clipboard fixture printed no RESULT line; stderr: ${result.stderr}`)
    const observed = JSON.parse(line) as { reached: boolean; refusal?: string }
    expect(observed.refusal ?? "").not.toMatch(/differs from runtime provenance/)
    expect(observed.refusal ?? "").not.toMatch(/reading 'config'/)
    expect(observed).toEqual({ reached: true })
  },
)
describe("private finite daemon startup", () => {
  // @cto D5 (#30518): the owned-process arm captures through the SAME Darwin pixel install as the
  // hosted arm, for the pid its owner proof verified, and refuses by name when there is none.
  it("installs the Darwin pixel capture for the owned process arm on its verified owner pid", () => {
    const { stderr, observed } = runDarwinProcessCaptureFixture(4242)
    expect(observed).toEqual({ appPids: [4242], calibrationCalls: 1 })
    // #30723 (@cto PROCEED, 24 Dec): the owned process arm installs input now. Its capture bound window 791 and the
    // assertion names the run's tab tty, so the install reaches the adapter and refuses there by name — the fact
    // this fixture proves is that the arm no longer measures with no input line at all.
    expect(stderr).toContain(
      "collector.inputInstall refused: macOS input requires the built helper: " +
        "TERMINFO_DARWIN_INPUT_HELPER is unset and no helper path was given",
    )
  })

  // 33845: the owned iTerm2 arm pins the capture to the CG window its owner census proved new, as
  // Terminal.app pins its asserted window.
  it("pins the owned iTerm2 capture to its asserted CG window on the owned host", () => {
    const { observed } = runDarwinProcessCaptureFixture(4242, { provider: "iterm2", windowId: 41 })
    expect(observed).toMatchObject({ appPids: [4242], captureOptions: [{ expectedWindowId: 41 }] })
    const other = runDarwinProcessCaptureFixture(4242, { provider: "kitty" })
    expect(other.observed).toMatchObject({ captureOptions: [{ expectedWindowId: null }] })
  })

  it("refuses an owned-process capture by name when the verified owner reports no pid", () => {
    const { observed } = runDarwinProcessCaptureFixture(undefined)
    expect(observed).toEqual({
      appPids: [],
      calibrationCalls: 0,
      refusal: "Verified process terminal has no measured app PID for capture",
    })
  })

  // Piece 35c (#34529, real run 52989200552 VS Code): helpers.ts builds whole-window series requests
  // (locate + windowComparison, neither cells nor pixelGeometry). Drive the real modes.synchronized-output
  // probe through collectProbeRun -> serve.ts's captureSeries wrapper -> finishCapture so the real caller
  // and real request shape are tested together (not a hand-written request).
  it("runs modes.synchronized-output through serve.ts captureSeries with helpers.ts's whole-window requests and calibrated textArea", () => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-sync-series-"))
    const script = `
      import { mock } from "bun:test"
      import { mkdirSync } from "node:fs"
      Object.defineProperty(process, "platform", { value: "darwin" })
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
      const captureCore = await import("./packages/terminfo.dev/src/capture-core.ts")
      // Stored values from VS Code 1.151.0 run 52989200552: 39x133 grid, 7x14 cell, 931x546 at (73,76), sentinel [188,63,188].
      const geometry = { status: "measured", rows: 39, cols: 133 }
      const pixelGeometry = { cellWidth: 7, cellHeight: 14, textWidth: 931, textHeight: 546 }
      const originPoint = { x: 73, y: 76 }
      const sentinelRgb = [188, 63, 188]
      const width = 1040
      const height = 650
      const makeRgba = (sentinelOn, chromeTick) => {
        const rgba = Buffer.alloc(width * height * 4)
        for (let i = 0; i < rgba.length; i += 4) {
          rgba[i] = 24; rgba[i + 1] = 24; rgba[i + 2] = 24; rgba[i + 3] = 255
        }
        // Outside text area (chrome jitter at 5,5): must NOT break textArea comparison.
        if (chromeTick) {
          const ci = (5 * width + 5) * 4
          rgba[ci] = 200; rgba[ci + 1] = 200; rgba[ci + 2] = 200
        }
        // Paint sentinel at cell (1,133): x = 73 + 132*7 = 997, y = 76.
        if (sentinelOn) {
          for (let dy = 0; dy < 14; dy++) {
            for (let dx = 0; dx < 7; dx++) {
              const pi = ((76 + dy) * width + (997 + dx)) * 4
              rgba[pi] = sentinelRgb[0]; rgba[pi + 1] = sentinelRgb[1]; rgba[pi + 2] = sentinelRgb[2]
            }
          }
        }
        return rgba
      }
      let mode2026 = false
      let painted = false
      let heldDirty = false
      let seriesCalls = 0
      let shotIndex = 0
      const realDateNow = Date.now.bind(Date)
      let fakeNow = realDateNow()
      Date.now = () => fakeNow
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: "com.microsoft.VSCode", version: "1.151.0", os: "macos", osVersion: "26.7.3" })
      }))
      mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt,
        readDisposableReceipt: () => undefined,
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => ({ basis: "disposable", scope: "process" }),
        createOwnedTerminal: async () => ({
          geometryAtGrant: geometry,
          geometrySource: "stty size fixture",
          appPid: 4242,
          hostedAppId: "com.microsoft.VSCode",
          summary: JSON.stringify({ preflightIdentity: { pid: process.pid, startedAtEpochSeconds: 1792698257, launchRunId: "a".repeat(32) } }),
          readGeometry: async () => geometry,
          dispose: async () => {},
        })
      }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async (callback) => callback(),
        drainStdin: async () => {},
        writeTTY: (bytes) => {
          if (bytes.includes("[?2026h")) mode2026 = true
          if (bytes.includes("[45m ")) {
            if (mode2026) heldDirty = true
            else painted = true
          }
          if (bytes.includes("[0m \\x1b8") || (bytes.includes("[0m ") && !bytes.includes("[45m "))) {
            painted = false
            heldDirty = false
          }
          if (bytes.includes("[?2026l")) {
            mode2026 = false
            if (heldDirty) { painted = true; heldDirty = false }
          }
        },
        queryWithSentinelOutcome: async (sequence, pattern) => {
          const raw = sequence.includes("[?2026$p") ? "\\x1b[?2026;2$y\\x1b[?1;2c"
            : sequence.includes("[18t") ? "\\x1b[8;39;133t\\x1b[?1;2c"
            : sequence.includes("[16t") ? "\\x1b[6;14;7t\\x1b[?1;2c"
            : sequence.includes("[14t") ? "\\x1b[4;546;931t\\x1b[?1;2c"
            : "\\x1b[?1;2c"
          return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
        },
        queryWithSentinel: async (sequence, pattern) => {
          const raw = sequence.includes("[?2026$p") ? "\\x1b[?2026;2$y\\x1b[?1;2c"
            : sequence.includes("[18t") ? "\\x1b[8;39;133t\\x1b[?1;2c"
            : "\\x1b[?1;2c"
          return pattern.exec(raw)
        },
      }))
      mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
        createDarwinCapture: async (directory) => {
          mkdirSync(directory, { recursive: true })
          const takeShot = async (checkpoint, origin, extraSource) => {
            shotIndex++
            const isHeld = checkpoint.label === "synchronized-output held"
            const rgba = makeRgba(painted, isHeld)
            const png = Buffer.from("fake-png-" + shotIndex)
            const result = await captureCore.finishCapture({
              directory,
              onRetained: () => {},
              checkpoint,
              source: { bytes: png, format: "png", width, height, ...extraSource },
              png,
              decoded: { width, height, rgba },
              origin,
              trace: { platform: "darwin", series: Boolean(extraSource.captureStartedAt), shotIndex },
            })
            return { decoded: { width, height, rgba }, result }
          }
          return {
            installCensus: { window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 0, width, height } }, observations: {}, ownedWindows: [], takenAt: "2026-12-31T15:23:52.000Z" },
            capture: async (cp) => { throw new Error("unexpected cropped capture: " + cp.label) },
            captureRaw: async (cp) => {
              fakeNow += 50
              return takeShot(cp, () => { throw new Error("raw capture cannot map cells") }, { capturedAt: fakeNow })
            },
            writesDuringSettle: false,
            captureSeries: async (requests, origin, verifyEndOrigin) => {
              seriesCalls++
              const out = []
              for (const req of requests) {
                if (req.offsetMs > 0) fakeNow += req.offsetMs
                req.beforeShot?.()
                const captureStartedAt = fakeNow
                fakeNow += 120
                const capturedAt = fakeNow
                const { result } = await takeShot(req.checkpoint, origin, { captureStartedAt, capturedAt })
                out.push(result)
              }
              if (verifyEndOrigin) await verifyEndOrigin()
              return out
            },
          }
        }
      }))
      mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
        calibrateCaptureOrigin: async () => ({
          origin: originPoint,
          pixelGeometry,
          basis: "measured by complete raster calibration",
          sentinel: { form: "basic", rgb: sentinelRgb },
          rasterBasis: "fixture 39x133 7x14 931x546 at 73,76",
        })
      }))
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      globalThis.__TERMINFO_BUNDLED_SUITE__ = {
        manifest: {
          schemaVersion: 4,
          catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
          probeHash: "a".repeat(12),
          probes: { term: unified.ALL_PROBES.map((p) => p.id).sort() },
        },
        collectorRevision: "b".repeat(40),
      }
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      const run = await collectProbeRun({
        ids: ["modes.synchronized-output"],
      })
      const row = run.results.find((entry) => entry.featureId === "modes.synchronized-output")
      const heldFrames = (row?.frames ?? []).filter((f) => f.label === "synchronized-output held")
      console.log("RESULT " + JSON.stringify({
        seriesCalls,
        status: row?.status,
        reason: row?.reason,
        frameCount: row?.frames?.length ?? 0,
        heldComparisons: heldFrames.map((f) => f.windowComparison),
      }))
    `
    const result = spawnSync(process.execPath, ["-e", script], {
      cwd: packageRoot,
      env: {
        ...process.env,
        HOME: home,
        TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
        TERMINFO_DISPOSABLE_RECEIPT: "hardware-receipt-fixture",
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_RUNTIME_PROVENANCE: "",
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
      },
      encoding: "utf8",
      timeout: 15_000,
    })
    const line = /RESULT (\{.*\})/.exec(result.stdout)?.[1]
    if (!line) throw new Error(`sync series fixture printed no RESULT line; stderr: ${result.stderr}`)
    const observed = JSON.parse(line) as {
      seriesCalls: number
      status: string
      reason?: string
      frameCount: number
      heldComparisons: Array<{
        textArea?: { x: number; y: number; width: number; height: number }
        changedInsideTextArea?: number
        changedOutsideTextArea?: number
      }>
    }
    expect({ status: observed.status, reason: observed.reason, seriesCalls: observed.seriesCalls }).toEqual({
      status: "supported",
      reason: expect.any(String),
      seriesCalls: 2,
    })
    expect(observed.frameCount).toBe(10)
    expect(observed.heldComparisons).toHaveLength(2)
    for (const cmp of observed.heldComparisons) {
      expect(cmp.textArea).toEqual({ x: 73, y: 76, width: 931, height: 546 })
      expect(cmp.changedInsideTextArea).toBe(0)
      expect(cmp.changedOutsideTextArea).toBeGreaterThan(0)
    }
  })

  // Piece 35c (#34529): sgr.blink's series stays as it is — still passes cells + pixelGeometry through
  // serve.ts's captureSeries with calibrated origin and refuses uncropped/uncalibrated sgr.blink series.
  it("keeps sgr.blink series calibration requirement unchanged through serve.ts captureSeries", () => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-blink-series-"))
    const script = `
      import { mock } from "bun:test"
      import { mkdirSync } from "node:fs"
      Object.defineProperty(process, "platform", { value: "darwin" })
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
      const geometry = { status: "measured", rows: 39, cols: 133 }
      const pixelGeometry = { cellWidth: 7, cellHeight: 14, textWidth: 931, textHeight: 546 }
      const originPoint = { x: 73, y: 76 }
      let sawOrigin = null
      let sawVerifyEnd = false
      let sawCells = false
      let sawPixelGeometry = false
      let rejectedUncropped = ""
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: "com.microsoft.VSCode", version: "1.151.0", os: "macos", osVersion: "26.7.3" })
      }))
      mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt,
        readDisposableReceipt: () => undefined,
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => ({ basis: "disposable", scope: "process" }),
        createOwnedTerminal: async () => ({
          geometryAtGrant: geometry,
          geometrySource: "stty size fixture",
          appPid: 4242,
          hostedAppId: "com.microsoft.VSCode",
          summary: JSON.stringify({ preflightIdentity: { pid: process.pid, startedAtEpochSeconds: 1792698257, launchRunId: "a".repeat(32) } }),
          readGeometry: async () => geometry,
          dispose: async () => {},
        })
      }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async (callback) => callback(),
        drainStdin: async () => {},
        writeTTY: () => {},
        queryWithSentinelOutcome: async (sequence, pattern) => {
          const raw = sequence.includes("[18t") ? "\\x1b[8;39;133t\\x1b[?1;2c"
            : sequence.includes("[16t") ? "\\x1b[6;14;7t\\x1b[?1;2c"
            : sequence.includes("[14t") ? "\\x1b[4;546;931t\\x1b[?1;2c"
            : "\\x1b[?1;2c"
          return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
        },
        queryWithSentinel: async (sequence, pattern) => pattern.exec(sequence.includes("[18t") ? "\\x1b[8;39;133t\\x1b[?1;2c" : "\\x1b[?1;2c"),
      }))
      mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
        createDarwinCapture: async (directory) => {
          mkdirSync(directory, { recursive: true })
          const makeFrame = (label, role) => ({
            frame: { kind: "pixels", role, label, capturedAt: Date.now(), captureStartedAt: Date.now(), ref: "sha256:" + "a".repeat(64), pixelsDigest: "sha256:" + "a".repeat(64), regionDigest: "sha256:" + "b".repeat(64), controlRegionDigest: "sha256:" + "c".repeat(64) },
            trace: { platform: "darwin" },
          })
          return {
            installCensus: { window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 0, width: 1040, height: 650 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-31T15:23:52.000Z" },
            capture: async (cp) => makeFrame(cp.label, cp.role),
            captureRaw: async (cp) => ({ decoded: { width: 1040, height: 650, rgba: Buffer.alloc(1040 * 650 * 4) }, result: makeFrame(cp.label, cp.role) }),
            writesDuringSettle: false,
            captureSeries: async (requests, origin, verifyEndOrigin) => {
              sawOrigin = typeof origin === "object" && origin !== null ? origin.origin : typeof origin
              sawVerifyEnd = typeof verifyEndOrigin === "function"
              sawCells = requests.every((r) => r.checkpoint.cells !== undefined)
              sawPixelGeometry = requests.every((r) => r.checkpoint.pixelGeometry !== undefined)
              return requests.map((r) => makeFrame(r.checkpoint.label, r.checkpoint.role))
            },
          }
        }
      }))
      mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
        calibrateCaptureOrigin: async () => ({
          origin: originPoint,
          pixelGeometry,
          basis: "measured by complete raster calibration",
          rasterBasis: "fixture 39x133 7x14 931x546 at 73,76",
        })
      }))
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const probeDefs = await import("@terminfo/probe-defs")
      const origBlink = probeDefs.ALL_PROBES.find((p) => p.id === "sgr.blink")
      const origTerm = origBlink.term
      origBlink.term = async (ctx) => {
        try {
          await ctx.captureSeries([{ offsetMs: 0, request: { role: "target", label: "uncropped blink" } }])
        } catch (err) {
          rejectedUncropped = err instanceof Error ? err.message : String(err)
        }
        return origTerm(ctx)
      }
      globalThis.__TERMINFO_BUNDLED_SUITE__ = {
        manifest: {
          schemaVersion: 4,
          catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
          probeHash: "a".repeat(12),
          probes: { term: unified.ALL_PROBES.map((p) => p.id).sort() },
        },
        collectorRevision: "b".repeat(40),
      }
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      await collectProbeRun({ ids: ["sgr.blink"] })
      console.log("RESULT " + JSON.stringify({ sawOrigin, sawVerifyEnd, sawCells, sawPixelGeometry, rejectedUncropped }))
    `
    const result = spawnSync(process.execPath, ["-e", script], {
      cwd: packageRoot,
      env: {
        ...process.env,
        HOME: home,
        TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
        TERMINFO_DISPOSABLE_RECEIPT: "hardware-receipt-fixture",
        TERMINFO_DARWIN_INPUT_HELPER: "",
        TERMINFO_RUNTIME_PROVENANCE: "",
        TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
      },
      encoding: "utf8",
      timeout: 15_000,
    })
    const line = /RESULT (\{.*\})/.exec(result.stdout)?.[1]
    if (!line) throw new Error(`blink series fixture printed no RESULT line; stderr: ${result.stderr}`)
    const observed = JSON.parse(line) as {
      sawOrigin: { x: number; y: number } | string | null
      sawVerifyEnd: boolean
      sawCells: boolean
      sawPixelGeometry: boolean
      rejectedUncropped: string
    }
    expect(observed.sawOrigin).toEqual({ x: 73, y: 76 })
    expect(observed.sawCells).toBe(true)
    expect(observed.sawPixelGeometry).toBe(true)
    expect(observed.rejectedUncropped).toBe("sgr.blink series capture requires calibrated capture geometry")
  })

  it("reports the same named capture refusal for the first and later probes when Darwin calibration fails", () => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-calibration-"))
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `
        import { mock } from "bun:test"
        import assert from "node:assert/strict"
        Object.defineProperty(process, "platform", { value: "darwin" })
        const tty = await import("./packages/terminfo.dev/src/tty.ts")
        const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
        const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
        let calibrationCalls = 0, unexpectedCaptures = 0
        const geometry = { status: "measured", rows: 24, cols: 80 }
        mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
          detectTerminal: () => ({ name: "ghostty", version: "1.3.1", os: "macos", osVersion: "fixture" })
        }))
        // Hardware admission is covered by owned-terminal tests; keep the real collector/batch.
        mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
          ownedTerminalVerifiedFor: () => true,
          createOwnedTerminal: async () => ({ geometryAtGrant: geometry, geometrySource: "fixture",
            appPid: 42, hostedAppId: "ghostty", summary: "owned fixture", readGeometry: async () => geometry, dispose: async () => {} })
        }))
        mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt,
          readDisposableReceipt: () => undefined
        }))
        mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
          withRawMode: async callback => callback(), drainStdin: async () => {},
          queryWithSentinelOutcome: async (sequence, pattern) => {
            const raw = sequence.includes("[18t") ? "\\x1b[8;24;80t"
              : sequence.includes("[16t") ? "\\x1b[6;17;8t"
              : sequence.includes("[14t") ? "\\x1b[4;408;640t"
              : "\\x1bP>|ghostty 1.3.1\\x1b\\\\"
            return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
          }
        }))
        mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
          createDarwinCapture: async () => ({
            installCensus: { window: { id: 791, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
            capture: async () => { unexpectedCaptures++; throw new Error("capture must retain the calibration refusal") },
            captureRaw: async () => { unexpectedCaptures++; throw new Error("capture must retain the calibration refusal") }
          })
        }))
        mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
          calibrateCaptureOrigin: async () => {
            calibrationCalls++
            const error = new Error("Capture calibration fixture: non-solid difference cannot supply an origin")
            error.name = "CaptureCalibrationRefused"
            throw error
          }
        }))
        const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
        globalThis.__TERMINFO_BUNDLED_SUITE__ = {
          manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },
          collectorRevision: "b".repeat(40)
        }
        const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
        const ids = ["extensions.truecolor", "erase.line.all"]
        const run = await collectProbeRun({ ids })
        const selected = run.results.filter(o => ids.includes(o.featureId))
        assert.deepEqual(selected.map(o => o.featureId).sort(), [...ids].sort())
        assert.ok(selected.every(o => o.status === "probe-todo"))
        assert.ok(selected.every(o => /Capture calibration fixture: non-solid difference/.test(o.reason ?? "")))
        assert.equal("ungradedDiagnostics" in run, false)
        assert.equal(calibrationCalls, 1)
        assert.equal(unexpectedCaptures, 0)
      `,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          TERMINFO_CAPTURE_DIRECTORY: join(home, "captures"),
          TERMINFO_DISPOSABLE_RECEIPT: "hardware-receipt-fixture",
          // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
          TERMINFO_DARWIN_INPUT_HELPER: "",
          TERMINFO_RUNTIME_PROVENANCE: "",
          TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        },
        encoding: "utf8",
        timeout: 5000,
      },
    )
    expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
    expect(result.status).toBe(0)
  })

  // Terminal.app answered no CSI 16 t on a github-hosted runner and its own text area did not
  // divide into whole pixels (860x120, 467x30), so 51 rows were left ungraded with one refusal
  // message and the whole run was inadmissible as suite-incomplete (28785). A terminal whose cells
  // cannot be mapped is a run WITHOUT a capture adapter: every probe then takes its own no-capture
  // branch, the suite is complete, and the run records why it could not calibrate.
  it("attempts raster calibration when hosted Darwin window replies do not supply cells", () => {
    const result = runHostedDarwinFixture(
      `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      Object.defineProperty(process, "platform", { value: "darwin" })
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const geometry = { status: "measured", rows: 30, cols: 120, at: "2026-10-15T00:00:00.000Z", source: "fixture", stdout: "30 120\\n", stderr: "" }
      const silent = { match: null, reason: "timeout", raw: "", rawBase64: "" }
      let frames = 0, calibrations = 0
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: "terminal-app", version: "2.15", os: "macos", osVersion: "26.6.2" })
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => true,
        createOwnedTerminal: async () => ({ geometryAtGrant: geometry, geometrySource: "fixture", appPid: 5705, hostedAppId: "terminal-app",
          summary: "{}", readGeometry: async () => geometry, dispose: async () => {} })
      }))
      mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt, readDisposableReceipt: () => undefined }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async (cb) => cb(), drainStdin: async () => {},
        query: async () => null, queryWithSentinel: async () => null, queryOutcome: async () => silent,
        queryCursorPosition: async () => null, measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" } as const),
        measureUtf8Decoding: async () => "silent", queryMode: async () => null, readResponse: async () => null,
        queryWithSentinelOutcome: async (sequence, pattern) => {
          const reply = sequence === "\\x1b[14t" ? "\\x1b[4;467;860t"
            : sequence === "\\x1b[18t" ? "\\x1b[8;30;120t"
            : "\\x1b[?1;2c"
          return { raw: reply, rawBase64: Buffer.from(reply).toString("base64"), match: pattern.exec(reply), reason: pattern.test(reply) ? "reply" : "sentinel" }
        }
      }))
      const installCensus = {
        window: { id: 7, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } },
        observations: { sharingState: null, memoryUsage: null, alpha: 1, onscreen: true },
        ownedWindows: [],
        takenAt: "2026-10-22T20:00:00.000Z",
      }
      mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({ createDarwinCapture: async () => ({
        capture: async () => { frames++; throw new Error("no frame may be requested for a refused calibration") },
        captureRaw: async () => { frames++; throw new Error("no frame may be requested for a refused calibration") },
        installCensus,
      }) }))
      mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async () => {
        calibrations++
        throw Object.assign(new Error("Capture calibration nonuniform columns: native fixture has unequal cell edges"), { name: "CaptureCalibrationRefused" })
      } }))
      globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12),
        probes: { term: unified.ALL_PROBES.map((p) => p.id).sort() } }, collectorRevision: "b".repeat(40) }
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      const refused = await collectProbeRun({})
      delete process.env.TERMINFO_CAPTURE_DIRECTORY
      const bare = await collectProbeRun({})
      // Row for row, a refused calibration IS a run with no capture adapter: every row that would
      // have asked for a frame takes the branch it would have taken with no capture at all. Only
      // the NOTE differs, and it must, because a refused run says why (@cto, 28785 REVISE must 1).
      // Compare the same retained facts while excluding the intentionally different refusal reason and wall-clock times.
      const withoutNote = (run) => JSON.parse(JSON.stringify(run.results, (key, value) => ["reason", "startedAt", "completedAt"].includes(key) ? undefined : value))
      assert.deepEqual(withoutNote(refused), withoutNote(bare))
      const noAdapter = (run) => run.results.filter((o) => /screenshot capture requires TERMINFO_CAPTURE_DIRECTORY/.test(o.reason ?? ""))
      const named = refused.results.filter((o) => /this run refused capture geometry: /.test(o.reason ?? ""))
      assert.ok(named.length > 0)
      for (const row of named) assert.ok(noAdapter(bare).some(candidate => candidate.featureId === row.featureId), row.featureId)
      assert.equal(noAdapter(refused).length, 0)
      assert.ok(named.every((o) => /nonuniform columns/.test(o.reason)))
      assert.equal(refused.results.length, globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length)
      assert.equal(bare.results.length, globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length)
      assert.equal("ungradedDiagnostics" in refused, false)
      assert.equal("ungradedDiagnostics" in bare, false)
      // No probe ever saw a capture adapter, and no origin was calibrated for one.
      assert.equal(frames, 0)
      assert.equal(calibrations, 1)
      // A run with NO capture adapter records no calibration at all, so a reader can tell that apart
      // from a terminal that refused to be calibrated.
      assert.equal(bare.rawReplies["collector.captureCalibration"], undefined)
      const fact = JSON.parse(refused.rawReplies["collector.captureCalibration"])
      assert.equal(fact.outcome, "refused")
      assert.equal(fact.basis, undefined)
      assert.equal(fact.geometry, undefined)
      assert.deepEqual(fact.queries.map((q) => [q.sequence, q.reason, q.raw]), [
        ["\\x1b[16t", "sentinel", "\\x1b[?1;2c"],
        ["\\x1b[14t", "reply", "\\x1b[4;467;860t"],
        ["\\x1b[18t", "reply", "\\x1b[8;30;120t"]
      ])
      assert.match(fact.refusal, /Capture calibration nonuniform columns/)
      // #30392 C1/C3: a REFUSED calibration records the install census too — that is exactly the run
      // where a reader needs to know which window the app owned before anything was asked.
      assert.deepEqual(fact.installCensus, installCensus)
    `,
      20_000,
    )
    expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
    expect(result.status).toBe(0)
    // Child limit below the outer test, so a slow child leaves its result (default 5s outer timed out at load 100, 2026-12-09).
  }, 30_000)

  // alacritty answers no CSI 16 t and reports the same text area twice (798x598 over 133x46), which
  // divides into a 6x13 cell — the derived basis the pre-flight must accept. Its rows must decide
  // exactly as they do when the terminal reports the same cell size itself, and the run records
  // WHICH basis the geometry rests on.
  it("installs the capture on a derived alacritty cell size, deciding the same rows as a 16 t report", () => {
    const result = runHostedDarwinFixture(
      `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      import { readdirSync, readFileSync } from "node:fs"
      import { join } from "node:path"
      Object.defineProperty(process, "platform", { value: "darwin" })
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const geometry = { status: "measured", rows: 46, cols: 133, at: "2026-10-15T00:00:00.000Z", source: "fixture", stdout: "46 133\\n", stderr: "" }
      const silent = { match: null, reason: "timeout", raw: "", rawBase64: "" }
      let reportedCellSize = null, frames = 0, calibrationFailure
      const rawTimings = { censusMs: 11, censusInnerMs: 3, imageMs: 17, restoreMs: 23, restoreInnerMs: 5, convertMs: 29 }
      const styledTimings = { censusMs: 31, censusInnerMs: 7, imageMs: 37, restoreMs: 41, restoreInnerMs: 9, convertMs: 43 }
      const sentinelRead = await import("./packages/terminfo.dev/src/sentinel-read.ts")
      // This collector fixture checks trace custody, not the sentinel's pixel oracle (whose
      // own suite uses real changed frames). Execute both callbacks through the served route.
      mock.module("./packages/terminfo.dev/src/sentinel-read.ts", () => ({ ...sentinelRead,
        readThroughSentinel: async input => {
          await input.prePaint()
          return input.capture(() => ({ origin: input.reading, basis: "fixture sentinel" }))
        }
      }))
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: "alacritty", version: "0.17.0", os: "macos", osVersion: "26.6.2" })
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => true,
        createOwnedTerminal: async () => ({ geometryAtGrant: geometry, geometrySource: "fixture", appPid: 42, hostedAppId: "alacritty",
          summary: "{}", readGeometry: async () => geometry, dispose: async () => {} })
      }))
      mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt, readDisposableReceipt: () => undefined }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async (cb) => cb(), drainStdin: async () => {},
        query: async () => null, queryWithSentinel: async () => null, queryOutcome: async () => silent,
        queryCursorPosition: async () => null, measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" } as const),
        measureUtf8Decoding: async () => "silent", queryMode: async () => null, readResponse: async () => null,
        queryWithSentinelOutcome: async (sequence, pattern) => {
          const reply = sequence === "\\x1b[16t" ? (reportedCellSize ?? "\\x1b[?6c")
            : sequence === "\\x1b[14t" ? "\\x1b[4;598;798t"
            : sequence === "\\x1b[18t" ? "\\x1b[8;46;133t"
            : "\\x1bP>|alacritty 0.17.0\\x1b\\\\"
          return { raw: reply, rawBase64: Buffer.from(reply).toString("base64"), match: pattern.exec(reply), reason: pattern.test(reply) ? "reply" : "sentinel" }
        }
      }))
      mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({ createDarwinCapture: async () => ({
        installCensus: { window: { id: 791, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
        capture: async (checkpoint) => {
          frames++
          // A fixture frame: byte-stable across two reads of one static frame, and painted exactly
          // when the sentinel glyph is asked for, so the oracle's paint witness proves out.
          const painted = checkpoint.label.includes("paint witness")
          return { frame: { role: checkpoint.role, ref: "sha256:" + (painted ? "d" : "a").repeat(64), capturedAt: 1,
            label: checkpoint.label, regionDigest: "sha256:" + (painted ? "e" : "b").repeat(64),
            pixelsDigest: "sha256:" + "c".repeat(64) }, trace: { captureCommand: "fixture", ...styledTimings } }
        },
        captureRaw: async (checkpoint) => {
          frames++
          return { result: { frame: { role: checkpoint.role, ref: "sha256:" + "f".repeat(64), capturedAt: 1,
            label: checkpoint.label, regionDigest: "sha256:" + "b".repeat(64), pixelsDigest: "sha256:" + "c".repeat(64) },
            trace: { captureCommand: "fixture", ...rawTimings } }, decoded: { width: 1, height: 1, rgba: Buffer.alloc(4) } }
        }
      }) }))
      mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async ({ pixelGeometry, captureRaw, collectorLaunched }) => {
        assert.equal(collectorLaunched, true)
        // A restore timeout has already taken its screenshots; the failure draft must keep them (30666).
        if (calibrationFailure?.name === "CaptureRestoreFailed") {
          await captureRaw("restore grid paint", Date.now() + 1000)
          await captureRaw("restore grid paint confirmation", Date.now() + 1000)
        }
        if (calibrationFailure) throw calibrationFailure
        assert.deepEqual(pixelGeometry, { cellWidth: 6, cellHeight: 13, textWidth: 798, textHeight: 598 })
        return { origin: { x: 0, y: 0 }, pixelGeometry: { cellWidth: 6, cellHeight: 13, textWidth: 798, textHeight: 598 },
          basis: "fixture complete raster", sentinel: { form: "basic", rgb: [255, 0, 255] } }
      } }))
      globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12),
        probes: { term: unified.ALL_PROBES.map((p) => p.id).sort() } }, collectorRevision: "b".repeat(40) }
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      const derived = await collectProbeRun({})
      reportedCellSize = "\\x1b[6;13;6t"
      const reported = await collectProbeRun({})
      const originalTimeout = new Error("solid grid paint witness timeout")
      calibrationFailure = Object.assign(new Error("Capture calibration restore failed: Capture calibration restore grid paint: paint witness timeout after capture", { cause: originalTimeout }), { name: "CaptureRestoreFailed" })
      await assert.rejects(collectProbeRun({}), error => error === calibrationFailure)
      const failed = readdirSync(process.env.TERMINFO_CAPTURE_DIRECTORY).filter((name) => name.endsWith(".draft.json"))
        .map((name) => JSON.parse(readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, name), "utf8")))
        .filter((draft) => draft.rawReplies["collector.failure"] === calibrationFailure.message)
      assert.equal(failed.length, 1)
      assert.deepEqual(JSON.parse(failed[0].rawReplies["collector.captureCalibration.trace"] ?? "{}").captures?.map(({ frame }) => [frame.label, frame.capturedAt, frame.ref]), [
        ["restore grid paint", 1, "sha256:" + "f".repeat(64)],
        ["restore grid paint confirmation", 1, "sha256:" + "f".repeat(64)],
      ])
      calibrationFailure = new Error("Original capture adapter I/O failure", { cause: originalTimeout })
      await assert.rejects(collectProbeRun({}), error => error === calibrationFailure)
      // Actual iTerm2 41555062118: census command killed at the capture deadline,
      // then no baseline available for restoration. Complete with the named gap,
      // preserving both errors and the native command evidence, never a grade.
      const censusFailure = Object.assign(new Error("osascript window census killed"), {
        captureCommand: { file: "/usr/bin/osascript", args: ["-l", "JavaScript"],
          killed: true, signal: "SIGKILL", code: null, stdoutBase64: "", stderrBase64: "" },
      })
      calibrationFailure = Object.assign(new AggregateError([censusFailure, new Error("Secondary restoration unverified: no confirmed baseline image")],
        "osascript window census killed; secondary capture restoration failure: no confirmed baseline image", { cause: censusFailure }), { name: "CaptureRestoreFailed" })
      const unavailable = await collectProbeRun({})
      const unavailableFact = JSON.parse(unavailable.rawReplies["collector.captureCalibration"])
      assert.equal(unavailable.results.length, globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length)
      assert.equal(unavailableFact.outcome, "refused")
      assert.match(unavailableFact.refusal, /^osascript window census killed; secondary capture restoration failure/)
      assert.deepEqual(unavailableFact.causes[1].captureCommand, censusFailure.captureCommand)
      assert.ok(!unavailable.results.some(o => o.assertionType === "screenshot"))
      assert.ok(unavailable.results.some(o => /this run refused capture geometry: osascript window census killed/.test(o.reason ?? "")))
      calibrationFailure = Object.assign(new Error("Capture calibration paint not observed: solid grid paint witness timeout", { cause: originalTimeout }), { name: "CaptureCalibrationRefused" })
      const unseen = await collectProbeRun({})
      assert.equal(unseen.results.length, globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length)
      assert.equal("ungradedDiagnostics" in unseen, false)
      assert.equal(JSON.parse(unseen.rawReplies["collector.captureCalibration"]).outcome, "refused")
      assert.match(JSON.parse(unseen.rawReplies["collector.captureCalibration"]).refusal, /paint not observed/)
      assert.deepEqual(JSON.parse(unseen.rawReplies["collector.captureCalibration"]).causes, [
        { name: "CaptureCalibrationRefused", message: calibrationFailure.message },
        { name: "Error", message: originalTimeout.message },
      ])
      assert.ok(!unseen.results.some(o => o.assertionType === "screenshot"))
      calibrationFailure = undefined
      delete process.env.TERMINFO_CAPTURE_DIRECTORY
      reportedCellSize = null
      const bare = await collectProbeRun({})
      const cell = { cellWidth: 6, cellHeight: 13, textWidth: 798, textHeight: 598 }
      const derivedFact = JSON.parse(derived.rawReplies["collector.captureCalibration"])
      assert.equal(derivedFact.outcome, "installed")
      assert.equal(derivedFact.basis, "measured by complete raster calibration")
      assert.equal(derivedFact.rasterBasis, "fixture complete raster")
      assert.deepEqual(derivedFact.geometry, cell)
      const reportedFact = JSON.parse(reported.rawReplies["collector.captureCalibration"])
      assert.equal(reportedFact.basis, "measured by complete raster calibration")
      assert.deepEqual(reportedFact.geometry, cell)
      assert.equal(bare.rawReplies["collector.captureCalibration"], undefined)
      // The derived basis still reaches pixels; RIS rows may renew its calibration within a run.
      assert.ok(frames > 0)
      // #35145: raw pre-paint acquisitions stay in the existing calibration trace; styled
      // acquisitions stay in the row trace. Both retain their own buckets, not caller totals.
      const rawCaptures = JSON.parse(derived.rawReplies["collector.captureCalibration.trace"]).captures
      const prePaint = rawCaptures.filter(({ frame }) => frame.label.endsWith(": pre-paint"))
      const styled = JSON.parse(derived.rawReplies["sgr.bold"]).captures
      assert.ok(prePaint.length > 0)
      assert.ok(styled.length > 0)
      for (const capture of prePaint) assert.deepEqual(capture.trace, { captureCommand: "fixture", ...rawTimings })
      for (const capture of styled) {
        for (const [key, value] of Object.entries(styledTimings)) assert.equal(capture.trace[key], value)
      }
      // Capture labels can include independently allocated image IDs; compare all deciding pixel facts, not those labels.
      const pixels = (run) => JSON.parse(JSON.stringify(run.results.filter((o) => o.assertionType === "screenshot"), (key, value) => ["startedAt", "completedAt", "label"].includes(key) ? undefined : value))
      assert.ok(pixels(derived).length > 0)
      assert.deepEqual(pixels(derived), pixels(reported))
      assert.deepEqual(pixels(bare), [])
      assert.equal(derived.results.length, globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length)
      assert.equal(reported.results.length, globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length)
      assert.equal("ungradedDiagnostics" in derived, false)
      assert.equal("ungradedDiagnostics" in reported, false)
    `,
      360_000,
    )
    expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
    expect(result.status).toBe(0)
    // GitHub killed this child at 90s on 875c2bc. A local run then took 129s.
    // Keep the child's limit below the outer test so a wedged child leaves its diagnostic result.
  }, 420_000)

  // @cto 0df0bf30 condition, driven per @cto 4cff86e5: a read taken as a plain crop after the
  // sentinel was retired must stay visibly so WHERE RESULTS ARE GRADED, per row, not only on the
  // run. Four rows in one fixture: a parser row that paints no sentinel, then a row whose second
  // sentinel read throws the same wide verdict sentinel-read.test.ts drives, then a later anchored
  // row, then another parser row. The same ids run twice - once clean (green control) and once with
  // the wide read (red) - so the keys are shown to follow the retirement and not the row list.
  it("names every row whose crop fell back to a plain read after the sentinel was retired (33981)", () => {
    const result = runHostedDarwinFixture(
      `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      Object.defineProperty(process, "platform", { value: "darwin" })
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const geometry = { status: "measured", rows: 46, cols: 133, at: "2026-10-15T00:00:00.000Z", source: "fixture", stdout: "46 133\\n", stderr: "" }
      const silent = { match: null, reason: "timeout", raw: "", rawBase64: "" }
      const timings = { censusMs: 1, censusInnerMs: 1, imageMs: 1, restoreMs: 1, restoreInnerMs: 1, convertMs: 1 }
      const sentinelRead = await import("./packages/terminfo.dev/src/sentinel-read.ts")
      // throwOn is the 1-based sentinel read that retires the anchor; 0 serves every read.
      let throwOn = 0
      const served = []
      mock.module("./packages/terminfo.dev/src/sentinel-read.ts", () => ({ ...sentinelRead,
        readThroughSentinel: async input => {
          served.push(input.label)
          if (served.length === throwOn)
            throw new sentinelRead.SentinelPaintWiderThanCell(
              input.label + ": every region that changed is wider than one cell — one changed region, 16 px in a 4x4 box at 0,0 against a 2x2 cell. Either the terminal drew U+2588 across two columns, or this frame changed over a wide area rather than at the pair; both make the pair unusable as an anchor, so this run stops anchoring its reads on the sentinel")
          await input.prePaint()
          return input.capture(() => ({ origin: input.reading, basis: "fixture sentinel" }))
        }
      }))
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: "alacritty", version: "0.17.0", os: "macos", osVersion: "26.6.2" })
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => true,
        createOwnedTerminal: async () => ({ geometryAtGrant: geometry, geometrySource: "fixture", appPid: 42, hostedAppId: "alacritty",
          summary: "{}", readGeometry: async () => geometry, dispose: async () => {} })
      }))
      mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt, readDisposableReceipt: () => undefined }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async (cb) => cb(), drainStdin: async () => {},
        query: async () => null, queryWithSentinel: async () => null, queryOutcome: async () => silent,
        queryCursorPosition: async () => null, measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" } as const),
        measureUtf8Decoding: async () => "silent", queryMode: async () => null, readResponse: async () => null,
        queryWithSentinelOutcome: async (sequence, pattern) => {
          const reply = sequence === "\\x1b[16t" ? "\\x1b[?6c"
            : sequence === "\\x1b[14t" ? "\\x1b[4;598;798t"
            : sequence === "\\x1b[18t" ? "\\x1b[8;46;133t"
            : "\\x1bP>|alacritty 0.17.0\\x1b\\\\"
          return { raw: reply, rawBase64: Buffer.from(reply).toString("base64"), match: pattern.exec(reply), reason: pattern.test(reply) ? "reply" : "sentinel" }
        }
      }))
      mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({ createDarwinCapture: async () => ({
        installCensus: { window: { id: 791, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
        capture: async (checkpoint) => ({ frame: { role: checkpoint.role, ref: "sha256:" + "a".repeat(64), capturedAt: 1,
          label: checkpoint.label, regionDigest: "sha256:" + "b".repeat(64), pixelsDigest: "sha256:" + "c".repeat(64) }, trace: { captureCommand: "fixture", ...timings } }),
        captureRaw: async (checkpoint) => ({ result: { frame: { role: checkpoint.role, ref: "sha256:" + "f".repeat(64), capturedAt: 1,
          label: checkpoint.label, regionDigest: "sha256:" + "b".repeat(64), pixelsDigest: "sha256:" + "c".repeat(64) },
          trace: { captureCommand: "fixture", ...timings } }, decoded: { width: 1, height: 1, rgba: Buffer.alloc(4) } })
      }) }))
      mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async () => ({
        origin: { x: 0, y: 0 }, pixelGeometry: { cellWidth: 6, cellHeight: 13, textWidth: 798, textHeight: 598 },
        basis: "fixture complete raster", sentinel: { form: "basic", rgb: [255, 0, 255] } }) }))
      globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12),
        probes: { term: unified.ALL_PROBES.map((p) => p.id).sort() } }, collectorRevision: "b".repeat(40) }
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      // Row order: a parser row that paints no sentinel, then the row whose second read is the read
      // that retires the anchor, then a later anchored row, then another sentinel-free row.
      const ids = ["cursor.move.absolute", "editing.decsace", "cursor.hide", "cursor.move.home"]
      const controlRun = await collectProbeRun({ ids })
      const controlServed = [...served]
      served.length = 0
      throwOn = 2
      const fallbackRun = await collectProbeRun({ ids })
      const fallbackServed = [...served]
      served.length = 0
      throwOn = 3
      const lateRun = await collectProbeRun({ ids })
      const lateServed = [...served]
      // GREEN control: nothing is wider than a cell, so row 2 anchors on both of its seed reads and
      // the later anchored row on all three. Neither parser row reaches a sentinel read at all.
      assert.equal(controlServed.length, 5, "control: row 2 anchors twice and the later anchored row three times")
      assert.equal(controlRun.rawReplies["collector.sentinelFallback"], undefined, "control: a run that saw no wide frame records no fallback")
      assert.deepEqual(Object.keys(controlRun.rawReplies).filter((key) => key.endsWith(".sentinelFallback")), [], "control: no row and no run carry a fallback")
      // RED: the second read throws the same wide verdict sentinel-read.test.ts drives.
      assert.equal(fallbackServed.length, 2, "the run stops anchoring at the read that retired the sentinel")
      assert.ok(fallbackServed[0].startsWith("editing.decsace"), "the reads that anchored before the fallback belong to row 2, never row 1")
      const fact = fallbackRun.rawReplies["collector.sentinelFallback"]
      assert.ok(fact && fact.includes("wider than one cell"), "the run carries the verdict")
      const keyed = Object.keys(fallbackRun.rawReplies).filter((key) => key.endsWith(".sentinelFallback") && key !== "collector.sentinelFallback").map((key) => key.slice(0, -".sentinelFallback".length)).sort()
      // Row 2 fell back mid-read; the later anchored row was diverted before its first read; the row
      // before row 2 and the sentinel-free row after it were never going to anchor.
      assert.deepEqual(keyed, ["cursor.hide", "editing.decsace"], "exactly row 2 and the later anchored row carry the fallback")
      const rowIds = new Set(fallbackRun.results.map((row) => row.featureId))
      for (const id of keyed) {
        assert.ok(rowIds.has(id), id + " names a real row")
        assert.equal(fallbackRun.rawReplies[id + ".sentinelFallback"], fact, id + " carries the run's own fact")
      }
      for (const id of ["cursor.move.absolute", "cursor.move.home"])
        assert.equal(id + ".sentinelFallback" in fallbackRun.rawReplies, false, id + " paints no sentinel, so no fallback is charged to it")
      // The gap a peer read found in the first version: in the arm above, the row that fell back is
      // also the row that anchors, so a mutant that charged EVERY anchoring row would produce the
      // same key set. Here row 2 finishes both of its anchored reads clean and the later row's first
      // read is the one that throws, so only the row that fell back may carry the key.
      assert.equal(lateServed.length, 3, "the clean row 2 anchors twice before the later row's first read throws")
      assert.ok(lateServed[0].startsWith("editing.decsace") && lateServed[1].startsWith("editing.decsace"), "both of row 2's reads anchored before the retirement")
      assert.ok(lateServed[2].startsWith("Shown steady block cursor"), "the retirement happens on the later row's first read")
      const lateKeyed = Object.keys(lateRun.rawReplies).filter((key) => key.endsWith(".sentinelFallback") && key !== "collector.sentinelFallback").map((key) => key.slice(0, -".sentinelFallback".length)).sort()
      assert.deepEqual(lateKeyed, ["cursor.hide"], "only the row that fell back is charged; the row that anchored cleanly before it is not")
      assert.equal(lateRun.rawReplies["editing.decsace.sentinelFallback"], undefined, "row 2 anchored cleanly, so it carries no fallback")
      assert.equal(lateRun.rawReplies["collector.sentinelFallback"], lateRun.rawReplies["cursor.hide.sentinelFallback"], "the later row's key is the run fact")
    `,
      120_000,
    )
    expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
    expect(result.status).toBe(0)
    // Child limit below the outer test, so a slow child leaves its result (default 5s outer timed out at load 100, 2026-12-09).
  }, 150_000)

  // @cto, 28785 REVISE round 2 must 2: pin EVERY classification site of queryPixelGeometry with
  // one table. A timeout - nothing answered at all, DA1 included - is the one transient cause, and
  // the run aborts by name carrying the replies it read. A sentinel is DA1 answered and then
  // silence through the grace window: the terminal's own measured negative, which completes as a
  // refusal that names itself in the row note. Both DA1-only shapes complete; both timeout shapes
  // abort. (Sites: region-readback.ts 358, 375, 398, 405, 415, 421.)
  it("classifies every geometry refusal by cause, and aborts only on a timeout", () => {
    const result = runHostedDarwinFixture(
      `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      Object.defineProperty(process, "platform", { value: "darwin" })
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const geometry = { status: "measured", rows: 30, cols: 120, at: "2026-10-15T00:00:00.000Z", source: "fixture", stdout: "30 120\\n", stderr: "" }
      const shapes = [
        { name: "358 14 t sentinel after a 16 t reply", six: "reply:\\x1b[6;13;6t", fourteen: "sentinel", eighteen: null,
          expect: "refused", cause: /answered CSI 14 t \\(text area in pixels\\) with sentinel/ },
        { name: "375 a pixel report that did not parse as positive numbers", six: "reply:\\x1b[6;0;6t", fourteen: "reply:\\x1b[4;598;798t", eighteen: null,
          expect: "refused", cause: /did not parse as positive numbers/ },
        { name: "398 DA1 only: 16 t and 14 t both sentinel", six: "sentinel", fourteen: "sentinel", eighteen: null,
          expect: "refused", cause: /CSI 16 t \\(cell size in pixels\\) with sentinel and CSI 14 t \\(text area in pixels\\) with sentinel/ },
        { name: "398 a timeout is the one transient cause", six: "timeout", fourteen: "timeout", eighteen: null,
          expect: "aborts", cause: /with timeout and CSI 14 t \\(text area in pixels\\) with timeout/ },
        { name: "405 DA1 only through the derived path: 18 t sentinel", six: "sentinel", fourteen: "reply:\\x1b[4;467;860t", eighteen: "sentinel",
          expect: "refused", cause: /CSI 18 t \\(text area in characters\\) with sentinel/ },
        { name: "405 the derived path 18 t timeout aborts too", six: "sentinel", fourteen: "reply:\\x1b[4;467;860t", eighteen: "timeout",
          expect: "aborts", cause: /CSI 18 t \\(text area in characters\\) with timeout/ },
        { name: "415 a text area that did not parse as positive numbers", six: "sentinel", fourteen: "reply:\\x1b[4;0;0t", eighteen: "reply:\\x1b[8;30;120t",
          expect: "refused", cause: /text area that did not parse as positive numbers/ },
        { name: "421 the area does not divide into whole pixels (Terminal.app)", six: "sentinel", fourteen: "reply:\\x1b[4;467;860t", eighteen: "reply:\\x1b[8;30;120t",
          expect: "refused", cause: /does not divide into a whole-pixel cell size/ }
      ]
      let mode = shapes[0], frames = 0, calibrations = 0
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: "terminal-app", version: "2.15", os: "macos", osVersion: "26.6.2" })
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => true,
        createOwnedTerminal: async () => ({ geometryAtGrant: geometry, geometrySource: "fixture", appPid: 5705, hostedAppId: "terminal-app",
          summary: "{}", readGeometry: async () => geometry, dispose: async () => {} })
      }))
      mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...receipt, readDisposableReceipt: () => undefined }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async (cb) => cb(), drainStdin: async () => {},
        query: async () => null, queryWithSentinel: async () => null,
        queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
        queryCursorPosition: async () => null, measureRenderedWidth: async () => ({ kind: "no-reply", step: "sample" } as const),
        measureUtf8Decoding: async () => "silent", queryMode: async () => null, readResponse: async () => null,
        queryWithSentinelOutcome: async (sequence, pattern) => {
          // The collector's OWN geometry corroboration asks CSI 18 t before the pre-flight, with a
          // pattern that insists on a non-zero first digit: answer it as the measured grid, always,
          // so it is never confused with the derived geometry path's own 18 t question below.
          if (pattern.source.includes("[1-9][0-9]*")) {
            const raw = "\\x1b[8;30;120t"
            return { match: pattern.exec(raw), reason: "reply", raw, rawBase64: "Z" }
          }
          // XTVERSION (and anything else this fixture does not model) is a separate query: it is
          // answered with DA1's own reply here, which the identity guard reads as "sentinel", never
          // as one of the three geometry replies below.
          if (sequence !== "\\x1b[16t" && sequence !== "\\x1b[14t" && sequence !== "\\x1b[18t") {
            return { match: null, reason: "sentinel", raw: "\\x1b[?1;2c", rawBase64: "Z" }
          }
          const spec = sequence === "\\x1b[16t" ? mode.six : sequence === "\\x1b[14t" ? mode.fourteen : mode.eighteen
          assert.notEqual(spec, null, mode.name + " must never ask " + sequence)
          if (spec === "timeout") return { match: null, reason: "timeout", raw: "", rawBase64: "" }
          if (spec === "sentinel") return { match: null, reason: "sentinel", raw: "\\x1b[?1;2c", rawBase64: "Z" }
          const raw = spec.slice("reply:".length)
          return { match: pattern.exec(raw), reason: "reply", raw, rawBase64: "Z" }
        }
      }))
      mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({ createDarwinCapture: async () => ({
        installCensus: { window: { id: 791, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
        capture: async () => { frames++; throw new Error("no frame may be requested for a refused geometry") },
        captureRaw: async () => { frames++; throw new Error("no frame may be requested for a refused geometry") }
      }) }))
      mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({ calibrateCaptureOrigin: async () => {
        calibrations++
        throw Object.assign(new Error("Capture calibration nonuniform columns: measured unequal cell edges"), { name: "CaptureCalibrationRefused" })
      } }))
      globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12),
        probes: { term: unified.ALL_PROBES.map((p) => p.id).sort() } }, collectorRevision: "b".repeat(40) }
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      const measured = []
      for (const shape of shapes) {
        mode = shape
        let thrown = null
        let run = null
        try {
          run = await collectProbeRun({})
        } catch (error) {
          thrown = error
        }
        if (shape.expect === "refused") {
          assert.equal(thrown, null, shape.name + " must complete, not throw: " + String(thrown === null ? "" : thrown.message))
          const fact = JSON.parse(run.rawReplies["collector.captureCalibration"])
          const named = run.results.filter((o) => /this run refused capture geometry: /.test(o.reason ?? ""))
          measured.push({ name: shape.name, kind: "refused", outcome: fact.outcome, refusal: fact.refusal,
            complete: run.results.length === globalThis.__TERMINFO_BUNDLED_SUITE__.manifest.catalogIds.length, ungraded: Number("ungradedDiagnostics" in run),
            named: named.length, firstNamed: named.length > 0 ? named[0].reason : "" })
        } else {
          measured.push({ name: shape.name, kind: thrown === null ? "completed" : "threw",
            error: thrown === null ? null : thrown.name, message: String(thrown === null ? "" : thrown.message) })
        }
      }
      assert.deepEqual(measured.map((m) => m.name), shapes.map((s) => s.name))
      for (const index of shapes.keys()) {
        const shape = shapes[index]
        const row = measured[index]
        if (shape.expect === "refused") {
          assert.equal(row.kind, "refused", shape.name)
          assert.equal(row.outcome, "refused", shape.name)
          assert.match(row.refusal, /Capture calibration nonuniform columns/, shape.name)
          assert.equal(row.complete, true, shape.name)
          assert.equal(row.ungraded, 0, shape.name)
          assert.ok(row.named > 0, shape.name + " must name the refusal in a row note")
          assert.match(row.firstNamed, /Capture calibration nonuniform columns/, shape.name)
        } else {
          assert.equal(row.kind, "threw", shape.name + " must abort the run")
          assert.equal(row.error, "TerminalGeometryUnmeasurable", shape.name)
          assert.match(row.message, shape.cause, shape.name)
          assert.match(row.message, /REPEAT THE RUN/, shape.name)
          assert.match(row.message, /Replies read: /, shape.name)
        }
      }
      // No geometry was ever installed, in any shape: nothing captured and nothing calibrated.
      assert.equal(frames, 0)
      assert.equal(calibrations, shapes.filter(s => s.expect === "refused").length)
    `,
      60_000,
    )
    expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
    expect(result.status, result.error?.message ?? result.signal ?? result.stderr).toBe(0)
    // Hang protection only: the child runs every refusal shape, 8.5 s idle and past 10 s under a loaded host.
    // Child limit below the outer test, so a slow child leaves its result (2026-12-09).
  }, 90_000)

  it("measures owned subset identity independently, retains feature replies and disposes on refusal", () => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-identity-"))
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      import { parseRunProvenance } from "@terminfo/run-parser"
      import { parseAppLaunchReceipt } from "./packages/run-parser/src/app-launch.ts"
      import { createHash } from "node:crypto"
      const digest = seed => createHash("sha256").update(seed).digest("hex")
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      let raw = "\\x1bP>|kitty(0.49.2)\\x1b\\\\\\x1b[?62;52;c", disposed = 0, calls = [], startupFailure = false
      let launch, expectedBatchVersion
      let terminal={name:"kitty",version:"",os:"linux",osVersion:"fixture"}
      globalThis.__TERMINFO_BUNDLED_SUITE__ = {
        manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },
        collectorRevision: "b".repeat(40)
      }
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({ detectTerminal: () => terminal }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({...owned, createOwnedTerminal: async () => ({
        geometryAtGrant:{status:"measured",rows:24,cols:80},hostedAppId:terminal.name,summary:"owned fixture",dispose:async()=>{disposed++},
        get clipboard(){ if(startupFailure)throw new Error("fixture startup failed after owner acquisition");return undefined }
      })}))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({...tty,
        withRawMode:async callback=>callback(),drainStdin:async()=>{},
        queryWithSentinelOutcome:async(sequence,pattern)=>{
          calls.push(sequence)
          const reply=sequence === "\\x1b[18t" ? "\\x1b[8;24;80t" : raw
          return {raw:reply,rawBase64:Buffer.from(reply).toString("base64"),match:pattern.exec(reply),reason:pattern.test(reply)?"reply":"sentinel"}
        }
      }))
      mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({...unified,runProbeBatch:async options=>{
        if(expectedBatchVersion!==undefined)assert.equal(options.subject.version,expectedBatchVersion,"measured version must reach the batch before callbacks")
        return {
        results:options.draft.results,rawReplies:{"fixture.selected":JSON.stringify(options.ids),...(options.ids.includes("device.xtversion")?{"device.xtversion":"feature-owned reply"}:{})},
        observations:options.ids.map(featureId=>({featureId})), assertions:[],screenshotRefs:[],ungradedDiagnostics:{},suiteComplete:false,
        ...(launch && { appLaunch: launch })
      }}}))
      const {collectProbeRun}=await import("./packages/terminfo.dev/src/serve.ts")
      const ids=unified.ALL_PROBES.filter(p=>p.id!=="device.xtversion").slice(0,10).map(p=>p.id)
      // 28216: the collector COPIES the apparatus-measured launch block into origin.appLaunch, and a
      // batch that carries none leaves the origin without one.
      launch={bundlePath:"/Applications/iTerm.app",cfBundleShortVersionString:"3.6.11",cfBundleVersion:"3.6.11",
        executablePath:"/Applications/iTerm.app/Contents/MacOS/iTerm2",executableSha256:"a".repeat(64),
        sourceArtifact:{path:"/Library/Caches/Homebrew/downloads/iterm2.zip",sha256:"b".repeat(64)}}
      const run=await collectProbeRun({ids,terminalAppOwner:{}})
      // 35130: fixture resources acquired during setup must be released even before runProbeBatch starts.
      startupFailure=true
      const beforeStartupFailure=disposed
      await assert.rejects(collectProbeRun({ids,terminalAppOwner:{}}),/fixture startup failed after owner acquisition/)
      assert.equal(disposed,beforeStartupFailure+1,"dispose acquired resources when startup fails before the batch")
      startupFailure=false
      assert.deepEqual(run.origin,{kind:"collector",appLaunch:launch})
      assert.equal(run.subject.version,"0.49.2")
      assert.deepEqual(JSON.parse(run.rawReplies["fixture.selected"]),ids)
      assert.ok(run.results.every(row=>row.status==="probe-todo"))
      assert.equal(run.rawReplies["device.xtversion"],undefined)
      assert.equal(run.rawReplies["collector.xtversion"],raw)
      assert.deepEqual(calls,["\\x1b[18t","\\x1b[>0q"])
      const query=JSON.parse(run.rawReplies["collector.xtversionQuery"])
      assert.equal(query.sequence,"\\x1b[>0q")
      assert.equal(query.outbound,"\\x1b[>0q\\x1b[c")
      assert.equal(query.rawBase64,Buffer.from(raw).toString("base64"))
      const provenance={executable:{path:"/fixture/kitty",sha256:digest("fixture executable"),version:"kitty 0.49.2"},
        sourceArtifact:{url:"https://example.invalid/kitty.txz",sha256:digest("fixture source artifact")},
        runtime:{imageId:"sha256:"+"e".repeat(64),imageTarSha256:digest("fixture image tar"),arch:"amd64",nixLockRevision:"1".repeat(40),sourceRevision:"b".repeat(40),cleanTree:true,suiteHash:"a".repeat(12)},
        fixture:{definition:"fixture",config:"fixture",font:"fixture",geometry:"80x24",display:"fixture",gl:"fixture"}}
      assert.equal(parseRunProvenance(provenance,run.subject,{probeHash:run.probeHash,sourceRevision:run.sourceRevision},"fixture").executable.version,"kitty 0.49.2")
      const feature=await collectProbeRun({ids:["device.xtversion"],terminalAppOwner:{}})
      assert.equal(feature.rawReplies["device.xtversion"],"feature-owned reply")
      assert.equal(feature.rawReplies["collector.xtversion"],raw)
      launch=undefined
      const unlaunched=await collectProbeRun({ids:["device.xtversion"],terminalAppOwner:{}})
      assert.deepEqual(unlaunched.origin,{kind:"collector"})
      // OSC22 routing cannot consume a version that the collector only assigns after the batch.
      // These payloads are the retained original xterm/WezTerm XTVERSION replies; a new version
      // is forwarded too, so the existing exact-tuple batch test can exclude it.
      const originalRaw=raw,originalTerminal=terminal
      for(const [id,version,payload] of [["xterm","411","XTerm(411)"],["wezterm","0-unstable-2026-10-10","WezTerm 0-unstable-2026-10-10"],["xterm","412","XTerm(412)"]]){
        terminal={name:id,version:"",os:"linux",osVersion:"fixture"}
        raw=String.fromCharCode(27)+"P>|"+payload+String.fromCharCode(27)+String.fromCharCode(92)+String.fromCharCode(27)+"[?64;1;2c"
        expectedBatchVersion=version
        const measured=await collectProbeRun({ids:["device.xtversion"],terminalAppOwner:{}})
        assert.equal(measured.subject.version,version)
      }
      raw=originalRaw;terminal=originalTerminal;expectedBatchVersion=undefined
      const disposedBeforeMalformed=disposed
      launch={bundlePath:"/Applications/iTerm.app",cfBundleShortVersionString:"3.6.11",cfBundleVersion:"3.6.11",
        executablePath:"/Applications/iTerm.app/Contents/MacOS/iTerm2",executableSha256:"a".repeat(64),
        sourceArtifact:{path:"/Library/Caches/Homebrew/downloads/iterm2.zip",sha256:"b".repeat(64)}}
      for(const invalid of ["\\x1b[?62;52;c","\\x1bP>|kitty(0.49.2)"]){
        raw=invalid
        await assert.rejects(collectProbeRun({ids,terminalAppOwner:{}}),/identity: XTVERSION preflight/)
      }
      assert.equal(disposed,disposedBeforeMalformed+2)
      calls=[]
      const nonowned=await collectProbeRun({ids})
      assert.equal(nonowned.subject.version,"unknown")
      assert.equal(nonowned.rawReplies["collector.xtversion"],undefined)
      assert.deepEqual(calls,[])
      // Actual run 38303792334 reported stale detection 1.23.20211.0 despite measured executable
      // ProductVersion 1.21.240823001. Earlier macOS/receipt-copy assertions did not cover this.
      terminal={name:"windows-terminal",version:"1.23.20211.0",os:"windows",osVersion:"fixture"}
      for(const productVersion of ["1.21.240823001","1.21.240823001-build42"]){
        launch=parseAppLaunchReceipt({platform:"win32",executablePath:"C:/runner/WindowsTerminal.exe",
          productVersion,executableSha256:"c3".repeat(32),
          sourceArtifact:{kind:"portable-zip",path:"C:/runner/wt.zip",sha256:"d4".repeat(32)}},"collector","term","fixture")
        process.env.TERMINFO_TARGET_VERSION=productVersion.trim()
        const windows=await collectProbeRun({ids:["device.xtversion"]})
        assert.equal(windows.subject.version,productVersion)
        assert.deepEqual(windows.origin.appLaunch,launch)
      }
      terminal={name:"alacritty",version:"",os:"windows",osVersion:"fixture"}
      launch=parseAppLaunchReceipt({platform:"win32",executablePath:"D:/a/_temp/alacritty/alacritty.exe",
        productVersion:"0.17.0",executableSha256:"c3".repeat(32),
        sourceArtifact:{kind:"portable-exe",path:"D:/a/_temp/Alacritty-v0.17.0-portable.exe",sha256:"c3".repeat(32)},
        mesaRenderer:{upstream:"https://github.com/mmozeiko/build-mesa",version:"26.2.5",
          archivePath:"D:/a/_temp/mesa.7z",archiveSha256:"d4".repeat(32),
          dlls:[{name:"opengl32.dll",path:"D:/a/_temp/alacritty/opengl32.dll",sha256:"e5".repeat(32)}]}},"collector","term","fixture")
      process.env.TERMINFO_TARGET_VERSION=""
      const winAlacritty=await collectProbeRun({ids:["device.xtversion"]})
      assert.equal(winAlacritty.subject.version,"0.17.0")
      assert.deepEqual(winAlacritty.origin.appLaunch,launch)
    `,
      ],
      { cwd: packageRoot, env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 20_000 },
    )
    expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
    expect(result.status).toBe(0)
    // Child limit below the outer test, so a slow child leaves its result (5s child killed at load 100, 2026-12-09).
  }, 30_000)

  it.each(
    [
      // 35140: pixels alone do not prove that the real collector bridges the owned title capability.
      { arm: "process", app: "ghostty", route: "title", retained: true, pid: true },
      { arm: "process", app: "warp", route: "title", retained: true, pid: true },
      // #30723 (@cto PROCEED, 24 Dec): the rented Mac installs a route, and change 2b makes the identity decide which.
      // No identity (GitHub's hosted Mac) posts keys and refuses every pointer verb by name; an identity takes the
      // owned route. Both prove the arm installs and that the fixture reaches the probes, not merely that it speaks.
      { arm: "process", app: "ghostty", route: "title", retained: true, pid: true, input: "installed" },
      // #48439 (@cto 7ebb72d0, 24 Dec): with an identity set the owned route serves Terminal.app alone. Any other
      // program refuses the key cells by name at the route choice, before the install, and never falls back to
      // keys-only: on a machine we keep a second tab may be open, which is the one case that proof cannot see.
      { arm: "process", app: "iterm2", route: "title", retained: true, pid: true, signing: true },
      {
        arm: "process",
        app: "terminal-app",
        route: "title",
        retained: true,
        pid: true,
        input: "installed",
        signing: true,
      },
      { arm: "process", app: "ghostty", route: "title-uninstalled", retained: false, pid: true },
      { arm: "process", app: "ghostty", route: "title-install-refused", retained: true, pid: true },
      { arm: "windowsHosted", app: "kitty", route: "absent", retained: false, pid: true },
      { arm: "windowsHosted", app: "alacritty", route: "absent", retained: false, pid: true },
      { arm: "windowsHosted", app: "alacritty", route: "pixels", retained: true, pid: true },
      { arm: "windowsHosted", app: "alacritty", route: "pixels", retained: true, pid: false },
      { arm: "windowsHosted", app: "windows-terminal", route: "pixels", retained: true, pid: true },
      { arm: "windowsHosted", app: "windows-terminal", route: "pixels", retained: true, pid: true, input: "app-keys" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "traced" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "traced-silent" },
      { arm: "windowsHosted", app: "alacritty", route: "pixels", retained: true, pid: true, input: "traced" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "covered" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "detached" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "vt-off" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "blink" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "still" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "still-off" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "blink-never" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "blink-fast" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "clicks" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "scroll" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "other-build" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "clipboard" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "full-clipboard" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "unlisted" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "clipboard-unlisted" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "clipboard-mixed" },
      { arm: "windowsHosted", app: "conhost", route: "pixels", retained: true, pid: true, input: "vt-drift" },
      { arm: "terminalApp", app: "terminal-app", route: "absent", retained: false, pid: true },
      { arm: "darwinHosted", app: "iterm2", route: "absent", retained: false, pid: true },
      { arm: "darwinHosted", app: "wezterm", route: "absent", retained: false, pid: true, input: "installed" },
      { arm: "darwinHosted", app: "kitty", route: "pixels", retained: true, pid: true, input: "installed" },
      { arm: "darwinHosted", app: "iterm2", route: "pixels", retained: true, pid: true, input: "installed" },
      // #34529: this app's own scroll keys go through the listener, so a key that reaches the program proves nothing.
      {
        arm: "darwinHosted",
        app: "cursor",
        route: "pixels",
        retained: true,
        pid: true,
        input: "installed",
        routeInput: "own-keys",
      },
      { arm: "darwinHosted", app: "kitty", route: "pixels", retained: true, pid: true },
      // #30723 rev 2 / #37249: this subject carries a viewport route that performs its own steps (hosted Ghostty
      // 1.4.0's AppleScript actions). Its own injectKey fixture must not become the run's `input`, and nothing installs.
      { arm: "darwinHosted", app: "ghostty", route: "pixels", retained: true, pid: true, routeInput: "yes" },
      ...["ghostty", "alacritty", "wezterm", "cursor", "com.microsoft.VSCode", "warp", "cmux"].map((app) => ({
        arm: "darwinHosted",
        app,
        route: "pixels",
        retained: true,
        pid: true,
      })),
      { arm: "darwinHosted", app: "iterm2", route: "pixels", retained: true, pid: true },
      { arm: "darwinHosted", app: "cursor", route: "pixels", retained: true, pid: true },
      { arm: "darwinHosted", app: "com.microsoft.VSCode", route: "pixels", retained: true, pid: true },
      {
        arm: "darwinHosted",
        app: "com.microsoft.VSCode",
        route: "pixels",
        retained: true,
        pid: true,
        input: "editor-traced",
      },
      { arm: "darwinHosted", app: "cursor", route: "pixels", retained: true, pid: true, input: "editor-traced" },
      { arm: "darwinHosted", app: "iterm2", route: "pixels", retained: true, pid: true, input: "editor-traced" },
      { arm: "darwinHosted", app: "terminal-app", route: "pixels", retained: true, pid: true },
      { arm: "terminalApp", app: "terminal-app", route: "pixels", retained: true, pid: true },
      {
        arm: "terminalApp",
        app: "terminal-app",
        route: "platform-refused",
        retained: true,
        pid: true,
        platform: "linux",
      },
      { arm: "terminalApp", app: "terminal-app", route: "owner-refused", retained: true, pid: true, ownerFails: true },
      { arm: "darwinHosted", app: "iterm2", route: "pixels", retained: true, pid: false },
    ].map((row) => ({ input: "real", ...row })),
  )(
    "handles $arm $app capture route $route (retained=$retained, pid=$pid, input=$input)",
    ({ arm, app, route, retained, pid, platform, ownerFails, input, routeInput, signing }) => {
      home = mkdtempSync(join(tmpdir(), "terminfo-serve-windows-skip-"))
      const result = spawnSync(
        process.execPath,
        [
          "-e",
          `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      const arm = process.env.FIXTURE_ARM
      const app = process.env.FIXTURE_APP
      const route = process.env.FIXTURE_ROUTE
      const retained = process.env.FIXTURE_RETAINED === "yes"
      const inputMode = process.env.FIXTURE_INPUT === "installed" ? "installed" : "real"
      const detached = process.env.FIXTURE_INPUT === "detached"
      const covered = detached || process.env.FIXTURE_INPUT === "covered"
      const vtOff = process.env.FIXTURE_INPUT === "vt-off"
      // The blink test with Windows' animation effects on as delivered, switched on by the job, and off; and with a
      // cursor that doesn't blink, or so fast that the pictures could miss the text.
      const stuck = process.env.FIXTURE_INPUT === "still-off"
      const still = stuck || process.env.FIXTURE_INPUT === "still"
      const caretBlinkMs = { "blink-never": 0xffffffff, "blink-fast": 125 }[process.env.FIXTURE_INPUT] ?? 530
      const unblinking = stuck || caretBlinkMs !== 530
      const blink = still || process.env.FIXTURE_INPUT === "blink" || caretBlinkMs !== 530
      if (stuck) delete process.env.TERMINFO_ANIMATION_EFFECTS_FOUND
      else process.env.TERMINFO_ANIMATION_EFFECTS_FOUND = String(!still)
      const animationEffects = { ...(!stuck && { found: !still }), measured: !stuck, caretBlinkMs }
      const vtDrift = process.env.FIXTURE_INPUT === "vt-drift"
      // A command nothing can read back: the console's own trace is looked at, and no other app's.
      const traced = process.env.FIXTURE_INPUT.startsWith("traced")
      const editorTraced = process.env.FIXTURE_INPUT === "editor-traced"
      const traceSilent = process.env.FIXTURE_INPUT === "traced-silent"
      const traceLooks = []
      const editorLooks = []
      if (traced) {
        const trace = await import("./packages/terminfo.dev/src/windows-console-trace.ts")
        mock.module("./packages/terminfo.dev/src/windows-console-trace.ts", () => ({ ...trace,
          lookAtConsoleTrace: async ({ send, readTitle, ...look }) => {
            traceLooks.push(look)
            await send("traced-output")
            const verdicts = [["2;t", true], ["7779;n", false], ["133;A", false]]
            return { steps: {}, note: "fixture", known: { nonce: "n", sent: "t", title: "t" }, shown: await readTitle(),
              sequences: verdicts.flatMap(([body, handled]) => ["\x07", "\x1b\\\\"].map((end) => ({ pid: 1, handled, text: "]" + body + end }))) }
          },
        }))
      }
      let editorLogBase
      if (editorTraced) {
        process.env.TERMINFO_EDITOR_LOG_LEVEL = "debug"
        const editorLog = await import("./packages/terminfo.dev/src/editor-parser-log.ts")
        editorLogBase = editorLog.editorLogMarkerBase("n")
        mock.module("./packages/terminfo.dev/src/editor-parser-log.ts", () => ({ ...editorLog,
          lookAtEditorParserLog: async ({ send, queryColor200, ...look }) => {
            editorLooks.push(look)
            await send("traced-output")
            const seenColor = await queryColor200("\x07")
            assert.equal(seenColor, "rgb:1111/2222/3333")
            const base = editorLogBase
            return {
              app: editorLog.editorDisplayName(look.appId),
              logSwitch: ["--log", "debug"],
              logLevel: "debug",
              logFile: "terminal.log",
              payloadMatch: "text",
              known: { nonce: "n", markerBase: base, index: 200, original: "rgb:0000/0000/0000", sentBel: "rgb:11/22/33", afterBel: "rgb:1111/2222/3333", sentSt: "rgb:44/55/66", afterSt: "rgb:4444/5555/6666", restored: "rgb:0000/0000/0000", effect: true },
              entries: [
                { identifier: base + 1, match: "text", data: "n-m0", completed: true },
                { identifier: base + 2, match: "text", data: "n-m1", completed: true },
                { identifier: base + 3, match: "text", data: "n-m2", completed: true },
                { identifier: base, match: "text", data: "n", completed: true },
                { identifier: base + 4, match: "text", data: "n-m3", completed: true },
                { identifier: base, match: "text", data: "n", completed: true },
                { identifier: base + 5, match: "text", data: "n-m4", completed: true },
                { identifier: 22, match: "text", data: "pointer", completed: true },
                { identifier: base + 6, match: "text", data: "n-m5", completed: true },
                { identifier: 22, match: "text", data: "pointer", completed: true },
                { identifier: base + 7, match: "text", data: "n-m6", completed: true },
              ],
              slots: [{ body: "22;pointer", belStart: base + 5, belEnd: base + 6, stStart: base + 6, stEnd: base + 7 }],
            }
          },
        }))
      }
      let driftPath
      const appKeys = process.env.FIXTURE_INPUT === "app-keys"
      const consoleClicks = process.env.FIXTURE_INPUT === "clicks"
      const consoleScroll = process.env.FIXTURE_INPUT === "scroll"
      const otherBuild = process.env.FIXTURE_INPUT === "other-build"
      const consoleClipboard = process.env.FIXTURE_INPUT === "clipboard"
      // Selections the collector itself must refuse, before it opens anything: the workflow only passes them on.
      const refusedNames = {
        // The clipboard tests with the switch for keys: nobody has emptied this machine's clipboard.
        "full-clipboard": ["extensions.clipboard-paste"],
        unlisted: ["input.xtest-key", "sgr.bold"],
        "clipboard-unlisted": ["sgr.bold"],
        "clipboard-mixed": ["extensions.clipboard-paste", "input.xtest-key"],
      }[process.env.FIXTURE_INPUT]
      const consoleKeys = blink || covered || vtOff || vtDrift || consoleClicks || consoleScroll || otherBuild || consoleClipboard
      let modeReads = 0
      let stopConsole, stopDraft, stopPicture = false
      const routeOwnInput = process.env.FIXTURE_ROUTE_INPUT === "yes"
      const pageKeys = process.env.FIXTURE_ROUTE_INPUT === "own-keys"
      const { HOSTED_PAGE_ROUTES } = await import("@terminfo/probe-defs")
      let leakedKey = ""
      Object.defineProperty(process, "platform", { value: process.env.FIXTURE_PLATFORM || (arm === "windowsHosted" ? "win32" : "darwin") })
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      let capture
      let nativeTitle
      let captureKind = "absent"
      let reads = 0, drains = 0
      let installCalls = 0, installRoute = "none", installWindow
      const provedOn = []
      let announced
      const clicksArm = consoleClicks || (arm === "darwinHosted" && inputMode === "installed" && route === "pixels")
      const prove = async (terminal, grid) => {
        assert.equal(typeof terminal.readInjected, "function")
        provedOn.push(grid)
        return "clicks proved: fixture"
      }
      const pressed = []
      const resizeConsole = async () => ({ width: 77, height: 30 })
      const fixtureInput = { mechanism: "CGEvent", injectKey: async (keysym) => { pressed.push(keysym); if (leakedKey) process.stdin.emit("data", Buffer.from(leakedKey)) }, injectClick: async () => {} }
      const hostedClipboard = { profile: "default", config: null, permissions: "fixture", summary: "{}", pasteboard: "darwin", pasteboardApp: app, assertOwned: async () => {} }
      const routeOwnKeys = { injectKey: async () => {} }
      let calibratedAgainst
      let pixelFrames = 0, calibrations = 0, captureOwners = 0, titleReads = 0
      const launchRunId = "a".repeat(32)
      const warpOwner = arm === "process" && app === "warp"
      const titleToken = "tfi-" + launchRunId
      const stdout = process.stdout.write.bind(process.stdout)
      let markerWritten = false
      process.stdout.write = (chunk, ...args) => {
        if (chunk === "\\x1b]2;" + titleToken + "\\x07") markerWritten = true
        return stdout(chunk, ...args)
      }
      globalThis.__TERMINFO_BUNDLED_SUITE__ = {
        manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },
        collectorRevision: "b".repeat(40)
      }
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        // GitHub's machine has a Windows Terminal of its own, and detection finds that one (run 52877649252).
        detectTerminal: () => ({ name: app, version: appKeys ? "1.23.20211.0" : "", os: arm === "windowsHosted" ? "windows" : "macos", osVersion: "fixture" })
      }))
      const { windowsClipboard } = await import("./packages/terminfo.dev/src/windows-clipboard.ts")
      const ownedClipboard = ownedConsole => {
        assert.equal(ownedConsole !== undefined, consoleClipboard, "only a clipboard run is handed the console")
        // The window isn't captured yet, so its console can't answer here.
        if (ownedConsole) assert.throws(ownedConsole, /No console window for the clipboard/)
        return ownedConsole && windowsClipboard(ownedConsole)
      }
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        createOwnedTerminal: async options => {
          if (arm === "process") {
            nativeTitle = options.readDarwinTitle
            await assert.rejects(nativeTitle(), /no installed capture owner/)
          }
          if (arm === "terminalApp") {
            assert.ok(options.terminalApp, "Terminal text must retain its existing owner proof")
            if (process.env.FIXTURE_OWNER_FAILS === "yes") throw new Error("owned Terminal.app proof failed")
          }
          return {
          // The factory seam delegates only a supplied production dependency; this mock cannot
          // manufacture the serve-to-capture bridge that the regression asserts.
          ...(arm === "process" && { readTitle: options.readDarwinTitle }),
          ...(arm === "windowsHosted" && { readTitle: options.windowsHosted.readCaption }),
          ...(app === "conhost" && { consoleWindow: String(0x301cc) }),
          ...(app === "conhost" && { clipboard: ownedClipboard(options.windowsHosted.ownedConsole) }),
          ...(consoleScroll && { viewportKeys: { route: "scroll fixture", keys: { pageUp: "SB_PAGEUP" } } }),
          geometryAtGrant: { status: "measured", rows: 24, cols: 80 },
          readGeometry: async () => ({ status: "measured", rows: 24, cols: 80 }),
          ...(arm !== "terminalApp" && { hostedAppId: app }),
          ...(arm === "darwinHosted" && { clipboard: hostedClipboard }),
          ...(arm === "terminalApp" && { expectedWindowId: options.terminalApp.windowId }),
          captureWindowSelection: app === "terminal-app" || app === "iterm2" ? "largest" : "unique",
          ...(process.env.FIXTURE_PID === "yes" && { appPid: 5705 }),
          // #37249: the route's own input is injectKey only (owned-terminal.ts types it so); nothing else may read it.
          ...(pageKeys && { viewportKeys: { route: HOSTED_PAGE_ROUTES.cursor, keys: { pageUp: "Page_Up", pageDown: "Page_Down", top: "cmd+Home", bottom: "cmd+End" } } }),
          ...(routeOwnInput && { viewportKeys: { route: "ghostty-1.4-applescript (fixture)", keys: { pageUp: "scroll_page_up", pageDown: "scroll_page_down", top: "scroll_to_top", bottom: "scroll_to_bottom" }, input: routeOwnKeys } }),
          summary: arm === "process"
            ? JSON.stringify({ preflightIdentity: { pid: process.pid, launchRunId: "a".repeat(32), startedAtEpochSeconds: 1795120000 } })
            : "owned fixture",
          ...(arm !== "windowsHosted" && { textRecipe: "macos-text-cells-v1" }),
          ...(app === "windows-terminal" && { textRecipe: "windows-terminal-text-cells-v1" }),
          readCells: async () => {
            if (app === "windows-terminal") {
              reads += 1
              return { status: "read", standIns: [], cells: { rows: 24, cols: 80, text: Array(24).fill(" ".repeat(80)), droppedLines: 0, paddedRows: [] } }
            }
            if (app === "terminal-app" && arm !== "process") assert.equal(drains, 1, "Terminal qualification must drain before its first cell read")
            reads += 1
            return { status: "refused", reason: "text read refused by route fixture" }
          },
          dispose: async () => {}
        }}
      }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async callback => callback(), drainStdin: async () => { drains++ },
        queryOutcome: async () => ({ reason: "reply", match: ["\\x1b[1;1R", "1", "1"], raw: "\\x1b[1;1R", rawBase64: "" }),
        queryWithSentinelOutcome: async (sequence, pattern) => {
          if (sequence.startsWith("traced-output")) {
            const raw = traceSilent ? "" : "\\x1b[1;1R"
            return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: raw ? "match" : "timeout" }
          }
          if (sequence.startsWith("\\x1b]4;200;?")) {
            const raw = "\\x1b]4;200;rgb:1111/2222/3333\\x1b\\\\"
            return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: "reply" }
          }
          const raw = sequence === "\\x1b[18t" ? "\\x1b[8;24;80t"
            : sequence === "\\x1b[16t" ? "\\x1b[6;17;8t"
            : sequence === "\\x1b[14t" ? "\\x1b[4;408;640t"
            : app === "iterm2" ? "\\x1bP>|iTerm2 3.6.11\\x1b\\\\"
            : app === "ghostty" ? "\\x1bP>|ghostty 1.3.1\\x1b\\\\"
            : app === "wezterm" ? "\\x1bP>|WezTerm 20240203-110809-5046fc22\\x1b\\\\"
            : app === "kitty" ? "\\x1bP>|kitty(0.49.2)\\x1b\\\\\\x1b[?62;52;c" : "\\x1b[?1;2c"
          return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: pattern.test(raw) ? "reply" : "sentinel" }
        }
      }))
      const darwinInput = await import("./packages/terminfo.dev/src/darwin-input.ts")
      const realCreateDarwinInput = darwinInput.createDarwinInput
      const realOwnedHostHelperPath = darwinInput.ownedHostHelperPath
      mock.module("./packages/terminfo.dev/src/darwin-input.ts", () => ({ ...darwinInput,
        ownedHostHelperPath: (preset, build) => inputMode === "installed"
          ? preset || "/fixture/darwin-input-helper"
          : realOwnedHostHelperPath(preset, build),
        createDarwinInput: async options => {
          installCalls += 1
          installRoute = options.keysOnly ? "keysOnly" : options.ownedHost ? "ownedHost" : "none"
          installWindow = options.windowId
          if (inputMode !== "installed") return realCreateDarwinInput(options)
          options.report?.("keys only, CGEvent, self-test ok")
          // #30723: only GitHub's Mac is handed the way to open clicks, and gets the grid this run measured.
          assert.equal(typeof options.pointer, arm === "darwinHosted" ? "function" : "undefined")
          options.resized?.({ width: 77, height: 30 })
          options.pointer?.(prove)
          return fixtureInput
        }
      }))
      mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
        createDarwinCapture: async (_directory, options) => {
          captureOwners++
          if (route === "title-install-refused") throw new Error("capture owner install refused")
          assert.equal(options.appPid, 5705)
          assert.equal(options.windowSelection, app === "terminal-app" || app === "iterm2" ? "largest" : "unique")
          assert.equal(options.windowTitleToken, warpOwner ? titleToken : undefined)
          assert.equal(markerWritten, warpOwner, "Only verified Warp writes the title before capture installation")
          if (arm === "terminalApp") {
            assert.equal(options.expectedWindowId, 791, "Pixels must come from the asserted Terminal.app window")
          }
          return {
            installCensus: {
              window: { id: 791, ownerPid: 5705, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } },
              observations: { sharingState: null, memoryUsage: null, alpha: 1, onscreen: true },
              ownedWindows: [],
              takenAt: "2026-12-23T23:00:00.000Z",
            },
            readTitle: async () => "fresh installed title " + titleReads++,
            ownResize: size => { announced = size.width },
            captureRaw: async () => { pixelFrames++; throw new Error("pixel frame fixture") }
          }
        }
      }))
      if (appKeys) {
        const keys = await import("./packages/terminfo.dev/src/windows-input.ts")
        mock.module("./packages/terminfo.dev/src/windows-user32.ts", () => ({ loadWin32InputOs: () => ({}) }))
        mock.module("./packages/terminfo.dev/src/windows-input.ts", () => ({ ...keys,
          installWindowsInput: async options => {
            options.report("self-test ok, keys of " + options.appVersion)
            return fixtureInput
          },
        }))
      }
      if (app === "conhost") {
        mock.module("./packages/terminfo.dev/src/windows-console-ffi.ts", () => ({
          readConsoleInputMode: () => {
            assert.ok(consoleKeys, "check stdin only for selected console input")
            modeReads++
            return (vtOff || vtDrift && modeReads === 2) ? 8 : 520
          },
        }))
        const windowsInput = await import("./packages/terminfo.dev/src/windows-input.ts")
        mock.module("./packages/terminfo.dev/src/windows-user32.ts", () => ({
          loadWin32InputOs: () => {
            assert.ok(consoleKeys)
            return {
              animationEffects: () => (assert.ok(blink, "only the blink test asks for this"), !stuck),
              caretBlinkMs: () => caretBlinkMs,
            }
          },
          loadWin32ClipboardOs: () => {
            assert.ok(consoleClipboard)
            let text = null
            return {
              open: () => true,
              close: () => {},
              content: () => ({ formats: text === null ? 0 : 1, owner: 0n, text }),
              holder: () => "fixture",
              replace: next => { text = next },
              windowMenu: hwnd => hwnd === 0x301ccn ? [{ text: "&Edit", id: 0, submenu: 1n }] : [],
              menuItems: () => [{ text: "&Paste\tCtrl-V", id: 65521, submenu: 0n }],
              menuCommand: (hwnd, id) => pressed.push([hwnd, id]),
            }
          },
        }))
        mock.module("./packages/terminfo.dev/src/windows-input.ts", () => ({ ...windowsInput,
          consoleScrollInput(options) {
            assert.equal(options.consoleWindow.hwnd, 0x301ccn)
            return { injectKey: async (step) => pressed.push(step) }
          },
          consoleWindowInput(options) {
            assert.ok(!consoleScroll && !consoleClipboard, "only key and click runs may resize or leave their window")
            assert.equal(options.pid, 7991)
            assert.equal(options.consoleWindow.hwnd, 0x301ccn)
            assert.equal(options.consoleWindow.lost, stopConsole, "a failed resize must stop this run")
            options.consoleWindow.resized({ width: 77, height: 30 })
            return { resizeWindow: resizeConsole }
          },
          consoleStep(options) {
            assert.equal(options.pid, 7991)
            assert.equal(options.consoleWindow.lost, stopConsole, "a failed paste must stop this run")
            return async act => { pressed.push("checked"); act() }
          },
          installWindowsInput: async options => {
            assert.ok(consoleKeys, "input must be off by default")
            assert.equal(options.pid, 7991, "the owner of the captured window can differ from the app PID")
            assert.equal(options.consoleWindow.hwnd, 0x301ccn)
            stopConsole = options.consoleWindow.lost
            assert.equal(typeof options.pointer, consoleClicks || vtOff ? "function" : "undefined")
            options.pointer?.(prove)
            if (consoleClicks) options.report("self-test ok")
            return fixtureInput
          }
        }))
      }
      mock.module("./packages/terminfo.dev/src/windows-capture.ts", () => ({
        createWindowsCapture: async (_directory, options) => {
          captureOwners++
          assert.equal(options.appPid, 5705)
          await options.assertTerminalOwned?.()
          return {
            windowId: "0x301cc",
            readTitle: () => app + " caption",
            ...(app === "conhost" && { consoleWindow: {
              hwnd: options.consoleHwnd, ownerPid: 7991,
              resized: size => { announced = size.width },
              assertOwned() { if (detached && stopConsole?.signal.aborted) throw new Error("console detached") },
            }}),
            writesDuringSettle: false,
            capture: async () => { pixelFrames++; throw new Error("pixel frame fixture") },
            captureRaw: async request => {
              if (covered && request.featureId === "collector.consoleInputStopped") {
                assert.ok(stopConsole.signal.aborted)
                stopPicture = true
                return { result: { frame: { ref: "own-window.png" } } }
              }
              pixelFrames++
              throw new Error("pixel frame fixture")
            }
          }
        }
      }))
      mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
        calibrateCaptureOrigin: async ({ pixelGeometry }) => {
          calibrations++
          calibratedAgainst = pixelGeometry
          if (clicksArm || vtOff) return { pixelGeometry, origin: { x: 1, y: 29 }, basis: "fixture", sentinel: { form: "basic", rgb: [170, 117, 159] } }
          throw Object.assign(new Error("Capture calibration route fixture"), { name: "CaptureCalibrationRefused" })
        }
      }))
      mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({ ...unified,
        runProbeBatch: async options => {
          capture = options.capture
          captureKind = options.captureKind ?? "absent"
          if (editorTraced && (app === "com.microsoft.VSCode" || app === "cursor")) {
            const expectedSource = app === "com.microsoft.VSCode" ? "VS Code" : "Cursor"
            assert.deepEqual(await options.readParserTrace?.(["22;pointer"]), {
              source: expectedSource,
              cardNote: "The editor's own log lists the command as unknown.",
              known: { body: "4;200;rgb:11/22/33", bel: "OK", st: "OK", effect: true },
              unknown: { body: editorLogBase + ";n", bel: "FAIL", st: "FAIL" },
              commands: [{ body: "22;pointer", bel: "FAIL", st: "FAIL" }],
            })
          } else if (app !== "conhost") {
            assert.equal(options.readParserTrace, undefined)
          }
          if (app === "conhost") {
            assert.equal(await options.ownedTerminal.readTitle(), "conhost caption")
            // The batch gets the look's verdicts, or the reason why there are none.
            assert.deepEqual(await options.readParserTrace?.(["133;A"]), !traced ? undefined
              : traceSilent ? { unavailable: "no trace of the console's parser: Error: the console did not answer after the traced commands" }
              : { known: { body: "2;t", bel: "OK", st: "OK", effect: true }, unknown: { body: "7779;n", bel: "FAIL", st: "FAIL" },
                  commands: [{ body: "133;A", bel: "FAIL", st: "FAIL" }] })
            assert.deepEqual(JSON.parse(options.draft.rawReplies["collector.consoleInputMode"] ?? "{}").animationEffects, blink ? animationEffects : undefined)
            const resizes = covered || vtDrift || consoleClicks || (blink && !unblinking)
            assert.deepEqual(options.input, resizes ? { ...fixtureInput, resizeWindow: resizeConsole } : consoleClipboard ? fixtureInput : undefined)
            if (resizes) assert.equal(announced, 77, "the pictures must be told the new size")
            if (consoleClipboard) {
              const { clipboard } = options.ownedTerminal
              await clipboard.assertOwned()
              await clipboard.withClipboardFixture(async fixture => {
                await fixture.writeText("terminfo-paste-853ca488-ab73-48b3-95c8-18c743cd7bba")
                await clipboard.pasteRoute.press()
                return { pass: true }
              }, () => {}, async () => {})
              assert.deepEqual(pressed, ["checked", [0x301ccn, 65521]])
            }
            assert.equal(modeReads, consoleKeys ? 1 : 0)
            if (consoleScroll) {
              await options.viewportScroll.press("pageUp")
              assert.deepEqual(pressed, ["SB_PAGEUP"])
            } else assert.equal(options.viewportScroll, undefined)
            if (vtDrift) {
              driftPath = probeDraftPath(options.captureRunId)
              const key = options.draft.results.find(row => row.featureId === "input.xtest-key")
              key.status = "unsupported"
              options.onCheckpoint({results: options.draft.results, rawReplies: {}, assertions: [], screenshotRefs: []})
              const interim = await Bun.file(driftPath).json()
              assert.equal(interim.results.find(row => row.featureId === "input.xtest-key").status, "probe-todo")
            }
            if (covered) {
              stopDraft = options.draft
              stopConsole.abort(new Error("console obscured"))
              options.signal.throwIfAborted()
              assert.fail("the batch did not stop")
            }
          }
          if (pageKeys) {
            await options.viewportScroll.press("pageUp")
            leakedKey = "\\x1b[5~"
            await assert.rejects(options.viewportScroll.press("pageUp"), /Page_Up reached the program as 4 bytes/)
            leakedKey = ""
          }
          if (routeOwnInput) {
            // #30723: a route's own fixture is the route's for scroll, and it is not a key install — treating it as one
            // is what left Ghostty's key rows with no key pressed at all. The run installs its own keys either way, and
            // the route keeps its fixture, so this asserts the install happens and never that the route's fixture
            // became the run's input.
            if (inputMode !== "installed") assert.equal(options.input, undefined, "a route's own key fixture is never the run's input")
            assert.equal(installCalls, 1, "a route that performs its own steps still installs keys, so its key rows measure")
            assert.equal(typeof options.viewportScroll?.press, "function", "the route still reaches the viewport scroll")
          }
          if (inputMode === "installed") {
            assert.equal(installCalls, 1, "a hosted Darwin run installs keys-only input exactly once")
            // #30723 (@cto PROCEED, 24 Dec, change 2b): the route follows the signing identity the machine holds.
            assert.equal(
              installRoute,
              process.env.FIXTURE_SIGNING === "yes" ? "ownedHost" : "keysOnly",
              "a machine with no signing identity posts keys only; one holding an identity takes the owned route",
            )
            assert.equal(options.input, fixtureInput, "the installed fixture must reach the probe request")
          }
          if (process.env.FIXTURE_SIGNING === "yes" && app !== "terminal-app") {
            // #48439 (@cto 7ebb72d0): the refusal is decided at the route choice, so the helper, the lease and the
            // adapter are never reached and the probes are handed no key fixture at all.
            assert.equal(installCalls, 0, "the owned route refuses before the install, never installs quietly")
            assert.equal(options.input, undefined, "a refused route hands the probes no key fixture")
          }
          if (route === "title") {
            assert.equal(typeof options.ownedTerminal.readTitle, "function", "native title capability never reached the collector")
            assert.equal(await options.ownedTerminal.readTitle(), "fresh installed title 0")
            assert.equal(await options.ownedTerminal.readTitle(), "fresh installed title 1")
            assert.equal(captureOwners, 1, "title reads must share the installed capture owner")
          }
          if (route === "title-uninstalled") {
            await assert.rejects(options.ownedTerminal.readTitle(), /no installed capture owner/)
            assert.equal(captureOwners, 0)
          }
          const windowsPixelApp = arm === "windowsHosted" && app === "alacritty"
          if (!retained && (arm !== "windowsHosted" || windowsPixelApp)) {
            assert.equal(capture, undefined)
            assert.match(options.captureGeometryRefusal, /screenshot capture requires TERMINFO_CAPTURE_DIRECTORY/)
            assert.equal(reads, 0, "Missing pixel retention must not select text")
          }
          // #34529: a resize of the run's own window reaches the owner of its pictures, on the hosted Mac alone.
          if (inputMode === "installed" && retained) assert.equal(announced, arm === "darwinHosted" ? 77 : undefined)
          if (arm === "darwinHosted") {
            // #34529: the tests read the owner's adapter; it carries Command-V only for a reviewed app with proven keys.
            const paste = options.ownedTerminal.clipboard.pasteRoute
            assert.equal(paste !== undefined, inputMode === "installed" && ["iterm2", "cursor"].includes(app))
            pressed.length = 0
            await paste?.press()
            assert.deepEqual(pressed, paste ? ["cmd+v"] : [])
          }
          if (route === "pixels") {
            assert.equal(typeof capture, "function", "Mac route must attempt a pixel frame")
            assert.equal(captureKind, "absent", "Mac route must not install text-cells")
            await assert.rejects(options.capture({ role: "witness", label: "route fixture" }), /pixel frame fixture/)
          }
          if (arm === "windowsHosted" && app !== "conhost") {
            const { readTitle } = options.ownedTerminal
            assert.equal(readTitle && await readTitle(), app === "windows-terminal" ? "windows-terminal caption" : undefined)
          }
          if (app === "windows-terminal" && route === "pixels") {
            // #45872: the same run reads claimed rows as text, and keeps the window's picture beside each target read.
            const control = await options.textCellsCapture({ featureId: "text.overwrite", role: "control", label: "route fixture" })
            assert.equal(control.frame.kind, "text-cells")
            assert.equal(control.trace.picture, undefined)
            assert.equal(pixelFrames, 1, "only a target read keeps a picture")
            await assert.rejects(options.textCellsCapture({ featureId: "text.overwrite", role: "target", label: "route fixture" }), /pixel frame fixture/)
          }
          if (retained) {
            // Only an owner that closes and proves its window qualifies after probes (32670); hosted
            // iTerm2 and Kitty still qualify before probes, and the hosted pixel arm still calibrates first.
            // #48439: a process-arm run of Terminal.app does not own the window it reads, so it never closes it; the
            // two arms that do own one are the owned Terminal.app arm and the hosted receipt's.
            const ownerCloses = app === "terminal-app" && arm !== "process"
            assert.equal(typeof options.finishCapture, ownerCloses ? "function" : "undefined")
            assert.equal(typeof options.prepareCapture, "function")
            for (const [prepare, featureId] of [
              [options.prepareCapture, "collector.captureCalibration"],
              [options.finishCapture, "collector.textQualification"],
            ]) {
              await prepare?.({
                source: {
                  rows: 4, cols: 12, queryMode: async () => "unknown",
                  queryOutcome: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
                  readInjected: async () => ({ match: null, reason: "timeout", raw: "", rawBase64: "" }),
                  // The owned-window baseline clears a wrapped launcher command before its first read (becf6ed5a);
                  // any other write is a paint before the mode state is known.
                  write: (data) => { if (data !== "\\x1b[2J\\x1b[H") throw new Error("Paint before known mode state") }
                },
                featureId,
                recordCapture: () => { throw new Error("Capture before known mode state") }
              })
            }
          }
          return {
            results: options.draft.results, rawReplies: {},
            observations: [],
            assertions: [], screenshotRefs: [], ungradedDiagnostics: {}, suiteComplete: false
          }
        }
      }))
      const { collectProbeRun, probeDraftPath } = await import("./packages/terminfo.dev/src/serve.ts")
      const collect = () => arm === "terminalApp"
        // The window and tab an owner assertion always names; input needs both (33587).
        ? collectProbeRun({ ids: ["device.xtversion"], terminalAppOwner: { windowId: 791, tabTty: "/dev/ttys004" } })
        : arm === "process"
          ? collectProbeRun({ ids: ["device.xtversion"], processOwner: {
              asserter: "terminfo-admin", launchRunId, workerPid: process.pid,
              provider: "cli-process", ownerPid: 5705, executablePath: "/fixture/" + app,
              basis: { kind: "marker", marker: warpOwner
                ? { flag: "--", value: "warp://launch/terminfo-" + launchRunId }
                : { flag: "--run", value: launchRunId } },
              tty: "/dev/ttys004", intendedVersion: "1.4.0"
            } })
          : collectProbeRun({ ids: editorTraced ? ["extensions.osc22-pointer", "device.xtversion"] : traced ? ["extensions.osc133-a", "device.xtversion"] : refusedNames ?? [consoleClipboard ? "extensions.clipboard-paste" : consoleScroll || otherBuild ? "scrollback.total-lines" : consoleClicks || vtOff ? "input.xtest-click" : blink ? "sgr.blink" : consoleKeys ? "input.xtest-key" : "device.xtversion"] })
      if (vtDrift) {
        await assert.rejects(collect(), /VT input changed/)
        assert.equal(modeReads, 2)
        const draft = await Bun.file(driftPath).json()
        assert.equal(draft.results.find(row => row.featureId === "input.xtest-key").status, "probe-invalid")
        assert.deepEqual(JSON.parse(draft.rawReplies["collector.consoleInputMode"]), { start: 520, end: 8 })
        process.exit(0)
      }
      if (covered) {
        await assert.rejects(collect(), /console obscured/)
        assert.deepEqual(JSON.parse(stopDraft.rawReplies["collector.consoleInputMode"]), { start: 520, end: 520 })
        assert.equal(stopPicture, !detached)
        const evidence = stopDraft.rawReplies["collector.consoleInputStopped"]
        if (detached) assert.match(evidence, /console detached/)
        else assert.equal(evidence, "own-window.png")
        process.exit(0)
      }
      if (route === "title-install-refused") {
        await assert.rejects(collect(), /capture owner install refused/)
        await assert.rejects(nativeTitle(), /no installed capture owner/)
        assert.equal(titleReads, 0)
        process.exit(0)
      }
      if (route === "platform-refused" || route === "owner-refused") {
        await assert.rejects(collect(), route === "platform-refused"
          ? /Controlled Linux collection requires runtime provenance/
          : /owned Terminal.app proof failed/)
        assert.equal(reads, 0)
        assert.equal(pixelFrames, 0)
        process.exit(0)
      }
      if (retained && process.env.FIXTURE_PID !== "yes") {
        await assert.rejects(
          collect(),
          arm === "windowsHosted"
            ? /Verified windowsHosted terminal has no measured app PID for capture/
            : /Verified darwinHosted terminal has no measured app PID for capture/,
        )
        assert.equal(reads, 0)
        assert.equal(pixelFrames, 0)
        process.exit(0)
      }
      const run = await collect()
      if (vtOff) {
        assert.deepEqual(JSON.parse(run.rawReplies["collector.consoleInputMode"]), { start: 8, end: 8 })
        assert.match(run.rawReplies["collector.inputInstall"], /VT input is off/)
      }
      if (blink) assert.deepEqual(JSON.parse(run.rawReplies["collector.consoleInputMode"]), { start: 520, end: 520, animationEffects })
      if (traced && app === "conhost") {
        assert.equal(traceLooks.length, 1)
        assert.deepEqual(traceLooks[0].commands, ["133;A"])
        assert.equal(traceLooks[0].nonce, run.runId)
        assert.equal(JSON.parse(run.rawReplies["collector.consoleTrace"]).note, traceSilent ? "Error: the console did not answer after the traced commands" : "fixture")
      } else {
        assert.deepEqual(traceLooks, [])
        assert.equal(run.rawReplies["collector.consoleTrace"], undefined)
      }
      if (editorTraced && (app === "com.microsoft.VSCode" || app === "cursor")) {
        assert.equal(editorLooks.length, 1)
        assert.deepEqual(editorLooks[0].commands, ["22;pointer"])
        assert.equal(editorLooks[0].nonce, run.runId)
        const saved = JSON.parse(run.rawReplies["collector.editorParserLog"])
        assert.deepEqual(saved.logSwitch, ["--log", "debug"])
        assert.equal(saved.logLevel, "debug")
        assert.equal(saved.app, app === "com.microsoft.VSCode" ? "VS Code" : "Cursor")
      } else {
        assert.deepEqual(editorLooks, [])
        assert.equal(run.rawReplies["collector.editorParserLog"], undefined)
      }
      if (arm === "process") await assert.rejects(nativeTitle(), /no installed capture owner/)
      if (app === "terminal-app" && retained && arm !== "process") {
        assert.match(run.rawReplies["collector.windowDisposal"], arm === "darwinHosted" ? /pending the hosted workflow's/ : /pending launcher/)
        assert.equal(run.rawReplies["collector.collectionStatus"], "Collected selected probe results; draft " + run.runId + " awaits final writer")
      } else assert.equal(run.rawReplies["collector.windowDisposal"], undefined)
      assert.equal(typeof capture, retained ? "function" : "undefined")
      assert.equal(captureKind, route === "text-cells" ? "text-cells" : "absent")
      const textBesidePixels = app === "windows-terminal" && route === "pixels"
      assert.equal(reads, textBesidePixels ? 2 : app === "terminal-app" && retained && arm !== "process" ? 1 : 0)
      assert.equal(drains, 1, "Each completed collection drains once, never after Terminal qualification")
      assert.equal(pixelFrames, textBesidePixels ? 2 : route === "pixels" ? 1 : 0)
      assert.equal(calibrations, route === "pixels" || route === "title" ? 1 : 0)
      // Windows Terminal's answer is its fixed Sixel cell, not the size on screen; every other app's answer is checked.
      if (calibrations) assert.deepEqual(calibratedAgainst, app === "windows-terminal" ? undefined : { cellWidth: 8, cellHeight: 17, textWidth: 640, textHeight: 408 })
      assert.deepEqual(provedOn, clicksArm ? [{ origin: { x: 1, y: 29 }, cell: { width: 8, height: 17 }, cols: 80, rows: 24 }] : [])
      if (clicksArm) assert.match(run.rawReplies["collector.inputInstall"], /self-test ok; clicks proved: fixture$/)
      assert.deepEqual(run.textSnapshotRefs ?? [], [])
      assert.equal(run.results.filter(observation => observation.frames?.some(frame => frame.kind === "text-cells")).length, 0)
      // Hosted pixel runs must retain the same qualification refusals without replacing pixels.
      if (
        route === "text-cells" ||
        (route === "pixels" && arm !== "windowsHosted" && !["cursor", "com.microsoft.VSCode"].includes(app))
      ) {
        assert.ok(run.textQualification, "hosted pixel capture skipped text qualification")
        assert.equal(run.textQualification.shapes.length, 5)
        assert.ok(run.textQualification.shapes.every(shape => typeof shape.reason === "string" && !shape.frames))
      } else if (textBesidePixels) assert.equal(run.textQualification.recipe, "windows-terminal-text-cells-v1")
      else assert.equal(run.textQualification, undefined)
    `,
        ],
        {
          cwd: packageRoot,
          env: {
            ...process.env,
            HOME: home,
            FIXTURE_ARM: arm,
            FIXTURE_APP: app,
            FIXTURE_ROUTE: route,
            FIXTURE_PID: pid ? "yes" : "no",
            FIXTURE_RETAINED: retained ? "yes" : "no",
            FIXTURE_PLATFORM: platform ?? "",
            FIXTURE_OWNER_FAILS: ownerFails ? "yes" : "no",
            FIXTURE_INPUT: input ?? "",
            TERMINFO_WINDOWS_INPUT: [
              "covered",
              "detached",
              "vt-off",
              "blink",
              "still",
              "still-off",
              "blink-never",
              "blink-fast",
              "vt-drift",
              "clicks",
              "scroll",
              "other-build",
              "full-clipboard",
              "unlisted",
            ].includes(input ?? "")
              ? "conhost"
              : input?.startsWith("clipboard")
                ? "conhost-clipboard"
                : input === "app-keys"
                  ? "1"
                  : "0",
            ...(input === "app-keys" && { TERMINFO_TARGET_VERSION: "1.25.261109001" }),
            FIXTURE_ROUTE_INPUT: routeInput ?? "",
            FIXTURE_SIGNING: signing ? "yes" : "",
            TERMINFO_CAPTURE_DIRECTORY: retained ? join(home, "capture") : "",
            TERMINFO_DISPOSABLE_RECEIPT: arm !== "terminalApp" && arm !== "process" ? "hardware-receipt-fixture" : "",
            // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
            // Empty means none, so an owned terminalApp arm never compiles one.
            TERMINFO_DARWIN_INPUT_HELPER: "",
            // #30723 change 2b: the identity is what chooses the route, so a row either names one or none.
            TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY: signing ? "0".repeat(40) : "",
            TERMINFO_RUNTIME_PROVENANCE: "",
            TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
          },
          encoding: "utf8",
          timeout: 10_000,
        },
      )
      const lines = stderrWithoutInputInstall(result.stderr)
      expect(result.status, result.stderr).toBe(0)
      if (input === "covered" || input === "detached" || input === "vt-drift") return
      const windowsTextAbsent = !retained && arm === "windowsHosted" && app !== "alacritty"
      const refusedSelection = ["full-clipboard", "unlisted", "clipboard-unlisted", "clipboard-mixed"].includes(
        input ?? "",
      )
      const consoleNotice =
        refusedSelection ||
        ["app-keys", "vt-off", "still-off", "blink-never", "blink-fast", "clicks", "scroll", "other-build"].includes(
          input ?? "",
        )
      expect(lines, result.stderr).toHaveLength(windowsTextAbsent || consoleNotice ? 1 : 0)
      // 33587: an owned Terminal.app run installs keyboard input too, so with a pid and no helper it
      // reaches the adapter and refuses there by name. A refused platform or owner stops the run first.
      if (retained && arm === "terminalApp" && pid && (route === "absent" || route === "text-cells")) {
        expect(result.stderr).toContain(
          "collector.inputInstall refused: macOS input requires the built helper: TERMINFO_DARWIN_INPUT_HELPER is unset",
        )
      }
      // @cto 75732b9d P2-3: hosted Windows input is off without the opt-in and says so. Since #30723 rev 2
      // (@cto 914b7e68) a hosted Darwin run installs keys-only input too, so a pid with no helper reaches the
      // adapter and refuses there by name; a run with no pid stops at capture first.
      if (input === "app-keys") {
        expect(result.stderr).toContain("keys of 1.25.261109001")
      } else if (arm === "windowsHosted" && input === "clicks") {
        expect(result.stderr).toContain("collector.inputInstall clicks proved: fixture")
      } else if (arm === "windowsHosted" && input === "scroll") {
        expect(result.stderr).toContain("collector.inputInstall installed: scroll fixture")
      } else if (arm === "windowsHosted" && input === "other-build") {
        expect(result.stderr).toContain("collector.inputInstall refused: scrolling needs the owned console on build")
      } else if (arm === "windowsHosted" && input === "clipboard") {
        expect(result.stderr).not.toContain("collector.inputInstall")
      } else if (arm === "windowsHosted" && refusedSelection) {
        expect(result.stderr).toContain(
          "collector.inputInstall refused: classic console input needs its captured window",
        )
      } else if (arm === "windowsHosted" && (input === "blink" || input === "still")) {
        expect(result.stderr).not.toContain("collector.inputInstall refused")
      } else if (arm === "windowsHosted" && input === "still-off") {
        expect(result.stderr).toContain("collector.inputInstall refused: Windows' animation effects are off")
      } else if (arm === "windowsHosted" && (input === "blink-never" || input === "blink-fast")) {
        expect(result.stderr).toContain(
          `collector.inputInstall refused: the cursor's blink time is ${input === "blink-fast" ? 125 : 0xffffffff} ms`,
        )
      } else if (arm === "windowsHosted" && input === "vt-off") {
        expect(result.stderr).toContain("collector.inputInstall refused: VT input is off (mode 8)")
      } else if (arm === "windowsHosted") {
        expect(result.stderr.split("\n").filter((line) => line.includes("collector.inputInstall"))).toEqual(
          retained && !pid
            ? []
            : [
                "collector.inputInstall not installed: TERMINFO_WINDOWS_INPUT is not 1, so hosted Windows input is switched off for this run (windows-measurement windows_input=false, #30723)",
              ],
        )
      } else if (arm === "darwinHosted") {
        // #30723: a route that performs its own steps reaches the key install too now, so its run must show the same
        // loud refusal rather than quietly measuring nothing.
        if (pid && input !== "installed") {
          expect(result.stderr).toContain(
            retained
              ? "collector.inputInstall refused: macOS input requires the built helper: TERMINFO_DARWIN_INPUT_HELPER is unset"
              : "collector.inputInstall refused: keys-only macOS input needs the window its capture install selected",
          )
        } else {
          expect(result.stderr).not.toContain("collector.inputInstall refused")
        }
      } else if (arm === "process") {
        // #30723 (@cto PROCEED, 24 Dec): the rented Mac installs a route after capture, and which one follows the
        // signing identity (change 2b). With the capture retained these fixtures name no helper, so the install
        // reaches the adapter and refuses there; with no capture it names the window its capture never bound. The
        // rows that do install (input=installed) assert the route and the fixture reaching the probes instead.
        // The capture-refusal arm stops before any install, and its own assertion above already proves that.
        if (route === "title-install-refused") {
          expect(result.stderr).not.toContain("collector.inputInstall")
        } else if (signing && app !== "terminal-app") {
          // #48439 (@cto 7ebb72d0): the named refusal is the whole reading — no helper, no adapter, no keys.
          expect(result.stderr).toContain(
            `collector.inputInstall refused: the owned route can prove the tab only in Terminal.app, and this run's program is ${app} (#48439)`,
          )
        } else if (input === "installed") {
          expect(result.stderr).not.toContain("collector.inputInstall refused")
        } else {
          expect(result.stderr).toContain(
            retained
              ? "collector.inputInstall refused: macOS input requires the built helper: TERMINFO_DARWIN_INPUT_HELPER is unset and no helper path was given"
              : "collector.inputInstall refused: keys-only macOS input needs the window its capture install selected, so every key targets the window the run reads (34313)",
          )
        }
      } else if (arm !== "terminalApp") {
        expect(result.stderr).not.toContain("collector.inputInstall")
      }
      if (windowsTextAbsent) {
        expect(lines[0]).toMatch(new RegExp(`^${arm}: this arm can read cells from the terminal's own text`, "u"))
        expect(lines[0]).toMatch(/no TERMINFO_CAPTURE_DIRECTORY to retain a snapshot in/u)
        expect(lines[0]).toMatch(/no-capture branch$/u)
      }
    },
  )

  it.each([
    "capture",
    "pending-write",
    "write-error",
    "refusal",
    "timeout",
    "non-windows",
    "final-custody",
    "closure",
    "closure-iterm2",
    "closure-terminal-app",
  ])("a hosted text capture with a retention directory takes the %s branch without Linux provenance", (expectation) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-hosted-capture-"))
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
      import { createHash } from "node:crypto"
      import { basename, join } from "node:path"
      import { Writable } from "node:stream"
      const expectation = process.env.FIXTURE_EXPECT
      const closure = expectation.startsWith("closure")
      const nativeQualification = closure || ["non-windows", "pending-write", "write-error", "final-custody"].includes(expectation)
      const pixelApp = closure && expectation !== "closure" ? expectation.slice("closure-".length)
        : nativeQualification ? "kitty" : undefined
      // Existing xterm adapter supplies the substituted native screen; collection/retention stay real.
      const screen = nativeQualification ? (await import("@termless/xtermjs")).createXtermBackend() : undefined
      screen?.init({ rows: 24, cols: 80 })
      const hosted = expectation !== "refusal"
      let reads = 0
      let queryWrites = 0
      const writes = []
      const darwin = closure || ["pending-write", "write-error", "non-windows", "final-custody"].includes(expectation)
      let text = "stale"
      let finishWrite
      let selectedWriteFailure
      const out = new Writable({
        write(chunk, encoding, done) {
          writes.push(chunk.toString())
          screen?.feed(new TextEncoder().encode(chunk.toString()))
          screen?.getCursor()
          if (chunk.toString() === "queued-clear") {
            finishWrite = error => { if (!error) text = "hello"; done(error) }
          } else {
            done()
            if (chunk.toString() === "\\x1b[6n") {
              queryWrites++
              setImmediate(() => {
                assert.equal(reads, 0, "console cells were read before the cursor acknowledgement arrived")
                process.stdin.emit("data", Buffer.from(expectation === "timeout" ? "partial" : "\\x1b[1;1R"))
              })
            }
          }
        }
      })
      Object.defineProperty(process, "platform", { value: darwin ? "darwin" : "win32" })
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      const actualBatch = unified.runProbeBatch
      const disposable = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
      // Receipt verification has its own owner suite; this case exercises the real probe catch.
      mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({ ...disposable,
        readDisposableReceipt: () => ({ kind: "github-hosted-runner", runId: "a".repeat(32),
          collectedAt: "2026-10-19T00:00:00Z", sha256: "d".repeat(64) })
      }))
      let capture
      let captureKind = "absent"
      let captured = false
      let retainedFrame
      let calibrations = 0
      if (expectation === "closure") {
        // Substitute acquisition only: this journey proves production frame/qualification/trace custody,
        // not the screenshot oracle. Raster acquisition and grading have their own owning contracts.
        const core = await import("./packages/terminfo.dev/src/capture-core.ts")
        mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
          createDarwinCapture: async (directory, { onRetained }) => {
            const acquire = async checkpoint => {
              const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1sAAAAASUVORK5CYII=", "base64")
              const ref = core.retain(directory, png, "png", onRetained)
              const cells = Array.from({ length: 24 }, (_, row) => Array.from({ length: 80 }, (_, col) => screen.getCell(screen.getScrollback().viewportTop + row, col).char || " ").join(""))
              const digest = "sha256:" + createHash("sha256").update(cells.join("\\n")).digest("hex")
              return { frame: { role: checkpoint.role, label: checkpoint.label, ref, sourceRef: ref,
                capturedAt: Date.now(), regionDigest: digest, pixelsDigest: digest }, trace: { captureCommand: "custody acquisition fixture" } }
            }
            return {
              installCensus: { window: { id: 791, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
              capture: acquire, captureRaw: async checkpoint => ({ result: await acquire(checkpoint), decoded: { width: 1, height: 1, rgba: Buffer.alloc(4) } }),
            }
          }
        }))
        mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
          calibrateCaptureOrigin: async ({ captureRaw }) => {
            calibrations++
            await captureRaw("custody calibration frame", Date.now() + 1000)
            return { origin: { x: 0, y: 0 }, pixelGeometry: { cellWidth: 1, cellHeight: 1, textWidth: 80, textHeight: 24 }, basis: "custody fixture" }
          }
        }))
      }
      if (pixelApp && expectation !== "closure") {
        mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
          createDarwinCapture: async () => ({
            installCensus: { window: { id: 791, ownerPid: 41, layer: 0, bounds: { x: 0, y: 0, width: 120, height: 30 } }, observations: {}, ownedWindows: [], takenAt: "2026-12-23T00:00:00.000Z" },
            captureRaw: async () => { throw new Error("pixel fixture must calibrate first") },
          })
        }))
        mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
          calibrateCaptureOrigin: async () => {
            calibrations++
            throw Object.assign(new Error("Pixel calibration fixture refusal"), { name: "CaptureCalibrationRefused" })
          }
        }))
      }
      globalThis.__TERMINFO_BUNDLED_SUITE__ = {
        manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },
        collectorRevision: "b".repeat(40)
      }
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: pixelApp ?? (darwin ? "kitty" : "wezterm"), version: "", os: darwin ? "macos" : "windows", osVersion: "fixture" })
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => true,
        createOwnedTerminal: async () => ({
          geometryAtGrant: { status: "measured", rows: 24, cols: 80 },
          readGeometry: async () => ({ status: "measured", rows: 24, cols: 80 }),
          hostedAppId: pixelApp ?? (darwin ? "kitty" : "wezterm"),
          ...(pixelApp && { appPid: 5705 }),
          summary: "owned fixture",
          ...(darwin && { textRecipe: "macos-text-cells-v1" }),
          readCells: async () => { reads += 1;
            if (nativeQualification) { return { status: "read", app: pixelApp ?? "kitty", cells: {
              cols: 80, rows: 24, text: Array.from({length: 24}, (_, row) => Array.from({length: 80}, (_, col) => screen.getCell(screen.getScrollback().viewportTop + row, col).char || " ").join("")), paddedRows: [], droppedLines: 0
            } } }
            return ({
            status: "read",
            grid: { cols: 80, rows: 24, text: [text], attributes: [[0, 0, 0, 0, 0]] },
            bufferOwner: { image: "OpenConsole.exe", pid: 1, ppid: 2, executablePath: "C:\\\\Windows\\\\System32\\\\OpenConsole.exe", executableSha256: "sha256:" + "a".repeat(64) },
            standIns: []
          }) },
          dispose: async () => {}
        })
      }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async callback => callback(), drainStdin: async () => {},
        queryMode: nativeQualification ? async () => "set" : tty.queryMode,
        queryCursorPosition: nativeQualification ? async () => [1, 1] : tty.queryCursorPosition,
        queryWithSentinelOutcome: async (sequence, pattern) => {
          const raw = sequence === "\\x1b[18t" ? "\\x1b[8;24;80t"
            : pixelApp === "iterm2" ? "\\x1bP>|iTerm2 3.6.11\\x1b\\\\"
            : pixelApp === "terminal-app" ? "\\x1b[?1;2c"
            : !darwin ? "\\x1bP>|WezTerm 20240203-110809-5046fc22\\x1b\\\\" : "\\x1bP>|kitty(0.49.2)\\x1b\\\\"
          return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: pattern.test(raw) ? "reply" : "sentinel" }
        }
      }))
      mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({ ...unified,
        runProbeBatch: async options => {
          capture = options.capture
          captureKind = options.captureKind ?? "absent"
          if (expectation === "pending-write" || expectation === "write-error") {
            // Text now serves qualification beside primary pixels. Its reads still wait for output completion.
            options.out.write("queued-clear")
            const pending = actualBatch(options)
            pending.catch(() => {})
            await Promise.resolve()
            assert.equal(reads, 0, "qualification readback ran before the selected output completed")
            assert.equal(readdirSync(process.env.TERMINFO_CAPTURE_DIRECTORY).filter(name => name.endsWith(".txt")).length, 0)
            if (expectation === "write-error") {
              selectedWriteFailure = new Error("selected output completion failed")
              const errorSeen = new Promise(resolve => out.once("error", resolve))
              finishWrite(selectedWriteFailure)
              const refused = await pending
              assert.equal(reads, 0)
              assert.equal(await errorSeen, selectedWriteFailure)
              return refused
            }
            finishWrite()
            return pending
          }
          if (pixelApp && !closure) return actualBatch(options)
          if (expectation === "timeout" || closure) {
            return actualBatch(options)
          }
          if (options.capture) {
            text = "hello"
            options.out.write("probe-paint")
            const retained = await tty.withTTYOperation(() => options.capture({ role: "control", label: "fixture" }), options.out)
            retainedFrame = retained.frame
            captured = true
          }
          return {
            results: options.draft.results, rawReplies: {},
            observations: [],
            assertions: [], screenshotRefs: [],
            ...(expectation === "final-custody" && { textSnapshotRefs: [retainedFrame.ref] }),
            ungradedDiagnostics: {}, suiteComplete: false
          }
        }
      }))
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      if (!hosted) {
        await assert.rejects(
          collectProbeRun({ ids: ["device.xtversion"], out }),
          /Controlled Linux collection requires runtime provenance/u,
        )
      } else {
        if (expectation === "write-error") {
          const refused = await collectProbeRun({ ids: ["erase.character"], out })
          assert.ok(refused.textQualification.shapes.every(shape => shape.reason.includes(selectedWriteFailure.message)), JSON.stringify(refused.textQualification))
          assert.equal(reads, 0)
          assert.equal(readdirSync(process.env.TERMINFO_CAPTURE_DIRECTORY).filter(name => name.endsWith(".txt")).length, 0)
          process.exit(0)
        }
        const run = await collectProbeRun({ ids: [expectation === "timeout" || nativeQualification ? "erase.character" : "device.xtversion"], out })
        if (pixelApp === "iterm2") assert.deepEqual(run.observers, ["iterm2: EnableAPIServer true"])
        else assert.equal(run.observers, undefined)
        if (pixelApp && expectation !== "closure") {
          assert.equal(captureKind, "absent", "qualification replaced the primary pixel adapter")
          assert.equal(calibrations, 1, "text qualification skipped pixel calibration")
          assert.equal(JSON.parse(run.rawReplies["collector.captureCalibration"]).outcome, "refused")
          const { TEXT_QUALIFICATION_RECIPES, TEXT_QUALIFICATION_SPEC, assessTextQualification } = await import("@terminfo/probe-defs")
          assert.ok(run.textQualification, "hosted pixel run omitted retained text qualification")
          assert.deepEqual(run.textQualification.shapes.map(shape => shape.shape), TEXT_QUALIFICATION_RECIPES["macos-text-cells-v1"].shapes)
          const snapshots = new Map()
          for (const shape of run.textQualification.shapes) {
            assert.equal(shape.frames?.length, 2, JSON.stringify(shape))
            for (const frame of shape.frames) {
              assert.equal(frame.kind, "text-cells")
              assert.ok(run.textSnapshotRefs.includes(frame.ref), "qualification text frame omitted from run custody")
              const bytes = readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, frame.ref.slice(7) + ".txt"))
              assert.equal("sha256:" + createHash("sha256").update(bytes).digest("hex"), frame.ref)
              snapshots.set(frame.ref, bytes)
            }
          }
          const assessment = assessTextQualification({ ...run, textQualificationSpec: TEXT_QUALIFICATION_SPEC }, snapshots)
          assert.equal(assessment.qualified, true, assessment.reason)
          if (expectation !== "final-custody") process.exit(0)
        }
        if (expectation === "closure") {
          // Existing retention tests omit nested bindings; this production bundle supplies their positive control.
          const { readProbeCapture } = await import("./packages/probes/erase-capture.ts")
          const { getTrustedSuiteReceipt } = await import("./packages/terminfo.dev/src/serve.ts")
          const receipt = await getTrustedSuiteReceipt()
          const root = join(process.env.HOME, "launch")
          const open = (candidate, label) => {
            const path = label + ".json", bytes = Buffer.from(JSON.stringify(candidate))
            writeFileSync(join(root, path), bytes, { flag: "wx" })
            return readProbeCapture(root, {
              kind: "trace", trace: { path, sha256: createHash("sha256").update(bytes).digest("hex") },
              captureRunId: run.runId, captureSuiteId: run.suiteId, captureSourceRevision: run.sourceRevision
            }, { manifest: receipt.manifest, sourceRevision: run.sourceRevision, subject: run.subject })
          }
          const result = run.results.find(row => row.featureId === "erase.character")
          const qualification = run.textQualification?.shapes.find(shape => shape.frames?.length)
          const native = JSON.parse(run.rawReplies["erase.character"])
          const calibration = JSON.parse(run.rawReplies["collector.captureCalibration.trace"])
          assert.ok(result.frames?.length, JSON.stringify(result))
          assert.ok(qualification?.frames.length, JSON.stringify(run.textQualification))
          assert.ok(native.captures?.length, "native trace has no produced frames")
          assert.ok(calibration.captures?.length, "calibration has no produced frames")
          assert.ok(open(run, "closure-positive").files.length > 1)
          const unlisted = "sha256:" + "e".repeat(64)
          for (const slot of ["result", "qualification", "native", "calibration"]) {
            const candidate = structuredClone(run)
            if (slot === "result") candidate.results.find(row => row.featureId === "erase.character").frames[0].sourceRef = unlisted
            if (slot === "qualification") candidate.textQualification.shapes.find(shape => shape.frames?.length).frames[0].sourceRef = unlisted
            if (slot === "native" || slot === "calibration") {
              const key = slot === "native" ? "erase.character" : "collector.captureCalibration.trace"
              const trace = JSON.parse(candidate.rawReplies[key])
              trace.captures[0].frame.sourceRef = unlisted
              candidate.rawReplies[key] = JSON.stringify(trace)
            }
            assert.throws(() => open(candidate, "closure-negative-" + slot), /unbound blob/, slot)
          }
          process.exit(0)
        }
        if (expectation === "timeout") {
          assert.equal(reads, 0, "an unacknowledged capture must not read console cells")
          assert.equal(queryWrites, 1, JSON.stringify({ results: run.results }))
          const row = run.results.find(row => row.featureId === "erase.character")
          assert.equal(row.status, "probe-invalid")
          assert.equal(row.assertionType, "buffer_state")
          assert.ok(row.tests.some(check => /timeout.*7 bytes/u.test(check.reason ?? "")), "retain the original acknowledgement timeout on its check")
          assert.match(row.reason, /capture stability 1: console read refused: cursor query timeout, 7 bytes/u)
          const trace = JSON.parse(run.rawReplies[row.rawReplyRef])
          assert.ok(trace.queries.some(query => query.sequence === "\\x1b[6n" && query.reason === "timeout" && query.raw === "partial"))
          assert.equal(readdirSync(process.env.TERMINFO_CAPTURE_DIRECTORY).filter(name => name.endsWith(".txt")).length, 0)
          process.exit(0)
        }
        const frames = readdirSync(process.env.TERMINFO_CAPTURE_DIRECTORY).filter(name => name.endsWith(".txt"))
        if (expectation !== "final-custody") {
          assert.equal(captureKind, "text-cells")
          assert.equal(typeof capture, "function")
          assert.equal(captured, expectation !== "write-error")
          assert.equal(frames.length, expectation === "write-error" ? 0 : 1)
          if (expectation !== "write-error") {
            assert.equal(reads, 1)
            assert.match(readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, frames[0]), "utf8"), /hello/u)
          }
        }
        assert.equal(queryWrites, darwin ? 0 : 1)
        if (!darwin) assert.ok(writes.indexOf("probe-paint") < writes.indexOf("\\x1b[6n"))
        if (expectation === "final-custody") {
          // A reader-only manifest fixture misses both producer omission and launch cleanup loss.
          assert.equal(typeof run.rawReplies["collector.traceManifest"], "string", "producer did not seal retained artifact paths")
          const manifestBytes = run.rawReplies["collector.traceManifest"]
          const manifest = JSON.parse(manifestBytes)
          assert.ok(frames.length > 0)
          assert.deepEqual(manifest.blobs.map(blob => blob.path).sort(), frames.map(name => "artifacts/" + name).sort())
          const retainedBytes = new Map(frames.map(name => ["artifacts/" + name, readFileSync(join(process.env.TERMINFO_CAPTURE_DIRECTORY, name))]))
          const originalBytes = Buffer.from(JSON.stringify(run))
          const { readRetainedDaemonProbeResponse } = await import("./packages/terminfo.dev/src/daemon-client.ts")
          const { getTrustedSuiteReceipt } = await import("./packages/terminfo.dev/src/serve.ts")
          const receipt = await getTrustedSuiteReceipt()
          const original = await readRetainedDaemonProbeResponse(new Response(originalBytes), {
            directory: join(process.env.HOME, "responses"), receipt
          })
          assert.equal(original.kind, "captured")
          const { retainCollectedRun } = await import("./packages/admin/src/collected-run.ts")
          const finalRoot = join(process.env.HOME, "final")
          const final = retainCollectedRun(original.run, original.path, undefined, finalRoot, join(process.env.HOME, "launch"))
          assert.equal(JSON.parse(readFileSync(final, "utf8")).rawReplies["collector.traceManifest"], manifestBytes)
          assert.deepEqual(readFileSync(join(finalRoot, basename(original.path))), originalBytes)
          rmSync(join(process.env.HOME, "launch"), { recursive: true })
          const { readProbeCapture } = await import("./packages/probes/erase-capture.ts")
          const reopened = readProbeCapture(finalRoot, {
            kind: "trace", trace: { path: basename(original.path), sha256: original.sha256 },
            captureRunId: run.runId, captureSuiteId: run.suiteId, captureSourceRevision: run.sourceRevision
          }, { manifest: receipt.manifest, sourceRevision: run.sourceRevision, subject: run.subject })
          assert.equal(reopened.capture.rawReplies["collector.traceManifest"], manifestBytes)
          for (const blob of manifest.blobs) {
            assert.ok(reopened.files.includes(join(finalRoot, blob.path)))
            assert.deepEqual(readFileSync(join(finalRoot, blob.path)), retainedBytes.get(blob.path))
          }
        }
      }
      `,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          FIXTURE_EXPECT: expectation,
          TERMINFO_CAPTURE_DIRECTORY: join(
            home,
            expectation === "final-custody" || expectation.startsWith("closure") ? "launch/artifacts" : "capture",
          ),
          TERMINFO_DISPOSABLE_RECEIPT: expectation !== "refusal" ? "hardware-receipt-fixture" : "",
          // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
          TERMINFO_DARWIN_INPUT_HELPER: "",
          TERMINFO_RUNTIME_PROVENANCE: "",
          TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
        },
        encoding: "utf8",
        timeout: 10_000,
      },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
  })

  // Extend the existing hosted consumer journey: its Windows-only case never exercised
  // Darwin identity agreement or the absent receipt ID that previously skipped comparison.
  it.each([
    { id: "alacritty", platform: "win32", version: "0.17.0" },
    { id: "cursor", platform: "darwin", version: "3.25.9" },
    { id: "com.microsoft.VSCode", platform: "darwin", version: "1.142.0" },
    { id: "cmux", platform: "darwin", version: "0.65.2" },
  ])(
    "hosted $id requires matching receipt identity before collection and retains its existing version source",
    (fixture) => {
      home = mkdtempSync(join(tmpdir(), "terminfo-serve-hosted-identity-"))
      const result = spawnSync(
        process.execPath,
        [
          "-e",
          `
      import { mock } from "bun:test"
      import assert from "node:assert/strict"
      const fixture = ${JSON.stringify(fixture)}
      Object.defineProperty(process, "platform", { value: fixture.platform })
      const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
      const tty = await import("./packages/terminfo.dev/src/tty.ts")
      const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
      let detectedName = fixture.id, receiptAppId = fixture.id, batchCalls = 0
      globalThis.__TERMINFO_BUNDLED_SUITE__ = {
        manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },
        collectorRevision: "b".repeat(40)
      }
      mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
        detectTerminal: () => ({ name: detectedName, version: fixture.platform === "win32" ? "" : fixture.version, os: fixture.platform === "win32" ? "windows" : "macos", osVersion: "fixture" })
      }))
      mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({ ...owned,
        ownedTerminalVerifiedFor: () => true,
        ownedTerminalProcessBasisFor: () => true,
        createOwnedTerminal: async () => ({
          geometryAtGrant: { status: "measured", rows: 24, cols: 80 },
          readGeometry: async () => ({ status: "measured", rows: 24, cols: 80 }),
          ...(fixture.platform === "win32" && { appPid: 4684 }),
          hostedAppId: receiptAppId,
          summary: "owned " + fixture.id + " fixture",
          dispose: async () => {}
        })
      }))
      mock.module("./packages/terminfo.dev/src/windows-capture.ts", () => ({
        createWindowsCapture: async () => ({
          windowId: "0x301cc",
          writesDuringSettle: false,
          capture: async () => { throw new Error("unexpected capture in identity fixture") },
          captureRaw: async () => { throw new Error("unexpected raw capture in identity fixture") },
        })
      }))
      mock.module("./packages/terminfo.dev/src/tty.ts", () => ({ ...tty,
        withRawMode: async callback => callback(), drainStdin: async () => {},
        queryWithSentinelOutcome: async (sequence, pattern) => {
          const raw = sequence.includes("[18t") ? "\\x1b[8;24;80t" : ""
          return { raw, rawBase64: Buffer.from(raw).toString("base64"), match: pattern.exec(raw), reason: pattern.test(raw) ? "reply" : "sentinel" }
        }
      }))
      mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({ ...unified,
        runProbeBatch: async options => { batchCalls++; return ({
          results: options.draft.results, rawReplies: {},
          appLaunch: fixture.platform === "win32" ? {
            platform: "win32",
            executablePath: "D:\\\\a\\\\_temp\\\\alacritty\\\\alacritty.exe",
            productVersion: "0.17.0",
            executableSha256: "5ad70ddc5c2a2bfe84084a2c4c73558e9360914f035a902d7a69277be7249f1f",
            sourceArtifact: {
              kind: "portable-exe",
              path: "D:\\\\a\\\\_temp\\\\measurement-artifacts\\\\Alacritty-v0.17.0-portable.exe",
              sha256: "5ad70ddc5c2a2bfe84084a2c4c73558e9360914f035a902d7a69277be7249f1f"
            }
          } : undefined,
          observations: [],
          assertions: [], screenshotRefs: [], ungradedDiagnostics: {}, suiteComplete: false
        }) }
      }))
      const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
      const run = await collectProbeRun({ ids: ["device.xtversion"] })
      assert.equal(run.subject.id, fixture.id)
      assert.equal(run.subject.version, fixture.version)
      detectedName = fixture.id === "cmux" ? "ghostty" : fixture.id === "cursor" ? "com.microsoft.VSCode" : "cursor"
      await assert.rejects(
        collectProbeRun({ ids: ["device.xtversion"] }),
        { message: "Hosted " + (fixture.platform === "win32" ? "Windows" : "Darwin") + " terminal detected " + JSON.stringify(detectedName) + " while the receipt names " + fixture.id },
      )
      detectedName = fixture.id
      receiptAppId = undefined
      await assert.rejects(
        collectProbeRun({ ids: ["device.xtversion"] }),
        error => error.message.includes(JSON.stringify(fixture.id)) && error.message.includes("receipt app ID is missing"),
      )
      assert.equal(batchCalls, 1, "mismatch and missing identity must not enter collection")
      `,
        ],
        {
          cwd: packageRoot,
          env: {
            ...process.env,
            HOME: home,
            TERMINFO_CAPTURE_DIRECTORY: fixture.platform === "win32" ? join(home, "capture") : "",
            TERMINFO_DISPOSABLE_RECEIPT: "hardware-receipt-fixture",
            // #30723 rev 2: a hosted Darwin run installs keys-only input, so every fixture names a run with no helper.
            TERMINFO_DARWIN_INPUT_HELPER: "",
            TERMINFO_RUNTIME_PROVENANCE: "",
            TERMINFO_CLIPBOARD_FIXTURE_RECEIPT: "",
            TERMINFO_TARGET_VERSION: "",
          },
          encoding: "utf8",
          timeout: 10_000,
        },
      )
      expect(result.status, result.stderr).toBe(0)
      expect(stderrWithoutInputInstall(result.stderr)).toEqual([])
    },
  )

  it.each([undefined, "[]", '["cursor.hide","reset.decaln"]'])(
    "forwards startup selection %s once and preserves producer completeness",
    async (selection) => {
      const { registration } = await startTestDaemon(
        `
          import { mock } from "bun:test"
          const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
          const tty = await import("./packages/terminfo.dev/src/tty.ts")
          globalThis.__TERMINFO_BUNDLED_SUITE__ = {
            manifest: { schemaVersion: 4, catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(), probeHash: "a".repeat(12), probes: { term: unified.ALL_PROBES.map(p => p.id).sort() } },
            collectorRevision: "b".repeat(40)
          }
          mock.module("./packages/terminfo.dev/src/tty.ts", () => ({
            ...tty, withRawMode: async callback => callback(), drainStdin: async () => {}
          }))
          mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({
            ...unified, runProbeBatch: async options => ({
              results: options.draft.results, rawReplies: { selected: options.ids ?? null }, observations: (options.ids ?? []).map(featureId => ({ featureId })),
              assertions: [], screenshotRefs: [], ungradedDiagnostics: {}, suiteComplete: false
            })
          }))
          const { startDaemon } = await import("./packages/terminfo.dev/src/serve.ts")
          await startDaemon()
          process.env.TERMINFO_PROBE_IDS = '["not-a-probe"]'
        `,
        { TERMINFO_PROBE_IDS: selection },
      )
      const response = await fetch(`http://127.0.0.1:${registration.port}/probe`, {
        headers: { Authorization: `Bearer ${registration.token}` },
      })
      expect(response.status).toBe(200)
      const run = (await response.json()) as {
        rawReplies: { selected?: string[] | null; "collector.collectionAttempt"?: string }
        results: { featureId: string; status: string }[]
      }
      if (selection === "[]") {
        expect(run.rawReplies.selected).toBeUndefined()
        expect(JSON.parse(run.rawReplies["collector.collectionAttempt"]!)).toEqual({ ids: [], result: "empty" })
        expect(run).not.toHaveProperty("subject")
        expect(run).not.toHaveProperty("measuredAt")
      } else expect(run.rawReplies.selected).toEqual(selection ? JSON.parse(selection) : null)
      const expectedCatalogCount = Object.keys(
        JSON.parse(readFileSync(join(packageRoot, "content", "features.json"), "utf8")) as Record<string, unknown>,
      ).filter((k) => !k.startsWith("$")).length
      expect(run.results).toHaveLength(expectedCatalogCount)
      expect(new Set(run.results.map((result) => result.featureId)).size).toBe(expectedCatalogCount)
      expect(run.results.every((result) => result.status === "probe-todo")).toBe(true)
      // AC1: explicit request selection overrides startup selection, including [] rather than full.
      for (const ids of [[], ["cursor.show"]]) {
        const selected = await fetch(`http://127.0.0.1:${registration.port}/probe`, {
          method: "POST",
          headers: { Authorization: `Bearer ${registration.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ids }),
        })
        expect(selected.status).toBe(200)
        const result = (await selected.json()) as {
          rawReplies: { selected?: string[]; "collector.collectionAttempt": string }
        }
        expect(result.rawReplies.selected).toEqual(ids.length === 0 ? undefined : ids)
        expect(JSON.parse(result.rawReplies["collector.collectionAttempt"])).toMatchObject({
          ids,
          result: ids.length === 0 ? "empty" : "completed",
        })
      }
    },
  )

  it.each(["", "null", '["cursor.hide","cursor.hide"]', '["not-a-probe"]', '["cursor.hide",3]'])(
    "refuses malformed or inapplicable private IDs %s before listening",
    (value) => {
      home = mkdtempSync(join(tmpdir(), "terminfo-serve-private-"))
      const result = spawnSync(
        process.execPath,
        ["-e", 'import { startDaemon } from "./packages/terminfo.dev/src/serve.ts"; startDaemon()'],
        {
          cwd: packageRoot,
          env: { ...process.env, HOME: home, TERMINFO_PROBE_IDS: value },
          encoding: "utf8",
          timeout: 1500,
        },
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("TERMINFO_PROBE_IDS")
    },
  )

  it.each([
    { label: "measures clean Cut 0 after modes.synchronized-output", ids: ["modes.synchronized-output"], mode: "ok" },
    {
      label: "records -3801 refusal in scstream-cut0.json without altering rows or exit code",
      ids: ["modes.synchronized-output"],
      mode: "refused",
    },
    {
      label: "records promptDetected null and helperState unknown on unexpected fallback error (Piece 52)",
      ids: ["modes.synchronized-output"],
      mode: "fallback",
    },
    { label: "skips Cut 0 when modes.synchronized-output is not selected", ids: ["cursor.hide"], mode: "skip" },
  ])("Piece 48 Cut 0 through serve.ts: $label", ({ ids, mode }) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-cut0-"))
    const outDir = join(home, "out")
    const captureDir = join(outDir, "artifacts")
    mkdirSync(captureDir, { recursive: true })
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        String.raw`
          import { mock } from "bun:test"
          import assert from "node:assert/strict"
          import { existsSync, readFileSync, writeFileSync } from "node:fs"
          import { join } from "node:path"
          const mode = process.env.CUT0_MODE
          Object.defineProperty(process, "platform", { value: "darwin" })
          const selected = JSON.parse(process.env.CUT0_IDS)
          const outDir = process.env.CUT0_OUT
          const captureDir = process.env.TERMINFO_CAPTURE_DIRECTORY
          const unified = await import("./packages/terminfo.dev/src/probes/unified.ts")
          globalThis.__TERMINFO_BUNDLED_SUITE__ = {
            manifest: {
              schemaVersion: 4,
              catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
              probeHash: "a".repeat(12),
              probes: { term: unified.ALL_PROBES.map((p) => p.id).sort(), mux: [], lib: [] },
            },
            collectorRevision: "b".repeat(40),
          }
          const tty = await import("./packages/terminfo.dev/src/tty.ts")
          const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
          const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
          const darwinCapture = await import("./packages/terminfo.dev/src/darwin-capture.ts")
          const realRunDarwinCaptureProbe = darwinCapture.runDarwinCaptureProbe
          const darwinInput = await import("./packages/terminfo.dev/src/darwin-input.ts")
          const writtenChunks = []
          const origStdoutWrite = process.stdout.write.bind(process.stdout)
          process.stdout.write = (chunk, ...args) => {
            writtenChunks.push(String(chunk))
            return origStdoutWrite(chunk, ...args)
          }
          let probeCalls = 0
          mock.module("./packages/terminfo.dev/src/tty.ts", () => ({
            ...tty,
            withTerminalSession: async (cb) => cb(),
            withRawMode: async (cb) => cb(),
            drainStdin: async () => {},
            queryWithSentinel: async () => ({ raw: "", reason: "sentinel" }),
            queryWithSentinelOutcome: async (sequence, pattern) => {
              const raw = sequence.includes("16t")
                ? "\x1b[6;20;10t\x1b[?62;22c"
                : sequence.includes("14t")
                  ? "\x1b[4;480;800t\x1b[?62;22c"
                  : "\x1b[?62;22c"
              const m = pattern.exec(raw)
              return {
                raw,
                rawBase64: Buffer.from(raw).toString("base64"),
                reason: m ? "reply" : "sentinel",
                match: m ? [...m] : null,
              }
            },
            queryCursorPosition: async () => ({ row: 1, col: 1 }),
          }))
          mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
            detectTerminal: () => ({ name: "warp", version: "0.2026", os: "macos", osVersion: "fixture" }),
          }))
          mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({
            ...receipt,
            ownedTerminalKind: () => "darwinHosted",
          }))
          mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({
            ...owned,
            ownedTerminalVerifiedFor: () => true,
            createOwnedTerminal: async () => ({
              hostedAppId: "warp",
              appPid: 4242,
              summary: "{}",
              geometrySource: "fixture",
              geometryAtGrant: { status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" },
              readGeometry: async () => ({ status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" }),
              dispose: async () => {},
            }),
            assertHostedIdentity: () => {},
          }))
          mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
            ...darwinCapture,
            createDarwinCapture: async () => ({
              installCensus: {
                window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 25, width: 800, height: 600 } },
                observations: { sharingState: 1, memoryUsage: 100, alpha: 1, onscreen: true },
                ownedWindows: [],
                takenAt: "2026-12-31T00:00:00Z",
              },
              capture: async () => ({ frame: { ref: "f", role: "control", label: "l", width: 800, height: 600 } }),
              captureRaw: async () => ({ decoded: { width: 800, height: 600, rgba: Buffer.alloc(0) }, result: { frame: { ref: "f" } } }),
              captureSeries: async () => [],
              readTitle: async () => "warp",
              ownResize: () => {},
              writesDuringSettle: false,
            }),
            runDarwinCaptureProbe: async (opts) => {
              probeCalls += 1
              if (mode === "fallback") {
                throw new Error("unexpected helper launch failure")
              }
              // Call the real runDarwinCaptureProbe with an injected helper runner so all clock/clear/persistence logic runs!
              let epoch = 50_000
              return realRunDarwinCaptureProbe({
                ...opts,
                epochNow: () => epoch,
                sleep: async (ms) => { epoch += ms },
                runHelper: (_p, _a, _t, onReady) => ({
                  cancel: () => {},
                  result: (async () => {
                    if (mode === "refused") {
                      return {
                        status: 2,
                        stdout: JSON.stringify({
                          permission: false, promptDetected: false, errorCode: -3801,
                          refusal: "SCStreamError -3801 (permission declined)", hostedOnly: true,
                          targetWindowId: opts.windowId, durationMs: 1500, requestedFps: 60,
                          elapsedMs: 0, preCensusMs: null, postCensusMs: null, frameCount: 0,
                          achievedFps: 0, gapsMs: null, frameTimings: [],
                        }),
                        stderr: "",
                      }
                    }
                    const helperZero = 50_400
                    epoch = 50_420
                    onReady({ ready: true, startedAtEpochMs: helperZero })
                    const frames = [{ displayMs: 15, receivedMs: 20, sentinelPixels: 0 }]
                    for (let i = 0; i < 10; i += 1) {
                      const w = 120 + i * 100
                      frames.push({ displayMs: w + 25, receivedMs: w + 30, sentinelPixels: 48 })
                      frames.push({ displayMs: w + 60, receivedMs: w + 64, sentinelPixels: 0 })
                    }
                    return {
                      status: 0,
                      stdout: JSON.stringify({
                        permission: true, promptDetected: false, errorCode: null, refusal: null,
                        hostedOnly: true, targetWindowId: opts.windowId, durationMs: 1500,
                        requestedFps: 60, elapsedMs: 1501, preCensusMs: 1.2, postCensusMs: 1.1,
                        frameCount: 90, achievedFps: 59.96,
                        gapsMs: { min: 16, p50: 16.7, p95: 17.1, max: 18 },
                        frameTimings: frames,
                      }),
                      stderr: "",
                    }
                  })(),
                }),
              })
            },
          }))
          mock.module("./packages/terminfo.dev/src/darwin-input.ts", () => ({
            ...darwinInput,
            ownedHostHelperPath: () => "/fixture/darwin-input-helper",
            createDarwinInput: async () => ({
              input: { injectKey: async () => {}, injectClick: async () => {}, injectMouse: async () => {} },
              selfTestFact: "self-test ok",
            }),
          }))
          mock.module("./packages/terminfo.dev/src/probes/unified.ts", () => ({
            ...unified,
            runProbeBatch: async (opts) => ({
              results: opts.draft.results.map((r) =>
                selected.includes(r.featureId) ? { ...r, status: "supported" } : r,
              ),
              rawReplies: {},
              observations: selected.map((featureId) => ({ featureId, outcome: "supported", assertionType: "query_reply" })),
              assertions: [],
              screenshotRefs: [],
              ungradedDiagnostics: {},
              suiteComplete: false,
            }),
          }))
          const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
          const run = await collectProbeRun({ ids: selected, terminal: { name: "warp", os: "macos", version: "0.2026" } })
          const cut0Path = join(outDir, "scstream-cut0.json")
          const rowStatus = run.results.find((r) => r.featureId === selected[0])?.status
          assert.equal(rowStatus, "supported")
          if (mode === "skip") {
            assert.equal(probeCalls, 0)
            assert.equal(existsSync(cut0Path), false)
          } else {
            assert.equal(probeCalls, 1)
            assert.equal(existsSync(cut0Path), true)
            const summary = JSON.parse(readFileSync(cut0Path, "utf8"))
            assert.equal(summary.probeResultsEmitted, 0)
            const joinedOut = writtenChunks.join("")
            assert.ok(joinedOut.endsWith("\x1b[0m\x1b[2J\x1b[H\x1b[?25h"), "screen cleaned up after Cut 0")
            if (mode === "ok") {
              assert.equal(summary.statement, "measured")
              assert.equal(summary.countedCycles, 10)
              assert.equal(summary.droppedCycles, 0)
              assert.equal(summary.writeToDisplayedMs.p50, 25)
              assert.equal(summary.writeToReceivedMs.p50, 30)
              assert.ok(joinedOut.includes("\x1b[48;2;255;0;255m"), "sentinel written through out")
            } else if (mode === "fallback") {
              assert.equal(summary.permission, false)
              assert.equal(summary.promptDetected, null)
              assert.equal(summary.helperState, "unknown")
              assert.equal(summary.refusal, "unexpected helper launch failure")
            } else {
              assert.equal(summary.permission, false)
              assert.equal(summary.errorCode, -3801)
            }
          }
          console.log("CUT0_SERVE_OK")
        `,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: "github-hosted",
          TERMINFO_CAPTURE_DIRECTORY: captureDir,
          TERMINFO_DISPOSABLE_RECEIPT: join(outDir, "terminal-launch.json"),
          TERMINFO_RUN_ID: "d".repeat(32),
          TERMINFO_TARGET_VERSION: "0.2026",
          CUT0_MODE: mode,
          CUT0_IDS: JSON.stringify(ids),
          CUT0_OUT: outDir,
        },
        encoding: "utf8",
        timeout: 15_000,
      },
    )
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain("CUT0_SERVE_OK")
  })

  it.each([
    { label: "grades finished No and stores 2 PNGs through serve.ts -> runProbeBatch -> parseObservation", mode: "no" },
    {
      label: "grades finished Yes and stores 3 PNGs through serve.ts -> runProbeBatch -> parseObservation",
      mode: "yes",
    },
    { label: "stays open on stopped stream without falling back to single-picture capture", mode: "stopped" },
  ])("Piece 64 Commit 1 OSC 555 fast stream through serve.ts: $label", ({ mode }) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-osc555-"))
    const outDir = join(home, "out")
    const captureDir = join(outDir, "artifacts")
    mkdirSync(captureDir, { recursive: true })
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        String.raw`
          import { mock } from "bun:test"
          import assert from "node:assert/strict"
          import { readdirSync, writeFileSync } from "node:fs"
          import { join } from "node:path"
          const mode = process.env.OSC555_MODE
          Object.defineProperty(process, "platform", { value: "darwin" })
          const captureDir = process.env.TERMINFO_CAPTURE_DIRECTORY
          const { ALL_PROBES } = await import("@terminfo/probe-defs")
          const { parseRun } = await import("@terminfo/run-parser")
          const suiteManifest = {
            schemaVersion: 4,
            catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
            probeHash: "a".repeat(12),
            probes: { term: ALL_PROBES.map((p) => p.id).sort(), mux: [], lib: [] },
          }
          globalThis.__TERMINFO_BUNDLED_SUITE__ = {
            manifest: suiteManifest,
            collectorRevision: "b".repeat(40),
          }
          const tty = await import("./packages/terminfo.dev/src/tty.ts")
          const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
          const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
          const darwinCapture = await import("./packages/terminfo.dev/src/darwin-capture.ts")
          const realCreateDriver = darwinCapture.createDarwinOsc555StreamDriver
          const darwinInput = await import("./packages/terminfo.dev/src/darwin-input.ts")
          const STILL_SHA = "1".repeat(64)
          const FLASH_SHA = "2".repeat(64)
          const EFFECT_SHA = "3".repeat(64)
          let singlePictureCalls = 0

          mock.module("./packages/terminfo.dev/src/tty.ts", () => ({
            ...tty,
            withTerminalSession: async (cb) => cb(),
            withRawMode: async (cb) => cb(),
            drainStdin: async () => {},
            queryWithSentinel: async () => ({ raw: "", reason: "sentinel" }),
            queryWithSentinelOutcome: async (sequence, pattern) => {
              const raw = sequence.includes("6n")
                ? "\x1b[1;1R\x1b[?62;22c"
                : sequence.includes("16t")
                  ? "\x1b[6;20;10t\x1b[?62;22c"
                  : sequence.includes("14t")
                    ? "\x1b[4;480;800t\x1b[?62;22c"
                    : "\x1b[?62;22c"
              const m = pattern.exec(raw)
              return {
                raw,
                rawBase64: Buffer.from(raw).toString("base64"),
                reason: m ? "reply" : "sentinel",
                match: m ? [...m] : null,
              }
            },
            queryCursorPosition: async () => ({ row: 1, col: 1 }),
          }))
          mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
            detectTerminal: () => ({ name: "warp", version: "0.2026", os: "macos", osVersion: "fixture" }),
          }))
          mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({
            ...receipt,
            ownedTerminalKind: () => "darwinHosted",
            readDisposableReceipt: () => undefined,
          }))
          mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({
            ...owned,
            ownedTerminalVerifiedFor: () => true,
            ownedTerminalProcessBasisFor: () => "disposable",
            createOwnedTerminal: async () => ({
              hostedAppId: "warp",
              appPid: 4242,
              summary: "{}",
              geometrySource: "fixture",
              geometryAtGrant: { status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" },
              readGeometry: async () => ({ status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" }),
              dispose: async () => {},
            }),
            assertHostedIdentity: () => {},
          }))
          mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
            ...darwinCapture,
            createDarwinCapture: async () => ({
              installCensus: {
                window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 25, width: 800, height: 600 } },
                observations: { sharingState: 1, memoryUsage: 100, alpha: 1, onscreen: true },
                ownedWindows: [],
                takenAt: "2026-12-31T00:00:00Z",
              },
              capture: async () => {
                singlePictureCalls += 1
                throw new Error("Single-picture capture must not be called for OSC 555 stream")
              },
              captureRaw: async () => {
                singlePictureCalls += 1
                throw new Error("Single-picture captureRaw must not be called for OSC 555 stream")
              },
              captureSeries: async () => [],
              readTitle: async () => "warp",
              ownResize: () => {},
              writesDuringSettle: false,
            }),
            createDarwinOsc555StreamDriver: (opts) => {
              let clock = 200_000
              return realCreateDriver({
                ...opts,
                epochNow: () => clock,
                waitMs: async (ms) => { clock += ms },
                runHelper: (_p, args, _t, onReady) => {
                  const outDir = args[args.indexOf("--out-dir") + 1]
                  const marks = []
                  let resolveStop
                  const stopped = new Promise((r) => { resolveStop = r })
                  const zero = clock
                  queueMicrotask(() => onReady({ ready: true, startedAtEpochMs: zero }))
                  return {
                    cancel: resolveStop,
                    writeLine: (line) => {
                      if (line === "stop") resolveStop()
                      else if (line.startsWith("mark ")) marks.push({ phase: line.slice(5).trim(), tMs: clock - zero })
                    },
                    result: stopped.then(() => {
                      if (mode === "stopped") {
                        return {
                          status: 2,
                          stdout: JSON.stringify({
                            permission: true, promptDetected: false, streamStopped: true, errorCode: -3801,
                            refusal: "SCStream stopped with error", hostedOnly: true, targetWindowId: opts.windowId,
                            requestedFps: 60, elapsedMs: 50, preCensusMs: 1.0, postCensusMs: null,
                            stillSha256: null, frameCount: 0, frames: [], retained: {},
                          }),
                          stderr: "",
                        }
                      }
                      const frames = []
                      const retained = {}
                      const push = (tMs, sha) => frames.push({ index: frames.length, status: "complete", tMs, displayMs: tMs, receivedMs: tMs + 1, sha256: sha })
                      const save = (slot, tag, sha, idx, tMs) => {
                        const p = join(outDir, slot + ".png")
                        writeFileSync(p, Buffer.from("png-" + tag))
                        retained[slot] = { path: p, pixelsSha256: sha, frameIndex: idx, tMs }
                      }
                      const endMs = clock - zero
                      for (let i = 0; i < marks.length; i += 1) {
                        const m = marks[i]
                        const nextT = i + 1 < marks.length ? marks[i + 1].tMs : endMs
                        const span = Math.max(0, nextT - m.tMs)
                        if (m.phase === "still") {
                          for (let dt = 10; dt < span; dt += 16) {
                            push(m.tMs + dt, STILL_SHA)
                            save("still", "still", STILL_SHA, frames.length - 1, m.tMs + dt)
                          }
                        } else if (m.phase === "own-flash") {
                          for (let dt = 10; dt < span; dt += 16) {
                            const hit = dt >= 16 && dt <= 55
                            push(m.tMs + dt, hit ? FLASH_SHA : STILL_SHA)
                            if (hit && !retained["own-flash"]) save("own-flash", "flash", FLASH_SHA, frames.length - 1, m.tMs + dt)
                          }
                        } else if (m.phase === "osc7999") {
                          for (let dt = 10; dt < span; dt += 16) push(m.tMs + dt, STILL_SHA)
                        } else if (m.phase === "osc555") {
                          for (let dt = 10; dt < span; dt += 16) {
                            const hit = mode === "yes" && dt >= 30 && dt <= 90
                            push(m.tMs + dt, hit ? EFFECT_SHA : STILL_SHA)
                            if (hit && !retained.osc555) save("osc555", "effect", EFFECT_SHA, frames.length - 1, m.tMs + dt)
                          }
                          push(m.tMs + span - 5, STILL_SHA)
                        }
                      }
                      return {
                        status: 0,
                        stdout: JSON.stringify({
                          permission: true, promptDetected: false, streamStopped: false, errorCode: null, refusal: null,
                          hostedOnly: true, targetWindowId: opts.windowId, requestedFps: 60, elapsedMs: endMs,
                          preCensusMs: 1.0, postCensusMs: 1.0, stillSha256: STILL_SHA, frameCount: frames.length, frames, retained,
                        }),
                        stderr: "",
                      }
                    }),
                  }
                },
              })
            },
          }))
          mock.module("./packages/terminfo.dev/src/darwin-input.ts", () => ({
            ...darwinInput,
            ownedHostHelperPath: () => "/fixture/darwin-input-helper",
            createDarwinInput: async () => ({
              input: { injectKey: async () => {}, injectClick: async () => {}, injectMouse: async () => {} },
              selfTestFact: "self-test ok",
            }),
          }))
          const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
          const run = await collectProbeRun({ ids: ["extensions.osc555-flash"], terminal: { name: "warp", os: "macos", version: "0.2026" } })
          assert.equal(singlePictureCalls, 0, "must never fall back to single-picture capture")
          const row = run.results.find((r) => r.featureId === "extensions.osc555-flash")
          const pngs = readdirSync(captureDir).filter((f) => f.endsWith(".png"))
          if (mode === "stopped") {
            assert.equal(row?.status, "probe-todo")
            assert.equal(pngs.length, 0)
          } else {
            const expected = mode === "yes" ? "supported" : "unsupported"
            assert.equal(row?.status, expected)
            assert.equal(pngs.length, mode === "yes" ? 3 : 2)
            assert.equal(run.screenshotRefs.length, mode === "yes" ? 3 : 2)
            const loaded = parseRun(
              "serve-osc555.json",
              JSON.stringify(run),
              suiteManifest.catalogIds,
              new Map([[suiteManifest.probeHash, suiteManifest]]),
            )
            assert.equal(loaded.results?.find((r) => r.featureId === "extensions.osc555-flash")?.status, expected)
          }
          console.log("OSC555_SERVE_OK")
        `,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: "github-hosted",
          TERMINFO_CAPTURE_DIRECTORY: captureDir,
          TERMINFO_DISPOSABLE_RECEIPT: join(outDir, "terminal-launch.json"),
          TERMINFO_RUN_ID: "e".repeat(32),
          TERMINFO_TARGET_VERSION: "0.2026",
          OSC555_MODE: mode,
        },
        encoding: "utf8",
        timeout: 15_000,
      },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain("OSC555_SERVE_OK")
  })

  it.each([
    { label: "grades finished No and stores 2 PNGs through serve.ts -> runProbeBatch -> parseRun", mode: "no" },
    { label: "grades finished Yes and stores 3 PNGs through serve.ts -> runProbeBatch -> parseRun", mode: "yes" },
    { label: "stays open on stopped stream without falling back to single-picture capture", mode: "stopped" },
  ])("Piece 64 Commit 2 smooth scrolling fast stream through serve.ts: $label", ({ mode }) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-smooth-"))
    const outDir = join(home, "out")
    const captureDir = join(outDir, "artifacts")
    mkdirSync(captureDir, { recursive: true })
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        String.raw`
          import { mock } from "bun:test"
          import assert from "node:assert/strict"
          import { readdirSync, writeFileSync } from "node:fs"
          import { join } from "node:path"
          const mode = process.env.SMOOTH_MODE
          Object.defineProperty(process, "platform", { value: "darwin" })
          const captureDir = process.env.TERMINFO_CAPTURE_DIRECTORY
          const { ALL_PROBES } = await import("@terminfo/probe-defs")
          const { parseRun } = await import("@terminfo/run-parser")
          const suiteManifest = {
            schemaVersion: 4,
            catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
            probeHash: "a".repeat(12),
            probes: { term: ALL_PROBES.map((p) => p.id).sort(), mux: [], lib: [] },
          }
          globalThis.__TERMINFO_BUNDLED_SUITE__ = {
            manifest: suiteManifest,
            collectorRevision: "b".repeat(40),
          }
          const tty = await import("./packages/terminfo.dev/src/tty.ts")
          const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
          const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
          const darwinCapture = await import("./packages/terminfo.dev/src/darwin-capture.ts")
          const realCreateDriver = darwinCapture.createDarwinSmoothScrollStreamDriver
          const darwinInput = await import("./packages/terminfo.dev/src/darwin-input.ts")
          const BLANK_SHA = "0".repeat(64)
          const BEFORE_SHA = "1".repeat(64)
          const AFTER_SHA = "2".repeat(64)
          const MID_SHA = "3".repeat(64)
          let singlePictureCalls = 0

          mock.module("./packages/terminfo.dev/src/tty.ts", () => ({
            ...tty,
            withTerminalSession: async (cb) => cb(),
            withRawMode: async (cb) => cb(),
            drainStdin: async () => {},
            queryWithSentinel: async () => ({ raw: "", reason: "sentinel" }),
            queryWithSentinelOutcome: async (sequence, pattern) => {
              const raw = sequence.includes("?4$p")
                ? (mode === "yes" ? "\x1b[?4;1$y\x1b[?62;22c" : "\x1b[?4;0$y\x1b[?62;22c")
                : sequence.includes("6n")
                  ? "\x1b[1;1R\x1b[?62;22c"
                  : sequence.includes("16t")
                    ? "\x1b[6;20;10t\x1b[?62;22c"
                    : sequence.includes("14t")
                      ? "\x1b[4;480;800t\x1b[?62;22c"
                      : "\x1b[?62;22c"
              const m = pattern.exec(raw)
              return {
                raw,
                rawBase64: Buffer.from(raw).toString("base64"),
                reason: m ? "reply" : "sentinel",
                match: m ? [...m] : null,
              }
            },
            queryCursorPosition: async () => ({ row: 1, col: 1 }),
          }))
          mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
            detectTerminal: () => ({ name: "cmux", version: "0.65.2", os: "macos", osVersion: "fixture" }),
          }))
          mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({
            ...receipt,
            ownedTerminalKind: () => "darwinHosted",
            readDisposableReceipt: () => undefined,
          }))
          mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({
            ...owned,
            ownedTerminalVerifiedFor: () => true,
            ownedTerminalProcessBasisFor: () => ({ basis: "disposable", scope: "process" }),
            createOwnedTerminal: async () => ({
              hostedAppId: "cmux",
              appPid: 4242,
              summary: "{}",
              geometrySource: "fixture",
              geometryAtGrant: { status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" },
              readGeometry: async () => ({ status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" }),
              dispose: async () => {},
            }),
            assertHostedIdentity: () => {},
          }))
          mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
            ...darwinCapture,
            createDarwinCapture: async () => ({
              installCensus: {
                window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 25, width: 800, height: 600 } },
                observations: { sharingState: 1, memoryUsage: 100, alpha: 1, onscreen: true },
                ownedWindows: [],
                takenAt: "2026-12-31T00:00:00Z",
              },
              capture: async () => {
                singlePictureCalls += 1
                throw new Error("Single-picture capture must not be called for smooth scrolling stream")
              },
              captureRaw: async () => {
                singlePictureCalls += 1
                throw new Error("Single-picture captureRaw must not be called for smooth scrolling stream")
              },
              captureSeries: async () => [],
              readTitle: async () => "cmux",
              ownResize: () => {},
              writesDuringSettle: false,
            }),
            createDarwinSmoothScrollStreamDriver: (opts) => {
              let clock = 400_000
              return realCreateDriver({
                ...opts,
                epochNow: () => clock,
                waitMs: async (ms) => { clock += ms },
                runHelper: (_p, args, _t, onReady) => {
                  const outDir = args[args.indexOf("--out-dir") + 1]
                  const marks = []
                  let resolveStop
                  const stopped = new Promise((r) => { resolveStop = r })
                  const zero = clock
                  queueMicrotask(() => onReady({ ready: true, startedAtEpochMs: zero }))
                  return {
                    cancel: resolveStop,
                    writeLine: (line) => {
                      if (line === "stop") resolveStop()
                      else if (line.startsWith("mark ")) marks.push({ phase: line.slice(5).trim(), tMs: clock - zero })
                    },
                    result: stopped.then(() => {
                      if (mode === "stopped") {
                        return {
                          status: 2,
                          stdout: JSON.stringify({
                            permission: true, promptDetected: false, streamStopped: true, errorCode: -3801,
                            refusal: "SCStream stopped with error", hostedOnly: true, targetWindowId: opts.windowId,
                            requestedFps: 60, elapsedMs: 50, preCensusMs: 1.0, postCensusMs: null,
                            stillSha256: null, beforeY: null, afterY: null, frameCount: 0, frames: [], retained: {},
                          }),
                          stderr: "",
                        }
                      }
                      const frames = []
                      const retained = {}
                      const push = (tMs, sha, markerY, markerPixels) =>
                        frames.push({ index: frames.length, status: "complete", tMs, displayMs: tMs, receivedMs: tMs + 1, sha256: sha, markerY, markerPixels })
                      const save = (slot, tag, sha, idx, tMs) => {
                        const p = join(outDir, slot + ".png")
                        writeFileSync(p, Buffer.from("png-smooth-" + tag))
                        retained[slot] = { path: p, pixelsSha256: sha, frameIndex: idx, tMs }
                      }
                      const endMs = clock - zero
                      for (let i = 0; i < marks.length; i += 1) {
                        const m = marks[i]
                        const nextT = i + 1 < marks.length ? marks[i + 1].tMs : endMs
                        const span = Math.max(0, nextT - m.tMs)
                        if (m.phase === "blank") {
                          for (let dt = 10; dt < span; dt += 16) push(m.tMs + dt, BLANK_SHA, null, 0)
                        } else if (m.phase === "before") {
                          for (let dt = 10; dt < span; dt += 16) {
                            push(m.tMs + dt, BEFORE_SHA, 500, 120)
                            save("before", "before", BEFORE_SHA, frames.length - 1, m.tMs + dt)
                          }
                        } else if (m.phase === "after") {
                          for (let dt = 10; dt < span; dt += 16) {
                            push(m.tMs + dt, AFTER_SHA, 320, 120)
                            save("after", "after", AFTER_SHA, frames.length - 1, m.tMs + dt)
                          }
                        } else if (m.phase === "idle") {
                          for (let dt = 10; dt < span; dt += 16) push(m.tMs + dt, BEFORE_SHA, 500, 120)
                        } else if (m.phase === "scroll-on" || m.phase === "scroll-off") {
                          push(m.tMs + 8, BEFORE_SHA, 500, 120)
                          let dt = 24
                          if (mode === "yes" && m.phase === "scroll-on") {
                            push(m.tMs + dt, MID_SHA, 440, 120)
                            if (!retained["mid-on"]) save("mid-on", "mid-on", MID_SHA, frames.length - 1, m.tMs + dt)
                            dt += 16
                            push(m.tMs + dt, MID_SHA, 380, 120)
                            dt += 16
                          }
                          while (dt < span) {
                            push(m.tMs + dt, AFTER_SHA, 320, 120)
                            dt += 16
                          }
                        }
                      }
                      return {
                        status: 0,
                        stdout: JSON.stringify({
                          permission: true, promptDetected: false, streamStopped: false, errorCode: null, refusal: null,
                          hostedOnly: true, targetWindowId: opts.windowId, requestedFps: 60, elapsedMs: endMs,
                          preCensusMs: 1.0, postCensusMs: 1.0, stillSha256: null, beforeY: 500, afterY: 320,
                          frameCount: frames.length, frames, retained,
                        }),
                        stderr: "",
                      }
                    }),
                  }
                },
              })
            },
          }))
          mock.module("./packages/terminfo.dev/src/darwin-input.ts", () => ({
            ...darwinInput,
            ownedHostHelperPath: () => "/fixture/darwin-input-helper",
            createDarwinInput: async () => ({
              input: { injectKey: async () => {}, injectClick: async () => {}, injectMouse: async () => {} },
              selfTestFact: "self-test ok",
            }),
          }))
          const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
          const run = await collectProbeRun({ ids: ["modes.decsclm"], terminal: { name: "cmux", os: "macos", version: "0.65.2" } })
          assert.equal(singlePictureCalls, 0, "must never fall back to single-picture capture")
          const row = run.results.find((r) => r.featureId === "modes.decsclm")
          const pngs = readdirSync(captureDir).filter((f) => f.endsWith(".png"))
          if (mode === "stopped") {
            assert.equal(row?.status, "probe-todo")
            assert.equal(pngs.length, 0)
          } else {
            const expected = mode === "yes" ? "supported" : "unsupported"
            assert.equal(row?.status, expected)
            assert.equal(pngs.length, mode === "yes" ? 3 : 2)
            assert.equal(run.screenshotRefs.length, mode === "yes" ? 3 : 2)
            const loaded = parseRun(
              "serve-smooth.json",
              JSON.stringify(run),
              suiteManifest.catalogIds,
              new Map([[suiteManifest.probeHash, suiteManifest]]),
            )
            assert.equal(loaded.results?.find((r) => r.featureId === "modes.decsclm")?.status, expected)
          }
          console.log("SMOOTH_SERVE_OK")
        `,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: "github-hosted",
          TERMINFO_CAPTURE_DIRECTORY: captureDir,
          TERMINFO_DISPOSABLE_RECEIPT: join(outDir, "terminal-launch.json"),
          TERMINFO_RUN_ID: "f".repeat(32),
          TERMINFO_TARGET_VERSION: "0.65.2",
          SMOOTH_MODE: mode,
        },
        encoding: "utf8",
        timeout: 15_000,
      },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain("SMOOTH_SERVE_OK")
  })

  it.each([
    {
      label: "Terminal.app finished No (T=40 ms, 3 PNGs) through serve.ts -> runProbeBatch -> parseRun",
      mode: "terminal-no",
      app: "terminal-app",
      version: "2.15",
    },
    {
      label:
        "Warp finished Yes (self-release T=160 ms, end 80 ms, 4 PNGs) through serve.ts -> runProbeBatch -> parseRun",
      mode: "warp-yes",
      app: "warp",
      version: "0.2026",
    },
    {
      label: "Warp stopped stream stays open without falling back to single-picture capture",
      mode: "warp-stopped",
      app: "warp",
      version: "0.2026",
    },
  ])("Piece 67 synchronized-output fast stream through serve.ts: $label", ({ mode, app, version }) => {
    home = mkdtempSync(join(tmpdir(), "terminfo-serve-sync2026-"))
    const outDir = join(home, "out")
    const captureDir = join(outDir, "artifacts")
    mkdirSync(captureDir, { recursive: true })
    const result = spawnSync(
      process.execPath,
      [
        "-e",
        String.raw`
          import { mock } from "bun:test"
          import assert from "node:assert/strict"
          import { readdirSync, writeFileSync } from "node:fs"
          import { join } from "node:path"
          const mode = process.env.SYNC2026_MODE
          const appName = process.env.SYNC2026_APP
          const appVersion = process.env.TERMINFO_TARGET_VERSION
          Object.defineProperty(process, "platform", { value: "darwin" })
          const captureDir = process.env.TERMINFO_CAPTURE_DIRECTORY
          const { ALL_PROBES } = await import("@terminfo/probe-defs")
          const { parseRun } = await import("@terminfo/run-parser")
          const suiteManifest = {
            schemaVersion: 4,
            catalogIds: Object.keys((await import("@terminfo/catalog")).loadFeatures(process.cwd() + "/content")).sort(),
            probeHash: "a".repeat(12),
            probes: { term: ALL_PROBES.map((p) => p.id).sort(), mux: [], lib: [] },
          }
          globalThis.__TERMINFO_BUNDLED_SUITE__ = {
            manifest: suiteManifest,
            collectorRevision: "b".repeat(40),
          }
          const tty = await import("./packages/terminfo.dev/src/tty.ts")
          const owned = await import("./packages/terminfo.dev/src/owned-terminal.ts")
          const receipt = await import("./packages/terminfo.dev/src/disposable-receipt.ts")
          const darwinCapture = await import("./packages/terminfo.dev/src/darwin-capture.ts")
          const realCreateDriver = darwinCapture.createDarwinSyncOutputStreamDriver
          const darwinInput = await import("./packages/terminfo.dev/src/darwin-input.ts")
          const BLANK_SHA = "0".repeat(64)
          const MARKER_SHA = "1".repeat(64)
          let singlePictureCalls = 0

          mock.module("./packages/terminfo.dev/src/tty.ts", () => ({
            ...tty,
            withTerminalSession: async (cb) => cb(),
            withRawMode: async (cb) => cb(),
            drainStdin: async () => {},
            queryWithSentinel: async () => ({ raw: "", reason: "sentinel" }),
            queryWithSentinelOutcome: async (sequence, pattern) => {
              const raw = sequence.includes("?2026$p")
                ? (mode === "terminal-no" ? "\x1b[?62;22c" : "\x1b[?2026;2$y\x1b[?62;22c")
                : sequence.includes("6n")
                  ? "\x1b[1;1R\x1b[?62;22c"
                  : "\x1b[?62;22c"
              const m = pattern.exec(raw)
              return {
                raw,
                rawBase64: Buffer.from(raw).toString("base64"),
                reason: m ? "reply" : "sentinel",
                match: m ? [...m] : null,
              }
            },
            queryCursorPosition: async () => ({ row: 1, col: 1 }),
          }))
          mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
            detectTerminal: () => ({ name: appName, version: appVersion, os: "macos", osVersion: "fixture" }),
          }))
          mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({
            ...receipt,
            ownedTerminalKind: () => "darwinHosted",
            readDisposableReceipt: () => undefined,
          }))
          mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({
            ...owned,
            ownedTerminalVerifiedFor: () => true,
            ownedTerminalProcessBasisFor: () => ({ basis: "disposable", scope: "process" }),
            createOwnedTerminal: async () => ({
              hostedAppId: appName,
              appPid: 4242,
              summary: "{}",
              geometrySource: "fixture",
              geometryAtGrant: { status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" },
              readGeometry: async () => ({ status: "measured", at: "2026-12-31T00:00:00Z", rows: 24, cols: 80, stdout: "24 80\n", stderr: "", source: "fixture" }),
              dispose: async () => {},
            }),
            assertHostedIdentity: () => {},
          }))
          mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
            ...darwinCapture,
            runDarwinCaptureProbe: async () => ({
              permission: true, promptDetected: false, errorCode: null, refusal: null, hostedOnly: true,
              targetWindowId: 791, durationMs: 0, requestedFps: 60, elapsedMs: 0, preCensusMs: 1, postCensusMs: 1,
              frameCount: 0, achievedFps: 0, gapsMs: null, sentinelWriteMs: [], firstSeenMs: [],
              displayDeltaMs: [], receivedDeltaMs: [], helperStatus: 0,
            }),
            createDarwinCapture: async () => ({
              installCensus: {
                window: { id: 791, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 25, width: 800, height: 600 } },
                observations: { sharingState: 1, memoryUsage: 100, alpha: 1, onscreen: true },
                ownedWindows: [],
                takenAt: "2026-12-31T00:00:00Z",
              },
              capture: async () => {
                singlePictureCalls += 1
                throw new Error("Single-picture capture must not be called for sync-output stream")
              },
              captureRaw: async () => {
                singlePictureCalls += 1
                throw new Error("Single-picture captureRaw must not be called for sync-output stream")
              },
              captureSeries: async () => [],
              readTitle: async () => appName,
              ownResize: () => {},
              writesDuringSettle: false,
            }),
            createDarwinSyncOutputStreamDriver: (opts) => {
              let clock = 600_000
              return realCreateDriver({
                ...opts,
                epochNow: () => clock,
                waitMs: async (ms) => { clock += ms },
                runHelper: (_p, args, _t, onReady, onProbeMarker) => {
                  const outDir = args[args.indexOf("--out-dir") + 1]
                  const marks = []
                  let probeStart = 0
                  let resolveStop
                  const stopped = new Promise((r) => { resolveStop = r })
                  const zero = clock
                  const probeT = mode === "terminal-no" ? 40 : 160
                  queueMicrotask(() => onReady({ ready: true, startedAtEpochMs: zero }))
                  return {
                    cancel: resolveStop,
                    writeLine: (line) => {
                      if (line === "stop") resolveStop()
                      else if (line === "probe-query") queueMicrotask(() => onProbeMarker?.(probeStart + probeT))
                      else if (line.startsWith("mark ")) {
                        const phase = line.slice(5).trim()
                        const tMs = clock - zero
                        if (phase === "sync-probe") probeStart = tMs
                        marks.push({ phase, tMs })
                      }
                    },
                    result: stopped.then(() => {
                      if (mode === "warp-stopped") {
                        return {
                          status: 2,
                          stdout: JSON.stringify({
                            permission: true, promptDetected: false, streamStopped: true, errorCode: -3801,
                            refusal: "SCStream stopped with error", hostedOnly: true, targetWindowId: opts.windowId,
                            requestedFps: 60, elapsedMs: 50, preCensusMs: 1.0, postCensusMs: null,
                            stillSha256: null, beforeY: null, afterY: null, frameCount: 0, frames: [], retained: {},
                          }),
                          stderr: "",
                        }
                      }
                      const frames = []
                      const retained = {}
                      const push = (tMs, sha, markerY, markerPixels) =>
                        frames.push({ index: frames.length, status: "complete", tMs, displayMs: tMs, receivedMs: tMs + 1, sha256: sha, markerY, markerPixels })
                      const save = (slot, tag, sha, idx, tMs) => {
                        const p = join(outDir, slot + ".png")
                        writeFileSync(p, Buffer.from("png-sync-" + tag))
                        retained[slot] = { path: p, pixelsSha256: sha, frameIndex: idx, tMs }
                      }
                      const endMs = clock - zero
                      const spanOf = (i) => {
                        const start = marks[i].tMs
                        const end = i + 1 < marks.length ? marks[i + 1].tMs : endMs
                        return { start, span: Math.max(0, end - start) }
                      }
                      // 0: blank
                      {
                        const { start, span } = spanOf(0)
                        for (let dt = 10; dt < span; dt += 16) {
                          push(start + dt, BLANK_SHA, null, 0)
                          save("sync-blank", "blank", BLANK_SHA, frames.length - 1, start + dt)
                        }
                      }
                      // 2: probe
                      {
                        const { start, span } = spanOf(2)
                        for (let dt = 16; dt < probeT && dt < span; dt += 16) push(start + dt, BLANK_SHA, null, 0)
                        push(start + probeT, MARKER_SHA, 48, 120)
                        for (let dt = probeT + 16; dt < span; dt += 16) push(start + dt, MARKER_SHA, 48, 120)
                      }
                      // 3: probe clear
                      {
                        const { start, span } = spanOf(3)
                        for (let dt = 16; dt < span; dt += 16) push(start + dt, BLANK_SHA, null, 0)
                      }
                      const emitCtrl = (idx, keep) => {
                        const { start, span } = spanOf(idx)
                        push(start + 10, BLANK_SHA, null, 0)
                        for (let dt = 30; dt < span; dt += 16) {
                          push(start + dt, MARKER_SHA, 48, 120)
                          if (keep) save("sync-control", "control", MARKER_SHA, frames.length - 1, start + dt)
                        }
                      }
                      const emitClr = (idx) => {
                        const { start, span } = spanOf(idx)
                        for (let dt = 16; dt < span; dt += 16) push(start + dt, BLANK_SHA, null, 0)
                      }
                      const emitHeldRel = (hIdx, rIdx, keep) => {
                        const h = spanOf(hIdx)
                        const r = spanOf(rIdx)
                        if (mode === "terminal-no") {
                          for (let dt = 16; dt < 40; dt += 16) push(h.start + dt, BLANK_SHA, null, 0)
                          for (let dt = 40; dt < h.span; dt += 16) {
                            push(h.start + dt, MARKER_SHA, 48, 120)
                            if (keep) save("sync-held", "held-shown", MARKER_SHA, frames.length - 1, h.start + dt)
                          }
                          for (let dt = 16; dt < r.span; dt += 16) push(r.start + dt, MARKER_SHA, 48, 120)
                        } else {
                          for (let dt = 12; dt < h.span; dt += 16) {
                            push(h.start + dt, BLANK_SHA, null, 0)
                            if (keep) save("sync-held", "held-blank", BLANK_SHA, frames.length - 1, h.start + dt)
                          }
                          push(r.start + 12, BLANK_SHA, null, 0)
                          for (let dt = 30; dt < r.span; dt += 16) {
                            push(r.start + dt, MARKER_SHA, 48, 120)
                            if (keep) save("sync-released", "released", MARKER_SHA, frames.length - 1, r.start + dt)
                          }
                        }
                      }
                      emitCtrl(4, true); emitClr(5); emitHeldRel(6, 7, true); emitClr(8)
                      emitHeldRel(9, 10, false); emitClr(11); emitCtrl(12, false); emitClr(13)
                      emitCtrl(14, false); emitClr(15); emitHeldRel(16, 17, false); emitClr(18)
                      return {
                        status: 0,
                        stdout: JSON.stringify({
                          permission: true, promptDetected: false, streamStopped: false, errorCode: null, refusal: null,
                          hostedOnly: true, targetWindowId: opts.windowId, requestedFps: 60, elapsedMs: endMs,
                          preCensusMs: 1.0, postCensusMs: 1.0, stillSha256: null, beforeY: null, afterY: null,
                          frameCount: frames.length, frames, retained,
                        }),
                        stderr: "",
                      }
                    }),
                  }
                },
              })
            },
          }))
          mock.module("./packages/terminfo.dev/src/darwin-input.ts", () => ({
            ...darwinInput,
            ownedHostHelperPath: () => "/fixture/darwin-input-helper",
            createDarwinInput: async () => ({
              input: { injectKey: async () => {}, injectClick: async () => {}, injectMouse: async () => {} },
              selfTestFact: "self-test ok",
            }),
          }))
          const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
          const run = await collectProbeRun({ ids: ["modes.synchronized-output"], terminal: { name: appName, os: "macos", version: appVersion } })
          assert.equal(singlePictureCalls, 0, "must never fall back to single-picture capture")
          const row = run.results.find((r) => r.featureId === "modes.synchronized-output")
          const pngs = readdirSync(captureDir).filter((f) => f.endsWith(".png"))
          if (mode === "warp-stopped") {
            assert.equal(row?.status, "probe-todo")
            assert.equal(pngs.length, 0)
          } else {
            const expected = mode === "warp-yes" ? "supported" : "unsupported"
            assert.equal(row?.status, expected)
            assert.equal(pngs.length, mode === "warp-yes" ? 4 : 3)
            assert.equal(run.screenshotRefs.length, mode === "warp-yes" ? 4 : 3)
            const loaded = parseRun(
              "serve-sync2026.json",
              JSON.stringify(run),
              suiteManifest.catalogIds,
              new Map([[suiteManifest.probeHash, suiteManifest]]),
            )
            assert.equal(loaded.results?.find((r) => r.featureId === "modes.synchronized-output")?.status, expected)
          }
          console.log("SYNC2026_SERVE_OK")
        `,
      ],
      {
        cwd: packageRoot,
        env: {
          ...process.env,
          HOME: home,
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: "github-hosted",
          TERMINFO_CAPTURE_DIRECTORY: captureDir,
          TERMINFO_DISPOSABLE_RECEIPT: join(outDir, "terminal-launch.json"),
          TERMINFO_RUN_ID: "c".repeat(32),
          TERMINFO_TARGET_VERSION: version,
          SYNC2026_MODE: mode,
          SYNC2026_APP: app,
        },
        encoding: "utf8",
        timeout: 15_000,
      },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain("SYNC2026_SERVE_OK")
  })

  it("Piece 68: serve.ts wires Warp hosted wheel route (button 4/5 only, excludeRightCols, acquireRaw earlier-block guard) end-to-end through collectProbeRun + parseRun", () => {
    const temp = mkdtempSync(join(tmpdir(), "terminfo-serve-piece68-"))
    try {
      const home = join(temp, "home")
      const outDir = join(temp, "out")
      const captureDir = join(outDir, "captures")
      mkdirSync(home, { recursive: true })
      mkdirSync(captureDir, { recursive: true })
      writeFileSync(
        join(outDir, "terminal-launch.json"),
        JSON.stringify({ kind: "github-hosted-runner", runId: "6".repeat(32) }),
      )
      const result = spawnSync(
        process.execPath,
        [
          "--eval",
          `
            import assert from "node:assert/strict"
            import { createHash } from "node:crypto"
            import { mock } from "bun:test"
            Object.defineProperty(process, "platform", { value: "darwin" })
            import { parseRun } from "@terminfo/run-parser"
            import { loadFeatures } from "@terminfo/catalog"
            import * as unified from "./packages/terminfo.dev/src/probes/unified.ts"
            import * as owned from "./packages/terminfo.dev/src/owned-terminal.ts"
            import * as receipt from "./packages/terminfo.dev/src/disposable-receipt.ts"
            import * as darwinCapture from "./packages/terminfo.dev/src/darwin-capture.ts"
            import * as darwinInput from "./packages/terminfo.dev/src/darwin-input.ts"
            import * as calibration from "./packages/terminfo.dev/src/capture-calibration.ts"
            import * as tty from "./packages/terminfo.dev/src/tty.ts"

            const rows = 16, cols = 32, cw = 8, ch = 16, ox = 16, oy = 40
            const fw = ox + cols * cw + 24, fh = oy + rows * ch + 8
            const warpVersion = "v0.2026.12.09.08.19.stable_01"
            const runId = "6".repeat(32)
            const catalogIds = Object.keys(loadFeatures(process.cwd() + "/content")).sort()
            const suiteManifest = {
              schemaVersion: 4,
              catalogIds,
              probeHash: "6".repeat(12),
              probes: { term: unified.ALL_PROBES.map((p) => p.id).sort() },
            }
            globalThis.__TERMINFO_BUNDLED_SUITE__ = { manifest: suiteManifest, collectorRevision: "6".repeat(40) }

            let screen = Array.from({ length: rows }, () => "")
            let history = []
            let cursorRow = 0
            let scrollShift = 0
            let shellBlockAfterEd3 = false
            let serial = 0
            let clock = 5000
            const clickedButtons = []
            // One wheel step took 2.2 s on Warp (run 53047560961).
            const realNow = Date.now
            let wheelTime = 0
            Date.now = () => realNow() + wheelTime
            const pressedKeys = []
            let shellBlockLookCount = 0
            const shellLines = Array.from({ length: 10 }, (_, i) => "zsh-block-" + i)

            const stdoutWrite = process.stdout.write.bind(process.stdout)
            process.stdout.write = (chunk, ...rest) => {
              const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
              let i = 0
              while (i < text.length) {
                if (text.startsWith("\\x1b[", i)) {
                  const m = /^\\x1b\\[([?0-9;]*)([A-Za-z])/.exec(text.slice(i))
                  if (m) {
                    const [whole, params, fin] = m
                    if (fin === "J" && params === "2") screen.fill("")
                    else if (fin === "J" && params === "3") { history = []; scrollShift = 0; shellBlockAfterEd3 = true }
                    else if (fin === "H") { const [r] = params.split(";"); cursorRow = Math.max(0, Math.min(rows - 1, (r ? Number(r) : 1) - 1)) }
                    else if (fin === "n" && params === "6") queueMicrotask(() => process.stdin.emit("data", Buffer.from("\\x1b[" + (cursorRow + 1) + ";1R")))
                    i += whole.length; continue
                  }
                }
                if (text[i] === "\\r") { i++; continue }
                if (text[i] === "\\n") {
                  if (cursorRow < rows - 1) cursorRow++
                  else { history.push(screen.shift() ?? ""); screen.push("") }
                  i++; continue
                }
                screen[cursorRow] = (screen[cursorRow] ?? "") + text[i]
                i++
              }
              return true
            }

            const render = () => {
              const rgba = new Uint8Array(fw * fh * 4)
              for (let p = 0; p < fw * fh; p++) { rgba[p*4] = 16; rgba[p*4+1] = 18; rgba[p*4+2] = 24; rgba[p*4+3] = 255 }
              const src = shellBlockAfterEd3 && scrollShift > 0 ? [...shellLines, ...screen] : [...history, ...screen]
              const end = src.length - scrollShift
              const lines = src.slice(Math.max(0, end - rows), end)
              for (let r = 0; r < rows; r++) {
                const t = lines[r] ?? ""
                const d = createHash("sha256").update(t).digest()
                for (let c = 0; c < Math.min(t.length, cols - 4); c++) {
                  const chCode = t.charCodeAt(c)
                  for (let dy = 2; dy < ch - 2; dy++) {
                    for (let dx = 1; dx < cw - 1; dx++) {
                      const px = ((oy + r * ch + dy) * fw + (ox + c * cw + dx)) * 4
                      rgba[px] = (chCode * 7 + d[c % d.length]) & 0xff
                      rgba[px + 1] = (chCode * 13 + dy * 17) & 0xff
                      rgba[px + 2] = (chCode * 29 + dx * 31) & 0xff
                    }
                  }
                }
                // Floating Warp jump-to-bottom button in rightmost 3 cols of bottom 2 rows when scrolled.
                if (scrollShift > 0 && r >= rows - 2) {
                  for (let c = cols - 3; c < cols; c++) {
                    const px = ((oy + r * ch + 6) * fw + (ox + c * cw + 3)) * 4
                    rgba[px] = 240; rgba[px + 1] = 240; rgba[px + 2] = 250
                  }
                }
              }
              return { rgba, width: fw, height: fh }
            }

            mock.module("./packages/terminfo.dev/src/detect.ts", () => ({
              detectTerminal: () => ({ name: "warp", version: warpVersion, os: "macos", osVersion: "26.7.3" }),
            }))
            mock.module("./packages/terminfo.dev/src/disposable-receipt.ts", () => ({
              ...receipt,
              ownedTerminalKind: () => "darwinHosted",
              readDisposableReceipt: () => undefined,
            }))
            mock.module("./packages/terminfo.dev/src/owned-terminal.ts", () => ({
              ...owned,
              ownedTerminalVerifiedFor: () => true,
              ownedTerminalProcessBasisFor: () => ({ basis: "hosted macos owned window", scope: "process" }),
              createOwnedTerminal: async () => {
                const vk = owned.hostedViewportKeys({
                  hostedAppId: "warp",
                  platform: "darwin",
                  targetVersion: warpVersion,
                  runId,
                  expectedLaunchRunId: runId,
                  multiplexed: false,
                })
                assert.ok(vk, "Warp must resolve hostedViewportKeys")
                return {
                  hostedAppId: "warp",
                  appPid: 7331,
                  geometrySource: "stty size",
                  geometryAtGrant: { status: "measured", rows, cols, source: "stty size", stdout: rows + " " + cols, stderr: "", at: new Date().toISOString() },
                  readGeometry: async () => ({ status: "measured", rows, cols, source: "stty size", stdout: rows + " " + cols, stderr: "", at: new Date().toISOString() }),
                  viewportKeys: vk.viewportKeys,
                  summary: "{}",
                  dispose: async () => {},
                }
              },
            }))
            mock.module("./packages/terminfo.dev/src/tty.ts", () => ({
              ...tty,
              withTerminalSession: async (cb) => cb(),
              withRawMode: async (cb) => cb(),
              drainStdin: async () => {},
              queryCursorPosition: async () => [cursorRow + 1, 1],
              queryWithSentinelOutcome: async (seq, pat) => {
                if (seq === "\\x1b[18t") return { raw: "\\x1b[8;" + rows + ";" + cols + "t", rawBase64: "", match: pat.exec("\\x1b[8;" + rows + ";" + cols + "t"), reason: "reply" }
                if (seq === "\\x1b[16t") return { raw: "\\x1b[6;" + ch + ";" + cw + "t", rawBase64: "", match: pat.exec("\\x1b[6;" + ch + ";" + cw + "t"), reason: "reply" }
                if (seq === "\\x1b[14t") return { raw: "\\x1b[4;" + (rows * ch) + ";" + (cols * cw) + "t", rawBase64: "", match: pat.exec("\\x1b[4;" + (rows * ch) + ";" + (cols * cw) + "t"), reason: "reply" }
                const raw = "\\x1b[" + (cursorRow + 1) + ";1R"
                return { raw, rawBase64: "", match: pat.exec(raw), reason: pat.test(raw) ? "reply" : "sentinel" }
              },
            }))
            mock.module("./packages/terminfo.dev/src/capture-calibration.ts", () => ({
              ...calibration,
              calibrateCaptureOrigin: async () => ({
                pixelGeometry: { cellWidth: cw, cellHeight: ch, textWidth: cols * cw, textHeight: rows * ch, source: "fixture" },
                origin: { x: ox, y: oy },
                basis: "fixture",
              }),
            }))
            mock.module("./packages/terminfo.dev/src/darwin-capture.ts", () => ({
              ...darwinCapture,
              createDarwinCapture: async () => {
                const makeFrame = (cp, decoded) => {
                  const sha256 = createHash("sha256").update(decoded.rgba).update("\\0" + (++serial)).digest("hex")
                  return { frame: { ref: "sha256:" + sha256, label: cp.label, role: cp.role, sha256, capturedAt: (clock += 30), width: decoded.width, height: decoded.height }, trace: {} }
                }
                return {
                  installCensus: { window: { id: 31 }, ownedWindows: [{ window: { id: 31 } }], observations: {}, takenAt: new Date().toISOString() },
                  readTitle: async () => "warp",
                  ownResize: () => {},
                  writesDuringSettle: false,
                  capture: async () => { throw new Error("unexpected capture") },
                  captureRaw: async (cp) => { const decoded = render(); return { decoded, result: makeFrame(cp, decoded) } },
                  acquireRaw: async (cp) => {
                    const decoded = render()
                    const isShell = shellBlockAfterEd3 && scrollShift > 0
                    if (isShell) shellBlockLookCount++
                    return {
                      decoded,
                      commit: async () => {
                        if (isShell) throw new Error("earlier shell block must never be committed")
                        return makeFrame(cp, decoded)
                      },
                    }
                  },
                }
              },
            }))
            mock.module("./packages/terminfo.dev/src/darwin-input.ts", () => ({
              ...darwinInput,
              ownedHostHelperPath: () => "/fixture/darwin-input-helper",
              createDarwinInput: async () => ({
                mechanism: "CGEvent",
                injectKey: async (k) => { pressedKeys.push(k) },
                injectClick: async (button) => {
                  wheelTime += 2_200
                  clickedButtons.push(button)
                  if (button === 4) {
                    const maxShift = shellBlockAfterEd3 ? shellLines.length : history.length
                    scrollShift = Math.min(maxShift, scrollShift + 3)
                  } else if (button === 5) {
                    scrollShift = Math.max(0, scrollShift - 3)
                  }
                },
              }),
            }))

            const { collectProbeRun } = await import("./packages/terminfo.dev/src/serve.ts")
            const run = await collectProbeRun({
              ids: ["scrollback.accumulate", "erase.screen.scrollback"],
              terminal: { name: "warp", os: "macos", version: warpVersion },
            })
            const acc = run.results.find((r) => r.featureId === "scrollback.accumulate")
            const ed3 = run.results.find((r) => r.featureId === "erase.screen.scrollback")
            assert.equal(acc?.status, "supported", acc?.reason)
            assert.equal(ed3?.status, "probe-todo", ed3?.reason)
            assert.ok(ed3?.reason?.includes("earlier Warp block"), ed3?.reason)
            assert.ok(shellBlockLookCount >= 2, "must have inspected earlier shell block in RAM without committing")
            assert.deepEqual(pressedKeys, [], "must never press keys on Warp wheel route")
            assert.ok(clickedButtons.length > 0 && clickedButtons.every((b) => b === 4 || b === 5), "only button 4/5 wheel events")
            const loaded = parseRun(
              "serve-piece68.json",
              JSON.stringify(run),
              suiteManifest.catalogIds,
              new Map([[suiteManifest.probeHash, suiteManifest]]),
            )
            assert.equal(loaded.results?.find((r) => r.featureId === "scrollback.accumulate")?.status, "supported")
            assert.equal(loaded.results?.find((r) => r.featureId === "erase.screen.scrollback")?.status, "probe-todo")
            stdoutWrite("PIECE68_SERVE_OK\\n")
          `,
        ],
        {
          cwd: packageRoot,
          env: {
            ...process.env,
            HOME: home,
            GITHUB_ACTIONS: "true",
            RUNNER_ENVIRONMENT: "github-hosted",
            TERMINFO_CAPTURE_DIRECTORY: captureDir,
            TERMINFO_DISPOSABLE_RECEIPT: join(outDir, "terminal-launch.json"),
            TERMINFO_RUN_ID: "6".repeat(32),
            TERMINFO_TARGET_VERSION: "v0.2026.12.09.08.19.stable_01",
          },
          encoding: "utf8",
          timeout: 20_000,
        },
      )
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
      expect(result.stdout).toContain("PIECE68_SERVE_OK")
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })
})
