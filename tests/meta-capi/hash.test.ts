import { describe, expect, it } from 'vitest'
import {
  hashNormalized,
  normalizeCity,
  normalizeCountry,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  normalizeState,
  normalizeZip,
  sha256,
} from '@/lib/meta-capi/hash'
import { buildUserData } from '@/lib/meta-capi/send'

describe('sha256', () => {
  it('matches the reference vector', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('normalisation', () => {
  it('email: trim + lowercase', () => {
    expect(normalizeEmail('  John.Doe@Example.COM ')).toBe('john.doe@example.com')
  })

  it('phone: digits only, keeps an explicit country code', () => {
    expect(normalizePhone('+972 54-123-4567')).toBe('972541234567')
    expect(normalizePhone('+1 (650) 555-1234')).toBe('16505551234')
  })

  it('phone: 00 international prefix', () => {
    expect(normalizePhone('0033 6 12 34 56 78')).toBe('33612345678')
  })

  it('phone: local format gets the default dial code instead of the trunk 0', () => {
    expect(normalizePhone('054-123-4567', '972')).toBe('972541234567')
  })

  it('phone: local format without a known dial code is dropped', () => {
    expect(normalizePhone('054-123-4567')).toBe('')
  })

  it('phone: national number without trunk 0 gets the dial code', () => {
    expect(normalizePhone('6505551234', '1')).toBe('16505551234')
    expect(normalizePhone('16505551234', '1')).toBe('16505551234')
  })

  it('names: lowercase, no punctuation or spaces, non-Latin letters kept', () => {
    expect(normalizeName("  O'Brien ")).toBe('obrien')
    expect(normalizeName('Mary-Ann')).toBe('maryann')
    expect(normalizeName('דוד')).toBe('דוד')
  })

  it('city: lowercase without spaces or punctuation', () => {
    expect(normalizeCity('Tel Aviv-Yafo')).toBe('telavivyafo')
  })

  it('state: lowercase letters', () => {
    expect(normalizeState(' NY ')).toBe('ny')
  })

  it('zip: no spaces/dashes, US truncated to 5 digits', () => {
    expect(normalizeZip('94025-1234', 'US')).toBe('94025')
    expect(normalizeZip('SW1A 1AA', 'GB')).toBe('sw1a1aa')
  })

  it('country: ISO alpha-2 only', () => {
    expect(normalizeCountry('IL')).toBe('il')
    expect(normalizeCountry('Israel')).toBe('')
  })
})

describe('hashNormalized', () => {
  it('hashes the normalised value', () => {
    expect(hashNormalized(' Test@Example.com', normalizeEmail)).toBe(sha256('test@example.com'))
  })

  it('passes an already hashed value through', () => {
    const h = sha256('test@example.com')
    expect(hashNormalized(h, normalizeEmail)).toBe(h)
  })

  it('omits empty values', () => {
    expect(hashNormalized('', normalizeEmail)).toBeUndefined()
    expect(hashNormalized('   ', normalizeEmail)).toBeUndefined()
    expect(hashNormalized(undefined, normalizeEmail)).toBeUndefined()
  })
})

describe('buildUserData', () => {
  it('hashes PII, leaves fbp/fbc/ip/ua in clear, drops empty fields', () => {
    const ud = buildUserData({
      email: 'A@B.com',
      phone: '054-123-4567',
      phoneDefaultDialCode: '972',
      firstName: 'Dana',
      country: 'IL',
      zip: '6100001',
      fbp: 'fb.1.1700000000000.1234567890',
      clientIpAddress: '203.0.113.7',
      clientUserAgent: 'UA',
    })
    expect(ud.em).toEqual([sha256('a@b.com')])
    expect(ud.ph).toEqual([sha256('972541234567')])
    expect(ud.fn).toEqual([sha256('dana')])
    expect(ud.country).toEqual([sha256('il')])
    expect(ud.zp).toEqual([sha256('6100001')])
    expect(ud.fbp).toBe('fb.1.1700000000000.1234567890')
    expect(ud.client_ip_address).toBe('203.0.113.7')
    expect(ud.client_user_agent).toBe('UA')
    expect('ln' in ud).toBe(false)
    expect('fbc' in ud).toBe(false)
    // Nothing in clear text.
    expect(JSON.stringify(ud)).not.toContain('a@b.com')
    expect(JSON.stringify(ud)).not.toContain('541234567')
  })
})
