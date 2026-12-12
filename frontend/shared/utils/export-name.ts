/**
 * The file name a page export downloads as: the last segment of the page's
 * path, `page` without one, then the extension.
 */
export function pageExportFileName(pagePath: string, extension: 'md' | 'openkb.md' | 'html'): string {
  const slug = pagePath.split('/').pop() || 'page'
  return `${slug.replace(/[^\w.-]/g, '-')}.${extension}`
}

/** The OKF Markdown address of a page, from its `.md` address. */
export function okfMarkdownHref(markdownHref: string): string {
  return markdownHref.replace(/\.md$/, '.okf.md')
}

/** The OpenKB Markdown export address of a page, from its `.md` address. */
export function openKbMarkdownHref(markdownHref: string): string {
  return markdownHref.replace(/\.md$/, '.openkb.md')
}
