import { describe, expect, it } from 'vitest'
import { speciesListsForExport } from '../export-species-lists'
import type { SpeciesList } from '~/features/data-flow/2.identify/species-list.store'

const list = (id: string, extra: Partial<SpeciesList> = {}): SpeciesList =>
  ({ id, fileName: id, name: id, doi: '', sourcePath: `_processed/_specieslists/${id}`, recordCount: 0, records: [], ...extra }) as SpeciesList

describe('species lists sent with an export', () => {
  it('sends the chosen list, then lists the identifications were made from; never one without a file', () => {
    const speciesLists = {
      'panama.csv': list('panama.csv'),
      'world.csv': list('world.csv', { doi: 'https://doi.org/10.15468/dl.abc123' }),
      'nofile.csv': list('nofile.csv', { sourcePath: '' }),
    }
    const sent = speciesListsForExport({
      chosenListId: 'panama.csv',
      rows: [
        { classifier_type: 'human', species_list: 'https://doi.org/10.15468/dl.abc123' },
        { classifier_type: 'bot', species_list: 'nofile.csv' },
        { classifier_type: 'human', species_list: 'nofile.csv' },
        { classifier_type: 'human', species_list: 'panama.csv' },
      ],
      speciesLists,
    })
    expect(sent.map((l) => l.id)).toEqual(['panama.csv', 'world.csv'])
  })
})
