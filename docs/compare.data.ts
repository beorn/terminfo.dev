import { comparisonRoute, comparisonTerminals } from "./data/comparison-routes"
import { loadProbes } from "./data/load-probes"

declare const data: ReturnType<typeof load>
export { data }

async function load() {
  const terminals = comparisonTerminals(await loadProbes())
  const byKey = new Map(terminals.map((terminal) => [terminal.key, terminal]))
  const routes = Object.fromEntries(
    terminals.map((left) => [
      left.key,
      Object.fromEntries(
        terminals.filter((right) => left !== right).map((right) => [right.key, comparisonRoute(left, right).id]),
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
    return [{ id: comparisonRoute(left, right).id, label: `${left.label} vs ${right.label}` }]
  })
  return { terminals: terminals.map(({ key, label }) => ({ key, label })), routes, popular }
}

export default { load }
