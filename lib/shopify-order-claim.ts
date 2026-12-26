import { alertOrderFailure } from './order-alerts'
import { realShopifyOrderId } from './shopify-order-id'

/**
 * Makes sure one session creates one Shopify order.
 *
 * The browser and Tranzila's webhook both report the same payment, often at the
 * same moment. Whoever swaps order_id for a "creating:" claim creates the
 * order; the others wait for it. The swap is a single conditional UPDATE, so
 * the database decides the winner.
 */
const CLAIM_PREFIX = 'creating:'
/** Past this age the claim's owner is considered dead and can be replaced. */
export const CLAIM_TTL_MS = 5 * 60_000

export type OrderClaim =
  | { state: 'claimed' }
  | { state: 'exists'; orderId: string }
  | { state: 'busy' }

function isLiveClaim(value: string | null, now: number): boolean {
  if (!value?.startsWith(CLAIM_PREFIX)) return false
  return now - Number(value.split(':')[1]) < CLAIM_TTL_MS
}

export async function claimOrderCreation(supabase: any, sessionId: string): Promise<OrderClaim> {
  try {
    return await tryClaim(supabase, sessionId)
  } catch (err: any) {
    // The customer is already charged: a possible duplicate is easier to fix
    // than an order nobody knows about.
    console.error(`[ORDER-CLAIM] Session ${sessionId}: ${err?.message || err} — creating the order without a claim`)
    return { state: 'claimed' }
  }
}

async function tryClaim(supabase: any, sessionId: string): Promise<OrderClaim> {
  const token = `${CLAIM_PREFIX}${Date.now()}:${Math.random().toString(36).slice(2)}`

  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await supabase
      .from('payment_sessions').select('order_id').eq('id', sessionId).single()
    if (error || !data) throw new Error(`Order claim: cannot read session (${error?.message || 'not found'})`)

    const current: string | null = data.order_id ?? null
    const orderId = realShopifyOrderId(current)
    if (orderId) return { state: 'exists', orderId }
    if (isLiveClaim(current, Date.now())) return { state: 'busy' }

    const update = supabase.from('payment_sessions').update({ order_id: token }).eq('id', sessionId)
    const { data: won, error: updateError } = await (
      current === null ? update.is('order_id', null) : update.eq('order_id', current)
    ).select('id')
    if (updateError) throw new Error(`Order claim: update failed (${updateError.message})`)
    if (won?.length) return { state: 'claimed' }
    // Someone changed order_id in between: read it again.
  }
  return { state: 'busy' }
}

/** Store the order id as soon as Shopify returns it, before emails and receipts. */
export async function saveCreatedOrder(supabase: any, sessionId: string, orderId: string): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { error } = await supabase.from('payment_sessions').update({ order_id: orderId }).eq('id', sessionId)
    if (!error) return
    console.error(`[ORDER-CLAIM] Saving order ${orderId} on session ${sessionId} failed (attempt ${attempt}):`, error.message)
    if (attempt === 3) {
      alertOrderFailure({
        step: 'shopify_order', sessionId, source: 'saveCreatedOrder',
        error: new Error(`Commande Shopify ${orderId} créée, mais non enregistrée sur la session : ${error.message}`),
      })
    }
  }
}

/** Wait until the request that owns the claim has marked the session paid. */
export async function waitForPaidSession(
  supabase: any, sessionId: string, timeoutMs = 10_000, stepMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const { data } = await supabase.from('payment_sessions').select('status').eq('id', sessionId).single()
    if (data?.status === 'paid') return
    await new Promise(r => setTimeout(r, stepMs))
  }
}
