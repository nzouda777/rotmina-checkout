// Normalisation + SHA-256 hashing of customer information parameters, per
// Meta's "Customer Information Parameters" rules. Server-only (node:crypto).

import { createHash } from 'node:crypto'

const SHA256_HEX = /^[a-f0-9]{64}$/

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** Lowercase, trimmed, Unicode-normalised. */
function base(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase()
}

export function normalizeEmail(value: string): string {
  return base(value)
}

/**
 * Digits only, with country code. A number written in local format (leading
 * 0) gets `defaultDialCode` in place of that 0; "00" international prefix is
 * dropped. Returns '' when no country code can be determined, rather than
 * hashing a number Meta could never match.
 */
export function normalizePhone(value: string, defaultDialCode?: string): string {
  const trimmed = value.trim()
  const hasPlus = trimmed.startsWith('+')
  let digits = trimmed.replace(/\D/g, '')
  if (!digits) return ''
  if (hasPlus) return digits
  if (digits.startsWith('00')) return digits.slice(2)
  const dial = defaultDialCode?.replace(/\D/g, '')
  if (digits.startsWith('0')) {
    if (!dial) return ''
    digits = dial + digits.replace(/^0+/, '')
    return digits
  }
  if (dial && !digits.startsWith(dial)) return dial + digits
  return digits
}

/** First / last name: lowercase, no punctuation, no spaces. Keeps non-Latin letters. */
export function normalizeName(value: string): string {
  return base(value).replace(/[\p{P}\p{S}\s]/gu, '')
}

/** City: lowercase, no punctuation, no spaces, no special characters. */
export function normalizeCity(value: string): string {
  return base(value).replace(/[\p{P}\p{S}\s\d]/gu, '')
}

/** State: two-letter code, lowercase. */
export function normalizeState(value: string): string {
  return base(value).replace(/[^\p{L}]/gu, '')
}

/** Zip: lowercase, no spaces or dashes; US zips use the first 5 digits only. */
export function normalizeZip(value: string, countryIso?: string): string {
  const z = base(value).replace(/[\s-]/g, '')
  if (countryIso?.toLowerCase() === 'us') return z.slice(0, 5)
  return z
}

/** Country: ISO 3166-1 alpha-2, lowercase. Returns '' for anything else. */
export function normalizeCountry(value: string): string {
  const c = base(value)
  return /^[a-z]{2}$/.test(c) ? c : ''
}

export function normalizeExternalId(value: string): string {
  return base(value)
}

/**
 * Hash a value after normalisation. Already-hashed values (64 hex chars) are
 * passed through untouched; empty values return undefined so the field is
 * simply omitted from user_data.
 */
export function hashNormalized(value: string | null | undefined, normalize: (v: string) => string): string | undefined {
  if (value == null) return undefined
  const raw = String(value)
  if (SHA256_HEX.test(raw.trim())) return raw.trim()
  const normalized = normalize(raw)
  return normalized ? sha256(normalized) : undefined
}
