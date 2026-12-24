// Meta Conversions API client. One entry point: sendMetaEvent().
//
// Guarantees:
//   - never throws: every failure is returned as { ok: false } and logged, so
//     a CAPI outage can never block a payment or an order;
//   - timeout on every attempt (AbortController);
//   - retry with exponential backoff + jitter on network errors, timeouts and
//     5xx; no retry on 4xx (the payload is wrong, retrying cannot fix it);
//   - structured logs without personal data and without the access token.

import {
  hashNormalized,
  normalizeCity,
  normalizeCountry,
  normalizeEmail,
  normalizeExternalId,
  normalizeName,
  normalizePhone,
  normalizeState,
  normalizeZip,
} from './hash'
import type { MetaServerEvent, MetaUserData, MetaUserInput, SendMetaEventInput, SendMetaEventResult } from './types'

export interface MetaCapiConfig {
  pixelId: string
  accessToken: string
  graphApiVersion: string
  testEventCode?: string
}

export interface SendOptions {
  config?: MetaCapiConfig | null
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** Total attempts including the first one (clamped to 1–5). Default 4. */
  maxAttempts?: number
  timeoutMs?: number
  baseDelayMs?: number
  random?: () => number
}

const DEFAULT_GRAPH_VERSION = 'v21.0'

export function getMetaCapiConfig(env: NodeJS.ProcessEnv = process.env): MetaCapiConfig | null {
  const pixelId = env.NEXT_PUBLIC_META_PIXEL_ID?.trim()
  const accessToken = env.META_CAPI_ACCESS_TOKEN?.trim()
  if (!pixelId || !accessToken) return null
  const version = env.META_GRAPH_API_VERSION?.trim() || DEFAULT_GRAPH_VERSION
  return {
    pixelId,
    accessToken,
    graphApiVersion: version.startsWith('v') ? version : `v${version}`,
    testEventCode: env.META_TEST_EVENT_CODE?.trim() || undefined,
  }
}

type LogLevel = 'info' | 'warn' | 'error'

export function logMeta(level: LogLevel, message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ scope: 'meta-capi', level, message, ...fields })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

function arr(v: string | undefined): string[] | undefined {
  return v ? [v] : undefined
}

export function buildUserData(user: MetaUserInput): MetaUserData {
  const country = user.country ? normalizeCountry(user.country) : ''
  const data: MetaUserData = {
    em: arr(hashNormalized(user.email, normalizeEmail)),
    ph: arr(hashNormalized(user.phone, (v) => normalizePhone(v, user.phoneDefaultDialCode))),
    fn: arr(hashNormalized(user.firstName, normalizeName)),
    ln: arr(hashNormalized(user.lastName, normalizeName)),
    ct: arr(hashNormalized(user.city, normalizeCity)),
    st: arr(hashNormalized(user.state, normalizeState)),
    zp: arr(hashNormalized(user.zip, (v) => normalizeZip(v, country))),
    country: arr(hashNormalized(country || undefined, normalizeCountry)),
    external_id: arr(hashNormalized(user.externalId, normalizeExternalId)),
    fbp: user.fbp || undefined,
    fbc: user.fbc || undefined,
    client_ip_address: user.clientIpAddress || undefined,
    client_user_agent: user.clientUserAgent || undefined,
  }
  // Drop undefined keys so the JSON payload stays minimal.
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) as MetaUserData
}

export function buildServerEvent(input: SendMetaEventInput): MetaServerEvent {
  return {
    event_name: input.eventName,
    event_time: input.eventTime ?? Math.floor(Date.now() / 1000),
    event_id: input.eventId,
    ...(input.eventSourceUrl ? { event_source_url: input.eventSourceUrl } : {}),
    action_source: 'website',
    user_data: buildUserData(input.user),
    custom_data: input.customData,
  }
}

/** Retry only what a retry can fix. */
export function isRetryableStatus(status: number): boolean {
  return status >= 500
}

export function backoffDelay(attempt: number, baseDelayMs: number, random: () => number = Math.random): number {
  const exp = baseDelayMs * 2 ** (attempt - 1)
  return Math.round(exp + random() * baseDelayMs)
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

interface GraphResponseBody {
  events_received?: number
  fbtrace_id?: string
  error?: { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string }
}

export async function sendMetaEvent(input: SendMetaEventInput, options: SendOptions = {}): Promise<SendMetaEventResult> {
  const config = options.config === undefined ? getMetaCapiConfig() : options.config
  const logBase = { event_name: input.eventName, event_id: input.eventId }

  if (!config) {
    logMeta('warn', 'CAPI not configured (NEXT_PUBLIC_META_PIXEL_ID / META_CAPI_ACCESS_TOKEN missing), event skipped', logBase)
    return { ok: false, skipped: true, attempts: 0 }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const sleep = options.sleep ?? defaultSleep
  const maxAttempts = Math.min(Math.max(options.maxAttempts ?? 4, 1), 5)
  const timeoutMs = options.timeoutMs ?? 8000
  const baseDelayMs = options.baseDelayMs ?? 400
  const random = options.random ?? Math.random

  let event: MetaServerEvent
  try {
    event = buildServerEvent(input)
  } catch (err) {
    logMeta('error', 'failed to build CAPI event', { ...logBase, error: err instanceof Error ? err.message : String(err) })
    return { ok: false, attempts: 0, error: 'build_failed' }
  }

  const userDataKeys = Object.keys(event.user_data)

  const url = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(config.pixelId)}/events`
  // Token in the body, not the URL, so it never ends up in an access log.
  const body = JSON.stringify({
    data: [event],
    access_token: config.accessToken,
    ...(config.testEventCode ? { test_event_code: config.testEventCode } : {}),
  })

  let lastError = 'unknown'
  let lastStatus: number | undefined
  let lastTrace: string | undefined

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let retryable = true

    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      })
      lastStatus = res.status
      let parsed: GraphResponseBody = {}
      try {
        parsed = (await res.json()) as GraphResponseBody
      } catch {
        parsed = {}
      }
      lastTrace = parsed.fbtrace_id ?? parsed.error?.fbtrace_id

      if (res.ok) {
        logMeta('info', 'CAPI event sent', {
          ...logBase,
          status: res.status,
          attempts: attempt,
          events_received: parsed.events_received,
          fbtrace_id: lastTrace,
          pixel_id: config.pixelId,
          user_data_keys: userDataKeys,
          test_mode: Boolean(config.testEventCode),
        })
        return { ok: true, status: res.status, attempts: attempt, fbtraceId: lastTrace, eventsReceived: parsed.events_received, userDataKeys, testMode: Boolean(config.testEventCode) }
      }

      // Graph API error messages describe the request, never echo user data.
      lastError = parsed.error?.message ? `${parsed.error.type ?? 'error'}: ${parsed.error.message}` : `HTTP ${res.status}`
      retryable = isRetryableStatus(res.status)
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError'
      lastError = aborted ? `timeout after ${timeoutMs}ms` : `network error: ${err instanceof Error ? err.message : String(err)}`
      retryable = true
    } finally {
      clearTimeout(timer)
    }

    const willRetry = retryable && attempt < maxAttempts
    logMeta(willRetry ? 'warn' : 'error', willRetry ? 'CAPI attempt failed, retrying' : 'CAPI event failed', {
      ...logBase,
      status: lastStatus,
      attempt,
      max_attempts: maxAttempts,
      fbtrace_id: lastTrace,
      error: lastError.slice(0, 300),
    })
    if (!willRetry) {
      return { ok: false, status: lastStatus, attempts: attempt, fbtraceId: lastTrace, error: lastError }
    }
    await sleep(backoffDelay(attempt, baseDelayMs, random))
  }

  return { ok: false, status: lastStatus, attempts: maxAttempts, fbtraceId: lastTrace, error: lastError }
}
