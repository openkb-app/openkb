import { useI18n } from 'vue-i18n'

/**
 * Reactive "5s ago" / "2m ago" / "just now" label that auto-refreshes
 * every 5 seconds. Pass a Ref<number | null> of epoch milliseconds.
 * Returns a Ref<string | null> for the human label.
 */
export function useRelativeTime(timestamp: Ref<number | null>): Ref<string | null> {
  const { t } = useI18n()
  const label = ref<string | null>(null)

  const compute = () => {
    const ts = timestamp.value
    if (!ts) { label.value = null; return }
    const sec = Math.floor((Date.now() - ts) / 1000)
    if (sec < 5) label.value = t('time.justNow')
    else if (sec < 60) label.value = t('time.secondsAgo', { count: sec })
    else if (sec < 3600) label.value = t('time.minutesAgo', { count: Math.floor(sec / 60) })
    else label.value = t('time.hoursAgo', { count: Math.floor(sec / 3600) })
  }

  compute()
  watch(timestamp, compute)

  let timer: ReturnType<typeof setInterval> | null = null
  onMounted(() => { timer = setInterval(compute, 5000) })
  onBeforeUnmount(() => { if (timer) clearInterval(timer) })

  return label
}
