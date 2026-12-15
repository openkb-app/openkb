// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { createApp, h } from 'vue'
import { createTestI18n } from '~~/test/i18n'
import AssigneeChip from './AssigneeChip.vue'
import { PRESENCE_PICTURES } from '../comment-assignee'
import type { CommentAssignee } from '#shared/block-comments'

const PICTURE = 'http://drupal.test/files/styles/openkb_avatar/public/pictures/ada.png.avif?itok=abc'

/** The chip in a bare Vue app, with Ada (uid 7) in the page and wearing her picture. */
function avatarFor(assignee: CommentAssignee): Element {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const app = createApp({ render: () => h(AssigneeChip as never, { assignee }) })
  app.use(createTestI18n())
  app.provide(PRESENCE_PICTURES, () => new Map([[7, PICTURE]]))
  app.component('UButton', { setup: (_props, { slots }) => () => h('button', slots.default?.()) })
  app.component('UAvatar', {
    props: ['text', 'src'],
    setup: props => () => h('span', { 'data-stub': 'avatar', 'data-src': props.src }, props.text),
  })
  app.component('UIcon', { setup: () => () => h('span') })
  app.mount(root)
  return root.querySelector('[data-stub="avatar"]')!
}

describe('AssigneeChip', () => {
  it('shows the assignee\'s picture while they are in the page', () => {
    expect(avatarFor({ uid: 7, name: 'Ada', via: null }).getAttribute('data-src')).toBe(PICTURE)
  })

  it('shows initials for somebody not in the page, and for an agent', () => {
    expect(avatarFor({ uid: 9, name: 'Bob', via: null }).hasAttribute('data-src')).toBe(false)
    expect(avatarFor({ uid: 7, name: 'Ada', via: 'Claude' }).hasAttribute('data-src')).toBe(false)
  })
})
