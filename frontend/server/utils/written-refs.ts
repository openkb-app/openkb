import {
  collectCiteNids,
  collectDocNids,
  collectFileUuids,
  collectMentionUids,
  collectUserRefUids,
  parseComark,
} from '#shared/utils/comark-tree'
import { DOC_LINK_TAG } from '#shared/utils/doc-links'
import { BLOCK_ID_PREFIX } from '#shared/page-blocks'
import { mapOutsideCode } from './comark-entities'
import { encodedSitePath, okfSitePathOfLink } from './okf-bundle'
import type { OkfResolvers } from './okf'

/** A link target written as a relative path to an exported page file. */
const RELATIVE_PAGE_FILE = /^(?![a-z][a-z\d+.-]*:|\/|#)([^?#]+\.md)(#.*)?$/i

/** A link target written as a site path, as OKF+Blocks writes page links. */
const SITE_PATH = /^(\/(?!\/)[^?#]*)(#.*)?$/

/** A block id, as a `#fragment` names it. */
const BLOCK_ID = new RegExp(`^${BLOCK_ID_PREFIX}[\\w-]+$`)

/** A `[label](target)` link: no image, no unescaped brackets in the label, no link title. */
const INLINE_LINK = /(?<![!\\])\[((?:\\.|[^[\]\\])*)\]\(([^)\s]+)\)/g

/** The page a site path names, or redirects to (`redirectedTo`: the page's path). */
export interface PageAtPath { nid: number, title: string, redirectedTo?: string }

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
function docLinkMarkdown(label: string, page: PageAtPath, block: string | null): string {
  const words = labelText(label).trim() === page.title.trim() ? '' : label
  const anchor = block ? ` block="${block}"` : ''
  return `:${DOC_LINK_TAG}${words ? `[${words}]` : ''}{nid="${page.nid}"${anchor}}`
}

/** How a link target is written back: the link for a label, and what the answer says about it. */
interface LinkRewrite {
  link: (label: string) => string
  warning?: string
}

/** A link kept as written, named in the warnings. */
function keptLink(href: string, warning: string): LinkRewrite {
  return { link: label => `[${label}](${href})`, warning }
}

/** A link to the page as `:doc`; a redirect is named in the warnings. */
function docLinkRewrite(href: string, page: PageAtPath, block: string | null): LinkRewrite {
  if (!page.redirectedTo) {
    return { link: label => docLinkMarkdown(label, page, block) }
  }
  return {
    link: label => docLinkMarkdown(label, page, block),
    warning: `The link "${href}" redirects to the page "${page.title}" (${page.redirectedTo}); stored as a link to that page.`,
  }
}

/** How the link target `href` is written back; null to keep it as written, unnamed. */
async function rewriteOf(
  href: string,
  pagePath: string | null,
  lookup: (sitePath: string) => Promise<PageAtPath | null>,
): Promise<LinkRewrite | null> {
  const siteLink = SITE_PATH.exec(href)
  if (siteLink) {
    const sitePath = decodedLink(siteLink[1]!)
    const page = sitePath === null ? null : await lookup(sitePath)
    const block = fragmentBlock(siteLink[2])
    if (!page || block === undefined) {
      return null
    }
    return docLinkRewrite(href, page, block)
  }

  const relative = RELATIVE_PAGE_FILE.exec(href)
  if (!relative) {
    return null
  }
  if (pagePath === null) {
    return keptLink(href, `The link "${href}" is relative; a write by \`path\` resolves it. Kept as written.`)
  }
  const file = decodedLink(relative[1]!)
  if (file === null) {
    return keptLink(href, `The link "${href}" names no page here; kept as written.`)
  }
  const sitePath = okfSitePathOfLink(pagePath, file)
  const page = await lookup(sitePath)
  if (!page) {
    return keptLink(href, `The link "${href}" names no page here (${sitePath}); kept as written.`)
  }
  const fragment = relative[2] ?? ''
  const block = fragmentBlock(fragment)
  if (block === undefined) {
    return { link: label => `[${label}](${encodedSitePath(sitePath)}${fragment})` }
  }
  return docLinkRewrite(href, page, block)
}

/**
 * Writes the page links of written markdown back as links to pages here.
 *
 * - A relative link to an exported page file (`./nuxt/intro.md`), resolved
 *   against `pagePath`, and a site path (`/space/nuxt/intro`) that name a
 *   page the writer may read become `:doc`; a `#b-…` fragment becomes its
 *   `block`. Another fragment keeps the link plain, at the site path.
 * - A label that is the page's title is left empty, so the link follows the title.
 * - A path that redirects to a page names that page; the warnings say so.
 * - Any other relative link is kept as written and named in the warnings, as
 *   is every one when `pagePath` is null. Any other site path stays.
 * - Only `[text](target)` links are read, outside code.
 */
export async function resolvePageLinks(
  markdown: string,
  pagePath: string | null,
  lookup: (sitePath: string) => Promise<PageAtPath | null>,
): Promise<{ markdown: string, warnings: string[] }> {
  const hrefs = new Set<string>()
  // Only collects: the text comes back unchanged.
  mapOutsideCode(markdown, (text) => {
    for (const link of text.matchAll(INLINE_LINK)) {
      hrefs.add(link[2]!)
    }
    return text
  })
  const rewrites = new Map<string, LinkRewrite>()
  for (const href of hrefs) {
    const rewrite = await rewriteOf(href, pagePath, lookup)
    if (rewrite) rewrites.set(href, rewrite)
  }
  const warnings = [...rewrites.values()].flatMap(rewrite => rewrite.warning ?? [])
  if (rewrites.size === 0) return { markdown, warnings }
  const rewriteLink = (whole: string, label: string, href: string): string => rewrites.get(href)?.link(label) ?? whole
  const rewritten = mapOutsideCode(markdown, text => text.replace(INLINE_LINK, rewriteLink))
  return { markdown: rewritten, warnings }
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
