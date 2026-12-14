import {
  collectCiteNids,
  collectDocNids,
  collectFileUuids,
  collectLinkHrefs,
  collectMentionUids,
  collectUserRefUids,
  parseComark,
} from '#shared/utils/comark-tree'
import { DOC_LINK_TAG } from '#shared/utils/doc-links'
import { BLOCK_ID_PREFIX } from '#shared/page-blocks'
import { mapOutsideCode } from './comark-entities'
import { okfSitePathOfLink, parsedHref } from './okf-bundle'
import type { OkfResolvers } from './okf'

/** A link target written as a relative path to an exported page file. */
const RELATIVE_PAGE_FILE = /^(?![a-z][a-z\d+.-]*:|\/|#)([^?#]+\.md)(#.*)?$/i

/** A link target written as a site path, as OKF+Blocks writes page links. */
const SITE_PATH = /^(\/(?!\/)[^?#]*)(#.*)?$/

/** A block id, as a `#fragment` names it. */
const BLOCK_ID = new RegExp(`^${BLOCK_ID_PREFIX}[\\w-]+$`)

/** A `[label](target)` link: no image, no unescaped brackets in the label, no link title. */
const INLINE_LINK = /(?<![!\\])\[((?:\\.|[^[\]\\])*)\]\(([^)\s]+)\)/g

/**
 * What a site path names: a page, a space, or nothing the writer may read.
 *
 * `redirectedTo` is the page's path when the site path redirects to it.
 */
export type SitePathTarget = { nid: number, title: string, redirectedTo?: string } | 'space' | null

/** How one link is written back. */
type LinkRewrite =
  | { kind: 'doc', nid: number, title: string, block: string | null, sitePath: string, redirectedTo?: string }
  | { kind: 'path', sitePath: string }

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

/** The block id a link's `#fragment` names: null for none, undefined for another anchor. */
function fragmentBlock(fragment: string | undefined): string | null | undefined {
  if (!fragment || fragment === '#') return null
  const id = fragment.slice(1)
  return BLOCK_ID.test(id) ? id : undefined
}

/** A label as plain text: Markdown escapes dropped. */
function labelText(label: string): string {
  return label.replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

/** The `:doc` a link to a page is written back as; a label that is the page title is left empty. */
function docLinkMarkdown(label: string, rewrite: Extract<LinkRewrite, { kind: 'doc' }>): string {
  const words = labelText(label).trim() === rewrite.title.trim() ? '' : label
  const block = rewrite.block ? ` block="${rewrite.block}"` : ''
  return `:${DOC_LINK_TAG}${words ? `[${words}]` : ''}{nid="${rewrite.nid}"${block}}`
}

/** The link as the warning suggests writing it. */
function suggestedLink(rewrite: LinkRewrite): string {
  if (rewrite.kind === 'path') return `[text](${rewrite.sitePath})`
  return docLinkMarkdown('', rewrite)
}

/**
 * Writes the page links of written markdown back as links to pages here.
 *
 * - A relative link to an exported page file (`./nuxt/intro.md`) and a site
 *   path (`/space/nuxt/intro`) that name a page the writer may read become
 *   `:doc{nid}`; a `#b-…` fragment becomes its `block`. Another fragment
 *   keeps the link plain, at the site path.
 * - A label that is the page's title is left empty, so the link follows the title.
 * - A path that redirects to a page names that page; the warnings say so.
 * - A relative link to a space becomes its site path.
 * - Any other relative link is kept as written and named in the returned
 *   warnings, as is every one when the page written to has no path. Any other
 *   site path is a plain link and stays.
 * - Only `[text](target)` links are rewritten; another form of a link to a
 *   page here is kept and named, with the link to write.
 * - `pagePath` answers the site path of the page written to; asked only when a link needs it.
 */
export async function resolvePageLinks(
  markdown: string,
  pagePath: () => Promise<string | null>,
  lookup: (sitePath: string) => Promise<SitePathTarget>,
): Promise<{ markdown: string, warnings: string[] }> {
  const hrefs = collectLinkHrefs(await parseComark(markdown, { headingIds: false }))
  const rewrites = new Map<string, LinkRewrite>()
  const unplaced = new Map<string, string>()
  for (const href of hrefs) {
    const relative = RELATIVE_PAGE_FILE.test(href)
    const match = href.match(relative ? RELATIVE_PAGE_FILE : SITE_PATH)
    if (!match) continue
    const from = relative ? await pagePath() : ''
    const file = decodedLink(match[1]!)
    if (from === null || file === null) {
      if (relative) unplaced.set(href, '')
      continue
    }
    const sitePath = relative ? okfSitePathOfLink(from, file) : file
    const fragment = match[2]
    const target = await lookup(sitePath)
    const block = fragmentBlock(fragment)
    if (target && target !== 'space' && block !== undefined) {
      rewrites.set(href, { kind: 'doc', nid: target.nid, title: target.title, block, sitePath, redirectedTo: target.redirectedTo })
    }
    else if (target && relative) {
      rewrites.set(href, { kind: 'path', sitePath: parsedHref(sitePath) + (fragment ?? '') })
    }
    else if (relative) {
      unplaced.set(href, ` (${sitePath})`)
    }
  }
  // Each link target as the markdown writes it, by its parsed form.
  const writtenAs = new Map<string, string>()
  const applied = new Set<string>()
  const rewritten = mapOutsideCode(markdown, text => text.replace(INLINE_LINK, (whole, label: string, written: string) => {
    const href = parsedHref(written)
    writtenAs.set(href, written)
    const rewrite = rewrites.get(href)
    if (!rewrite) return whole
    applied.add(href)
    return rewrite.kind === 'doc' ? docLinkMarkdown(label, rewrite) : `[${label}](${rewrite.sitePath})`
  }))
  const asWritten = (href: string) => writtenAs.get(href) ?? href
  const warnings = [
    ...[...unplaced].map(([href, at]) => `The link "${asWritten(href)}" names no page here${at}; kept as written.`),
    ...[...rewrites]
      .filter(([href]) => !applied.has(href))
      .map(([href, rewrite]) => `The link "${asWritten(href)}" names the page ${rewrite.sitePath} but was kept as written. Write it as ${suggestedLink(rewrite)}.`),
    ...[...rewrites].flatMap(([href, rewrite]) => rewrite.kind === 'doc' && rewrite.redirectedTo && applied.has(href)
      ? [`The link "${asWritten(href)}" redirects to the page "${rewrite.title}" (${rewrite.redirectedTo}); stored as a link to that page.`]
      : []),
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
