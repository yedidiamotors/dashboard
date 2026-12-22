-- איש מכירות לא רואה מסמכי יבוא, חוץ מצילום מדבקה (בקשת Yedidia 22/12/2026).
-- כלל אחד לכל המקומות שמציגים או פותחים מסמך של תיק רכב: vehicle_doc_visible.
-- הפערים שנסגרו: "אחר" שהגיע מהמייל (מיילים של יבוא), קישור ישיר ל-IMR, סוג מסמך חדש שלא הוגדר,
-- ותקציר המייל שהוצג ליד צילום המדבקה (שטר מטען, ספק, אונייה).
-- מספר רישוי, "רישוי הושלם", טסט ומסמך רישוי שהועלה בפאנל/בוואטסאפ נשארים גלויים.

-- נבדק והורץ ב-Supabase ב-22/12/2026 באישור Yedidia (migration sales_hide_import_docs).
begin;

create or replace function public.vehicle_doc_visible(p_perms jsonb, p_doc_type text, p_uploaded_via text)
 returns boolean
 language sql
 immutable
 set search_path to 'public', 'pg_temp'
as $function$
  select coalesce(case
    when p_doc_type = 'sticker_photo' then true
    when p_doc_type in ('invoice','order_form','order_amendment') then p_perms ? 'view_import_purchase_price'
    when p_doc_type = 'imr' then p_perms ? 'manage_imr_forms'
    when p_perms ? 'view_import_documents' then true
    -- בלי הרשאת מסמכי יבוא: רק סוגים שאינם יבוא, ורק אם לא הגיעו מהמייל
    else p_doc_type in ('licensing_doc','signed_form','spec_sheet','other') and coalesce(p_uploaded_via, '') <> 'email'
  end, false)
$function$;

-- אותו כלל לבדיקות ההתאמה של קבצים (תמונות אתר תמיד גלויות)
create or replace function public.vehicle_file_check_visible(p_perms jsonb, p_source text, p_doc_type text, p_file_id uuid)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select p_source = 'photo'
      or vehicle_doc_visible(p_perms, p_doc_type, (select d.uploaded_via from vehicle_documents d where d.id = p_file_id))
$function$;

revoke all on function public.vehicle_doc_visible(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.vehicle_file_check_visible(jsonb, text, text, uuid) from public, anon, authenticated;
grant execute on function public.vehicle_doc_visible(jsonb, text, text) to service_role;
grant execute on function public.vehicle_file_check_visible(jsonb, text, text, uuid) to service_role;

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

-- 1. כרטיס הרכב (פאנל + וואטסאפ)
select pg_temp.patch_fn('vehicle_view',
$o$    and (can_price or d.doc_type not in ('invoice','order_form','order_amendment'))
    and (can_imp_docs or d.doc_type not in ('booking_doc','customs_doc','shipment_photo'))
    and (perms ? 'manage_imr_forms' or d.doc_type <> 'imr');$o$,
$n$    and vehicle_doc_visible(perms, d.doc_type, d.uploaded_via);$n$);

-- תקציר של מסמך מהמייל הוא תקציר המייל כולו, לא של הקובץ
select pg_temp.patch_fn('vehicle_view',
$o$'filename', coalesce(d.generated_filename, d.content_summary),
           'summary', d.content_summary,$o$,
$n$'filename', coalesce(d.generated_filename, case when can_imp_docs or d.uploaded_via is distinct from 'email' then d.content_summary end),
           'summary', case when can_imp_docs or d.uploaded_via is distinct from 'email' then d.content_summary end,$n$);

-- 2. פתיחת קישור ישיר
select pg_temp.patch_fn('doc_link_check',
$o$    if vd.doc_type in ('invoice','order_form','order_amendment') and not (v_perms ? 'view_import_purchase_price') then return deny; end if;
    if vd.doc_type in ('booking_doc','customs_doc','shipment_photo') and not (v_perms ? 'view_import_documents') then return deny; end if;$o$,
$n$    if not vehicle_doc_visible(v_perms, vd.doc_type, vd.uploaded_via) then return deny; end if;$n$);

-- 3. בדיקות ההתאמה בכרטיס
select pg_temp.patch_fn('vfc_for_vehicle',
$o$       and (k.source = 'photo' or ((can_price or k.doc_type not in ('invoice','order_form','order_amendment'))
                                  and (can_imp or k.doc_type not in ('booking_doc','customs_doc','shipment_photo','invoice'))))$o$,
$n$       and vehicle_file_check_visible(perms, k.source, k.doc_type, k.file_id)$n$);
select pg_temp.patch_fn('vfc_for_vehicle',
$o$(select coalesce(d.generated_filename, d.content_summary) from$o$,
$n$(select coalesce(d.generated_filename, case when can_imp or d.uploaded_via is distinct from 'email' then d.content_summary end) from$n$);

-- 4. הסינון והמונה "קבצים לא תואמים" ברשימת המלאי
select pg_temp.patch_fn('vehicle_list',
$o$
               and (k.source = 'photo' or (((a->'permissions') ? 'view_import_purchase_price' or k.doc_type not in ('invoice','order_form','order_amendment'))
                    and ((a->'permissions') ? 'view_import_documents' or k.doc_type not in ('booking_doc','customs_doc','shipment_photo','invoice')))))))$o$,
$n$
               and vehicle_file_check_visible(a->'permissions', k.source, k.doc_type, k.file_id))))$n$);
select pg_temp.patch_fn('vehicle_list',
$o$
                             and (k.source = 'photo' or (((a->'permissions') ? 'view_import_purchase_price' or k.doc_type not in ('invoice','order_form','order_amendment'))
                                  and ((a->'permissions') ? 'view_import_documents' or k.doc_type not in ('booking_doc','customs_doc','shipment_photo','invoice'))))) z$o$,
$n$
                             and vehicle_file_check_visible(a->'permissions', k.source, k.doc_type, k.file_id)) z$n$);

-- 5. ההתראה בדשבורד
select pg_temp.patch_fn('dashboard_summary',
$o$        and (k.source = 'photo' or ((v_can_price or k.doc_type not in ('invoice','order_form','order_amendment'))
                                     and ((v_perms ? 'view_import_documents') or k.doc_type not in ('booking_doc','customs_doc','shipment_photo','invoice'))))$o$,
$n$        and vehicle_file_check_visible(v_perms, k.source, k.doc_type, k.file_id)$n$);

-- 6. איש מכירות רואה במלאי גם רכבים בהפלגה, עם מועד הגעה משוער (בקשת Yedidia 22/12/2026).
--    רק "בהפלגה", לא שאר שלבי היבוא. חייב לרוץ אחרי הסתרת המסמכים שלמעלה, ולכן באותה טרנזקציה.
select pg_temp.patch_fn('vehicle_view',
$o$  if is_sales and v.status not in ('in_stock_israel','licensing_in_progress','assigned_to_customer') then
    return jsonb_build_object('ok', false, 'error','NOT_VISIBLE', 'message_he','הרכב אינו במלאי בארץ.');$o$,
$n$  if is_sales and v.status not in ('in_stock_israel','licensing_in_progress','assigned_to_customer','in_transit') then
    return jsonb_build_object('ok', false, 'error','NOT_VISIBLE', 'message_he','הרכב אינו במלאי בארץ או בהפלגה.');$n$);
select pg_temp.patch_fn('vehicle_view',
$o$    'days_in_stock', v_days,$o$,
$n$    'days_in_stock', v_days,
    'eta', case when v.status = 'in_transit' then coalesce(
              (select c.eta from containers c where c.id = v.container_id),
              (select c.eta from container_vehicles cv join containers c on c.id = cv.container_id
                where cv.vehicle_id = v.id and c.eta is not null order by cv.added_at desc limit 1)) end,$n$);
-- הערות על רכב בהפלגה הן התכתבות מול הספק וחשבוניות
select pg_temp.patch_fn('vehicle_view',
$o$    'misc_notes', v.misc_notes, 'handling_notes', v.handling_notes,$o$,
$n$    'misc_notes', case when not (is_sales and v.status = 'in_transit') then v.misc_notes end,
    'handling_notes', case when not (is_sales and v.status = 'in_transit') then v.handling_notes end,$n$);

select pg_temp.patch_fn('vehicle_list',
$o$    then array['in_stock_israel','licensing_in_progress','assigned_to_customer']
$o$,
$n$    then array['in_stock_israel','licensing_in_progress','assigned_to_customer','in_transit']
$n$);

-- בדשבורד: "X נוספים בדרך" סופר לאיש מכירות את הרכבים בהפלגה (היה תמיד 0)
select pg_temp.patch_fn('dashboard_summary',
$o$    select count(*) into v_in_transit from vehicle_files where status = any(v_pipeline);
    if v_is_sales then v_in_transit := 0; end if;$o$,
$n$    select count(*) into v_in_transit from vehicle_files
     where status = any(case when v_is_sales then array['in_transit'] else v_pipeline end);$n$);

commit;
