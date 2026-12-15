// A receipt from a different, partial or interrupted capture must never authorize deletion.
// Drive the maintenance CLI against a private Docker double, including the second invocation.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"

let dir: string
const legacyId = "sha256:8bc9ff127f9ecd993e7ca16d20a812c0403ba066612735d93bcefc0c3c6ad8e7"
const id = (n: number) => (n === 99 ? legacyId : "sha256:" + String(n).padStart(64, "a"))
const old = "2026-01-01T00:00:00.000000001Z"
const appTag = (n: number) => "terminfo-kitty-probe:" + String(n).padStart(32, "0")
const keep = "terminfo-keep:kitty-tmux"
const calls = () => readFileSync(join(dir, "calls"), "utf8")
const write = (path: string, value: unknown) => {
  const bytes = JSON.stringify(value)
  writeFileSync(path, bytes)
  return createHash("sha256").update(bytes).digest("hex")
}
const pathKey = "org.hallohuman.terminfo.bundle-path-sha256"
const bundleHash = (n: number) =>
  createHash("sha256")
    .update(join(dir, String(n).padStart(32, "0"), "prep/bundle"))
    .digest("hex")
function image(n: number, tags = [appTag(n)], time = old, managed = true) {
  const row = {
    Id: id(n),
    RepoTags: tags,
    Created: "1970-01-01T00:00:01Z",
    Metadata: { LastTagTime: time },
    Config: {
      Labels: {
        [pathKey]: bundleHash(n),
        "org.hallohuman.terminfo.kitty.preset": "current",
        ...(managed && { "org.hallohuman.terminfo.managed": "1" }),
      },
    },
  }
  write(join(dir, id(n)), [row])
  return row
}
function receipt(n: number, run = n, mux = "tmux", partial = false) {
  const runId = String(run).padStart(32, "0")
  const raw = join(dir, runId, "raw"),
    prep = join(dir, runId, "prep")
  mkdirSync(raw, { recursive: true })
  mkdirSync(join(prep, "bundle"), { recursive: true })
  const frozen = write(join(prep, "bundle/index.js"), { bytes: "fixture" })
  write(join(prep, "image-inspect.json"), [image(n)])
  const digest = "ab".repeat(32)
  const selection = partial ? { selectedIDs: ["x"] } : {}
  const host = {
    schemaVersion: 1,
    kind: "linux-xvfb-container",
    runId,
    collectedAt: old,
    preset: "current",
    clipboardProfile: "default",
    declaredTarget: { kind: mux ? "mux" : "app", id: mux || "kitty", os: "linux" },
    sourceArtifact: { target: { id: "kitty" } },
    runtime: {
      imageId: id(n),
      imageTarSha256: digest,
      arch: "amd64",
      nixLockRevision: "ab".repeat(20),
      sourceRevision: "ab".repeat(20),
      rootRevision: "ab".repeat(20),
      sourceTreeStatus: "clean",
      suiteHash: "acc2e2819744",
    },
    runnerArtifact: { frozenRunnerSha256: frozen, buildReceiptSha256: digest },
    ...selection,
  }
  const hostSha256 = write(join(raw, "host-measured.json"), host)
  const capture = write(join(raw, "v3-capture.json"), { schemaVersion: 4, runId })
  const containerSha256 = write(join(raw, "container-receipt.json"), {
    runId,
    probeRun: { runId, sha256: capture },
    ...selection,
  })
  const sha256 = write(join(raw, "v3-run.draft.json"), {
    schemaVersion: 4,
    source: { kind: "live" },
    runId,
    measuredAt: new Date(Date.UTC(2026, 0, 1 + run, 1)).toISOString(),
    subject: { kind: mux ? "mux" : "term", id: mux || "kitty", outerTerminal: mux ? "kitty" : undefined, os: "linux" },
    rawReplies: {
      "collector.httpResponseSha256": capture,
      "collector.selectionSource": partial ? "explicit" : "cohort",
    },
  })
  const path = join(raw, "run-receipt.json")
  write(path, {
    ...host,
    receiptInputs: { hostSha256, containerSha256 },
    probeRun: { runId, sha256, path: "v3-run.draft.json" },
  })
  return path
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "term-retention-"))
  writeFileSync(join(dir, "calls"), "")
  writeFileSync(
    join(dir, "docker"),
    `#!/usr/bin/env bash
set -eu
cd "$FIXTURE"
echo "$*" >> calls
case "$1 $2" in
  "image ls") for f in sha256:*; do jq -r '.[0] | .Id as $id | .RepoTags[] | $id+" "+.' "$f"; done;;
  "image inspect") cat "$3";;
  "image tag") if [[ "$REFUSE" == "noop" ]]; then exit 0; fi
    for f in sha256:*; do
      jq --arg tag "$4" '.[0].RepoTags -= [$tag]' "$f" > new && mv new "$f"
    done
    jq --arg tag "$4" '.[0].RepoTags += [$tag] | .[0].Metadata.LastTagTime = "2026-01-08T00:00:00Z"' "$3" > new && mv new "$3";;
  "image rm") [[ "$3" == --no-prune && "$4" != "$REFUSE" ]];;
  "ps --all") if [[ "$*" == *"${id(10)}"* ]]; then echo stopped; fi;;
  "system df") if [[ "$REFUSE" == "df" && -f seen ]]; then exit 91; fi; touch seen; echo 'Images 92GB';;
  *) echo "unexpected docker $*" >&2; exit 87;;
esac
`,
    { mode: 0o755 },
  )
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
function invoke(args: string[], refuse = "") {
  return spawnSync("bun", [join(import.meta.dirname, "linux-image-retention.ts"), "--json", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: dir + ":" + process.env.PATH, FIXTURE: dir, REFUSE: refuse },
  })
}
function list(paths: string[]) {
  const r = invoke(paths)
  expect(r.status, r.stderr).toBe(0)
  return JSON.parse(r.stdout)
}
it("lists only proven superseded hashes, rechecks, then removes by exact ID", () => {
  const paths = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => receipt(n))
  paths.push(receipt(7, 16), receipt(21), receipt(17, 17, "screen"), receipt(18, 18, ""), receipt(19, 19, "tmux", true))
  image(2, ["terminfo-xterm-probe:hold-32605"])
  image(3, ["terminfo-wezterm-probe:hold-32605"])
  image(4, [appTag(4), "some:alias"])
  image(5, ["terminfo-kitty-probe:current"])
  image(6, [appTag(6)], new Date().toISOString())
  image(8, [appTag(8)], old, false)
  image(9, [appTag(9)], "2026-01-02T02:00:00Z")
  image(11, [appTag(11), "terminfo-hold:failed-run"])
  image(12, [appTag(12)], "unknown")
  write(join(dir, id(13)), [{ Id: id(13), RepoTags: [appTag(13)] }])
  image(14, [appTag(14), "terminfo-keep:kitty-other"])
  write(join(dir, id(15)), [{ ...image(15), Config: { Labels: { "org.hallohuman.terminfo.managed": "1" } } }])
  image(20) // crash before receipt
  const plan = list(paths)
  expect(plan.remove.map((x: { id: string }) => x.id)).toEqual([id(1)])
  expect(calls()).not.toMatch(/image (tag|rm)/)
  expect(plan.kept.some((x: { id: string }) => x.id === id(20))).toBe(true)
  const result = invoke(["--apply", plan.token, ...paths])
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).removed).toBe(1)
  expect(calls()).toContain("image tag " + id(21) + " " + keep)
  expect(calls()).toContain("image tag " + id(17) + " terminfo-keep:kitty-screen")
  expect(calls()).toContain("image tag " + id(18) + " terminfo-keep:kitty")
  expect(
    calls()
      .split("\n")
      .filter((x) => x.startsWith("image rm")),
  ).toEqual(["image rm --no-prune " + id(1)])
})
it("refuses changed plans and reports Docker refusal without counting a removal", () => {
  const paths = [receipt(1), receipt(2)]
  const { token } = list(paths)
  image(1, [appTag(1), "hold:case"])
  expect(invoke(["--apply", token, ...paths]).status).not.toBe(0)
  expect(calls()).not.toMatch(/image (tag|rm)/)
  image(1)
  const r = invoke(["--apply", token, ...paths], id(1))
  expect(r.status).not.toBe(0)
  expect(r.stderr).toContain(id(1))
  expect(JSON.parse(r.stdout).removed).toBe(0)
})
it("refuses missing inputs, unknown options and mismatched receipt bytes before Docker writes", () => {
  const path = receipt(1)
  write(join(dir, "1".padStart(32, "0"), "raw", "v3-run.draft.json"), {})
  for (const args of [[], ["--oops"], ["missing/run-receipt.json"], [path]]) {
    const r = invoke(args)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain("Linux image retention failed")
  }
  expect(calls()).toBe("")
})

it("rejects an image whose last tag is recent even if the stored inspection matches, and all legacy IDs regardless of labels", () => {
  const paths = [receipt(1), receipt(2), receipt(99, 0)]
  const recent = image(1, [appTag(1)], new Date().toISOString())
  write(join(dirname(paths[0]!), "../prep/image-inspect.json"), [recent])
  const plan = list(paths)
  expect(plan.remove).toEqual([])
  expect(plan.kept).toContainEqual({ id: legacyId, reason: expect.stringMatching(/legacy/) })
})
it("does not move an existing keep backwards without its receipt or trust a claimed successful tag without readback", () => {
  const paths = [receipt(1), receipt(2)]
  image(3, [appTag(3), keep])
  const blocked = list(paths)
  expect(blocked.moves).toEqual([])
  expect(blocked.remove).toEqual([])
  image(3)
  const { token } = list(paths)
  const result = invoke(["--apply", token, ...paths], "noop")
  expect(result.status).not.toBe(0)
  expect(calls()).not.toContain("image rm")
})
it("still reports the removed count if the final Docker storage reading fails", () => {
  const paths = [receipt(1), receipt(2)]
  const result = invoke(["--apply", list(paths).token, ...paths], "df")
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain("system df")
  expect(JSON.parse(result.stdout)).toMatchObject({ removed: 1, observed: expect.stringMatching(/unknown/) })
})

// Regression cases from the independent review of 17d62b31. A later load can leave no new receipt.
it("does not authorize the January 7 load with January 2 evidence and a replaced prep file", () => {
  const first = receipt(1),
    next = receipt(2)
  const later = image(1, [appTag(1)], "2026-01-07T00:00:00Z")
  const paths = [first, next]
  expect(list(paths).remove).toEqual([])
  write(join(dirname(first), "../prep/image-inspect.json"), [later])
  expect(list(paths).remove).toEqual([])
})

it("does not move the January 6 keep backwards when only the January 2 and 3 receipts are supplied", () => {
  const first = receipt(1),
    next = receipt(2),
    latest = receipt(1, 5)
  image(1, [appTag(1), keep], "2026-01-07T00:00:00Z")
  expect(list([first, next, latest]).moves).toEqual([])
  const stale = list([first, next])
  expect(stale.moves).toEqual([])
  expect(stale.remove).toEqual([])
})

it("never treats a reload between keep and inspect as permission after handover", () => {
  const a = receipt(1),
    b = receipt(2)
  const apply = (paths: string[]) => {
    const plan = list(paths)
    expect(plan.moves).toHaveLength(1)
    const result = invoke(["--apply", plan.token, ...paths])
    expect(result.status, result.stderr).toBe(0)
  }
  apply([a])
  const witness = join(dirname(a), "../prep/retention-keep.json")
  const saved = readFileSync(witness, "utf8")
  writeFileSync(witness, saved.replace(id(1), id(2)))
  expect(list([a, b]).moves).toEqual([])
  writeFileSync(witness, saved)
  apply([a, b])
  // The Nix tag retains the overlapping load time, even after the keep alias moved.
  expect(list([a, b]).remove).toEqual([])
  // Without the intervening load, Docker now reports the original Nix reference's time.
  image(1)
  expect(list([a, b]).remove.map((r: { id: string }) => r.id)).toEqual([id(1)])
  image(1, [appTag(1)], "2026-01-09T00:00:00Z")
  expect(list([a, b]).remove).toEqual([])
})
it("keeps an image with an invalid timestamp or a tag one nanosecond after the bound host observation", () => {
  const paths = [receipt(1), receipt(2)]
  for (const time of ["2026-01-01T00:00:00.000000002Z", "2025", "2025-02-30T00:00:00Z"]) {
    image(1, [appTag(1)], time)
    expect(list(paths).remove).toEqual([])
  }
})

it("keeps another capture's image even when its load precedes the host receipt, and rejects missing labels", () => {
  const paths = [receipt(1), receipt(2)]
  const row = image(1, [appTag(1)], "2026-01-01T00:00:05Z")
  const hostPath = join(dirname(paths[0]!), "host-measured.json")
  const host = JSON.parse(readFileSync(hostPath, "utf8"))
  host.collectedAt = "2026-01-01T00:00:08Z"
  const completed = JSON.parse(readFileSync(paths[0]!, "utf8"))
  completed.collectedAt = host.collectedAt
  completed.receiptInputs.hostSha256 = write(hostPath, host)
  write(paths[0]!, completed)
  for (const label of [bundleHash(3), undefined]) {
    write(join(dir, id(1)), [{ ...row, Config: { Labels: { ...row.Config.Labels, [pathKey]: label } } }])
    expect(list(paths).remove).toEqual([])
  }
  const newest = image(2)
  write(join(dir, id(2)), [{ ...newest, Config: { Labels: { ...newest.Config.Labels, [pathKey]: bundleHash(1) } } }])
  expect(list(paths).moves).toEqual([])
})
