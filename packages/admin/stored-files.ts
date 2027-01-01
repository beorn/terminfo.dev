/**
 * Stored evidence: the runs, moved raw replies, screenshots and text snapshots under content/, about 9 GB. Only this
 * module lists, reads and saves them (#47859), because a checkout may leave them out (`git sparse-checkout`) and then
 * reads them from Git. A file is left out only while Git marks it so: one deleted by hand is gone for every reader.
 */
import { execFileSync, spawn } from "node:child_process"
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

export const CONTENT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "content")
export const RUN_DIRS = { term: "probes-apps", mux: "probes-mux", lib: "probes-libs" } as const

type Tracked = ReadonlyMap<string, { blob: string; leftOut: boolean }>
let own: Tracked | undefined
/**
 * What Git tracks in a content folder: absolute path, blob id, and whether the checkout left the file out. Our own
 * folder must be in Git; any other is asked only if it lies in a checkout of its own.
 */
export function trackedContent(contentDir = CONTENT_DIR): Tracked {
  const isOwn = contentDir === CONTENT_DIR
  if (isOwn && own) return own
  const root = dirname(contentDir)
  const files = new Map<string, { blob: string; leftOut: boolean }>()
  if (!isOwn && !existsSync(join(root, ".git"))) return files
  // Asked from the folder above: with GIT_DIR set, as in a hook, Git takes the folder it starts in for the whole checkout.
  const listed = execFileSync("git", ["ls-files", "-s", "-t", "-z", "--", basename(contentDir)], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: Infinity,
  })
  for (const row of listed.split("\0").filter(Boolean)) {
    const tab = row.indexOf("\t") // "S 100644 <blob> 0<tab>content/probes-apps/<run>.json"
    const [mark, , blob] = row.slice(0, tab).split(" ")
    files.set(join(root, row.slice(tab + 1)), { blob: blob!, leftOut: mark === "S" })
  }
  if (isOwn && files.size === 0) throw new Error(`${contentDir}: Git lists no files, so a lost one can't be noticed`)
  if (isOwn) own = files
  return files
}

/** The tracked index entry for a stored file (`H` or `S`, present or deleted on disk); stored files lie one folder below content/. */
function trackedEntry(path: string): { blob: string; leftOut: boolean } | undefined {
  return trackedContent(path.startsWith(CONTENT_DIR + sep) ? CONTENT_DIR : dirname(dirname(path))).get(path)
}

/** The blob of a file its checkout left out; stored files lie one folder below content/. */
function leftOut(path: string): string | undefined {
  const file = trackedEntry(path)
  return file?.leftOut ? file.blob : undefined
}

/** Every stored run under `contentDir`, those a checkout left out included. A run that is lost stops by name. */
export function storedRuns(contentDir: string): string[] {
  const tracked = [...trackedContent(resolve(contentDir))]
  const lost: string[] = []
  const runs = Object.values(RUN_DIRS).flatMap((name) => {
    const dir = join(resolve(contentDir), name)
    const isRun = (path: string) => dirname(path) === dir && path.endsWith(".json") && basename(path) !== "unified.json"
    const onDisk = existsSync(dir) ? readdirSync(dir).map((file) => join(dir, file)) : undefined
    const inGit = tracked.filter(([path]) => isRun(path))
    const there = new Set([
      ...(onDisk ?? []).filter(isRun),
      ...inGit.flatMap(([path, file]) => (file.leftOut ? path : [])),
    ])
    if (!onDisk && !tracked.some(([path]) => dirname(path) === dir)) {
      throw new Error(`${dir}: missing required probe directory`)
    }
    lost.push(...inGit.flatMap(([path]) => (there.has(path) ? [] : path)))
    return [...there].sort()
  })
  if (lost.length > 0) {
    const more = lost.length > 10 ? ` and ${lost.length - 10} more` : ""
    throw new Error(
      `${lost.length} stored run(s) that Git tracks are not in this checkout: ${lost.slice(0, 10).join(", ")}${more}`,
    )
  }
  if (resolve(contentDir) === CONTENT_DIR && runs.length === 0) throw new Error(`${contentDir}: no stored run at all`)
  return runs
}

/** A stored file's bytes: from the disk, or from Git if the checkout left it out. Undefined if neither has it. */
export function readStored(path: string): Buffer | undefined {
  try {
    return readFileSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const blob = leftOut(resolve(path))
  return blob === undefined ? undefined : readBlob(resolve(path), blob)
}

export const isStored = (path: string): boolean => existsSync(path) || leftOut(resolve(path)) !== undefined

type DiskTarget =
  | { kind: "absent" }
  | { kind: "file"; bytes: Buffer }
  | { kind: "non-file"; what: string }

function readDiskForSave(path: string): DiskTarget {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return { kind: "absent" }
  if (!stat.isFile()) {
    const what = stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "directory" : "non-regular file"
    return { kind: "non-file", what }
  }
  return { kind: "file", bytes: readFileSync(path) }
}

function checkSaveTarget(path: string, bytes: Uint8Array, what: string): DiskTarget {
  const resolved = resolve(path)
  const indexed = trackedEntry(resolved)
  const gitDiffers = indexed !== undefined && !readBlob(resolved, indexed.blob).equals(bytes)
  const disk = readDiskForSave(resolved)
  if (disk.kind === "non-file") {
    const side = gitDiffers ? "Git index and disk" : "disk"
    throw new Error(`Refusing to overwrite a ${disk.what} with ${what} at ${path} (${side})`)
  }
  const diskDiffers = disk.kind === "file" && !disk.bytes.equals(bytes)
  if (gitDiffers || diskDiffers) {
    const side = gitDiffers && diskDiffers ? "Git index and disk" : gitDiffers ? "Git index" : "disk"
    throw new Error(`Refusing to overwrite a different ${what} at ${path} (differs from ${side})`)
  }
  return disk
}

/**
 * Refuse to put different bytes in a stored file's place: checks BOTH Git's index (whenever tracked, whether on disk,
 * left out by sparse-checkout, or deleted by hand) and any existing entry on disk, naming the path and whichever
 * side(s) differ. Symlinks and directories on disk are refused as non-files.
 */
export function refuseDifferent(path: string, bytes: Uint8Array, what: string): void {
  checkSaveTarget(path, bytes, what)
}

/**
 * Save a stored file exclusively. Concurrent placement of the same bytes succeeds: two branches placing the same hash
 * must both compose, so "exists and verifies" is never a conflict. Different bytes in Git's index or on disk are loud.
 * A file the checkout left out is written too, because `git add` refuses a path that is not on disk; a tracked file
 * deleted by hand is written back with the same bytes and reports "created" (matching `isStored === false`). On EEXIST
 * only a real on-disk regular file with identical bytes counts as "existing".
 */
export function saveStored(path: string, bytes: Uint8Array, what: string): "created" | "existing" {
  const initial = checkSaveTarget(path, bytes, what)
  if (initial.kind === "file") return "existing"
  const outcome = isStored(path) ? "existing" : "created"
  mkdirSync(dirname(path), { recursive: true })
  let descriptor: number
  try {
    descriptor = openSync(path, "wx")
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST")
      throw new Error(`Cannot place ${what} at ${path}`, { cause })
    const disk = checkSaveTarget(path, bytes, what)
    if (disk.kind !== "file") {
      throw new Error(`Refusing to treat missing destination as existing ${what} at ${path} (disk)`)
    }
    return "existing"
  }
  try {
    writeFileSync(descriptor, bytes)
  } finally {
    closeSync(descriptor)
  }
  return outcome
}

const open = new Map<string, { request: number; reply: number }>()
/** One `git cat-file` stays open for the process: one per file costs 5 ms, and a build shows 11,649 screenshots. */
export function readBlob(path: string, blob: string): Buffer {
  const root = path.startsWith(CONTENT_DIR + sep) ? dirname(CONTENT_DIR) : join(dirname(path), "..", "..")
  if (!open.has(root)) open.set(root, openGit(root))
  const { request, reply } = open.get(root)!
  const take = (size: number) => {
    const bytes = Buffer.allocUnsafe(size)
    for (let got = 0; got < size;) {
      const read = readSync(reply, bytes, got, size - got, null)
      if (read === 0) throw new Error(`${path}: git cat-file stopped while it answered for ${blob}`)
      got += read
    }
    return bytes
  }
  writeSync(request, `${blob}\n`)
  let header = ""
  while (!header.endsWith("\n")) header += take(1).toString("latin1")
  const size = /^[0-9a-f]+ blob (\d+)\n$/u.exec(header)?.[1]
  if (size === undefined) throw new Error(`${path}: Git tracks it but answers "${header.trim()}"`)
  return take(Number(size) + 1).subarray(0, -1) // Git ends each file with a newline of its own.
}

function openGit(root: string): { request: number; reply: number } {
  const dir = mkdtempSync(join(tmpdir(), "terminfo-git-"))
  const [request, reply] = [join(dir, "request"), join(dir, "reply")]
  execFileSync("mkfifo", [request, reply])
  const command = 'exec git cat-file --batch < "$0" > "$1"'
  spawn("sh", ["-c", command, request, reply], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  }).unref()
  const git = { request: openSync(request, "w"), reply: openSync(reply, "r") }
  rmSync(dir, { recursive: true })
  return git
}
