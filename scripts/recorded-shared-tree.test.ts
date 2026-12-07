/**
 * @failure A source identity recorded before #41684 reads without its shared/ tree, so the site's change
 *   fingerprint for every vterm and Termless row differs from the next run's and the move reads "not comparable";
 *   or a malformed recorded sharedTreeOid is accepted.
 * @level l1
 * @consumer parseRun's runtimeIdentity read, which loadStoredRuns (site build, corpus placement) uses
 * @testonly none
 * @reach fs-read vendor/terminfo.dev/content/features.json vendor/terminfo.dev/content/suites/**
 * @reach fs-walk vendor/terminfo.dev/content/probes-libs
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"
import { loadFeatures } from "@terminfo/catalog"
import { RECORDED_SHARED_TREES, parseRun, parseSuiteManifest } from "@terminfo/run-parser"

const CONTENT = fileURLToPath(new URL("../content", import.meta.url))

const CATALOG = Object.keys(loadFeatures(CONTENT))

function parseStored(dir: string, name: string, source = readFileSync(join(CONTENT, dir, name), "utf8")) {
  const raw = JSON.parse(source) as { probeHash: string }
  const suitePath = join(CONTENT, "suites", `${raw.probeHash}.json`)
  const suites = new Map([[raw.probeHash, parseSuiteManifest(suitePath, readFileSync(suitePath, "utf8"))]])
  return parseRun(`${dir}/${name}`, source, CATALOG, suites)
}

test("every committed source identity reads with the shared/ tree its recorded commit fixes (#41684)", () => {
  // Only lib runs record a source identity; the text filter keeps this to those runs, read as the site reads them.
  const sources = readdirSync(join(CONTENT, "probes-libs"))
    .filter((name) => name.endsWith(".json"))
    .filter((name) => readFileSync(join(CONTENT, "probes-libs", name), "utf8").includes('"treeOid"'))
    .flatMap((name) => {
      const id = parseStored("probes-libs", name).runtimeIdentity
      return id?.kind === "js" && id.integrity.kind === "source" ? [{ name, integrity: id.integrity }] : []
    })
  // The census at #41684: 22 source identities, 11 commits, none unknown.
  expect(sources).toHaveLength(22)
  expect(new Set(sources.map(({ integrity }) => integrity.revision))).toEqual(
    new Set(Object.keys(RECORDED_SHARED_TREES)),
  )
  for (const { name, integrity } of sources) {
    expect(integrity.sharedTreeOid, name).toBe(RECORDED_SHARED_TREES[integrity.revision])
  }
}, 30_000)

test("a recorded sharedTreeOid is kept as recorded, and a malformed one is refused (#41684)", () => {
  const name = "vterm-0.15.0-linux-1d0d07b8-2821-4fe8-9a58-07e50f7a6ae3.json"
  const raw = JSON.parse(readFileSync(join(CONTENT, "probes-libs", name), "utf8")) as {
    runtimeIdentity: { integrity: Record<string, unknown> }
  }
  const read = (sharedTreeOid: unknown) => {
    raw.runtimeIdentity.integrity.sharedTreeOid = sharedTreeOid
    const run = parseStored("probes-libs", name, JSON.stringify(raw))
    const id = run.runtimeIdentity
    return id?.kind === "js" && id.integrity.kind === "source" ? id.integrity.sharedTreeOid : "not a source identity"
  }
  expect(read("1d91d20d0b15fb9dfba76206e4852dbb0fa51351")).toBe("1d91d20d0b15fb9dfba76206e4852dbb0fa51351")
  expect(read(null)).toBeNull()
  expect(() => read("1d91d20d")).toThrow("sharedTreeOid must be a 40-hex tree oid or null")
})

test("a source sibling's recorded pack is kept as recorded, and a malformed one is refused (#41708)", () => {
  const name = "vterm-0.15.0-linux-1d0d07b8-2821-4fe8-9a58-07e50f7a6ae3.json"
  const raw = JSON.parse(readFileSync(join(CONTENT, "probes-libs", name), "utf8")) as {
    runtimeIdentity: { integrity: Record<string, unknown> }
  }
  const read = (pack: unknown) => {
    raw.runtimeIdentity.integrity.pack = pack
    const run = parseStored("probes-libs", name, JSON.stringify(raw))
    const id = run.runtimeIdentity
    return id?.kind === "js" && id.integrity.kind === "source" ? id.integrity.pack : "not a source identity"
  }
  const pack = { directory: "packages/vterm", sha256: "a".repeat(64) }
  expect(read(pack)).toEqual(pack)
  expect(() => read({ directory: "packages/vterm", sha256: "abc" })).toThrow("pack.sha256 must be SHA256")
  expect(() => read("packages/vterm")).toThrow("pack must be an object")
})
