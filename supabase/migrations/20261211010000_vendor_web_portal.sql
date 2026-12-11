-- Contractors can now onboard on the website. No SMS provider is set up yet, so the mobile number
-- is collected (and must look like a real international number) instead of being verified by text.

create or replace function public.set_my_phone(p_phone text) returns void
language plpgsql security definer set search_path = public as $$
declare clean text := regexp_replace(coalesce(p_phone, ''), '[\s().-]', '', 'g');
begin
  perform require(auth.uid() is not null, 'Sign in first');
  perform require(clean ~ '^\+[1-9][0-9]{7,14}$', 'Enter your mobile number with the country code, like +234 803 555 0142');
  update profiles set phone = clean where id = auth.uid();
end $$;
revoke execute on function public.set_my_phone(text) from public, anon;
grant execute on function public.set_my_phone(text) to authenticated;

create or replace function public.submit_vendor_profile() returns void
language plpgsql security definer set search_path = public as $$
declare v vendors; p profiles; needs_bill boolean;
begin
  select * into v from vendors where user_id = auth.uid() for update;
  perform require(v.id is not null, 'No vendor invite for this account');
  perform require(v.status in ('invited', 'rejected'), 'Profile already submitted');
  select * into p from profiles where id = auth.uid();
  perform require(p.phone is not null, 'Add your mobile number first');
  perform require((select email_confirmed_at is not null from auth.users where id = auth.uid()), 'Verify your email first');
  perform require(exists (select 1 from vendor_documents where vendor_id = v.id and kind = 'certification'
                          and status <> 'rejected' and expires_on >= current_date), 'Upload a valid certification');
  perform require((select count(*) from vendor_documents where vendor_id = v.id and kind = 'government_id'
                   and status <> 'rejected' and expires_on >= current_date) >= 2, 'Upload two valid government IDs');
  select exists (select 1 from project_vendors pv join projects pr on pr.id = pv.project_id
                 where pv.vendor_id = v.id and pr.value >= high_value_threshold()) into needs_bill;
  perform require(not needs_bill or exists (select 1 from vendor_documents where vendor_id = v.id
                  and kind = 'utility_bill' and status <> 'rejected' and matches_ids),
                  'Upload a utility bill that matches your IDs');
  update vendors set status = 'submitted', submitted_at = now(), review_note = null where id = v.id;
  perform notify_admins('vendors', 'vendor_submitted', 'Vendor profile to review', v.company || ' submitted their profile.', v.id);
end $$;
