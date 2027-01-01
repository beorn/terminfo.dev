/**
 * @failure A macOS-only bug inside `createOwnedTerminal`'s hosted Darwin path (such as reading
 *   `ownedAppId` before its declaration in 089dfc8695 / run 52915695944) slips past Linux tests
 *   and breaks a GitHub-hosted Mac run.
 * @level l1
 * @consumer createOwnedTerminal({ darwinHosted }) and the readers it hands out across all six Mac apps
 * @testonly none
 */
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { expect, test } from "vitest"

interface RealMacAppFixture {
  readonly appId: "cmux" | "warp" | "iterm2" | "terminal-app" | "com.microsoft.VSCode" | "cursor"
  readonly version: string
  readonly tty: "ttys000" | "ttys001"
  readonly expectedAppPid: number
  readonly rows: number
  readonly cols: number
  readonly receipt: Record<string, unknown>
  /** Real collector-to-launchd ancestry from the stored Mac run; first row's pid is substituted with process.pid. */
  readonly ancestry: ReadonlyArray<{ readonly pid: number; readonly ppid: number; readonly comm: string; readonly kernel: string }>
  readonly editor?: { readonly extensionPid: number; readonly terminalPid: number; readonly appName: string }
}

const SIX_REAL_MAC_APPS: readonly RealMacAppFixture[] = [
  {
    appId: "cmux",
    version: "0.65.2",
    tty: "ttys000",
    expectedAppPid: 6832,
    rows: 36,
    cols: 94,
    receipt: {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: "9594747d52dba6b1af16a2ec33be9b0d",
      collectedAt: "2026-12-31T05:50:23.387Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "macos-measurement",
        workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-mac-8-cmux",
        githubRunId: "52910732761",
        githubRunAttempt: "1",
        job: "measure-macos",
        jobId: "163807298797",
      },
      runner: {
        environment: "github-hosted",
        name: "GitHub Actions 1000060000",
        os: "macOS",
        arch: "ARM64",
        imageOS: "macos26",
        imageVersion: "20261215.0569.1",
        trackingId: "github_0a69e367-c463-4341-ba44-1312cf45952c",
      },
      vm: {
        identityAtJobStart: {
          machineIdSha256: "13875aa8ab6ecfc3f4bcd3da346660506a7a666eb53ae76664cbdc4bf86f12c0",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "34b669260e2e39d6b16f531a2204e868c608e9f84366ee302e478f6d45cab264",
        },
        identityAtCollection: {
          machineIdSha256: "13875aa8ab6ecfc3f4bcd3da346660506a7a666eb53ae76664cbdc4bf86f12c0",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "34b669260e2e39d6b16f531a2204e868c608e9f84366ee302e478f6d45cab264",
        },
      },
      appLaunch: {
        bundlePath: "/Applications/cmux.app",
        cfBundleShortVersionString: "0.65.2",
        cfBundleVersion: "113",
        executablePath: "/Applications/cmux.app/Contents/MacOS/cmux",
        executableSha256: "5976e09cd8d5af3f3f165728bd2b67118b4935f2395fbd8e71cf2d2988cfe667",
        sourceArtifact: {
          path: "/Users/runner/work/_temp/cmux.dmg",
          sha256: "18e8848e19d4e08ff0aefb30f180fdb3eafb3f32f0b361394351a58e505d397f",
        },
      },
    },
    ancestry: [
      { pid: 7259, ppid: 7255, comm: "bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 7255, ppid: 6858, comm: "/Users/runner/.bun/bin/bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 6858, ppid: 6857, comm: "/bin/bash", kernel: "/bin/bash" },
      { pid: 6857, ppid: 6832, comm: "/usr/bin/login", kernel: "/usr/bin/login" },
      { pid: 6832, ppid: 1, comm: "/Applications/cmux.app/Contents/MacOS/cmux", kernel: "/Applications/cmux.app/Contents/MacOS/cmux" },
      { pid: 1, ppid: 0, comm: "/sbin/launchd", kernel: "/sbin/launchd" },
    ],
  },
  {
    appId: "warp",
    version: "v0.2026.12.09.08.19.stable_01",
    tty: "ttys000",
    expectedAppPid: 7431,
    rows: 39,
    cols: 123,
    receipt: {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: "90fc051ae651adade520ecf7d495408e",
      collectedAt: "2026-12-31T05:51:05.964Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "macos-measurement",
        workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-mac-8-warp",
        githubRunId: "52910686251",
        githubRunAttempt: "1",
        job: "measure-macos",
        jobId: "163807150089",
      },
      runner: {
        environment: "github-hosted",
        name: "GitHub Actions 1000059999",
        os: "macOS",
        arch: "ARM64",
        imageOS: "macos26",
        imageVersion: "20261215.0569.1",
        trackingId: "github_6f1261ec-1f3c-4018-a99a-a18e26531683",
      },
      vm: {
        identityAtJobStart: {
          machineIdSha256: "58d07b161c57217cf7a6df84f51b42d8ce954cd9a1893e3c5e4bc3aafc41e53d",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "1fc8992ff8ca72a43ed7c3af53f1ec96e29a5ac021032eb55bef07776d93e985",
        },
        identityAtCollection: {
          machineIdSha256: "58d07b161c57217cf7a6df84f51b42d8ce954cd9a1893e3c5e4bc3aafc41e53d",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "1fc8992ff8ca72a43ed7c3af53f1ec96e29a5ac021032eb55bef07776d93e985",
        },
      },
      appLaunch: {
        bundlePath: "/Applications/Warp.app",
        cfBundleShortVersionString: "0.2026.12.09.08.19.01",
        cfBundleVersion: "0.2026.12.09.08.19.01",
        executablePath: "/Applications/Warp.app/Contents/MacOS/stable",
        executableSha256: "db9dd4b5349d8befcde377de0141c800b1b786b5fb0d18a59e5b05d083276941",
        sourceArtifact: {
          path: "/Users/runner/work/_temp/Warp.dmg",
          sha256: "727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94",
        },
        launchDeviation:
          "sticky command header turned off (Warp preference SnackbarEnabled=false) instead of stock on, so it does not cover the top grid rows the capture reads",
      },
    },
    ancestry: [
      { pid: 8463, ppid: 8460, comm: "bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 8460, ppid: 8456, comm: "/Users/runner/.bun/bin/bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 8456, ppid: 8099, comm: "/bin/bash", kernel: "/bin/bash" },
      { pid: 8099, ppid: 7435, comm: "bash", kernel: "/bin/bash" },
      { pid: 7435, ppid: 7431, comm: "/Applications/Warp.app/Contents/MacOS/stable", kernel: "/Applications/Warp.app/Contents/MacOS/stable" },
      { pid: 7431, ppid: 1, comm: "/Applications/Warp.app/Contents/MacOS/stable", kernel: "/Applications/Warp.app/Contents/MacOS/stable" },
      { pid: 1, ppid: 0, comm: "/sbin/launchd", kernel: "/sbin/launchd" },
    ],
  },
  {
    appId: "iterm2",
    version: "3.7.10",
    tty: "ttys000",
    expectedAppPid: 8253,
    rows: 25,
    cols: 80,
    receipt: {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: "119dd15e75c4191f82c1ac3634d19c13",
      collectedAt: "2026-12-31T06:01:10.517Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "macos-measurement",
        workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-mac-8-iterm2-a",
        githubRunId: "52911903998",
        githubRunAttempt: "1",
        job: "measure-macos",
        jobId: "163811124945",
      },
      runner: {
        environment: "github-hosted",
        name: "GitHub Actions 1000060001",
        os: "macOS",
        arch: "ARM64",
        imageOS: "macos26",
        imageVersion: "20261215.0569.1",
        trackingId: "github_4dc0fead-2765-4086-bd89-9b25b1696798",
      },
      vm: {
        identityAtJobStart: {
          machineIdSha256: "a4752c86feb0bb85391a126a20fefd344111c3a3a0e418fda8176c5abe33d408",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "614b14552f4001a9cef41794c253996d177a49961d5c9b38f01e9e699053517d",
        },
        identityAtCollection: {
          machineIdSha256: "a4752c86feb0bb85391a126a20fefd344111c3a3a0e418fda8176c5abe33d408",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "614b14552f4001a9cef41794c253996d177a49961d5c9b38f01e9e699053517d",
        },
      },
      appLaunch: {
        bundlePath: "/Applications/iTerm.app",
        cfBundleShortVersionString: "3.7.10",
        cfBundleVersion: "3.7.10",
        executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
        executableSha256: "cd9f91eb8c5322a37f2a5f72d19f4aeffa7ef263175a2d126ef1a27ffa29f883",
        sourceArtifact: {
          path: "/Users/runner/work/_temp/iTerm2-3_7_10.zip",
          sha256: "c8ae3e6712316bc23f94504bcbef99ee05c77b67badc695a4a5870d9539bbe08",
        },
      },
    },
    ancestry: [
      { pid: 8668, ppid: 8667, comm: "bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 8667, ppid: 8269, comm: "/Users/runner/.bun/bin/bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 8269, ppid: 8268, comm: "/bin/bash", kernel: "/bin/bash" },
      { pid: 8268, ppid: 8267, comm: "/usr/bin/login", kernel: "/usr/bin/login" },
      { pid: 8267, ppid: 8253, comm: "/Users/runner/Library/Application Support/iTerm2/iTermServer-3.7.10", kernel: "/Users/runner/Library/Application Support/iTerm2/iTermServer-3.7.10" },
      { pid: 8253, ppid: 1, comm: "/Applications/iTerm.app/Contents/MacOS/iTerm2", kernel: "/Applications/iTerm.app/Contents/MacOS/iTerm2" },
      { pid: 1, ppid: 0, comm: "/sbin/launchd", kernel: "/sbin/launchd" },
    ],
  },
  {
    appId: "terminal-app",
    version: "2.15",
    tty: "ttys001",
    expectedAppPid: 6664,
    rows: 30,
    cols: 120,
    receipt: {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: "dd5110d99eaa46001368f5e0ce32df3c",
      collectedAt: "2026-12-31T06:10:57.777Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "macos-measurement",
        workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-mac-8-terminal-app",
        githubRunId: "52913222925",
        githubRunAttempt: "1",
        job: "measure-macos",
        jobId: "163815432559",
      },
      runner: {
        environment: "github-hosted",
        name: "GitHub Actions 1000060003",
        os: "macOS",
        arch: "ARM64",
        imageOS: "macos26",
        imageVersion: "20261215.0569.1",
        trackingId: "github_198daba7-84ed-4147-bf3f-0a3977e3a9e0",
      },
      vm: {
        identityAtJobStart: {
          machineIdSha256: "142929d06dcf211ee08246aad95f9547b1a4d3719f2b24574e235299133aa8a2",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "d8634c6eb5eb5922f51149c4f7db36fb3beb0911c43a0b71f93a341f4e29f255",
        },
        identityAtCollection: {
          machineIdSha256: "142929d06dcf211ee08246aad95f9547b1a4d3719f2b24574e235299133aa8a2",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "d8634c6eb5eb5922f51149c4f7db36fb3beb0911c43a0b71f93a341f4e29f255",
        },
      },
      appLaunch: {
        bundlePath: "/System/Applications/Utilities/Terminal.app",
        cfBundleShortVersionString: "2.15",
        cfBundleVersion: "470.2",
        executablePath: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
        executableSha256: "dc8af3c42d67e492815e9f823904d2a1f7fed7643d57f741356973f4098403b7",
        sourceArtifact: {
          kind: "sealed-macos-system-volume",
          macOSBuild: "25G342",
          snapshotUUID: "EDE9B203-26BF-472C-BA65-45D7342CC987",
          snapshotName: "com.apple.os.update-C504F81773F7A187617F0EB9D360502DFCCF5E5D36F4E346E233F63C9099A00C",
          sealed: true,
          codeSignature: {
            identifier: "com.apple.Terminal",
            cdHash: "7616c741d6e894e3f352013eba1f6873e8ee9cb8",
            strictVerified: true,
          },
        },
      },
    },
    ancestry: [
      { pid: 7196, ppid: 7194, comm: "bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 7194, ppid: 6699, comm: "/Users/runner/.bun/bin/bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 6699, ppid: 6686, comm: "/bin/bash", kernel: "/bin/bash" },
      { pid: 6686, ppid: 6685, comm: "-bash", kernel: "/bin/bash" },
      { pid: 6685, ppid: 6664, comm: "login", kernel: "/usr/bin/login" },
      { pid: 6664, ppid: 1, comm: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal", kernel: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal" },
      { pid: 1, ppid: 0, comm: "/sbin/launchd", kernel: "/sbin/launchd" },
    ],
  },
  {
    appId: "com.microsoft.VSCode",
    version: "1.151.0",
    tty: "ttys001",
    expectedAppPid: 6732,
    rows: 39,
    cols: 133,
    receipt: {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: "47377e9001b0fdad4287f58f093ef0c0",
      collectedAt: "2026-12-31T05:41:00.769Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "macos-measurement",
        workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-mac-8-vscode",
        githubRunId: "52909566282",
        githubRunAttempt: "1",
        job: "measure-macos",
        jobId: "163803476147",
      },
      runner: {
        environment: "github-hosted",
        name: "GitHub Actions 1000059998",
        os: "macOS",
        arch: "ARM64",
        imageOS: "macos26",
        imageVersion: "20261215.0569.1",
        trackingId: "github_7aa7870d-39dd-4a1a-b0e9-90f89a4c6a52",
      },
      vm: {
        identityAtJobStart: {
          machineIdSha256: "c2029caff725047c0422d2c4cd5ce47e6f6c200f24018a8a1548e79c0115a747",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "8dacabddc746eff5590d5ee55128efd030756039747097a493a3f828e0943399",
        },
        identityAtCollection: {
          machineIdSha256: "c2029caff725047c0422d2c4cd5ce47e6f6c200f24018a8a1548e79c0115a747",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "8dacabddc746eff5590d5ee55128efd030756039747097a493a3f828e0943399",
        },
      },
      appLaunch: {
        bundlePath: "/Applications/Visual Studio Code.app",
        cfBundleShortVersionString: "1.151.0",
        cfBundleVersion: "1.151.0",
        executablePath: "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
        executableSha256: "81244953f2f66b4baabf8701231bb1b4cc11ddabf8566053648c78663a563f83",
        sourceArtifact: {
          path: "/Users/runner/work/_temp/editor-installer.zip",
          sha256: "8c989517a3b48e8e76e27265c82bfe37b4817919aa67d6303aa5a0e7531a6624",
        },
      },
    },
    ancestry: [
      { pid: 7348, ppid: 7342, comm: "bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 7342, ppid: 6987, comm: "/Users/runner/.bun/bin/bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 6987, ppid: 6954, comm: "/bin/bash", kernel: "/bin/bash" },
      { pid: 6954, ppid: 6732, comm: "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper", kernel: "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper" },
      { pid: 6732, ppid: 1, comm: "/Applications/Visual Studio Code.app/Contents/MacOS/Code", kernel: "/Applications/Visual Studio Code.app/Contents/MacOS/Code" },
      { pid: 1, ppid: 0, comm: "/sbin/launchd", kernel: "/sbin/launchd" },
    ],
    editor: { extensionPid: 6954, terminalPid: 6987, appName: "Visual Studio Code" },
  },
  {
    appId: "cursor",
    version: "3.35.4",
    tty: "ttys001",
    expectedAppPid: 6854,
    rows: 41,
    cols: 124,
    receipt: {
      schemaVersion: 1,
      kind: "github-hosted-runner",
      runId: "4b801c9a53069bfed00e1dd6927f5514",
      collectedAt: "2026-12-31T05:40:33.461Z",
      job: {
        repository: "beorn/terminfo.dev",
        workflow: "macos-measurement",
        workflowRef: "beorn/terminfo.dev/.github/workflows/macos-measurement.yml@refs/heads/task/34529-mac-8-cursor",
        githubRunId: "52909519192",
        githubRunAttempt: "1",
        job: "measure-macos",
        jobId: "163803328413",
      },
      runner: {
        environment: "github-hosted",
        name: "GitHub Actions 1000059997",
        os: "macOS",
        arch: "ARM64",
        imageOS: "macos26",
        imageVersion: "20261215.0569.1",
        trackingId: "github_3da3bd66-b130-42ca-a69e-8f5de8074b99",
      },
      vm: {
        identityAtJobStart: {
          machineIdSha256: "e05e580db7b35d5017ea3ab49ecf2c29d4f3446ebf3955e17c00a7f34c0e7ca3",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "17005286711906e85a24e4fb3745f5516d0c9535c4af296b655030e5d4a0eb9d",
        },
        identityAtCollection: {
          machineIdSha256: "e05e580db7b35d5017ea3ab49ecf2c29d4f3446ebf3955e17c00a7f34c0e7ca3",
          productUuidSha256: "e03d1f8b7f8abf6a641fe7820e7ee0b3ae9f39fe15c7b4cfe233b639dc0adb26",
          bootIdSha256: "17005286711906e85a24e4fb3745f5516d0c9535c4af296b655030e5d4a0eb9d",
        },
      },
      appLaunch: {
        bundlePath: "/Applications/Grok Build.app",
        cfBundleShortVersionString: "3.35.4",
        cfBundleVersion: "3.35.4",
        executablePath: "/Applications/Grok Build.app/Contents/MacOS/Cursor",
        executableSha256: "da36705ddf91a8ae36e6393a9f9d496b1c2c3dc7d6f117a12faeeede4ffea0af",
        sourceArtifact: {
          path: "/Users/runner/work/_temp/editor-installer.pkg",
          sha256: "15e38dc1f185536f84e277de1191c7d2e93a3d35ac7f8fc60166e5714f38d0df",
        },
      },
    },
    ancestry: [
      { pid: 7733, ppid: 7724, comm: "bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 7724, ppid: 7345, comm: "/Users/runner/.bun/bin/bun", kernel: "/Users/runner/.bun/bin/bun" },
      { pid: 7345, ppid: 7336, comm: "/bin/bash", kernel: "/bin/bash" },
      { pid: 7336, ppid: 6854, comm: "Cursor Helper: terminal pty-host", kernel: "/Applications/Grok Build.app/Contents/Frameworks/Cursor Helper.app/Contents/MacOS/Cursor Helper" },
      { pid: 6854, ppid: 1, comm: "/Applications/Grok Build.app/Contents/MacOS/Cursor", kernel: "/Applications/Grok Build.app/Contents/MacOS/Cursor" },
      { pid: 1, ppid: 0, comm: "/sbin/launchd", kernel: "/sbin/launchd" },
    ],
    editor: { extensionPid: 7336, terminalPid: 7345, appName: "Cursor" },
  },
]

test.each(SIX_REAL_MAC_APPS)(
  "hosted Darwin createOwnedTerminal runs untouched on platform 'darwin' for $appId and every reader it hands out answers",
  (fixture) => {
    if (process.platform !== "linux") return
    const packageRoot = resolve(import.meta.dirname, "..", "..", "..")
    const dir = mkdtempSync(join(tmpdir(), `terminfo-darwin-owner-${fixture.appId}-`))
    const receiptPath = join(dir, "host-measured.json")
    const captureDir = join(dir, "capture")
    const editorDir = join(dir, "editor-run")
    const scriptPath = join(dir, "driver.ts")
    const outPath = join(dir, "result.json")
    writeFileSync(receiptPath, JSON.stringify(fixture.receipt, null, 2))
    if (fixture.appId === "terminal-app") {
      writeFileSync(
        join(dir, "terminal-launch.json"),
        JSON.stringify({
          appId: "terminal-app",
          terminalWindow: { provider: "terminal-app", windowId: 35, tty: "/dev/ttys001" },
          beforeIds: [30],
          afterIds: [30, 35],
          newIds: [{ windowId: 35, tabCount: 1, tty: "/dev/ttys001" }],
        }),
      )
    }

    const driver = `
import assert from "node:assert/strict"
import * as realCp from "node:child_process"
import { EventEmitter } from "node:events"
import * as realFs from "node:fs"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { mock } from "bun:test"

const fixture = ${JSON.stringify(fixture)}
const receiptPath = ${JSON.stringify(receiptPath)}
const captureDir = ${JSON.stringify(captureDir)}
const editorDir = ${JSON.stringify(editorDir)}
const outPath = ${JSON.stringify(outPath)}
const src = (name: string) => \`\${process.cwd()}/packages/terminfo.dev/src/\${name}\`

realFs.mkdirSync(captureDir, { recursive: true })
realFs.mkdirSync(join(editorDir, "replies"), { recursive: true })

// Set real PTY size BEFORE switching process.platform to darwin.
assert.equal(realCp.spawnSync("stty", ["rows", String(fixture.rows), "cols", String(fixture.cols)], { stdio: ["inherit", "inherit", "pipe"] }).status, 0)

// Switch to darwin once here and NEVER switch back to linux anywhere in the test.
Object.defineProperty(process, "platform", { value: "darwin", configurable: true })

const runId = fixture.receipt.runId as string
process.env.TERMINFO_RUN_ID = runId
process.env.TERMINFO_TARGET_ID = fixture.appId
process.env.TERMINFO_TARGET_VERSION = fixture.version
process.env.TERMINFO_CAPTURE_DIRECTORY = captureDir
delete process.env.TERMINFO_MUX_KIND

// Map stored ancestry onto process.pid for the leaf collector entry.
const pidMap = new Map<number, { pid: number; ppid: number; comm: string; kernel: string }>()
for (let i = 0; i < fixture.ancestry.length; i++) {
  const row = fixture.ancestry[i]!
  const pid = i === 0 ? process.pid : row.pid
  pidMap.set(pid, { pid, ppid: row.ppid, comm: row.comm, kernel: row.kernel })
}

const activationNonce = "11111111-2222-4333-8444-555555555555"
const editorRequestPath = join(editorDir, "editor-request.json")
const editorReplyDir = join(editorDir, "replies")
let editorSeq = 0
if (fixture.editor) {
  process.env.TERMINFO_EDITOR_RUN_DIRECTORY = editorDir
  realFs.writeFileSync(
    join(editorDir, "editor-activation.json"),
    JSON.stringify({
      runId,
      activationNonce,
      extensionPid: fixture.editor.extensionPid,
      activatedAt: Date.now() - 1000,
      app: { name: fixture.editor.appName, version: fixture.version },
      requestPath: editorRequestPath,
      replyDirectory: editorReplyDir,
    }),
  )
}

let clipboardStore = ""

function fakeSpawn(stdoutText: string, exitCode = 0) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
    kill: () => boolean
  }
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => true
  const stdinChunks: Buffer[] = []
  child.stdin.on("data", (c: Buffer) => stdinChunks.push(c))
  child.stdin.on("end", () => {
    if (stdoutText === "__PBCOPY__") {
      clipboardStore = Buffer.concat(stdinChunks).toString("utf8")
      child.stdout.end("")
    } else if (stdoutText === "__PBPASTE__") {
      child.stdout.end(clipboardStore)
    } else {
      child.stdout.end(stdoutText)
    }
    child.stderr.end("")
    queueMicrotask(() => child.emit("close", exitCode))
  })
  return child
}

const origStatSync = realFs.statSync
const origOpenSync = realFs.openSync
const origRenameSync = realFs.renameSync
const origFstatSync = realFs.fstatSync
const origReadFileSync = realFs.readFileSync
const origWriteFileSync = realFs.writeFileSync
const origExecFileSync = realCp.execFileSync
const origSpawn = realCp.spawn
const origSpawnSync = realCp.spawnSync

mock.module("node:fs", () => ({
  ...realFs,
  statSync(path: realFs.PathLike, options?: unknown) {
    if (String(path) === \`/dev/\${fixture.tty}\`) {
      return origFstatSync(0, options as { bigint: true })
    }
    return origStatSync(path, options as Parameters<typeof realFs.statSync>[1])
  },
  openSync(path: realFs.PathLike, flags: realFs.OpenMode, mode?: realFs.Mode) {
    if (String(path).startsWith("/dev/fd/")) {
      const fdNum = String(path).slice("/dev/fd/".length)
      return origOpenSync(\`/proc/self/fd/\${fdNum}\`, flags, mode)
    }
    return origOpenSync(path, flags, mode)
  },
  renameSync(oldPath: realFs.PathLike, newPath: realFs.PathLike) {
    origRenameSync(oldPath, newPath)
    if (fixture.editor && String(newPath) === editorRequestPath) {
      const req = JSON.parse(origReadFileSync(editorRequestPath, "utf8")) as {
        runId: string
        featureId: string
        phase: string
        nonce: string
        activationNonce: string
        requestedAt: number
        deadline: number
      }
      const reply = {
        runId: req.runId,
        featureId: req.featureId,
        phase: req.phase,
        nonce: req.nonce,
        activationNonce: req.activationNonce,
        extensionPid: fixture.editor.extensionPid,
        requestedAt: req.requestedAt,
        deadline: req.deadline,
        evaluatedAt: req.requestedAt + 1,
        sequence: ++editorSeq,
        delivery: "watcher",
        status: "observed",
        app: { name: fixture.editor.appName, version: fixture.version },
        terminal: {
          name: \`fake-editor-title-\${fixture.appId}\`,
          processId: { present: true, value: fixture.editor.terminalPid },
          shellIntegrationCwd: { present: false, reason: "fixture" },
        },
      }
      origWriteFileSync(join(editorReplyDir, \`\${req.nonce}.json\`), JSON.stringify(reply))
    }
  },
}))

mock.module("node:child_process", () => ({
  ...realCp,
  execFileSync(file: string, args: readonly string[] = [], opts?: unknown) {
    if (file === "/bin/ps") {
      const pIdx = args.indexOf("-p")
      const pid = pIdx >= 0 ? Number(args[pIdx + 1]) : -1
      const row = pidMap.get(pid)
      if (!row) throw new Error(\`fake /bin/ps: unknown pid \${pid}\`)
      if (args.includes("tty=")) return \`\${fixture.tty}\\n\`
      if (args.includes("comm=") && !args.includes("pid=")) return \`\${row.comm}\\n\`
      if (args.includes("pid=") && args.includes("ppid=") && args.includes("comm=")) {
        return \`\${row.pid} \${row.ppid} \${row.comm}\\n\`
      }
      throw new Error(\`fake /bin/ps: unexpected args \${JSON.stringify(args)}\`)
    }
    return origExecFileSync(file, args as string[], opts as Parameters<typeof realCp.execFileSync>[2])
  },
  spawn(file: string, args: readonly string[] = [], opts?: unknown) {
    if (file === "/bin/stty") {
      return origSpawn("stty", args as string[], opts as Parameters<typeof realCp.spawn>[2])
    }
    if (file === "/usr/bin/pbcopy") return fakeSpawn("__PBCOPY__")
    if (file === "/usr/bin/pbpaste") return fakeSpawn("__PBPASTE__")
    if (file === "/usr/bin/osascript") return fakeSpawn("«class utf8», 12\\n")
    return origSpawn(file, args as string[], opts as Parameters<typeof realCp.spawn>[2])
  },
  spawnSync(file: string, args: readonly string[] = [], opts?: unknown) {
    if (file === "/usr/bin/osascript") {
      const payload = JSON.stringify({
        status: "read",
        title: \`fake-terminal-app-tab-title\`,
        windowTitle: \`runner — fake-terminal-app-tab-title — -bash — 120×30\`,
        windowId: 101,
      })
      return { pid: 9999, output: [null, payload, ""], stdout: payload, stderr: "", status: 0, signal: null }
    }
    return origSpawnSync(file, args as string[], opts as Parameters<typeof realCp.spawnSync>[2])
  },
}))

const realKernelExec = await import(src("darwin-kernel-exec.ts"))
mock.module(src("darwin-kernel-exec.ts"), () => ({
  ...realKernelExec,
  kernelExecPath(pid: number) {
    const row = pidMap.get(pid)
    if (!row) {
      return { path: null, reader: "proc_pidpath", error: \`unknown pid \${pid}\`, attempts: [] }
    }
    return {
      path: row.kernel,
      reader: "proc_pidpath",
      error: null,
      attempts: [{ reader: "proc_pidpath", result: row.kernel.length, error: null }],
    }
  },
}))

const realIterm2Proto = await import(src("iterm2-protocol.ts"))
mock.module(src("iterm2-protocol.ts"), () => ({
  ...realIterm2Proto,
  readITermTabTitleState: async () => ({
    windowCount: 1,
    tabCount: 1,
    tabTitle: "fake-iterm2-tab-title",
    presentationName: "fake-iterm2-tab-title",
    autoName: "fake-iterm2-tab-title",
    terminalIconName: "fake-iterm2-tab-title",
    terminalWindowName: "fake-iterm2-window-title",
  }),
}))

const { createOwnedTerminal, ownedTerminalVerifiedFor } = await import(src("owned-terminal.ts"))

const owner = await createOwnedTerminal({
  captureRunId: runId,
  expectedLaunchRunId: runId,
  out: process.stdout,
  darwinHosted: { receiptPath },
  readDarwinTitle: async () => \`fake-cg-title-\${fixture.appId}\`,
})

assert.equal(process.platform, "darwin", "platform must stay darwin throughout")
assert.equal(ownedTerminalVerifiedFor(owner, runId, process.stdout), true)
assert.equal(owner.hostedAppId, fixture.appId)
assert.equal(owner.appPid, fixture.expectedAppPid)

const geometry = await owner.readGeometry()
assert.equal(geometry.status, "measured")
assert.equal(geometry.rows, fixture.rows)
assert.equal(geometry.cols, fixture.cols)

const macWindowTitle = owner.readMacWindowTitle ? await owner.readMacWindowTitle() : undefined
const outerWindowTitle = owner.readMacOuterWindowTitle ? await owner.readMacOuterWindowTitle() : undefined
const itermTabTitle = owner.readITermTabTitleState ? (await owner.readITermTabTitleState()).tabTitle : undefined

let readTitleResult: string | undefined
let readTitleError: string | undefined
if (owner.readTitle) {
  try {
    readTitleResult = await owner.readTitle()
  } catch (error) {
    readTitleError = error instanceof Error ? error.message : String(error)
  }
}

let clipboardRead: string | undefined
if (owner.clipboard) {
  await owner.clipboard.withClipboardFixture(
    async (fx) => {
      await fx.writeText("probe-clip-value")
      clipboardRead = await fx.readText()
      return { pass: true, observation: { outcome: "supported", assertionType: "clipboard" } }
    },
    () => {},
    async () => {},
  )
}

await owner.dispose()
assert.equal(ownedTerminalVerifiedFor(owner, runId, process.stdout), false)

origWriteFileSync(
  outPath,
  JSON.stringify({
    platform: process.platform,
    hostedAppId: owner.hostedAppId,
    appPid: owner.appPid,
    expectedWindowId: owner.expectedWindowId,
    geometry: { rows: geometry.rows, cols: geometry.cols },
    macWindowTitle,
    outerWindowTitle,
    itermTabTitle,
    readTitleResult,
    readTitleError,
    clipboardRead,
  }),
)
process.exit(0)
`
    writeFileSync(scriptPath, driver)
    try {
      const run = spawnSync(
        "script",
        ["-qefc", `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`, "/dev/null"],
        {
          cwd: packageRoot,
          env: process.env,
          encoding: "utf8",
          timeout: 20_000,
        },
      )
      expect(run.status, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`).toBe(0)
      const outcome = JSON.parse(readFileSync(outPath, "utf8")) as {
        platform: string
        hostedAppId: string
        appPid: number
        expectedWindowId?: number
        geometry: { rows: number; cols: number }
        macWindowTitle?: string
        outerWindowTitle?: string
        itermTabTitle?: string
        readTitleResult?: string
        readTitleError?: string
        clipboardRead?: string
      }

      expect(outcome.platform).toBe("darwin")
      expect(outcome.hostedAppId).toBe(fixture.appId)
      expect(outcome.appPid).toBe(fixture.expectedAppPid)
      expect(outcome.geometry).toEqual({ rows: fixture.rows, cols: fixture.cols })
      expect(outcome.clipboardRead).toBe("probe-clip-value")

      if (fixture.appId === "com.microsoft.VSCode" || fixture.appId === "cursor") {
        expect(outcome.macWindowTitle).toBe(`fake-editor-title-${fixture.appId}`)
        expect(outcome.readTitleResult).toBe(`fake-editor-title-${fixture.appId}`)
        expect(outcome.outerWindowTitle).toBe(`fake-cg-title-${fixture.appId}`)
      } else if (fixture.appId === "terminal-app") {
        expect(outcome.expectedWindowId).toBe(35)
        expect(outcome.macWindowTitle).toBe("fake-terminal-app-tab-title")
        expect(outcome.readTitleError).toMatch(/System Events|title/i)
      } else if (fixture.appId === "iterm2") {
        expect(outcome.macWindowTitle).toBe("fake-cg-title-iterm2")
        expect(outcome.itermTabTitle).toBe("fake-iterm2-tab-title")
        expect(outcome.readTitleError).toMatch(/System Events|title/i)
      } else {
        // cmux and warp
        expect(outcome.macWindowTitle).toBe(`fake-cg-title-${fixture.appId}`)
        expect(outcome.readTitleResult).toBe(`fake-cg-title-${fixture.appId}`)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
