/**
 * Comark spellings of a stored body, and the text compare between two.
 */
import { Node as ProseNode } from '@tiptap/pm/model'
import { isHTMLTag, isMathMLTag, isSVGTag } from '@vue/shared'
import { comarkTreeToJson, parseMarkdownToComarkTree } from '#shared/comark/markdown-engine'
import { isRawHtml } from '#shared/comark/pm-mapper'
import { collectText, type ComarkNode } from '#shared/utils/comark-tree'
import { DOC_LINK_TAG, docLinkStoredLabel } from '#shared/utils/doc-links'
import { serializeCommitJSON, type ProseMirrorJSON } from './commit'
import { editorSchema } from '#shared/editor/schema'
import { splitTitleHeading, storedBody } from './title-heading'

/** Passes after which a body that still changes is returned as the last pass wrote it. */
const MAX_PASSES = 3

/**
 * Re-spells a stored body as the editor writes it: the title heading kept, the
 * rest loaded and written until it reads back as itself.
 *
 * Several passes, because an accepted comark gap can change a body again on the
 * next save (test/roundtrip/NORMALIZATIONS.md); a body that reads back as itself
 * opens in the editor with nothing to save.
 */
export async function renderStoredBody(stored: string): Promise<string> {
  const { titleHeading, body } = splitTitleHeading(stored)
  let rendered = body
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = rendered.trim() === ''
      ? ''
      : await serializeCommitJSON(await parseStoredBodyToJson(rendered))
    if (next === rendered) break
    rendered = next
  }
  return storedBody(titleHeading, undefined, rendered)
}

/**
 * Parses a stored body as the editor does, a tag naming no element read as text.
 *
 * A bare `<name>` in prose is a placeholder, and comark gives it the rest of its
 * container; the editor would drop that. Read as text, comark writes it `\<name>`.
 */
async function parseStoredBodyToJson(markdown: string): Promise<ProseMirrorJSON> {
  const json = comarkTreeToJson(spliceUnknownTagsAsText(await parseMarkdownToComarkTree(markdown)))
  return ProseNode.fromJSON(editorSchema, json).toJSON() as ProseMirrorJSON
}

/**
 * Replaces each raw HTML tag that names no HTML, SVG or MathML element
 * (`<agent name>`) by its source as text, followed by what comark nested into it.
 */
function spliceUnknownTagsAsText(nodes: ComarkNode[]): ComarkNode[] {
  return joinAdjacentText(nodes.flatMap((node): ComarkNode[] => {
    if (typeof node === 'string') return [node]
    const [tag, props, ...children] = node
    const spliced = spliceUnknownTagsAsText(children)
    if (!isRawHtml(node) || isHTMLTag(tag) || isSVGTag(tag) || isMathMLTag(tag)) return [[tag, props, ...spliced] as ComarkNode]
    const { $: _, ...attributes } = props
    const source = Object.entries(attributes).map(([name, value]) => value === true ? ` ${name}` : ` ${name}="${value}"`).join('')
    return [`<${tag}${source}>`, ...spliced]
  }))
}

/** Joins adjacent strings into one text node. */
function joinAdjacentText(nodes: ComarkNode[]): ComarkNode[] {
  return nodes.reduce<ComarkNode[]>((joined, node) => {
    const last = joined.at(-1)
    if (typeof node === 'string' && typeof last === 'string') joined[joined.length - 1] = last + node
    else joined.push(node)
    return joined
  }, [])
}

/** The tags that show an image or a file: one kind, whichever way it is written. */
const IMAGE_TAGS = new Set(['img', 'image', 'embed'])

/**
 * An attribute list right after text (L31): comark reads it on the text and
 * the editor keeps none. Not one after a mark, link, code span or component
 * name, not an escaped one, not a block id.
 */
const ATTRIBUTES_AFTER_TEXT = /(?<=[^\s\])}*_`~\\][ \t]*)(?<!:[A-Za-z][\w-]*)\{(?!#b-[\w-]+\}[ \t]*$)[^{}\n]*\}/gmu

/** A footnote definition (L34): comark drops it. */
const FOOTNOTE_DEFINITION = /^[ \t]{0,3}\[\^[^\]\n]+\]:.*$/gm

/** A mark tag the editor keeps as a mark when it is paired in its paragraph. */
const MARK_TAG = /<(\/?)(u|strong|em|del)>/g

/**
 * Whether text sent is not in its stored spelling.
 *
 * - Both are parsed with comark: their text, whitespace dropped, with every
 *   image's source and link's target in place.
 * - What comark drops while parsing is listed on the source of both: an
 *   attribute list right after text (L31), a mark tag its paragraph does not
 *   pair (L33), a footnote definition (L34). See
 *   test/roundtrip/NORMALIZATIONS.md.
 */
export async function textChanged(sent: string, stored: string): Promise<boolean> {
  const [a, b] = await Promise.all([textWithTokens(sent), textWithTokens(stored)])
  return a !== b
    || !sameList(listDroppedInParse(sent), listDroppedInParse(stored))
}

/** Whether two lists hold the same entries in the same order. */
function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((entry, i) => b[i] === entry)
}

/**
 * A body's text, whitespace dropped, with a token per image source and link target, in order.
 *
 * - One string: a body of any size stays one value.
 * - Tokens are fenced by NUL, which text does not hold.
 */
async function textWithTokens(markdown: string): Promise<string> {
  const parts: string[] = []
  const walk = (nodes: ComarkNode[]): void => {
    for (const node of nodes) {
      if (typeof node === 'string') {
        parts.push(node.replace(/\s+/g, ''))
        continue
      }
      const [tag, props, ...children] = node
      // A file image is its file, whatever `src` an export wrote beside it.
      if (IMAGE_TAGS.has(tag)) parts.push(`\0image ${String(props.file ?? props.src ?? '')}\0`)
      if (tag === 'a') parts.push(`\0link ${String(props.href ?? '')}\0`)
      if (tag === DOC_LINK_TAG && docLinkStoredLabel(props, collectText(children)) === '') continue
      // `[1]` in prose: brackets the editor keeps as text (pm-mapper).
      walk(tag === 'span' && Object.keys(props).length === 0 ? ['[', ...children, ']'] : children)
    }
  }
  walk(await parseMarkdownToComarkTree(markdown))
  return parts.join('')
}

/** The attribute lists after text, unpaired mark tags and footnote definitions of a source. */
function listDroppedInParse(markdown: string): string[] {
  const attributes = [...markdown.matchAll(ATTRIBUTES_AFTER_TEXT)].map(([list]) => list)
  const markTags = markdown.split(/\n[ \t]*\n/).flatMap(listUnpairedMarkTags)
  const footnotes = markdown.match(FOOTNOTE_DEFINITION) ?? []
  return [...attributes, ...markTags, ...footnotes]
}

/** The mark tags of a paragraph whose name it does not open and close as often. */
function listUnpairedMarkTags(paragraph: string): string[] {
  const balance = new Map<string, number>()
  const tags = [...paragraph.matchAll(MARK_TAG)]
  for (const [, closing, name] of tags) {
    balance.set(name!, (balance.get(name!) ?? 0) + (closing ? -1 : 1))
  }
  return tags.filter(([, , name]) => balance.get(name!) !== 0).map(([tag]) => tag)
}
