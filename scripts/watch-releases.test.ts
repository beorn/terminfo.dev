import { describe, expect, it } from "vitest"
import { fetchReleaseFeed, selectEligibleRelease, type ReleaseSource } from "./watch-releases.ts"

const iterm2: ReleaseSource = {
  terminal: "iterm2",
  label: "iTerm2",
  apiUrl: "https://iterm2.com/appcasts/final_modern.xml",
  type: "appcast",
}
// The two items iTerm2's feed held on 2026-12-28, without the signatures.
const item = (version: string, date: string) => `<item><title>Version ${version}</title><pubDate>${date}</pubDate>
  <enclosure url="https://iterm2.com/downloads/stable/iTerm2-${version.replaceAll(".", "_")}.zip"
    sparkle:version="${version}" length="1" type="application/octet-stream" /></item>`
const older = item("3.6.11", "Tue, 02 Jun 2026 13:19:31 -0700")
const newest = item("3.7.11", "Sat, 26 Dec 2026 14:01:02 -0800")
const feed = (body: string) => async () => new Response(`<rss><channel>${body}</channel></rss>`)

describe("an app's own update feed", () => {
  it("gives every version with its date, whatever the order", async () => {
    const found = await fetchReleaseFeed(iterm2, feed(older + newest))
    expect(found.map(({ version, publishedAt }) => [version, publishedAt])).toEqual([
      ["3.6.11", "2026-06-02T20:19:31.000Z"],
      ["3.7.11", "2026-12-26T22:01:02.000Z"],
    ])
    expect(selectEligibleRelease(found, new Date("2026-12-28T20:00:00Z")).selected?.version).toBe("3.7.11")
    expect(selectEligibleRelease(found, new Date("2026-11-28T20:00:00Z")).selected?.version).toBe("3.6.11")
  })

  it("fails aloud on a feed it can't read, instead of reporting nothing new", async () => {
    await expect(fetchReleaseFeed(iterm2, feed(""))).rejects.toThrow("lists no version")
    await expect(fetchReleaseFeed(iterm2, feed(item("3.7.12", "soon")))).rejects.toThrow(
      "lacks a version, a download or a date",
    )
    await expect(fetchReleaseFeed(iterm2, async () => new Response("", { status: 503 }))).rejects.toThrow("HTTP 503")
  })
})
