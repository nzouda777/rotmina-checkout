// Builds InitiateCheckout / Purchase from a stored payment session and sends
// them through the ledger. Every value (amount, items, currency) comes from
// the database, never from the browser. Server-only.

import { isIP } from 'node:net'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { CartData, CustomerInfo } from '@/lib/types'
import { COUNTRY_DEFAULT_DIAL, toE164 } from '@/lib/phone'
import { paidReceiptAmount } from '@/lib/morning-receipts'
import { mergeTrackingContext, purchaseEventIdForSession, type StoredTrackingContext } from '@/lib/tracking/context'
import { sendMetaEventOnce, type SendOnceResult } from './ledger'
import { logMeta } from './send'
import { createTrackingDbClient, SupabaseLedger } from './supabase-ledger'
import type { MetaContent, MetaCustomData, MetaUserInput } from './types'

/** Minimal shape of a payment_sessions row used here. */
export interface TrackedSession {
  id: string
  status: string
  cart: CartData | null
  customer: CustomerInfo | null
  amount?: number | null
  currency?: string | null
  order_id?: string | null
  raw_response?: Record<string, unknown> | null
  tracking?: StoredTrackingContext | null
}

const SESSION_COLUMNS = 'id, status, cart, customer, amount, currency, order_id, raw_response, tracking'

// Country names used by the checkout's country selector → ISO alpha-2.
const COUNTRY_NAME_TO_ISO: Record<string, string> = {
  israel: 'IL',
  'united states': 'US',
  usa: 'US',
  canada: 'CA',
  'united kingdom': 'GB',
  uk: 'GB',
  australia: 'AU',
  switzerland: 'CH',
  france: 'FR',
  germany: 'DE',
  spain: 'ES',
  italy: 'IT',
  netherlands: 'NL',
  belgium: 'BE',
}

export function countryToIso(country: string | undefined | null): string | undefined {
  if (!country) return undefined
  const c = country.trim()
  if (/^[A-Za-z]{2}$/.test(c)) return c.toUpperCase()
  return COUNTRY_NAME_TO_ISO[c.toLowerCase()]
}

/** First public-looking IP of x-forwarded-for (falls back to x-real-ip). */
export function getClientIp(headers: Headers): string | undefined {
  const candidates = [
    ...(headers.get('x-forwarded-for') ?? '').split(','),
    headers.get('x-real-ip') ?? '',
  ].map((s) => s.trim())
  return candidates.find((ip) => ip && isIP(ip) !== 0)
}

export function getUserAgent(headers: Headers): string | undefined {
  const ua = headers.get('user-agent')?.trim()
  return ua ? ua.slice(0, 512) : undefined
}

function contentId(item: CartData['items'][number]): string {
  // Matches the catalog id the Shopify Facebook channel uses (variant id).
  return String(item.variant_id ?? item.id).replace(/^gid:\/\/shopify\/ProductVariant\//, '')
}

export function buildCustomData(session: TrackedSession, value: number, orderId?: string): MetaCustomData {
  const items = session.cart?.items ?? []
  const contents: MetaContent[] = items.map((item) => ({
    id: contentId(item),
    quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
    item_price: Math.round((Number(item.price) || 0) * 100) / 100,
  }))
  return {
    value: Math.round(value * 100) / 100,
    currency: (session.cart?.currency || session.currency || 'ILS').toUpperCase(),
    content_ids: [...new Set(contents.map((c) => c.id))],
    content_type: 'product',
    contents,
    num_items: contents.reduce((n, c) => n + c.quantity, 0),
    ...(orderId ? { order_id: orderId } : {}),
  }
}

export function buildInitiateCheckoutCustomData(session: TrackedSession): MetaCustomData {
  return buildCustomData(session, Number(session.cart?.total ?? session.amount ?? 0))
}

export function buildPurchaseCustomData(session: TrackedSession): MetaCustomData {
  // Same amount as the receipt: order total minus the checkout coupon. A gift
  // card is a means of payment, not a discount, so it stays in the value.
  return buildCustomData(session, paidReceiptAmount(session), session.id)
}

export function buildUserInput(session: TrackedSession, overrides: Partial<MetaUserInput> = {}): MetaUserInput {
  const c = session.customer
  const t = session.tracking ?? {}
  const countryIso = countryToIso(c?.country)
  const dial = c?.country ? COUNTRY_DEFAULT_DIAL[c.country] : undefined
  const e164 = c?.phone ? toE164(c.phone, dial) : null
  return {
    email: c?.email || undefined,
    phone: e164 || c?.phone || undefined,
    phoneDefaultDialCode: dial,
    firstName: c?.firstName || undefined,
    lastName: c?.lastName || undefined,
    city: c?.city || undefined,
    state: c?.province || undefined,
    zip: c?.postalCode || undefined,
    country: countryIso,
    externalId: t.external_id,
    fbp: t.fbp,
    fbc: t.fbc,
    clientIpAddress: t.client_ip_address,
    clientUserAgent: t.client_user_agent,
    ...overrides,
  }
}

function appUrl(fallbackOrigin?: string): string {
  return (process.env.NEXT_PUBLIC_APP_URL || fallbackOrigin || '').replace(/\/$/, '')
}

export async function loadTrackedSession(db: SupabaseClient, sessionId: string): Promise<TrackedSession | null> {
  const { data, error } = await db.from('payment_sessions').select(SESSION_COLUMNS).eq('id', sessionId).maybeSingle<TrackedSession>()
  if (!error) return data
  // Column `tracking` missing (migration 013 not applied): degrade gracefully.
  if (error.code === '42703' || /tracking/.test(error.message)) {
    const retry = await db
      .from('payment_sessions')
      .select('id, status, cart, customer, amount, currency, order_id, raw_response')
      .eq('id', sessionId)
      .maybeSingle<TrackedSession>()
    return retry.data ?? null
  }
  logMeta('error', 'session load failed', { session_id: sessionId, error: error.message })
  return null
}

/** Merge new tracking fields into payment_sessions.tracking. Never throws. */
export async function saveTrackingContext(
  db: SupabaseClient,
  sessionId: string,
  update: Partial<StoredTrackingContext>,
  current?: StoredTrackingContext | null,
): Promise<StoredTrackingContext | null> {
  try {
    let base = current
    if (base === undefined) {
      const { data } = await db.from('payment_sessions').select('tracking').eq('id', sessionId).maybeSingle<{ tracking: StoredTrackingContext | null }>()
      base = data?.tracking ?? null
    }
    const merged = mergeTrackingContext<StoredTrackingContext>(base, { ...update, updated_at: new Date().toISOString() })
    const { error } = await db.from('payment_sessions').update({ tracking: merged }).eq('id', sessionId)
    if (error) {
      logMeta('warn', 'tracking context not saved (is migration 013 applied?)', { session_id: sessionId, error: error.message })
      return null
    }
    return merged
  } catch (err) {
    logMeta('warn', 'tracking context save threw', { session_id: sessionId, error: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/**
 * Called from the charge route (a request made by the customer's browser):
 * stores the IP / user agent that the Purchase event will use later, when it
 * is sent from a server-to-server payment callback. Never throws.
 */
export async function recordClientContext(sessionId: string, headers: Headers): Promise<void> {
  try {
    const ip = getClientIp(headers)
    const ua = getUserAgent(headers)
    if (!ip && !ua) return
    await saveTrackingContext(createTrackingDbClient(), sessionId, { client_ip_address: ip, client_user_agent: ua })
  } catch (err) {
    logMeta('warn', 'recordClientContext failed', { session_id: sessionId, error: err instanceof Error ? err.message : String(err) })
  }
}

export function initiateCheckoutDedupeKey(sessionId: string): string {
  return `initiate_checkout:${sessionId}`
}

export async function trackInitiateCheckout(params: {
  db: SupabaseClient
  session: TrackedSession
  eventSourceUrl: string
}): Promise<SendOnceResult & { customData: MetaCustomData }> {
  const { db, session } = params
  const customData = buildInitiateCheckoutCustomData(session)
  const ledger = new SupabaseLedger(db)
  const outcome = await sendMetaEventOnce({
    ledger,
    dedupeKey: initiateCheckoutDedupeKey(session.id),
    sessionId: session.id,
    eventName: 'InitiateCheckout',
    eventId: session.tracking?.initiate_checkout_event_id ?? crypto.randomUUID(),
    // Without the ledger a fresh UUID would be generated on every refresh:
    // fall back to an id derived from the session so Meta can still dedupe.
    sendWhenLedgerUnavailable: true,
    fallbackEventId: `ic_${session.id}`,
    // The browser waits for this response to fire its own event with the same
    // id: keep the worst case short (3 attempts × 4 s).
    sendOptions: { maxAttempts: 3, timeoutMs: 4000 },
    buildEvent: (eventId) => ({
      eventName: 'InitiateCheckout',
      eventId,
      eventSourceUrl: params.eventSourceUrl,
      user: buildUserInput(session),
      customData,
    }),
  })
  return { ...outcome, customData }
}

/**
 * Sends the server-side Purchase for a session, at most once. Reloads the
 * session and requires status 'paid' in the database, so it can be called
 * from any payment-confirmation path. Never throws.
 */
export async function trackPurchaseForSession(sessionId: string, logPrefix = '[META]'): Promise<void> {
  try {
    const db = createTrackingDbClient()
    const session = await loadTrackedSession(db, sessionId)
    if (!session) {
      logMeta('warn', 'Purchase skipped: session not found', { session_id: sessionId, caller: logPrefix })
      return
    }
    if (session.status !== 'paid') {
      logMeta('info', 'Purchase skipped: session not paid', { session_id: sessionId, status: session.status, caller: logPrefix })
      return
    }
    const eventId = purchaseEventIdForSession(session.id)
    const origin = appUrl()
    await sendMetaEventOnce({
      ledger: new SupabaseLedger(db),
      dedupeKey: eventId,
      sessionId: session.id,
      eventName: 'Purchase',
      eventId,
      sendWhenLedgerUnavailable: true,
      buildEvent: (id) => ({
        eventName: 'Purchase',
        eventId: id,
        eventSourceUrl: origin ? `${origin}/checkout/${session.id}` : undefined,
        user: buildUserInput(session),
        customData: buildPurchaseCustomData(session),
      }),
    })
  } catch (err) {
    logMeta('error', 'trackPurchaseForSession threw', { session_id: sessionId, caller: logPrefix, error: err instanceof Error ? err.message : String(err) })
  }
}
