-- הצעות מחיר ללקוח: הצעה לפני עסקה, כמה רכבים, והמרה להזמנה בלחיצה
create sequence if not exists customer_quote_seq;

create table if not exists customer_quotes (
  id uuid primary key default gen_random_uuid(),
  quote_number text not null unique default ('QT' || to_char((now() at time zone 'Asia/Jerusalem'), 'YYYY') || lpad(nextval('customer_quote_seq')::text, 4, '0')),
  customer_id uuid references customers(id),
  lead_id uuid,
  customer_name text not null,
  customer_phone text,
  customer_email text,
  intro_text text,
  notes text,
  terms_text text,
  valid_until date,
  status text not null default 'open' check (status in ('open','converted','cancelled')),
  converted_order_id uuid references customer_orders(id),
  converted_at timestamptz,
  converted_by uuid,
  sent_at timestamptz,
  created_by_staff_id uuid not null references staff_users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists customer_quote_items (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references customer_quotes(id) on delete cascade,
  sort_order int not null default 0,
  vehicle_file_id uuid references vehicle_files(id),
  title text not null,
  trim text,
  model_year int,
  color text,
  availability text,           -- 'israel' / 'way' / null (רכב שאינו במלאי)
  description text,
  list_price numeric,          -- מחיר מחירון בזמן ההצעה (כולל מע"מ)
  price numeric not null,      -- המחיר המוצע (כולל מע"מ)
  extras jsonb not null default '[]'::jsonb,  -- [{catalog_item_id, label, quantity, unit_price}]
  converted_deal_id uuid references customer_deals(id)
);
create index if not exists customer_quote_items_quote on customer_quote_items(quote_id);
create index if not exists customer_quotes_customer on customer_quotes(customer_id);

alter table customer_quotes enable row level security;
alter table customer_quote_items enable row level security;

drop trigger if exists trg_customer_quotes_updated_at on customer_quotes;
create trigger trg_customer_quotes_updated_at before update on customer_quotes
  for each row execute function set_updated_at();

-- תצוגת הצעה (לפאנל ולמסמך)
create or replace function quote_view(a jsonb, p_quote uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', q.id, 'quote_number', q.quote_number, 'status', q.status,
    'status_he', case q.status when 'open' then 'פתוחה' when 'converted' then 'הופקה הזמנה' else 'בוטלה' end,
    'customer_id', q.customer_id, 'lead_id', q.lead_id,
    'customer_name', q.customer_name, 'customer_phone', q.customer_phone, 'customer_email', q.customer_email,
    'customer_has_id', case when c.id is null then false
                            when c.customer_type = 'company' then il_id_valid(c.company_reg_number)
                            else il_id_valid(c.id_number) end,
    'intro_text', q.intro_text, 'notes', q.notes, 'terms_text', q.terms_text, 'valid_until', q.valid_until,
    'created_at', q.created_at, 'updated_at', q.updated_at, 'sent_at', q.sent_at,
    'created_by_id', q.created_by_staff_id,
    'created_by_name', su.name, 'created_by_phone', su.phone,
    'converted_order_id', q.converted_order_id, 'converted_at', q.converted_at,
    'converted_order_number', (select o.order_number from customer_orders o where o.id = q.converted_order_id),
    'can_edit', q.status = 'open' and ((a->>'role') <> 'sales' or q.created_by_staff_id = (a->>'id')::uuid),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'vehicle_file_id', i.vehicle_file_id, 'title', i.title, 'trim', i.trim, 'model_year', i.model_year,
        'color', i.color, 'availability', i.availability, 'description', i.description,
        'list_price', i.list_price, 'price', i.price, 'extras', i.extras,
        'extras_total', (select coalesce(sum(coalesce((e->>'quantity')::numeric,1) * coalesce((e->>'unit_price')::numeric,0)),0) from jsonb_array_elements(i.extras) e),
        'vin_tail', (select right(vf.vin, 6) from vehicle_files vf where vf.id = i.vehicle_file_id),
        'converted_deal_id', i.converted_deal_id) order by i.sort_order, i.title)
      from customer_quote_items i where i.quote_id = q.id), '[]'::jsonb),
    'total', (select coalesce(sum(i.price + (select coalesce(sum(coalesce((e->>'quantity')::numeric,1) * coalesce((e->>'unit_price')::numeric,0)),0) from jsonb_array_elements(i.extras) e)),0)
                from customer_quote_items i where i.quote_id = q.id))
  from customer_quotes q
  left join customers c on c.id = q.customer_id
  left join staff_users su on su.id = q.created_by_staff_id
  where q.id = p_quote
$$;

create or replace function quote_admin(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a jsonb; v_act text := coalesce(p->>'action',''); q customer_quotes%rowtype; c customers%rowtype;
        v_is_sales boolean; v_can_price boolean; v_can_disc boolean; f jsonb; it jsonb; ex jsonb; v_id uuid;
        v_name text; v_phone text; v_list numeric; v_price numeric; v_vf vehicle_files%rowtype; v_n int := 0;
        v_extras jsonb; v_res jsonb; v_order uuid; v_deal uuid; v_warn jsonb := '[]'::jsonb; i customer_quote_items%rowtype;
        v_reason text; v_cust uuid;
begin
  a := actor_from_token(p_token);
  if not (a->>'ok')::boolean then return a; end if;
  if not (a->'permissions' ? 'create_customer_deal') then
    return jsonb_build_object('ok',false,'error','PERMISSION_DENIED','message_he','אין לך הרשאה להפיק הצעות מחיר.');
  end if;
  v_is_sales  := (a->>'role') = 'sales';
  v_can_price := (a->'permissions' ? 'set_vehicle_price');
  v_can_disc  := (a->'permissions' ? 'grant_discount');

  -- ---------- רשימה ----------
  if v_act = 'list' then
    return jsonb_build_object('ok', true,
      'quotes', (select coalesce(jsonb_agg(x order by x->>'created_at' desc), '[]'::jsonb) from (
        select jsonb_build_object('id', q2.id, 'quote_number', q2.quote_number, 'status', q2.status,
          'customer_id', q2.customer_id, 'customer_name', q2.customer_name, 'customer_phone', q2.customer_phone,
          'created_at', q2.created_at, 'valid_until', q2.valid_until, 'created_by_name', su.name,
          'converted_order_number', (select o.order_number from customer_orders o where o.id = q2.converted_order_id),
          'vehicles', (select coalesce(jsonb_agg(i2.title || coalesce(' ' || i2.trim, '') order by i2.sort_order), '[]'::jsonb) from customer_quote_items i2 where i2.quote_id = q2.id),
          'total', (select coalesce(sum(i2.price + (select coalesce(sum(coalesce((e->>'quantity')::numeric,1) * coalesce((e->>'unit_price')::numeric,0)),0) from jsonb_array_elements(i2.extras) e)),0) from customer_quote_items i2 where i2.quote_id = q2.id)) x
        from customer_quotes q2 left join staff_users su on su.id = q2.created_by_staff_id
        where (not v_is_sales or q2.created_by_staff_id = (a->>'id')::uuid)
          and (nullif(p->>'customer_id','') is null or q2.customer_id = (p->>'customer_id')::uuid)
          and (coalesce(p->>'status','') = '' or q2.status = p->>'status')
          and (coalesce(p->>'q','') = '' or q2.customer_name ilike '%' || (p->>'q') || '%' or q2.quote_number ilike '%' || (p->>'q') || '%'
               or (regexp_replace(p->>'q','\D','','g') <> '' and coalesce(q2.customer_phone,'') like '%' || ltrim(regexp_replace(p->>'q','\D','','g'), '0') || '%'))
        order by q2.created_at desc limit 200) s));
  end if;

  if v_act in ('get','save','convert','cancel','sent','link_customer') and nullif(p->>'quote_id','') is not null then
    select * into q from customer_quotes where id = (p->>'quote_id')::uuid for update;
    if not found then return jsonb_build_object('ok',false,'error','NOT_FOUND','message_he','ההצעה לא נמצאה.'); end if;
    if v_is_sales and q.created_by_staff_id <> (a->>'id')::uuid then
      return jsonb_build_object('ok',false,'error','PERMISSION_DENIED','message_he','איש מכירות רואה רק הצעות שהוא הפיק.');
    end if;
  elsif v_act in ('get','convert','cancel','sent','link_customer') then
    return jsonb_build_object('ok',false,'error','NOT_FOUND','message_he','ההצעה לא נמצאה.');
  end if;

  if v_act = 'get' then
    return jsonb_build_object('ok', true, 'quote', quote_view(a, q.id));

  -- ---------- שמירה (חדשה או עריכה) ----------
  elsif v_act = 'save' then
    f := coalesce(p->'quote', '{}'::jsonb);
    if q.id is not null and q.status <> 'open' then
      return jsonb_build_object('ok',false,'error','QUOTE_CLOSED','message_he','ההצעה כבר הומרה להזמנה או בוטלה — אפשר לשכפל אותה להצעה חדשה.');
    end if;
    v_cust := nullif(f->>'customer_id','')::uuid;
    if v_cust is not null then
      select * into c from customers where id = v_cust;
      if not found then return jsonb_build_object('ok',false,'error','CUSTOMER_NOT_FOUND','message_he','הלקוח לא נמצא.'); end if;
    end if;
    v_name := nullif(btrim(coalesce(f->>'customer_name','')),'');
    v_phone := normalize_phone(nullif(btrim(coalesce(f->>'customer_phone','')),''));
    if v_cust is null and v_phone is not null then
      -- טלפון של לקוח קיים — ההצעה נקשרת אליו
      select * into c from customers where phone = v_phone and deleted_at is null limit 1;
      if found then v_cust := c.id; end if;
    end if;
    if v_cust is not null then
      v_name := coalesce(v_name, customer_display_name(c)); v_phone := coalesce(v_phone, c.phone);
    end if;
    if v_name is null or length(v_name) < 2 then
      return jsonb_build_object('ok',false,'error','MISSING_NAME','message_he','חסר שם הלקוח.');
    end if;
    if jsonb_array_length(coalesce(f->'items','[]'::jsonb)) = 0 then
      return jsonb_build_object('ok',false,'error','NO_ITEMS','message_he','הוסיפו לפחות רכב אחד להצעה.');
    end if;
    if jsonb_array_length(f->'items') > 20 then
      return jsonb_build_object('ok',false,'error','TOO_MANY','message_he','עד 20 רכבים בהצעה אחת.');
    end if;

    -- בדיקת מחירים לפני שנוגעים במסד: אותם כללים כמו בתנאים המסחריים
    for it in select * from jsonb_array_elements(f->'items') loop
      v_n := v_n + 1;
      v_price := nullif(regexp_replace(coalesce(it->>'price',''), '[^0-9.]', '', 'g'),'')::numeric;
      if v_price is null or v_price <= 0 then
        return jsonb_build_object('ok',false,'error','BAD_PRICE','message_he','חסר מחיר לרכב ' || v_n || '.');
      end if;
      if nullif(btrim(coalesce(it->>'title','')),'') is null and nullif(it->>'vehicle_file_id','') is null then
        return jsonb_build_object('ok',false,'error','BAD_ITEM','message_he','חסר תיאור לרכב ' || v_n || '.');
      end if;
      v_list := null;
      if nullif(it->>'vehicle_file_id','') is not null then
        select list_price into v_list from vehicle_files where id = (it->>'vehicle_file_id')::uuid;
        if not found then return jsonb_build_object('ok',false,'error','VEHICLE_NOT_FOUND','message_he','רכב ' || v_n || ' לא נמצא במלאי.'); end if;
      end if;
      if v_list is not null and v_price > v_list and not v_can_price then
        return jsonb_build_object('ok',false,'error','ABOVE_LIST','message_he','רכב ' || v_n || ': אי אפשר להציע מעל מחיר המחירון (' || to_char(v_list,'FM999,999,999') || ' ₪).');
      end if;
      if v_list is not null and v_price < v_list and not v_can_price then
        if not v_can_disc then
          return jsonb_build_object('ok',false,'error','NO_DISCOUNT_PERMISSION','message_he','רכב ' || v_n || ': הנחה ממחיר המחירון (' || to_char(v_list,'FM999,999,999') || ' ₪) ניתנת רק על ידי מנהל המכירות.');
        end if;
        if v_list - v_price > discount_cap(v_list) then
          return jsonb_build_object('ok',false,'error','DISCOUNT_OVER_CAP','message_he','רכב ' || v_n || ': ההנחה (' || to_char(v_list - v_price,'FM999,999,999') || ' ₪) גבוהה מהתקרה (' || to_char(discount_cap(v_list),'FM999,999,999') || ' ₪). הנחה גבוהה יותר מאשר מנהל הרכש.');
        end if;
      end if;
      for ex in select * from jsonb_array_elements(coalesce(it->'extras','[]'::jsonb)) loop
        if nullif(btrim(coalesce(ex->>'label','')),'') is null or nullif(regexp_replace(coalesce(ex->>'unit_price',''), '[^0-9.]', '', 'g'),'') is null then
          return jsonb_build_object('ok',false,'error','BAD_EXTRA','message_he','רכב ' || v_n || ': לתוספת חסר תיאור או מחיר.');
        end if;
      end loop;
    end loop;

    if q.id is null then
      insert into customer_quotes (customer_id, lead_id, customer_name, customer_phone, customer_email, intro_text, notes, terms_text, valid_until, created_by_staff_id)
      values (v_cust, nullif(f->>'lead_id','')::uuid, v_name, v_phone, nullif(btrim(coalesce(f->>'customer_email','')),''),
              nullif(btrim(coalesce(f->>'intro_text','')),''), nullif(btrim(coalesce(f->>'notes','')),''), nullif(btrim(coalesce(f->>'terms_text','')),''),
              coalesce(nullif(f->>'valid_until','')::date, current_date + 7), (a->>'id')::uuid)
      returning * into q;
    else
      update customer_quotes set customer_id = v_cust, customer_name = v_name, customer_phone = v_phone,
        customer_email = nullif(btrim(coalesce(f->>'customer_email','')),''),
        intro_text = nullif(btrim(coalesce(f->>'intro_text','')),''), notes = nullif(btrim(coalesce(f->>'notes','')),''),
        terms_text = nullif(btrim(coalesce(f->>'terms_text','')),''),
        valid_until = coalesce(nullif(f->>'valid_until','')::date, valid_until)
      where id = q.id returning * into q;
      delete from customer_quote_items where quote_id = q.id;
    end if;

    v_n := 0;
    for it in select * from jsonb_array_elements(f->'items') loop
      v_n := v_n + 1; v_vf := null;
      if nullif(it->>'vehicle_file_id','') is not null then
        select * into v_vf from vehicle_files where id = (it->>'vehicle_file_id')::uuid;
      end if;
      select coalesce(jsonb_agg(jsonb_build_object(
               'catalog_item_id', nullif(e->>'catalog_item_id',''),
               'label', btrim(e->>'label'),
               'quantity', greatest(1, least(99, coalesce(nullif(e->>'quantity','')::int, 1))),
               'unit_price', nullif(regexp_replace(coalesce(e->>'unit_price',''), '[^0-9.]', '', 'g'),'')::numeric)), '[]'::jsonb)
        into v_extras from jsonb_array_elements(coalesce(it->'extras','[]'::jsonb)) e;
      insert into customer_quote_items (quote_id, sort_order, vehicle_file_id, title, trim, model_year, color, availability, description, list_price, price, extras)
      values (q.id, v_n, v_vf.id,
        coalesce(nullif(btrim(coalesce(it->>'title','')),''), btrim(coalesce(v_vf.make,'') || ' ' || coalesce(v_vf.model,''))),
        coalesce(nullif(btrim(coalesce(it->>'trim','')),''), v_vf.trim),
        coalesce(nullif(it->>'model_year','')::int, v_vf.model_year),
        coalesce(nullif(btrim(coalesce(it->>'color','')),''), v_vf.color),
        case when v_vf.id is null then null
             when v_vf.status in ('in_stock_israel','licensing_in_progress','assigned_to_customer') then 'israel' else 'way' end,
        nullif(btrim(coalesce(it->>'description','')),''),
        v_vf.list_price,
        nullif(regexp_replace(coalesce(it->>'price',''), '[^0-9.]', '', 'g'),'')::numeric,
        v_extras);
    end loop;

    insert into activity_log (event_type, target_type, target_id, performed_by_id, performed_by_name, details)
    values (case when nullif(p->>'quote_id','') is null then 'quote_created' else 'quote_updated' end, 'customer_quote', q.id,
            (a->>'id')::uuid, a->>'name', jsonb_build_object('quote_number', q.quote_number, 'customer_id', q.customer_id, 'items', v_n));
    return jsonb_build_object('ok', true, 'quote', quote_view(a, q.id),
      'message_he', case when nullif(p->>'quote_id','') is null then 'הצעת המחיר ' || q.quote_number || ' נשמרה.' else 'ההצעה עודכנה.' end);

  -- ---------- סימון שנשלחה ----------
  elsif v_act = 'sent' then
    update customer_quotes set sent_at = now() where id = q.id;
    insert into activity_log (event_type, target_type, target_id, performed_by_id, performed_by_name, details)
    values ('quote_sent', 'customer_quote', q.id, (a->>'id')::uuid, a->>'name', jsonb_build_object('quote_number', q.quote_number, 'channel', p->>'channel'));
    return jsonb_build_object('ok', true);

  -- ---------- קישור ללקוח (אחרי פתיחת לקוח מההצעה) ----------
  elsif v_act = 'link_customer' then
    if q.status <> 'open' then return jsonb_build_object('ok',false,'error','QUOTE_CLOSED','message_he','ההצעה סגורה.'); end if;
    select * into c from customers where id = nullif(p->>'customer_id','')::uuid;
    if not found then return jsonb_build_object('ok',false,'error','CUSTOMER_NOT_FOUND','message_he','הלקוח לא נמצא.'); end if;
    update customer_quotes set customer_id = c.id where id = q.id;
    return jsonb_build_object('ok', true, 'quote', quote_view(a, q.id));

  -- ---------- ביטול ----------
  elsif v_act = 'cancel' then
    if q.status <> 'open' then return jsonb_build_object('ok',false,'error','QUOTE_CLOSED','message_he','ההצעה כבר סגורה.'); end if;
    update customer_quotes set status = 'cancelled' where id = q.id;
    insert into activity_log (event_type, target_type, target_id, performed_by_id, performed_by_name, details)
    values ('quote_cancelled', 'customer_quote', q.id, (a->>'id')::uuid, a->>'name', jsonb_build_object('quote_number', q.quote_number));
    return jsonb_build_object('ok', true, 'quote', quote_view(a, q.id), 'message_he', 'ההצעה בוטלה.');

  -- ---------- המרה להזמנה ----------
  elsif v_act = 'convert' then
    if q.status <> 'open' then
      return jsonb_build_object('ok',false,'error','QUOTE_CLOSED','message_he','מההצעה הזו כבר הופקה הזמנה או שהיא בוטלה.');
    end if;
    if q.customer_id is null then
      return jsonb_build_object('ok',false,'error','NEED_CUSTOMER','message_he','כדי להפיק הזמנה צריך לפתוח ללקוח כרטיס עם תעודת זהות.');
    end if;
    v_reason := 'לפי הצעת מחיר ' || q.quote_number;
    for i in select * from customer_quote_items where quote_id = q.id order by sort_order loop
      v_res := deal_save(p_token, jsonb_build_object('customer_id', q.customer_id, 'vehicle_file_id', i.vehicle_file_id,
                 'order_id', v_order, 'registration_type', 'customer', 'end_user_same_as_customer', true));
      if not coalesce((v_res->>'ok')::boolean, false) then
        raise exception using errcode = 'P0003', message = i.title || coalesce(' ' || i.trim, '') || ': ' || coalesce(v_res->>'message_he', v_res->>'error');
      end if;
      v_deal := (v_res->'deal'->>'id')::uuid;
      v_order := coalesce(v_order, (v_res->'deal'->>'order_id')::uuid);
      update customer_quote_items set converted_deal_id = v_deal where id = i.id;

      if i.vehicle_file_id is null then
        v_warn := v_warn || to_jsonb(i.title || ': נפתח בלי רכב — שייכו רכב מהמלאי ואז הזינו מחיר (' || to_char(i.price,'FM999,999,999') || ' ₪).');
      else
        v_res := deal_terms_save(p_token, jsonb_build_object('deal_id', v_deal, 'sale_price', i.price, 'vat_rate', 18,
                   'price_includes_vat', true, 'discount_reason', v_reason));
        if not coalesce((v_res->>'ok')::boolean, false) then
          v_warn := v_warn || to_jsonb(i.title || ': המחיר מההצעה לא נשמר — ' || coalesce(v_res->>'message_he', v_res->>'error'));
        end if;
      end if;

      for ex in select * from jsonb_array_elements(i.extras) loop
        v_res := order_admin(p_token, case when nullif(ex->>'catalog_item_id','') is not null
                   then jsonb_build_object('action','extra_add','deal_id', v_deal, 'catalog_item_id', ex->>'catalog_item_id', 'quantity', ex->>'quantity')
                   else jsonb_build_object('action','extra_add','deal_id', v_deal, 'label', ex->>'label', 'unit_price', ex->>'unit_price', 'quantity', ex->>'quantity') end);
        if not coalesce((v_res->>'ok')::boolean, false) then
          v_warn := v_warn || to_jsonb(i.title || ' · ' || (ex->>'label') || ': ' || coalesce(v_res->>'message_he', v_res->>'error'));
        elsif v_res->'line'->>'approval_status' = 'pending' then
          v_warn := v_warn || to_jsonb((ex->>'label') || ': שורה חופשית — ממתינה לאישור מנהל.');
        end if;
      end loop;
    end loop;

    update customer_quotes set status = 'converted', converted_order_id = v_order, converted_at = now(), converted_by = (a->>'id')::uuid
     where id = q.id;
    insert into activity_log (event_type, target_type, target_id, performed_by_id, performed_by_name, details)
    values ('quote_converted', 'customer_quote', q.id, (a->>'id')::uuid, a->>'name',
            jsonb_build_object('quote_number', q.quote_number, 'order_id', v_order, 'warnings', v_warn));
    return jsonb_build_object('ok', true, 'quote', quote_view(a, q.id), 'order_id', v_order, 'customer_id', q.customer_id,
      'warnings', v_warn,
      'message_he', 'נפתחה הזמנה ' || (select order_number from customer_orders where id = v_order) || ' מהצעה ' || q.quote_number || '. הרכבים נרשמו על שם הלקוח — אפשר לשנות ב"רכב ורישום".');
  end if;

  return jsonb_build_object('ok',false,'error','BAD_ACTION','message_he','פעולה לא מוכרת.');
exception when sqlstate 'P0003' then
  return jsonb_build_object('ok', false, 'error', 'CONVERT_FAILED', 'message_he', 'ההזמנה לא נפתחה — ' || sqlerrm);
end $$;

revoke all on function quote_admin(text, jsonb) from public, anon, authenticated;
revoke all on function quote_view(jsonb, uuid) from public, anon, authenticated;
grant execute on function quote_admin(text, jsonb) to service_role;
grant execute on function quote_view(jsonb, uuid) to service_role;
revoke all on table customer_quotes, customer_quote_items from anon, authenticated;
