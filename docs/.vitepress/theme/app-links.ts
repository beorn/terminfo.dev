/**
 * #45920 item 4 (@cpo/term's sheet): a headless library's page says whose library it is and points at the app's own
 * results, and the app's name, said in the prose of a page, opens those results.
 *
 * Only the two apps the sheet names have a page of their own beside their library (Alacritty, WezTerm). Every other
 * library keeps its page as it was, and an app's own page is left alone: a page does not link to itself.
 */
export interface AppPage {
  /** The library page that names it first. */
  readonly library: string
  /** The app's own page. */
  readonly page: string
  /** The app's name as the pages say it. */
  readonly word: string
  /** We measured a copy that somebody else keeps, so its results don't stand for the library in the app. */
  readonly copy?: true
}

export const APP_PAGES: readonly AppPage[] = [
  { library: "alacritty", page: "app-alacritty", word: "Alacritty" },
  { library: "wezterm", page: "app-wezterm", word: "WezTerm", copy: true },
]

/**
 * Two more libraries whose app has a page. They stay out of APP_PAGES: its words are linked wherever prose says them,
 * and "Kitty" and "Ghostty" stand in the names of protocols too.
 */
const LIBRARY_APPS: readonly AppPage[] = [
  ...APP_PAGES,
  { library: "headless-kitty", page: "kitty", word: "Kitty" },
  { library: "headless-ghostty-native", page: "ghostty", word: "Ghostty" },
]

/** The app whose library this page is, for the sentence a library page opens with. */
export function appOfLibrary(id: string): AppPage | undefined {
  return LIBRARY_APPS.find((app) => app.library === id)
}

const OPENS = /^<(a|code|pre|h[1-6])\b/iu
const CLOSES = /^<\/(a|code|pre|h[1-6])>/iu
const TAG = /<[^>]+>/gu
/** A link the build already made to a library page. In prose the word means the app, so the link is re-pointed. */
const LIBRARY_LINK = /<a\s+href="\/terminals\/(alacritty|wezterm)"([^>]*)>([^<]*)<\/a>/gu

/**
 * Points each app name a page's prose says at that app's results. A link the build already made to the library is
 * re-pointed when its text is the app's name, and a bare mention is wrapped; text already inside some other link, a
 * code sample, a preformatted block, a heading or an attribute is left as it stands.
 */
export function linkAppWords(html: string, pageId: string): string {
  const apps = APP_PAGES.filter((app) => app.page !== pageId && app.library !== pageId)
  if (apps.length === 0 || html === "") return html
  const pointed = html.replace(LIBRARY_LINK, (whole, library: string, rest: string, text: string) => {
    const app = apps.find((one) => one.library === library)
    return app === undefined || text !== app.word ? whole : `<a href="/terminals/${app.page}"${rest}>${text}</a>`
  })
  const hit = new RegExp(`(?<![\\w-])(${apps.map((app) => app.word).join("|")})(?![\\w-])`, "gu")
  const href = new Map(apps.map((app) => [app.word, `/terminals/${app.page}`]))
  const linkify = (text: string) =>
    text.replace(hit, (word) => `<a class="app-link" href="${href.get(word)!}">${word}</a>`)
  let out = ""
  let last = 0
  let inside = 0
  for (const tag of pointed.matchAll(TAG)) {
    out += (inside > 0 ? pointed.slice(last, tag.index) : linkify(pointed.slice(last, tag.index))) + tag[0]
    if (CLOSES.test(tag[0])) inside = Math.max(0, inside - 1)
    else if (OPENS.test(tag[0]) && !tag[0].endsWith("/>")) inside++
    last = tag.index + tag[0].length
  }
  out += inside > 0 ? pointed.slice(last) : linkify(pointed.slice(last))
  return out
}
