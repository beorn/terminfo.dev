/**
 * @failure Content validation accepts a run the canonical decoder rejects, or retains another schema reader.
 * @level l2
 * @consumer Content-validation CLI before the site build.
 * @testonly none
 * @reach fs-walk vendor/terminfo.dev/content/**
 */
import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, test } from "vitest"

// Hang guards only: derived from no timing, 10 min per run is ~20x the slowest wall measured under load (~30 s per
// run at load 74, 212 s for the seven) so they can never judge speed. A wedged validator must fail loudly, not hang the suite silently.
const PER_RUN_HANG_GUARD_MS = 10 * 60_000
const OUTER_HANG_GUARD_MS = 75 * 60_000

/** The content folders the validator reads that a work environment leaves out of its checkout by default. */
const SPARSE_CONTENT = ["artifacts"] as const

/**
 * 39601: `yrd env open` leaves content/artifacts out of a checkout unless asked for it. Without the folder the
 * validator prints one line per missing artifact (131,282 of them), which overflows the spawn's output buffer, so
 * the test failed after 47 s on "spawnSync bun ENOBUFS" and never said what was missing. Name it before anything
 * is built or run.
 */
function requireContent(source: string): void {
  const missing = SPARSE_CONTENT.map((name) => `content/${name}`).filter((path) => !existsSync(join(source, path)))
  if (missing.length === 0) return
  throw new Error(
    `this checkout leaves out ${missing.join(", ")}, which the validator reads. ` +
      `Add it with: git -C ${source} sparse-checkout add ${missing.join(" ")} ` +
      `(or open the environment with: yrd env open --full)`,
  )
}

/**
 * The validator's content root for a test: links into the live tree, nothing copied. Copying `content` put 7.8 GB
 * into TMPDIR on every run, and TMPDIR is a memory filesystem on the fleet host: that copy was 9 GB of the command
 * slice when its 40 GB cap killed a seat's command (39539).
 *
 * Each entry of `content` is ONE link, so anything removed or written under a linked directory changes the live
 * tree: never do that. A directory named in `ownDirs` is instead a real directory holding one link per file, so a
 * file in it can be swapped for the test's own copy with `own`. Measured 2026-11-29: a link per file for all
 * 129,180 artifacts made each validator run 40% slower (73-83 s against 54-60 s under load); one link for the
 * directory costs nothing.
 */
function linkContent(source: string, target: string, ownDirs: readonly string[]): void {
  mkdirSync(target)
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory() && ownDirs.includes(entry.name)) {
      mkdirSync(to)
      for (const name of readdirSync(from)) symlinkSync(join(from, name), join(to, name))
    } else symlinkSync(from, to)
  }
}

/** Swap a link for the test's own copy before editing it: a write through the link would change the live tree. */
function own(path: string): string {
  if (lstatSync(path).isSymbolicLink()) {
    const bytes = readFileSync(path)
    rmSync(path)
    writeFileSync(path, bytes)
  }
  return path
}

/** Bytes of real files under a directory; a link counts as nothing and is never followed. */
function realBytes(dir: string): number {
  let bytes = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) bytes += realBytes(path)
    else if (entry.isFile()) bytes += lstatSync(path).size
  }
  return bytes
}

test("a checkout that leaves out content/artifacts is named, and nothing is run (39601)", () => {
  const source = mkdtempSync(join(tmpdir(), "terminfo-validate-sparse-"))
  try {
    mkdirSync(join(source, "content"))
    expect(() => requireContent(source)).toThrow(
      `this checkout leaves out content/artifacts, which the validator reads. ` +
        `Add it with: git -C ${source} sparse-checkout add content/artifacts`,
    )
    mkdirSync(join(source, "content", "artifacts"))
    expect(() => requireContent(source)).not.toThrow()
  } finally {
    rmSync(source, { recursive: true, force: true })
  }
})

// #39553 (@cto 720be496): a per-run 60 s budget failed at load 60 while the validator's answer was right, so it
// measured the host, not the validator. The run's only load-independent cost is its input: today's corpus is
// 52.5 s of CPU (user 38.3 + sys 14.2, measured 2026-11-29 at load 45) against 9.7-10.9 s of wall on the
// 2026-11-17 corpus — the cost follows corpus size, and at load 75 the same work took 53.7-60.3 s of wall with
// the same answer. So there is no time limit here at all: every run's OUTCOME is what this test judges, and a
// hang is caught by the two constants above, which are hang guards and never a performance budget.
//
// Seven whole-corpus runs are a choice, not an accident: validate.ts validates the whole tree and takes no scope
// argument, so each refusal path — the clean baseline, one missing catalog row, one listed artifact not on disk,
// one invented stored grade, and three retired schemaVersions — can only be shown by running the validator again
// on the mutated corpus. Only the baseline needs the corpus to be CLEAN; the other six need it to be the same
// corpus the baseline just passed on. A cut-down corpus is no substitute: a one-run tree reports 1480 errors of
// its own, so a message found there would not prove the mutation was what got caught.
test(
  "validates retained runs through the canonical decoder and names rejected input",
  { timeout: OUTER_HANG_GUARD_MS },
  () => {
    const source = join(import.meta.dirname, "..")
    requireContent(source)
    const root = mkdtempSync(join(tmpdir(), "terminfo-validate-"))
    try {
      linkContent(join(source, "content"), join(root, "content"), ["probes-apps"])
      cpSync(join(source, "scripts"), join(root, "scripts"), { recursive: true })
      // 39539: the tree this test builds stays small. Only the scripts are real files here.
      expect(realBytes(root)).toBeLessThan(100 * 1024 * 1024)
      const liveFeatures = readFileSync(join(source, "content/features.json"))
      const liveRun = readFileSync(
        join(source, "content/probes-apps/alacritty-0.17.0-linux-f504922f67f074794c588cf3a14e2114.json"),
      )
      for (const name of ["packages", "docs", "node_modules"]) {
        symlinkSync(join(source, name), join(root, name), "dir")
      }
      const script = join(root, "scripts", "validate.ts")
      // bun, as the scripts run (package.json, CI): a Node-launched vitest would hand validate.ts to Node, whose
      // strip-only TypeScript refuses corpus-placement.ts's parameter property (33336).
      // The answer, not the clock, decides (#39553): the only timeout is the hang guard, and when it fires the failure
      // names the run and its stderr tail instead of looking like a slow host.
      const stderrTail = (text: string | null): string => (text ?? "").split("\n").slice(-20).join("\n")
      let spawned = 0
      const run = () => {
        const attempt = ++spawned
        const result = spawnSync("bun", [script], { encoding: "utf8", timeout: PER_RUN_HANG_GUARD_MS })
        if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
          throw new Error(
            `validate run ${attempt} hung past the 10-minute hang guard (not a performance budget)\n` +
              `stderr tail:\n${stderrTail(result.stderr)}`,
          )
        }
        return result
      }
      const baseline = run()
      expect(baseline.error).toBeUndefined()
      expect(baseline.status, baseline.stdout + baseline.stderr).toBe(0)
      expect(baseline.stdout).toContain("0 errors")
      const featuresPath = own(join(root, "content/features.json"))
      const features = readFileSync(featuresPath, "utf8")
      const catalog = JSON.parse(features) as Record<string, unknown>
      delete catalog["input.modify-other-keys"]
      writeFileSync(featuresPath, JSON.stringify(catalog))
      const missingFeature = run()
      expect(missingFeature.status, missingFeature.stdout + missingFeature.stderr).toBe(1)
      expect(missingFeature.stdout + missingFeature.stderr).toContain(
        'Probe definition "input.modify-other-keys" has no features.json catalog row',
      )
      writeFileSync(featuresPath, features)
      // 35009: a listed artifact that is not in content/artifacts is an error that names the run, the ref and the file.
      // content/artifacts is one link to the live directory (39539), so the run lists a file that is not there
      // instead of this test removing one that is.
      const listingRun = own(
        join(root, "content/probes-apps/alacritty-0.17.0-linux-f504922f67f074794c588cf3a14e2114.json"),
      )
      const listingText = readFileSync(listingRun, "utf8")
      const listing = JSON.parse(listingText) as { screenshotRefs: string[] }
      if (listing.screenshotRefs[0] === undefined) throw new Error("fixture run lists no screenshot")
      const listedRef = `sha256:${"0".repeat(64)}`
      expect(existsSync(join(source, "content/artifacts", `${"0".repeat(64)}.png`))).toBe(false)
      listing.screenshotRefs[0] = listedRef
      writeFileSync(listingRun, JSON.stringify(listing))
      const missingArtifact = run()
      expect(missingArtifact.status, missingArtifact.stdout + missingArtifact.stderr).toBe(1)
      expect(missingArtifact.stdout).toContain(
        `alacritty-0.17.0-linux-f504922f67f074794c588cf3a14e2114.json lists screenshot ${listedRef}, but content/artifacts/${listedRef.slice("sha256:".length)}.png is missing`,
      )
      writeFileSync(listingRun, listingText)
      const path = listingRun
      const raw = JSON.parse(readFileSync(path, "utf8")) as { results: Array<{ status: string }> }
      // Metadata-only inventory previously accepted an invalid stored grade without decoding the run.
      raw.results[0]!.status = "invented-grade"
      writeFileSync(path, JSON.stringify(raw))
      const malformed = run()
      expect(malformed.error).toBeUndefined()
      expect(malformed.status, malformed.stdout + malformed.stderr).toBe(1)
      expect(malformed.stdout + malformed.stderr).toMatch(/alacritty.*invalid probe status/)
      for (const schemaVersion of [undefined, 3, 5]) {
        writeFileSync(path, JSON.stringify({ schemaVersion, terminal: "alacritty", results: {} }))
        const retired = run()
        expect(retired.status, retired.stdout + retired.stderr).toBe(1)
        expect(retired.stdout + retired.stderr).toContain("unsupported schemaVersion")
      }
      // 39539: every edit above went to the test's own copy; the live files it stood in for are untouched.
      expect(readFileSync(join(source, "content/features.json")).equals(liveFeatures)).toBe(true)
      expect(
        readFileSync(
          join(source, "content/probes-apps/alacritty-0.17.0-linux-f504922f67f074794c588cf3a14e2114.json"),
        ).equals(liveRun),
      ).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)
