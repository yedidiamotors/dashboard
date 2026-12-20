-- חסימת מסירה: אי אפשר לסמן עסקה "הושלמה" (= הרכב נמסר) בלי:
--   1. תשלום מלא על הרכב (payment_completed_at)
--   2. טופס הזמנה חתום שהועלה לעסקה (deal_documents.doc_type = 'signed_order_form')
--   3. צילום רישיון הרכב שהונפק — מסומן "אומת" ב-checklist (deal_requirements, key vehicle_license_copy)
--   4. ביטוח חובה — מסומן "אומת" ב-checklist הרישוי (vehicle_requirements, key compulsory_insurance)
-- אין עקיפה, גם לא למנהל. עסקאות שכבר הושלמו לא משתנות.
-- הגיליון "מלאי רכבים" לא יכול יותר לסמן "נמסר" רכב שיש לו עסקה פעילה.

begin;

-- מפתח קבוע לדרישת "ביטוח חובה" (עד עכשיו זוהתה רק לפי השם)
update requirement_templates set key = 'compulsory_insurance'
 where category = 'customer_licensing' and label_he = 'ביטוח חובה' and key is null;

do $$ begin
  if not exists (select 1 from requirement_templates where key = 'compulsory_insurance') then
    raise exception 'requirement template "ביטוח חובה" not found';
  end if;
end $$;

create or replace function public.deal_delivery_gate(d customer_deals)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare miss text[] := '{}';
begin
  if d.payment_completed_at is null then
    miss := array_append(miss, 'תשלום מלא על הרכב');
  end if;
  if not exists (select 1 from deal_documents x
                  where x.deal_id = d.id and x.doc_type = 'signed_order_form' and x.deleted_at is null
                    and (x.drive_file_id is not null or x.drive_url is not null)) then
    miss := array_append(miss, 'טופס הזמנה חתום (להעלות במסמכי העסקה)');
  end if;
  if not exists (select 1 from deal_requirements r join requirement_templates t on t.id = r.template_id
                  where r.deal_id = d.id and t.key = 'vehicle_license_copy' and r.status = 'verified') then
    miss := array_append(miss, 'רישיון רכב שהונפק (מאומת)');
  end if;
  if d.vehicle_file_id is null or not exists (
       select 1 from vehicle_requirements r join requirement_templates t on t.id = r.template_id
        where r.vehicle_id = d.vehicle_file_id and t.key = 'compulsory_insurance' and r.status = 'verified') then
    miss := array_append(miss, 'ביטוח חובה (מאומת)');
  end if;
  return jsonb_build_object('ok', cardinality(miss) = 0, 'missing', to_jsonb(miss));
end $function$;

revoke all on function public.deal_delivery_gate(customer_deals) from public, anon, authenticated;

-- שינויים נקודתיים בפונקציות קיימות: מחליפים קטע מדויק, ונכשלים אם הוא לא נמצא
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

-- 1. deal_set_status: בדיקת המסירה לפני שהרכב מסומן "נמסר"
select pg_temp.patch_fn('public.deal_set_status(text, jsonb)'::regprocedure,
  $o$    perform set_vehicle_status(vf.id, 'delivered', (a->>'id')::uuid);$o$,
  $n$    if not (deal_delivery_gate(d)->>'ok')::boolean then
      return jsonb_build_object('ok',false,'error','DELIVERY_BLOCKED',
        'missing', deal_delivery_gate(d)->'missing',
        'message_he','אי אפשר למסור את הרכב עדיין. חסר: ' ||
          array_to_string(array(select jsonb_array_elements_text(deal_delivery_gate(d)->'missing')), ' · ') || '.');
    end if;
    perform set_vehicle_status(vf.id, 'delivered', (a->>'id')::uuid);$n$);

-- 2. customer_card: מה חסר למסירה, לכל עסקה
select pg_temp.patch_fn('public.customer_card(text, uuid)'::regprocedure,
  $o$deal_license_gate(d) as license_gate,$o$,
  $n$deal_license_gate(d) as license_gate, deal_delivery_gate(d) as delivery_gate,$n$);

-- 3. סנכרון הגיליון: רכב עם עסקה פעילה לא משנה סטטוס מהגיליון, גם לא ל"נמסר"
select pg_temp.patch_fn('public.import_vehicle_stock(jsonb)'::regprocedure,
  $o$when v_status <> 'delivered' and exists (select 1 from customer_deals cd where cd.vehicle_file_id = v_id$o$,
  $n$when exists (select 1 from customer_deals cd where cd.vehicle_file_id = v_id$n$);

commit;
