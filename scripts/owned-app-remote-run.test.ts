/**
 * @failure An owned-app run started on a remote host is credited without proving exact source, the
 *   resource bytes it ran against, the host it ran on, or that the bytes returned are the bytes the
 *   host measured — or the transport silently accepts a stage it cannot vouch for, drops its ssh
 *   pinning on a transfer, or hands the host an argv the collector never composed.
 * @level l1 — runs the real driver against owned temporary trees and PATH shims for ssh/rsync.
 * @consumer scripts/owned-app-remote-run.ts and the local-owned-app branch of release1-collection.
 * @reach fs-walk <fixture-only: one owned temporary fixture tree per test>
 * @reach fs-walk scripts/**
 * @testonly none
 * @source-grep artifact equality, not source semantics: the fixture stages the identity script
 *   (scripts/owned-host-identity.ts) as the remote's own file, and the test compares the emitted
 *   sampler with those source bytes so a transport that rewrites or drops the payload cannot pass;
 *   the other reads are transport receipts hashed against their recorded sha256.
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { parseRsyncStats } from "./owned-app-remote-run.ts"

const driver = fileURLToPath(new URL("./owned-app-remote-run.ts", import.meta.url))
const identityScript = fileURLToPath(new URL("./owned-host-identity.ts", import.meta.url))

let root: string
let source: string
let shims: string
let stage: string
let output: string
let knownHosts: string
let sshLog: string
let rsyncLog: string
let revision: string

function executable(path: string, body: string): void {
  writeFileSync(path, body, { mode: 0o755 })
  chmodSync(path, 0o755)
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`)
  return result.stdout.trim()
}

function fixture(): void {
  root = mkdtempSync(join(tmpdir(), "owned-app-transport-"))
  // A standalone Terminfo checkout, two levels under the owned root: the old monorepo reach
  // `<checkout>/../..` lands on this root, which holds no bun.lock, so a transport that still reads
  // above its checkout fails here instead of finding a stray superproject file.
  source = join(root, "local", "terminfo")
  shims = join(root, "shims")
  stage = join(root, "remote", "stage")
  output = join(root, "out")
  knownHosts = join(root, "known_hosts")
  sshLog = join(root, "ssh.log")
  rsyncLog = join(root, "rsync.log")
  mkdirSync(source, { recursive: true })
  mkdirSync(shims, { recursive: true })
  mkdirSync(output, { recursive: true })

  // Tracked, as in the real repository: the root manifest, lock and tsconfig arrive in the bundle.
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify(
      {
        name: "terminfo.dev-root",
        private: true,
        type: "module",
        workspaces: ["packages/*"],
        dependencies: { lockdep: "file:vendor/lockdep-1.tgz" },
      },
      null,
      2,
    ),
  )
  // #44981: a REAL lock, because the driver now matches the staged install trees to it with a frozen
  // install before staging, and must find nothing to do here. The dependency is a packed local package
  // so the fixture stays offline. The hand-built node_modules below is extraneous to this lock; bun
  // leaves extraneous entries in place (measured on 1.4.5).
  mkdirSync(join(source, "vendor", "lockdep"), { recursive: true })
  writeFileSync(
    join(source, "vendor", "lockdep", "package.json"),
    `${JSON.stringify({ name: "lockdep", version: "1.0.0" }, null, 2)}\n`,
  )
  const packed = spawnSync(
    "tar",
    ["czf", join(source, "vendor", "lockdep-1.tgz"), "-C", join(source, "vendor", "lockdep"), "."],
    { encoding: "utf8" },
  )
  if (packed.status !== 0) throw new Error(`fixture tar: ${packed.stderr ?? ""}`)
  const locked = spawnSync(process.execPath, ["install"], { cwd: source, encoding: "utf8" })
  if (locked.status !== 0) throw new Error(`fixture bun install: ${locked.stderr ?? ""}`)
  writeFileSync(join(source, "tsconfig.json"), "fixture tsconfig.json\n")
  writeFileSync(join(source, ".gitignore"), "node_modules/\npackages/*/dist/\n")
  mkdirSync(join(source, "packages", "admin", "src"), { recursive: true })
  writeFileSync(join(source, "packages", "admin", "src", "index.ts"), "export const probe = 'fixture'\n")
  mkdirSync(join(source, "packages", "run-parser"), { recursive: true })
  writeFileSync(join(source, "packages", "run-parser", "index.ts"), "export const parser = 'fixture'\n")
  mkdirSync(join(source, "packages", "terminfo.dev", "src"), { recursive: true })
  writeFileSync(
    join(source, "packages", "terminfo.dev", "src", "disposable-receipt.ts"),
    "export function sampleOwnedHostIdentity(os: string): Record<string, string> {\n" +
      "  return { os, machineIdSha256: 'aaaa', productUuidSha256: 'bbbb', bootIdSha256: 'cccc' }\n}\n",
  )
  // The real tracked sampler, so the stand-in host runs the very file the driver names.
  mkdirSync(join(source, "scripts"), { recursive: true })
  writeFileSync(join(source, "scripts", "owned-host-identity.ts"), readFileSync(identityScript))
  // A tracked directory outside packages/ that an install-tree link reaches: the host resolves it
  // through the checkout, never through a separate copy.
  mkdirSync(join(source, "extra", "pkg"), { recursive: true })
  writeFileSync(join(source, "extra", "pkg", "index.ts"), "export const extra = 'fixture'\n")
  git(source, "init", "-q", "-b", "main")
  git(source, "config", "user.email", "fixture@example.invalid")
  git(source, "config", "user.name", "fixture")
  git(source, "add", "-A")
  git(source, "commit", "-q", "-m", "fixture source")
  revision = git(source, "rev-parse", "HEAD")

  // The ignored install tree: silvery from npm, and workspace links into the checkout.
  mkdirSync(join(source, "node_modules", "silvery"), { recursive: true })
  writeFileSync(join(source, "node_modules", "silvery", "index.ts"), "export const silvery = 'fixture'\n")
  mkdirSync(join(source, "node_modules", "@terminfo"), { recursive: true })
  symlinkSync(join("..", "..", "packages", "run-parser"), join(source, "node_modules", "@terminfo", "run-parser"))
  symlinkSync(join("..", "..", "extra", "pkg"), join(source, "node_modules", "@terminfo", "extra"))

  writeFileSync(knownHosts, "fixture.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZpeHR1cmVrZXk=\n")

  // The ssh shim records the argv the driver actually spawned, drops the options it cannot honour
  // in-process, and reports the key it "negotiated" on its verbose rail.
  executable(
    join(shims, "ssh"),
    [
      "#!/bin/sh",
      // #41594: the driver hands the host `/bin/sh -c '<script>'`. The log records that as `/bin/sh`, `-c` and the
      // script as /bin/sh receives it, unquoted the way the host's shell unquotes it, so a spawn reads as its script.
      'last=""; for a in "$@"; do last="$a"; done',
      'logged="$last"',
      'case "$last" in "/bin/sh -c "*) logged="$(eval "set -- $last"; printf \'/bin/sh\\t-c\\t%s\' "$3")" ;; esac',
      '{ printf \'SSH\'; i=0; for a in "$@"; do i=$((i+1)); [ "$i" -eq "$#" ] && a="$logged"; printf \'\\t%s\' "$(printf \'%s\' "$a" | tr \'\\n\' \' \')"; done; printf \'\\n\'; } >> "${SHIM_SSH_LOG:-/dev/null}"',
      "if [ \"${SHIM_SSH_UNTRUSTED:-}\" = 1 ]; then echo 'Host key verification failed.' >&2; exit 255; fi",
      "verbose=0",
      'for a in "$@"; do [ "$a" = "-v" ] && verbose=1; done',
      'while [ "$1" = "-o" ] || [ "$1" = "-F" ] || [ "$1" = "-l" ]; do shift 2; done',
      'while [ "$1" = "-v" ]; do shift; done',
      '[ "$1" = "--" ] && shift',
      "shift",
      '[ -n "${SHIM_SSH_SLEEP:-}" ] && sleep "$SHIM_SSH_SLEEP"',
      'command="$*"',
      'if [ -n "${SHIM_SSH_SLEEP_ON:-}" ]; then case "$command" in *"$SHIM_SSH_SLEEP_ON"*) sleep 5 ;; esac; fi',
      'if [ "${SHIM_STAGE_CHECKOUT_FAIL:-}" = 1 ]; then',
      '  case "$command" in *"checkout --detach"*) echo "fatal: reference is not a tree: deadbeef" >&2; exit 128 ;; esac',
      "fi",
      '[ "$verbose" = 1 ] && [ "${SHIM_SSH_TWO_KEYS:-}" = 1 ] && echo \'debug1: Server host key: ssh-ed25519 SHA256:fixtureJumpHost\' >&2',
      "[ \"$verbose\" = 1 ] && echo 'debug1: Server host key: ssh-ed25519 SHA256:fixtureNegotiated' >&2",
      // #34834: a real ssh death leaves the remote command running. Here the shim dies with its ssh
      // but the command it started does not, so a re-attach is proven against a probe still running.
      'if [ "${SHIM_SSH_LEAVE_REMOTE:-}" = 1 ]; then case "$command" in *probe*) /bin/sh -c "$command" & wait $!; exit $? ;; esac; fi',
      // #41594: ssh hands the command string to the host's LOGIN shell. SHIM_SSH_LOGIN_SHELL stands in for one that is
      // not POSIX sh, as a macOS host's zsh is (nomatch on: an unmatched glob is an error, not the pattern itself).
      'if [ -n "${SHIM_SSH_LOGIN_SHELL:-}" ]; then HOME="${SHIM_SSH_HOME:-$HOME}" exec "$SHIM_SSH_LOGIN_SHELL" -f -o nomatch -c "$command"; fi',
      'HOME="${SHIM_SSH_HOME:-$HOME}" exec /bin/sh -c "$command"',
    ].join("\n"),
  )
  executable(
    join(shims, "rsync"),
    [
      "#!/bin/sh",
      'REAL_RSYNC="${REAL_RSYNC:-/usr/bin/rsync}"',
      'if [ "$1" = "--server" ]; then exec "$REAL_RSYNC" "$@"; fi',
      "{ printf 'RSYNC'; for a in \"$@\"; do printf '\\t%s' \"$a\"; done; printf '\\n'; } >> \"${SHIM_RSYNC_LOG:-/dev/null}\"",
      "set -e",
      'prev=""',
      'src=""',
      'dest=""',
      'for a in "$@"; do',
      '  if [ "$prev" = "-e" ]; then prev=""; continue; fi',
      '  case "$a" in',
      "    -a|--delete|-v|--) ;;",
      '    -e) prev="-e" ;;',
      "    --exclude=*) ;;",
      "    -*) ;;",
      '    *) src="$dest"; dest="$a" ;;',
      "  esac",
      "done",
      'case "$src" in *:*) src="${src#*:}" ;; esac',
      'case "$dest" in *:*) dest="${dest#*:}" ;; esac',
      '[ -n "${SHIM_RSYNC_SLEEP:-}" ] && sleep "$SHIM_RSYNC_SLEEP"',
      'if [ "${SHIM_RSYNC_SKIP_BACK:-}" = 1 ]; then case "$src" in *remote/*) exit 0 ;; esac; fi',
      'if [ "${SHIM_RSYNC_SKIP_ROOT_MODULES:-}" = 1 ]; then case "$src" in */terminfo/node_modules/) exit 0 ;; esac; fi',
      'if [ "${SHIM_RSYNC_SKIP_PACKAGE_MODULES:-}" = 1 ]; then case "$src" in */packages/*/node_modules/) exit 0 ;; esac; fi',
      '"$REAL_RSYNC" "$@"',
      'if [ "${SHIM_RSYNC_TAMPER:-}" = 1 ]; then case "$dest" in */source/node_modules/) printf \'tampered\' >> "$dest/silvery/index.ts" ;; esac; fi',
      'if [ "${SHIM_RSYNC_TAMPER_RECEIPT:-}" = 1 ]; then case "$dest" in */transport/) printf \' \' >> "$dest/transport-receipt.json" ;; esac; fi',
      'if [ "${SHIM_RSYNC_TAMPER_NESTED:-}" = 1 ]; then case "$dest" in */transport/) printf \'tampered\' >> "$dest/nested/extra.log" ;; esac; fi',
      'if [ "${SHIM_RSYNC_TAMPER_ROOT_LINK:-}" = 1 ]; then case "$dest" in */source/node_modules/) ln -sfn ../.. "$dest/@terminfo/run-parser" ;; esac; fi',
    ].join("\n"),
  )
  executable(
    join(shims, "bun"),
    [
      "#!/bin/sh",
      // #45040: a probe that outlives the ssh wall keeps its own stdout pipe dead; a real one survives it the
      // way #34834 describes, so this stand-in must not die of SIGPIPE on its final line.
      'trap "" PIPE',
      'if [ "$1" = "--version" ] || [ "$1" = "--eval" ]; then exec "$REAL_BUN" "$@"; fi',
      'case "$*" in',
      '  *owned-host-identity.ts*) exec "$REAL_BUN" "$@" ;;',
      "  *) out=''",
      '     [ -n "${SHIM_PROBE_SLEEP:-}" ] && sleep "$SHIM_PROBE_SLEEP"',
      '     while [ $# -gt 0 ]; do case "$1" in --output) shift; out="$1" ;; esac; shift; done',
      '     mkdir -p "$out/nested"',
      '     [ "${SHIM_PROBE_CLOBBER_MARKER:-}" = 1 ] && printf \'not ours\\n\' > "$out/../../.owned-app-transport-stage"',
      '     if [ "${SHIM_PROBE_LOCK:-}" = 1 ]; then mkdir -p "$out/../locked"; printf \'cannot be unlinked\\n\' > "$out/../locked/held.txt"; chmod 555 "$out/../locked"; fi',
      '     printf \'{\"target\":{\"id\":\"kitty\"}}\\n\' > "$out/kitty-1.0-macos-run1.json"',
      "     printf 'fixture nested output\\n' > \"$out/nested/extra.log\"",
      "     echo 'fixture probe stdout' || true",
      '     if [ -n "${SHIM_PROBE_EXIT:-}" ]; then exit "$SHIM_PROBE_EXIT"; fi ;;',
      "esac",
    ].join("\n"),
  )
  // The kitty the producer launches lives at a fixed path, off PATH; a decoy on PATH proves the
  // receipt records the launched one, not whichever kitty a lookup finds first.
  mkdirSync(join(root, "app"), { recursive: true })
  executable(join(root, "app", "kitty"), "#!/bin/sh\necho 'kitty 0.49.1'\n")
  executable(join(shims, "kitty"), "#!/bin/sh\necho 'kitty 0.0.0-decoy'\n")
}

/** #34018: the composer hands the run identity down; the driver never mints one. */
const RUN_ID = "0123456789abcdef0123456789abcdef"

function run(
  extraEnv: Record<string, string> = {},
  extraArgs: string[] = [],
  argv: string[] = ["bun", "packages/admin/src/index.ts", "probe", "app", "kitty"],
  context = "kitty",
  stageArgument: string | null = stage,
  runId = RUN_ID,
) {
  const env = {
    ...process.env,
    PATH: `${shims}:/usr/bin:/bin`,
    OWNED_APP_TRANSPORT_SOURCE_ROOT: source,
    OWNED_APP_TRANSPORT_KITTY_PATH: join(root, "app", "kitty"),
    SHIM_SSH_LOG: sshLog,
    SHIM_RSYNC_LOG: rsyncLog,
    REAL_RSYNC: "/usr/bin/rsync",
    REAL_BUN: process.execPath,
    ...extraEnv,
  }
  rmSync(join(output, "transport"), { recursive: true, force: true })
  const result = spawnSync(
    process.execPath,
    [
      driver,
      "--transport",
      "ssh:fixture@fixture.invalid",
      ...(stageArgument === null ? [] : ["--stage", stageArgument]),
      "--output",
      output,
      "--source-revision",
      revision,
      "--context",
      context,
      "--run-id",
      runId,
      "--known-hosts",
      knownHosts,
      ...extraArgs,
      "--",
      ...argv,
    ],
    { encoding: "utf8", env },
  )
  return result
}

function runCleanup(
  extraArgs: string[] = [],
  stageArgument: string | null = stage,
  extraEnv: Record<string, string> = {},
) {
  const env = {
    ...process.env,
    PATH: `${shims}:/usr/bin:/bin`,
    OWNED_APP_TRANSPORT_SOURCE_ROOT: source,
    OWNED_APP_TRANSPORT_KITTY_PATH: join(root, "app", "kitty"),
    SHIM_SSH_LOG: sshLog,
    SHIM_RSYNC_LOG: rsyncLog,
    REAL_RSYNC: "/usr/bin/rsync",
    REAL_BUN: process.execPath,
    ...extraEnv,
  }
  return spawnSync(
    process.execPath,
    [
      driver,
      "--transport",
      "ssh:fixture@fixture.invalid",
      ...(stageArgument === null ? [] : ["--stage", stageArgument]),
      "--known-hosts",
      knownHosts,
      ...extraArgs,
    ],
    { encoding: "utf8", env },
  )
}

/** The pinned ssh options, in order, exactly as every ssh spawn and rsync -e must carry them. */
function pinned(hosts: string): string[] {
  return [
    "-F",
    "/dev/null",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    `UserKnownHostsFile=${hosts}`,
    "-o",
    "GlobalKnownHostsFile=/dev/null",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=4",
  ]
}

function proof(result: ReturnType<typeof run>) {
  const line = result.stdout.trim().split("\n").at(-1) ?? ""
  return JSON.parse(line) as Record<string, unknown>
}

function lines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean) : []
}

beforeEach(() => {
  fixture()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("owned-app ssh transport", () => {
  // #34018: the run identity belongs to the composer. The driver must carry it, never mint one —
  // a fresh mint on the host is exactly what made the composed pass refuse the run it collected.
  it("requires the composer's run id and refuses by name when it is absent or malformed", () => {
    const absent = spawnSync(
      process.execPath,
      [
        driver,
        "--transport",
        "ssh:fixture@fixture.invalid",
        "--output",
        output,
        "--source-revision",
        revision,
        "--context",
        "kitty",
        "--known-hosts",
        knownHosts,
        "--",
        "bun",
        "packages/admin/src/index.ts",
        "probe",
        "app",
        "kitty",
      ],
      { encoding: "utf8" },
    )
    expect(absent.status).toBe(2)
    expect(absent.stderr).toMatch(/--run-id/)

    const malformed = run({}, ["--run-id", "NOT-HEX"])
    expect(malformed.status).not.toBe(0)
    expect(malformed.stderr).toMatch(/invalid run id: run id "NOT-HEX" is not 32 lowercase hex characters/)
  }, 60_000)

  it("carries the handed run id in the explicit remote command, before the output directory", () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const lines = readFileSync(sshLog, "utf8").split("\n")
    const probe = lines.find((line) => line.includes("--run-id"))
    expect(probe).toBeDefined()
    // It travels as argv on the shell line the driver names, never through ssh environment forwarding:
    // no ssh option forwards an environment variable, so the only way it can be here is as text.
    // The driver shell-quotes every argv token, so the id carries its quotes on the remote line.
    const flag = "--run-id '" + RUN_ID + "'"
    expect(probe).toContain(flag)
    expect(probe!.indexOf("--run-id")).toBeLessThan(probe!.indexOf("--output"))
    expect(probe).toContain("probe")
    expect(probe).toContain("app")
  }, 60_000)

  // #30723: the Mac input helper is signed with the certificate this names; the remote probe sees only
  // what the command line carries, so an owned macOS run without it refused input on every collection.
  it("carries the Mac input signing identity on the remote probe line, and refuses a malformed one", () => {
    const fingerprint = "31ECEF5BDECA0261F29C6A85FF25D994E50E0B84"
    const signed = run({ TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY: fingerprint })
    expect(signed.status, signed.stderr).toBe(0)
    const probe = readFileSync(sshLog, "utf8")
      .split("\n")
      .find((line) => line.includes("--run-id"))
    expect(probe).toContain(`TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY=${fingerprint} `)

    writeFileSync(sshLog, "")
    const argv = ["bun", "packages/admin/src/index.ts", "probe", "app", "kitty"]
    const unsigned = run({ TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY: "" }, [], argv, "kitty", stage, "1".repeat(32))
    expect(unsigned.status, unsigned.stderr).toBe(0)
    expect(readFileSync(sshLog, "utf8")).not.toContain("TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY")

    const malformed = run(
      { TERMINFO_DARWIN_INPUT_SIGNING_IDENTITY: "Terminfo Owned Input Helper" },
      [],
      argv,
      "kitty",
      stage,
      "2".repeat(32),
    )
    expect(malformed.status).not.toBe(0)
    expect(malformed.stderr).toMatch(/must be a 40-hex certificate SHA-1 fingerprint/)
  }, 120_000)

  // Real staging and receipt subprocesses exceeded the 5 s default under fleet load (7.04 s).
  it("stages portable resource modes without source-host privilege bits", () => {
    const resources = join(source, "node_modules", "portable-modes")
    mkdirSync(resources)
    writeFileSync(join(resources, "executable"), "#!/bin/sh\nprintf 'resource bytes\\n'\n")
    writeFileSync(join(resources, "data"), "unchanged data\n")
    symlinkSync("executable", join(resources, "link"))
    chmodSync(resources, 0o2755)
    chmodSync(join(resources, "executable"), 0o6755)
    chmodSync(join(resources, "data"), 0o644)

    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const staged = join(stage, "source", "node_modules", "portable-modes")
    expect(statSync(staged).mode & 0o7777).toBe(0o755)
    expect(statSync(join(staged, "executable")).mode & 0o7777).toBe(0o755)
    expect(statSync(join(staged, "data")).mode & 0o7777).toBe(0o644)
    expect(readFileSync(join(staged, "executable"))).toEqual(readFileSync(join(resources, "executable")))
    expect(readFileSync(join(staged, "data"))).toEqual(readFileSync(join(resources, "data")))
    expect(readlinkSync(join(staged, "link"))).toBe("executable")
    expect(readFileSync(join(staged, "link"))).toEqual(readFileSync(join(resources, "executable")))
    expect(statSync(resources).mode & 0o7777).toBe(0o2755)
    expect(statSync(join(resources, "executable")).mode & 0o7777).toBe(0o6755)
  }, 10_000)

  it("stages exact source, runs the identical argv on the host, and proves the returned bytes", () => {
    const result = run()
    expect(result.stderr).toBe("")
    expect(result.status, result.stderr).toBe(0)
    const recorded = proof(result)
    expect(recorded).toMatchObject({
      runner: "ssh:fixture@fixture.invalid",
      hostKeyFingerprint: "SHA256:fixtureNegotiated",
    })
    expect(recorded.resourceManifestSha256).toMatch(/^[a-f0-9]{64}$/)

    const transport = join(output, "transport")
    const receipt = JSON.parse(readFileSync(join(transport, "transport-receipt.json"), "utf8")) as {
      kind: string
      grants: string
      sourceRevision: string
      identity: Record<string, string>
      hostKey: { algorithm: string; fingerprint: string }
      host: { hostname: string }
      output: { files: Array<{ path: string; sha256: string }> }
      hostKeyFingerprint: string
    }
    expect(receipt.kind).toBe("owned-app-transport")
    expect(receipt.grants).toBe("nothing")
    expect(receipt.sourceRevision).toBe(revision)
    expect(receipt.hostKey).toEqual({ algorithm: "ssh-ed25519", fingerprint: "SHA256:fixtureNegotiated" })
    expect(receipt.identity).toMatchObject({ machineIdSha256: "aaaa", productUuidSha256: "bbbb" })
    expect(receipt.host.hostname).not.toBe("")
    expect(readFileSync(join(transport, "launcher.stdout.log"), "utf8")).toContain("fixture probe stdout")
    expect(git(join(stage, "source"), "rev-parse", "HEAD")).toBe(revision)
    expect(existsSync(stage)).toBe(true)

    // The probe reaches the host as ONE bun: the runtime token is replaced, never prefixed twice.
    const sshSpawns = lines(sshLog)
    const probeSpawn = sshSpawns.find((spawn) => spawn.includes("packages/admin/src/index.ts"))
    expect(probeSpawn).toBeDefined()
    expect(probeSpawn).not.toMatch(/'bun'/)
    expect(probeSpawn).toContain(join(shims, "bun"))

    // The producer's own filename contract is carried: the driver never renames or demands a name.
    expect(receipt.output.files.map((file) => file.path)).toContain("kitty-1.0-macos-run1.json")
    // #45070: the launcher's exact argv travels beside the run, and is not mistaken for the run JSON.
    expect(receipt.output.files.map((file) => file.path)).toContain("probe-argv.json")
    expect(JSON.parse(readFileSync(join(transport, "probe-argv.json"), "utf8"))).toMatchObject({
      argv: expect.arrayContaining(["packages/admin/src/index.ts", "probe", "app", "kitty"]),
    })
    // Every returned file is hashed, not just the ones at depth 1.
    expect(receipt.output.files).toHaveLength(3)
    for (const file of receipt.output.files) {
      const bytes = readFileSync(join(transport, file.path))
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256)
    }
  }, 60_000)

  it.each([false, true])(
    "retains large rsync diagnostics without a pipe-buffer abort (failure=%s)",
    (failure) => {
      // Real child output must exceed spawnSync's pipe cap; small shim errors miss the staging bug.
      const shim = join(shims, "rsync")
      const emit = `"$REAL_BUN" -e 'process.stdout.write("large-output-start\\n" + "o".repeat(1200000) + "\\nlarge-output-end\\n"); process.stderr.write("large-error-start\\n" + "e".repeat(1200000) + "\\nlarge-error-end\\n")'`
      writeFileSync(
        shim,
        readFileSync(shim, "utf8").replace(
          '\n"$REAL_RSYNC" "$@"\n',
          `\n${emit}\n${failure ? "exit 23" : '"$REAL_RSYNC" "$@"'}\n`,
        ),
      )
      const result = run()
      if (failure) {
        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain("rsync incomplete")
        expect(result.stderr).toContain("exited 23")
        const path = /diagnostics: ([^\n]+)/.exec(result.stderr)?.[1]
        expect(path, result.stderr).toBeTruthy()
        const diagnostics = readFileSync(path!, "utf8")
        expect(diagnostics).toContain("large-output-start\n" + "o".repeat(1200000) + "\nlarge-output-end\n")
        expect(diagnostics).toContain("large-error-start\n" + "e".repeat(1200000) + "\nlarge-error-end\n")
      } else {
        expect(result.status, result.stderr).toBe(0)
        expect(existsSync(join(output, "transport", "transport-receipt.json"))).toBe(true)
      }
      expect(result.stderr).not.toContain("ENOBUFS")
    },
    60_000,
  )

  it("pins every ssh spawn and every rsync -e to the same options, with -F /dev/null first", () => {
    expect(run().status).toBe(0)
    // An exact prefix, not presence: ssh keeps the FIRST value it reads, so an option placed ahead
    // of the pins would win, and -F /dev/null keeps the user's ssh_config out of both. rsync's own
    // ssh spawns name the host with -l; the driver's name it after --.
    const sshSpawns = lines(sshLog)
    expect(sshSpawns.length).toBeGreaterThan(3)
    const prefix = ["SSH", ...pinned(knownHosts)].join("\t")
    for (const spawn of sshSpawns) {
      expect(spawn.startsWith(`${prefix}\t`), spawn).toBe(true)
      expect(spawn.slice(prefix.length), spawn).toMatch(
        /^\t((-v\t)?--\tfixture@fixture\.invalid|-l\tfixture\tfixture\.invalid)\t/,
      )
    }
    const transfers = lines(rsyncLog)
    expect(transfers.length).toBeGreaterThan(1)
    const shell = ["ssh", ...pinned(knownHosts)].map((token) => `'${token}'`).join(" ")
    for (const transfer of transfers) {
      const fields = transfer.split("\t")
      expect(fields.slice(0, 4), transfer).toEqual(["RSYNC", "-a", "-e", shell])
      expect(fields.at(-3), transfer).toBe("--")
    }
  }, 60_000)

  it("tells the identity sampler the os explicitly, inventing no hosted-runner variable", () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const sampler = join(stage, "source", "scripts", "owned-host-identity.ts")
    // The staged checkout carries the tracked sampler, and nothing writes a sampler on the host.
    expect(readFileSync(sampler, "utf8")).toBe(readFileSync(identityScript, "utf8"))
    expect(lines(sshLog).some((spawn) => spawn.includes("cat >") && spawn.includes("identity"))).toBe(false)
    const sampleSpawn = lines(sshLog).find((spawn) => spawn.includes("owned-host-identity.ts"))
    expect(sampleSpawn).toContain(`'${sampler}' 'macOS'`)
    expect(sampleSpawn).not.toContain("RUNNER_OS")
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      identity: Record<string, string>
    }
    expect(receipt.identity).toMatchObject({ os: "macOS" })
  }, 60_000)

  it("runs the tracked sampler for the os its one argument names, and refuses a missing one by name", () => {
    const missing = spawnSync(process.execPath, [identityScript], { encoding: "utf8" })
    expect(missing.status).not.toBe(0)
    expect(missing.stderr).toContain("owned-host-identity: missing os argument")
    const unknown = spawnSync(process.execPath, [identityScript, "Plan9"], { encoding: "utf8" })
    expect(unknown.status).not.toBe(0)
    expect(unknown.stderr).toContain('Owned host identity has no source table for os "Plan9"')
  }, 60_000)

  it("keeps the persistent stage and refreshes it to new source bytes and a new sha", () => {
    expect(run().status).toBe(0)
    writeFileSync(join(source, "README.md"), "second revision\n")
    git(source, "add", "-A")
    git(source, "commit", "-q", "-m", "second revision")
    revision = git(source, "rev-parse", "HEAD")
    const again = run({}, [], ["bun", "packages/admin/src/index.ts"], "wezterm")
    expect(again.status, again.stderr).toBe(0)
    expect(git(join(stage, "source"), "rev-parse", "HEAD")).toBe(revision)
    expect(readFileSync(join(stage, "source", "README.md"), "utf8")).toBe("second revision\n")
  }, 60_000)

  it.each(["contents", "ignored leftover"] as const)(
    "refreshes a persistent stage at the same sha (%s), preserving earlier output",
    (change) => {
      expect(run().status).toBe(0)
      const firstOutput = join(stage, "runs", `${revision.slice(0, 12)}-kitty-${RUN_ID}`, "kitty-1.0-macos-run1.json")
      const firstBytes = readFileSync(firstOutput)
      const staged = join(stage, "source", "node_modules", "silvery")
      const leftover = join(stage, "source", "packages", "admin", "dist", "stale.js")
      if (change === "contents") {
        writeFileSync(join(staged, "index.ts"), "export const silvery = 'drifted on the host'\n")
        writeFileSync(join(staged, "stray.ts"), "export const stray = 'left on the host'\n")
      } else {
        // 33797: an ignored path outside every current install tree is beyond each per-tree --delete,
        // and the clean-tree check cannot see it; the archive reconciliation must retire it.
        mkdirSync(dirname(leftover), { recursive: true })
        writeFileSync(leftover, "left by an earlier build on the host\n")
      }
      const again = run({}, [], ["bun", "packages/admin/src/index.ts"], "wezterm")
      expect(again.status, again.stderr).toBe(0)
      expect(git(join(stage, "source"), "rev-parse", "HEAD")).toBe(revision)
      expect(readFileSync(join(staged, "index.ts"), "utf8")).toBe("export const silvery = 'fixture'\n")
      expect(existsSync(join(staged, "stray.ts"))).toBe(false)
      expect(existsSync(leftover)).toBe(false)
      expect(readFileSync(firstOutput)).toEqual(firstBytes)
    },
    60_000,
  )

  it("does not stage or witness mutable test caches", () => {
    // 33797: the witness must not spawn readlink once per staged link. Count actual tool calls
    // while retaining the existing transport/cache assertions; no production-only test seam.
    const linkCalls = join(root, "resource-readlink-calls")
    writeFileSync(linkCalls, "")
    executable(
      join(shims, "readlink"),
      `#!${process.execPath}\n` +
        `import { appendFileSync } from "node:fs"\n` +
        `appendFileSync(${JSON.stringify(linkCalls)}, "readlink\\n")\n` +
        `const result = Bun.spawnSync(["/usr/bin/readlink", ...process.argv.slice(2)], { stdout: "inherit", stderr: "inherit" })\n` +
        `process.exit(result.exitCode)\n`,
    )
    writeFileSync(join(source, "node_modules", "resource with space.txt"), "same witnessed bytes\n")
    symlinkSync("resource with space.txt", join(source, "node_modules", "link with space"))
    // .vite and .vite-temp are the same class: vite writes them into node_modules during dev/build.
    const caches = [".vitest", ".cache", ".vitest-cache", ".vite", ".vite-temp"]
    for (const cache of caches) {
      const directory = join(source, "node_modules", cache)
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, "results.json"), "before\n")
    }
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    for (const cache of caches) {
      expect(existsSync(join(stage, "source", "node_modules", cache))).toBe(false)
      writeFileSync(join(source, "node_modules", cache, "results.json"), "changed while other tests run\n")
    }
    const again = run({}, [], ["bun", "packages/admin/src/index.ts"], "wezterm")
    expect(again.status, again.stderr).toBe(0)
    expect(proof(again).resourceManifestSha256).toBe(proof(first).resourceManifestSha256)
    expect(readFileSync(linkCalls, "utf8"), "resource witness spawned a child for a link").toBe("")
  }, 60_000)

  it("removes the stage only when asked", () => {
    expect(run({}, ["--remove-stage"]).status).toBe(0)
    expect(existsSync(stage)).toBe(false)
  }, 60_000)

  it("keeps a stage that existed before this run even when asked to remove it, so an earlier run's outputs survive", () => {
    // 33587 run 2: --remove-stage on the default stage deleted an earlier run's retained runs/ with it.
    expect(run().status).toBe(0)
    const earlier = readdirSync(join(stage, "runs"))
    expect(earlier.length).toBeGreaterThan(0)
    const again = run({}, ["--remove-stage"], ["bun", "packages/admin/src/index.ts"], "wezterm")
    expect(again.status, again.stderr).toBe(0)
    expect(again.stderr).toContain(`${stage} existed before this run; --remove-stage keeps it`)
    for (const entry of earlier) expect(existsSync(join(stage, "runs", entry)), entry).toBe(true)
  }, 60_000)

  it("stages the bundle checkout's own package node_modules links, so a package's dependency resolves on the host", () => {
    // 33587 run 2: under bun's isolated install packages/terminfo.dev resolves protobufjs only
    // through its own gitignored node_modules link, which the bundle cannot carry.
    const store = join(source, "node_modules", ".bun", "dep@1.0.0", "node_modules", "dep")
    mkdirSync(store, { recursive: true })
    writeFileSync(join(store, "index.js"), "export const dep = 'fixture'\n")
    const links = join(source, "packages", "terminfo.dev", "node_modules")
    mkdirSync(links, { recursive: true })
    const target = join("..", "..", "..", "node_modules", ".bun", "dep@1.0.0", "node_modules", "dep")
    symlinkSync(target, join(links, "dep"))
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const staged = join(stage, "source", "packages", "terminfo.dev", "node_modules", "dep")
    expect(readlinkSync(staged)).toBe(target)
    expect(readFileSync(join(staged, "index.js"), "utf8")).toBe("export const dep = 'fixture'\n")
  }, 60_000)

  it("refuses an unmarked stage and leaves it untouched rather than deleting a stranger's directory", () => {
    mkdirSync(join(stage, "runs"), { recursive: true })
    writeFileSync(join(stage, "unrelated.txt"), "not ours\n")
    const result = run({}, ["--remove-stage"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("stage not owned")
    expect(readFileSync(join(stage, "unrelated.txt"), "utf8")).toBe("not ours\n")
  }, 60_000)

  it("refuses a stage path that would take its parent with it", () => {
    const result = run({}, ["--remove-stage"], undefined, "kitty", "/")
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("invalid stage")
    expect(existsSync("/runs")).toBe(false)
  }, 60_000)

  it("refuses a stage whose path carries a shell separator or a space", () => {
    for (const candidate of ["/remote/stage;rm", "/remote/st age"]) {
      const result = run({}, [], undefined, "kitty", candidate)
      expect(result.status, candidate).toBe(1)
      expect(result.stderr).toContain("invalid stage")
    }
  }, 60_000)

  it("resolves on the host a link that reaches a tracked directory, through the checkout itself", () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(join(stage, "source", "node_modules", "@terminfo", "extra", "index.ts"), "utf8")).toContain(
      "fixture",
    )
  }, 60_000)

  it("refuses a staged link the host cannot resolve, even when its target text matches", () => {
    // A package's own link into the root install tree, which this transfer never delivers.
    const links = join(source, "packages", "terminfo.dev", "node_modules")
    mkdirSync(links, { recursive: true })
    symlinkSync(join("..", "..", "..", "node_modules", "silvery"), join(links, "silvery"))
    const result = run({ SHIM_RSYNC_SKIP_ROOT_MODULES: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("broken staged symlink")
  }, 60_000)

  it("refuses an absolute resource link, whose text would resolve against the host's filesystem", () => {
    symlinkSync(join(source, "extra", "pkg"), join(source, "node_modules", "@terminfo", "absolute"))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("broken staged symlink")
    expect(result.stderr).toContain("absolute")
    expect(lines(sshLog)).toHaveLength(1)
  }, 60_000)

  it("refuses a relative link whose real target leaves the tree through another link", () => {
    mkdirSync(join(root, "outside"), { recursive: true })
    writeFileSync(join(root, "outside", "payload.ts"), "export const outside = 'not ours'\n")
    symlinkSync(join("..", "..", "outside"), join(source, "hop"))
    symlinkSync(join("..", "..", "hop"), join(source, "node_modules", "@terminfo", "chain"))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("escapes the staged tree")
    expect(lines(sshLog)).toHaveLength(1)
  }, 60_000)

  it("refuses a context that would escape the stage, before touching the host", () => {
    const result = run({}, [], undefined, "x/../../../escaped")
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("invalid context")
    expect(lines(sshLog)).toHaveLength(0)
    expect(existsSync(join(root, "escaped"))).toBe(false)
  }, 60_000)

  it("refuses an unreachable host by name", () => {
    executable(
      join(shims, "ssh"),
      "#!/bin/sh\necho 'ssh: connect to host fixture.invalid port 22: Connection refused' >&2\nexit 255\n",
    )
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("host unreachable")
    expect(existsSync(join(stage, "source"))).toBe(false)
  }, 60_000)

  it("refuses a host whose key the pinned trust rejects", () => {
    const result = run({ SHIM_SSH_UNTRUSTED: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("host key mismatch")
  }, 60_000)

  it("names the ssh step that outlived its limit instead of calling the host unreachable", () => {
    const result = run({ SHIM_SSH_SLEEP: "5" }, ["--ssh-timeout-ms", "300"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("timeout: reachability probe exceeded")
    expect(result.stderr).toContain("min")
    expect(result.stderr).not.toContain("host unreachable")
  }, 30_000)

  it("names the rsync step that outlived its limit instead of calling the transfer incomplete", () => {
    const result = run({ SHIM_RSYNC_SLEEP: "5" }, ["--rsync-timeout-ms", "300"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("timeout: bundle transfer exceeded")
    expect(result.stderr).toContain("min")
    expect(result.stderr).not.toContain("rsync incomplete")
  }, 30_000)

  it("refuses source the bundle cannot carry", () => {
    revision = "a".repeat(40)
    const result = run({}, [], ["bun", "packages/admin/src/index.ts"])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/bundle missing objects/)
  }, 60_000)

  it("refuses a stage checkout that cannot reach the named revision, keeping git's own words", () => {
    const result = run({ SHIM_STAGE_CHECKOUT_FAIL: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("stage source mismatch")
    expect(result.stderr).toContain("reference is not a tree")
  }, 60_000)

  it("refuses a stage whose checkout holds changes no source revision names", () => {
    mkdirSync(join(stage, "source"), { recursive: true })
    writeFileSync(join(stage, ".owned-app-transport-stage"), "owned-app-transport stage v1\n")
    git(stage, "clone", "-q", source, join(stage, "source"))
    writeFileSync(join(stage, "source", "untracked.txt"), "not in any revision\n")
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("stage dirty tree")
  }, 60_000)

  it("refuses bytes staged that differ from the manifest bound before staging", () => {
    const result = run({ SHIM_RSYNC_TAMPER: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("resource manifest mismatch")
  }, 60_000)

  it("refuses a broken symlink in the declared resources", () => {
    rmSync(join(source, "node_modules", "@terminfo", "run-parser"))
    symlinkSync(join("..", "missing"), join(source, "node_modules", "@terminfo", "run-parser"))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("broken staged symlink")
  }, 60_000)

  it("refuses a host with no bun", () => {
    rmSync(join(shims, "bun"))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("bun absent")
    expect(existsSync(join(output, "transport"))).toBe(false)
  }, 60_000)

  it("refuses an argv that does not name the bun runtime token", () => {
    const result = run({}, [], ["/usr/local/bin/bun", "packages/admin/src/index.ts"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("invalid argv")
    expect(result.stderr).not.toContain("bun absent")
    expect(result.stderr).toContain("runtime token")
  }, 60_000)

  it("refuses a host with no kitty", () => {
    rmSync(join(root, "app", "kitty"))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("kitty absent")
  }, 60_000)

  it("records the kitty the producer launches, not whichever kitty PATH finds first", () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      runtime: { kitty: { path: string; version: string } }
    }
    expect(receipt.runtime.kitty).toEqual({ path: join(root, "app", "kitty"), version: "kitty 0.49.1" })
  }, 60_000)

  it("refuses to overwrite a remote output directory from an earlier run", () => {
    mkdirSync(join(stage, "runs", `${revision.slice(0, 12)}-kitty-${RUN_ID}`), { recursive: true })
    writeFileSync(join(stage, ".owned-app-transport-stage"), "owned-app-transport stage v1\n")
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("output collision")
  }, 60_000)

  it("refuses to reuse a local output directory that already holds a transport run", () => {
    mkdirSync(join(output, "transport"), { recursive: true })
    const result = spawnSync(
      process.execPath,
      [
        driver,
        "--transport",
        "ssh:fixture@fixture.invalid",
        "--stage",
        stage,
        "--output",
        output,
        "--source-revision",
        revision,
        "--context",
        "kitty",
        "--run-id",
        RUN_ID,
        "--known-hosts",
        knownHosts,
        "--",
        "bun",
        "packages/admin/src/index.ts",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${shims}:/usr/bin:/bin`,
          OWNED_APP_TRANSPORT_SOURCE_ROOT: source,
          OWNED_APP_TRANSPORT_KITTY_PATH: join(root, "app", "kitty"),
          SHIM_SSH_LOG: sshLog,
          SHIM_RSYNC_LOG: rsyncLog,
          REAL_BUN: process.execPath,
        },
      },
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("output collision")
    expect(existsSync(join(stage, "runs", `${revision.slice(0, 12)}-kitty-${RUN_ID}`))).toBe(true)
  }, 60_000)

  it("refuses a copy-back that did not arrive", () => {
    const result = run({ SHIM_RSYNC_SKIP_BACK: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("rsync incomplete")
  }, 60_000)

  it("refuses a returned receipt the host did not write", () => {
    const result = run({ SHIM_RSYNC_TAMPER_RECEIPT: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("receipt mismatch")
    expect(result.stderr).toContain("differs from the bytes written on the host")
  }, 60_000)

  it("refuses a nested returned file whose bytes changed", () => {
    const result = run({ SHIM_RSYNC_TAMPER_NESTED: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("receipt mismatch")
    expect(result.stderr).toContain("nested/extra.log")
  }, 60_000)

  it("accepts a stage under a symlinked ancestor: the host compares against the physical root", () => {
    // A real symlinked directory, as macOS /tmp -> /private/tmp: realpath answers physically, so a
    // logical $PWD root would read every valid staged link as an escape.
    mkdirSync(join(root, "real-parent"), { recursive: true })
    symlinkSync(join(root, "real-parent"), join(root, "linked-parent"))
    const result = run({}, [], undefined, "kitty", join(root, "linked-parent", "stage"))
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(root, "real-parent", "stage", "source", "extra", "pkg", "index.ts"))).toBe(true)
  }, 60_000)

  it("accepts a checkout reached through a symlink: local containment uses the physical root too", () => {
    symlinkSync(source, join(root, "checkout-link"))
    const result = run({ OWNED_APP_TRANSPORT_SOURCE_ROOT: join(root, "checkout-link") })
    expect(result.status, result.stderr).toBe(0)
  }, 60_000)

  it("stages every hop of a link chain, not only its final target", () => {
    // node_modules/@terminfo/bridged -> bridge/pkg -> agx/pkg: the staged first link still needs
    // bridge, so a host holding only agx would leave it dangling. Both are tracked, so both arrive.
    mkdirSync(join(source, "agx", "pkg"), { recursive: true })
    writeFileSync(join(source, "agx", "pkg", "index.ts"), "export const agx = 'bridged'\n")
    mkdirSync(join(source, "bridge"), { recursive: true })
    symlinkSync(join("..", "agx", "pkg"), join(source, "bridge", "pkg"))
    git(source, "add", "agx", "bridge")
    git(source, "commit", "-q", "-m", "fixture bridge")
    revision = git(source, "rev-parse", "HEAD")
    symlinkSync(join("..", "..", "bridge", "pkg"), join(source, "node_modules", "@terminfo", "bridged"))
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(join(stage, "source", "node_modules", "@terminfo", "bridged", "index.ts"), "utf8")).toBe(
      "export const agx = 'bridged'\n",
    )
  }, 60_000)

  it("refuses a link to an ignored build output before any transfer: the host checkout never holds it", () => {
    mkdirSync(join(source, "packages", "admin", "dist"), { recursive: true })
    writeFileSync(join(source, "packages", "admin", "dist", "index.js"), "export const built = 1\n")
    symlinkSync(join("..", "..", "packages", "admin", "dist"), join(source, "node_modules", "@terminfo", "built"))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`reaches "packages/admin/dist", which ${revision} does not track`)
    expect(lines(rsyncLog)).toHaveLength(0)
  }, 60_000)

  it("reads a local link to the checkout root itself as inside the tree, never as an escape", () => {
    // The host's checkout root is the tracked tree plus the install trees, so the link resolves there too.
    symlinkSync(join("..", ".."), join(source, "node_modules", "@terminfo", "checkout-root"))
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).not.toContain("escapes the staged tree")
    expect(readlinkSync(join(stage, "source", "node_modules", "@terminfo", "checkout-root"))).toBe(join("..", ".."))
  }, 60_000)

  it("reads a host link to the staged root itself as inside the stage, so the changed target is named, never an escape", () => {
    const result = run({ SHIM_RSYNC_TAMPER_ROOT_LINK: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("resource manifest mismatch")
    expect(result.stderr).toContain('staged "node_modules/@terminfo/run-parser\\tsymlink:../..\\tresolved:"')
    expect(result.stderr).not.toContain("escaped")
  }, 60_000)

  it("stages a linked directory at its tracked revision only, never untracked or modified working files", () => {
    writeFileSync(join(source, "extra", "pkg", "untracked.ts"), "export const untracked = 1\n")
    writeFileSync(join(source, "extra", "pkg", "index.ts"), "export const extra = 'modified, uncommitted'\n")
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(stage, "source", "extra", "pkg", "untracked.ts"))).toBe(false)
    expect(readFileSync(join(stage, "source", "node_modules", "@terminfo", "extra", "index.ts"), "utf8")).toBe(
      "export const extra = 'fixture'\n",
    )
  }, 60_000)

  it("refuses a link to a directory the revision does not track", () => {
    mkdirSync(join(source, "loose", "pkg"), { recursive: true })
    writeFileSync(join(source, "loose", "pkg", "index.ts"), "export const loose = 1\n")
    symlinkSync(join("..", "..", "loose", "pkg"), join(source, "node_modules", "@terminfo", "loose"))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`reaches "loose/pkg", which ${revision} does not track`)
    expect(result.stderr).toContain("only tracked files and the declared install trees are staged")
    expect(lines(rsyncLog)).toHaveLength(0)
  }, 60_000)

  it("refuses a host that reports two server host keys, since which one is the host's is a guess", () => {
    const result = run({ SHIM_SSH_TWO_KEYS: "1" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("host key mismatch: ssh reported 2 server host keys")
    expect(existsSync(stage)).toBe(false)
  }, 60_000)

  it("quotes rsync's -e by rsync's own rule, so a known-hosts path holding a quote stays one word", () => {
    mkdirSync(join(root, "kh'q"))
    const quoted = join(root, "kh'q", "known_hosts")
    writeFileSync(quoted, readFileSync(knownHosts))
    knownHosts = quoted
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const transfers = lines(rsyncLog)
    expect(transfers.length).toBeGreaterThan(1)
    for (const transfer of transfers) expect(transfer).toContain(`'UserKnownHostsFile=${quoted.replace(/'/g, "''")}'`)
  }, 60_000)

  it("names a timed-out step that may still be running and keeps the stage even when asked to remove it", () => {
    const result = run({ SHIM_SSH_SLEEP_ON: "checkout --detach" }, ["--ssh-timeout-ms", "3000", "--remove-stage"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("timeout: stage checkout exceeded 0.05 min")
    expect(result.stderr).toContain("may still be running on fixture@fixture.invalid, so the stage is kept")
    expect(readFileSync(join(stage, ".owned-app-transport-stage"), "utf8")).toBe("owned-app-transport stage v1\n")
  }, 30_000)

  // #34834: killing the local ssh does not stop the remote probe, so its record is still collectable.
  // Before this change the driver made the same noise and gave up, and the probe's record was lost.
  it("re-attaches a probe that outlives the ssh wall and lands its record instead of abandoning it (34834)", () => {
    const result = run({ SHIM_SSH_LEAVE_REMOTE: "1", SHIM_PROBE_SLEEP: "6" }, [
      "--ssh-timeout-ms",
      "3000",
      "--reattach-timeout-ms",
      "60000",
    ])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain("re-attaching rather than abandoning it")
    expect(result.stderr).toContain("re-attach complete")
    const proof = JSON.parse(result.stdout) as { remoteOutput: string; receiptSha256: string }
    expect(proof.remoteOutput).toMatch(/\/runs\/[a-f0-9]{12}-kitty-[a-f0-9]{32}$/)
    expect(proof.receiptSha256).toMatch(/^[a-f0-9]{64}$/)
  }, 120_000)

  // #45040: the launcher records the probe's own exit status beside its pid, so a re-attached probe that
  // was cut off is reported as an incomplete run after what it measured is home, never as a success.
  it("keeps a re-attached probe's run but reports it incomplete when the probe exited nonzero (45040)", () => {
    const result = run({ SHIM_SSH_LEAVE_REMOTE: "1", SHIM_PROBE_SLEEP: "6", SHIM_PROBE_EXIT: "141" }, [
      "--ssh-timeout-ms",
      "3000",
      "--reattach-timeout-ms",
      "60000",
    ])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain("re-attach complete")
    expect(result.stderr).toContain("owned-app probe incomplete")
    expect(result.stderr).toContain("exited 141")
    expect(result.stderr).toContain(`the incomplete run collected into ${join(output, "transport")}`)
    expect(existsSync(join(output, "transport", "kitty-1.0-macos-run1.json"))).toBe(true)
  }, 120_000)

  it("refuses by name with the remote pid, the stage and the fetch command when the re-attach wall also expires (34834)", () => {
    const result = run({ SHIM_SSH_LEAVE_REMOTE: "1", SHIM_PROBE_SLEEP: "20" }, [
      "--ssh-timeout-ms",
      "3000",
      "--reattach-timeout-ms",
      "3000",
    ])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain("probe abandoned")
    expect(result.stderr).toMatch(/remote probe pid \d+ was still running after 0\.05 min of re-attach/)
    expect(result.stderr).toContain(`the stage ${stage} is kept`)
    expect(result.stderr).toContain("Fetch its record by hand: rsync -az fixture@fixture.invalid:")
    // The pid file the re-attach read is the probe's own, written before it started.
    expect(readFileSync(join(stage, ".owned-app-probe.pid"), "utf8").trim()).toMatch(/^\d+$/)
  }, 60_000)

  it("refuses an ssh wall below the cohort's own per-probe bound rather than abandoning the probe (34834)", () => {
    const result = run({}, ["--ssh-timeout-ms", "3000", "--probe-budget-ms", "60000"])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain("ssh wall under the cohort bound")
    expect(result.stderr).toContain(
      "--ssh-timeout-ms 3000 is below the cohort's own per-probe bound --probe-budget-ms 60000",
    )
  }, 30_000)

  it("defaults re-attach wall to 225 min (240 min total) while honoring explicit ssh/reattach overrides (37678, 39645)", () => {
    const defaultRun = run()
    expect(defaultRun.status, defaultRun.stderr).toBe(0)
    const defaultReceipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      limits: { sshTimeoutMs: number; reattachTimeoutMs: number; probeBudgetMs: number | null }
    }
    expect(defaultReceipt.limits).toEqual({
      sshTimeoutMs: 15 * 60_000,
      reattachTimeoutMs: 225 * 60_000,
      probeBudgetMs: null,
    })

    const overrideRun = run({}, ["--ssh-timeout-ms", "120000"], ["bun", "packages/admin/src/index.ts"], "wezterm")
    expect(overrideRun.status, overrideRun.stderr).toBe(0)
    const overrideReceipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      limits: { sshTimeoutMs: number; reattachTimeoutMs: number; probeBudgetMs: number | null }
    }
    expect(overrideReceipt.limits).toEqual({
      sshTimeoutMs: 120_000,
      reattachTimeoutMs: 120_000,
      probeBudgetMs: null,
    })
  }, 60_000)

  it("removes an owned stage after a failed run when asked, renaming it aside before deleting", () => {
    const result = run({ SHIM_RSYNC_TAMPER: "1" }, ["--remove-stage"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("resource manifest mismatch")
    expect(existsSync(stage)).toBe(false)
    expect(readdirSync(join(root, "remote"))).toEqual([])
    expect(
      lines(sshLog).some((spawn) => /mv -- '[^']*\/stage' '[^']*\/stage\.removing-[0-9a-f]{12}'/.test(spawn)),
    ).toBe(true)
  }, 60_000)

  it("leaves only the renamed aside when a removal is interrupted, so the stage path is free again", () => {
    // The run creates the stage (only a stage it created is removed), and its probe leaves a
    // directory that cannot be emptied, so the removal stops part-way.
    try {
      const result = run({ SHIM_PROBE_LOCK: "1" }, ["--remove-stage"])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain("stage removal failed")
      expect(result.stderr).toMatch(/moved to \S*\/stage\.removing-[0-9a-f]{12} and only part of it was deleted/)
      expect(existsSync(stage)).toBe(false)
      const again = run()
      expect(again.status, again.stderr).toBe(0)
    } finally {
      for (const entry of readdirSync(join(root, "remote"))) {
        const locked = join(root, "remote", entry, "runs", "locked")
        if (existsSync(locked)) chmodSync(locked, 0o755)
      }
    }
  }, 60_000)

  it("refuses to remove a stage whose marker changed during the run", () => {
    const result = run({ SHIM_PROBE_CLOBBER_MARKER: "1" }, ["--remove-stage"])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("stage not owned")
    expect(result.stderr).toContain("has no valid marker; refusing to delete it")
    expect(existsSync(join(stage, "runs"))).toBe(true)
  }, 60_000)

  it("refuses a stage that is the remote home or holds it", () => {
    for (const home of [stage, join(stage, "home")]) {
      // Only the remote shell owns this HOME; local Bun may populate its own cache.
      const result = run({ SHIM_SSH_HOME: home })
      expect(result.status, home).toBe(1)
      expect(result.stderr, home).toContain("is the remote home or contains it")
    }
    expect(existsSync(stage)).toBe(false)
  }, 60_000)

  it("refuses a stage that is not normalized or too shallow to own, before any spawn", () => {
    for (const [candidate, reason] of [
      [`${join(root, "remote")}//stage`, "is not a normalized path"],
      [`${join(root, "remote")}/./stage`, "is not a normalized path"],
      ["/stage", "is too close to the root to own"],
    ] as const) {
      const result = run({}, [], undefined, "kitty", candidate)
      expect(result.status, candidate).toBe(1)
      expect(result.stderr, candidate).toContain(reason)
    }
    expect(lines(sshLog)).toHaveLength(0)
  }, 60_000)
})

/**
 * @failure #41594: Terminfo left the monorepo, where it lived at vendor/terminfo.dev, and the transport
 *          still read and staged that layout: it hashed `<checkout>/../../bun.lock`, so every real run
 *          refused with ENOENT before it touched the host, and it staged the checkout under a vendor/
 *          path beside superproject resources a standalone checkout does not have.
 * @level    l1 — the real driver against a standalone fixture checkout, judged by what it spawned.
 */

describe("staged installs matched to the lock (#44981)", () => {
  // @cto f51620e8: remove the cause, never guard it. A worktree whose node_modules predates a
  // dependency bump copies that stale tree to the host and then measures a closure its own commit
  // does not declare; the only symptom was every probe digest disagreeing with the suite, after a
  // completed run. The frozen install puts a resolved-version mismatch right before anything is
  // staged.
  it("puts a stale resolved version right, then runs to completion", () => {
    const stale = join(root, "stale-lockdep")
    cpSync(join(source, "node_modules", "lockdep"), stale, { recursive: true })
    mkdirSync(join(source, "vendor", "lockdep2"), { recursive: true })
    writeFileSync(
      join(source, "vendor", "lockdep2", "package.json"),
      `${JSON.stringify({ name: "lockdep", version: "2.0.0" }, null, 2)}\n`,
    )
    const packed = spawnSync(
      "tar",
      ["czf", join(source, "vendor", "lockdep-2.tgz"), "-C", join(source, "vendor", "lockdep2"), "."],
      { encoding: "utf8" },
    )
    expect(packed.status).toBe(0)
    writeFileSync(
      join(source, "package.json"),
      JSON.stringify(
        {
          name: "terminfo.dev-root",
          private: true,
          type: "module",
          workspaces: ["packages/*"],
          dependencies: { lockdep: "file:vendor/lockdep-2.tgz" },
        },
        null,
        2,
      ) + "\n",
    )
    const installed = spawnSync(process.execPath, ["install"], { cwd: source, encoding: "utf8" })
    expect(installed.status).toBe(0)
    git(source, "add", "-A")
    git(source, "commit", "-q", "-m", "lock v2")
    revision = git(source, "rev-parse", "HEAD")
    expect(JSON.parse(readFileSync(join(source, "node_modules", "lockdep", "package.json"), "utf8")).version).toBe(
      "2.0.0",
    )

    // The state the old lock left behind: the resolved version the new lock no longer names.
    rmSync(join(source, "node_modules", "lockdep"), { recursive: true, force: true })
    cpSync(stale, join(source, "node_modules", "lockdep"), { recursive: true })
    expect(JSON.parse(readFileSync(join(source, "node_modules", "lockdep", "package.json"), "utf8")).version).toBe(
      "1.0.0",
    )

    const result = run()
    expect(result.stderr).not.toContain("install mismatch")
    expect(result.status).toBe(0)
    expect(JSON.parse(readFileSync(join(source, "node_modules", "lockdep", "package.json"), "utf8")).version).toBe(
      "2.0.0",
    )
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8"))
    expect(receipt.install.command).toBe("bun install --frozen-lockfile")
    expect(receipt.install.changed).toBe(true)
    expect(receipt.install.lockSha256Prefix).toMatch(/^[0-9a-f]{12}$/u)
  }, 120_000)

  it("refuses a tree whose package.json left its lock behind, naming the command and its exit before any host contact", () => {
    // A dependency the lock never saw: a frozen install refuses instead of rewriting the lock.
    writeFileSync(
      join(source, "package.json"),
      JSON.stringify(
        {
          name: "terminfo.dev-root",
          private: true,
          type: "module",
          workspaces: ["packages/*"],
          dependencies: { lockdep: "file:vendor/lockdep-1.tgz", ghost: "file:vendor/lockdep-1.tgz" },
        },
        null,
        2,
      ) + "\n",
    )
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("install mismatch")
    expect(result.stderr).toContain("bun install --frozen-lockfile")
    expect(result.stderr).toContain("exited 1")
    expect(result.stderr).toContain("lockfile had changes")
    expect(existsSync(sshLog)).toBe(false)
  }, 60_000)
})

describe("standalone Terminfo checkout (#41594)", () => {
  it("reads, hashes and stages only paths inside the checkout, and checks it out at the stage's source root", () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const within = (base: string, path: string): string | undefined => {
      const rel = relative(base, path)
      return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)) ? rel : undefined
    }
    const stageSource = join(stage, "source")

    // The lock the light-check marker names is the checkout's own bun.lock.
    const marker = JSON.parse(readFileSync(join(stage, ".owned-app-transport-resources"), "utf8")) as {
      lockSha256: string
    }
    expect(marker.lockSha256).toBe(
      createHash("sha256")
        .update(readFileSync(join(source, "bun.lock")))
        .digest("hex"),
    )

    // Every declared resource is a path of the checkout: no escape, no vendor/ root.
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      transfers: Array<{ label: string }>
    }
    const resources = receipt.transfers
      .map((transfer) => transfer.label)
      .filter((label) => label.startsWith("resource transfer "))
      .map((label) => label.slice("resource transfer ".length))
    expect(resources).toContain("node_modules")
    for (const entry of resources) {
      expect(entry.split("/"), entry).not.toContain("..")
      expect(entry, entry).not.toMatch(/^(\/|vendor\/)/)
      expect(existsSync(join(source, entry)), entry).toBe(true)
    }

    // Every rsync operand: a local one under the fixture root is the checkout or the output, and a
    // remote one is the bundle, a run output, or a path inside the stage's source root.
    const remote = "fixture@fixture.invalid:"
    const transfers = lines(rsyncLog)
    expect(transfers.length).toBeGreaterThan(1)
    for (const transfer of transfers) {
      for (const operand of transfer.split("\t").slice(-2)) {
        if (operand.startsWith(remote)) {
          const path = operand.slice(remote.length)
          const staged = within(stageSource, path)
          const allowed =
            path === join(stage, "source.bundle") ||
            within(join(stage, "runs"), path) !== undefined ||
            (staged !== undefined && !staged.startsWith("vendor/") && staged !== "vendor")
          expect(allowed, transfer).toBe(true)
        } else if (within(root, operand) !== undefined) {
          expect(within(source, operand) ?? within(output, operand), transfer).toBeDefined()
        }
      }
    }

    // The host checkout is the stage's source root itself, and the probe and sampler run from it.
    expect(git(stageSource, "rev-parse", "--show-toplevel")).toBe(realpathSync(stageSource))
    expect(git(stageSource, "rev-parse", "HEAD")).toBe(revision)
    const spawns = lines(sshLog)
    expect(spawns.find((spawn) => spawn.includes("--run-id"))).toContain(`cd '${stageSource}' && `)
    expect(spawns.find((spawn) => spawn.includes("owned-host-identity.ts"))).toContain(
      `'${join(stageSource, "scripts", "owned-host-identity.ts")}' 'macOS'`,
    )
    expect(spawns.filter((spawn) => spawn.includes("vendor/"))).toEqual([])
  }, 60_000)
})

describe("default stage", () => {
  // 41626: the row drives ssh and rsync for real — measured 1.7-1.9 s at host load 20 and 9.2 s with one core
  // contended — so it declares the same bound as its subprocess-heavy neighbours instead of the 5 s default.
  it("derives the stage under the home the host answers and names it once", () => {
    const home = join(root, "remote", "home")
    mkdirSync(home, { recursive: true })
    const result = run({ SHIM_SSH_HOME: home }, [], undefined, undefined, null)
    expect(result.status, result.stderr).toBe(0)
    const defaultStage = join(home, ".cache", "terminfo.dev", "owned-app-stage")
    const mentions = result.stderr
      .trim()
      .split("\n")
      .filter((line) => line.includes(defaultStage))
    expect(mentions).toHaveLength(1)
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      stage: unknown
    }
    expect(receipt.stage).toEqual({ directory: defaultStage, marker: "owned-app-transport stage v1" })
    expect(readFileSync(join(defaultStage, ".owned-app-transport-stage"), "utf8").trim()).toBe(
      "owned-app-transport stage v1",
    )
  }, 60_000)

  it("refuses a default stage that exists without the marker and leaves it untouched", () => {
    const home = join(root, "remote", "home")
    const defaultStage = join(home, ".cache", "terminfo.dev", "owned-app-stage")
    mkdirSync(defaultStage, { recursive: true })
    writeFileSync(join(defaultStage, "stranger.txt"), "not ours\n")
    const result = run({ SHIM_SSH_HOME: home }, [], undefined, undefined, null)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/stage not owned/)
    expect(readFileSync(join(defaultStage, "stranger.txt"), "utf8")).toBe("not ours\n")
  })

  it("refuses a home whose path cannot carry a stage, naming the default and the flag", () => {
    const home = join(root, "remote", "home with space")
    mkdirSync(home, { recursive: true })
    const result = run({ SHIM_SSH_HOME: home }, [], undefined, undefined, null)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/invalid stage/)
    expect(result.stderr).toContain("home with space")
    expect(result.stderr).toMatch(/--owned-app-stage|--stage/)
  })

  // Requirement: an uncounted run must not pay for hashing and re-sending a node_modules tree an
  // earlier full run already hashed, and its receipt must say so; a changed lock must restage it.
  it("reuses a stage a full run hashed, re-sending no node_modules, and names the light check", () => {
    // A package's own install tree is hashed by a light run even though the root node_modules is not.
    const ownTree = join(source, "packages", "terminfo.dev", "node_modules")
    mkdirSync(ownTree, { recursive: true })
    writeFileSync(join(ownTree, "local.js"), "export const local = 'fixture'\n")
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    expect(proof(first).check).toBe("full")
    const markerPath = join(stage, ".owned-app-transport-resources")
    expect(existsSync(markerPath)).toBe(true)
    const marker = JSON.parse(readFileSync(markerPath, "utf8")) as Record<string, unknown>
    expect(marker.lockSha256).toBe(
      createHash("sha256")
        .update(readFileSync(join(source, "bun.lock")))
        .digest("hex"),
    )
    expect(marker.manifestSha256).toBe(proof(first).resourceManifestSha256)

    const before = lines(rsyncLog).length
    const second = run({}, ["--check", "light"], undefined, "kitty-light")
    expect(second.status, second.stderr).toBe(0)
    const light = proof(second)
    expect(light.check).toBe("light")
    // The root node_modules tree is what the marker stands for: no transfer and no hash this run.
    const transferred = lines(rsyncLog).slice(before)
    expect(transferred.filter((line) => line.includes(`${join(source, "node_modules")}/`))).toEqual([])
    // The receipt still names the digest those trees last hashed to, and says where it came from.
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as Record<
      string,
      unknown
    >
    expect(receipt.check).toBe("light")
    expect(receipt.resourceManifestSha256).toBe(marker.manifestSha256)
    expect(receipt.resourceManifestBasis).toBe("stage marker from an earlier full run")
    expect(typeof receipt.lightManifestSha256).toBe("string")
    // The marker is not rewritten by a run that did not hash the trees it stands for.
    expect(readFileSync(markerPath, "utf8")).toBe(JSON.stringify(marker, null, 2) + "\n")
    // Keep the altered bytes through transfer so the witness, rather than rsync, must detect them.
    writeFileSync(join(stage, "source", "packages", "terminfo.dev", "node_modules", "local.js"), "tampered\n")
    const altered = run(
      { SHIM_RSYNC_SKIP_PACKAGE_MODULES: "1" },
      ["--check", "light"],
      undefined,
      "kitty-light-altered",
    )
    expect(altered.status).not.toBe(0)
    expect(altered.stderr).toContain("resource manifest mismatch")
    expect(altered.stderr).toContain("packages/terminfo.dev/node_modules/local.js")
  }, 60_000)

  it("restages fully when the lock is not the one the stage was hashed against", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    // A lock whose bytes differ and which the tree still matches: another packed dependency, frozen-
    // installable. A fabricated lock would be refused by the install step (#44981) before the light
    // check ever ran, which is a different refusal than this test is about.
    mkdirSync(join(source, "vendor", "lockdep-b"), { recursive: true })
    writeFileSync(
      join(source, "vendor", "lockdep-b", "package.json"),
      `${JSON.stringify({ name: "lockdep-b", version: "1.0.0" }, null, 2)}\n`,
    )
    const packedB = spawnSync(
      "tar",
      ["czf", join(source, "vendor", "lockdep-b.tgz"), "-C", join(source, "vendor", "lockdep-b"), "."],
      { encoding: "utf8" },
    )
    expect(packedB.status).toBe(0)
    writeFileSync(
      join(source, "package.json"),
      JSON.stringify(
        {
          name: "terminfo.dev-root",
          private: true,
          type: "module",
          workspaces: ["packages/*"],
          dependencies: { lockdep: "file:vendor/lockdep-1.tgz", other: "file:vendor/lockdep-b.tgz" },
        },
        null,
        2,
      ) + "\n",
    )
    const reinstalled = spawnSync(process.execPath, ["install"], { cwd: source, encoding: "utf8" })
    expect(reinstalled.status, reinstalled.stderr).toBe(0)
    git(source, "add", "-A")
    git(source, "commit", "-q", "-m", "lock with another dependency")
    revision = git(source, "rev-parse", "HEAD")
    const second = run({}, ["--check", "light"], undefined, "kitty-restage")
    expect(second.status, second.stderr).toBe(0)
    expect(second.stderr).toContain("light check declined")
    expect(second.stderr).toContain("restaging fully")
    expect(proof(second).check).toBe("full")
  }, 60_000)

  // Requirement: a `git status` that could not RUN is not a clean checkout. Before the exit witness,
  // `|| true` turned git's exit 128 into empty stdout, and empty stdout read as clean.
  it("declines the light check when the staged checkout's dirty state cannot be read", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    expect(proof(first).check).toBe("full")
    const index = join(stage, "source", ".git", "index")
    expect(existsSync(index)).toBe(true)
    writeFileSync(index, "short")
    const second = run({}, ["--check", "light"], undefined, "kitty-unreadable")
    expect(second.status, second.stderr).toBe(0)
    expect(second.stderr).toContain("light check declined")
    // Pinned to the exit-128 branch, not the shared prefix: the no-exit-code branch says so instead.
    expect(second.stderr).toMatch(/dirty state could not be read \(git status exited 128: fatal: \.git\/index/)
    expect(second.stderr).toContain("restaging fully")
    // The rebuild is named where the operator can read it, and the proof says the projection moved.
    expect(second.stderr).toContain(
      "the staged index is unreadable; the staged projection, including any tracked edits, is replaced",
    )
    expect(proof(second).check).toBe("full")
    expect(proof(second).stageRebuild).toBe("index unreadable")
  }, 60_000)

  // Requirement: only a PROVEN index fault may rebuild the stage. A git that cannot read its own
  // config refuses by name and leaves the index alone — deleting it there made the next run read a
  // tree it could not describe, and only a hand repair could bring the stage back (@dev/15 R3).
  it("refuses by name when git cannot read its config in the staged checkout, and keeps the index", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    const index = join(stage, "source", ".git", "index")
    const config = join(stage, "source", ".git", "config")
    chmodSync(config, 0o000)
    const second = run({}, [], undefined, "kitty-refused-config")
    chmodSync(config, 0o644)
    expect(second.status).not.toBe(0)
    expect(second.stderr).toContain("stage git unusable")
    expect(second.stderr).toContain("git cannot run in the staged checkout, so this is not an index fault")
    expect(existsSync(index)).toBe(true)
  }, 60_000)

  // Requirement: a decision belongs to the run that made it. An interrupted run leaves the rebuild
  // marker behind, and a later run that finds a READABLE dirty index must refuse that dirt instead of
  // force-cleaning it on the previous run's decision (@dev/3 R4).
  it("never rebuilds on a marker an earlier interrupted run left behind", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    const checkout = join(stage, "source")
    const marker = join(stage, ".owned-app-transport-rebuild")
    writeFileSync(marker, "left-behind-by-an-interrupted-run\n")
    const trackedName = spawnSync("git", ["-C", checkout, "ls-files"], { encoding: "utf8" })
      .stdout.trim()
      .split("\n")[0]!
    const tracked = join(checkout, trackedName)
    const original = readFileSync(tracked, "utf8")
    writeFileSync(tracked, `${original}\nlocal edit nobody's revision names\n`)

    const second = run()

    // The readable index keeps its dirt: the run refuses the dirty stage, and the stale marker is gone.
    expect(second.status).not.toBe(0)
    expect(second.stderr).toContain("stage dirty tree")
    expect(existsSync(marker)).toBe(false)
    expect(readFileSync(tracked, "utf8")).toContain("local edit nobody's revision names")
  }, 60_000)

  // Requirement: a marker that parses as JSON but is not an object must decline by name. JSON null
  // parsed cleanly and then threw on `.version`, skipping the full-restage fallback entirely.
  it("declines the light check by name when the stage's resource marker is JSON null", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    writeFileSync(join(stage, ".owned-app-transport-resources"), "null\n")
    const second = run({}, ["--check", "light"], undefined, "kitty-null-marker")
    expect(second.status, second.stderr).toBe(0)
    expect(second.stderr).toContain("light check declined")
    expect(second.stderr).toContain("not a JSON object")
    expect(second.stderr).toContain("restaging fully")
    expect(proof(second).check).toBe("full")
  }, 60_000)
})

/**
 * @failure #33797 (@cto 16:10Z): two counted runs at one revision and context shared one remote output
 *          directory, so the second refused (window 22 moved run 1's output aside by hand) and neither
 *          receipt could say whose bytes survived; the stage rsync discarded its counters, so "zero
 *          bytes transferred" was unmeasured; and no interval inside the transport existed.
 * @level    l1 — the real driver with real rsync behind the PATH shims, plus the stats parser alone.
 */
describe("run identity on the output path, per-call rsync counters, phase intervals (#33797)", () => {
  const OTHER_RUN = "fedcba9876543210fedcba9876543210"

  it("distinct runs at one revision and context keep distinct directories, and both survive", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    const second = run({}, [], undefined, "kitty", stage, OTHER_RUN)
    expect(second.status, second.stderr).toBe(0)
    const prefix = `${revision.slice(0, 12)}-kitty`
    expect(proof(first).remoteOutput).toBe(join(stage, "runs", `${prefix}-${RUN_ID}`))
    expect(proof(second).remoteOutput).toBe(join(stage, "runs", `${prefix}-${OTHER_RUN}`))
    for (const id of [RUN_ID, OTHER_RUN]) {
      expect(existsSync(join(stage, "runs", `${prefix}-${id}`, "transport-receipt.json")), id).toBe(true)
    }
  }, 120_000)

  it("a replay of the same run still refuses, and the first run's output is left as it was", () => {
    expect(run().status).toBe(0)
    const kept = join(stage, "runs", `${revision.slice(0, 12)}-kitty-${RUN_ID}`, "transport-receipt.json")
    const before = readFileSync(kept)
    const replay = run()
    expect(replay.status).toBe(1)
    expect(replay.stderr).toContain("output collision")
    expect(readFileSync(kept)).toEqual(before)
  }, 120_000)

  it("seals each stage rsync's own counters into the receipt and keeps copy-back's at the driver's output", () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      transfers: Array<Record<string, unknown>>
    }
    const labels = receipt.transfers.map((transfer) => transfer.label)
    expect(labels).toContain("bundle transfer")
    expect(labels).toContain("resource transfer node_modules")
    expect(labels).not.toContain("copy-back")
    for (const transfer of receipt.transfers) {
      expect(transfer.direction).toBe("stage")
      // The fixture's rsync prints a full --stats block, so every counter is a measured count.
      for (const field of [
        "files",
        "logicalTransferredFileSizeBytes",
        "literalDataBytes",
        "matchedDataBytes",
        "sentBytes",
        "receivedBytes",
      ]) {
        expect(typeof transfer[field], `${String(transfer.label)} ${field}`).toBe("number")
      }
      expect(existsSync(String(transfer.statsLog))).toBe(true)
    }
    const afterSeal = proof(result).afterSeal as { transfers: Array<Record<string, unknown>> }
    expect(afterSeal.transfers.map((transfer) => [transfer.label, transfer.direction])).toEqual([
      ["copy-back", "copy-back"],
    ])
  }, 60_000)

  it("reads missing or scaled stats as unmeasured, never as zero", () => {
    const full = [
      "Number of files: 1,204 (reg: 1,000, dir: 204)",
      "Number of regular files transferred: 0",
      "Total file size: 4,700,000 bytes",
      "Total transferred file size: 0 bytes",
      "Literal data: 0 bytes",
      "Matched data: 0 bytes",
      "Total bytes sent: 9,876",
      "Total bytes received: 54",
    ].join("\n")
    const measured = parseRsyncStats(full, "resource transfer node_modules", "stage", "/x/stats.log")
    expect(measured).toMatchObject({
      files: 1204,
      regularFilesTransferred: 0,
      totalFileSizeBytes: 4_700_000,
      logicalTransferredFileSizeBytes: 0,
      sentBytes: 9876,
      receivedBytes: 54,
    })
    expect(measured.unmeasured).toBeUndefined()
    const none = parseRsyncStats("", "copy-back", "copy-back", "/x/stats.log")
    expect(none.logicalTransferredFileSizeBytes).toBe("unmeasured")
    expect(none.sentBytes).toBe("unmeasured")
    expect(none.unmeasured).toBe("rsync printed no readable --stats block")
    const scaled = parseRsyncStats(
      "Total transferred file size: 1.20K bytes\nTotal bytes sent: 3,000",
      "x",
      "stage",
      "/x",
    )
    expect(scaled.logicalTransferredFileSizeBytes).toBe("unmeasured")
    expect(scaled.literalDataBytes).toBe("unmeasured")
    expect(scaled.sentBytes).toBe(3000)
  })

  it("names each interval at the phase that produced it: transport phases sealed, copy-back after the seal", () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      clock: string
      phases: Array<{ name: string; within: string | null; startMs: number; durationMs: number }>
    }
    expect(receipt.clock).toContain("monotonic")
    const within = Object.fromEntries(receipt.phases.map((phase) => [phase.name, phase.within]))
    expect(within).toEqual({
      "local manifest": "transport",
      "bundle transfer": "stage",
      "stage checkout": "stage",
      "resource transfer": "stage",
      stage: "transport",
      "remote witness": "transport",
      probe: "transport",
      "output measure": "transport",
      "host identity": "transport",
      transport: null,
    })
    for (const phase of receipt.phases) {
      expect(Number.isInteger(phase.startMs) && Number.isInteger(phase.durationMs), phase.name).toBe(true)
      expect(phase.durationMs).toBeGreaterThanOrEqual(0)
    }
    const afterSeal = proof(result).afterSeal as { phases: Array<{ name: string; within: string | null }> }
    expect(afterSeal.phases.map((phase) => [phase.name, phase.within])).toEqual([["copy-back", null]])
  }, 60_000)

  it("skips bundle creation and transfer on a clean warm stage at the same revision while keeping full witness (#33797)", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    const beforeRsync = lines(rsyncLog).length
    const second = run({}, [], undefined, "kitty", stage, OTHER_RUN)
    expect(second.status, second.stderr).toBe(0)
    const secondTransfers = lines(rsyncLog).slice(beforeRsync)
    expect(secondTransfers.some((line) => line.includes("source.bundle"))).toBe(false)
    const receipt = JSON.parse(readFileSync(join(output, "transport", "transport-receipt.json"), "utf8")) as {
      check: string
      resourceManifestSha256: string
      transfers: Array<{ label: string }>
      phases: Array<{ name: string }>
    }
    expect(receipt.check).toBe("full")
    expect(receipt.resourceManifestSha256).toBe(proof(first).resourceManifestSha256)
    expect(receipt.transfers.map((transfer) => transfer.label)).not.toContain("bundle transfer")
    expect(receipt.phases.map((phase) => phase.name)).not.toContain("bundle transfer")
    expect(receipt.phases.map((phase) => phase.name)).not.toContain("stage checkout")
    expect(existsSync(join(stage, "runs", `${revision.slice(0, 12)}-kitty-${RUN_ID}`, "transport-receipt.json"))).toBe(
      true,
    )
  }, 60_000)
})

/**
 * @failure #34303: A stage created by an earlier run (e.g. owned-app-stage-34259 with an empty runs/
 *          subdir after a probe failed CLI validation, or old runs in the shared stage) cannot be
 *          removed by the transport tool, or is removed without requiring the marker and exact path,
 *          listing file count/bytes/kept runs first, or preserving shared-stage runs by default.
 * @level   l1 — exercises the real driver cleanup mode against owned temporary stage trees and ssh shims.
 */
describe("remove a stage or runs created by an earlier run (#34303)", () => {
  /** @failure #41594: a macOS host's login shell is zsh, so a POSIX script ssh hands it as a command string fails there:
   *   the listing's `..?*` matched nothing and zsh refused it ("no matches found"), and the un-standalone stage that
   *   blocked every checkout could not be removed by its own removal mode. Every other test's host shell is /bin/sh.
   */
  it("removes an un-standalone stage through a zsh login shell, running its script under /bin/sh (#41594)", () => {
    const zsh = spawnSync("/bin/sh", ["-c", "command -v zsh"], { encoding: "utf8" }).stdout.trim()
    if (zsh === "") throw new Error("this test needs zsh on PATH: it stands in for a macOS host's login shell (#41594)")
    mkdirSync(stage, { recursive: true })
    writeFileSync(join(stage, ".owned-app-transport-stage"), "owned-app-transport stage v1\n")
    for (const file of ["bun.lock", "package.json", "tsconfig.json"]) writeFileSync(join(stage, file), "{}\n")
    mkdirSync(join(stage, "node_modules", "dep"), { recursive: true })
    writeFileSync(join(stage, "node_modules", "dep", "index.js"), "x\n")
    mkdirSync(join(stage, "vendor", "lib"), { recursive: true })
    writeFileSync(join(stage, "vendor", "lib", "a.ts"), "y\n")

    const result = runCleanup(["--remove-existing-stage"], stage, { SHIM_SSH_LOGIN_SHELL: zsh })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain(`owned-app transport: listing for stage removal at ${stage}: 6 files,`)
    expect(existsSync(stage)).toBe(false)
    const spawns = lines(sshLog)
    expect(spawns.length).toBeGreaterThan(0)
    for (const spawn of spawns) expect(spawn.split("\t").slice(-3, -1), spawn).toEqual(["/bin/sh", "-c"])
  })

  it("lists count and bytes and removes an earlier run's whole stage when runs/ holds only empty dirs", () => {
    mkdirSync(join(stage, "source", "pkg"), { recursive: true })
    mkdirSync(join(stage, "runs", "252110ebd717-cmux"), { recursive: true })
    writeFileSync(join(stage, ".owned-app-transport-stage"), "owned-app-transport stage v1\n")
    writeFileSync(join(stage, "source", "pkg", "a.txt"), "12345")
    writeFileSync(join(stage, "source", "pkg", "b.txt"), "1234567890")

    const result = runCleanup(["--remove-existing-stage"])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain(
      `owned-app transport: listing for stage removal at ${stage}: 3 files, 44 bytes; runs removed: [252110ebd717-cmux]; runs kept: []`,
    )
    const parsed = JSON.parse(result.stdout) as {
      mode: string
      scope: string
      stage: string
      listed: { files: number; bytes: number; runsRemoved: string[]; runsKept: string[] }
      removed: boolean
    }
    expect(parsed).toMatchObject({
      mode: "remove-existing-stage",
      scope: "stage",
      stage,
      listed: {
        files: 3,
        bytes: 44,
        runsRemoved: ["252110ebd717-cmux"],
        runsKept: [],
      },
      removed: true,
    })
    expect(existsSync(stage)).toBe(false)
    expect(
      lines(sshLog).some((spawn) => /mv -- '[^']*\/stage' '[^']*\/stage\.removing-[0-9a-f]{12}'/.test(spawn)),
    ).toBe(true)
  })

  it("preserves non-empty runs/ entries by default on a shared stage and removes only the stage payload and empty runs", () => {
    const first = run()
    expect(first.status, first.stderr).toBe(0)
    const keptRun = `${revision.slice(0, 12)}-kitty-${RUN_ID}`
    mkdirSync(join(stage, "runs", "empty-failed-run"), { recursive: true })

    const cleanup = runCleanup(["--remove-existing-stage"])
    expect(cleanup.status, cleanup.stderr).toBe(0)
    const parsed = JSON.parse(cleanup.stdout) as {
      scope: string
      listed: { files: number; bytes: number; runsRemoved: string[]; runsKept: string[] }
    }
    expect(parsed.scope).toBe("stage-preserving-runs")
    expect(parsed.listed.runsKept).toEqual([keptRun])
    expect(parsed.listed.runsRemoved).toEqual(["empty-failed-run"])
    expect(parsed.listed.files).toBeGreaterThan(0)
    expect(parsed.listed.bytes).toBeGreaterThan(0)
    expect(existsSync(join(stage, ".owned-app-transport-stage"))).toBe(true)
    expect(existsSync(join(stage, "runs", keptRun, "transport-receipt.json"))).toBe(true)
    expect(existsSync(join(stage, "runs", "empty-failed-run"))).toBe(false)
    expect(existsSync(join(stage, "source"))).toBe(false)
  }, 60_000)

  it("removes only the named runs/ entries when --remove-run is given, and removes the whole stage when all runs are named with --remove-existing-stage", () => {
    mkdirSync(join(stage, "source"), { recursive: true })
    writeFileSync(join(stage, ".owned-app-transport-stage"), "owned-app-transport stage v1\n")
    writeFileSync(join(stage, "source", "bundle.txt"), "stage-payload")
    mkdirSync(join(stage, "runs", "run-old-1"), { recursive: true })
    writeFileSync(join(stage, "runs", "run-old-1", "out.json"), '{"run":1}')
    mkdirSync(join(stage, "runs", "run-old-2"), { recursive: true })
    writeFileSync(join(stage, "runs", "run-old-2", "out.json"), '{"run":22}')

    // First remove only run-old-1 while keeping source and run-old-2.
    const first = runCleanup(["--remove-run", "run-old-1"])
    expect(first.status, first.stderr).toBe(0)
    const firstProof = JSON.parse(first.stdout) as {
      scope: string
      listed: { files: number; bytes: number; runsRemoved: string[]; runsKept: string[] }
    }
    expect(firstProof).toMatchObject({
      scope: "runs",
      listed: {
        files: 1,
        bytes: 9,
        runsRemoved: ["run-old-1"],
        runsKept: ["run-old-2"],
      },
    })
    expect(existsSync(join(stage, "runs", "run-old-1"))).toBe(false)
    expect(existsSync(join(stage, "runs", "run-old-2", "out.json"))).toBe(true)
    expect(existsSync(join(stage, "source", "bundle.txt"))).toBe(true)

    // Now remove the entire stage along with the remaining run-old-2.
    const second = runCleanup(["--remove-existing-stage", "--remove-run", "run-old-2"])
    expect(second.status, second.stderr).toBe(0)
    const secondProof = JSON.parse(second.stdout) as {
      scope: string
      listed: { runsRemoved: string[]; runsKept: string[] }
    }
    expect(secondProof.scope).toBe("stage")
    expect(secondProof.listed.runsRemoved).toEqual(["run-old-2"])
    expect(secondProof.listed.runsKept).toEqual([])
    expect(existsSync(stage)).toBe(false)
  })

  it("refuses without an explicit --stage, without a valid marker, on the remote home, or on a missing run", () => {
    // 1. Omitted --stage refused before any ssh spawn.
    const noStage = runCleanup(["--remove-existing-stage"], null)
    expect(noStage.status).toBe(1)
    expect(noStage.stderr).toContain("earlier-stage removal requires an explicit --stage")
    expect(lines(sshLog)).toHaveLength(0)

    // 2. Missing marker refused without deleting anything.
    mkdirSync(stage, { recursive: true })
    writeFileSync(join(stage, "stranger.txt"), "keep me\n")
    const noMarker = runCleanup(["--remove-existing-stage"])
    expect(noMarker.status).toBe(1)
    expect(noMarker.stderr).toContain("stage not owned")
    expect(noMarker.stderr).toContain("has no valid marker; refusing to delete it")
    expect(existsSync(join(stage, "stranger.txt"))).toBe(true)

    // 3. Stage equal to or containing the remote home refused.
    writeFileSync(join(stage, ".owned-app-transport-stage"), "owned-app-transport stage v1\n")
    for (const home of [stage, join(stage, "home")]) {
      const homeRefusal = runCleanup(["--remove-existing-stage"], stage, { SHIM_SSH_HOME: home })
      expect(homeRefusal.status, home).toBe(1)
      expect(homeRefusal.stderr, home).toContain("is the remote home or contains it")
    }
    expect(existsSync(stage)).toBe(true)

    // 4. Unknown --remove-run refused without deleting the stage.
    const missingRun = runCleanup(["--remove-run", "no-such-run"])
    expect(missingRun.status).toBe(1)
    expect(missingRun.stderr).toContain("has no runs/no-such-run entry to remove")
    expect(existsSync(stage)).toBe(true)
  })
})
