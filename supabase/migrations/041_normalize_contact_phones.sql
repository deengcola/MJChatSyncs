-- 041: store every contacts.phone in canonical form and merge duplicates.
--
-- Canonical form = digits only, international, no "+" (Meta's wa_id), e.g.
-- 27821234567. The app normalises on every write (src/lib/phone/normalize.ts);
-- this migration converts existing rows to match.
--
-- Steps (one transaction, idempotent: a second run changes nothing):
--   1. public.normalize_phone(raw, default_cc, national_len) mirrors the app
--      rules: strip spaces . - ( ) / and a "(0)" trunk, "00" or "+" =
--      international, a leading
--      0 = local (default_cc), 8-15 digits, South African numbers 27 + 9.
--   2. Contacts that collide on (user_id, normalised phone) are merged into
--      the OLDEST one: every row in any table with a foreign key to contacts
--      is repointed (found from pg_constraint, so new tables are covered);
--      if both contacts have a conversation, the duplicate's messages and
--      other conversation children move into the keeper's conversation;
--      empty keeper fields are filled from the duplicates; then the
--      duplicates are deleted.
--   3. Phones are rewritten to canonical form.
-- Rows that can't be normalised are left unchanged and reported (NOTICE).
-- List them any time with:
--   SELECT id, user_id, phone FROM public.contacts
--   WHERE public.normalize_phone(phone) IS NULL;
--
-- For a default country other than South Africa, change the defaults of
-- normalize_phone below ('27', 9) before running.

CREATE OR REPLACE FUNCTION public.normalize_phone(
  raw text,
  default_cc text DEFAULT '27',
  national_len int DEFAULT 9
) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  s text;
  d text;
BEGIN
  IF raw IS NULL THEN RETURN NULL; END IF;
  s := btrim(replace(raw, chr(160), ' '));
  IF s = '' OR s !~ '^[+0-9 .()/-]+$' THEN RETURN NULL; END IF;
  -- "+27 (0)82 ..." style: the bracketed trunk 0 is not dialled internationally.
  IF left(s, 1) = '+' OR left(s, 2) = '00' THEN
    s := regexp_replace(s, '\(\s*0\s*\)', '', 'g');
  END IF;
  s := regexp_replace(s, '[ .()/-]', '', 'g');
  IF left(s, 2) = '00' THEN s := '+' || substr(s, 3); END IF;
  IF strpos(substr(s, 2), '+') > 0 THEN RETURN NULL; END IF;

  IF left(s, 1) = '+' THEN
    d := substr(s, 2);
  ELSIF left(s, 1) = '0' THEN
    d := default_cc || substr(s, 2);
  ELSIF length(s) = national_len AND left(s, length(default_cc)) <> default_cc THEN
    d := default_cc || s;            -- local number typed without its 0
  ELSE
    d := s;                          -- already international (e.g. a wa_id)
  END IF;

  IF d !~ '^[1-9][0-9]{7,14}$' THEN RETURN NULL; END IF;
  IF left(d, 2) = '27' AND length(d) <> 11 THEN RETURN NULL; END IF;
  RETURN d;
END;
$$;

COMMENT ON FUNCTION public.normalize_phone(text, text, int) IS
  'Canonical contact phone (digits, international, no +); NULL if not a plausible number. Mirrors src/lib/phone/normalize.ts.';

-- Repoint every column that references `parent` from old_id to new_id.
-- Rows that would break a unique constraint (the keeper already has the
-- equivalent row, e.g. the same tag) are deleted and reported.
CREATE OR REPLACE FUNCTION pg_temp.repoint_refs(parent regclass, old_id uuid, new_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  ref record;
  r record;
BEGIN
  FOR ref IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = parent AND array_length(c.conkey, 1) = 1
  LOOP
    BEGIN
      EXECUTE format('UPDATE %s SET %I = $1 WHERE %I = $2', ref.tbl, ref.col, ref.col)
        USING new_id, old_id;
    EXCEPTION WHEN unique_violation THEN
      FOR r IN EXECUTE format('SELECT ctid FROM %s WHERE %I = $1', ref.tbl, ref.col) USING old_id LOOP
        BEGIN
          EXECUTE format('UPDATE %s SET %I = $1 WHERE ctid = $2', ref.tbl, ref.col)
            USING new_id, r.ctid;
        EXCEPTION WHEN unique_violation THEN
          EXECUTE format('DELETE FROM %s WHERE ctid = $1', ref.tbl) USING r.ctid;
          RAISE NOTICE 'merge: dropped %.% row for % (keeper % already has one)',
            ref.tbl, ref.col, old_id, new_id;
        END;
      END LOOP;
    END;
  END LOOP;
END;
$$;

DO $$
DECLARE
  m record;
  col record;
  keeper_conv uuid;
  dup_conv record;
  n_groups int;
  n_dups int;
  n_updated int;
  n_bad int;
  bad record;
BEGIN
  -- 1. Duplicate map: (dup_id -> keeper_id), keeper = oldest per group.
  CREATE TEMP TABLE _phone_merge ON COMMIT DROP AS
  WITH norm AS (
    SELECT id, user_id, created_at, public.normalize_phone(phone) AS canon
    FROM public.contacts
  ), ranked AS (
    SELECT id, user_id, canon, created_at,
           first_value(id) OVER w AS keeper_id,
           row_number() OVER w AS rn
    FROM norm
    WHERE canon IS NOT NULL
    WINDOW w AS (PARTITION BY user_id, canon ORDER BY created_at NULLS LAST, id)
  )
  SELECT id AS dup_id, keeper_id, created_at FROM ranked WHERE rn > 1;

  SELECT count(*), count(DISTINCT keeper_id) INTO n_dups, n_groups FROM _phone_merge;
  RAISE NOTICE 'normalize phones: % duplicate contact(s) in % group(s) to merge', n_dups, n_groups;

  -- Snapshot duplicates before anything is repointed or deleted.
  CREATE TEMP TABLE _phone_merge_rows ON COMMIT DROP AS
  SELECT c.*, pm.keeper_id AS _keeper_id
  FROM public.contacts c JOIN _phone_merge pm ON pm.dup_id = c.id;

  FOR m IN SELECT * FROM _phone_merge ORDER BY keeper_id, created_at NULLS LAST, dup_id LOOP
    -- 2a. Conversations: fold the duplicate's into the keeper's, if it has one.
    SELECT id INTO keeper_conv FROM public.conversations
      WHERE contact_id = m.keeper_id
      ORDER BY created_at DESC NULLS LAST, id LIMIT 1;
    IF keeper_conv IS NOT NULL THEN
      FOR dup_conv IN SELECT * FROM public.conversations WHERE contact_id = m.dup_id LOOP
        PERFORM pg_temp.repoint_refs('public.conversations'::regclass, dup_conv.id, keeper_conv);
        UPDATE public.conversations k SET
          unread_count = coalesce(k.unread_count, 0) + coalesce(dup_conv.unread_count, 0),
          last_message_text = CASE
            WHEN dup_conv.last_message_at > coalesce(k.last_message_at, '-infinity')
            THEN dup_conv.last_message_text ELSE k.last_message_text END,
          last_message_at = greatest(k.last_message_at, dup_conv.last_message_at)
        WHERE k.id = keeper_conv;
        DELETE FROM public.conversations WHERE id = dup_conv.id;
      END LOOP;
    END IF;

    -- 2b. Everything else that references the duplicate contact.
    PERFORM pg_temp.repoint_refs('public.contacts'::regclass, m.dup_id, m.keeper_id);
  END LOOP;

  DELETE FROM public.contacts c USING _phone_merge pm WHERE c.id = pm.dup_id;

  -- 2c. Fill the keeper's empty fields from its duplicates (oldest first).
  FOR col IN
    SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'contacts'
      AND column_name NOT IN ('id', 'user_id', 'phone', 'created_at', 'updated_at')
  LOOP
    IF col.column_name = 'last_activity_at' THEN
      EXECUTE format($f$
        UPDATE public.contacts k SET %1$I = greatest(k.%1$I, s.v)
        FROM (SELECT _keeper_id, max(%1$I) AS v FROM _phone_merge_rows GROUP BY _keeper_id) s
        WHERE k.id = s._keeper_id AND s.v IS NOT NULL$f$, col.column_name);
    ELSIF col.data_type IN ('text', 'character varying') THEN
      EXECUTE format($f$
        UPDATE public.contacts k SET %1$I = s.v
        FROM (SELECT DISTINCT ON (_keeper_id) _keeper_id, %1$I AS v FROM _phone_merge_rows
              WHERE nullif(btrim(%1$I), '') IS NOT NULL
              ORDER BY _keeper_id, created_at NULLS LAST, id) s
        WHERE k.id = s._keeper_id AND nullif(btrim(k.%1$I), '') IS NULL$f$, col.column_name);
    ELSE
      EXECUTE format($f$
        UPDATE public.contacts k SET %1$I = s.v
        FROM (SELECT DISTINCT ON (_keeper_id) _keeper_id, %1$I AS v FROM _phone_merge_rows
              WHERE %1$I IS NOT NULL
              ORDER BY _keeper_id, created_at NULLS LAST, id) s
        WHERE k.id = s._keeper_id AND k.%1$I IS NULL$f$, col.column_name);
    END IF;
  END LOOP;

  -- 3. Canonical phones (no collisions left after the merge).
  UPDATE public.contacts
     SET phone = public.normalize_phone(phone)
   WHERE public.normalize_phone(phone) IS NOT NULL
     AND phone IS DISTINCT FROM public.normalize_phone(phone);
  GET DIAGNOSTICS n_updated = ROW_COUNT;

  SELECT count(*) INTO n_bad FROM public.contacts WHERE public.normalize_phone(phone) IS NULL;
  RAISE NOTICE 'normalize phones: % phone(s) rewritten, % left unchanged (not a valid number)',
    n_updated, n_bad;
  FOR bad IN
    SELECT id, user_id, phone FROM public.contacts
    WHERE public.normalize_phone(phone) IS NULL ORDER BY created_at LIMIT 200
  LOOP
    RAISE NOTICE 'normalize phones: unparseable contact % (user %): %', bad.id, bad.user_id, bad.phone;
  END LOOP;
END;
$$;
