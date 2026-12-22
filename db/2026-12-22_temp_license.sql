-- רישיון זמני בכרטיס הרכב: "הופק" + "בתוקף עד" (בקשת Yedidia 22/12/2026).
-- מעדכנים: מי שיש לו edit_vehicle_details (יוסי, קסניה). איש מכירות רואה ולא עורך.
-- נבדק והורץ ב-Supabase ב-22/12/2026 (migration temp_license).

begin;

alter table public.vehicle_files
  add column if not exists temp_license_issued boolean not null default false,
  add column if not exists temp_license_until date;

create or replace function pg_temp.patch_fn(p_name text, p_old text, p_new text) returns void
language plpgsql as $$
declare src text; f regprocedure;
begin
  select p.oid::regprocedure into strict f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = p_name;
  src := pg_get_functiondef(f);
  if position(p_old in src) = 0 then
    raise exception 'patch target not found in %: %', p_name, left(p_old, 80);
  end if;
  execute replace(src, p_old, p_new);
end $$;

select pg_temp.patch_fn('vehicle_fields_parse',
$o$'has_spare_key','tracking_device_installed','licensing_completed',$o$,
$n$'has_spare_key','tracking_device_installed','licensing_completed','temp_license_issued',$n$);
select pg_temp.patch_fn('vehicle_fields_parse',
$o$array['production_date','roadworthiness_test_until']$o$,
$n$array['production_date','roadworthiness_test_until','temp_license_until']$n$);

select pg_temp.patch_fn('vehicle_save',
$o$'licensing_completed','roadworthiness_test_until','co2_emission_class',$o$,
$n$'licensing_completed','temp_license_issued','temp_license_until','roadworthiness_test_until','co2_emission_class',$n$);
-- תאריך בלי סימון "הופק" הוא טעות; ביטול הסימון מוחק את התאריך
select pg_temp.patch_fn('vehicle_save',
$o$  if errs <> '{}'::jsonb then$o$,
$n$  if coalesce((x->>'temp_license_issued')::boolean, v.temp_license_issued) then
    null;
  elsif (x->>'temp_license_until') is not null and (x->>'temp_license_until')::date is distinct from v.temp_license_until then
    errs := errs || jsonb_build_object('temp_license_until', 'יש תאריך תוקף, אבל לא סומן "הופק רישיון זמני".');
  else
    x := x || jsonb_build_object('temp_license_until', null);
  end if;

  if errs <> '{}'::jsonb then$n$);
select pg_temp.patch_fn('vehicle_save',
$o$    roadworthiness_test_until = case when x ? 'roadworthiness_test_until'$o$,
$n$    temp_license_issued  = case when x ? 'temp_license_issued' and (x->>'temp_license_issued') is not null
                                then (x->>'temp_license_issued')::boolean else temp_license_issued end,
    temp_license_until   = case when x ? 'temp_license_until' then (x->>'temp_license_until')::date else temp_license_until end,
    roadworthiness_test_until = case when x ? 'roadworthiness_test_until'$n$);

-- בשורה נפרדת: ה-jsonb_build_object הראשי כבר ב-100 ארגומנטים, המקסימום של Postgres
select pg_temp.patch_fn('vehicle_view',
$o$  if can_supp then
    out := out || jsonb_build_object($o$,
$n$  out := out || jsonb_build_object('temp_license_issued', v.temp_license_issued, 'temp_license_until', v.temp_license_until);

  if can_supp then
    out := out || jsonb_build_object($n$);

commit;
