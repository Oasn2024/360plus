-- Security hardening (Dec 11).
-- 1. API roles only need row-level privileges. TRUNCATE skips row-level security, and TRIGGER /
--    REFERENCES are never needed by the app, so take them away from anon and authenticated.
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
-- anon (signed-out visitors) should not touch any table at all.
revoke select, insert, update, delete on all tables in schema public from anon;
alter default privileges in schema public revoke select, insert, update, delete on tables from anon;

-- 2. Uploads: cap the size and only accept the file types the apps actually send.
update storage.buckets set file_size_limit = 15 * 1024 * 1024,
  allowed_mime_types = array['image/jpeg','image/png','image/heic','image/webp']
  where id = 'site-photos';
update storage.buckets set file_size_limit = 2 * 1024 * 1024,
  allowed_mime_types = array['image/png','image/svg+xml']
  where id = 'signatures';
update storage.buckets set file_size_limit = 25 * 1024 * 1024,
  allowed_mime_types = array['application/pdf','image/jpeg','image/png','image/heic','image/webp',
    'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/csv',
    'application/zip','application/x-zip-compressed']
  where id in ('project-docs','contracts','vendor-docs');
