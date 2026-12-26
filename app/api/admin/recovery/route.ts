import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { listRecoverableOrders, recoverOrder, RecoveryError } from '@/lib/order-recovery'

/** Shopify, two emails and Morning run one after the other. */
export const maxDuration = 60

function checkAuth(req: NextRequest) {
  const key = req.headers.get('x-admin-key')
  return !!process.env.ADMIN_API_KEY && key === process.env.ADMIN_API_KEY
}

/** GET — Bit payments with no Shopify order, confirmation email or receipt. */
export async function GET(req: NextRequest) {
  if (!checkAuth(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    return NextResponse.json(await listRecoverableOrders(await createClient()))
  } catch (err: any) {
    console.error('[ADMIN-RECOVERY] List failed:', err?.message || err)
    return NextResponse.json({ error: 'Failed to load the list' }, { status: 500 })
  }
}

/** POST { sessionId, transactionRef? } — do everything still missing on that order. */
export async function POST(req: NextRequest) {
  if (!checkAuth(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  let body: any
  try { body = await req.json() } catch { body = {} }
  if (typeof body?.sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.sessionId)) {
    return NextResponse.json({ error: 'Missing sessionId' }, { status: 400 })
  }
  try {
    const ref = typeof body.transactionRef === 'string' ? body.transactionRef : undefined
    return NextResponse.json(await recoverOrder(await createClient(), body.sessionId, ref))
  } catch (err: any) {
    console.error(`[ADMIN-RECOVERY] ${body.sessionId}:`, err?.message || err)
    return NextResponse.json(
      { error: err?.message || 'Recovery failed' }, { status: err instanceof RecoveryError ? 422 : 500 }
    )
  }
}
