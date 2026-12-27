import { describe, expect, it } from 'vitest'
import { getMaxInstallments } from '@/lib/installments'

describe('getMaxInstallments', () => {
  it.each([[0, 1], [499.99, 1], [500, 2], [899, 2], [900, 3], [1299, 3], [1300, 4], [1499, 4], [1500, 6], [5000, 6]])(
    '%d ILS → %d', (amount, expected) => {
      expect(getMaxInstallments(amount, 'ILS', 'Israel')).toBe(expected)
      expect(getMaxInstallments(amount, 'ILS', 'IL')).toBe(expected)
    })

  it('offers none outside Israel', () => {
    expect(getMaxInstallments(5000, 'ILS', 'France')).toBe(1)
  })
})
