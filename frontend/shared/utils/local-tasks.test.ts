import { describe, it, expect } from 'vitest'
import { findNodeTask, nodeTaskOperation } from './local-tasks'

/** Drupal's primary tasks of node 7, labeled in German. */
const GERMAN_TASKS = [
  { label: 'Ansicht', url: '/wiki/page' },
  { label: 'Bearbeiten', url: '/node/7/edit' },
  { label: 'Löschen', url: '/node/7/delete' },
  { label: 'Versionen', url: '/node/7/revisions' },
  { label: 'Neueste Version', url: '/node/7/latest' },
]

describe('findNodeTask', () => {
  it('finds each operation by its path, whatever the label', () => {
    expect(findNodeTask(GERMAN_TASKS, 'edit')?.label).toBe('Bearbeiten')
    expect(findNodeTask(GERMAN_TASKS, 'delete')?.label).toBe('Löschen')
    expect(findNodeTask(GERMAN_TASKS, 'revisions')?.url).toBe('/node/7/revisions')
    expect(findNodeTask(GERMAN_TASKS, 'latest')?.label).toBe('Neueste Version')
  })

  it('answers null for an operation the session is not offered', () => {
    expect(findNodeTask([GERMAN_TASKS[0]!], 'edit')).toBeNull()
    expect(findNodeTask([], 'edit')).toBeNull()
  })
})

describe('nodeTaskOperation', () => {
  it('reads absolute URLs and ignores the query', () => {
    expect(nodeTaskOperation({ url: 'https://cms.example.com/node/7/edit?destination=/wiki' })).toBe('edit')
  })

  it('does not take a page alias that ends like a task for one', () => {
    expect(nodeTaskOperation({ label: 'Edit', url: '/wiki/edit' })).toBeNull()
    expect(nodeTaskOperation({ label: 'Edit' })).toBeNull()
    expect(nodeTaskOperation(null)).toBeNull()
  })
})
