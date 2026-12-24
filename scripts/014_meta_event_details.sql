-- Details shown on the admin Marketing page: which customer fields each Meta
-- event carried (names only, never values) and whether it was sent with a
-- Test Events code. Safe to run more than once. Until it is applied, events
-- are still sent and recorded, without these details.
ALTER TABLE meta_capi_events
  ADD COLUMN IF NOT EXISTS user_data_keys TEXT[],
  ADD COLUMN IF NOT EXISTS test_mode BOOLEAN;
