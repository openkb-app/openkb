// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { createApp, h } from 'vue'
import PeerAvatar from './PeerAvatar.vue'

const PICTURE = 'http://drupal.test/files/styles/openkb_avatar/public/pictures/ada.png.avif?itok=abc'

/** One avatar in a bare Vue app, `UAvatar` stubbed down to the props it is given. */
function mount(props: Record<string, unknown>): HTMLElement {
  const root = document.createElement('div')
  document.body.appendChild(root)
  const app = createApp({ render: () => h(PeerAvatar as never, props) })
  app.component('UAvatar', {
    props: ['text', 'src', 'alt', 'size', 'ui'],
    setup: props => () => h('span', { 'data-stub': 'avatar', 'data-src': props.src, 'data-alt': props.alt }, props.text),
  })
  app.component('UIcon', {
    props: ['name'],
    setup: props => () => h('span', { 'data-icon': props.name }),
  })
  app.mount(root)
  return root
}

/** The stubbed `UAvatar` of a mounted avatar. */
function avatarOf(root: HTMLElement): Element {
  return root.querySelector('[data-stub="avatar"]')!
}

describe('PeerAvatar', () => {
  it('shows a person\'s picture over the initials, named by the person', () => {
    const avatar = avatarOf(mount({ name: 'Ada Lovelace', color: '#336699', picture: PICTURE }))
    expect(avatar.getAttribute('data-src')).toBe(PICTURE)
    expect(avatar.getAttribute('data-alt')).toBe('Ada Lovelace')
    // What `UAvatar` falls back to when the picture fails to load.
    expect(avatar.textContent).toBe('AL')
  })

  it('shows the initials on the identity color without a picture', () => {
    const avatar = avatarOf(mount({ name: 'Ada Lovelace', color: '#336699' }))
    expect(avatar.hasAttribute('data-src')).toBe(false)
    expect(avatar.textContent).toBe('AL')
    expect((avatar as HTMLElement).style.backgroundColor).not.toBe('')
  })

  it('keeps an agent in its own mark, never its owner\'s picture', () => {
    const root = mount({ name: 'Ada Lovelace', color: '#336699', via: 'Claude', picture: PICTURE })
    const avatar = avatarOf(root)
    expect(avatar.hasAttribute('data-src')).toBe(false)
    expect(avatar.textContent).toBe('AL')
    expect(avatar.classList.contains('okb-agent-avatar')).toBe(true)
    expect(root.querySelector('[data-testid="agent-badge"]')).not.toBeNull()
  })
})
