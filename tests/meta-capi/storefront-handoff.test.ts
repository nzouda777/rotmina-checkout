import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isValidFbp, readTrackingFromSearchParams, resolveFbc, trackingContextSchema } from '@/lib/tracking/context'
import { buildUserInput, type TrackedSession } from '@/lib/meta-capi/events'
import { buildUserData } from '@/lib/meta-capi/send'

// Runs the real storefront code (snippet + checkout button), so a change there
// that drops the ad click fails here.
const read = (name: string) => readFileSync(new URL(`../../public/${name}`, import.meta.url), 'utf8')

function storefrontRedirect(search: string, cookie = ''): URL {
  const store = new Map<string, string>()
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  }
  const window = { location: { search, pathname: '/', host: 'rotmina.com' } }
  const document = { referrer: '', cookie }

  const snippet = read('shopify-attribution-snippet.liquid').match(/<script>([\s\S]*?)<\/script>/)![1]
  new Function('window', 'document', 'localStorage', snippet)(window, document, localStorage)

  const button = read('shopify-checkout-button.liquid')
  const start = button.indexOf('var TRACKING_KEYS')
  const end = button.indexOf('// ── Main flow')
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const url = new Function(
    'document',
    'localStorage',
    `${button.slice(start, end)}; return appendTracking('https://checkout.test/checkout/x?language=he', collectTracking({}))`,
  )(document, localStorage) as string
  return new URL(url)
}

function capiUserData(url: URL) {
  const t = readTrackingFromSearchParams(url.searchParams)
  const context = trackingContextSchema.parse({ fbp: t.fbp, fbc: resolveFbc(t.fbc, t.fbclid) })
  return buildUserData(buildUserInput({ id: 'x', status: 'pending', cart: null, customer: null, tracking: context } as TrackedSession))
}

describe('ad click: storefront → checkout → InitiateCheckout user_data', () => {
  it('carries ?fbclid=TEST_123 into fbc', () => {
    expect(capiUserData(storefrontRedirect('?fbclid=TEST_123')).fbc).toMatch(/^fb\.1\.\d{13}\.TEST_123$/)
  })

  it('does not truncate a long fbclid', () => {
    const id = 'Iw' + 'a'.repeat(300)
    expect(capiUserData(storefrontRedirect(`?fbclid=${id}`)).fbc?.endsWith(`.${id}`)).toBe(true)
  })

  it("reuses the storefront's _fbc and _fbp cookies unchanged, appendix included", () => {
    const fbc = 'fb.1.1733400000000.TEST_123.AQQBAQAB'
    const fbp = 'fb.1.1733400000000.1234567890.AQQBAQAB'
    const data = capiUserData(storefrontRedirect('?fbclid=TEST_123', `_fbc=${fbc}; _fbp=${fbp}`))
    expect(data).toMatchObject({ fbc, fbp })
  })

  it('replaces an old _fbc when there is a new click', () => {
    expect(resolveFbc('fb.1.1733400000000.OLD.AQQBAQAB', 'NEW', 1_733_500_000_000)).toBe('fb.1.1733500000000.NEW')
  })

  it('still rejects malformed fbp', () => {
    expect(isValidFbp('fb.1.1733400000000.123.bad value')).toBe(false)
  })
})
