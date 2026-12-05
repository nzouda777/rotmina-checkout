-- Meta Pixel + Conversions API tracking (see docs/META_TRACKING.md).
--
-- 1. payment_sessions.tracking: attribution context of the checkout
--    (fbp, fbc, external_id, UTM, landing_site, referrer, client IP / user
--    agent captured server-side, InitiateCheckout event id). Written by
--    /api/meta/initiate-checkout and /api/checkout/charge, read when the
--    Purchase is sent and when the Shopify order is created (note_attributes).
ALTER TABLE payment_sessions
  ADD COLUMN IF NOT EXISTS tracking JSONB;

-- 2. meta_capi_events: idempotency ledger. One row per event that must be
--    sent at most once (dedupe_key = 'purchase_<session id>' or
--    'initiate_checkout:<session id>'). The PRIMARY KEY is what makes the
--    claim atomic when several payment callbacks race.
--
--    status:
--      'pending' → a sender has claimed the event (stale after 5 min = retryable)
--      'sent'    → Meta accepted it; never sent again
--      'failed'  → last attempt failed (or CAPI not configured); the next
--                  payment callback for the same session may retry it
CREATE TABLE IF NOT EXISTS meta_capi_events (
  dedupe_key  TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL,
  event_name  TEXT NOT NULL,
  session_id  UUID REFERENCES payment_sessions(id) ON DELETE SET NULL,
  status      TEXT NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'sent', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  fbtrace_id  TEXT,
  last_error  TEXT,
  claimed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_meta_capi_events_session ON meta_capi_events (session_id);
CREATE INDEX IF NOT EXISTS idx_meta_capi_events_not_sent
  ON meta_capi_events (status) WHERE status <> 'sent';

-- Only the service role (server) touches this table.
ALTER TABLE meta_capi_events ENABLE ROW LEVEL SECURITY;
