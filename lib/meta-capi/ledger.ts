// Idempotency ledger for CAPI events: a payment callback can arrive several
// times (Tranzila retries, the browser self-triggering the callback, 3DS +
// polling...), and every one of them must not produce another Purchase.
//
// The ledger records one row per dedupe key. claim() is atomic: only one
// caller wins and sends; the others get 'duplicate'.

import { logMeta, sendMetaEvent, type SendOptions } from './send'
import type { SendMetaEventInput, SendMetaEventResult } from './types'

export type LedgerStatus = 'pending' | 'sent' | 'failed'

export interface LedgerRow {
  event_id: string
  status: LedgerStatus
  claimed_at: string
}

export interface ClaimInput {
  dedupeKey: string
  eventId: string
  eventName: string
  sessionId?: string
}

export type ClaimResult =
  | { outcome: 'claimed'; eventId: string }
  | { outcome: 'duplicate'; eventId: string; status: LedgerStatus }
  /** The ledger itself could not be reached (e.g. migration not applied). */
  | { outcome: 'unavailable'; eventId: string }

export interface CompleteInput {
  ok: boolean
  attempts: number
  fbtraceId?: string
  error?: string
  userDataKeys?: string[]
  testMode?: boolean
}

export interface EventLedger {
  claim(input: ClaimInput): Promise<ClaimResult>
  complete(dedupeKey: string, result: CompleteInput): Promise<void>
}

/** A claim stuck in 'pending' this long is considered dead (crashed lambda). */
export const STALE_PENDING_MS = 5 * 60 * 1000

/**
 * Whether an existing row may be taken over: 'sent' never, 'failed' always,
 * 'pending' only once stale.
 */
export function canReclaim(row: Pick<LedgerRow, 'status' | 'claimed_at'>, now: number = Date.now()): boolean {
  if (row.status === 'sent') return false
  if (row.status === 'failed') return true
  const claimedAt = Date.parse(row.claimed_at)
  return Number.isFinite(claimedAt) ? now - claimedAt > STALE_PENDING_MS : true
}

/** In-memory ledger: used by the tests, and as a reference for the semantics. */
export class MemoryLedger implements EventLedger {
  readonly rows = new Map<string, LedgerRow & { attempts: number; fbtrace_id?: string; last_error?: string }>()
  constructor(private readonly now: () => number = Date.now) {}

  async claim({ dedupeKey, eventId }: ClaimInput): Promise<ClaimResult> {
    const existing = this.rows.get(dedupeKey)
    const claimedAt = new Date(this.now()).toISOString()
    if (!existing) {
      this.rows.set(dedupeKey, { event_id: eventId, status: 'pending', claimed_at: claimedAt, attempts: 0 })
      return { outcome: 'claimed', eventId }
    }
    if (!canReclaim(existing, this.now())) {
      return { outcome: 'duplicate', eventId: existing.event_id, status: existing.status }
    }
    existing.status = 'pending'
    existing.claimed_at = claimedAt
    return { outcome: 'claimed', eventId: existing.event_id }
  }

  async complete(dedupeKey: string, result: CompleteInput): Promise<void> {
    const row = this.rows.get(dedupeKey)
    if (!row) return
    row.status = result.ok ? 'sent' : 'failed'
    row.attempts += result.attempts
    row.fbtrace_id = result.fbtraceId
    row.last_error = result.error
  }
}

export interface SendOnceInput {
  ledger: EventLedger
  dedupeKey: string
  sessionId?: string
  /** Builds the event once the claim is won, with the event_id the ledger holds. */
  buildEvent: (eventId: string) => SendMetaEventInput | Promise<SendMetaEventInput>
  /** Proposed event_id; an existing ledger row's event_id wins over it. */
  eventId: string
  eventName: SendMetaEventInput['eventName']
  /**
   * When the ledger is unreachable: send anyway (true — the event_id is
   * deterministic, so Meta's own deduplication still protects us) or skip.
   */
  sendWhenLedgerUnavailable: boolean
  /**
   * event_id to use when the ledger is unreachable. Must be deterministic for
   * the dedupe key (e.g. derived from the session id) so a retry reuses it.
   */
  fallbackEventId?: string
  sendOptions?: SendOptions
}

export interface SendOnceResult {
  eventId: string
  sent: boolean
  duplicate: boolean
  result?: SendMetaEventResult
}

/** Claim → send → record. Never throws. */
export async function sendMetaEventOnce(input: SendOnceInput): Promise<SendOnceResult> {
  const { ledger, dedupeKey } = input
  let claim: ClaimResult
  try {
    claim = await input.ledger.claim({
      dedupeKey,
      eventId: input.eventId,
      eventName: input.eventName,
      sessionId: input.sessionId,
    })
  } catch (err) {
    logMeta('error', 'ledger claim threw', { dedupe_key: dedupeKey, error: err instanceof Error ? err.message : String(err) })
    claim = { outcome: 'unavailable', eventId: input.eventId }
  }
  if (claim.outcome === 'unavailable' && input.fallbackEventId) {
    claim = { outcome: 'unavailable', eventId: input.fallbackEventId }
  }

  if (claim.outcome === 'duplicate') {
    logMeta('info', 'event already handled, not sent again', { dedupe_key: dedupeKey, event_id: claim.eventId, ledger_status: claim.status })
    return { eventId: claim.eventId, sent: false, duplicate: true }
  }
  if (claim.outcome === 'unavailable' && !input.sendWhenLedgerUnavailable) {
    logMeta('warn', 'ledger unavailable, event skipped', { dedupe_key: dedupeKey, event_id: claim.eventId })
    return { eventId: claim.eventId, sent: false, duplicate: false }
  }

  let result: SendMetaEventResult
  try {
    result = await sendMetaEvent(await input.buildEvent(claim.eventId), input.sendOptions)
  } catch (err) {
    result = { ok: false, attempts: 0, error: err instanceof Error ? err.message : String(err) }
    logMeta('error', 'event build/send threw', { dedupe_key: dedupeKey, event_id: claim.eventId, error: result.error })
  }

  if (claim.outcome === 'claimed') {
    try {
      // A skipped send (integration not configured) is released as 'failed' so
      // it can be sent once the configuration is in place.
      await ledger.complete(dedupeKey, {
        ok: result.ok,
        attempts: result.attempts,
        fbtraceId: result.fbtraceId,
        userDataKeys: result.userDataKeys,
        testMode: result.testMode,
        error: result.ok ? undefined : (result.skipped ? 'not_configured' : result.error),
      })
    } catch (err) {
      logMeta('error', 'ledger complete threw', { dedupe_key: dedupeKey, error: err instanceof Error ? err.message : String(err) })
    }
  }

  return { eventId: claim.eventId, sent: result.ok, duplicate: false, result }
}
