/**
 * Emails the developer when a step of an order fails: payment, Shopify order,
 * confirmation email or Morning receipt. The message carries the trace.
 *
 * Never throws and never delays the customer: the email goes out after the
 * response. The same failure on the same session is sent once per 24 h
 * (Resend idempotency key), whichever route or retry reports it.
 */
import { createHash } from 'crypto'
import { after } from 'next/server'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { isShopifyOrderId } from './shopify-order-id'
import { sanitizeGatewayResponse } from './tranzila-response'

const DEFAULT_ALERT_EMAIL = 'nzoudarodrigue@gmail.com'

export type OrderStep = 'payment' | 'shopify_order' | 'email' | 'receipt'

const STEP_LABEL: Record<OrderStep, string> = {
  payment: 'Paiement',
  shopify_order: 'Création de la commande Shopify',
  email: 'Email de confirmation',
  receipt: 'Création de la facture Morning',
}

export interface OrderFailure {
  step: OrderStep
  sessionId?: string | null
  /** Route or function that saw the failure. */
  source: string
  /** The Error itself when there is one, so the stack is kept. */
  error: unknown
  /** Gateway answer or other context. Tokens and card data are removed. */
  details?: unknown
}

/** Sessions whose missing order was already reported by this server instance. */
const orderReported = new Set<string>()

function describe(error: unknown): { message: string; trace: string } {
  if (error instanceof Error) {
    const cause = error.cause ? `\nCause : ${describe(error.cause).trace}` : ''
    return { message: error.message, trace: `${error.stack || error.message}${cause}` }
  }
  if (typeof error === 'string') return { message: error, trace: error }
  const text = (error as any)?.message || JSON.stringify(error) || 'Erreur inconnue'
  return { message: String(text), trace: JSON.stringify(error, null, 2) ?? String(text) }
}

function getSupabase(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
}

async function sessionSummary(sessionId: string): Promise<string[]> {
  try {
    const { data: s } = await getSupabase()!.from('payment_sessions').select('*').eq('id', sessionId).single()
    if (!s) return ['(session introuvable)']
    const c = s.customer || {}
    return [
      `Client : ${[c.firstName, c.lastName].filter(Boolean).join(' ') || '—'} <${c.email || '—'}> ${c.phone || ''}`,
      `Montant : ${s.cart?.total ?? s.amount} ${s.cart?.currency || s.currency}`,
      `Articles : ${(s.cart?.items || []).map((i: any) => `${i.quantity} x ${i.title}`).join(', ') || '—'}`,
      `Statut : ${s.status}`,
      `Réf. Tranzila : ${s.tranzila_transaction_id || '—'}`,
      `Commande Shopify : ${isShopifyOrderId(s.order_id) ? s.order_id : 'aucune'}`,
      `Créée le : ${s.created_at}`,
    ]
  } catch (err: any) {
    return [`(session illisible : ${err?.message || err})`]
  }
}

export async function sendOrderAlert({ step, sessionId, source, error, details }: OrderFailure): Promise<void> {
  try {
    const { message, trace } = describe(error)
    if (!process.env.RESEND_API_KEY) {
      console.error(`[ORDER-ALERT] RESEND_API_KEY missing — ${step} failure not emailed (${sessionId}): ${message}`)
      return
    }
    const safeDetails = sanitizeGatewayResponse(details)
    const summary = message.replace(/\s+/g, ' ').slice(0, 100)
    // Plain text on purpose: error messages and customer input are never read as HTML.
    const text = [
      `Étape en échec : ${STEP_LABEL[step]}`,
      `Erreur : ${message}`,
      `Origine : ${source}`,
      `Date : ${new Date().toISOString()}`,
      '',
      `Session : ${sessionId || 'inconnue'}`,
      ...(sessionId ? await sessionSummary(sessionId) : []),
      '',
      '--- Trace ---',
      trace.slice(0, 10_000),
      ...(safeDetails ? ['', '--- Détails ---', JSON.stringify(safeDetails, null, 2)] : []),
      '',
      `Admin : ${process.env.NEXT_PUBLIC_APP_URL || ''}/admin/orders`,
    ].join('\n')

    const hash = createHash('sha256').update(message).digest('hex').slice(0, 16)
    const { error: sendError } = await new Resend(process.env.RESEND_API_KEY).emails.send(
      {
        from: process.env.RESEND_FROM_EMAIL || 'rotmina Store <orders@rotmina.com>',
        to: [process.env.ALERT_EMAIL || DEFAULT_ALERT_EMAIL],
        subject: `[Rotmina] Échec : ${STEP_LABEL[step]} — ${summary}`,
        text,
      },
      // Without a session there is nothing to tell two failures apart but the hour.
      { idempotencyKey: `order-alert/${step}/${sessionId || new Date().toISOString().slice(0, 13)}/${hash}` }
    )
    // Same key, other timestamp: this failure was already emailed.
    if (sendError && !/idempoten/i.test(`${sendError.name} ${sendError.message}`)) {
      console.error(`[ORDER-ALERT] ${step} alert not sent (${sessionId}):`, sendError.message)
    }
  } catch (err: any) {
    console.error(`[ORDER-ALERT] ${step} alert failed (${sessionId}):`, err?.message || err)
  }
}

/** Report a failed step. Returns at once; safe to call anywhere in a request. */
export function alertOrderFailure(failure: OrderFailure): void {
  if (failure.step === 'shopify_order' && failure.sessionId) orderReported.add(failure.sessionId)
  try {
    after(() => sendOrderAlert(failure))
  } catch {
    void sendOrderAlert(failure) // outside a request (script)
  }
}

/**
 * Safety net, run once a payment is recorded: paid but no Shopify order, even
 * though nothing threw. This is how the 850 ILS Bit order was lost.
 */
export async function alertIfPaidWithoutOrder(sessionId: string, source: string): Promise<void> {
  if (orderReported.has(sessionId)) return
  try {
    const supabase = getSupabase()
    if (!supabase) return
    const { data, error } = await supabase.from('payment_sessions').select('status, order_id').eq('id', sessionId).single()
    if (error) throw new Error(error.message)
    if (data.status !== 'paid' || isShopifyOrderId(data.order_id)) return
    orderReported.add(sessionId)
    await sendOrderAlert({
      step: 'shopify_order', sessionId, source,
      error: new Error(`Paiement enregistré, mais aucune commande Shopify (order_id = ${data.order_id ?? 'vide'})`),
    })
  } catch (err: any) {
    console.error(`[ORDER-ALERT] Order check failed (${sessionId}):`, err?.message || err)
  }
}
