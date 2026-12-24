export type MetaEventName = 'InitiateCheckout' | 'Purchase'

export interface MetaContent {
  id: string
  quantity: number
  item_price: number
}

export interface MetaCustomData {
  value: number
  currency: string
  content_ids: string[]
  content_type: 'product'
  contents: MetaContent[]
  num_items: number
  order_id?: string
}

/** Raw (un-hashed) customer data. Hashing happens inside sendMetaEvent. */
export interface MetaUserInput {
  email?: string
  phone?: string
  /** Dial code used for a phone written in local format (e.g. "972"). */
  phoneDefaultDialCode?: string
  firstName?: string
  lastName?: string
  city?: string
  state?: string
  zip?: string
  /** ISO 3166-1 alpha-2. */
  country?: string
  externalId?: string
  fbp?: string
  fbc?: string
  clientIpAddress?: string
  clientUserAgent?: string
}

/** user_data as sent to the Graph API (hashed fields are arrays of SHA-256 hex). */
export interface MetaUserData {
  em?: string[]
  ph?: string[]
  fn?: string[]
  ln?: string[]
  ct?: string[]
  st?: string[]
  zp?: string[]
  country?: string[]
  external_id?: string[]
  fbp?: string
  fbc?: string
  client_ip_address?: string
  client_user_agent?: string
}

export interface MetaServerEvent {
  event_name: MetaEventName
  event_time: number
  event_id: string
  event_source_url?: string
  action_source: 'website'
  user_data: MetaUserData
  custom_data: MetaCustomData
}

export interface SendMetaEventInput {
  eventName: MetaEventName
  eventId: string
  /** Seconds since epoch; defaults to now. */
  eventTime?: number
  eventSourceUrl?: string
  user: MetaUserInput
  customData: MetaCustomData
}

export interface SendMetaEventResult {
  ok: boolean
  /** True when nothing was sent because the integration is not configured. */
  skipped?: boolean
  status?: number
  attempts: number
  fbtraceId?: string
  eventsReceived?: number
  /** Names (never values) of the user_data fields sent, e.g. ['em', 'ph', 'fbp']. */
  userDataKeys?: string[]
  /** Sent with a Test Events code. */
  testMode?: boolean
  error?: string
}
