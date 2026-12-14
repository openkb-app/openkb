import type { ComposerTranslation } from 'vue-i18n'
import { useI18n } from 'vue-i18n'

/**
 * Puts the bytes a page's Markdown address serves on the clipboard, the
 * frontmatter block included.
 *
 * The endpoint is the source, never the rendered DOM. It costs one request,
 * which also scopes the copy to what the session is allowed to see.
 */
export function useCopyMarkdown(href: MaybeRefOrGetter<string | undefined>) {
  const { t } = useI18n()
  const toast = useToast()
  const copying = ref(false)

  async function copy() {
    const url = toValue(href)
    if (copying.value || !url) return

    copying.value = true
    try {
      const markdown = await $fetch<string>(url, { responseType: 'text' })
      const clipboard = globalThis.navigator?.clipboard
      if (!clipboard?.writeText) throw new ClipboardUnavailableError()
      await clipboard.writeText(markdown)
      toast.add({
        title: t('notify.copy.markdownCopied'),
        description: t('notify.copy.markdownCopiedDescription'),
        icon: 'i-lucide-clipboard-check',
      })
    }
    catch (err) {
      toast.add({
        title: t('notify.copy.failed'),
        description: copyFailureReason(t, err),
        icon: 'i-lucide-triangle-alert',
        color: 'error',
      })
    }
    finally {
      copying.value = false
    }
  }

  return { copy, copying }
}

/** The Clipboard API is secure-context only, so a plain-http origin has none. */
export class ClipboardUnavailableError extends Error {
  constructor() {
    super('No clipboard available')
    this.name = 'ClipboardUnavailableError'
  }
}

/**
 * What to tell the reader when the copy did not happen. Only refusals they can
 * act on are named; anything else stays generic rather than surfacing an
 * upstream message written for a different audience.
 */
export function copyFailureReason(t: ComposerTranslation, err: unknown): string {
  if (err instanceof ClipboardUnavailableError) {
    return t('notify.copy.insecureUseMdLink')
  }
  const status = (err as { statusCode?: number })?.statusCode
  if (status === 403) return t('notify.copy.forbidden')
  if (status === 404) return t('notify.copy.notFound')
  return t('notify.copy.pageFailed')
}
