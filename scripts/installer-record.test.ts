import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"
import { recordedInstaller } from "./hosted-runner-receipt.ts"

const ghostty = { matches: (name: string) => name === "Ghostty.dmg", what: "Ghostty.dmg" }
const sha256 = (bytes: string) => createHash("sha256").update(bytes).digest("hex")

/** The artefacts folder a Mac job leaves behind: its own download, and the record of both digests. */
function artifacts(files: Record<string, string>, record: unknown | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "installer-record-"))
  mkdirSync(join(dir, "measurement-artifacts"))
  const folder = join(dir, "measurement-artifacts")
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(folder, name), bytes)
  if (record !== undefined) writeFileSync(join(folder, "ghostty-installer.json"), JSON.stringify(record))
  return folder
}

test("a recorded download is the installer, hashed from its own bytes", () => {
  const folder = artifacts({ "Ghostty.dmg": "dmg bytes" }, { app: "ghostty", actualSha256: sha256("dmg bytes") })
  expect(recordedInstaller(folder, "ghostty", ghostty)).toEqual({
    path: join(folder, "Ghostty.dmg"),
    sha256: sha256("dmg bytes"),
  })
})

test("bytes that do not match the record are refused by name", () => {
  const folder = artifacts({ "Ghostty.dmg": "dmg bytes" }, { app: "ghostty", actualSha256: sha256("other") })
  expect(() => recordedInstaller(folder, "ghostty", ghostty)).toThrow(/hashes to .*, not the recorded/)
})

test("a second copy of the download is refused rather than chosen between", () => {
  const folder = artifacts(
    { "Ghostty.dmg": "dmg bytes", "Ghostty-2.dmg": "dmg bytes" },
    { app: "ghostty", actualSha256: sha256("dmg bytes") },
  )
  mkdirSync(join(folder, "unused"))
  writeFileSync(join(folder, "Ghostty-copy.dmg"), "dmg bytes")
  expect(() => recordedInstaller(folder, "ghostty", { matches: (name) => name.endsWith(".dmg"), what: "Ghostty.dmg" })).toThrow(
    /holds 3 files matching Ghostty\.dmg/,
  )
})

test("a record naming another app is refused, not trusted", () => {
  const folder = artifacts({ "Ghostty.dmg": "dmg bytes" }, { app: "wezterm", actualSha256: sha256("dmg bytes") })
  expect(() => recordedInstaller(folder, "ghostty", ghostty)).toThrow(/does not name its app and digest/)
})

test("no record at all is refused by name, never a cache lookup", () => {
  const folder = artifacts({ "Ghostty.dmg": "dmg bytes" }, undefined)
  expect(() => recordedInstaller(folder, "ghostty", ghostty)).toThrow(/cannot read ghostty's installer record/)
})

/**
 * The receipt runs only when this file is the invocation, and Node builds import.meta.url from the REAL path: a
 * folder above the script that is a link made an earlier guard false, and the job then printed nothing and exited 0
 * (found by @dev/36 in review). Both the real path and the path reached through a link must fail by name on a
 * missing sample, so neither can pass silently.
 */
test("the receipt runs through a linked folder too, and never exits 0 doing nothing", () => {
  const script = fileURLToPath(new URL("./hosted-runner-receipt.ts", import.meta.url))
  const root = mkdtempSync(join(tmpdir(), "receipt-link-"))
  symlinkSync(dirname(script), join(root, "apparatus"), "dir")
  const missing = join(root, "no-such-job-start.json")
  for (const path of [script, join(root, "apparatus", "hosted-runner-receipt.ts")]) {
    const run = spawnSync("node", ["--experimental-strip-types", path, "run-id", missing], { encoding: "utf8" })
    expect(run.status, `${path}: ${run.stderr}`).toBe(1)
    expect(run.stderr).toMatch(/cannot read job-start sample/)
    expect(run.stdout).toBe("")
  }
})
