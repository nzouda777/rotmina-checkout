import { afterEach, expect, it, vi } from 'vitest'
import { sendMorningReceipt } from '@/lib/morning'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

// Morning rejects a payment app without appType (2438) and "other" without subType.
it.each([
  ['bit', { type: 10, appType: 1 }],
  ['gift_card', { type: 11, subType: 4 }],
  ['card', { type: 3 }],
])('sends the Morning payment type of %s', async (paymentMethod, expected) => {
  vi.stubEnv('MORNING_API_KEY', 'k'); vi.stubEnv('MORNING_API_SECRET', 's')
  const fetchMock = vi.fn(async (_url: string, _init: any) => Response.json({ accessToken: 't', id: 'doc1' }))
  vi.stubGlobal('fetch', fetchMock)
  const result = await sendMorningReceipt({ customerEmail: 'a@b.test', customerName: 'A', amount: 850, paymentMethod })
  expect(result.success).toBe(true)
  const { payment } = JSON.parse(fetchMock.mock.calls.at(-1)![1].body)
  expect(payment).toEqual([{ ...expected, price: 850, currency: 'ILS', date: expect.any(String) }])
})
