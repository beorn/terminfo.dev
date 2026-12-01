/**
 * @failure Missing or malformed required page metadata silently removes route slugs, tags or terminal labels.
 * @level l0
 * @consumer Dynamic feature routes and site metadata consumers.
 * @testonly none
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test, vi } from "vitest"
import type { SelectedProjection } from "../docs/data/selected-results.ts"

const contentDir = join(dirname(fileURLToPath(import.meta.url)), "..", "content")

const fixture = vi.hoisted(() => ({ path: "", catalogs: {} as Record<string, string> }))
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>()
  return {
    ...fs,
    readFileSync(path: string, encoding?: BufferEncoding) {
      const source =
        path.endsWith("/content/features.json") && fixture.path
          ? fixture.path
          : (Object.entries(fixture.catalogs).find(([name]) => path.endsWith(`/content/${name}.json`))?.[1] ?? path)
      return encoding ? fs.readFileSync(source, encoding) : fs.readFileSync(source)
    },
  }
})

// Metadata tests do not need to parse the populated archive on every retry.
vi.mock("../docs/data/current-results.ts", () => ({
  loadCurrentResults: () => ({
    projection: {
      contexts: {},
      versions: {},
      history: {},
      workingOriginals: {},
      table: {},
      exclusions: [],
      treeSuiteId: "fixture",
    } satisfies SelectedProjection,
  }),
  compatibilitySubjects: () => new Map(),
  // #33600: probes.data reads the same-suite join for every chosen subject; this fixture has no contexts,
  // so the joined map is empty and every cell falls back to its stored status.
  joinedAppCells: () => new Map(),
  // fae35d2c7 gave the site a setup classifier; this fixture has no contexts, so every context is
  // unclassified rather than settled, and nothing is undecidable.
  classifyProjectionSetups: () => ({ standings: new Map(), undecidable: [] }),
}))

test.each(["missing", "malformed", "non-object"] as const)(
  "required features.json %s failure is loud and retryable",
  async (failure) => {
    const directory = mkdtempSync(join(tmpdir(), "terminfo-features-meta-"))
    fixture.path = join(directory, "features.json")
    if (failure === "malformed") writeFileSync(fixture.path, "{")
    if (failure === "non-object") writeFileSync(fixture.path, "[]")
    vi.resetModules()

    try {
      const { loadFeatures } = await import("@terminfo/catalog")
      const { featureSlug, getFeaturesForTag } = await import("../docs/data/load-probes.ts")
      expect(() => loadFeatures(contentDir)).toThrow(/content\/features\.json/)

      writeFileSync(
        fixture.path,
        JSON.stringify({
          $comment: "editorial metadata",
          "sgr.bold": {
            name: "Bold",
            slug: "bold-custom",
            tags: ["ecma-48"],
            probeStatus: "partial",
            sequence: "\\x1b[1m",
            body: "Bold sets the bold attribute.",
            probe: "Send SGR 1 and read the cell.",
            baseline: "supported",
          },
        }),
      )
      const metadata = loadFeatures(contentDir)
      expect(metadata).not.toHaveProperty("$comment")
      expect(metadata["sgr.bold"]).toMatchObject({
        name: "Bold",
        slug: "bold-custom",
        tags: ["ecma-48"],
        probeStatus: "partial",
        sequence: "\\x1b[1m",
      })
      expect(featureSlug("sgr.bold")).toBe("bold-custom")
      expect(getFeaturesForTag("ecma-48")).toContain("sgr.bold")
    } finally {
      fixture.path = ""
      vi.resetModules()
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

// Required page catalogs must reject invalid roots and retain the resource path;
// the feature-only loader test cannot exercise terminal, annotation or category catalogs.
test.each(["terminals", "annotations", "categories"] as const)(
  "page data rejects damaged %s metadata and retries",
  async (name) => {
    // Read the real categories catalog BEFORE the mock redirects this path: the scope derivation
    // (`slice()`) needs a category for every feature prefix, so a valid fixture must carry all 13.
    const realCategories = JSON.parse(readFileSync(join(contentDir, "categories.json"), "utf8")) as Record<
      string,
      unknown
    >
    const directory = mkdtempSync(join(tmpdir(), "terminfo-page-meta-"))
    mkdirSync(join(directory, "content"))
    const path = join(directory, "content", `${name}.json`)
    fixture.catalogs[name] = path
    vi.resetModules()
    try {
      const { loadFullProbes } = await import("../docs/data/probes.data.ts")
      await expect(loadFullProbes()).rejects.toThrow(`${name}.json`)
      const invalidCatalogs = ["[]", "null", "{"]
      if (name === "terminals") invalidCatalogs.push('{"kitty":null}', '{"kitty":[]}', '{"kitty":"Kitty"}')
      for (const invalid of invalidCatalogs) {
        writeFileSync(path, invalid)
        await expect(loadFullProbes(), invalid).rejects.toThrow(`/content/${name}.json`)
      }
      const valid =
        name === "terminals"
          ? {
              kitty: {
                label: "Kitty fixture",
                slug: "kitty-fixture",
                url: "https://example.invalid/kitty",
                description: "A terminal fixture.",
                body: "<p>A terminal fixture.</p>",
              },
            }
          : name === "annotations"
            ? { "kitty:sgr.bold": { note: "fixture" } }
            : { ...realCategories, sgr: { ...(realCategories.sgr as Record<string, unknown>), label: "Styles" } }
      writeFileSync(path, JSON.stringify(valid))
      const data = await loadFullProbes()
      if (name === "terminals") expect(data.meta).toMatchObject(valid)
      else if (name === "annotations") expect(data.annotations).toEqual(valid)
      else expect(data.categoryLabels).toMatchObject({ sgr: "Styles" })
    } finally {
      delete fixture.catalogs[name]
      vi.resetModules()
      rmSync(directory, { recursive: true, force: true })
    }
  },
)

test("prepared client JSON preserves the computed fixture projection", async () => {
  const root = join(import.meta.dirname, "..")
  const directory = mkdtempSync(join(tmpdir(), "terminfo-client-parity-"))
  vi.stubEnv("TERMINFO_SITE_OUT_DIR", directory)
  try {
    const { default: loader, loadClientProbes } = await import("../docs/data/probes.data.ts")
    const { createBuildMetadata } = await import("./build-metadata.ts")
    const computed = await loadClientProbes()
    expect(computed).not.toHaveProperty("selected")
    mkdirSync(join(directory, "content"))
    writeFileSync(
      join(directory, "content", "probes.json"),
      JSON.stringify({
        sourceCommit: createBuildMetadata(root).sourceCommit,
        workingRunId: null,
        data: computed,
      }),
    )
    expect(loader.load()).toEqual(computed)
  } finally {
    vi.unstubAllEnvs()
    // raw-delete-allow: only this test's own mkdtemp fixture; standalone CI has no removely dependency.
    rmSync(directory, { recursive: true, force: true })
  }
})
