/* ============================================================
   ידידיה מוטורס — הצעות מחיר ללקוח
   הצעה לפני עסקה: שם הלקוח, רכב אחד או יותר (מהמלאי או בטקסט חופשי),
   תוספות, לוגו וחותמת. מההצעה מפיקים הזמנה בלחיצה (quote_admin → convert).
   כללי המחיר וההרשאות בשרת (quote_admin ב-Supabase).
   ============================================================ */
(function () {
  'use strict';
  if (!window.YMCust) return;
  var C = window.YMCust;
  var E = YM.escapeHtml;
  var session = C.session;
  var LOGO = new URL('design/assets/logo-doc.png', location.href).href;
  var STAMP = new URL('design/assets/stamp.png', location.href).href;
  var DEFAULT_INTRO = 'תודה על ההתעניינות! ריכזנו עבורך את הצעת המחיר לרכבים שביקשת. נשמח לעמוד לרשותך בכל שאלה.';
  var DEFAULT_TERMS = 'המחירים בשקלים וכוללים מע״מ. אגרת רישוי ומערכת איתור אינן כלולות במחיר. ההצעה כפופה לזמינות הרכב במועד ההזמנה ואינה מהווה הזמנה או שמירה של רכב.';

  var qs = { list: [], status: 'open', q: '', loaded: false };
  var ed = null;          // ההצעה שבעריכה
  var cur = null;         // ההצעה שמוצגת
  var pendingConvert = null; // הצעה שמחכה לפתיחת לקוח
  var catalog = null, vehicles = null;

  function api(payload) {
    return YM.api('/quotes/action', Object.assign({ token: session.token }, payload))
      .catch(function (err) { return { ok: false, message_he: err.message }; });
  }
  function num(v) { var n = Number(String(v == null ? '' : v).replace(/[^\d.]/g, '')); return isNaN(n) ? 0 : n; }
  function nis(n) { return YM.nis(n); }
  function d2(s) { if (!s) return ''; var p = String(s).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : s; }
  function show(id) { C.show(id); }
  function hide(id) { C.hide(id); }
  function firstName(n) { return String(n || '').trim().split(/\s+/)[0] || ''; }

  /* ---------- מסך הרשימה ---------- */
  var nq = document.getElementById('new-quote');
  if (nq) nq.addEventListener('click', function () { openNew({}); });
  document.querySelectorAll('#quote-status button').forEach(function (b) {
    b.addEventListener('click', function () {
      qs.status = b.getAttribute('data-st');
      document.querySelectorAll('#quote-status button').forEach(function (x) { x.classList.toggle('is-active', x === b); });
      loadList();
    });
  });
  var qTimer;
  var qIn = document.getElementById('quote-q');
  if (qIn) qIn.addEventListener('input', function () { clearTimeout(qTimer); qTimer = setTimeout(function () { qs.q = qIn.value.trim(); loadList(); }, 250); });

  async function loadList() {
    var host = document.getElementById('quote-rows');
    if (!host) return;
    if (!qs.loaded) host.innerHTML = '<div class="empty">טוען…</div>';
    var r = await api({ action: 'list', status: qs.status, q: qs.q });
    qs.loaded = true;
    if (!r.ok) { host.innerHTML = '<div class="empty">' + E(r.message_he || 'טעינת ההצעות נכשלה.') + '</div>'; return; }
    qs.list = r.quotes || [];
    if (!qs.list.length) {
      host.innerHTML = '<div class="empty">' + (qs.q ? 'לא נמצאו הצעות.' : qs.status === 'open' ? 'אין הצעות פתוחות. "הצעת מחיר חדשה" מתחילה אחת.' : 'אין הצעות בסינון הזה.') + '</div>';
      document.getElementById('quote-foot').innerHTML = '';
      return;
    }
    host.innerHTML = qs.list.map(rowHtml).join('');
    host.querySelectorAll('[data-qid]').forEach(function (el) {
      el.addEventListener('click', function () { openView(el.getAttribute('data-qid')); });
    });
    document.getElementById('quote-foot').innerHTML = qs.list.length + ' הצעות';
  }
  function rowHtml(q) {
    var veh = q.vehicles || [];
    return '<div class="q-row" data-qid="' + E(q.id) + '" role="button" tabindex="0">' +
      '<div><div class="t">' + E(q.customer_name) + '</div><div class="s ltr">' + E(q.quote_number) + '</div></div>' +
      '<div class="ltr">' + E(q.customer_phone ? YM.phoneHe(q.customer_phone) : '—') + '</div>' +
      '<div>' + E(veh.slice(0, 2).join(' · ')) + (veh.length > 2 ? ' <span class="s">+' + (veh.length - 2) + '</span>' : '') + '</div>' +
      '<div class="ltr">' + nis(q.total) + '</div>' +
      '<div>' + d2(q.created_at) + '<div class="s">' + E(q.created_by_name || '') + '</div></div>' +
      '<div>' + statusTag(q) + '</div></div>';
  }
  function statusTag(q) {
    if (q.status === 'converted') return '<span class="q-st ok">הזמנה ' + E(q.converted_order_number || '') + '</span>';
    if (q.status === 'cancelled') return '<span class="q-st off">בוטלה</span>';
    var exp = q.valid_until && q.valid_until < new Date().toISOString().slice(0, 10);
    return exp ? '<span class="q-st warn">פג תוקף ' + d2(q.valid_until) + '</span>' : '<span class="q-st">פתוחה עד ' + d2(q.valid_until) + '</span>';
  }

  /* הצעות של הלקוח בתוך כרטיס הלקוח */
  async function cardQuotes(customer, body) {
    var r = await api({ action: 'list', customer_id: customer.id });
    if (!r.ok || !(r.quotes || []).length) return;
    var sec = document.createElement('div');
    sec.className = 'sect q-card-sect';
    sec.innerHTML = '<h3>הצעות מחיר</h3>' + r.quotes.map(function (q) {
      return '<div class="list-row q-mini"><div class="lines"><span class="t">' + E(q.quote_number) + ' · ' + nis(q.total) + '</span>' +
        '<span class="s">' + E((q.vehicles || []).join(' · ')) + ' · ' + d2(q.created_at) + '</span></div>' +
        '<div class="row-actions">' + statusTag(q) + ' <button class="btn-icon" type="button" data-qopen="' + E(q.id) + '">פתיחה</button></div></div>';
    }).join('');
    var tools = body.querySelector('.card-tools');
    if (tools && tools.parentNode) tools.parentNode.insertBefore(sec, tools.nextSibling); else body.appendChild(sec);
    sec.querySelectorAll('[data-qopen]').forEach(function (b) {
      b.addEventListener('click', function () { hide('card-modal'); openView(b.getAttribute('data-qopen')); });
    });
  }

  /* ---------- עריכה ---------- */
  var form = document.getElementById('quote-form');

  function blankItem() { return { vehicle_file_id: null, title: '', trim: '', model_year: '', color: '', availability: null, description: '', list_price: null, price: '', extras: [] }; }

  function openNew(opts) {
    opts = opts || {};
    var c = opts.customer, l = opts.lead;
    ed = {
      id: null, customer_id: c ? c.id : null, lead_id: l ? l.id : null,
      customer_name: c ? c.name : (l ? l.full_name || '' : ''),
      customer_phone: c ? c.phone : (l ? l.phone || '' : ''),
      customer_email: c ? (c.invoice_email || '') : (l ? l.email || '' : ''),
      intro_text: DEFAULT_INTRO, notes: '', terms_text: DEFAULT_TERMS,
      valid_until: new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10),
      items: []
    };
    if (l && (l.brand || l.interest)) ed.notes = '';
    openEditor(l && (l.brand || l.interest) ? 'הלקוח התעניין ב: ' + [l.brand, l.interest].filter(Boolean).join(' · ') : '');
  }
  function openEdit(q, asCopy) {
    ed = JSON.parse(JSON.stringify(q));
    if (asCopy) { ed.id = null; ed.valid_until = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10); }
    ed.items = (ed.items || []).map(function (i) {
      return { vehicle_file_id: i.vehicle_file_id, title: i.title, trim: i.trim || '', model_year: i.model_year || '', color: i.color || '',
        availability: i.availability, description: i.description || '', list_price: i.list_price, price: i.price,
        extras: (i.extras || []).map(function (x) { return { catalog_item_id: x.catalog_item_id, label: x.label, quantity: x.quantity || 1, unit_price: x.unit_price }; }) };
    });
    openEditor('');
  }

  function openEditor(hint) {
    hide('quote-view-modal');
    document.getElementById('quote-modal-title').textContent = ed.id ? 'עריכת הצעה ' + (ed.quote_number || '') : 'הצעת מחיר חדשה';
    form.customer_name.value = ed.customer_name || '';
    form.customer_phone.value = ed.customer_phone ? YM.phoneHe(ed.customer_phone) : '';
    form.customer_email.value = ed.customer_email || '';
    form.intro_text.value = ed.intro_text || '';
    form.notes.value = ed.notes || '';
    form.terms_text.value = ed.terms_text || '';
    form.valid_until.value = ed.valid_until || '';
    document.getElementById('quote-hint').textContent = hint || '';
    document.getElementById('quote-hint').hidden = !hint;
    document.getElementById('quote-err').hidden = true;
    renderCustomerLink();
    renderItems();
    document.getElementById('qv-picker').hidden = true;
    show('quote-modal');
    if (!catalog) loadCatalog();
  }

  function renderCustomerLink() {
    var el = document.getElementById('quote-cust-link');
    el.innerHTML = ed.customer_id
      ? '<span class="q-linked">✓ מקושר לכרטיס לקוח</span> <button class="linkish" type="button" id="q-unlink">ניתוק</button>'
      : '<span class="s">לא חובה לפתוח לקוח בשביל הצעה. אם הטלפון שייך ללקוח קיים, ההצעה תיקשר אליו.</span>';
    var u = document.getElementById('q-unlink');
    if (u) u.addEventListener('click', function () { ed.customer_id = null; renderCustomerLink(); });
  }

  // חיפוש לקוח קיים לפי שם / טלפון
  var cTimer;
  form.customer_name.addEventListener('input', function () {
    ed.customer_name = form.customer_name.value;
    clearTimeout(cTimer);
    var q = form.customer_name.value.trim();
    var box = document.getElementById('quote-cust-sug');
    if (q.length < 2 || ed.customer_id) { box.hidden = true; return; }
    cTimer = setTimeout(async function () {
      var r = await YM.api('/customers/list', { token: session.token, q: q, limit: 6 }).catch(function () { return {}; });
      var list = (r && r.customers) || [];
      if (!list.length) { box.hidden = true; return; }
      box.innerHTML = list.map(function (c) {
        return '<button type="button" class="q-sug" data-id="' + E(c.id) + '">' + E(c.name) + ' <span class="s ltr">' + E(YM.phoneHe(c.phone)) + '</span></button>';
      }).join('');
      box.hidden = false;
      box.querySelectorAll('.q-sug').forEach(function (b, ix) {
        b.addEventListener('click', function () {
          var c = list[ix];
          ed.customer_id = c.id; ed.customer_name = c.name; ed.customer_phone = c.phone;
          form.customer_name.value = c.name; form.customer_phone.value = YM.phoneHe(c.phone);
          if (c.invoice_email && !form.customer_email.value) form.customer_email.value = c.invoice_email;
          box.hidden = true; renderCustomerLink();
        });
      });
    }, 250);
  });

  async function loadCatalog() {
    var r = await YM.api('/orders/action', { token: session.token, action: 'catalog' }).catch(function () { return {}; });
    catalog = ((r && r.items) || []).filter(function (x) { return x.active !== false; });
    renderItems();
  }

  function itemTitle(i) { return [i.title, i.trim].filter(Boolean).join(' '); }

  function renderItems() {
    var host = document.getElementById('quote-items');
    if (!ed.items.length) { host.innerHTML = '<div class="empty small">עוד אין רכבים בהצעה. הוסיפו רכב מהמלאי או רכב שלא במלאי.</div>'; updateTotal(); return; }
    host.innerHTML = ed.items.map(function (i, ix) {
      var stock = !!i.vehicle_file_id;
      var disc = stock && i.list_price && num(i.price) && num(i.price) < i.list_price ? i.list_price - num(i.price) : 0;
      return '<div class="qi" data-ix="' + ix + '">' +
        '<div class="qi-head"><b>רכב ' + (ix + 1) + '</b>' +
          (stock ? '<span class="q-st">' + (i.availability === 'israel' ? 'במלאי בארץ' : 'בדרך') + (i.vin_tail ? ' · ' + E(i.vin_tail) : '') + '</span>' : '<span class="q-st off">לא מהמלאי</span>') +
          '<span class="sp"></span>' +
          (ix > 0 ? '<button class="btn-icon qi-up" type="button" title="למעלה">↑</button>' : '') +
          '<button class="btn-icon danger qi-del" type="button">הסרה</button></div>' +
        '<div class="qi-grid">' +
          '<label>יצרן ודגם<input data-f="title" value="' + E(i.title || '') + '"' + (stock ? ' readonly' : '') + '></label>' +
          '<label>גימור<input data-f="trim" value="' + E(i.trim || '') + '"></label>' +
          '<label>שנה<input data-f="model_year" inputmode="numeric" dir="ltr" value="' + E(i.model_year || '') + '"></label>' +
          '<label>צבע<input data-f="color" value="' + E(i.color || '') + '"></label>' +
          '<label>מחיר כולל מע״מ<input data-f="price" inputmode="numeric" dir="ltr" value="' + E(i.price === '' || i.price == null ? '' : Number(i.price).toLocaleString('en-US')) + '"></label>' +
          '<div class="qi-list">' + (i.list_price ? 'מחירון: ' + nis(i.list_price) + (disc ? ' · <span class="warn-txt">הנחה ' + nis(disc) + '</span>' : '') : (stock ? '<span class="warn-txt">לרכב עוד אין מחירון</span>' : '')) + '</div>' +
        '</div>' +
        '<label class="qi-desc">פירוט / הערה לרכב (לא חובה)<input data-f="description" value="' + E(i.description || '') + '" placeholder="למשל: חבילת אבזור מלאה, גג פנורמי"></label>' +
        '<div class="qi-ex">' + (i.extras || []).map(function (x, xi) {
          return '<div class="qx" data-xi="' + xi + '"><span>' + E(x.label) + (x.quantity > 1 ? ' ×' + x.quantity : '') + '</span>' +
            '<input class="qx-price" inputmode="numeric" dir="ltr" value="' + E(Number(x.unit_price || 0).toLocaleString('en-US')) + '"' + (x.catalog_item_id ? ' readonly title="מחיר מהקטלוג"' : '') + '>' +
            '<button class="btn-icon qx-del" type="button" aria-label="הסרת תוספת">×</button></div>';
        }).join('') +
          '<div class="qx-add"><select class="qx-cat"><option value="">+ תוספת מהקטלוג…</option>' + (catalog || []).map(function (k) {
            return '<option value="' + E(k.id) + '">' + E(k.name) + ' · ' + nis(k.price) + '</option>';
          }).join('') + '</select><button class="btn-icon qx-free" type="button">+ תוספת חופשית</button></div>' +
        '</div></div>';
    }).join('');

    host.querySelectorAll('.qi').forEach(function (row) {
      var ix = Number(row.getAttribute('data-ix')), it = ed.items[ix];
      row.querySelectorAll('[data-f]').forEach(function (inp) {
        inp.addEventListener('input', function () {
          var f = inp.getAttribute('data-f');
          it[f] = f === 'price' ? num(inp.value) : inp.value;
          if (f === 'price') updateTotal();
        });
        if (inp.getAttribute('data-f') === 'price') inp.addEventListener('blur', function () {
          inp.value = it.price ? Number(it.price).toLocaleString('en-US') : ''; renderItems();
        });
      });
      row.querySelector('.qi-del').addEventListener('click', function () { ed.items.splice(ix, 1); renderItems(); });
      var up = row.querySelector('.qi-up');
      if (up) up.addEventListener('click', function () { var x = ed.items.splice(ix, 1)[0]; ed.items.splice(ix - 1, 0, x); renderItems(); });
      row.querySelectorAll('.qx').forEach(function (xr) {
        var xi = Number(xr.getAttribute('data-xi'));
        xr.querySelector('.qx-del').addEventListener('click', function () { it.extras.splice(xi, 1); renderItems(); });
        xr.querySelector('.qx-price').addEventListener('input', function (e) { it.extras[xi].unit_price = num(e.target.value); updateTotal(); });
      });
      row.querySelector('.qx-cat').addEventListener('change', function (e) {
        var k = (catalog || []).filter(function (x) { return x.id === e.target.value; })[0];
        if (!k) return;
        it.extras.push({ catalog_item_id: k.id, label: k.name, quantity: 1, unit_price: k.price });
        renderItems();
      });
      row.querySelector('.qx-free').addEventListener('click', async function () {
        var label = window.prompt('תיאור התוספת:');
        if (!label || !label.trim()) return;
        var price = window.prompt('מחיר כולל מע״מ (₪):');
        if (price === null || !num(price)) return;
        it.extras.push({ catalog_item_id: null, label: label.trim(), quantity: 1, unit_price: num(price) });
        renderItems();
      });
    });
    updateTotal();
  }

  function itemTotal(i) {
    return num(i.price) + (i.extras || []).reduce(function (s, x) { return s + num(x.unit_price) * (x.quantity || 1); }, 0);
  }
  function updateTotal() {
    var t = ed.items.reduce(function (s, i) { return s + itemTotal(i); }, 0);
    document.getElementById('quote-total').textContent = ed.items.length ? 'סה״כ בהצעה: ' + nis(t) : '';
  }

  document.getElementById('qv-add-free').addEventListener('click', function () {
    ed.items.push(blankItem()); renderItems();
    var ins = document.querySelectorAll('#quote-items .qi:last-child input[data-f="title"]');
    if (ins[0]) ins[0].focus();
  });

  /* בחירת רכב מהמלאי — אותה רשימה כמו בהזמנה */
  document.getElementById('qv-add-stock').addEventListener('click', async function () {
    var box = document.getElementById('qv-picker');
    box.hidden = false;
    document.getElementById('qv-q').value = '';
    document.getElementById('qv-q').focus();
    if (!vehicles) {
      document.getElementById('qv-list').innerHTML = '<div class="empty small">טוען רכבים…</div>';
      var r = await YM.api('/orders/action', { token: session.token, action: 'vehicle_picker' }).catch(function (e) { return { message_he: e.message }; });
      if (!r || !r.ok) { document.getElementById('qv-list').innerHTML = '<div class="empty small">' + E((r && r.message_he) || 'טעינת הרכבים נכשלה.') + '</div>'; return; }
      vehicles = r.vehicles || [];
    }
    renderPicker('');
  });
  document.getElementById('qv-close').addEventListener('click', function () { document.getElementById('qv-picker').hidden = true; });
  document.getElementById('qv-q').addEventListener('input', function (e) { renderPicker(e.target.value.trim().toLowerCase()); });

  function renderPicker(q) {
    var words = q.split(/\s+/).filter(Boolean);
    var list = (vehicles || []).filter(function (v) {
      var hay = [v.title, v.trim, v.model_year, v.color, v.vin, v.order_number, v.stock_lot_number].join(' ').toLowerCase();
      return words.every(function (w) { return hay.indexOf(w) > -1; });
    }).slice(0, 60);
    var host = document.getElementById('qv-list');
    if (!list.length) { host.innerHTML = '<div class="empty small">לא נמצאו רכבים.</div>'; return; }
    host.innerHTML = list.map(function (v, ix) {
      var taken = v.taken && v.taken.customer_name;
      var used = ed.items.some(function (i) { return i.vehicle_file_id === v.id; });
      return '<button type="button" class="qv-row' + (taken ? ' is-taken' : '') + '" data-ix="' + ix + '"' + (used ? ' disabled' : '') + '>' +
        '<span class="t">' + E([v.title, v.trim, v.model_year].filter(Boolean).join(' ')) + '</span>' +
        '<span class="s">' + E([v.color, v.where === 'israel' ? 'בארץ' : 'בדרך', v.vin_tail].filter(Boolean).join(' · ')) +
          (v.list_price ? ' · ' + nis(v.list_price) : '') + (taken ? ' · משויך: ' + E(v.taken.customer_name) : '') + (used ? ' · כבר בהצעה' : '') + '</span></button>';
    }).join('');
    host.querySelectorAll('.qv-row').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = list[Number(b.getAttribute('data-ix'))];
        ed.items.push({ vehicle_file_id: v.id, title: v.title, trim: v.trim || '', model_year: v.model_year || '', color: v.color || '',
          availability: v.where, vin_tail: v.vin_tail, description: '', list_price: v.list_price, price: v.list_price || '', extras: [] });
        document.getElementById('qv-picker').hidden = true;
        renderItems();
      });
    });
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var err = document.getElementById('quote-err');
    err.hidden = true;
    var payload = {
      customer_id: ed.customer_id, lead_id: ed.lead_id,
      customer_name: form.customer_name.value, customer_phone: form.customer_phone.value, customer_email: form.customer_email.value,
      intro_text: form.intro_text.value, notes: form.notes.value, terms_text: form.terms_text.value, valid_until: form.valid_until.value,
      items: ed.items.map(function (i) {
        return { vehicle_file_id: i.vehicle_file_id, title: i.title, trim: i.trim, model_year: i.model_year, color: i.color,
          description: i.description, price: num(i.price), extras: i.extras };
      })
    };
    if (!payload.customer_name.trim()) { err.textContent = 'חסר שם הלקוח.'; err.hidden = false; form.customer_name.focus(); return; }
    if (!payload.items.length) { err.textContent = 'הוסיפו לפחות רכב אחד.'; err.hidden = false; return; }
    var btn = document.getElementById('quote-save');
    btn.disabled = true; btn.textContent = 'שומר…';
    var r = await api({ action: 'save', quote_id: ed.id, quote: payload });
    btn.disabled = false; btn.textContent = 'שמירה והצגת ההצעה';
    if (!r.ok) { err.textContent = r.message_he || 'השמירה נכשלה.'; err.hidden = false; return; }
    hide('quote-modal');
    C.notice(r.message_he, 'ok');
    showQuote(r.quote);
    if (qs.loaded) loadList();
  });

  /* ---------- תצוגת ההצעה (המסמך) ---------- */
  async function openView(id) {
    var r = await api({ action: 'get', quote_id: id });
    if (!r.ok) { C.notice(r.message_he || 'ההצעה לא נמצאה.', 'err'); return; }
    showQuote(r.quote);
  }

  function docHtml(q) {
    var many = (q.items || []).length > 1;
    var h = '<div class="qd">' +
      '<div class="qd-top"><img class="qd-logo" src="' + LOGO + '" alt="ידידיה מוטורס">' +
        '<div class="qd-meta"><div class="qd-kind">הצעת מחיר</div><div class="ltr">' + E(q.quote_number) + '</div><div>' + d2(q.created_at) + '</div></div></div>' +
      '<div class="qd-to">לכבוד <b>' + E(q.customer_name) + '</b>' + (q.customer_phone ? ' · <span class="ltr">' + E(YM.phoneHe(q.customer_phone)) + '</span>' : '') + '</div>' +
      '<p class="qd-hi">שלום ' + E(firstName(q.customer_name)) + ',</p>' +
      (q.intro_text ? '<p class="qd-intro">' + E(q.intro_text) + '</p>' : '');
    (q.items || []).forEach(function (i, ix) {
      var disc = i.list_price && i.price < i.list_price;
      h += '<div class="qd-car">' +
        '<div class="qd-car-head"><div><div class="qd-car-t">' + (many ? '<span class="qd-n">' + (ix + 1) + '</span>' : '') + E(itemTitle(i)) + '</div>' +
          '<div class="qd-car-s">' + E([i.model_year, i.color, i.availability === 'israel' ? 'זמין במלאי' : i.availability === 'way' ? 'בדרך לארץ' : ''].filter(Boolean).join(' · ')) + '</div>' +
          (i.description ? '<div class="qd-car-d">' + E(i.description) + '</div>' : '') + '</div>' +
          '<div class="qd-price">' + (disc ? '<s>' + nis(i.list_price) + '</s>' : '') + '<b>' + nis(i.price) + '</b></div></div>';
      if ((i.extras || []).length) {
        h += '<div class="qd-ex">' + i.extras.map(function (x) {
          return '<div><span>+ ' + E(x.label) + (x.quantity > 1 ? ' ×' + x.quantity : '') + '</span><span>' + nis(x.unit_price * (x.quantity || 1)) + '</span></div>';
        }).join('') + '<div class="qd-sub"><span>סה״כ לרכב</span><span>' + nis(i.price + (i.extras_total || 0)) + '</span></div></div>';
      }
      h += '</div>';
    });
    var total = q.total || 0;
    h += '<div class="qd-total"><div><span>' + (many ? 'סה״כ להצעה' : 'סה״כ') + ' (כולל מע״מ)</span><b>' + nis(total) + '</b></div>' +
      '<div class="qd-vat"><span>מתוכם מע״מ 18%</span><span>' + nis(total - total / 1.18) + '</span></div></div>';
    if (q.notes) h += '<div class="qd-notes"><b>הערות</b><div>' + E(q.notes).replace(/\n/g, '<br>') + '</div></div>';
    h += '<div class="qd-terms">' + (q.valid_until ? '<div>ההצעה בתוקף עד ' + d2(q.valid_until) + '.</div>' : '') +
      (q.terms_text ? '<div>' + E(q.terms_text) + '</div>' : '') + '</div>';
    h += '<div class="qd-sign"><div class="qd-rep">בברכה,<br><b>' + E(q.created_by_name || '') + '</b>' +
        (q.created_by_phone ? '<br><span class="ltr">' + E(YM.phoneHe(q.created_by_phone)) + '</span>' : '') + '<br>ידידיה מוטורס</div>' +
      '<div class="qd-stamp"><img src="' + STAMP + '" alt="חותמת ידידיה סחר בע״מ"></div></div>';
    h += '<div class="qd-foot">מתחם ידידיה – המעפילים 1, קריית אתא · טל׳ ‎*6843 · Motors@Yedidia.co.il</div></div>';
    return h;
  }

  function showQuote(q) {
    cur = q;
    document.getElementById('qview-title').textContent = 'הצעת מחיר ' + q.quote_number + ' · ' + q.status_he;
    document.getElementById('qview-doc').innerHTML = docHtml(q);
    var open = q.status === 'open', mine = q.can_edit && !C.viewOnly;
    var acts = '';
    acts += '<button class="btn-primary" type="button" id="qv-print">הדפסה / PDF</button>';
    acts += '<button class="btn-ghost" type="button" id="qv-wa">שליחה בוואטסאפ</button>';
    if (open && mine) acts += '<button class="btn-primary" type="button" id="qv-convert">הפקת הזמנה מההצעה</button>';
    if (open && mine) acts += '<button class="btn-ghost" type="button" id="qv-edit">עריכה</button>';
    if (!C.viewOnly) acts += '<button class="btn-ghost" type="button" id="qv-copy">שכפול להצעה חדשה</button>';
    if (q.status === 'converted' && q.customer_id) acts += '<button class="btn-ghost" type="button" id="qv-order">פתיחת ההזמנה ' + E(q.converted_order_number || '') + '</button>';
    if (open && mine) acts += '<button class="btn-ghost danger" type="button" id="qv-cancel">ביטול ההצעה</button>';
    document.getElementById('qview-actions').innerHTML = acts;
    document.getElementById('qview-warn').innerHTML = '';
    bind('qv-print', function () { printDoc(q); });
    bind('qv-wa', function () { sendWa(q); });
    bind('qv-edit', function () { openEdit(q, false); });
    bind('qv-copy', function () { openEdit(q, true); });
    bind('qv-convert', function () { convert(q); });
    bind('qv-order', function () { hide('quote-view-modal'); C.openCard(q.customer_id); });
    bind('qv-cancel', async function () {
      if (!window.confirm('לבטל את הצעה ' + q.quote_number + '?')) return;
      var r = await api({ action: 'cancel', quote_id: q.id });
      C.notice(r.message_he || (r.ok ? 'בוטלה.' : 'הביטול נכשל.'), r.ok ? 'ok' : 'err');
      if (r.ok) { showQuote(r.quote); loadList(); }
    });
    show('quote-view-modal');
    document.getElementById('qview-doc').scrollTop = 0;
  }
  function bind(id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('click', fn); }

  function printDoc(q) {
    var css = document.getElementById('quote-doc-css').textContent;
    var w = window.open('', '_blank');
    if (!w) { C.notice('הדפדפן חסם את חלון ההדפסה — אפשרו חלונות קופצים לפאנל.', 'err'); return; }
    w.document.open();
    w.document.write('<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>הצעת מחיר ' + E(q.quote_number) + ' — ' + E(q.customer_name) + '</title>' +
      '<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@300;400;500;700&display=swap" rel="stylesheet">' +
      '<style>' + css + ' body{margin:0;background:#fff} @page{size:A4;margin:14mm 12mm}</style></head><body>' + docHtml(q) +
      '<script>window.onload=function(){setTimeout(function(){window.print()},350)}<\/script></body></html>');
    w.document.close();
    api({ action: 'sent', quote_id: q.id, channel: 'print' });
  }

  function sendWa(q) {
    var lines = (q.items || []).map(function (i) {
      return '• ' + itemTitle(i) + (i.model_year ? ' ' + i.model_year : '') + (i.color ? ' · ' + i.color : '') + ' — ' + nis(i.price) +
        (i.extras || []).map(function (x) { return '\n   + ' + x.label + ' — ' + nis(x.unit_price * (x.quantity || 1)); }).join('');
    }).join('\n');
    var text = 'שלום ' + firstName(q.customer_name) + ',\n' + (q.intro_text || DEFAULT_INTRO) + '\n\n' +
      'הצעת מחיר ' + q.quote_number + ':\n' + lines + '\n\n' +
      'סה״כ כולל מע״מ: ' + nis(q.total) + '\n' +
      (q.valid_until ? 'ההצעה בתוקף עד ' + d2(q.valid_until) + '.\n' : '') + '\n' +
      (q.created_by_name || '') + ', ידידיה מוטורס';
    var phone = String(q.customer_phone || '').replace(/\D/g, '');
    if (phone.indexOf('0') === 0) phone = '972' + phone.slice(1);
    window.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(text), '_blank');
    api({ action: 'sent', quote_id: q.id, channel: 'whatsapp' });
  }

  /* ---------- הפקת הזמנה ---------- */
  async function convert(q) {
    if (!q.customer_id) {
      if (!window.confirm('כדי להפיק הזמנה צריך כרטיס לקוח עם תעודת זהות.\nלפתוח עכשיו לקוח עם הפרטים מההצעה? אחרי השמירה ההזמנה תיפתח אוטומטית.')) return;
      pendingConvert = q.id;
      hide('quote-view-modal');
      C.openCustomerForm({ name: q.customer_name, phone: q.customer_phone, email: q.customer_email, lead_id: q.lead_id });
      return;
    }
    if (!q.customer_has_id) {
      if (window.confirm('ללקוח אין מספר זיהוי תקין בכרטיס — בלעדיו אי אפשר לפתוח הזמנה.\nלהשלים עכשיו? אחרי השמירה ההזמנה תיפתח אוטומטית.')) {
        pendingConvert = q.id;
        hide('quote-view-modal');
        C.editCustomer(q.customer_id);
      }
      return;
    }
    var n = (q.items || []).length;
    if (!window.confirm('להפיק הזמנה מהצעה ' + q.quote_number + '?\n' + n + (n === 1 ? ' רכב' : ' רכבים') + ' ייכנסו להזמנה עם המחירים והתוספות מההצעה, רשומים על שם הלקוח (אפשר לשנות אחר כך).')) return;
    var btn = document.getElementById('qv-convert');
    if (btn) { btn.disabled = true; btn.textContent = 'מפיק הזמנה…'; }
    var r = await api({ action: 'convert', quote_id: q.id });
    if (btn) { btn.disabled = false; btn.textContent = 'הפקת הזמנה מההצעה'; }
    if (!r.ok) {
      document.getElementById('qview-warn').innerHTML = '<div class="banner">' + E(r.message_he || 'הפקת ההזמנה נכשלה.') + '</div>';
      return;
    }
    hide('quote-view-modal');
    loadList();
    await C.reload();
    await C.openCard(r.customer_id);
    var w = r.warnings || [];
    C.notice(r.message_he + (w.length ? ' לתשומת לב: ' + w.join(' · ') : ''), w.length ? 'err' : 'ok');
  }

  // נקרא מ-customers.js אחרי שמירת לקוח; מחזיר true אם ההמשך בידינו
  function afterCustomer(customerId) {
    if (!pendingConvert) return false;
    var qid = pendingConvert; pendingConvert = null;
    (async function () {
      var r = await api({ action: 'link_customer', quote_id: qid, customer_id: customerId });
      if (!r.ok) { C.notice(r.message_he || 'קישור ההצעה ללקוח נכשל.', 'err'); C.openCard(customerId); return; }
      showQuote(r.quote);
      if (r.quote.customer_has_id) convert(r.quote);
    })();
    return true;
  }

  window.YMQuotes = { openNew: openNew, openView: openView, loadList: loadList, cardQuotes: cardQuotes, afterCustomer: afterCustomer };
})();
