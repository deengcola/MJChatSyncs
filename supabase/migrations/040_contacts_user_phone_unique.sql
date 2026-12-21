-- 040: one contact per (user_id, phone).
--
-- The inbound WhatsApp webhook finds-or-creates contacts with
--   INSERT ... ON CONFLICT (user_id, phone) DO NOTHING
-- which Postgres rejects with 42P10 unless a unique index covers exactly
-- those columns. Without it every inbound message was dropped.
--
-- If this fails with 23505 (duplicate key), merge the duplicate contacts
-- first; see the PR description for the query that lists them.
CREATE UNIQUE INDEX IF NOT EXISTS contacts_user_id_phone_key
  ON public.contacts (user_id, phone);
