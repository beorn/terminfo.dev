/**
 * The public feature catalogue (@cpo/term f16a5a52 Q2): every catalogue id except the nine environment positions
 * (`device.env-*`), which no public page lists or renders. Each public reader of the catalogue lists features
 * through here: the matrix data (probes.data.ts), the sidebar and nav (.vitepress/config.ts), the tag pages
 * (load-probes.ts), the analysis text (scripts/generate-analysis.ts) and the feature-name links
 * (linkify-content.ts). It decides what a page lists, never what is counted: every fold still reads each run's full
 * recorded catalogue. The partition is probe-defs' one environment list (environment-groups.ts).
 */
import { scoredFeatureIds } from "../../packages/probe-defs/src/environment-groups.ts"

/**
 * #45888 (@cto 068cd4a9): four tests only ask for a color, but their names promised the whole feature, so Windows
 * Console read "Color palette: Unsupported" although setting it works there. The catalogue's own name is part of a
 * test's fingerprint (boundFeatureEntry), so changing it there would drop every result measured before. The next test
 * version takes these names over; the test then asks for this list to go.
 */
export const NAMES_OF_QUERY_TESTS: Readonly<Record<string, string>> = {
  "extensions.osc4-palette": "Color palette query (OSC 4)",
  "extensions.osc12-cursor-color": "Cursor color query (OSC 12)",
  "extensions.osc17-highlight-bg": "Highlight background query (OSC 17)",
  "extensions.osc19-highlight-fg": "Highlight foreground query (OSC 19)",
  // Its test sends OSC 9 only; OSC 777 has a row of its own (page review of Dec 27, #45888).
  "extensions.notifications": "Desktop notifications (OSC 9)",
}

/** No standard defines ligatures; the catalogue's link leads to an opinion on them. It's part of the test's fingerprint. */
const NO_SPECIFICATION: ReadonlySet<string> = new Set(["extensions.font-ligatures"])

/** The "Specification" link of a feature page, or "" for a feature nobody specified. */
export const publicSpecUrl = (id: string, url: string | undefined): string =>
  NO_SPECIFICATION.has(id) ? "" : (url ?? "")

/** A catalogue entry under the name a reader sees. */
export function withPublicName<T>(id: string, entry: T): T {
  const name = NAMES_OF_QUERY_TESTS[id]
  return name === undefined ? entry : { ...entry, name }
}

/** The catalogue's ids a public page may list, in catalogue order. */
export function publicFeatureIds(catalog: Readonly<Record<string, unknown>>): string[] {
  return scoredFeatureIds(Object.keys(catalog))
}

/** The catalogue's entries a public page may list: the entries of publicFeatureIds, in catalogue order. */
export function publicFeatures<T>(catalog: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(publicFeatureIds(catalog).map((id) => [id, withPublicName(id, catalog[id] as T)]))
}
