import { beforeEach, describe, expect, it, vi } from 'vitest'

// In-memory payment_sessions row, with the conditional updates the claim relies on.
const db = vi.hoisted(() => ({ row: {} as any }))
const createShopifyOrder = vi.hoisted(() => vi.fn())
const debitGiftCard = vi.hoisted(() => vi.fn())
const sendEmail = vi.hoisted(() => vi.fn())

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    from: () => {
      let patch: any = null
      const filters: ((r: any) => boolean)[] = []
      const run = () => {
        const hit = filters.every(f => f(db.row))
        if (patch && hit) Object.assign(db.row, structuredClone(patch))
        return { data: hit ? [structuredClone(db.row)] : [], error: null }
      }
      const q: any = {
        select: () => q,
        update: (p: any) => { patch = p; return q },
        eq: (k: string, v: any) => { filters.push(r => r[k] === v); return q },
        is: (k: string, v: any) => { filters.push(r => (r[k] ?? null) === v); return q },
        single: async () => { const r = run(); return { data: r.data[0] ?? null, error: null } },
        then: (ok: any, ko: any) => Promise.resolve().then(run).then(ok, ko),
      }
      return q
    },
  }),
}))
vi.mock('next/server', async (orig) => ({ ...(await orig<any>()), after: () => {} }))
vi.mock('@/lib/shopify', () => ({ createShopifyOrder }))
vi.mock('@/lib/gift-cards', () => ({ debitGiftCard, generateGiftCardsForOrder: async () => [] }))
vi.mock('@/lib/coupons', () => ({ recordSessionDiscountUsage: async () => {} }))
vi.mock('@/lib/email', () => ({ sendOrderConfirmationEmail: sendEmail, sendAdminOrderNotification: async () => ({ success: true }) }))
vi.mock('@/lib/morning', () => ({ detectPaymentMethod: () => 'bit' }))
vi.mock('@/lib/morning-receipts', () => ({ issueSessionReceipt: async () => {}, paidReceiptAmount: () => 850 }))
vi.mock('@/lib/product-titles', () => ({ buildLocalizedReceiptItems: async () => [] }))
vi.mock('@/lib/meta-capi/events', () => ({ trackPurchaseForSession: async () => {} }))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/checkout/bit-callback/[status]/route'
import { CLAIM_TTL_MS } from '@/lib/shopify-order-claim'

const ORDER = '19107729244243'
const call = (status: string) =>
  GET(new NextRequest(`https://x.test/api/checkout/bit-callback/${status}?merchant_data=s1&index=527106`), {
    params: Promise.resolve({ status }),
  })

beforeEach(() => {
  vi.clearAllMocks()
  createShopifyOrder.mockImplementation(async () => {
    await new Promise(r => setTimeout(r, 30))
    return { id: Number(ORDER), name: '#1' }
  })
  debitGiftCard.mockResolvedValue({ balance: 0 })
  sendEmail.mockResolvedValue({ success: true })
  db.row = {
    id: 's1', shop: 'x.myshopify.com', status: 'pending_bit', order_id: null,
    cart: { items: [], total: 850, currency: 'ILS' },
    customer: { firstName: 'A', lastName: 'B', email: 'a@b.test' },
    raw_response: { bit_hf_initiated: true },
  }
})

describe('Bit callback → Shopify order', () => {
  it.each([null, '2503', '0'])('creates the order when order_id is %s', async (orderId) => {
    db.row.order_id = orderId
    await call('success')
    expect(createShopifyOrder).toHaveBeenCalledTimes(1)
    expect(db.row).toMatchObject({ status: 'paid', order_id: ORDER })
  })

  it('creates one order when the browser and the webhook arrive together', async () => {
    db.row.raw_response._gift_card = { code: 'GC', appliedAmount: 10 }
    await Promise.all([call('success'), call('notify'), call('success')])
    expect(createShopifyOrder).toHaveBeenCalledTimes(1)
    expect(debitGiftCard).toHaveBeenCalledTimes(1)
    expect(db.row).toMatchObject({ status: 'paid', order_id: ORDER })
  })

  it('records whether the confirmation email went out', async () => {
    await call('success')
    expect(db.row.raw_response._confirmation_email.status).toBe('sent')
  })

  it('keeps the order when the email fails, and records the failure', async () => {
    sendEmail.mockResolvedValue({ success: false, error: { message: 'bounced' } })
    await call('success')
    expect(db.row).toMatchObject({
      status: 'paid', order_id: ORDER,
      raw_response: { _confirmation_email: { status: 'failed', error: 'bounced' } },
    })
  })

  it('does nothing when the order already exists', async () => {
    Object.assign(db.row, { status: 'paid', order_id: ORDER })
    await call('notify')
    expect(createShopifyOrder).not.toHaveBeenCalled()
  })

  it('retries after a Shopify failure without debiting the gift card again', async () => {
    db.row.raw_response._gift_card = { code: 'GC', appliedAmount: 10 }
    createShopifyOrder.mockRejectedValueOnce(new Error('Shopify 500'))
    await call('success')
    expect(db.row).toMatchObject({ status: 'paid', order_id: null })
    await call('notify')
    expect(createShopifyOrder).toHaveBeenCalledTimes(2)
    expect(debitGiftCard).toHaveBeenCalledTimes(1)
    expect(db.row.order_id).toBe(ORDER)
  })

  it('takes over a claim whose owner died', async () => {
    db.row.order_id = `creating:${Date.now() - CLAIM_TTL_MS - 1}:dead`
    await call('success')
    expect(db.row.order_id).toBe(ORDER)
  })
})
