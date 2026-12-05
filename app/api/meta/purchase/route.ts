import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { purchaseEventIdForSession } from '@/lib/tracking/context'
import { createTrackingDbClient } from '@/lib/meta-capi/supabase-ledger'
import { buildPurchaseCustomData, getClientIp, loadTrackedSession } from '@/lib/meta-capi/events'
import { rateLimit } from '@/lib/meta-capi/rate-limit'
import { logMeta } from '@/lib/meta-capi/send'

// Read-only: gives the thank-you page what it needs to fire the browser-side
// Purchase with the SAME event_id as the server-side one. Answers only for a
// session the database already records as paid — the server event itself is
// sent by the payment-confirmation routes, never from here.
const querySchema = z.object({ sessionId: z.string().uuid() })

export async function GET(request: NextRequest) {
  if (!rateLimit(`purchase:${getClientIp(request.headers) ?? 'unknown'}`, 30, 60_000)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }
  const parsed = querySchema.safeParse({ sessionId: request.nextUrl.searchParams.get('sessionId') })
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  try {
    const session = await loadTrackedSession(createTrackingDbClient(), parsed.data.sessionId)
    if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    if (session.status !== 'paid') return NextResponse.json({ paid: false }, { status: 409 })

    return NextResponse.json(
      {
        paid: true,
        eventId: purchaseEventIdForSession(session.id),
        customData: buildPurchaseCustomData(session),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    logMeta('error', 'purchase route failed', { session_id: parsed.data.sessionId, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: 'Tracking unavailable' }, { status: 503 })
  }
}
