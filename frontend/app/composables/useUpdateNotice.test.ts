import { describe, expect, it } from 'vitest'
import { shownNotice, updateHintItem, type UpdateNotice } from './useUpdateNotice'
import { createTestI18n } from '~~/test/i18n'

const { t } = createTestI18n().global

/** What Drupal answers while <status>. */
function notice(status: string, overrides: Partial<UpdateNotice> = {}): UpdateNotice {
  return {
    status,
    installed: '1.0.1',
    build: '1.0.2',
    advisory: '',
    notes: 'https://github.com/openkb-app/openkb/releases/tag/v1.0.2',
    action: 'Update the images: docker compose pull && docker compose up -d',
    instructions: 'https://github.com/openkb-app/openkb/blob/1.x/docs/self-hosting.md#updating',
    managedBy: null,
    ...overrides,
  }
}

describe('update notice', () => {
  it('shows nothing where the host updates the site', () => {
    expect(shownNotice(notice('security', { managedBy: 'mossbo' }))).toBeNull()
    expect(shownNotice(notice('security'))?.status).toBe('security')
    expect(shownNotice(null)).toBeNull()
  })

  it('hints at an update in the user menu, linking the backend report', () => {
    expect(updateHintItem(t, notice('update'), 'https://kb.example.com')).toEqual({
      label: 'Update available: 1.0.2',
      icon: 'i-lucide-circle-arrow-up',
      to: 'https://kb.example.com/admin/reports/openkb-update',
      external: true,
    })
  })

  it('gives no hint for a security update, which has the banner, or none', () => {
    for (const status of ['security', 'current', 'unknown', 'development']) {
      expect(updateHintItem(t, notice(status), 'https://kb.example.com')).toBeNull()
    }
    expect(updateHintItem(t, null, 'https://kb.example.com')).toBeNull()
  })
})
