import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { loadTerminals as loadTerminalCatalog, subjectLabel, type TerminalRecord } from "@terminfo/catalog"
import { loadProbes, featureSlug, catLabel, terminalSlug, loadAnalysis } from "../data/load-probes"
import { linkifyContentExcluding } from "../data/linkify-content"
import { terminalSummary } from "../data/result-summary"
import { displayVersion } from "../.vitepress/theme/display-version"
import { barNames } from "../.vitepress/theme/bar-names"
import { comparisonRoute, comparisonTerminals } from "../data/comparison-routes"
import { comparisons as comparisonPages } from "../compare/[id].paths"
import { versionCompare } from "../data/selected-results.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
const contentDir = join(__dirname, "..", "..", "content")

interface VersionInfo {
  version: string
  total: number
  yes: number
  suiteFreshness: string
}

/** Versions displayed on a terminal page come only from reviewed, exact-context runs. */
export function versionsForBackend(data: Awaited<ReturnType<typeof loadProbes>>, backendName: string): VersionInfo[] {
  const current = data.selectedByBackend[backendName]
  if (!current?.selected.subject) return []
  const subject = current.selected.subject
  const contextKey = current?.contextKey
  const versions = (contextKey ? (data.selected.versions[contextKey] ?? []) : [])
    .filter((selected) => selected.subject.id === subject.id && selected.subject.kind === subject.kind)
    .map((selected) => ({
      version: selected.subject.version,
      total: selected.score.all,
      yes: selected.score.supported,
      suiteFreshness: selected.suiteFreshness,
    }))
  // Ordered by the stored version; only the printed copy reads "dev snapshot" (Q3).
  return versions
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
    .map((row) => ({ ...row, version: displayVersion(row.version) }))
}

/**
 * #45920 (@cpo/term 09:11Z, P1): the page's own name is the terminal, not the system it was measured on. Where one
 * terminal has several systems its label carries the platform ("Ghostty (Linux)"), and the title, the breadcrumb, the
 * browser title and every system line then said it twice — once in the name, again in the icon beside it. The run's
 * setting ("focus-events on; default off") is said once in the header for the same reason; a bracket that is part of
 * the name ("libghostty-vt (native)") stays.
 */
export function pageOwnName(label: string, variant: string): string {
  const withoutSetting = variant && label.endsWith(` (${variant})`) ? label.slice(0, -(variant.length + 3)) : label
  return barNames(withoutSetting).name
}

export default {
  async paths() {
    const data = await loadProbes()
    const allAnalysis = await loadAnalysis()
    const terminalsData: Record<string, TerminalRecord> = loadTerminalCatalog(contentDir)
    const compareOptions = comparisonTerminals(data)
    const { omittedIds } = await comparisonPages()
    const compareByKey = new Map(compareOptions.map((terminal) => [terminal.key, terminal]))
    const routeGroups = new Map<string, { primary: (typeof data.backends)[number]; columns: typeof data.backends }>()
    for (const backend of data.backends) {
      const current = data.selectedByBackend[backend.name]
      if (!current || !data.stats[backend.name]) {
        throw new Error(`Missing site statistics for selected terminal ${backend.name}`)
      }
      const routeKey = current.routeKey
      const group = routeGroups.get(routeKey)
      if (group) {
        group.columns.push(backend)
        if (backend.name === routeKey) group.primary = backend
      } else routeGroups.set(routeKey, { primary: backend, columns: [backend] })
    }

    // #30759 Slice A (@cto f1504b5c R2): only a current run gets a page, so a historical-only
    // target can neither be listed nor have its run data serialized into a page bundle.
    const pages: Array<{ params: Record<string, string> }> = [...routeGroups].map(
      ([routeKey, { primary: b, columns }]) => {
        const meta = data.meta[b.name] ?? {}
        const stats = data.stats[b.name]
        const slug = terminalSlug(b.name, data.meta)

        // Build feature results grouped by category
        const categories: Array<{
          name: string
          label: string
          features: Array<{
            id: string
            slug: string
            category: string
            name: string
            result: string
            note: string
            tags: string[]
            specUrl: string
          }>
        }> = []

        for (const [cat, features] of Object.entries(data.categories)) {
          const catFeatures = features.map((f) => {
            const result = data.results[b.name]?.[f.id] ?? "unknown"
            const note = data.notes[b.name]?.[f.id] ?? ""
            const desc = data.featureDescriptions[f.id]
            return {
              id: f.id,
              slug: featureSlug(f.id),
              category: f.category,
              name: desc?.name ?? f.name,
              result,
              note,
              tags: desc?.tags ?? [],
              specUrl: desc?.url ?? "",
            }
          })
          categories.push({
            name: cat,
            label: catLabel(cat),
            features: catFeatures,
          })
        }

        const terminal = meta.terminal ?? {}

        const selected = data.selectedByBackend[b.name]?.selected
        if (selected && !selected.subject) {
          throw new Error(`Selected context ${selected.contextKey} lacks a physical subject`)
        }
        // A parser and its app may share a slug; match the joined summary's source runs, never a representative
        // hash. The analysis cites exactly those runs: the primary's and each joined context's stand-in (34533).
        const sourceIds = selected ? Object.keys(selected.sources).sort() : undefined
        const a = selected
          ? Object.entries(allAnalysis).find(
              ([key, entry]) =>
                key.startsWith("terminals/") &&
                JSON.stringify(entry.sources?.map((source) => source.runId).sort()) === JSON.stringify(sourceIds),
            )?.[1]
          : allAnalysis["terminals/" + slug]
        if (selected && selected.score.all > 0 && !a) {
          throw new Error(`Missing terminal analysis for ${b.name} context ${selected.contextKey}`)
        }

        // Load all version results for this backend
        const versions = versionsForBackend(data, b.name)
        const grokBuildVersion = selected?.subject?.id === "cursor" ? data.grokBuildVersion : undefined
        const otherRuns = selected
          ? Object.values(data.selected.history)
              .flat()
              .filter((run) => run.subject.id === selected.subject?.id && run.subject.kind === selected.subject?.kind)
              // #48422: the page shows a run's grades and reasons; its raw tests stay in the run's own record.
              .map((run) => ({
                ...run,
                results: run.results.map(
                  ({ tests: _tests, attempt: _attempt, presentation: _presentation, ...result }) => result,
                ),
              }))
              .map((run) =>
                grokBuildVersion
                  ? {
                      ...run,
                      terminalName:
                        run.subject.version === "unknown" || versionCompare(run.subject.version, grokBuildVersion) < 0
                          ? "Cursor"
                          : (meta.shortLabel ?? meta.label),
                    }
                  : run,
              )
          : []
        // #37341 D2: the page description prints the page's own readout, "S supported · T of N tested": the release
        // bar folds the same published cells the page's default run folds, over the same catalogue.
        const bar = data.releaseBars[b.name]
        if (selected && !bar) throw new Error(`Missing release bar for selected terminal ${b.name}`)
        const readout = bar ? terminalSummary(bar, data.releaseCatalogIds).text : ""
        const compareSide = compareByKey.get(routeKey)
        if (!compareSide) throw new Error(`Missing comparison terminal for ${routeKey}`)
        const comparisons = compareOptions
          .filter((other) => other !== compareSide && other.kind === compareSide.kind)
          .map((other) => {
            const { id } = comparisonRoute(compareSide, other)
            return { label: other.label, id: omittedIds.has(id) ? null : id }
          })

        return {
          params: {
            id: slug,
            backendId: b.name,
            routeKey,
            osBackends: JSON.stringify(columns.map((column) => column.name)),
            backendName: meta.label ?? b.name,
            backendDescription: meta.description ?? "",
            backendUrl: meta.url ?? "",
            backendUpstream: meta.upstream ?? "",
            backendType: meta.type ?? "",
            backendCaveat: meta.caveat ?? "",
            // @cpo/term 24 Dec (point 9): the run's configuration, so the page can say it once in the header, and the
            // terminal's own name without it for the title, the breadcrumb and every card.
            terminalVariant: meta.variant ?? "",
            pageName: pageOwnName(meta.label ?? terminal.name ?? b.name, meta.variant ?? ""),
            // Terminal app info (separate from backend)
            terminalName:
              columns.length > 1 && selected?.subject
                ? (grokBuildVersion && meta.shortLabel) ||
                  subjectLabel(
                    terminalsData,
                    selected.subject.id,
                    selected.subject.kind,
                    terminalsData[selected.subject.id]?.label,
                  )
                : (meta.label ?? terminal.name ?? b.name),
            terminalDescription: meta.description ?? terminal.description ?? "",
            terminalBody: linkifyContentExcluding(meta.body ?? terminal.body ?? "", new Set([`/terminals/${slug}`])),
            terminalUrl: meta.url ?? terminal.url ?? "",
            terminalRepo: meta.repo ?? terminal.repo ?? "",
            terminalAuthor: terminal.author ?? "",
            version: b.versions.join(", "),
            engine: b.engine,
            total: stats ? String(stats.score.all) : "",
            yes: stats ? String(stats.score.supported) : "",
            no: stats ? String(stats.counts.unsupported) : "",
            partial: "0",
            readout,
            comparisons: JSON.stringify(comparisons),
            categories: JSON.stringify(categories),
            versions: JSON.stringify(versions),
            otherRuns: JSON.stringify(otherRuns),
            analysis: linkifyContentExcluding(a?.analysis ?? "", new Set([`/terminals/${slug}`])),
            analysisDate:
              a?.sources?.map((source) => `${source.runId}: ${source.measuredAt}`).join("; ") ?? a?.date ?? "",
            analysisChanges: a?.changes ?? "",
            historical: "false",
            terminalType: "term",
          },
        }
      },
    )

    // The terminal catalog for historical terminals and terminal type classification.

    // Classify terminal type from terminals.json metadata
    function getTerminalType(backendName: string): string {
      const selectedKind = data.selectedByBackend[backendName]?.selected.subject?.kind
      if (selectedKind) return selectedKind
      for (const [, entry] of Object.entries(terminalsData)) {
        if (entry.slug === terminalSlug(backendName, data.meta)) {
          if (entry.historical) return "historical"
          if (entry.kind === "lib" || entry.kind === "mux") return entry.kind
          if (entry.headlessBackends?.length) return "term+lib"
          return "term"
        }
      }
      return "term"
    }

    // Enrich pages with terminal type
    for (const page of pages) {
      page.params.terminalType = getTerminalType(page.params.backendId ?? "")
    }

    const existingSlugs = new Set(pages.map((p) => p.params.id))

    // Add pages for ALL terminals in terminals.json that don't have probe results
    // This covers: historical terminals, unprobed terminals (like cmux), and metadata-only entries
    for (const [termId, term] of Object.entries(terminalsData)) {
      if (term.unlisted || existingSlugs.has(term.slug)) continue

      const a = allAnalysis["terminals/" + term.slug]

      // A declared parser engine is metadata, not evidence about this app's behavior.
      const inheritedFrom = ""
      const inheritedFromLabel = ""
      const inheritedStats = {
        version: "",
        engine: "",
        generated: "",
        total: "",
        yes: "",
        no: "",
        partial: "",
        readout: "",
        categories: "",
        versions: "",
      }

      pages.push({
        params: {
          id: term.slug,
          backendId: termId,
          backendName: term.label,
          backendDescription: "",
          backendUrl: "",
          backendUpstream: "",
          backendType: "",
          backendCaveat: "",
          terminalName: term.label,
          terminalVariant: "",
          pageName: pageOwnName(term.label, ""),
          terminalDescription: term.description ?? "",
          terminalBody: linkifyContentExcluding(term.body ?? "", new Set([`/terminals/${term.slug}`])),
          terminalUrl: term.url ?? "",
          terminalRepo: term.repo ?? "",
          terminalAuthor: "",
          version: inheritedStats.version,
          engine: inheritedStats.engine,
          generated: inheritedStats.generated,
          total: inheritedStats.total,
          yes: inheritedStats.yes,
          no: inheritedStats.no,
          partial: inheritedStats.partial,
          readout: inheritedStats.readout,
          categories: inheritedStats.categories,
          versions: inheritedStats.versions ?? "",
          inheritedFrom,
          inheritedFromLabel,
          inheritedFromSlug: inheritedFrom ? terminalSlug(inheritedFrom, data.meta) : "",
          analysis: linkifyContentExcluding(a?.analysis ?? "", new Set([`/terminals/${term.slug}`])),
          analysisDate: a?.date ?? "",
          analysisChanges: a?.changes ?? "",
          historical: term.historical ? "true" : "false",
          terminalType: term.historical ? "historical" : (term.kind ?? "term"),
          year: String(term.year ?? ""),
          manufacturer: term.manufacturer ?? "",
          significance: term.significance ?? "",
        },
      })
    }

    // History uses declared physical subjects even when no reviewed run exists. A selected
    // library route stays library-only; an application's declared parsers remain separate kinds.
    for (const page of pages) {
      const selected = data.selectedByBackend[page.params.backendId ?? ""]?.selected.subject
      const id = selected?.id ?? page.params.backendId ?? ""
      const terminal = terminalsData[id]
      const subjects = selected
        ? [{ engine: selected.id, kind: selected.kind }]
        : terminal && !terminal.historical
          ? [{ engine: id, kind: terminal.kind }]
          : []
      if (terminal && !terminal.historical && selected?.kind !== "lib") {
        for (const engine of terminal.headlessBackends ?? [])
          if (!terminal.unlistedBackends?.includes(engine)) subjects.push({ engine, kind: "lib" })
      }
      page.params.historySubjects = JSON.stringify([
        ...new Map(subjects.map((subject) => [`${subject.kind}:${subject.engine}`, subject])).values(),
      ])
    }

    // A page id is a public URL: VitePress writes one file per id, so two backends minting
    // the same id silently publishes one terminal's run under another's name. Refuse the
    // build and name both backends instead (28047).
    const slugOwner = new Map<string, string>()
    for (const page of pages) {
      const id = page.params.id
      const backendId = page.params.backendId ?? "(no backendId)"
      if (id === undefined) {
        throw new Error(`terminalPaths.paths(): the terminal page for '${backendId}' has no id, so it has no URL.`)
      }
      const owner = slugOwner.get(id)
      if (owner !== undefined) {
        throw new Error(
          `terminalPaths.paths(): two terminal pages mint the id '${id}' — '${owner}' and '${backendId}'.\n` +
            `One would overwrite the other. Give each its own page slug in content/terminals.json ` +
            `(the declared 'slug' is the page URL) or in @termless/core backends.json.`,
        )
      }
      slugOwner.set(id, backendId)
    }

    return pages
  },
}
