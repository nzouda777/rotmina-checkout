/**
 * payment_sessions.order_id holds the Shopify order id once the order exists.
 * Sessions created before this fix carry a random 0-9999 placeholder instead,
 * and a session whose order is being created carries a "creating:" claim (see
 * lib/shopify-order-claim.ts). Never test order_id for truthiness: a paid
 * order was lost because a placeholder was taken for an existing order.
 */
export function isShopifyOrderId(value: unknown): boolean {
  return /^(gid:\/\/shopify\/Order\/)?\d{10,}$/.test(String(value ?? ''))
}

/** The Shopify order id, or null when the session has no real order yet. */
export function realShopifyOrderId(value: unknown): string | null {
  return isShopifyOrderId(value) ? String(value) : null
}
