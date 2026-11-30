/**
 * @failure A Darwin process-backed arm grants ownership without the shared process proof, or a claim
 * from another run, PID, environment or parent chain is authorized instead of refused by name.
 * @level l1
 * @consumer createOwnedTerminal process arm used by collectProbeRun for kitty and cli-process.
 * @testonly none
 * @reach fs-walk <fixture-only: checks raw stdout artifacts in an isolated temporary capture directory>
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, expect, test } from "vitest"
import type { ProbeResult, Observation, ProbeAssertion } from "@terminfo/probe-defs"
import { createOwnedTerminal, parseProcessOwnerAssertion, parseTerminalAppOwner } from "./owned-terminal.ts"
import type { TerminalTextRead } from "./darwin-terminal-text.ts"

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
const launchRunId = "c".repeat(32)
const captureRunId = "d".repeat(32)
const directories: string[] = []

// #31400: direct-app fixtures keep one TTY and cannot expose a mux owner's outer/pane split.
// Replay retained r13b/r14 process outputs through the real factory, rebinding the collector PID.
// The tmux fixture explicitly marks synthetic kernel answers: r13b predates that reader. Neither
// source check qualifies a native Mac capture or proves the historical binary bytes.
test.each([
  // The retired live Screen arm must never mint a fresh ownership proof; retained records have their parser tests.
  ["screen", "removed"],
  ["tmux", "valid"],
  ["tmux", "changed-birth"],
  ["tmux", "missing-tty"],
  ["tmux", "wrong-client-tty"],
  ["tmux", "wrong-pane-tty"],
  ["screen", "preflight"],
])("%s owner produces measured mux attachment: %s", (mux, fault) => {
  const specimen = JSON.parse(
    readFileSync(join(import.meta.dirname, `fixtures/darwin-${mux}-process.json`), "utf8"),
  ) as { rows: [{ tty: string }, ...unknown[]] }
  const result = spawnSync(
    process.execPath,
    [
      "-e",
      String.raw`
    import {mock} from "bun:test"
    import assert from "node:assert/strict"
    import {EventEmitter} from "node:events"
    import {createHash} from "node:crypto"
    const f=${JSON.stringify(specimen)},fault=${JSON.stringify(fault)},mux=${JSON.stringify(mux)}
    Object.defineProperty(process,"platform",{value:"darwin"})
    process.env.TERMINFO_RUN_ID=f.launchRunId
    const preflightOnly=fault==="preflight"
    const originalCollector=(preflightOnly?f.rows.at(-1):f.rows[0]).pid,self=process.pid
    const rows=f.rows.map(r=>({...r,pid:r.pid===originalCollector?self:r.pid}))
    const byPid=new Map(rows.map(r=>[r.pid,r]))
    const raw=(value)=>String(value).replaceAll(String(originalCollector),String(self))
    const count=mux==="screen"?7:5
    const pane=preflightOnly?f.rows.at(-1):f.rows[0],shell=f.rows[count-3],owner=f.rows[count-1],client=f.rows[mux==="screen"?3:5]
    const configArgv=f.rows[mux==="screen"?3:1].raw.command.stdout.trim().split(/\s+/)
    const config=configArgv[configArgv.indexOf(mux==="screen"?"-c":"-f")+1]
    const marker={flag:"--config-file",value:owner.raw.command.stdout.trim().split(/\s+/).find(s=>s.startsWith("--config-file=")).slice("--config-file=".length)}
    const preflight=f.rows.at(-1)
    const digest=s=>createHash("sha256").update(s).digest("hex")
    const launch=JSON.stringify({launchRunId:f.launchRunId,executablePath:owner.kernelExecutable,marker,
      outerTerminal:{pid:owner.pid,startedAtEpochSeconds:owner.startedAtEpochSeconds},bootId:f.boot.value,
      identityFile:{path:"/fixture/identity",sha256:digest("identity")},runFileSha256:digest("run file"),
      autoUpdate:{key:"SUEnableAutomaticChecks",value:"0",plistPath:"/fixture/preferences",plistSha256:digest("preferences")}})
    const reads=[];const births=new Map()
    const ps=args=>{
      const pid=Number(args[args.indexOf("-p")+1]),r=byPid.get(pid)
      if(!r)throw Error("Unmeasured process "+pid)
      const field=args[args.indexOf("-o")+1]
      if(field==="tty=")return (r.tty??"??")+"\n"
      if(field==="ppid=")return String(r.ppid)+"\n"
      if(field==="pid=")return r.pid+" "+r.ppid+" "+r.comm+"\n"
      if(field==="lstart="){
        const n=(births.get(pid)??0)+1;births.set(pid,n)
        if(fault==="changed-birth"&&pid===self&&n>1)return "Thu Oct 22 19:44:18 2026\n"
        return r.raw.lstartBefore.stdout
      }
      if(field==="pid=,ppid=,uid=,ruid=,tty=")return raw(r.raw.ids.stdout)
      if(field==="comm="||field==="command=")return r.raw[field==="comm="?"comm":"command"].stdout
      throw Error("Unmeasured ps request "+args.join(" "))
    }
    const realFs=await import("node:fs"),realCp=await import("node:child_process"),realTty=await import("node:tty")
    const realOpenSync=realFs.openSync,realCloseSync=realFs.closeSync
    const dev=(r,big)=>({dev:big?7n:7,rdev:big?BigInt(r):r,ino:big?11n:11,isCharacterDevice:()=>true,isSocket:()=>true})
    mock.module("node:fs",()=>({...realFs,realpathSync:p=>p,
      openSync:(p,...a)=>p==="/dev/fd/1"?900:realOpenSync(p,...a),
      closeSync:fd=>fd===900?undefined:realCloseSync(fd),
      fstatSync:()=>dev(pane.ttyRdev,true),statSync:(p,o)=>{
        // The wrong query TTY is measured as a different device, not an absent fixture answer.
        if(p==="/dev/ttys999"&&(fault==="wrong-client-tty"||fault==="wrong-pane-tty"))return dev(Math.max(...rows.map(r=>r.ttyRdev??0))+1,o?.bigint)
        if(String(p).startsWith("/dev/")){const r=rows.find(r=>"/dev/"+r.tty===p);if(!r)throw Error("Unmeasured TTY device "+p);return dev(r.ttyRdev,o?.bigint)}
        return dev(pane.ttyRdev,o?.bigint)
      },
      readFileSync:(p,...a)=>p===f.binary.path?Buffer.from("screen-fixture-binary"):p===config?Buffer.from(""):realFs.readFileSync(p,...a)}))
    mock.module("node:tty",()=>({...realTty,isatty:()=>true}))
    mock.module("./packages/terminfo.dev/src/darwin-kernel-exec.ts",()=>({kernelExecPath:pid=>{
      const r=byPid.get(pid);if(!r)throw Error("Unmeasured kernel pid "+pid)
      return {path:r.kernelExecutable,reader:r.kernelExecutableReader,error:r.kernelExecutableError,attempts:r.kernelExecutableAttempts}
    }}))
    const command=(binary,args,options)=>{
      reads.push({binary,args,env:options?.env})
      if(binary==="/bin/ps")return {status:0,stdout:ps(args),stderr:""}
      if(binary==="/usr/sbin/sysctl")return f.boot.raw
      if(binary==="/usr/bin/stat"){
        const r=rows.find(r=>"/dev/"+r.tty===args.at(-1))
        if(fault==="missing-tty"&&r?.tty===pane.tty)throw Error("fixture TTY measurement unavailable")
        if(!r?.raw.rdev)throw Error("Unmeasured stat "+args.join(" "))
        return r.raw.rdev
      }
      if(binary===f.binary.path&&(args[0]==="-v"||args[0]==="-V"))return f.binary.version
      if(binary===f.binary.path&&args[0]==="-ls")return f.topology.sessionList
      if(binary===f.binary.path&&args[0]==="-S"){
        const key={"list-clients":"clients","list-panes":"panes","display-message":"serverPid"}[args[2]]
        if(key&&f.topology[key]){
          let stdout=raw(f.topology[key].stdout)
          if(fault==="wrong-client-tty"&&key==="clients")stdout=stdout.replace("/dev/"+shell.tty,"/dev/ttys999")
          if(fault==="wrong-pane-tty"&&key==="panes")stdout=stdout.replace("/dev/"+pane.tty,"/dev/ttys999")
          return {...f.topology[key],stdout}
        }
      }
      throw Error("Unmeasured command "+binary+" "+args.join(" "))
    }
    mock.module("node:child_process",()=>({...realCp,spawnSync:command,
      execFileSync:(b,a,o)=>{const r=command(b,a,o);if(r.status!==0)throw Object.assign(Error("command exit "+r.status),r);return r.stdout},
      spawn:(b,a)=>{assert.equal(b,"/bin/stty");const p=new EventEmitter();p.stdout=new EventEmitter();p.stderr=new EventEmitter();p.kill=()=>true;queueMicrotask(()=>{p.stdout.emit("data",Buffer.from("24 80\n"));p.emit("close",0)});return p}}))
    const {createOwnedTerminal}=await import("./packages/terminfo.dev/src/owned-terminal.ts")
    try{
      const grant=await createOwnedTerminal({captureRunId:"d".repeat(32),expectedLaunchRunId:f.launchRunId,out:process.stdout,
        process:{asserter:"terminfo-admin",launchRunId:f.launchRunId,workerPid:self,provider:"cli-process",ownerPid:owner.pid,
          executablePath:owner.kernelExecutable,basis:{kind:"marker",marker},tty:"/dev/"+shell.tty,intendedVersion:"1.3.1"},
        ...(preflightOnly?{darwinPreflight:true}:{darwinMux:{subject:{kind:"mux",id:mux,mux,version:mux==="screen"?"4.00.03":"3.7",config,os:"macos"},
          outerApp:{rawReplies:{"collector.outerLaunch":launch,"collector.preflightIdentity":JSON.stringify({pid:preflight.pid,startedAtEpochSeconds:preflight.startedAtEpochSeconds,launchRunId:f.launchRunId})}}}})})
      if(preflightOnly){
        assert.deepEqual(JSON.parse(grant.summary).preflightIdentity,{pid:self,startedAtEpochSeconds:preflight.startedAtEpochSeconds,launchRunId:f.launchRunId})
        assert.equal(grant.muxAttachmentProof,undefined);await grant.dispose();console.log("PROOF");process.exit(0)
      }
      const proof=grant.muxAttachmentProof
      assert.ok(proof,"real owner factory must produce its measured mux attachment")
      assert.equal(proof.collector.pid,self);assert.equal(proof.attachedClient.pid,client.pid)
      assert.equal(proof.collector.ttyRdev,pane.ttyRdev);assert.equal(proof.outerShell.ttyRdev,shell.ttyRdev)
      assert.equal(proof.collector.startedAtEpochSeconds,pane.startedAtEpochSeconds)
      assert.deepEqual(proof.chain.map(r=>[r.pid,r.ppid,r.uid]),rows.slice(0,count).map(r=>[r.pid,r.ppid,r.uid]))
      if(mux==="screen"){assert.equal(proof.chain[1].executablePath,"login");assert.equal(proof.chain[1].kernelExecutable,"/usr/bin/login")}
      assert.equal(proof.receiptSha256,digest(launch));assert.equal(proof.executable.sha256,digest("screen-fixture-binary"))
      assert.deepEqual(JSON.parse(grant.summary).muxAttachment,proof);assert.equal(grant.clipboard,undefined)
      const geometry=await grant.readGeometry()
      assert.equal(geometry.status,"measured",JSON.stringify(geometry))
      assert.ok(reads.filter(r=>r.args.includes("lstart=")).every(r=>r.env?.LC_ALL==="C"&&r.env?.TZ==="UTC"))
      await grant.dispose();console.log("PROOF")
    }catch(e){console.log("ERROR "+e.message)}
  `,
    ],
    { cwd: packageRoot, encoding: "utf8", timeout: 20000 },
  )
  expect(result.status, result.stderr).toBe(0)
  if (fault === "removed") {
    expect(result.stdout.trim()).toBe("ERROR Darwin mux target has no measured mux/configuration")
  } else if (fault === "valid" || fault === "preflight") expect(result.stdout.trim(), result.stderr).toBe("PROOF")
  else if (fault === "wrong-client-tty") {
    expect(result.stdout).toContain("ERROR Darwin tmux listed client TTY differs from the measured client")
  } else if (fault === "wrong-pane-tty") {
    expect(result.stdout).toContain("ERROR Darwin tmux listed pane TTY differs from the measured collector")
  } else if (fault === "missing-tty") {
    expect(result.stdout.trim()).toBe(
      `ERROR Darwin pid ${result.pid} TTY /dev/${specimen.rows[0].tty} could not be measured: fixture TTY measurement unavailable`,
    )
  } else expect(result.stdout).toMatch(fault === "changed-birth" ? /birth|changed|identity/i : /TTY/)
})

afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true })
})

const assertionFor = (input: {
  provider: "kitty" | "cli-process"
  ownerPid: number
  executablePath: string
  marker: { flag: string; value: string }
  tty?: string
  launchRunId?: string
  workerPid?: number
}) => ({
  asserter: "terminfo-admin" as const,
  launchRunId: input.launchRunId ?? launchRunId,
  workerPid: input.workerPid ?? 4242,
  provider: input.provider,
  ownerPid: input.ownerPid,
  executablePath: input.executablePath,
  basis: { kind: "marker" as const, marker: input.marker },
  tty: input.tty ?? "/dev/ttys004",
  intendedVersion: "0.44.0",
})

/**
 * Runs the process arm in a child whose platform is Darwin, whose ps answers are this fixture's table,
 * and whose TTY devices are one device. The proof itself is NOT mocked: the child calls the real
 * assertOwnedProcess, so a grant here is the same code path a Mac run takes.
 */
function runDarwinArm(scenario: {
  provider: "kitty" | "cli-process" | "iterm2"
  /** iTerm2's claim: the sole-instance basis and its CG window id in place of the marker. */
  soleInstance?: { windowId: number }
  /** iTerm2's CG window id when proving the run-scoped -suite marker basis (#34080). */
  windowId?: number
  launchRunId?: string
  workerPid?: number | "self"
  envRunId?: string
  ownerPid: number
  marker: { flag: string; value: string }
  parent: Record<string, number | "self">
  command?: string
  tty?: string
  /** The claim's own run id, when it differs from the worker's. */
  claimRunId?: string
  /** The window server answering for a window this run no longer has (@cto 1c7e19df, condition 4). */
  windowOwnership?: "refused"
  batch?: "process" | "terminal-app" | "disposed"
  title?: "fresh" | "revoked-before" | "revoked-during" | "disposed-before" | "disposed-during"
  tabTitle?: boolean
  /** comm per pid for the unmeasured ancestry walk; pid 1 reads as launchd, other unnamed pids as a shell. */
  comms?: Record<string, string>
  /** The Terminal ancestor's pid the terminal-app owner must adopt. */
  terminalAppPid?: number
  /** TERMINFO_TARGET_ID for a run that owns an app's pane, with this run's own WezTerm pane variables. */
  targetApp?: string
  text?: {
    stdout?: string | number[]
    socket?: string
    pid?: string
    windowId?: string
    error?: string
    disposed?: boolean
  }
}): { status: number | null; stdout: string; stderr: string; captureDirectory: string } {
  const captureDirectory = mkdtempSync(join(tmpdir(), "terminfo-process-darwin-"))
  directories.push(captureDirectory)
  const script = `
    import { mock } from "bun:test"
    import assert from "node:assert/strict"
    import { EventEmitter } from "node:events"
    import { dirname, join } from "node:path"
    Object.defineProperty(process, "platform", { value: "darwin" })
    const scenario = ${JSON.stringify(scenario)}
    const launchRunId = scenario.launchRunId ?? ${JSON.stringify(launchRunId)}
    process.env.TERMINFO_RUN_ID = scenario.envRunId ?? launchRunId
    const self = process.pid
    const parent = Object.fromEntries(
      Object.entries(scenario.parent).map(([key, value]) => [key === "self" ? self : key, value === "self" ? self : value]),
    )
    const executablePath = process.execPath
    const captureDirectory = ${JSON.stringify(captureDirectory)}
    const socket = "unix:" + join(dirname(captureDirectory), "kitty-" + launchRunId + ".sock")
    if (scenario.text) {
      process.env.TERMINFO_CAPTURE_DIRECTORY = captureDirectory
      process.env.KITTY_LISTEN_ON = scenario.text.socket ?? socket
      process.env.KITTY_PID = scenario.text.pid ?? String(scenario.ownerPid)
      process.env.KITTY_WINDOW_ID = scenario.text.windowId ?? "7"
    }
    if (scenario.targetApp) {
      process.env.TERMINFO_TARGET_ID = scenario.targetApp
      // A real, readable absolute path, so the executable proof measures bytes and then the CLI's version.
      process.env.WEZTERM_EXECUTABLE = process.execPath
      process.env.WEZTERM_PANE = "17"
      process.env.WEZTERM_UNIX_SOCKET = join(dirname(captureDirectory), "wezterm-" + launchRunId + ".sock")
    }
    const reads = []
    const pasteboardCalls = []
    const device = { dev: 7n, rdev: 9n, ino: 11n }
    const realFs = await import("node:fs")
    const { openSync: realOpenSync, closeSync: realCloseSync, realpathSync: realRealpathSync } = realFs
    const realCp = await import("node:child_process")
    const realTty = await import("node:tty")
    const ps = (args) => {
      const pid = Number(args[args.indexOf("-p") + 1])
      const field = args[args.indexOf("-o") + 1]
      if (field === "tty=") return "ttys004\\n"
      if (field === "comm=") return scenario.comms?.[pid] ?? (pid === scenario.ownerPid ? executablePath : "")
      if (field === "command=") {
        if (pid !== scenario.ownerPid) return ""
        return scenario.command ?? executablePath + " " + scenario.marker.flag + " " + scenario.marker.value
      }
      if (field === "ppid=") return parent[pid] === undefined ? "" : String(parent[pid])
      // The unmeasured ancestry walk reads pid, ppid and comm in one call (Terminal.app's pid, 33587).
      if (field === "pid=") {
        if (parent[pid] === undefined) return ""
        const comm = scenario.comms?.[pid] ?? (pid === scenario.ownerPid ? executablePath : pid === 1 ? "launchd" : "-zsh")
        return pid + " " + parent[pid] + " " + comm + "\\n"
      }
      throw new Error("unexpected ps field " + args.join(" "))
    }
    mock.module("node:fs", () => ({
      ...realFs,
      realpathSync: (path, ...args) => path === scenario.comms?.[scenario.terminalAppPid] ? path : realRealpathSync(path, ...args),
      fstatSync: () => device,
      statSync: () => device,
      openSync: (path, ...args) => scenario.text && path === "/dev/fd/1" ? 900 : realOpenSync(path, ...args),
      closeSync: (fd) => scenario.text && fd === 900 ? undefined : realCloseSync(fd),
    }))
    mock.module("node:tty", () => ({ ...realTty, isatty: () => true }))
    mock.module("node:child_process", () => ({
      ...realCp,
      execFileSync: (command, args, options) => {
        if (scenario.text && command === join(dirname(executablePath), "kitten")) {
          reads.push(args)
          if (scenario.text.error) throw new Error(scenario.text.error)
          const stdout = Buffer.from(scenario.text.stdout ?? "ab\\ncd\\n")
          return options?.encoding === "utf8" ? stdout.toString("utf8") : stdout
        }
        if (command !== "/bin/ps") throw new Error("unexpected exec " + command)
        return ps(args)
      },
      spawnSync: (command, args) => {
        if (command === "/usr/bin/pgrep" && scenario.terminalAppPid !== undefined) {
          return { status: 0, stdout: String(scenario.terminalAppPid) + "\\n", stderr: "" }
        }
        if (command === "osascript") {
          if (scenario.windowOwnership === "refused") {
            return { status: 1, stdout: "", stderr: "owned Terminal window no longer exists uniquely" }
          }
          return { status: 0, stdout: "owned", stderr: "" }
        }
        return {
          status: 0,
          stdout: command === "/bin/ps" ? ps(args) : "",
          stderr: "",
        }
      },
      spawn: (command, args) => {
        // #31741 follow-on: an owned Terminal.app window now carries its own pasteboard fixture, so
        // construction reads the pasteboard once. Nothing here writes the real one.
        if (command === "/usr/bin/pbpaste" || command === "/usr/bin/pbcopy") {
          pasteboardCalls.push(command)
          const pasteboard = new EventEmitter()
          Object.assign(pasteboard, {
            stdout: new EventEmitter(),
            stderr: new EventEmitter(),
            stdin: { end: () => undefined },
            kill: () => true,
          })
          queueMicrotask(() => {
            if (command === "/usr/bin/pbpaste") (pasteboard.stdout as EventEmitter).emit("data", Buffer.from(""))
            pasteboard.emit("close", 0)
          })
          return pasteboard
        }
        if (!scenario.text) throw new Error("stty is not run in this fixture")
        assert.equal(command, "/bin/stty")
        assert.deepEqual(args, ["size"])
        const child = new EventEmitter()
        child.stdout = new EventEmitter()
        child.stderr = new EventEmitter()
        child.kill = () => true
        queueMicrotask(() => {
          child.stdout.emit("data", Buffer.from("2 3\\n"))
          child.emit("close", 0)
        })
        return child
      },
    }))
    const { createOwnedTerminal, ownedTerminalVerifiedFor, ownedTerminalProcessBasisFor } = await import("./packages/terminfo.dev/src/owned-terminal.ts")
    const assertion = {
      asserter: "terminfo-admin",
      launchRunId: scenario.claimRunId ?? launchRunId,
      workerPid: scenario.workerPid === "self" ? self : (scenario.workerPid ?? self),
      provider: scenario.provider,
      ownerPid: scenario.ownerPid,
      executablePath,
      basis: scenario.soleInstance ? { kind: "sole-instance", preflightAbsent: true } : { kind: "marker", marker: scenario.marker },
      tty: scenario.tty ?? "/dev/ttys004",
      ...(scenario.soleInstance
        ? { windowId: scenario.soleInstance.windowId }
        : scenario.windowId !== undefined
          ? { windowId: scenario.windowId }
          : {}),
      intendedVersion: "0.44.0",
    }
    try {
      let titleReads = 0
      let tabTitleReads = 0
      const owner = await createOwnedTerminal({
        onRetained: () => {},
        captureRunId: ${JSON.stringify(captureRunId)},
        expectedLaunchRunId: launchRunId,
        out: process.stdout,
        ...(scenario.title && { readDarwinTitle: async () => {
          titleReads++
          await Promise.resolve()
          if (scenario.title === "revoked-during") parent[self] = 1
          if (scenario.title === "disposed-during") await owner.dispose()
          return "measured title " + titleReads
        } }),
        ...(scenario.batch === "terminal-app"
          ? { terminalApp: { asserter: "terminfo-admin", launchRunId, workerPid: self, windowId: 791, tabTty: "/dev/ttys004", intendedVersion: "2.15" } }
          : { process: assertion }),
        ...(scenario.tabTitle && {
          terminalAppTabTitle: async () => {
            tabTitleReads++
            await Promise.resolve()
            return "tab title " + tabTitleReads
          },
        }),
      })
      const summary = JSON.parse(owner.summary)
      assert.equal(summary.platform, "darwin")
      if (scenario.batch !== "terminal-app") assert.deepEqual(summary.processOwnerAssertion, assertion)
      assert.equal(summary.ownerAssertionSource, "authenticated-admin-request")
      assert.equal(summary.ownedOwnerAssertion, undefined)
      // The pid serve's Darwin capture adopts is the one this proof checked, never a second reading.
      if (scenario.batch !== "terminal-app") assert.equal(owner.appPid, assertion.ownerPid)
      // Terminal.app's assertion names no app, so its pid is the collector's own Terminal ancestor (33587).
      else assert.equal(owner.appPid, scenario.terminalAppPid)
      if (scenario.title) {
        assert.equal(typeof owner.readTitle, "function")
        if (scenario.title === "revoked-before") parent[self] = 1
        if (scenario.title === "disposed-before") await owner.dispose()
        if (scenario.title === "fresh") {
          assert.equal(await owner.readTitle(), "measured title 1")
          assert.equal(await owner.readTitle(), "measured title 2")
        } else await assert.rejects(owner.readTitle())
        assert.equal(titleReads, scenario.title === "fresh" ? 2 : scenario.title.endsWith("before") ? 0 : 1)
        console.log("TITLE " + scenario.title)
      } else if (scenario.tabTitle) {
        assert.equal(typeof owner.readTitle, "function")
        assert.equal(await owner.readTitle(), "tab title 1")
        assert.equal(await owner.readTitle(), "tab title 2")
        console.log("TABTITLE " + tabTitleReads)
      } else if (scenario.text) {
        assert.equal(typeof owner.readCells, "function")
        if (scenario.text.disposed) await owner.dispose()
        const read = await owner.readCells()
        console.log("TEXT " + JSON.stringify({ read, reads }))
      } else if (!scenario.batch) {
        const basis = ownedTerminalProcessBasisFor(owner, ${JSON.stringify(captureRunId)}, process.stdout)
        console.log(
          "GRANTED " + summary.outputBinding.tabTty + (basis ? "" : " no-disposable-basis") +
            (scenario.targetApp
              ? " history=" + typeof owner.getScrollback +
                (summary.wezTermHistory?.unmeasured ? " unmeasured=" + summary.wezTermHistory.unmeasured : "")
              : ""),
        )
      } else {
        assert.equal(ownedTerminalVerifiedFor(owner, ${JSON.stringify(captureRunId)}, process.stdout), true)
        if (scenario.batch === "disposed") {
          await owner.dispose()
          assert.equal(ownedTerminalVerifiedFor(owner, ${JSON.stringify(captureRunId)}, process.stdout), false)
        }
        delete process.env.TERMINFO_DISPOSABLE_RECEIPT
        const { runProbeBatch } = await import("./packages/terminfo.dev/src/probes/unified.ts")
        const replies = ${JSON.stringify([
          "\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c",
          "\x1b]11;rgb:aa/bb/cc\x07\x1b[?62;c",
          "\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c",
        ])}
        const originalWrite = process.stdout.write
        const writes = []
        let read = 0
        process.stdout.write = (text) => {
          writes.push(text)
          if (text === "\\x1b]11;?\\x07\\x1b[c") process.stdin.emit("data", Buffer.from(replies[read++] ?? ""))
          return true
        }
        let batch
        try {
          batch = await runProbeBatch({
            ids: ["extensions.osc111-reset-bg"],
            ownedTerminal: owner,
            captureRunId: ${JSON.stringify(captureRunId)},
            out: process.stdout,
            target: { kind: "app", id: "kitty", os: "macos" },
          })
        } finally {
          process.stdout.write = originalWrite
        }
        console.log("BATCH " + JSON.stringify({
          writes,
          observation: batch.observations.find((row) => row.featureId === "extensions.osc111-reset-bg"),
          result: batch.results.find((row) => row.featureId === "extensions.osc111-reset-bg"),
          assertions: batch.assertions,
          ownership: JSON.parse(batch.rawReplies["collector.disposableOwnership"]),
        }))
      }
    } catch (error) {
      console.log("REFUSED " + error.message)
      // Only the refusal fixture reports the count, so no other case changes shape.
      if (scenario.windowOwnership === "refused") console.log("PASTEBOARD " + JSON.stringify(pasteboardCalls))
    }
  `
  return {
    ...spawnSync(process.execPath, ["-e", script], { cwd: packageRoot, encoding: "utf8", timeout: 20_000 }),
    captureDirectory,
  }
}

// 35140: a live WeakMap entry alone cannot detect a changed process chain during an awaited read.
test.each(["fresh", "revoked-before", "revoked-during", "disposed-before", "disposed-during"] as const)(
  "native Darwin title operation checks actual ownership around its await: %s",
  (title) => {
    const result = runDarwinArm({
      provider: "cli-process",
      workerPid: "self",
      ownerPid: 4343,
      marker: { flag: "--probe-run", value: `run-${launchRunId}` },
      parent: { self: 4343, "4343": 1 },
      title,
    })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toBe("")
    expect(result.stdout.trim()).toBe(`TITLE ${title}`)
  },
)

test("kitty is granted by the shared process proof: marker, executable, TTY and ancestry all checked", () => {
  const result = runDarwinArm({
    provider: "kitty",
    workerPid: "self",
    ownerPid: 4242,
    marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
    parent: { self: 4242, "4242": 1 },
  })
  expect(result.stderr).toBe("")
  expect(result.stdout.trim()).toBe("GRANTED /dev/ttys004")
})

test("iTerm2's run-scoped -suite marker basis is granted with process disposable basis and refuses missing argv token", () => {
  const marker = { flag: "-suite", value: `dev.terminfo.iterm2.${launchRunId}` }
  const granted = runDarwinArm({
    provider: "iterm2",
    windowId: 41,
    workerPid: "self",
    ownerPid: 4444,
    marker,
    command: `${process.execPath} -suite dev.terminfo.iterm2.${launchRunId} --command=/tmp/serve.sh`,
    parent: { self: 4444, "4444": 1 },
  })
  expect(granted.stderr).toBe("")
  expect(granted.stdout.trim()).toBe("GRANTED /dev/ttys004")

  const refused = runDarwinArm({
    provider: "iterm2",
    windowId: 41,
    workerPid: "self",
    ownerPid: 4444,
    marker,
    command: process.execPath,
    parent: { self: 4444, "4444": 1 },
  })
  expect(refused.stdout).toMatch(/REFUSED .*does not carry the launched marker -suite dev\.terminfo\.iterm2\./)
})

test("iTerm2's sole-instance basis is granted on the same pid, executable, TTY and ancestry, with no disposable claim", () => {
  const result = runDarwinArm({
    provider: "iterm2",
    soleInstance: { windowId: 41 },
    workerPid: "self",
    ownerPid: 4444,
    marker: { flag: "--unused", value: "unused" },
    // iTerm2 carries no marker: its argv is only its executable.
    command: process.execPath,
    parent: { self: 4444, "4444": 1 },
  })
  expect(result.stderr).toBe("")
  expect(result.stdout.trim()).toBe("GRANTED /dev/ttys004 no-disposable-basis")
})

test("iTerm2's sole-instance basis still refuses a session TTY the worker does not own", () => {
  const result = runDarwinArm({
    provider: "iterm2",
    soleInstance: { windowId: 41 },
    workerPid: "self",
    ownerPid: 4444,
    marker: { flag: "--unused", value: "unused" },
    command: process.execPath,
    parent: { self: 4444, "4444": 1 },
    tty: "/dev/ttys009",
  })
  expect(result.stdout).toMatch(/REFUSED .*TTY/)
})

test("cli-process is granted by the same arm, not by a second proof", () => {
  const result = runDarwinArm({
    provider: "cli-process",
    workerPid: "self",
    ownerPid: 4343,
    marker: { flag: "--probe-run", value: `run-${launchRunId}` },
    command: `${process.execPath} --probe-run run-${launchRunId}`,
    parent: { self: 4343, "4343": 1 },
  })
  expect(result.stderr).toBe("")
  expect(result.stdout.trim()).toBe("GRANTED /dev/ttys004")
})

test("an owned WezTerm pane gets a history reader on the process arm; another app's pane does not", () => {
  const owned = runDarwinArm({
    provider: "cli-process",
    workerPid: "self",
    ownerPid: 4343,
    marker: { flag: "--probe-run", value: `run-${launchRunId}` },
    parent: { self: 4343, "4343": 1 },
    targetApp: "wezterm",
  })
  // The CLI's version could not be read in this fixture, and the artifact says so rather than dropping it.
  expect(owned.stdout).toContain("GRANTED /dev/ttys004 history=function unmeasured=")
  expect(owned.stdout).toContain("reported no version")
  expect(owned.stderr).toBe("")
  const foreign = runDarwinArm({
    provider: "cli-process",
    workerPid: "self",
    ownerPid: 4343,
    marker: { flag: "--probe-run", value: `run-${launchRunId}` },
    parent: { self: 4343, "4343": 1 },
    targetApp: "alacritty",
  })
  expect(foreign.stdout.trim()).toBe("GRANTED /dev/ttys004 history=undefined")
  expect(foreign.stderr).toBe("")
})

test.each([
  { name: "owned socket and window", text: {}, status: "read", reads: 1, reason: undefined },
  {
    name: "another socket",
    text: { socket: "unix:/private/other/kitty.sock" },
    status: "refused",
    reads: 0,
    reason: "this run's capture-directory socket",
  },
  { name: "another owner", text: { pid: "4343" }, status: "refused", reads: 0, reason: "verified owner PID" },
  { name: "missing window", text: { windowId: "" }, status: "refused", reads: 0, reason: "window ID" },
  {
    name: "omitted bottom row",
    text: { stdout: [0xc3, 0xa9, 0xff, 0x0d, 0x00, 0x1b, ...Array<number>(251).fill(0x61), 0x0a] },
    status: "refused",
    reads: 1,
    reason: "1 rows where the measured screen has 2",
    diagnostic: `bytes=258; lf=1; lineBytes=[257]; first256bytes=${JSON.stringify(
      "\\xc3\\xa9\\xff\\x0d\\x00\\x1b" + "\\x61".repeat(250),
    )}`,
  },
  {
    name: "blank screen omitted",
    text: { stdout: "" },
    status: "refused",
    reads: 1,
    reason: "0 rows where the measured screen has 2",
    diagnostic: 'bytes=0; lf=0; lineBytes=[]; first256bytes=""',
  },
  {
    name: "more rows than measured",
    text: { stdout: "é\nab\nc\n" },
    status: "refused",
    reads: 1,
    reason: "3 rows where the measured screen has 2",
    diagnostic: `bytes=8; lf=3; lineBytes=[2,2]; first256bytes=${JSON.stringify(
      "\\xc3\\xa9\\x0a\\x61\\x62\\x0a\\x63\\x0a",
    )}`,
  },
  {
    name: "remote read failed",
    text: { error: "owned socket disappeared" },
    status: "refused",
    reads: 1,
    reason: "owned socket disappeared",
  },
])("Kitty cell read: $name", ({ text, status, reads, reason, diagnostic }) => {
  const result = runDarwinArm({
    provider: "kitty",
    ownerPid: 4242,
    marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
    parent: { self: 4242, "4242": 1 },
    text,
  })
  expect(result.status).toBe(0)
  expect(result.stderr).toBe("")
  expect(result.stdout).toMatch(/^TEXT /u)
  const captured = JSON.parse(result.stdout.slice(5)) as { read: TerminalTextRead; reads: string[][] }
  expect(captured.read.status, JSON.stringify(captured.read)).toBe(status)
  expect(captured.reads).toHaveLength(reads)
  if (status === "read") {
    expect(captured.read).toEqual({
      status: "read",
      app: "kitty",
      cells: { rows: 2, cols: 3, text: ["ab ", "cd "], paddedRows: [1, 2], droppedLines: 0 },
    })
  } else if (reason !== undefined) {
    expect(captured.read).toMatchObject({ reason: expect.stringContaining(reason) })
  }
  if (diagnostic !== undefined || status === "read") {
    const stdout = Array.isArray(text.stdout) ? Buffer.from(text.stdout) : Buffer.from(text.stdout ?? "ab\ncd\n")
    const digest = createHash("sha256").update(stdout).digest("hex")
    expect(readdirSync(result.captureDirectory)).toEqual([`${digest}.bin`])
    expect(readFileSync(join(result.captureDirectory, `${digest}.bin`))).toEqual(stdout)
    if (diagnostic !== undefined) {
      expect(captured.read).toMatchObject({
        reason: expect.stringContaining(`stdout=sha256:${digest}; ${diagnostic}`),
      })
    }
  } else {
    expect(readdirSync(result.captureDirectory)).toEqual([])
  }
  if (reads > 0) {
    expect(captured.reads[0]).toEqual([
      "@",
      "--to",
      `unix:${join(dirname(result.captureDirectory), `kitty-${launchRunId}.sock`)}`,
      "get-text",
      "--extent",
      "screen",
      "--match",
      "id:7",
    ])
  }
})

test("a disposed Kitty owner cannot read cells", () => {
  const result = runDarwinArm({
    provider: "kitty",
    ownerPid: 4242,
    marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
    parent: { self: 4242, "4242": 1 },
    text: { disposed: true },
  })
  expect(result.status).toBe(0)
  expect(result.stderr).toBe("")
  expect(result.stdout.trim()).toBe("REFUSED Owned cell read has no live bound capture")
})

// Existing owner tests stop at construction; receipt-based batch tests do not carry the real
// private grant across this boundary. These cases keep both constructor and callback real.
// Background reset isolates that authority from the foreground pixel fallback's geometry.
test.each([
  { batch: "process" as const, allowed: true },
  { batch: "terminal-app" as const, allowed: false },
  { batch: "disposed" as const, allowed: false },
])("$batch ownership carries only its actual reset authority into the batch", ({ batch, allowed }) => {
  const marker = { flag: "--instance-group", value: `terminfo-${launchRunId}` }
  const result = runDarwinArm({
    provider: "kitty",
    workerPid: "self",
    ownerPid: 4242,
    marker,
    // Terminal.app's tab: collector <- login shell 4242 <- Terminal 777 <- launchd.
    parent: batch === "terminal-app" ? { self: 4242, "4242": 777, "777": 1, "1": 0 } : { self: 4242, "4242": 1 },
    ...(batch === "terminal-app" && {
      comms: { "777": "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal" },
      terminalAppPid: 777,
    }),
    batch,
  })
  expect(result.status).toBe(0)
  expect(result.stderr).toBe("")
  expect(result.stdout).toMatch(/^BATCH /)
  const recorded = JSON.parse(result.stdout.slice("BATCH ".length)) as {
    writes: string[]
    observation: Observation
    result: ProbeResult
    assertions: ProbeAssertion[]
    ownership: { kind: string }
  }
  expect(recorded.ownership).toEqual({ kind: "shared" })
  if (allowed) {
    expect(recorded.observation).toMatchObject({ outcome: "supported", assertionType: "query_reply" })
    expect(recorded.observation.note).toContain(
      `run-scoped process owner pid 4242, marker ${marker.flag} ${marker.value}`,
    )
    expect(recorded.result).toMatchObject({ status: "supported", attempt: { scope: "probe" } })
    expect(recorded.assertions).toContainEqual(expect.objectContaining({ kind: "positive" }))
    expect(recorded.writes).toEqual([
      "\x1b]11;?\x07\x1b[c",
      "\x1b]11;rgb:aa/bb/cc\x07",
      "\x1b]11;?\x07\x1b[c",
      "\x1b]111\x07",
      "\x1b]11;?\x07\x1b[c",
    ])
  } else {
    const refusal =
      batch === "terminal-app"
        ? "no verified disposable-ownership receipt was presented"
        : "neither a verified owned terminal nor a verified disposable-ownership receipt was presented"
    expect(recorded.writes).toEqual([])
    expect(recorded.observation).toBeUndefined()
    expect(recorded.result.reason).toBe(`Required grant missing: ${refusal}`)
    expect(recorded.result).toMatchObject({ status: "probe-todo", tests: [{ id: "prerequisite" }] })
    expect(recorded.assertions).toEqual([])
  }
})

test.each([
  {
    name: "a claim from another launch run",
    scenario: { claimRunId: "e".repeat(32) },
    refusal: /kitty owner assertion differs from this worker launch run or PID/,
  },
  {
    name: "a claim naming another worker pid",
    scenario: { workerPid: 5151 },
    refusal: /kitty owner assertion differs from this worker launch run or PID/,
  },
  {
    name: "a worker whose environment names another run",
    scenario: { envRunId: "f".repeat(32) },
    refusal: /kitty owner assertion differs from this worker launch run or PID/,
  },
  {
    name: "a marker that does not carry this launch run id",
    scenario: { marker: { flag: "--instance-group", value: "terminfo-othe-run" } },
    refusal: /kitty owned-process marker value "terminfo-othe-run" does not contain the run id/,
  },
  {
    name: "a daemon that does not descend from the claimed owner",
    scenario: { parent: { self: 777, "777": 1 } },
    refusal: /daemon pid \d+ is not a descendant of kitty pid 4242; chain \d+ -> 777 -> 1/,
  },
])("refuses $name", ({ scenario, refusal }) => {
  const result = runDarwinArm({
    provider: "kitty",
    workerPid: "self",
    ownerPid: 4242,
    marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
    parent: { self: 4242, "4242": 1 },
    ...scenario,
  })
  expect(result.stderr).toBe("")
  expect(result.stdout.trim()).toMatch(/^REFUSED /)
  expect(result.stdout).toMatch(refusal)
})

test("process alone on Linux refuses by platform, not as a missing arm", async () => {
  await expect(
    createOwnedTerminal({
      captureRunId,
      expectedLaunchRunId: launchRunId,
      out: process.stdout,
      process: assertionFor({
        provider: "kitty",
        ownerPid: 4242,
        executablePath: process.execPath,
        marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
      }),
    }),
  ).rejects.toThrow(/Owned process owner requires Darwin/)
})

test("terminalApp plus process is two arms, refused before any proof runs", async () => {
  await expect(
    createOwnedTerminal({
      captureRunId,
      expectedLaunchRunId: launchRunId,
      out: process.stdout,
      terminalApp: {
        asserter: "terminfo-admin",
        launchRunId,
        workerPid: 123,
        windowId: 791,
        tabTty: "/dev/ttys004",
        intendedVersion: "2.15",
      },
      process: assertionFor({
        provider: "cli-process",
        ownerPid: 4343,
        executablePath: process.execPath,
        marker: { flag: "--probe-run", value: `run-${launchRunId}` },
      }),
    }),
  ).rejects.toThrow(/Owned terminal requires exactly one platform receipt/)
})

test("the process assertion has one strict shape: exact keys, known provider and basis, absolute executable, a window id only for iTerm2", () => {
  const valid = assertionFor({
    provider: "kitty",
    ownerPid: 4242,
    executablePath: "/Applications/kitty.app/Contents/MacOS/kitty",
    marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
  })
  expect(parseProcessOwnerAssertion(valid)).toEqual(valid)
  const iterm2 = {
    ...valid,
    provider: "iterm2",
    executablePath: "/Applications/iTerm.app/Contents/MacOS/iTerm2",
    basis: { kind: "sole-instance", preflightAbsent: true },
    windowId: 41,
  }
  const iterm2Marker = {
    ...iterm2,
    basis: { kind: "marker", marker: { flag: "-suite", value: `dev.terminfo.iterm2.${launchRunId}` } },
  }
  expect(parseProcessOwnerAssertion(iterm2)).toEqual(iterm2)
  expect(parseProcessOwnerAssertion(iterm2Marker)).toEqual(iterm2Marker)
  for (const assertion of [
    { ...iterm2, basis: { kind: "unknown", preflightAbsent: true } },
    { ...iterm2, basis: { kind: "sole-instance", preflightAbsent: false } },
    { ...iterm2, basis: { kind: "sole-instance" } },
    { ...iterm2, basis: { kind: "sole-instance", preflightAbsent: true, extra: 1 } },
    { ...iterm2Marker, basis: { kind: "marker", marker: { flag: "-suite", value: "" } } },
    { ...valid, basis: iterm2.basis },
    { ...iterm2, windowId: 0 },
    Object.fromEntries(Object.entries(iterm2).filter(([key]) => key !== "windowId")),
    Object.fromEntries(Object.entries(valid).filter(([key]) => key !== "basis")),
    { ...valid, marker: valid.basis.marker },
    null,
    { ...valid, asserter: "other" },
    { ...valid, launchRunId: "short" },
    { ...valid, workerPid: 0 },
    { ...valid, provider: "terminal-app" },
    { ...valid, ownerPid: 0 },
    { ...valid, executablePath: "relative/kitty" },
    { ...valid, basis: { kind: "marker", marker: { flag: "", value: "x" } } },
    { ...valid, basis: { kind: "marker", marker: { flag: "--instance-group", value: "has space" } } },
    { ...valid, basis: { kind: "marker", marker: { flag: "--instance-group", value: "x", extra: true } } },
    { ...valid, basis: { ...valid.basis, extra: true } },
    { ...valid, tty: "/dev/tty" },
    { ...valid, intendedVersion: "" },
    { ...valid, windowId: 14 },
    { ...valid, extra: true },
  ]) {
    expect(() => parseProcessOwnerAssertion(assertion)).toThrow(/Invalid process owner assertion/)
  }
})

test("parseTerminalAppOwner accepts an optional distinct witness window B and refuses colliding or malformed witness claims", () => {
  const base = {
    asserter: "terminfo-admin" as const,
    launchRunId,
    workerPid: 555,
    windowId: 14,
    tabTty: "/dev/ttys003",
    intendedVersion: "2.15",
  }
  const witness = {
    windowId: 15,
    tabTty: "/dev/ttys004",
    pid: 556,
    port: 4321,
    token: "a".repeat(64),
  }
  expect(parseTerminalAppOwner(base)).toEqual(base)
  expect(parseTerminalAppOwner({ ...base, witness })).toEqual({ ...base, witness })
  for (const bad of [
    { ...base, witness: { ...witness, windowId: 14 } },
    { ...base, witness: { ...witness, tabTty: "/dev/ttys003" } },
    { ...base, witness: { ...witness, pid: 555 } },
    { ...base, witness: { ...witness, port: 0 } },
    { ...base, witness: { ...witness, token: "short" } },
    { ...base, witness: { ...witness, extra: 1 } },
    { ...base, witness: null },
  ]) {
    expect(() => parseTerminalAppOwner(bad)).toThrow(/Invalid Terminal\.app owner assertion/)
  }
})

// @cto 1c7e19df condition 4, as @dev/3 required: the owned arm shares the machine’s one pasteboard,
// so the first write must be preceded by proof that the run still owns its Terminal.app window. A
// run whose window is gone writes nothing at all - it never grades someone else’s clipboard.
test("an owned Terminal.app run that no longer owns its window writes nothing to the shared pasteboard", () => {
  const result = runDarwinArm({
    provider: "kitty",
    workerPid: "self",
    ownerPid: 4242,
    marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
    // collector <- login shell 4242 <- Terminal 777 <- launchd: a real owned tab, then a window
    // the window server says no longer exists.
    parent: { self: 4242, "4242": 777, "777": 1, "1": 0 },
    comms: { "777": "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal" },
    terminalAppPid: 777,
    batch: "terminal-app",
    windowOwnership: "refused",
  })
  expect(result.stdout).toMatch(/REFUSED .*owned Terminal window no longer exists uniquely/)
  expect(result.stdout).toMatch(/PASTEBOARD \[\]/)
})

// 37257 (@cto 2026-11-26): a Terminal.app-owned run installs a title reader at all, and it reads the tab boundary the
// arm supplies -- the window composite is never the value. Before this change owner.readTitle was absent for this arm,
// which is why osc2-title, osc0-icon-title and both xtwinops stack rows measured probe-todo.
test("an owned Terminal.app run reads its protocol title through the tab boundary", () => {
  const result = runDarwinArm({
    provider: "kitty",
    workerPid: "self",
    ownerPid: 4242,
    marker: { flag: "--instance-group", value: `terminfo-${launchRunId}` },
    parent: { self: 4242, "4242": 777, "777": 1, "1": 0 },
    comms: { "777": "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal" },
    terminalAppPid: 777,
    batch: "terminal-app",
    tabTitle: true,
  })
  expect(result.stdout).toMatch(/TABTITLE 2/)
})
