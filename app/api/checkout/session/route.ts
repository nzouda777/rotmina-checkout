import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { separateGiftCardItems } from '@/lib/gift-card-utils'
import { getShippingSettings, computeShippingFee } from '@/lib/shipping-settings'
import { getTaxRules, getTaxRateForCountry } from '@/lib/tax-rules'
import { getExchangeRate, convertCart, toPayableCurrency, isPayableCurrency, type PayableCurrency } from '@/lib/currency'

function sanitizeShopDomain(shop: string): string {
  return shop.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

async function enrichItemsWithProductImages(items: any[]): Promise<any[]> {
  const accessToken = process.env.SHOPIFY_ACCESS_TOKEN
  const shopDomain = sanitizeShopDomain(process.env.SHOPIFY_STORE_DOMAIN || '')
  const apiVersion = process.env.SHOPIFY_API_VERSION || '2024-04'

  if (!accessToken || !shopDomain) {
    console.warn('[IMAGES] Missing SHOPIFY_ACCESS_TOKEN or SHOPIFY_STORE_DOMAIN — skipping product image fetch')
    return items
  }

  const uniqueIds = [...new Set(
    items.map((i) => String(i.product_id || '').replace(/\D/g, '')).filter(Boolean)
  )]

  if (uniqueIds.length === 0) {
    console.warn('[IMAGES] No product_id found on cart items — cannot fetch product images')
    return items
  }

  const results = await Promise.allSettled(
    uniqueIds.map(async (numericId) => {
      const res = await fetch(
        `https://${shopDomain}/admin/api/${apiVersion}/products/${numericId}.json?fields=id,image`,
        { headers: { 'X-Shopify-Access-Token': accessToken } }
      )
      if (!res.ok) {
        console.warn(`[IMAGES] Failed to fetch product ${numericId}: ${res.status}`)
        return null
      }
      const data = await res.json()
      const src: string | null = data.product?.image?.src ?? null
      console.log(`[IMAGES] Product ${numericId} main image: ${src}`)
      return src ? { id: numericId, src } : null
    })
  )

  const imageMap: Record<string, string> = {}
  results.forEach((r) => {
    if (r.status === 'fulfilled' && r.value) {
      imageMap[r.value.id] = r.value.src
    }
  })

  return items.map((item) => {
    const numericId = String(item.product_id || '').replace(/\D/g, '')
    const mainImage = imageMap[numericId] ?? item.product?.featured_image ?? item.image ?? null
    return { ...item, product: { ...item.product, featured_image: mainImage } }
  })
}

const ALLOWED_ORIGINS = [
  'https://rotmina-israel.myshopify.com',
  'https://step-devserver.com',
  'https://rotmina.com.il',
  'https://www.rotmina.com.il',
  'https://rotmina.com',
  'https://www.rotmina.com'
]

function getCorsHeaders(request: Request | NextRequest) {
  const origin = request.headers.get('origin')
  const isAllowed = ALLOWED_ORIGINS.includes(origin || '')
  return {
    'Access-Control-Allow-Origin': isAllowed ? origin! : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, ngrok-skip-browser-warning',
    'Access-Control-Allow-Credentials': 'true',
  }
}

function corsResponse(request: NextRequest, data: any, status: number = 200) {
  return NextResponse.json(data, {
    status,
    headers: getCorsHeaders(request),
  })
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const {
      shop: bodyShop,
      idempotency_key,
      idempotencyKey: bodyIdempotencyKey,
      cart,
      customer: bodyCustomer,
      shopify_discount: bodyShopifyDiscount,
    } = body

    const shop = bodyShop || process.env.SHOPIFY_STORE_DOMAIN
    const idempotencyKey = bodyIdempotencyKey || idempotency_key || Math.random().toString(36).substring(2) + Date.now().toString(36)

    // Calculate currency conversion if cart is not originally ILS
    // Shopify cart can have 'currency' or 'currency_code'
    const originalCurrency = (cart?.currency || cart?.currency_code || 'ILS').toUpperCase();
    console.log(`[CURRENCY] Detected original currency: ${originalCurrency}`);
    const rate = await getExchangeRate(originalCurrency, 'ILS');
    console.log(`[CURRENCY] Conversion rate to ILS: ${rate}`);

    // Handle raw Shopify cart format if detected (prices in cents)
    let finalCart = cart
    if (cart && (cart.token || cart.items) && !cart.subtotal) {
      console.log(`[CURRENCY] Processing raw Shopify cart in cents. Total price in cents: ${cart.total_price}`);

      // Log the FULL cart object keys so we can see every field Shopify sends
      console.log(`[DISCOUNT] Full cart keys: ${Object.keys(cart).join(', ')}`)
      console.log(`[DISCOUNT] Raw cart discount fields:`, JSON.stringify({
        total_discount: cart.total_discount,
        discount_codes: cart.discount_codes,
        discounts: cart.discounts,
        cart_level_discount_applications: cart.cart_level_discount_applications,
        original_total_price: cart.original_total_price,
        total_price: cart.total_price,
        items_subtotal_price: cart.items_subtotal_price,
      }))

      // --- Discount detection (all known Shopify mechanisms) ---
      // 1. Explicit discount_codes / discounts array (manual codes added to cart)
      const rawDiscountCodes: { code: string; amount: string; type: string }[] =
        cart.discount_codes || cart.discounts || []

      // 2. cart_level_discount_applications (automatic discounts + script discounts)
      const cartLevelApps: any[] = cart.cart_level_discount_applications || []

      // 3. original_total_price vs total_price — most reliable: covers everything
      const originalTotal = Number(cart.original_total_price || 0)
      const currentTotal  = Number(cart.total_price || 0)
      const priceDropDiscount = originalTotal > 0 && originalTotal > currentTotal
        ? originalTotal - currentTotal
        : 0

      // 4. explicit total_discount field
      const explicitDiscount = Number(cart.total_discount || 0)

      // Combine: any signal means a discount is active
      const shopifyDiscountAmountCents = explicitDiscount || priceDropDiscount
      const hasShopifyDiscount = shopifyDiscountAmountCents > 0 || rawDiscountCodes.length > 0 || cartLevelApps.length > 0

      // Build codes: prefer cart_level_discount_applications (has title + amount + value_type).
      // Newer Shopify carts put only { code, applicable } in discount_codes with no amount/type.
      let shopifyDiscountCodes: { code: string; amount: string; type: string }[]
      if (cartLevelApps.length > 0) {
        shopifyDiscountCodes = cartLevelApps.map((app: any) => ({
          code: app.title || (rawDiscountCodes[0] as any)?.code || '',
          amount: String((app.total_allocated_amount || shopifyDiscountAmountCents) / 100),
          type: app.value_type || 'fixed_amount',
        }))
      } else {
        shopifyDiscountCodes = (rawDiscountCodes as any[])
          .filter((dc) => dc.code)
          .map((dc) => ({
            code: dc.code || '',
            amount: String(shopifyDiscountAmountCents / 100),
            type: dc.type || 'fixed_amount',
          }))
      }

      console.log(`[DISCOUNT] hasShopifyDiscount=${hasShopifyDiscount} amountCents=${shopifyDiscountAmountCents} codes=${JSON.stringify(shopifyDiscountCodes)}`)

      finalCart = {
        items: (cart.items || []).map((item: any) => ({
          id: String(item.id),
          variant_id: item.variant_id,
          product_id: item.product_id,
          handle: item.handle,
          url: item.url,
          title: item.title,
          quantity: item.quantity,
          price: Math.round((item.price / 100) * rate * 100) / 100,
          image: item.image,
          product: {
            featured_image: item.featured_image?.url ?? item.image ?? null,
          },
          variant: item.variant_title,
          sku: item.sku,
          properties: item.properties || undefined,
        })),
        subtotal: Math.round((cart.total_price / 100) * rate * 100) / 100,
        shipping: 0,
        tax: 0,
        total: Math.round((cart.total_price / 100) * rate * 100) / 100,
        currency: 'ILS',
        ...(hasShopifyDiscount
          ? {
              shopify_discount: {
                amount: Math.round((shopifyDiscountAmountCents / 100) * rate * 100) / 100,
                codes: shopifyDiscountCodes,
              },
            }
          : {}),
      }
      console.log(`[CURRENCY] Converted raw total to ILS: ${finalCart.total}`);
    } else if (finalCart && rate !== 1) {
      console.log(`[CURRENCY] Converting pre-formatted cart. Original total: ${finalCart.total}`);
      // If it's the pre-formatted cart but had a different currency (prices in decimal)
      finalCart.items = (finalCart.items || []).map((item: any) => ({
        ...item,
        price: Math.round(item.price * rate * 100) / 100
      }));
      finalCart.subtotal = Math.round(finalCart.subtotal * rate * 100) / 100;
      finalCart.total = Math.round(finalCart.total * rate * 100) / 100;
      if (finalCart.shipping) finalCart.shipping = Math.round(finalCart.shipping * rate * 100) / 100;
      if (finalCart.tax) finalCart.tax = Math.round(finalCart.tax * rate * 100) / 100;
      console.log(`[CURRENCY] Converted formatted total to ILS: ${finalCart.total}`);
    }

    // For pre-formatted carts, detect discount from any known field
    if (finalCart && !finalCart.shopify_discount) {
      const preDiscountCodes: { code: string; amount: string; type: string }[] =
        finalCart.discount_codes || finalCart.discounts || []
      const preDiscountAmount = Number(finalCart.total_discount || 0)
      const preCartApps: any[] = finalCart.cart_level_discount_applications || []
      const preOriginal = Number(finalCart.original_total_price || 0)
      const preCurrent  = Number(finalCart.total || 0)
      const prePriceDrop = preOriginal > 0 && preOriginal > preCurrent ? preOriginal - preCurrent : 0
      const preTotalDiscount = preDiscountAmount || prePriceDrop

      let allPreCodes: { code: string; amount: string; type: string }[]
      if (preCartApps.length > 0) {
        allPreCodes = preCartApps.map((app: any) => ({
          code: app.title || (preDiscountCodes[0] as any)?.code || '',
          amount: String((app.total_allocated_amount || preTotalDiscount) / 100),
          type: app.value_type || 'fixed_amount',
        }))
      } else {
        allPreCodes = (preDiscountCodes as any[])
          .filter((dc) => dc.code)
          .map((dc) => ({
            code: dc.code || '',
            amount: String(preTotalDiscount / 100),
            type: dc.type || 'fixed_amount',
          }))
      }
      if (preTotalDiscount > 0 || allPreCodes.length > 0) {
        console.log(`[DISCOUNT] Pre-formatted cart discount detected: amount=${preTotalDiscount} codes=${JSON.stringify(allPreCodes)}`)
        finalCart.shopify_discount = { amount: preTotalDiscount, codes: allPreCodes }
      }
    }

    // If the client (Shopify script) passed discount info, merge it in.
    // We always apply client codes when they have richer data (code + amount + type from
    // cart_level_discount_applications). Amount falls back to server detection if zero.
    if (bodyShopifyDiscount) {
      const clientAmountILS = Math.round((bodyShopifyDiscount.amountCents / 100) * rate * 100) / 100
      const clientCodes: { code: string; amount: string; type: string }[] = bodyShopifyDiscount.codes || []
      const hasRicherCodes = clientCodes.length > 0 && clientCodes[0].amount && clientCodes[0].type
      if (!finalCart.shopify_discount) {
        if (clientAmountILS > 0 || clientCodes.length > 0) {
          finalCart.shopify_discount = { amount: clientAmountILS, codes: clientCodes }
          console.log(`[DISCOUNT] Set from client-provided discount: amount=${clientAmountILS}`)
        }
      } else if (hasRicherCodes) {
        // Server set the discount but client has richer codes — replace just the codes
        finalCart.shopify_discount = { ...finalCart.shopify_discount, codes: clientCodes }
        console.log(`[DISCOUNT] Enriched server discount codes with client data`)
      }
    }

    if (!shop || !finalCart) {
      console.error('Missing fields:', {
        hasShop: !!shop,
        hasCart: !!finalCart,
        body
      })
      return corsResponse(request, { error: 'Missing required fields' }, 400)
    }

    // Fetch main product images from Shopify Admin API and enrich each item
    finalCart.items = await enrichItemsWithProductImages(finalCart.items || [])

    // ── Language and currency are two independent axes ───────────────────────
    // Language comes from the storefront locale ('en', 'en-US', 'he', 'he-IL')
    // and decides the SHIPPING POLICY: Hebrew is the domestic market, English is
    // international. Currency is whatever the storefront was displaying when the
    // customer clicked through — BUCKS's selection, reported by
    // public/shopify-checkout-button.liquid.
    //
    // These used to be collapsed into one ("English ⇒ USD"), which meant an
    // English customer shopping in ILS got a session created in USD and then
    // converted straight back to ILS by the client. That ILS→USD→ILS round trip
    // rounds to cents twice — once per item and once on the subtotal — so the
    // checkout showed totals that no longer matched the storefront. Creating the
    // session directly in the requested currency removes the round trip: when
    // the target is already ILS the rate is exactly 1 and nothing is touched.
    const localeParam: string = body.locale || body.language || ''
    const localeLang = localeParam.split('-')[0].toLowerCase()
    const language: 'en' | 'he' = localeLang === 'en' ? 'en' : 'he'

    const requestedCurrency = String(body.currency || '').toUpperCase()
    const targetCurrency: PayableCurrency = isPayableCurrency(requestedCurrency)
      ? (requestedCurrency as PayableCurrency)
      : language === 'en'
        ? 'USD'
        : 'ILS'
    console.log(`[CURRENCY] language=${language} requested=${requestedCurrency || '(none)'} → target=${targetCurrency}`)

    const round2 = (n: number) => Math.round((n || 0) * 100) / 100

    // ── Shipping logic ───────────────────────────────────────────────────────
    // Gift card-only orders are digital → always free shipping.
    // Hebrew (domestic): free above the threshold, otherwise a flat fee — both
    //   configured in ILS.
    // English (international): a flat fee, configured in USD.
    // Values are editable in Admin → Shipping.
    const shippingCfg = await getShippingSettings()
    const { regularItems: regularCartItems } = separateGiftCardItems(finalCart.items || [])
    const isGiftCardOnlyCart = regularCartItems.length === 0 && (finalCart.items || []).length > 0

    // finalCart is still denominated in ILS here. The free-shipping threshold is
    // configured in ILS, so the comparison has to happen before conversion.
    // Use the displayed price (pre-Shopify-discount) for the threshold: Shopify's
    // total_price is already post-discount, so we add any discount back so the
    // threshold reflects what the customer sees in their cart.
    const displayedSubtotalILS = (finalCart.subtotal || 0) + (finalCart.shopify_discount?.amount || 0)

    // ── Convert the cart body ILS → target currency, exactly once ─────────────
    const rateToTarget = await getExchangeRate('ILS', targetCurrency)
    if (rateToTarget !== 1) {
      console.log(`[CURRENCY] Converting ILS → ${targetCurrency} (rate: ${rateToTarget})`)
      finalCart.items = (finalCart.items || []).map((item: any) => ({
        ...item,
        price: round2(item.price * rateToTarget),
      }))
      finalCart.subtotal = round2(finalCart.subtotal * rateToTarget)
      if (finalCart.shopify_discount?.amount) {
        finalCart.shopify_discount.amount = round2(finalCart.shopify_discount.amount * rateToTarget)
      }
    }

    // Shipping is derived in the target currency rather than converted along
    // with the cart, so each configured tariff stays exact in its own currency.
    // No country yet at this point — the customer hasn't reached the address
    // step — so the language stands in as the provisional market, and the
    // apply-tax PATCH recomputes this once the real country is known.
    finalCart.shipping = computeShippingFee({
      cfg: shippingCfg,
      country: null,
      language,
      displayedSubtotal: displayedSubtotalILS * rateToTarget,
      isGiftCardOnlyCart,
      ilsToCart: rateToTarget,
      usdToCart: await getExchangeRate('USD', targetCurrency),
    })

    // Tax (on the shipping fee) is applied later via PATCH when the customer
    // selects their country.
    finalCart.tax = 0
    finalCart.total = round2(finalCart.subtotal + finalCart.shipping + finalCart.tax)
    finalCart.currency = targetCurrency
    finalCart.language = language

    console.log(`[SESSION] Final cart shopify_discount before INSERT:`, JSON.stringify(finalCart.shopify_discount ?? null))
    console.log(`[SESSION] Final cart total: ${finalCart.total} | subtotal: ${finalCart.subtotal}`)

    const supabase = await createClient()

    const insertPayload: Record<string, any> = {
      shop,
      // order_id stays empty until the Shopify order exists: the payment
      // callbacks rely on it to know whether the order still has to be created.
      idempotency_key: idempotencyKey,
      cart: finalCart,
      amount: finalCart.total,
      currency: finalCart.currency || 'ILS',
      status: 'pending',
    }
    if (bodyCustomer) insertPayload.customer = bodyCustomer

    const { data, error } = await supabase
      .from('payment_sessions')
      .insert(insertPayload)
      .select()
      .single()

    if (error) {
      // The storefront checkout button retries a failed session request with
      // the SAME idempotency key (see public/shopify-checkout-button.liquid), so
      // a response lost in transit — timeout, connection dropped mid-flight on
      // mobile — comes back here as a unique violation on idempotency_key: the
      // first insert did land, only its reply never arrived. Hand back that
      // session instead of a 500, otherwise a flaky network turns a checkout
      // that actually succeeded into a visible error for the customer.
      if ((error as { code?: string }).code === '23505') {
        const { data: existing } = await supabase
          .from('payment_sessions')
          .select('id')
          .eq('idempotency_key', idempotencyKey)
          .single()

        if (existing) {
          console.log(`[SESSION] Idempotent replay for key ${idempotencyKey} → existing session ${existing.id}`)
          return corsResponse(request, { sessionId: existing.id })
        }
      }

      console.error('Error creating session:', error)
      return corsResponse(
        request,
        { error: 'Failed to create payment session' },
        500
      )
    }

    return corsResponse(request, { sessionId: data.id })
  } catch (error) {
    console.error('Session creation error:', error)
    return corsResponse(
      request,
      { error: 'Internal server error' },
      500
    )
  }
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const sessionId = searchParams.get('id')

    if (!sessionId) {
      return corsResponse(
        request,
        { error: 'Session ID required' },
        400
      )
    }

    const supabase = await createClient()

    const { data, error } = await supabase
      .from('payment_sessions')
      .select('*')
      .eq('id', sessionId)
      .single()

    if (error || !data) {
      return corsResponse(
        request,
        { error: 'Session not found' },
        404
      )
    }

    // Enrich product images on every load (covers sessions created before this fix)
    const enrichedCart = {
      ...data.cart,
      items: await enrichItemsWithProductImages(data.cart?.items || []),
    }

    return corsResponse(request, { ...data, cart: enrichedCart })
  } catch (error) {
    console.error('Session fetch error:', error)
    return corsResponse(
      request,
      { error: 'Internal server error' },
      500
    )
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json()

    // ── Sync checkout UI language ─────────────────────────────────────────────
    // The customer can switch the checkout language after the session was
    // created (or created it via a Shopify locale that doesn't match). This
    // keeps cart.language up to date so the post-payment receipt/confirmation
    // email are sent in whatever language the customer actually checked out in.
    if (body.type === 'set-language') {
      const { sessionId, lang } = body
      if (!sessionId || !lang) {
        return corsResponse(request, { error: 'Missing sessionId or lang' }, 400)
      }
      const normalizedLang = lang === 'en' ? 'en' : 'he'

      const supabase = await createClient()
      const { data: session, error: fetchError } = await supabase
        .from('payment_sessions')
        .select('*')
        .eq('id', sessionId)
        .single()

      if (fetchError || !session) {
        return corsResponse(request, { error: 'Session not found' }, 404)
      }

      if ((session.cart?.language || null) === normalizedLang) {
        return corsResponse(request, { ...session })
      }

      const updatedCart = { ...session.cart, language: normalizedLang }
      const { data: updated, error: updateError } = await supabase
        .from('payment_sessions')
        .update({ cart: updatedCart })
        .eq('id', sessionId)
        .select()
        .single()

      if (updateError || !updated) {
        return corsResponse(request, { error: 'Failed to update session language' }, 500)
      }

      return corsResponse(request, { ...updated, cart: updatedCart })
    }

    // ── Remove a line item from the cart ──────────────────────────────────────
    if (body.type === 'remove-item') {
      const { sessionId, itemId } = body
      if (!sessionId || !itemId) {
        return corsResponse(request, { error: 'Missing sessionId or itemId' }, 400)
      }

      const supabase = await createClient()
      const { data: session, error: fetchError } = await supabase
        .from('payment_sessions')
        .select('*')
        .eq('id', sessionId)
        .single()

      if (fetchError || !session) {
        return corsResponse(request, { error: 'Session not found' }, 404)
      }

      if (session.status === 'paid' || session.status === 'processing') {
        return corsResponse(request, { error: 'Cannot modify a cart that is already being processed' }, 400)
      }

      const cart = session.cart as any
      const items = (cart.items || []) as any[]

      if (items.length <= 1) {
        return corsResponse(request, { error: 'Cannot remove the last item from the cart' }, 400)
      }

      const remainingItems = items.filter((item) => String(item.id) !== String(itemId))
      if (remainingItems.length === items.length) {
        return corsResponse(request, { error: 'Item not found in cart' }, 404)
      }

      const subtotal = Math.round(remainingItems.reduce((sum, item) => sum + item.price * item.quantity, 0) * 100) / 100
      const cartCurrencyUpper = ((cart.currency as string) || 'ILS').toUpperCase()

      const shippingCfg = await getShippingSettings()
      const { regularItems } = separateGiftCardItems(remainingItems)
      const isGiftCardOnlyCart = regularItems.length === 0 && remainingItems.length > 0

      // Same policy as session creation and apply-tax: destination country first,
      // language as the fallback when the customer hasn't submitted an address
      // yet. Keying this on the cart CURRENCY (as it previously did) meant an
      // English cart denominated in ILS lost its international fee the moment a
      // line item was removed, dropping to the Israeli domestic rules.
      const [ilsToCart, usdToCart] = await Promise.all([
        getExchangeRate('ILS', cartCurrencyUpper),
        getExchangeRate('USD', cartCurrencyUpper),
      ])
      const shipping = computeShippingFee({
        cfg: shippingCfg,
        country: (cart.shipping_country as string) || null,
        language: cart.language === 'en' ? 'en' : 'he',
        displayedSubtotal: subtotal + (cart.shopify_discount?.amount || 0),
        isGiftCardOnlyCart,
        ilsToCart,
        usdToCart,
      })

      // Tax was applied earlier (apply-tax PATCH) as taxableSubtotal * countryRate.
      // Rather than re-deriving the rate, scale the existing tax amount by how
      // much the taxable subtotal shrank — equivalent result, no extra lookup.
      // Only relevant once the cart has left ILS (tax is always 0 for ILS carts).
      let tax = 0
      if (cartCurrencyUpper !== 'ILS' && Number(cart.tax) > 0) {
        const { regularItems: previousRegularItems } = separateGiftCardItems(items)
        const previousTaxableSubtotal = previousRegularItems.reduce((sum, item) => sum + item.price * item.quantity, 0)
        const newTaxableSubtotal = regularItems.reduce((sum, item) => sum + item.price * item.quantity, 0)
        if (previousTaxableSubtotal > 0) {
          tax = Math.round((Number(cart.tax) * (newTaxableSubtotal / previousTaxableSubtotal)) * 100) / 100
        }
      }

      const total = Math.round((subtotal + shipping + tax) * 100) / 100

      const updatedCart = {
        ...cart,
        items: remainingItems,
        subtotal,
        shipping,
        tax,
        total,
      }

      const { data: updated, error: updateError } = await supabase
        .from('payment_sessions')
        .update({ cart: updatedCart, amount: total })
        .eq('id', sessionId)
        .select()
        .single()

      if (updateError || !updated) {
        return corsResponse(request, { error: 'Failed to remove item from cart' }, 500)
      }

      return corsResponse(request, { ...updated, cart: updatedCart })
    }

    // ── Apply country-based tax ───────────────────────────────────────────────
    if (body.type === 'apply-tax') {
      const { sessionId, country } = body
      if (!sessionId || !country) {
        return corsResponse(request, { error: 'Missing sessionId or country' }, 400)
      }

      const supabase = await createClient()
      const { data: session, error: fetchError } = await supabase
        .from('payment_sessions')
        .select('*')
        .eq('id', sessionId)
        .single()

      if (fetchError || !session) {
        return corsResponse(request, { error: 'Session not found' }, 404)
      }

      const taxRules = await getTaxRules()
      const taxRate = getTaxRateForCountry(taxRules, country)
      const cart = session.cart as any
      const { regularItems } = separateGiftCardItems(cart.items || [])
      const taxableSubtotal = regularItems.reduce((sum: number, item: any) => sum + item.price * item.quantity, 0)
      const taxAmount = Math.round(taxableSubtotal * (taxRate / 100) * 100) / 100

      // This is the first moment the real shipping destination is known, so the
      // provisional fee picked at session creation (from the checkout language)
      // is replaced with one based on the actual country. The country is stored
      // on the cart so later mutations — removing a line item — keep applying the
      // same policy instead of falling back to the language or the currency.
      const cartCurrency = ((cart.currency as string) || 'ILS').toUpperCase()
      const shippingCfg = await getShippingSettings()
      const [ilsToCart, usdToCart] = await Promise.all([
        getExchangeRate('ILS', cartCurrency),
        getExchangeRate('USD', cartCurrency),
      ])
      const shipping = computeShippingFee({
        cfg: shippingCfg,
        country,
        language: cart.language === 'en' ? 'en' : 'he',
        displayedSubtotal: (cart.subtotal || 0) + (cart.shopify_discount?.amount || 0),
        isGiftCardOnlyCart: regularItems.length === 0 && (cart.items || []).length > 0,
        ilsToCart,
        usdToCart,
      })

      const updatedCart = {
        ...cart,
        shipping_country: country,
        shipping,
        tax: taxAmount,
        total: Math.round(((cart.subtotal || 0) + shipping + taxAmount) * 100) / 100,
      }

      console.log(`[SESSION PATCH] apply-tax: country=${country} rate=${taxRate}% taxableSubtotal=${taxableSubtotal} tax=${taxAmount} shipping=${shipping} ${cartCurrency}`)

      const { data: updated, error: updateError } = await supabase
        .from('payment_sessions')
        .update({ cart: updatedCart, amount: updatedCart.total })
        .eq('id', sessionId)
        .select()
        .single()

      if (updateError || !updated) {
        return corsResponse(request, { error: 'Failed to apply tax to session' }, 500)
      }

      return corsResponse(request, { ...updated, cart: updatedCart })
    }

    // ── Currency conversion ───────────────────────────────────────────────────
    const { sessionId, targetCurrency } = body

    if (!sessionId || !targetCurrency) {
      return corsResponse(request, { error: 'Missing sessionId or targetCurrency' }, 400)
    }

    // The session actually converts to whatever currency the client asks for
    // (ILS/USD/EUR/GBP/CAD/CHF/AUD are all real, chargeable currencies — see
    // lib/currency.ts). Anything outside that list falls back to USD.
    const requested = (targetCurrency as string).toUpperCase()
    const normalized = toPayableCurrency(requested)
    if (requested !== normalized) {
      console.log(`[SESSION PATCH] Requested currency ${requested} is not supported → using ${normalized}`)
    }

    const supabase = await createClient()
    const { data: session, error: fetchError } = await supabase
      .from('payment_sessions')
      .select('*')
      .eq('id', sessionId)
      .single()

    if (fetchError || !session) {
      return corsResponse(request, { error: 'Session not found' }, 404)
    }

    const currentCurrency = ((session.cart?.currency as string) || 'ILS').toUpperCase()
    if (currentCurrency === normalized) {
      return corsResponse(request, { ...session })
    }

    const rate = await getExchangeRate(currentCurrency, normalized)
    console.log(`[SESSION PATCH] Converting ${currentCurrency} → ${normalized} | rate: ${rate}`)

    const convertedCart = convertCart(session.cart, normalized, rate)

    const { data: updated, error: updateError } = await supabase
      .from('payment_sessions')
      .update({ cart: convertedCart, amount: convertedCart.total, currency: normalized })
      .eq('id', sessionId)
      .select()
      .single()

    if (updateError || !updated) {
      return corsResponse(request, { error: 'Failed to update session currency' }, 500)
    }

    return corsResponse(request, { ...updated, cart: convertedCart })
  } catch (error) {
    console.error('Session currency PATCH error:', error)
    return corsResponse(request, { error: 'Internal server error' }, 500)
  }
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 204,
    headers: getCorsHeaders(request),
  })
}
