'use client'

import { useEffect, useRef } from 'react'
import { ensureTrackingContext, oncePerTab, pixelCall, releaseOncePerTab } from '@/lib/tracking/browser'

interface TrackingResponse {
  eventId?: string
  customData?: Record<string, unknown>
  skipped?: boolean
}

/**
 * InitiateCheckout, once per checkout session.
 *
 * The server owns the event_id (a UUID stored in the idempotency ledger): it
 * sends the CAPI event and returns the id, which the browser reuses for
 * fbq(..., { eventID }) so Meta deduplicates the pair. A sessionStorage flag
 * and a ref keep refreshes and re-renders from firing it again.
 */
export function useInitiateCheckoutTracking(sessionId: string | undefined, enabled: boolean): void {
  const started = useRef(false)

  useEffect(() => {
    if (!sessionId || !enabled || started.current) return
    started.current = true
    const flag = `rotmina_meta_ic_${sessionId}`
    if (!oncePerTab(flag)) return

    const context = ensureTrackingContext()
    fetch('/api/meta/initiate-checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, context }),
      keepalive: true,
    })
      .then((res) => (res.ok ? (res.json() as Promise<TrackingResponse>) : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (data.skipped || !data.eventId || !data.customData) return
        pixelCall('track', 'InitiateCheckout', data.customData, { eventID: data.eventId })
      })
      .catch(() => {
        // Let a later load try again; tracking never surfaces to the customer.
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
