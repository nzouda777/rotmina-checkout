import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  createShopifyOrder: vi.fn(), shopifyGraphql: vi.fn(), sendEmail: vi.fn(), issueReceipt: vi.fn(),
  debitGiftCard: vi.fn(), generateGiftCards: vi.fn(),
}))
vi.mock('@/lib/shopify', () => ({ createShopifyOrder: m.createShopifyOrder }))
vi.mock('@/lib/shopify-discounts', () => ({ shopifyGraphql: m.shopifyGraphql }))
vi.mock('@/lib/email', () => ({ sendOrderConfirmationEmail: m.sendEmail, sendAdminOrderNotification: async () => ({ success: true }) }))
vi.mock('@/lib/coupons', () => ({ recordSessionDiscountUsage: async () => {} }))
vi.mock('@/lib/morning', () => ({ detectPaymentMethod: () => 'bit' }))
vi.mock('@/lib/morning-receipts', () => ({
  buildReceiptParamsFromSession: async () => ({}), isTestSession: () => false, issueSessionReceipt: m.issueReceipt,
}))
vi.mock('@/lib/gift-cards', () => ({
  debitGiftCard: m.debitGiftCard, generateGiftCardsForOrder: m.generateGiftCards,
  separateGiftCardItems: (items: any[]) => ({ giftCardItems: items.filter(i => i.gift), regularItems: items.filter(i => !i.gift) }),
}))

import { listRecoverableOrders, recoverOrder } from '@/lib/order-recovery'

const ORDER = '19142225756243'
const OLD = '2026-10-24T05:00:00.000Z'
let row: any
let giftCards: any[]
let usedRefs: any[]
let shopifyOrders: any[]

/** One payment_sessions row, enough of PostgREST for the recovery code. */
const supabase = {
  from: (table: string) => {
    let patch: any = null
    let byRef = false
    const filters: ((r: any) => boolean)[] = []
    const run = () => {
      if (table === 'gift_cards') return { data: giftCards, error: null }
      if (byRef) return { data: usedRefs, error: null }
      const hit = filters.every(f => f(row))
      if (patch && hit) row = { ...row, ...structuredClone(patch) }
      return { data: hit ? [structuredClone(row)] : [], error: null }
    }
    const q: any = {
      select: () => q, order: () => q, limit: () => q, neq: () => q,
      in: (k: string, v: any[]) => { filters.push(r => v.includes(r[k])); return q },
      update: (p: any) => { patch = p; return q },
      eq: (k: string, v: any) => { if (k === 'tranzila_transaction_id') byRef = true; else filters.push(r => r[k] === v); return q },
      is: (k: string, v: any) => { filters.push(r => (r[k] ?? null) === v); return q },
      like: (k: string, v: string) => { filters.push(r => String(r[k] ?? '').startsWith(v.replace('%', ''))); return q },
      or: (f: string) => {
        if (f.includes('_confirmation_email')) filters.push(r => [undefined, 'failed'].includes(r.raw_response?._confirmation_email?.status))
        return q
      },
      single: async () => ({ data: run().data[0] ?? null, error: null }),
      then: (ok: any, ko: any) => Promise.resolve().then(run).then(ok, ko),
    }
    return q
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  giftCards = []; usedRefs = []; shopifyOrders = []
  row = {
    id: 's1', shop: 'x.myshopify.com', status: 'paid', order_id: '2503', created_at: OLD, updated_at: OLD,
    amount: 850, tranzila_transaction_id: '527106', morning_status: 'failed',
    cart: { items: [{ title: 'Blouse', quantity: 1, price: 850 }], total: 850, currency: 'ILS' },
    customer: { firstName: 'A', lastName: 'B', email: 'a@b.test' },
    raw_response: { bit_hf_initiated: true, bit_callback_status: 'success' },
  }
  m.createShopifyOrder.mockImplementation(async () => {
    await new Promise(r => setTimeout(r, 20))
    return { id: Number(ORDER), name: '#1093', order_status_url: 'https://x.test/status' }
  })
  m.shopifyGraphql.mockImplementation(async (query: string) => query.includes('orders(')
    ? { orders: { nodes: shopifyOrders, pageInfo: { hasNextPage: false } } }
    : { order: { name: '#1093', cancelledAt: null } })
  m.sendEmail.mockResolvedValue({ success: true })
  m.issueReceipt.mockImplementation(async () => { row.morning_status = 'sent'; return { success: true } })
})

describe('Bit order recovery', () => {
  it('creates the order, then sends the email and the receipt', async () => {
    const result = await recoverOrder(supabase, 's1')
    expect(result).toMatchObject({ success: true, orderName: '#1093', row: { order: 'done', emailStatus: 'done', receipt: 'done' } })
    expect(row.order_id).toBe(ORDER)
    expect(m.sendEmail.mock.calls[0][0]).toMatchObject({ toEmail: 'a@b.test', orderName: '#1093' })
    expect((await listRecoverableOrders(supabase)).incomplete).toHaveLength(0)
  })

  it('only sends what is missing when the order already exists', async () => {
    row.order_id = ORDER
    await recoverOrder(supabase, 's1')
    expect(m.createShopifyOrder).not.toHaveBeenCalled()
    expect(m.sendEmail).toHaveBeenCalledTimes(1)
    expect(m.issueReceipt).toHaveBeenCalledTimes(1)
  })

  it('links an order that already carries this payment reference', async () => {
    shopifyOrders = [
      { id: 'gid://shopify/Order/11111111111111', name: '#1', note: 'Tranzila Ref: 5271069' },
      { id: `gid://shopify/Order/${ORDER}`, name: '#1093', note: 'Tranzila Ref: 527106 | Phone: 1' },
    ]
    await recoverOrder(supabase, 's1')
    expect(m.createShopifyOrder).not.toHaveBeenCalled()
    expect(row.order_id).toBe(ORDER)
  })

  it('does everything once when clicked twice', async () => {
    await Promise.allSettled([recoverOrder(supabase, 's1'), recoverOrder(supabase, 's1')])
    expect(m.createShopifyOrder).toHaveBeenCalledTimes(1)
    expect(m.sendEmail).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when Shopify refuses the order, and can be retried', async () => {
    m.createShopifyOrder.mockRejectedValueOnce(new Error('Shopify 500'))
    const failed = await recoverOrder(supabase, 's1')
    expect(failed).toMatchObject({ success: false, errors: [{ step: 'order' }] })
    expect(m.sendEmail).not.toHaveBeenCalled()
    expect(m.issueReceipt).not.toHaveBeenCalled()
    expect((await listRecoverableOrders(supabase)).incomplete).toHaveLength(1)
    expect((await recoverOrder(supabase, 's1')).success).toBe(true)
  })

  it('still sends the receipt when the email fails, and retries only the email', async () => {
    m.sendEmail.mockResolvedValueOnce({ success: false, error: 'bounced' })
    expect(await recoverOrder(supabase, 's1')).toMatchObject({ success: false, errors: [{ step: 'email', message: 'bounced' }] })
    expect((await recoverOrder(supabase, 's1')).success).toBe(true)
    expect(m.createShopifyOrder).toHaveBeenCalledTimes(1)
    expect(m.issueReceipt).toHaveBeenCalledTimes(1)
  })

  it('sends nothing for a cancelled order', async () => {
    row.order_id = ORDER
    m.shopifyGraphql.mockResolvedValue({ order: { name: '#1093', cancelledAt: OLD } })
    expect((await recoverOrder(supabase, 's1')).errors[0].message).toContain('cancelled')
    expect(m.sendEmail).not.toHaveBeenCalled()
  })

  it('issues the gift cards bought in the order', async () => {
    row.cart.items = [{ title: 'Gift', quantity: 1, price: 850, gift: true }]
    m.generateGiftCards.mockResolvedValue([{ code: 'X' }])
    expect((await recoverOrder(supabase, 's1')).success).toBe(true)
    expect(m.generateGiftCards).toHaveBeenCalledTimes(1)
  })

  describe('payment never confirmed by Tranzila', () => {
    beforeEach(() => {
      Object.assign(row, { status: 'pending_bit', tranzila_transaction_id: null, morning_status: null, raw_response: { bit_hf_initiated: true } })
    })

    it.each([undefined, '', 'x'])('refuses without a transaction number (%s)', async (ref) => {
      await expect(recoverOrder(supabase, 's1', ref)).rejects.toThrow('Tranzila')
      expect(row.status).toBe('pending_bit')
      expect(m.createShopifyOrder).not.toHaveBeenCalled()
    })

    it('refuses a number already used by another order', async () => {
      usedRefs = [{ id: 's2' }]
      await expect(recoverOrder(supabase, 's1', '527106')).rejects.toThrow('another order')
      expect(row.status).toBe('pending_bit')
    })

    it('refuses while the customer may still be paying', async () => {
      row.updated_at = new Date().toISOString()
      await expect(recoverOrder(supabase, 's1', '600123')).rejects.toThrow('in progress')
    })

    it('marks it paid, debits the gift card and completes the order', async () => {
      row.raw_response._gift_card = { code: 'GC', appliedAmount: 10 }
      expect((await recoverOrder(supabase, 's1', '600123')).success).toBe(true)
      expect(row).toMatchObject({ status: 'paid', tranzila_transaction_id: '600123', order_id: ORDER })
      expect(m.debitGiftCard).toHaveBeenCalledTimes(1)
    })
  })
})
