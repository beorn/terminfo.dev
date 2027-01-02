/**
 * @failure A hosted measurement workflow installs changed archive bytes, retains inherited secrets,
 *   loses the owned editor launch/close ordering, omits TERMINFO_RUN_ID, or retains spent consent automation.
 * @level l2
 * @consumer The GitHub-hosted macOS and Windows measurement collectors (27917).
 * @reach fs-walk vendor/terminfo.dev/.github/workflows/macos-measurement.yml vendor/terminfo.dev/.github/workflows/windows-measurement.yml
 * @testonly none
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, matchesGlob, relative } from "node:path"
import { runInNewContext } from "node:vm"
import { createHash } from "node:crypto"
import { spawnSync, type SpawnSyncReturns } from "node:child_process"
import { parse, stringify } from "yaml"
import { shellQuote } from "../packages/terminfo.dev/src/daemon-client.ts"
import { prepareCliLaunch } from "../packages/admin/src/app.ts"
import { censusDarwinWindows } from "../packages/terminfo.dev/src/darwin-capture.ts"
import { readTerminalChildEnvironment } from "../packages/terminfo.dev/src/terminal-child-environment.ts"
import { parseNonDefaultSetting } from "../packages/run-parser/src/index.ts"
import { expect, test } from "vitest"

// The workflow snippets this file executes call Bun.* APIs, so every child and shim must be Bun. Under
// `bun --bun vitest` (validate.yml) the worker IS Bun; under a Node worker (`bun x vitest`) resolve the bun
// binary once, by absolute path for the shebang, and fail loudly here if there is none (33144).
const BUN = process.versions.bun
  ? process.execPath
  : spawnSync("bun", ["-e", "process.stdout.write(process.execPath)"], { encoding: "utf8" }).stdout ||
    (() => {
      throw new Error("measurement-workflows.test.ts needs the bun binary on PATH to run workflow snippets")
    })()

const root = join(import.meta.dirname, "..")

test("the Pages deployment pins its action and an exact Wrangler 4.x release", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8"))
  const steps = workflow.jobs.deploy.steps as { uses?: string; with?: Record<string, string> }[]
  const wrangler = steps.find((step) => step.uses?.startsWith("cloudflare/wrangler-action@"))
  expect(wrangler?.uses).toEqual(expect.stringMatching(/^cloudflare\/wrangler-action@[0-9a-f]{40}$/u))
  expect(wrangler?.with?.wranglerVersion).toEqual(expect.stringMatching(/^4\.\d+\.\d+$/u))
})

test("every action of the Pages deployment stands on a full commit, and its jobs may only read the repository", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/deploy.yml"), "utf8"))
  const jobs = Object.values(workflow.jobs) as { permissions?: unknown; steps: { uses?: string }[] }[]
  const used = jobs.flatMap((job) => job.steps.flatMap(({ uses }) => (uses && !uses.startsWith("./") ? [uses] : [])))
  expect(used.length).toBeGreaterThan(5)
  expect(used.filter((uses) => !/@[0-9a-f]{40}$/u.test(uses))).toEqual([])
  expect(workflow.permissions).toEqual({ contents: "read" })
  expect(jobs.filter((job) => job.permissions)).toEqual([])
})

test("the Terminfo CLI and CI source siblings use the same Silvery release", () => {
  const version = "0.31.1"
  const source = "42e9d5abd966217c71bd3ddb881562fbc3cea6f6" // Silvery v0.31.1
  const { dependencies } = JSON.parse(readFileSync(join(root, "packages/terminfo.dev/package.json"), "utf8"))
  const lock = parse(readFileSync(join(root, "bun.lock"), "utf8"))
  const { siblings } = JSON.parse(readFileSync(join(root, "source-siblings.json"), "utf8"))
  for (const name of ["silvery", "@silvery/ansi", "@silvery/commander"]) {
    expect(dependencies[name], name).toBe(version)
    expect(lock.workspaces["packages/terminfo.dev"].dependencies[name], name).toBe(version)
    expect((lock.packages[`terminfo.dev/${name}`] ?? lock.packages[name])?.[0], name).toBe(`${name}@${version}`)
    expect(siblings.find((sibling: { name: string }) => sibling.name === name)?.commit, name).toBe(source)
  }
})

test.each(["macos", "windows"])("%s bootstrap fetches the one non-default-settings declaration", (os) => {
  const workflow = parse(readFileSync(join(root, `.github/workflows/${os}-measurement.yml`), "utf8"))
  const bootstrap: string = workflow.jobs[`measure-${os}`].steps[0].run
  expect(bootstrap).toContain("packages/admin/src/non-default-settings.json")
  expect(bootstrap).toContain('"$APPARATUS/packages/admin/src"')
})

test.each(["macos", "windows"])("%s receipt loads before checkout with only the downloaded sources", (os) => {
  const workflow = parse(readFileSync(join(root, `.github/workflows/${os}-measurement.yml`), "utf8"))
  const bootstrap: string = workflow.jobs[`measure-${os}`].steps[0].run
  const sources = bootstrap.match(/for source in (.+?); do/u)?.[1]
  if (!sources) throw new Error("Missing receipt download list")
  const directory = mkdtempSync(join(tmpdir(), "hosted-receipt-"))
  try {
    for (const file of sources.split(" ")) {
      mkdirSync(join(directory, dirname(file)), { recursive: true })
      copyFileSync(join(root, file), join(directory, file))
    }
    const result = spawnSync("node", ["--experimental-strip-types", "scripts/hosted-runner-receipt.ts", "--app-argv"], {
      cwd: directory,
      input: "terminal\0",
      encoding: "utf8",
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual(["terminal"])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("the Windows workflow admits ConEmu only as an isolated qualification", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-windows"].steps as { id?: string; if?: string; run?: string }[]
  const guard = steps[0]?.run?.split('APPARATUS="')[0]
  expect(guard).toContain("CONTEXT_MATRIX")
  for (const [ids, status] of [
    [["conemu"], 0],
    [["conemu", "mintty"], 1],
  ] as const) {
    const context = JSON.stringify({ include: ids.map((id) => ({ id })) })
    const result = spawnSync("bash", ["-c", guard!], {
      env: { ...process.env, CONTEXT_MATRIX: context },
      encoding: "utf8",
    })
    expect(result.status, result.stderr).toBe(status)
  }
  const collect = steps.find((step) => step.id === "collect")?.if
  const qualify = steps.find((step) => step.run?.includes("windows-app-qualification.ts"))?.if
  const context = { matrix: { id: "conemu" } }
  expect(runInNewContext(collect!, context)).toBe(false)
  expect(runInNewContext(qualify!, context)).toBe(true)
})

test("Windows qualifications upload only encrypted evidence, even when the qualification fails", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-windows"].steps as {
    id?: string
    if?: string
    uses?: string
    with?: Record<string, string>
  }[]
  const uploads = steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@"))
  const seal = steps.find((step) => step.id === "seal-qualification")
  const qualificationPath = "${{ runner.temp }}/qualification-sealed/evidence.zip.age"
  const measurementPath = "${{ runner.temp }}/measurement-artifacts"
  const context = (id: string, outcome: string) => ({
    matrix: { id },
    steps: { "seal-qualification": { outcome } },
    always: () => true,
  })
  const evaluate = (condition: string | undefined, values: ReturnType<typeof context>) =>
    condition === undefined ||
    runInNewContext(condition.replaceAll("steps.seal-qualification", 'steps["seal-qualification"]'), values)

  for (const app of ["vscode", "tabby", "conemu"]) {
    const matchingUploads = (outcome: string) => uploads.filter((step) => evaluate(step.if, context(app, outcome)))
    expect(matchingUploads("success").map((step) => step.with?.path)).toEqual([qualificationPath])
    expect(matchingUploads("failure")).toEqual([])
    expect(matchingUploads("skipped")).toEqual([])
    expect(seal?.if, "encryption runs even if the qualification step failed").toContain("always()")
    expect(evaluate(seal?.if, context(app, "skipped"))).toBe(true)
  }

  for (const app of ["windows-terminal", "alacritty", "wezterm", "conhost", "mintty"]) {
    const values = context(app, "skipped")
    const matchingUploads = uploads.filter((step) => evaluate(step.if, values))
    expect(matchingUploads.map((step) => step.with?.path)).toEqual([measurementPath])
    expect(evaluate(seal?.if, values)).toBe(false)
  }
  for (const upload of uploads) {
    expect(upload.with?.["if-no-files-found"]).toBe("error")
    expect(upload.with?.["retention-days"]).toBeUndefined()
  }
})

// #39478: the custody key can be an existing ssh-ed25519 key, which age encrypts to natively, so the
// seal step accepts exactly one native age1 recipient or one ssh-ed25519 line and refuses everything else.
test("the Windows qualification recipient is one age1 recipient or one ssh-ed25519 line, nothing else", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-windows"].steps as { id?: string; run?: string }[]
  const run = steps.find((step) => step.id === "seal-qualification")?.run ?? ""
  const pattern = /-cnotmatch '([^']+)'/u.exec(run)?.[1]
  expect(pattern, "the seal step checks the recipient with one -cnotmatch pattern").toBeDefined()
  // .NET's \A and \z are JavaScript's ^ and $ without the m flag: neither matches before a trailing newline.
  const accepts = new RegExp(pattern!.replace(/^\\A/u, "^").replace(/\\z$/u, "$"), "u")
  const key = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${"Ab1+/".repeat(8)}xyz`
  for (const recipient of [`age1${"q".repeat(58)}`, key, `${key} alice@host`]) {
    expect(accepts.test(recipient), recipient).toBe(true)
  }
  for (const recipient of [
    "",
    `ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ${"A".repeat(40)} alice@host`,
    `${key}\n${key}`,
    `${key}\n`,
    `age1${"q".repeat(58)}\nage1${"q".repeat(58)}`,
    `AGE-SECRET-KEY-1${"Q".repeat(58)}`,
  ]) {
    expect(accepts.test(recipient), JSON.stringify(recipient)).toBe(false)
  }
  expect(run).toContain("$null -eq $recipient")
  expect(run).toMatch(/throw '[^']*age1[^']*ssh-ed25519[^']*'/u)
})

// #33321: macOS Bash 3.2 failed on unmatched apostrophes in command-substitution JS comments.
// #34529: it reads the whole text there, code included, as if it were shell: a quote without its partner or a closing
// parenthesis too many ("a)") ends the substitution early, and no app starts.
// Local Bash 5 accepts the broken comments, so syntax-only checks here missed the hosted failure.
test("hosted Mac scripts parse and keep command-substitution text compatible with Bash 3.2", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as { name: string; run?: string }[]
  let checkedBodies = 0
  for (const step of steps) {
    if (!step.run) continue
    const result = spawnSync("/bin/bash", ["-n"], { input: step.run, encoding: "utf8" })
    expect(result.status, `${step.name}: ${result.stderr}`).toBe(0)
    for (const body of step.run.matchAll(/\$\(cat <<'([^']+)'\n([\s\S]*?)\n\1\n\s*\)/gu)) {
      checkedBodies++
      let open = 0
      const refused = body[2]!.split("\n").filter((line) => {
        let early = false
        for (const mark of line.match(/[()]/gu) ?? []) {
          open += mark === "(" ? 1 : -1
          if (open < 0) [early, open] = [true, 0]
        }
        return early || (line.match(/'/gu)?.length ?? 0) % 2 !== 0
      })
      expect(refused, `${step.name}, ${body[1]}: quote or parenthesis without its partner, for Bash 3.2`).toEqual([])
      expect(open, `${step.name}, ${body[1]}: parenthesis left open, for Bash 3.2`).toBe(0)
    }
  }
  expect(checkedBodies).toBeGreaterThan(0)
})

// #34529: iTerm2 ships its keypad setting off, so only a run that asks for it by name may carry it.
test("iTerm2's keypad setting reaches its profile only when the run asks for it", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  expect(workflow.on.workflow_dispatch.inputs.iterm_keypad_allowed).toMatchObject({ type: "boolean", default: false })
  const steps = workflow.jobs["measure-macos"].steps as { run?: string }[]
  const launch = steps.map((step) => step.run ?? "").find((run) => run.includes("iterm_profiles="))!
  const arm = launch.slice(
    launch.indexOf("iterm_profiles="),
    launch.indexOf("if ! term_features_launch_env", launch.indexOf("iterm_profiles=")),
  )
  const home = mkdtempSync(join(tmpdir(), "tf-iterm-keypad-"))
  try {
    const profileFor = (asked: string) => {
      const run = spawnSync("/bin/bash", ["-euo", "pipefail"], {
        input: arm,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: home,
          OUT: home,
          GITHUB_OUTPUT: join(home, "output"),
          ITERM_KEYPAD_ALLOWED: asked,
        },
      })
      expect(run.status, run.stderr).toBe(0)
      return JSON.parse(readFileSync(join(home, "iterm2-dynamic-profile.json"), "utf8")).Profiles[0]
    }
    expect(profileFor("false")).not.toHaveProperty("Application Keypad Allowed")
    expect(profileFor("true")).toEqual({ ...profileFor("false"), "Application Keypad Allowed": true })

    // #34529 piece 16: iTerm2 dynamic profile takes JetBrainsMono-Regular for ligatures and turns on ASCII Ligatures only when named.
    const settings = JSON.parse(readFileSync(join(root, "packages/admin/src/non-default-settings.json"), "utf8"))
    writeFileSync(join(home, "setting.json"), JSON.stringify(settings["iterm2-font-ligatures"]))
    const profileWith = (extra: Record<string, string>) => {
      const r = spawnSync("/bin/bash", ["-euo", "pipefail"], {
        input: arm,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: home,
          OUT: home,
          GITHUB_OUTPUT: join(home, "output"),
          ITERM_KEYPAD_ALLOWED: "false",
          ...extra,
        },
      })
      expect(r.status, r.stderr).toBe(0)
      return JSON.parse(readFileSync(join(home, "iterm2-dynamic-profile.json"), "utf8")).Profiles[0]
    }
    const fontOnly = profileWith({ TERMINFO_LIGATURE_FONT_POSTSCRIPT: "JetBrainsMono-Regular" })
    expect(fontOnly["Normal Font"]).toBe("JetBrainsMono-Regular 12")
    expect(fontOnly).not.toHaveProperty("ASCII Ligatures")
    const ligOn = profileWith({
      TERMINFO_LIGATURE_FONT_POSTSCRIPT: "JetBrainsMono-Regular",
      RUN_SETTING: "iterm2-font-ligatures",
    })
    expect(ligOn["Normal Font"]).toBe("JetBrainsMono-Regular 12")
    expect(ligOn["ASCII Ligatures"]).toBe(true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// #34529: a run with a setting on may hold only the tests that setting is for, and names it with the line read back.
test("a setting is turned on only for its own app and tests, and the collector gets it as read back", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as { run?: string }[]
  const launch = steps.map((step) => step.run ?? "").find((run) => run.includes('SETTING_STORE=""'))!
  const between = (from: string, to: string) =>
    launch.slice(launch.indexOf(from), launch.indexOf(to, launch.indexOf(from)))
  const choose = between('SETTING_STORE=""', 'cat > "$COMMAND_PATH"')
  const handOver = between("if [ -n '${SETTING_STORE:+set}' ]", "# Parse receipt custody")
  expect(launch.indexOf("if [ -n '${SETTING_STORE:+set}' ]")).toBeGreaterThan(launch.indexOf("collector-ready"))
  const home = mkdtempSync(join(tmpdir(), "tf-run-setting-"))
  try {
    mkdirSync(join(home, ".config/ghostty"), { recursive: true })
    mkdirSync(join(home, "packages/admin/src"), { recursive: true })
    const settings = JSON.parse(readFileSync(join(root, "packages/admin/src/non-default-settings.json"), "utf8"))
    // A setting somebody declared without giving this workflow a way to switch it on.
    settings["iterm2-undeclared-here"] = settings["iterm2-clear-history"]
    writeFileSync(join(home, "packages/admin/src/non-default-settings.json"), JSON.stringify(settings))
    const store = join(home, ".config/ghostty/config")
    writeFileSync(store, "font-size = 12\nclipboard-read = allow\n")
    const bash = (input: string, env: Record<string, string> = {}, flags = "-eu") =>
      spawnSync("/bin/bash", [flags], {
        input,
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: home, OUT: home, APPARATUS: home, ...env },
      })
    const run = (setting: string, app: string, ids: string[] | null, extraEnv: Record<string, string> = {}) =>
      bash(`${choose}\ncat <<SCRIPT\n${handOver}\nprintenv TERMINFO_NON_DEFAULT_SETTING || echo none\nSCRIPT\n`, {
        RUN_SETTING: setting,
        APP_ID: app,
        PROBE_IDS: JSON.stringify(ids),
        ...extraEnv,
      })
    const read = ["extensions.osc52-read"]
    const erase = ["erase.screen.scrollback"]
    const cmux = run("cmux-clipboard-read", "cmux", read)
    expect(cmux.status, cmux.stderr).toBe(0)
    expect(parseNonDefaultSetting(JSON.parse(bash(cmux.stdout).stdout), "run")).toMatchObject({
      setting: "clipboard-read",
      default: "asks-first",
      launchEvidence: "clipboard-read = allow",
    })
    // The app's store holds no such line, or another value: the record names what was read, and the collector refuses
    // it. The collector's script runs without -e, so nothing earlier stops it.
    for (const held of ["font-size = 12\n", "clipboard-read = ask\n"]) {
      writeFileSync(store, held)
      const { stdout } = bash(cmux.stdout, {}, "-u")
      expect(() => parseNonDefaultSetting(JSON.parse(stdout), "run")).toThrow(/launchEvidence/)
    }
    expect(run("iterm2-clear-history", "iterm2", erase).stdout).toContain("defaults read com.googlecode.iterm2")
    const blink = ["sgr.blink"]
    for (const [settingName, appId, prefix] of [
      ["com.microsoft.VSCode-text-blinking", "com.microsoft.VSCode", "vscode"],
      ["cursor-text-blinking", "cursor", "cursor"],
    ] as const) {
      const runDir = join(home, `${prefix}-run`)
      const runId = "c".repeat(32)
      const userDir = join(runDir, `${prefix}-${runId}`, "User")
      mkdirSync(userDir, { recursive: true })
      const settingsFile = join(userDir, "settings.json")
      writeFileSync(join(home, "editor-launch.json"), JSON.stringify({ appId, run: { id: runId, directory: runDir } }))
      writeFileSync(settingsFile, JSON.stringify({ "update.mode": "none", "terminal.integrated.textBlinking": true }))
      const editor = run(settingName, appId, blink)
      expect(editor.status, editor.stderr).toBe(0)
      expect(parseNonDefaultSetting(JSON.parse(bash(editor.stdout).stdout), "run")).toMatchObject({
        setting: "terminal.integrated.textBlinking",
        value: "true",
        default: "off",
        features: ["sgr.blink"],
        launchEvidence: JSON.stringify({ "update.mode": "none", "terminal.integrated.textBlinking": true }),
      })
      for (const held of [
        JSON.stringify({ "update.mode": "none" }),
        JSON.stringify({ "update.mode": "none", "terminal.integrated.textBlinking": false }),
      ]) {
        writeFileSync(settingsFile, held)
        const { stdout } = bash(editor.stdout, {}, "-u")
        expect(() => parseNonDefaultSetting(JSON.parse(stdout), "run")).toThrow(/launchEvidence/)
      }
      const otherApp = appId === "cursor" ? "com.microsoft.VSCode" : "cursor"
      expect(run(settingName, otherApp, blink).stderr).toContain("launch refused")
      expect(run(settingName, appId, [...blink, "sgr.bold"]).stderr).toContain("launch refused")
      expect(run(settingName, appId, null).stderr).toContain("launch refused")
    }
    const ligatures = ["extensions.font-ligatures"]
    for (const [settingName, appId, prefix] of [
      ["com.microsoft.VSCode-font-ligatures", "com.microsoft.VSCode", "vscode"],
      ["cursor-font-ligatures", "cursor", "cursor"],
    ] as const) {
      const runDir = join(home, `${prefix}-lig-run`)
      const runId = "e".repeat(32)
      const userDir = join(runDir, `${prefix}-${runId}`, "User")
      mkdirSync(userDir, { recursive: true })
      const settingsFile = join(userDir, "settings.json")
      writeFileSync(join(home, "editor-launch.json"), JSON.stringify({ appId, run: { id: runId, directory: runDir } }))
      writeFileSync(
        settingsFile,
        JSON.stringify({
          "update.mode": "none",
          "terminal.integrated.fontFamily": "JetBrains Mono",
          "terminal.integrated.fontLigatures.enabled": true,
        }),
      )
      const editor = run(settingName, appId, ligatures)
      expect(editor.status, editor.stderr).toBe(0)
      expect(parseNonDefaultSetting(JSON.parse(bash(editor.stdout).stdout), "run")).toMatchObject({
        setting: "terminal.integrated.fontLigatures.enabled",
        value: "true",
        default: "off",
        features: ["extensions.font-ligatures"],
      })
      writeFileSync(
        settingsFile,
        JSON.stringify({ "update.mode": "none", "terminal.integrated.fontLigatures.enabled": false }),
      )
      expect(() => parseNonDefaultSetting(JSON.parse(bash(editor.stdout, {}, "-u").stdout), "run")).toThrow(
        /launchEvidence/,
      )
      const otherApp = appId === "cursor" ? "com.microsoft.VSCode" : "cursor"
      expect(run(settingName, otherApp, ligatures).stderr).toContain("launch refused")
      expect(run(settingName, appId, [...ligatures, "sgr.bold"]).stderr).toContain("launch refused")
    }
    // iTerm2 and Warp ligature switches (#34529 piece 16)
    writeFileSync(
      join(home, "iterm2-dynamic-profile.json"),
      '{"Profiles":[{"Name":"terminfo-measure","Guid":"terminfo-measure-0001","Normal Font":"JetBrainsMono-Regular 12","ASCII Ligatures":true}]}\n',
    )
    const itermLig = run("iterm2-font-ligatures", "iterm2", ligatures)
    expect(itermLig.status, itermLig.stderr).toBe(0)
    expect(parseNonDefaultSetting(JSON.parse(bash(itermLig.stdout).stdout), "run")).toMatchObject({
      setting: "ASCII Ligatures",
      value: "true",
      default: "off",
      features: ["extensions.font-ligatures"],
    })
    writeFileSync(
      join(home, "iterm2-dynamic-profile.json"),
      '{"Profiles":[{"Name":"terminfo-measure","Guid":"terminfo-measure-0001","Normal Font":"JetBrainsMono-Regular 12"}]}\n',
    )
    expect(() => parseNonDefaultSetting(JSON.parse(bash(itermLig.stdout, {}, "-u").stdout), "run")).toThrow(
      /launchEvidence/,
    )
    expect(run("iterm2-font-ligatures", "warp", ligatures).stderr).toContain("launch refused")
    expect(run("iterm2-font-ligatures", "iterm2", [...ligatures, "sgr.bold"]).stderr).toContain("launch refused")

    mkdirSync(join(home, ".warp"), { recursive: true })
    const warpToml = join(home, ".warp/settings.toml")
    writeFileSync(warpToml, '[appearance.text]\nfont_name = "JetBrains Mono"\nligature_rendering_enabled = true\n')
    const warpLig = run("warp-font-ligatures", "warp", ligatures)
    expect(warpLig.status, warpLig.stderr).toBe(0)
    expect(parseNonDefaultSetting(JSON.parse(bash(warpLig.stdout).stdout), "run")).toMatchObject({
      setting: "ligature_rendering_enabled",
      value: "true",
      default: "off",
      features: ["extensions.font-ligatures"],
      launchEvidence: "ligature_rendering_enabled = true",
    })
    writeFileSync(warpToml, '[appearance.text]\nfont_name = "JetBrains Mono"\nligature_rendering_enabled = false\n')
    expect(() => parseNonDefaultSetting(JSON.parse(bash(warpLig.stdout, {}, "-u").stdout), "run")).toThrow(
      /launchEvidence/,
    )
    expect(run("warp-font-ligatures", "iterm2", ligatures).stderr).toContain("launch refused")
    expect(run("warp-font-ligatures", "warp", [...ligatures, "sgr.bold"]).stderr).toContain("launch refused")
    // VS Code and Warp follow-system switches (#34529 piece 29)
    const colorScheme = ["modes.color-scheme-reporting"]
    const vscodeRunDir = join(home, "vscode-follow-run")
    const vscodeRunId = "a".repeat(32)
    const vscodeUserDir = join(vscodeRunDir, `vscode-${vscodeRunId}`, "User")
    mkdirSync(vscodeUserDir, { recursive: true })
    const vscodeSettingsFile = join(vscodeUserDir, "settings.json")
    writeFileSync(
      join(home, "editor-launch.json"),
      JSON.stringify({ appId: "com.microsoft.VSCode", run: { id: vscodeRunId, directory: vscodeRunDir } }),
    )
    writeFileSync(vscodeSettingsFile, JSON.stringify({ "update.mode": "none", "window.autoDetectColorScheme": true }))
    const vscodeFollow = run("com.microsoft.VSCode-follow-system", "com.microsoft.VSCode", colorScheme)
    expect(vscodeFollow.status, vscodeFollow.stderr).toBe(0)
    expect(parseNonDefaultSetting(JSON.parse(bash(vscodeFollow.stdout).stdout), "run")).toMatchObject({
      setting: "window.autoDetectColorScheme",
      value: "true",
      default: "off",
      features: ["modes.color-scheme-reporting"],
      launchEvidence: JSON.stringify({ "update.mode": "none", "window.autoDetectColorScheme": true }),
    })
    for (const held of [
      JSON.stringify({ "update.mode": "none" }),
      JSON.stringify({ "update.mode": "none", "window.autoDetectColorScheme": false }),
    ]) {
      writeFileSync(vscodeSettingsFile, held)
      expect(() => parseNonDefaultSetting(JSON.parse(bash(vscodeFollow.stdout, {}, "-u").stdout), "run")).toThrow(
        /launchEvidence/,
      )
    }
    expect(run("com.microsoft.VSCode-follow-system", "cursor", colorScheme).stderr).toContain("launch refused")
    expect(
      run("com.microsoft.VSCode-follow-system", "com.microsoft.VSCode", [...colorScheme, "sgr.bold"]).stderr,
    ).toContain("launch refused")
    expect(run("com.microsoft.VSCode-follow-system", "com.microsoft.VSCode", null).stderr).toContain("launch refused")
    expect(run("com.microsoft.VSCode-follow-unknown", "com.microsoft.VSCode", colorScheme).stderr).toContain(
      "launch refused",
    )

    writeFileSync(
      warpToml,
      "[general]\nrestore_session = false\nsnackbar_enabled = false\n\n[appearance.themes]\nsystem_theme = true\n",
    )
    const warpFollow = run("warp-follow-system", "warp", colorScheme)
    expect(warpFollow.status, warpFollow.stderr).toBe(0)
    expect(parseNonDefaultSetting(JSON.parse(bash(warpFollow.stdout).stdout), "run")).toMatchObject({
      setting: "system_theme",
      value: "true",
      default: "off",
      features: ["modes.color-scheme-reporting"],
      launchEvidence: "system_theme = true",
    })
    writeFileSync(warpToml, "[general]\nrestore_session = false\n\n[appearance.themes]\nsystem_theme = false\n")
    expect(() => parseNonDefaultSetting(JSON.parse(bash(warpFollow.stdout, {}, "-u").stdout), "run")).toThrow(
      /launchEvidence/,
    )
    expect(run("warp-follow-system", "iterm2", colorScheme).stderr).toContain("launch refused")
    expect(run("warp-follow-system", "warp", [...colorScheme, "sgr.bold"]).stderr).toContain("launch refused")
    expect(run("warp-follow-system", "warp", null).stderr).toContain("launch refused")
    expect(run("warp-follow-unknown", "warp", colorScheme).stderr).toContain("launch refused")
    // Terminal.app Basic profile switch (#34529 piece 30, GitHub-hosted Mac only)
    const hostedEnv = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }
    const termLaunchFile = join(home, "terminal-launch.json")
    writeFileSync(
      termLaunchFile,
      JSON.stringify({
        appId: "terminal-app",
        profileSetup: { requested: "Basic", before: "Clear Dark", after: "Basic", cols: 80, rows: 24 },
      }),
    )
    const termBasic = run("terminal-app-profile-basic", "terminal-app", colorScheme, hostedEnv)
    expect(termBasic.status, termBasic.stderr).toBe(0)
    expect(parseNonDefaultSetting(JSON.parse(bash(termBasic.stdout).stdout), "run")).toMatchObject({
      setting: "profile",
      value: "Basic",
      default: "off",
      features: ["modes.color-scheme-reporting"],
      launchEvidence: "before=Clear Dark, profile = Basic",
    })
    for (const bad of [
      JSON.stringify({ appId: "terminal-app", profileSetup: { before: "Clear Dark", after: "Clear Dark" } }),
      JSON.stringify({ appId: "terminal-app" }),
    ]) {
      writeFileSync(termLaunchFile, bad)
      expect(() => parseNonDefaultSetting(JSON.parse(bash(termBasic.stdout, {}, "-u").stdout), "run")).toThrow(
        /launchEvidence/,
      )
    }
    expect(
      run("terminal-app-profile-basic", "terminal-app", colorScheme, {
        GITHUB_ACTIONS: "",
        RUNNER_ENVIRONMENT: "self-hosted",
      }).stderr,
    ).toContain("launch refused")
    expect(run("terminal-app-profile-basic", "warp", colorScheme, hostedEnv).stderr).toContain("launch refused")
    expect(run("terminal-app-profile-basic", "terminal-app", [...colorScheme, "sgr.bold"], hostedEnv).stderr).toContain(
      "launch refused",
    )
    expect(run("terminal-app-profile-basic", "terminal-app", null, hostedEnv).stderr).toContain("launch refused")
    expect(run("terminal-app-profile-unknown", "terminal-app", colorScheme, hostedEnv).stderr).toContain(
      "launch refused",
    )
    for (const args of [
      ["", "warp", null],
      ["", "warp", colorScheme],
      ["", "com.microsoft.VSCode", colorScheme],
      ["", "terminal-app", colorScheme],
      ["iterm2-clear-asks", "iterm2", erase],
    ] as const) {
      const plain = run(args[0], args[1], args[2] && [...args[2]])
      expect(plain.status, plain.stderr).toBe(0)
      expect(bash(plain.stdout).stdout).toBe("none\n")
    }
    for (const [setting, app, ids] of [
      ["cmux-clipboard-read", "iterm2", read],
      ["cmux-clipboard-read", "cmux", [...read, ...erase]],
      ["cmux-clipboard-read", "cmux", null],
      ["cmux-anything", "cmux", read],
      ["iterm2-clear-asks", "iterm2", read],
    ] as const) {
      expect(run(setting, app, ids && [...ids]).stderr).toContain("launch refused")
    }
    const unswitched = run("iterm2-undeclared-here", "iterm2", erase)
    expect(unswitched.stderr).toContain("has no way to switch it on here; launch refused")
    expect(unswitched.status).toBe(1)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// 34567: timeout-minutes went from 35 to 70, but the collect step kept its own JOB_LIMIT_S=35*60 and flushed
// cursor and VS Code at ~31.6 min (run 44112785444). The poll budget is the job wall, counted from the first step.
test("the hosted collector's poll budget is the job wall, measured from job start", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const job = workflow.jobs["measure-macos"] as { "timeout-minutes": number; steps: { name?: string; run?: string }[] }
  const collect = job.steps.find(
    (step) => step.name === "Launch, emit the receipt, and collect as the last mutating step",
  )
  const limit = /^\s*JOB_LIMIT_S=\$\(\((\d+) \* 60\)\)$/mu.exec(collect?.run ?? "")
  expect(limit, "the collect step declares JOB_LIMIT_S as minutes * 60").not.toBeNull()
  expect(Number(limit![1])).toBe(job["timeout-minutes"])
  // The poll ends on the clock: each sleep-1 iteration took ~1.13 s on that run, so an iteration count would
  // run ~5.6 min past a 70-minute wall and lose the flush (@dev/18, 34567).
  expect(collect!.run).toMatch(/^\s*deadline=\$\(\( JOB_START_EPOCH \+ JOB_LIMIT_S - FLUSH_MARGIN_S \)\)$/mu)
  expect(collect!.run).toMatch(/^\s*\[ "\$\(date \+%s\)" -lt "\$deadline" \] \|\| break$/mu)
  expect(collect!.run).not.toMatch(/attempt<=poll_s/u)
  expect(job.steps[0]!.run, "the first step records the job start the budget is measured from").toContain(
    'printf \'JOB_START_EPOCH=%s\\n\' "$(date +%s)" >> "$GITHUB_ENV"',
  )
})

// 34613: the first step recorded JOB_START_EPOCH after its three fetches and the receipt process, so bootstrap
// time was never counted and came out of the 180 s flush reserve (a 180 s bootstrap left none). Run the real step
// on a fake clock where each fetch and the receipt process take 60 s: the recorded start is the clock before them.
test("a slow bootstrap spends the poll budget: the job clock starts before the first fetch", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const bootstrap = (workflow.jobs["measure-macos"].steps as { run?: string }[])[0]!.run
  if (!bootstrap) throw new Error("The bootstrap step has no run script")
  const directory = mkdtempSync(join(tmpdir(), "hosted-job-clock-"))
  const clock = join(directory, "clock")
  const githubEnv = join(directory, "github-env")
  const START = 1_000_000
  const STEP_S = 60
  writeFileSync(clock, String(START))
  writeFileSync(githubEnv, "")
  const advance = `now=$(cat "$CLOCK"); printf '%s' "$((now + ${STEP_S}))" > "$CLOCK"`
  writeFileSync(
    join(directory, "date"),
    '#!/bin/bash\nif [ "$1" = "+%s" ]; then cat "$CLOCK"; echo; else exec /bin/date "$@"; fi\n',
    { mode: 0o755 },
  )
  writeFileSync(
    join(directory, "curl"),
    `#!/bin/bash\nwhile [ $# -gt 0 ]; do if [ "$1" = "--output" ]; then : > "$2"; fi; shift; done\n${advance}\n`,
    { mode: 0o755 },
  )
  writeFileSync(join(directory, "node"), `#!/bin/bash\nprintf '{}' > "\${@: -1}"\n${advance}\n`, { mode: 0o755 })
  try {
    const result = spawnSync("/bin/bash", ["-c", bootstrap], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        CLOCK: clock,
        GITHUB_ENV: githubEnv,
        RUNNER_TEMP: directory,
        MEASURED_SHA: "a".repeat(40),
        REQUESTED_SHA: "",
        GH_TOKEN: "fixture-token",
        GITHUB_API_URL: "http://127.0.0.1:9",
        GITHUB_REPOSITORY: "fixture/repo",
      },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(Number(readFileSync(clock, "utf8")) - START, "four fetches and the receipt process ran").toBe(5 * STEP_S)
    const recorded = /^JOB_START_EPOCH=(\d+)$/mu.exec(readFileSync(githubEnv, "utf8"))
    expect(recorded, "the bootstrap recorded the job start").not.toBeNull()
    expect(Number(recorded![1]), "the 4 min bootstrap is inside the budget, not after its start").toBe(START)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("hosted collector build runs at background priority", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const build = workflow.jobs["measure-macos"].steps.find(
    (step: { name?: string }) => step.name === "Build and retain the current collector",
  ).run as string
  const directory = mkdtempSync(join(tmpdir(), "hosted-build-priority-"))
  const out = join(directory, "measurement-artifacts")
  mkdirSync(out)
  mkdirSync(join(directory, "packages/terminfo.dev/dist"), { recursive: true })
  writeFileSync(join(directory, "bun.lock"), "fixture lock")
  writeFileSync(join(directory, "packages/terminfo.dev/dist/terminfo.bundle.receipt.json"), "{}")
  writeFileSync(join(directory, "packages/terminfo.dev/dist/terminfo.bundle.mjs"), "fixture bundle")
  writeFileSync(join(directory, "bun"), '#!/bin/bash\nps -o ni= -p "$$" >> "$RUNNER_TEMP/priorities"\n', {
    mode: 0o755,
  })
  writeFileSync(
    join(directory, "nice"),
    '#!/bin/bash\nprintf "%s\\0%s\\0" "$1" "$2" >> "$RUNNER_TEMP/nice-requests"\nexec /usr/bin/nice "$@"\n',
    { mode: 0o755 },
  )
  try {
    const result = spawnSync("/bin/bash", ["-c", build], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, RUNNER_TEMP: directory },
    })
    expect(result.status, result.stderr).toBe(0)
    const priorities = readFileSync(join(directory, "priorities"), "utf8").trim().split(/\s+/).map(Number)
    expect(priorities).toHaveLength(3)
    expect(priorities.every((priority) => priority >= 10)).toBe(true)
    expect(readFileSync(join(directory, "nice-requests"), "utf8").split("\0").slice(0, -1)).toEqual([
      "-n",
      "10",
      "-n",
      "10",
      "-n",
      "10",
    ])
    expect(readFileSync(join(out, "collector-build.json"), "utf8")).toBe("{}")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("an exact sha input pins the checkout and refuses a difference", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const dispatch = workflow.on.workflow_dispatch
  expect(dispatch.inputs.sha).toMatchObject({ type: "string", required: false })
  const steps = workflow.jobs["measure-macos"].steps as {
    uses?: string
    name?: string
    with?: Record<string, string>
    env?: Record<string, string>
    run?: string
  }[]
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))
  expect(checkout?.with?.ref).toBe("${{ inputs.sha || github.sha }}")
  // The shape is checked inside the bootstrap step, ahead of its first fetch: a step of its own here
  // would push the checkout off step 1, which the identity probe pins (macos-identity-probe.test.ts).
  const bootstrap = steps.find((step) => step.name === "Bootstrap the pinned producer and sample at job start")
  expect(bootstrap?.env?.REQUESTED_SHA).toBe("${{ inputs.sha }}")
  const bootstrapRun = bootstrap?.run
  if (!bootstrapRun) throw new Error("The bootstrap step is absent")
  const block = bootstrapRun.match(/# BEGIN SHA-INPUT-VALIDATION\n([\s\S]*?)\n\s*# END SHA-INPUT-VALIDATION/u)?.[1]
  if (!block) throw new Error("The sha format block is absent from the bootstrap step")
  const fetchIndex = bootstrapRun.indexOf("curl ")
  expect(fetchIndex).toBeGreaterThan(0)
  expect(bootstrapRun.indexOf("# BEGIN SHA-INPUT-VALIDATION")).toBeLessThan(fetchIndex)
  const guard = steps.find((step) => step.name === "Refuse a checkout that differs from the requested sha")
  expect(guard?.env?.REQUESTED_SHA).toBe("${{ inputs.sha }}")
  const guardRun = guard?.run
  if (!guardRun) throw new Error("The sha refusal step is absent")
  const checkedOut = "f".repeat(40)
  const directory = mkdtempSync(join(tmpdir(), "hosted-sha-guard-"))
  writeFileSync(join(directory, "git"), `#!/bin/bash\nprintf '%s\\n' ${checkedOut}\n`, { mode: 0o755 })
  const attempt = (script: string, requested: string) =>
    spawnSync("/bin/bash", ["-c", script], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, REQUESTED_SHA: requested },
    })
  try {
    // The format block owns the shape: only 40 lowercase hex characters may reach a fetch.
    expect(attempt(block, "").status).toBe(0)
    const full = attempt(block, checkedOut)
    expect(full.status, full.stderr).toBe(0)
    const short = attempt(block, "f".repeat(39))
    expect(short.status).toBe(1)
    expect(short.stdout).toContain("exactly 40")
    const long = attempt(block, "f".repeat(41))
    expect(long.status).toBe(1)
    expect(long.stdout).toContain("exactly 40")
    const upper = attempt(block, "F".repeat(40))
    expect(upper.status).toBe(1)
    expect(upper.stdout).toContain("lowercase hex")
    const branch = attempt(block, "main")
    expect(branch.status).toBe(1)
    expect(branch.stdout).toContain("lowercase hex")
    // The comparison step only compares: the shape was settled above it.
    const pinned = attempt(guardRun, checkedOut)
    expect(pinned.status, pinned.stderr).toBe(0)
    const unpinned = attempt(guardRun, "")
    expect(unpinned.status, unpinned.stderr).toBe(0)
    const other = "a".repeat(40)
    const mismatch = attempt(guardRun, other)
    expect(mismatch.status).toBe(1)
    expect(mismatch.stdout).toContain(other)
    expect(mismatch.stdout).toContain(checkedOut)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("spent iTerm consent action is absent from the workflow", () => {
  const workflow = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  expect(workflow).not.toContain("18f8ea627153436fbb6a03572beb00ca")
  expect(workflow).not.toContain("ITERM_CONSENT_PID")
  expect(workflow).not.toContain("iterm_consent_check")
})

test.each([
  ["1", "", "true"],
  ["0", "", undefined],
  ["1", "iterm2-clear-history", "false"],
  ["1", "iterm2-clear-asks", undefined],
])("iTerm API preference readback %s controls launch, with the setting %j", (readback, asked, refusesClear) => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const collect = workflow.jobs["measure-macos"].steps.find((step: { id?: string }) => step.id === "collect").run
  const script = collect.match(/<<'ITERM_STARTUP'\n([\s\S]*?)\n\s*ITERM_STARTUP/u)?.[1]
  if (!script) throw new Error("Existing iTerm startup block is absent")
  const calls: { file: string; args: string[] }[] = []
  const execute = () =>
    runInNewContext(script, {
      Buffer,
      process: {
        argv: ["node", "-", "/Applications/iTerm.app", "--command=fixture", "0123456789abcdef0123456789abcdef"],
        env: { RUN_SETTING: asked },
        stdout: { write() {} },
      },
      require: () => ({
        spawnSync: (file: string, args: string[]) => {
          calls.push({ file, args })
          const stdout = file.endsWith("PlistBuddy")
            ? args.includes("Print :CFBundleIdentifier")
              ? "com.googlecode.iterm2"
              : "3.7.10"
            : file.endsWith("defaults") && args[0] === "read"
              ? readback
              : ""
          return { status: file.endsWith("pgrep") ? 1 : 0, stdout, stderr: "", signal: null }
        },
      }),
    })
  if (readback === "1") execute()
  else expect(execute).toThrow(/API server/u)
  const api = calls.filter(({ args }) => args.includes("EnableAPIServer"))
  expect(api.map(({ args }) => args)).toEqual([
    ["write", "com.googlecode.iterm2", "EnableAPIServer", "-bool", "true"],
    ["read", "com.googlecode.iterm2", "EnableAPIServer"],
  ])
  const first = api[0]
  if (!first) throw new Error("API preference write absent")
  expect(calls.findIndex(({ file }) => file.endsWith("pgrep"))).toBeLessThan(calls.indexOf(first))
  expect(calls.some(({ file }) => file.endsWith("/open"))).toBe(readback === "1")
  expect(calls.find(({ args }) => args.includes("PreventEscapeSequenceFromClearingHistory"))?.args.at(-1)).toBe(
    refusesClear,
  )
  if (readback === "1") {
    // #38933 (@cto c743635d): the one open carries both marker variables, right after a second pgrep.
    expect(calls.at(-2)?.file).toBe("/usr/bin/pgrep")
    expect(calls.at(-1)).toEqual({
      file: "/usr/bin/open",
      args: [
        "-a",
        "/Applications/iTerm.app",
        "--env",
        "TERMINFO_TERM_FEATURES_LAUNCH=0123456789abcdef0123456789abcdef",
        "--env",
        "TERMINFO_RUN_ID=0123456789abcdef0123456789abcdef",
        "--args",
        "--command=fixture",
      ],
    })
  }
})

// The actual shell must launch and record one array. Parser fixtures cannot catch a
// workflow that records a parallel recipe or never writes the uploaded handoff.
const MARKER = "0123456789abcdef0123456789abcdef"
test.each([
  ["macos", "ghostty"],
  ["macos", "wezterm"],
  ["macos", "alacritty"],
  ["windows", "windows-terminal"],
  ["windows", "alacritty"],
  ["windows", "wezterm"],
])("%s %s launches the exact array retained by the argv apparatus", (os, app) => {
  const workflow = parse(readFileSync(join(root, `.github/workflows/${os}-measurement.yml`), "utf8"))
  const collect = workflow.jobs[`measure-${os}`].steps.find((step: { id?: string }) => step.id === "collect").run
  const arm = [...collect.matchAll(new RegExp(`\\n\\s+${app}\\)\\n([\\s\\S]*?)\\n\\s+;;`, "g"))].at(-1)
  expect(arm, "the production direct-launch case exists").toBeDefined()
  const directory = mkdtempSync(join(tmpdir(), "launch-array-"))
  const out = join(directory, "artifacts")
  const bundle = join(directory, "Fixture.app")
  const launched = join(directory, "invoked.json")
  mkdirSync(out)
  mkdirSync(join(bundle, "Contents/MacOS"), { recursive: true })
  mkdirSync(join(directory, "home"))
  try {
    for (const binary of [
      join(bundle, "Contents/MacOS", app),
      join(directory, "windows-terminal/WindowsTerminal.exe"),
      join(directory, "alacritty/alacritty.exe"),
      join(directory, "wezterm/wezterm-gui.exe"),
    ]) {
      mkdirSync(dirname(binary), { recursive: true })
      writeFileSync(
        binary,
        `#!/usr/bin/env node\nif (process.argv[2] === '--version') console.log('fixture 1.0'); else { require('node:fs').writeFileSync(process.env.INVOKED, JSON.stringify(process.argv.slice(1))); require('node:fs').writeFileSync(process.env.INVOKED + '.env', JSON.stringify({ marker: process.env.TERMINFO_TERM_FEATURES_LAUNCH ?? null, runId: process.env.TERMINFO_RUN_ID ?? null, termFeatures: process.env.TERM_FEATURES ?? null, token: process.env.OSC7577_TOKEN ?? null })) }\n`,
        { mode: 0o755 },
      )
    }
    // 32555: the macOS direct-binary arms call the workflow's marker helper; it runs here as written, with only the
    // receipt run-id read and the already-running check stubbed, so the launched binary must inherit the marker.
    const helper = os === "macos" ? /^term_features_launch_env\(\) \{\n[\s\S]*?\n\}\n/mu.exec(collect)?.[0] : ""
    if (os === "macos") expect(helper, "the launch step defines the marker helper").toBeDefined()
    // On Windows the lines right before the launch prepare the environment for every app.
    const prepare = /^unset TERM_FEATURES [\s\S]*?\nexport TERMINFO_TERM_FEATURES_LAUNCH\n/mu.exec(collect)?.[0]
    if (os === "windows") expect(prepare, "the launch step prepares the marker").toBeDefined()
    const stubs = `node() { if [ "$3" = run-id ]; then echo ${MARKER}; else command node "$@"; fi; }\n${
      os === "macos" ? `pgrep() { return 1; }\n${helper}` : prepare
    }`
    const result = spawnSync("/bin/bash", ["-e", "-c", `cygpath() { printf '%s' "$2"; };\n${stubs}${arm![1]}\nwait`], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: join(directory, "home"),
        RUNNER_TEMP: directory,
        APP_BUNDLE: bundle,
        APPARATUS: root,
        OUT: out,
        INVOKED: launched,
        TERM_FEATURES: "inherited-from-runner",
        OSC7577_TOKEN: "inherited-from-runner",
        WIN_OUT: "C:\\run with spaces",
        WIN_COMMAND: "C:\\run with spaces\\serve.ps1",
        COMMAND_PATH: join(directory, "serve with spaces.command"),
      },
    })
    expect(result.status, result.stderr).toBe(0)
    const actual = JSON.parse(readFileSync(launched, "utf8"))
    expect(actual).toEqual(expect.arrayContaining([expect.any(String)]))
    expect(JSON.parse(readFileSync(join(out, "app-argv.json"), "utf8"))).toEqual(actual)
    if (os === "windows" || app !== "alacritty") {
      expect(
        JSON.parse(readFileSync(`${launched}.env`, "utf8")),
        "the app inherits this run's marker, both variables removed",
      ).toEqual({
        marker: MARKER,
        // On Windows the collector's own script sets the run ID, from the receipt.
        runId: os === "macos" ? MARKER : null,
        termFeatures: null,
        token: null,
      })
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// Startup evidence must precede readiness, survive early errors and append collector stderr.
// Existing argv/YAML tests never execute the generated shell, so they missed the empty archive.
// Compose the shipping editor caller and generated command: separate mocks missed the launch/receipt
// identity split and dotenv pollution. The PTY substitutes for GUI launch, never for the child reader.
test.each([
  "waiting",
  "bad-receipt",
  "collector",
  "selected",
  "editor-present",
  "editor-absent",
  "editor-empty",
  "editor-missing",
  "editor-unequal",
  "editor-bad-receipt",
] as const)("hosted command preserves startup evidence and PTY stdout through %s", async (scenario) => {
  const editor = scenario.startsWith("editor-")
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const collect = workflow.jobs["measure-macos"].steps.find((step: { id?: string }) => step.id === "collect")
    .run as string
  // The runner parses the whole step before reaching any extracted caller (30392).
  const syntax = spawnSync("/bin/bash", ["-n"], { input: collect, encoding: "utf8" })
  expect(syntax.status, syntax.stderr).toBe(0)
  const producer = collect.match(/(?:PROBE_IDS_ARGS=""\n[\s\S]*?)?cat > "\$COMMAND_PATH" <<SCRIPT\n[\s\S]*?\nSCRIPT\n/)
  expect(producer, "production command producer exists").not.toBeNull()
  const directory = mkdtempSync(join(tmpdir(), "hosted-entry-"))
  const out = join(directory, "measurement-artifacts")
  const command = join(directory, "collect.command")
  const collector = join(directory, "collector.ts")
  const launchId = "c".repeat(32)
  const run = { id: launchId, directory, scriptPath: join(directory, `serve-${launchId}.sh`) }
  mkdirSync(out)
  try {
    const invocation = join(out, "invocation")
    const priority = join(out, "priority")
    writeFileSync(
      collector,
      scenario === "selected"
        ? `import { mock } from "bun:test";
import { writeFileSync } from "node:fs";
import { getPriority } from "node:os";
writeFileSync(${JSON.stringify(priority)}, String(getPriority()));
mock.module(${JSON.stringify(join(root, "packages/terminfo.dev/src/serve.ts"))}, () => ({
  getCliSuiteProbeHash: () => "fixture-suite",
  getTrustedSuiteReceipt: () => { throw new Error("unexpected receipt read"); },
  collectProbeRun: async (options) => {
    writeFileSync(${JSON.stringify(join(out, "selection.json"))}, JSON.stringify({ ids: options.ids }));
    writeFileSync(${JSON.stringify(invocation)}, [...process.argv.slice(2), process.env.TERMINFO_PROBE_IDS ?? "unset", process.env.TERMINFO_CAPTURE_RUN_ID, process.env.TERMINFO_RUN_ID].join("\\0") + "\\0");
    process.stdout.write("probe-stdout\\n");
    process.stderr.write("collector-first\\ncollector-second\\n");
    process.exit(7);
  },
}));
mock.module(${JSON.stringify(join(root, "packages/terminfo.dev/src/probe-output.ts"))}, () => ({ probeOutputStream: () => process.stdout }));
await import(${JSON.stringify(join(root, "packages/terminfo.dev/src/index.tsx"))});
`
        : `import { writeFileSync } from "node:fs";
import { getPriority } from "node:os";
import { execFileSync } from "node:child_process";
import { readTerminalChildEnvironment } from ${JSON.stringify(join(root, "packages/terminfo.dev/src/terminal-child-environment.ts"))};
writeFileSync(${JSON.stringify(priority)}, String(getPriority()));
writeFileSync(${JSON.stringify(invocation)}, [...process.argv.slice(2), process.env.TERMINFO_PROBE_IDS ?? "unset", process.env.TERMINFO_CAPTURE_RUN_ID, process.env.TERMINFO_RUN_ID].join("\\0") + "\\0");
${
  editor
    ? `const tty = execFileSync("tty", { encoding: "utf8", stdio: ["inherit", "pipe", "pipe"] }).trim();
writeFileSync(${JSON.stringify(join(out, "child.json"))}, JSON.stringify({ reading: readTerminalChildEnvironment(process.env, ${JSON.stringify(launchId)}, process.pid, tty).termFeatures, marker: process.env.TERMINFO_TERM_FEATURES_LAUNCH, control: process.env.TERMINFO_RUN_ID, capture: process.env.TERMINFO_CAPTURE_RUN_ID }));`
    : ""
}
process.stdout.write("probe-stdout\\n");
process.stderr.write("collector-first\\ncollector-second\\n");
process.exit(7);
`,
    )
    const generated = spawnSync("/bin/bash", ["-c", producer![0]], {
      encoding: "utf8",
      env: {
        ...process.env,
        OUT: out,
        COMMAND_PATH: command,
        BUN_DIR: "/bin",
        NODE_DIR: "/usr/bin",
        COLLECTOR_BUN: BUN,
        COLLECTOR: collector,
        TARGET_VERSION_EXPORT: "",
        PROBE_IDS: scenario === "selected" ? '["device.primary-da"]' : "null",
        CAPTURE_RUN_ID: "b".repeat(32),
      },
    })
    expect(generated.status, generated.stderr).toBe(0)
    if (scenario !== "waiting") {
      writeFileSync(join(out, "collector-ready"), "")
      writeFileSync(
        join(out, "host-measured.json"),
        JSON.stringify(
          scenario === "bad-receipt" || scenario === "editor-bad-receipt" ? {} : { runId: "a".repeat(32) },
        ),
      )
    }
    const commandEnv = { ...process.env }
    commandEnv.HOSTED_NICE_REQUEST = join(out, "nice-request")
    delete commandEnv.TERMINFO_PROBE_IDS
    let result!: SpawnSyncReturns<string>
    if (editor) {
      const source = collect.split("<<'HOSTED_EDITOR_START'\n")[1]?.split("\nHOSTED_EDITOR_START")[0]
      expect(source, "production editor caller exists").toBeDefined()
      writeFileSync(join(directory, ".env"), "TERM_FEATURES=hostile-dotenv-only\n")
      const previous = process.env.TERM_FEATURES
      process.env.TERM_FEATURES = "hostile-parent-only"
      try {
        await runInNewContext(`(async () => {${source}\n})()`, {
          process: {
            cwd: () => root,
            env: { APP_ID: "com.microsoft.VSCode", RUNNER_TEMP: directory, EDITOR_COMMAND_PATH: command },
          },
          console: { log: () => {} },
          Bun: { sleep: async () => {} },
          require: (id: string) => {
            if (id === "node:fs") {
              return {
                existsSync: (path: string) => path === join(directory, "owner-tty.txt"),
                readFileSync,
                writeFileSync,
              }
            }
            if (id.endsWith("/daemon-client.ts")) return { createProbeRun: () => run, shellQuote }
            if (id.endsWith("/app.ts")) {
              return {
                prepareCliLaunch,
                launchPreparedCli: (prepared: ReturnType<typeof prepareCliLaunch>) => {
                  expect(prepared.env.TERM_FEATURES).toBeUndefined()
                  expect(prepared.env.TERMINFO_RUN_ID).toBe(launchId)
                  expect(prepared.env.TERMINFO_TERM_FEATURES_LAUNCH).toBe(launchId)
                  if (scenario === "editor-missing") {
                    delete prepared.env.TERMINFO_TERM_FEATURES_LAUNCH
                    delete prepared.env.TERMINFO_RUN_ID
                  }
                  if (scenario === "editor-unequal") prepared.env.TERMINFO_TERM_FEATURES_LAUNCH = "d".repeat(32)
                  const terminalCommand =
                    (scenario === "editor-present"
                      ? "export TERM_FEATURES=terminal-own-export; "
                      : scenario === "editor-empty"
                        ? "export TERM_FEATURES=''; "
                        : "") +
                    "/bin/bash -p " +
                    shellQuote(run.scriptPath)
                  const args =
                    process.platform === "darwin"
                      ? ["-q", "/dev/null", "/bin/bash", "-p", "-c", terminalCommand]
                      : ["-q", "-e", "-c", "/bin/bash -p -c " + shellQuote(terminalCommand), "/dev/null"]
                  result = spawnSync("/usr/bin/script", args, {
                    cwd: directory,
                    env: {
                      ...prepared.env,
                      HOSTED_NICE_REQUEST: commandEnv.HOSTED_NICE_REQUEST,
                      TERMINFO_PROBE_IDS: undefined,
                    },
                    encoding: "utf8",
                  })
                  return { identityPath: prepared.identityPath }
                },
                ownedCliProcessWindow: () => ({ provider: "cli-process", ownerPid: 123, tty: "/dev/fixture" }),
              }
            }
            throw Error(`Unexpected editor dependency: ${id}`)
          },
        })
      } finally {
        if (previous === undefined) delete process.env.TERM_FEATURES
        else process.env.TERM_FEATURES = previous
      }
      expect(readFileSync(join(directory, "measurement-artifacts/editor-launch.json"), "utf8")).not.toContain(
        "hostile-parent-only",
      )
    } else {
      result = spawnSync(
        "/bin/bash",
        [
          "-c",
          'nice() { printf "%s\\0%s\\0" "$1" "$2" > "$HOSTED_NICE_REQUEST"; command nice "$@"; }; export -f nice; sleep() { printf "early-wait-error\\n" >&2; }; export -f sleep; /bin/bash "$1"',
          "fixture",
          command,
        ],
        { encoding: "utf8", env: commandEnv },
      )
    }
    const log = readFileSync(join(out, "collector.log"), "utf8")
    expect(log).toMatch(/phase=entry.*utc=.*pid=.*tty=/)
    if (scenario === "waiting") {
      expect(result.status).toBe(1)
      expect(log).toContain("early-wait-error")
      expect(log).toContain("Receipt self-parse never succeeded")
      expect(log).not.toContain("phase=receipt-ready")
    } else {
      expect(log).toContain("phase=receipt-ready")
      if (scenario === "bad-receipt" || scenario === "editor-bad-receipt") {
        expect(result.status).toBe(1)
        expect(log).toContain("Receipt has no launch run ID")
        expect(log).not.toContain("phase=collector-invoked")
      } else {
        // AC2: the real CLI must pass the selection to the collector, before any probe callback.
        if (scenario === "selected") {
          expect(JSON.parse(readFileSync(join(out, "selection.json"), "utf8"))).toEqual({
            ids: ["device.primary-da"],
          })
        }
        expect(log).toContain("phase=run-id-parsed")
        expect(log).toContain("phase=collector-invoked")
        expect(Number(readFileSync(priority, "utf8"))).toBeGreaterThanOrEqual(10)
        if (!editor) {
          expect(readFileSync(commandEnv.HOSTED_NICE_REQUEST, "utf8").split("\0").slice(0, -1)).toEqual(["-n", "10"])
        }
        expect(log).toContain("collector-first\ncollector-second\n")
        expect(log).toContain("phase=collector-exited status=7")
        expect(readFileSync(join(out, "collector-exit"), "utf8")).toBe("7\n")
        expect(String(result!.stdout).replace(/\r\n/g, "\n")).toBe("probe-stdout\n")
        if (editor) {
          const child = JSON.parse(readFileSync(join(out, "child.json"), "utf8")) as {
            reading: unknown
            marker?: string
            control?: string
            capture?: string
          }
          expect(child.capture).toBe("b".repeat(32))
          expect(child.marker).toBe(
            scenario === "editor-missing" ? undefined : scenario === "editor-unequal" ? "d".repeat(32) : launchId,
          )
          if (scenario === "editor-missing" || scenario === "editor-unequal") {
            expect(child.reading).toEqual({
              status: "unavailable",
              reason: "TERM_FEATURES child environment lacks this run's clean-launch marker and run control",
            })
            expect(child.control).toBe("a".repeat(32))
          } else {
            expect(child.reading).toMatchObject({
              status: "measured",
              runId: launchId,
              launchMarker: launchId,
              present: scenario !== "editor-absent",
              value: scenario === "editor-present" ? "terminal-own-export" : "",
            })
          }
        }
        expect(readFileSync(join(out, "invocation"), "utf8").split("\0").slice(0, -1)).toEqual([
          "test",
          "--output",
          join(out, "run.json"),
          ...(scenario === "selected" ? ["--probe-ids", '["device.primary-da"]'] : []),
          "unset",
          "b".repeat(32),
          editor && scenario !== "editor-missing" && scenario !== "editor-unequal" ? launchId : "a".repeat(32),
        ])
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// A successful display-capture command proves no app window. Exercise the existing evidence
// block with platform command responses, keeping real subprocess capture and artifact writes.
// Terminal acquisition can refuse with collector exit0; the older app cases supply iTerm timestamps
// and cannot catch skipped diagnostics or a lost collection interval/identity in that success path.
test.each([
  { appId: "terminal-app", missingLaunch: false, collectOutcome: "success", expectedExit: 0 },
  { appId: "terminal-app", missingLaunch: true, collectOutcome: "success", expectedExit: 0 },
  { appId: "warp", missingLaunch: false, collectOutcome: "failure", expectedExit: 0 },
  { appId: "iterm2", missingLaunch: false, collectOutcome: "failure", expectedExit: 1 },
  { appId: "cmux", missingLaunch: false, collectOutcome: "failure", expectedExit: 0 },
  { appId: "cursor", missingLaunch: false, collectOutcome: "failure", expectedExit: 0 },
  { appId: "com.microsoft.VSCode", missingLaunch: false, collectOutcome: "failure", expectedExit: 0 },
  { appId: "cursor", missingLaunch: true, collectOutcome: "failure", expectedExit: 1 },
  { appId: "cursor", missingLaunch: true, collectOutcome: "success", expectedExit: 0 },
  // 34597: VSCode's evidence capture (a 42-minute log window killed at its 20 s wall) failed run 44138709249's job
  // after a successful collection; an editor's successful collection keeps its outcome, as Cursor's does.
  { appId: "com.microsoft.VSCode", missingLaunch: true, collectOutcome: "failure", expectedExit: 1 },
  { appId: "com.microsoft.VSCode", missingLaunch: true, collectOutcome: "success", expectedExit: 0 },
])(
  "$appId diagnostics preserve collection outcome (missing launch: $missingLaunch, collect: $collectOutcome)",
  ({ appId, missingLaunch, collectOutcome, expectedExit }) => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
    const step = workflow.jobs["measure-macos"].steps.find(
      (row: { name?: string }) => row.name === "Preserve terminal launch failure evidence",
    )
    expect(step, "existing failure owner includes Warp").toBeDefined()
    expect(step.if).toContain("matrix.id == 'warp'")
    const editor = appId === "cursor" || appId === "com.microsoft.VSCode"
    const terminal = appId === "terminal-app"
    if (editor) {
      const close = workflow.jobs["measure-macos"].steps.find(
        (row: { name?: string }) => row.name === "Retain editor launch files and close only its owned GUI",
      )
      expect(close).toBeDefined()
      expect(workflow.jobs["measure-macos"].steps.indexOf(step)).toBeLessThan(
        workflow.jobs["measure-macos"].steps.indexOf(close),
      )
      expect(close.if).toContain("always()")
    }
    const source = (step.run as string).match(/^bun --eval '([\s\S]*)'\s*$/)?.[1]
    expect(source).toBeDefined()
    const directory = mkdtempSync(join(tmpdir(), "hosted-failure-"))
    const out = join(directory, "measurement-artifacts")
    mkdirSync(out)
    writeFileSync(
      join(out, "warp-launch-process.json"),
      JSON.stringify({ childPid: 4242, name: "fixture", launchStart: "2026-10-20T02:00:00Z" }),
    )
    const editorLaunch = {
      appId,
      run: { id: "a".repeat(32), directory: "/fixture/owned-run" },
      terminalWindow: {
        provider: "cli-process",
        ownerPid: 4242,
        executablePath: "/Applications/Editor.app/Contents/MacOS/Editor",
        marker: { flag: "--user-data-dir", value: "/fixture/owned-run/profile" },
        tty: "/dev/ttys001",
        // 34597: the launcher's measured owner birth; failure evidence queries only this interval.
        ownerBirth: {
          pid: 4242,
          startedAtEpochSeconds: Date.parse("2026-10-20T02:00:00Z") / 1000,
          observedAt: "2026-10-20T02:00:12.255Z",
        },
      },
    }
    if (!missingLaunch) writeFileSync(join(out, "editor-launch.json"), JSON.stringify(editorLaunch))
    const collectorAncestry =
      "Hosted Darwin measured process ancestry: 4244:bun </fixture/bun> <- 4242:/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal </System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal> <- 1:/sbin/launchd </sbin/launchd>"
    if (terminal) {
      writeFileSync(join(out, "collector-exit"), "0\n")
      writeFileSync(join(out, "collector.log"), collectorAncestry + "\n")
    }
    if (!terminal || !missingLaunch) {
      writeFileSync(
        join(out, "host-measured.json"),
        JSON.stringify({
          runId: "b".repeat(32),
          appLaunch: {
            bundlePath: terminal ? "/System/Applications/Utilities/Terminal.app" : "/Applications/cmux.app",
            executablePath: terminal
              ? "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal"
              : "/Applications/cmux.app/Contents/MacOS/cmux",
          },
        }),
      )
    }
    const windows = [
      {
        id: 37,
        ownerPid: 4242,
        layer: 0,
        bounds: { x: 282, y: 43, width: 460, height: 639 },
        sharingState: 0,
        memoryUsage: 2368,
      },
    ]
    const prelude = `const originalSpawn = Bun.spawn;
    Bun.spawn = (argv, options) => {
      const command = argv[0];
      if (command.endsWith("screencapture")) require("node:fs").writeFileSync(argv.at(-1), "fixture unclassified image bytes");
      const output = command.endsWith("osascript") ? ${JSON.stringify(JSON.stringify(windows))}
        : command.endsWith("ps") ? "PID PPID PGID TTY COMM\\n4242 1 4242 ?? stable\\n"
        : command.endsWith("log") ? "[]" : "";
      return originalSpawn(["/bin/bash", "-c", "printf '%s' \\\"$1\\\"", "fixture", output], options);
    };\n`
    try {
      const result = spawnSync(BUN, ["--eval", prelude + source], {
        encoding: "utf8",
        env: {
          ...process.env,
          APP_ID: appId,
          COLLECT_OUTCOME: collectOutcome,
          RUNNER_TEMP: directory,
          GITHUB_WORKSPACE: root,
          COLLECT_STARTED_AT: "2026-10-20T02:00:00Z",
          ITERM_LAUNCH_START: terminal ? "" : "2026-10-20T02:00:00Z",
          ITERM_LAUNCH_END: terminal ? "" : "2026-10-20T02:00:01Z",
        },
      })
      expect(result.status, result.stderr).toBe(expectedExit)
      expect(step.env.COLLECT_OUTCOME).toBe("${{ steps.collect.outcome }}")
      const prefix = appId === "iterm2" ? "iterm" : appId === "com.microsoft.VSCode" ? "vscode" : appId
      const summary = JSON.parse(readFileSync(join(out, `${prefix}-failure-evidence.json`), "utf8"))
      expect(summary).toMatchObject({
        appId,
        childPid: appId === "warp" ? 4242 : null,
        screenContent: "unmeasured: inspect raw display for blank or desktop-only content; not owned-window proof",
      })
      const census = JSON.parse(readFileSync(join(out, `${prefix}-windows.json`), "utf8"))
      expect(census).toHaveProperty("stdout.text", JSON.stringify(windows))
      expect(census).toHaveProperty("stdout.omittedBytes", 0)
      if (appId !== "iterm2") {
        expect(JSON.parse(readFileSync(join(out, `${prefix}-processes.json`), "utf8"))).toHaveProperty(
          "stdout.text",
          expect.stringContaining("4242"),
        )
      }
      const log = JSON.parse(readFileSync(join(out, `${prefix}-log.json`), "utf8"))
      expect(log).toHaveProperty("argv", expect.arrayContaining(["2026-10-20 02:00:00+0000"]))
      expect(log).toHaveProperty("stdout.text", "[]")
      if (editor && !missingLaunch) {
        expect(summary).toHaveProperty("editorLaunch", editorLaunch)
        // 34597: the log window is the owner's birth through its observation, never the whole collect step.
        expect(summary).toHaveProperty("intervalSource", "editor-owner-birth-through-observation")
        expect(log).toHaveProperty(
          "argv",
          expect.arrayContaining(["2026-10-20 02:00:00+0000", "2026-10-20 02:00:13+0000"]),
        )
      }
      if (editor && missingLaunch) {
        expect(summary).toHaveProperty("intervalSource", "collect-step-start-through-failure-evidence")
      }
      if (appId === "cmux") expect(summary).toHaveProperty("receiptRunId", "b".repeat(32))
      if (terminal) {
        // Existing artifact transport retains ancestry and collector status; narrowing diagnostics
        // must neither duplicate its parser nor turn missing context into a failed collection.
        expect(readFileSync(join(out, "collector.log"), "utf8")).toBe(collectorAncestry + "\n")
        expect(readFileSync(join(out, "collector-exit"), "utf8")).toBe("0\n")
        expect(summary).toHaveProperty("intervalSource", "collect-step-start-through-failure-evidence")
        expect(log).toHaveProperty(
          "argv",
          expect.arrayContaining([expect.stringContaining('process == "WindowServer"')]),
        )
        if (!missingLaunch) {
          expect(summary).toHaveProperty("receiptRunId", "b".repeat(32))
          expect(summary).toHaveProperty(
            "appLaunch.executablePath",
            "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal",
          )
        }
      }
      if (missingLaunch) {
        expect(summary).toHaveProperty("failures", [expect.objectContaining({ label: "launch-record" })])
        expect(result.stderr).toContain("launch identity unmeasured")
      } else if (appId === "iterm2") {
        // This fixture deliberately has no collector ancestry; keep older diagnostics despite it.
        expect(summary).toHaveProperty("failures", [expect.objectContaining({ label: "native-state" })])
      } else expect(summary).toHaveProperty("failures", [])
      // Editors and cmux retain hand-read evidence on both outcomes, before owned cleanup.
      // Evaluate the workflow's existing boolean expression with a successful collect step;
      // executing the body alone would miss a GitHub condition that skips all this evidence.
      expect(
        runInNewContext(step.if, {
          always: () => true,
          failure: () => false,
          matrix: { id: appId },
          steps: { collect: { outputs: { iterm_failure: "" } } },
        }),
      ).toBe(terminal || editor || appId === "cmux")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

// 34687: run 44178738960's cmux job measured all 273 rows, then went red because this always-run evidence step's
// log show spanned the whole 44-minute collect step and was killed at its 20 s wall. The window now ends at the
// measured receipt, and a capture killed at its wall after a successful collection is named, not fatal.
test.each([
  {
    collectOutcome: "success",
    screenFails: false,
    censusHangs: false,
    expectedExit: 0,
    verdict: "non-fatal: the collection succeeded",
  },
  { collectOutcome: "failure", screenFails: false, censusHangs: false, expectedExit: 1, verdict: "fails this step" },
  { collectOutcome: "success", screenFails: true, censusHangs: false, expectedExit: 1, verdict: "fails this step" },
  // The window census is the owned-window evidence: its wall kill stays fatal even after a good collection.
  { collectOutcome: "success", screenFails: false, censusHangs: true, expectedExit: 1, verdict: "fails this step" },
])(
  "cmux evidence bounds its log to the receipt and names a wall-killed capture (collect: $collectOutcome, screen fails: $screenFails, census hangs: $censusHangs)",
  ({ collectOutcome, screenFails, censusHangs, expectedExit, verdict }) => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
    const step = workflow.jobs["measure-macos"].steps.find(
      (row: { name?: string }) => row.name === "Preserve terminal launch failure evidence",
    )
    const source = (step.run as string).match(/^bun --eval '([\s\S]*)'\s*$/)?.[1]
    expect(source).toBeDefined()
    const directory = mkdtempSync(join(tmpdir(), "hosted-evidence-timeout-"))
    const out = join(directory, "measurement-artifacts")
    mkdirSync(out)
    const summaryFile = join(directory, "step-summary.md")
    writeFileSync(
      join(out, "host-measured.json"),
      JSON.stringify({
        runId: "b".repeat(32),
        collectedAt: "2026-11-17T21:53:07.735Z",
        appLaunch: {
          bundlePath: "/Applications/cmux.app",
          executablePath: "/Applications/cmux.app/Contents/MacOS/cmux",
        },
      }),
    )
    const windows = [{ id: 37, ownerPid: 4242, layer: 0, bounds: { x: 0, y: 0, width: 460, height: 639 } }]
    // The log command outlives its wall; the 10 s and 20 s walls are shortened so a kill happens inside the test.
    const prelude = `const originalSpawn = Bun.spawn, originalTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) => originalTimeout(fn, ms >= 10000 ? 200 : ms, ...rest);
    Bun.spawn = (argv, options) => {
      const command = argv[0];
      if (command.endsWith("log")) return originalSpawn(["/bin/sleep", "30"], options);
      if (command.endsWith("osascript") && ${censusHangs}) return originalSpawn(["/bin/sleep", "30"], options);
      if (command.endsWith("screencapture")) {
        if (${screenFails}) return originalSpawn(["/bin/bash", "-c", "exit 1"], options);
        require("node:fs").writeFileSync(argv.at(-1), "fixture image bytes");
      }
      const output = command.endsWith("osascript") ? ${JSON.stringify(JSON.stringify(windows))}
        : command.endsWith("ps") ? "PID PPID PGID TTY COMM\\n4242 1 4242 ?? cmux\\n" : "";
      return originalSpawn(["/bin/bash", "-c", "printf '%s' \\\"$1\\\"", "fixture", output], options);
    };\n`
    try {
      const result = spawnSync(BUN, ["--eval", prelude + source], {
        encoding: "utf8",
        env: {
          ...process.env,
          APP_ID: "cmux",
          COLLECT_OUTCOME: collectOutcome,
          RUNNER_TEMP: directory,
          GITHUB_WORKSPACE: root,
          GITHUB_STEP_SUMMARY: summaryFile,
          COLLECT_STARTED_AT: "2026-11-17T21:52:58Z",
          ITERM_LAUNCH_START: "",
          ITERM_LAUNCH_END: "",
        },
      })
      expect(result.status, result.stderr).toBe(expectedExit)
      const log = JSON.parse(readFileSync(join(out, "cmux-log.json"), "utf8")) as { argv: string[] }
      // Collect start through the measured receipt (whole final second included), not through this step.
      expect(log.argv).toEqual(expect.arrayContaining(["2026-11-17 21:52:58+0000", "2026-11-17 21:53:08+0000"]))
      expect(log).toHaveProperty("outerTimedOut", true)
      const evidence = JSON.parse(readFileSync(join(out, "cmux-failure-evidence.json"), "utf8")) as {
        failures: unknown[]
      }
      expect(evidence).toHaveProperty("intervalSource", "collect-step-start-through-measured-receipt")
      expect(evidence.failures).toContainEqual({
        label: "log",
        error: "Error: log capture failed (killed at its 20000 ms wall)",
        timedOut: true,
      })
      if (screenFails) expect(evidence.failures).toContainEqual(expect.objectContaining({ label: "screen" }))
      if (censusHangs) {
        expect(evidence.failures).toContainEqual(expect.objectContaining({ label: "windows", timedOut: true }))
      }
      const summary = readFileSync(summaryFile, "utf8")
      expect(summary).toContain(`cmux launch evidence incomplete (${verdict})`)
      expect(summary).toContain("log: Error: log capture failed (killed at its 20000 ms wall)")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

// 30729: Terminal must be launched and closed through the owned-window helpers, not `open -a`, and the
// close has to survive collection failure so a hosted job never leaves a Terminal window behind.
test("hosted Terminal launch owns its window and closes only it before upload", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as Array<{
    name?: string
    if?: string
    run?: string
    uses?: string
  }>
  const collect = steps.find((step) => step.name === "Launch, emit the receipt, and collect as the last mutating step")
  expect(collect, "the existing launch step owns the terminal arm").toBeDefined()
  expect(collect?.run).toContain("launchTerminalWindow")
  expect(collect?.run).toContain("terminal-launch.json")
  expect(collect?.run).not.toContain('open -a "$APP_BUNDLE"')
  const close = steps.find((step) => step.name === "Close the owned Terminal window before upload")
  expect(close, "terminal-app has a sibling owned close").toBeDefined()
  expect(close?.if).toContain("always()")
  expect(close?.if).toContain("matrix.id == 'terminal-app'")
  expect(close?.run).toContain("closeOwnedTerminalWindow")
  expect(close?.run).toContain("terminal-window-disposal.json")
  // #33152 (@cto 088a3204): the close's own returned proof is kept, and a failed close leaves its reason by name.
  expect(close?.run).toContain("const closeProof = JSON.parse(closeOwnedTerminalWindow(terminalWindow))")
  expect(close?.run).toContain("remaining, closeProof")
  expect(close?.run).toContain("terminal-window-close-failure.json")
  // A launch that ran and recorded nothing must fail loudly, never read as "no launch happened".
  expect(close?.run).toContain("launcher.log")
  expect(close?.run).toContain("recorded no owned window")
  const upload = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"))
  expect(upload).toBeDefined()
  expect(steps.indexOf(close!)).toBeLessThan(steps.indexOf(upload!))
})

// #33152: the close step's side files never reached run.json, so a placed Terminal.app record could
// not show its owned window was opened by this run and is gone. Run the finalise step the way the
// runner does: it must refuse by name with ::error:: and exit 1, or carry both entries into run.json.
test("hosted Terminal finalise step carries launch and disposal into run.json or fails the job by name", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as Array<{
    name?: string
    if?: string
    run?: string
    uses?: string
  }>
  const collect = steps.find((step) => step.name === "Launch, emit the receipt, and collect as the last mutating step")
  expect(collect?.run).toContain("launchTerminalWindowCensus")
  const close = steps.find((step) => step.name === "Close the owned Terminal window before upload")
  const finalise = steps.find((step) => step.name === "Finalise the run record with the owned Terminal window")
  const upload = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"))
  expect(finalise?.if).toBe("always() && matrix.id == 'terminal-app'")
  expect(steps.indexOf(close!)).toBe(steps.indexOf(finalise!) - 1)
  expect(steps.indexOf(finalise!)).toBeLessThan(steps.indexOf(upload!))

  const temp = mkdtempSync(join(tmpdir(), "terminal-finalise-"))
  try {
    const out = join(temp, "measurement-artifacts")
    mkdirSync(out)
    writeFileSync(join(out, "run.json"), JSON.stringify({ runId: "hosted-1", rawReplies: {} }))
    const step = () =>
      spawnSync("bash", ["-e", "-c", finalise!.run!], {
        cwd: root,
        env: { ...process.env, RUNNER_TEMP: temp },
        encoding: "utf8",
      })
    const refused = step()
    expect(refused.status).toBe(1)
    expect(refused.stdout).toContain(
      "::error::owned Terminal window: terminal-launch.json is absent, so this run opened no window it can name",
    )
    const tty = "/dev/ttys003"
    writeFileSync(
      join(out, "terminal-launch.json"),
      JSON.stringify({
        appId: "terminal-app",
        terminalWindow: { provider: "terminal-app", windowId: 14, tty },
        beforeIds: [],
        afterIds: [14],
        newIds: [{ windowId: 14, tabCount: 1, tty }],
      }),
    )
    writeFileSync(
      join(out, "terminal-window-disposal.json"),
      JSON.stringify({ appId: "terminal-app", windowId: 14, tty, remaining: 0 }),
    )
    const carried = step()
    expect(carried.stderr).toBe("")
    expect(carried.status).toBe(0)
    const run = JSON.parse(readFileSync(join(out, "run.json"), "utf8")) as {
      runId: string
      rawReplies: Record<string, string>
    }
    expect(run.runId).toBe("hosted-1")
    expect(Object.keys(run.rawReplies).sort()).toEqual(["collector.windowDisposal", "collector.windowLaunchProof"])
  } finally {
    // raw-delete-allow: temp is this test's own mkdtemp scratch root
    rmSync(temp, { recursive: true, force: true })
  }
})

// 30729 P0: the terminal-app arm read COMMAND_PATH from a bun --eval child while the shell never
// exported it, so the child got undefined and AppleScript ran `do script undefined`. Run the arm the
// way bash does and hand it a bun stand-in that records what the child really receives.
test("the hosted terminal-app arm hands the collector command path to its child", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as Array<{ name?: string; run?: string }>
  const collect = steps.find((step) => step.name === "Launch, emit the receipt, and collect as the last mutating step")
  expect(collect?.run, "the launch step exists").toBeTypeOf("string")
  const arm = /^[ ]*terminal-app\)\n([\s\S]*?)^[ ]*;;$/mu.exec(collect!.run!)?.[0]
  expect(arm, "the terminal-app case arm exists").toBeTypeOf("string")
  const directory = mkdtempSync(join(tmpdir(), "hosted-terminal-arm-"))
  try {
    const bin = join(directory, "bin")
    mkdirSync(bin)
    mkdirSync(join(directory, "out"))
    // The stand-in is the child `bun --eval`: it records the environment and body it was given.
    writeFileSync(
      join(bin, "bun"),
      `#!/bin/bash\nenv > "${directory}/child-env"\nprintf '%s' "$2" > "${directory}/child-body"\n`,
      { mode: 0o755 },
    )
    // The arm sees only the step env and whatever the run script exports or passes inline.
    const result = spawnSync(
      "bash",
      [
        "-c",
        `set -euo pipefail\nOUT="${directory}/out"\nCOMMAND_PATH="$RUNNER_TEMP/collect.command"\ncase "terminal-app" in\n${arm}\nesac`,
      ],
      { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, RUNNER_TEMP: directory, APP_ID: "terminal-app" } },
    )
    expect(result.status, result.stderr).toBe(0)
    const commandPath = join(directory, "collect.command")
    // Red on 6c6def1e2: the child inherited no COMMAND_PATH at all.
    expect(readFileSync(join(directory, "child-env"), "utf8")).toContain(`COMMAND_PATH=${commandPath}\n`)
    expect(readFileSync(join(directory, "child-body"), "utf8")).toContain(
      "launchTerminalWindowCensus(process.env.COMMAND_PATH)",
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// #34529 piece 31b: Hack v3.003 zip + TTF live under $RUNNER_TEMP outside $OUT (never uploaded by always() and
// never installed into ~/Library/Fonts), including when the second SHA-256 check fails; ligature-font.json keeps
// both sums and the address, and hack-font-unzip.log holds only names.
test("hosted Mac ligature setup keeps Hack zip and TTF outside $OUT (including on second-sum mismatch) and records sums+address", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as { name?: string; run?: string }[]
  const collect = steps.find((step) => step.name === "Launch, emit the receipt, and collect as the last mutating step")
  const runScript = collect?.run ?? ""
  const startMarker = 'TERMINFO_LIGATURE_FONT_FAMILY=""'
  const endMarker = "# #34529: the run records the setting"
  const startIdx = runScript.indexOf(startMarker)
  const endIdx = runScript.indexOf(endMarker, startIdx)
  expect(startIdx, "ligature setup block start exists").toBeGreaterThan(-1)
  expect(endIdx, "ligature setup block end exists").toBeGreaterThan(startIdx)
  const fontBlock = runScript.slice(startIdx, endIdx)

  // Static guards: neither Hack zip nor Hack TTF may ever be placed under $OUT or ~/Library/Fonts.
  expect(fontBlock).not.toMatch(/HACK_ZIP="\$OUT\//u)
  expect(fontBlock).not.toContain("$OUT/reference-fonts")
  expect(fontBlock).not.toMatch(/HACK_ZIP.*Library\/Fonts/u)
  expect(runScript).toContain('export TERMINFO_HACK_FONT_TTF="${TERMINFO_HACK_FONT_TTF:-}"')

  // Execute the real extracted workflow block once with matching sums and once with a bad Hack TTF sum.
  for (const mode of ["ok", "bad-ttf-sum"] as const) {
    const dir = mkdtempSync(join(tmpdir(), `piece31b-hack-${mode}-`))
    try {
      const bin = join(dir, "bin")
      const home = join(dir, "home")
      const runnerTemp = join(dir, "runner-temp")
      const outDir = join(runnerTemp, "measurement-artifacts")
      mkdirSync(bin, { recursive: true })
      mkdirSync(home, { recursive: true })
      mkdirSync(outDir, { recursive: true })

      const writeStub = (name: string, body: string) => {
        const path = join(bin, name)
        writeFileSync(path, `#!/bin/bash\nset -euo pipefail\n${body}\n`, "utf8")
        chmodSync(path, 0o755)
      }
      writeStub(
        "curl",
        `out=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi
done
printf 'stub-zip-bytes' > "$out"`,
      )
      writeStub(
        "unzip",
        `zip="$2"; pattern="$3"; dest="$5"
mkdir -p "$dest"
if [ "$pattern" = "ttf/Hack-Regular.ttf" ]; then
  printf 'HACK-TTF-BYTES-SENTINEL' > "$dest/Hack-Regular.ttf"
  printf 'Archive:  %s\\n  inflating: %s/Hack-Regular.ttf\\n' "$zip" "$dest"
else
  printf 'JB-TTF-BYTES-SENTINEL' > "$dest/JetBrainsMono-Regular.ttf"
  printf 'Archive:  %s\\n  inflating: %s/JetBrainsMono-Regular.ttf\\n' "$zip" "$dest"
fi`,
      )
      const hackTtfSha =
        mode === "ok"
          ? "15f55cc0c85a2988d2b4b3a8cdb5d77fdfbaf319e1bb5309d725db9818fb7125"
          : "0000000000000000000000000000000000000000000000000000000000000000"
      writeStub(
        "shasum",
        `file="$3"
case "$file" in
  *JetBrainsMono-2.304.zip) printf '6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf  %s\\n' "$file" ;;
  *JetBrainsMono-Regular.ttf) printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  %s\\n' "$file" ;;
  *Hack-v3.003-ttf.zip) printf '0c2604631b1f055041c68a0e09ae4801acab6c5072ba2db6a822f53c3f8290ac  %s\\n' "$file" ;;
  *Hack-Regular.ttf) printf '${hackTtfSha}  %s\\n' "$file" ;;
  *) echo "unexpected shasum target: $file" >&2; exit 2 ;;
esac`,
      )

      const ran = spawnSync(
        "bash",
        ["-c", `set -euo pipefail\nOUT="$RUNNER_TEMP/measurement-artifacts"\n${fontBlock}\n`],
        {
          encoding: "utf8",
          env: {
            PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
            HOME: home,
            RUNNER_TEMP: runnerTemp,
            GITHUB_ACTIONS: "true",
            RUNNER_ENVIRONMENT: "github-hosted",
            APP_ID: "warp",
            PROBE_IDS: '["extensions.font-ligatures"]',
          },
        },
      )

      // Walk $OUT recursively: zero .ttf and zero .zip files may exist inside $OUT in EITHER mode.
      const outFiles = readdirSync(outDir, { recursive: true }).map((entry) => String(entry))
      expect(
        outFiles.filter((f) => f.endsWith(".ttf") || f.endsWith(".zip")),
        `mode=${mode}: no font or archive may live inside $OUT (measurement-artifacts)`,
      ).toEqual([])
      expect(readdirSync(join(home, "Library/Fonts"))).not.toContain("Hack-Regular.ttf")

      if (mode === "ok") {
        expect(ran.status, ran.stderr).toBe(0)
        const record = JSON.parse(readFileSync(join(outDir, "ligature-font.json"), "utf8"))
        expect(record.hackReferenceFont).toEqual({
          family: "Hack",
          version: "3.003",
          zipUrl: "https://github.com/source-foundry/Hack/releases/download/v3.003/Hack-v3.003-ttf.zip",
          zipSha256: "0c2604631b1f055041c68a0e09ae4801acab6c5072ba2db6a822f53c3f8290ac",
          ttfPath: join(runnerTemp, "hack-reference-font", "Hack-Regular.ttf"),
          ttfSha256: "15f55cc0c85a2988d2b4b3a8cdb5d77fdfbaf319e1bb5309d725db9818fb7125",
        })
        // Fails immediately if the folder is ever moved back inside $OUT.
        expect(relative(outDir, record.hackReferenceFont.ttfPath).startsWith("..")).toBe(true)
        const unzipLog = readFileSync(join(outDir, "hack-font-unzip.log"), "utf8")
        expect(unzipLog).toContain("Hack-Regular.ttf")
        expect(unzipLog).not.toContain("HACK-TTF-BYTES-SENTINEL")
      } else {
        expect(ran.status).not.toBe(0)
        expect(ran.stderr).toContain("Hack-Regular.ttf SHA-256 mismatch")
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

// The shared DMG caller verifies pinned archives before mounting them and preserves the Alacritty launch.
test("shared hosted DMG caller rejects altered pinned bytes before install and preserves Alacritty arguments", async () => {
  const workflow = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const source = workflow.split("<<'HOSTED_DMG_INSTALL'\n")[1]?.split("\n          HOSTED_DMG_INSTALL")[0]
  expect(source, "the production shared DMG caller exists").toBeDefined()
  const warpVersion = "v0.2026.12.09.08.19.stable_01"
  const bytes = new TextEncoder().encode("altered DMG")
  const actual = createHash("sha256").update(bytes).digest("hex")
  const launched: string[][] = []
  const retained = new Map<string, string>()
  const run = (app: string) =>
    runInNewContext(`(async () => {${source}\n})()`, {
      process: { env: { APP_ID: app, RUNNER_TEMP: "/runner", WARP_STABLE_VERSION: warpVersion } },
      Bun: {
        spawn: (argv: string[]) => {
          launched.push(argv)
          return { exited: Promise.resolve(0) }
        },
        file: () => ({ arrayBuffer: async () => bytes.buffer }),
      },
      Uint8Array,
      require: (id: string) => {
        if (id === "node:crypto") return { createHash }
        if (id === "node:fs") {
          return {
            writeFileSync: (path: string, value: string) => retained.set(path, value),
            copyFileSync: () => {
              throw new Error("altered bytes reached artifact copying")
            },
          }
        }
        throw new Error(`Unexpected DMG dependency: ${id}`)
      },
    })
  for (const [app, expectedSha256] of [
    ["warp", "727a732973121f3d23c1c766b73418e5290ac00672eb95201cfbf087799d0c94"],
    ["ghostty", "3a02075dbd24318d778426af41dee5507d53ecc4578ede96912ec9ce6d18d3e8"],
    ["cmux", "18e8848e19d4e08ff0aefb30f180fdb3eafb3f32f0b361394351a58e505d397f"],
  ]) {
    await expect(run(app!)).rejects.toThrow(`expected ${expectedSha256}, actual ${actual}`)
    expect(launched.map((argv) => argv[0])).toEqual(["curl"])
    // The pinned Warp bytes must use the verified static release locator; the old redirect returned 404.
    if (app === "warp") {
      expect(launched[0]).toEqual([
        "curl",
        "--location",
        "--fail",
        "--silent",
        "--show-error",
        "--retry",
        "2",
        "--retry-all-errors",
        `https://releases.warp.dev/stable/${warpVersion}/Warp.dmg`,
        "--output",
        "/runner/Warp.dmg",
      ])
    }
    expect(JSON.parse(retained.get(`/runner/measurement-artifacts/${app}-installer.json`)!)).toMatchObject({
      expectedSha256,
      actualSha256: actual,
    })
    launched.length = 0
  }
  await run("alacritty")
  expect(launched).toEqual([
    [
      "curl",
      "--location",
      "--fail",
      "--silent",
      "--show-error",
      "--retry",
      "2",
      "--retry-all-errors",
      "https://github.com/alacritty/alacritty/releases/download/v0.17.0/Alacritty-v0.17.0.dmg",
      "--output",
      "/runner/Alacritty.dmg",
    ],
    ["hdiutil", "attach", "/runner/Alacritty.dmg", "-mountpoint", "/Volumes/Alacritty"],
    ["cp", "-R", "/Volumes/Alacritty/Alacritty.app", "/Applications/"],
    ["hdiutil", "detach", "/Volumes/Alacritty"],
  ])
})

test("cmux hosted caller hands the payload and receipt id to the shared launcher", async () => {
  const workflow = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const source = workflow.split("<<'HOSTED_CMUX_START'\n")[1]?.split("\n          HOSTED_CMUX_START")[0]
  expect(source, "the production cmux launch caller exists").toBeDefined()
  expect(source).toContain("launchCmuxInitialCommand")
  expect(source).not.toMatch(/pgrep|TERMINFO_TERM_FEATURES_LAUNCH=/)
  const command = "/runner/Alice's files/collect.command"
  const writes = new Map<string, string>()
  const events: string[] = []
  const launches: Array<Record<string, string>> = []
  const native: string[][] = []
  let setupFailure = ""
  const runId = "0123456789abcdef0123456789abcdef"
  const run = (launchFailure?: Error) =>
    runInNewContext(`(async () => {${source}\n})()`, {
      process: {
        cwd: () => root,
        env: {
          COMMAND_PATH: command,
          APP_BUNDLE: "/Applications/cmux.app",
          RUNNER_TEMP: "/runner",
          TERMINFO_LAUNCH_RUN_ID: runId,
        },
      },
      require: (id: string) => {
        if (id === "node:fs") {
          return {
            writeFileSync: (path: string, value: string) => {
              events.push("evidence")
              writes.set(path, value)
            },
          }
        }
        if (id === "node:path") return { join }
        if (id === "node:os") return { homedir: () => "/Users/runner" }
        if (id === "node:child_process") {
          return {
            spawnSync: (file: string, args: string[]) => {
              native.push([file, ...args])
              events.push(`native:${args[0]}`)
              if (setupFailure === "write" && args[0] === "write") {
                return { status: 9, stdout: "", stderr: "fixture preference write denied" }
              }
              const stdout = file.endsWith("PlistBuddy")
                ? args[1] === "Print :CFBundleIdentifier"
                  ? "fixture.installed.cmux"
                  : "0.65.2"
                : args[0] === "read-type"
                  ? setupFailure === "type"
                    ? "Type is boolean"
                    : "Type is string"
                  : args[0] === "read"
                    ? setupFailure === "value"
                      ? "false"
                      : "0.65.1"
                    : ""
              return { status: 0, stdout, stderr: "" }
            },
          }
        }
        if (id === join(root, "packages/terminfo.dev/src/cmux-initial-command-launch.ts")) {
          return {
            launchCmuxInitialCommand: async (options: Record<string, string>) => {
              events.push("launch")
              launches.push(options)
              if (launchFailure) throw launchFailure
              return {
                restore: () => {
                  events.push("restore")
                  return "exact"
                },
              }
            },
          }
        }
        throw new Error(`Unexpected cmux launch dependency: ${id}`)
      },
    })
  await run()
  expect(native).toEqual([
    ["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleIdentifier", "/Applications/cmux.app/Contents/Info.plist"],
    [
      "/usr/libexec/PlistBuddy",
      "-c",
      "Print :CFBundleShortVersionString",
      "/Applications/cmux.app/Contents/Info.plist",
    ],
    ["/usr/bin/defaults", "write", "fixture.installed.cmux", "cmux.cloud.welcome.seenVersion", "-string", "0.65.1"],
    ["/usr/bin/defaults", "read", "fixture.installed.cmux", "cmux.cloud.welcome.seenVersion"],
    ["/usr/bin/defaults", "read-type", "fixture.installed.cmux", "cmux.cloud.welcome.seenVersion"],
  ])
  expect(events.slice(-2)).toEqual(["launch", "restore"])
  expect(events.indexOf("native:write")).toBeLessThan(events.indexOf("launch"))
  expect(events.indexOf("native:read-type")).toBeLessThan(events.indexOf("launch"))
  expect(events.indexOf("evidence")).toBeLessThan(events.indexOf("launch"))
  expect(launches).toEqual([
    {
      configPath: "/Users/runner/.config/ghostty/config",
      appBundle: "/Applications/cmux.app",
      cmuxExecutable: "/Applications/cmux.app/Contents/MacOS/cmux",
      cmuxConfigDir: "/runner/measurement-artifacts",
      commandPath: "/runner/measurement-artifacts/cmux-command.sh",
      startedMarkerPath: "/runner/measurement-artifacts/cmux-started.txt",
      payloadPath: command,
      runId,
    },
  ])
  expect(JSON.parse(writes.get("/runner/measurement-artifacts/cmux-launch-setup.json")!)).toMatchObject({
    domain: "fixture.installed.cmux",
    version: "0.65.2",
    prepared: true,
  })
  const refused = new Error("fixture shared launcher refused to open cmux")
  await expect(run(refused)).rejects.toBe(refused)
  expect(events.at(-1)).toBe("launch")
  for (setupFailure of ["write", "type", "value"]) {
    launches.length = 0
    await expect(run()).rejects.toThrow(/cmux.*setup failed/)
    expect(launches).toHaveLength(0)
    expect(JSON.parse(writes.get("/runner/measurement-artifacts/cmux-launch-setup.json")!)).toHaveProperty(
      "prepared",
      false,
    )
  }
})

// Setup must finish before the cold GUI launch. The old VM-only YAML test could not
// detect a failed/mistyped preference write or an already-used host. Keep its real
// YAML/quoting assertions in this caller test; no production injection seam is added.
test.each([
  "success",
  "wrong-domain",
  "running",
  "present",
  "before-error",
  "write-error",
  "wrong-value",
  "wrong-type",
  "restore-write-error",
  "restore-wrong-value",
  "restore-wrong-type",
  // 33000: SnackbarEnabled=false (the sticky command header off) must be written and read back as the string false.
  "snackbar-write-error",
  "snackbar-wrong-value",
  "snackbar-wrong-type",
  // #34899: the block-chrome criterion run leaves SnackbarEnabled at stock and writes nothing.
  "stock-chrome",
  // #34899 setup refusal: a fresh runner has never run Warp, so SnackbarEnabled is absent and `read-type` exits 1.
  "snackbar-absent",
  "existing-settings",
  // #34529 piece 16 & 25: Warp ligatures font-only, switch-on, stock-chrome, and refusing to overwrite an existing settings.toml.
  "ligature-font-only",
  "ligature-switch-on",
  "ligature-stock-chrome",
  "ligature-existing-settings-refused",
  // #34529 piece 29: Warp follow-system writes [general] + [appearance.themes] system_theme = true and refuses existing settings.toml.
  "follow-system",
  "follow-system-stock-chrome",
  "follow-system-existing-settings-refused",
] as const)("Warp hosted caller prepares only the fresh Stable domain: %s", (scenario) => {
  const workflow = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const source = workflow.split("<<'HOSTED_WARP_START'\n")[1]?.split("\n          HOSTED_WARP_START")[0]
  expect(source, "the production Warp launch caller exists").toBeDefined()
  const directory = mkdtempSync(join(tmpdir(), "warp-setup-"))
  const out = join(directory, "measurement-artifacts")
  const home = join(directory, "home")
  const bin = join(directory, "bin")
  const journal = join(directory, "events.jsonl")
  const command = join(directory, "Alice's files", "collect.command")
  for (const path of [out, home, bin, dirname(command)]) mkdirSync(path, { recursive: true })
  writeFileSync(command, "the actual generated command bytes")
  const settingsPath = join(home, ".warp", "settings.toml")
  if (
    scenario === "existing-settings" ||
    scenario === "ligature-existing-settings-refused" ||
    scenario === "follow-system-existing-settings-refused"
  ) {
    mkdirSync(dirname(settingsPath), { recursive: true })
    writeFileSync(settingsPath, "retained existing settings")
  }
  if (scenario === "ligature-switch-on" || scenario === "follow-system" || scenario === "follow-system-stock-chrome") {
    const declared = JSON.parse(readFileSync(join(root, "packages/admin/src/non-default-settings.json"), "utf8"))
    const key = scenario === "ligature-switch-on" ? "warp-font-ligatures" : "warp-follow-system"
    writeFileSync(join(out, "setting.json"), JSON.stringify(declared[key]))
  }
  // Fixed absolute production commands are redirected to PATH shims only in this
  // subprocess's platform boundary. The journal retains the original absolute argv.
  const shim = `#!${BUN}
const fs = require("node:fs");
const name = require("node:path").basename(process.argv[1]);
const args = process.argv.slice(2);
const scenario = process.env.WARP_SETUP_SCENARIO;
const key = args[2];
const marker = process.env.RUNNER_TEMP + "/written-" + key;
if (name === "PlistBuddy") console.log(scenario === "wrong-domain" ? "dev.warp.Warp-Preview" : "dev.warp.Warp-Stable");
else if (name === "ps") console.log("PID COMM\\n" + (scenario === "running" ? "4242 /Applications/Warp.app/Contents/MacOS/stable" : scenario === "success" ? "1 /usr/libexec/fixture-process\\n".repeat(3000) + "9999 /fixture/census-end" : "1 /sbin/launchd"));
else if (name === "defaults") {
  if (args[0] === "write") {
    if (scenario === "write-error" || (scenario === "restore-write-error" && key === "RestoreSession") || (scenario === "snackbar-write-error" && key === "SnackbarEnabled")) { console.error("fixture write denied"); process.exit(9); }
    fs.writeFileSync(marker, args[4]);
  } else if (args[0] === "read-type" && scenario === "snackbar-absent" && key === "SnackbarEnabled") { console.error("The domain/default pair of (dev.warp.Warp-Stable, " + key + ") does not exist"); process.exit(1); }
  else if (args[0] === "read-type") console.log(scenario === "wrong-type" || (scenario === "restore-wrong-type" && key === "RestoreSession") || (scenario === "snackbar-wrong-type" && key === "SnackbarEnabled") ? "Type is boolean" : "Type is string");
  else if (fs.existsSync(marker)) console.log(scenario === "wrong-value" ? "false" : (scenario === "restore-wrong-value" && key === "RestoreSession") || (scenario === "snackbar-wrong-value" && key === "SnackbarEnabled") ? "true" : fs.readFileSync(marker, "utf8"));
  else if (scenario === "existing-settings" && key === "SettingsFileMigrationComplete") console.log("true");
  else if (scenario === "present" || (scenario === "snackbar-wrong-type" && key === "SnackbarEnabled")) console.log("true");
  else { console.error(scenario === "before-error" ? "fixture permission denied" : "The domain/default pair of (dev.warp.Warp-Stable, " + key + ") does not exist"); process.exit(1); }
} else throw new Error("Unexpected platform shim " + name);
`
  for (const name of ["defaults", "PlistBuddy", "ps"]) writeFileSync(join(bin, name), shim, { mode: 0o700 })
  const prelude = `
const fsBoundary = require("node:fs");
const childBoundary = require("node:child_process");
const nativeSpawnSync = childBoundary.spawnSync;
require("node:os").homedir = () => process.env.WARP_SETUP_HOME;
childBoundary.spawnSync = (file, args, options) => {
  fsBoundary.appendFileSync(process.env.WARP_SETUP_JOURNAL, JSON.stringify({event:"command", file, args}) + "\\n");
  if (!["/usr/bin/defaults", "/usr/libexec/PlistBuddy", "/bin/ps"].includes(file)) throw new Error("Unexpected setup executable " + file);
  return nativeSpawnSync(require("node:path").basename(file), args, options);
};
childBoundary.spawn = (file, args, options) => {
  const setupPath = process.env.RUNNER_TEMP + "/measurement-artifacts/warp-onboarding-setup.json";
  fsBoundary.appendFileSync(process.env.WARP_SETUP_JOURNAL, JSON.stringify({event:"launch", file, args, options, setupExists:fsBoundary.existsSync(setupPath), commandExists:fsBoundary.existsSync(process.env.RUNNER_TEMP + "/measurement-artifacts/collect.command")}) + "\\n");
  return {pid:4242, unref() {}};
};
`
  try {
    const result = spawnSync("/bin/bash", ["-c", 'exec "$WARP_SETUP_BUN" --eval "$WARP_SETUP_SOURCE"'], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        COMMAND_PATH: command,
        APP_BUNDLE: "/Applications/Warp.app",
        RUNNER_TEMP: directory,
        WARP_SETUP_SCENARIO: scenario,
        WARP_BLOCK_CHROME:
          scenario === "stock-chrome" ||
          scenario === "ligature-stock-chrome" ||
          scenario === "follow-system-stock-chrome"
            ? "true"
            : "",
        TERMINFO_LIGATURE_FONT_FAMILY: scenario.startsWith("ligature-") ? "JetBrains Mono" : "",
        RUN_SETTING:
          scenario === "ligature-switch-on"
            ? "warp-font-ligatures"
            : scenario.startsWith("follow-system")
              ? "warp-follow-system"
              : "",
        WARP_SETUP_HOME: home,
        WARP_SETUP_JOURNAL: journal,
        WARP_SETUP_BUN: BUN,
        WARP_SETUP_SOURCE: prelude + source,
      },
    })
    type CallerEvent = { event: string; file: string; args: string[]; options?: unknown; setupExists?: boolean }
    const events = readFileSync(journal, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as CallerEvent)
    const launches = events.filter((row) => row.event === "launch")
    const setup = JSON.parse(readFileSync(join(out, "warp-onboarding-setup.json"), "utf8")) as {
      prepared: boolean
      commands: Array<{ label: string; stdout: string }>
      settingsFile: { path: string; exists: boolean }
      snackbar?: {
        mode: string
        written: boolean
        absent: boolean | null
        before: string | null
        type: string | null
        restore: { performed: boolean; action: string | null; reason: string | null }
      }
    }
    const preferenceCalls = events.filter((row) => row.file === "/usr/bin/defaults")
    expect(
      preferenceCalls.every(
        (row) =>
          row.args[1] === "dev.warp.Warp-Stable" &&
          ["HasCompletedOnboarding", "RestoreSession", "SettingsFileMigrationComplete", "SnackbarEnabled"].includes(
            row.args[2]!,
          ),
      ),
    ).toBe(true)
    if (scenario === "ligature-existing-settings-refused" || scenario === "follow-system-existing-settings-refused") {
      expect(result.status, result.stderr).not.toBe(0)
      expect(result.stderr).toContain(
        scenario === "follow-system-existing-settings-refused"
          ? "Warp follow-system setup refuses to overwrite existing"
          : "Warp ligature font setup refuses to overwrite existing",
      )
      expect(readFileSync(settingsPath, "utf8")).toBe("retained existing settings")
      expect(launches).toHaveLength(0)
      return
    }
    if (
      scenario !== "success" &&
      scenario !== "existing-settings" &&
      scenario !== "stock-chrome" &&
      scenario !== "snackbar-absent" &&
      scenario !== "ligature-font-only" &&
      scenario !== "ligature-switch-on" &&
      scenario !== "ligature-stock-chrome" &&
      scenario !== "follow-system" &&
      scenario !== "follow-system-stock-chrome"
    ) {
      expect(result.status, result.stderr).not.toBe(0)
      expect(result.stderr).toContain("Warp unattended setup failed")
      expect(launches).toHaveLength(0)
      expect(setup.prepared).toBe(false)
      if (["wrong-domain", "running", "present", "before-error"].includes(scenario)) {
        expect(preferenceCalls.filter((row) => row.args[0] === "write")).toHaveLength(0)
      }
      if (scenario === "write-error" || scenario === "snackbar-write-error") {
        expect(JSON.stringify(setup)).toContain("fixture write denied")
      }
      if (scenario === "snackbar-wrong-value") {
        expect(JSON.stringify(setup)).toContain("snackbar-readback: expected exact string false")
      }
      if (scenario === "snackbar-wrong-type") {
        expect(JSON.stringify(setup)).toContain("snackbar-type: expected string preference")
      }
      if (scenario === "before-error") expect(JSON.stringify(setup)).toContain("fixture permission denied")
      return
    }
    expect(result.status, result.stderr).toBe(0)
    expect(setup.prepared).toBe(true)
    if (scenario === "success") {
      expect(setup.commands.find((row) => row.label === "processes")?.stdout).toContain("9999 /fixture/census-end")
    }
    expect(setup.settingsFile).toEqual({ path: settingsPath, exists: scenario === "existing-settings" })
    if (scenario === "existing-settings") {
      expect(readFileSync(settingsPath, "utf8")).toBe("retained existing settings")
      expect(setup.commands.find((row) => row.label === "migration-marker")?.stdout.trim()).toBe("true")
    }
    if (scenario === "ligature-font-only") {
      const expectedToml =
        '[general]\nrestore_session = false\nsnackbar_enabled = false\n\n[appearance.text]\nfont_name = "JetBrains Mono"\n'
      expect(readFileSync(settingsPath, "utf8")).toBe(expectedToml)
      expect(readFileSync(join(out, "warp-settings.toml"), "utf8")).toBe(expectedToml)
    }
    if (scenario === "ligature-switch-on") {
      const expectedToml =
        '[general]\nrestore_session = false\nsnackbar_enabled = false\n\n[appearance.text]\nfont_name = "JetBrains Mono"\nligature_rendering_enabled = true\n'
      expect(readFileSync(settingsPath, "utf8")).toBe(expectedToml)
      expect(readFileSync(join(out, "warp-settings.toml"), "utf8")).toBe(expectedToml)
    }
    if (scenario === "ligature-stock-chrome") {
      const expectedToml = '[general]\nrestore_session = false\n\n[appearance.text]\nfont_name = "JetBrains Mono"\n'
      expect(readFileSync(settingsPath, "utf8")).toBe(expectedToml)
      expect(readFileSync(join(out, "warp-settings.toml"), "utf8")).toBe(expectedToml)
    }
    if (scenario === "follow-system") {
      const expectedToml =
        "[general]\nrestore_session = false\nsnackbar_enabled = false\n\n[appearance.themes]\nsystem_theme = true\n"
      expect(readFileSync(settingsPath, "utf8")).toBe(expectedToml)
      expect(readFileSync(join(out, "warp-settings.toml"), "utf8")).toBe(expectedToml)
    }
    if (scenario === "follow-system-stock-chrome") {
      const expectedToml = "[general]\nrestore_session = false\n\n[appearance.themes]\nsystem_theme = true\n"
      expect(readFileSync(settingsPath, "utf8")).toBe(expectedToml)
      expect(readFileSync(join(out, "warp-settings.toml"), "utf8")).toBe(expectedToml)
    }
    if (
      scenario === "ligature-font-only" ||
      scenario === "ligature-switch-on" ||
      scenario === "ligature-stock-chrome" ||
      scenario === "follow-system" ||
      scenario === "follow-system-stock-chrome"
    ) {
      const writtenToml = readFileSync(settingsPath, "utf8")
      const generalBlock = writtenToml.split(/\[appearance\.(?:text|themes)\]/)[0] ?? ""
      const restoreWrite = preferenceCalls.find((row) => row.args[0] === "write" && row.args[2] === "RestoreSession")
      expect(generalBlock).toContain(`restore_session = ${restoreWrite?.args[4]}`)
      const snackbarWrite = preferenceCalls.find((row) => row.args[0] === "write" && row.args[2] === "SnackbarEnabled")
      if (snackbarWrite) expect(generalBlock).toContain(`snackbar_enabled = ${snackbarWrite.args[4]}`)
      else expect(generalBlock).not.toContain("snackbar_enabled")
    }
    if (
      scenario === "stock-chrome" ||
      scenario === "ligature-stock-chrome" ||
      scenario === "follow-system-stock-chrome"
    ) {
      expect(setup.snackbar).toMatchObject({ mode: "stock", written: false })
      expect(
        preferenceCalls.filter((row) => row.args[0] === "write" && row.args[2] === "SnackbarEnabled"),
      ).toHaveLength(0)
      expect(preferenceCalls.filter((row) => row.args[0] === "read" && row.args[2] === "SnackbarEnabled")).toHaveLength(
        1,
      )
    } else {
      // 44405740954 died here: the absent key failed the whole setup in the mode that had never run in this shape.
      if (scenario === "snackbar-absent") {
        expect(setup.snackbar).toMatchObject({
          mode: "hidden",
          written: true,
          absent: true,
          before: null,
          type: null,
          restore: { performed: false, action: "delete" },
        })
        // The reason a human reads must say delete, not the generic "not restored", for an absent key.
        expect(setup.snackbar?.restore.reason).toContain("defaults delete")
      }
      expect(preferenceCalls.map((row) => row.args)).toEqual([
        ["read", "dev.warp.Warp-Stable", "HasCompletedOnboarding"],
        ["read", "dev.warp.Warp-Stable", "SettingsFileMigrationComplete"],
        ["read", "dev.warp.Warp-Stable", "RestoreSession"],
        ["write", "dev.warp.Warp-Stable", "HasCompletedOnboarding", "-string", "true"],
        ["read", "dev.warp.Warp-Stable", "HasCompletedOnboarding"],
        ["read-type", "dev.warp.Warp-Stable", "HasCompletedOnboarding"],
        ["write", "dev.warp.Warp-Stable", "RestoreSession", "-string", "false"],
        ["read", "dev.warp.Warp-Stable", "RestoreSession"],
        ["read-type", "dev.warp.Warp-Stable", "RestoreSession"],
        ["read", "dev.warp.Warp-Stable", "SnackbarEnabled"],
        ["read-type", "dev.warp.Warp-Stable", "SnackbarEnabled"],
        ["write", "dev.warp.Warp-Stable", "SnackbarEnabled", "-string", "false"],
        ["read", "dev.warp.Warp-Stable", "SnackbarEnabled"],
      ])
    }
    expect(JSON.stringify(setup)).toContain("does not exist")
    expect(readFileSync(join(out, "collect.command"), "utf8")).toBe("the actual generated command bytes")
    const yaml = readFileSync(join(out, "warp-launch.yaml"), "utf8")
    const config = parse(yaml)
    expect(readFileSync(join(home, ".warp/launch_configurations", config.name + ".yaml"), "utf8")).toBe(yaml)
    expect(config.windows).toHaveLength(1)
    expect(config.windows[0].tabs).toHaveLength(1)
    expect(config.windows[0].tabs[0].layout.cwd).toBe(root)
    expect(config.windows[0].tabs[0].layout.commands).toHaveLength(1)
    const quoted = config.windows[0].tabs[0].layout.commands[0].exec
    const argv = spawnSync("/bin/bash", ["-c", `set -- ${quoted}; printf '%s\\0' "$@"`], { encoding: "utf8" })
    expect(argv.status, argv.stderr).toBe(0)
    expect(argv.stdout.split("\0").slice(0, -1)).toEqual(["/bin/bash", command])
    expect(launches).toEqual([
      {
        event: "launch",
        file: "/Applications/Warp.app/Contents/MacOS/stable",
        args: ["warp://launch/" + config.name],
        options: { detached: true, stdio: "inherit" },
        setupExists: true,
        commandExists: true,
      },
    ])
    expect(JSON.parse(readFileSync(join(out, "warp-launch-process.json"), "utf8"))).toMatchObject({
      name: config.name,
      childPid: 4242,
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("a Mac run hands over its records and pictures, never the installer it downloaded", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as { uses?: string; with?: Record<string, string> }[]
  const upload = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"))
  const [folder, ...left] = upload!.with!.path!.replaceAll("${{ runner.temp }}", "/runner").trim().split("\n")
  expect(folder).toBe("/runner/measurement-artifacts")
  const stays = (name: string) => left.some((line) => matchesGlob(folder + "/" + name, line.slice(1)))
  expect(left.every((line) => line.startsWith("!"))).toBe(true)
  const installers = ["Warp.dmg", "cmux.dmg", "Ghostty.dmg", "WezTerm-macos-20240203-110809-5046fc22.zip"]
  expect(installers.filter((name) => !stays(name))).toEqual([])
  const records = ["run.json", "warp-installer.json", "editor-installer.json", "collector.log", "artifacts/a.png"]
  expect(records.filter(stays)).toEqual([])
})

// Archive installation is irreversible within this job: changed downloaded bytes must never reach ditto.
test("hosted editor installer reports both digests before installing altered archive bytes", async () => {
  const workflow = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const source = workflow.split("<<'HOSTED_EDITOR_INSTALL'\n")[1]?.split("\n          HOSTED_EDITOR_INSTALL")[0]
  expect(source).toBeDefined()
  const bytes = new TextEncoder().encode("altered downloaded archive")
  const actual = createHash("sha256").update(bytes).digest("hex")
  const launched: string[][] = []
  const retained = new Map<string, string>()
  await expect(
    runInNewContext(`(async () => {${source}\n})()`, {
      process: { arch: "arm64", env: { APP_ID: "cursor", RUNNER_TEMP: "/runner" } },
      Bun: {
        spawn: (argv: string[]) => {
          launched.push(argv)
          return { exited: Promise.resolve(0) }
        },
        file: () => ({ arrayBuffer: async () => bytes.buffer }),
      },
      Uint8Array,
      require: (id: string) => {
        if (id === "node:crypto") return { createHash }
        if (id === "node:fs") return { writeFileSync: (path: string, data: string) => retained.set(path, data) }
        throw new Error(`Unexpected installer dependency: ${id}`)
      },
    }),
  ).rejects.toThrow(`expected 15e38dc1f185536f84e277de1191c7d2e93a3d35ac7f8fc60166e5714f38d0df, actual ${actual}`)
  expect(launched.map((argv) => argv[0])).toEqual(["curl"])
  expect(JSON.parse(retained.get("/runner/measurement-artifacts/editor-installer.json")!)).toMatchObject({
    actualSha256: actual,
  })
})

// Existing source-launch tests cannot observe workflow command ordering or artifact retention.
// Execute the actual inline hosted caller; its imported recipe remains owned by app.test.ts.
test("hosted editor caller writes the TTY command before launch and retains no inherited secrets", async () => {
  const workflow = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const source = workflow.split("<<'HOSTED_EDITOR_START'\n")[1]?.split("\n          HOSTED_EDITOR_START")[0]
  expect(source, "the production hosted editor caller exists").toBeDefined()
  const events: string[] = []
  const writes = new Map<string, string>()
  // createProbeRun names the script with the run id (#30518 D2), so the retained copy must follow it.
  const run = { id: "fixture-id", directory: "/private/run", scriptPath: "/private/run/serve-fixture-id.sh" }
  const secret = "inherited-workflow-secret-sentinel"
  const prepared = {
    spawnPath: "/editor/helper",
    args: ["--classic"],
    env: { TOKEN: secret },
    recipeEnvKeys: ["CURSOR_CLI_BLOCK_CURSOR_AGENT"],
    identityPath: "/private/run/owner-tty.txt",
  }
  const window = { provider: "cli-process", ownerPid: 123, tty: "/dev/ttys001" }
  await runInNewContext(`(async () => {${source}\n})()`, {
    process: { cwd: () => root, env: { APP_ID: "cursor", RUNNER_TEMP: "/runner", EDITOR_COMMAND_PATH: "/template" } },
    console: { log: (...args: unknown[]) => writes.set("console", JSON.stringify(args)) },
    Bun: { sleep: async () => {} },
    require: (id: string) => {
      if (id === "node:fs") {
        return {
          existsSync: () => true,
          readFileSync: () => "#!/bin/bash\nwait-for-collector-ready\ncollect-on-pty\n",
          writeFileSync: (path: string, content: string) => {
            events.push(`write:${path}`)
            writes.set(path, content)
          },
        }
      }
      if (id.endsWith("/daemon-client.ts")) {
        return { createProbeRun: () => run, shellQuote: (value: string) => JSON.stringify(value) }
      }
      if (id.endsWith("/app.ts")) {
        return {
          prepareCliLaunch: () => {
            events.push("prepare")
            return prepared
          },
          launchPreparedCli: () => {
            events.push("launch")
            return { proc: {}, identityPath: prepared.identityPath }
          },
          ownedCliProcessWindow: () => {
            events.push("resolve")
            return window
          },
        }
      }
      throw new Error(`Unexpected workflow dependency: ${id}`)
    },
  })
  expect(events.indexOf("prepare")).toBeLessThan(events.indexOf(`write:${run.scriptPath}`))
  expect(events.indexOf(`write:${run.scriptPath}`)).toBeLessThan(events.indexOf("launch"))
  expect(events.indexOf("launch")).toBeLessThan(events.indexOf("resolve"))
  const command = writes.get(run.scriptPath)!
  expect(command.indexOf("owner-tty.txt")).toBeLessThan(command.indexOf("wait-for-collector-ready"))
  expect(command).toContain("collect-on-pty")
  expect(JSON.stringify([...writes])).not.toContain(secret)
  const retained = JSON.parse(writes.get("/runner/measurement-artifacts/editor-launch.json")!)
  expect(retained).toHaveProperty("terminalWindow", window)
  const cleanup = workflow.split("<<'HOSTED_EDITOR_CLOSE'\n")[1]?.split("\n          HOSTED_EDITOR_CLOSE")[0]
  expect(cleanup, "the production owned close caller exists").toBeDefined()
  const closed: unknown[] = []
  const copies: string[] = []
  const retainedFiles = new Map<string, string>()
  await runInNewContext(`(async () => {${cleanup}\n})()`, {
    process: { cwd: () => root, env: { RUNNER_TEMP: "/runner" } },
    console,
    Bun: {
      Glob: class {
        async *scan() {
          yield "cursor-profile/logs/exthost.log"
        }
      },
    },
    require: (id: string) => {
      if (id === "node:crypto") return { createHash }
      if (id === "node:path") return { basename, join, dirname }
      if (id === "node:fs") {
        return {
          existsSync: () => true,
          readFileSync: () => JSON.stringify(retained),
          writeFileSync: (path: string, content: string) => retainedFiles.set(path, content),
          mkdirSync: () => {},
          copyFileSync: (_source: string, target: string) => {
            copies.push(target)
            events.push("copy")
          },
        }
      }
      if (id.endsWith("/terminal-app-window.ts")) {
        return {
          closeOwnedTerminalWindow: (owned: unknown) => {
            closed.push(owned)
            events.push("close")
          },
        }
      }
      throw new Error(`Unexpected cleanup dependency: ${id}`)
    },
  })
  expect(copies).toContain("/runner/measurement-artifacts/editor-launch-files/serve-fixture-id.sh")
  expect(copies).toContain("/runner/measurement-artifacts/editor-launch-files/cursor-profile/logs/exthost.log")
  for (const path of [
    "editor-activation.json",
    "editor-request.json",
    "editor-evaluations.jsonl",
    "editor-reader-errors.jsonl",
    "cursor-" + run.id + "/User/settings.json",
  ]) {
    expect(copies).toContain("/runner/measurement-artifacts/editor-launch-files/" + path)
  }
  const files = JSON.parse(retainedFiles.get("/runner/measurement-artifacts/editor-files.json") ?? "null") as {
    files: Array<{ path: string; sha256: string }>
  }
  expect(files.files).toContainEqual({
    path: "cursor-" + run.id + "/User/settings.json",
    sha256: createHash("sha256").update(JSON.stringify(retained)).digest("hex"),
  })
  expect(closed).toEqual([window])
  expect(events.at(-1)).toBe("close")
})

// Unparameterized workflow dispatches must default to empty/off and fail fast before installing anything.
test.each(["macos", "windows"] as const)(
  "%s workflow defaults to empty targets, empty rows, and safe switches, and fails fast unless both are given",
  (os) => {
    const workflow = parse(readFileSync(join(root, `.github/workflows/${os}-measurement.yml`), "utf8"))
    const inputs = workflow.on.workflow_dispatch.inputs
    const validate = workflow.jobs["validate-inputs"]
    const job = workflow.jobs[`measure-${os}`]
    expect(inputs.context_matrix).toMatchObject({ type: "string", required: false, default: '{"include":[]}' })
    expect(inputs.probe_ids).toMatchObject({ type: "string", required: false, default: "[]" })
    expect(inputs.capture_run_ids).toMatchObject({ type: "string", required: false, default: "{}" })
    if (os === "windows") {
      expect(inputs.windows_input).toMatchObject({ type: "boolean", required: false, default: false })
      expect(inputs.conhost_input).toMatchObject({ type: "boolean", required: false, default: false })
      expect(inputs.conhost_clipboard).toMatchObject({ type: "boolean", required: false, default: false })
    } else {
      expect(inputs.cohort).toMatchObject({ type: "boolean", required: false, default: false })
      expect(inputs.sha).toMatchObject({ type: "string", required: false, default: "" })
      expect(inputs.warp_block_chrome).toMatchObject({ type: "boolean", required: false, default: false })
      expect(inputs.iterm_keypad_allowed).toMatchObject({ type: "boolean", required: false, default: false })
      expect(inputs.setting).toMatchObject({ type: "string", required: false, default: "" })
      expect(workflow.concurrency).toEqual({
        group:
          "${{ github.workflow }}-${{ github.ref }}${{ inputs.cohort && format('-cohort-{0}', github.run_id) || '' }}",
        "cancel-in-progress": true,
      })
    }
    expect(validate, "validate-inputs job runs first before any install").toBeDefined()
    expect(validate["runs-on"]).toBe("ubuntu-latest")
    expect(job.needs).toBe("validate-inputs")
    expect(job.strategy.matrix).toBe("${{ fromJSON(inputs.context_matrix) }}")
    expect(job.if).toBe(
      "${{ toJSON(fromJSON(inputs.context_matrix).include) != '[]' && toJSON(fromJSON(inputs.probe_ids)) != '[]' }}",
    )
    expect(job.env.PROBE_IDS).toBe("${{ inputs.probe_ids }}")

    const script = validate.steps[0].run as string
    const runValidate = (contextMatrix: string, probeIds: string) =>
      spawnSync("bash", ["-c", script], {
        env: { PATH: process.env.PATH ?? "", CONTEXT_MATRIX: contextMatrix, PROBE_IDS: probeIds },
        encoding: "utf8",
      })
    const validMatrix =
      os === "windows"
        ? '{"include":[{"id":"conhost"}]}'
        : '{"include":[{"id":"warp","bundle":"/Applications/Warp.app"}]}'
    const validProbes = '["extensions.osc112-reset-cursor","extensions.osc5522-clipboard"]'

    // 1. No inputs at all (workflow defaults): fails with one clear sentence.
    const empty = runValidate(inputs.context_matrix.default, inputs.probe_ids.default)
    expect(empty.status).toBe(1)
    expect(empty.stderr.trim()).toBe(
      "No terminal and no test row were chosen; pass context_matrix and probe_ids explicitly.",
    )

    // 2. Terminal without row: fails with one clear sentence.
    const noRow = runValidate(validMatrix, inputs.probe_ids.default)
    expect(noRow.status).toBe(1)
    expect(noRow.stderr.trim()).toBe("No test row was chosen; pass probe_ids with at least one probe id or null.")

    // 3. Row without terminal: fails with one clear sentence.
    const noTerm = runValidate(inputs.context_matrix.default, validProbes)
    expect(noTerm.status).toBe(1)
    expect(noTerm.stderr.trim()).toBe("No terminal was chosen; pass context_matrix with at least one terminal row.")

    // 4. Full explicit inputs (both selected rows and explicit null for full suite): passes cleanly.
    const full = runValidate(validMatrix, validProbes)
    expect(full.status, full.stderr).toBe(0)
    expect(full.stderr).toBe("")
    const explicitAll = runValidate(validMatrix, "null")
    expect(explicitAll.status, explicitAll.stderr).toBe(0)
    expect(explicitAll.stderr).toBe("")
  },
)

test("release1-collection explicitly enables windows_input=true on Windows only and sends explicit probe_ids", async () => {
  const { hostedWorkflowDispatchArgs } = await import("./release1-collection.ts")
  const winArgs = hostedWorkflowDispatchArgs({
    os: "windows",
    workflow: "windows-measurement",
    dispatchRef: "main",
    captureRunIds: { "windows-terminal": "run-wt" },
    contextIds: ["windows-terminal"],
  })
  expect(winArgs).toContain("windows_input=true")
  expect(winArgs).toContain("probe_ids=null")
  expect(winArgs.some((arg) => arg.startsWith("conhost_input="))).toBe(false)
  expect(winArgs.some((arg) => arg.startsWith("conhost_clipboard="))).toBe(false)

  const macArgs = hostedWorkflowDispatchArgs({
    os: "macos",
    workflow: "macos-measurement",
    dispatchRef: "main",
    captureRunIds: { warp: "run-warp" },
    contextIds: ["warp"],
    probeIds: ["editing.decsace"],
    facts: true,
  })
  expect(macArgs.some((arg) => arg.startsWith("windows_input="))).toBe(false)
  expect(macArgs).toContain('probe_ids=["editing.decsace"]')
  expect(macArgs).toContain("cohort=true")
})

// The native Windows child is PowerShell. Execute its actual bash producer, then inspect the
// generated child; Linux does not prove PowerShell execution or hosted scheduler behavior.
test.each(["null", '["cursor-position","device-attributes"]'])(
  "Windows collector producer carries probe input %s through native argv and preserves run IDs",
  (probeIds) => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
    const collect = workflow.jobs["measure-windows"].steps.find((step: { id?: string }) => step.id === "collect")
      .run as string
    const producer = collect.match(/(?:PROBE_IDS_ARGS=""\n[\s\S]*?)?cat > "\$COMMAND_PATH" <<PS1\n[\s\S]*?\nPS1\n/)
    expect(producer, "production Windows command producer exists").not.toBeNull()
    const directory = mkdtempSync(join(tmpdir(), "hosted-windows-entry-"))
    const command = join(directory, "collect.ps1")
    try {
      const generated = spawnSync("/bin/bash", ["-c", producer![0]], {
        encoding: "utf8",
        env: {
          ...process.env,
          COMMAND_PATH: command,
          APP_DIR: "/stub/app",
          BUN_DIR: "/stub/bin",
          NODE_DIR: "/stub/node",
          COLLECTOR_BUN: "/stub/bun",
          COLLECTOR: "/stub/terminfo.mjs",
          WIN_OUT: "/stub/out",
          WIN_EXECUTABLE: "/stub/app/terminal.exe",
          CAPTURE_RUN_ID: "b".repeat(32),
          PROBE_IDS: probeIds,
        },
      })
      expect(generated.status, generated.stderr).toBe(0)
      expect(generated.stderr, "no words of the child's comments run as commands").toBe("")
      const child = readFileSync(command, "utf8")
      expect(child).not.toContain("$env:TERMINFO_PROBE_IDS")
      const probeArgs = probeIds === "null" ? "" : ` --probe-ids '${probeIds.replaceAll('"', '\\\"')}'`
      expect(child).toContain(`$env:TERMINFO_CAPTURE_RUN_ID = "${"b".repeat(32)}"`)
      expect(child).toContain("$env:TERMINFO_RUN_ID = $receipt.runId")
      expect(child).toContain("$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'")
      expect(child).toContain(
        `& "/stub/bun" "/stub/terminfo.mjs" test --output "/stub/out\\run.json"${probeArgs} 2> "/stub/out\\collector.log"`,
      )
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

// #44173: Windows run 51372567028 said only "collector failed (1); see collector.log artifact", and nobody could open
// that upload for hours. Each step's own first lines and its wait for the collector run here.
test.each(["macos", "windows"])("a failed %s collection prints the end of its two logs", (os) => {
  const workflow = parse(readFileSync(join(root, `.github/workflows/${os}-measurement.yml`), "utf8"))
  const collect = workflow.jobs[`measure-${os}`].steps.find((step: { id?: string }) => step.id === "collect")
    .run as string
  const start = collect.slice(0, collect.indexOf("APPARATUS="))
  const wait = collect.slice(collect.indexOf('touch "$OUT/collector-ready"'))
  const directory = mkdtempSync(join(tmpdir(), "hosted-failure-logs-"))
  const out = join(directory, "measurement-artifacts")
  mkdirSync(out)
  const lines = Array.from({ length: 250 }, (_, index) => `::error::line ${index + 1}`)
  writeFileSync(join(out, "collector.log"), lines.join("\n") + "\n")
  writeFileSync(join(out, "launcher.log"), "no window\n")
  writeFileSync(join(out, "run.json"), "{}")
  const stepEndsWith = (rest: string, status = "0") => {
    writeFileSync(join(out, "collector-exit"), status)
    const job = { JOB_START_EPOCH: String(Math.floor(Date.now() / 1000)), JOB_LIMIT_S: "60", FLUSH_MARGIN_S: "0" }
    return spawnSync("/bin/bash", ["-c", start + rest], {
      encoding: "utf8",
      env: { ...process.env, RUNNER_TEMP: directory, APP_ID: "alacritty", ...job },
    })
  }
  try {
    const logs = [...lines.slice(50).map((line) => `collector.log: ${line}`), "launcher.log: no window"]
    const failed = stepEndsWith(wait, "1")
    expect(failed.status).toBe(1)
    expect(failed.stderr.trimEnd().split("\n")).toEqual([
      "alacritty collector failed (1); see collector.log artifact",
      ...logs,
    ])
    // Bash 3.2 on the Mac runners hands the hook this 0 when the step stops on an unset variable.
    const stopped = stepEndsWith("exit 0")
    expect(stopped.status).toBe(1)
    expect(stopped.stderr.trimEnd().split("\n")).toEqual(logs)
    const passed = stepEndsWith(wait)
    expect(passed.status, passed.stderr).toBe(0)
    expect(passed.stderr).toBe("")
    if (os === "macos") return
    // Windows Terminal run 51382448915 read none of its six sample screens; 51391999884 read one of them wrong. Both ended green.
    const reason = "row 1 character 111 is U+000D"
    const withSamples = (shapes: { reason?: string }[], tests: object[]) => {
      writeFileSync(join(out, "run.json"), JSON.stringify({ textQualification: { shapes }, results: [{ tests }] }))
      return stepEndsWith(wait)
    }
    const good = { id: "text-qualification", status: "supported" }
    const wrong = { id: "text-qualification", status: "probe-invalid", reason }
    for (const failed of [withSamples([{}, { reason }], []), withSamples([{}, {}], [good, wrong])]) {
      expect(failed.status).toBe(1)
      expect(failed.stderr.split("\n")[0]).toBe(`alacritty: a sample screen failed: ${reason}`)
    }
    expect(withSamples([{}, {}], [good, { id: "criterion", status: "probe-invalid", reason }]).status).toBe(0)
    // A failed sample stops the run even when it gives no reason (#45872).
    const silent = withSamples([{}, {}], [good, { ...wrong, reason: undefined }])
    expect(silent.status).toBe(1)
    expect(silent.stderr.split("\n")[0]).toBe("alacritty: a sample screen failed: no reason given")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// serve.ts passes `process.env.TERMINFO_RUN_ID ?? ""` into createOwnedTerminal, which rejects anything
// that is not 32 lowercase hex; the run id exists only after the receipt is emitted, so the workflow must
// read it inside the launched command — after the collector-ready wait and before the collector call.
test("hosted measurement workflows export the launch run id inside the collector command", () => {
  const macos = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const readyAt = macos.indexOf("collector-ready")
  const exportAt = macos.indexOf("export TERMINFO_RUN_ID")
  const collectorAt = macos.indexOf('"$COLLECTOR" test')
  expect(readyAt, "macOS workflow waits for the receipt").toBeGreaterThan(-1)
  expect(exportAt, "macOS workflow exports TERMINFO_RUN_ID").toBeGreaterThan(readyAt)
  expect(collectorAt, "macOS workflow invokes the collector").toBeGreaterThan(exportAt)

  const windows = readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8")
  const winReadyAt = windows.indexOf("collector-ready")
  const winExportAt = windows.indexOf("\\$env:TERMINFO_RUN_ID = ")
  const winCollectorAt = windows.indexOf('& "$COLLECTOR_BUN" "$COLLECTOR" test')
  expect(winReadyAt, "Windows workflow waits for the receipt").toBeGreaterThan(-1)
  expect(winExportAt, "Windows workflow sets TERMINFO_RUN_ID").toBeGreaterThan(winReadyAt)
  expect(winCollectorAt, "Windows workflow invokes the collector").toBeGreaterThan(winExportAt)
})

// 30624: the iTerm2 failure branch greps collector.log for the two-window census refusal and names the
// count on stderr. The producer's wording changed (e9485c2fb) and the grep went stale silently, so the
// pattern is read out of the workflow and matched against the message selectDarwinWindow actually throws.
test("macOS workflow's two-window diagnostic grep matches the census refusal the capture throws", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const collect = workflow.jobs["measure-macos"].steps.find((step: { id?: string }) => step.id === "collect")
    .run as string
  const grep = /grep -q '([^']+)' "\$OUT\/collector\.log"/.exec(collect)
  if (!grep) throw new Error("the iTerm2 failure branch no longer greps collector.log for the window census")
  const [, source] = grep
  if (source === undefined) throw new Error("the collector.log grep carries no pattern")
  // Plain grep reads a basic regular expression; only literal text and `.*` mean the same thing in
  // JavaScript, so the translation below is honest only while the pattern stays inside that alphabet.
  expect(source, "the grep pattern uses only literal text and .*").toMatch(/^[A-Za-z0-9 ;.*]+$/)
  const pattern = new RegExp(source)
  const selectDarwinWindow = (rows: unknown, appPid: number) => censusDarwinWindows(rows, appPid).selected.window
  const twin = (id: number) => ({
    id,
    ownerPid: 41,
    layer: 0,
    bounds: { x: 12, y: 31, width: 1000, height: 677 },
    alpha: 1,
    onscreen: true,
  })
  expect(() => selectDarwinWindow([twin(7), twin(8)], 41)).toThrow(pattern)
  // The diagnostic names a count of two; the no-window refusal must not trip it.
  expect(() => selectDarwinWindow([], 41)).toThrow(/found 0 candidates/)
  expect(() => selectDarwinWindow([], 41)).not.toThrow(pattern)
})

// The generated-command subprocess above owns the stdout/stderr contract (27917 / 28533).
// It replaces the literal-redirection regex, which misclassified stderr append as stdout output.

// 30655 / 31400: Terminal, iTerm2, cmux and the two editors need their own Screen Recording grant.
// Terminal's retained prompt disproves the inherited-image grant assumption. This executes eligibility
// as well as the grant step; omitting Terminal used to pass. No other test runs the grant step: this
// executes it with the macOS commands as fixtures, proving it grants the bundle's own identifier in
// both TCC databases before launch and fails the job when a grant does not read back.
// 30729: @cto later found the LaunchServices route is not this job's: Terminal is driven by osascript
// the job runs itself, so the responsible process is the hosted agent and Terminal needs an
// Automation row too (run 42479488706's consent dialog named "hosted-compute-agent"). The route-B note
// that forbade every Apple-event row is history. 34601 moved that row into its own Automation step (tested
// below), so the Screen Recording step now writes no Apple-event row for any app.
// 30723 (@cpo/term 2026-12-24): a row written once the app is running does not hold — run 51663893989 wrote
// kTCCServiceAccessibility for iTerm2 mid-run and read back 0. The four `open`-started apps take that row in the
// install step instead, before the launch, in both databases, read back on the full key it wrote. This is a
// static reading of the step: the executed fixture above answers any SELECT with 2, so it proves the row is
// placed and shaped, while the run itself is what proves it holds.
test("Accessibility grant for the four open-started apps is written before the launch", () => {
  const steps = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")).jobs["measure-macos"]
    .steps as { name?: string; id?: string; if?: string; run: string }[]
  const grant = steps.find((step) => step.name?.startsWith("Grant Screen Recording"))
  if (!grant) throw new Error("the macOS workflow has no Screen Recording grant step")
  const launch = steps.findIndex((step) => step.id === "collect")
  expect(launch).toBeGreaterThan(-1)
  expect(steps.indexOf(grant)).toBeLessThan(launch)
  const row = grant.run.indexOf("a11y_row=")
  const block = grant.run.slice(grant.run.lastIndexOf('case "$APP_ID" in', row), grant.run.indexOf("esac", row))
  const apps = /\b(iterm2|cmux|cursor|com\.microsoft\.VSCode|terminal-app|warp|ghostty|alacritty|wezterm)\b/gu
  expect([...block.matchAll(apps)].map((match) => match[1])).toEqual([
    "iterm2",
    "cmux",
    "cursor",
    "com.microsoft.VSCode",
  ])
  // The row names the app's own bundle id and its own designated requirement, and the read-back asks for the
  // exact key that was written: a row under another client_type or indirect object cannot be mistaken for it.
  expect(grant.run).toContain("'kTCCServiceAccessibility','$bundle_id',0,2,4,1,X'$csreq_hex'")
  expect(grant.run).toContain("client_type=0 AND indirect_object_identifier='UNUSED';")
  expect(grant.run).toContain(
    'grant_a11y sudo sqlite3 -cmd ".timeout 10000" "/Library/Application Support/com.apple.TCC/TCC.db"',
  )
  expect(grant.run).toContain(
    'grant_a11y sqlite3 -cmd ".timeout 10000" "$HOME/Library/Application Support/com.apple.TCC/TCC.db"',
  )
  // The same two variables gate it as gate the collector's own write, and they are read before anything is written.
  expect(grant.run).toContain('case "${RUNNER_ENVIRONMENT:-}:${GITHUB_ACTIONS:-}" in')
  expect(grant.run).toContain("github-hosted:true)")
  expect(grant.run.indexOf("RUNNER_ENVIRONMENT:-}")).toBeLessThan(grant.run.indexOf("a11y_row="))
  // 17 values, the count the Screen Recording row is proved to read back with on the hosted image.
  const a11yRow = grant.run.match(/a11y_row="([^"]+)"/u)?.[1] ?? ""
  expect(a11yRow.split(",")).toHaveLength(17)
})

// @cto 7e47c223: on a run that is not a GitHub-hosted runner the four apps stop with a message, rather than
// skipping the grant and measuring the app's own refusal as if it were the app's answer.
test("a non-hosted run of the four open-started apps stops before writing the Accessibility row", () => {
  const steps = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")).jobs["measure-macos"]
    .steps as { name?: string; run: string }[]
  const grant = steps.find((step) => step.name?.startsWith("Grant Screen Recording"))
  if (!grant) throw new Error("the macOS workflow has no Screen Recording grant step")
  const directory = mkdtempSync(join(tmpdir(), "a11y-gate-"))
  const bin = join(directory, "bin")
  const journal = join(directory, "journal")
  mkdirSync(bin)
  const fixture = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/bash\nprintf '%s\\0' ${name} "$@" >> ${shellQuote(journal)}\n${body}\n`, {
      mode: 0o755,
    })
  try {
    fixture("PlistBuddy", `case "$2" in *Identifier) echo com.example.term ;; *) echo Term ;; esac`)
    fixture("codesign", `echo 'designated => identifier "com.example.term"'`)
    fixture("csreq", `cat > /dev/null; printf 'csreq' > "$3"`)
    fixture("xxd", `od -An -tx1 "$2" | tr -d ' '`)
    fixture("sudo", `exec "$@"`)
    fixture("sqlite3", `case "$4" in SELECT*) echo 2 ;; esac`)
    fixture("defaults", "")
    const run = spawnSync(
      "/bin/bash",
      ["-c", grant.run.replaceAll("/usr/libexec/PlistBuddy", join(bin, "PlistBuddy"))],
      {
        encoding: "utf8",
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: directory,
          RUNNER_TEMP: directory,
          APP_ID: "iterm2",
          APP_BUNDLE: "/Applications/Term.app",
        },
      },
    )
    const calls = readFileSync(journal, "utf8").split("\0").join(" ")
    expect(run.status, run.stderr).toBe(1)
    expect(run.stderr).toContain("written on a GitHub-hosted runner only")
    expect(calls).toContain("kTCCServiceScreenCapture")
    expect(calls).not.toContain("kTCCServiceAccessibility")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
test.each(["granted", "unreadable", "other-app"] as const)(
  "Screen Recording grant step for self-responsible apps: %s",
  (scenario) => {
    const steps = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")).jobs[
      "measure-macos"
    ].steps as { name?: string; id?: string; if?: string; env: Record<string, string>; run: string }[]
    const grant = steps.find((step) => step.name?.startsWith("Grant Screen Recording"))
    if (!grant?.if) throw new Error("the macOS workflow has no Screen Recording grant condition")
    expect(steps.indexOf(grant)).toBeLessThan(steps.findIndex((step) => step.id === "collect"))
    for (const id of ["terminal-app", "iterm2", "cmux", "cursor", "com.microsoft.VSCode", "warp"]) {
      expect(runInNewContext(grant.if, { matrix: { id } })).toBe(true)
    }
    const directory = mkdtempSync(join(tmpdir(), "screen-grant-"))
    const bin = join(directory, "bin")
    const journal = join(directory, "journal")
    mkdirSync(bin)
    const fixture = (name: string, body: string) =>
      writeFileSync(join(bin, name), `#!/bin/bash\nprintf '%s\\0' ${name} "$@" >> ${shellQuote(journal)}\n${body}\n`, {
        mode: 0o755,
      })
    try {
      fixture("PlistBuddy", `case "$2" in *Identifier) echo com.example.term ;; *) echo Term ;; esac`)
      fixture("codesign", `echo 'designated => identifier "com.example.term"'`)
      fixture("csreq", `cat > /dev/null; printf 'csreq' > "$3"`)
      fixture("xxd", `od -An -tx1 "$2" | tr -d ' '`)
      fixture("sudo", `exec "$@"`)
      fixture("sqlite3", `case "$4" in SELECT*) ${scenario === "unreadable" ? "true" : "echo 2"} ;; esac`)
      fixture("defaults", "")
      const appId = scenario === "other-app" ? "iterm2" : "terminal-app"
      const run = spawnSync(
        "/bin/bash",
        ["-c", grant.run.replaceAll("/usr/libexec/PlistBuddy", join(bin, "PlistBuddy"))],
        {
          encoding: "utf8",
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            HOME: directory,
            RUNNER_TEMP: directory,
            // Only the workflow's declared app inputs reach this strict shell; fixture defaults
            // previously supplied APP_ID even when the hosted step had never bound it.
            // The hosted-runner variables are the runner's own, and the Accessibility block stops without them.
            RUNNER_ENVIRONMENT: "github-hosted",
            GITHUB_ACTIONS: "true",
            ...Object.fromEntries(
              Object.entries(grant.env).map(([key, expression]) => [
                key,
                runInNewContext(expression.replace(/^\$\{\{\s*|\s*\}\}$/g, ""), {
                  matrix: { id: appId, bundle: "/Applications/Term.app" },
                }),
              ]),
            ),
          },
        },
      )
      const calls = readFileSync(journal, "utf8").split("\0").join(" ")
      expect(run.status, run.stderr).toBe(scenario === "unreadable" ? 1 : 0)
      const system = "/Library/Application Support/com.apple.TCC/TCC.db"
      const user = `${directory}/Library/Application Support/com.apple.TCC/TCC.db`
      expect(calls).toContain(
        `sudo sqlite3 -cmd .timeout 10000 ${system} INSERT OR REPLACE INTO access VALUES('kTCCServiceScreenCapture','com.example.term',0,2,4,1,X'${Buffer.from("csreq").toString("hex")}'`,
      )
      if (scenario === "unreadable") {
        expect(run.stderr).toContain(`Screen Recording grant for com.example.term did not read back from ${system}`)
        expect(calls).not.toContain(`sqlite3 -cmd .timeout 10000 ${user}`)
      } else {
        expect(calls).toContain(`sqlite3 -cmd .timeout 10000 ${user} INSERT OR REPLACE`)
        expect(calls).toContain("defaults write")
        expect(calls).toContain("/Applications/Term.app/Contents/MacOS/Term -date")
        // The access table takes 17 values. A row with 16 is refused by sqlite and set -e kills the
        // step, so the grant is never tried; this counts every inserted row against the Screen
        // Recording row, which is the one proved to read back on the hosted image.
        const inserts = [...calls.matchAll(/INSERT OR REPLACE INTO access VALUES\(([^)]*)\)/gu)].map(
          (match) => (match[1] ?? "").split(",").length,
        )
        expect(inserts.length).toBeGreaterThan(0)
        expect(new Set(inserts).size).toBe(1)
        expect(inserts[0]).toBe(17)
        expect(calls).not.toContain("kTCCServiceAppleEvents")
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

// 34601: the apps the job drives through Apple events (Terminal's own osascript; Ghostty's collector cwd read,
// spawned from the job shell) need an Automation row for the hosted agent against the TARGET app's own bundle
// id. Run 44146186014's Ghostty read timed out on the unanswered consent dialog because only Terminal had one.
// This executes the step with the macOS commands as fixtures: it runs for exactly those two apps, before
// collect, writes the 17-value row in both TCC databases, and fails the job when a row does not read back.
test.each([
  { app: "terminal-app", bundleId: "com.apple.Terminal", readsBack: true },
  { app: "ghostty", bundleId: "com.mitchellh.ghostty", readsBack: true },
  { app: "ghostty", bundleId: "com.mitchellh.ghostty", readsBack: false },
])(
  "Automation grant step for apps driven by Apple events: $app, reads back $readsBack",
  ({ app, bundleId, readsBack }) => {
    const steps = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")).jobs[
      "measure-macos"
    ].steps as { name?: string; id?: string; if?: string; env: Record<string, string>; run: string }[]
    const grant = steps.find((step) => step.name?.startsWith("Grant Automation"))
    if (!grant?.if) throw new Error("the macOS workflow has no Automation grant condition")
    expect(steps.indexOf(grant)).toBeLessThan(steps.findIndex((step) => step.id === "collect"))
    for (const id of ["terminal-app", "ghostty", "warp"]) {
      expect(runInNewContext(grant.if, { matrix: { id } })).toBe(true)
    }
    for (const id of ["alacritty", "wezterm", "iterm2", "cmux", "cursor", "com.microsoft.VSCode"]) {
      expect(runInNewContext(grant.if, { matrix: { id } })).toBe(false)
    }
    const directory = mkdtempSync(join(tmpdir(), "automation-grant-"))
    const bin = join(directory, "bin")
    const journal = join(directory, "journal")
    mkdirSync(bin)
    const fixture = (name: string, body: string) =>
      writeFileSync(join(bin, name), `#!/bin/bash\nprintf '%s\\0' ${name} "$@" >> ${shellQuote(journal)}\n${body}\n`, {
        mode: 0o755,
      })
    try {
      fixture("PlistBuddy", `echo ${bundleId}`)
      fixture("codesign", `echo 'designated => identifier "${bundleId}"'`)
      fixture("csreq", `cat > /dev/null; printf 'csreq' > "$3"`)
      fixture("xxd", `od -An -tx1 "$2" | tr -d ' '`)
      fixture("sudo", `exec "$@"`)
      fixture("sqlite3", `case "$4" in SELECT*) ${readsBack ? "echo 2" : "true"} ;; esac`)
      const run = spawnSync(
        "/bin/bash",
        ["-c", grant.run.replaceAll("/usr/libexec/PlistBuddy", join(bin, "PlistBuddy"))],
        {
          encoding: "utf8",
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            HOME: directory,
            RUNNER_TEMP: directory,
            ...Object.fromEntries(
              Object.entries(grant.env).map(([key, expression]) => [
                key,
                runInNewContext(expression.replace(/^\$\{\{\s*|\s*\}\}$/g, ""), {
                  matrix: { id: app, bundle: "/Applications/Term.app" },
                }),
              ]),
            ),
          },
        },
      )
      const calls = readFileSync(journal, "utf8").split("\0").join(" ")
      const system = "/Library/Application Support/com.apple.TCC/TCC.db"
      const user = `${directory}/Library/Application Support/com.apple.TCC/TCC.db`
      const events = `'kTCCServiceAppleEvents','/opt/hca/hosted-compute-agent',1,2,4,1,NULL,NULL,0,'${bundleId}',X'${Buffer.from("csreq").toString("hex")}'`
      expect(calls).toContain(
        `sudo sqlite3 -cmd .timeout 10000 ${system} INSERT OR REPLACE INTO access VALUES(${events}`,
      )
      const inserts = [...calls.matchAll(/INSERT OR REPLACE INTO access VALUES\(([^)]*)\)/gu)].map(
        (match) => (match[1] ?? "").split(",").length,
      )
      expect(new Set(inserts)).toEqual(new Set([17]))
      expect(calls).not.toContain("kTCCServiceScreenCapture")
      if (readsBack) {
        expect(run.status, run.stderr).toBe(0)
        expect(calls).toContain(`sqlite3 -cmd .timeout 10000 ${user} INSERT OR REPLACE INTO access VALUES(${events}`)
      } else {
        expect(run.status).toBe(1)
        expect(run.stderr).toContain(
          `Automation grant for /opt/hca/hosted-compute-agent to ${bundleId} did not read back from ${system}`,
        )
        expect(calls).not.toContain(`sqlite3 -cmd .timeout 10000 ${user}`)
      }
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

// 34562 (@chief 4e807612): the hosted macOS Ghostty run recorded intendedSubject {kind:"term"} with no id or
// version, so no reviewed Ghostty 1.4.0 declaration could ever bind to it. The collect step's own export block
// must name the app and its bundle version, and refuse an empty version loudly.
// 34606: WezTerm.app's plist says 0.1.0, so its version is the bundled CLI's own `wezterm --version`; without
// TERMINFO_TARGET_ID and that version the Darwin cwd reader refuses and osc633-p is never decided.
test.each([
  { app: "ghostty", plist: "1.4.0", cli: undefined, exit: 0, id: "ghostty", version: "1.4.0", error: "" },
  { app: "iterm2", plist: "3.7.9", cli: undefined, exit: 0, id: "iterm2", version: "3.7.9", error: "" },
  // 34870: the hosted Terminal.app cwd reader binds to TERMINFO_TARGET_VERSION 2.15 (run 44385516596 refused without it).
  { app: "terminal-app", plist: "2.15", cli: undefined, exit: 0, id: "terminal-app", version: "2.15", error: "" },
  {
    app: "terminal-app",
    plist: "",
    cli: undefined,
    exit: 1,
    id: undefined,
    version: undefined,
    error: "terminal-app bundle version is empty",
  },
  // 34666: runs 44138709249 and 44161536804 recorded the editors' intendedSubject with a version and no id, so a
  // reviewed declaration could bind no app. The hosted Darwin receipt still selects the reader; this names the subject.
  { app: "cursor", plist: "3.25.9", cli: undefined, exit: 0, id: "cursor", version: "3.25.9", error: "" },
  {
    app: "com.microsoft.VSCode",
    plist: "1.142.0",
    cli: undefined,
    exit: 0,
    id: "com.microsoft.VSCode",
    version: "1.142.0",
    error: "",
  },
  // 34672: nothing was exported for Warp, so its hosted record carried intendedSubject {kind:"term"} and no
  // declaration could bind. Warp.app's plist says 0.2026.10.14.08.27.01 while the measured release is the channel
  // string the DMG download uses, so the export names the channel version and refuses an empty one loudly.
  {
    app: "warp",
    plist: "0.2026.10.14.08.27.01",
    cli: undefined,
    exit: 0,
    id: "warp",
    version: "v0.2026.11.18.08.17.stable_05",
    error: "",
  },
  {
    app: "warp",
    plist: "0.2026.10.14.08.27.01",
    cli: undefined,
    exit: 1,
    id: undefined,
    version: undefined,
    error: "Warp channel version is empty",
    warpVersion: "",
  },
  // cmux's id is out of 34666's scope, named there: version only until the declaration that touches it.
  { app: "cmux", plist: "0.65.2", cli: undefined, exit: 0, id: "", version: "0.65.2", error: "" },
  {
    app: "cursor",
    plist: "",
    cli: undefined,
    exit: 1,
    id: undefined,
    version: undefined,
    error: "cursor bundle version is empty",
  },
  {
    app: "iterm2",
    plist: "",
    cli: undefined,
    exit: 1,
    id: undefined,
    version: undefined,
    error: "iterm2 bundle version is empty",
  },
  {
    app: "ghostty",
    plist: "",
    cli: undefined,
    exit: 1,
    id: undefined,
    version: undefined,
    error: "ghostty bundle version is empty",
  },
  {
    app: "wezterm",
    plist: "0.1.0",
    cli: { out: "wezterm 20240203-110809-5046fc22", status: 0 },
    exit: 0,
    id: "wezterm",
    version: "20240203-110809-5046fc22",
    error: "",
  },
  {
    app: "wezterm",
    plist: "0.1.0",
    cli: { out: "wezterm", status: 0 },
    exit: 1,
    id: undefined,
    version: undefined,
    error: "WezTerm binary --version has an unexpected shape",
  },
  {
    app: "wezterm",
    plist: "0.1.0",
    cli: { out: "", status: 3 },
    exit: 1,
    id: undefined,
    version: undefined,
    error: "WezTerm binary --version failed (3)",
  },
])("hosted macOS $app export names the subject from bundle version '$plist' and CLI $cli.out", (row) => {
  const { app, plist, cli, exit, id, version, error } = row
  const warpVersion = "warpVersion" in row ? row.warpVersion : undefined
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const collect = workflow.jobs["measure-macos"].steps.find((step: { id?: string }) => step.id === "collect").run
  const block = collect.match(/TARGET_VERSION_EXPORT=""\n[\s\S]*?\nfi\n/u)?.[0]
  if (!block) throw new Error("The collect step's target export block is absent")
  const directory = mkdtempSync(join(tmpdir(), "macos-target-export-"))
  try {
    const plistBuddy = join(directory, "PlistBuddy")
    writeFileSync(plistBuddy, `#!/bin/bash\nprintf '%s' ${JSON.stringify(plist)}\n`, { mode: 0o755 })
    const bundle = join(directory, `${app}.app`)
    if (cli) {
      mkdirSync(join(bundle, "Contents/MacOS"), { recursive: true })
      writeFileSync(
        join(bundle, "Contents/MacOS", app),
        `#!/bin/bash\ntest "$1" = --version || exit 9\nprintf '%s\\n' ${JSON.stringify(cli.out)}\nexit ${cli.status}\n`,
        { mode: 0o755 },
      )
    }
    const script = `set -euo pipefail\n${block.replaceAll("/usr/libexec/PlistBuddy", plistBuddy)}\neval "$TARGET_VERSION_EXPORT"\nprintf '%s\\n%s\\n' "\${TERMINFO_TARGET_ID:-}" "\${TERMINFO_TARGET_VERSION:-}"\n`
    const result = spawnSync("/bin/bash", ["-c", script], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        APP_ID: app,
        APP_BUNDLE: bundle,
        WARP_STABLE_VERSION: warpVersion ?? "v0.2026.11.18.08.17.stable_05",
      },
    })
    expect(result.status, result.stderr).toBe(exit)
    if (exit === 0) {
      expect(result.stdout.split("\n").slice(-3, -1)).toEqual([id, version])
    } else {
      expect(result.stderr).toContain(error)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

// 32555 (@cto c8b7704b): the direct-binary arms launch under one helper that names this job's receipt run id as
// the TERM_FEATURES clean-launch marker, strips TERM_FEATURES and refuses a reused app process. Terminal.app keeps
// its named PROBE TODO; iTerm2 and cmux (`open -a`) carry the marker as `open --env` (#38933, @cto c743635d).
// The helper is read out of the workflow and run with stubbed node and pgrep.
test("the direct-binary arms launch under the TERM_FEATURES marker helper, which refuses a missing id or a reused app", () => {
  const macos = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const helper = /^ {10}term_features_launch_env\(\) \{\n[\s\S]*?\n {10}\}\n/mu.exec(macos)?.[0]
  expect(helper, "one helper in the launch step").toBeDefined()
  expect(macos.match(/term_features_launch_env\(\) \{/gu)).toHaveLength(1)
  const arms = new Map<string, string>()
  const collect = (parse(macos).jobs["measure-macos"].steps as { id?: string; run?: string }[]).find(
    (step) => step.id === "collect",
  )!.run!
  for (const m of collect.matchAll(/^ {2}([a-z0-9.|-]+)\)\n([\s\S]*?)\n {4};;$/gmu)) arms.set(m[1]!, m[2]!)
  for (const app of ["ghostty", "wezterm", "alacritty", "warp"]) {
    expect(arms.get(app), `${app} arm`).toMatch(
      /term_features_launch_env \|\| exit 1\n.*"\$\{TERM_FEATURES_LAUNCH_ENV\[@\]\}"/u,
    )
  }
  // Alacritty joined after the first proof run (@dev/8 de116252): an arm that starts "${APP_ARGV[@]}" itself, at
  // the start of a command, starts it without the marker.
  for (const [app, arm] of arms) {
    expect(arm, `${app} arm starts its app binary without the marker`).not.toMatch(
      /^\s*(?:nohup )?"\$\{APP_ARGV\[@\]\}"/mu,
    )
  }
  for (const app of ["terminal-app", "iterm2", "cmux"]) {
    expect(arms.get(app), `${app} arm`).toContain("term_features_launch_env")
  }
  // Terminal.app hosted launcher (#34529 Piece 21 a): cold-starts with open --env ONLY on GitHub's throwaway
  // runner, refuses already-running Terminal or open --env failure by name with no fallback, leaves kept Mac alone.
  const termLaunch = macos.split("<<'HOSTED_TERMINAL_LAUNCH'\n")[1]!.split("\n          HOSTED_TERMINAL_LAUNCH")[0]!
  const runHostedTerm = (opts: {
    readonly hosted: boolean
    readonly runId?: string
    readonly runSetting?: string
    readonly alreadyRunning?: boolean
    readonly openFails?: boolean
    readonly afterOpen?: ReadonlyArray<{
      readonly status: number | null
      readonly signal?: string
      readonly error?: Error
    }>
  }) => {
    const calls: Array<{ file: string; args: string[] }> = []
    let censusCalled = false
    let observedProfileEnv: string | undefined
    let pgrepCount = 0
    const retained = new Map<string, string>()
    const declared = JSON.parse(readFileSync(join(root, "packages/admin/src/non-default-settings.json"), "utf8"))
    const env: Record<string, string | undefined> = {
      APP_ID: "terminal-app",
      APP_BUNDLE: "/System/Applications/Utilities/Terminal.app",
      COMMAND_PATH: "/runner/collect.command",
      RUNNER_TEMP: "/runner",
      ...(opts.hosted
        ? { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }
        : { GITHUB_ACTIONS: "", RUNNER_ENVIRONMENT: "self-hosted" }),
      ...(opts.runSetting ? { RUN_SETTING: opts.runSetting } : {}),
      TERMINFO_LAUNCH_RUN_ID: opts.runId ?? MARKER,
    }
    runInNewContext(`(() => {${termLaunch}\n})()`, {
      process: {
        cwd: () => root,
        env,
      },
      Bun: { sleepSync: () => {} },
      console: { log: () => {} },
      require: (id: string) => {
        if (id === "node:fs")
          return {
            readFileSync: (p: string) => {
              if (p.endsWith("/setting.json")) return JSON.stringify(declared["terminal-app-profile-basic"])
              throw new Error(`Unexpected readFileSync: ${p}`)
            },
            writeFileSync: (p: string, v: string) => retained.set(p, v),
          }
        if (id === "node:path") return { join }
        if (id === "node:child_process") {
          return {
            spawnSync: (file: string, args: string[]) => {
              calls.push({ file, args })
              if (file === "/usr/bin/pgrep") {
                pgrepCount++
                if (pgrepCount === 1)
                  return { status: opts.alreadyRunning ? 0 : 1, stdout: "", stderr: "", signal: null }
                return { stdout: "", stderr: "", signal: null, ...(opts.afterOpen?.[pgrepCount - 2] ?? { status: 0 }) }
              }
              if (file === "/usr/bin/open") {
                return opts.openFails
                  ? { status: 1, stdout: "", stderr: "open: unrecognized option '--env'", signal: null }
                  : { status: 0, stdout: "", stderr: "", signal: null }
              }
              throw new Error(`Unexpected spawnSync: ${file}`)
            },
          }
        }
        if (id.endsWith("/terminal-app-receipt.ts")) {
          return {
            launchTerminalWindowCensus: () => {
              censusCalled = true
              observedProfileEnv = env.TERMINFO_TERMINAL_PROFILE
              return {
                terminalWindow: { provider: "terminal-app", windowId: 58, tty: "/dev/ttys004" },
                beforeIds: [],
                afterIds: [58],
                newIds: [{ windowId: 58, tabCount: 1, tty: "/dev/ttys004" }],
                initialProfile: "Clear Dark",
                ...(observedProfileEnv
                  ? {
                      profileSetup: {
                        requested: observedProfileEnv,
                        before: "Clear Dark",
                        after: observedProfileEnv,
                        cols: 80,
                        rows: 24,
                        bounds: [100, 100, 750, 550],
                      },
                    }
                  : {}),
              }
            },
          }
        }
        throw new Error(`Unexpected require: ${id}`)
      },
    })
    return { calls, censusCalled, observedProfileEnv, retained }
  }
  const hostedOk = runHostedTerm({ hosted: true })
  expect(hostedOk.censusCalled).toBe(true)
  expect(hostedOk.observedProfileEnv).toBeUndefined()
  expect(JSON.parse(hostedOk.retained.get("/runner/measurement-artifacts/terminal-launch.json")!)).toMatchObject({
    initialProfile: "Clear Dark",
  })
  expect(JSON.parse(hostedOk.retained.get("/runner/measurement-artifacts/terminal-launch.json")!)).not.toHaveProperty(
    "profileSetup",
  )
  const hostedBasic = runHostedTerm({ hosted: true, runSetting: "terminal-app-profile-basic" })
  expect(hostedBasic.censusCalled).toBe(true)
  expect(hostedBasic.observedProfileEnv).toBe("Basic")
  expect(JSON.parse(hostedBasic.retained.get("/runner/measurement-artifacts/terminal-launch.json")!)).toMatchObject({
    initialProfile: "Clear Dark",
    profileSetup: { requested: "Basic", before: "Clear Dark", after: "Basic", cols: 80, rows: 24 },
  })
  expect(() => runHostedTerm({ hosted: false, runId: "", runSetting: "terminal-app-profile-basic" })).toThrow(
    /hosted GitHub macOS runners only; launch refused/u,
  )
  expect(hostedOk.calls.slice(0, 2)).toEqual([
    { file: "/usr/bin/pgrep", args: ["-x", "Terminal"] },
    {
      file: "/usr/bin/open",
      args: [
        "-a",
        "/System/Applications/Utilities/Terminal.app",
        "--env",
        `TERMINFO_TERM_FEATURES_LAUNCH=${MARKER}`,
        "--env",
        `TERMINFO_RUN_ID=${MARKER}`,
      ],
    },
  ])
  expect(() => runHostedTerm({ hosted: true, alreadyRunning: true })).toThrow(/already running/u)
  expect(() => runHostedTerm({ hosted: true, openFails: true })).toThrow(/open --env failed.*no plain-open fallback/u)
  expect(() => runHostedTerm({ hosted: true, runId: "" })).toThrow(/no receipt run id/u)
  // A failing pgrep after open is named, although the next one would succeed; only "not there yet" is asked again.
  for (const [bad, words] of [
    [{ status: 2 }, /pgrep after open failed \(2\)/u],
    [{ status: null, signal: "SIGTERM" }, /pgrep after open failed \(SIGTERM\)/u],
    [{ status: null, error: new Error("ETIMEDOUT") }, /pgrep after open failed \(ETIMEDOUT\)/u],
  ] as const)
    expect(() => runHostedTerm({ hosted: true, afterOpen: [bad] })).toThrow(words)
  const later = runHostedTerm({ hosted: true, afterOpen: [{ status: 1 }, { status: 1 }] })
  expect(later.censusCalled).toBe(true)
  expect(later.calls.filter(({ file }) => file === "/usr/bin/pgrep")).toHaveLength(4)
  const keptMac = runHostedTerm({ hosted: false, runId: "" })
  expect(keptMac.censusCalled).toBe(true)
  expect(keptMac.calls).toEqual([])
  // Bad case: if the marker is missing in our child shell, both rows stay open (unavailable), never a No.
  const missingMarker = readTerminalChildEnvironment({}, MARKER, 12345, "/dev/ttys004")
  expect(missingMarker.termFeatures.status).toBe("unavailable")
  expect(missingMarker.programResumeToken.status).toBe("unavailable")
  const presentMarker = readTerminalChildEnvironment(
    { TERMINFO_TERM_FEATURES_LAUNCH: MARKER, TERMINFO_RUN_ID: MARKER },
    MARKER,
    12345,
    "/dev/ttys004",
  )
  expect(presentMarker.termFeatures).toMatchObject({ status: "measured", present: false })
  expect(presentMarker.programResumeToken).toMatchObject({ status: "measured", present: false })
  // iTerm2's launcher: pgrep immediately before its one open, which carries both variables; no plain open.
  const iterm = macos.split("<<'ITERM_STARTUP'\n")[1]!.split("\n          ITERM_STARTUP")[0]!
  const opens = iterm.match(/run\('open', '\/usr\/bin\/open', \[[^\]]*\]/gu) ?? []
  expect(opens).toEqual(["run('open', '/usr/bin/open', ['-a', bundle, ...marker, '--args', command]"])
  expect(iterm).toContain(
    "const marker = ['--env', `TERMINFO_TERM_FEATURES_LAUNCH=${runId}`, '--env', `TERMINFO_RUN_ID=${runId}`];",
  )
  const beforeOpen = iterm.slice(0, iterm.indexOf("run('open'")).trim().split("\n").slice(-5).join("\n")
  expect(beforeOpen).toContain("run('pgrep before open', '/usr/bin/pgrep', ['-x', 'iTerm2'])")

  const dir = mkdtempSync(join(tmpdir(), "tf-marker-"))
  try {
    const bin = join(dir, "bin")
    mkdirSync(bin)
    writeFileSync(
      join(bin, "node"),
      '#!/bin/bash\n[ "$3" = run-id ] && [ "$4" = /out/job-start.json ] || exit 2\n[ -n "$NODE_FAIL" ] && exit 1\necho 0123456789abcdef0123456789abcdef\n',
      { mode: 0o755 },
    )
    writeFileSync(
      join(bin, "pgrep"),
      '#!/bin/bash\n[ "$3" = "^/Applications/Ghostty.app/Contents/MacOS/" ] || exit 2\n[ -n "$RUNNING" ]\n',
      {
        mode: 0o755,
      },
    )
    const script = `${helper}\nterm_features_launch_env || exit 7\nprintf '%s\\n' "\${TERM_FEATURES_LAUNCH_ENV[@]}"`
    const run = (env: Record<string, string>) =>
      spawnSync("/bin/bash", ["-c", script], {
        encoding: "utf8",
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          APPARATUS: "/apparatus",
          OUT: "/out",
          APP_BUNDLE: "/Applications/Ghostty.app",
          ...env,
        },
      })
    const ok = run({})
    expect(ok.status, ok.stderr).toBe(0)
    expect(ok.stdout.trim().split("\n")).toEqual([
      "env",
      "-u",
      "TERM_FEATURES",
      // #38699: an inherited OSC 7577 token would read as the terminal's own export.
      "-u",
      "OSC7577_TOKEN",
      "TERMINFO_TERM_FEATURES_LAUNCH=0123456789abcdef0123456789abcdef",
      "TERMINFO_RUN_ID=0123456789abcdef0123456789abcdef",
    ])
    const noId = run({ NODE_FAIL: "1" })
    expect(noId.status).toBe(7)
    expect(noId.stderr).toMatch(/no receipt run id from \/out\/job-start\.json; launch refused/u)
    const reused = run({ RUNNING: "1" })
    expect(reused.status).toBe(7)
    expect(reused.stderr).toMatch(/already running; a reused process cannot carry this run's marker; launch refused/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// 30723 (@cto 505d8c89, 43d2e5ed): hosted Windows input is on by default since its keys-only route qualified (run
// 46158937517). The classic console needs a separate switch. The workflow passes the switch on and names no test;
// serve.test.ts proves that the collector refuses a selection that isn't on its own list.
test.each([
  { input: "false", app: "windows-terminal", expected: "0" },
  { input: "true", app: "windows-terminal", expected: "1" },
  { input: "true", app: "windows-terminal", optIn: "true", clipboard: "true", expected: "1" },
  { input: "true", app: "alacritty", optIn: "true", expected: "0" },
  { input: "true", app: "wezterm", clipboard: "true", expected: "0" },
  { input: "true", app: "conhost", expected: "0" },
  { input: "true", app: "conhost", optIn: "true", expected: "conhost" },
  { input: "false", app: "conhost", optIn: "true", expected: "0" },
  { input: "true", app: "conhost", clipboard: "true", expected: "conhost-clipboard" },
  { input: "true", app: "conhost", optIn: "true", clipboard: "true", expected: "conhost-clipboard" },
  { input: "false", app: "conhost", clipboard: "true", expected: "0" },
])(
  "Windows input $input on $app (keys $optIn, clipboard $clipboard) writes TERMINFO_WINDOWS_INPUT=$expected",
  ({ input, app, expected, optIn = "false", clipboard = "false" }) => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
    const declared = workflow.on.workflow_dispatch.inputs.windows_input
    expect(declared, "windows_input is a dispatch input").toBeDefined()
    expect(declared.type).toBe("boolean")
    expect(declared.default).toBe(false)
    const step = workflow.jobs["measure-windows"].steps.find((s: { id?: string }) => s.id === "collect")
    expect(step.env.WINDOWS_INPUT).toBe("${{ inputs.windows_input }}")
    expect(workflow.on.workflow_dispatch.inputs.conhost_input.default).toBe(false)
    expect(step.env.CONHOST_INPUT).toBe("${{ inputs.conhost_input }}")
    expect(workflow.on.workflow_dispatch.inputs.conhost_clipboard.default).toBe(false)
    expect(step.env.CONHOST_CLIPBOARD).toBe("${{ inputs.conhost_clipboard }}")
    const collect = step.run as string
    const select = collect.match(/WINDOWS_INPUT_FLAG=0\n[\s\S]*?(?=\n\s*PROBE_IDS_ARGS=)/)
    expect(select, "the collect step selects the Windows input flag").not.toBeNull()
    const run = spawnSync("bash", ["-c", `set -euo pipefail\n${select![0]}\nprintf %s "$WINDOWS_INPUT_FLAG"`], {
      env: {
        PATH: process.env.PATH ?? "",
        WINDOWS_INPUT: input,
        CONHOST_INPUT: optIn,
        CONHOST_CLIPBOARD: clipboard,
        APP_ID: app,
      },
      encoding: "utf8",
    })
    expect(run.stderr).toBe("")
    expect(run.stdout).toBe(expected)
    expect(collect).toContain('\\$env:TERMINFO_WINDOWS_INPUT = "$WINDOWS_INPUT_FLAG"')
  },
)

test("one script prepares Windows, right after the job's first sample and before the console opens", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-windows"].steps as { id?: string; if?: string; run?: string; shell?: string }[]
  const calls = steps.filter((step) => step.run?.includes('prepare-windows-console.ps1"'))
  expect(calls.map((step) => steps.indexOf(step))).toEqual([1])
  expect(calls[0]).toMatchObject({ shell: "powershell" })
  expect(calls[0]!.if).toBeUndefined()
  for (const given of [
    "-App $env:APP_ID",
    "-ProbeIds $env:PROBE_IDS",
    "-ConsoleInput ($env:CONHOST_INPUT",
    "-ConsoleClipboard ($env:CONHOST_CLIPBOARD",
  ]) {
    expect(calls[0]!.run).toContain(given)
  }
  // It runs before the checkout, so the first step has to fetch it.
  expect(steps[0]!.run).toMatch(/for source in [^;]*scripts\/prepare-windows-console\.ps1 /u)
  expect(steps.filter((step) => /user32|SystemParametersInfo|Clipboard\]/u.test(step.run ?? ""))).toEqual([])
})

test("the script does each thing only for the console tests that need it", () => {
  const script = readFileSync(join(root, "scripts/prepare-windows-console.ps1"), "utf8")
  expect(script).toMatch(/^[\n\x20-\x7e]*$/u)
  // PowerShell ends such a text only where its closing mark starts the line.
  expect(script.match(/@'$/gmu)).toHaveLength(3)
  expect(script.match(/^'@$/gmu)).toHaveLength(3)
  const clipAt = script.indexOf("\nif ($ConsoleClipboard) {")
  const blinkAt = script.indexOf("\nif ($ConsoleInput -and $tests -ccontains 'sgr.blink') {")
  const fontAt = script.indexOf("\nif ($env:GITHUB_ACTIONS -ceq 'true'")
  const [before, emptying, switching, fontSetup] = [
    script.slice(0, clipAt),
    script.slice(clipAt, blinkAt),
    script.slice(blinkAt, fontAt),
    script.slice(fontAt),
  ]
  expect(before).toContain("\nif ($App -cne 'conhost') { return }\n")
  expect(before).not.toContain("Win32")
  expect(emptying).toContain("::EmptyClipboard()")
  expect(emptying).not.toContain("0x1043")
  // Run 52842385276: .NET's own call left "DataObject" and "Ole Private Data" behind, and the collector refused them.
  expect(script).not.toMatch(/\]::(Clear|SetDataObject)\(/u)
  expect(switching).toContain("::Write(0x1043, 0, [IntPtr]1, 2)")
  expect(switching).not.toContain("EmptyClipboard")
  expect(switching).toContain("TERMINFO_ANIMATION_EFFECTS_FOUND=$(")
  // Piece 74 Part B: JetBrains Mono 2.304 installs only on GitHub-hosted Windows runners for the single ligatures row.
  expect(fontSetup).toContain("$env:RUNNER_ENVIRONMENT -ceq 'github-hosted'")
  expect(fontSetup).toContain("@($tests).Count -eq 1 -and @($tests)[0] -ceq 'extensions.font-ligatures'")
  expect(fontSetup).toContain("6f6376c6ed2960ea8a963cd7387ec9d76e3f629125bc33d1fdcd7eb7012f7bbf")
  expect(fontSetup).toContain("TERMINFO_LIGATURE_FONT_TTF=")
  expect(fontSetup).toContain("TERMINFO_LIGATURE_FONT_SHA256=")
  expect(fontSetup).toContain("$key $name before: $val")
  expect(fontSetup).toContain("'not set'")
  // Hardening (@dev/43): no silent registry reads and no unchecked WM_FONTCHANGE broadcast.
  expect(script).not.toContain("SilentlyContinue")
  expect(script).not.toContain("SendMessageTimeoutW")
  expect(fontSetup).toContain("Get-ChildItem -Path 'HKCU:\\Console'")
  expect(fontSetup).toContain("Get-ItemProperty -Path $key\n")
  const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
  const collect = (workflow.jobs["measure-windows"].steps as { id?: string; run?: string }[]).find(
    (s) => s.id === "collect",
  )!.run!
  expect(collect).toContain("TERMINFO_LIGATURE_FONT_TTF")
  expect(collect).toContain("TERMINFO_LIGATURE_FONT_SHA256")
})

test("WezTerm's zip is checked and hashed, but not handed over with every run", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/windows-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-windows"].steps as { id?: string; run?: string }[]
  const script = steps.map((step) => step.run ?? "").join("\n")
  const version = /WEZTERM_VERSION="([^"]+)"/u.exec(script)?.[1]
  const downloaded = /WEZTERM_ARCHIVE="([^"]+)"/u.exec(script)?.[1]?.replace("$WEZTERM_VERSION", version!)
  const hashed = /WIN_SOURCE_ARTIFACT="\$\(cygpath -w "([^"]*WezTerm[^"]*)"\)"/u.exec(script)?.[1]
  expect(downloaded).toMatch(/^\$RUNNER_TEMP\/[^/]+\.zip$/u)
  expect(hashed).toBe(downloaded)
})

// #30723 (@cpo/term, runs L, M, N and O): the key helper is still the collector's -- it compiles it inside the run's
// capture directory from the staged source, because a preset binary would skip the helper's pid and key-window proof --
// but no Accessibility row is. Every one of those four runs recorded `collector.inputAppGrant databases=[]` (the
// collector's write never landed) and `accessibility=true` before the app started, which is the app's own row written
// by the install step below. So the row lives there, before the launch, and the collector records that it writes none.
test("the hosted Mac job writes the app's Accessibility row before the app starts, and the collector writes none", () => {
  const source = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const workflow = parse(source)
  const steps = (workflow.jobs["measure-macos"] as { steps: { name?: string; run?: string }[] }).steps
  expect(steps.find((step) => step.name === "Build the macOS input helper")).toBeUndefined()
  const collect = steps.find((step) => step.name === "Launch, emit the receipt, and collect as the last mutating step")
  expect(collect?.run).toBeTruthy()
  // The measured terminal runs the collector, so a path exported into the job's environment would never reach it; the
  // export that used to be here was also what took Warp, Alacritty and WezTerm off their own key routes.
  expect(source).not.toContain("TERMINFO_DARWIN_INPUT_HELPER")
  expect(source).not.toContain("HELPER_PATH")
  expect(source, "the step that used to write the row is gone, not merely renamed").not.toContain(
    "--identifier dev.terminfo.owned-input-helper",
  )
  // The row is the install step's, and it names the measured app's bundle id in both databases, read back by name.
  const install = steps.find(
    (step) => step.name === "Grant Screen Recording to apps that are their own responsible process",
  )
  expect(install?.run, "the install step writes the app's Accessibility row").toContain(
    "a11y_row=\"'kTCCServiceAccessibility','$bundle_id',0,2,4,1,X'$csreq_hex'",
  )
  expect(install?.run).toContain(
    'grant_a11y sudo sqlite3 -cmd ".timeout 10000" "/Library/Application Support/com.apple.TCC/TCC.db"',
  )
  expect(install?.run).toContain("did not read back from")
  // The order is the evidence: the row is written before the launch step, not after it (run 51663893989).
  const order = steps.map((step) => step.name ?? "")
  expect(order.indexOf("Grant Screen Recording to apps that are their own responsible process")).toBeLessThan(
    order.indexOf("Launch, emit the receipt, and collect as the last mutating step"),
  )
  // And nothing in the collector pretends to write one: no row, no gate on the two runner variables, and one record
  // that says where the row comes from instead of naming a skip that never happened.
  const collector = readFileSync(join(root, "packages/terminfo.dev/src/darwin-input.ts"), "utf8")
  const serve = readFileSync(join(root, "packages/terminfo.dev/src/serve.ts"), "utf8")
  expect(collector).not.toContain("kTCCServiceAccessibility")
  expect(collector).not.toContain("grantHostedAppAccessibility")
  expect(serve).not.toContain("grantHostedAppAccessibility")
  expect(serve).toContain("the collector writes no Accessibility row")
  // The install step's own gate stays: a hosted run without both variables stops rather than skipping the row.
  expect(install?.run).toContain("github-hosted:true")
})

// #30723 (@cpo/term, 18:04Z): the text pin above passes for the broken form too, so this generates the collect
// command the way the step does — an unquoted heredoc in the job shell — and then starts it with an empty environment,
// which is what LaunchServices hands the app. Once with the job's values, once without: the first must arrive at the
// collector, the second must stay empty so an owned Mac writes no Accessibility row.
test.each([
  {
    label: "a hosted runner, through a LaunchServices launch",
    env: { RUNNER_ENVIRONMENT: "github-hosted", GITHUB_ACTIONS: "true" },
    seen: "runner=[github-hosted] actions=[true]",
  },
  {
    label: "a Mac that sets neither",
    env: { RUNNER_ENVIRONMENT: "", GITHUB_ACTIONS: "" },
    seen: "runner=[] actions=[]",
  },
])("the collect command carries the runner variables across an empty environment ($label)", ({ env, seen }) => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = (workflow.jobs["measure-macos"] as { steps: { name?: string; run?: string }[] }).steps
  const collect = steps.find((step) => step.name === "Launch, emit the receipt, and collect as the last mutating step")
  const forwarded = (collect?.run as string)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^export (RUNNER_ENVIRONMENT|GITHUB_ACTIONS)=/.test(line))
  expect(forwarded, "both variables are exported inside the generated command").toHaveLength(2)
  expect(
    forwarded.join("\n"),
    "neither is escaped: a backslash defers the lookup to the launch, where it is empty",
  ).not.toContain("\\$")
  const directory = mkdtempSync(join(tmpdir(), "terminfo-collect-env-"))
  const command = join(directory, "collect.command")
  // The step writes $COMMAND_PATH with an unquoted heredoc, so these lines are expanded here, in the job shell.
  const generator = [
    "set -euo pipefail",
    'cat > "$COMMAND" <<SCRIPT',
    "#!/bin/bash",
    ...forwarded,
    'printf "runner=[%s] actions=[%s]\\n" "$RUNNER_ENVIRONMENT" "$GITHUB_ACTIONS"',
    "SCRIPT",
  ].join("\n")
  const made = spawnSync("bash", ["-c", generator], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", COMMAND: command, ...env },
  })
  expect(made.status, made.stderr).toBe(0)
  const ran = spawnSync("bash", [command], { encoding: "utf8", env: {} })
  expect(ran.status, ran.stderr).toBe(0)
  expect(ran.stdout.trim()).toBe(seen)
})

/** Every name a Mac job writes into measurement-artifacts, however the step spells the folder. */
function uploadedNames(workflow: string): string[] {
  const names = new Set<string>()
  const clean = (name: string) => name.replace(/["'`{}]/g, "")
  for (const found of workflow.matchAll(/(?:\$OUT|\$\{OUT\}|measurement-artifacts)\/([\w.$*{}-]+(?:\/[\w.$*{}-]+)*)/g))
    names.add(clean(found[1]!))
  for (const found of workflow.matchAll(/\bjoin\(\s*(?:out|process\.env\.OUT)!?\s*,\s*(["'`][^"'`]+["'`])/g))
    names.add(clean(found[1]!))
  for (const found of workflow.matchAll(/\bout \+ "\/(?:" \+ (\w+) \+ ")?([\w.-]+)"/g))
    names.add(found[1] ? "$" + found[1] + found[2] : found[2]!)
  return [...names].sort()
}

// The whole folder goes to GitHub with every run. Twice a file got in that nobody meant to upload (#34529).
test("a Mac job writes only files we mean to upload into measurement-artifacts", () => {
  const workflow = readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8")
  const meant = JSON.parse(readFileSync(join(root, "scripts/mac-uploaded-files.json"), "utf8")) as string[]
  expect(
    uploadedNames(workflow).filter((name) => !meant.includes(name)),
    "These would be uploaded to GitHub. Write them outside $OUT, or add them to scripts/mac-uploaded-files.json.",
  ).toEqual([])
  expect(uploadedNames('unzip x -d "$OUT/reference-fonts"; copyFileSync(a, join(out, "x.ttf"))')).toEqual([
    "reference-fonts",
    "x.ttf",
  ])
})

// @failure iTerm2 debug-log pre-session deletes a pre-existing /tmp/debuglog.txt, ignores sender status/timeout,
//   or lets the main run start with StartDebugLoggingAutomatically still set or in doubt (@dev/43 repair 1).
// @consumer .github/workflows/macos-measurement.yml collect step -> iterm2-parser-log.ts --extract.
test.each([
  {
    name: "pre-existing /tmp/debuglog.txt stops immediately without deleting it or touching defaults",
    preExistingLog: true,
    wantExit: 1,
    wantLogSurvives: true,
    wantSettingGone: true,
    wantStderr: /already exists/u,
  },
  {
    name: "non-zero sender status in .done fails and still removes setting + own log",
    senderExit: 7,
    wantExit: 1,
    wantLogSurvives: false,
    wantSettingGone: true,
    wantStderr: /exited with status 7/u,
  },
  {
    name: "sender timeout (no .done) fails and still removes setting + own log",
    senderTimeout: true,
    wantExit: 1,
    wantLogSurvives: false,
    wantSettingGone: true,
    wantStderr: /timed out/u,
  },
  {
    name: "setting still present on readback after delete fails and stops before main run",
    stuckSetting: true,
    wantExit: 1,
    wantLogSurvives: false,
    wantSettingGone: false,
    wantStderr: /still set/u,
  },
  {
    name: "ambiguous defaults readback (in doubt) fails and stops before main run",
    ambiguousReadback: true,
    wantExit: 1,
    wantLogSurvives: false,
    wantSettingGone: true,
    wantStderr: /readback in doubt/u,
  },
  {
    name: "clean pre-session extracts only fenced JSON, deletes own raw log, and clears setting",
    wantExit: 0,
    wantLogSurvives: false,
    wantSettingGone: true,
  },
] as const)(
  "iTerm2 debug-log workflow pre-session (@dev/43 repair 1): $name",
  ({
    preExistingLog = false,
    senderExit = 0,
    senderTimeout = false,
    stuckSetting = false,
    ambiguousReadback = false,
    wantExit,
    wantLogSurvives,
    wantSettingGone,
    wantStderr,
  }) => {
    const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
    const collect: string = workflow.jobs["measure-macos"].steps.find(
      (step: { id?: string }) => step.id === "collect",
    ).run
    const startIdx = collect.indexOf('if [ "${#ITERM2_DEBUG_LOG_CMDS[@]}" -gt 0 ]; then')
    const endIdx = collect.indexOf('if node - "$APP_BUNDLE"', startIdx)
    expect(startIdx).toBeGreaterThan(-1)
    expect(endIdx).toBeGreaterThan(startIdx)
    const preBlock = collect.slice(startIdx, endIdx)

    const dir = mkdtempSync(join(tmpdir(), "terminfo-iterm2-pre-"))
    try {
      const fakeBin = join(dir, "bin")
      const outDir = join(dir, "out")
      const appBundle = join(dir, "iTerm.app")
      const debugLog = join(dir, "debuglog.txt")
      const stateFile = join(dir, "setting.state")
      mkdirSync(fakeBin, { recursive: true })
      mkdirSync(outDir, { recursive: true })
      mkdirSync(join(appBundle, "Contents", "MacOS"), { recursive: true })
      writeFileSync(join(appBundle, "Contents", "MacOS", "iTerm2"), "fixture-binary")
      if (preExistingLog) writeFileSync(debugLog, "PRE_EXISTING_PRIVATE_CONTENT")

      // Fake macOS tools so the REAL workflow shell block runs unmodified except binary/tmp paths and sleep 1.
      const writeExec = (name: string, body: string) => {
        const p = join(fakeBin, name)
        writeFileSync(p, `#!/bin/bash\n${body}\n`, { mode: 0o755 })
      }
      writeExec(
        "defaults",
        `
if [ "$1" = "write" ] && [ "$3" = "StartDebugLoggingAutomatically" ]; then
  echo "1" > "${stateFile}"
  exit 0
fi
if [ "$1" = "write" ] && [ "$3" = "SUEnableAutomaticChecks" ]; then
  [ "$5" = "false" ] && echo "0" > "${stateFile}.updates"
  exit 0
fi
if [ "$1" = "read" ] && [ "$3" = "SUEnableAutomaticChecks" ]; then
  cat "${stateFile}.updates"
  exit
fi
if [ "$1" = "write" ]; then exit 0; fi
if [ "$1" = "delete" ] && [ "$3" = "StartDebugLoggingAutomatically" ]; then
  if [ "${stuckSetting ? "1" : "0"}" = "1" ]; then exit 0; fi
  rm -f "${stateFile}"
  exit 0
fi
if [ "$1" = "read" ] && [ "$3" = "StartDebugLoggingAutomatically" ]; then
  if [ -f "${stateFile}" ]; then
    cat "${stateFile}"
    exit 0
  fi
  if [ "${ambiguousReadback ? "1" : "0"}" = "1" ]; then
    echo "cfprefsd error" >&2
    exit 1
  fi
  echo "The domain/default pair of (com.googlecode.iterm2, StartDebugLoggingAutomatically) does not exist" >&2
  exit 1
fi
exit 0`,
      )
      writeExec("shasum", 'echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  $3"')
      writeExec("pgrep", "exit 1")
      writeExec("osascript", "exit 0")
      writeExec(
        "open",
        `
echo "iTerm2 version: 3.7.10" > "${debugLog}"
if [ "${senderTimeout ? "1" : "0"}" = "1" ]; then
  exit 0
fi
cat > "${outDir}/iterm2-debug-log-plan.json" <<'PLAN'
{"nonce":"n1","logSwitch":"StartDebugLoggingAutomatically","known":{"body":"4;200;rgb:11/22/33","belPayload":"200;rgb:11/22/33","stPayload":"200;rgb:44/55/66","belEffect":true,"stEffect":true},"unknownSlot":{"body":"61111;u","belStart":"fs1","belEnd":"fe1","stStart":"fs2","stEnd":"fe2"},"startFence":"start-f","finalFence":"end-f","slots":[]}
PLAN
printf '%s\n' "${senderExit}" > "${outDir}/iterm2-debug-log-send.done"
exit 0`,
      )

      const rewritten = preBlock
        .replaceAll("/usr/bin/defaults", join(fakeBin, "defaults"))
        .replaceAll("/usr/bin/open", join(fakeBin, "open"))
        .replaceAll("/usr/bin/osascript", join(fakeBin, "osascript"))
        .replaceAll("/usr/bin/pgrep", join(fakeBin, "pgrep"))
        .replaceAll("shasum -a 256", `${join(fakeBin, "shasum")} -a 256`)
        .replaceAll("/tmp/debuglog.txt", debugLog)
        .replaceAll("sleep 1", "true")

      const script = [
        "set -euo pipefail",
        `OUT=${JSON.stringify(outDir)}`,
        `APP_BUNDLE=${JSON.stringify(appBundle)}`,
        `BUN_DIR=${JSON.stringify(dirname(process.execPath))}`,
        `NODE_DIR=${JSON.stringify(dirname(process.execPath))}`,
        `COLLECTOR_BUN=${JSON.stringify(process.execPath)}`,
        `GITHUB_WORKSPACE=${JSON.stringify(root)}`,
        'TERM_FEATURES_RUN_ID="0123456789abcdef0123456789abcdef"',
        'ITERM2_DEBUG_LOG_CMDS=("176;terminfo-test")',
        rewritten,
      ].join("\n")

      const res = spawnSync("bash", ["-c", script], { encoding: "utf8" })
      expect(res.status, res.stderr).toBe(wantExit)
      if (wantStderr) expect(res.stderr).toMatch(wantStderr)
      expect(existsSync(debugLog)).toBe(wantLogSurvives)
      if (wantLogSurvives) {
        expect(readFileSync(debugLog, "utf8")).toBe("PRE_EXISTING_PRIVATE_CONTENT")
      }
      expect(existsSync(stateFile)).toBe(!wantSettingGone)
      if (wantExit === 0) {
        expect(existsSync(join(outDir, "iterm2-parser-log.json"))).toBe(true)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

// #34529 Piece 62: Warp's RUST_LOG=warp_terminal::model::ansi=debug switch is gated strictly on Warp runs
// selecting a WARP_DEBUG_LOG_PROBES row, redirects Warp's stderr outside $OUT, and removes it on EXIT.
test("macos-measurement.yml gates Warp ANSI debug logging strictly and keeps its raw stderr file outside $OUT", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as { name?: string; run?: string }[]
  const collect = steps.find(
    (step) => step.name === "Launch, emit the receipt, and collect as the last mutating step",
  )!.run!

  const setupStart = collect.indexOf("# #34529 Piece 62: enable Warp's own ANSI debug log")
  const setupEnd = collect.indexOf('cat > "$COMMAND_PATH" <<SCRIPT', setupStart)
  expect(setupStart).toBeGreaterThan(-1)
  expect(setupEnd).toBeGreaterThan(setupStart)
  const setupBlock = collect.slice(setupStart, setupEnd)
  // One EXIT trap for the whole step: a second would replace the one that fails a stopped run and prints its logs.
  expect(collect.match(/^trap .*/gm)).toEqual(["trap '"])
  const trapStart = collect.indexOf("trap '")
  const trapBlock = collect.slice(trapStart, collect.indexOf("' EXIT", trapStart) + "' EXIT".length)

  const dir = mkdtempSync(join(tmpdir(), "terminfo-warp-wf-test-"))
  const outDir = join(dir, "out")
  mkdirSync(outDir, { recursive: true })
  try {
    const runSetup = (appId: string, probeIds: string, ending = "collected=yes", exit = 0) => {
      const script = [
        "set -euo pipefail",
        `cd ${JSON.stringify(root)}`,
        `TMPDIR=${JSON.stringify(dir)}`,
        `OUT=${JSON.stringify(outDir)}`,
        trapBlock,
        `APP_ID=${JSON.stringify(appId)}`,
        `PROBE_IDS=${JSON.stringify(probeIds)}`,
        setupBlock,
        'printf "SWITCH=%s\\nDIR=%s\\nPATH=%s\\n" "$WARP_LOG_SWITCH" "$WARP_RAW_LOG_DIR" "$WARP_RAW_LOG_PATH"',
        'if [ -n "$WARP_RAW_LOG_PATH" ]; then printf "secret-raw-log\\n" > "$WARP_RAW_LOG_PATH"; fi',
        ending,
      ].join("\n")
      const res = spawnSync("bash", ["-c", script], { encoding: "utf8" })
      expect(res.status, res.stderr).toBe(exit)
      expect(res.stdout + res.stderr).not.toContain("secret-raw-log")
      const fields = Object.fromEntries(
        res.stdout
          .trim()
          .split("\n")
          .map((line) => {
            const idx = line.indexOf("=")
            return [line.slice(0, idx), line.slice(idx + 1)]
          }),
      )
      return { ...fields, stderr: res.stderr } as { SWITCH: string; DIR: string; PATH: string; stderr: string }
    }

    // Enabled for Warp with a Piece 62 row (or Piece 95 OSC 5522); raw path is outside $OUT and removed by the EXIT trap.
    for (const id of ["extensions.osc133-c", "extensions.osc5522-clipboard"] as const) {
      const enabled = runSetup("warp", JSON.stringify([id]))
      expect(enabled.SWITCH, id).toBe("RUST_LOG=warp_terminal::model::ansi=debug")
      expect(enabled.PATH, id).toMatch(/warp-stderr\.log$/)
      expect(enabled.PATH.startsWith(outDir), id).toBe(false)
      expect(existsSync(enabled.PATH), id).toBe(false)
      expect(existsSync(enabled.DIR), id).toBe(false)
    }

    // A run that stops before it collected still fails, and leaves no raw log either.
    const stopped = runSetup("warp", JSON.stringify(["extensions.osc133-c"]), "exit 0", 1)
    expect(existsSync(stopped.PATH)).toBe(false)
    expect(existsSync(stopped.DIR)).toBe(false)

    // A log that can't be removed fails the step even after a finished collection, and its path is printed nowhere.
    const left = runSetup(
      "warp",
      JSON.stringify(["extensions.osc133-c"]),
      'touch "$WARP_RAW_LOG_DIR/other"; collected=yes',
      1,
    )
    expect(left.stderr).toContain("The private debug log could not be removed")
    expect(left.stderr).not.toContain(left.DIR)

    // The log's place can't be set up: the step stops with fixed words, without the system's own message and its path.
    const nowhere = spawnSync(
      "bash",
      [
        "-c",
        [
          "set -euo pipefail",
          `cd ${JSON.stringify(root)}`,
          `TMPDIR=${JSON.stringify(join(dir, "missing"))}`,
          "APP_ID=warp",
          `PROBE_IDS='["extensions.osc133-c"]'`,
          setupBlock,
          "echo went-on",
        ].join("\n"),
      ],
      { encoding: "utf8" },
    )
    expect([nowhere.status, nowhere.stdout, nowhere.stderr.trim()]).toEqual([
      1,
      "",
      "The private debug log could not be set up",
    ])

    // Nor can the launcher print it: opening the file fails with fixed words too.
    const opening = collect.slice(
      collect.indexOf("let rawLogFd;"),
      collect.indexOf("child = spawn(", collect.indexOf("let rawLogFd;")),
    )
    const refused = spawnSync(
      "bun",
      [
        "--eval",
        `const { openSync } = require("node:fs"); const warpRawLogPath = ${JSON.stringify(join(dir, "missing", "warp-stderr.log"))}; ${opening.slice(0, opening.lastIndexOf("try {"))}`,
      ],
      { encoding: "utf8" },
    )
    expect([refused.status, refused.stderr.trim()]).toEqual([1, "The private debug log could not be opened"])

    // Disabled for Warp on OSC 7, unrelated rows, full suite, and other apps.
    for (const [appId, ids] of [
      ["warp", JSON.stringify(["extensions.osc7-cwd"])],
      ["warp", JSON.stringify(["sgr.bold"])],
      ["warp", "null"],
      ["iterm2", JSON.stringify(["extensions.osc133-c"])],
    ] as const) {
      const disabled = runSetup(appId, ids)
      expect(disabled.SWITCH, `${appId} ${ids}`).toBe("")
      expect(disabled.PATH, `${appId} ${ids}`).toBe("")
    }

    // Verify HOSTED_WARP_START redirects stderr to rawLogFd (never inherit / $OUT/launcher.log) when enabled.
    expect(collect).toContain('stdio: ["ignore", "ignore", rawLogFd]')
    expect(collect).toContain('RUST_LOG: "warp_terminal::model::ansi=debug"')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// #34529 Piece 129: Alacritty's `-vv` + `ALACRITTY_EXTRA_LOG_TARGETS=vte` switch is gated strictly on Alacritty
// macOS runs selecting an ALACRITTY_MACOS_DEBUG_LOG_PROBES row, redirects raw stdout outside $OUT, and removes it on EXIT.
test("macos-measurement.yml gates Alacritty VTE debug logging strictly and keeps its raw stdout file outside $OUT", () => {
  const workflow = parse(readFileSync(join(root, ".github/workflows/macos-measurement.yml"), "utf8"))
  const steps = workflow.jobs["measure-macos"].steps as { name?: string; run?: string }[]
  const collect = steps.find(
    (step) => step.name === "Launch, emit the receipt, and collect as the last mutating step",
  )!.run!

  const setupStart = collect.indexOf("# #34529 Piece 129: enable Alacritty's own VTE debug log")
  const setupEnd = collect.indexOf('cat > "$COMMAND_PATH" <<SCRIPT', setupStart)
  expect(setupStart).toBeGreaterThan(-1)
  expect(setupEnd).toBeGreaterThan(setupStart)
  const setupBlock = collect.slice(setupStart, setupEnd)
  expect(collect.match(/^trap .*/gm)).toEqual(["trap '"])
  const trapStart = collect.indexOf("trap '")
  const trapBlock = collect.slice(trapStart, collect.indexOf("' EXIT", trapStart) + "' EXIT".length)

  const dir = mkdtempSync(join(tmpdir(), "terminfo-alacritty-wf-test-"))
  const outDir = join(dir, "out")
  mkdirSync(outDir, { recursive: true })
  try {
    const runSetup = (appId: string, probeIds: string, ending = "collected=yes", exit = 0) => {
      const script = [
        "set -euo pipefail",
        `cd ${JSON.stringify(root)}`,
        `TMPDIR=${JSON.stringify(dir)}`,
        `OUT=${JSON.stringify(outDir)}`,
        trapBlock,
        `APP_ID=${JSON.stringify(appId)}`,
        `PROBE_IDS=${JSON.stringify(probeIds)}`,
        setupBlock,
        'printf "SWITCH=%s\\nDIR=%s\\nTMP=%s\\nPATH=%s\\n" "$ALACRITTY_LOG_SWITCH" "$ALACRITTY_RAW_LOG_DIR" "$ALACRITTY_RAW_TMPDIR" "$ALACRITTY_RAW_LOG_PATH"',
        'if [ -n "$ALACRITTY_RAW_LOG_PATH" ]; then printf "secret-alacritty-raw-log\\n" > "$ALACRITTY_RAW_LOG_PATH"; fi',
        ending,
      ].join("\n")
      const res = spawnSync("bash", ["-c", script], { encoding: "utf8" })
      expect(res.status, res.stderr).toBe(exit)
      expect(res.stdout + res.stderr).not.toContain("secret-alacritty-raw-log")
      const fields = Object.fromEntries(
        res.stdout
          .trim()
          .split("\n")
          .map((line) => {
            const idx = line.indexOf("=")
            return [line.slice(0, idx), line.slice(idx + 1)]
          }),
      )
      return { ...fields, stderr: res.stderr } as {
        SWITCH: string
        DIR: string
        TMP: string
        PATH: string
        stderr: string
      }
    }

    // Foreign Alacritty-*.log in the shared TMPDIR must survive; our own Alacritty-<pid>.log in the private tmpdir is removed.
    const foreignLog = join(dir, "Alacritty-99999.log")
    writeFileSync(foreignLog, "foreign-alacritty-log\n", "utf8")

    for (const id of [
      "extensions.osc113-reset-pointer-fg",
      "extensions.osc114-reset-pointer-bg",
      "extensions.osc117-reset-highlight-bg",
      "extensions.osc119-reset-highlight-fg",
    ] as const) {
      const enabled = runSetup(
        "alacritty",
        JSON.stringify([id]),
        'ALACRITTY_PID=4242; printf "own-extra-log\\n" > "$ALACRITTY_RAW_TMPDIR/Alacritty-4242.log"; collected=yes',
      )
      expect(enabled.SWITCH, id).toBe("-vv ALACRITTY_EXTRA_LOG_TARGETS=vte")
      expect(enabled.PATH, id).toMatch(/alacritty-stdout\.log$/)
      expect(enabled.TMP, id).toBe(`${enabled.DIR}/tmp`)
      expect(enabled.PATH.startsWith(outDir), id).toBe(false)
      expect(existsSync(enabled.PATH), id).toBe(false)
      expect(existsSync(enabled.TMP), id).toBe(false)
      expect(existsSync(enabled.DIR), id).toBe(false)
      expect(existsSync(foreignLog), id).toBe(true)
    }

    // Stopped run still fails and leaves no raw log.
    const stopped = runSetup("alacritty", JSON.stringify(["extensions.osc113-reset-pointer-fg"]), "exit 0", 1)
    expect(existsSync(stopped.PATH)).toBe(false)
    expect(existsSync(stopped.DIR)).toBe(false)
    expect(existsSync(foreignLog)).toBe(true)

    // Left-behind file fails the step even after collection, without printing the path.
    const left = runSetup(
      "alacritty",
      JSON.stringify(["extensions.osc113-reset-pointer-fg"]),
      'touch "$ALACRITTY_RAW_LOG_DIR/other"; collected=yes',
      1,
    )
    expect(left.stderr).toContain("The private debug log could not be removed")
    expect(left.stderr).not.toContain(left.DIR)

    // A second file of ours inside ALACRITTY_RAW_TMPDIR that cannot be removed fails the step without printing the path.
    const stuckSecond = runSetup(
      "alacritty",
      JSON.stringify(["extensions.osc113-reset-pointer-fg"]),
      'ALACRITTY_PID=4242; mkdir "$ALACRITTY_RAW_TMPDIR/Alacritty-4242.log"; collected=yes',
      1,
    )
    expect(stuckSecond.stderr).toContain("The private debug log could not be removed")
    expect(stuckSecond.stderr).not.toContain(stuckSecond.DIR)
    expect(stuckSecond.stderr).not.toContain(stuckSecond.TMP)
    expect(existsSync(foreignLog)).toBe(true)

    // Setup failure stops with fixed words and no path/system text.
    const nowhere = spawnSync(
      "bash",
      [
        "-c",
        [
          "set -euo pipefail",
          `cd ${JSON.stringify(root)}`,
          `TMPDIR=${JSON.stringify(join(dir, "missing"))}`,
          "APP_ID=alacritty",
          `PROBE_IDS='["extensions.osc113-reset-pointer-fg"]'`,
          setupBlock,
          "echo went-on",
        ].join("\n"),
      ],
      { encoding: "utf8" },
    )
    expect([nowhere.status, nowhere.stdout, nowhere.stderr.trim()]).toEqual([
      1,
      "",
      "The private debug log could not be set up",
    ])

    // Disabled for unrelated Alacritty rows, full suite, and other apps.
    for (const [appId, ids] of [
      ["alacritty", JSON.stringify(["extensions.osc8"])],
      ["alacritty", JSON.stringify(["extensions.osc104-reset-palette"])],
      ["alacritty", "null"],
      ["ghostty", JSON.stringify(["extensions.osc113-reset-pointer-fg"])],
      ["warp", JSON.stringify(["extensions.osc113-reset-pointer-fg"])],
    ] as const) {
      const disabled = runSetup(appId, ids)
      expect(disabled.SWITCH, `${appId} ${ids}`).toBe("")
      expect(disabled.PATH, `${appId} ${ids}`).toBe("")
    }

    // Verify alacritty launch arm passes per-run TMPDIR + -vv + ALACRITTY_EXTRA_LOG_TARGETS=vte, records ALACRITTY_PID,
    // restores outer TMPDIR in COMMAND_PATH ONLY when ALACRITTY_RAW_TMPDIR is set, and never globs Alacritty-*.log.
    expect(collect).not.toContain('\nexport TMPDIR="${TMPDIR:-/tmp}"\n')
    expect(collect).toContain('ALACRITTY_TMPDIR_LINE="$(printf \'export TMPDIR="%s"\\nx\' "${TMPDIR:-/tmp}")"')
    expect(collect).toContain("${ALACRITTY_TMPDIR_LINE}export TERMINFO_DISPOSABLE_RECEIPT=")
    expect(collect).toContain('APP_ARGV=("$APP_BUNDLE/Contents/MacOS/alacritty" -vv -o window.padding.x=1')
    expect(collect).toContain(
      'env TMPDIR="$ALACRITTY_RAW_TMPDIR" ALACRITTY_EXTRA_LOG_TARGETS=vte "${TERM_FEATURES_LAUNCH_ENV[@]}" "${APP_ARGV[@]}" > "$ALACRITTY_RAW_LOG_PATH" 2>&1 &',
    )
    expect(collect).toContain("ALACRITTY_PID=$!")
    expect(collect).not.toContain("Alacritty-*.log")

    // Command file for any other app (or Alacritty without debug-log rows) is byte-for-byte identical to before
    // (zero export TMPDIR line), while Alacritty with debug-log rows restores the outer TMPDIR.
    const cmdStart = collect.indexOf('cat > "$COMMAND_PATH" <<SCRIPT')
    const cmdEnd = collect.indexOf("\nSCRIPT\n", cmdStart)
    expect(cmdStart).toBeGreaterThan(-1)
    expect(cmdEnd).toBeGreaterThan(cmdStart)
    const cmdProducer = collect.slice(cmdStart, cmdEnd + "\nSCRIPT\n".length)
    const renderCommand = (appId: string, probeIds: string) => {
      const cmdFile = join(dir, `cmd-${appId}-${probeIds.length}.command`)
      const script = [
        "set -euo pipefail",
        `cd ${JSON.stringify(root)}`,
        `APP_ID=${JSON.stringify(appId)}`,
        `PROBE_IDS=${JSON.stringify(probeIds)}`,
        `COMMAND_PATH=${JSON.stringify(cmdFile)}`,
        `OUT=${JSON.stringify(outDir)}`,
        'TARGET_VERSION_EXPORT=""',
        'BUN_DIR="/stub/bun"',
        'NODE_DIR="/stub/node"',
        'CAPTURE_RUN_ID="run-1"',
        'SETTING_STORE=""',
        'PROBE_IDS_ARGS=""',
        'COLLECTOR_BUN="/stub/bun"',
        'COLLECTOR="/stub/collector.mjs"',
        'WARP_RAW_LOG_PATH=""',
        'WARP_LOG_SWITCH=""',
        setupBlock,
        cmdProducer,
        'if [ -n "${ALACRITTY_RAW_LOG_DIR:-}" ]; then rm -rf "$ALACRITTY_RAW_LOG_DIR"; fi',
      ].join("\n")
      const res = spawnSync("bash", ["-c", script], {
        encoding: "utf8",
        env: { ...process.env, TMPDIR: dir },
      })
      expect(res.status, res.stderr).toBe(0)
      return readFileSync(cmdFile, "utf8")
    }
    const warpCmd = renderCommand("warp", JSON.stringify(["editing.decsace"]))
    const alacrittyPlainCmd = renderCommand("alacritty", JSON.stringify(["cursor.position-report"]))
    const alacrittyLogCmd = renderCommand("alacritty", JSON.stringify(["extensions.osc113-reset-pointer-fg"]))
    expect(warpCmd).not.toContain("export TMPDIR=")
    expect(alacrittyPlainCmd).toBe(warpCmd)
    expect(alacrittyLogCmd).toContain(
      `export PATH="/stub/bun:/stub/node:/usr/local/bin:/opt/homebrew/bin:$PATH"\nexport TMPDIR="${dir}"\nexport TERMINFO_DISPOSABLE_RECEIPT=`,
    )
    // Removing the single Alacritty TMPDIR line and Alacritty-only env values leaves warpCmd byte-for-byte identical.
    const expectedWarpFromBase = warpCmd.replace(
      'export PATH="/stub/bun:/stub/node:/usr/local/bin:/opt/homebrew/bin:$PATH"\nexport TERMINFO_DISPOSABLE_RECEIPT=',
      'export PATH="/stub/bun:/stub/node:/usr/local/bin:/opt/homebrew/bin:$PATH"\nexport TERMINFO_DISPOSABLE_RECEIPT=',
    )
    expect(warpCmd).toBe(expectedWarpFromBase)
    expect(warpCmd).toContain(
      'export PATH="/stub/bun:/stub/node:/usr/local/bin:/opt/homebrew/bin:$PATH"\nexport TERMINFO_DISPOSABLE_RECEIPT=',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
