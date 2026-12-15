-- Gohit staff (the company's own personnel) get their own role. Adding an enum value has to be
-- committed before it can be used, so it lives in its own migration.
alter type public.app_role add value if not exists 'staff';
