/**
 * @failure A probe run can attach to or stop another daemon that registered nearby in time.
 * @level l3
 * @consumer App and mux real-terminal collectors
 * @testonly none
 * @reach fs-walk <fixture-only: /tmp/terminfo-owned-*>
 */
import { createServer, type Server } from "node:http"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { initializeRunDraft, recordCollectorSelection, recordCollectorAttempt } from "@terminfo/probe-defs"
import type { CapturedRunDraft, ProbeSuiteManifest } from "@terminfo/probe-defs"
import {
  type DaemonRegistration,
  DAEMON_PROBE_TIMEOUT_MS,
  DEFAULT_REMOTE_REATTACH_TIMEOUT_MS,
  DEFAULT_REMOTE_RUN_TOTAL_TIMEOUT_MS,
  DEFAULT_REMOTE_SSH_TIMEOUT_MS,
  createProbeRun,
  daemonNotStreamingError,
  findOwnedDaemon,
  isHeadersTimeout,
  readRawDaemonProbeResponse,
  readRetainedDaemonProbeResponse,
  removeProbeRun,
  requestDaemonProbe,
  saveDaemonProbeRun,
  stopOwnedDaemon,
} from "./daemon-client.ts"
import { openProbeResponse } from "./probe-stream.ts"

const trustedReceipt = {
  manifest: {
    schemaVersion: 4 as const,
    probeHash: "abcdef123456",
    sourceRevision: "b".repeat(40),
    generatedAt: "2026-09-28T00:00:00.000Z",
    adapterVersion: "3.3.1",
    catalogIds: ["device.primary-da"],
    probes: { term: ["device.primary-da"], lib: ["device.primary-da"], mux: ["device.primary-da"] },
  } satisfies ProbeSuiteManifest,
  collectorRevision: "a".repeat(40),
}

function collectorRun(): CapturedRunDraft {
  return {
    source: { kind: "live" },
    schemaVersion: 4,
    intendedSubject: { kind: "term", id: "kitty", version: "0.49.1" },
    runId: "1234567890abcdef1234567890abcdef",
    subject: {
      kind: "term",
      id: "kitty",
      version: "0.49.1",
      os: "linux",
      osVersion: null,
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "unverified",
    suiteId: trustedReceipt.manifest.probeHash,
    probeHash: trustedReceipt.manifest.probeHash,
    sourceRevision: trustedReceipt.collectorRevision,
    measuredAt: "2026-09-28T12:00:00.000Z",
    origin: { kind: "collector" },
    rawReplies: {},
    assertions: [],
    screenshotRefs: [],
    results: [
      {
        featureId: "device.primary-da",
        status: "probe-todo",
        attempt: { scope: "none" },
        tests: [],
        reason: "Not implemented",
      },
    ],
  }
}

let server: Server | undefined
let root: string | undefined
afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server!.close((err) => (err ? reject(err) : resolve())))
  if (root) rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
  server = undefined
  root = undefined
})

// The client resolves its home at process startup, so run custody checks in a child.
async function requestFailedProbeInFixtureHome(home: string, registration: DaemonRegistration) {
  const receipt = join(home, "client-failure.json")
  const client = spawn(
    process.execPath,
    [
      ...(process.versions.bun === undefined
        ? [
            "--experimental-transform-types",
            "--no-warnings",
            "--import",
            join(import.meta.dirname, "fixtures", "node-ts-resolve.mjs"),
          ]
        : []),
      "-e",
      `
        import { writeFileSync } from "node:fs"
        import { requestDaemonProbe } from "./packages/terminfo.dev/src/daemon-client.ts"
        const failure = await requestDaemonProbe(JSON.parse(process.env.TERMINFO_TEST_REGISTRATION)).then(
          () => { throw new Error("Expected requestDaemonProbe to reject") },
          (error) => error,
        )
        if (!(failure instanceof Error)) throw failure
        const { name, message, status, path, sha256, captureCommand } = failure
        writeFileSync(process.env.TERMINFO_TEST_FAILURE_RECEIPT, JSON.stringify({
          name, message, status, path, sha256, captureCommand,
        }))
      `,
    ],
    {
      cwd: join(import.meta.dirname, "../../.."),
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        TERMINFO_TEST_REGISTRATION: JSON.stringify(registration),
        TERMINFO_TEST_FAILURE_RECEIPT: receipt,
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  )
  const stderr: Buffer[] = []
  client.stderr.on("data", (chunk) => stderr.push(chunk))
  const [code] = await once(client, "close")
  expect(code, Buffer.concat(stderr).toString()).toBe(0)
  return JSON.parse(readFileSync(receipt, "utf8")) as {
    name: string
    message: string
    status?: number
    path?: string
    sha256?: string
    captureCommand?: unknown
  }
}

// #34018: an owned-app run carries the identity the composer handed it. Both directions matter:
// the handed id is used verbatim, and a malformed one refuses by name instead of minting a
// substitute — a silent mint here is exactly what made the composed pass refuse its own run.
it("carries a handed run id instead of minting one", () => {
  const handed = "0123456789abcdef0123456789abcdef"
  const run = createProbeRun(handed)
  try {
    expect(run.id).toBe(handed)
    expect(run.scriptPath).toBe(join(run.directory, "serve-" + handed + ".sh"))
    expect(lstatSync(run.directory).mode & 0o077).toBe(0)
  } finally {
    removeProbeRun(run)
  }
})

it("refuses a malformed handed run id by name and leaves nothing behind", () => {
  expect(() => createProbeRun("NOT-A-RUN-ID")).toThrow(/run id "NOT-A-RUN-ID" is not 32 lowercase hex characters/)
  // Direct local use still mints, unchanged: only a handed id is validated.
  const minted = createProbeRun()
  try {
    expect(minted.id).toMatch(/^[0-9a-f]{32}$/)
  } finally {
    removeProbeRun(minted)
  }
})

it("keeps the Darwin editor IPC path short despite a long per-user temporary directory", () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const longTemporaryDirectory = join(root, "darwin-per-user-cache-".repeat(3))
  mkdirSync(longTemporaryDirectory)
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!
  const previousTmpdir = process.env.TMPDIR
  let launch: ReturnType<typeof createProbeRun> | undefined
  try {
    Object.defineProperty(process, "platform", { value: "darwin" })
    process.env.TMPDIR = longTemporaryDirectory
    expect(tmpdir()).toBe(longTemporaryDirectory)
    launch = createProbeRun()
    // Cursor 3.25.9 derives this socket beneath user-data-dir; Darwin rejects long Unix socket paths.
    const socket = join(launch.directory, `cursor-${launch.id}`, "3.25-main.sock")
    expect(Buffer.byteLength(socket)).toBeLessThan(103)
    expect(launch.id).toMatch(/^[0-9a-f]{32}$/)
    // Ghostty's run file names the script unquoted, scoped to this run (#30518 D2).
    expect(launch.scriptPath).toBe(join(launch.directory, `serve-${launch.id}.sh`))
    expect(lstatSync(launch.directory).mode & 0o077).toBe(0)
  } finally {
    if (launch) removeProbeRun(launch)
    Object.defineProperty(process, "platform", platform)
    if (previousTmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTmpdir
  }
})

// Accepted: a collection keeps its measured identity and a private exclusive file; malformed source fails.
// Previous review-application tests did not verify source shape or private file permissions.
it("writes one immutable current capture and refuses a mismatched intended version", () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const run: CapturedRunDraft = {
    source: { kind: "live" },
    schemaVersion: 4,
    intendedSubject: { kind: "term", id: "kitty", version: "0.49.1" },
    runId: "1234567890abcdef1234567890abcdef",
    subject: {
      kind: "term",
      id: "kitty",
      version: "0.49.1",
      os: "macos",
      osVersion: "15",
      outerTerminal: null,
      mux: null,
      config: null,
      permissions: null,
    },
    identity: "unverified",
    suiteId: "abcdef123456",
    probeHash: "abcdef123456",
    sourceRevision: "a".repeat(40),
    measuredAt: "2026-09-28T00:00:00.000Z",
    origin: { kind: "collector" },
    rawReplies: { "device.primary-da": "\x1b[?62;4c" },
    assertions: [],
    screenshotRefs: [],
    results: collectorRun().results,
  }
  const dir = join(root, "runs")
  expect(() => saveDaemonProbeRun(run, dir, { kind: "term", id: "kitty", version: "0.48.0" })).toThrow(
    /Measured version/,
  )
  expect(() => saveDaemonProbeRun({ ...run, source: { kind: "live", extra: true } as never }, dir)).toThrow(
    /exactly.*kind: live/,
  )
  const path = saveDaemonProbeRun(run, dir, { kind: "term", id: "kitty", version: "0.49.1" })
  const saved = JSON.parse(readFileSync(path, "utf8")) as CapturedRunDraft
  expect(saved.rawReplies["device.primary-da"]).toBe("\x1b[?62;4c")
  expect(lstatSync(path).mode & 0o777).toBe(0o600)
  expect(() => saveDaemonProbeRun(run, dir, { kind: "term", id: "kitty", version: "0.49.1" })).toThrow()
})

it("selects only the launched run and tests /info before returning its token", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const daemonDir = join(root, "daemons")
  mkdirSync(daemonDir)
  const seen: string[] = []
  server = createServer((req, res) => {
    seen.push(req.url ?? "")
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ runId: "ours", pid: 222, terminal: "kitty", terminalVersion: "0.49.1" }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const token = "a".repeat(64)
  writeFileSync(
    join(daemonDir, "other.json"),
    JSON.stringify({
      runId: "other",
      pid: 111,
      port: address.port,
      token: "b".repeat(64),
      terminal: "kitty",
      terminalVersion: "0.49.1",
    }),
  )
  writeFileSync(
    join(daemonDir, "ours.json"),
    JSON.stringify({
      runId: "ours",
      pid: 222,
      port: address.port,
      token,
      terminal: "kitty",
      terminalVersion: "0.49.1",
    }),
  )
  const owned = await findOwnedDaemon("ours", daemonDir, "kitty", 100)
  expect(owned?.registration.pid).toBe(222)
  expect(owned?.registration.token).toBe(token)
  expect(owned?.filepath).toBe(join(daemonDir, "ours.json"))
  expect(seen).toEqual(["/info"])
})

it("refuses a wrong listener before sending the private token", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const daemonDir = join(root, "daemons")
  mkdirSync(daemonDir)
  server = createServer((_req, res) =>
    res.end(JSON.stringify({ runId: "other", pid: 222, terminal: "kitty", terminalVersion: "0.49.1" })),
  )
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  writeFileSync(
    join(daemonDir, "ours.json"),
    JSON.stringify({
      runId: "ours",
      pid: 222,
      port: address.port,
      token: "a".repeat(64),
      terminal: "kitty",
      terminalVersion: "0.49.1",
    }),
  )
  await expect(findOwnedDaemon("ours", daemonDir, "kitty", 100)).rejects.toThrow(/identity.*mismatch/i)
})

it("signals and removes only the owned registration, leaving a peer untouched", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const daemonDir = join(root, "daemons")
  mkdirSync(daemonDir)
  const own = join(daemonDir, "ours.json")
  const peer = join(daemonDir, "peer.json")
  server = createServer((_req, res) =>
    res.end(JSON.stringify({ runId: "ours", pid: 222, terminal: "kitty", terminalVersion: "0.49.1" })),
  )
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const registration = {
    runId: "ours",
    pid: 222,
    port: address.port,
    token: "a".repeat(64),
    terminal: "kitty",
    terminalVersion: "0.49.1",
  }
  writeFileSync(own, JSON.stringify(registration))
  writeFileSync(peer, JSON.stringify({ ...registration, runId: "peer", pid: 333 }))
  const signal = vi.spyOn(process, "kill").mockImplementation(() => true)
  await stopOwnedDaemon({ filepath: own, registration })
  expect(signal).toHaveBeenCalledExactlyOnceWith(222, "SIGTERM")
  expect(readdirSync(daemonDir)).toEqual(["peer.json"])
  expect((JSON.parse(readFileSync(peer, "utf8")) as { pid: number }).pid).toBe(333)
})

it("does not signal a PID when its listener no longer matches the owned run", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const daemonDir = join(root, "daemons")
  mkdirSync(daemonDir)
  server = createServer((_req, res) =>
    res.end(JSON.stringify({ runId: "another-run", pid: 222, terminal: "kitty", terminalVersion: "0.49.1" })),
  )
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const filepath = join(daemonDir, "ours.json")
  const registration = {
    runId: "ours",
    pid: 222,
    port: address.port,
    token: "a".repeat(64),
    terminal: "kitty",
    terminalVersion: "0.49.1",
  }
  writeFileSync(filepath, JSON.stringify(registration))
  const signal = vi.spyOn(process, "kill").mockImplementation(() => true)
  await expect(stopOwnedDaemon({ filepath, registration })).rejects.toThrow(/identity.*mismatch/i)
  expect(signal).not.toHaveBeenCalled()
  expect(readdirSync(daemonDir)).toEqual(["ours.json"])
})

it("does not disclose the bearer token to a listener with another run identity", async () => {
  const seen: Array<{ path: string; authorization: string | undefined }> = []
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? "", authorization: req.headers.authorization })
    res.end(JSON.stringify({ runId: "other", pid: 222, terminal: "kitty", terminalVersion: "0.49.1" }))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const registration = {
    runId: "ours",
    pid: 222,
    port: address.port,
    token: "a".repeat(64),
    terminal: "kitty",
    terminalVersion: "0.49.1",
  }
  await expect(requestDaemonProbe(registration)).rejects.toThrow(/identity.*mismatch/i)
  expect(seen).toEqual([{ path: "/info", authorization: undefined }])
})

// The Mac owner assertion must arrive before probing; existing token tests do
// not detect a client silently dropping the assertion and issuing an ordinary GET.
it("sends the attributed owner assertion only after verifying the private daemon", async () => {
  const owner = {
    asserter: "terminfo-admin" as const,
    launchRunId: "a".repeat(32),
    workerPid: 222,
    windowId: 791,
    tabTty: "/dev/ttys004",
    intendedVersion: "2.15",
  }
  const seen: Array<{ path: string; method: string; authorization: string | undefined; body: string }> = []
  server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      seen.push({
        path: req.url ?? "",
        method: req.method ?? "",
        authorization: req.headers.authorization,
        body: Buffer.concat(chunks).toString(),
      })
      res.end(JSON.stringify({ runId: owner.launchRunId, pid: 222, terminal: "terminal-app", terminalVersion: "2.15" }))
    })().catch((error: unknown) => res.destroy(error instanceof Error ? error : new Error(String(error))))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const registration = {
    runId: owner.launchRunId,
    pid: 222,
    port: address.port,
    token: "b".repeat(64),
    terminal: "terminal-app",
    terminalVersion: "2.15",
  }
  await requestDaemonProbe(registration, { terminalApp: owner })
  expect(seen.map(({ path, method }) => ({ path, method }))).toEqual([
    { path: "/info", method: "GET" },
    { path: "/probe", method: "POST" },
  ])
  expect(seen[0]?.authorization).toBeUndefined()
  expect(seen[1]?.authorization).toBe(`Bearer ${registration.token}`)
  expect(JSON.parse(seen[1]!.body)).toEqual({ terminalAppOwner: owner })
  expect(seen[1]!.body).not.toContain(registration.token)
  // AC1: ownership-only coverage misses a third selection argument silently dropped at transport.
  for (const ids of [[], ["device.primary-da"]]) {
    seen.length = 0
    await requestDaemonProbe(registration, { terminalApp: owner }, ids)
    expect(JSON.parse(seen[1]!.body)).toEqual({ terminalAppOwner: owner, ids })
    expect(seen[1]!.authorization).toBe(`Bearer ${registration.token}`)
  }
  seen.length = 0
  await requestDaemonProbe(registration, undefined, [])
  expect(seen[1]?.method).toBe("POST")
  expect(JSON.parse(seen[1]!.body)).toEqual({ ids: [] })
})

it("refuses the old boolean daemon payload instead of upgrading it to v2 observations", async () => {
  const legacy = new Response(
    JSON.stringify({
      terminal: "kitty",
      terminalVersion: "0.49.1",
      os: "macos",
      osVersion: "25.4",
      generated: "2026-09-28T00:00:00.000Z",
      results: { "device.primary-da": true },
    }),
  )
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  await expect(
    readRetainedDaemonProbeResponse(legacy, { directory: join(root, "http-responses"), receipt: trustedReceipt }),
  ).rejects.toThrow(/v2|schema|boolean/i)
})

// AC3: measured-capture tests cannot expose an initialized empty draft being forced into measured identity.
it("retains exact empty selection HTTP bytes as an unmeasured draft", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-empty-"))
  const draft = initializeRunDraft({
    source: { kind: "live" },
    runId: "empty-selection-fixture",
    sourceRevision: trustedReceipt.collectorRevision,
    manifest: trustedReceipt.manifest,
    intendedSubject: { kind: "term", id: "kitty" },
  })
  recordCollectorSelection(draft, [])
  recordCollectorAttempt(draft, { ids: [], result: "empty" })
  const raw = `${JSON.stringify(draft)}\r\n`
  const retained = await readRetainedDaemonProbeResponse(new Response(raw), {
    directory: join(root, "http-responses"),
    receipt: trustedReceipt,
  })
  expect(retained.kind).toBe("empty-selection")
  expect(retained.run).toEqual(draft)
  expect(readFileSync(retained.path, "utf8")).toBe(raw)
  expect(retained.sha256).toBe(createHash("sha256").update(raw).digest("hex"))
  expect(retained.run).not.toHaveProperty("subject")
  expect(retained.run).not.toHaveProperty("measuredAt")
  expect(retained.run.results.every((row) => row.status === "probe-todo" && row.attempt.scope === "none")).toBe(true)
})

it("retains exact daemon HTTP bytes and refuses invalid UTF-8 before parsing", async () => {
  const raw = `${JSON.stringify(collectorRun())}\r\n`
  const decoded = await readRawDaemonProbeResponse(new Response(raw), trustedReceipt)
  expect(decoded.raw).toBe(raw)
  expect(decoded.sha256).toBe(createHash("sha256").update(raw).digest("hex"))
  await expect(readRawDaemonProbeResponse(new Response(Buffer.from([0xff])), trustedReceipt)).rejects.toThrow(/UTF-8/i)
})

// The HTTP status must survive a body-read failure; the network custody cases below cannot
// produce a Fetch stream error without aborting before the response headers arrive.
it("preserves the failed HTTP status when its original body cannot be read", async () => {
  const registration = {
    runId: "a".repeat(32),
    pid: 222,
    port: 12345,
    token: "fixture-token",
    terminal: "kitty",
    terminalVersion: "0.49.1",
  }
  const cause = new Error("fixture body interrupted")
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(registration))
    .mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(cause)
          },
        }),
        { status: 502 },
      ),
    )
  const failure = await requestDaemonProbe(registration).catch((error: unknown) => error)
  expect(failure).toMatchObject({ status: 502, cause, message: expect.stringContaining("fixture body interrupted") })
  expect(failure).not.toHaveProperty("path")
  expect(failure).not.toHaveProperty("sha256")
})

// 33587 run 3: a collection that outlasts the bound said only "The operation timed out.", naming
// neither the daemon nor the bound, so its collection-error.json could not explain itself.
it("names the daemon port and the bound when a collection outlasts it", async () => {
  const registration = {
    runId: "a".repeat(32),
    pid: 222,
    port: 12345,
    token: "fixture-token",
    terminal: "kitty",
    terminalVersion: "0.49.1",
  }
  const cause = new DOMException("The operation timed out.", "TimeoutError")
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(registration)).mockRejectedValueOnce(cause)
  const failure = await requestDaemonProbe(registration).catch((error: unknown) => error)
  expect(failure).toMatchObject({
    name: "TimeoutError",
    message: expect.stringMatching(
      new RegExp(
        `^Daemon on port 12345 did not answer \\/probe within \\d+ ms, not the ${DAEMON_PROBE_TIMEOUT_MS / 60_000} min signal$`,
      ),
    ),
    cause,
  })
})

// 37678 (@cto 43a537ee): the client bound derives from the remote-run total wall (ssh + re-attach),
// and an AbortSignal TimeoutError firing during response.arrayBuffer() after #34753 streaming headers
// must surface TimeoutError with the same message — never DaemonStreamEnded.
it("37678 derives DAEMON_PROBE_TIMEOUT_MS from the remote-run total wall and preserves body TimeoutError", async () => {
  expect(DEFAULT_REMOTE_RUN_TOTAL_TIMEOUT_MS).toBe(DEFAULT_REMOTE_SSH_TIMEOUT_MS + DEFAULT_REMOTE_REATTACH_TIMEOUT_MS)
  expect(DAEMON_PROBE_TIMEOUT_MS).toBeGreaterThanOrEqual(DEFAULT_REMOTE_RUN_TOTAL_TIMEOUT_MS)

  const registration = {
    runId: "b".repeat(32),
    pid: 333,
    port: 59598,
    token: "fixture-token",
    terminal: "terminal-app",
    terminalVersion: "2.15",
  }
  const cause = new DOMException("The operation timed out.", "TimeoutError")
  const response = new Response(new ReadableStream())
  vi.spyOn(response, "arrayBuffer").mockRejectedValueOnce(cause)
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(registration)).mockResolvedValueOnce(response)

  const probeResponse = await requestDaemonProbe(registration)
  const failure = await readRawDaemonProbeResponse(probeResponse, trustedReceipt).catch((error: unknown) => error)
  expect(failure).toMatchObject({
    name: "TimeoutError",
    message: expect.stringMatching(
      new RegExp(
        `^Daemon on port 59598 did not answer \\/probe within \\d+ ms, not the ${DAEMON_PROBE_TIMEOUT_MS / 60_000} min signal$`,
      ),
    ),
    cause,
  })
})

// 34507 post-merge REVISE1 (@cto 1601): the shipped CLI starts this client under Node when Bun is absent
// (bin/terminfo.mjs shebang plus explicit Node start, engines node >=24). A blanket runtime rejection removed that
// public path before any /info or /probe request. 34753 replaced 34742's raised undici timers with a daemon that
// streams headers and a keepalive byte, so the proof has to run under real Node with stock timers: this child
// drives the public entry point against the daemon's real streaming owner and records when the first byte and the
// final body arrived.
it("34753 the Node path keeps stock timers because the daemon streams", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const fixture = join(import.meta.dirname, "fixtures", "node-probe-transport.mjs")
  // Under this runner a bare `node` resolves to Bun, whose undici shim has none of the timers under test, so the
  // child is a real Node binary from PATH by its resolved name rather than by argv[0] spelling.
  const nodeBin = (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "node"))
    .find((candidate) => existsSync(candidate) && /\/node(js-[^/]*)?$|nodejs-/.test(realpathSync(candidate)))
  if (nodeBin === undefined) throw new Error("34753: no Node binary on PATH; the Node probe path cannot be proven")
  // The child imports our TypeScript sources, whose specifiers are bundler-style and extensionless, so it
  // registers a resolution hook alongside type transform; both live in fixtures/ and never ship.
  const resolver = join(import.meta.dirname, "fixtures", "node-ts-resolve.mjs")
  const client = spawn(nodeBin, ["--experimental-transform-types", "--no-warnings", "--import", resolver, fixture], {
    cwd: join(import.meta.dirname, "../../.."),
    env: { ...process.env, HOME: root, USERPROFILE: root },
    stdio: ["ignore", "ignore", "pipe"],
  })
  const stderr: Buffer[] = []
  client.stderr.on("data", (chunk) => stderr.push(chunk))
  const [code] = await once(client, "exit")
  expect(code, Buffer.concat(stderr).toString()).toBe(0)
  const probe = JSON.parse(readFileSync(join(root, "node-probe.json"), "utf8")) as {
    bunMemberPresent: boolean
    status: number
    shortSignal: string
    firstByteMs: number
    settleMs: number
    leadingWhitespace: number
  }
  expect(probe).toMatchObject({
    bunMemberPresent: false,
    status: 200,
    body: { schemaVersion: 4, ok: true },
    shortSignal: "AbortError",
  })
  // Headers and the first keepalive byte arrive well before the collection ends; the body settles after it.
  expect(probe.firstByteMs).toBeLessThan(1000)
  expect(probe.settleMs).toBeGreaterThanOrEqual(1400)
  expect(probe.leadingWhitespace).toBeGreaterThan(0)
}, 60_000)

// 34799 (@dev/11 peer verdict 00e7cafa): once the run is admitted the daemon streams, so a collection that
// fails afterwards ends the body instead of answering 500. The reader must name which daemon ended it and
// where the daemon-side record lives, never pass up a bare "terminated".
it("34799 names the daemon, port and draft directory when an admitted body ends early", async () => {
  const runId = "9".repeat(32)
  const drafts = mkdtempSync(join(tmpdir(), "terminfo-probe-drafts-"))
  const previous = process.env.TERMINFO_CAPTURE_DIRECTORY
  process.env.TERMINFO_CAPTURE_DIRECTORY = drafts
  server = createServer((req, res) => {
    if (req.url === "/info") {
      res.end(JSON.stringify({ runId, pid: 222, terminal: "kitty", terminalVersion: "0.49.1" }))
      return
    }
    res.setHeader("Content-Type", "application/json")
    const stream = openProbeResponse(res, runId, 120)
    stream.admitted()
    setTimeout(() => res.destroy(new Error("census failed")), 120)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("failing probe server has no port")
  try {
    const response = await requestDaemonProbe({
      runId,
      pid: 222,
      port: address.port,
      token: "fixture-token",
      terminal: "kitty",
      terminalVersion: "0.49.1",
    })
    const failure = await readRetainedDaemonProbeResponse(response, {
      directory: join(drafts, "responses"),
      receipt: trustedReceipt,
    }).catch((error: unknown) => error)
    expect(failure).toMatchObject({
      name: "DaemonStreamEnded",
      message: expect.stringContaining(`Daemon on port ${address.port} ended the /probe body after admitting the run`),
    })
    expect((failure as Error).message).toContain(drafts)
    expect((failure as Error).message).toContain("daemon log")
  } finally {
    if (previous === undefined) delete process.env.TERMINFO_CAPTURE_DIRECTORY
    else process.env.TERMINFO_CAPTURE_DIRECTORY = previous
    server.closeAllConnections()
  }
}, 30_000)

// 34753: the daemon flushes headers and a keepalive byte once the run is admitted, so undici's stock 300 s header
// window never sees a silent socket. A daemon that answers nothing at all is therefore a fault to name, not a run
// to wait out: the mapping and the message are proven here, and the real 300 s window is covered by the stock-Node
// field run recorded on the issue rather than by a five-minute unit run.
it("34753 names a daemon that sends no byte as not streaming, never as the client timeout bound", async () => {
  expect(
    isHeadersTimeout(Object.assign(new Error("headers timeout"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } })),
  ).toBe(true)
  expect(isHeadersTimeout(Object.assign(new Error("headers timeout"), { code: "UND_ERR_HEADERS_TIMEOUT" }))).toBe(true)
  expect(isHeadersTimeout(new DOMException("The operation timed out.", "TimeoutError"))).toBe(false)
  expect(isHeadersTimeout(new Error("socket hang up"))).toBe(false)
  const fault = daemonNotStreamingError(4321, 300_004)
  expect(fault).toMatchObject({
    name: "DaemonNotStreaming",
    message: expect.stringMatching(
      new RegExp(
        `^Daemon on port 4321 sent no response byte within 300004 ms, before the ${DAEMON_PROBE_TIMEOUT_MS / 60_000} min signal: an admitted \\/probe flushes headers at once`,
      ),
    ),
  })
})

// 34753: the keepalive bytes are transport. They are stripped once at the retention boundary, so the strict reader
// and the retained hash both see exactly the payload the daemon meant to send.
it("34753 a streaming daemon's keepalive never reaches the parsed record", async () => {
  const runId = "e".repeat(32)
  const payload = JSON.stringify(collectorRun())
  server = createServer(async (req, res) => {
    if (req.url === "/info") {
      res.end(JSON.stringify({ runId, pid: 222, terminal: "kitty", terminalVersion: "0.49.1" }))
      return
    }
    res.setHeader("Content-Type", "application/json")
    const stream = openProbeResponse(res, runId, 120)
    try {
      stream.admitted()
      await new Promise((resolve) => setTimeout(resolve, 400))
      res.end(payload)
    } finally {
      stream.release()
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("streaming probe server has no port")
  try {
    const response = await requestDaemonProbe({
      runId,
      pid: 222,
      port: address.port,
      token: "fixture-token",
      terminal: "kitty",
      terminalVersion: "0.49.1",
    })
    expect(response.status).toBe(200)
    const decoded = await readRawDaemonProbeResponse(response, trustedReceipt)
    expect(decoded.kind).toBe("captured")
    expect(decoded.raw).toBe(payload)
  } finally {
    server.closeAllConnections()
  }
}, 30_000)

// A failed response is evidence, not a collected run record: invalid UTF-8 or malformed JSON must not discard its original bytes.
it.each([Buffer.from('{"error":"census failed"}\r\n'), Buffer.from("{malformed-json}\r\n"), Buffer.from([255, 0, 10])])(
  "retains failed daemon HTTP originals before rejecting collection (30412): %j",
  async (bytes) => {
    root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
    {
      const runId = "a".repeat(32)
      server = createServer((req, res) => {
        if (req.url === "/info") {
          res.end(JSON.stringify({ runId, pid: 222, terminal: "kitty", terminalVersion: "0.49.1" }))
        } else {
          res.statusCode = 500
          res.end(bytes)
        }
      })
      server.listen(0, "127.0.0.1")
      await once(server, "listening")
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("fixture did not bind")
      const requestFailure = () =>
        requestFailedProbeInFixtureHome(root!, {
          runId,
          pid: 222,
          port: address.port,
          token: "fixture-token",
          terminal: "kitty",
          terminalVersion: "0.49.1",
        })
      const failure = await requestFailure()
      const sha256 = createHash("sha256").update(bytes).digest("hex")
      const directory = join(root, ".terminfo-dev", "http-responses")
      const path = join(directory, sha256)
      expect(failure).toMatchObject({ status: 500, path, sha256 })
      expect(readFileSync(path)).toEqual(bytes)
      expect(lstatSync(directory).mode & 0o077).toBe(0)
      expect(lstatSync(path).mode & 0o077).toBe(0)
      // A failed custody write must not erase the HTTP status or claim that a receipt was written.
      chmodSync(directory, 0o755)
      const retentionFailure = await requestFailure()
      expect(retentionFailure).toMatchObject({
        status: 500,
        message: expect.stringContaining("cannot retain original response"),
      })
      expect(retentionFailure).not.toHaveProperty("path")
      expect(retentionFailure).not.toHaveProperty("sha256")
    }
  },
)

// The admin's second serialization cannot reconstruct the authenticated HTTP entity body.
it("retains authenticated exact response bytes before intended-version refusal", async () => {
  const privateRoot = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  root = privateRoot
  const privateDir = join(privateRoot, "http-responses")
  const token = "private-bearer-token"
  const run = collectorRun()
  const raw = `${JSON.stringify(run)}\r\n`
  const seen: Array<{ path: string; authorization: string | undefined }> = []
  server = createServer((req, res) => {
    seen.push({ path: req.url ?? "", authorization: req.headers.authorization })
    if (req.url === "/info") {
      res.end(JSON.stringify({ runId: run.runId, pid: 222, terminal: "kitty", terminalVersion: "0.49.1" }))
    } else res.end(raw)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const response = await requestDaemonProbe({
    runId: run.runId,
    pid: 222,
    port: address.port,
    token,
    terminal: "kitty",
    terminalVersion: "0.49.1",
  })
  const retained = await readRetainedDaemonProbeResponse(response, { directory: privateDir, receipt: trustedReceipt })
  const sha = createHash("sha256").update(raw).digest("hex")
  expect(seen).toEqual([
    { path: "/info", authorization: undefined },
    { path: "/probe", authorization: `Bearer ${token}` },
  ])
  expect(retained.sha256).toBe(sha)
  expect(retained.path).toBe(join(privateDir, sha))
  expect(readFileSync(retained.path, "utf8")).toBe(raw)
  const launch = createProbeRun()
  removeProbeRun(launch)
  expect(readFileSync(retained.path, "utf8")).toBe(raw)
  expect(readFileSync(retained.path, "utf8")).not.toContain(token)
  expect(lstatSync(privateDir).mode & 0o077).toBe(0)
  expect(lstatSync(retained.path).mode & 0o077).toBe(0)
  expect(retained.kind).toBe("captured")
  if (retained.kind !== "captured") throw new Error("Expected captured fixture")
  expect(retained.run.rawReplies["collector.httpResponseSha256"]).toBe(sha)
  expect(() =>
    saveDaemonProbeRun(retained.run, join(privateRoot, "runs"), { kind: "term", id: "kitty", version: "0.48.0" }),
  ).toThrow(/Measured version/)
  expect(readdirSync(privateRoot).sort()).toEqual(["http-responses"])
  await readRetainedDaemonProbeResponse(new Response(raw), { directory: privateDir, receipt: trustedReceipt })
  expect(readFileSync(retained.path, "utf8")).toBe(raw)
})

it("refuses permissive stores, symlinks and conflicting bytes before returning an enriched run", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const dir = join(root, "http-responses")
  mkdirSync(dir, { mode: 0o755 })
  const valid = `${JSON.stringify(collectorRun())}\r\n`
  await expect(
    readRetainedDaemonProbeResponse(new Response(valid), { directory: dir, receipt: trustedReceipt }),
  ).rejects.toThrow(/directory.*mode|private/i)
  expect(readdirSync(dir)).toEqual([])
  const decoded = await readRawDaemonProbeResponse(new Response(valid), trustedReceipt)
  chmodSync(dir, 0o700)
  const path = join(dir, decoded.sha256)
  symlinkSync(join(root, "missing"), path)
  await expect(
    readRetainedDaemonProbeResponse(new Response(valid), { directory: dir, receipt: trustedReceipt }),
  ).rejects.toThrow(/symbolic link|symlink/i)
  rmSync(path)
  writeFileSync(path, "wrong bytes", { mode: 0o600 })
  await expect(
    readRetainedDaemonProbeResponse(new Response(valid), { directory: dir, receipt: trustedReceipt }),
  ).rejects.toThrow(/different bytes/)
  writeFileSync(path, valid)
  chmodSync(path, 0o644)
  await expect(
    readRetainedDaemonProbeResponse(new Response(valid), { directory: dir, receipt: trustedReceipt }),
  ).rejects.toThrow(/private ordinary file/)

  const publicDir = join(root, "public")
  mkdirSync(publicDir)
  const linkedConfig = join(root, "linked-config")
  symlinkSync(publicDir, linkedConfig)
  await expect(
    readRetainedDaemonProbeResponse(new Response(valid), {
      directory: join(linkedConfig, "http-responses"),
      receipt: trustedReceipt,
    }),
  ).rejects.toThrow(/symbolic link/)
  expect(existsSync(join(publicDir, "http-responses"))).toBe(false)
})

it("sends the process owner as processOwner, refused when it names another daemon run or pid", async () => {
  const owner = {
    asserter: "terminfo-admin" as const,
    launchRunId: "c".repeat(32),
    workerPid: 222,
    provider: "kitty" as const,
    ownerPid: 900,
    executablePath: "/Applications/kitty.app/Contents/MacOS/kitty",
    basis: { kind: "marker" as const, marker: { flag: "--instance-group", value: `terminfo-${"c".repeat(32)}` } },
    tty: "/dev/ttys004",
    intendedVersion: "0.44.0",
  }
  const seen: Array<{ path: string; method: string; body: string }> = []
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      seen.push({ path: req.url ?? "", method: req.method ?? "", body: Buffer.concat(chunks).toString() })
      res.end(JSON.stringify({ runId: owner.launchRunId, pid: 222, terminal: "kitty", terminalVersion: "0.44.0" }))
    })().catch((error: unknown) => res.destroy(error instanceof Error ? error : new Error(String(error))))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const registration = {
    runId: owner.launchRunId,
    pid: 222,
    port: address.port,
    token: "b".repeat(64),
    terminal: "kitty",
    terminalVersion: "0.44.0",
  }
  try {
    await requestDaemonProbe(registration, { process: owner })
    expect(seen.map(({ path, method }) => ({ path, method }))).toEqual([
      { path: "/info", method: "GET" },
      { path: "/probe", method: "POST" },
    ])
    expect(JSON.parse(seen[1]!.body)).toEqual({ processOwner: owner })

    await expect(requestDaemonProbe({ ...registration, runId: "e".repeat(32) }, { process: owner })).rejects.toThrow(
      /kitty owner assertion differs from the selected daemon/,
    )
    await expect(requestDaemonProbe({ ...registration, pid: 223 }, { process: owner })).rejects.toThrow(
      /kitty owner assertion differs from the selected daemon/,
    )
  } finally {
    server.close()
  }
})

// Accepted: pending results are retained unchanged and private writes remain exclusive.
// The removed review-application tests did not prove this ordinary collection path.
it("retains pending results without review snapshots", () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const run = collectorRun()
  run.results[0]!.tests = [
    { id: "review", status: "probe-todo", attempt: { scope: "none" }, reason: "Required context review pending" },
  ]
  const path = saveDaemonProbeRun(run, root)
  const saved = JSON.parse(readFileSync(path, "utf8")) as CapturedRunDraft
  expect(saved.results[0]!.tests[0]!.status).toBe("probe-todo")
  expect(
    Object.keys(saved.rawReplies).some(
      (key) => key.startsWith("collector.review.") || key.startsWith("collector.capture."),
    ),
  ).toBe(false)
  expect(() => saveDaemonProbeRun(run, root!)).toThrow()
})

// #34527: capture preflight missing executable must surface as a named refusal carrying the executable,
// the searched PATH, and "nothing measured" (plus captureCommand), never an opaque HTTP 500 envelope.
it("34527 surfaces a named preflight missing-executable refusal with searched PATH and nothing measured", async () => {
  root = mkdtempSync(join(tmpdir(), "terminfo-owned-"))
  const runId = "f".repeat(32)
  const refusalPayload = {
    name: "CapturePreflightMissingExecutable",
    error: 'Capture preflight missing executable "magick" in PATH "/usr/bin:/bin"; nothing measured',
    captureCommand: {
      file: "magick",
      args: ["-version"],
      searchedPath: "/usr/bin:/bin",
      nothingMeasured: true,
      stdoutBase64: "",
      stderrBase64: "",
      code: "ENOENT",
      signal: null,
      killed: false,
    },
  }
  server = createServer((req, res) => {
    if (req.url === "/info") {
      res.end(JSON.stringify({ runId, pid: 222, terminal: "terminal-app", terminalVersion: "2.15" }))
      return
    }
    res.statusCode = 500
    res.end(JSON.stringify(refusalPayload))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("fixture did not bind")
  const failure = await requestFailedProbeInFixtureHome(root, {
    runId,
    pid: 222,
    port: address.port,
    token: "fixture-token",
    terminal: "terminal-app",
    terminalVersion: "2.15",
  })
  expect(failure.name).toBe("CapturePreflightMissingExecutable")
  expect(failure.message).toContain('"magick"')
  expect(failure.message).toContain('"/usr/bin:/bin"')
  expect(failure.message).toContain("nothing measured")
  expect(failure.message).not.toContain("HTTP 500")
  expect(failure.captureCommand).toEqual(refusalPayload.captureCommand)
  const bytes = Buffer.from(JSON.stringify(refusalPayload))
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const retainedPath = join(root, ".terminfo-dev", "http-responses", sha256)
  expect(failure).toMatchObject({ status: 500, path: retainedPath, sha256 })
  expect(readFileSync(retainedPath)).toEqual(bytes)
})
