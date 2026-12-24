// Attribution / Meta browser identifiers carried from the Shopify storefront
// into this checkout, then onto the payment session, the Meta CAPI events and
// the Shopify order's note_attributes.
//
// Pure and isomorphic: used by the browser (reading URL params, setting the
// first-party cookies) and by the server (validating what the browser sends).

import { z } from 'zod'

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const
export type UtmKey = (typeof UTM_KEYS)[number]

// fb.<subdomainIndex>.<creationTime ms>.<random | fbclid>[.<appendix>]
// Meta's Parameter Builder adds the short appendix; it must be passed on as is.
export const FBP_PATTERN = /^fb\.[0-2]\.\d{10,13}\.\d{1,20}(\.[A-Za-z0-9_-]{1,20})?$/
export const FBC_PATTERN = /^fb\.[0-2]\.\d{10,13}\.[A-Za-z0-9_\-.]{1,500}$/
const FBCLID_PATTERN = /^[A-Za-z0-9_\-.]{1,500}$/

/** Fields the browser may send. Everything is optional and bounded. */
export const trackingContextSchema = z.object({
  fbp: z.string().regex(FBP_PATTERN).optional(),
  fbc: z.string().regex(FBC_PATTERN).optional(),
  external_id: z.string().uuid().optional(),
  utm_source: z.string().trim().max(200).optional(),
  utm_medium: z.string().trim().max(200).optional(),
  utm_campaign: z.string().trim().max(200).optional(),
  utm_content: z.string().trim().max(200).optional(),
  utm_term: z.string().trim().max(200).optional(),
  landing_site: z.string().trim().max(1000).optional(),
  referrer: z.string().trim().max(1000).optional(),
})

export type BrowserTrackingContext = z.infer<typeof trackingContextSchema>

// Contact details typed on the checkout's information step, sent with
// InitiateCheckout so Meta can match the event (Event Match Quality).
const contactText = (max: number) => z.string().trim().min(1).max(max)
const checkoutContactSchema = z.object({
  email: z.string().trim().max(254).email(),
  phone: contactText(40),
  firstName: contactText(100),
  lastName: contactText(100),
  city: contactText(100),
  postalCode: contactText(20),
  country: contactText(60),
  province: contactText(10),
})

export type CheckoutContact = Partial<z.infer<typeof checkoutContactSchema>>

/**
 * Keeps only the valid, non-empty contact fields of an untrusted object.
 * Field by field, so one malformed value never costs the whole event.
 */
export function parseCheckoutContact(raw: unknown): CheckoutContact {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [key, field] of Object.entries(checkoutContactSchema.shape)) {
    const result = field.safeParse((raw as Record<string, unknown>)[key])
    if (result.success) out[key] = result.data
  }
  return out as CheckoutContact
}

/** What is stored on payment_sessions.tracking (browser context + server-side capture). */
export interface StoredTrackingContext extends BrowserTrackingContext {
  /** Captured server-side from x-forwarded-for, never sent by the browser. */
  client_ip_address?: string
  client_user_agent?: string
  initiate_checkout_event_id?: string
  updated_at?: string
}

/** fbp format: fb.1.<creation time in ms>.<random 10-digit number> */
export function generateFbp(now: number = Date.now(), random: () => number = Math.random): string {
  const rand = Math.floor(random() * 9_000_000_000) + 1_000_000_000
  return `fb.1.${now}.${rand}`
}

/** fbc format: fb.1.<creation time in ms>.<fbclid> — returns undefined for an invalid fbclid. */
export function generateFbcFromFbclid(fbclid: string | null | undefined, now: number = Date.now()): string | undefined {
  const value = fbclid?.trim()
  if (!value || !FBCLID_PATTERN.test(value)) return undefined
  return `fb.1.${now}.${value}`
}

export function isValidFbp(value: unknown): value is string {
  return typeof value === 'string' && FBP_PATTERN.test(value)
}

export function isValidFbc(value: unknown): value is string {
  return typeof value === 'string' && FBC_PATTERN.test(value)
}

/**
 * Resolve fbc. An fbclid that differs from the one inside the existing fbc
 * means a new ad click: Meta wants a fresh fbc in that case.
 */
export function resolveFbc(existing: string | undefined, fbclid: string | null | undefined, now: number = Date.now()): string | undefined {
  const fromClick = generateFbcFromFbclid(fbclid, now)
  if (!fromClick) return isValidFbc(existing) ? existing : undefined
  if (isValidFbc(existing)) {
    // Same click, with or without Meta's appendix: keep the original click time.
    const click = existing.split('.').slice(3).join('.')
    const id = fbclid?.trim() ?? ''
    if (click === id || (click.startsWith(`${id}.`) && /^[A-Za-z0-9_-]{1,20}$/.test(click.slice(id.length + 1)))) return existing
  }
  return fromClick
}

/** Read the tracking fields present in a query string (storefront → checkout redirect). */
export function readTrackingFromSearchParams(params: URLSearchParams): Partial<BrowserTrackingContext> & { fbclid?: string } {
  const out: Partial<BrowserTrackingContext> & { fbclid?: string } = {}
  const fbp = params.get('fbp')
  if (isValidFbp(fbp)) out.fbp = fbp
  const fbc = params.get('fbc')
  if (isValidFbc(fbc)) out.fbc = fbc
  const fbclid = params.get('fbclid')
  if (fbclid && FBCLID_PATTERN.test(fbclid)) out.fbclid = fbclid
  for (const key of UTM_KEYS) {
    const v = params.get(key)?.trim()
    if (v) out[key] = v.slice(0, 200)
  }
  const landing = params.get('landing_site')?.trim()
  if (landing) out.landing_site = landing.slice(0, 1000)
  const referrer = params.get('referrer')?.trim()
  if (referrer) out.referrer = referrer.slice(0, 1000)
  return out
}

/** Keep only non-empty values, so a later partial update never erases a stored one. */
export function mergeTrackingContext<T extends object>(base: T | null | undefined, update: Partial<T>): T {
  const merged = { ...(base ?? {}) } as Record<string, unknown>
  for (const [k, v] of Object.entries(update)) {
    if (v !== undefined && v !== null && v !== '') merged[k] = v
  }
  return merged as T
}

/**
 * note_attributes for the Shopify order. Shopify shows them on the order page
 * and returns them in webhooks / the API, which is what lets the order be
 * matched back to the Meta events.
 */
export function buildShopifyNoteAttributes(
  tracking: StoredTrackingContext | null | undefined,
  sessionId: string,
  purchaseEventId: string,
): { name: string; value: string }[] {
  const t = tracking ?? {}
  const pairs: [string, string | undefined][] = [
    ['checkout_session_id', sessionId],
    ['meta_purchase_event_id', purchaseEventId],
    ['meta_initiate_checkout_event_id', t.initiate_checkout_event_id],
    ...UTM_KEYS.map((k): [string, string | undefined] => [k, t[k]]),
    ['fbp', t.fbp],
    ['fbc', t.fbc],
    ['landing_site', t.landing_site],
    ['referrer', t.referrer],
  ]
  return pairs
    .filter((p): p is [string, string] => typeof p[1] === 'string' && p[1].length > 0)
    .map(([name, value]) => ({ name, value }))
}

export function purchaseEventIdForSession(sessionId: string): string {
  return `purchase_${sessionId}`
}
