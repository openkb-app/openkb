/**
 * Comark tree passes, shared by the read path (server-side CE enrichment) and
 * the chat surfaces (client-side, per streamed chunk).
 *
 * The parser's tree is what the page renders — `@comark/vue`'s
 * `MarkdownDocument` mounts every node, HTML elements as themselves and
 * component tags as the Vue components the map names. So everything this
 * module does is tree → tree: resolve what only the server knows, rewrite what
 * the renderer must not be handed, and leave the shape alone.
 *
 * The passes:
 * - `::block{#id}` wrapper fences dissolve into their children.
 * - `::image{file="…"}` and `::attachment{file="…"}` UUIDs resolve through the
 *   caller's resolver in one batch, `doc` components (`:doc[Label]{nid="42"}`,
 *   shared/utils/doc-links.ts) likewise. The doc resolver is the reader's own: a reader who may see the
 *   target gets its live title, one who may not gets the author's stored label.
 * - `citation` components (`:citation{nid="42" block="b-4f2a" v="…"}`,
 *   shared/utils/citations.ts) resolve the same way, with the cited pages'
 *   current block versions, and become numbered chips — the number handed out
 *   here, never stored. {@link citationsByBlock} reads each block's own
 *   sources back off the result, and {@link referencesByBlock} reads the
 *   edges a block holds off the parsed tree, for the chunk index.
 * - Tags whose source is not prose are dropped, as are HTML comments;
 *   comark reads processing instructions and CDATA as text. An HTML element
 *   is held to the text format's allowed list (`allowedHtml`, from
 *   `GET /openkb/schema`): an unlisted tag unwraps to its children, an
 *   unlisted attribute drops, and a value-restricted attribute keeps only the
 *   values the list carries. A built component is held to its
 *   declaration instead: its stored props, and a block component's `b-*` id.
 *   The renderer hands what it is given straight to the DOM.
 * - Nothing loads from an untrusted host (`allowedHosts`): an `img` with a
 *   remote source becomes a link to it ({@link remoteImageLink}), and every
 *   other attribute that loads something remote drops ({@link loadsRemote}).
 *   In AI output (`aiOutput`), outside full trust, every absolute URL counts
 *   as remote, and a fence component draws no links.
 *   A link to an untrusted host is marked external ({@link externalLink}).
 * - A component nobody has built becomes `unknown`, so a fence can never name
 *   an app component into the page.
 * - With a highlighter, a `pre > code` fence becomes a `code-block` node
 *   carrying its token lines (shared/utils/code-highlight.ts), and a fence
 *   component's fence a `fence` node (shared/utils/fences.ts).
 * - Read path only: every id-bearing top-level block gets a ¶ link.
 *
 * Three parser plugins, for every reader including the editor:
 * - {@link dataImages} widens the parser's `data:` check.
 * - {@link inlineComponents} reads an inline component glued to a word
 *   (`see:doc[A]{nid="1"}`) as the component comark writes it, and keeps
 *   `(:smile)` or `"key":value` text.
 * - {@link unterminatedComments} reads an unterminated `<!--` as text, so it
 *   does not hide the rest of the body.
 */
import { BLOCK_ID_PREFIX } from '#shared/page-blocks'
import { comarkComponentDeclarations, listChipComponentDeclarations, readBooleanPropBindings } from '#shared/utils/comark-components'
import { isFileUuid, type ResolvedFile } from './files'
import { isUserRefsSchema, parseUserRefs, type UserNames } from './comark-prop-types'
import { DOC_LINK_TAG, docLinkHref, docLinkTarget, type ResolvedDoc } from '#shared/utils/doc-links'
import {
  CITATION_TAG,
  citeKey,
  citeState,
  citeTarget,
  citeUrlTitle,
  type CiteState,
} from '#shared/utils/citations'
import type { CodeLine } from '#shared/utils/code-highlight'
import { codeLanguage } from '#shared/utils/code-languages'
import { FENCE_TAG, fenceFor, type FenceDefinition, type FenceRender } from '#shared/utils/fences'

/** What one attribute may carry: any value, or only the listed ones. */
export type AttrRule = true | Record<string, true>

/**
 * What the text format allows per tag, `*` holding what applies to every tag.
 * A trailing `*` globs, on an attribute name and on a value alike; `true` for
 * a whole tag is "any attribute".
 */
export type AllowedHtml = Record<string, true | Record<string, AttrRule>>

/**
 * How AI output treats links and images, as drupal/ai's settings say
 * (`body.aiOutput` of `GET /openkb/schema`):
 * - `rewrite`: a link to an untrusted host shows its words and its URL.
 * - `delete`: it shows its words only.
 * - `full_trust`: AI output renders as page content does.
 *
 * Outside full trust no absolute image loads.
 */
export type AiOutputMode = 'rewrite' | 'delete' | 'full_trust'

export type ComarkProps = Record<string, unknown>
export type ComarkNode = string | [tag: string, props: ComarkProps, ...children: ComarkNode[]]

/** One source an answer cited, as much of it as a chip shows. */
export interface CitationChip {
  /** The number the chip shows. */
  n: number
  /** The marker part it stands for: `4`, or `4#b-1a2b` for a block of source 4. */
  cite: string
  title?: string
  /** Where the chip leads, anchored on the cited block. A chip without one is not rendered. */
  path?: string
}

/** A cited page, as resolving one citation's target answers it. */
export interface ResolvedCite extends ResolvedDoc {
  /** The page's block id → current version, for the comparison staleness is. */
  versions: Record<string, string>
}

/** One source a block cites, as the chip and the block's card state it. */
export interface CitationSource {
  n: string
  title: string
  /** Absent for a citation whose page did not resolve: there is nowhere to send the reader. */
  path?: string
  /** Absent while the citation still reads as it was made. */
  state?: Exclude<CiteState, 'ok'>
}

/**
 * What one block references: the sources it cites, and the pages it links to.
 *
 * Two lists rather than one, because they say different things: a citation
 * carries provenance and can go stale, a link is navigation and cannot.
 *
 * An edge names a page as `"42"` and one of its blocks as `"42#b-4f2a"`; a
 * block-level reference carries both, so one term answers "what references
 * this page" and one "what references this block". A citation of a source
 * outside the knowledge base is no edge: there is nothing to look back from.
 */
export interface BlockReferences {
  cites: string[]
  links: string[]
}

/** The tag a highlighted code fence renders under. See `HighlightedCodeBlock`. */
export const CODE_BLOCK_TAG = 'code-block'

export type CodeHighlighter = (code: string, info: string) => Promise<CodeLine[]>

/** The tag an unbuilt component renders under. See `UnknownComponentFallback`. */
export const UNKNOWN_TAG = 'unknown'

/**
 * HTML elements emitted by comark's CommonMark/GFM parsing. Anything
 * not in this set is treated as an MDC component.
 */
export const HTML_ELEMENTS = new Set([
  // block
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'div', 'section', 'article', 'aside',
  'ul', 'ol', 'li',
  'blockquote', 'pre', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  // inline
  'em', 'strong', 'code', 'del', 'ins', 'sub', 'sup', 'mark',
  'a', 'img', 'br', 'span',
  'kbd', 'abbr', 'u',
  'input', // task lists
])

/** The component tags the page has a renderer for. */
export const COMPONENT_TAGS = new Set(Object.keys(comarkComponentDeclarations))

/** The attributes each built component may carry: its stored props, and a block component's `b-*` id. */
const COMPONENT_ATTRIBUTE_RULES = new Map(Object.values(comarkComponentDeclarations).map((declaration) => {
  const rules: Record<string, AttrRule> = Object.fromEntries(Object.keys(declaration.props).map(name => [name, true]))
  if (!declaration.inline) rules.id = { [`${BLOCK_ID_PREFIX}*`]: true }
  return [declaration.tag, rules]
}))

/**
 * Tags dropped with their content. comark parses raw `<script>`, `<style>`,
 * `<template>`, `<iframe>` as MDC components, and their source is not prose.
 * A raw `<embed>` is the `::embed` component: it shows a page file only.
 */
export const DROPPED_TAGS = new Set(['script', 'style', 'template', 'iframe', 'object'])

/**
 * Block tags the ¶ fragment link is emitted into. It is a phrasing-content
 * child of the block itself, so it is only valid where phrasing is: a list,
 * table or code fence stays addressable by its id but carries no affordance.
 */
const LINKABLE_BLOCKS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p'])

/** How much of a block's own text its link quotes. */
const LINK_NAME_LIMIT = 48

export type FileResolver = (uuids: string[]) => Promise<Record<string, ResolvedFile>>
export type DocResolver = (nids: number[]) => Promise<Record<number, ResolvedDoc>>
export type CiteResolver = (nids: number[]) => Promise<Record<number, ResolvedCite>>
export type UserResolver = (uids: number[]) => Promise<UserNames>

export interface TreeOptions {
  /**
   * Resolves the page files `::attachment{file}` and `::image{file}` name, in
   * one batch and under the caller's own carrier (ADR 0020).
   */
  resolveFiles?: FileResolver
  /**
   * Resolves `:doc[…]{nid="…"}` targets, in one batch and under the caller's
   * own auth carrier, so the rendering is per reader.
   */
  resolveDocs?: DocResolver
  /**
   * Resolves `:citation{nid="…"}` targets, the same way and under the same
   * carrier, plus the targets' current block versions — which is what says
   * whether a citation still reads as it was made. Without it a citation
   * renders as nothing: the index holds the page's words, not its chrome.
   */
  resolveCites?: CiteResolver
  /**
   * Names the users of the component props typed `UserRefs`, in one batch.
   * Each such component gets the names of its uids as the `@render` prop
   * `userNames`; a uid the resolver leaves out has none.
   */
  resolveUsers?: UserResolver
  /** Tokenizes code fences. Without it a fence stays a plain `pre > code`. */
  highlightCode?: CodeHighlighter
  /**
   * Renders fence components into the tree. Without it they draw in the
   * browser. Server only (server/utils/fences.ts).
   */
  renderFence?: FenceRenderer
  /** See {@link withBlockLinks}. Read path only. */
  blockLinks?: boolean
  /**
   * The sources a bare `[n]` may be rendered as a citation chip for. Chat only
   * — a page cites in prose. A marker naming a number they lack is put
   * back as it was written, so a chip always leads somewhere.
   *
   * An authored `[label]{.cls}` span carries attributes and is left alone.
   */
  citationChips?: readonly CitationChip[]
  /**
   * The text format's allowed list, as `GET /openkb/schema` publishes it.
   * Absent — the schema was unreachable — leaves the built-in checks as the
   * floor, so a page still renders.
   */
  allowedHtml?: AllowedHtml
  /**
   * The text is a partial chat answer: comark auto-closes open constructs.
   * Off for a stored document, which is complete; there the auto-close only
   * misreads markers, e.g. `**b***i*` gains a trailing `****`.
   */
  streaming?: boolean
  /**
   * Leaves a remote image an `img`, its source dropped, so its alt and title
   * stay its words. Only for a tree that is read, never rendered: the index.
   */
  keepRemoteImageAlt?: boolean
  /**
   * Hosts trusted as the site's own: images load from them, links to them are
   * not marked external. `*.example.com` is every subdomain. See
   * {@link trustedHosts}.
   */
  allowedHosts?: readonly string[]
  /**
   * AI output, and how it treats links and images. Outside full trust no
   * absolute image loads, trusted host or not, so an injected answer cannot
   * send data out in an image URL. See {@link AiOutputMode}.
   */
  aiOutput?: AiOutputMode
}

/** One markdown-it inline rule, as its ruler holds it. */
type InlineRule = (state: unknown, silent: boolean) => boolean

/** What {@link dataImages} touches on the markdown-it instance. */
interface ImageRuleHost {
  validateLink: (url: string) => boolean
  inline: {
    ruler: {
      at: (name: string, fn: InlineRule) => void
      __rules__: { name: string, fn: InlineRule }[]
    }
  }
}

/**
 * Widens the parser's `data:` check to `data:image/*`, matching `isSafeAttr`.
 * markdown-it's own list is raster-only, and shares the check with links, so it
 * is widened only while the image rule runs.
 */
export const dataImages = {
  name: 'openkb-data-images',
  // markdown-it's types do not declare the rule lists the plugin reads.
  markdownItPlugins: [(instance: unknown) => {
    const md = instance as ImageRuleHost
    const image = md.inline.ruler.__rules__.find(rule => rule.name === 'image')?.fn
    if (!image) return
    let forImage = false
    const inherited = md.validateLink.bind(md)
    md.validateLink = (url: string) => (forImage && isDataImage(url)) || inherited(url)
    md.inline.ruler.at('image', (state, silent) => {
      forImage = true
      try {
        return image(state, silent)
      }
      finally {
        forImage = false
      }
    })
  }],
}

/**
 * The `data:` image types the parser's sanitizer keeps: comark's raster list
 * plus SVG, which runs no script inside an `<img>` (OKB-263). The option is a
 * local patch of comark until upstream has it (`frontend/patches/README.md`,
 * https://github.com/comarkdown/comark/pull/715).
 */
const DATA_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/svg+xml']

/** The file components' inline form: `:attachment[label]{…}`, `:attachment{…}`, `:image{…}`. */
const INLINE_FILE_COMPONENTS = { withLabel: ['attachment'], withoutLabel: ['image', 'attachment'] }

/**
 * The start of an inline component the editor writes, up to its `[` or `{`:
 * every chip (`[` with a slot, `{` without) and the inline file components.
 */
const INLINE_COMPONENT_START = (() => {
  const chips = listChipComponentDeclarations()
  const withLabel = [...chips.filter(chip => chip.slot).map(chip => chip.tag), ...INLINE_FILE_COMPONENTS.withLabel]
  const withoutLabel = [...chips.filter(chip => !chip.slot).map(chip => chip.tag), ...INLINE_FILE_COMPONENTS.withoutLabel]
  return new RegExp(`:(?:(?:${withLabel.join('|')})\\[|(?:${withoutLabel.join('|')})\\{(?!\\{))`, 'y')
})()

/**
 * The characters stored bodies were written for an inline component to follow;
 * after any other one only the editor's own glued chips read as a component.
 * comark also reads one after `(`, a quote or an opening bracket (comark #686),
 * which would turn stored text such as `(:smile)` into a component.
 *
 * @todo Remove after 1.0, with BodyRespelling: the bodies it re-spelled hold
 *   the colon escaped (`(\:smile)`), which comark reads as text.
 */
const COMPONENT_BOUNDARY = /[ \t\n*_[\]})>]/

/**
 * Reads an inline component only after a {@link COMPONENT_BOUNDARY} character;
 * {@link INLINE_COMPONENT_START} components, as the editor writes them, after
 * any character.
 *
 * So `(:doc[Page]{nid="1"})` keeps its link and `(:smile)` stays text.
 */
export const inlineComponents = {
  name: 'openkb-inline-components',
  // markdown-it's types do not declare the rule lists the plugin reads.
  markdownItPlugins: [(instance: unknown) => {
    const md = instance as ImageRuleHost
    const component = md.inline.ruler.__rules__.find(rule => rule.name === 'comark_inline_component')?.fn
    if (!component) throw new Error('comark inline component rule not found')
    md.inline.ruler.at('comark_inline_component', (state, silent) => {
      const inline = state as { src: string, pos: number }
      const { src, pos } = inline
      if (!pos || COMPONENT_BOUNDARY.test(src[pos - 1]!)) return component(state, silent)
      INLINE_COMPONENT_START.lastIndex = pos
      if (!INLINE_COMPONENT_START.test(src)) return false
      // comark's rule checks the character before the `:`: a space, for this call.
      inline.src = `${src.slice(0, pos - 1)} ${src.slice(pos)}`
      try {
        return component(state, silent)
      }
      finally {
        inline.src = src
      }
    })
  }],
}

/** One markdown-it block rule, as its ruler holds it. */
type BlockRule = (state: BlockState, startLine: number, endLine: number, silent: boolean) => boolean

interface BlockState {
  src: string
  bMarks: number[]
  eMarks: number[]
  tShift: number[]
  sCount: number[]
  blkIndent: number
}

interface CoreToken {
  type: string
  content: string
  map: [number, number] | null
  children: CoreToken[] | null
}

/** What {@link unterminatedComments} touches on the markdown-it instance. */
interface CommentRuleHost {
  block: {
    ruler: {
      at: (name: string, fn: BlockRule, options: { alt: string[] }) => void
      __rules__: { name: string, fn: BlockRule }[]
    }
  }
  core: { ruler: { push: (name: string, fn: (state: { src: string, tokens: CoreToken[] }) => void) => void } }
}

/**
 * Keeps a `<!--` with no end marker as text. comark reads one as a comment
 * running to the end of the document: an HTML block starting with it, and any
 * text starting with it, escaped (`\<!--`) or not.
 * - Block: such a start, with no `-->` in its container, is a paragraph.
 * - Text: a text run starting with `<!--` is split after its `<`, so comark's
 *   tree builder does not open a comment on it, when it was escaped or no
 *   `-->` follows in the document.
 */
export const unterminatedComments = {
  name: 'openkb-unterminated-comments',
  // markdown-it's types do not declare the rule lists the plugin reads.
  markdownItPlugins: [(instance: unknown) => {
    const md = instance as CommentRuleHost
    /** markdown-it's block rule of this name. */
    const findBlockRule = (name: string) => md.block.ruler.__rules__.find(rule => rule.name === name)?.fn
    const paragraph = findBlockRule('paragraph')
    const htmlBlock = findBlockRule('html_block')
    if (!paragraph || !htmlBlock) throw new Error('markdown-it paragraph or html_block rule not found')
    md.block.ruler.at('html_block', (state, startLine, endLine, silent) =>
      unterminatedComment(state, startLine, endLine)
        ? !silent && paragraph(state, startLine, endLine, false)
        : htmlBlock(state, startLine, endLine, silent), { alt: ['paragraph', 'reference', 'blockquote'] })
    md.core.ruler.push('openkb_comment_text', (state) => {
      const lineStarts = [0, ...[...state.src.matchAll(/\n/g)].map(match => match.index + 1)]
      for (const token of state.tokens) {
        if (!token.children?.some(child => child.type === 'text' && child.content.startsWith('<!--'))) continue
        const closed = state.src.includes('-->', lineStarts[token.map?.[0] ?? 0])
        if (closed && !token.content.includes('\\<!--')) continue
        token.children = token.children.flatMap(child => child.type === 'text' && child.content.startsWith('<!--')
          ? [{ ...child, content: '<' }, { ...child, content: child.content.slice(1) }]
          : [child])
      }
    })
  }],
}

/** Whether a `<!--` block starts here with no `-->` in its container. */
function unterminatedComment(state: BlockState, startLine: number, endLine: number): boolean {
  /** Line `n`'s text after its indent. */
  const lineText = (n: number) => state.src.slice(state.bMarks[n]! + state.tShift[n]!, state.eMarks[n])
  if (state.sCount[startLine]! - state.blkIndent >= 4 || !lineText(startLine).startsWith('<!--')) return false
  for (let n = startLine; n < endLine && (n === startLine || state.sCount[n]! >= state.blkIndent); n++) {
    if (lineText(n).includes('-->')) return false
  }
  return true
}

/** The page body, or one chat answer, as the page renders it. */
export async function markdownToTree(
  markdown: string,
  options: TreeOptions = {},
): Promise<ComarkNode[]> {
  return cleanTree(await parseComark(markdown, { streaming: options.streaming }), options)
}

/** How {@link parseComark} parses. */
export interface ParseComarkOptions {
  /** Closes what a streamed, unfinished document leaves open. */
  streaming?: boolean
  headingIds?: boolean
  /** Dissolves the `::block{#id}` wrappers; on by default. */
  dissolveBlocks?: boolean
}

/**
 * The document as comark parses it, `::block{#id}` wrappers dissolved unless
 * `dissolveBlocks` is off.
 *
 * The tree before anything is resolved or filtered, which is where a caller
 * reads the reference nodes off: {@link cleanTree} renders a citation as a
 * chip and, with nothing to resolve it against, as nothing at all.
 */
export async function parseComark(
  markdown: string,
  { streaming = false, headingIds = true, dissolveBlocks = true }: ParseComarkOptions = {},
): Promise<ComarkNode[]> {
  if (!markdown || !markdown.trim()) return []
  // Dynamic so the parser is its own chunk: the read page is handed a tree
  // the server already built, and only the chat surfaces and the editor parse
  // in the browser.
  const { parseMarkdown } = await import('comark')
  const { default: security } = await import('comark/plugins/security')
  const plugins = [dataImages, inlineComponents, unterminatedComments, security({ dataImageTypes: DATA_IMAGE_TYPES })]
  const parsed = await parseMarkdown(markdown, { plugins, autoClose: streaming, headingIds })
  const nodes = parsed.nodes as ComarkNode[]
  unescapeImageAlts(nodes)
  return dissolveBlocks ? dissolveBlockFences(nodes) : nodes
}

/**
 * Drops the backslash escapes comark keeps in an image's alt text, in place:
 * `![x\\](/i.png)` has the alt `x\`. comark issue
 * https://github.com/comarkdown/comark/issues/709, fix in
 * https://github.com/comarkdown/comark/pull/712.
 *
 * Accepted limit: a raw-HTML `<img>` alt is unescaped too, where a backslash is
 * literal (`alt="C:\_tmp"` reads `C:_tmp`).
 */
function unescapeImageAlts(nodes: ComarkNode[]): void {
  for (const node of nodes) {
    if (!Array.isArray(node)) continue
    const [tag, props, ...children] = node
    if (tag === 'img' && typeof props.alt === 'string') {
      props.alt = props.alt.replace(/\\([!-/:-@[-`{-~])/g, '$1')
    }
    unescapeImageAlts(children)
  }
}

/** The passes {@link markdownToTree} runs, over a tree already parsed. */
export async function cleanTree(
  nodes: ComarkNode[],
  options: TreeOptions = {},
): Promise<ComarkNode[]> {
  if (nodes.length === 0) return []
  const fileUuids = collectFileUuids(nodes)
  const docNids = collectDocNids(nodes)
  const citedNids = options.resolveCites ? collectCiteNids(nodes) : []
  const userUids = options.resolveUsers ? collectUserRefUids(nodes) : []
  // Two reads, not one: resolving a citation reads the cited page's whole body
  // to hash its blocks, and a document link needs none of that.
  const [files, docs, cited, users] = await Promise.all([
    fileUuids.length > 0 && options.resolveFiles ? options.resolveFiles(fileUuids) : {},
    docNids.length > 0 && options.resolveDocs ? options.resolveDocs(docNids) : {},
    citedNids.length > 0 && options.resolveCites ? options.resolveCites(citedNids) : {},
    userUids.length > 0 && options.resolveUsers ? options.resolveUsers(userUids) : {},
  ])
  const aiOutput = options.aiOutput === 'full_trust' ? undefined : options.aiOutput
  const ctx: PassContext = {
    files,
    docs,
    users,
    cites: options.resolveCites ? { resolved: cited, numbers: new Map() } : undefined,
    citationChips: options.citationChips,
    allowed: options.allowedHtml,
    keepRemoteImageAlt: options.keepRemoteImageAlt,
    hosts: options.allowedHosts ?? [],
    loadHosts: aiOutput ? [] : options.allowedHosts ?? [],
    aiOutput,
  }
  let clean = cleanChildren(nodes, ctx, false)
  if (options.highlightCode) {
    clean = await withCodeBlocks(clean, options.highlightCode, options.renderFence, Boolean(aiOutput))
    if (options.streaming) clean = withOpenFence(clean)
  }
  return options.blockLinks ? withBlockLinks(clean) : clean
}

/** What the passes carry down: everything resolved up front, plus the switches. */
interface PassContext {
  files: Record<string, ResolvedFile>
  docs: Record<number, ResolvedDoc>
  users: UserNames
  /** The cited pages, and the numbers handed out so far. Absent drops citations. */
  cites?: { resolved: Record<number, ResolvedCite>, numbers: Map<string, number> }
  citationChips?: readonly CitationChip[]
  allowed?: AllowedHtml
  keepRemoteImageAlt?: boolean
  /** Hosts links to are not external. */
  hosts: readonly string[]
  /** Hosts images and other loading attributes may load from. */
  loadHosts: readonly string[]
  /** AI output not in full trust. */
  aiOutput?: Exclude<AiOutputMode, 'full_trust'>
  /** Below an `a`, where a link may not nest. */
  insideLink?: boolean
}

/**
 * One level of the tree, rewritten. `inline` says a component here sits in
 * phrasing content and may not render a block box of its own (ADR 0012): it is
 * set under any HTML element and propagates through inline components. The tree
 * spells `> ::callout` and `:callout[…]` alike, so the ambiguous cases resolve
 * to inline — phrasing content is valid wherever a block box would be.
 */
function cleanChildren(nodes: ComarkNode[], ctx: PassContext, inline: boolean): ComarkNode[] {
  return nodes.flatMap(node => cleanNode(node, ctx, inline))
}

/** One node, as zero (dropped), one, or — an unlisted tag — its children. */
function cleanNode(node: ComarkNode, ctx: PassContext, inline: boolean): ComarkNode[] {
  if (typeof node === 'string') return ctx.citationChips ? citedText(node, ctx.citationChips) : [node]
  const [tag, rawProps, ...children] = node
  // No tag: an HTML comment.
  if (!tag || DROPPED_TAGS.has(tag)) return []
  if (ctx.citationChips && isCitationRef(node)) return chipsFor(`[${node[2]}]`, ctx.citationChips)
  if (ctx.citationChips && isBareSpan(node)) return ['[', ...cleanChildren(children, ctx, true), ']']
  // A tag that is neither a built component nor on the format's list is not
  // the author's to write: the words below it stay, the element itself does
  // not. A void tag has no children, so the same rule drops it.
  const componentRules = COMPONENT_ATTRIBUTE_RULES.get(tag)
  if (!componentRules && ctx.allowed && !Object.hasOwn(ctx.allowed, tag)) return cleanChildren(children, ctx, inline)
  if (tag === 'img' && !ctx.keepRemoteImageAlt && isRemoteSource(String(rawProps?.src ?? ''), ctx.loadHosts)) {
    return [remoteImageLink(rawProps, ctx)]
  }
  const props = allowedProps(plainBindings(tag, rawProps ?? {}), componentRules ?? tagRules(tag, ctx.allowed), ctx.loadHosts)

  if (tag === DOC_LINK_TAG) return [docLinkNode(props, children, ctx)]
  // A citation naming no source is not this component: it unwraps to the words
  // it holds, as any tag the format does not list does.
  if (tag === CITATION_TAG) return citeNode(props, ctx) ?? cleanChildren(children, ctx, true)
  // An anchor the attribute filter stripped the href from is not a link.
  if (tag === 'a' && props.href === undefined) return [['span', props, ...cleanChildren(children, ctx, true)]]
  if (tag === 'a' && isUntrustedLink(String(props.href), ctx.hosts)) return externalLink(props, children, ctx)
  if (HTML_ELEMENTS.has(tag)) {
    // A `[1]` inside code is code, not a citation.
    let inner = tag === 'code' || tag === 'pre' ? { ...ctx, citationChips: undefined } : ctx
    if (tag === 'a') inner = { ...inner, insideLink: true }
    const element: ComarkNode = [tag, props, ...cleanChildren(children, inner, true)]
    return [isTaskItem(tag, rawProps ?? {}) ? withTaskLabel(element) : element]
  }

  // A component keeps its tag where the page has a renderer for it and takes
  // the fallback otherwise, so a fence can never name an app component into
  // the page. `inline` is ours to say: an attribute of that name is already
  // gone, so it cannot make a block component render as phrasing or back.
  // Children carry the component's own flag: what sits inside an inline
  // component is phrasing content too.
  // A mention carries its words as `label` too: a renderer cannot read them
  // back from its slot.
  const known = COMPONENT_TAGS.has(tag)
  const own = FILE_TAGS.has(tag) ? fileProps(tag, props, ctx) : props
  const inner = cleanChildren(children, ctx, inline)
  return [[
    known ? tag : UNKNOWN_TAG,
    {
      ...own,
      ...(known ? {} : { name: tag }),
      ...(tag === 'mention' ? { label: collectText(inner) } : {}),
      ...(known ? userNamesProp(tag, own, ctx.users) : {}),
      ...(inline ? { inline: true } : {}),
    },
    ...inner,
  ]]
}

/**
 * A remote image as the link a reader may follow: `🖼 alt — host`. Inside a
 * link, in AI output, or for a source that is no safe link, the words only.
 */
function remoteImageLink(props: ComarkProps, ctx: PassContext): ComarkNode {
  const { href, words } = remoteImageLinkParts(String(props.src), props.alt)
  if (ctx.insideLink || ctx.aiOutput || !href) return `🖼 ${words}`
  return ['a', { href, rel: 'noopener noreferrer nofollow' }, ['span', { 'aria-hidden': 'true' }, '🖼 '], words]
}

/**
 * What a remote image shows instead: its alt and host, and its URL where that
 * is a safe link. The editor shows the same.
 */
export function remoteImageLinkParts(src: string, alt: unknown): { href: string | null, words: string } {
  const url = src.replace(CONTROLS, '')
  const label = typeof alt === 'string' && alt.trim() !== '' ? alt.trim() : 'Image'
  const host = URL.canParse(url, 'https://host.invalid') ? new URL(url, 'https://host.invalid').host : ''
  return {
    href: host && isSafeAttr('href', url) ? url : null,
    words: host ? `${label} — ${host}` : label,
  }
}

/** What a link to an untrusted host carries: no referrer, no ranking, the external marker. */
const EXTERNAL_REL = 'external noopener noreferrer nofollow'

/**
 * A link to an untrusted host, marked external. In AI output no link:
 * - `rewrite`: its words and its URL as text, so the reader sees where it
 *   would go before opening it.
 * - `delete`: its words only.
 */
function externalLink(props: ComarkProps, children: ComarkNode[], ctx: PassContext): ComarkNode[] {
  const inner = cleanChildren(children, { ...ctx, insideLink: true }, true)
  if (!ctx.aiOutput) return [['a', { ...props, rel: EXTERNAL_REL }, ...inner]]
  if (ctx.aiOutput === 'delete') return inner
  const href = String(props.href)
  return collectText(inner).trim() === href ? [href] : [...inner, ` (${href})`]
}

/** A GFM task-list item, by the class comark's own parsing puts on it. */
function isTaskItem(tag: string, props: ComarkProps): boolean {
  return tag === 'li' && String(props.class ?? '').includes('task-list-item')
}

/**
 * Name the checkbox comark renders for a task-list item.
 *
 * The plugin emits a bare `<input type="checkbox">` in front of the item text,
 * so without this every task item is a form control a screen reader announces
 * as "checkbox, checked" and nothing more. The item's own text is the name.
 */
function withTaskLabel(node: ComarkNode): ComarkNode {
  if (typeof node === 'string') return node
  const [tag, props, ...children] = node
  return [tag, props, ...children.map((child) => {
    if (typeof child === 'string' || child[0] !== 'input' || child[1].type !== 'checkbox') return child
    return [child[0], { ...child[1], 'aria-label': collectText(children).trim() }] as ComarkNode
  })]
}

/**
 * One citation, as the chip a reader sees: its number, where it leads, and
 * whether it still reads as it was made.
 *
 * The number is this pass's, handed out in document order and once per target,
 * so two citations of one block carry one number. The version stays the
 * node's, so two blocks that cite one source at different versions share a
 * number and say separately how each of them stands. Without a resolver there
 * is nothing to number against and the citation renders as nothing — which is
 * what the indexable projection wants.
 *
 * Null for props naming no source, which is not a citation at all.
 */
function citeNode(props: ComarkProps, ctx: PassContext): ComarkNode[] | null {
  const target = citeTarget(props)
  if (!target) return null
  const cites = ctx.cites
  if (!cites) return []
  const key = citeKey(target)
  const n = cites.numbers.get(key) ?? cites.numbers.size + 1
  cites.numbers.set(key, n)

  if (target.kind === 'url') {
    return [[CITATION_TAG, { n: String(n), title: citeUrlTitle(target.url), path: target.url }]]
  }
  const resolved = cites.resolved[target.nid]
  const state = citeState(target, resolved?.versions ?? null)
  // A chip leads where the reader can go: the block, or — its block gone —
  // the page, or nowhere at all when the page itself did not resolve.
  const path = resolved
    ? docLinkHref(target.nid, resolved.path, state === 'dangling' ? null : target.block)
    : ''
  return [[CITATION_TAG, {
    n: String(n),
    title: resolved?.title ?? '',
    ...(path === '' ? {} : { path }),
    ...(state === 'ok' ? {} : { state }),
  }]]
}

/**
 * What one document link renders: the resolved view, or — for a component
 * naming no page — the words it wrapped, which is not a link at all.
 */
function docLinkNode(props: ComarkProps, children: ComarkNode[], ctx: PassContext): ComarkNode {
  const view = docLinkView(props, children, ctx.docs)
  if (!view) return collectText(children).trim()
  const { words, ...link } = view
  return [DOC_LINK_TAG, link, words]
}

/** One cited number, with the block of the source it names: `4` or `4#b-1a2b`. */
const CITE_ONE = String.raw`\d+(?:#b-[\w-]+)?`

/** What one marker names: `1`, `4#b-1a2b`, or `2, 3` written as a single marker. */
const CITE_NUMBERS = new RegExp(String.raw`^${CITE_ONE}(?:\s*,\s*${CITE_ONE})*$`)

/** The same, as it sits in a text node. */
const CITE_IN_TEXT = new RegExp(String.raw`\[(${CITE_ONE}(?:\s*,\s*${CITE_ONE})*)\]`, 'g')

/**
 * A bare `[7]` or `[2, 3]` in the prose: an attribute-less span of digits.
 *
 * comark's MDC span syntax eats the brackets, so by the time attributes exist
 * the literal marker is gone.
 */
function isCitationRef(node: ComarkNode): node is [string, ComarkProps, string] {
  return typeof node !== 'string'
    && node[0] === 'span'
    && Object.keys(node[1] ?? {}).length === 0
    && node.length === 3
    && typeof node[2] === 'string'
    && CITE_NUMBERS.test(node[2])
}

/**
 * A `[1#main]` or `[see above]` in an answer: an attribute-less span.
 *
 * comark's span syntax eats the brackets; an answer is model prose, not MDC,
 * so the brackets stay as written.
 */
function isBareSpan(node: ComarkNode): boolean {
  return typeof node !== 'string'
    && node[0] === 'span'
    && Object.keys(node[1] ?? {}).length === 0
}

/**
 * The markers one text node still carries, as chips.
 *
 * Only the last of `[1][2]` parses as a span: markdown reads the ones before
 * it as reference links and, finding no definition, writes them back as text.
 */
function citedText(text: string, cited: readonly CitationChip[]): ComarkNode[] {
  const out: ComarkNode[] = []
  let read = 0
  for (const match of text.matchAll(CITE_IN_TEXT)) {
    if (match.index > read) out.push(text.slice(read, match.index))
    out.push(...chipsFor(match[0], cited))
    read = match.index + match[0].length
  }
  if (read === 0) return [text]
  if (read < text.length) out.push(text.slice(read))
  return out
}

/**
 * One marker's numbers as chips.
 *
 * A marker whose numbers are not all cited stays text, as written. A chip is a
 * link, so a source with no path is no better than an uncited number.
 */
function chipsFor(marker: string, cited: readonly CitationChip[]): ComarkNode[] {
  const chips: ComarkNode[] = []
  for (const cite of markerParts(marker)) {
    const chip = cited.find(c => c.cite === cite)
    if (!chip?.path) return [marker]
    chips.push([CITATION_TAG, { n: String(chip.n), title: chip.title ?? '', path: chip.path }])
  }
  return chips
}

/** What one `[…]` marker cites: `[1, 4#b-1a2b]` is `1` and `4#b-1a2b`. */
function markerParts(marker: string): string[] {
  return marker.slice(1, -1).split(',').map(part => part.trim())
}

/** A fenced code block, to its closing fence or the end of a streaming text. */
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,}).*$[\s\S]*?(?:^ {0,3}\1.*$|(?![\s\S]))/gm

/** An inline code span: a backtick run, closed by a run of the same length. */
const CODE_SPAN = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g

/**
 * Every marker part the text cites, in the order it is written.
 *
 * A marker in code is code: it renders as written, so it cites nothing.
 */
export function citedParts(text: string): string[] {
  const prose = text.replace(CODE_FENCE, '').replace(CODE_SPAN, '')
  return [...prose.matchAll(CITE_IN_TEXT)].flatMap(match => markerParts(match[0]))
}

/**
 * What one block's link is called.
 *
 * By the block's own opening words, so a screen reader's list of links is a
 * list of places rather than forty identical "Link to this block" entries
 * (WCAG 2.4.4). The link sits inside its block, so a heading's own accessible
 * name ends up repeating those words — the cost of naming the link at all,
 * paid where the alternative is a name that says nothing. A block with no
 * words to quote (a bare image) keeps the generic name.
 *
 * Sliced by code point: a name cut through a surrogate pair ends in a
 * replacement character.
 */
function blockLinkLabel(children: ComarkNode[]): string {
  const words = collectText(children).replace(/\s+/g, ' ').trim()
  if (!words) return 'Link to this block'
  const points = [...words]
  const quoted = points.length > LINK_NAME_LIMIT
    ? `${points.slice(0, LINK_NAME_LIMIT).join('').trimEnd()}…`
    : words
  return `Link to block: ${quoted}`
}

/**
 * Give every id-bearing top-level block a link to itself.
 *
 * Read path only — the indexable projection walks the same nodes and must
 * index the page's words, not its chrome. The anchor is a real `<a href>`,
 * so the fragment works with no JavaScript; `main.css` draws it in the margin
 * and reveals it on hover/focus.
 */
function withBlockLinks(nodes: ComarkNode[]): ComarkNode[] {
  return nodes.map((node) => {
    if (typeof node === 'string') return node
    const [tag, props, ...children] = node
    const id = props?.id
    if (!LINKABLE_BLOCKS.has(tag) || typeof id !== 'string' || !id.startsWith(BLOCK_ID_PREFIX)) return node
    const link: ComarkNode = ['a', {
      'class': 'okb-block-link',
      'href': `#${id}`,
      'aria-label': blockLinkLabel(children),
    }, '¶']
    return [tag, props, ...children, link] as ComarkNode
  })
}

/**
 * Every `pre > code` fence, at any depth, as a `code-block` node: the
 * block id, the language and the token lines.
 *
 * `language` is set only for a language the highlighter knows, so the label
 * never names one it did not colour.
 *
 * A fence component's fence becomes a `fence` node instead: the source, its
 * token lines for the show-source view, and with a renderer its HTML or error.
 * `noLinks` (AI output outside full trust) draws it without links.
 */
async function withCodeBlocks(nodes: ComarkNode[], highlight: CodeHighlighter, render?: FenceRenderer, noLinks = false): Promise<ComarkNode[]> {
  let fences = 0
  const walk = (level: ComarkNode[]): Promise<ComarkNode[]> => Promise.all(level.map(async (node) => {
    if (typeof node === 'string') return node
    const [tag, props, ...children] = node
    const code = tag === 'pre' && children.length === 1 ? children[0] : undefined
    if (!Array.isArray(code) || code[0] !== 'code') {
      return [tag, props, ...await walk(children)] as ComarkNode
    }
    const text = collectText(code.slice(2) as ComarkNode[])
    const info = fenceInfo(props, code[1])
    const id = typeof props.id === 'string' ? { id: props.id } : {}
    const fence = fenceFor(info)
    if (fence) {
      const prefix = `f-${props.id ?? ++fences}-`
      return [FENCE_TAG, {
        ...id,
        fence: fence.language,
        source: text,
        lines: await highlight(text, fence.language),
        ...(noLinks ? { noLinks: true } : {}),
        ...await render?.(fence, text, prefix),
      }] as ComarkNode
    }
    const known = codeLanguage(info)
    return [CODE_BLOCK_TAG, {
      ...id,
      ...(known ? { language: known.id } : {}),
      lines: await highlight(text, info),
    }] as ComarkNode
  }))
  return walk(nodes)
}

/**
 * A partial answer's last node, if it is a fence component, may be a fence
 * still streaming: it shows its source until the answer moves past it.
 */
function withOpenFence(nodes: ComarkNode[]): ComarkNode[] {
  const last = nodes.at(-1)
  if (!Array.isArray(last)) return nodes
  const [tag, props, ...children] = last
  const next: ComarkNode = tag === FENCE_TAG
    ? [tag, { ...props, pending: true }]
    : [tag, props, ...withOpenFence(children)]
  return [...nodes.slice(0, -1), next]
}

/** Renders one fence component's source, for the tree. */
export type FenceRenderer = (fence: FenceDefinition, source: string, idPrefix: string) => Promise<FenceRender>

/** Every fence component's fence in a parsed tree, in document order. */
export function collectFences(nodes: ComarkNode[], out: Array<{ fence: FenceDefinition, source: string }> = []) {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const [tag, props, ...children] = node
    const code = tag === 'pre' && children.length === 1 ? children[0] : undefined
    const fence = Array.isArray(code) && code[0] === 'code' ? fenceFor(fenceInfo(props, code[1])) : undefined
    if (fence) {
      out.push({ fence, source: collectText((code as ComarkNode[]).slice(2) as ComarkNode[]) })
    }
    else {
      collectFences(children, out)
    }
  }
  return out
}

/** A fence's info string: the parser's `language` on the `pre`, else the `language-*` class. */
function fenceInfo(pre: ComarkProps, code: ComarkProps): string {
  if (typeof pre.language === 'string' && pre.language !== '') return pre.language
  const cls = String(code.class ?? '').split(/\s+/).find(c => c.startsWith('language-'))
  return cls ? cls.slice('language-'.length) : ''
}

/**
 * A `::block{#id}` wrapper fence is serialization plumbing, not content: it
 * exists so containers comark has no attribute syntax for (tables, lists,
 * code fences — see shared/page-blocks.ts) can carry a review id. On the
 * read side it dissolves into its children, the id landing on the first
 * element child that has none of its own — `<table id="b-…">` — which is the
 * DOM anchor block cards and bylines address.
 */
function dissolveBlockFences(nodes: ComarkNode[]): ComarkNode[] {
  return nodes.flatMap((node) => {
    if (typeof node === 'string') return [node]
    const [tag, props, ...children] = node
    if (tag !== 'block') {
      return [[tag, props, ...dissolveBlockFences(children)] as ComarkNode]
    }
    const inner = dissolveBlockFences(children)
    const id = typeof props?.id === 'string' && props.id !== '' ? props.id : undefined
    if (!id) return inner
    let placed = false
    return inner.map((child) => {
      if (placed || typeof child === 'string') return child
      placed = true
      const [childTag, childProps, ...grandchildren] = child
      return typeof childProps?.id === 'string' && childProps.id !== ''
        ? child
        : [childTag, { ...(childProps ?? {}), id }, ...grandchildren] as ComarkNode
    })
  })
}

/** The components that show a page file. */
const FILE_TAGS = new Set(['image', 'attachment', 'embed'])

/** Collects the page files `::attachment{file}`, `::image{file}` and `::embed{file}` name, once each. */
export function collectFileUuids(nodes: ComarkNode[], out: Set<string> = new Set()): string[] {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const [tag, props, ...children] = node
    if (FILE_TAGS.has(tag) && isFileUuid(props?.file)) out.add(props.file)
    collectFileUuids(children, out)
  }
  return [...out]
}

/** Collects the pages a body cites, once each. An external citation resolves nothing. */
export function collectCiteNids(nodes: ComarkNode[], out: Set<number> = new Set()): number[] {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const [tag, props, ...children] = node
    if (tag === CITATION_TAG) {
      const target = citeTarget(props ?? {})
      if (target?.kind === 'doc') out.add(target.nid)
    }
    collectCiteNids(children, out)
  }
  return [...out]
}

/** Collects the uids the component props typed `UserRefs` name, once each. */
export function collectUserRefUids(nodes: ComarkNode[], out: Set<number> = new Set()): number[] {
  for (const node of nodes) {
    if (typeof node === 'string') {
      continue
    }
    const [tag, props, ...children] = node
    for (const value of userRefValues(tag, props ?? {})) {
      for (const uid of parseUserRefs(value)) {
        out.add(uid)
      }
    }
    collectUserRefUids(children, out)
  }
  return [...out]
}

/** The values of a component's props typed `UserRefs`. */
function userRefValues(tag: string, props: ComarkProps): string[] {
  const declaration = comarkComponentDeclarations[tag]
  if (!declaration) {
    return []
  }
  return Object.entries(declaration.props)
    .filter(([name, prop]) => isUserRefsSchema(prop.schema) && typeof props[name] === 'string')
    .map(([name]) => String(props[name]))
}

/** The `userNames` render prop of a component: the known names of the uids its `UserRefs` props name. */
function userNamesProp(tag: string, props: ComarkProps, users: UserNames): { userNames?: UserNames } {
  const names: UserNames = {}
  for (const value of userRefValues(tag, props)) {
    for (const uid of parseUserRefs(value)) {
      if (users[uid] !== undefined) {
        names[uid] = users[uid]
      }
    }
  }
  return Object.keys(names).length > 0 ? { userNames: names } : {}
}

/** Collects the pages a body links to with `:doc`, once each. */
export function collectDocNids(nodes: ComarkNode[], out: Set<number> = new Set()): number[] {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const [tag, props, ...children] = node
    if (tag === DOC_LINK_TAG) {
      const target = docLinkTarget(props ?? {})
      if (target) out.add(target.nid)
    }
    collectDocNids(children, out)
  }
  return [...out]
}

/** Collects the accounts a body mentions with `:mention{uid}`, once each. */
export function collectMentionUids(nodes: ComarkNode[], out: Set<number> = new Set()): number[] {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const [tag, props, ...children] = node
    const uid = Number(props?.uid)
    if (tag === 'mention' && Number.isInteger(uid) && uid > 0) out.add(uid)
    collectMentionUids(children, out)
  }
  return [...out]
}

/** What one document link renders from, once the reader's resolution is in. */
interface DocLinkView {
  href: string
  words: string
  nid: number
  block?: string
  title?: string
}

/**
 * One document link, resolved.
 *
 * Unresolved, which covers an unreadable and a deleted target alike, it is the
 * stored label and `/node/<nid>`. Resolved, a page link takes the live title
 * and a block link keeps the stored label with the title as its tooltip.
 * `nid`/`block` mirror the editor's own node, so a pasted copy keeps its
 * target. Null for a component naming no page: not a link at all.
 */
function docLinkView(props: ComarkProps, children: ComarkNode[], docs: Record<number, ResolvedDoc>): DocLinkView | null {
  const target = docLinkTarget(props)
  if (!target) return null
  const resolved = docs[target.nid]
  const label = collectText(children).trim()
  return {
    href: docLinkHref(target.nid, resolved?.path ?? null, target.block),
    words: resolved && !target.block ? resolved.title : label,
    nid: target.nid,
    block: target.block ?? undefined,
    title: resolved && target.block ? resolved.title : undefined,
  }
}

/**
 * The body's leading title heading, with its block id lifted off it.
 *
 * The page's own `<h1>` spells the title, so the body's copy of the heading is
 * hidden, and a hidden element is no fragment target. The id belongs on the
 * heading a reader can see, and an id may be spelled only once, so the ¶ that
 * links the block to itself comes off with it.
 */
export function liftTitleBlockId(
  nodes: readonly ComarkNode[],
): { titleBlockId: string, nodes: ComarkNode[] } {
  const [head, ...rest] = nodes
  const id = Array.isArray(head) && head[0] === 'h1' ? head[1].id : undefined
  if (!Array.isArray(head) || typeof id !== 'string' || !id.startsWith(BLOCK_ID_PREFIX)) {
    return { titleBlockId: '', nodes: [...nodes] }
  }
  const { id: _lifted, ...props } = head[1]
  const children = (head.slice(2) as ComarkNode[]).filter(child => !isBlockLink(child))
  return { titleBlockId: id, nodes: [[head[0], props, ...children], ...rest] }
}

/** The ¶ {@link withBlockLinks} appends — an affordance for an id, not words. */
function isBlockLink(node: ComarkNode): boolean {
  return Array.isArray(node) && node[0] === 'a' && node[1]?.class === 'okb-block-link'
}

/**
 * Each block's own sources, in the order that block cites them.
 *
 * A projection of the rendered tree: the chips are the edges, so this list
 * cannot disagree with the prose. Keyed by the block id the rendered body
 * carries, which is the id a block card addresses.
 */
export function citationsByBlock(nodes: readonly ComarkNode[]): Record<string, CitationSource[]> {
  const out: Record<string, CitationSource[]> = {}
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const id = node[1]?.id
    if (typeof id !== 'string' || !id.startsWith(BLOCK_ID_PREFIX)) continue
    const sources = new Map<string, CitationSource>()
    collectCitations(node.slice(2) as ComarkNode[], sources)
    if (sources.size > 0) out[id] = [...sources.values()]
  }
  return out
}

/**
 * Every id-bearing top-level block's references, in document order.
 *
 * Read off the parsed tree ({@link parseComark}), where the reference nodes
 * still are. A block referencing nothing is left out.
 */
export function referencesByBlock(nodes: readonly ComarkNode[]): Record<string, BlockReferences> {
  const out: Record<string, BlockReferences> = {}
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const id = node[1]?.id
    if (typeof id !== 'string' || !id.startsWith(BLOCK_ID_PREFIX)) continue
    const cites = new Set<string>()
    const links = new Set<string>()
    collectReferences(node.slice(2) as ComarkNode[], cites, links)
    if (cites.size > 0 || links.size > 0) out[id] = { cites: [...cites], links: [...links] }
  }
  return out
}

/** The reference nodes below a node, as the edges they name. */
function collectReferences(nodes: ComarkNode[], cites: Set<string>, links: Set<string>): void {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const [tag, props, ...children] = node
    if (tag === CITATION_TAG) {
      const target = citeTarget(props ?? {})
      if (target?.kind === 'doc') addEdges(cites, target.nid, target.block)
    }
    else if (tag === DOC_LINK_TAG) {
      const target = docLinkTarget(props ?? {})
      if (target) addEdges(links, target.nid, target.block)
    }
    collectReferences(children, cites, links)
  }
}

/** One reference as the edges it is looked up by: the page, and the block. */
function addEdges(out: Set<string>, nid: number, block: string | null): void {
  out.add(String(nid))
  if (block) out.add(`${nid}#${block}`)
}

/** The chips below a node, once per number, in document order. */
function collectCitations(nodes: ComarkNode[], out: Map<string, CitationSource>): void {
  for (const node of nodes) {
    if (typeof node === 'string') continue
    const [tag, props, ...children] = node
    // A chip, by the number it carries — the authored node it was rendered
    // from names a source instead, and is gone by this point.
    if (tag === CITATION_TAG && typeof props?.n === 'string') {
      const source = props as unknown as CitationSource
      if (!out.has(source.n)) out.set(source.n, source)
      continue
    }
    collectCitations(children, out)
  }
}

/** The words below a node, as a screen reader names it: an `aria-hidden` subtree adds none. */
export function collectText(nodes: ComarkNode[]): string {
  let out = ''
  for (const node of nodes) {
    if (typeof node === 'string') {
      out += node
      continue
    }
    if (node[1]?.['aria-hidden'] === 'true') continue
    out += collectText(node.slice(2) as ComarkNode[])
  }
  return out
}

/**
 * The props an image, attachment or embed renders with. A page file resolves to its
 * download URL, name, size and type; one the reader may not download keeps
 * `file` only and renders a placeholder.
 */
function fileProps(tag: string, props: ComarkProps, ctx: PassContext): ComarkProps {
  // Only the resolved file sets these: an author's `url` could be `javascript:`.
  const own = Object.fromEntries(Object.entries(props).filter(([name]) => !RESOLVED_FILE_PROPS.has(name)))
  const file = typeof props.file === 'string' ? ctx.files[props.file] : undefined
  if (!file) return own
  if (tag === 'image') return { ...own, src: file.url }
  return { ...own, url: file.url, name: file.name, size: file.size, mime: file.mime }
}

const RESOLVED_FILE_PROPS = new Set(['url', 'name', 'size', 'mime', 'src'])

/** Attribute names HTML allows. Anything else cannot be an attribute. */
const ATTR_NAME = /^[A-Za-z][A-Za-z0-9:_.-]*$/


/** Attributes that make the browser fetch their URL as the page loads. */
const LOADING_ATTRS = new Set(['src', 'poster', 'background', 'data', 'xlink:href', 'lowsrc'])

/** Attributes holding a URL: each gets the scheme check. */
const URL_ATTRS = new Set([...LOADING_ATTRS, 'href', 'srcset'])

/** Attributes that send a request on a click or a submit, to a URL the reader does not see. */
const SENDING_ATTRS = new Set(['ping', 'action', 'formaction'])

/** Schemes that execute or smuggle markup. Images are the one data: exception. */
const UNSAFE_SCHEME = /^(javascript|vbscript|data):/i

/** C0 and space: the URL parser ignores them, the scheme checks must not. */
export const CONTROLS = /[\u0000-\u0020]/g

/**
 * The `data:` URIs a document may carry: an image of any type, its bytes inert
 * (a browser runs no script inside an `<img>`). Strip C0 and space first: the
 * URL parser ignores them, so `da\nta:image/…` would read as `data:` in the DOM.
 */
export function isDataImage(url: string): boolean {
  return /^data:image\//i.test(url.replace(CONTROLS, ''))
}

/**
 * Whether a URL loads from an untrusted host: it names a scheme or starts with
 * two slashes (`\\` counts, as the URL parser reads it), and is no http(s) URL
 * on one of `hosts`. A relative URL and a `data:` image stay on the page's own
 * origin.
 */
export function isRemoteSource(url: string, hosts: readonly string[] = []): boolean {
  const value = url.replace(CONTROLS, '')
  if (isDataImage(value)) return false
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[\\/]{2}/.test(value)) return false
  return !isTrustedHost(webHost(value), hosts)
}

/** Whether a link leads to an http(s) host not on `hosts`. */
function isUntrustedLink(url: string, hosts: readonly string[]): boolean {
  const host = webHost(url.replace(CONTROLS, ''))
  return host !== '' && !isTrustedHost(host, hosts)
}

/** The host of an absolute or protocol-relative http(s) URL; '' for any other. */
function webHost(url: string): string {
  const absolute = /^[\\/]{2}/.test(url) ? `https:${url}` : url
  if (!URL.canParse(absolute)) return ''
  const parsed = new URL(absolute)
  return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname : ''
}

/** Whether `host` is on the list: by name, or below a `*.` entry. */
export function isTrustedHost(host: string, hosts: readonly string[]): boolean {
  if (host === '') return false
  return hosts.some(entry => entry.startsWith('*.') ? host.endsWith(entry.slice(1)) : host === entry)
}

/**
 * The hosts a tree trusts: the site's list (`GET /openkb/schema`
 * `body.allowedHosts`), plus the hosts of the site's own URLs.
 */
export function trustedHosts(listed: readonly string[] | undefined, ownUrls: ReadonlyArray<string | undefined>): string[] {
  const own = ownUrls.map(url => webHost(url ?? '')).filter(host => host !== '')
  return [...new Set([...(listed ?? []), ...own])]
}


/** CSS that fetches: `url(…)`, `image-set(…)`, `src(…)`, or an escape that could spell them. */
const LOADING_CSS = /url\(|image-set\(|src\(|\\/i

/**
 * Whether an attribute would fetch from another host. `srcset` is never
 * checked candidate by candidate: it drops.
 */
function loadsRemote(key: string, value: unknown, hosts: readonly string[]): boolean {
  const name = key.toLowerCase()
  if (name === 'srcset') return true
  if (name === 'style') return LOADING_CSS.test(String(value))
  return LOADING_ATTRS.has(name) && isRemoteSource(String(value), hosts)
}

/**
 * The floor under the format's list: nothing here may script the page or
 * send a request on a click ({@link SENDING_ATTRS}). A `:`-name carries an expression the renderer evaluates and `as` names the
 * component a node mounts as, so neither is a document's to write. C0 and space
 * go before the scheme check — the URL parser ignores them, so `java\nscript:` runs.
 */
function isSafeAttr(key: string, value: unknown): boolean {
  if (!ATTR_NAME.test(key) || /^on/i.test(key) || key === 'as') return false
  if (SENDING_ATTRS.has(key.toLowerCase())) return false
  if (!URL_ATTRS.has(key.toLowerCase())) return true
  const url = String(value).replace(CONTROLS, '')
  return !UNSAFE_SCHEME.test(url) || isDataImage(url)
}

/** The rule for one name: an exact entry, else the longest `prefix*` glob. */
function rule(rules: Record<string, AttrRule>, name: string): AttrRule | undefined {
  if (Object.hasOwn(rules, name)) return rules[name]
  let match: AttrRule | undefined
  let width = 0
  for (const [key, value] of Object.entries(rules)) {
    const prefix = key.length > 1 && key.endsWith('*') ? key.slice(0, -1) : ''
    if (prefix && prefix.length >= width && name.startsWith(prefix)) [match, width] = [value, prefix.length]
  }
  return match
}

/**
 * What the format lists for this tag, under what it lists for every tag.
 * `true` is "any attribute", which leaves no rules to hold a name to.
 */
function tagRules(tag: string, allowed?: AllowedHtml): Record<string, AttrRule> | undefined {
  if (!allowed) return undefined
  const own = allowed[tag]
  const global = allowed['*']
  if (own === true || global === true) return undefined
  return { ...own, ...global }
}

/**
 * The attributes that may reach the DOM, held to the built-in checks either
 * way; no rules let every safe attribute through. A value-restricted attribute
 * keeps the whitespace-separated values the rules carry and drops when none
 * are left, as `filter_html` reads it.
 */
function allowedProps(props: ComarkProps, rules: Record<string, AttrRule> | undefined, hosts: readonly string[]): ComarkProps {
  const out: ComarkProps = {}
  for (const [key, value] of Object.entries(props)) {
    if (!isSafeAttr(key, value) || loadsRemote(key, value, hosts)) continue
    if (!rules) {
      out[key] = value
      continue
    }
    const allowedValues = rule(rules, key)
    if (allowedValues === undefined) continue
    if (allowedValues === true) {
      out[key] = value
      continue
    }
    const kept = String(value).split(/\s+/).filter(one => rule(allowedValues, one) !== undefined)
    if (kept.length > 0) out[key] = kept.join(' ')
  }
  return out
}

/**
 * comark renders a task-list checkbox through `:checked`/`:disabled` bindings,
 * and a component's boolean prop as `:name="true"`. Written as plain
 * attributes here, so the states the parser expresses survive the filter
 * while no expression ever reaches the renderer.
 */
function plainBindings(tag: string, props: ComarkProps): ComarkProps {
  const declaration = comarkComponentDeclarations[tag]
  if (declaration) return readBooleanPropBindings(declaration, props)
  if (tag !== 'input' || props.type !== 'checkbox') return props
  const { ':checked': checked, ':disabled': disabled, ...rest } = props
  return {
    ...rest,
    ...(checked === 'true' ? { checked: true } : {}),
    ...(disabled === 'true' ? { disabled: true } : {}),
  }
}
