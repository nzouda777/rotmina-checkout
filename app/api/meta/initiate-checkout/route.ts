import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { trackingContextSchema, type StoredTrackingContext } from '@/lib/tracking/context'
import { createTrackingDbClient } from '@/lib/meta-capi/supabase-ledger'
import { getClientIp, getUserAgent, loadTrackedSession, saveTrackingContext, trackInitiateCheckout } from '@/lib/meta-capi/events'
import { rateLimit } from '@/lib/meta-capi/rate-limit'
import { logMeta } from '@/lib/meta-capi/send'

// The browser only sends identifiers (session id, fbp/fbc, UTMs). Value,
// currency and items are read from the session row, so this route cannot be
// used to push arbitrary conversions to Meta.
const bodySchema = z.object({
  sessionId: z.string().uuid(),
  context: trackingContextSchema.default({}),
})

export async function POST(request: NextRequest) {
  const ip = getClientIp(request.headers)
  if (!rateLimit(`ic:${ip ?? 'unknown'}`, 20, 60_000)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  let parsed: z.infer<typeof bodySchema>
  try {
    const result = bodySchema.safeParse(await request.json())
    if (!result.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    parsed = result.data
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  try {
    const db = createTrackingDbClient()
    const session = await loadTrackedSession(db, parsed.sessionId)
    if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    if (session.status === 'paid' || !session.cart?.items?.length) {
      return NextResponse.json({ skipped: true })
    }

    const update: Partial<StoredTrackingContext> = {
      ...parsed.context,
      client_ip_address: ip,
      client_user_agent: getUserAgent(request.headers),
    }
    const saved = await saveTrackingContext(db, session.id, update, session.tracking ?? null)
    session.tracking = saved ?? { ...(session.tracking ?? {}), ...update }

    const origin = (process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/$/, '')
    const outcome = await trackInitiateCheckout({
      db,
      session,
      eventSourceUrl: `${origin}/checkout/${session.id}`,
    })

    if (saved && saved.initiate_checkout_event_id !== outcome.eventId) {
      await saveTrackingContext(db, session.id, { initiate_checkout_event_id: outcome.eventId }, saved)
    }

    return NextResponse.json({
      eventId: outcome.eventId,
      customData: outcome.customData,
      serverSent: outcome.sent,
      duplicate: outcome.duplicate,
    })
  } catch (err) {
    // Tracking must never surface as a checkout error.
    logMeta('error', 'initiate-checkout route failed', { session_id: parsed.sessionId, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: 'Tracking unavailable' }, { status: 503 })
  }
}
