/**
 * What "Supported" means on a feature's page: the sentence its green result cards show, word for word. The page's text
 * says what a command does; a list of what the test leaves out was never complete, and each new reader found one more
 * thing a green result doesn't prove (page reviews of Dec 28, #45888). scripts/result-cards-v4.test.ts holds the list
 * against every green card the site shows, so a new test's sentence can't be missing here.
 */
import list from "./supported-means.json" with { type: "json" }

type Side = "app" | "lib" | "mux"
const SUPPORTED_MEANS: Readonly<Record<string, Readonly<Partial<Record<Side, readonly string[]>>>>> = list

/** The sentence as the list keeps it: a multiplexer's card says "the multiplexer" where a terminal's says "the terminal". */
export const asListed = (sentence: string): string => sentence.replace(/^The multiplexer /, "The terminal ")

export const meansOf = (featureId: string, side: Side): readonly string[] =>
  side === "mux"
    ? (SUPPORTED_MEANS[featureId]?.mux ?? SUPPORTED_MEANS[featureId]?.app ?? [])
    : (SUPPORTED_MEANS[featureId]?.[side] ?? [])

/**
 * Features graded from parts (DERIVED_FROM_PARTS) show their derived verdict rather than a single raw trace card,
 * so their page-level "Supported means" states what decides the derived grade (#45888 Piece 120 pt 5).
 */
const DERIVED_SUPPORTED_MEANS: Readonly<Record<string, string>> = {
  "extensions.osc52-clipboard":
    "In an app: Copying to the clipboard (OSC 52 write) and reading it back (OSC 52 read) both work. In a library: The library hands the copied text to the app (OSC 52 write) and reading it back (OSC 52 read) works.",
}

/** One line for the page, or nothing for a feature that is green nowhere. */
export function supportedMeans(featureId: string): string {
  const derived = DERIVED_SUPPORTED_MEANS[featureId]
  if (derived) return derived
  const said = (side: "app" | "lib") =>
    meansOf(featureId, side)
      .map((one, i) => (i === 0 ? one : one[0]!.toLowerCase() + one.slice(1)))
      .join(", or ")
  const [app, lib] = [said("app"), said("lib")]
  if (app === lib) return app && `${app}.`
  return [app && `In an app: ${app}.`, lib && `In a library: ${lib}.`].filter(Boolean).join(" ")
}
