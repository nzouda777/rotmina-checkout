import { NextRequest, NextResponse } from 'next/server'
import type { PostgrestError } from '@supabase/supabase-js'
import { createTrackingDbClient } from '@/lib/meta-capi/supabase-ledger'
import { getMetaCapiConfig } from '@/lib/meta-capi/send'
import {
  buildMarketingReport,
  TRAFFIC_TYPES,
  type MarketingAlert,
  type MarketingEventRow,
  type MarketingResponse,
  type MarketingSessionRow,
  type TrafficFilter,
} from '@/lib/marketing/report'

function checkAuth(req: NextRequest) {
  const key = req.headers.get('x-admin-key')
  return !!process.env.ADMIN_API_KEY && key === process.env.ADMIN_API_KEY
}

const PERIODS: Record<string, number | null> = { '7': 7, '30': 30, '90': 90, all: null }
const PAGE = 1000
const MAX_ROWS = 20_000

// Only what the report needs: carts and gateway responses are large.
const SESSION_COLUMNS = [
  'id', 'status', 'created_at', 'amount', 'currency', 'order_id', 'tracking',
  'total:cart->total', 'cart_currency:cart->>currency',
  'coupon:raw_response->_coupon->appliedAmount', 'payment_method:raw_response->>payment_method',
  'first_name:customer->>firstName', 'last_name:customer->>lastName',
].join(', ')
const EVENT_COLUMNS = 'event_name, event_id, session_id, status, attempts, last_error, fbtrace_id, claimed_at'

/** PostgREST returns at most 1000 rows per request. */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: PostgrestError | null }>,
): Promise<{ rows: T[]; error: PostgrestError | null; truncated: boolean }> {
  const rows: T[] = []
  while (rows.length < MAX_ROWS) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1)
    if (error) return { rows, error, truncated: false }
    const batch = (data ?? []) as T[]
    rows.push(...batch)
    if (batch.length < PAGE) return { rows, error: null, truncated: false }
  }
  return { rows, error: null, truncated: true }
}

export async function GET(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const period = req.nextUrl.searchParams.get('period') ?? '30'
  if (!(period in PERIODS)) return NextResponse.json({ error: 'Invalid period' }, { status: 400 })
  const traffic = (req.nextUrl.searchParams.get('traffic') ?? 'all') as TrafficFilter
  if (traffic !== 'all' && !TRAFFIC_TYPES.includes(traffic)) return NextResponse.json({ error: 'Invalid traffic type' }, { status: 400 })
  const days = PERIODS[period]
  const from = days ? new Date(Date.now() - (days - 1) * 86_400_000).toISOString() : null

  try {
    const db = createTrackingDbClient()
    const loadEvents = (columns: string) =>
      fetchAll<MarketingEventRow>((a, b) => {
        const q = db.from('meta_capi_events').select(columns).order('claimed_at', { ascending: false }).order('dedupe_key').range(a, b)
        return from ? q.gte('claimed_at', from) : q
      })

    const [sessions, detailed] = await Promise.all([
      fetchAll<MarketingSessionRow>((a, b) => {
        const q = db.from('payment_sessions').select(SESSION_COLUMNS).order('created_at', { ascending: false }).order('id').range(a, b)
        return from ? q.gte('created_at', from) : q
      }),
      loadEvents(`${EVENT_COLUMNS}, user_data_keys, test_mode`),
    ])
    if (sessions.error) throw new Error(sessions.error.message)

    // Migration 014 not applied yet: show the events without their details.
    const migrationMissing = detailed.error?.code === '42703'
    const events = migrationMissing ? await loadEvents(EVENT_COLUMNS) : detailed
    if (events.error) throw new Error(events.error.message)

    const report = buildMarketingReport(sessions.rows, events.rows, from, new Date(), traffic)
    const config = getMetaCapiConfig()
    const alerts: MarketingAlert[] = []
    if (!config) alerts.push('notConfigured')
    if (config?.testEventCode) alerts.push('testMode')
    if (report.events.some((e) => e.failed > 0)) alerts.push('eventsFailed')
    if (migrationMissing) alerts.push('migration')

    const body: MarketingResponse = {
      ...report,
      // Whether the token exists, never the token itself.
      config: {
        pixelId: process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() || null,
        tokenSet: Boolean(process.env.META_CAPI_ACCESS_TOKEN?.trim()),
        testMode: Boolean(config?.testEventCode),
        graphVersion: config?.graphApiVersion ?? null,
      },
      alerts,
      truncated: sessions.truncated || events.truncated,
    }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('[ADMIN-MARKETING] Error:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Failed to load marketing data' }, { status: 500 })
  }
}
