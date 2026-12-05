'use client'

import Script from 'next/script'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ensureTrackingContext, pixelCall } from '@/lib/tracking/browser'

const PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID ?? ''
const VALID_PIXEL_ID = /^\d{5,20}$/.test(PIXEL_ID)

/**
 * Meta Pixel for the checkout pages.
 *
 * - The tracking context (and our _fbp/_fbc cookies) is resolved BEFORE the
 *   Pixel script is rendered, so the Pixel adopts the storefront's identifiers
 *   instead of creating new ones.
 * - Exactly one PageView per pathname: the initial one and each client-side
 *   navigation; re-renders and React Strict Mode double effects do not repeat it.
 * - Events requested before the Pixel is ready are queued (lib/tracking/browser)
 *   and flushed right after fbq('init').
 */
export function MetaPixel() {
  const pathname = usePathname()
  const [ready, setReady] = useState(false)
  const lastTrackedPath = useRef<string | null>(null)

  useEffect(() => {
    if (!VALID_PIXEL_ID) return
    ensureTrackingContext()
    setReady(true)
  }, [])

  useEffect(() => {
    if (!ready || lastTrackedPath.current === pathname) return
    lastTrackedPath.current = pathname
    pixelCall('track', 'PageView')
  }, [ready, pathname])

  if (!VALID_PIXEL_ID || !ready) return null

  return (
    <Script
      id="meta-pixel"
      strategy="afterInteractive"
      dangerouslySetInnerHTML={{
        __html: `
!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
document,'script','https://connect.facebook.net/en_US/fbevents.js');
if(!window.__rotminaPixelReady){
  fbq('init','${PIXEL_ID}');
  window.__rotminaPixelReady=true;
  var q=window.__rotminaPixelQueue||[];window.__rotminaPixelQueue=[];
  for(var i=0;i<q.length;i++){fbq.apply(null,q[i]);}
}`,
      }}
    />
  )
}
