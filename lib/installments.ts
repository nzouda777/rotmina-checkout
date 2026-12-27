// How many interest-free card installments an amount allows (Israel only).
// Used by the payment form (what the customer can choose) and by the line under
// the order total. Same steps as the storefront cart drawer and product page
// (theme: rotmina-g04-cart-drawer.liquid, product-page-custom.liquid).
export function getMaxInstallments(amount: number, currency: string, country: string): number {
  if (country.toLowerCase() !== 'israel' && country.toUpperCase() !== 'IL') return 1

  let rate = 1.0
  const normalizedCurrency = currency.toUpperCase()
  if (normalizedCurrency === 'USD') rate = 3.7
  else if (normalizedCurrency === 'EUR') rate = 4.0
  else if (normalizedCurrency === 'GBP') rate = 4.7
  else if (normalizedCurrency === 'CHF') rate = 4.1
  else if (normalizedCurrency === 'CAD') rate = 2.7
  else if (normalizedCurrency === 'AUD') rate = 2.4

  const amountInILS = amount * rate
  if (amountInILS < 500) return 1
  if (amountInILS >= 1500) return 6
  if (amountInILS >= 1300) return 4
  if (amountInILS >= 900) return 3
  return 2
}
