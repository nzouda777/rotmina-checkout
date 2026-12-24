// Builds the admin Marketing report from payment sessions and the Meta event
// ledger. Pure functions: no database, no environment.

import { paidReceiptAmount } from '@/lib/morning-receipts'
import type { StoredTrackingContext } from '@/lib/tracking/context'

export interface MarketingSessionRow {
  id: string
  status: string
  created_at: string
  amount: number | null
  currency: string | null
  total: number | null
  cart_currency: string | null
  coupon: number | string | null
  payment_method: string | null
  order_id: string | null
  first_name: string | null
  last_name: string | null
  tracking: StoredTrackingContext | null
}

export interface MarketingEventRow {
  event_name: string
  event_id: string
  session_id: string | null
  status: 'pending' | 'sent' | 'failed'
  attempts: number
  last_error: string | null
  fbtrace_id: string | null
  claimed_at: string
  user_data_keys?: string[] | null
  test_mode?: boolean | null
}

/** Revenue is kept per currency: orders are charged in several and never summed together. */
export type Revenue = Record<string, number>

export type Stage = 'opened' | 'details' | 'paid'

export interface Breakdown {
  key: string
  checkouts: number
  details: number
  orders: number
  conversion: number
  revenue: Revenue
}

export const DIMENSIONS = ['source', 'campaign', 'ad', 'medium', 'landing'] as const
export type Dimension = (typeof DIMENSIONS)[number]

const META_SOURCES = /^(fb|facebook|ig|instagram|meta|an|msg|messenger|threads)([._\-\s]|$)|(^|\.)(facebook|instagram)\.com$/
const GOOGLE_SOURCES = /^(google|adwords|youtube)([._\-\s]|$)|(^|\.)google\.[a-z.]+$/

function hostOf(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

function canonicalSource(value: string): string {
  const v = value.trim().toLowerCase()
  if (META_SOURCES.test(v)) return 'meta'
  if (GOOGLE_SOURCES.test(v)) return 'google'
  return v
}

/**
 * Where the visitor came from. An explicit utm_source wins, then a Meta click
 * id, then the referring site. 'direct' is only claimed when the store passed
 * its landing page: without it we do not know, and say so ('unknown').
 */
export function sourceOf(t: StoredTrackingContext | null | undefined): string {
  if (!t) return 'unknown'
  if (t.utm_source) return canonicalSource(t.utm_source)
  if (t.fbc) return 'meta'
  const host = hostOf(t.referrer)
  if (host) return canonicalSource(host)
  return t.landing_site ? 'direct' : 'unknown'
}

function dimensionValue(t: StoredTrackingContext | null, dimension: Dimension): string {
  switch (dimension) {
    case 'source': return sourceOf(t)
    case 'campaign': return t?.utm_campaign || 'none'
    case 'ad': return t?.utm_content || 'none'
    case 'medium': return t?.utm_medium?.toLowerCase() || 'none'
    case 'landing': return t?.landing_site?.split(/[?#]/)[0] || 'none'
  }
}

export const TRAFFIC_TYPES = ['ads', 'metaClick', 'organic', 'direct', 'other', 'unknown', 'test'] as const
export type TrafficType = (typeof TRAFFIC_TYPES)[number]
/** 'all' is every customer checkout: tests are only shown when asked for. */
export type TrafficFilter = 'all' | TrafficType

const PAID_MEDIUM = /(^|[^a-z])(paid|cpc|ppc|cpm|cpv|cpa|ads?|display|retargeting|remarketing)([^a-z]|$)|^paid/
const ORGANIC_MEDIUM = /organic|^social$|^referral$|^bio$|^post$|^story$/
const TEST_CLICK = /^test([_\-\d.]|$)/i

export function isTestSession(s: MarketingSessionRow, testSessionIds?: ReadonlySet<string>): boolean {
  const t = s.tracking
  return (
    s.payment_method === 'test_card' ||
    Boolean(testSessionIds?.has(s.id)) ||
    /^test$/i.test(t?.utm_source ?? '') ||
    TEST_CLICK.test(t?.fbc?.split('.').slice(3).join('.') ?? '')
  )
}

/**
 * Paid, organic, direct or test. Facebook adds a click id to ordinary links as
 * well as ads, so a Meta click without campaign tags is reported as such
 * ('metaClick') instead of being guessed as either.
 */
export function trafficOf(s: MarketingSessionRow, testSessionIds?: ReadonlySet<string>): TrafficType {
  if (isTestSession(s, testSessionIds)) return 'test'
  const t = s.tracking
  const source = sourceOf(t)
  const medium = t?.utm_medium?.trim().toLowerCase() ?? ''
  if (PAID_MEDIUM.test(medium)) return 'ads'
  if (ORGANIC_MEDIUM.test(medium)) return 'organic'
  // Meta campaigns are often tagged without a recognisable medium.
  if (t?.utm_source && source === 'meta' && t.utm_campaign) return 'ads'
  if (t?.fbc && source === 'meta') return 'metaClick'
  if (t?.utm_source) return source === 'meta' ? 'organic' : 'other'
  if (source === 'unknown' || source === 'direct') return source
  return 'organic'
}

export function stageOf(s: MarketingSessionRow): Stage {
  if (s.status === 'paid') return 'paid'
  return s.tracking?.initiate_checkout_event_id ? 'details' : 'opened'
}

export function currencyOf(s: MarketingSessionRow): string {
  return (s.cart_currency || s.currency || 'ILS').toUpperCase()
}

/** Same amount as the receipt and as the Purchase value sent to Meta. */
export function orderValue(s: MarketingSessionRow): number {
  return paidReceiptAmount({ cart: { total: s.total }, amount: s.amount }, Number(s.coupon) || 0)
}

function addRevenue(revenue: Revenue, s: MarketingSessionRow): void {
  const c = currencyOf(s)
  revenue[c] = Math.round(((revenue[c] ?? 0) + orderValue(s)) * 100) / 100
}

function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0
}

export function breakdown(sessions: MarketingSessionRow[], dimension: Dimension): Breakdown[] {
  const groups = new Map<string, Breakdown>()
  for (const s of sessions) {
    const key = dimensionValue(s.tracking, dimension)
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { key, checkouts: 0, details: 0, orders: 0, conversion: 0, revenue: {} }))
    const stage = stageOf(s)
    g.checkouts += 1
    if (stage !== 'opened') g.details += 1
    if (stage === 'paid') {
      g.orders += 1
      addRevenue(g.revenue, s)
    }
  }
  return [...groups.values()]
    .map((g) => ({ ...g, conversion: percent(g.orders, g.checkouts) }))
    .sort((a, b) => b.orders - a.orders || b.checkouts - a.checkouts || a.key.localeCompare(b.key))
}

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
/** Calendar day in the store's timezone, YYYY-MM-DD. */
export function storeDay(date: Date | string): string {
  return dayFormat.format(new Date(date))
}

export interface DailyPoint { day: string; checkouts: number; orders: number }

/** One point per day from the first day to today, empty days included. */
export function daily(sessions: MarketingSessionRow[], from: string | null, now: Date): DailyPoint[] {
  const last = storeDay(now)
  const first = from
    ? storeDay(from)
    : sessions.reduce((min, s) => { const d = storeDay(s.created_at); return d < min ? d : min }, last)
  const points = new Map<string, DailyPoint>()
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10)
    points.set(day, { day, checkouts: 0, orders: 0 })
  }
  for (const s of sessions) {
    const p = points.get(storeDay(s.created_at))
    if (!p) continue
    p.checkouts += 1
    if (s.status === 'paid') p.orders += 1
  }
  return [...points.values()]
}

export interface EventSummary {
  name: string
  sent: number
  failed: number
  pending: number
  /** Events whose field list was recorded; the coverage percentages are out of these. */
  measured: number
  coverage: Record<string, number>
}

export const USER_DATA_FIELDS = ['fbc', 'fbp', 'em', 'ph', 'fn', 'ln', 'ct', 'zp', 'country', 'external_id', 'client_ip_address', 'client_user_agent'] as const

export function summarizeEvents(events: MarketingEventRow[]): EventSummary[] {
  return ['InitiateCheckout', 'Purchase'].map((name) => {
    const rows = events.filter((e) => e.event_name === name)
    const measured = rows.filter((e) => e.status === 'sent' && Array.isArray(e.user_data_keys))
    return {
      name,
      sent: rows.filter((e) => e.status === 'sent').length,
      failed: rows.filter((e) => e.status === 'failed').length,
      pending: rows.filter((e) => e.status === 'pending').length,
      measured: measured.length,
      coverage: Object.fromEntries(
        USER_DATA_FIELDS.map((f) => [f, percent(measured.filter((e) => e.user_data_keys!.includes(f)).length, measured.length)]),
      ),
    }
  })
}

export function buildMarketingReport(
  allSessions: MarketingSessionRow[],
  allEvents: MarketingEventRow[],
  from: string | null,
  now: Date = new Date(),
  filter: TrafficFilter = 'all',
) {
  const testIds = new Set(allEvents.flatMap((e) => (e.test_mode && e.session_id ? [e.session_id] : [])))
  const traffic = new Map(allSessions.map((s) => [s.id, trafficOf(s, testIds)]))
  const sessions = allSessions.filter((s) => (filter === 'all' ? traffic.get(s.id) !== 'test' : traffic.get(s.id) === filter))
  const events = filter === 'all' ? allEvents : allEvents.filter((e) => e.session_id && traffic.get(e.session_id) === filter)
  const paid = sessions.filter((s) => s.status === 'paid')
  const captured = sessions.filter((s) => s.tracking)
  const withFbc = captured.filter((s) => s.tracking?.fbc)
  const metaOrders = paid.filter((s) => sourceOf(s.tracking) === 'meta')
  const revenue: Revenue = {}
  const metaRevenue: Revenue = {}
  for (const s of paid) addRevenue(revenue, s)
  for (const s of metaOrders) addRevenue(metaRevenue, s)

  return {
    traffic: TRAFFIC_TYPES.map((type) => {
      const rows = allSessions.filter((s) => traffic.get(s.id) === type)
      const orders = rows.filter((s) => s.status === 'paid').length
      return { type, checkouts: rows.length, orders, conversion: percent(orders, rows.length) }
    }),
    totals: {
      checkouts: sessions.length,
      details: sessions.filter((s) => stageOf(s) !== 'opened').length,
      orders: paid.length,
      conversion: percent(paid.length, sessions.length),
      revenue,
      metaOrders: metaOrders.length,
      metaRevenue,
      captured: captured.length,
      withFbc: withFbc.length,
      fbcRate: percent(withFbc.length, captured.length),
    },
    daily: daily(sessions, from, now),
    breakdowns: Object.fromEntries(DIMENSIONS.map((d) => [d, breakdown(sessions, d)])) as Record<Dimension, Breakdown[]>,
    events: summarizeEvents(events),
    recentEvents: events.slice(0, 20),
    journeys: sessions.slice(0, 50).map((s) => ({
      id: s.id,
      createdAt: s.created_at,
      name: `${s.first_name ?? ''} ${s.last_name ?? ''}`.trim(),
      orderId: s.order_id,
      stage: stageOf(s),
      value: orderValue(s),
      currency: currencyOf(s),
      traffic: traffic.get(s.id)!,
      source: sourceOf(s.tracking),
      campaign: s.tracking?.utm_campaign ?? null,
      medium: s.tracking?.utm_medium ?? null,
      ad: s.tracking?.utm_content ?? null,
      term: s.tracking?.utm_term ?? null,
      landing: s.tracking?.landing_site ?? null,
      referrer: s.tracking?.referrer ?? null,
      fbp: s.tracking?.fbp ?? null,
      fbc: s.tracking?.fbc ?? null,
    })),
  }
}

export type MarketingReport = ReturnType<typeof buildMarketingReport>

export type MarketingAlert = 'notConfigured' | 'testMode' | 'eventsFailed' | 'migration'

export interface MarketingResponse extends MarketingReport {
  config: { pixelId: string | null; tokenSet: boolean; testMode: boolean; graphVersion: string | null }
  alerts: MarketingAlert[]
  truncated: boolean
}
