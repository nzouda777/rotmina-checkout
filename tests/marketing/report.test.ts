import { describe, expect, it } from 'vitest'
import { buildMarketingReport, sourceOf, summarizeEvents, trafficOf, type MarketingEventRow, type MarketingSessionRow } from '@/lib/marketing/report'

const NOW = new Date('2026-12-24T10:00:00Z')

function session(over: Partial<MarketingSessionRow>): MarketingSessionRow {
  return {
    id: Math.random().toString(36), status: 'pending', created_at: '2026-12-23T10:00:00Z', amount: 100, currency: 'ILS',
    total: 100, cart_currency: 'ILS', coupon: null, payment_method: null, order_id: null, first_name: null, last_name: null, tracking: null, ...over,
  }
}

describe('sourceOf', () => {
  it('groups the Meta spellings', () => {
    for (const utm_source of ['facebook', 'FB', 'ig', 'Instagram', 'fb_ads', 'meta']) expect(sourceOf({ utm_source }), utm_source).toBe('meta')
    expect(sourceOf({ referrer: 'https://l.instagram.com/' })).toBe('meta')
    expect(sourceOf({ fbc: 'fb.1.1.x' })).toBe('meta')
  })

  it('does not mistake similar names for Meta', () => {
    expect(sourceOf({ utm_source: 'fbnews' })).toBe('fbnews')
    expect(sourceOf({ referrer: 'https://notfacebook.com/' })).toBe('notfacebook.com')
  })

  it('lets an explicit campaign tag win over an older Meta click', () => {
    expect(sourceOf({ utm_source: 'newsletter', fbc: 'fb.1.1.x' })).toBe('newsletter')
  })

  it('says direct only when the store passed the landing page', () => {
    expect(sourceOf({ landing_site: '/' })).toBe('direct')
    expect(sourceOf({ fbp: 'fb.1.1.1' })).toBe('unknown')
    expect(sourceOf(null)).toBe('unknown')
  })
})

describe('trafficOf', () => {
  const of = (tracking: MarketingSessionRow['tracking'], over: Partial<MarketingSessionRow> = {}) => trafficOf(session({ tracking, ...over }))

  it('recognises ads', () => {
    for (const utm_medium of ['paid', 'cpc', 'paid_social', 'paidsocial', 'Instagram_Ads']) expect(of({ utm_source: 'x', utm_medium }), utm_medium).toBe('ads')
    expect(of({ utm_source: 'fb', utm_campaign: 'Winter', fbc: 'fb.1.1.x' })).toBe('ads')
  })

  it('separates organic, direct, other campaigns and unknown', () => {
    expect(of({ utm_source: 'ig', utm_medium: 'social', utm_campaign: 'bio' })).toBe('organic')
    expect(of({ referrer: 'https://www.google.com/', landing_site: '/' })).toBe('organic')
    expect(of({ landing_site: '/' })).toBe('direct')
    expect(of({ utm_source: 'klaviyo', utm_medium: 'email' })).toBe('other')
    expect(of(null)).toBe('unknown')
  })

  it('does not guess for an untagged Meta click', () => {
    expect(of({ fbc: 'fb.1.1.IwAR123', landing_site: '/' })).toBe('metaClick')
  })

  it('recognises tests', () => {
    expect(of({ fbc: 'fb.1.1733400000000.TEST_123' })).toBe('test')
    expect(of({ utm_source: 'test' })).toBe('test')
    expect(of(null, { payment_method: 'test_card' })).toBe('test')
    expect(of({ fbc: 'fb.1.1733400000000.Testimony' })).toBe('metaClick')
  })
})

describe('buildMarketingReport', () => {
  const report = buildMarketingReport(
    [
      session({ status: 'paid', total: 300, coupon: 50, tracking: { utm_source: 'fb', utm_campaign: 'Winter', fbc: 'fb.1.1.x', landing_site: '/a?utm_source=fb' } }),
      session({ status: 'paid', total: 80, cart_currency: 'USD', tracking: { utm_source: 'ig', utm_campaign: 'Winter' } }),
      session({ tracking: { utm_source: 'fb', utm_campaign: 'Winter', initiate_checkout_event_id: 'e1' } }),
      session({}),
      session({ status: 'paid', total: 999, payment_method: 'test_card' }),
    ],
    [],
    '2026-12-18T10:00:00Z',
    NOW,
  )

  it('excludes test cards, deducts coupons and keeps currencies apart', () => {
    expect(report.totals).toMatchObject({ checkouts: 4, details: 3, orders: 2, conversion: 50, metaOrders: 2, captured: 3, withFbc: 1 })
    expect(report.totals.revenue).toEqual({ ILS: 250, USD: 80 })
  })

  it('shows tests only when asked, and scopes everything to the filter', () => {
    expect(report.traffic.find((t) => t.type === 'test')).toMatchObject({ checkouts: 1, orders: 1 })
    const rows = [session({ id: 'a', tracking: { landing_site: '/' } }), session({ id: 'b' })]
    const event = { event_name: 'InitiateCheckout', event_id: 'e', session_id: 'b', status: 'sent', attempts: 1, last_error: null, fbtrace_id: null, claimed_at: '', test_mode: true } as const
    const tests = buildMarketingReport(rows, [event], null, NOW, 'test')
    expect(tests.journeys.map((j) => j.id)).toEqual(['b'])
    expect(tests.events[0].sent).toBe(1)
    expect(buildMarketingReport(rows, [event], null, NOW, 'direct').events[0].sent).toBe(0)
  })

  it('breaks results down by campaign and landing page', () => {
    expect(report.breakdowns.campaign[0]).toMatchObject({ key: 'Winter', checkouts: 3, orders: 2, conversion: 66.7 })
    expect(report.breakdowns.landing.map((r) => r.key)).toContain('/a')
  })

  it('has one point per day, empty days included', () => {
    expect(report.daily).toHaveLength(7)
    expect(report.daily.at(-2)).toEqual({ day: '2026-12-23', checkouts: 4, orders: 2 })
  })

  it('uses the store timezone for days', () => {
    const r = buildMarketingReport([session({ created_at: '2026-12-22T22:30:00Z' })], [], null, NOW)
    expect(r.daily[0]).toEqual({ day: '2026-12-23', checkouts: 1, orders: 0 })
  })
})

describe('summarizeEvents', () => {
  it('measures coverage only on events whose fields were recorded', () => {
    const e = (over: Partial<MarketingEventRow>): MarketingEventRow => ({
      event_name: 'InitiateCheckout', event_id: 'x', session_id: null, status: 'sent', attempts: 1, last_error: null, fbtrace_id: null, claimed_at: '', ...over,
    })
    const [ic, purchase] = summarizeEvents([e({ user_data_keys: ['em', 'fbc'] }), e({ user_data_keys: ['em'] }), e({}), e({ status: 'failed' })])
    expect(ic).toMatchObject({ sent: 3, failed: 1, measured: 2 })
    expect(ic.coverage).toMatchObject({ em: 100, fbc: 50, ph: 0 })
    expect(purchase).toMatchObject({ sent: 0, measured: 0 })
  })
})
