import Link from '@tiptap/extension-link'

/**
 * Whether typed or pasted text becomes a link: the parser's rule (`schemeLinks`,
 * shared/utils/comark-tree.ts), so a typed `example.com` stays text as a stored
 * one does. `value` is the text as written: a scheme or `www.`, or an email.
 */
export function shouldAutoLink(value: string): boolean {
  return /^(?:[a-z][a-z\d+.-]*:\/\/|www\.)/i.test(value) || /^(?:mailto:)?[^\s/:@]+@[^\s/@]+$/i.test(value)
}

/**
 * The link mark, ranked below code (priority 100): Arrow-Right runs the higher
 * mark's exit first, so code exits and autolink unlinks the exit space.
 * Renders as the inner mark (`<code><a>`); shared by the editor and commit schema.
 */
export const OkbLink = Link.extend({ priority: 99 }).configure({ openOnClick: false, shouldAutoLink })
