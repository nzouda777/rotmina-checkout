'use client'

import { useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { CartData } from '@/lib/types'
import { useLanguage } from '@/lib/language-context'
import { getProductTitle, translateVariant } from '@/lib/translations'
import { isGiftCardProduct } from '@/lib/gift-card-utils'
import { storeUrl } from '@/lib/store-url'
import { getMaxInstallments } from '@/lib/installments'

interface OrderSummaryProps {
  cartData: CartData
  giftCardAmount?: number
  giftCardCode?: string
  couponAmount?: number
  couponCode?: string
  taxOverride?: number
  // Currently always equal to cartData.currency/1 — Tranzila charges directly
  // in whatever currency the customer selects (see lib/currency.ts), so there
  // is no separate cosmetic display currency anymore.
  displayCurrency?: string
  displayRate?: number
  onRemoveItem?: (itemId: string) => void
  removingItemId?: string | null
  // Shipping country: installments are offered in Israel only.
  country?: string
}
export function OrderSummary({ cartData, giftCardAmount = 0, giftCardCode, couponAmount = 0, couponCode, taxOverride, displayCurrency, displayRate = 1, onRemoveItem, removingItemId, country = 'Israel' }: OrderSummaryProps) {
  const displayTax = taxOverride !== undefined ? taxOverride : cartData.tax
  const displayTotal = taxOverride !== undefined
    ? Math.round((cartData.subtotal + cartData.shipping + taxOverride) * 100) / 100
    : cartData.total
  const [isExpanded, setIsExpanded] = useState(true)
  const { t, lang } = useLanguage()

  const finalTotal = Math.max(displayTotal - couponAmount - giftCardAmount, 0)

  // Line under the total, as in the storefront cart. Installments: Hebrew only.
  const maxInstallments = lang === 'he'
    ? getMaxInstallments(finalTotal, displayCurrency || cartData.currency, country)
    : 1
  const totalNote = [
    maxInstallments > 1 && t('orderSummaryExtra.installments').replace('{max}', String(maxInstallments)),
    t('orderSummaryExtra.returns'),
  ].filter(Boolean).join(' | ')

  // When Shopify has already discounted the subtotal, show the original price
  // crossed out so the discount line makes the math visually consistent.
  const shopifyDiscountAmount = cartData.shopify_discount?.amount ?? 0
  const displaySubtotal = shopifyDiscountAmount > 0
    ? cartData.subtotal + shopifyDiscountAmount
    : cartData.subtotal

  console.log(cartData)
  const formatPrice = (amount: number) => {
    return new Intl.NumberFormat('he-IL', {
      style: 'currency',
      currency: displayCurrency || cartData.currency,
    }).format(amount * displayRate)
  }

  return (
    <div className="bg-muted/30 rounded-lg border border-border">
      {/* Mobile Toggle */}
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className="w-full lg:hidden flex items-center justify-between p-4 text-left"
      >
        <div className="flex items-center gap-2">
          <ShoppingCart className="h-5 w-5 text-foreground" />
          <span className="text-sm font-medium text-foreground">
            {isExpanded ? t('orderSummary.hideOrderSummary') : t('orderSummary.showOrderSummary')}
          </span>
          {isExpanded ? (
            <ChevronUp className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          )}
        </div>
        <span className="text-lg font-semibold text-foreground">
          {formatPrice(finalTotal)}
        </span>
      </button>

      {/* Order Items */}
      <div className={`${isExpanded ? 'block' : 'hidden lg:block'} p-4 lg:p-6`}>
        <h2 className="hidden lg:block text-lg font-semibold text-foreground mb-4">
          {t('orderSummary.title')}
        </h2>

        {lang === 'en' && cartData.shipping > 0 && (
          <div className="mb-4 px-3 py-2 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-snug dark:bg-amber-950/30 dark:border-amber-800/40 dark:text-amber-300">
            {t('orderSummary.shippingNotice')}
          </div>
        )}

        <div className="space-y-4">
          {cartData.items.map((item) => (
            <div key={item.id} className="flex gap-4">
              <div className="relative">
                <div className="h-16 w-16 rounded-lg border border-border bg-background overflow-hidden">
                  {item.image ? (
                    <img
                      src={item.image || item.product?.featured_image}
                      alt={item.title}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="h-full w-full flex items-center justify-center bg-muted">
                      <Package className="h-6 w-6 text-muted-foreground" />
                    </div>
                  )}
                </div>
                {item.quantity > 1 && (
                  <span className="absolute -top-2 -right-2 h-5 w-5 rounded-full bg-foreground text-background text-xs flex items-center justify-center font-medium">
                    {item.quantity}
                  </span>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground truncate">
                  {getProductTitle(item.handle, item.title, lang, item.url)}
                </p>
                {item.variant && !isGiftCardProduct(item) && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {translateVariant(item.variant, lang)}
                  </p>
                )}
              </div>
              <div className="text-sm font-medium text-foreground whitespace-nowrap">
                {item.title == "gift-card" ? "" : formatPrice(item.price * item.quantity)}
              </div>
              {onRemoveItem && cartData.items.length > 1 && (
                <button
                  type="button"
                  onClick={() => onRemoveItem(item.id)}
                  disabled={removingItemId === item.id}
                  aria-label={t('orderSummary.removeItem')}
                  title={t('orderSummary.removeItem')}
                  className="self-center text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>

        {/* Divider */}
        <div className="border-t border-border my-4" />

        {/* Totals */}
        <div className="space-y-2">
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">{t('orderSummary.subtotal')}</span>
            <span className="text-foreground">{formatPrice(displaySubtotal)}</span>
          </div>
          <div className="flex justify-between text-sm">
            <span className="text-muted-foreground">{t('orderSummary.shipping')}</span>
            <span className="text-foreground">
              {cartData.shipping === 0 ? t('orderSummary.free') : formatPrice(cartData.shipping)}
            </span>
          </div>
          {displayTax > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t('orderSummary.tax')}</span>
              <span className="text-foreground">{formatPrice(displayTax)}</span>
            </div>
          )}

          {/* Shopify Discount Line */}
          {cartData.shopify_discount && cartData.shopify_discount.amount > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-green-600 dark:text-green-400 flex items-center gap-1">
                <DiscountIcon className="h-3.5 w-3.5" />
                {cartData.shopify_discount.codes.length > 0
                  ? cartData.shopify_discount.codes.map((c) => c.code).join(', ')
                  : t('orderSummary.discount')
                }
              </span>
              { lang === "en"  && (
                <span className="text-green-600 dark:text-green-400 font-medium"  >
                -{formatPrice(cartData.shopify_discount.amount)}
              </span> 
              )  }
                { lang === "he"  && (
                <span className="text-green-600 dark:text-green-400 font-medium"  >
                {formatPrice(cartData.shopify_discount.amount)}-
              </span> 
              )  }
              </div>
          )}

          {/* Coupon Discount Line */}
          {couponAmount > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-green-600 dark:text-green-400 flex items-center gap-1">
                <DiscountIcon className="h-3.5 w-3.5" />
                {couponCode || 'Coupon'}
              </span>
              <span className="text-green-600 dark:text-green-400 font-medium">
                −{formatPrice(couponAmount)}
              </span>
            </div>
          )}

          {/* Gift Card Discount Line */}
          {giftCardAmount > 0 && (
            <div className="flex justify-between text-sm">
              <span className="text-green-600 dark:text-green-400 flex items-center gap-1">
                <GiftIcon className="h-3.5 w-3.5" />
                {t('orderSummary.giftCard')}{giftCardCode ? ` ${giftCardCode}` : ''}
              </span>
              <span className="text-green-600 dark:text-green-400 font-medium">
                −{formatPrice(giftCardAmount)}
              </span>
            </div>
          )}
        </div>

        {/* Total */}
        <div className="border-t border-border mt-4 pt-4">
          <div className="flex justify-between items-center">
            <span className="text-base font-medium text-foreground">{t('orderSummary.total')}</span>
            <div className="text-right">
              {(giftCardAmount > 0 || couponAmount > 0) && (
                <span className="text-sm text-muted-foreground line-through ltr:mr-2 rtl:ml-2">
                  {formatPrice(displayTotal)}
                </span>
              )}
              <span className="text-2xl font-semibold text-foreground">
                {formatPrice(finalTotal)}
              </span>
            </div>
          </div>
          {/* Hebrew starts at the right edge; English sits under the amount, also on the right. */}
          <p dir={lang === 'he' ? 'rtl' : 'ltr'} className="mt-1 text-sm leading-snug text-foreground text-right whitespace-nowrap">{totalNote}</p>
        </div>

        {/* Return to site */}
        <div className="border-t border-border mt-4 pt-4 flex justify-center">
          <a
            href={storeUrl(lang, '/collections/all', displayCurrency || cartData.currency)}
            className="text-xs text-white font-medium hover:opacity-90 transition-opacity bg-black w-full text-center py-2 rounded-none"
          >
            {t('orderSummaryExtra.keepExploring')}
          </a>
        </div>
      </div>
    </div>
  )
}

function ShoppingCart({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z" />
    </svg>
  )
}

function Package({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
    </svg>
  )
}

function GiftIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M20 12v10H4V12M2 7h20v5H2V7zM12 22V7M12 7H7.5a2.5 2.5 0 010-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 000-5C13 2 12 7 12 7z" />
    </svg>
  )
}

function TrashIcon({ className }: { className?: string }) {
  return (
    <svg className={className} width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path className="remove-icon-bottom" d="M11.5 9v4.25M8.5 9v4.25M5.75 12.2V6h8.5c0 2.421 0 3.779 0 6.2 0 .853 0 1.447-.038 1.91-.037.453-.106.714-.207.911a2.498 2.498 0 0 1-.983 1.017c-.197.1-.458.17-.911.207-.463.037-1.057.038-1.91.038h-.4c-.853 0-1.447 0-1.91-.038-.453-.037-.714-.106-.911-.207a2.498 2.498 0 0 1-.984-1.017c-.1-.197-.17-.458-.207-.911C5.75 13.647 5.75 13.053 5.75 12.2z" stroke="currentColor" strokeWidth="var(--icon-stroke-width)" strokeLinecap="round"></path>
      <path className="remove-icon-top" d="M4.25 6h11.5M8 5.25a2 2 0 1 1 4 0" stroke="currentColor" strokeWidth="var(--icon-stroke-width)" strokeLinecap="round" strokeLinejoin="round"></path>
    </svg>
   
  )
}

function DiscountIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M7 7h.01M17 17h.01M7 17L17 7M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  )
}
