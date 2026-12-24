import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backoffDelay, getMetaCapiConfig, sendMetaEvent, type MetaCapiConfig } from '@/lib/meta-capi/send'
import type { SendMetaEventInput } from '@/lib/meta-capi/types'

const config: MetaCapiConfig = { pixelId: '1234567890', accessToken: 'SECRET_TOKEN', graphApiVersion: 'v21.0' }

const input: SendMetaEventInput = {
  eventName: 'Purchase',
  eventId: 'purchase_abc',
  eventTime: 1_733_400_000,
  user: { email: 'jane@example.com', firstName: 'Jane', clientIpAddress: '203.0.113.1' },
  customData: {
    value: 100,
    currency: 'ILS',
    content_ids: ['42'],
    content_type: 'product',
    contents: [{ id: '42', quantity: 1, item_price: 100 }],
    num_items: 1,
    order_id: 'abc',
  },
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const noSleep = (_ms: number) => Promise.resolve()
let logs: string[] = []

beforeEach(() => {
  logs = []
  for (const m of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
  }
})
afterEach(() => vi.restoreAllMocks())

describe('sendMetaEvent', () => {
  it('posts to /<pixel>/events with the token in the body and returns fbtrace_id', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { events_received: 1, fbtrace_id: 'TRACE1' }))
    const res = await sendMetaEvent(input, { config, fetchImpl, sleep: noSleep })

    expect(res).toMatchObject({ ok: true, attempts: 1, fbtraceId: 'TRACE1', eventsReceived: 1 })
    expect(res.userDataKeys).toEqual(['em', 'fn', 'client_ip_address'])
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://graph.facebook.com/v21.0/1234567890/events')
    expect(url).not.toContain('SECRET_TOKEN')
    const body = JSON.parse(String(init.body))
    expect(body.access_token).toBe('SECRET_TOKEN')
    expect(body.test_event_code).toBeUndefined()
    expect(body.data[0]).toMatchObject({ event_name: 'Purchase', event_id: 'purchase_abc', action_source: 'website', event_time: 1_733_400_000 })
    expect(body.data[0].user_data.em[0]).toMatch(/^[a-f0-9]{64}$/)
  })

  it('adds test_event_code when configured', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, { events_received: 1 }))
    await sendMetaEvent(input, { config: { ...config, testEventCode: 'TEST123' }, fetchImpl, sleep: noSleep })
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(body.test_event_code).toBe('TEST123')
  })

  it('retries on 5xx with backoff, then succeeds', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, { error: { message: 'oops', fbtrace_id: 'T1' } }))
      .mockResolvedValueOnce(jsonResponse(503, {}))
      .mockResolvedValueOnce(jsonResponse(200, { events_received: 1, fbtrace_id: 'T3' }))
    const sleep = vi.fn(noSleep)
    const res = await sendMetaEvent(input, { config, fetchImpl, sleep, baseDelayMs: 100, random: () => 0 })

    expect(res).toMatchObject({ ok: true, attempts: 3, fbtraceId: 'T3' })
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([100, 200])
  })

  it('does not retry on 4xx', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(400, { error: { type: 'OAuthException', message: 'Invalid parameter', fbtrace_id: 'T4' } }))
    const res = await sendMetaEvent(input, { config, fetchImpl, sleep: noSleep })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(res).toMatchObject({ ok: false, status: 400, attempts: 1, fbtraceId: 'T4' })
  })

  it('retries on network errors and gives up after maxAttempts', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    const res = await sendMetaEvent(input, { config, fetchImpl, sleep: noSleep, maxAttempts: 3 })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(res.ok).toBe(false)
    expect(res.error).toContain('network error')
  })

  it('aborts a hanging request after the timeout and retries', async () => {
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => {
      if (fetchImpl.mock.calls.length === 1) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
        })
      }
      return Promise.resolve(jsonResponse(200, { events_received: 1 }))
    })
    const res = await sendMetaEvent(input, { config, fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep, timeoutMs: 20 })
    expect(res).toMatchObject({ ok: true, attempts: 2 })
    expect(logs.some((l) => l.includes('timeout after 20ms'))).toBe(true)
  })

  it('never throws and skips when not configured', async () => {
    const fetchImpl = vi.fn()
    const res = await sendMetaEvent(input, { config: null, fetchImpl })
    expect(res).toMatchObject({ ok: false, skipped: true, attempts: 0 })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('never logs personal data or the token', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, {}))
      .mockResolvedValueOnce(jsonResponse(200, { events_received: 1, fbtrace_id: 'T' }))
    await sendMetaEvent(input, { config, fetchImpl, sleep: noSleep })
    const all = logs.join('\n')
    expect(all).toContain('purchase_abc')
    expect(all).not.toContain('SECRET_TOKEN')
    expect(all).not.toContain('jane@example.com')
    expect(all).not.toContain('203.0.113.1')
    expect(all.toLowerCase()).not.toContain('jane')
  })

  it('clamps attempts to 5', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(502, {}))
    const res = await sendMetaEvent(input, { config, fetchImpl, sleep: noSleep, maxAttempts: 50 })
    expect(fetchImpl).toHaveBeenCalledTimes(5)
    expect(res.attempts).toBe(5)
  })
})

describe('backoffDelay', () => {
  it('doubles each attempt', () => {
    expect([1, 2, 3, 4].map((a) => backoffDelay(a, 400, () => 0))).toEqual([400, 800, 1600, 3200])
  })
})

describe('getMetaCapiConfig', () => {
  it('requires both pixel id and token, defaults the Graph version', () => {
    expect(getMetaCapiConfig({ NEXT_PUBLIC_META_PIXEL_ID: '1' } as unknown as NodeJS.ProcessEnv)).toBeNull()
    expect(getMetaCapiConfig({ NEXT_PUBLIC_META_PIXEL_ID: '1', META_CAPI_ACCESS_TOKEN: 't', META_GRAPH_API_VERSION: '22.0' } as unknown as NodeJS.ProcessEnv)).toEqual({
      pixelId: '1',
      accessToken: 't',
      graphApiVersion: 'v22.0',
      testEventCode: undefined,
    })
  })
})
