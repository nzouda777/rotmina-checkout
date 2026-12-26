import { beforeEach, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => {
  process.env.RESEND_API_KEY = 'k' // lib/email reads it when it loads
  return { send: vi.fn(), session: {} as any }
})
vi.mock('resend', () => ({ Resend: class { emails = { send: m.send } } }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => { const q: any = { select: () => q, eq: () => q, single: async () => ({ data: m.session, error: null }) }; return q },
  }),
}))

import { alertIfPaidWithoutOrder, alertOrderFailure, sendOrderAlert } from '@/lib/order-alerts'
import { sendOrderConfirmationEmail } from '@/lib/email'
import { createShopifyOrder } from '@/lib/shopify'

const settle = () => new Promise(r => setTimeout(r, 20))
const mail = (i = 0) => m.send.mock.calls[i][0]

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RESEND_API_KEY', 'k'); vi.stubEnv('SUPABASE_URL', 'https://db.test'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k')
  m.send.mockResolvedValue({ data: { id: '1' }, error: null })
  m.session = {
    status: 'paid', order_id: '2503', amount: 850, currency: 'ILS', tranzila_transaction_id: '527106',
    customer: { firstName: 'A', lastName: 'B', email: 'a@b.test' }, cart: { total: 850, currency: 'ILS', items: [] },
  }
})

it('emails the step, the order and the trace, without card data', async () => {
  await sendOrderAlert({
    step: 'payment', sessionId: 's1', source: 'callback', error: new Error('Declined 036'),
    details: { Response: '036', ccno: '4580000000001234', TranzilaTK: 'secret-token' },
  })
  expect(mail().to).toEqual(['nzoudarodrigue@gmail.com'])
  expect(mail().subject).toContain('Paiement')
  for (const part of ['Declined 036', 's1', '850 ILS', '527106', 'order-alerts.test.ts', '036']) expect(mail().text).toContain(part)
  expect(mail().text).not.toContain('4580000000001234')
  expect(mail().text).not.toContain('secret-token')
})

it('uses one key per failure, so Resend drops repeats', async () => {
  const failure = { step: 'receipt', sessionId: 's1', source: 'x' } as const
  await sendOrderAlert({ ...failure, error: new Error('a') })
  await sendOrderAlert({ ...failure, error: new Error('a') })
  await sendOrderAlert({ ...failure, error: new Error('b') })
  const keys = m.send.mock.calls.map(c => c[1].idempotencyKey)
  expect(keys[0]).toBe(keys[1])
  expect(keys[2]).not.toBe(keys[0])
})

it('never throws into the checkout when the alert itself fails', async () => {
  m.send.mockRejectedValue(new Error('Resend down'))
  expect(() => alertOrderFailure({ step: 'payment', sessionId: 's1', source: 'x', error: 'boom' })).not.toThrow()
  await settle()
})

it('reports a paid session with a placeholder instead of an order, once', async () => {
  await alertIfPaidWithoutOrder('lost', 'bit-callback')
  await alertIfPaidWithoutOrder('lost', 'bit-callback')
  expect(m.send).toHaveBeenCalledTimes(1)
  expect(mail().text).toContain('2503')
  m.session.order_id = '19142225756243'
  await alertIfPaidWithoutOrder('fine', 'bit-callback')
  expect(m.send).toHaveBeenCalledTimes(1)
})

it('reports a Shopify failure and still throws', async () => {
  await expect(createShopifyOrder({ session: { id: 's2' }, customer: {}, transactionId: '1' } as any)).rejects.toThrow()
  await settle()
  expect(mail().subject).toContain('commande Shopify')
})

it('reports a confirmation email that Resend refuses', async () => {
  m.send.mockResolvedValueOnce({ data: null, error: { name: 'validation_error', message: 'bad address' } })
  const result = await sendOrderConfirmationEmail({
    sessionId: 's3', toEmail: 'x', orderName: '#1', customerName: 'A', items: [], subtotal: 0, shipping: 0, tax: 0, total: 0,
    currency: 'ILS', shippingAddress: { address: '', city: '', postalCode: '', country: '' },
  })
  expect(result.success).toBe(false)
  await settle()
  expect(mail(1).subject).toContain('Email de confirmation')
  expect(mail(1).text).toContain('bad address')
})
