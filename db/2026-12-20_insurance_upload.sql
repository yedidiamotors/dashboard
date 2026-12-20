-- ביטוח חובה כמסמך עסקה (וואטסאפ + פאנל), והעלאת רישיון רכב / ביטוח חובה מסמנת "התקבל" ב-checklist.
-- רשימת הסוגים בבוט עוברת לשלושה עמודים, כי וואטסאפ מציג עד 10 שורות ברשימה.
-- תלוי ב-2026-12-20_delivery_gate.sql (המפתח compulsory_insurance). הורץ ב-Supabase ב-20/12 באישור Yedidia.

begin;

-- 1. סוג מסמך חדש לעסקה
alter table deal_documents drop constraint deal_documents_doc_type_check;
alter table deal_documents add constraint deal_documents_doc_type_check check (doc_type = any (array[
  'memorandum_of_understanding','purchase_agreement','financing_agreement','trade_in_agreement','signed_order_form',
  'vehicle_license_copy','compulsory_insurance','power_of_attorney','payment_proof','final_invoice','other']));

create or replace function pg_temp.patch_fn(p_fn regprocedure, p_old text, p_new text) returns void
language plpgsql as $$
declare src text;
begin
  src := pg_get_functiondef(p_fn);
  if position(p_old in src) = 0 then
    raise exception 'patch target not found in %: %', p_fn, left(p_old, 80);
  end if;
  execute replace(src, p_old, p_new);
end $$;

select pg_temp.patch_fn('public.doc_type_he(text)'::regprocedure,
  $o$when 'vehicle_license_copy' then 'צילום רישיון רכב'$o$,
  $n$when 'vehicle_license_copy' then 'צילום רישיון רכב' when 'compulsory_insurance' then 'ביטוח חובה'$n$);

-- העלאה מהפאנל
select pg_temp.patch_fn((select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'public' and p.proname = 'document_upload_begin'),
  $o$'signed_order_form','vehicle_license_copy','power_of_attorney'$o$,
  $n$'signed_order_form','vehicle_license_copy','compulsory_insurance','power_of_attorney'$n$);

-- 2. קטלוג הבוט: ביטוח חובה בעמוד הראשון; פרטים לחשבונית לעמוד 2; מסמכי רכב לעמוד 3
create or replace function public.wa_intake_catalog(p_perms jsonb, p_images boolean)
 returns table(key text, title text, descr text, scope text, doc_type text, page integer, ord integer, syn text[])
 language sql
 stable
 set search_path to 'public', 'pg_temp'
as $function$
  select t.* from (values
   ('c_id','תעודת זהות','צילום ת״ז או ספח — לתיק הלקוח','customer','id_card',1,1,array['תעודת זהות','ת.ז','ת"ז','ת״ז','ספח']),
   ('c_dl','רישיון נהיגה','לתיק הלקוח','customer','drivers_license',1,2,array['רישיון נהיגה','רשיון נהיגה']),
   ('d_pay','אסמכתא לתשלום','אישור העברה / צ׳ק / קבלה — נרשם כתשלום לאישור','deal','payment_proof',1,3,array['אסמכתא לתשלום','אסמכתא','אישור העברה','אישור תשלום','העברה בנקאית']),
   ('c_co','תעודת התאגדות','מסמכי רישום חברה — לתיק הלקוח','customer','company_registration',1,4,array['תעודת התאגדות','תעודת עוסק']),
   ('d_of','טופס הזמנה חתום','לעסקה של הלקוח','deal','signed_order_form',1,5,array['טופס הזמנה','הזמנה חתומה']),
   ('d_pa','הסכם רכישה','הסכם מכירה / רכישה חתום — לעסקה','deal','purchase_agreement',1,6,array['הסכם רכישה','הסכם מכירה']),
   ('d_vl','רישיון רכב','צילום רישיון הרכב — לעסקה, מסומן "התקבל"','deal','vehicle_license_copy',1,7,array['רישיון רכב','רשיון רכב']),
   ('d_ins','ביטוח חובה','פוליסת ביטוח חובה — לעסקה, מסומן "התקבל"','deal','compulsory_insurance',1,8,array['ביטוח חובה','פוליסת ביטוח','ביטוח']),
   ('photo','תמונת רכב לאתר','תתווסף לתמונות הרכב באתר','photo','website',1,9,array['תמונת רכב','תמונות רכב','תמונה של רכב','תמונות של רכב','תמונה לאתר','תמונות לאתר']),
   ('c_inv','פרטים לחשבונית','שם עסק, ח.פ, כתובת, מייל','customer','invoice_details',2,1,array['פרטים לחשבונית','פרטי חשבונית']),
   ('c_sh','אישור מורשה חתימה','אישור בעלי מניות ומורשי חתימה','customer','company_shareholders_approval',2,2,array['מורשה חתימה','מורשי חתימה','בעלי מניות']),
   ('c_poa','ייפוי כוח','לתיק הלקוח','customer','power_of_attorney',2,3,array['ייפוי כוח','יפוי כוח']),
   ('d_mou','זיכרון דברים','לעסקה','deal','memorandum_of_understanding',2,4,array['זיכרון דברים','זכרון דברים']),
   ('d_fin','הסכם מימון','לעסקה','deal','financing_agreement',2,5,array['הסכם מימון']),
   ('d_ti','הסכם טרייד-אין','לעסקה','deal','trade_in_agreement',2,6,array['הסכם טרייד']),
   ('c_oth','מסמך אחר — ללקוח','נשמר בתיק הלקוח','customer','other',2,7,array[]::text[]),
   ('d_oth','מסמך אחר — לעסקה','נשמר במסמכי העסקה','deal','other',2,8,array[]::text[]),
   ('v_st','מדבקת רכב','צילום מדבקה — לתיק הרכב','vehicle','sticker_photo',3,1,array['מדבקת רכב','מדבקה']),
   ('v_lic','מסמך רישוי','לתיק הרכב','vehicle','licensing_doc',3,2,array['מסמך רישוי']),
   ('v_oth','מסמך אחר — לרכב','נשמר בתיק הרכב','vehicle','other',3,3,array[]::text[])
  ) t(key, title, descr, scope, doc_type, page, ord, syn)
  where case t.scope when 'customer' then p_perms ? 'manage_customer_documents'
                     when 'deal' then p_perms ? 'create_customer_deal' and (t.key <> 'd_pay' or p_perms ? 'record_customer_payment')
                     when 'vehicle' then p_perms ? 'view_vehicle_files'
                     when 'photo' then coalesce(p_images,false) and p_perms ? 'manage_website_photos' and p_perms ? 'view_vehicle_files'
        end
$function$;

-- 3. רשימת הסוגים: עמוד 1 עד 9 + "סוג אחר…"; עמוד 2 עד 8 + "מסמכי רכב…" + חזרה; עמוד 3 + חזרה
create or replace function public.wa_intake_type_prompt(p_session uuid, a jsonb, p_page integer, p_intro text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare s wa_intake_sessions%rowtype; perms jsonb := a->'permissions'; v_img boolean; v_rows jsonb; v_sug text; v_txt text;
begin
  select * into s from wa_intake_sessions where id = p_session;
  v_img := wa_intake_all_images(s.files);
  v_sug := s.scan->>'doc_key';
  if not exists (select 1 from wa_intake_catalog(perms, v_img) c where c.key = v_sug) then v_sug := null; end if;
  if p_page >= 2 then
    select coalesce(jsonb_agg(jsonb_build_object('id','k:'||x.key,'title',x.title,'description',x.descr) order by x.ord), '[]'::jsonb)
      into v_rows from (select c.* from wa_intake_catalog(perms, v_img) c where c.page = least(p_page, 3) order by c.ord limit 8) x;
    if p_page = 2 and exists (select 1 from wa_intake_catalog(perms, v_img) c where c.page = 3) then
      v_rows := v_rows || jsonb_build_array(jsonb_build_object('id','k:more3','title','מסמכי רכב…','description','מדבקה, מסמך רישוי, מסמך אחר לרכב'));
    end if;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object('id','k:back','title','⬅️ חזרה','description','לרשימה הראשונה'));
  else
    select coalesce(jsonb_agg(x.j order by x.o), '[]'::jsonb) into v_rows from (
      select jsonb_build_object('id','k:'||c.key,'title',c.title,
               'description', case when c.key = v_sug then '⭐ כך זה נראה לפי הסריקה' else c.descr end) j,
             row_number() over (order by (c.key = v_sug) desc nulls last, c.page, c.ord) o
        from wa_intake_catalog(perms, v_img) c
       where c.page = 1 or c.key = v_sug
       order by o limit 9) x;
    if exists (select 1 from wa_intake_catalog(perms, v_img) c where c.page >= 2) then
      v_rows := v_rows || jsonb_build_array(jsonb_build_object('id','k:more','title','סוג אחר…','description','חשבונית, ייפוי כוח, מימון, מסמכי רכב ועוד'));
    end if;
  end if;
  if jsonb_array_length(v_rows) = 0 then
    return jsonb_build_object('kind','text','text','אין לך הרשאה להעלות מסמכים למערכת. פנה למנהל המערכת.');
  end if;
  v_txt := coalesce(p_intro, '') || 'מה סוג המסמך?';
  return jsonb_build_object('kind','list','text',v_txt,'button','בחירת סוג','rows',v_rows);
end $function$;

select pg_temp.patch_fn('public.wa_intake_step(jsonb)'::regprocedure,
  $o$    if v_rid = 'k:more' then $o$,
  $n$    if v_rid = 'k:more3' then return wa_intake_env(v_from, v_pnid, uid, jsonb_build_array(wa_intake_type_prompt(s.id, a, 3, null)), '[]'::jsonb); end if;
    if v_rid = 'k:more' then $n$);

-- 4. רישיון רכב / ביטוח חובה שהועלו (וואטסאפ, פאנל או איזור אישי) → הדרישה ב-checklist עוברת ל"התקבל".
--    "אומת" נשאר החלטה של איש צוות שבדק את המסמך.
create or replace function public.deal_doc_mark_received()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_veh uuid;
begin
  if new.deleted_at is not null or (new.drive_file_id is null and new.drive_url is null) then return new; end if;
  if new.doc_type = 'vehicle_license_copy' then
    perform ensure_deal_requirements(new.deal_id);
    update deal_requirements r set status = 'received', updated_at = now()
      from requirement_templates t
     where t.id = r.template_id and t.key = 'vehicle_license_copy' and r.deal_id = new.deal_id and r.status = 'missing';
  elsif new.doc_type = 'compulsory_insurance' then
    select vehicle_file_id into v_veh from customer_deals where id = new.deal_id;
    if v_veh is not null then
      perform ensure_vehicle_requirements(v_veh, 'customer_licensing');
      update vehicle_requirements r set status = 'received', updated_at = now()
        from requirement_templates t
       where t.id = r.template_id and t.key = 'compulsory_insurance' and r.vehicle_id = v_veh and r.status = 'missing';
    end if;
  end if;
  return new;
end $function$;

revoke all on function public.deal_doc_mark_received() from public, anon, authenticated;

drop trigger if exists deal_doc_mark_received on deal_documents;
create trigger deal_doc_mark_received
  after insert or update of drive_file_id, drive_url, deleted_at on deal_documents
  for each row execute function public.deal_doc_mark_received();

commit;
