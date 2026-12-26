/**
 * Generate the terminfo.dev v3 JSON API.
 *
 * Outputs:
 *   api/v3/data.json              — current sealed results
 *   api/v3/evidence|runs|traces/  — exact-run documents and their artifacts
 *
 * `/api/v1` is frozen: its committed bytes under docs/public/api/v1/ are no
 * longer generated. `/api/v2` was never public and has no generator.
 *
 * Standalone `bun scripts/generate-api.ts` writes a v3 API into the
 * source-public tree for local inspection. VitePress buildEnd passes the
 * ignored build outDir so `bun run build` emits fresh deploy artifacts
 * without dirtying the source tree.
 */
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  unlinkSync,
  rmdirSync,
  lstatSync,
} from "node:fs"
import { createHash } from "node:crypto"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { classifyProjectionSetups, compatibilitySubjects, loadCurrentResults } from "../docs/data/current-results.ts"
import { parseJsonStrict } from "@terminfo/run-parser"
import { loadFeatures, loadTerminals } from "@terminfo/catalog"
import { originalRunFor, readVerifiedArtifact } from "../docs/data/selected-results.ts"
import { composeWorkingView, siteWorkingRun, type LoadedWorkingRun } from "../docs/data/working-runs.ts"
import { publicResults, type HistoricalCellEvidence } from "../docs/data/public-results.ts"
import { storedCounts } from "../docs/data/release-scope.ts"
import { publicFeatureIds, withPublicName } from "../docs/data/public-features.ts"
import { buildCardModel, cardStepCode, modeKnowledgeSentence } from "../docs/.vitepress/theme/card-explain.ts"
import { noResultPlainSentence } from "../docs/data/result-categories.ts"
import { validateMeasuredCard, validateUntestableCard } from "./validate-style5-cards.ts"
import { proveRedCard, cardProofViolations, runFacts, type RunFacts } from "../docs/.vitepress/theme/card-proof.ts"
import type { CurrentTraceDocument } from "../docs/data/run-trace.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, "..")
const docsDir = join(root, "docs")
const publicDir = join(docsDir, "public")
const contentDir = join(root, "content")
// Cloudflare Pages Free-plan limits (25 MiB per asset, 20,000 files per deployment).
const maxAssetBytes = 25 * 1024 * 1024
const maxOutputFiles = 20_000

function writeAsset(path: string, data: string | Buffer): void {
  const bytes = typeof data === "string" ? Buffer.byteLength(data, "utf8") : data.byteLength
  if (bytes > maxAssetBytes) {
    throw new Error(`${path}: ${bytes} bytes exceeds the ${maxAssetBytes}-byte Cloudflare Pages asset limit`)
  }
  writeFileSync(path, data)
}

/**
 * Check the complete deployment tree, including files written by VitePress after API generation. It also
 * reports the run trace documents, which stay out of data.json, and each data.json's size.
 */
export function assertDeploymentLimits(dir: string): {
  fileCount: number
  fileLimit: number
  fileHeadroom: number
  traceFiles: number
  traceBytes: number
  dataJsonBytes: Record<string, number>
} {
  let fileCount = 0
  let traceFiles = 0
  let traceBytes = 0
  const dataJsonBytes: Record<string, number> = {}
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`${path}: symlink in deployment output`)
      if (entry.isDirectory()) {
        visit(path)
      } else if (entry.isFile()) {
        const bytes = lstatSync(path).size
        if (bytes > maxAssetBytes) {
          throw new Error(`${path}: ${bytes} bytes exceeds the ${maxAssetBytes}-byte Cloudflare Pages asset limit`)
        }
        fileCount++
        const relative = path.slice(dir.length + 1)
        if (/^api\/v[23]\/traces\//.test(relative)) {
          traceFiles++
          traceBytes += bytes
        } else if (/^api\/v[123]\/data\.json$/.test(relative)) dataJsonBytes[relative] = bytes
      } else {
        throw new Error(`${path}: unexpected deployment output type`)
      }
    }
  }
  visit(dir)
  if (fileCount > maxOutputFiles) {
    throw new Error(`${dir}: ${fileCount} files exceeds the ${maxOutputFiles}-file Cloudflare Pages Free-plan limit`)
  }
  if (fileCount === 0) throw new Error(`${dir}: deployment output contains no files`)
  const fileHeadroom = maxOutputFiles - fileCount
  return { fileCount, fileLimit: maxOutputFiles, fileHeadroom, traceFiles, traceBytes, dataJsonBytes }
}

/**
 * A published API document as a STORED shape (#33600): every `counts` object goes through `storedCounts`, so a
 * NON-zero derived bucket refuses naming the document and a zero one is dropped. The counts it is handed are already
 * the public ones (#37341 D6: `publicResults` leaves the undecided keys out). The v3 documents are keyed by the
 * original run's sha256; `where` names the file in that refusal.
 */
export const storedDocument = <T>(document: T, where: string): T =>
  JSON.parse(
    JSON.stringify(document, (key, value: unknown) =>
      key === "counts" && value && typeof value === "object" && !Array.isArray(value)
        ? storedCounts(value as Record<string, number>, where)
        : value,
    ),
  ) as T

// --- Types ---

interface FeatureMeta {
  name: string
  slug?: string
  url?: string
  tags?: string[]
  group?: string
  body?: string
  probe?: string
  baseline?: string
}

interface ApiFeature {
  name: string
  category: string
  slug: string
  url?: string
  tags?: string[]
  baseline?: string
}

// --- Loaders ---

function loadFeaturesJson(): Record<string, FeatureMeta> {
  return Object.fromEntries(
    Object.entries(loadFeatures(contentDir)).map(([id, entry]) => [id, withPublicName(id, entry)]),
  )
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

// --- Main ---

/** Replace only previously emitted, byte-matching files; unknown surviving artifacts fail by path. */
function writeEvidence(
  out: string,
  documents: ReturnType<typeof publicResults>["documents"],
  runDocuments: ReadonlyMap<string, Buffer>,
  captureImages: ReadonlyMap<string, string>,
  contentDir: string,
): void {
  const expected = new Map<string, Buffer>()
  for (const [url, { bytes, document }] of documents) {
    expected.set(url.slice(1), Buffer.from(bytes))
    // A run's trace holds no captures: they stay behind presentation review. Discriminate trace
    // documents by their trace path / identity header, never by `cells` (per-run evidence documents
    // also key approved cells under `cells`).
    const frames: Array<{ sha256: string; kind?: string }> = []
    if (url.startsWith("/api/v3/traces/") || "identity" in document) {
      // Trace documents carry no frame or screenshot artifacts.
    } else if ("qualification" in document) {
      for (const shape of document.qualification.shapes) {
        if (shape.frames) frames.push(...shape.frames)
      }
    } else {
      const cells: Record<string, HistoricalCellEvidence> = document.cells
      for (const cell of Object.values(cells)) {
        if (cell.record.screenshot) frames.push({ ...cell.record.screenshot, kind: undefined })
        if (cell.record.frames) frames.push(...cell.record.frames)
      }
    }
    for (const frame of frames) {
      const text = frame.kind === "text-cells"
      const path = `artifacts/${frame.sha256}.${text ? "txt" : "png"}`
      if (!expected.has(path)) {
        expected.set(
          path,
          readVerifiedArtifact(
            contentDir,
            `sha256:${frame.sha256}`,
            document.runId,
            text ? "text-snapshot" : "screenshot",
          ),
        )
      }
    }
  }
  for (const [url, bytes] of runDocuments) expected.set(url.slice(1), bytes)
  for (const [url, blobPath] of captureImages) {
    const relative = url.slice(1)
    const bytes = readFileSync(blobPath)
    const match = /^api\/v3\/captures\/([0-9a-f]{64})\.png$/.exec(relative)
    if (!match || createHash("sha256").update(bytes).digest("hex") !== match[1]) {
      throw new Error(`${blobPath}: cached capture digest mismatch for ${url}`)
    }
    expected.set(relative, bytes)
  }
  const inventoryPath = join(out, "api", "v3", "evidence-files.json")
  const owned = new Map<string, string>()
  const isOwnedPath = (path: string) =>
    /^(?:artifacts\/[a-f0-9]{64}\.(?:png|txt)|api\/v3\/evidence\/[a-f0-9]{64}(?:\.json|\/[A-Za-z0-9_.%~-]+\.json)|api\/v3\/(?:runs|traces)\/[a-f0-9]{64}\.json|api\/v3\/captures\/[a-f0-9]{64}\.png)$/.test(
      path,
    )
  if (existsSync(inventoryPath)) {
    if (lstatSync(inventoryPath).isSymbolicLink()) throw new Error(`${inventoryPath}: evidence inventory is a symlink`)
    const prior = parseJsonStrict(inventoryPath, readFileSync(inventoryPath, "utf8"))
    if (!isRecord(prior) || prior.version !== 1 || !Array.isArray(prior.files)) {
      throw new Error(`${inventoryPath}: invalid generated evidence inventory`)
    }
    for (const row of prior.files) {
      if (
        !isRecord(row) ||
        typeof row.path !== "string" ||
        !isOwnedPath(row.path) ||
        typeof row.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(row.sha256) ||
        owned.has(row.path)
      ) {
        throw new Error(
          `${inventoryPath}: invalid generated evidence file ${isRecord(row) ? String(row.path) : "record"}`,
        )
      }
      owned.set(row.path, row.sha256)
    }
  }
  const existing = new Map<string, Buffer>()
  const visit = (relative: string): void => {
    const path = join(out, relative)
    if (!existsSync(path)) return
    if (lstatSync(path).isSymbolicLink()) throw new Error(`${path}: evidence directory is a symlink`)
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`
      if (entry.isSymbolicLink()) throw new Error(`${join(out, child)}: evidence artifact is a symlink`)
      if (entry.isDirectory()) visit(child)
      else if (entry.isFile()) existing.set(child, readFileSync(join(out, child)))
      else throw new Error(`${join(out, child)}: unexpected evidence artifact type`)
    }
  }
  visit("artifacts")
  visit("api/v3/evidence")
  visit("api/v3/runs")
  visit("api/v3/traces")
  visit("api/v3/captures")
  // Check the complete population before performing any replacement or withdrawal.
  for (const [relative, bytes] of existing) {
    if (expected.get(relative)?.equals(bytes)) continue
    if (owned.get(relative) !== createHash("sha256").update(bytes).digest("hex")) {
      throw new Error(`${join(out, relative)}: unapproved or modified evidence artifact`)
    }
  }
  const prunedDirs = new Set<string>()
  for (const [relative] of existing) {
    if (!expected.has(relative)) {
      const fullPath = join(out, relative)
      unlinkSync(fullPath)
      prunedDirs.add(dirname(fullPath))
    }
  }
  for (const dir of prunedDirs) {
    if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir)
  }
  for (const [relative, bytes] of expected) {
    const path = join(out, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeAsset(path, bytes)
  }
  mkdirSync(dirname(inventoryPath), { recursive: true })
  writeAsset(
    inventoryPath,
    JSON.stringify(
      {
        version: 1,
        files: [...expected]
          .map(([path, bytes]) => ({
            path,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          }))
          .sort((a, b) => a.path.localeCompare(b.path)),
      },
      null,
      2,
    ) + "\n",
  )
}

export async function generateApi(
  outDir?: string,
  options: {
    contentDir?: string
    /** The hourly working run to show beside reviewed answers; undefined reads TERMINFO_SITE_WORKING_RUNS_DIR. */
    working?: LoadedWorkingRun | null
  } = {},
): Promise<{
  dataPath: string
  fileCount: number
  fileLimit: number
  fileHeadroom: number
}> {
  // Tests pass a checked-in content root (#30764); the site always uses the repository's own content/.
  const resultsDir = options.contentDir ?? contentDir
  const featuresJson = loadFeaturesJson()
  const { projection } = await loadCurrentResults(resultsDir)
  const reviewed = compatibilitySubjects(projection, resultsDir)
  const published = publicResults(projection, reviewed)
  // One classification, shared with the preview: a context is its app group's newest setup or strictly behind it, and
  // a context with no evidence is named rather than left to read as current (@cto 026fd6fd rules 1-4).
  const setups = classifyProjectionSetups(projection)
  // The internal preview's hourly raw view: read beside the accepted projection, never folded into it, so every
  // accepted field below is byte-identical with or without it, and an unset variable emits no `working` key at all.
  const working = options.working === undefined ? await siteWorkingRun() : options.working
  const workingView = working ? composeWorkingView(projection, reviewed, working) : null
  const runDocuments = new Map<string, Buffer>()
  // #37341 D6 (@cto 97ba8eea): the API lists the public catalogue, as every public page does; the nine environment
  // positions (device.env-*) are not public, so neither the features map nor catalogIds names them.
  const allFeatureIds = new Set(publicFeatureIds(featuresJson))

  // Build features map
  const features: Record<string, ApiFeature> = {}
  for (const id of [...allFeatureIds].sort()) {
    const meta = featuresJson[id]
    const [category] = id.split(".")
    if (!category) throw new Error(`Invalid feature ID ${id}`)
    features[id] = {
      name: meta?.name ?? id,
      category,
      slug: meta?.slug ?? id.replaceAll(".", "-"),
      ...(meta?.url && { url: meta.url }),
      ...(meta?.tags?.length && { tags: meta.tags }),
      ...(meta?.baseline && { baseline: meta.baseline }),
    }
  }

  // Original immutable run documents remain separate from composed context summaries.
  type CurrentVersion = (typeof published.projection.versions)[string][number]
  // A published run document is ~60 KB (303 documents, 18 MB, 2026-12-08), not the ~9 MB this once assumed: serializing
  // all 512 references takes 0.7 s, while the forced collection every five references that 33549/#33556 added cost
  // 37-106 s and saved only 0.09-0.16 GiB of peak (2.14 vs 2.23-2.30 GiB, under the 3 GiB line). So no collection here.
  // Each version object is serialized once (375 of 512 references); a distinct object for an already-written url is
  // still serialized and compared, so the conflict refusal below keeps its reach.
  const refs = new Map<CurrentVersion, ReturnType<typeof serializeRef>>()
  const serializeRef = (version: CurrentVersion) => {
    const url = `/api/v3/runs/${version.sha256}.json`
    const bytes = Buffer.from(JSON.stringify(storedDocument(version, url)) + "\n")
    const prior = runDocuments.get(url)
    if (prior && !prior.equals(bytes)) throw new Error(`Conflicting current run document ${url}`)
    runDocuments.set(url, bytes)
    const { results: _results, ...metadata } = version
    return { ...metadata, url, documentSha256: createHash("sha256").update(bytes).digest("hex") }
  }
  const currentRef = (version: CurrentVersion) => {
    let ref = refs.get(version)
    if (!ref) refs.set(version, (ref = serializeRef(version)))
    return ref
  }
  const currentGroups = (groups: Record<string, CurrentVersion[]>) =>
    Object.fromEntries(Object.entries(groups).map(([key, versions]) => [key, versions.map(currentRef)]))
  const currentData = {
    version: 3,
    generated:
      Object.values(published.projection.contexts)
        .flatMap((context) => Object.values(context.sources).map((source) => source.measuredAt))
        .sort()
        .at(-1) ?? "",
    // #37341 Q4, D2, D6: the published statuses are the decided ones; a result we haven't decided is absent.
    methodology: {
      revision: "2026-11-21-decided-results",
      statuses: ["supported", "unsupported", "untestable", "app-only"],
      score:
        "score.supported counts Supported results of score.all graded catalog positions. Tested is the sum of the decided counts: supported, unsupported and untestable. Library cells for features that require an app window publish status app-only outside the graded denominator.",
      completion:
        "A context is complete when every graded feature has a decided result. Absent required contexts remain incomplete.",
      historical: { v1: "/api/v1/data.json" },
      evidence: "Captures, free-form reasons and diagnostics require the separate exact-run presentation decision.",
    },
    features,
    catalogIds: [...allFeatureIds].sort(),
    contextCount: published.projection.contextCount,
    ...(published.projection.contextCount === 0 && {
      message: "No current sealed runs; historical results remain available.",
    }),
    contexts: Object.fromEntries(
      Object.entries(published.projection.contexts).map(([key, context]) => [
        key,
        {
          ...context,
          // #37341 D6 (@cto 87f47f5f): a context's catalogIds is its public catalogue view, so it names public ids only,
          // like the top-level catalogIds. Each run receipt under sources keeps every position its run measured (D132 B).
          catalogIds: context.catalogIds.filter((id) => allFeatureIds.has(id)),
          sources: Object.fromEntries(
            Object.keys(context.sources).map((runId) => {
              const original = originalRunFor(published.projection, key, runId)
              return [runId, currentRef(original)]
            }),
          ),
        },
      ]),
    ),
    versions: currentGroups(published.projection.versions),
    history: currentGroups(published.projection.history),
    exclusions: published.projection.exclusions,
    undecidableSetups: setups.undecidable,
    ...(workingView && {
      working: {
        ...workingView,
        contexts: workingView.contexts.map(({ counts: _counts, positions: _positions, ...context }) => context),
      },
    }),
  }
  // Style 5 build check (#38269, card-style5-rule-0010.md, style5-review-0200.md): fail the build loudly
  // if ANY published measured card violates Expected/Received/verdict/column/fence/method rules, OR if ANY
  // published Untestable card lacks a specific reason.
  const cardViolations: string[] = []
  let validatedMeasuredCards = 0
  let validatedUntestableCards = 0
  // Rules 14 and 20: the build prints how many wordings are held for a reason it cannot name, and how many
  // Unsupported cards have no low-level value for the strip.
  let untestableReasoned = 0
  let measuredNoLowLevel = 0
  let measuredApp = 0
  let steppedCards = 0
  // Part C of @cpo/term's second repair list (25 Dec): every red card, and how many keep a marked step or an example.
  let redCards = 0
  let redWithMark = 0
  let redWithExample = 0
  let redWithNeither = 0
  let redMarkMoved = 0
  let redMarkWithheld = 0
  let redMarkReply = 0
  let redMarkRow = 0
  let redMarkCommand = 0
  const redProved = new Map<string, number>()
  let steppedWithoutMark = 0
  let supportedStepped = 0
  let supportedWithoutMark = 0
  let unsupportedStepped = 0
  let unsupportedWithoutMark = 0
  let readoutMarkOnly = 0
  // A Supported card whose run stored only a mode answer may say only that the terminal knows the mode. If its
  // words claim the effect, the build refuses the head.
  let modeOnlyCards = 0
  const modeOnlyClaims: string[] = []
  const noMarkAtAll: string[] = []
  const noMarkKinds = new Map<string, number>()
  const untestableHeld: string[] = []
  // Rule 4: the step that decides a result shows its command. Counted apart: data too long to read (its start and
  // size stand there), a run that recorded no command, and a step that sends none (a key press, a value at launch).
  let judgedSteps = 0
  let judgedCut = 0
  let judgedNotRecorded = 0
  const judgedHidden = new Map<string, number>()
  const judgedNoCommand = new Map<string, number>()
  // Both stay at 0: a step that only says "Escape sequence", and an Expected strip with a placeholder in its reply.
  const stepsUnnamed = new Map<string, number>()
  const stripsOpen = new Map<string, number>()
  const GENERIC_UNTESTABLE =
    /^(?:This terminal could not be tested for this feature, so nothing was sent\.|On this terminal, that cannot show whether the feature works\.)$/
  const runMetaByTraceUrl = new Map<string, { subjectName: string; subjectKind?: string }>()
  for (const context of Object.values(published.projection.contexts)) {
    for (const source of Object.values(context.sources)) {
      if (source.trace?.url) {
        runMetaByTraceUrl.set(source.trace.url, {
          subjectName: source.subject.id,
          subjectKind: source.subject.kind,
        })
      }
    }
  }
  // Part C's C2 needs another terminal's own stored reply for the same test: one reading of the drawn documents,
  // keyed by the name an example credits. First one wins, which is the context the pages draw first.
  // An example credits a terminal by the name the card types ("Kitty", "vterm"), which is not always its label, so
  // the reading accepts a label, a slug or an id, compared without case or punctuation.
  const credited = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "")
  const slugByName = new Map<string, string>()
  for (const [id, entry] of Object.entries(loadTerminals(resultsDir))) {
    const e = entry as { label?: string; slug?: string }
    for (const name of [e.label, e.slug, id]) {
      if (!name) continue
      const key = credited(name)
      if (!slugByName.has(key)) slugByName.set(key, id)
    }
  }
  const storedBySubjectFeature = new Map<string, RunFacts>()
  for (const [url, { document }] of published.documents) {
    if (!url.startsWith("/api/v3/traces/") || !("featureResults" in document)) continue
    const meta = runMetaByTraceUrl.get(url)
    const slug = meta?.subjectName
    if (!slug) continue
    for (const [featureId, cell] of Object.entries((document as CurrentTraceDocument).featureResults)) {
      if (!allFeatureIds.has(featureId)) continue
      const key = `${slug}\u0000${featureId}`
      const facts = runFacts(
        (cell as { events?: never }).events,
        cell.status,
        (cell as { decidingReply?: string | null }).decidingReply,
        (cell as { storedReport?: string | null }).storedReport,
      )
      const kept = storedBySubjectFeature.get(key)
      // A subject has one run per context and only one of them is the result its page draws. Keep the reading that
      // can prove the reply: a Supported one with an answer, else the first one seen.
      const rank = (f: RunFacts): number => (f.status === "supported" ? 2 : 0) + (f.answered.length > 0 ? 1 : 0)
      const better = kept === undefined || rank(facts) > rank(kept)
      if (better) storedBySubjectFeature.set(key, facts)
    }
  }
  const exampleOracle = (label: string, featureId: string): RunFacts | undefined => {
    const slug = slugByName.get(credited(label))
    return slug === undefined ? undefined : storedBySubjectFeature.get(`${slug}\u0000${featureId}`)
  }
  for (const [url, { document }] of published.documents) {
    if (!url.startsWith("/api/v3/traces/") || !("featureResults" in document)) continue
    const traceDoc = document as CurrentTraceDocument
    const meta = runMetaByTraceUrl.get(url)
    for (const [featureId, cell] of Object.entries(traceDoc.featureResults)) {
      if (!allFeatureIds.has(featureId)) continue
      const fMeta = featuresJson[featureId]
      if (cell.status === "untestable") {
        const model = buildCardModel({
          status: "untestable",
          featureId,
          featureName: fMeta?.name ?? featureId,
          shortSubjectName: meta?.subjectName,
          subjectKind: meta?.subjectKind,
          untestableCause: cell.untestableCause,
          traceEvidence: cell.evidence,
        })
        validatedUntestableCards++
        const closing = model.closing.replace(/\.+$/, "")
        if (closing.length > 0 && !GENERIC_UNTESTABLE.test(closing)) untestableReasoned++
        else untestableHeld.push(`${url}#${featureId}`)
        cardViolations.push(...validateUntestableCard(model, `${url}#${featureId}`))
        continue
      }
      if (cell.status !== "supported" && cell.status !== "unsupported") continue
      const model = buildCardModel({
        status: cell.status,
        featureId,
        featureName: fMeta?.name ?? featureId,
        shortSubjectName: meta?.subjectName,
        subjectKind: meta?.subjectKind,
        assertionType: cell.assertionType,
        declaredSequence: (fMeta as { sequence?: string } | undefined)?.sequence,
        expectedSentence: fMeta?.body ?? fMeta?.probe,
        traceEvidence: cell.evidence,
        logLine: cell.logLine,
        clipboardRead: cell.clipboardRead,
        identityDa1: traceDoc.identity?.currentRuleCheck?.da1,
        exchange: cell,
        parserState: cell.parserState,
        captures: cell.captures,
      })
      validatedMeasuredCards++
      for (const step of model.steps) {
        if (step.result === undefined) continue
        judgedSteps++
        const shown = cardStepCode(step)
        if (step.codeMuted) judgedNotRecorded++
        else if (step.code === "") judgedNoCommand.set(featureId, (judgedNoCommand.get(featureId) ?? 0) + 1)
        else if (shown.size) judgedCut++
        else if (!shown.whole) judgedHidden.set(featureId, (judgedHidden.get(featureId) ?? 0) + 1)
      }
      for (const step of model.steps) {
        if (/^(?:Escape|CSI|DCS) sequence$|^OSC \S+ command$|^Window op\b/.test(step.words)) {
          stepsUnnamed.set(featureId, (stepsUnnamed.get(featureId) ?? 0) + 1)
        }
      }
      if (/…|<[a-z0-9]+>|row;col/.test(model.expected?.fullCode ?? model.expected?.code ?? "")) {
        stripsOpen.set(featureId, (stripsOpen.get(featureId) ?? 0) + 1)
      }
      // Part C runs before the counts below, so every number the build prints is a number about the card a reader
      // sees: the rule only ever moves a mark, puts a stored reply straight or takes a detail away.
      const proof = proveRedCard(model, featureId, {
        events: (cell as { events?: never }).events,
        oracle: exampleOracle,
        assertionType: cell.assertionType,
        subject: meta?.subjectName,
        status: cell.status,
      })
      // Rule 2: the build prints how many stepped cards show no ✓ or ✕.
      if (proof.model.steps.length > 0) {
        steppedCards++
        const stepMarked = proof.model.steps.some((step) => step.result !== undefined)
        const readoutMarked = (proof.model.readouts ?? []).some((row) => row.mark !== undefined)
        if (cell.status === "supported") supportedStepped++
        else unsupportedStepped++
        if (!stepMarked) {
          steppedWithoutMark++
          if (cell.status === "supported") supportedWithoutMark++
          else unsupportedWithoutMark++
          if (readoutMarked) readoutMarkOnly++
          if (!readoutMarked) {
            noMarkAtAll.push(`${url}#${featureId}`)
            const kind = cell.assertionType ?? "none"
            noMarkKinds.set(kind, (noMarkKinds.get(kind) ?? 0) + 1)
          }
        }
      }
      // Rule 20 counts the reply cards: a screen card's low level is its picture, not a value.
      if (cell.status === "unsupported" && model.replyFamily !== undefined) {
        measuredApp++
        const low =
          model.received?.code !== undefined ||
          model.received?.codeNote !== undefined ||
          model.received?.modeValue !== undefined ||
          model.received?.value !== undefined
        if (!low) measuredNoLowLevel++
      }
      if (cell.status === "supported" && model.modeAnswerOnly) {
        const knowledge = modeKnowledgeSentence(featureId)
        if (knowledge !== undefined) {
          modeOnlyCards++
          const who =
            meta?.subjectKind === "lib"
              ? "The library"
              : meta?.subjectKind === "mux"
                ? "The multiplexer"
                : "The terminal"
          const wanted = knowledge.replace(/^The terminal /, `${who} `)
          if (model.expected?.words !== wanted || model.received?.words !== wanted) {
            modeOnlyClaims.push(
              `${url}#${featureId}: Expected “${model.expected?.words ?? ""}”, Received “${model.received?.words ?? ""}”, wanted “${wanted}”`,
            )
          }
        }
      }
      cardViolations.push(
        ...validateMeasuredCard(model, `${url}#${featureId}`, { featureId, assertionType: cell.assertionType }),
      )
      if (cell.status === "unsupported") {
        redCards++
        if (proof.withMarkedStep) {
          redWithMark++
          if (proof.markFrom === "reply") redMarkReply++
          else if (proof.markFrom === "row") redMarkRow++
          else if (proof.markFrom === "command") redMarkCommand++
        }
        if (proof.withExample) redWithExample++
        if (!proof.withMarkedStep && !proof.withExample) redWithNeither++
        if (proof.applied.includes("C1-move-mark")) redMarkMoved++
        if (proof.applied.includes("C1-withhold-mark")) redMarkWithheld++
        for (const rule of proof.applied) redProved.set(rule, (redProved.get(rule) ?? 0) + 1)
        cardViolations.push(...cardProofViolations(proof.model, `${url}#${featureId}`))
      }
    }
  }
  // Also validate review-declared untestable context cells (which carry cell.reason directly).
  for (const [contextKey, context] of Object.entries(published.projection.contexts)) {
    for (const [featureId, cell] of Object.entries(context.featureResults)) {
      if (cell.status !== "untestable" || !allFeatureIds.has(featureId)) continue
      if (!cell.declared && !cell.reason) continue
      const fMeta = featuresJson[featureId]
      const model = buildCardModel({
        status: "untestable",
        featureId,
        featureName: fMeta?.name ?? featureId,
        shortSubjectName: context.subject?.id,
        subjectKind: context.subject?.kind,
        reason: cell.reason,
      })
      validatedUntestableCards++
      const closing = model.closing.replace(/\.+$/, "")
      if (closing.length > 0 && !GENERIC_UNTESTABLE.test(closing)) untestableReasoned++
      else untestableHeld.push(`${contextKey}#${featureId}`)
      cardViolations.push(...validateUntestableCard(model, `${contextKey}#${featureId}`))
    }
  }
  // #45920 A2 (@cpo/term, 25 Dec): a blank card prints a plain sentence for its reason's group and never the stored
  // text, so the build says how many of the unclear cells a terminal page shows get a group's sentence and how many
  // keep the dated fallback (a reason that fits no group, #30723 reasons included).
  const shownUnclear = { total: 0, grouped: 0 }
  for (const column of Object.values(published.selectedByBackend)) {
    const detail = column.selected.noResultDetail ?? {}
    for (const [featureId, classId] of Object.entries(column.selected.noResult ?? {})) {
      if (classId !== "unclear") continue
      shownUnclear.total++
      const reason = detail[featureId]?.reason
      if (reason !== undefined && noResultPlainSentence(reason) !== undefined) shownUnclear.grouped++
    }
  }
  const cardCounts: string[] = []
  cardCounts.push(
    "  Red cards (part C): " +
      String(redCards) +
      ", with a marked step " +
      String(redWithMark) +
      ", with an example " +
      String(redWithExample) +
      ", with neither " +
      String(redWithNeither) +
      "; examples removed by the proof " +
      String(redProved.get("C2-example") ?? 0) +
      ", same characters dropped " +
      String(redProved.get("C3-same-characters") ?? 0) +
      ", answers unmuted " +
      String(redProved.get("C4-show-answer") ?? 0) +
      "; proven by a reply " +
      String(redMarkReply) +
      ", by a person-read row " +
      String(redMarkRow) +
      ", by the test's own command " +
      String(redMarkCommand) +
      ", marks moved to the deciding step " +
      String(redMarkMoved) +
      ", marks withheld for want of one " +
      String(redMarkWithheld) +
      "; examples read against the credited run " +
      String(redProved.get("C2-example") ?? 0) +
      " taken away, examples no run of that terminal could confirm " +
      String(redProved.get("C2-unread-taken") ?? 0) +
      " taken away too",
  )
  cardCounts.push(
    `  Unclear cards the terminal pages show: ${String(shownUnclear.total)}, with a plain sentence for their reason's group: ${String(shownUnclear.grouped)}, on the dated fallback: ${String(shownUnclear.total - shownUnclear.grouped)}`,
  )
  cardCounts.push(
    `  Untestable cards: ${String(validatedUntestableCards)}, with a stored reason: ${String(untestableReasoned)} of ${String(validatedUntestableCards)}` +
      (untestableHeld.length > 0
        ? `; held (no reason): ${String(untestableHeld.length)} — ${untestableHeld.slice(0, 10).join(", ")}`
        : ""),
  )
  cardCounts.push(
    `  Unsupported reply cards without a low-level value: ${String(measuredNoLowLevel)} of ${String(measuredApp)}`,
    `  Cards with steps but no ✓ or ✕ on a step: ${String(steppedWithoutMark)} of ${String(steppedCards)}` +
      ` (Supported ${String(supportedWithoutMark)} of ${String(supportedStepped)}, Unsupported ${String(unsupportedWithoutMark)} of ${String(unsupportedStepped)},` +
      ` of which ${String(readoutMarkOnly)} show the mark on the readout)`,
    `  Cards with no ✓ or ✕ anywhere: ${String(noMarkAtAll.length)}` +
      ` (${[...noMarkKinds]
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${k} ${String(n)}`)
        .join(", ")})` +
      ` e.g. ${noMarkAtAll.slice(0, 6).join(", ")}`,
  )
  const total = (counts: Map<string, number>) => [...counts.values()].reduce((sum, count) => sum + count, 0)
  cardCounts.push(
    `  Deciding steps that hide the command they sent: ${String(total(judgedHidden))} of ${String(judgedSteps)}` +
      (judgedHidden.size > 0 ? ` — ${[...judgedHidden.keys()].join(", ")}` : "") +
      `; long data shown as its start and size: ${String(judgedCut)}; run recorded no command: ${String(judgedNotRecorded)}; ` +
      `no command to send: ${String(total(judgedNoCommand))} (${[...judgedNoCommand.keys()].sort().join(", ")})`,
  )
  cardCounts.push(
    `  Steps without a name of their own: ${String(total(stepsUnnamed))} (${[...stepsUnnamed.keys()].join(", ")}); ` +
      `Expected strips with a placeholder: ${String(total(stripsOpen))} (${[...stripsOpen.keys()].join(", ")})`,
  )
  cardCounts.push(
    `  Supported cards whose run stored only a mode reply: ${String(modeOnlyCards)}, stating an effect: ${String(modeOnlyClaims.length)}`,
  )
  if (modeOnlyClaims.length > 0) {
    throw new Error(
      `A Supported card states an effect although its run stored only a mode reply (${String(modeOnlyClaims.length)}):\n  ${modeOnlyClaims
        .slice(0, 10)
        .join("\n  ")}`,
    )
  }
  if (cardViolations.length > 0) {
    const sample = cardViolations.slice(0, 20).join("\n  ")
    throw new Error(
      `Style 5 card check failed (${cardViolations.length} violation(s) across ${validatedMeasuredCards} measured + ${validatedUntestableCards} untestable cards):\n  ${sample}`,
    )
  }

  const v3Dir = outDir ? join(outDir, "api", "v3") : join(publicDir, "api", "v3")
  mkdirSync(v3Dir, { recursive: true })
  const dataPath = join(v3Dir, "data.json")
  writeEvidence(outDir ?? publicDir, published.documents, runDocuments, published.captures, resultsDir)
  writeAsset(dataPath, JSON.stringify(storedDocument(currentData, dataPath)) + "\n")

  return { dataPath, cardCounts, ...assertDeploymentLimits(outDir ?? publicDir) }
}

// Allow standalone execution
if (import.meta.main) {
  const { dataPath, cardCounts } = await generateApi()
  const data = JSON.parse(readFileSync(dataPath, "utf-8")) as {
    contexts: Record<string, unknown>
    features: Record<string, unknown>
  }
  const runCount = Object.keys(data.contexts).length
  const featureCount = Object.keys(data.features).length
  console.log(cardCounts.join("\n"))
  console.log(`Generated ${dataPath}`)
  console.log(`  ${featureCount} features, ${runCount} current contexts`)
}
