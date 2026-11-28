import { comparisonPaths } from "../[id].paths"

export default {
  paths: () =>
    comparisonPaths(true).map(({ params }) => ({ params: { ...params, id: params.id.slice("lib/".length) } })),
}
