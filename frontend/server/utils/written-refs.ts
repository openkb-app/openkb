import {
  collectCiteNids,
  collectDocNids,
  collectFileUuids,
  collectLinkHrefs,
  collectMentionUids,
  collectUserRefUids,
  parseComark,
} from '#shared/utils/comark-tree'
import { mapOutsideCode } from './comark-entities'
import { okfSitePathOfLink } from './okf-bundle'
import type { OkfResolvers } from './okf'

/** A link target written as a relative path to an exported page file. */
const RELATIVE_PAGE_FILE = /^(?![a-z][a-z\d+.-]*:|\/|#)([^?#]+\.md)(#.*)?$/i

/** A link's path decoded; null when it is not valid percent-encoding. */
function decodedLink(path: string): string | null {
  try {
    return decodeURI(path)
  }
  catch (err) {
    if (err instanceof URIError) return null
    throw err
  }
}

/**
 * A link target as the parser holds it: valid `%XX` escapes kept, a stray
 * `%` and every other character outside URI syntax percent-encoded.
 */
function parsedHref(written: string): string {
  return written
    .replace(/%(?![\da-f]{2})/gi, '%25')
    .replace(/[^%]+/g, part => encodeURI(part))
}

/**
 * Rewrites the relative page links of written markdown to site paths.
 *
 * - A link to a path a page or space is at becomes a link to that path.
 * - Any other is kept as written and named in the returned warnings, as is
 *   every one when the page written to has no path.
 * - Only `[text](path)` links are rewritten; another form of a link to a
 *   page here is kept and named, with the path to write.
 * - `pagePath` answers the site path of the page written to; asked only when a link needs it.
 */
export async function resolveRelativePageLinks(
  markdown: string,
  pagePath: () => Promise<string | null>,
  exists: (sitePath: string) => Promise<boolean>,
): Promise<{ markdown: string, warnings: string[] }> {
  const hrefs = collectLinkHrefs(await parseComark(markdown, { headingIds: false }))
  const replacements = new Map<string, string>()
  const unplaced = new Map<string, string>()
  for (const href of hrefs) {
    const match = href.match(RELATIVE_PAGE_FILE)
    if (!match) continue
    const from = await pagePath()
    const file = decodedLink(match[1]!)
    if (from === null || file === null) {
      unplaced.set(href, '')
      continue
    }
    const sitePath = okfSitePathOfLink(from, file)
    if (await exists(sitePath)) {
      replacements.set(href, encodeURI(sitePath) + (match[2] ?? ''))
    }
    else {
      unplaced.set(href, ` (${sitePath})`)
    }
  }
  // Each link target as the markdown writes it, by its parsed form.
  const writtenAs = new Map<string, string>()
  const applied = new Set<string>()
  const rewritten = mapOutsideCode(markdown, text => text.replace(/\]\(([^)\s]+)/g, (whole, written: string) => {
    const href = parsedHref(written)
    writtenAs.set(href, written)
    const replacement = replacements.get(href)
    if (replacement === undefined) return whole
    applied.add(href)
    return `](${replacement}`
  }))
  const asWritten = (href: string) => writtenAs.get(href) ?? href
  const warnings = [
    ...[...unplaced].map(([href, at]) => `The link "${asWritten(href)}" names no page here${at}; kept as written.`),
    ...[...replacements]
      .filter(([href]) => !applied.has(href))
      .map(([href, sitePath]) => `The link "${asWritten(href)}" names the page ${sitePath} but was kept as written. Write it as [text](${sitePath}).`),
  ]
  return { markdown: applied.size > 0 ? rewritten : markdown, warnings }
}

/**
 * Names the pages, users and files written markdown refers to that are not
 * here, or that the writer may not see.
 */
export async function danglingReferenceWarnings(
  markdowns: string[],
  resolvers: Pick<OkfResolvers, 'pages' | 'users' | 'files'>,
): Promise<string[]> {
  const trees = await Promise.all(markdowns.map(markdown => parseComark(markdown, { headingIds: false, dissolveBlocks: false })))
  const nids = new Set<number>()
  const uids = new Set<number>()
  const uuids = new Set<string>()
  for (const tree of trees) {
    collectDocNids(tree, nids)
    collectCiteNids(tree, nids)
    collectMentionUids(tree, uids)
    collectUserRefUids(tree, uids)
    collectFileUuids(tree, uuids)
  }
  const [pages, users, files] = await Promise.all([
    resolvers.pages([...nids]),
    resolvers.users([...uids]),
    resolvers.files([...uuids]),
  ])
  return [
    ...[...nids].filter(nid => !pages[nid]).map(nid => `No page you may read has the id ${nid}.`),
    ...[...uids].filter(uid => !users[uid]).map(uid => `No user you may see has the id ${uid}.`),
    ...[...uuids].filter(uuid => !files[uuid]).map(uuid => `No file you may download has the uuid ${uuid}. Upload it and write the uuid the upload answers.`),
  ]
}
