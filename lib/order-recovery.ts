/**
 * Finish Bit orders that were paid but left incomplete: no Shopify order, no
 * confirmation email, or no Morning receipt. Used by /admin/recovery.
 *
 * Every step checks what is already done and takes a database claim before
 * acting, so running it twice (or two admins clicking together) never creates
 * a second order, email or receipt.
 */
import { createShopifyOrder } from './shopify'
import { claimOrderCreation, saveCreatedOrder } from './shopify-order-claim'
import { isShopifyOrderId, realShopifyOrderId } from './shopify-order-id'
import { shopifyGraphql } from './shopify-discounts'
import { debitGiftCard, generateGiftCardsForOrder, separateGiftCardItems } from './gift-cards'
import { recordSessionDiscountUsage } from './coupons'
import { sendOrderEmails, type EmailRecord } from './order-emails'
import { buildReceiptParamsFromSession, isTestSession, issueSessionReceipt } from './morning-receipts'
import { withCurrencyParam } from './currency'

/** Leave recent sessions alone: the customer or the callback may still be at work. */
export const RECOVERY_MIN_AGE_MS = 10 * 60_000
const EMAIL_STALE_MS = 10 * 60_000

const BIT_FILTER = [
  'raw_response->>bit_hf_initiated.eq.true',
  'raw_response->>bit_api_initiated.eq.true',
  'raw_response->>bit_callback_status.eq.success',
  'status.eq.pending_bit',
].join(',')

/** Unpaid as far as we know, but the customer did start a Bit payment. */
const UNCONFIRMED = ['pending_bit', 'processing', 'pending']

export type StepStatus = 'done' | 'missing' | 'failed'

export interface RecoveryRow {
  id: string
  shop: string
  createdAt: string
  /** False: Tranzila never confirmed this payment to us. */
  confirmed: boolean
  customerName: string
  email: string
  phone: string
  amount: number
  currency: string
  items: string[]
  transactionRef: string | null
  orderId: string | null
  order: StepStatus
  emailStatus: StepStatus
  receipt: StepStatus
  receiptError: string | null
}

export class RecoveryError extends Error {}

function isBit(session: any): boolean {
  const raw = session.raw_response || {}
  return session.status === 'pending_bit' || !!raw.bit_hf_initiated || !!raw.bit_api_initiated || raw.bit_callback_status === 'success'
}

/** Nobody else is working on it. A recovery that stopped halfway can be resumed at once. */
function isSettled(session: any): boolean {
  return !!session.raw_response?._recovery_at
    || Date.now() - new Date(session.updated_at).getTime() >= RECOVERY_MIN_AGE_MS
}

export function toRecoveryRow(s: any): RecoveryRow {
  const email: EmailRecord | undefined = s.raw_response?._confirmation_email
  return {
    id: s.id,
    shop: s.shop,
    createdAt: s.created_at,
    confirmed: s.status === 'paid',
    customerName: `${s.customer?.firstName || ''} ${s.customer?.lastName || ''}`.trim(),
    email: s.customer?.email || '',
    phone: s.customer?.phone || '',
    amount: Number(s.cart?.total ?? s.amount ?? 0),
    currency: s.cart?.currency || s.currency || 'ILS',
    items: (s.cart?.items || []).map((i: any) => `${i.quantity} × ${i.title}`),
    transactionRef: s.tranzila_transaction_id || null,
    orderId: realShopifyOrderId(s.order_id),
    order: isShopifyOrderId(s.order_id) ? 'done' : 'missing',
    emailStatus: email?.status === 'sent' ? 'done' : email?.status === 'failed' ? 'failed' : 'missing',
    receipt: s.morning_status === 'sent' ? 'done' : s.morning_status === 'failed' ? 'failed' : 'missing',
    receiptError: s.morning_status === 'failed' ? s.morning_error || null : null,
  }
}

const isComplete = (r: RecoveryRow) => r.order === 'done' && r.emailStatus === 'done' && r.receipt === 'done'

export async function listRecoverableOrders(supabase: any): Promise<{ incomplete: RecoveryRow[]; unconfirmed: RecoveryRow[] }> {
  const { data, error } = await supabase
    .from('payment_sessions')
    .select('*')
    .or(BIT_FILTER)
    .in('status', ['paid', ...UNCONFIRMED])
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(error.message)

  // Without a customer there is nobody to ship or write to (early test sessions).
  const rows: RecoveryRow[] = (data || [])
    .filter((s: any) => s.customer?.email && !isTestSession(s) && isSettled(s))
    .map(toRecoveryRow)
  return {
    incomplete: rows.filter(r => r.confirmed && !isComplete(r)),
    unconfirmed: rows.filter(r => !r.confirmed),
  }
}

/** The order already in Shopify for this payment, if any (created by hand, or saved badly). */
async function findOrderByPaymentRef(ref: string, since: string): Promise<{ id: string; name: string } | null> {
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = new RegExp(`(^|[^\\w-])${escaped}($|[^\\w-])`)
  let after: string | null = null
  for (let page = 0; page < 20; page++) {
    const data: any = await shopifyGraphql(
      `query($q: String!, $after: String) { orders(first: 250, query: $q, after: $after) {
         nodes { id name note cancelledAt } pageInfo { hasNextPage endCursor } } }`,
      { q: `created_at:>=${since.slice(0, 10)}`, after }
    )
    const hit = data.orders.nodes.find((o: any) => matches.test(o.note || ''))
    if (hit) return { id: String(hit.id).split('/').pop()!, name: hit.name }
    if (!data.orders.pageInfo.hasNextPage) return null
    after = data.orders.pageInfo.endCursor
  }
  throw new RecoveryError('Too many Shopify orders to check for a duplicate')
}

async function loadSession(supabase: any, id: string): Promise<any> {
  const { data, error } = await supabase.from('payment_sessions').select('*').eq('id', id).single()
  if (error || !data) throw new RecoveryError('Session not found')
  return data
}

/** Merge keys into raw_response without losing what another step stored. */
async function patchRaw(supabase: any, id: string, patch: Record<string, unknown>): Promise<void> {
  const fresh = await loadSession(supabase, id)
  const { error } = await supabase
    .from('payment_sessions').update({ raw_response: { ...(fresh.raw_response || {}), ...patch } }).eq('id', id)
  if (error) throw new Error(error.message)
}

/** The admin found the payment in Tranzila: record it as paid. */
async function confirmPayment(supabase: any, session: any, transactionRef: string | undefined, warnings: string[]): Promise<void> {
  const ref = (transactionRef || '').trim()
  if (!/^[A-Za-z0-9-]{4,40}$/.test(ref)) {
    throw new RecoveryError('Enter the Tranzila transaction number of this payment')
  }
  const { data: used, error: usedError } = await supabase
    .from('payment_sessions').select('id').eq('tranzila_transaction_id', ref).neq('id', session.id).limit(1)
  if (usedError) throw new Error(usedError.message)
  if (used?.length) throw new RecoveryError(`Transaction ${ref} already belongs to another order`)

  const { data: won, error } = await supabase
    .from('payment_sessions')
    .update({
      status: 'paid',
      tranzila_transaction_id: ref,
      error_message: null,
      raw_response: {
        ...(session.raw_response || {}),
        bit_callback_status: 'success',
        confirmation_code: ref,
        _manual_confirmation: { ref, at: new Date().toISOString() },
      },
    })
    .eq('id', session.id)
    .eq('status', session.status)
    .select('id')
  if (error) throw new Error(error.message)
  if (!won?.length) throw new RecoveryError('This payment changed in the meantime — refresh the list')

  const giftCard = session.raw_response?._gift_card
  if (giftCard?.code && giftCard.appliedAmount > 0) {
    try {
      await debitGiftCard({
        code: giftCard.code, amount: giftCard.appliedAmount, amountCurrency: session.cart?.currency, sessionId: session.id,
      })
    } catch (err: any) {
      warnings.push(`Gift card ${giftCard.code} was not debited: ${err?.message || err}`)
    }
  }
  await recordSessionDiscountUsage(`[RECOVERY][${session.id}]`, session)
}

async function ensureOrder(supabase: any, session: any): Promise<void> {
  const claim = await claimOrderCreation(supabase, session.id)
  if (claim.state === 'exists') return
  if (claim.state === 'busy') throw new RecoveryError('The Shopify order is already being created — try again in a few minutes')

  try {
    const ref = session.tranzila_transaction_id
    const existing = ref ? await findOrderByPaymentRef(ref, session.created_at) : null
    if (existing) {
      console.log(`[RECOVERY][${session.id}] Payment ${ref} already has order ${existing.name} — linking it`)
      await saveCreatedOrder(supabase, session.id, existing.id)
      return
    }
    const giftCard = session.raw_response?._gift_card
    const order = await createShopifyOrder({
      session,
      customer: session.customer,
      transactionId: ref,
      giftCard: giftCard?.code && giftCard.appliedAmount > 0
        ? {
            id: giftCard.id || '', code: giftCard.code, balance: giftCard.appliedAmount,
            currency: session.cart?.currency || 'ILS', appliedAmount: giftCard.appliedAmount,
          }
        : undefined,
    })
    await saveCreatedOrder(supabase, session.id, String(order.id))
    if (order.order_status_url) {
      await patchRaw(supabase, session.id, {
        shopifyOrderUrl: withCurrencyParam(order.order_status_url, session.cart?.currency),
      }).catch(err => console.error(`[RECOVERY][${session.id}] Order URL not saved (non-fatal):`, err))
    }
  } catch (err) {
    // Give the claim back, unless the order was created and saved.
    await supabase.from('payment_sessions').update({ order_id: null }).eq('id', session.id).like('order_id', 'creating:%')
    throw err
  }
}

/** Gift cards bought in this order: their codes are only issued with the order. */
async function ensureGiftCards(supabase: any, session: any): Promise<void> {
  const { giftCardItems } = separateGiftCardItems(session.cart?.items || [])
  if (giftCardItems.length === 0) return
  const { data, error } = await supabase.from('gift_cards').select('id').eq('purchased_session_id', session.id)
  if (error) throw new Error(error.message)
  const expected = giftCardItems.reduce((n: number, i: any) => n + (i.quantity || 1), 0)
  const existing = data?.length || 0
  if (existing >= expected) return
  if (existing > 0) throw new RecoveryError(`Only ${existing} of ${expected} gift cards exist — create the others in Gift Cards`)
  const cards = await generateGiftCardsForOrder({
    items: session.cart.items, sessionId: session.id, orderId: session.order_id,
    buyerEmail: session.customer.email, currency: session.cart?.currency || 'ILS',
  })
  if (cards.length < expected) throw new RecoveryError(`Only ${cards.length} of ${expected} gift cards were created`)
}

async function ensureEmail(supabase: any, session: any, orderName: string): Promise<void> {
  const current: EmailRecord | undefined = session.raw_response?._confirmation_email
  if (current?.status === 'sent') return

  const path = 'raw_response->_confirmation_email->>'
  const stale = new Date(Date.now() - EMAIL_STALE_MS).toISOString()
  const { data: won, error } = await supabase
    .from('payment_sessions')
    .update({
      raw_response: {
        ...(session.raw_response || {}),
        _confirmation_email: { status: 'sending', at: new Date().toISOString() } satisfies EmailRecord,
      },
    })
    .eq('id', session.id)
    .or(`${path}status.is.null,${path}status.eq.failed,and(${path}status.eq.sending,${path}at.lt."${stale}")`)
    .select('id')
  if (error) throw new Error(error.message)
  if (!won?.length) throw new RecoveryError('The email is already being sent')

  const result = await sendOrderEmails(`[RECOVERY][${session.id}]`, session, session.customer, {
    name: orderName, statusUrl: session.raw_response?.shopifyOrderUrl,
  })
  await patchRaw(supabase, session.id, { _confirmation_email: result })
  if (result.status === 'failed') throw new RecoveryError(result.error || 'Email not sent')
}

async function ensureReceipt(session: any): Promise<void> {
  if (session.morning_status === 'sent') return
  const params = await buildReceiptParamsFromSession(session)
  const result = await issueSessionReceipt(`[RECOVERY][${session.id}]`, session.id, params, { requireTracking: true })
  if (!result.success) throw new RecoveryError(result.error || 'Receipt not sent')
}

export interface RecoveryResult {
  success: boolean
  row: RecoveryRow
  orderName: string | null
  errors: { step: 'order' | 'giftCards' | 'email' | 'receipt'; message: string }[]
  warnings: string[]
}

export async function recoverOrder(supabase: any, sessionId: string, transactionRef?: string): Promise<RecoveryResult> {
  let session = await loadSession(supabase, sessionId)
  if (!isBit(session)) throw new RecoveryError('Not a Bit payment')
  if (isTestSession(session)) throw new RecoveryError('Test-card order')
  if (!session.customer?.email) throw new RecoveryError('No customer details on this payment')
  if (!isSettled(session)) {
    throw new RecoveryError('This payment is still in progress — try again in 10 minutes')
  }

  const errors: RecoveryResult['errors'] = []
  const warnings: string[] = []
  let orderName: string | null = null
  const finish = async (): Promise<RecoveryResult> => ({
    success: errors.length === 0, row: toRecoveryRow(await loadSession(supabase, sessionId)), orderName, errors, warnings,
  })
  const step = async (name: RecoveryResult['errors'][number]['step'], run: () => Promise<void>): Promise<boolean> => {
    try {
      await run()
      return true
    } catch (err: any) {
      console.error(`[RECOVERY][${sessionId}] ${name} failed:`, err?.message || err)
      errors.push({ step: name, message: err?.message || String(err) })
      return false
    }
  }

  if (session.status !== 'paid') {
    if (!UNCONFIRMED.includes(session.status)) throw new RecoveryError(`Payment is '${session.status}'`)
    await confirmPayment(supabase, session, transactionRef, warnings)
  }
  await patchRaw(supabase, sessionId, { _recovery_at: new Date().toISOString() })
  session = await loadSession(supabase, sessionId)

  // The email and the receipt only make sense once the order exists.
  const ordered = await step('order', async () => {
    await ensureOrder(supabase, session)
    session = await loadSession(supabase, sessionId)
    const id = String(session.order_id).split('/').pop()
    const data: any = await shopifyGraphql(
      `query($id: ID!) { order(id: $id) { name cancelledAt } }`, { id: `gid://shopify/Order/${id}` }
    )
    if (!data?.order) throw new RecoveryError('Shopify order not found — it may have been deleted')
    if (data.order.cancelledAt) throw new RecoveryError(`Shopify order ${data.order.name} is cancelled`)
    orderName = data.order.name
  })
  if (!ordered) return finish()
  if (!(await step('giftCards', () => ensureGiftCards(supabase, session)))) return finish()

  await step('email', () => ensureEmail(supabase, session, orderName!))
  await step('receipt', () => ensureReceipt(session))
  return finish()
}
