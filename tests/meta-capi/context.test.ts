import { describe, expect, it } from 'vitest'
import {
  buildShopifyNoteAttributes,
  FBC_PATTERN,
  FBP_PATTERN,
  generateFbcFromFbclid,
  generateFbp,
  mergeTrackingContext,
  purchaseEventIdForSession,
  readTrackingFromSearchParams,
  resolveFbc,
  trackingContextSchema,
  type BrowserTrackingContext,
} from '@/lib/tracking/context'

const NOW = 1_733_400_000_000

describe('generateFbp', () => {
  it('has the fb.1.<ms timestamp>.<10-digit random> format', () => {
    const fbp = generateFbp(NOW, () => 0.5)
    expect(fbp).toBe('fb.1.1733400000000.5500000000')
    expect(FBP_PATTERN.test(fbp)).toBe(true)
  })

  it('random part always has 10 digits', () => {
    expect(generateFbp(NOW, () => 0).split('.')[3]).toHaveLength(10)
    expect(generateFbp(NOW, () => 0.999999999).split('.')[3]).toHaveLength(10)
  })
})

describe('generateFbcFromFbclid', () => {
  it('builds fb.1.<ms timestamp>.<fbclid>', () => {
    const fbc = generateFbcFromFbclid('IwAR2abc-DEF_123', NOW)
    expect(fbc).toBe('fb.1.1733400000000.IwAR2abc-DEF_123')
    expect(FBC_PATTERN.test(fbc!)).toBe(true)
  })

  it('rejects empty or malformed fbclid', () => {
    expect(generateFbcFromFbclid('', NOW)).toBeUndefined()
    expect(generateFbcFromFbclid(null, NOW)).toBeUndefined()
    expect(generateFbcFromFbclid('<script>', NOW)).toBeUndefined()
  })
})

describe('resolveFbc', () => {
  const existing = 'fb.1.1700000000000.oldclick'

  it('keeps an existing fbc when there is no new click', () => {
    expect(resolveFbc(existing, null, NOW)).toBe(existing)
  })

  it('keeps an existing fbc for the same fbclid', () => {
    expect(resolveFbc(existing, 'oldclick', NOW)).toBe(existing)
  })

  it('creates a new fbc for a new fbclid', () => {
    expect(resolveFbc(existing, 'newclick', NOW)).toBe('fb.1.1733400000000.newclick')
  })

  it('drops an invalid existing fbc', () => {
    expect(resolveFbc('garbage', null, NOW)).toBeUndefined()
  })
})

describe('readTrackingFromSearchParams', () => {
  it('reads valid identifiers and UTMs, ignores invalid ones', () => {
    const params = new URLSearchParams({
      fbp: 'fb.1.1700000000000.1234567890',
      fbc: 'not-an-fbc',
      fbclid: 'abc123',
      utm_source: 'facebook',
      utm_campaign: 'winter',
      landing_site: '/products/x?utm_source=facebook',
    })
    expect(readTrackingFromSearchParams(params)).toEqual({
      fbp: 'fb.1.1700000000000.1234567890',
      fbclid: 'abc123',
      utm_source: 'facebook',
      utm_campaign: 'winter',
      landing_site: '/products/x?utm_source=facebook',
    })
  })
})

describe('trackingContextSchema', () => {
  it('rejects a forged fbp and oversize values', () => {
    expect(trackingContextSchema.safeParse({ fbp: 'fb.1.x.y' }).success).toBe(false)
    expect(trackingContextSchema.safeParse({ utm_source: 'x'.repeat(201) }).success).toBe(false)
    expect(trackingContextSchema.safeParse({ external_id: 'not-a-uuid' }).success).toBe(false)
  })

  it('accepts a normal context', () => {
    expect(
      trackingContextSchema.safeParse({
        fbp: 'fb.1.1700000000000.1234567890',
        fbc: 'fb.1.1700000000000.IwAR-x_y',
        external_id: '3f2b8a52-8c6b-4d0e-9b8c-2b1f6f1c9a10',
        utm_source: 'ig',
      }).success,
    ).toBe(true)
  })
})

describe('mergeTrackingContext', () => {
  it('never erases a stored value with an empty one', () => {
    expect(mergeTrackingContext<BrowserTrackingContext>({ fbp: 'a', utm_source: 'x' }, { fbp: undefined, utm_source: '', utm_medium: 'cpc' })).toEqual({
      fbp: 'a',
      utm_source: 'x',
      utm_medium: 'cpc',
    })
  })
})

describe('buildShopifyNoteAttributes', () => {
  it('lists attribution fields and event ids, skipping empty ones', () => {
    const sid = '11111111-1111-4111-8111-111111111111'
    const attrs = buildShopifyNoteAttributes(
      { utm_source: 'facebook', fbp: 'fb.1.1.2', landing_site: '/x', initiate_checkout_event_id: 'ic-uuid', client_ip_address: '1.2.3.4' },
      sid,
      purchaseEventIdForSession(sid),
    )
    expect(attrs).toEqual([
      { name: 'checkout_session_id', value: sid },
      { name: 'meta_purchase_event_id', value: `purchase_${sid}` },
      { name: 'meta_initiate_checkout_event_id', value: 'ic-uuid' },
      { name: 'utm_source', value: 'facebook' },
      { name: 'fbp', value: 'fb.1.1.2' },
      { name: 'landing_site', value: '/x' },
    ])
    // The customer IP is never copied onto the order.
    expect(JSON.stringify(attrs)).not.toContain('1.2.3.4')
  })
})
