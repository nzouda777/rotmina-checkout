import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canReclaim, MemoryLedger, sendMetaEventOnce, STALE_PENDING_MS, type EventLedger } from '@/lib/meta-capi/ledger'
import type { MetaCapiConfig } from '@/lib/meta-capi/send'
import type { SendMetaEventInput } from '@/lib/meta-capi/types'

const config: MetaCapiConfig = { pixelId: '1', accessToken: 't', graphApiVersion: 'v21.0' }
const event = (eventId: string): SendMetaEventInput => ({
  eventName: 'Purchase',
  eventId,
  user: {},
  customData: { value: 1, currency: 'ILS', content_ids: [], content_type: 'product', contents: [], num_items: 0 },
})

function okFetch() {
  return vi.fn(async () => new Response(JSON.stringify({ events_received: 1, fbtrace_id: 'T' }), { status: 200 }))
}

beforeEach(() => {
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

function once(ledger: EventLedger, fetchImpl: ReturnType<typeof okFetch>, eventId = 'purchase_s1') {
  return sendMetaEventOnce({
    ledger,
    dedupeKey: eventId,
    eventId,
    eventName: 'Purchase',
    sendWhenLedgerUnavailable: true,
    buildEvent: event,
    sendOptions: { config, fetchImpl, sleep: () => Promise.resolve() },
  })
}

describe('sendMetaEventOnce', () => {
  it('sends a Purchase only once across repeated webhooks', async () => {
    const ledger = new MemoryLedger()
    const fetchImpl = okFetch()
    const first = await once(ledger, fetchImpl)
    const second = await once(ledger, fetchImpl)
    const third = await once(ledger, fetchImpl)

    expect(first).toMatchObject({ sent: true, duplicate: false, eventId: 'purchase_s1' })
    expect(second).toMatchObject({ sent: false, duplicate: true })
    expect(third).toMatchObject({ sent: false, duplicate: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(ledger.rows.get('purchase_s1')?.status).toBe('sent')
  })

  it('sends once when callbacks race concurrently', async () => {
    const ledger = new MemoryLedger()
    const fetchImpl = okFetch()
    const results = await Promise.all([once(ledger, fetchImpl), once(ledger, fetchImpl), once(ledger, fetchImpl)])
    expect(results.filter((r) => r.sent)).toHaveLength(1)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('a failed send can be retried by a later callback, with the same event_id', async () => {
    const ledger = new MemoryLedger()
    const failing = vi.fn(async () => new Response('{}', { status: 400 }))
    const first = await once(ledger, failing as unknown as ReturnType<typeof okFetch>)
    expect(first.sent).toBe(false)
    expect(ledger.rows.get('purchase_s1')?.status).toBe('failed')

    const fetchImpl = okFetch()
    const second = await once(ledger, fetchImpl)
    expect(second).toMatchObject({ sent: true, eventId: 'purchase_s1' })
    expect(ledger.rows.get('purchase_s1')?.status).toBe('sent')
  })

  it('reuses the event_id already recorded for the key', async () => {
    const ledger = new MemoryLedger()
    await ledger.claim({ dedupeKey: 'initiate_checkout:s1', eventId: 'uuid-1', eventName: 'InitiateCheckout' })
    await ledger.complete('initiate_checkout:s1', { ok: false, attempts: 1 })

    const fetchImpl = okFetch()
    const res = await sendMetaEventOnce({
      ledger,
      dedupeKey: 'initiate_checkout:s1',
      eventId: 'uuid-2',
      eventName: 'InitiateCheckout',
      sendWhenLedgerUnavailable: true,
      buildEvent: event,
      sendOptions: { config, fetchImpl, sleep: () => Promise.resolve() },
    })
    expect(res.eventId).toBe('uuid-1')
    const body = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body))
    expect(body.data[0].event_id).toBe('uuid-1')
  })

  it('a stale pending claim (crashed sender) can be taken over', async () => {
    let now = 1_000_000
    const ledger = new MemoryLedger(() => now)
    await ledger.claim({ dedupeKey: 'purchase_s1', eventId: 'purchase_s1', eventName: 'Purchase' })

    const fetchImpl = okFetch()
    expect(await once(ledger, fetchImpl)).toMatchObject({ duplicate: true })
    now += STALE_PENDING_MS + 1
    expect(await once(ledger, fetchImpl)).toMatchObject({ sent: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('falls back to a deterministic event_id when the ledger is unavailable', async () => {
    const broken: EventLedger = {
      claim: async ({ eventId }) => ({ outcome: 'unavailable', eventId }),
      complete: vi.fn(async () => {}),
    }
    const fetchImpl = okFetch()
    const res = await sendMetaEventOnce({
      ledger: broken,
      dedupeKey: 'initiate_checkout:s1',
      eventId: 'random-uuid',
      fallbackEventId: 'ic_s1',
      eventName: 'InitiateCheckout',
      sendWhenLedgerUnavailable: true,
      buildEvent: event,
      sendOptions: { config, fetchImpl, sleep: () => Promise.resolve() },
    })
    expect(res).toMatchObject({ sent: true, eventId: 'ic_s1' })
    expect(broken.complete).not.toHaveBeenCalled()
  })

  it('never throws, even if the ledger does', async () => {
    const throwing: EventLedger = {
      claim: async () => {
        throw new Error('db down')
      },
      complete: async () => {
        throw new Error('db down')
      },
    }
    const res = await sendMetaEventOnce({
      ledger: throwing,
      dedupeKey: 'purchase_s1',
      eventId: 'purchase_s1',
      eventName: 'Purchase',
      sendWhenLedgerUnavailable: false,
      buildEvent: event,
      sendOptions: { config, fetchImpl: okFetch(), sleep: () => Promise.resolve() },
    })
    expect(res).toMatchObject({ sent: false, duplicate: false })
  })
})

describe('canReclaim', () => {
  const now = Date.parse('2026-12-05T12:00:00Z')
  it('never reclaims a sent event', () => {
    expect(canReclaim({ status: 'sent', claimed_at: '2020-01-01T00:00:00Z' }, now)).toBe(false)
  })
  it('always reclaims a failed event', () => {
    expect(canReclaim({ status: 'failed', claimed_at: new Date(now).toISOString() }, now)).toBe(true)
  })
  it('reclaims pending only when stale', () => {
    expect(canReclaim({ status: 'pending', claimed_at: new Date(now - 1000).toISOString() }, now)).toBe(false)
    expect(canReclaim({ status: 'pending', claimed_at: new Date(now - STALE_PENDING_MS - 1).toISOString() }, now)).toBe(true)
  })
})
