/**
 * The places comark's renderer writes markdown its own parser reads back as
 * something else. Everything else renders with comark's handlers.
 */
import type { State } from 'comark/render'
import type { ComarkNode } from '#shared/utils/comark-tree'
import { listChipComponentDeclarations } from '#shared/utils/comark-components'
import { NBSP_ENTITY_TAG } from './pm-mapper'
import type { ComarkElement } from './pm-mapper'

type Handler = (node: ComarkElement, state: State, parent?: ComarkElement) => string | Promise<string>

/** A `{` the writer escapes; `escapeBareBraces` splits it out of the text. */
export const BARE_BRACE_TAG = 'okb-bare-brace'

/** A `{` comark's renderer leaves bare: neither part of `{{` or `${`, nor what it escapes itself. */
const BARE_BRACE = /(?<![{$])\{(?!\{|[ \t]{0,3}[.#:a-zA-Z_])/

/** Elements whose text comark writes verbatim, not as markdown text. */
const VERBATIM_TAGS = new Set(['code', 'pre'])

/** Splits each bare `{` out of the tree's text into a `BARE_BRACE_TAG` element, so comark's text escaping runs on the rest unchanged. */
export function escapeBareBraces(nodes: ComarkNode[]): ComarkNode[] {
  return nodes.flatMap((node): ComarkNode[] => {
    if (typeof node !== 'string') {
      const [tag, props, ...children] = node as ComarkElement
      return [VERBATIM_TAGS.has(tag) ? node : [tag, props, ...escapeBareBraces(children)] as ComarkNode]
    }
    // split() puts each captured brace at an odd index.
    return node.split(new RegExp(`(${BARE_BRACE.source})`))
      .map((part, index): ComarkNode => index % 2 === 1 ? [BARE_BRACE_TAG, {}, part] : part)
      .filter(part => part !== '')
  })
}

const PUNCTUATION = /[\p{P}\p{S}]/u
const WHITESPACE = /\s/u

/** Inline containers: a line edge there counts as whitespace for flanking. */
const INLINE_CONTAINERS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th'])

const DELIMITER_OF: Record<string, string> = { strong: '*', em: '*', del: '~' }

/** The character next to `node` on one side, as the parser sees it; a line edge or nested mark counts as whitespace or punctuation. */
function neighborCharacter(node: ComarkElement, parent: ComarkElement | undefined, side: -1 | 1): string {
  const siblings = parent?.slice(2) as ComarkNode[] | undefined
  const sibling = siblings?.[siblings.indexOf(node) + side]
  if (sibling === undefined) return parent && !INLINE_CONTAINERS.has(parent[0]) ? '*' : ' '
  if (typeof sibling !== 'string') return sibling[0] === 'br' ? '\n' : '*'
  const chars = Array.from(sibling)
  return (side === 1 ? chars[0] : chars.at(-1)) ?? ' '
}

/** Counts the marks with this delimiter character a mark element starts (side -1) or ends (side 1) on, itself included. */
function countEdgeMarks(node: ComarkNode | undefined, char: string, side: -1 | 1): number {
  if (!Array.isArray(node) || DELIMITER_OF[node[0]] !== char) return 0
  const children = node.slice(2) as ComarkNode[]
  return 1 + countEdgeMarks(side === 1 ? children.at(-1) : children[0], char, side)
}

/** An emphasis mark's text as comark's trim sees it: inline code and other elements count as non-space text. */
function textSeenByEmphasisTrim(nodes: ComarkNode[]): string {
  return nodes.map((child) => {
    if (typeof child === 'string') return child
    if (Object.hasOwn(DELIMITER_OF, child[0])) return textSeenByEmphasisTrim(child.slice(2) as ComarkNode[])
    return '\0'
  }).join('')
}

/** Whether a delimiter run sits between `outer` and `inner` so that it opens (or closes) emphasis. */
function delimiterRunFlanks(outer: string, inner: string): boolean {
  return !WHITESPACE.test(inner) && (!PUNCTUATION.test(inner) || WHITESPACE.test(outer) || PUNCTUATION.test(outer))
}

/**
 * Writes bold, italic or strike with comark's handler, or as its HTML tag
 * where the delimiters would not open and close emphasis: `a**(b)**` and
 * `**a*b****c*` read back with literal `*`. Of two marks whose delimiters
 * join into one run, the later takes the tag, so a paragraph never opens on one.
 * Spaces at the mark's edges go outside it: comark's handler trims them
 * (comark issue pending).
 */
function renderEmphasisMark(tag: 'strong' | 'em' | 'del'): Handler {
  const delimiter = tag === 'del' ? '~~' : tag === 'strong' ? '**' : '*'
  const char = delimiter[0]!
  return async (node, state, parent) => {
    const markdown: string = await state.handlers[tag]!(node as never, state, parent as never)
    const core = markdown.slice(delimiter.length, -delimiter.length)
    const text = textSeenByEmphasisTrim(node.slice(2) as ComarkNode[])
    const leadingSpaces = text.match(/^\s*/)![0]
    if (!core) return leadingSpaces
    const trailingSpaces = text.match(/\s*$/)![0]
    // A nested mark's delimiters join this one's run: flanking looks past them.
    const chars = Array.from(core.replace(char === '~' ? /^~+|~+$/g : /^\*+|\*+$/g, '') || core)
    const siblings = parent?.slice(2) as ComarkNode[] | undefined
    const joinedRun = leadingSpaces ? 0 : countEdgeMarks(siblings?.[siblings.indexOf(node) - 1], char, 1)
    const flanks = delimiterRunFlanks(leadingSpaces || neighborCharacter(node, parent, -1), chars[0]!)
      && delimiterRunFlanks(trailingSpaces || neighborCharacter(node, parent, 1), chars.at(-1)!)
      && !(joinedRun > 0 && joinedRun + countEdgeMarks(node, char, -1) > 2)
    const written = flanks ? markdown : `<${tag}>${core}</${tag}>`
    return `${leadingSpaces}${written}${trailingSpaces}`
  }
}

/** The chip components' tags. */
const CHIP_TAGS = new Set(listChipComponentDeclarations().map(declaration => declaration.tag))

/** Whether a node is an inline component comark would write as a block fence without a text sibling. */
function isChip(node: ComarkNode | undefined): boolean {
  if (!Array.isArray(node)) return false
  return CHIP_TAGS.has(node[0] as string) || (node[0] === 'attachment' && node.length > 2)
}

/**
 * Writes a list item opening on a chip with an empty text before it, so
 * comark writes the chip inline: its writer decides by text siblings only,
 * and its parser leaves a tight item's text unwrapped (`- :doc[A]{nid="1"}`
 * would be written as a `::doc` fence). comark issue
 * https://github.com/comarkdown/comark/issues/708, fix in
 * https://github.com/comarkdown/comark/pull/713.
 */
function renderListItem(node: ComarkElement, state: State, parent?: ComarkElement): string | Promise<string> {
  const [tag, props, ...children] = node
  const start = Array.isArray(children[0]) && children[0][0] === 'input' ? 1 : 0
  const written = isChip(children[start]) ? [tag, props, ...children.slice(0, start), '', ...children.slice(start)] : node
  return state.handlers.li!(written as never, state, parent as never)
}

/**
 * Writes an image with comark's handler; an alt holding a backslash gets
 * each `\`, `[` and `]` escaped first. comark escapes no backslash, nor a
 * bracket after one: alt `x\` would read back as text, `a\]b` as `a]b`.
 * comark issue https://github.com/comarkdown/comark/issues/709, fix in
 * https://github.com/comarkdown/comark/pull/712.
 */
function renderImage(node: ComarkElement, state: State, parent?: ComarkElement): string | Promise<string> {
  const [tag, props, ...children] = node
  const alt = String(props.alt ?? '')
  const written = alt.includes('\\') ? [tag, { ...props, alt: alt.replace(/[\\[\]]/g, '\\$&') }, ...children] : node
  return state.handlers.img!(written as never, state, parent as never)
}

export const renderHandlers: Record<string, Handler> = {
  li: renderListItem,
  img: renderImage,
  /** Writes a bare `{` the mapper marked, escaped, so it opens no attribute list: `JSON {"a": 1}` would read back as `JSON`. */
  [BARE_BRACE_TAG]: () => '\\{',
  /** Writes the no-break space of an empty paragraph the mapper marked as its entity. */
  [NBSP_ENTITY_TAG]: () => '&nbsp;',
  strong: renderEmphasisMark('strong'),
  em: renderEmphasisMark('em'),
  del: renderEmphasisMark('del'),
}
