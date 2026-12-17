import { describe, expect, it } from 'vitest'
import { parseCheckoutContact } from '@/lib/tracking/context'
import { buildUserInput, type TrackedSession } from '@/lib/meta-capi/events'
import { buildUserData } from '@/lib/meta-capi/send'

describe('parseCheckoutContact', () => {
  it('keeps the valid, non-empty fields, trimmed', () => {
    expect(
      parseCheckoutContact({
        email: ' dana@example.com ',
        phone: '+972501234567',
        firstName: 'Dana',
        lastName: '',
        city: 'Tel Aviv',
        postalCode: '6100000',
        country: 'Israel',
      }),
    ).toEqual({
      email: 'dana@example.com',
      phone: '+972501234567',
      firstName: 'Dana',
      city: 'Tel Aviv',
      postalCode: '6100000',
      country: 'Israel',
    })
  })

  it('drops a malformed field without dropping the others', () => {
    expect(parseCheckoutContact({ email: 'not-an-email', phone: '+15551234567', city: 'x'.repeat(500) })).toEqual({
      phone: '+15551234567',
    })
  })

  it('ignores non-objects and unknown keys', () => {
    expect(parseCheckoutContact(null)).toEqual({})
    expect(parseCheckoutContact('dana@example.com')).toEqual({})
    expect(parseCheckoutContact({ nationalId: '123', email: 42 })).toEqual({})
  })
})

describe('InitiateCheckout user_data with the typed contact', () => {
  it('carries hashed em, ph, fn, ln, ct, zp, country plus fbp/fbc', () => {
    const contact = parseCheckoutContact({
      email: 'Dana@Example.com',
      phone: '+972501234567',
      firstName: 'Dana',
      lastName: 'Levi',
      city: 'Tel Aviv',
      postalCode: '6100000',
      country: 'Israel',
    })
    const session = {
      id: '00000000-0000-4000-8000-000000000000',
      status: 'pending',
      cart: null,
      customer: contact,
      tracking: { fbp: 'fb.1.1733400000000.1234567890', fbc: 'fb.1.1733400000000.abc123' },
    } as unknown as TrackedSession

    const userData = buildUserData(buildUserInput(session)) as Record<string, unknown>
    for (const key of ['em', 'ph', 'fn', 'ln', 'ct', 'zp', 'country']) {
      expect(userData[key], key).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)])
    }
    expect(userData.fbp).toBe('fb.1.1733400000000.1234567890')
    expect(userData.fbc).toBe('fb.1.1733400000000.abc123')
  })
})
