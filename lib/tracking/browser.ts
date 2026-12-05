'use client'

// Browser side of the tracking context: reads what the storefront passed on
// the redirect URL, fills the gaps (fbp / fbc), persists it in first-party
// cookies of this app for the whole checkout, and queues Pixel calls until the
// Pixel is initialised.

import {
  generateFbp,
  isValidFbc,
  isValidFbp,
  readTrackingFromSearchParams,
  resolveFbc,
  UTM_KEYS,
  type BrowserTrackingContext,
} from './context'

const CONTEXT_COOKIE = 'rotmina_trk'
const EXTERNAL_ID_COOKIE = 'rotmina_eid'
const NINETY_DAYS = 90 * 24 * 60 * 60

function readCookie(name: string): string | undefined {
  if (typeof document === 'undefined') return undefined
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`))
  return match ? decodeURIComponent(match.slice(name.length + 1)) : undefined
}

function writeCookie(name: string, value: string, maxAgeSeconds: number): void {
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${maxAgeSeconds}; Path=/; SameSite=Lax${secure}`
}

let cached: BrowserTrackingContext | null = null

/**
 * Resolve the tracking context once per page load. URL params (fresh from the
 * storefront) win over the stored cookie; anything still missing is generated.
 * Must run before the Pixel script loads so the Pixel reuses our _fbp/_fbc.
 */
export function ensureTrackingContext(): BrowserTrackingContext {
  if (cached) return cached
  const fromUrl = readTrackingFromSearchParams(new URLSearchParams(window.location.search))

  let stored: Partial<BrowserTrackingContext> = {}
  try {
    stored = JSON.parse(readCookie(CONTEXT_COOKIE) ?? '{}') as Partial<BrowserTrackingContext>
  } catch {
    stored = {}
  }

  const now = Date.now()
  const fbp = [fromUrl.fbp, readCookie('_fbp'), stored.fbp].find(isValidFbp) ?? generateFbp(now)
  const existingFbc = [fromUrl.fbc, readCookie('_fbc'), stored.fbc].find(isValidFbc)
  const fbc = resolveFbc(existingFbc, fromUrl.fbclid, now)

  let externalId = readCookie(EXTERNAL_ID_COOKIE)
  if (!externalId || !/^[0-9a-f-]{36}$/i.test(externalId)) externalId = crypto.randomUUID()

  const ctx: BrowserTrackingContext = { fbp, ...(fbc ? { fbc } : {}), external_id: externalId }
  for (const key of UTM_KEYS) {
    const v = fromUrl[key] ?? stored[key]
    if (v) ctx[key] = v
  }
  const landing = fromUrl.landing_site ?? stored.landing_site
  if (landing) ctx.landing_site = landing
  const referrer = fromUrl.referrer ?? stored.referrer
  if (referrer) ctx.referrer = referrer

  // Pixel cookies on this domain: the Pixel reads them instead of minting its
  // own, so browser and server events carry the same identifiers.
  writeCookie('_fbp', fbp, NINETY_DAYS)
  if (fbc) writeCookie('_fbc', fbc, NINETY_DAYS)
  writeCookie(EXTERNAL_ID_COOKIE, externalId, 365 * 24 * 60 * 60)
  writeCookie(CONTEXT_COOKIE, JSON.stringify(ctx), 7 * 24 * 60 * 60)

  cached = ctx
  return ctx
}

// ── Pixel queue ───────────────────────────────────────────────────────────────

type FbqArgs = [command: string, ...args: unknown[]]
type Fbq = (...args: FbqArgs) => void

declare global {
  interface Window {
    fbq?: Fbq
    __rotminaPixelReady?: boolean
    __rotminaPixelQueue?: FbqArgs[]
  }
}

/** Calls made before the Pixel is initialised are queued, then flushed in order. */
export function pixelCall(...args: FbqArgs): void {
  if (typeof window === 'undefined' || !process.env.NEXT_PUBLIC_META_PIXEL_ID) return
  if (window.__rotminaPixelReady && window.fbq) {
    window.fbq(...args)
    return
  }
  ;(window.__rotminaPixelQueue ??= []).push(args)
}

/** sessionStorage guard so a refresh never fires the same browser event twice. */
export function oncePerTab(key: string): boolean {
  try {
    if (sessionStorage.getItem(key)) return false
    sessionStorage.setItem(key, '1')
    return true
  } catch {
    return true
  }
}

export function releaseOncePerTab(key: string): void {
  try {
    sessionStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}
