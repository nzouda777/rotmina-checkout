import { sendOrderConfirmationEmail, sendAdminOrderNotification } from './email'
import { detectPaymentMethod } from './morning'
import type { CustomerInfo } from './types'

/** Outcome of the customer's confirmation email, kept in raw_response._confirmation_email. */
export interface EmailRecord {
  status: 'sending' | 'sent' | 'failed'
  at: string
  error?: string
}

/**
 * Customer confirmation + admin notification for one order. Never rejects:
 * returns the outcome of the customer's email so it can be recorded.
 */
export async function sendOrderEmails(
  tag: string,
  session: any,
  customer: CustomerInfo,
  order: { name: string; statusUrl?: string | null },
): Promise<EmailRecord> {
  const cart = session.cart
  const customerName = `${customer.firstName} ${customer.lastName}`
  const common = {
    orderName: order.name,
    customerName,
    subtotal: cart.subtotal,
    shipping: cart.shipping,
    tax: cart.tax,
    total: cart.total,
    currency: cart.currency,
    shippingAddress: {
      address: customer.address,
      city: customer.city,
      postalCode: customer.postalCode,
      country: customer.country,
    },
    orderStatusUrl: order.statusUrl || undefined,
  }
  const items = (cart.items || []).map((item: any) => ({
    title: item.title, quantity: item.quantity, price: item.price, image: item.image,
  }))

  const [toCustomer, toAdmin] = await Promise.allSettled([
    sendOrderConfirmationEmail({
      ...common, items, sessionId: session.id, toEmail: customer.email, lang: cart.language === 'en' ? 'en' : 'he',
    }),
    sendAdminOrderNotification({
      ...common, items, customerEmail: customer.email, customerPhone: customer.phone,
      paymentMethod: detectPaymentMethod(session.raw_response),
    }),
  ])

  const failure = (r: PromiseSettledResult<any>): string | null => {
    if (r.status === 'rejected') return r.reason?.message || String(r.reason)
    if (r.value?.success) return null
    const e = r.value?.error
    return typeof e === 'string' ? e : e?.message || 'Email not sent'
  }
  const adminError = failure(toAdmin)
  if (adminError) console.error(`${tag} Admin notification failed (non-fatal):`, adminError)
  const error = failure(toCustomer)
  if (error) console.error(`${tag} Confirmation email failed (non-fatal):`, error)

  const at = new Date().toISOString()
  return error ? { status: 'failed', at, error: error.slice(0, 500) } : { status: 'sent', at }
}
