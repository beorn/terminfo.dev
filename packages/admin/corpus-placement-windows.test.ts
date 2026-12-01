/**
 * @failure Windows collection can attribute a run to an unmeasured executable or accept an invalid hosted Mesa receipt.
 * @level l1
 * @consumer Corpus placement of Windows terminal collection
 * @reach fs-read vendor/terminfo.dev/content/features.json vendor/terminfo.dev/content/suites/4b01b0117e18.json vendor/terminfo.dev/test-fixtures/probes-apps/windows-terminal-admission-current.json
 * @reach fs-walk <fixture-only: isolated run and content directories>
 * @testonly none
 */
import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test } from "vitest"
import { parseSuiteManifest, parseRun, decodeCollectorDraft } from "@terminfo/run-parser"
import { placeSuiteManifest, prepareCollectedRun, writePreparedRun } from "./corpus-placement.ts"
import { derivedSuiteManifest, probeSuiteSnapshot } from "./versions.ts"

/** The publisher's factual checks and its write, without placement-checks.ts's downgrade and index checks (#37256). */
const placeCollectedRun = async (...args: Parameters<typeof prepareCollectedRun>): Promise<string> =>
  writePreparedRun(await prepareCollectedRun(...args)).destination

const dirs: string[] = []
afterEach(() => {
  // raw-delete-allow: dirs contains only fixture directories created by this test's mkdtempSync.
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const hash = (value: string) => createHash("sha256").update(value).digest("hex")
const root = join(import.meta.dirname, "../..")

// These are the same hosted measurement fields and app launches used by the retired admission tests.
function hostedReceipt(jobId: string) {
  const sample = {
    machineIdSha256: hash(`Windows-${jobId}-machine`),
    productUuidSha256: hash(`${jobId}-platform`),
    bootIdSha256: hash(`Windows-${jobId}-boot`),
  }
  return {
    schemaVersion: 1,
    kind: "github-hosted-runner",
    runId: hash(`Windows-${jobId}`).slice(0, 32),
    collectedAt: "2026-10-07T06:00:00Z",
    job: {
      repository: "beorn/terminfo.dev",
      workflow: "collect",
      workflowRef: "collect.yml@main",
      githubRunId: "37583024982",
      githubRunAttempt: "1",
      job: "collect",
      jobId,
    },
    runner: {
      environment: "github-hosted",
      name: `runner-${jobId}`,
      os: "Windows",
      arch: "X64",
      imageOS: "fixture",
      imageVersion: "1",
      trackingId: hash(jobId),
    },
    vm: { identityAtJobStart: { ...sample }, identityAtCollection: { ...sample } },
  }
}
const windowsLaunch = {
  platform: "win32",
  executablePath: String.raw`C:\runner\WindowsTerminal.exe`,
  productVersion: "1.23.20211.0",
  executableSha256: "c3".repeat(32),
  sourceArtifact: { kind: "portable-zip", path: String.raw`C:\runner\wt.zip`, sha256: "d4".repeat(32) },
}
const alacrittyLaunch = {
  platform: "win32",
  executablePath: String.raw`D:\a\_temp\alacritty\alacritty.exe`,
  productVersion: "0.17.0",
  executableSha256: "5ad70ddc5c2a2bfe84084a2c4c73558e9360914f035a902d7a69277be7249f1f",
  sourceArtifact: {
    kind: "portable-exe",
    path: String.raw`D:\a\_temp\measurement-artifacts\Alacritty-v0.17.0-portable.exe`,
    sha256: "5ad70ddc5c2a2bfe84084a2c4c73558e9360914f035a902d7a69277be7249f1f",
  },
  mesaRenderer: {
    upstream: "https://github.com/mmozeiko/build-mesa",
    version: "26.2.5",
    archivePath: String.raw`D:\a\_temp\measurement-artifacts\mesa-llvmpipe-x64-26.2.5.7z`,
    archiveSha256: "d1b713ca2a7fba47a50c058099f13c435ddb76a16a422c334e4d787f9755a31d",
    dlls: [
      {
        name: "opengl32.dll",
        path: String.raw`D:\a\_temp\alacritty\opengl32.dll`,
        sha256: "8ddc061ee752fff06ae682de0ac2e010926d76a93c1aecc4c206adee771856e1",
      },
    ],
  },
}
const weztermLaunch = {
  platform: "win32",
  executablePath: String.raw`D:\a\_temp\wezterm\wezterm-gui.exe`,
  productVersion: "20240203-110809-5046fc22",
  executableSha256: "9491ca934f32d008329ae084e88305975b16a89f830af7df5750a6186b59f4ce",
  sourceArtifact: {
    kind: "portable-zip",
    path: String.raw`D:\a\_temp\measurement-artifacts\WezTerm-windows-20240203-110809-5046fc22.zip`,
    sha256: "57e5d03b585303d81e8b8e96d1230362852eb39aca92b3b29c7a42cfb82f9ac4",
  },
}
const conhostLaunch = {
  platform: "win32",
  executablePath: String.raw`C:\Windows\System32\conhost.exe`,
  productVersion: "10.0.26100.1",
  executableSha256: "90762b15cdaee050c8df83f06739597f9e38cf7b3f84b8b99e1a7ab48ded3791",
  sourceArtifact: {
    kind: "preinstalled-exe",
    path: String.raw`C:\Windows\System32\conhost.exe`,
    sha256: "90762b15cdaee050c8df83f06739597f9e38cf7b3f84b8b99e1a7ab48ded3791",
    imageOS: "fixture",
    imageVersion: "1",
  },
}
const minttyLaunch = {
  platform: "win32",
  executablePath: String.raw`C:\Program Files\Git\usr\bin\mintty.exe`,
  productVersion: "3.8.3",
  executableSha256: "c42538dcb59ddc4b46001d50480fb2c5962e957c3022aadc70a8ca0266221ff7",
  sourceArtifact: {
    kind: "preinstalled-exe",
    path: String.raw`C:\Program Files\Git\usr\bin\mintty.exe`,
    sha256: "c42538dcb59ddc4b46001d50480fb2c5962e957c3022aadc70a8ca0266221ff7",
    imageOS: "fixture",
    imageVersion: "1",
  },
}
async function fixture(app: "windows-terminal" | "alacritty" | "wezterm" | "conhost" | "mintty" = "windows-terminal") {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-windows-placement-"))
  dirs.push(dir)
  const content = join(dir, "content")
  mkdirSync(content)
  copyFileSync(join(root, "content/features.json"), join(content, "features.json"))
  for (const name of ["probes-apps", "probes-libs", "probes-mux"]) mkdirSync(join(content, name))
  const manifestPath = join(root, "content/suites/4b01b0117e18.json")
  const historical = parseSuiteManifest(manifestPath, readFileSync(manifestPath, "utf8"))
  const manifest = await derivedSuiteManifest(probeSuiteSnapshot())
  const specimenPath = join(root, "test-fixtures/probes-apps/windows-terminal-admission-current.json")
  const bytes = readFileSync(specimenPath, "utf8")
  const parsed = parseRun(specimenPath, bytes, historical.catalogIds!, new Map([[historical.probeHash, historical]]))
  if (!parsed.sourceRevision) throw new Error("Windows fixture has no source revision")
  const decoded = decodeCollectorDraft(specimenPath, bytes, historical, parsed.sourceRevision)
  if (decoded.kind !== "captured") throw new Error("Windows fixture is not captured")
  const launch = structuredClone(
    app === "alacritty"
      ? alacrittyLaunch
      : app === "wezterm"
        ? weztermLaunch
        : app === "conhost"
          ? conhostLaunch
          : app === "mintty"
            ? minttyLaunch
            : windowsLaunch,
  )
  const launchWithMesa: {
    platform: string
    executablePath: string
    productVersion: string
    executableSha256: string
    sourceArtifact: { kind: string; path: string; sha256: string; imageOS?: string; imageVersion?: string }
    mesaRenderer?: typeof alacrittyLaunch.mesaRenderer
    argv?: string[]
  } = {
    ...launch,
    ...(app === "alacritty" ? { mesaRenderer: structuredClone(alacrittyLaunch.mesaRenderer) } : {}),
  }
  // The frozen specimen predates later catalogue rows (OSC 7577/88, #38699; OSC 7501, #38743). A run of the current suite carries every
  // row, so each one the specimen lacks is added as the same Probe to-do the specimen's own rows hold.
  const recorded = new Set(decoded.run.results.map((result) => result.featureId))
  const catalogue = Object.keys(JSON.parse(readFileSync(join(root, "content/features.json"), "utf8")) as object)
  const added = catalogue
    .filter((id) => id !== "$comment" && !recorded.has(id))
    .map((featureId) => ({
      featureId,
      status: "test-todo" as const,
      attempt: { scope: "none" as const },
      tests: [],
      reason: "Required probe test has not started",
    }))
  const run = {
    ...decoded.run,
    results: [...decoded.run.results, ...added] as typeof decoded.run.results,
    probeHash: manifest.probeHash,
    suiteId: manifest.probeHash,
    origin: {
      ...decoded.run.origin,
      appLaunch: launchWithMesa,
    },
  }
  if (app === "alacritty") {
    run.subject = { ...run.subject, id: "alacritty", version: "0.17.0" }
    run.intendedSubject = { ...run.intendedSubject, id: "alacritty", version: "0.17.0" }
    run.rawReplies["collector.xtversion"] = "\x1b[?61;6;7;21;22;23;24;28;32;42c"
    run.rawReplies["device.primary-da"] = "\x1b[?61;6;7;21;22;23;24;28;32;42c"
  }
  if (app === "wezterm") {
    run.subject = { ...run.subject, id: "wezterm", version: "20240203-110809-5046fc22" }
    run.intendedSubject = { ...run.intendedSubject, id: "wezterm", version: "20240203-110809-5046fc22" }
    run.rawReplies["collector.xtversion"] =
      "\x1b[?61;6;7;22;23;24;28;32;42c\x1bP>|WezTerm 20240203-110809-5046fc22\x1b\\"
    run.rawReplies["device.primary-da"] = "\x1b[?61;6;7;22;23;24;28;32;42c"
  }
  if (app === "conhost") {
    run.subject = { ...run.subject, id: "conhost", version: "10.0.26100.1" }
    run.intendedSubject = { ...run.intendedSubject, id: "conhost", version: "10.0.26100.1" }
    run.rawReplies["collector.xtversion"] = "\x1b[?61;1;6;7;21;22;23;24;28;32;42c"
    run.rawReplies["device.primary-da"] = "\x1b[?61;1;6;7;21;22;23;24;28;32;42c"
  }
  if (app === "mintty") {
    run.subject = { ...run.subject, id: "mintty", version: "3.8.3" }
    run.intendedSubject = { ...run.intendedSubject, id: "mintty", version: "3.8.3" }
    run.rawReplies["collector.xtversion"] = "\x1b[?61;6;7;21;22;23;24;28;32;42c\x1bP>|mintty 3.8.3\x1b\\"
    run.rawReplies["device.primary-da"] = "\x1b[?61;6;7;21;22;23;24;28;32;42c"
  }
  const source = join(dir, "run.json")
  const cite = (appLaunch: unknown = launch, runnerOS = "Windows") => {
    const jobId =
      app === "alacritty"
        ? "1005"
        : app === "wezterm"
          ? "1007"
          : app === "conhost"
            ? "1009"
            : app === "mintty"
              ? "1011"
              : "1003"
    const host = { ...hostedReceipt(jobId), appLaunch }
    host.runner.os = runnerOS
    const bytes = JSON.stringify(host)
    writeFileSync(join(dir, "host-measured.json"), bytes)
    run.rawReplies["collector.disposableOwnership"] = JSON.stringify({
      kind: host.kind,
      runId: host.runId,
      collectedAt: host.collectedAt,
      receiptSha256: hash(bytes),
    })
  }
  cite()
  return { run, source, content, manifest, launch, cite }
}

// Hosted placement must reject an OS without a ratified identity source; existing receipt
// parsing only validates that runner.os is nonempty, so an unrecognized value otherwise passes.
test.each(["Plan9", "constructor", "toString"])("rejects hosted runner OS %s", async (os) => {
  const f = await fixture()
  f.cite(f.launch, os)
  writeFileSync(f.source, JSON.stringify(f.run))
  await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(/runner\.os.*no ratified identity/)
  expect(readdirSync(join(f.content, "probes-apps"))).toEqual([])
  expect(existsSync(join(f.content, "suites"))).toBe(false)
})

// Accepted: the recorded Windows executable, target, hosted receipt and measured launch must agree.
// Old assessor tests never exercised the actual writer or proved refusal leaves no corpus record.
test.each([
  "valid",
  "valid-argv",
  "argv-mismatch",
  "version",
  "version-and-launch",
  "digest",
  "path",
  "artifact",
  "missing",
  "shared",
  "target",
  "unknown",
] as const)("Windows hosted placement: %s", async (fault) => {
  const f = await fixture()
  if (fault === "valid-argv" || fault === "argv-mismatch") {
    f.run.origin.appLaunch.argv = ["C:\\invoked\\wt.exe", "--token=[redacted]", "value with spaces"]
    f.cite({ ...f.launch, argv: fault === "valid-argv" ? f.run.origin.appLaunch.argv : ["C:\\different\\wt.exe"] })
  }
  if (fault === "version" || fault === "version-and-launch") f.run.subject.version = "9.99.1"
  if (fault === "version-and-launch") f.run.origin.appLaunch.productVersion = "9.99.1"
  if (fault === "digest") f.run.origin.appLaunch.executableSha256 = "b7".repeat(32)
  if (fault === "path") f.run.origin.appLaunch.executablePath = String.raw`C:\other\WindowsTerminal.exe`
  if (fault === "artifact") f.run.origin.appLaunch.sourceArtifact.sha256 = "e5".repeat(32)
  if (fault === "missing") delete f.run.rawReplies["collector.disposableOwnership"]
  if (fault === "shared") f.run.rawReplies["collector.disposableOwnership"] = JSON.stringify({ kind: "shared" })
  if (fault === "target") {
    f.run.subject.os = "linux"
    f.run.intendedSubject.os = "linux"
  }
  if (fault === "unknown") {
    f.run.subject.version = "unknown"
    f.run.origin.appLaunch.productVersion = "unknown"
    f.cite(f.run.origin.appLaunch)
  }
  writeFileSync(f.source, JSON.stringify(f.run))
  if (fault === "valid" || fault === "valid-argv") {
    expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
  } else {
    const errors = {
      version: /identity-replies-mismatch/,
      "argv-mismatch": /appLaunch/,
      "version-and-launch": /origin\.appLaunch\.productVersion differs/,
      digest: /origin\.appLaunch\.executableSha256 differs/,
      path: /origin\.appLaunch\.executablePath differs/,
      artifact: /origin\.appLaunch\.sourceArtifact differs/,
      missing: /requires a cited github-hosted-runner/,
      shared: /requires a cited github-hosted-runner/,
      target: /identity-replies-mismatch/,
      unknown: /identity-replies-mismatch/,
    }
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(errors[fault])
    expect(readdirSync(join(f.content, "probes-apps"))).toEqual([])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// Accepted: Windows Alacritty must identify its measured executable and exactly the pinned Mesa DLL set.
// The retired assessor never exercised the placement preflight and its no-write guarantee.
test.each(["valid", "wrong-da", "missing-mesa", "wrong-executable", "extra-dll"] as const)(
  "Windows Alacritty Mesa placement: %s",
  async (fault) => {
    const f = await fixture("alacritty")
    if (fault === "wrong-da") {
      f.run.rawReplies["collector.xtversion"] = "\x1b[?6c"
      f.run.rawReplies["device.primary-da"] = "\x1b[?6c"
    }
    if (fault === "missing-mesa") delete f.run.origin.appLaunch.mesaRenderer
    if (fault === "wrong-executable") f.run.origin.appLaunch.executablePath = String.raw`C:\runner\WindowsTerminal.exe`
    if (fault === "extra-dll") {
      f.run.origin.appLaunch.mesaRenderer!.dlls.push({
        name: "libglapi.dll",
        path: String.raw`D:\a\_temp\alacritty\libglapi.dll`,
        sha256: "e6".repeat(32),
      })
      f.cite(f.run.origin.appLaunch)
    }
    writeFileSync(f.source, JSON.stringify(f.run))
    if (fault === "valid") {
      expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
    } else {
      const error = fault === "extra-dll" ? /not exactly the Mesa3D set opengl32\.dll/ : /identity-replies-mismatch/
      await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(error)
      expect(readdirSync(join(f.content, "probes-apps"))).toEqual([])
      expect(existsSync(join(f.content, "suites"))).toBe(false)
    }
  },
)

// Accepted (#39399): Windows WezTerm runs under ConPTY (so DA1 is ConPTY's ?61;, not native ?65;)
// while WezTerm's own XTVERSION passes through; placement requires ConPTY DA1, matching WezTerm XTVERSION,
// and the measured win32 wezterm-gui.exe portable-zip launch receipt.
test.each([
  "valid",
  "wrong-da",
  "missing-xtversion",
  "wrong-xtversion",
  "non-wezterm-xtversion",
  "wrong-executable",
  "wrong-artifact-kind",
  "version-mismatch",
  "missing-receipt",
] as const)("Windows WezTerm hosted placement: %s", async (fault) => {
  const f = await fixture("wezterm")
  if (fault === "wrong-da") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?65;4;6;18;22;52c\x1bP>|WezTerm 20240203-110809-5046fc22\x1b\\"
    f.run.rawReplies["device.primary-da"] = "\x1b[?65;4;6;18;22;52c"
  }
  if (fault === "missing-xtversion") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?61;6;7;22;23;24;28;32;42c"
  }
  if (fault === "wrong-xtversion") {
    f.run.rawReplies["collector.xtversion"] =
      "\x1b[?61;6;7;22;23;24;28;32;42c\x1bP>|WezTerm 20990101-000000-00000000\x1b\\"
  }
  if (fault === "non-wezterm-xtversion") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?61;6;7;22;23;24;28;32;42c\x1bP>|ghostty 1.3.1\x1b\\"
  }
  if (fault === "wrong-executable") {
    f.run.origin.appLaunch.executablePath = String.raw`D:\a\_temp\wezterm\WindowsTerminal.exe`
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "wrong-artifact-kind") {
    f.run.origin.appLaunch.sourceArtifact = {
      kind: "portable-exe",
      path: String.raw`D:\a\_temp\measurement-artifacts\wezterm-gui.exe`,
      sha256: f.run.origin.appLaunch.executableSha256,
    }
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "version-mismatch") {
    f.run.origin.appLaunch.productVersion = "20240101-000000-00000000"
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "missing-receipt") {
    delete f.run.rawReplies["collector.disposableOwnership"]
  }
  writeFileSync(f.source, JSON.stringify(f.run))
  if (fault === "valid") {
    expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
  } else {
    const error = fault === "missing-receipt" ? /requires a cited github-hosted-runner/ : /identity-replies-mismatch/
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(error)
    expect(readdirSync(join(f.content, "probes-apps"))).toEqual([])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// Accepted (#39390): classic Windows Console Host (conhost.exe) answers DA1 ?61; with no DCS >|
// XTVERSION and carries a measured win32 preinstalled-exe receipt whose runner image agrees with
// host-measured.json (measured on windows-latest, runs 46249710744 & 46253627184).
test.each([
  "valid",
  "wrong-da",
  "unexpected-xtversion",
  "wrong-executable",
  "wrong-artifact-kind",
  "image-mismatch",
  "version-mismatch",
  "non-windows-os",
  "missing-receipt",
] as const)("Windows conhost hosted placement: %s", async (fault) => {
  const f = await fixture("conhost")
  if (fault === "wrong-da") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?62;1;2c"
    f.run.rawReplies["device.primary-da"] = "\x1b[?62;1;2c"
  }
  if (fault === "unexpected-xtversion") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?61;1;6;7;21;22;23;24;28;32;42c\x1bP>|mintty 3.8.3\x1b\\"
  }
  if (fault === "wrong-executable") {
    f.run.origin.appLaunch.executablePath = String.raw`C:\runner\WindowsTerminal.exe`
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "wrong-artifact-kind") {
    f.run.origin.appLaunch.sourceArtifact = {
      kind: "portable-exe",
      path: String.raw`C:\Windows\System32\conhost.exe`,
      sha256: f.run.origin.appLaunch.executableSha256,
    }
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "image-mismatch") {
    f.run.origin.appLaunch.sourceArtifact.imageVersion = "999"
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "version-mismatch") {
    f.run.origin.appLaunch.productVersion = "10.0.19041.1"
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "non-windows-os") {
    f.run.subject.os = "linux"
    f.run.intendedSubject.os = "linux"
  }
  if (fault === "missing-receipt") {
    delete f.run.rawReplies["collector.disposableOwnership"]
  }
  writeFileSync(f.source, JSON.stringify(f.run))
  if (fault === "valid") {
    expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
  } else {
    const error =
      fault === "missing-receipt"
        ? /requires a cited github-hosted-runner/
        : fault === "image-mismatch"
          ? /preinstalled-exe sourceArtifact image.*does not match runner image/
          : /identity-replies-mismatch/
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(error)
    expect(readdirSync(join(f.content, "probes-apps"))).toEqual([])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// Accepted (#39390): Git for Windows mintty runs Win32 children under ConPTY (DA1 ?61;) while
// answering XTVERSION "mintty <version>" and carrying a measured win32 preinstalled-exe receipt
// whose runner image agrees with host-measured.json (measured on windows-latest, run 46253627184).
test.each([
  "valid",
  "wrong-da",
  "missing-xtversion",
  "wrong-xtversion",
  "non-mintty-xtversion",
  "wrong-executable",
  "wrong-artifact-kind",
  "image-mismatch",
  "version-mismatch",
  "non-windows-os",
  "missing-receipt",
] as const)("Windows mintty hosted placement: %s", async (fault) => {
  const f = await fixture("mintty")
  if (fault === "wrong-da") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?1;2c\x1bP>|mintty 3.8.3\x1b\\"
    f.run.rawReplies["device.primary-da"] = "\x1b[?1;2c"
  }
  if (fault === "missing-xtversion") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?61;6;7;21;22;23;24;28;32;42c"
  }
  if (fault === "wrong-xtversion") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?61;6;7;21;22;23;24;28;32;42c\x1bP>|mintty 9.9.9\x1b\\"
  }
  if (fault === "non-mintty-xtversion") {
    f.run.rawReplies["collector.xtversion"] = "\x1b[?61;6;7;21;22;23;24;28;32;42c\x1bP>|WezTerm 3.8.3\x1b\\"
  }
  if (fault === "wrong-executable") {
    f.run.origin.appLaunch.executablePath = String.raw`C:\Windows\System32\conhost.exe`
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "wrong-artifact-kind") {
    f.run.origin.appLaunch.sourceArtifact = {
      kind: "portable-exe",
      path: String.raw`C:\Program Files\Git\usr\bin\mintty.exe`,
      sha256: f.run.origin.appLaunch.executableSha256,
    }
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "image-mismatch") {
    f.run.origin.appLaunch.sourceArtifact.imageOS = "other-image"
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "version-mismatch") {
    f.run.origin.appLaunch.productVersion = "3.7.0"
    f.cite(f.run.origin.appLaunch)
  }
  if (fault === "non-windows-os") {
    f.run.subject.os = "linux"
    f.run.intendedSubject.os = "linux"
  }
  if (fault === "missing-receipt") {
    delete f.run.rawReplies["collector.disposableOwnership"]
  }
  writeFileSync(f.source, JSON.stringify(f.run))
  if (fault === "valid") {
    expect(readFileSync(await placeCollectedRun(f.source, f.manifest, f.content))).toEqual(readFileSync(f.source))
  } else {
    const error =
      fault === "missing-receipt"
        ? /requires a cited github-hosted-runner/
        : fault === "image-mismatch"
          ? /preinstalled-exe sourceArtifact image.*does not match runner image/
          : /identity-replies-mismatch/
    await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(error)
    expect(readdirSync(join(f.content, "probes-apps"))).toEqual([])
    expect(existsSync(join(f.content, "suites"))).toBe(false)
  }
})

// 33109 (@cto 0e10dc13): the suite command writes through placement's own writer. Before it no row wrote a suite
// manifest without a run, so nothing showed the two writes agree byte for byte or that a rerun is safe.
test("the suite command after a placement at the same suite is the identical no-op", async () => {
  const f = await fixture()
  writeFileSync(f.source, JSON.stringify(f.run))
  await placeCollectedRun(f.source, f.manifest, f.content)
  const path = join(f.content, "suites", `${f.manifest.probeHash}.json`)
  const placed = readFileSync(path)
  expect(await placeSuiteManifest(f.content)).toMatchObject({
    suiteId: f.manifest.probeHash,
    path,
    outcome: "existing",
  })
  expect(readFileSync(path)).toEqual(placed)
})

test("the suite command writes once, reruns as a no-op, and refuses different bytes under the same id", async () => {
  const f = await fixture()
  const first = await placeSuiteManifest(f.content)
  expect(first).toMatchObject({ suiteId: f.manifest.probeHash, outcome: "created" })
  const bytes = readFileSync(first.path)
  expect((await placeSuiteManifest(f.content)).outcome).toBe("existing")
  writeFileSync(first.path, `${bytes.toString("utf8")} `)
  await expect(placeSuiteManifest(f.content)).rejects.toThrow(
    /Refusing to overwrite a different collection suite manifest/,
  )
  // A placement at that suite meets the same refusal, so the two writers cannot disagree silently.
  writeFileSync(f.source, JSON.stringify(f.run))
  await expect(placeCollectedRun(f.source, f.manifest, f.content)).rejects.toThrow(
    /different collection suite manifest/,
  )
})
