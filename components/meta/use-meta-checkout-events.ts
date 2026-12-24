'use client'

import { useEffect, useRef } from 'react'
import { ensureTrackingContext, oncePerTab, pixelCall, releaseOncePerTab } from '@/lib/tracking/browser'

interface TrackingResponse {
  eventId?: string
  customData?: Record<string, unknown>
  skipped?: boolean
}

/** Contact details sent with InitiateCheckout to raise Event Match Quality. */
export interface InitiateCheckoutCustomer {
  email?: string
  phone?: string
  firstName?: string
  lastName?: string
  city?: string
  postalCode?: string
  country?: string
  province?: string
}

/** Stores the visitor's source on the session when the checkout opens. Sends no Meta event. */
export function useAttributionCapture(sessionId: string | undefined, enabled: boolean): void {
  useEffect(() => {
    if (!sessionId || !enabled) return
    const flag = `rotmina_attr_${sessionId}`
    if (!oncePerTab(flag)) return
    fetch('/api/checkout/attribution', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, context: ensureTrackingContext() }),
      keepalive: true,
    })
      .then((res) => { if (!res.ok) releaseOncePerTab(flag) })
      .catch(() => releaseOncePerTab(flag))
  }, [sessionId, enabled])
}

/**
 * InitiateCheckout, once per checkout session.
 *
 * Fired once the customer has submitted the information step (enabled turns
 * true), so the event carries email, phone, name and address — not only the
 * anonymous identifiers (fbp/fbc, IP, user agent).
 *
 * The server owns the event_id (a UUID stored in the idempotency ledger): it
 * sends the CAPI event and returns the id, which the browser reuses for
 * fbq(..., { eventID }) so Meta deduplicates the pair. A sessionStorage flag
 * and a ref keep refreshes and re-renders from firing it again.
 */
export function useInitiateCheckoutTracking(
  sessionId: string | undefined,
  enabled: boolean,
  customer?: InitiateCheckoutCustomer,
): void {
  const started = useRef(false)
  const customerRef = useRef(customer)
  customerRef.current = customer

  useEffect(() => {
    if (!sessionId || !enabled || started.current) return
    started.current = true
    const flag = `rotmina_meta_ic_${sessionId}`
    if (!oncePerTab(flag)) return

    const context = ensureTrackingContext()
    const c = customerRef.current
    const customer = c
      ? {
          email: c.email || undefined,
          phone: c.phone || undefined,
          firstName: c.firstName || undefined,
          lastName: c.lastName || undefined,
          city: c.city || undefined,
          postalCode: c.postalCode || undefined,
          country: c.country || undefined,
          province: c.province || undefined,
        }
      : undefined
    const body = JSON.stringify({ sessionId, context, customer })
    // Safe to repeat: the ledger sends each session's event at most once.
    const send = async (attempt = 1): Promise<TrackingResponse> => {
      let retry = true
      try {
        const res = await fetch('/api/meta/initiate-checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true,
        })
        if (res.ok) return (await res.json()) as TrackingResponse
        retry = res.status >= 500
        throw new Error(`HTTP ${res.status}`)
      } catch (err) {
        if (!retry || attempt >= 3) throw err
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
        return send(attempt + 1)
      }
    }
    send()
      .then((data) => {
        if (data.skipped || !data.eventId || !data.customData) return
        pixelCall('track', 'InitiateCheckout', data.customData, { eventID: data.eventId })
      })
      .catch(() => {
        // Let a page reload try again; tracking never surfaces to the customer.
        started.current = false
        releaseOncePerTab(flag)
      })
  }, [sessionId, enabled])
}

/**
 * Browser-side Purchase on the thank-you page, with the same deterministic
 * event_id (purchase_<sessionId>) as the server event sent by the payment
 * confirmation. Polls briefly in case the page loads before the callback has
 * marked the session paid.
 */
export function usePurchaseTracking(sessionId: string | null | undefined): void {
  const started = useRef(false)

  useEffect(() => {
    if (!sessionId || started.current) return
    started.current = true
    const flag = `rotmina_meta_purchase_${sessionId}`
    if (!oncePerTab(flag)) return

    let attempt = 0
    const poll = async (): Promise<void> => {
      attempt += 1
      let retry = false
      try {
        const res = await fetch(`/api/meta/purchase?sessionId=${encodeURIComponent(sessionId)}`, { cache: 'no-store' })
        if (res.ok) {
          const data = (await res.json()) as TrackingResponse
          if (data.eventId && data.customData) {
            pixelCall('track', 'Purchase', data.customData, { eventID: data.eventId })
            return
          }
        }
        // 409 = not paid yet (callback still in flight): worth another look.
        retry = res.status === 409 || res.status >= 500
      } catch {
        retry = true
      }
      if (retry && attempt < 6) {
        setTimeout(() => void poll(), 2000)
      } else {
        releaseOncePerTab(flag)
      }
    }
    void poll()
  }, [sessionId])
}
