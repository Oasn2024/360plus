-- Invited contractors can check in on site before they finish onboarding (Dec 23).
--
-- The contractor's own account can check in on any active project they are assigned to, whatever their
-- profile, BOQ or contract stage. Still required: a signed-in invited account, the posted QR sign, an
-- assignment to that project, and being at the site.
-- Once the profile is approved, the document rule applies as before: an expired or rejected required
-- document blocks check-in until a valid replacement is approved.
-- Team members (crew) are unchanged: their company must be mobilized with valid documents.
create or replace function public.check_in(p_qr uuid, lat double precision, lng double precision) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; vid uuid := my_vendor_id(); mid uuid; visit uuid; a_stage assignment_stage; v_status vendor_status;
begin
  if vid is null then
    select id, vendor_id into mid, vid from vendor_team_members where user_id = auth.uid() and active;
  end if;
  perform require(vid is not null, 'Vendors only');
  select * into pr from projects where qr_token = p_qr;
  perform require(pr.id is not null and pr.qr_active and pr.status = 'active', 'This QR code is not active');
  select stage into a_stage from project_vendors where project_id = pr.id and vendor_id = vid;
  select status into v_status from vendors where id = vid;
  if mid is null then
    perform require(a_stage is not null, 'You are not assigned to this project');
    perform require(v_status <> 'approved' or vendor_docs_ok(vid),
                    'A required document has expired or was rejected. Upload a valid replacement in My documents.');
  else
    perform require(a_stage = 'mobilized', 'Your company is not mobilized on this project');
    perform require(vendor_docs_ok(vid),
                    'Your company has a document that expired or was rejected. Ask your contractor to upload a valid replacement.');
  end if;
  perform require(not exists (select 1 from site_visits where vendor_id = vid and team_member_id is not distinct from mid
                              and check_out_at is null), 'You are already checked in. Check out first.');
  if pr.site_lat is not null and lat is not null then
    perform require(distance_m(lat, lng, pr.site_lat, pr.site_lng) <= pr.checkin_radius_m, 'You are not at the site location');
  end if;
  insert into site_visits (project_id, vendor_id, team_member_id, check_in_lat, check_in_lng)
  values (pr.id, vid, mid, lat, lng) returning id into visit;
  return visit;
end $$;
revoke execute on function public.check_in(uuid, double precision, double precision) from public, anon;
grant execute on function public.check_in(uuid, double precision, double precision) to authenticated;
