-- Fix search_path lint warnings and stop trigger functions being callable over the API.
alter function public.require(boolean, text) set search_path = public;
alter function public.distance_m(float8, float8, float8, float8) set search_path = public;
alter function public.week_ending(text, timestamptz) set search_path = public;
alter function public.high_value_threshold() set search_path = public;
revoke execute on function public.handle_new_user(), public.sync_auth_phone(), public.link_vendor_user() from authenticated;
