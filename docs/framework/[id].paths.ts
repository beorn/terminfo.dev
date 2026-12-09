import { loadProbes, terminalSlug, loadAnalysis } from "../data/load-probes"
import { linkifyContentExcluding } from "../data/linkify-content"
import { readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))

interface FrameworkMeta {
  label: string
  url: string
  repo: string
  language: string
  runtime: string
  description: string
  baseline: string
  body: string
}

interface BaselineMeta {
  label: string
  emoji: string
  color: string
  order: number
  tagline: string
  description: string
  forDevelopers: string
  forTerminalAuthors: string
}

export default {
  async paths() {
    const data = await loadProbes()

    // Load frameworks.json
    const frameworksPath = join(__dirname, "..", "..", "content", "frameworks.json")
    const frameworks = JSON.parse(readFileSync(frameworksPath, "utf-8")) as Record<string, FrameworkMeta>

    // Load baselines.json
    const baselinesPath = join(__dirname, "..", "..", "content", "baselines.json")
    const baselines = JSON.parse(readFileSync(baselinesPath, "utf-8")) as Record<string, BaselineMeta>

    // #37341 D2: rank by Supported count (most first), then by name, never by a share.
    const sortedBackends = [...data.backends].sort(
      (a, b) =>
        (data.stats[b.name]?.score.supported ?? 0) - (data.stats[a.name]?.score.supported ?? 0) ||
        a.name.localeCompare(b.name),
    )

    const allAnalysis = await loadAnalysis()

    return Object.entries(frameworks).map(([id, fw]) => {
      const bl = baselines[fw.baseline]
      const baselineFeatureIds = data.baselines[fw.baseline] ?? []

      // Compute per-backend scores for the required baseline
      const scores = sortedBackends.map((b) => {
        const bs = data.baselineStats[b.name]?.[fw.baseline]
        return {
          name: b.name,
          slug: terminalSlug(b.name, data.meta),
          label: data.meta[b.name]?.label ?? b.name,
          description: data.meta[b.name]?.description ?? "",
          url: data.meta[b.name]?.url ?? "",
          version: b.versions.join(", "),
          type: b.type ?? "lib",
          platforms: b.platforms ?? [],
          yes: bs?.score.supported ?? 0,
          partial: 0,
          total: bs?.score.all ?? 0,
        }
      })

      const a = allAnalysis["framework/" + id]

      return {
        params: {
          id,
          label: fw.label,
          url: fw.url,
          repo: fw.repo,
          language: fw.language,
          runtime: fw.runtime,
          description: fw.description,
          baseline: fw.baseline,
          baselineLabel: bl?.label ?? fw.baseline,
          baselineEmoji: bl?.emoji ?? "",
          baselineColor: bl?.color ?? "",
          baselineTagline: bl?.tagline ?? "",
          body: linkifyContentExcluding(fw.body ?? "", new Set([`/framework/${id}`])),
          featureCount: String(baselineFeatureIds.length),
          scores: JSON.stringify(scores),
          analysis: linkifyContentExcluding(a?.analysis ?? "", new Set([`/framework/${id}`])),
          analysisDate: a?.date ?? "",
          analysisChanges: a?.changes ?? "",
        },
      }
    })
  },
}
