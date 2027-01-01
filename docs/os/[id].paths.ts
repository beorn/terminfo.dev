import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { loadTerminals as loadTerminalCatalog } from "@terminfo/catalog"
import { loadProbes, terminalSlug, loadPlatformsMeta } from "../data/load-probes"
import { publicTerminalLabel } from "../data/public-about"
import { platformSources, terminalSummary } from "../data/result-summary"

const __dirname = dirname(fileURLToPath(import.meta.url))
const contentDir = join(__dirname, "..", "..", "content")

export default {
  async paths() {
    const data = await loadProbes()
    const platforms = loadPlatformsMeta()
    const terminals = loadTerminalCatalog(contentDir)
    const entries = data.backends.map(({ name }) => ({ name, subject: data.selectedByBackend[name]?.selected.subject }))

    function rowsFor(ids: string[], platformId: string, kind: "term" | "lib" | "mux") {
      return ids
        .filter((id) => !terminals[id]?.unlisted)
        .map((id) => {
          const term = terminals[id]
          if (!term) throw new Error(`Unknown terminal ${id} on ${platformId}`)
          const { source, page } = platformSources(entries, kind, id, platformId)
          const summary = source ? terminalSummary(data.releaseBars[source]!, data.releaseCatalogIds) : undefined
          return {
            id,
            label:
              (page && (data.meta[page]?.shortLabel ?? data.meta[page]?.label)) || publicTerminalLabel(id, term.label),
            slug: page ? terminalSlug(page, data.meta) : term.slug,
            url: term.url,
            measured: Boolean(summary?.tested),
            score: summary?.tested ? summary.text : `Not measured on ${platforms[platformId]!.label} yet`,
          }
        })
    }

    return Object.entries(platforms).map(([id, platform]) => {
      const appRows = rowsFor(platform.appTerminalIds ?? [], id, "term")
      const parserRows = rowsFor(platform.parserBackendIds ?? [], id, "lib")
      const muxRows = rowsFor(platform.multiplexerIds ?? [], id, "mux")
      const measuredAppCount = appRows.filter((row) => row.measured).length

      return {
        params: {
          id: platform.slug,
          label: platform.label,
          tagline: platform.tagline,
          description: platform.description,
          appRows: JSON.stringify(appRows),
          parserRows: JSON.stringify(parserRows),
          muxRows: JSON.stringify(muxRows),
          gapRows: JSON.stringify(platform.untrackedTerminals ?? []),
          notes: JSON.stringify(platform.notes ?? []),
          sources: JSON.stringify(platform.sources ?? []),
          appCount: String(appRows.length),
          measuredAppCount: String(measuredAppCount),
          parserCount: String(parserRows.length),
          muxCount: String(muxRows.length),
          gapCount: String(platform.untrackedTerminals?.length ?? 0),
        },
      }
    })
  },
}
