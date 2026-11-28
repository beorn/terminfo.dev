import { comparisonPaths } from "../[id].paths"

export default {
  paths: () =>
    comparisonPaths().flatMap(({ params }) =>
      params.id.startsWith("lib/") ? [{ params: { ...params, id: params.id.slice("lib/".length) } }] : [],
    ),
}
