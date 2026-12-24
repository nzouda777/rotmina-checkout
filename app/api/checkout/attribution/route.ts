import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { trackingContextSchema } from '@/lib/tracking/context'
import { createTrackingDbClient } from '@/lib/meta-capi/supabase-ledger'
import { getClientIp, loadTrackedSession, saveTrackingContext } from '@/lib/meta-capi/events'
import { rateLimit } from '@/lib/meta-capi/rate-limit'
import { logMeta } from '@/lib/meta-capi/send'

// Stores where the visitor came from as soon as the checkout opens, so
// customers who leave before the information step still count in the admin
// Marketing report. Sends nothing to Meta and stores no contact details.
const bodySchema = z.object({ sessionId: z.string().uuid(), context: trackingContextSchema })

export async function POST(request: NextRequest) {
  if (!rateLimit(`attr:${getClientIp(request.headers) ?? 'unknown'}`, 30, 60_000)) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  try {
    const db = createTrackingDbClient()
    const session = await loadTrackedSession(db, parsed.data.sessionId)
    if (!session) return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    // The attribution of an order is settled once it is paid.
    if (session.status !== 'paid') {
      await saveTrackingContext(db, session.id, parsed.data.context, session.tracking ?? null)
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    logMeta('error', 'attribution route failed', { session_id: parsed.data.sessionId, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: 'Tracking unavailable' }, { status: 503 })
  }
}
