import { comparisonRoute, comparisonTerminals } from "./data/comparison-routes"
import { comparisons } from "./compare/[id].paths"
import { loadProbes } from "./data/load-probes"

declare const data: ReturnType<typeof load>
export { data }

async function load() {
  const terminals = comparisonTerminals(await loadProbes())
  const { omittedIds } = await comparisons()
  const byKey = new Map(terminals.map((terminal) => [terminal.key, terminal]))
  const routes = Object.fromEntries(
    terminals.map((left) => [
      left.key,
      Object.fromEntries(
        terminals.flatMap((right) => {
          if (left === right) return []
          const { id } = comparisonRoute(left, right)
          return omittedIds.has(id) ? [] : [[right.key, id]]
        }),
      ),
    ]),
  )
  const popularPairs = [
    ["app-alacritty", "kitty"],
    ["app-alacritty", "ghostty"],
    ["ghostty", "kitty"],
    ["app-wezterm", "kitty"],
  ] as const
  const popular = popularPairs.flatMap(([leftKey, rightKey]) => {
    const left = byKey.get(leftKey)
    const right = byKey.get(rightKey)
    if (!left || !right) return []
    const id = routes[leftKey]?.[rightKey]
    return id ? [{ id, label: `${left.label} vs ${right.label}` }] : []
  })
  return { terminals: terminals.map(({ key, label }) => ({ key, label })), routes, popular }
}

export default { load }
