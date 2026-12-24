// Supabase-backed ledger (table meta_capi_events, see scripts/013_meta_tracking.sql)
// and the service-role client used by the tracking code. Server-only.

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js'
import { canReclaim, type ClaimInput, type ClaimResult, type CompleteInput, type EventLedger, type LedgerRow } from './ledger'
import { logMeta } from './send'

const TABLE = 'meta_capi_events'

/** Cookie-less service-role client: usable from route handlers and from after(). */
export function createTrackingDbClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Supabase is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)')
  return createSupabaseClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export class SupabaseLedger implements EventLedger {
  constructor(private readonly db: SupabaseClient) {}

  async claim({ dedupeKey, eventId, eventName, sessionId }: ClaimInput): Promise<ClaimResult> {
    const claimedAt = new Date().toISOString()
    const { error: insertError } = await this.db.from(TABLE).insert({
      dedupe_key: dedupeKey,
      event_id: eventId,
      event_name: eventName,
      session_id: sessionId ?? null,
      status: 'pending',
      claimed_at: claimedAt,
    })
    if (!insertError) return { outcome: 'claimed', eventId }

    if (insertError.code !== '23505') {
      logMeta('error', 'ledger insert failed', { dedupe_key: dedupeKey, code: insertError.code, error: insertError.message })
      return { outcome: 'unavailable', eventId }
    }

    const { data: row, error: readError } = await this.db
      .from(TABLE)
      .select('event_id, status, claimed_at')
      .eq('dedupe_key', dedupeKey)
      .single<LedgerRow>()
    if (readError || !row) {
      logMeta('error', 'ledger read failed', { dedupe_key: dedupeKey, error: readError?.message })
      return { outcome: 'unavailable', eventId }
    }

    if (!canReclaim(row)) return { outcome: 'duplicate', eventId: row.event_id, status: row.status }

    // Optimistic takeover: only succeeds if nobody changed the row since we read it.
    const { data: updated, error: updateError } = await this.db
      .from(TABLE)
      .update({ status: 'pending', claimed_at: claimedAt })
      .eq('dedupe_key', dedupeKey)
      .eq('status', row.status)
      .eq('claimed_at', row.claimed_at)
      .select('event_id')
    if (updateError) {
      logMeta('error', 'ledger reclaim failed', { dedupe_key: dedupeKey, error: updateError.message })
      return { outcome: 'duplicate', eventId: row.event_id, status: row.status }
    }
    return updated && updated.length === 1
      ? { outcome: 'claimed', eventId: row.event_id }
      : { outcome: 'duplicate', eventId: row.event_id, status: 'pending' }
  }

  async complete(dedupeKey: string, result: CompleteInput): Promise<void> {
    const { data: current } = await this.db.from(TABLE).select('attempts').eq('dedupe_key', dedupeKey).maybeSingle<{ attempts: number }>()
    const { error } = await this.db
      .from(TABLE)
      .update({
        status: result.ok ? 'sent' : 'failed',
        attempts: (current?.attempts ?? 0) + result.attempts,
        fbtrace_id: result.fbtraceId ?? null,
        last_error: result.error ? result.error.slice(0, 500) : null,
        sent_at: result.ok ? new Date().toISOString() : null,
      })
      .eq('dedupe_key', dedupeKey)
    if (error) logMeta('error', 'ledger complete failed', { dedupe_key: dedupeKey, error: error.message })

    // Separate update: before migration 014 these columns do not exist, and
    // that must not prevent the status above from being recorded.
    if (result.userDataKeys) {
      const { error: detailError } = await this.db
        .from(TABLE)
        .update({ user_data_keys: result.userDataKeys, test_mode: result.testMode ?? false })
        .eq('dedupe_key', dedupeKey)
      if (detailError) logMeta('warn', 'event details not saved (is migration 014 applied?)', { dedupe_key: dedupeKey, error: detailError.message })
    }
  }
}
