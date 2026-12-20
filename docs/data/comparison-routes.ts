import { terminalSlug } from "./load-probes"
import type { ProbeData } from "./probes.data"

interface Side {
  slug: string
  kind: string
}

function pairSlug(left: string, right: string): string {
  return left.localeCompare(right) <= 0 ? `${left}-vs-${right}` : `${right}-vs-${left}`
}

/** Keep one stable URL per pair across operating systems. */
export function comparisonRoute(left: Side, right: Side): { id: string; legacyId: string } {
  const legacyId = pairSlug(left.slug, right.slug)
  if (left.kind === "lib" || right.kind === "lib") return { id: `lib/${legacyId}`, legacyId }
  if (left.kind === "term" && right.kind === "term") {
    return { id: pairSlug(left.slug.replace(/^app-/, ""), right.slug.replace(/^app-/, "")), legacyId }
  }
  return { id: legacyId, legacyId }
}

export function comparisonTerminals(data: ProbeData) {
  const terminals = new Map<string, Side & { key: string; label: string }>()
  for (const { name } of data.backends) {
    const current = data.selectedByBackend[name]
    const kind = current?.selected.subject?.kind
    if (!kind) throw new Error(`Missing physical subject for comparison terminal ${name}`)
    terminals.set(current.routeKey, {
      key: current.routeKey,
      label: data.meta[name]?.shortLabel ?? data.meta[name]?.label ?? name,
      slug: terminalSlug(name, data.meta),
      kind,
    })
  }
  return [...terminals.values()].sort((a, b) => a.label.localeCompare(b.label))
}

export function comparisonRedirects(data: ProbeData, omittedIds: ReadonlySet<string>): string[] {
  const sides = comparisonTerminals(data)
  const pairs = sides.flatMap((left, index) => sides.slice(index + 1).map((right) => comparisonRoute(left, right)))
  const canonical = new Set(pairs.map(({ id }) => id))
  if (canonical.size !== pairs.length) throw new Error("Multiple terminal pairs share a canonical comparison route")
  return pairs.flatMap(({ id, legacyId }) => {
    const omitted = omittedIds.has(id)
    const target = omitted ? "/compare" : `/compare/${id}`
    const redirects = omitted ? [`/compare/${id} /compare 301`] : []
    if (!canonical.has(legacyId)) redirects.push(`/compare/${legacyId} ${target} 301`)
    return redirects
  })
}
