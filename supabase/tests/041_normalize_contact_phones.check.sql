-- Assertions for 041 (see the .seed.sql header for how to run). Raises on failure.
DO $$
DECLARE
  keeper constant uuid := '10000000-0000-4000-8000-00000000000a';
  u1 constant uuid := '00000000-0000-4000-8000-0000000000a1';
  u2 constant uuid := '00000000-0000-4000-8000-0000000000b2';
  r record;
BEGIN
  -- one contact per person, the oldest kept, empty fields filled from duplicates
  SELECT * INTO r FROM contacts WHERE user_id = u1 AND phone = '27821234567';
  ASSERT r.id = keeper, 'oldest contact should be kept';
  ASSERT r.name = 'WA Name' AND r.email = 'b@cust.test' AND r.company = 'Acme', 'fields not merged: ' || row_to_json(r)::text;
  ASSERT (SELECT count(*) FROM contacts WHERE user_id = u1) = 3, 'user 1 should have keeper + unparseable + UK';
  ASSERT (SELECT phone FROM contacts WHERE id = '10000000-0000-4000-8000-00000000000d') = 'call me', 'unparseable phone must be left unchanged';
  ASSERT (SELECT phone FROM contacts WHERE id = '10000000-0000-4000-8000-00000000000e') = '447700900123', 'UK number not normalised';
  ASSERT (SELECT phone FROM contacts WHERE user_id = u2) = '27821234567', 'other user normalised but kept separate';

  -- conversations folded into one, with all messages
  ASSERT (SELECT count(*) FROM conversations WHERE contact_id = keeper) = 1, 'keeper should have one conversation';
  SELECT * INTO r FROM conversations WHERE contact_id = keeper;
  ASSERT r.unread_count = 3 AND r.last_message_text = 'newest', 'conversation summary not merged';
  ASSERT (SELECT count(*) FROM messages WHERE conversation_id = r.id) = 3, 'messages not moved';

  -- every reference repointed, nothing orphaned
  ASSERT (SELECT contact_id FROM deals) = keeper AND (SELECT conversation_id FROM deals) = r.id, 'deal not repointed';
  ASSERT (SELECT contact_id FROM broadcast_recipients) = keeper, 'broadcast recipient not repointed';
  ASSERT (SELECT string_agg(t.name, ',' ORDER BY t.name) FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id WHERE ct.contact_id = keeper) = 'lead,vip', 'tags not merged';
  ASSERT (SELECT count(*) FROM lead_scores) = 1 AND (SELECT contact_id FROM lead_scores) = keeper, 'lead score conflict not resolved';
  ASSERT NOT EXISTS (SELECT 1 FROM messages m WHERE NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = m.conversation_id)), 'orphaned messages';
  ASSERT NOT EXISTS (SELECT 1 FROM conversations c WHERE NOT EXISTS (SELECT 1 FROM contacts k WHERE k.id = c.contact_id)), 'orphaned conversations';
  ASSERT NOT EXISTS (SELECT 1 FROM deals WHERE contact_id IS NULL OR conversation_id IS NULL), 'deal lost its links';
  ASSERT NOT EXISTS (SELECT 1 FROM broadcast_recipients WHERE contact_id IS NULL), 'recipient lost its contact';
  ASSERT NOT EXISTS (
    SELECT 1 FROM contacts GROUP BY user_id, normalize_phone(phone)
    HAVING count(*) > 1 AND normalize_phone(phone) IS NOT NULL), 'duplicates remain';

  RAISE NOTICE '041 checks passed';
END;
$$;
