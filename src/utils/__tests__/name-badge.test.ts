import { describe, expect, it } from 'vitest'
import { nameBadgeColors, nameBadgeLetters, nameHue } from '../name-badge'

describe('name badge', () => {
  it('shows one or two letters', () => {
    expect(nameBadgeLetters('AQ')).toBe('AQ')
    expect(nameBadgeLetters('bf')).toBe('BF')
    expect(nameBadgeLetters('Matt')).toBe('M')
    expect(nameBadgeLetters('Andrew Quitmeyer')).toBe('AQ')
    expect(nameBadgeLetters('  matt   z ')).toBe('MZ')
    expect(nameBadgeLetters('Ana María López')).toBe('AM')
    expect(nameBadgeLetters('')).toBe('?')
    expect(nameBadgeLetters(undefined)).toBe('?')
  })

  it('gives each name its own colour, the same every time, ignoring case', () => {
    expect(nameHue('Matt')).toBe(nameHue('matt'))
    expect(nameHue('Matt') % 30).toBe(0)
    expect(nameBadgeColors('AQ')).toEqual(nameBadgeColors('aq'))
    expect(nameBadgeColors('')).toEqual({ background: 'hsl(0 0% 92%)', color: 'hsl(0 0% 35%)' })
  })
})
