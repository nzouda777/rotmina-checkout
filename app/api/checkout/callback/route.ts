import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createShopifyOrder } from '@/lib/shopify'
import { claimOrderCreation, saveCreatedOrder, waitForPaidSession } from '@/lib/shopify-order-claim'
import { isShopifyOrderId } from '@/lib/shopify-order-id'
import { generateGiftCardsForOrder } from '@/lib/gift-cards'
import { sendOrderConfirmationEmail, sendAdminOrderNotification } from '@/lib/email'
import { detectPaymentMethod } from '@/lib/morning'
import { issueSessionReceipt, paidReceiptAmount } from '@/lib/morning-receipts'
import { recordSessionDiscountUsage } from '@/lib/coupons'
import { buildLocalizedReceiptItems } from '@/lib/product-titles'
import { withCurrencyParam } from '@/lib/currency'
import type { PaymentSession, CustomerInfo } from '@/lib/types'
import { tranzilaCodeMessage } from '@/lib/tranzila-codes'
import { gatewayMessage } from '@/lib/tranzila-response'
import { trackPurchaseForSession } from '@/lib/meta-capi/events'
import { alertIfPaidWithoutOrder, alertOrderFailure } from '@/lib/order-alerts'


// Callback from Tranzila after payment (hosted fields success_url / fail_url)
export async function POST(request: NextRequest) {
  const logId = Math.random().toString(36).substring(7)
  console.log(`[CALLBACK][${logId}] Tranzila callback received`)
  let callbackSessionId: string | undefined

  try {
    const formData = await request.formData()
    const params: Record<string, string> = {}

    formData.forEach((value, key) => {
      params[key] = value.toString()
    })

    console.log(`[CALLBACK][${logId}] Params received:`, JSON.stringify(params))

    const { Response: responseCode, index, ConfirmationCode } = params

    if (!index && !params.merchant_data) {
      console.error(`[CALLBACK][${logId}] Missing both index and merchant_data`)
      return NextResponse.json({ error: 'Missing transaction reference' }, { status: 400 })
    }

    const supabase = await createClient()

    const isSuccess = responseCode === '000'
    console.log(`[CALLBACK][${logId}] Response code: ${responseCode} | isSuccess: ${isSuccess}`)

    // Derive human-readable error before we lose the code
    const errorMsg = !isSuccess
      ? (tranzilaCodeMessage(responseCode) || gatewayMessage(params) || `Payment declined (code: ${responseCode || 'unknown'})`)
      : undefined

    if (errorMsg) {
      console.log(`[CALLBACK][${logId}] Error message: ${errorMsg}`)
    }

    // Try to find the session ID from merchant_data first, fallback to index
    const sessionId = params.merchant_data || index
    callbackSessionId = sessionId

    console.log(`[CALLBACK][${logId}] Looking up session: ${sessionId}`)

    const { data: session, error: fetchError } = await supabase
      .from('payment_sessions')
      .select('*')
      .or(`id.eq.${sessionId},tranzila_transaction_id.eq.${sessionId}`)
      .single()

    if (fetchError || !session) {
      console.error(`[CALLBACK][${logId}] Session not found:`, fetchError, 'sessionId:', sessionId)
      return NextResponse.json({ error: 'Session not found' }, { status: 404 })
    }

    const actualSessionId = session.id
    console.log(`[CALLBACK][${logId}] Session found: ${actualSessionId} | current status: ${session.status} | order_id: ${session.order_id ?? 'none'}`)

    // Idempotency guard — if session is paid AND the Shopify order already exists, just redirect.
    // If paid but order_id is not a real order (order creation failed on a previous attempt), fall through
    // and retry order creation so we don't permanently lose the order.
    if (session.status === 'paid' && isShopifyOrderId(session.order_id)) {
      console.log(`[CALLBACK][${logId}] Session already paid with Shopify order ${session.order_id}, returning success`)
      const baseUrl = process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin
      return breakoutRedirect(
        `${baseUrl}/checkout/success?session=${actualSessionId}&confirmation=${session.tranzila_transaction_id}`,
        actualSessionId
      )
    }

    if (session.status === 'paid' && !isShopifyOrderId(session.order_id)) {
      console.log(`[CALLBACK][${logId}] Session paid but Shopify order missing — retrying order creation`)
    }

    let shopifyOrderId: string | null = null
    let shopifyOrderUrl: string | null = null
    const receiptLang: 'he' | 'en' = session.cart?.language === 'en' ? 'en' : 'he'

    // Use the ConfirmationCode from this callback or fall back to the one already stored
    const txnId = ConfirmationCode || session.tranzila_transaction_id || `TZ-${Date.now()}`

    if (isSuccess) {
      // The browser and Tranzila can both report the same payment.
      const claim = await claimOrderCreation(supabase, actualSessionId)
      if (claim.state !== 'claimed') {
        console.log(`[CALLBACK][${logId}] Order ${claim.state === 'exists' ? `already exists: ${claim.orderId}` : 'already being created by another request'}`)
        await waitForPaidSession(supabase, actualSessionId)
        return breakoutRedirect(
          withCurrencyParam(`https://${session.shop}/pages/success?session=${actualSessionId}`, session.cart?.currency),
          actualSessionId
        )
      }

      if (!session.customer) {
        console.error(`[CALLBACK][${logId}] Cannot create Shopify order: session.customer is null. Session data:`, JSON.stringify({ id: actualSessionId, status: session.status, cart_items: session.cart?.items?.length }))
        alertOrderFailure({
          step: 'shopify_order', sessionId: actualSessionId, source: 'callback',
          error: new Error('Paiement reçu sans coordonnées client : commande Shopify impossible'), details: params,
        })
      } else {
        try {
          console.log(`[CALLBACK][${logId}] Creating Shopify order | txnId: ${txnId}`)
          const order = await createShopifyOrder({
            session: session as PaymentSession,
            customer: session.customer as CustomerInfo,
            transactionId: txnId,
          })
          shopifyOrderId = String(order.id)
          shopifyOrderUrl = withCurrencyParam(
            order.order_status_url || `https://${session.shop}/orders/${order.id}`,
            session.cart?.currency
          )
          console.log(`[CALLBACK][${logId}] ✅ Shopify order created: ${shopifyOrderId} | url: ${shopifyOrderUrl}`)

          // Persist order_id immediately so it is never lost if the full update below fails
          await saveCreatedOrder(supabase, actualSessionId, shopifyOrderId)

          // Send confirmation email (non-blocking)
          const customer = session.customer as CustomerInfo
          // `after`: a bare call can be cut off once the response is sent.
          after(() => sendOrderConfirmationEmail({
            sessionId:    actualSessionId,
            toEmail:      customer.email,
            orderName:    String(order.name || order.id),
            customerName: `${customer.firstName} ${customer.lastName}`,
            items: (session.cart?.items || []).map((item: any) => ({
              title:    item.title,
              quantity: item.quantity,
              price:    item.price,
              image:    item.image,
            })),
            subtotal:  session.cart?.subtotal,
            shipping:  session.cart?.shipping,
            tax:       session.cart?.tax,
            total:     session.cart?.total,
            currency:  session.cart?.currency,
            shippingAddress: {
              address:    customer.address,
              city:       customer.city,
              postalCode: customer.postalCode,
              country:    customer.country,
            },
            orderStatusUrl: shopifyOrderUrl ?? undefined,
            lang: receiptLang,
          }))

          // Send admin notification (non-blocking)
          sendAdminOrderNotification({
            orderName:     String(order.name || order.id),
            customerName:  `${customer.firstName} ${customer.lastName}`,
            customerEmail: customer.email,
            customerPhone: (customer as any).phone,
            items: (session.cart?.items || []).map((item: any) => ({
              title:    item.title,
              quantity: item.quantity,
              price:    item.price,
            })),
            subtotal:  session.cart?.subtotal,
            shipping:  session.cart?.shipping,
            tax:       session.cart?.tax,
            total:     session.cart?.total,
            currency:  session.cart?.currency,
            shippingAddress: {
              address:    customer.address,
              city:       customer.city,
              postalCode: customer.postalCode,
              country:    customer.country,
            },
            paymentMethod:  detectPaymentMethod(session.raw_response),
            orderStatusUrl: shopifyOrderUrl ?? undefined,
          }).catch((adminErr: any) =>
            console.error(`[CALLBACK][${logId}] Admin notification failed (non-fatal):`, adminErr)
          )

          // Send Morning Receipt (non-blocking)
          // `after` keeps the serverless instance alive past the response. A bare
          // fire-and-forget call is killed on Vercel before Morning's two round
          // trips (token, then document) complete — it only appears to work locally.
          after(async () => issueSessionReceipt(`[CALLBACK][${logId}]`, actualSessionId, {
            customerEmail: customer.email,
            customerName: `${customer.firstName} ${customer.lastName}`,
            amount: paidReceiptAmount(session),
            currency: session.cart?.currency,
            paymentMethod: detectPaymentMethod(session.raw_response),
            items: await buildLocalizedReceiptItems(session.cart?.items || [], receiptLang),
            lang: receiptLang,
          }))

          // Generate gift card codes for gift card products in the cart
          try {
            const generatedGiftCards = await generateGiftCardsForOrder({
              items: session.cart?.items || [],
              sessionId: actualSessionId,
              orderId: shopifyOrderId || undefined,
              buyerEmail: customer.email,
              currency: session.cart?.currency,
            })
            if (generatedGiftCards.length > 0) {
              console.log(`[CALLBACK][${logId}] Generated gift cards:`, generatedGiftCards.map((c: any) => c.code))
              // Store generated codes so the frontend polling can surface them on the success page
              await createClient().then(sb => sb
                .from('payment_sessions')
                .update({
                  raw_response: {
                    ...params,
                    shopifyOrderUrl: shopifyOrderUrl || undefined,
                    _gift_card: (session.raw_response as any)?._gift_card || undefined,
                    _coupon: (session.raw_response as any)?._coupon || undefined,
                    _generated_gift_cards: generatedGiftCards.map((c: any) => ({
                      code: c.code, amount: c.original_amount, currency: c.currency,
                    })),
                  },
                })
                .eq('id', actualSessionId)
              ).catch((gcSaveErr: any) =>
                console.error(`[CALLBACK][${logId}] Failed to save generated gift cards (non-fatal):`, gcSaveErr)
              )
            }
          } catch (gcErr: any) {
            console.error(`[CALLBACK][${logId}] Gift card generation error (non-fatal):`, gcErr)
          }
        } catch (err: any) {
          console.error(`[CALLBACK][${logId}] ❌ Shopify order creation failed:`, err?.message || err)
          // shopifyOrderId stays null — session will be marked paid without order_id.
          // Next callback call will retry because idempotency guard now checks order_id too.
        }
      }

      // Mark the discount codes (checkout coupon + Shopify cart codes) as used — once per session
      after(() => recordSessionDiscountUsage(`[CALLBACK][${logId}]`, session))
    }

    const { error: updateError } = await supabase
      .from('payment_sessions')
      .update({
        status: isSuccess ? 'paid' : 'failed',
        error_message: errorMsg ?? null,
        raw_response: {
          ...params,
          shopifyOrderUrl: shopifyOrderUrl || undefined,
          _gift_card: (session.raw_response as any)?._gift_card || undefined,
          _coupon: (session.raw_response as any)?._coupon || undefined,
        },
        // A declined attempt says nothing about the order: leave order_id alone.
        ...(isSuccess ? { order_id: shopifyOrderId } : {}),
        tranzila_transaction_id: txnId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', actualSessionId)

    if (!isSuccess) {
      alertOrderFailure({ step: 'payment', sessionId: actualSessionId, source: 'callback', error: new Error(errorMsg), details: params })
    }

    if (updateError) {
      if (isSuccess) {
        alertOrderFailure({
          step: 'payment', sessionId: actualSessionId, source: 'callback',
          error: new Error(`Client débité, mais session non mise à jour : ${updateError.message}`), details: params,
        })
      }
      console.error(`[CALLBACK][${logId}] DB update failed:`, updateError)
      return NextResponse.json({ error: 'Failed to update session' }, { status: 500 })
    }

    console.log(`[CALLBACK][${logId}] Session updated to: ${isSuccess ? 'paid' : 'failed'} | order_id: ${shopifyOrderId ?? 'none'}`)

    // Meta Purchase (CAPI) — once per session, guarded by the event ledger.
    if (isSuccess) after(() => alertIfPaidWithoutOrder(actualSessionId, 'callback'))
    if (isSuccess) after(() => trackPurchaseForSession(actualSessionId, `[CALLBACK][${logId}]`))

    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin
    const redirectUrl = isSuccess
      ? (shopifyOrderUrl || withCurrencyParam(`https://${session.shop}/pages/success?session=${actualSessionId}`, session.cart?.currency))
      : `${baseUrl}/checkout/error?session=${actualSessionId}`

    return breakoutRedirect(redirectUrl, actualSessionId, errorMsg)
  } catch (error) {
    console.error(`[CALLBACK][${logId}] CRITICAL ERROR:`, error)
    alertOrderFailure({ step: 'payment', sessionId: callbackSessionId, source: 'callback', error })
    return NextResponse.json({ error: 'Callback processing failed' }, { status: 500 })
  }
}

function breakoutRedirect(url: string, sessionId?: string, errorMessage?: string) {
  const safeError = (errorMessage || '').replace(/'/g, "\\'").replace(/"/g, '&quot;')
  return new NextResponse(
    `<html>
      <body>
        <script>
          try {
            var isSuccess = "${url}".includes('/checkout/success') || "${url}".includes('order_status_url') || "${url}".includes('/pages/success');
            var result = {
              type: '3DS_COMPLETE',
              success: isSuccess,
              url: "${url}",
              sessionId: "${sessionId || ''}",
              errorMessage: "${safeError}"
            };
            if (window.parent && window.parent !== window) {
              window.parent.postMessage(result, '*');
            } else if (window.opener) {
              window.opener.postMessage(result, '*');
              window.close();
            } else {
              // Preserve the language setting so the success/error page renders in the right language
              var destUrl = "${url}";
              try {
                var savedLang = localStorage.getItem('rotmina-lang');
                if (savedLang === 'en' || savedLang === 'he') {
                  destUrl += (destUrl.indexOf('?') !== -1 ? '&' : '?') + 'language=' + savedLang;
                }
              } catch(le) {}
              window.location.href = destUrl;
            }
          } catch(e) {
            window.location.href = "${url}";
          }
        </script>
        <p>Processing complete. Redirecting...</p>
      </body>
    </html>`,
    {
      headers: { 'Content-Type': 'text/html' },
    }
  )
}

export async function GET(request: NextRequest) {
  // Handle GET callback from Tranzila (some configurations use GET)
  const { searchParams } = new URL(request.url)
  const params: Record<string, string> = {}
  
  searchParams.forEach((value, key) => {
    params[key] = value
  })

  const formData = new FormData()
  Object.entries(params).forEach(([key, value]) => {
    formData.append(key, value)
  })

  // Reuse POST logic
  const postRequest = new NextRequest(request.url, {
    method: 'POST',
    body: formData,
  })

  return POST(postRequest)
}
