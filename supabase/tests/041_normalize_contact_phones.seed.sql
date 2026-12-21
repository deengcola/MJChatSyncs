-- Test for migration 041 (normalise contact phones + merge duplicates).
-- Run against a THROWAWAY database that has migrations 001-040 applied:
--   psql -d <scratch_db> -v ON_ERROR_STOP=1 -f supabase/tests/041_normalize_contact_phones.seed.sql
--   psql -d <scratch_db> -v ON_ERROR_STOP=1 -1 -f supabase/migrations/041_normalize_contact_phones.sql
--   psql -d <scratch_db> -v ON_ERROR_STOP=1 -1 -f supabase/migrations/041_normalize_contact_phones.sql   # idempotent
--   psql -d <scratch_db> -v ON_ERROR_STOP=1 -f supabase/tests/041_normalize_contact_phones.check.sql
-- Seed: user 1 has the same person 3 ways (with a conversation each for two
-- of them, a deal, tags, lead scores, a broadcast recipient), an unparseable
-- number and a UK number; user 2 has the same digits (must not merge).
INSERT INTO auth.users(id, email) VALUES
 ('00000000-0000-4000-8000-0000000000a1','a@x.test'),('00000000-0000-4000-8000-0000000000b2','b@x.test');
-- user 1: same person 3 ways + unparseable + UK; user 2: same digits (must NOT merge across users)
INSERT INTO contacts(id,user_id,phone,name,email,company,created_at) VALUES
 ('10000000-0000-4000-8000-00000000000a','00000000-0000-4000-8000-0000000000a1','27821234567','WA Name',NULL,NULL,'2026-01-01'),
 ('10000000-0000-4000-8000-00000000000b','00000000-0000-4000-8000-0000000000a1','+27 82 123 4567',NULL,'b@cust.test','Acme','2026-02-01'),
 ('10000000-0000-4000-8000-00000000000c','00000000-0000-4000-8000-0000000000a1','082 123 4567','Other',NULL,'Ignored Co','2026-03-01'),
 ('10000000-0000-4000-8000-00000000000d','00000000-0000-4000-8000-0000000000a1','call me','Bad',NULL,NULL,'2026-01-05'),
 ('10000000-0000-4000-8000-00000000000e','00000000-0000-4000-8000-0000000000a1','+44 7700 900123','UK',NULL,NULL,'2026-01-06'),
 ('10000000-0000-4000-8000-00000000000f','00000000-0000-4000-8000-0000000000b2','0821234567','U2',NULL,NULL,'2026-01-07');
INSERT INTO conversations(id,user_id,contact_id,unread_count,last_message_text,last_message_at) VALUES
 ('20000000-0000-4000-8000-00000000000a','00000000-0000-4000-8000-0000000000a1','10000000-0000-4000-8000-00000000000a',1,'old','2026-01-02'),
 ('20000000-0000-4000-8000-00000000000b','00000000-0000-4000-8000-0000000000a1','10000000-0000-4000-8000-00000000000b',2,'newest','2026-02-02');
INSERT INTO messages(conversation_id,sender_type,content_text) VALUES
 ('20000000-0000-4000-8000-00000000000a','customer','a1'),('20000000-0000-4000-8000-00000000000a','agent','a2'),
 ('20000000-0000-4000-8000-00000000000b','customer','b1');
INSERT INTO tags(id,user_id,name) VALUES ('30000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-0000000000a1','vip'),('30000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-0000000000a1','lead');
INSERT INTO contact_tags(contact_id,tag_id) VALUES
 ('10000000-0000-4000-8000-00000000000a','30000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-00000000000b','30000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-00000000000b','30000000-0000-4000-8000-000000000002');
INSERT INTO lead_scores(user_id,contact_id) VALUES
 ('00000000-0000-4000-8000-0000000000a1','10000000-0000-4000-8000-00000000000a'),
 ('00000000-0000-4000-8000-0000000000a1','10000000-0000-4000-8000-00000000000c');
INSERT INTO pipelines(id,user_id,name) VALUES ('40000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-0000000000a1','P');
INSERT INTO pipeline_stages(id,pipeline_id,name) VALUES ('40000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000001','S');
INSERT INTO deals(user_id,pipeline_id,stage_id,title,contact_id,conversation_id) VALUES
 ('00000000-0000-4000-8000-0000000000a1','40000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000002','D1','10000000-0000-4000-8000-00000000000c','20000000-0000-4000-8000-00000000000b');
INSERT INTO broadcasts(id,user_id,name,template_name) VALUES ('50000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-0000000000a1','B','t');
INSERT INTO broadcast_recipients(broadcast_id,contact_id) VALUES ('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-00000000000b');
