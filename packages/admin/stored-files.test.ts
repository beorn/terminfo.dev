/**
 * @failure A checkout that leaves stored evidence out loses results, hides a lost file or overwrites a stored one
 * (#47628, #47859).
 * @level l1
 * @consumer The site build, validate.ts and placement, through loadStoredRuns, readVerifiedArtifact, writePreparedRun
 * @reach fs-read vendor/terminfo.dev/content/**
 * @testonly none
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { readVerifiedArtifact } from "../../docs/data/selected-results.ts"
import { readStoredRunText } from "./corpus-placement.ts"
import {
  CONTENT_DIR,
  isStored,
  readBlob,
  readStored,
  refuseDifferent,
  RUN_DIRS,
  saveStored,
  storedRuns,
  trackedContent,
} from "./stored-files.ts"

describe("a checkout with two stored runs", () => {
  let root: string
  let content: string
  let a: string
  let b: string
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], {
      cwd: root,
      encoding: "utf8",
    })
  /** The recipe of AGENTS.md: everything but the folders below content/. */
  const leaveOut = () => git("sparse-checkout", "set", "--no-cone", "/*", "!/content/*/")

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "stored-files-"))
    content = join(root, "content")
    a = join(content, RUN_DIRS.term, "a.json")
    b = join(content, RUN_DIRS.term, "b.json")
    for (const dir of Object.values(RUN_DIRS)) {
      mkdirSync(join(content, dir), { recursive: true })
      writeFileSync(join(content, dir, ".keep"), "") // Git keeps no empty folder; a .keep file is no run.
    }
    writeFileSync(join(root, "README.md"), "")
    writeFileSync(a, "a, first\n")
    writeFileSync(b, "b, first\n")
    git("init", "-q")
    git("add", ".")
    git("commit", "-qm", "two runs")
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true })
  })

  test("lists and reads the same runs when it leaves them out, also inside a Git hook", () => {
    expect(storedRuns(content)).toEqual([a, b])
    leaveOut()
    expect(existsSync(content)).toBe(false)
    expect(storedRuns(content)).toEqual([a, b])
    expect(readStored(a)!.toString()).toBe("a, first\n")
    vi.stubEnv("GIT_DIR", join(root, ".git"))
    expect(storedRuns(content)).toEqual([a, b])
  })

  test("stops by name when a run was deleted by hand, and never reads it from Git", () => {
    rmSync(a)
    expect(readStored(a)).toBeUndefined()
    expect(() => storedRuns(content)).toThrow(`1 stored run(s) that Git tracks are not in this checkout: ${a}`)
    git("rm", "-q", "--cached", a)
    expect(storedRuns(content)).toEqual([b])
  })

  test.each(["full", "small"])("saves into a %s checkout, and never over a different run", (size) => {
    if (size === "small") leaveOut()
    const c = join(content, RUN_DIRS.term, "c.json")
    expect(saveStored(c, Buffer.from("c, first\n"), "collected run")).toBe("created")
    expect(saveStored(a, Buffer.from("a, first\n"), "collected run")).toBe("existing")
    git("add", "--sparse", "--", c, a)
    expect(git("status", "--porcelain")).toBe("A  content/probes-apps/c.json\n")
    expect(storedRuns(content)).toEqual([a, b, c])
    expect(() => saveStored(b, Buffer.from("b, second\n"), "collected run")).toThrow(
      `Refusing to overwrite a different collected run at ${b} (differs from ${size === "small" ? "Git index" : "Git index and disk"})`,
    )
    expect(readStored(b)!.toString()).toBe("b, first\n")
  })

  test.each(["full", "small"])(
    "refuses index-vs-disk mismatch on save in a %s checkout while keeping ordinary reads disk-first",
    (size) => {
      if (size === "small") leaveOut()
      // Tracked (H in full, S in small): index has "a, first\n", disk has "a, second\n".
      mkdirSync(join(content, RUN_DIRS.term), { recursive: true })
      writeFileSync(a, "a, second\n")
      expect(readStored(a)!.toString()).toBe("a, second\n")
      expect(() => refuseDifferent(a, Buffer.from("a, second\n"), "collected run")).toThrow(
        `Refusing to overwrite a different collected run at ${a} (differs from Git index)`,
      )
      expect(() => saveStored(a, Buffer.from("a, second\n"), "collected run")).toThrow(
        `Refusing to overwrite a different collected run at ${a} (differs from Git index)`,
      )
      expect(() => saveStored(a, Buffer.from("a, first\n"), "collected run")).toThrow(
        `Refusing to overwrite a different collected run at ${a} (differs from disk)`,
      )
      expect(() => saveStored(a, Buffer.from("a, third\n"), "collected run")).toThrow(
        `Refusing to overwrite a different collected run at ${a} (differs from Git index and disk)`,
      )
    },
  )

  test("tracked and deleted by hand refuses different bytes against Git index, and restores identical bytes as created", () => {
    rmSync(a)
    expect(isStored(a)).toBe(false)
    expect(readStored(a)).toBeUndefined()
    expect(() => saveStored(a, Buffer.from("a, second\n"), "collected run")).toThrow(
      `Refusing to overwrite a different collected run at ${a} (differs from Git index)`,
    )
    expect(existsSync(a)).toBe(false)
    expect(saveStored(a, Buffer.from("a, first\n"), "collected run")).toBe("created")
    expect(readFileSync(a, "utf8")).toBe("a, first\n")
    expect(git("status", "--porcelain")).toBe("")
  })

  test.each(["full", "small"])("untracked file on disk in a %s checkout refuses different bytes and keeps matching bytes", (size) => {
    if (size === "small") leaveOut()
    const c = join(content, RUN_DIRS.term, "c.json")
    mkdirSync(join(content, RUN_DIRS.term), { recursive: true })
    writeFileSync(c, "c, first\n")
    expect(() => saveStored(c, Buffer.from("c, second\n"), "collected run")).toThrow(
      `Refusing to overwrite a different collected run at ${c} (differs from disk)`,
    )
    expect(saveStored(c, Buffer.from("c, first\n"), "collected run")).toBe("existing")
  })

  test.each(["full", "small"])(
    "refuses dangling and live symlinks at an untracked destination in a %s checkout",
    (size) => {
      if (size === "small") leaveOut()
      const dir = join(content, RUN_DIRS.term)
      mkdirSync(dir, { recursive: true })
      const dangling = join(dir, "dangling.json")
      symlinkSync(join(root, "missing-target.json"), dangling)
      expect(isStored(dangling)).toBe(false)
      expect(() => saveStored(dangling, Buffer.from("d, first\n"), "collected run")).toThrow(
        `Refusing to overwrite a symlink with collected run at ${dangling} (disk)`,
      )
      expect(existsSync(dangling)).toBe(false)

      const target = join(root, "live-target.json")
      writeFileSync(target, "e, first\n")
      const live = join(dir, "live.json")
      symlinkSync(target, live)
      expect(() => saveStored(live, Buffer.from("e, first\n"), "collected run")).toThrow(
        `Refusing to overwrite a symlink with collected run at ${live} (disk)`,
      )
    },
  )
})

test("Git returns a stored file byte for byte, small or large", () => {
  const files = [...trackedContent()].filter(([path]) => path.includes("/raw-replies/")).slice(0, 3)
  expect(files).toHaveLength(3)
  for (const [path, { blob }] of files) {
    const bytes = readBlob(path, blob)
    // A blob's id is the hash of its bytes, so this holds whether or not the checkout has the file.
    expect(createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex")).toBe(blob)
    expect(readStored(path)!.equals(bytes)).toBe(true)
  }
})

test("a file that neither the checkout nor Git has stops by name", () => {
  const run = join(CONTENT_DIR, "probes-apps", "lost.json")
  const shot = "a".repeat(64)
  const blob = "0".repeat(40)
  expect(isStored(run)).toBe(false)
  expect(() => readStoredRunText(run, CONTENT_DIR)).toThrow(
    `${run}: this stored run is neither in the checkout nor in Git`,
  )
  expect(() => readVerifiedArtifact(CONTENT_DIR, `sha256:${shot}`, "run.json")).toThrow(
    `${shot}.png: not in the checkout`,
  )
  expect(() => readBlob(run, blob)).toThrow(`${run}: Git tracks it but answers "${blob} missing"`)
})
