import { describe, expect, it } from 'vitest'
import { peopleInProject } from '../people-in-project'

const row = (classifier_id: string, identifier_name: string | undefined, at: number, type: 'human' | 'bot' = 'human') => ({
  classifier_type: type,
  classifier_id,
  identifier_name,
  classified_at: at,
})

describe('people who identified in a project', () => {
  it('lists each person once, most recent first, by the name they typed', () => {
    const names = peopleInProject([
      { rows: [row('Mothbot', undefined, 9, 'bot'), row('bf', undefined, 1), row('aq', 'AQ', 5), row('aq', 'Aq', 3)] },
      { rows: [row('matt z', 'Matt Z', 7), row('user', undefined, 8), row('bf', 'BF', 2)] },
    ])
    expect(names).toEqual(['Matt Z', 'AQ', 'BF'])
  })

  it('uses the file name for older rows without a typed name', () => {
    expect(peopleInProject([{ rows: [row('ab', undefined, 1)] }])).toEqual(['ab'])
    expect(peopleInProject(undefined)).toEqual([])
  })
})
