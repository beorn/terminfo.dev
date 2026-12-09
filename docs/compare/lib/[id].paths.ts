import { comparisonPaths } from "../[id].paths"

export default {
  paths: async () =>
    (await comparisonPaths(true)).map(({ params }) => ({ params: { ...params, id: params.id.slice("lib/".length) } })),
}
