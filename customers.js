/* ============================================================
   ידידיה מוטורס — לקוחות ועסקאות
   כל הלוגיקה (כפילויות, כלל 2.1 לשיוך רכב, הרשאות) בשרת.
   המסך מציג את מה שהגיע ומעביר פעולות ל-n8n → Supabase.
   ============================================================ */
(function () {
  'use strict';

  var E = YM.escapeHtml;
  var session = YM.getSession();
  var LOGIN_URL = 'login.html' + (location.search ? '?next=' + encodeURIComponent('customers.html' + location.search) : '');
  if (!session) { location.replace(LOGIN_URL); return; }
  var perms = session.permissions || [];
  var can = function (k) { return perms.indexOf(k) > -1; };
  // הנהלת חשבונות: רואה לקוחות ועסקאות ומנהלת תשלומים, בלי לערוך לקוח, תנאים או סטטוס
  var VIEW_ONLY = !can('create_customer_deal');
  if (VIEW_ONLY) document.documentElement.classList.add('view-only');

  var state = { rows: [], total: 0, q: '', type: '', archive: '', counts: {}, loading: false, card: null, cardId: null, siblings: {} };
  var LEAD_LINK = (function () { try { return new URLSearchParams(location.search).get('lead'); } catch (e) { return null; } })();
  var TYPES = [{ key: '', label: 'הכל' }, { key: 'individual', label: 'פרטיים' }, { key: 'company', label: 'חברות' }];
  var DEAL_DOCS = [
    ['memorandum_of_understanding', 'זיכרון דברים'], ['purchase_agreement', 'הסכם רכישה'],
    ['financing_agreement', 'הסכם מימון'], ['trade_in_agreement', 'הסכם טרייד-אין'],
    ['signed_order_form', 'טופס הזמנה חתום'], ['vehicle_license_copy', 'צילום רישיון רכב'],
    ['power_of_attorney', 'ייפוי כוח'], ['other', 'אחר']
  ];
  var CUST_DOCS = [['id_card', 'תעודת זהות'], ['drivers_license', 'רישיון נהיגה'], ['company_registration', 'תעודת התאגדות'],
                   ['power_of_attorney', 'ייפוי כוח'], ['invoice_details', 'פרטים לחשבונית'],
                   ['company_shareholders_approval', 'אישור בעלי מניות ומורשה חתימה'], ['other', 'אחר']];
  var LEAD_STATUSES = [['new', 'חדש'], ['no_answer', 'לא ענה'], ['contacted', 'בטיפול'], ['meeting', 'נקבעה פגישה'],
                       ['converted', 'הפך ללקוח'], ['closed', 'לא רלוונטי'], ['spam', 'ספאם']];
  var LEAD_OPEN = ['new', 'no_answer', 'contacted', 'meeting'];
  var leads = { rows: [], counts: {}, filter: '', loaded: false, staff: [], me: null, canAssign: false,
                q: '', src: '', who: '', sort: 'new' };
  (function () { // סינון ומיון נשמרים לכל משתמש בדפדפן שלו
    try { var v = JSON.parse(localStorage.getItem('ym.leadView') || '{}');
      ['filter', 'src', 'who', 'sort'].forEach(function (k) { if (typeof v[k] === 'string') leads[k] = v[k]; });
    } catch (e) {}
  })();
  function saveLeadView() {
    try { localStorage.setItem('ym.leadView', JSON.stringify({ filter: leads.filter, src: leads.src, who: leads.who, sort: leads.sort })); } catch (e) {}
  }
  var DEAL_STATUSES = [['open', 'פתוחה'], ['pending_signatures', 'ממתינה לחתימות'], ['completed', 'הושלמה'], ['cancelled', 'בוטלה']];

  /* ---------- חלון שאלה/אישור בתוך הדף (במקום prompt/confirm של הדפדפן, שנחסמים בחלק מהטלפונים) ---------- */
  function uiDialog(opts) {
    return new Promise(function (resolve) {
      var wrap = document.createElement('div');
      wrap.className = 'modal ui-dialog';
      wrap.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true">' +
        '<div class="ui-dialog-text"></div>' +
        (opts.input ? '<textarea class="ui-dialog-input" rows="2"></textarea>' : '') +
        '<div class="modal-actions"><button class="' + (opts.danger ? 'btn-primary danger' : 'btn-primary') + ' ui-ok" type="button"></button>' +
        '<button class="btn-ghost ui-cancel" type="button">ביטול</button></div></div>';
      wrap.querySelector('.ui-dialog-text').textContent = opts.text || '';
      wrap.querySelector('.ui-ok').textContent = opts.okLabel || 'אישור';
      var inp = wrap.querySelector('.ui-dialog-input');
      if (inp) inp.value = opts.value == null ? '' : String(opts.value);
      document.body.appendChild(wrap);
      var done = function (v) { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
      var onKey = function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); done(opts.input ? null : false); }
        else if (e.key === 'Enter' && !e.shiftKey && (!inp || document.activeElement === inp)) { e.preventDefault(); done(inp ? inp.value : true); }
      };
      document.addEventListener('keydown', onKey, true);
      wrap.querySelector('.ui-ok').addEventListener('click', function () { done(inp ? inp.value : true); });
      wrap.querySelector('.ui-cancel').addEventListener('click', function () { done(opts.input ? null : false); });
      wrap.addEventListener('click', function (e) { if (e.target === wrap) done(opts.input ? null : false); });
      setTimeout(function () { (inp || wrap.querySelector('.ui-ok')).focus(); }, 30);
    });
  }
  function uiPrompt(text, value, okLabel) { return uiDialog({ text: text, input: true, value: value, okLabel: okLabel }); }
  /* שורה חופשית: תיאור + מחיר לפני/כולל מע"מ (מקלידים אחד, השני מושלם) */
  function customLineDialog() {
    return new Promise(function (resolve) {
      var wrap = document.createElement('div');
      wrap.className = 'modal ui-dialog';
      wrap.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true"><form class="form" novalidate>' +
        '<div class="field"><label for="cl-label">תיאור השורה</label>' +
        '<input id="cl-label" placeholder="למשל: התקנת וו גרירה מקורי"></div>' +
        '<div class="grid2"><div class="field"><label for="cl-price">מחיר כולל מע"מ (₪)</label>' +
        '<input id="cl-price" inputmode="decimal" dir="ltr" autocomplete="off"></div></div>' +
        '<div class="modal-actions"><button class="btn-primary" type="submit">הוספה</button>' +
        '<button class="btn-ghost ui-cancel" type="button">ביטול</button></div></form></div>';
      document.body.appendChild(wrap);
      var lab = wrap.querySelector('#cl-label'), price = wrap.querySelector('#cl-price');
      if (window.YMVat) YMVat.attach(price);
      var done = function (v) { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
      var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
      document.addEventListener('keydown', onKey, true);
      wrap.querySelector('form').addEventListener('submit', function (e) {
        e.preventDefault();
        if (!lab.value.trim()) { notice('חסר תיאור לשורה.', 'err'); lab.focus(); return; }
        if (!String(price.value).trim()) { notice('חסר מחיר — הזינו לפני מע"מ או כולל מע"מ.', 'err'); return; }
        done({ label: lab.value.trim(), price: price.value });
      });
      wrap.querySelector('.ui-cancel').addEventListener('click', function () { done(null); });
      wrap.addEventListener('click', function (e) { if (e.target === wrap) done(null); });
      lab.focus();
    });
  }
  function uiConfirm(text, okLabel, danger) { return uiDialog({ text: text, okLabel: okLabel, danger: danger }); }
  /* בקשת הנחה: סכום + לפני/כולל מע"מ + נימוק */
  function discountDialog(vatRate) {
    var rate = Number(vatRate) || 18;
    return new Promise(function (resolve) {
      var wrap = document.createElement('div');
      wrap.className = 'modal ui-dialog';
      wrap.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true"><form class="form" novalidate>' +
        '<div class="field"><label for="dr-amt">סכום ההנחה (₪)</label>' +
        '<input id="dr-amt" inputmode="decimal" dir="ltr" autocomplete="off"></div>' +
        '<div class="field"><label>הסכום הוא</label><div class="dr-basis">' +
        '<label><input type="radio" name="dr-basis" value="before_vat" checked> לפני מע"מ</label> ' +
        '<label><input type="radio" name="dr-basis" value="incl_vat"> כולל מע"מ</label></div>' +
        '<div class="terms-note dr-calc"></div></div>' +
        '<div class="field"><label for="dr-why">נימוק</label><textarea id="dr-why" rows="2"></textarea></div>' +
        '<div class="modal-actions"><button class="btn-primary" type="submit">שליחה לאישור</button>' +
        '<button class="btn-ghost ui-cancel" type="button">ביטול</button></div></form></div>';
      document.body.appendChild(wrap);
      var amt = wrap.querySelector('#dr-amt'), why = wrap.querySelector('#dr-why'), calc = wrap.querySelector('.dr-calc');
      var basis = function () { return wrap.querySelector('input[name="dr-basis"]:checked').value; };
      var num = function () { return Number(String(amt.value).replace(/[^0-9.]/g, '')) || 0; };
      var upd = function () {
        var n = num();
        if (!n) { calc.textContent = ''; return; }
        calc.textContent = basis() === 'before_vat'
          ? 'כולל מע"מ ' + rate + '%: ' + YM.nis(Math.round(n * (1 + rate / 100) * 100) / 100)
          : 'לפני מע"מ: ' + YM.nis(Math.round(n / (1 + rate / 100) * 100) / 100);
      };
      amt.addEventListener('input', upd);
      wrap.querySelectorAll('input[name="dr-basis"]').forEach(function (r) { r.addEventListener('change', upd); });
      var done = function (v) { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
      var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
      document.addEventListener('keydown', onKey, true);
      wrap.querySelector('form').addEventListener('submit', function (e) {
        e.preventDefault();
        if (!num()) { notice('חסר סכום הנחה.', 'err'); amt.focus(); return; }
        if (!why.value.trim()) { notice('בקשת הנחה מחייבת נימוק.', 'err'); why.focus(); return; }
        done({ amount: num(), vat_basis: basis(), reason: why.value.trim() });
      });
      wrap.querySelector('.ui-cancel').addEventListener('click', function () { done(null); });
      wrap.addEventListener('click', function (e) { if (e.target === wrap) done(null); });
      amt.focus();
    });
  }

  load(true);

  /* ---------- רשימה ---------- */
  async function load(first) {
    if (state.loading) return;
    state.loading = true;
    var res;
    try {
      res = await YM.api('/customers/list', { token: session.token, q: state.q, type: state.type || null, archive: state.archive || null, limit: 100 });
    } catch (err) {
      state.loading = false;
      if (first) bootError(err.message); else notice(err.message, 'err');
      return;
    }
    state.loading = false;
    if (res.ok !== true) {
      if (res.__status === 401 || ['INVALID_TOKEN','SESSION_EXPIRED','USER_INACTIVE','SESSION_INVALID'].indexOf(res.error) > -1) {
        YM.clearSession(); location.replace(LOGIN_URL); return;
      }
      if (first) bootError(res.message_he || 'טעינת הלקוחות נכשלה.'); else notice(res.message_he, 'err');
      return;
    }
    state.rows = res.customers || [];
    state.total = res.total || 0;
    state.counts = res.counts || {};
    state.archiveMode = res.archive || 'active';
    render();
    document.getElementById('boot').hidden = true;
    document.getElementById('shell').hidden = false;
    if (first && LEAD_LINK) openLeadLink();
  }

  /* קישור ישיר לליד (מהמייל): customers.html?lead=<id> */
  function openLeadLink() {
    var tab = document.querySelector('.tab[data-tab="leads"]');
    if (tab) tab.click();
  }

  function bootError(text) {
    var boot = document.getElementById('boot');
    boot.innerHTML = '<div class="mark">YEDIDIA MOTORS</div><div class="msg">' + E(text) + '</div>' +
      '<button class="btn-primary" type="button" id="boot-retry">נסו שוב</button>';
    boot.hidden = false;
    document.getElementById('boot-retry').addEventListener('click', function () { location.reload(); });
  }

  function notice(text, kind) {
    var el = document.getElementById('notice');
    if (!text) { el.innerHTML = ''; return; }
    el.innerHTML = '<div class="banner ' + (kind === 'err' ? '' : 'info') + '">' + E(text) + '</div>';
    if (kind !== 'err') setTimeout(function () { el.innerHTML = ''; }, 4500);
  }

  function render() {
    YM.renderNav('nav', 'customers.html', perms);
    document.getElementById('avatar').textContent = YM.initials(session.user && session.user.name);
    document.getElementById('eyebrow').textContent = YM.roleHe(session.user && session.user.role);
    document.getElementById('meta-line').textContent = state.total + ' לקוחות' + (state.archiveMode === 'archived' ? ' בארכיון' : '') +
      (state.q ? ' · חיפוש: ' + state.q + (state.archiveMode === 'all' ? ' (כולל ארכיון)' : '') : '');

    var open = state.rows.reduce(function (s, c) { return s + (Number(c.deals_open) || 0); }, 0);
    document.getElementById('side-box').innerHTML =
      '<div class="stat-box"><div class="label">לקוחות</div><div class="stat-figure">' + state.total + '</div>' +
      '<div class="stat-note">' + open + ' עסקאות פתוחות</div></div>';

    var tf = document.getElementById('type-filters');
    tf.innerHTML = TYPES.map(function (t) {
      return '<button class="chip' + (state.type === t.key ? ' is-active' : '') + '" type="button" data-type="' + t.key + '">' + t.label + '</button>';
    }).join('');
    var am = state.archiveMode || 'active', cn = state.counts || {};
    tf.innerHTML += '<span class="chip-sep" aria-hidden="true"></span>' + [
      ['active', 'פעילים', cn.active], ['archived', 'ארכיון', cn.archived], ['all', 'הכל', null]
    ].map(function (o) {
      return '<button class="chip' + (am === o[0] ? ' is-active' : '') + '" type="button" data-arch="' + o[0] + '">' + o[1] +
        (o[2] != null ? ' · ' + o[2] : '') + '</button>';
    }).join('');
    tf.querySelectorAll('.chip[data-type]').forEach(function (c) {
      c.addEventListener('click', function () { state.type = c.getAttribute('data-type'); load(false); });
    });
    tf.querySelectorAll('.chip[data-arch]').forEach(function (c) {
      c.addEventListener('click', function () { state.archive = c.getAttribute('data-arch'); load(false); });
    });
    renderRows();
    if (!leads.loaded) loadLeads();
  }

  /* ---------- לידים: סטטוס, שיוך, סינון ומיון ---------- */
  function openCount() { return LEAD_OPEN.reduce(function (n, k) { return n + (Number(leads.counts[k]) || 0); }, 0); }

  async function loadLeads() {
    var r, seq = (leads.seq = (leads.seq || 0) + 1);
    try { r = await YM.api('/leads/list', { token: session.token, status: leads.filter || null, limit: 500 }); }
    catch (err) { document.getElementById('lead-rows').innerHTML = '<div class="empty">' + E(err.message) + '</div>'; return; }
    if (seq !== leads.seq) return; // תשובה ישנה — כבר נשלחה בקשה חדשה יותר
    if (r.ok !== true) { document.getElementById('lead-rows').innerHTML = '<div class="empty">' + E(r.message_he || 'טעינת הלידים נכשלה.') + '</div>'; return; }
    leads.rows = r.leads || []; leads.counts = r.counts || {}; leads.loaded = true;
    leads.staff = r.staff || []; leads.me = r.me || null; leads.canAssign = r.can_assign === true;
    var open = openCount();
    var badge = document.getElementById('leads-count');
    badge.textContent = open; badge.hidden = !open;
    if (LEAD_LINK) { leads.q = ''; leads.src = ''; leads.who = ''; } // קישור ממייל — לא להסתיר את הליד בסינון
    renderLeadFilters();
    renderLeadTools();
    renderLeads();
    if (LEAD_LINK) {
      var hit = document.querySelector('.lead-row[data-id="' + LEAD_LINK.replace(/[^0-9a-f-]/gi, '') + '"]');
      if (!hit && leads.filter !== 'all') { leads.filter = 'all'; loadLeads(); return; }
      if (hit) {
        hit.classList.add('is-linked');
        setTimeout(function () { hit.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 60);
      } else notice('הליד מהקישור לא נמצא.', 'err');
      LEAD_LINK = null;
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
    }
  }

  function renderLeadFilters() {
    var host = document.getElementById('lead-filters');
    var opts = [['', 'פתוחים']].concat(LEAD_STATUSES).concat([['all', 'הכל']]);
    host.innerHTML = opts.map(function (o) {
      var n = o[0] === '' ? openCount() : o[0] === 'all' ? null : (Number(leads.counts[o[0]]) || 0);
      return '<button class="chip' + (leads.filter === o[0] ? ' is-active' : '') + '" type="button" data-f="' + o[0] + '">' + o[1] + (n !== null ? ' · ' + n : '') + '</button>';
    }).join('');
    host.querySelectorAll('.chip').forEach(function (c) {
      c.addEventListener('click', function () { leads.filter = c.getAttribute('data-f'); saveLeadView(); loadLeads(); });
    });
  }

  function renderLeadTools() {
    var who = document.getElementById('lead-who');
    var opts = [['', 'כל האחראים'], ['me', 'שלי'], ['none', 'לא משויכים']].concat(
      leads.staff.filter(function (s) { return s.id !== leads.me; }).map(function (s) { return [s.id, s.name]; }));
    if (leads.who && !opts.some(function (o) { return o[0] === leads.who; })) leads.who = '';
    who.innerHTML = opts.map(function (o) { return '<option value="' + E(o[0]) + '">' + E(o[1]) + '</option>'; }).join('');
    who.value = leads.who;
    document.getElementById('lead-src').value = leads.src;
    document.getElementById('lead-sort').value = leads.sort;
    document.getElementById('lead-q').value = leads.q;
  }

  (function wireLeadTools() {
    var q = document.getElementById('lead-q'), t;
    q.addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { leads.q = q.value.trim(); renderLeads(); }, 150); });
    [['lead-src', 'src'], ['lead-who', 'who'], ['lead-sort', 'sort']].forEach(function (x) {
      var el = document.getElementById(x[0]);
      el.addEventListener('change', function () { leads[x[1]] = el.value; saveLeadView(); renderLeads(); });
    });
    document.getElementById('lead-reset').addEventListener('click', function () {
      leads.q = ''; leads.src = ''; leads.who = ''; saveLeadView(); renderLeadTools(); renderLeads();
    });
  })();

  function digits(x) { return String(x || '').replace(/\D/g, ''); }
  function visibleLeads() {
    var q = leads.q.toLowerCase(), qd = digits(leads.q);
    var rows = leads.rows.filter(function (l) {
      if (leads.src && l.source !== leads.src) return false;
      if (leads.who === 'me' && l.assigned_to !== leads.me) return false;
      if (leads.who === 'none' && l.assigned_to) return false;
      if (leads.who && leads.who !== 'me' && leads.who !== 'none' && l.assigned_to !== leads.who) return false;
      if (!q) return true;
      if (qd.length >= 3) {
        var p = digits(l.phone);
        if (p.indexOf(qd) >= 0 || p.indexOf(qd.replace(/^0/, '972')) >= 0) return true;
      }
      return [l.full_name, l.email, l.brand, l.interest, l.message, l.form_name, l.campaign_name, l.notes, l.assigned_to_name]
        .some(function (v) { return v && String(v).toLowerCase().indexOf(q) >= 0; });
    });
    var order = {}; LEAD_STATUSES.forEach(function (s, i) { order[s[0]] = i; });
    var t = function (l) { return new Date(l.created_at).getTime() || 0; };
    rows.sort(function (a, b) {
      if (leads.sort === 'old') return t(a) - t(b);
      if (leads.sort === 'status') return ((order[a.status] || 0) - (order[b.status] || 0)) || (t(b) - t(a));
      if (leads.sort === 'owner') {
        var an = a.assigned_to_name || '￿', bn = b.assigned_to_name || '￿';
        return an.localeCompare(bn, 'he') || (t(b) - t(a));
      }
      return t(b) - t(a);
    });
    return rows;
  }

  var LEAD_SOURCES = { website_form: ['אתר', 'web'], facebook_lead_ad: ['פייסבוק', 'fb'] };
  function leadSourceBadge(l) {
    var src = LEAD_SOURCES[l.source] || [l.source || 'אתר', 'web'];
    return '<span class="lead-src ' + src[1] + '">' + E(src[0]) + '</span>';
  }

  function assignControl(l) {
    if (leads.canAssign) {
      return '<select class="small lead-assign-sel" aria-label="אחראי על הליד"><option value="">לא משויך</option>' +
        leads.staff.map(function (s) {
          return '<option value="' + E(s.id) + '"' + (s.id === l.assigned_to ? ' selected' : '') + '>' + E(s.name) + '</option>';
        }).join('') +
        (l.assigned_to && !leads.staff.some(function (s) { return s.id === l.assigned_to; })
          ? '<option value="' + E(l.assigned_to) + '" selected>' + E(l.assigned_to_name || '—') + '</option>' : '') +
        '</select>';
    }
    if (!l.assigned_to) return '<button class="btn-icon lead-take" type="button">קח ליד</button>';
    if (l.assigned_to === leads.me) return '<button class="btn-icon lead-release" type="button">שחרר</button>';
    return '';
  }

  function renderLeads() {
    var host = document.getElementById('lead-rows');
    var filtered = !!(leads.q || leads.src || leads.who);
    document.getElementById('lead-reset').hidden = !filtered;
    var rows = visibleLeads();
    if (!rows.length) {
      host.innerHTML = '<div class="empty">' + (filtered ? 'אין לידים שמתאימים לסינון.' : 'אין לידים בסינון הזה.') + '</div>';
      document.getElementById('lead-foot').innerHTML = '';
      return;
    }
    host.innerHTML = rows.map(function (l) {
      var interest = [l.brand, l.interest].filter(Boolean).join(' · ');
      var done = l.status === 'converted' || l.status === 'spam' || l.status === 'closed';
      var othersLead = l.assigned_to && l.assigned_to !== leads.me && !leads.canAssign;
      return '<div class="lead-row' + (l.assigned_to === leads.me ? ' is-mine' : '') + '" data-id="' + E(l.id) + '">' +
        '<div><div class="l-name">' + E(l.full_name || '—') + '</div>' +
          (l.message ? '<div class="l-msg">' + E(String(l.message).slice(0, 160)) + '</div>' : '') +
          (l.customer_name ? '<div class="l-sub">לקוח: ' + E(l.customer_name) + '</div>' : (Number(l.matching_customers) ? '<div class="l-sub">יש כבר לקוח עם הטלפון הזה</div>' : '')) +
          (l.notes ? '<div class="l-sub">הערה: ' + E(l.notes) + '</div>' : '') + '</div>' +
        '<div class="ltr l-phone">' + E(l.phone ? YM.phoneHe(l.phone) : '—') + (l.email ? '<div class="l-sub">' + E(l.email) + '</div>' : '') + '</div>' +
        '<div class="l-int">' + leadSourceBadge(l) + '<div>' + E(interest || '—') + '</div>' +
          (l.form_name ? '<div class="l-sub">טופס: ' + E(l.form_name) + '</div>' : '') +
          (l.campaign_name ? '<div class="l-sub">קמפיין: ' + E(l.campaign_name) + '</div>' : '') + '</div>' +
        '<div class="l-when">' + E(fmtDT(l.created_at)) + (l.handled_by_name ? '<div class="l-sub">טופל: ' + E(l.handled_by_name) + (l.handled_at ? ' · ' + E(fmtDT(l.handled_at)) : '') + '</div>' : '') + '</div>' +
        '<div><span class="lead-status ' + E(l.status) + '">' + E(l.status_he) + '</span>' +
          '<div class="l-owner' + (l.assigned_to ? '' : ' none') + '">' + (l.assigned_to ? E(l.assigned_to === leads.me ? 'שלי' : (l.assigned_to_name || '—')) : 'לא משויך') + '</div></div>' +
        '<div class="l-act">' +
          (done ? (l.customer_id ? '<button class="btn-icon lead-open" type="button" data-cid="' + E(l.customer_id) + '">פתח לקוח</button>' : '') :
            (othersLead ? '' : '<button class="btn-icon lead-convert" type="button">הפוך ללקוח</button>')) +
          (othersLead ? '' : '<select class="small lead-status-sel" aria-label="סטטוס ליד">' + LEAD_STATUSES.map(function (x) {
            return '<option value="' + x[0] + '"' + (x[0] === l.status ? ' selected' : '') + '>' + x[1] + '</option>';
          }).join('') + '</select>') +
          assignControl(l) +
          '<button class="btn-icon lead-note" type="button" title="הערה">✎</button>' +
        '</div>' +
      '</div>';
    }).join('');
    host.querySelectorAll('.lead-row').forEach(function (row) {
      var id = row.getAttribute('data-id');
      var lead = leads.rows.filter(function (x) { return x.id === id; })[0];
      var conv = row.querySelector('.lead-convert');
      if (conv) conv.addEventListener('click', function () {
        openCustomerForm(null);
        cForm.lead_id.value = id;
        cForm.full_name.value = lead.full_name || '';
        cForm.phone.value = YM.phoneHe(lead.phone) || lead.phone || '';
      });
      var op = row.querySelector('.lead-open');
      if (op) op.addEventListener('click', function () { openCard(op.getAttribute('data-cid')); });
      var sel = row.querySelector('.lead-status-sel');
      if (sel) sel.addEventListener('change', function () { updateLead({ lead_id: id, status: sel.value }); });
      var as = row.querySelector('.lead-assign-sel');
      if (as) as.addEventListener('change', function () { updateLead({ lead_id: id, assigned_to: as.value }); });
      var tk = row.querySelector('.lead-take');
      if (tk) tk.addEventListener('click', function () { updateLead({ lead_id: id, assigned_to: 'me' }); });
      var rl = row.querySelector('.lead-release');
      if (rl) rl.addEventListener('click', function () { updateLead({ lead_id: id, assigned_to: '' }); });
      var nb = row.querySelector('.lead-note');
      if (nb) nb.addEventListener('click', async function () {
        var txt = await uiPrompt('הערה לליד:', lead.notes || '');
        if (txt === null) return;
        updateLead({ lead_id: id, notes: txt });
      });
    });
    document.getElementById('lead-foot').innerHTML = 'מוצגים ' + rows.length + (rows.length !== leads.rows.length ? ' מתוך ' + leads.rows.length : '') + ' לידים';
  }

  async function updateLead(payload) {
    payload.token = session.token;
    var r;
    try { r = await YM.api('/leads/update', payload); } catch (err) { r = { ok: false, message_he: err.message }; }
    notice(r.message_he || (r.ok ? 'עודכן.' : 'העדכון נכשל.'), r.ok ? 'ok' : 'err');
    loadLeads();
  }

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      document.querySelectorAll('.tab').forEach(function (x) { x.classList.toggle('is-active', x === t); });
      var which = t.getAttribute('data-tab');
      document.getElementById('panel-customers').hidden = which !== 'customers';
      document.getElementById('panel-leads').hidden = which !== 'leads';
      document.getElementById('new-customer').hidden = which !== 'customers';
      if (which === 'leads') loadLeads();
    });
  });

  function renderRows() {
    var host = document.getElementById('rows');
    if (!state.rows.length) {
      host.innerHTML = '<div class="empty">' + (state.q || state.type ? 'לא נמצאו לקוחות התואמים לחיפוש.' : state.archiveMode === 'archived' ? 'אין לקוחות בארכיון.' : 'עדיין אין לקוחות. פתחו את הראשון בכפתור "לקוח חדש".') + '</div>';
      document.getElementById('foot').innerHTML = '';
      return;
    }
    host.innerHTML = state.rows.map(function (c) {
      var last = c.last_deal;
      var lastTxt = last ? (last.vehicle ? E(last.vehicle) + ' · ' : '') + '<span class="deal-status ' + E(last.status) + '">' + E(last.status_he) + '</span>' : '<span class="c-sub">—</span>';
      var idTxt = c.customer_type === 'company' ? (c.company_reg_number ? 'ח.פ ' + c.company_reg_number : '—') : (c.id_number || '—');
      return '<div class="cust-row' + (c.archived ? ' is-archived' : '') + '" data-id="' + E(c.id) + '">' +
        '<div><div class="c-name">' + E(c.name) + (c.customer_type === 'company' ? '<span class="badge company">חברה</span>' : '') +
          (c.needs_contact_details ? '<span class="badge missing">חסרים פרטי קשר</span>' : '') +
          (c.archived ? '<span class="badge archived">בארכיון</span>' : '') + '</div>' +
          (c.match_hint ? '<div class="c-hit">נמצא לפי: ' + E(c.match_hint) + '</div>' : '') +
          (c.contact_person ? '<div class="c-sub">איש קשר: ' + E(c.contact_person) + '</div>' : '') +
          '<div class="c-meta">' + E(YM.phoneHe(c.phone)) + ' · ' + E(idTxt) + '</div></div>' +
        '<div class="ltr c-phone">' + E(YM.phoneHe(c.phone)) + '</div>' +
        '<div class="ltr c-id">' + E(idTxt) + '</div>' +
        '<div>' + (Number(c.deals_open) ? '<b>' + c.deals_open + '</b> פתוחות · ' : '') + c.deals_total + '</div>' +
        '<div class="c-last">' + lastTxt + '</div>' +
        '<div class="c-docs">' + (c.documents || 0) + '</div>' +
      '</div>';
    }).join('');
    host.querySelectorAll('.cust-row').forEach(function (r) {
      r.addEventListener('click', function () { openCard(r.getAttribute('data-id')); });
    });
    document.getElementById('foot').innerHTML = 'מוצגים ' + state.rows.length + ' מתוך ' + state.total;
  }

  /* ---------- כרטיס לקוח ---------- */
  async function openCard(id) {
    state.cardId = id;
    document.getElementById('card-body').innerHTML = '<div class="empty">טוען…</div>';
    show('card-modal');
    var res, ord;
    try {
      var both = await Promise.all([
        YM.api('/customers/card', { token: session.token, id: id }),
        YM.api('/orders/action', { token: session.token, action: 'customer', customer_id: id }).catch(function () { return null; }),
        YM.api('/payments/action', { token: session.token, action: 'list', customer_id: id }).catch(function () { return null; })
      ]);
      res = both[0]; ord = both[1];
      setPayments(both[2]);
    }
    catch (err) { document.getElementById('card-body').innerHTML = '<div class="empty">' + E(err.message) + '</div>'; return; }
    if (res.ok !== true) { document.getElementById('card-body').innerHTML = '<div class="empty">' + E(res.message_he || 'לא ניתן להציג את הלקוח.') + '</div>'; return; }
    state.card = res;
    state.orders = ord && ord.ok === true ? ord : null;
    document.getElementById('card-body').innerHTML = cardHtml(res);
    bindCard(res);
    loadPortal(id);
  }

  function cardHtml(res) {
    var c = res.customer, deals = res.deals || [], docs = res.documents || [], wait = res.waitlist || [], act = res.activity;
    var h = '<div class="card-head-c"><h2>' + E(c.name) + '</h2>' +
      '<div class="sub">' + (c.customer_type === 'company' ? 'חברה / חברת מימון' + (c.contact_person ? ' · איש קשר: ' + E(c.contact_person) : '') : 'לקוח פרטי') +
      ' · נפתח ' + fmtDate(c.created_at) + (c.created_by_name ? ' ע"י ' + E(c.created_by_name) : '') + '</div>' +
      '<div class="tags"><span class="tag">' + E(YM.phoneHe(c.phone)) + '</span>' +
      (c.id_number ? '<span class="tag">ת.ז. ' + E(c.id_number) + '</span>' : '') +
      (c.company_reg_number ? '<span class="tag">' + (c.company_reg_type === 'am' ? 'ע.מ ' : 'ח.פ ') + E(c.company_reg_number) + '</span>' : '') +
      (c.address ? '<span class="tag">' + E(c.address) + '</span>' : '') +
      (c.invoice_email ? '<span class="tag ltr">' + E(c.invoice_email) + '</span>' : '') + '</div>' +
      (!idValid(c.customer_type === 'company' ? c.company_reg_number : c.id_number)
        ? '<div class="gap-note">חסר מספר ' + (c.customer_type === 'company' ? 'ח.פ / ע.מ' : 'תעודת זהות') + ' — בלעדיו אי אפשר לפתוח הזמנה, והלקוח לא יוכל להיכנס לאיזור האישי. <button class="linkish" type="button" id="card-fix-id">להשלים</button></div>' : '') +
      (c.invoice_gaps && c.invoice_gaps.length ? '<div class="gap-note">חסר לחשבונית: ' + E(c.invoice_gaps.join(', ')) + ' — <button class="linkish" type="button" id="card-fix-invoice">להשלים</button></div>' : '') + '</div>';

    var lc = res.lifecycle || c.lifecycle || {}; // השרת מחזיר את lifecycle ברמה העליונה של התשובה
    if (lc.archived) {
      h += '<div class="archive-banner">הלקוח בארכיון' + (lc.archived_at ? ' מאז ' + fmtDate(lc.archived_at) : '') +
        (lc.archived_by ? ' · ע"י ' + E(lc.archived_by) : '') + (lc.archive_reason ? ' · ' + E(lc.archive_reason) : '') +
        '<span class="s">פתיחת הזמנה חדשה מחזירה אותו אוטומטית לפעילים.</span></div>';
    }
    h += '<div class="card-tools">' +
      '<button class="btn-primary small" type="button" id="card-new-deal">הזמנה חדשה</button>' +
      '<button class="btn-ghost small" type="button" id="card-edit">עריכת פרטים</button>' +
      (lc.archived ? '<button class="btn-ghost small" type="button" id="card-unarchive">שחזור מהארכיון</button>'
                   : '<button class="btn-ghost small" type="button" id="card-archive"' + (lc.can_archive ? '' : ' data-blocked="1" title="' + E(lc.archive_message_he || '') + '"') + '>העברה לארכיון</button>') +
      (lc.can_delete_perm ? '<button class="btn-ghost small danger" type="button" id="card-delete"' + (lc.can_delete ? '' : ' data-blocked="1" title="' + E(lc.delete_message_he || '') + '"') + '>מחיקת לקוח</button>' : '') +
      '</div>';

    var credit = 0;
    if (state.pay) Object.keys(state.pay).some(function (k) { var c2 = state.pay[k].customer_credit; if (c2) { credit = Number(c2.total) || 0; return true; } return false; });
    if (credit > 0) {
      h += '<div class="credit-banner"><b>יתרת זכות ללקוח: ' + E(YM.nis(credit)) + '</b>' +
        '<span class="s">מתשלומים על רכב שהוסר מהעסקה. היתרה נשארת עד שייבחר רכב חדש, ואז זוקפים אותה אליו בסקשן הכספים של הרכב.</span></div>';
    }
    h += '<div id="idchk-sect">' + idChecksHtml(res.id_checks || []) + '</div>';

    var orders = state.orders && state.orders.orders;
    if (orders) {
      // כל הזמנה מקבצת את הרכבים (העסקאות) שלה, עם עגלת התוספות והסיכום
      var byId = {}; deals.forEach(function (d) { byId[d.id] = d; });
      orders = orders.slice().sort(function (a, b) { return (a.archived ? 1 : 0) - (b.archived ? 1 : 0); });
      var archN = orders.filter(function (o) { return o.archived; }).length;
      h += '<div class="sect sect-orders"><h3>הזמנות (' + (orders.length - archN) + (archN ? ' · ' + archN + ' בארכיון' : '') + ')</h3>';
      if (!orders.length) h += '<div class="empty small">אין הזמנות עדיין. "הזמנה חדשה" פותחת עגלה עם הרכב הראשון.</div>';
      orders.forEach(function (o) { h += orderHtml(o, byId, res.viewer); });
      h += '</div>';
    } else {
      h += '<div class="sect"><h3>עסקאות (' + deals.length + ')</h3>';
      if (!deals.length) h += '<div class="empty small">אין עסקאות עדיין.</div>';
      deals.forEach(function (d) { h += dealHtml(d, res.viewer); });
      h += '</div>';
    }

    h += '<div class="card-cols">';
    // ההרשאה נבדקת בשרת; סשן שנפתח לפני הוספת ההרשאה עדיין לא מכיר אותה ברשימה המקומית
    if (can('manage_customer_portal') || can('create_customer_deal')) {
      h += '<div class="sect" id="portal-sect"><h3>האיזור האישי של הלקוח</h3><div class="empty small">טוען…</div></div>';
    }

    h += '<div class="sect"><h3>מסמכי לקוח קבועים</h3>' +
      (docs.length ? '<div class="docs">' + docs.map(function (x) {
        var del = canDeleteIdDoc(x, docs, res.id_checks || []);
        return '<span class="doc' + (x.expired ? ' expired' : '') + (del ? ' deletable' : '') + '">' + (x.drive_url ? '<a href="' + E(x.drive_url) + '" target="_blank" rel="noopener">' + E(x.doc_type_he) + '</a>' : E(x.doc_type_he)) +
          (x.expires_at ? (x.expired ? ' · פג תוקף ' : ' · בתוקף עד ') + E(x.expires_at) : '') +
          (del && x.created_at ? ' · הועלתה ' + fmtDT(x.created_at) : '') +
          (del ? '<button type="button" class="doc-del" data-doc="' + E(x.id) + '" data-label="' + E(x.doc_type_he) + '" title="מחיקת התעודה" aria-label="מחיקת ' + E(x.doc_type_he) + '">🗑</button>' : '') + '</span>';
      }).join('') + '</div>' : '<div class="empty small">אין מסמכים קבועים עדיין.</div>') +
      (can('manage_customer_documents')
        ? '<div class="actions" style="margin-top:8px"><select class="small" id="cdoc-type">' + CUST_DOCS.map(function (x) {
            return '<option value="' + x[0] + '">' + x[1] + '</option>';
          }).join('') + '</select><button class="btn-icon" type="button" id="cdoc-up">צירוף קובץ ללקוח</button></div>'
        : '') + '</div>';

    if (wait.length) {
      h += '<div class="sect"><h3>רשימת המתנה</h3><div class="docs">' + wait.map(function (w) {
        return '<span class="doc">' + E([w.make, w.model, w.trim, w.color].filter(Boolean).join(' ')) + ' · ' + E(w.status) + '</span>';
      }).join('') + '</div></div>';
    }

    if (Array.isArray(act)) {
      h += '<div class="sect sect-wide"><h3>היסטוריית שינויים</h3>' +
        (act.length ? '<div class="timeline">' + act.slice(0, 40).map(function (l) {
          var what = (l.action === 'create' ? 'יצירה' : l.action === 'status_change' ? 'שינוי סטטוס' : l.action === 'delete' ? 'מחיקה' : 'עדכון') +
            ' · ' + entityHe(l.entity_type) + (l.field_name ? ' · ' + E(l.field_name) : '');
          var det = l.field_name ? ' <span class="mono">' + E(l.old_value == null ? '—' : l.old_value) + '</span> ← <span class="mono">' + E(l.new_value == null ? '—' : l.new_value) + '</span>' : '';
          return '<div class="tl"><div class="t">' + fmtDT(l.performed_at) + '</div><div>' + what + det + (l.performed_by_name ? ' · ' + E(l.performed_by_name) : '') + '</div></div>';
        }).join('') + '</div>' : '<div class="empty small">אין שינויים עדיין.</div>') + '</div>';
    }
    h += '</div>';
    return h;
  }

  function entityHe(t) {
    return { deal: 'עסקה', vehicle_file: 'תיק רכב', deal_document: 'מסמך עסקה', trade_in_vehicle: 'טרייד-אין',
             trade_in_document: 'מסמך טרייד-אין', vehicle_requirement: 'דרישת רישוי', trade_in_requirement: 'דרישת טרייד-אין',
             deal_extra: 'אביזר / שירות', install_item: 'התקנה' }[t] || t || '';
  }

  function dealHtml(d, viewer) {
    var v = d.vehicle;
    var vehTxt = v ? E(v.title || (v.make + ' ' + v.model)) + '<small>' + E([v.model_year, v.color, v.status_he, v.vin ? 'VIN ' + v.vin : null].filter(Boolean).join(' · ')) +
      (v.sale_price != null ? ' · מחיר ' + YM.nis(v.sale_price) : '') + '</small>' : 'ללא רכב משויך<small>אפשר לשייך רכב בעריכת העסקה</small>';
    var closed = d.deal_status === 'completed' || d.deal_status === 'cancelled';
    var mine = !VIEW_ONLY && viewer && (viewer.role !== 'sales' || viewer.id === d.created_by_staff_id);
    var docs = (d.documents || []).filter(function (x) { return x.doc_type !== 'payment_proof' && x.doc_type !== 'final_invoice'; });
    var sec = function (cls, n, title, body) {
      return '<section class="dsec ' + cls + '"><h4 class="dsec-h"><span class="dnum">' + n + '</span>' + title + '</h4><div class="dsec-body">' + body + '</div></section>';
    };
    var h = '<div class="deal" data-id="' + E(d.id) + '">' +
      '<div class="deal-top"><div class="head"><div class="veh">' + vehTxt + '</div><span class="deal-status ' + E(d.deal_status) + '">' + E(d.status_he) + '</span></div>' +
      '<div class="line">נפתחה ' + fmtDate(d.created_at) + (d.created_by_name ? ' · ' + E(d.created_by_name) : '') +
        (d.financing_required ? ' · במימון' + (d.financing_on_private_name ? ' (על שם פרטי)' : '') : '') +
        (d.customer_docs && d.customer_docs.total ? ' · מסמכי לקוח ' + d.customer_docs.done + '/' + d.customer_docs.total : '') + '</div>' +
      ownerHtml(d) + removalHtml(d) + '</div>';

    h += '<div class="deal-secs">';

    // 1. כספים — מחיר ותנאים, והאביזרים של הרכב הזה
    h += sec('dsec-money', 1, 'כספים ותשלומים', termsHtml(d, mine, closed) + cartHtml(d) + paymentsHtml(d));

    // 2. רישוי ומסירה — על שם מי נרשם, ומה חסר כדי להוציא רישיון
    h += sec('dsec-lic', 2, 'רישוי ומסירה', regLineHtml(d, mine, closed) +
      (d.deal_status !== 'cancelled'
        ? '<div class="checklist" data-deal="' + E(d.id) + '"><div class="cl-head"><span>מסמכי לקוח · דרישות רישוי ומסירה</span><button class="btn-icon cl-toggle" type="button">הצג checklist</button></div><div class="cl-body" hidden></div></div>'
        : '') +
      (d.deal_status !== 'cancelled' && (can('manage_installations') || can('mark_installation'))
        ? '<div class="inst checklist" data-deal="' + E(d.id) + '"><div class="cl-head"><span>טופס תוספות · התקנות לפני מסירה</span><button class="btn-icon inst-toggle" type="button">הצג טופס</button></div><div class="inst-body" hidden></div></div>'
        : ''));

    // 3. טפסים והסכם
    var forms = orderFormHtml(d, mine) + agreementHtml(d, mine);
    h += sec('dsec-forms', 3, 'טפסים והסכם', forms);

    // 4. מסמכי העסקה
    var docsBody = docs.length ? '<div class="docs">' + docs.map(function (x) {
      var open = x.is_open_for_upload && !x.drive_url;
      return '<span class="doc' + (open ? ' open' : '') + '">' + (x.drive_url ? '<a href="' + E(x.drive_url) + '" target="_blank" rel="noopener">' + E(x.doc_type_he) + '</a>' : E(x.doc_type_he)) +
        (open ? ' · ממתין להעלאה' + (mine && !closed ? ' <button class="doc-up" type="button" data-doc="' + E(x.id) + '" data-type="' + E(x.doc_type) + '">העלאה</button>' : '') : '') + '</span>';
    }).join('') + '</div>' : '<div class="empty small">אין מסמכים בעסקה עדיין.</div>';
    if (mine && !closed) {
      docsBody += '<div class="actions">' +
        '<select class="small deal-up-sel" aria-label="העלאת מסמך"><option value="">העלאת מסמך…</option>' + DEAL_DOCS.map(function (x) {
          return '<option value="' + x[0] + '">' + x[1] + '</option>';
        }).join('') + '</select>' +
        (can('open_document_request')
          ? '<select class="small deal-doc-sel" aria-label="בקשת מסמך"><option value="">בקשת מסמך מהלקוח…</option>' + DEAL_DOCS.map(function (x) {
              return '<option value="' + x[0] + '">' + x[1] + '</option>';
            }).join('') + '</select>'
          : '') + '</div>';
    }
    h += sec('dsec-docs', 4, 'מסמכי העסקה', docsBody);

    h += '</div>';

    if (mine && !closed) {
      h += '<div class="actions deal-acts"><span class="k">סטטוס העסקה</span>' +
        '<select class="small deal-status-sel" aria-label="שינוי סטטוס">' + DEAL_STATUSES.map(function (s) {
          return '<option value="' + s[0] + '"' + (s[0] === d.deal_status ? ' selected' : '') + '>' + s[1] + '</option>';
        }).join('') + '</select>' +
        (!v ? '<button class="btn-icon deal-assign" type="button">שיוך רכב</button>' : '') +
        (v && removalState(d).can_request && !removalState(d).pending
          ? '<button class="btn-icon danger deal-remove" type="button"' + (removalState(d).license_started ? ' data-blocked="1"' : '') + '>הסרת הרכב מהעסקה</button>' : '') +
        // שורה ריקה (הרכב הוסר והעסקה נשארה פתוחה) בהזמנה שיש בה עוד רכבים — אפשר להוריד את השורה עצמה
        (!v && siblingsActive(d.id) && removalState(d).can_request && !removalState(d).pending
          ? '<button class="btn-icon danger deal-remove-line" type="button">הסרת השורה מההזמנה</button>' : '') +
        '</div>';
    }
    return h + '</div>';
  }

  /* על שם מי נרשם הרכב ברישיון — אנחנו מוציאים את הרישיון, אז זה חייב להיות מדויק */
  function regLineHtml(d, mine, closed) {
    var r = d.registration || {}, miss = r.missing || [];
    var who = r.type ? E(r.type_he) + ': <b>' + E(r.name || '—') + '</b>' + (r.id_number ? ' · ' + E(r.id_label) + ' ' + E(r.id_number) : '') +
      (r.address ? ' · ' + E(r.address) : '') : '<b>לא נקבע</b>';
    return '<div class="reg-line' + (miss.length ? ' warn' : '') + '"><span class="k">רישום ברישיון</span><span class="v">' + who +
      (miss.length ? '<span class="miss">חסר: ' + E(miss.join(', ')) + '</span>' : '') +
      (r.type && !r.explicit ? '<span class="miss">נקבע אוטומטית לעסקה ותיקה — לאשר</span>' : '') +
      (d.license_gate && !d.license_gate.ok && d.deal_status !== 'completed'
        ? '<span class="gate">הוצאת רישיון ומספר רישוי — רק אחרי: ' + E((d.license_gate.missing || []).join(' · ')) + '</span>'
        : (d.license_gate && d.license_gate.ok && d.deal_status !== 'completed' ? '<span class="gate ok">אפשר להוציא רישיון</span>' : '')) + '</span>' +
      (mine && !closed ? '<button class="btn-icon reg-edit" type="button">עריכה</button>' : '') + '</div>';
  }

  /* מי העסקה רשומה עליו. השיוך נקבע אוטומטית למי שפתח אותה;
     מנהל יכול להעביר אותה לאיש מכירות אחר, וההעברה נרשמת בלוג. */
  function ownerHtml(d) {
    var card = state.card || {};
    var name = d.sales_owner_name || 'לא משויכת';
    if (!card.can_assign_owner) {
      return '<div class="line owner-line">רשומה על <b>' + E(name) + '</b></div>';
    }
    var opts = (card.staff_options || []).map(function (s) {
      return '<option value="' + E(s.id) + '"' +
        (s.id === d.sales_owner_staff_id ? ' selected' : '') + '>' + E(s.name) + '</option>';
    }).join('');
    return '<div class="line owner-line"><span>רשומה על</span>' +
      '<select class="small deal-owner-sel" aria-label="איש המכירות שהעסקה רשומה עליו">' +
      (d.sales_owner_staff_id ? '' : '<option value="">— לא משויכת —</option>') +
      opts + '</select></div>';
  }

  /* ---------- הזמנה (עגלה): רכבים, תוספות, שליחה לאישור הלקוח ---------- */
  function cartLookup(dealId) {
    var os = (state.orders && state.orders.orders) || [];
    for (var i = 0; i < os.length; i++) {
      var ds = os[i].deals || [];
      for (var j = 0; j < ds.length; j++) if (ds[j].deal_id === dealId) return { order: os[i], deal: ds[j] };
    }
    return null;
  }

  function orderHtml(o, byId, viewer) {
    var st = o.state || {}, t = (o.snapshot && o.snapshot.totals) || {};
    var live = ['closed', 'cancelled'].indexOf(st.code) === -1;
    var ARCH_KIND = { delivered: 'נמסרה', cancelled: 'בוטלה', partial: 'נמסרה חלקית' };
    var h = '<div class="order' + (o.archived ? ' archived' : '') + '" data-order="' + E(o.id) + '">' +
      '<div class="order-head"><div><div class="order-no">' + E(o.order_number) + '</div>' +
        '<div class="order-sub">נפתחה ' + fmtDate(o.created_at) + (o.created_by ? ' · ' + E(o.created_by) : '') +
          (o.sent_at ? ' · נשלחה ' + fmtDT(o.sent_at) + (o.sent_by ? ' ע"י ' + E(o.sent_by) : '') : '') +
          (o.approved_at && st.code === 'approved' ? ' · אושרה ' + fmtDT(o.approved_at) : '') + '</div></div>' +
        (o.archived ? '<span class="order-state st-archived">בארכיון · ' + E(ARCH_KIND[o.archive_kind] || '') + '</span>'
                    : '<span class="order-state st-' + E(st.code) + '">' + E(st.he || '') + '</span>') + '</div>';
    if (o.archived) {
      h += '<div class="order-archived-line">הועברה לארכיון ' + fmtDate(o.archived_at) + (o.archived_by ? ' ע"י ' + E(o.archived_by) : '') +
        (o.archive_reason ? ' · ' + E(o.archive_reason) : '') +
        ' <button class="linkish order-toggle" type="button">הצגת פרטים</button></div>';
    }
    h += '<div class="order-body">';

    if (st.code === 'change_requested' && o.change_request_note) {
      h += '<div class="order-alert">הלקוח ביקש שינוי (' + fmtDT(o.change_requested_at) + '): ' + E(o.change_request_note) +
        '<span class="s">אחרי העדכון — לשלוח שוב לאישור.</span></div>';
    }
    if (st.code === 'changed') {
      h += '<div class="order-alert">ההזמנה השתנתה אחרי ' + (o.stored_status === 'approved' ? 'שהלקוח אישר אותה' : 'שנשלחה ללקוח') +
        '. האישור הקודם כבר לא תקף — יש לשלוח שוב.</div>';
    }

    // סיכום כספי של כל ההזמנה — לפני הרכבים, כדי שהשורה התחתונה תהיה הדבר הראשון שרואים
    h += '<div class="order-sum-wrap"><div class="order-sum-h">סיכום כספי של כל ההזמנה</div>' +
      '<div class="order-sum">' +
      sumCell('רכבים', t.vehicles) + sumCell('אביזרים ושירותים', t.extras) + sumCell('סה״כ כולל מע״מ', t.grand, true) +
      (t.trade_in ? sumCell('זיכוי טרייד-אין', -t.trade_in) : '') +
      (function () {
        var ps = orderPaySum(o);
        if (!ps) {
          return (t.down_payment ? sumCell('מקדמה', -t.down_payment) : '') +
            (t.financing ? sumCell('מימון', -t.financing) : '') + sumCell('יתרה לתשלום', t.balance, true);
        }
        return sumCell('שולם ואושר', ps.approved ? -ps.approved : 0) +
          (ps.pending ? sumCell('ממתין לאישור', ps.pending) : '') +
          sumCell('יתרה לתשלום', ps.balance, true);
      })() + '</div>' + '</div>';

    // רכב לכל לשונית כשיש יותר מרכב אחד בהזמנה
    var allIds = (o.deals || []).map(function (x) { return x.deal_id; }).filter(function (id) { return byId[id]; });
    // רכב שהוסר מההזמנה (עסקה שבוטלה) לא תופס לשונית "רכב N" — הוא עובר לרשימה מקופלת למטה עם הסיבה ויתרת הזכות.
    // כשכל הרכבים בהזמנה הוסרו — מציגים אותם כרגיל, כדי שההזמנה לא תיראה ריקה.
    var ids = allIds.filter(function (id) { return byId[id].deal_status !== 'cancelled'; });
    var removedIds = ids.length ? allIds.filter(function (id) { return byId[id].deal_status === 'cancelled'; }) : [];
    if (!ids.length) ids = allIds;
    ids.forEach(function (id) { state.siblings[id] = ids.length - 1; });
    removedIds.forEach(function (id) { state.siblings[id] = 0; });
    var actTab = state.vehTab === '' ? '' : (ids.indexOf(state.vehTab) > -1 ? state.vehTab : ids[0]);
    if (ids.length > 1) {
      h += '<div class="veh-tabs" role="tablist">' + ids.map(function (id, i) {
        var dv = byId[id].vehicle;
        return '<button class="veh-tab' + (id === actTab ? ' is-active' : '') + '" type="button" role="tab" data-deal="' + E(id) + '">' +
          '<span class="n">רכב ' + (i + 1) + '</span>' + E(dv ? (dv.title || (dv.make + ' ' + dv.model)) : 'ללא רכב') + '</button>';
      }).join('') + '<button class="veh-tab veh-tab-all' + (actTab === '' ? ' is-active' : '') + '" type="button" data-deal="">הצגת כל הרכבים</button></div>';
    }
    h += '<div class="order-deals' + (ids.length > 1 ? ' tabbed' : '') + '">';
    ids.forEach(function (id, i) {
      h += '<div class="veh-pane" data-deal="' + E(id) + '"' + (ids.length > 1 && actTab !== '' && id !== actTab ? ' hidden' : '') + '>' + dealHtml(byId[id], viewer) + '</div>';
    });
    h += '</div>';
    if (removedIds.length) {
      h += '<details class="removed-lines"><summary>' + (removedIds.length === 1 ? 'רכב אחד הוסר מההזמנה' : removedIds.length + ' רכבים הוסרו מההזמנה') + '</summary>' +
        removedIds.map(function (id) { return '<div class="veh-pane removed" data-deal="' + E(id) + '">' + dealHtml(byId[id], viewer) + '</div>'; }).join('') + '</details>';
    }

    if (t.count && !t.priced) h += '<div class="terms-note">לחלק מהרכבים עוד אין מחיר מכירה — הסכום חלקי.</div>';
    if (o.pending_lines) h += '<div class="terms-note warn">' + o.pending_lines + ' שורות ממתינות לאישור מנהל — עד אז לא ניתן לשלוח את ההזמנה.</div>';

    var ac = o.archive_check || {};
    if (live && !o.archived) {
      h += '<div class="order-acts">';
      if (can('create_customer_deal')) h += '<button class="btn-icon order-add-veh" type="button">+ רכב נוסף להזמנה</button>';
      if (o.can_send) {
        h += '<button class="btn-icon primary order-send" type="button">' +
          (['sent', 'approved', 'changed', 'change_requested'].indexOf(st.code) > -1 && o.sent_at ? 'שליחה מחדש ללקוח' : 'שליחה ללקוח לאישור') + '</button>';
        if (st.code === 'sent') h += '<button class="btn-icon order-withdraw" type="button">החזרה להכנה</button>';
      }
      if (ac.ok) h += '<button class="btn-icon order-archive" type="button">העברה לארכיון</button>';
      h += '</div>';
    } else if (!o.archived && ac.ok) {
      h += '<div class="order-acts"><button class="btn-icon order-archive" type="button">העברה לארכיון</button></div>';
    }
    if (o.archived && can('create_customer_deal')) {
      h += '<div class="order-acts"><button class="btn-icon order-unarchive" type="button">שחזור מהארכיון</button></div>';
    }
    return h + '</div></div>';
  }

  function sumCell(k, v, strong) {
    var txt = v == null ? '—' : (v < 0 ? '−' + YM.nis(-v) : YM.nis(v));
    return '<div' + (strong ? ' class="strong"' : '') + '><span class="k">' + E(k) + '</span><span class="v">' + E(txt) + '</span></div>';
  }

  /* ---------- טופס הזמנה (Word/PDF בפורמט של ידידיה) — טופס לכל רכב, מופק רק לבקשת איש המכירות ---------- */
  function orderFormHtml(d, mine) {
    if (!cartLookup(d.id) || !d.vehicle || d.deal_status === 'cancelled') return '';
    return '<div class="ofm" data-deal="' + E(d.id) + '"><div class="cl-head"><span>טופס הזמנה</span>' +
      (mine && can('create_customer_deal') ? '<button class="btn-icon primary of-open" type="button">טופס הזמנה לרכב</button>' : '') +
      '</div></div>';
  }

  async function orderFormCall(payload) {
    payload.token = session.token;
    try { return await YM.api('/orders/form', payload); } catch (err) { return { ok: false, message_he: err.message }; }
  }

  async function openOrderForm(dealId) {
    var wrap = document.createElement('div');
    wrap.className = 'modal ofm-modal';
    wrap.innerHTML = '<div class="modal-box wide" role="dialog" aria-modal="true"><button class="modal-x" type="button" aria-label="סגירה">×</button>' +
      '<h2>טופס הזמנה</h2><div class="ofm-body"><div class="empty small">טוען…</div></div></div>';
    document.body.appendChild(wrap);
    var close = function () { document.removeEventListener('keydown', onKey, true); wrap.remove(); };
    var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    wrap.querySelector('.modal-x').addEventListener('click', close);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) close(); });
    var body = wrap.querySelector('.ofm-body');

    var r = await orderFormCall({ action: 'prepare', deal_id: dealId });
    if (r.ok !== true) { body.innerHTML = '<div class="banner">' + E(r.message_he || 'לא ניתן לטעון את נתוני הטופס.') + '</div>'; return; }
    var L = r.locked || {}, ed = r.editable || {}, sg = r.suggestions || {};

    var row = function (k, v) { return '<div><span class="k">' + E(k) + '</span><span class="v">' + (v ? E(v) : '<em>—</em>') + '</span></div>'; };
    var sugList = function (items, group) {
      return items.map(function (x, i) {
        return '<label class="ofm-sug"><input type="checkbox" data-group="' + group + '" data-kind="' + E(x.kind) + '" data-text="' + E(x.text) + '">' +
          '<span>' + E(x.text) + '</span><span class="kind">' + (x.kind === 'addition' ? 'תוספת' : 'הערה') +
          (x.times > 1 ? ' · ' + x.times + ' רכבים' : '') + '</span></label>';
      }).join('');
    };
    var h = '';
    if ((r.gaps || []).length) h += '<div class="banner">חסר כדי להפיק: ' + E(r.gaps.join(' · ')) + '</div>';
    if ((r.warnings || []).length) h += '<div class="banner info">' + r.warnings.map(E).join('<br>') + '</div>';

    h += '<div class="ofm-sec"><h3>מהמערכת <span class="hint">נעול — שינוי דרך כרטיס הלקוח, העסקה או המלאי</span></h3><div class="ofm-grid">' +
      row('מזמין', L.customer_name) + row(L.customer_id_label, L.customer_id) + row('טלפון', L.customer_phone) +
      row('כתובת', L.customer_address) + row('אימייל', L.customer_email) +
      row('יירשם על שם', [L.registered_name, L.registered_id ? L.registered_id_label + ' ' + L.registered_id : ''].filter(Boolean).join(' · ')) +
      row('רכב', [L.make, L.model].filter(Boolean).join(' ')) + row('שילדה', L.vin) +
      row('צבע חוץ / פנים', [L.color_ext, L.color_int].filter(Boolean).join(' / ')) +
      row('מחיר מלא לפני מע"מ', L.list_price_ex_vat ? L.list_price_ex_vat + ' ₪' : '') +
      row('מחיר מבוקש לפני מע"מ', L.price_ex_vat ? L.price_ex_vat + ' ₪' : '') +
      row('דמי חיבור מערכת איתור', L.tracker_connection_fee ? L.tracker_connection_fee + ' ₪' : '') +
      row('אגרת רישוי', L.license_fee ? L.license_fee + ' ₪' : '') + '</div></div>';

    h += '<div class="ofm-sec form"><h3>לפני הורדה</h3><div class="ofm-fields">' +
      '<div class="field"><label for="of-mc">קוד דגם</label><input id="of-mc" dir="ltr" maxlength="30" value="' + E(ed.model_code) + '"></div>' +
      '<div class="field"><label for="of-rm">חודש רישום</label><select id="of-rm"><option value=""></option>' +
        ['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר'].map(function (m) {
          return '<option' + (m === ed.registration_month ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label for="of-ry">שנת רישום</label><input id="of-ry" inputmode="numeric" maxlength="4" dir="ltr" value="' + E(ed.registration_year) + '"></div>' +
      '<div class="field"><label for="of-tp">מערכת איתור (₪)</label><input id="of-tp" inputmode="numeric" dir="ltr" value="' + E(ed.tracker_price) + '">' +
        '<label class="ofm-chk"><input type="checkbox" id="of-ts"' + (ed.tracker_struck ? ' checked' : '') + '> המחיר מחוק בטופס</label></div>' +
      '</div>' +
      '<div class="field"><label for="of-add">תוספות <span class="hint">מופרדות בפסיק · ברירת המחדל: התוספות המאושרות בסל</span></label><textarea id="of-add" rows="2" maxlength="400">' + E(ed.additions) + '</textarea></div>' +
      '<div class="field"><label for="of-notes">הערות (כלול) <span class="hint">מופרדות בפסיק</span></label><textarea id="of-notes" rows="2" maxlength="400">' + E(ed.notes) + '</textarea></div>' +
      '</div>';

    if ((sg.vehicle || []).length || (sg.model || []).length) {
      h += '<div class="ofm-sec"><h3>נכנס בעבר — להוסיף? <span class="hint">מסמנים, וזה נכנס לשדה המתאים</span></h3>' +
        ((sg.vehicle || []).length ? '<div class="ofm-sg-t">לרכב הזה</div>' + sugList(sg.vehicle, 'vehicle') : '') +
        ((sg.model || []).length ? '<div class="ofm-sg-t">לרכבים מאותו דגם</div>' + sugList(sg.model, 'model') : '') + '</div>';
    }

    var vers = r.versions || [];
    if (vers.length) {
      h += '<div class="ofm-sec"><h3>טפסים שהופקו</h3>' + vers.map(function (v) {
        var stale = v.status === 'pending' && (Date.now() - new Date(v.created_at).getTime()) > 5 * 60000;
        return '<div class="ofm-ver"><span>גרסה ' + v.version + ' · ' + fmtDT(v.created_at) + (v.created_by ? ' · ' + E(v.created_by) : '') +
          (v.file_kind === 'docx' ? ' · Word' : v.file_kind === 'pdf' ? ' · PDF' : '') + '</span>' +
          (v.status === 'ready' ? '<button class="btn-icon of-dl" type="button" data-form="' + E(v.id) + '">הורדה</button>'
            : '<span class="hint">' + (v.status === 'failed' || stale ? 'נכשל' : 'בהפקה…') + '</span>') + '</div>';
      }).join('') + '</div>';
    }

    h += '<div class="ofm-result"></div><div class="modal-actions">' +
      '<button class="btn-primary of-gen" type="button"' + (r.can_generate ? '' : ' disabled') + '>הפקה והורדה</button>' +
      '<button class="btn-ghost of-close" type="button">סגירה</button></div>';
    body.innerHTML = h;
    body.querySelector('.of-close').addEventListener('click', close);

    // סימון המלצה מוסיף/מסיר את הטקסט מהשדה המתאים
    body.querySelectorAll('.ofm-sug input').forEach(function (cb) {
      cb.addEventListener('change', function () {
        var ta = body.querySelector(cb.dataset.kind === 'addition' ? '#of-add' : '#of-notes');
        var parts = ta.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
        var t = cb.dataset.text, at = parts.indexOf(t);
        if (cb.checked && at === -1) parts.push(t);
        if (!cb.checked && at > -1) parts.splice(at, 1);
        ta.value = parts.join(', ');
      });
    });

    var showLink = function (url, label, warn) {
      var box = body.querySelector('.ofm-result');
      box.innerHTML = (warn ? '<div class="banner info">' + E(warn) + '</div>' : '') +
        '<a class="btn-primary of-file" href="' + E(url) + '" target="_blank" rel="noopener">' + E(label) + '</a>';
    };
    body.querySelectorAll('.of-dl').forEach(function (b) {
      b.addEventListener('click', async function () {
        b.disabled = true;
        var x = await orderFormCall({ action: 'link', form_id: b.dataset.form });
        b.disabled = false;
        if (x.ok === true && x.url) showLink(x.url, 'פתיחת ' + (x.filename || 'הטופס'));
        else notice(x.message_he || 'לא ניתן להוריד את הטופס.', 'err');
      });
    });

    body.querySelector('.of-gen').addEventListener('click', async function () {
      var g = this;
      var used = Array.prototype.map.call(body.querySelectorAll('.ofm-sug input:checked'), function (cb) {
        return { group: cb.dataset.group, kind: cb.dataset.kind, text: cb.dataset.text };
      });
      g.disabled = true; g.textContent = 'מפיק…';
      var x = await orderFormCall({ action: 'generate', deal_id: dealId, suggested_used: used, fields: {
        model_code: body.querySelector('#of-mc').value, registration_month: body.querySelector('#of-rm').value,
        registration_year: body.querySelector('#of-ry').value, tracker_price: body.querySelector('#of-tp').value,
        tracker_struck: body.querySelector('#of-ts').checked,
        additions: body.querySelector('#of-add').value, notes: body.querySelector('#of-notes').value } });
      g.textContent = 'הפקה והורדה'; g.disabled = false;
      if (x.ok === true && x.url) {
        showLink(x.url, x.file_kind === 'docx' ? 'הורדת הטופס (Word)' : 'הורדת הטופס (PDF)', x.warning);
        notice(x.message_he || 'הטופס הופק.', 'ok');
      } else if (x.gaps && x.gaps.length) {
        notice('חסרים פרטים: ' + x.gaps.join(', '), 'err');
      } else {
        notice(x.message_he || 'הפקת הטופס נכשלה.', 'err');
      }
    });
  }

  var KIND_HE = { accessory: 'אביזר', service: 'שירות', custom: 'שורה חופשית' };
  function cartHtml(d) {
    var c = cartLookup(d.id);
    if (!c) return '';
    var lines = c.deal.lines || [], ed = c.deal.editable, appr = state.orders && state.orders.can_approve_lines;
    var h = '<div class="cart" data-deal="' + E(d.id) + '"><div class="cl-head"><span>אביזרים ושירותים לרכב</span></div>';
    if (!lines.length) h += '<div class="empty small">לא נוספו תוספות לרכב הזה.</div>';
    lines.forEach(function (x) {
      h += '<div class="cart-line st-' + E(x.status) + '" data-line="' + E(x.id) + '">' +
        '<div class="cart-main"><div class="t">' + E(x.label) + ' <span class="kind">' + E(KIND_HE[x.kind] || '') + '</span></div>' +
          '<div class="s">' + (x.quantity > 1 ? x.quantity + ' × ' + E(YM.nis(x.unit_price)) + ' · ' : '') +
            (x.status === 'pending' ? 'ממתינה לאישור מנהל' + (x.by ? ' · נוספה ע"י ' + E(x.by) : '') :
             x.status === 'rejected' ? 'נדחתה' + (x.decided_by ? ' ע"י ' + E(x.decided_by) : '') + (x.note ? ': ' + E(x.note) : '') :
             (x.kind === 'custom' && x.decided_by ? 'אושרה ע"י ' + E(x.decided_by) : '')) + '</div></div>' +
        '<div class="cart-price">' + E(YM.nis(x.total)) + '</div>' +
        '<div class="cart-ctl">' +
          (appr && x.status === 'pending' ? '<button class="btn-icon primary line-ok" type="button">אישור</button><button class="btn-icon line-no" type="button">דחייה</button>' : '') +
          (ed && x.status !== 'rejected' ? '<button class="btn-icon line-qty" type="button" title="כמות">כמות</button>' : '') +
          (ed ? '<button class="btn-icon danger line-del" type="button" title="הסרה">הסרה</button>' : '') +
        '</div></div>';
    });
    if (ed) {
      var cat = (state.orders && state.orders.catalog) || [];
      h += '<div class="cart-add">' +
        '<select class="small cart-pick" aria-label="בחירת פריט מהקטלוג"><option value="">הוספה מהקטלוג…</option>' +
          ['accessory', 'service'].map(function (k) {
            var items = cat.filter(function (i) { return i.kind === k; });
            if (!items.length) return '';
            return '<optgroup label="' + (k === 'accessory' ? 'אביזרים' : 'שירותים') + '">' + items.map(function (i) {
              return '<option value="' + E(i.id) + '">' + E(i.name) + ' — ' + E(YM.nis(i.price)) + '</option>';
            }).join('') + '</optgroup>';
          }).join('') +
        '</select>' +
        '<input class="small cart-qty" type="number" min="1" max="99" value="1" aria-label="כמות">' +
        '<button class="btn-icon cart-add-btn" type="button">הוספה</button>' +
        '<button class="linkish cart-custom" type="button">שורה חופשית</button>' +
        (!cat.length ? '<span class="hint">הקטלוג ריק — מנהל הרכש מוסיף פריטים ב"קטלוג תוספות".</span>' : '') +
      '</div>';
    } else if (c.deal.locked) {
      h += '<div class="terms-note">ההסכם על הרכב נחתם — התוספות נעולות.</div>';
    }
    return h + '</div>';
  }

  async function archiveCall(payload, okText, after) {
    payload.token = session.token;
    var r;
    try { r = await YM.api('/archive/action', payload); } catch (err) { r = { ok: false, message_he: err.message }; }
    notice(r.ok ? okText : (r.message_he || 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) { if (after) after(r); else openCard(state.cardId); load(false); }
    return r;
  }

  async function orderCall(payload, okReload) {
    payload.token = session.token;
    var r;
    try { r = await YM.api('/orders/action', payload); } catch (err) { r = { ok: false, message_he: err.message }; }
    notice(r.message_he || (r.ok ? 'נשמר.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok && okReload !== false) openCard(state.cardId);
    return r;
  }

  function bindOrders(res) {
    var body = document.getElementById('card-body');
    body.querySelectorAll('.order').forEach(function (el) {
      var oid = el.getAttribute('data-order');
      var o = ((state.orders && state.orders.orders) || []).filter(function (x) { return x.id === oid; })[0] || {};
      var addVeh = el.querySelector('.order-add-veh');
      if (addVeh) addVeh.addEventListener('click', function () { openDealForm(res.customer, null, oid); });
      var send = el.querySelector('.order-send');
      if (send) send.addEventListener('click', function () { openSend(o, res.customer); });
      var arc = el.querySelector('.order-archive');
      if (arc) arc.addEventListener('click', async function () {
        var ac = o.archive_check || {};
        var what = ac.kind === 'delivered' ? 'כל הרכבים בהזמנה נמסרו.' : ac.kind === 'partial' ? 'חלק מהרכבים נמסרו וחלק בוטלו.' : 'ההזמנה בוטלה / לא הושלמה.';
        var reason = await uiPrompt(what + ' להעביר את ' + (o.order_number || 'ההזמנה') + ' לארכיון?\nסיבה / הערה (לא חובה):', '');
        if (reason === null) return;
        archiveCall({ action: 'order_archive', order_id: oid, reason: reason }, 'ההזמנה הועברה לארכיון.');
      });
      var unarc = el.querySelector('.order-unarchive');
      if (unarc) unarc.addEventListener('click', function () {
        archiveCall({ action: 'order_unarchive', order_id: oid }, 'ההזמנה הוחזרה מהארכיון.');
      });
      var tg = el.querySelector('.order-toggle');
      if (tg) tg.addEventListener('click', function () {
        var open = el.classList.toggle('open');
        tg.textContent = open ? 'הסתרת פרטים' : 'הצגת פרטים';
      });
      var wd = el.querySelector('.order-withdraw');
      if (wd) wd.addEventListener('click', async function () {
        if (!await uiConfirm('להחזיר את ההזמנה להכנה? הלקוח לא יוכל לאשר אותה עד שתישלח שוב.')) return;
        orderCall({ action: 'withdraw', order_id: oid });
      });
    });
    body.querySelectorAll('.cart').forEach(function (el) {
      var dealId = el.getAttribute('data-deal');
      var addBtn = el.querySelector('.cart-add-btn');
      if (addBtn) addBtn.addEventListener('click', function () {
        var pick = el.querySelector('.cart-pick').value;
        if (!pick) { notice('בחרו פריט מהקטלוג.', 'err'); return; }
        addBtn.disabled = true;
        orderCall({ action: 'extra_add', deal_id: dealId, catalog_item_id: pick, quantity: el.querySelector('.cart-qty').value || 1 });
      });
      var cust = el.querySelector('.cart-custom');
      if (cust) cust.addEventListener('click', async function () {
        var line = await customLineDialog();
        if (!line) return;
        orderCall({ action: 'extra_add', deal_id: dealId, label: line.label, unit_price: line.price, quantity: 1 });
      });
      el.querySelectorAll('.cart-line').forEach(function (row) {
        var lid = row.getAttribute('data-line');
        var q = row.querySelector('.line-qty');
        if (q) q.addEventListener('click', async function () {
          var v = await uiPrompt('כמות:', '1'); if (v === null) return;
          orderCall({ action: 'extra_qty', extra_id: lid, quantity: v });
        });
        var del = row.querySelector('.line-del');
        if (del) del.addEventListener('click', async function () {
          if (!await uiConfirm('להסיר את השורה מההזמנה?')) return;
          orderCall({ action: 'extra_remove', extra_id: lid });
        });
        var ok = row.querySelector('.line-ok');
        if (ok) ok.addEventListener('click', function () { orderCall({ action: 'extra_decide', extra_id: lid, approve: true }); });
        var no = row.querySelector('.line-no');
        if (no) no.addEventListener('click', async function () {
          var why = await uiPrompt('סיבת הדחייה:'); if (why === null || !why.trim()) return;
          orderCall({ action: 'extra_decide', extra_id: lid, approve: false, note: why });
        });
      });
    });
  }

  /* שליחה ללקוח: ההזמנה נפתחת לאישור באיזור האישי; ההודעה יכולה לצאת במייל או בוואטסאפ */
  var sendCtx = null;
  function openSend(o, customer) {
    sendCtx = o;
    var t = (o.snapshot && o.snapshot.totals) || {};
    document.getElementById('send-line').textContent = o.order_number + ' · ' + customer.name + ' · סה״כ ' + YM.nis(t.grand) + ' · יתרה ' + YM.nis(t.balance);
    var em = document.getElementById('send-email');
    em.disabled = !customer.invoice_email;
    em.parentNode.title = customer.invoice_email ? customer.invoice_email : 'ללקוח אין מייל';
    document.getElementById('send-email-note').textContent = customer.invoice_email ? 'יישלח ל-' + customer.invoice_email : 'ללקוח אין כתובת מייל — אפשר להוסיף בעריכת הפרטים.';
    document.getElementById(customer.invoice_email ? 'send-email' : 'send-wa').checked = true;
    hide('card-modal');
    show('send-modal');
  }
  var sendForm = document.getElementById('send-form');
  if (sendForm) sendForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!sendCtx) return;
    var ch = (sendForm.querySelector('input[name="channel"]:checked') || {}).value || 'portal';
    var waWin = ch === 'whatsapp' ? window.open('', '_blank') : null; // נפתח עכשיו כדי שהדפדפן לא יחסום
    var btn = document.getElementById('send-go'); btn.disabled = true;
    var r = await orderCall({ action: 'send', order_id: sendCtx.id, channel: ch }, false);
    btn.disabled = false;
    if (r.ok && r.wa_phone && waWin) {
      waWin.location = 'https://wa.me/' + String(r.wa_phone).replace(/\D/g, '') + '?text=' + encodeURIComponent(r.wa_text || '');
    } else if (waWin) waWin.close();
    if (r.ok) { hide('send-modal'); openCard(state.cardId); }
  });

  /* ---------- קטלוג אביזרים ושירותים (מנהל רכש) ---------- */
  var catBtn = document.getElementById('open-catalog');
  if (catBtn) {
    catBtn.hidden = !can('manage_catalog');
    catBtn.addEventListener('click', function () { show('catalog-modal'); loadCatalog(); });
  }
  async function loadCatalog() {
    var host = document.getElementById('catalog-rows');
    host.innerHTML = '<div class="empty small">טוען…</div>';
    var r;
    try { r = await YM.api('/orders/action', { token: session.token, action: 'catalog' }); } catch (err) { r = { ok: false, message_he: err.message }; }
    if (r.ok !== true) { host.innerHTML = '<div class="empty small">' + E(r.message_he || 'הטעינה נכשלה.') + '</div>'; return; }
    var items = r.items || [];
    host.innerHTML = items.length ? items.map(function (i) {
      return '<div class="cat-row' + (i.active ? '' : ' off') + '" data-id="' + E(i.id) + '">' +
        '<div><div class="t">' + E(i.name) + ' <span class="kind">' + E(KIND_HE[i.kind]) + '</span>' + (i.active ? '' : ' <span class="kind">מושבת</span>') + '</div>' +
        '<div class="s">' + (i.description ? E(i.description) + ' · ' : '') + 'בשימוש ב-' + i.used + ' הזמנות' + (i.updated_by ? ' · עודכן ע"י ' + E(i.updated_by) : '') + '</div></div>' +
        '<div class="cart-price">' + E(YM.nis(i.price)) + '</div>' +
        '<button class="btn-icon cat-edit" type="button">עריכה</button></div>';
    }).join('') : '<div class="empty small">הקטלוג ריק. הוסיפו את האביזרים והשירותים שאתם מוכרים, עם המחיר ללקוח כולל מע"מ.</div>';
    host.querySelectorAll('.cat-edit').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.closest('.cat-row').getAttribute('data-id');
        fillCatForm(items.filter(function (x) { return x.id === id; })[0]);
      });
    });
  }
  var catForm = document.getElementById('catalog-form');
  function fillCatForm(i) {
    catForm.reset();
    catForm.item_id.value = i ? i.id : '';
    catForm.kind.value = i ? i.kind : 'accessory';
    catForm.item_name.value = i ? i.name : '';
    catForm.description.value = i ? (i.description || '') : '';
    catForm.price.value = i ? i.price : '';
    if (window.YMVat) YMVat.sync(catForm.price);
    catForm.active.checked = i ? !!i.active : true;
    document.getElementById('cat-save').textContent = i ? 'שמירת שינויים' : 'הוספה לקטלוג';
    catForm.item_name.focus();
  }
  if (catForm) {
    if (window.YMVat) YMVat.attach(catForm.price);
    document.getElementById('cat-new').addEventListener('click', function () { fillCatForm(null); });
    catForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      var item = { id: catForm.item_id.value || null, kind: catForm.kind.value, name: catForm.item_name.value,
                   description: catForm.description.value, price: catForm.price.value, active: catForm.active.checked };
      var r = await orderCall({ action: 'catalog_save', item: item }, false);
      if (r.ok) { fillCatForm(null); loadCatalog(); }
    });
  }

  /* ---------- תנאים מסחריים והסכם מכירה ---------- */
  function termsHtml(d, mine, closed) {
    var t = d.terms || {}, b = t.breakdown || {};
    var has = t.sale_price != null;
    var rows = has ? [
      t.list_price != null && t.discount ? ['מחיר מחירון', YM.nis(t.list_price)] : null,
      t.discount ? ['הנחה', YM.nis(t.discount) + (t.discount_by ? ' · ' + t.discount_by : '')] : null,
      ['מחיר מכירה', YM.nis(b.total) + ' (כולל מע"מ ' + (t.vat_rate || 18) + '%)'],
      ['לפני מע"מ', YM.nis(b.net) + ' · מע"מ ' + YM.nis(b.vat)],
      t.down_payment ? ['מקדמה', YM.nis(t.down_payment)] : null,
      t.trade_in_credit ? ['זיכוי טרייד-אין', YM.nis(t.trade_in_credit)] : null,
      t.financing_amount ? ['מימון', YM.nis(t.financing_amount)] : null,
      state.pay && state.pay[d.id] ? null : ['יתרה לתשלום', YM.nis(b.balance)],
      ['מועד מסירה משוער', t.expected_delivery_date ? fmtDate(t.expected_delivery_date) : '—']
    ].filter(Boolean) : [];

    return '<div class="terms">' +
      '<div class="cl-head"><span>תנאים מסחריים' + (t.locked ? ' · נעולים (ההסכם נחתם)' : '') + '</span>' +
        (mine && !closed ? '<button class="btn-icon terms-edit" type="button">' + (has ? 'עריכה' : 'הזנת תנאים') + '</button>' : '') + '</div>' +
      (has ? '<div class="terms-grid">' + rows.map(function (r) {
          return '<div><span class="k">' + E(r[0]) + '</span><span class="v">' + E(r[1]) + '</span></div>';
        }).join('') + '</div>' +
        (t.warranty_text ? '<div class="terms-note">אחריות: ' + E(t.warranty_text) + '</div>' : '') +
        (t.special_terms ? '<div class="terms-note">תנאים מיוחדים: ' + E(t.special_terms) + '</div>' : '')
        : '<div class="empty small">טרם הוזנו מחיר מכירה ותנאי תשלום — הם נדרשים להנפקת הסכם.</div>') +
      (t.discount_reason ? '<div class="terms-note">סיבת ההנחה: ' + E(t.discount_reason) + '</div>' : '') +
      discountRequestHtml(d, t) +
      '</div>';
  }

  /* בקשת הנחה חריגה: מנהל המכירות מבקש, מנהל הרכש מאשר */
  function discountRequestHtml(d, t) {
    var card = state.card || {}, v = card.viewer || {};
    var r = t.request;
    var h = '';
    if (r) {
      h += '<div class="disc-req">' +
        (r.approved_at
          ? 'אושרה הנחה של ' + E(YM.nis(r.approved_amount)) + ' כולל מע"מ' + (r.approved_by ? ' · ' + E(r.approved_by) : '')
          : 'ממתין לאישור: הנחה של ' + E(r.vat_basis === 'before_vat' && r.input_amount != null
              ? YM.nis(r.input_amount) + ' לפני מע"מ (' + YM.nis(r.amount) + ' כולל מע"מ)'
              : YM.nis(r.amount) + ' כולל מע"מ')) +
        '<span class="s">' + E(r.reason || '') + (r.note ? ' · ' + E(r.note) : '') + '</span>' +
        (card.can_set_price && !r.approved_at
          ? '<span class="disc-acts">' +
            '<button class="btn-icon primary disc-ok" type="button">אישור</button>' +
            '<button class="btn-icon disc-no" type="button">דחייה</button></span>'
          : '') +
      '</div>';
    }
    if (card.can_discount && t.cap != null && !t.locked) {
      h += '<div class="terms-note">תקרת הנחה ללא אישור: ' + E(YM.nis(t.cap)) +
        ' <button class="linkish disc-ask" type="button">בקשת הנחה גבוהה יותר</button></div>';
    }
    if (t.trade_in_locked) {
      h += '<div class="terms-note">זיכוי הטרייד-אין נגזר ממחיר הקנייה שקבע מנהל הרכש.</div>';
    }
    return h;
  }

  function agreementHtml(d, mine) {
    var a = d.agreement;
    var head = '<div class="cl-head"><span>הסכם מכירה</span>' +
      (mine ? '<button class="btn-icon agr-preview" type="button">תצוגה מקדימה</button>' : '') + '</div>';
    if (!a) {
      return '<div class="agr">' + head +
        '<div class="agr-row"><span class="empty small">לא הונפק הסכם.</span>' +
        (mine && d.deal_status !== 'cancelled' && d.deal_status !== 'completed'
          ? '<button class="btn-icon primary agr-issue" type="button">הנפקת הסכם לחתימה</button>' : '') + '</div></div>';
    }
    var signed = a.status === 'signed';
    return '<div class="agr">' + head + '<div class="agr-row">' +
      '<div><div class="t">' + (signed ? 'נחתם' : 'ממתין לחתימת הלקוח') + ' · גרסה ' + a.version + '</div>' +
      '<div class="s">' + (signed
          ? E(a.signer_name || '') + ' · ' + fmtDT(a.signed_at) + (a.sign_method === 'digital_portal' ? ' · חתימה דיגיטלית' : ' · חתימה ידנית')
          : 'הונפק ' + fmtDate(a.issued_at) + (a.issued_by_name ? ' · ' + E(a.issued_by_name) : '') +
            (a.expires_at ? ' · תקף עד ' + fmtDate(a.expires_at) : '')) + '</div>' +
      '<div class="hash ltr" title="טביעת אצבע של המסמך">' + E(String(a.content_hash || '').slice(0, 16)) + '…</div></div>' +
      '<div class="agr-btns">' +
        (a.pdf_drive_url ? '<a class="btn-icon" href="' + E(a.pdf_drive_url) + '" target="_blank" rel="noopener">ההסכם החתום</a>' : '') +
        (mine && !signed ? '<button class="btn-icon agr-cancel" type="button">ביטול ההסכם</button>' : '') +
        (mine && signed ? '<button class="btn-icon agr-issue" type="button">הנפקת הסכם מתוקן</button>' : '') +
      '</div></div></div>';
  }

  var tForm = document.getElementById('terms-form');
  if (tForm && window.YMVat) YMVat.attach(tForm.sale_price, { rateInput: tForm.vat_rate });
  function openTerms(d) {
    var t = d.terms || {};
    tForm.reset(); tForm.deal_id.value = d.id;
    document.getElementById('terms-line').textContent =
      (d.vehicle ? d.vehicle.title + ' · VIN ' + (d.vehicle.vin || '—') : 'ללא רכב משויך');
    tForm.sale_price.value = t.sale_price != null ? t.sale_price : '';
    tForm.down_payment.value = t.down_payment != null ? t.down_payment : '';
    tForm.trade_in_credit.value = t.trade_in_credit != null ? t.trade_in_credit : '';
    tForm.trade_in_credit.readOnly = !!t.trade_in_locked;
    tForm.trade_in_credit.title = t.trade_in_locked
      ? 'נגזר ממחיר הקנייה של רכב הטרייד-אין, שנקבע על ידי מנהל הרכש' : '';
    tForm.financing_amount.value = t.financing_amount != null ? t.financing_amount : '';
    tForm.expected_delivery_date.value = t.expected_delivery_date || '';
    tForm.delivery_terms.value = t.delivery_terms || '';
    tForm.warranty_text.value = t.warranty_text || '';
    tForm.special_terms.value = t.special_terms || '';
    tForm.vat_rate.value = t.vat_rate != null ? t.vat_rate : 18;
    if (window.YMVat) YMVat.sync(tForm.sale_price);
    show('terms-modal');
  }
  if (tForm) tForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    var terms = { deal_id: tForm.deal_id.value, sale_price: tForm.sale_price.value, vat_rate: tForm.vat_rate.value,
      price_includes_vat: true, down_payment: tForm.down_payment.value, trade_in_credit: tForm.trade_in_credit.value,
      financing_amount: tForm.financing_amount.value, expected_delivery_date: tForm.expected_delivery_date.value,
      delivery_terms: tForm.delivery_terms.value, warranty_text: tForm.warranty_text.value, special_terms: tForm.special_terms.value };
    var t0 = (state.card && (state.card.deals || []).filter(function (x) { return x.id === terms.deal_id; })[0]) || {};
    var list = (t0.terms || {}).list_price;
    var want = Number(String(terms.sale_price).replace(/[^0-9.]/g, ''));
    if (list != null && want && want < list) {
      var why = await uiPrompt('הנחה של ' + YM.nis(list - want) + ' — מה הסיבה?',
                       (t0.terms || {}).discount_reason || '');
      if (why === null || !String(why).trim()) { notice('הנחה מחייבת סיבה.', 'err'); return; }
      terms.discount_reason = why;
    }
    var r = await YM.api('/deal/terms', { token: session.token, terms: terms });
    notice(r.message_he || (r.ok ? 'נשמר.' : 'השמירה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) { hide('terms-modal'); openCard(state.cardId); }
  });

  async function previewAgreement(dealId) {
    var r = await YM.api('/deal/agreement/preview', { token: session.token, deal_id: dealId });
    if (r.ok !== true) { notice(r.message_he || 'לא ניתן להציג את ההסכם.', 'err'); return; }
    document.getElementById('apv-body').innerHTML = r.html;
    var warn = document.getElementById('apv-warn');
    var gaps = (r.gaps || []);
    warn.innerHTML = (r.reviewed_by_lawyer ? '' : '<div class="banner">נוסח ההסכם טרם אושר על ידי עורך דין — מומלץ לאשר לפני החתמת לקוח.</div>') +
      (gaps.length ? '<div class="banner">חסר להנפקה: ' + E(gaps.join(', ')) + '</div>' : '');
    show('apv-modal');
    document.getElementById('apv-body').scrollTop = 0;
  }

  /* ---------- בדיקת מסמכים (סריקה מול הלקוח / העסקה / ההזמנה) ----------
     כל מסמך לקוח ועסקה נסרק: תעודות מזהות, פרטים לחשבונית, הסכמים, ייפוי כוח,
     אישור בעלי מניות ורישיון רכב. ההשוואה עצמה ב-Supabase (id_check_register / doc_check_register). */
  var FIELD_HE = { id: 'מספר זהות', name: 'שם', address: 'כתובת', invoice_email: 'מייל לחשבונית', company_name: 'שם החברה', company_reg_number: 'ח.פ' };
  var APPLY_FIELDS = ['id', 'name', 'address', 'invoice_email', 'company_name', 'company_reg_number'];
  function idChecksHtml(list) {
    if (!list.length) return '';
    var open = list.filter(function (k) { return !k.resolved && (k.status === 'mismatch' || k.status === 'unreadable' || k.status === 'error'); });
    var h = '<div class="sect idchk"><h3>בדיקת מסמכים' + (open.length ? ' <span class="idchk-count">' + open.length + ' לטיפול</span>' : '') + '</h3>';
    list.forEach(function (k) {
      var x = k.extracted || {};
      var who = [x.full_name_he || x.company_name || x.full_name_en, x.id_number || x.company_reg_number].filter(Boolean).join(' · ');
      var head = '<div class="idchk-head"><b>' + E(k.kind_he) + '</b>' + (who ? ' · <span>' + E(who) + '</span>' : '') +
        (k.vehicle ? ' <span class="idchk-veh">' + E(k.vehicle) + '</span>' : '') +
        '<span class="idchk-when">' + fmtDT(k.checked_at || k.created_at) + '</span></div>';
      if (k.status === 'pending') {
        h += '<div class="idchk-item pending">' + head + '<div class="idchk-line">סורקים את המסמך ומשווים ללקוח, לעסקה ולהזמנה…</div></div>';
        return;
      }
      if (k.status === 'match') {
        h += '<div class="idchk-item ok">' + head + '<div class="idchk-line">✓ ' + (k.is_id === false ? 'המסמך תואם ללקוח ולעסקה.' : 'הפרטים בתעודה תואמים ל' + E(k.party_label || 'כרטיס') + '.') +
          (x.expiry_date ? ' בתוקף עד ' + E(x.expiry_date.split('-').reverse().join('.')) + '.' : '') + '</div>' +
          flagsHtml(k.flags) + '</div>';
        return;
      }
      if (k.resolved) {
        h += '<div class="idchk-item done">' + head + '<div class="idchk-line">' +
          (k.resolution === 'applied' ? 'הפרטים עודכנו מהמסמך (' + E(((k.applied && k.applied.fields) || []).map(function (f) { return FIELD_HE[f] || f; }).join(', ')) + ')'
                                       : 'נבדק — הפרטים בכרטיס נשארו כמו שהם') +
          (k.resolved_by ? ' · ' + E(k.resolved_by) : '') + ' · ' + fmtDT(k.resolved_at) + '</div></div>';
        return;
      }
      var mis = k.mismatches || [];
      var rows = mis.map(function (m) {
        var canApply = m.doc && APPLY_FIELDS.indexOf(m.field) > -1 && (m.field !== 'id' || /^\d{5,9}$/.test(String(m.doc)));
        return '<label class="idchk-row sev-' + E(m.severity) + '">' +
          (canApply ? '<input type="checkbox" class="idchk-f" value="' + E(m.field) + '"' + (m.card ? '' : ' checked') + '>' : '<span class="idchk-nochk"></span>') +
          '<span class="k">' + E(m.label) + '</span>' +
          '<span class="v">במסמך: <b>' + E(m.doc || '—') + '</b></span>' +
          '<span class="v">בכרטיס: <b>' + E(m.card || 'חסר') + '</b></span>' +
          '<span class="t">' + E(m.text || '') + '</span></label>';
      }).join('');
      var targets = k.targets || [];
      var tsel = targets.length > 1 ? '<select class="small idchk-target" aria-label="לאן לעדכן">' + targets.map(function (t) {
        return '<option value="' + E(t.key) + '"' + (t.key === k.party ? ' selected' : '') + '>לעדכן ב: ' + E(t.label) + '</option>';
      }).join('') + '</select>' : '';
      h += '<div class="idchk-item warn" data-check="' + E(k.id) + '">' + head +
        (k.status === 'unreadable' || k.status === 'error'
          ? '<div class="idchk-line">⚠ ' + E(k.status === 'error' ? ('הסריקה נכשלה' + (k.error ? ': ' + k.error : '')) : 'לא הצלחנו לקרוא את המסמך.') + ' כדאי לבדוק את הקובץ ידנית.</div>'
          : '<div class="idchk-line">⚠ ' + (k.is_id === false ? 'המסמך לא תואם לנתוני הלקוח / העסקה / ההזמנה.' : 'יש אי-התאמה בין התעודה ל' + E(k.party_label || 'כרטיס') + '.') + ' זה לא חוסם — רק לוודא שזה תקין (למשל תעודה של בן/בת הזוג).</div>') +
        (rows ? '<div class="idchk-rows">' + rows + '</div>' : '') + flagsHtml(k.flags) +
        '<div class="idchk-acts">' + tsel +
          (rows && mis.some(function (m) { return m.doc; }) ? '<button class="btn-icon primary idchk-apply" type="button">עדכון הפרטים שסומנו לכרטיס</button>' : '') +
          '<button class="btn-icon idchk-ignore" type="button">הפרטים בכרטיס נכונים</button>' +
          (k.source === 'customer_document' && k.document_id && can('manage_customer_documents') &&
           ID_DOC_TYPES.indexOf(k.expected_kind || k.doc_kind) > -1
            ? '<button class="btn-icon danger doc-del" type="button" data-doc="' + E(k.document_id) + '" data-label="' + E(k.kind_he || 'תעודה') + '">מחיקת התעודה</button>' : '') +
          '</div></div>';
    });
    return h + '</div>';
  }
  // מחיקת תעודה מזהה: רק כשיש יותר מאחת מאותו סוג, או שהסריקה מצאה בה אי-התאמה / לא הצליחה לקרוא (השרת בודק שוב)
  var ID_DOC_TYPES = ['id_card', 'drivers_license', 'company_registration'];
  function idDocBadCheck(docId, checks) {
    return checks.some(function (k) {
      return k.source === 'customer_document' && k.document_id === docId && !k.resolved &&
        (k.status === 'mismatch' || k.status === 'unreadable' || k.status === 'error');
    });
  }
  function canDeleteIdDoc(x, docs, checks) {
    if (!can('manage_customer_documents') || ID_DOC_TYPES.indexOf(x.doc_type) === -1) return false;
    var same = docs.filter(function (o) { return o.doc_type === x.doc_type; }).length;
    return same > 1 || idDocBadCheck(x.id, checks);
  }
  async function deleteIdDoc(docId, label) {
    if (!confirm('למחוק את ה' + (label || 'תעודה') + ' מתיק הלקוח?\nהקובץ יישאר ב-Drive, והמחיקה נרשמת בלוג.')) return;
    var r;
    try { r = await YM.api('/id-check/resolve', { token: session.token, action: 'delete_document', document_id: docId }); }
    catch (err) { r = { ok: false, message_he: err.message }; }
    notice(r.message_he || (r.ok ? 'נמחק.' : 'המחיקה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) { openCard(state.cardId); load(false); }
  }
  function bindDocDeletes(root) {
    (root || document).querySelectorAll('.doc-del').forEach(function (b) {
      if (b._bound) return; b._bound = true;
      b.addEventListener('click', function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        b.disabled = true;
        deleteIdDoc(b.getAttribute('data-doc'), b.getAttribute('data-label')).finally(function () { b.disabled = false; });
      });
    });
  }
  function flagsHtml(flags) {
    if (!flags || !flags.length) return '';
    return '<ul class="idchk-flags">' + flags.map(function (f) { return '<li class="sev-' + E(f.severity) + '">' + E(f.text) + '</li>'; }).join('') + '</ul>';
  }
  function bindIdChecks() {
    var sect = document.getElementById('idchk-sect');
    if (!sect) return;
    bindDocDeletes(sect);
    sect.querySelectorAll('.idchk-item.warn').forEach(function (el) {
      var id = el.getAttribute('data-check');
      var ap = el.querySelector('.idchk-apply');
      if (ap) ap.addEventListener('click', async function () {
        var fields = Array.prototype.map.call(el.querySelectorAll('.idchk-f:checked'), function (c) { return c.value; });
        if (!fields.length) { notice('סמנו אילו פרטים לעדכן מהמסמך.', 'err'); return; }
        var tg = el.querySelector('.idchk-target');
        ap.disabled = true;
        await idCheckCall({ check_id: id, action: 'apply', fields: fields, target: tg ? tg.value : 'customer' }, true);
        ap.disabled = false;
      });
      var ig = el.querySelector('.idchk-ignore');
      if (ig) ig.addEventListener('click', function () { idCheckCall({ check_id: id, action: 'ignore' }, false); });
    });
  }
  async function idCheckCall(payload, reloadAll) {
    payload.token = session.token;
    var r;
    try { r = await YM.api('/id-check/resolve', payload); } catch (err) { r = { ok: false, message_he: err.message }; }
    notice(r.message_he || (r.ok ? 'נשמר.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) { if (reloadAll) { openCard(state.cardId); load(false); } else refreshIdChecks(); }
  }
  async function refreshIdChecks() {
    var id = state.cardId, sect = document.getElementById('idchk-sect');
    if (!id || !sect || document.getElementById('card-modal').hidden) return null;
    var r; try { r = await YM.api('/customers/card', { token: session.token, id: id }); } catch (e) { return null; }
    if (!r || r.ok !== true || state.cardId !== id) return null;
    sect = document.getElementById('idchk-sect');
    if (!sect) return null;
    sect.innerHTML = idChecksHtml(r.id_checks || []);
    bindIdChecks();
    return r.id_checks || [];
  }
  // אחרי העלאת תעודה: הסריקה רצה ברקע — מרעננים את הבדיקות עד שהתוצאה מגיעה
  function watchIdChecks(customerId, known) {
    var tries = 0;
    (function tick() {
      setTimeout(async function () {
        if (state.cardId !== customerId) return;
        var list = await refreshIdChecks();
        tries++;
        var fresh = (list || []).filter(function (k) { return known.indexOf(k.id) === -1; });
        var pending = !fresh.length || fresh.some(function (k) { return k.status === 'pending'; });
        if (pending && tries < 8) tick();
      }, tries ? 5000 : 4000);
    })();
  }

  function bindCard(res) {
    bindIdChecks();
    bindDocDeletes(document.getElementById('card-body'));
    var body = document.getElementById('card-body');
    var cdocUp = document.getElementById('cdoc-up');
    if (cdocUp) cdocUp.addEventListener('click', function () {
      pickFile({ scope: 'customer', target_id: res.customer.id, document_id: null, doc_type: document.getElementById('cdoc-type').value });
    });
    var newDeal = document.getElementById('card-new-deal');
    if (newDeal) newDeal.addEventListener('click', function () { openDealForm(res.customer, null); });
    var edit = document.getElementById('card-edit');
    if (edit) edit.addEventListener('click', function () { openCustomerForm(res.customer); });
    var cArc = document.getElementById('card-archive');
    if (cArc) cArc.addEventListener('click', async function () {
      if (cArc.getAttribute('data-blocked')) { notice(cArc.getAttribute('title') || 'אי אפשר להעביר לארכיון כרגע.', 'err'); return; }
      var reason = await uiPrompt('להעביר את ' + res.customer.name + ' לארכיון?\nההזמנות שלו יעברו איתו. הלקוח עדיין יימצא בחיפוש.\nסיבה / הערה (לא חובה):', '', 'העברה לארכיון');
      if (reason === null) return;
      archiveCall({ action: 'customer_archive', customer_id: res.customer.id, reason: reason }, 'הלקוח הועבר לארכיון.');
    });
    var cUn = document.getElementById('card-unarchive');
    if (cUn) cUn.addEventListener('click', function () {
      archiveCall({ action: 'customer_unarchive', customer_id: res.customer.id }, 'הלקוח הוחזר לפעילים.');
    });
    var cDel = document.getElementById('card-delete');
    if (cDel) cDel.addEventListener('click', async function () {
      if (cDel.getAttribute('data-blocked')) { notice(cDel.getAttribute('title') || 'אי אפשר למחוק את הלקוח.', 'err'); return; }
      var typed = await uiPrompt('מחיקה סופית של ' + res.customer.name + ' — הפרטים שלו יימחקו ולא יהיה אפשר לשחזר.' + (((res.lifecycle || res.customer.lifecycle || {}).delete_note_he) ? '\n' + (res.lifecycle || res.customer.lifecycle).delete_note_he : '') + '\nלאישור הקלידו: מחק', '', 'מחיקה');
      if (typed === null) return;
      if (typed.trim() !== 'מחק') { notice('המחיקה לא בוצעה — לא הוקלד "מחק".', 'err'); return; }
      archiveCall({ action: 'customer_delete', customer_id: res.customer.id }, 'הלקוח נמחק.', function () { hide('card-modal'); });
    });
    var fixId = document.getElementById('card-fix-id');
    if (fixId) fixId.addEventListener('click', function () { openCustomerForm(res.customer); });
    var fix = document.getElementById('card-fix-invoice');
    if (fix) fix.addEventListener('click', function () { openCustomerForm(res.customer); });

    body.querySelectorAll('.deal').forEach(function (el) {
      var id = el.getAttribute('data-id');
      var dl = (res.deals || []).filter(function (x) { return x.id === id; })[0] || {};
      var closed = dl.deal_status === 'completed' || dl.deal_status === 'cancelled';
      var mine = !VIEW_ONLY && res.viewer && (res.viewer.role !== 'sales' || res.viewer.id === dl.created_by_staff_id);
      var sel = el.querySelector('.deal-status-sel');
      if (sel) sel.addEventListener('change', async function () {
        var st = sel.value;
        if (st === 'cancelled' && state.pay && state.pay[id]) {
          // ביטול = הסרת הרכב מהעסקה: עם סיבה, ועם אישור מנהל כשכבר נרשם תשלום
          sel.value = dl.deal_status;
          if (removalState(dl).license_started) { notice('הרישוי של הרכב כבר התחיל — אי אפשר להסיר אותו מהעסקה.', 'err'); return; }
          removalDialog(id, 'cancel'); return;
        }
        if ((st === 'cancelled' || st === 'completed') && !await uiConfirm(st === 'cancelled' ? 'לבטל את העסקה? הרכב ישוחרר חזרה למלאי.' : 'לסמן את העסקה כהושלמה? הרכב יסומן כנמסר.')) { openCard(state.cardId); return; }
        sel.disabled = true;
        var r = await YM.api('/deals/status', { token: session.token, deal_id: id, status: st });
        notice(r.message_he || (r.ok ? 'עודכן.' : 'העדכון נכשל.'), r.ok ? 'ok' : 'err');
        openCard(state.cardId); load(false);
      });
      var ask = el.querySelector('.disc-ask');
      if (ask) ask.addEventListener('click', async function () {
        var dealObj = ((state.card || {}).deals || []).filter(function (x) { return x.id === id; })[0] || {};
        var req = await discountDialog(((dealObj.terms || {}).vat_rate) || 18);
        if (!req) return;
        var r = await YM.api('/deal/discount/request', { token: session.token, deal_id: id, amount: req.amount, vat_basis: req.vat_basis, reason: req.reason });
        notice(r.message_he || (r.ok ? 'נשלח.' : 'הבקשה נכשלה.'), r.ok ? 'ok' : 'err');
        if (r.ok) openCard(state.cardId);
      });
      var dOk = el.querySelector('.disc-ok');
      if (dOk) dOk.addEventListener('click', async function () {
        var note = await uiPrompt('הערה לאישור (לא חובה):') || '';
        var r = await YM.api('/deal/discount/decide', { token: session.token, deal_id: id, approve: true, note: note });
        notice(r.message_he || (r.ok ? 'אושר.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
        if (r.ok) openCard(state.cardId);
      });
      var dNo = el.querySelector('.disc-no');
      if (dNo) dNo.addEventListener('click', async function () {
        var note = await uiPrompt('סיבת הדחייה:');
        if (note === null) return;
        var r = await YM.api('/deal/discount/decide', { token: session.token, deal_id: id, approve: false, note: note });
        notice(r.message_he || (r.ok ? 'נדחה.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
        if (r.ok) openCard(state.cardId);
      });

      var ownerSel = el.querySelector('.deal-owner-sel');
      if (ownerSel) {
        var ownerWas = ownerSel.value;
        ownerSel.addEventListener('change', async function () {
          if (!ownerSel.value) { ownerSel.value = ownerWas; return; }
          ownerSel.disabled = true;
          var r = await YM.api('/deal/owner', { token: session.token, deal_id: id, staff_id: ownerSel.value });
          notice(r.message_he || (r.ok ? 'עודכן.' : 'העדכון נכשל.'), r.ok ? 'ok' : 'err');
          if (!r.ok) { ownerSel.value = ownerWas; ownerSel.disabled = false; return; }
          openCard(state.cardId);
        });
      }
      var docSel = el.querySelector('.deal-doc-sel');
      if (docSel) docSel.addEventListener('change', async function () {
        if (!docSel.value) return;
        docSel.disabled = true;
        var r = await YM.api('/deals/document-request', { token: session.token, deal_id: id, doc_type: docSel.value });
        notice(r.message_he || (r.ok ? 'נפתחה בקשה.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
        openCard(state.cardId);
      });
      el.querySelectorAll('.doc-up').forEach(function (b) {
        b.addEventListener('click', function () {
          pickFile({ scope: 'deal', target_id: id, document_id: b.getAttribute('data-doc'), doc_type: b.getAttribute('data-type') });
        });
      });
      var upSel = el.querySelector('.deal-up-sel');
      if (upSel) upSel.addEventListener('change', function () {
        if (!upSel.value) return;
        pickFile({ scope: 'deal', target_id: id, document_id: null, doc_type: upSel.value });
        upSel.value = '';
      });
      var clt = el.querySelector('.cl-toggle');
      if (clt) clt.addEventListener('click', function () {
        var body = el.querySelector('.cl-body');
        if (!body.hidden) { body.hidden = true; clt.textContent = 'הצג checklist'; return; }
        body.hidden = false; clt.textContent = 'הסתר';
        loadChecklist(id, body, mine && !closed);
      });
      var ist = el.querySelector('.inst-toggle');
      if (ist) ist.addEventListener('click', function () {
        var body = el.querySelector('.inst-body');
        if (!body.hidden) { body.hidden = true; ist.textContent = 'הצג טופס'; return; }
        body.hidden = false; ist.textContent = 'הסתר';
        loadInstall(id, body, !closed && !VIEW_ONLY);
      });
      var assign = el.querySelector('.deal-assign');
      if (assign) assign.addEventListener('click', function () {
        var d = (res.deals || []).filter(function (x) { return x.id === id; })[0];
        openDealForm(res.customer, d);
      });

      var re = el.querySelector('.reg-edit');
      if (re) re.addEventListener('click', function () { openDealForm(res.customer, dl); });
      var te = el.querySelector('.terms-edit');
      if (te) te.addEventListener('click', function () { openTerms(dl); });

      var apv = el.querySelector('.agr-preview');
      if (apv) apv.addEventListener('click', function () { previewAgreement(id); });

      el.querySelectorAll('.agr-issue').forEach(function (b) {
        b.addEventListener('click', async function () {
          if (dl.agreement && dl.agreement.status === 'signed' &&
              !await uiConfirm('ההסכם הקיים כבר נחתם. הנפקת הסכם מתוקן לא מבטלת אותו — היא יוצרת גרסה חדשה לחתימה. להמשיך?')) return;
          b.disabled = true;
          var r = await YM.api('/deal/agreement/issue', { token: session.token, deal_id: id });
          if (r.ok !== true && r.gaps && r.gaps.length) {
            notice('חסרים פרטים להנפקה: ' + r.gaps.join(', '), 'err');
          } else {
            notice(r.message_he || (r.ok ? 'ההסכם הונפק.' : 'ההנפקה נכשלה.'), r.ok ? 'ok' : 'err');
          }
          b.disabled = false;
          if (r.ok) openCard(state.cardId);
        });
      });

      var acl = el.querySelector('.agr-cancel');
      if (acl) acl.addEventListener('click', async function () {
        var reason = await uiPrompt('סיבת ביטול ההסכם:');
        if (reason === null || !reason.trim()) return;
        var r = await YM.api('/deal/agreement/cancel', { token: session.token, agreement_id: dl.agreement.id, reason: reason });
        notice(r.message_he || (r.ok ? 'ההסכם בוטל.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
        if (r.ok) openCard(state.cardId);
      });

      bindPayments(el, id);
      bindRemoval(el, id);

      var ofo = el.querySelector('.of-open');
      if (ofo) ofo.addEventListener('click', function () { openOrderForm(id); });
    });
    body.querySelectorAll('.veh-tabs').forEach(function (tabs) {
      var panes = tabs.parentNode.querySelectorAll('.order-deals > .veh-pane');
      tabs.querySelectorAll('.veh-tab').forEach(function (b) {
        b.addEventListener('click', function () {
          var want = b.getAttribute('data-deal');
          state.vehTab = want;
          tabs.querySelectorAll('.veh-tab').forEach(function (x) { x.classList.toggle('is-active', x === b); });
          panes.forEach(function (pn) { pn.hidden = !!want && pn.getAttribute('data-deal') !== want; });
        });
      });
    });
    bindOrders(res);
  }

  /* ---------- טופס לקוח ---------- */
  var cForm = document.getElementById('customer-form');
  var cType = 'individual';

  function setCustomerType(t) {
    cType = t;
    document.querySelectorAll('#type-seg button').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-type') === t); });
    cForm.querySelectorAll('[data-for]').forEach(function (f) { f.hidden = f.getAttribute('data-for') !== t; });
  }
  document.querySelectorAll('#type-seg button').forEach(function (b) {
    b.addEventListener('click', function () { setCustomerType(b.getAttribute('data-type')); });
  });
  function setRegType(t) {
    cForm.company_reg_type.value = t;
    document.querySelectorAll('#reg-seg button').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-reg') === t); });
  }
  document.querySelectorAll('#reg-seg button').forEach(function (b) {
    b.addEventListener('click', function () { setRegType(b.getAttribute('data-reg')); });
  });

  function openCustomerForm(c) {
    cForm.reset();
    document.getElementById('dup-box').hidden = true;
    cForm.id.value = c ? c.id : '';
    document.getElementById('customer-modal-title').textContent = c ? 'עריכת לקוח' : 'לקוח חדש';
    setCustomerType(c ? c.customer_type : 'individual');
    setRegType(c && c.company_reg_type ? c.company_reg_type : 'hp');
    if (c) {
      cForm.full_name.value = c.full_name || ''; cForm.company_name.value = c.company_name || '';
      cForm.contact_person.value = c.contact_person || ''; cForm.phone.value = YM.phoneHe(c.phone) || '';
      cForm.id_number.value = c.id_number || ''; cForm.company_reg_number.value = c.company_reg_number || '';
      cForm.address.value = c.address || ''; cForm.invoice_email.value = c.invoice_email || '';
    }
    hide('card-modal');
    show('customer-modal');
    setTimeout(function () { (cType === 'company' ? cForm.company_name : cForm.full_name).focus(); }, 50);
  }
  document.getElementById('new-customer').addEventListener('click', function () { openCustomerForm(null); });

  cForm.addEventListener('submit', function (e) { e.preventDefault(); saveCustomer(false); });

  // ספרת ביקורת של ת.ז / ח.פ ישראלי — אותה בדיקה שהשרת עושה
  function idValid(v) {
    var d = String(v || '').replace(/\D/g, '');
    if (d.length < 5 || d.length > 9) return false;
    d = ('000000000' + d).slice(-9);
    if (d === '000000000') return false;
    var s = 0;
    for (var i = 0; i < 9; i++) { var x = Number(d[i]) * (i % 2 ? 2 : 1); s += x > 9 ? x - 9 : x; }
    return s % 10 === 0;
  }
  function formError(text) {
    var box = document.getElementById('dup-box');
    box.hidden = false; box.className = 'banner'; box.textContent = text;
  }

  async function saveCustomer(force) {
    var btn = document.getElementById('customer-save');
    // זיהוי חובה: ת.ז ללקוח פרטי, ח.פ / ע.מ לחברה — בלעדיו אין לקוח, ובלעדיו הלקוח לא ייכנס לאיזור האישי
    if (cType === 'company') {
      if (!cForm.company_reg_number.value.trim()) { formError('חובה להזין ח.פ / ע.מ של החברה.'); cForm.company_reg_number.focus(); return; }
      if (!idValid(cForm.company_reg_number.value)) { formError('מספר ח.פ / ע.מ לא תקין — בדקו מול תעודת ההתאגדות.'); cForm.company_reg_number.focus(); return; }
    } else {
      if (!cForm.id_number.value.trim()) { formError('חובה להזין מספר תעודת זהות של הלקוח.'); cForm.id_number.focus(); return; }
      if (!idValid(cForm.id_number.value)) { formError('מספר תעודת הזהות לא תקין — בדקו מול התעודה (9 ספרות כולל ספרת ביקורת).'); cForm.id_number.focus(); return; }
    }
    var payload = {
      id: cForm.id.value || null, customer_type: cType,
      full_name: cForm.full_name.value, company_name: cForm.company_name.value, contact_person: cForm.contact_person.value,
      phone: cForm.phone.value, id_number: cForm.id_number.value, company_reg_number: cForm.company_reg_number.value,
      company_reg_type: cForm.company_reg_type.value, address: cForm.address.value, invoice_email: cForm.invoice_email.value, force: force
    };
    btn.disabled = true; btn.textContent = 'שומר…';
    var r;
    try { r = await YM.api('/customers/save', { token: session.token, customer: payload }); }
    catch (err) { r = { ok: false, message_he: err.message }; }
    btn.disabled = false; btn.textContent = 'שמירה';
    if (r.ok) {
      hide('customer-modal');
      notice(payload.id ? 'פרטי הלקוח עודכנו.' : 'הלקוח נוצר.', 'ok');
      if (cForm.lead_id.value) {
        await YM.api('/leads/update', { token: session.token, lead_id: cForm.lead_id.value, customer_id: r.customer.id, status: 'converted' });
        cForm.lead_id.value = '';
        loadLeads();
      }
      await load(false);
      openCard(r.customer.id);
      return;
    }
    if (r.error === 'PHONE_TAKEN' || r.error === 'DUPLICATE') { renderDup(r.candidates || [], 'phone'); return; }
    if (r.error === 'ID_TAKEN') { renderDup(r.candidates || [], 'id'); return; }
    var box = document.getElementById('dup-box');
    box.hidden = false; box.className = 'banner';
    box.textContent = r.message_he || 'השמירה נכשלה.';
  }

  function renderDup(list, why) {
    var box = document.getElementById('dup-box');
    box.hidden = false; box.className = 'dup-box';
    box.innerHTML = '<div>' + (why === 'phone'
        ? 'מספר הטלפון הזה כבר שייך ללקוח קיים — אי אפשר לפתוח כרטיס נוסף עם אותו טלפון. פתחו את הכרטיס הקיים (אם הרכב נרשם על בן/בת הזוג — בוחרים זאת ברישום הרכב בהזמנה):'
        : 'כבר קיים לקוח עם מספר הזיהוי הזה — אי אפשר לפתוח לו כרטיס נוסף. פתחו את הכרטיס הקיים:') + '</div>' + list.map(function (c) {
      return '<div class="list-row"><div class="lines"><span class="t">' + E(c.name) + '</span><span class="s">' + E(YM.phoneHe(c.phone)) +
        (c.id_number ? ' · ' + E(c.id_number) : '') + '</span></div>' +
        '<div class="row-actions"><button class="btn-icon" type="button" data-open="' + E(c.id) + '">פתח את הלקוח הקיים</button></div></div>';
    }).join('');
    box.querySelectorAll('[data-open]').forEach(function (b) {
      b.addEventListener('click', async function () {
        hide('customer-modal');
        if (cForm.lead_id.value) {
          await YM.api('/leads/update', { token: session.token, lead_id: cForm.lead_id.value, customer_id: b.getAttribute('data-open'), status: 'converted' });
          cForm.lead_id.value = '';
          loadLeads();
        }
        openCard(b.getAttribute('data-open'));
      });
    });
  }

  /* ---------- טופס עסקה ---------- */
  var dForm = document.getElementById('deal-form');
  var dealEditId = null;
  var pickTimer;

  var dealCustomer = null;
  function regType() { var r = dForm.querySelector('input[name="registration_type"]:checked'); return r ? r.value : ''; }
  function syncDealHints() {
    var rt = regType(), c = dealCustomer || {};
    var isComp = c.customer_type === 'company';
    document.getElementById('reg-private').hidden = rt !== 'private';
    document.getElementById('reg-company').hidden = rt !== 'company';
    document.getElementById('reg-opt-customer').textContent = isComp ? 'על שם החברה — ' + (c.name || '') : 'על שם הלקוח עצמו — ' + (c.name || '');
    var cl = document.getElementById('reg-customer-line');
    cl.hidden = rt !== 'customer';
    if (rt === 'customer') {
      var idn = isComp ? c.company_reg_number : c.id_number;
      cl.innerHTML = 'ייכתב ברישיון: <b>' + E(c.name || '') + '</b> · ' + (isComp ? 'ח.פ ' : 'ת.ז ') + E(idn || '—') + ' · ' +
        (c.address ? E(c.address) : '<span class="warn-txt">חסרה כתובת בכרטיס הלקוח — השלימו ב"עריכת פרטים"</span>');
    }
    document.getElementById('fin-private-wrap').hidden = !dForm.financing_required.checked;
    if (!dForm.financing_required.checked) dForm.financing_on_private_name.checked = false;
    var priv = rt === 'private' || (rt === 'customer' && !isComp);
    var compReg = rt === 'company' || (rt === 'customer' && isComp);
    var who = rt === 'customer' ? (c.name || 'הלקוח') : rt === 'private' ? (dForm.end_user_name.value || 'אדם פרטי אחר') : rt === 'company' ? (dForm.registered_name.value || 'חברה אחרת') : 'טרם נבחר';
    var need = ['פרטים לחשבונית'];
    if (isComp) need.push('אישור בעלי מניות + מורשה חתימה');
    if (priv) need.push('צילום ת.ז של מי שהרכב נרשם על שמו');
    if (compReg) need.push('תעודת התאגדות של החברה שהרכב נרשם על שמה');
    if (dForm.financing_required.checked && dForm.financing_on_private_name.checked) need.push('ת.ז שני צדדים, רישיון נהיגה, ספח, פרטי אשראי');
    need.push('בדיקת תוקף התעודות', 'צילום רישיון הרכב אחרי הרישוי');
    document.getElementById('reg-hint').textContent = 'הרכב יירשם על שם: ' + who + '. מסמכים שייפתחו ב-checklist: ' + need.join(' · ') + '.';
  }
  dForm.querySelectorAll('input[name="registration_type"]').forEach(function (r) { r.addEventListener('change', syncDealHints); });

  /* ---------- רישום על אדם פרטי: מילוי אוטומטי מתעודה מזהה או ידני (11/12/2026) ---------- */
  var regSrc = { mode: '', picked: '', filled: null };
  function idSources() {
    var card = state.card || {};
    if (!dealCustomer || !card.customer || card.customer.id !== dealCustomer.id) return { list: [], pending: 0 };
    var checks = (card.id_checks || []).slice().sort(function (a, b) {
      return String(b.checked_at || b.created_at || '').localeCompare(String(a.checked_at || a.created_at || ''));
    });
    var byKey = {}, out = [], pending = 0;
    checks.forEach(function (k) {
      var kind = k.doc_kind || k.expected_kind;
      if (kind !== 'id_card' && kind !== 'drivers_license') return;
      if (k.status === 'pending') { pending++; return; }
      if (k.status === 'error' || k.status === 'unreadable') return;
      var x = k.extracted || {};
      var name = (x.full_name_he || [x.first_name_he, x.last_name_he].filter(Boolean).join(' ') || x.full_name_en || '').trim();
      var idn = String(x.id_number || '').replace(/\D/g, '');
      if (!name && !idn) return;
      if (idn && idn.length < 9) idn = ('000000000' + idn).slice(-9);
      var key = idn || name;
      var addr = String(x.address || '').trim();
      var src = byKey[key];
      if (!src) {
        src = byKey[key] = { key: key, name: name, id: idn, address: addr, kinds: [], expiry: kind === 'id_card' ? (x.expiry_date || '') : '', when: k.checked_at || k.created_at };
        out.push(src);
      } else if (kind === 'id_card') {
        /* ת.ז עדיפה על רישיון נהיגה לשם, למספר ולכתובת */
        if (name) src.name = name;
        if (addr) src.address = addr;
        if (x.expiry_date && !src.expiry) src.expiry = x.expiry_date;
      } else {
        if (!src.name && name) src.name = name;
        if (!src.address && addr) src.address = addr;
      }
      var he = kind === 'id_card' ? 'ת.ז' : 'רישיון נהיגה';
      if (src.kinds.indexOf(he) < 0) src.kinds.push(he);
    });
    return { list: out, pending: pending };
  }
  function srcPhone(src) {
    var c = dealCustomer || {};
    var cid = String(c.id_number || '').replace(/\D/g, '');
    return src.id && cid && ('000000000' + cid).slice(-9) === ('000000000' + src.id).slice(-9) && c.phone ? YM.phoneHe(c.phone) : '';
  }
  function fillFromSrc(src) {
    var v = { end_user_name: src.name || '', end_user_id_number: src.id || '', registered_address_p: src.address || '' };
    var ph = srcPhone(src);
    if (ph) v.end_user_phone = ph;
    Object.keys(v).forEach(function (f) { dForm[f].value = v[f]; });
    if (!ph) dForm.end_user_phone.value = '';
    regSrc.filled = v; regSrc.picked = src.key;
    syncDealHints();
  }
  function clearAutoFilled() {
    var v = regSrc.filled;
    if (!v) return;
    Object.keys(v).forEach(function (f) { if (dForm[f].value === v[f]) dForm[f].value = ''; });
    regSrc.filled = null; regSrc.picked = '';
    syncDealHints();
  }
  function srcLine(src) {
    return E(src.kinds.join(' + ')) + (src.id ? ' · ' + E(src.id) : '') + (src.address ? ' · ' + E(src.address) : ' · <span class="warn-txt">אין כתובת בתעודה</span>') +
      (src.expiry ? ' · בתוקף עד ' + E(String(src.expiry).split('-').reverse().join('.')) : '');
  }
  function renderRegSrc() {
    var box = document.getElementById('reg-src');
    var priv = regType() === 'private';
    box.hidden = !priv;
    if (!priv) return;
    var S = idSources(), list = S.list;
    if (!regSrc.mode) regSrc.mode = list.length ? 'auto' : 'manual';
    box.querySelectorAll('[data-src]').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-src') === regSrc.mode); });
    var hint = document.getElementById('reg-src-hint'), lb = document.getElementById('reg-src-list');
    lb.hidden = true; lb.innerHTML = '';
    var pend = S.pending ? ' (' + (S.pending === 1 ? 'תעודה אחת עדיין נסרקת' : S.pending + ' תעודות עדיין נסרקות') + ' — אפשר לחזור לכאן בעוד רגע)' : '';
    if (regSrc.mode === 'manual') {
      hint.textContent = 'ממלאים את פרטי בעל הרישום ידנית בשדות למטה.';
      return;
    }
    if (!list.length) {
      hint.innerHTML = '<span class="warn-txt">אין בכרטיס הלקוח תעודה מזהה שנסרקה.</span> העלו צילום ת.ז בכרטיס הלקוח, או עברו למילוי ידני.' + E(pend);
      return;
    }
    if (list.length === 1) {
      if (regSrc.picked !== list[0].key) fillFromSrc(list[0]);
      hint.innerHTML = 'מולא מהתעודה: <b>' + E(list[0].name || '—') + '</b> · ' + srcLine(list[0]) + '. אפשר לתקן בשדות למטה.' + E(pend);
      return;
    }
    hint.textContent = 'בכרטיס יש ' + list.length + ' תעודות מזהות — על איזו מהן לרשום את הרכב?' + pend;
    lb.hidden = false;
    lb.innerHTML = list.map(function (src) {
      var on = regSrc.picked === src.key;
      return '<label class="reg-src-opt' + (on ? ' is-picked' : '') + '"><input type="radio" name="reg_src_pick" value="' + E(src.key) + '"' + (on ? ' checked' : '') + '>' +
        '<span><span class="t">' + E(src.name || '—') + '</span><br><span class="d">' + srcLine(src) + '</span></span></label>';
    }).join('');
    lb.querySelectorAll('input[name="reg_src_pick"]').forEach(function (r) {
      r.addEventListener('change', function () {
        var src = list.filter(function (x) { return x.key === r.value; })[0];
        if (src) { fillFromSrc(src); renderRegSrc(); }
      });
    });
  }
  document.querySelectorAll('#reg-src [data-src]').forEach(function (b) {
    b.addEventListener('click', function () {
      var m = b.getAttribute('data-src');
      if (m === regSrc.mode) return;
      regSrc.mode = m;
      if (m === 'manual') clearAutoFilled(); else regSrc.picked = '';
      renderRegSrc();
      if (m === 'manual') dForm.end_user_name.focus();
    });
  });
  dForm.querySelectorAll('input[name="registration_type"]').forEach(function (r) { r.addEventListener('change', renderRegSrc); });
  dForm.end_user_name.addEventListener('input', syncDealHints);
  dForm.registered_name.addEventListener('input', syncDealHints);
  dForm.financing_required.addEventListener('change', syncDealHints);
  dForm.financing_on_private_name.addEventListener('change', syncDealHints);

  var dealOrderId = null;
  function openDealForm(customer, deal, orderId) {
    dForm.reset();
    if (window.YMVat) { YMVat.attach(dForm.sale_price); YMVat.sync(dForm.sale_price); }
    dealEditId = deal ? deal.id : null;
    dealOrderId = deal ? null : (orderId || null);
    dForm.customer_id.value = customer.id;
    var ord = dealOrderId && ((state.orders && state.orders.orders) || []).filter(function (x) { return x.id === dealOrderId; })[0];
    document.getElementById('deal-modal-title').textContent = deal ? 'רכב ורישום' : (ord ? 'רכב נוסף להזמנה ' + ord.order_number : 'הזמנה חדשה');
    document.getElementById('deal-customer-line').textContent = 'לקוח: ' + customer.name + ' · ' + YM.phoneHe(customer.phone);
    document.getElementById('deal-save').textContent = deal ? 'שמירה' : (ord ? 'הוספה להזמנה' : 'פתיחת הזמנה');
    dealCustomer = customer;
    if (deal) {
      var rg = deal.registration || {};
      var t = rg.type || '';
      dForm.querySelectorAll('input[name="registration_type"]').forEach(function (r) { r.checked = r.value === t; });
      dForm.end_user_name.value = deal.end_user_name || ''; dForm.end_user_phone.value = deal.end_user_phone ? YM.phoneHe(deal.end_user_phone) : '';
      dForm.end_user_id_number.value = deal.end_user_id_number || '';
      if (t === 'private') dForm.registered_address_p.value = rg.address || '';
      if (t === 'company') {
        dForm.registered_name.value = rg.name || ''; dForm.registered_id_number.value = rg.id_number || '';
        dForm.registered_address_c.value = rg.address || ''; dForm.registered_phone.value = rg.phone ? YM.phoneHe(rg.phone) : '';
      }
      dForm.financing_required.checked = !!deal.financing_required;
      dForm.financing_on_private_name.checked = !!deal.financing_on_private_name;
    }
    regSrc = { mode: (deal && deal.end_user_name) ? 'manual' : '', picked: '', filled: null };
    syncDealHints();
    renderRegSrc();
    vp.loaded = false;
    setPicked(null);
    document.getElementById('veh-list').innerHTML = '';
    hide('card-modal');
    show('deal-modal');
    loadPickerVehicles();
  }

  /* ---------- בוחר רכב להזמנה: צ'יפים (בארץ/בדרך · יצרן · צבע) + רכבים משויכים באפור ---------- */
  var vp = { all: [], loaded: false, q: '', where: '', make: '', color: '' };

  document.getElementById('veh-q').addEventListener('input', function (e) {
    clearTimeout(pickTimer);
    var q = e.target.value.trim();
    pickTimer = setTimeout(function () { searchVehicles(q); }, 120);
  });

  async function loadPickerVehicles() {
    var host = document.getElementById('veh-list');
    vp.loaded = false; vp.all = []; vp.q = ''; vp.where = ''; vp.make = ''; vp.color = '';
    document.getElementById('veh-q').value = '';
    document.getElementById('veh-chips').innerHTML = '';
    host.innerHTML = '<div class="pick is-msg"><span class="s">טוען רכבים…</span></div>';
    var r;
    try { r = await YM.api('/orders/action', { token: session.token, action: 'vehicle_picker', deal_id: dealEditId || null }); }
    catch (err) { r = { ok: false, message_he: err.message }; }
    if (!r || r.ok !== true) { host.innerHTML = '<div class="pick is-msg"><span class="s">' + E((r && r.message_he) || 'לא ניתן לטעון את הרכבים.') + '</span></div>'; return; }
    vp.all = (r.vehicles || []).map(function (v) {
      // איחוד כתיב יצרן מהגיליון, כדי שלא ייווצרו שני צ'יפים לאותו יצרן
      v.make = ({ 'LAND': 'LAND ROVER', 'MERCEDES-BENZ': 'MERCEDES' })[v.make] || v.make;
      v._hay = [v.title, v.trim, v.model_year, v.color, v.vin, v.location, v.order_number, v.stock_lot_number,
        v.taken && v.taken.customer_name, v.taken && v.taken.order_number, v.requested && v.requested.customer_name]
        .filter(Boolean).join(' ').toLowerCase();
      return v;
    }).sort(function (x, y) {
      var tx = x.taken ? 1 : 0, ty = y.taken ? 1 : 0;
      if (tx !== ty) return tx - ty;
      if (x.where !== y.where) return x.where === 'israel' ? -1 : 1;
      return String(x.title || '').localeCompare(String(y.title || '')) || (Number(y.model_year) || 0) - (Number(x.model_year) || 0);
    });
    vp.loaded = true;
    renderPicker();
  }

  function searchVehicles(q) {
    vp.q = String(q || '').toLowerCase();
    if (vp.loaded) renderPicker();
  }

  function pickerMatch(v, skip) {
    if (vp.q && v._hay.indexOf(vp.q) === -1) return false;
    if (skip !== 'where' && vp.where && v.where !== vp.where) return false;
    if (skip !== 'make' && vp.make && v.make !== vp.make) return false;
    if (skip !== 'color' && vp.color && v.color_base !== vp.color) return false;
    return true;
  }

  function pickerChipRow(dim, label, options) {
    // options: [[value, text, count]]
    var cur = vp[dim];
    var total = vp.all.filter(function (v) { return pickerMatch(v, dim); }).length;
    var h = '<div class="veh-chip-row" role="group" aria-label="' + E(label) + '"><span class="veh-chip-label">' + E(label) + '</span>' +
      '<button class="chip' + (cur === '' ? ' is-active' : '') + '" type="button" data-dim="' + dim + '" data-val="">הכל · ' + total + '</button>';
    options.forEach(function (o) {
      if (!o[2] && cur !== o[0]) return;
      h += '<button class="chip' + (cur === o[0] ? ' is-active' : '') + '" type="button" data-dim="' + dim + '" data-val="' + E(o[0]) + '">' + E(o[1]) + ' · ' + o[2] + '</button>';
    });
    return h + '</div>';
  }

  function pickerFacet(dim, key) {
    var m = {}, order = [];
    vp.all.forEach(function (v) {
      var k = v[key]; if (!k) return;
      if (!(k in m)) { m[k] = 0; order.push(k); }
      if (pickerMatch(v, dim)) m[k]++;
    });
    return order.map(function (k) { return [k, k, m[k]]; }).sort(function (x, y) { return y[2] - x[2] || String(x[1]).localeCompare(String(y[1])); });
  }

  function renderPicker() {
    var chips = document.getElementById('veh-chips');
    var host = document.getElementById('veh-list');
    if (dForm.vehicle_file_id.value) { chips.innerHTML = ''; host.innerHTML = ''; return; }
    var nIl = vp.all.filter(function (v) { return v.where === 'israel' && pickerMatch(v, 'where'); }).length;
    var nWay = vp.all.filter(function (v) { return v.where === 'way' && pickerMatch(v, 'where'); }).length;
    chips.innerHTML =
      pickerChipRow('where', 'מיקום', [['israel', 'בארץ', nIl], ['way', 'בדרך', nWay]]) +
      pickerChipRow('make', 'יצרן', pickerFacet('make', 'make')) +
      pickerChipRow('color', 'צבע', pickerFacet('color', 'color_base'));
    chips.querySelectorAll('.chip').forEach(function (c) {
      c.addEventListener('click', function () { vp[c.getAttribute('data-dim')] = c.getAttribute('data-val'); renderPicker(); });
    });

    var list = vp.all.filter(function (v) { return pickerMatch(v); });
    if (!list.length) { host.innerHTML = '<div class="pick is-msg"><span class="s">לא נמצאו רכבים שמתאימים לסינון.</span></div>'; return; }
    var free = list.filter(function (v) { return !v.taken; }).length;
    host.innerHTML = '<div class="pick-count">' + free + ' זמינים' + (list.length - free ? ' · ' + (list.length - free) + ' משויכים' : '') + '</div>' +
      list.map(function (v) {
        var sub = [v.model_year, v.color, v.trim, v.location, v.vin ? 'VIN ' + v.vin : null].filter(Boolean).join(' · ');
        var tags = '<span class="status-pill">' + E(v.status_he) + '</span>';
        var cls = 'pick', extra = '';
        if (v.taken && v.taken.kind === 'sheet' && v.taken.can_take) {
          extra = '<div class="taken-line"><span class="tag-req">משויך לפי הגיליון</span> ' + (v.taken.customer_name ? E(v.taken.customer_name) + ' · ' : '') +
            'אין לו עסקה בפאנל — אפשר לשייך אותו ללקוח הזה</div>';
        } else if (v.taken) {
          cls += ' is-taken';
          var t = v.taken;
          var who = t.customer_name ? E(t.customer_name) : (t.kind === 'sheet' ? 'לפי גיליון המלאי' : 'לקוח');
          extra = '<div class="taken-line"><span class="tag-taken">משויך</span> ' + who +
            (t.order_number ? ' · הזמנה ' + E(t.order_number) : '') +
            (t.order_state_he ? ' · ' + E(t.order_state_he) : '') +
            (t.salesperson ? ' · ' + E(t.salesperson) : '') + '</div>';
        } else if (v.requested && v.requested.customer_name) {
          extra = '<div class="taken-line"><span class="tag-req">מבוקש</span> ' + E(v.requested.customer_name) + '</div>';
        } else if (v.allowed === false) {
          extra = '<div class="taken-line"><span class="tag-req">' + (v.mode === 'presale' ? 'פריסייל — מנהל מכירות בלבד' : 'אין הרשאה לשיוך') + '</span></div>';
        }
        return '<div class="' + cls + '" data-id="' + E(v.id) + '"' + (v.taken && !(v.taken.kind === 'sheet' && v.taken.can_take) ? ' aria-disabled="true"' : ' tabindex="0" role="button"') + '>' +
          '<div><div class="t">' + E(v.title || '—') + '</div><div class="s">' + E(sub) + '</div>' + extra + '</div>' + tags + '</div>';
      }).join('');
    host.querySelectorAll('.pick[data-id]').forEach(function (p) {
      async function choose() {
        var v = vp.all.filter(function (x) { return x.id === p.getAttribute('data-id'); })[0];
        if (!v) return;
        if (v.taken && v.taken.kind === 'sheet' && v.taken.can_take) {
          if (!await uiConfirm('הרכב מסומן בגיליון המלאי כמשויך' + (v.taken.customer_name ? ' ל' + v.taken.customer_name : '') +
              ', אבל אין לו עסקה בפאנל.\nלשייך אותו ללקוח הזה? אחרי השמירה הפאנל יגבר על הגיליון — כדאי לעדכן גם את הגיליון.', 'שיוך רכב מהגיליון')) return;
        } else if (v.taken) {
          notice('הרכב כבר משויך' + (v.taken.customer_name ? ' ל' + v.taken.customer_name : '') + (v.taken.order_number ? ' (הזמנה ' + v.taken.order_number + ')' : '') + ' — אי אפשר לשייך אותו להזמנה נוספת עד שהשיוך ישוחרר.', 'err');
          return;
        }
        setPicked({ id: v.id, label: [v.title, v.model_year, v.color, v.vin_tail].filter(Boolean).join(' · ') });
      }
      p.addEventListener('click', choose);
      p.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
    });
  }

  function setPicked(v) {
    var el = document.getElementById('veh-picked');
    dForm.vehicle_file_id.value = v ? v.id : '';
    document.getElementById('veh-q').hidden = !!v;
    if (!v) { el.hidden = true; el.innerHTML = ''; if (vp.loaded) renderPicker(); return; }
    el.hidden = false;
    el.innerHTML = '<span class="t">' + E(v.label) + '</span><button class="btn-icon" type="button" id="veh-clear">הסרה</button>';
    document.getElementById('veh-clear').addEventListener('click', function () { setPicked(null); });
    document.getElementById('veh-list').innerHTML = '';
    document.getElementById('veh-chips').innerHTML = '';
  }

  dForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    var btn = document.getElementById('deal-save');
    var rt = regType();
    if (!rt) { notice('חובה לבחור על שם מי יירשם הרכב ברישיון.', 'err'); return; }
    if (rt === 'private') {
      if (!dForm.end_user_name.value.trim() || !dForm.end_user_phone.value.trim() || !dForm.registered_address_p.value.trim()) { notice('לרישום על שם אדם פרטי — חובה שם, ת.ז, טלפון וכתובת.', 'err'); return; }
      if (!idValid(dForm.end_user_id_number.value)) { notice('מספר תעודת הזהות של בעל הרישום לא תקין.', 'err'); dForm.end_user_id_number.focus(); return; }
    }
    if (rt === 'company') {
      if (!dForm.registered_name.value.trim() || !dForm.registered_address_c.value.trim()) { notice('לרישום על שם חברה — חובה שם החברה, ח.פ וכתובת.', 'err'); return; }
      if (!idValid(dForm.registered_id_number.value)) { notice('מספר ח.פ של החברה לא תקין.', 'err'); dForm.registered_id_number.focus(); return; }
    }
    var payload = {
      id: dealEditId, customer_id: dForm.customer_id.value,
      registration_type: rt,
      registered_name: dForm.registered_name.value, registered_id_number: dForm.registered_id_number.value,
      registered_address: rt === 'private' ? dForm.registered_address_p.value : dForm.registered_address_c.value,
      registered_phone: dForm.registered_phone.value,
      end_user_same_as_customer: rt !== 'private',
      end_user_name: dForm.end_user_name.value, end_user_phone: dForm.end_user_phone.value, end_user_id_number: dForm.end_user_id_number.value,
      vehicle_file_id: dForm.vehicle_file_id.value || null,
      order_id: dealEditId ? null : dealOrderId,
      financing_required: dForm.financing_required.checked, financing_on_private_name: dForm.financing_on_private_name.checked,
      sale_price: dForm.sale_price.value ? Number(String(dForm.sale_price.value).replace(/[^\d.]/g, '')) : null
    };
    btn.disabled = true; btn.textContent = 'שומר…';
    var r;
    try { r = await YM.api('/deals/save', { token: session.token, deal: payload }); }
    catch (err) { r = { ok: false, message_he: err.message }; }
    btn.disabled = false; btn.textContent = dealEditId ? 'שמירה' : (dealOrderId ? 'הוספה להזמנה' : 'פתיחת הזמנה');
    var msg = r.message_he || (r.ok ? 'נשמר.' : 'השמירה נכשלה.');
    if (r.ok) { hide('deal-modal'); await load(false); openCard(dForm.customer_id.value); }
    notice(msg, r.ok && !r.price_warning ? 'ok' : 'err');
  });

  /* ---------- טופס תוספות: מה מתקינים ברכב לפני מסירה, והמתקין מסמן (גם בוואטסאפ) ---------- */
  async function installApi(payload) {
    var r;
    try { r = await YM.api('/installs/action', Object.assign({ token: session.token }, payload)); }
    catch (err) { r = { ok: false, message_he: err.message }; }
    return r;
  }
  async function loadInstall(dealId, body, editable) {
    body.innerHTML = '<div class="empty small">טוען…</div>';
    var r = await installApi({ action: 'get', deal_id: dealId });
    if (!r.ok) { body.innerHTML = '<div class="empty small">' + E(r.message_he || 'לא ניתן לטעון את טופס התוספות.') + '</div>'; return; }
    renderInstall(dealId, body, r, editable);
  }
  function installStatusHtml(it) {
    if (!it) return '';
    if (it.installed) return '<span class="inst-st ok">✅ הותקן ' + fmtDate(it.installed_at) + (it.installed_by_name ? ' · ' + E(it.installed_by_name) : '') + (it.installed_via === 'whatsapp' ? ' · וואטסאפ' : '') + '</span>';
    if (it.approval_status === 'pending') return '<span class="inst-st warn">⏳ ממתין לאישור יוסי / יאיר</span>';
    if (it.approval_status === 'rejected') return '<span class="inst-st bad">🚫 לא אושר' + (it.approved_by_name ? ' · ' + E(it.approved_by_name) : '') + '</span>';
    return '<span class="inst-st">• ממתין להתקנה' + (it.approval_status === 'approved' && it.approved_by_name ? ' · אושר ע"י ' + E(it.approved_by_name) : '') + '</span>';
  }
  function renderInstall(dealId, body, r, editable) {
    var can2 = r.can || {}, items = r.items || [], byId = {}, s = r.summary || {};
    items.forEach(function (x) { byId[x.id] = x; });
    var man = editable && can2.manage, mark = editable && can2.mark, appr = editable && can2.approve;
    var pct = s.total ? Math.round(100 * s.installed / s.total) : 0;
    var h = '<div class="cl-progress"><div class="bar"><span style="width:' + pct + '%"></span></div><div class="txt">' +
      (s.total ? 'הותקנו ' + s.installed + ' מתוך ' + s.total + (s.awaiting_approval ? ' · ' + s.awaiting_approval + ' ממתינים לאישור' : '') : 'לא נבחרו עדיין התקנות לרכב הזה') +
      (r.sent_at ? ' · נשלח למתקין ' + fmtDT(r.sent_at) + (r.sent_by_name ? ' ע"י ' + E(r.sent_by_name) : '') : '') + '</div></div>';
    h += '<div class="inst-hint">משבצת ימנית — נדרש לרכב. הסימון "הותקן" — ע"י המתקין (בפאנל או בוואטסאפ: כותבים "התקנות").</div>';
    (r.form || []).forEach(function (f) {
      var it = f.item_id ? byId[f.item_id] : null, sold = it && it.deal_extra_id;
      h += '<div class="cl-item inst-row' + (it && it.installed ? ' st-verified' : it ? ' st-received' : '') + '" data-form="' + E(f.id) + '"' + (it ? ' data-item="' + E(it.id) + '"' : '') + '>' +
        '<div><label class="check inst-req"><input type="checkbox" data-i="req"' + (it ? ' checked' : '') + (man && !(it && (it.installed || sold)) ? '' : ' disabled') + '> ' +
        '<span class="cl-label">' + E(f.label) + '</span></label>' +
        (f.price_note ? ' <span class="cl-desc">' + E(f.price_note) + '</span>' : '') +
        (sold ? ' <span class="cl-desc">· נמכר בהזמנה</span>' : '') +
        (f.needs_approval ? ' <span class="cl-desc">· באישור יוסי / יאיר בלבד</span>' : '') +
        (f.needs_detail && it ? '<div class="inst-detail"><input type="text" class="small" data-i="detail" maxlength="200" placeholder="' + E(f.detail_hint || 'פירוט') + '" value="' + E(it.detail || '') + '"' + (man ? '' : ' disabled') + '></div>' : '') +
        (it ? '<div>' + installStatusHtml(it) + '</div>' : '') + '</div>' +
        '<div class="cl-ctl">' + instCtl(it, mark, appr) + '</div></div>';
    });
    var custom = items.filter(function (x) { return !x.form_item_id; });
    if (custom.length) {
      h += '<div class="cl-title">התקנות נוספות</div>';
      custom.forEach(function (it) {
        h += '<div class="cl-item inst-row' + (it.installed ? ' st-verified' : ' st-received') + '" data-item="' + E(it.id) + '"><div><span class="cl-label">' + E(it.label) + '</span>' +
          (it.detail ? ' <span class="cl-desc">' + E(it.detail) + '</span>' : '') + '<div>' + installStatusHtml(it) + '</div></div>' +
          '<div class="cl-ctl">' + instCtl(it, mark, appr) + (man && !it.installed ? '<button class="btn-icon danger" type="button" data-i="remove">הסרה</button>' : '') + '</div></div>';
      });
    }
    if (man) {
      h += '<div class="actions inst-acts"><input type="text" class="small grow" data-i="custom-label" maxlength="120" placeholder="התקנה נוספת שלא בטופס…">' +
        '<button class="btn-ghost small" type="button" data-i="custom-add">הוספה</button>' +
        '<button class="btn-primary small" type="button" data-i="send"' + (s.total ? '' : ' disabled') + '>' + (r.sent_at ? 'שליחה שוב למתקין' : 'שליחה למתקין') + '</button></div>';
    }
    body.innerHTML = h;

    async function act(payload, btn, confirmText) {
      if (confirmText && !await uiConfirm(confirmText)) { loadInstall(dealId, body, editable); return; }
      if (btn) btn.disabled = true;
      var res = await installApi(Object.assign({ deal_id: dealId }, payload));
      if (btn) btn.disabled = false;
      if (!res.ok) { notice(res.message_he || 'הפעולה נכשלה.', 'err'); loadInstall(dealId, body, editable); return; }
      if (payload.action === 'send') { notice(res.message_he || 'נשלח.', 'ok'); loadInstall(dealId, body, editable); return; }
      renderInstall(dealId, body, res, editable);
    }
    body.querySelectorAll('.inst-row').forEach(function (row) {
      var formId = row.getAttribute('data-form'), itemId = row.getAttribute('data-item');
      var req = row.querySelector('[data-i="req"]');
      if (req) req.addEventListener('change', function () {
        act({ action: 'set', form_item_id: formId, on: req.checked }, req);
      });
      var det = row.querySelector('[data-i="detail"]');
      if (det) det.addEventListener('change', function () { act({ action: 'detail', item_id: itemId, detail: det.value }, det); });
      row.querySelectorAll('[data-i="mark"]').forEach(function (b) {
        b.addEventListener('click', function () { act({ action: 'mark', item_id: itemId, installed: b.getAttribute('data-on') === '1' }, b); });
      });
      row.querySelectorAll('[data-i="approve"]').forEach(function (b) {
        b.addEventListener('click', async function () {
          var dec = b.getAttribute('data-dec'), note = '';
          if (dec === 'reject') { note = await uiPrompt('למה לא לאשר? (לא חובה)', '', 'לא לאשר'); if (note === null) return; }
          act({ action: 'approve', item_id: itemId, decision: dec, note: note || '' }, b);
        });
      });
      var rm = row.querySelector('[data-i="remove"]');
      if (rm) rm.addEventListener('click', function () { act({ action: 'remove', item_id: itemId }, rm, 'להסיר את ההתקנה מהרשימה?'); });
    });
    var add = body.querySelector('[data-i="custom-add"]');
    if (add) add.addEventListener('click', function () {
      var inp = body.querySelector('[data-i="custom-label"]'), v = (inp.value || '').trim();
      if (v.length < 2) { notice('כתבו מה להתקין.', 'err'); return; }
      act({ action: 'add_custom', label: v }, add);
    });
    var snd = body.querySelector('[data-i="send"]');
    if (snd) snd.addEventListener('click', function () {
      act({ action: 'send' }, snd, 'לשלוח את רשימת ההתקנות של הרכב למתקין בוואטסאפ?');
    });
  }
  function instCtl(it, mark, appr) {
    if (!it) return '';
    var h = '';
    if (appr && it.needs_approval && !it.installed && it.approval_status !== 'approved')
      h += '<button class="btn-ghost small" type="button" data-i="approve" data-dec="approve">אישור</button>';
    if (appr && it.needs_approval && !it.installed && it.approval_status !== 'rejected')
      h += '<button class="btn-icon danger" type="button" data-i="approve" data-dec="reject">לא לאשר</button>';
    if (mark) {
      if (it.installed) h += '<button class="linkish" type="button" data-i="mark" data-on="0">ביטול סימון</button>';
      else if (it.approval_status === 'none' || it.approval_status === 'approved') h += '<button class="btn-ghost small" type="button" data-i="mark" data-on="1">הותקן</button>';
    }
    return h;
  }

  /* ---------- checklist רישוי ומסירה ---------- */
  async function loadChecklist(dealId, body, editable) {
    body.innerHTML = '<div class="empty small">טוען…</div>';
    var r;
    try { r = await YM.api('/deals/checklist', { token: session.token, deal_id: dealId }); }
    catch (err) { body.innerHTML = '<div class="empty small">' + E(err.message) + '</div>'; return; }
    if (r.ok !== true) { body.innerHTML = '<div class="empty small">' + E(r.message_he || 'לא ניתן לטעון.') + '</div>'; return; }
    var h = '';
    var ci = r.customer_items || [];
    if (ci.length) {
      var cpct = r.customer_total ? Math.round(100 * r.customer_done / r.customer_total) : 0;
      h += '<div class="cl-group"><div class="cl-title">מסמכי לקוח' +
        (r.context && r.context.registered_to_private ? ' · רישום על שם פרטי' : ' · רישום על שם החברה') +
        (r.context && r.context.financing_required ? ' · מימון' + (r.context.financing_on_private_name ? ' על שם פרטי' : '') : '') + '</div>' +
        '<div class="cl-progress"><div class="bar"><span style="width:' + cpct + '%"></span></div>' +
        '<div class="txt">' + r.customer_done + ' / ' + r.customer_total + ' אומתו' + (r.customer_docs_completed ? ' · <b>כל מסמכי הלקוח אומתו</b>' : '') +
        (r.invoice_gaps && r.invoice_gaps.length ? ' · חסר לחשבונית: ' + E(r.invoice_gaps.join(', ')) : '') + '</div></div>' +
        ci.map(function (it) { return itemHtml(it, editable); }).join('') + '</div>';
    }
    var vi = r.items || [];
    h += '<div class="cl-group"><div class="cl-title">רישוי ומסירה</div>';
    if (!vi.length) h += '<div class="empty small">' + E(r.message_he || 'אין דרישות.') + '</div>';
    else {
      var pct = r.total ? Math.round(100 * r.done / r.total) : 0;
      h += '<div class="cl-progress"><div class="bar"><span style="width:' + pct + '%"></span></div>' +
        '<div class="txt">' + r.done + ' / ' + r.total + ' אומתו · הרכב: ' + E(r.vehicle_status_he) + (r.licensing_completed ? ' · <b>הרישוי הושלם</b>' : '') + '</div></div>' +
        vi.map(function (it) { return itemHtml(it, editable); }).join('');
    }
    h += '</div>';
    body.innerHTML = h;
    body.querySelectorAll('.cl-item').forEach(function (row) {
      var rid = row.getAttribute('data-id');
      var sel = row.querySelector('.cl-status');
      if (sel) sel.addEventListener('change', function () { setRequirement(dealId, body, editable, { requirement_id: rid, status: sel.value }); });
      var nb = row.querySelector('.cl-note');
      if (nb) nb.addEventListener('click', async function () {
        var cur = row.querySelector('.cl-notes'); var txt = await uiPrompt('הערה לדרישה:', cur ? cur.textContent : '');
        if (txt === null) return;
        setRequirement(dealId, body, editable, { requirement_id: rid, notes: txt });
      });
      var ob = row.querySelector('.cl-open');
      if (ob) ob.addEventListener('click', function () { setRequirement(dealId, body, editable, { requirement_id: rid, open_for_upload: true }); });
    });
  }

  function itemHtml(it, editable) {
    return '<div class="cl-item st-' + E(it.status) + '" data-id="' + E(it.id) + '">' +
      '<div class="cl-main"><div class="cl-label">' + E(it.label_he) + (it.is_open_for_upload ? ' <span class="doc open">פתוח ללקוח</span>' : '') + '</div>' +
        (it.description ? '<div class="cl-desc">' + E(it.description) + '</div>' : '') +
        (it.notes ? '<div class="cl-notes">' + E(it.notes) + '</div>' : '') + '</div>' +
      (editable
        ? '<div class="cl-ctl"><select class="small cl-status">' +
            [['missing','חסר'],['received','התקבל'],['verified','אומת']].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === it.status ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
          '</select><button class="btn-icon cl-note" type="button" title="הערה">✎</button>' +
          (can('open_document_request') && !it.is_open_for_upload && it.key !== 'invoice_details' && it.key !== 'documents_validity' ? '<button class="btn-icon cl-open" type="button" title="לבקש מהלקוח">בקש מהלקוח</button>' : '') + '</div>'
        : '<div class="cl-ctl"><span class="doc">' + E(it.status_he) + '</span></div>') +
    '</div>';
  }

  async function setRequirement(dealId, body, editable, payload) {
    payload.token = session.token;
    var r;
    try { r = await YM.api('/deals/requirement', payload); } catch (err) { r = { ok: false, message_he: err.message }; }
    notice(r.message_he || (r.ok ? 'עודכן.' : 'העדכון נכשל.'), r.ok ? 'ok' : 'err');
    loadChecklist(dealId, body, editable);
    if (r.ok && (r.licensing_completed || r.scope === 'customer')) openCardQuiet();
  }

  // רענון שקט של כותרות העסקאות בכרטיס (ספירת מסמכי לקוח) בלי לסגור את ה-checklist הפתוח
  async function openCardQuiet() {
    var r; try { r = await YM.api('/customers/card', { token: session.token, id: state.cardId }); } catch (e) { return; }
    if (!r || r.ok !== true) return;
    state.card = r;
    (r.deals || []).forEach(function (d) {
      var el = document.querySelector('.deal[data-id="' + d.id + '"] .line');
      if (el && d.customer_docs && d.customer_docs.total) {
        el.innerHTML = el.innerHTML.replace(/ · מסמכי לקוח \d+\/\d+/, '') + ' · מסמכי לקוח ' + d.customer_docs.done + '/' + d.customer_docs.total;
      }
    });
    load(false);
  }

  /* ---------- האיזור האישי של הלקוח (ניהול) ----------
     כל הכללים בשרת (customer_portal_admin): איש מכירות — רק הלקוחות שלו; חסימה מנתקת מיד. */
  var portal = { data: null, customerId: null, msg: null };

  async function loadPortal(customerId) {
    var host = document.getElementById('portal-sect');
    if (!host) return;
    portal.customerId = customerId;
    var r;
    try { r = await YM.api('/customers/portal', { token: session.token, customer_id: customerId, action: 'status' }); }
    catch (err) { host.innerHTML = '<h3>האיזור האישי של הלקוח</h3><div class="empty small">' + E(err.message) + '</div>'; return; }
    if (state.cardId !== customerId) return;
    if (r.ok !== true) {
      if (r.error === 'PERMISSION_DENIED') { host.remove(); return; }
      host.innerHTML = '<h3>האיזור האישי של הלקוח</h3><div class="empty small">' + E(r.message_he || 'לא ניתן לטעון.') + '</div>'; return;
    }
    portal.data = r;
    host.innerHTML = portalHtml(r);
    bindPortal(host, r);
    if (portal.msg) { portalMsg(portal.msg.text, portal.msg.kind); portal.msg = null; }
  }

  function portalHtml(r) {
    var c = r.customer, s = r.sessions || {};
    var state1, cls;
    if (c.disabled_at) { state1 = 'הגישה חסומה' + (c.disabled_by ? ' ע"י ' + E(c.disabled_by) : '') + ' · ' + fmtDT(c.disabled_at) + (c.disabled_reason ? ' · ' + E(c.disabled_reason) : ''); cls = 'off'; }
    else if (!c.can_login) { state1 = 'אין מספר טלפון — הלקוח לא יכול להיכנס. יש להשלים טלפון בעריכת הפרטים.'; cls = 'off'; }
    else if (s.active_now) { state1 = 'מחובר עכשיו'; cls = 'on'; }
    else if (s.last_login) { state1 = 'נכנס לאחרונה ' + fmtDT(s.last_seen || s.last_login) + ' · ' + s.total + ' כניסות'; cls = 'on'; }
    else { state1 = 'עוד לא נכנס לאיזור האישי'; cls = 'idle'; }

    var h = '<h3>האיזור האישי של הלקוח</h3><div class="pt-msg" role="status"></div><div class="pt-box">' +
      '<div class="pt-status ' + cls + '"><span class="dot"></span><span>' + state1 + '</span></div>' +
      '<div class="pt-link"><span class="ltr">' + E(r.portal_url) + '</span> · כניסה עם ' + E(c.phone_he || 'הטלפון של הלקוח') + ' וקוד חד-פעמי</div>';

    // פעולות
    h += '<div class="actions">';
    if (!c.disabled_at && c.can_login) {
      // "שליחת הזמנה בוואטסאפ" — יוצאת מהוואטסאפ של ידידיה מוטורס (תבנית). "שתף הזמנה" — מהוואטסאפ של איש המכירות.
      h += '<button class="btn-primary small" type="button" data-pt="invite-biz" title="ההודעה נשלחת ללקוח מהוואטסאפ של ידידיה מוטורס">שליחת הזמנה בוואטסאפ</button>' +
           '<button class="btn-ghost small" type="button" data-pt="invite-wa" title="פתיחת הוואטסאפ שלך עם הודעה מוכנה ללקוח">שתף הזמנה</button>' +
           '<button class="btn-ghost small" type="button" data-pt="invite-email"' + (c.invoice_email ? '' : ' disabled title="אין ללקוח מייל"') + '>הזמנה במייל</button>';
      (r.end_users || []).forEach(function (u) {
        h += '<button class="btn-ghost small" type="button" data-pt="invite-eu" data-deal="' + E(u.deal_id) + '">הזמנה לנהג בפועל (' + E(u.name) + ')</button>';
      });
    }
    h += '<button class="btn-ghost small" type="button" data-pt="copy">העתקת הקישור</button>';
    if (s.open) h += '<button class="btn-icon" type="button" data-pt="revoke">ניתוק (' + s.open + ')</button>';
    h += c.disabled_at ? '<button class="btn-icon" type="button" data-pt="enable">פתיחת הגישה</button>'
                       : '<button class="btn-icon danger" type="button" data-pt="disable">חסימת גישה</button>';
    h += '</div></div>';

    // עסקאות: התקדמות + עדכונים
    (r.deals || []).forEach(function (d) {
      h += '<div class="pt-deal" data-deal="' + E(d.id) + '"><div class="pt-deal-head"><b>' + E(d.title) + '</b>' +
        (d.waiting_on_customer ? '<span class="pt-flag">ממתין ללקוח: ' + d.waiting_on_customer + ' מסמכים</span>' : '') +
        (d.agreement_pending ? '<span class="pt-flag">הסכם ממתין לחתימה</span>' : '') + '</div>';
      if (d.journey) h += journeyEditorHtml(d);
      if (!d.closed) {
        h += '<form class="pt-post"><textarea rows="2" maxlength="1500" placeholder="עדכון חופשי ללקוח — יופיע באיזור האישי שלו" required></textarea>' +
          '<div class="pt-post-row"><label class="check"><input type="checkbox" name="notify"' + (portal.data.customer.invoice_email ? '' : ' disabled') + '> לשלוח גם במייל' + (portal.data.customer.invoice_email ? '' : ' (אין מייל)') + '</label>' +
          '<button class="btn-primary small" type="submit">פרסום</button></div></form>';
      }
      var ups = d.updates || [];
      if (ups.length) {
        h += '<div class="pt-updates">' + ups.map(function (u) {
          return '<div class="pt-upd' + (u.hidden ? ' hidden-upd' : '') + '"><div class="t">' + fmtDT(u.at) + (u.by ? ' · ' + E(u.by) : '') +
            (u.notified_via === 'email' ? ' · נשלח במייל' : '') + (u.hidden ? ' · מוסתר מהלקוח' : '') + '</div>' +
            '<div class="b">' + E(u.body) + '</div>' +
            '<button class="linkish" type="button" data-upd="' + E(u.id) + '" data-hidden="' + (u.hidden ? '1' : '0') + '">' + (u.hidden ? 'להציג שוב' : 'הסתרה') + '</button></div>';
        }).join('') + '</div>';
      }
      h += '</div>';
    });

    // מה הלקוח העלה
    var ups2 = r.uploads || [];
    if (ups2.length) {
      h += '<div class="pt-sub">מה הלקוח העלה</div><div class="docs">' + ups2.map(function (x) {
        return '<span class="doc">' + (x.url ? '<a href="' + E(x.url) + '" target="_blank" rel="noopener">' + E(x.label) + '</a>' : E(x.label)) + ' · ' + fmtDate(x.at) + '</span>';
      }).join('') + '</div><div class="pt-hint">אחרי בדיקה — לסמן "אומת" ב-checklist של העסקה.</div>';
    }

    // היסטוריה
    var hist = (r.logins || []).map(function (l) { return { at: l.at, txt: 'כניסה' + (l.is_end_user ? ' (נהג בפועל)' : '') + ' · ' + l.device }; })
      .concat((r.invites || []).map(function (i) { return { at: i.at, txt: 'הזמנה ' + (i.channel === 'email' ? 'במייל' : 'בוואטסאפ') + ' ל-' + (i.to || '') + (i.by ? ' · ע"י ' + i.by : '') }; }))
      .sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, 10);
    if (hist.length) {
      h += '<details class="pt-hist"><summary>היסטוריית כניסות והזמנות</summary><div class="timeline">' + hist.map(function (x) {
        return '<div class="tl"><div class="t">' + fmtDT(x.at) + '</div><div>' + E(x.txt) + '</div></div>';
      }).join('') + '</div></details>';
    }
    return h;
  }

  /* ---------- מסלול הלקוח: איש המכירות מעדכן, הלקוח רואה מיד ----------
     תשלום → שיוך → זמן הגעה (אם לא בארץ) → בארץ → התקנות ‖ רישוי → מועד מסירה.
     כל עדכון יוצר הודעה אוטומטית באיזור האישי (ואם סומן — גם מייל). */
  function journeyEditorHtml(d) {
    var j = d.journey, r = j.raw || {}, by = {};
    (j.steps || []).forEach(function (x) { by[x.key] = x; });
    var closed = d.closed;
    var dis = closed ? ' disabled' : '';
    function row(label, state, body) {
      return '<div class="jr-row ' + state + '"><span class="dot"></span><span class="jr-l">' + label + '</span><div class="jr-c">' + body + '</div></div>';
    }
    function sel(cur) {
      return '<select class="small" data-j-status>' + [['', 'לא התחילו'], ['in_progress', 'בתהליך'], ['done', 'הסתיימו']].map(function (o) {
        return '<option value="' + o[0] + '"' + ((cur || '') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select>';
    }
    var h = '<div class="jr-ed"><div class="jr-ed-h">מסלול הלקוח <span>— כל עדכון מופיע ללקוח באיזור האישי</span></div>';

    // 1. תשלום
    h += row('השלמת התשלום', by.payment.state,
      r.payment_completed_at
        ? '<span class="jr-v">הושלם ' + fmtDate(r.payment_completed_at) + '</span><button class="linkish" type="button" data-j="payment" data-done="0"' + dis + '>ביטול הסימון</button>'
        : '<span class="jr-v">' + (r.balance > 0 ? 'יתרה ' + YM.nis(r.balance) : 'לא סומן') + '</span><button class="btn-ghost small" type="button" data-j="payment" data-done="1"' + dis + '>התשלום הושלם</button>');
    // 2. שיוך
    h += row('שיוך הרכב', by.assigned.state, '<span class="jr-v">' + (r.has_vehicle ? 'שויך · ' + E(r.vehicle_status_he || '') : 'לא שויך רכב — משייכים בעריכת העסקה') + '</span>');
    // 3. זמן הגעה (רק לרכב שלא בארץ)
    if (by.transit) {
      h += row('זמן הגעה משוער', by.transit.state, j.in_israel
        ? '<span class="jr-v">' + (r.arrival_eta ? 'היה משוער ל-' + fmtDate(r.arrival_eta) : '—') + '</span>'
        : '<input type="date" class="small" data-j-date value="' + E(r.arrival_eta || '') + '"' + dis + '><button class="btn-ghost small" type="button" data-j="eta"' + dis + '>' + (r.arrival_eta ? 'עדכון' : 'שמירה') + '</button>');
    }
    // 4. בארץ
    h += row('הרכב בארץ', by.arrived.state, j.in_israel
      ? '<span class="jr-v">' + (r.arrived_israel_at ? 'סומן ' + fmtDate(r.arrived_israel_at) : 'לפי סטטוס הרכב במלאי') + '</span>' +
        (r.arrived_israel_at ? '<button class="linkish" type="button" data-j="arrived" data-done="0"' + dis + '>ביטול הסימון</button>' : '')
      : '<button class="btn-ghost small" type="button" data-j="arrived" data-done="1"' + (r.has_vehicle && !closed ? '' : ' disabled') + '>הרכב הגיע לארץ</button>');
    // 5+6. במקביל
    h += row('התקנות', by.install.state, sel(r.install_status) +
      '<input type="text" class="small grow" data-j-note maxlength="300" placeholder="מה מותקן / צפי (מוצג ללקוח)" value="' + E(r.install_note || '') + '"' + dis + '>' +
      '<button class="btn-ghost small" type="button" data-j="install"' + dis + '>שמירה</button>');
    h += row('הוצאת רישיון', by.license.state, sel(r.license_status) +
      (r.licensing_completed ? '<span class="jr-v">צ׳קליסט הרישוי הושלם</span>' : '') +
      '<button class="btn-ghost small" type="button" data-j="license"' + dis + '>שמירה</button>');
    // 7. מסירה
    var dt = r.delivery_at ? toLocalInput(r.delivery_at) : '';
    h += row('מועד מסירה', by.delivery.state,
      '<input type="datetime-local" class="small" data-j-at value="' + E(dt) + '"' + dis + '>' +
      '<input type="text" class="small grow" data-j-place maxlength="200" placeholder="מקום / הערה (מוצג ללקוח)" value="' + E(r.delivery_note || '') + '"' + dis + '>' +
      '<button class="btn-ghost small" type="button" data-j="delivery"' + dis + '>' + (r.delivery_at ? 'עדכון' : 'קביעה') + '</button>' +
      (r.delivery_at ? '<button class="linkish" type="button" data-j="delivery-clear"' + dis + '>ביטול</button>' : ''));

    if (!closed) {
      h += '<div class="jr-opts"><input type="text" class="small grow" data-j-msg maxlength="1000" placeholder="תוספת להודעה ללקוח (לא חובה)">' +
        '<label class="check"><input type="checkbox" data-j-mail' + (portal.data.customer.invoice_email ? '' : ' disabled') + '> גם במייל' +
        (portal.data.customer.invoice_email ? '' : ' (אין מייל)') + '</label></div>';
    }
    return h + '</div>';
  }

  function toLocalInput(iso) {
    var d = new Date(iso), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function bindJourney(ed) {
    var dealId = ed.closest('.pt-deal').getAttribute('data-deal');
    ed.querySelectorAll('[data-j]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var row = b.closest('.jr-row'), step = b.getAttribute('data-j');
        var msg = ed.querySelector('[data-j-msg]'), mail = ed.querySelector('[data-j-mail]');
        var p = { action: 'journey', deal_id: dealId, message: msg ? msg.value.trim() : '', notify: mail && mail.checked ? 'email' : null };
        if (step === 'payment' || step === 'arrived') { p.step = step; p.done = b.getAttribute('data-done') === '1'; }
        else if (step === 'eta') {
          var dv = row.querySelector('[data-j-date]').value;
          if (!dv) { portalMsg('בחרו תאריך הגעה משוער.', 'err'); return; }
          p.step = 'eta'; p.value = dv;
        } else if (step === 'install' || step === 'license') {
          p.step = step; p.status = row.querySelector('[data-j-status]').value || null;
          if (step === 'install') p.note = row.querySelector('[data-j-note]').value;
        } else if (step === 'delivery' || step === 'delivery-clear') {
          var at = step === 'delivery' ? row.querySelector('[data-j-at]').value : '';
          if (step === 'delivery' && !at) { portalMsg('בחרו תאריך ושעה למסירה.', 'err'); return; }
          p.step = 'delivery'; p.at = at ? new Date(at).toISOString() : null;
          p.note = step === 'delivery' ? row.querySelector('[data-j-place]').value : '';
        }
        var res = await portalAction(p, b);
        if (res.ok) loadPortal(portal.customerId);
      });
    });
  }

  async function portalAction(payload, btn) {
    if (btn) btn.disabled = true;
    var r;
    try { r = await YM.api('/customers/portal', Object.assign({ token: session.token, customer_id: portal.customerId }, payload)); }
    catch (err) { r = { ok: false, message_he: err.message }; }
    if (btn) btn.disabled = false;
    var text = r.message_he || (r.ok ? 'בוצע.' : 'הפעולה נכשלה.'), kind = r.ok && !r.email_failed && r.business_sent !== false ? 'ok' : 'err';
    if (r.ok) portal.msg = { text: text, kind: kind };   // יוצג אחרי הרענון
    else portalMsg(text, kind);
    return r;
  }
  function portalMsg(text, kind) {
    var el = document.querySelector('#portal-sect .pt-msg');
    if (!el) { notice(text, kind); return; }
    el.innerHTML = '<div class="banner ' + (kind === 'err' ? '' : 'info') + '">' + E(text) + '</div>';
    if (kind !== 'err') setTimeout(function () { el.innerHTML = ''; }, 6000);
  }

  function bindPortal(host, r) {
    host.querySelectorAll('[data-pt]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var act = b.getAttribute('data-pt'), res;
        if (act === 'invite-biz') {
          if (!await uiConfirm('לשלוח ללקוח הודעה מהוואטסאפ של ידידיה מוטורס עם קישור לאיזור האישי?')) return;
          res = await portalAction({ action: 'invite', channel: 'whatsapp', via: 'business' }, b);
        } else if (act === 'invite-wa' || act === 'invite-eu') {
          // חלון נפתח מיד (בתוך הלחיצה) כדי שהדפדפן לא יחסום אותו; הכתובת נקבעת אחרי תשובת השרת
          var w = window.open('', '_blank');
          res = await portalAction({ action: 'invite', channel: 'whatsapp', end_user_deal_id: b.getAttribute('data-deal') || null }, b);
          if (res.ok && res.wa_phone) {
            var url = 'https://wa.me/' + res.wa_phone + '?text=' + encodeURIComponent(res.wa_text);
            if (w) w.location.href = url; else location.href = url;
          } else if (w) w.close();
        } else if (act === 'invite-email') {
          if (!await uiConfirm('לשלוח ללקוח מייל עם הקישור לאיזור האישי?')) return;
          res = await portalAction({ action: 'invite', channel: 'email' }, b);
        } else if (act === 'copy') {
          try { await navigator.clipboard.writeText(r.portal_url); portalMsg('הקישור הועתק.', 'ok'); } catch (e) { await uiPrompt('העתיקו את הקישור:', r.portal_url); }
          return;
        } else if (act === 'revoke') {
          if (!await uiConfirm('לנתק את הלקוח מהאיזור האישי? הוא יוכל להיכנס שוב עם קוד חדש.')) return;
          res = await portalAction({ action: 'revoke_sessions' }, b);
        } else if (act === 'disable') {
          var reason = await uiPrompt('חסימת הגישה של הלקוח לאיזור האישי. הלקוח ינותק מיד ולא יקבל קוד כניסה.\nסיבה (לא חובה, לא מוצגת ללקוח):', '');
          if (reason === null) return;
          res = await portalAction({ action: 'set_access', enabled: false, reason: reason }, b);
        } else if (act === 'enable') {
          res = await portalAction({ action: 'set_access', enabled: true }, b);
        }
        if (res && res.ok) loadPortal(portal.customerId);
      });
    });
    host.querySelectorAll('.jr-ed').forEach(bindJourney);
    host.querySelectorAll('.pt-post').forEach(function (f) {
      f.addEventListener('submit', async function (e) {
        e.preventDefault();
        var dealId = f.closest('.pt-deal').getAttribute('data-deal'), ta = f.querySelector('textarea');
        var body = ta.value.trim();
        if (body.length < 2) { portalMsg('כתבו את העדכון.', 'err'); return; }
        var res = await portalAction({ action: 'post_update', deal_id: dealId, body: body, notify: f.notify.checked ? 'email' : null }, f.querySelector('button'));
        if (res.ok) loadPortal(portal.customerId);
      });
    });
    host.querySelectorAll('[data-upd]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var hidden = b.getAttribute('data-hidden') === '1';
        var res = await portalAction({ action: 'hide_update', update_id: b.getAttribute('data-upd'), hidden: !hidden }, b);
        if (res.ok) loadPortal(portal.customerId);
      });
    });
  }

  /* ---------- תשלומי לקוח: רישום, אסמכתא, אישור ----------
     כל הכללים בשרת (deal_payments_admin): אסמכתא חובה, מי שרשם לא מאשר לעצמו (חוץ מהנהלת חשבונות),
     והיתרה = חיוב − טרייד-אין − תשלומים מאושרים. */
  var PAY_METHODS = [['bank_transfer', 'העברה בנקאית'], ['check', 'צ׳ק'], ['cash', 'מזומן'], ['credit_card', 'כרטיס אשראי'], ['financing', 'מימון'], ['other', 'אחר']];
  var PAY_PAYERS = [['customer', 'הלקוח'], ['financing_company', 'חברת מימון על שם הלקוח'], ['other', 'משלם אחר']];

  function setPayments(r) {
    state.pay = null;
    if (!r || r.ok !== true) return;
    state.pay = {};
    (r.deals || []).forEach(function (x) { state.pay[x.deal_id] = x; });
  }

  function orderPaySum(o) {
    if (!state.pay) return null;
    var out = { approved: 0, pending: 0, balance: 0 }, n = 0, priced = true;
    (o.deals || []).forEach(function (x) {
      var p = state.pay[x.deal_id];
      if (!p || p.deal_status === 'cancelled') return;
      var s = p.summary || {};
      n++;
      out.approved += Number(s.approved) || 0;
      out.pending += Number(s.pending) || 0;
      if (s.balance == null) priced = false; else out.balance += Number(s.balance);
    });
    if (!n) return null;
    if (!priced) out.balance = null;
    return out;
  }

  function payTile(k, v, cls) {
    return '<div class="pay-tile' + (cls ? ' ' + cls : '') + '"><span class="k">' + E(k) + '</span><span class="v">' + E(v == null ? '—' : YM.nis(v)) + '</span></div>';
  }

  function paymentsHtml(d) {
    var p = state.pay && state.pay[d.id];
    if (!p) return '';
    var s = p.summary || {}, list = p.payments || [], inv = p.final_invoices || [];
    var live = list.filter(function (x) { return x.status === 'pending' || x.status === 'approved'; });
    var h = '<div class="pay" data-deal="' + E(d.id) + '">' +
      '<div class="cl-head"><span>מה הלקוח שילם' + (s.payment_completed_at ? ' · התשלום הושלם ' + fmtDate(s.payment_completed_at) : '') + '</span>' +
        (p.can_record ? '<button class="btn-icon primary pay-add" type="button">+ רישום תשלום</button>' : '') + '</div>' +
      '<div class="pay-tiles">' +
        payTile('לחיוב על הרכב', s.charge) +
        (Number(s.trade_in_credit) ? payTile('זיכוי טרייד-אין', s.trade_in_credit) : '') +
        payTile('שולם ואושר', s.approved, 'ok') +
        (Number(s.pending) ? payTile('ממתין לאישור', s.pending, 'warn') : '') +
        payTile('יתרה על הרכב', s.balance, s.balance != null && Number(s.balance) <= 0 ? 'ok strong' : 'warn strong') +
      '</div>';
    if (!s.priced) h += '<div class="terms-note">לרכב עוד אין מחיר מכירה — היתרה תחושב אחרי שיוזנו התנאים.</div>';
    var cr = p.customer_credit || {};
    if (Number(cr.total) > 0 && d.deal_status !== 'cancelled') {
      h += '<div class="pay-credit"><div><b>ללקוח יתרת זכות של ' + E(YM.nis(cr.total)) + '</b>' +
        '<span class="s">מתשלומים על ' + E((cr.payments || []).map(function (x) { return x.from_title; }).filter(function (x, i, a2) { return a2.indexOf(x) === i; }).join(', ')) + ' שהוסר מהעסקה</span></div>' +
        (p.can_apply_credit ? '<button class="btn-icon primary pay-credit-apply" type="button">זקיפת היתרה לרכב הזה</button>' : '') + '</div>';
    }
    if (d.deal_status === 'cancelled' && Number(s.approved) > 0) {
      h += '<div class="pay-credit"><div><b>יתרת זכות ללקוח: ' + E(YM.nis(s.approved)) + '</b>' +
        '<span class="s">הרכב הוסר מהעסקה. התשלומים נשארים לזכות הלקוח עד שייבחר רכב חדש, ואז אפשר לזקוף אותם אליו.</span></div></div>';
    }

    if (!list.length) {
      h += '<div class="empty small">עוד לא נרשם תשלום על הרכב הזה.</div>';
    } else {
      h += '<div class="pay-list">' + list.map(function (x) {
        var flags = ((x.proof_check || {}).flags || []).filter(function (f) { return f.code !== 'NO_SCAN'; });
        var who = x.status === 'approved' ? 'אושר ע"י ' + E(x.decided_by_name || '') + ' · ' + fmtDT(x.decided_at)
          : x.status === 'rejected' ? 'נדחה ע"י ' + E(x.decided_by_name || '') + (x.decision_note ? ': ' + E(x.decision_note) : '')
          : x.status === 'cancelled' ? 'בוטל ע"י ' + E(x.cancelled_by_name || '') + (x.cancel_note ? ': ' + E(x.cancel_note) : '')
          : (x.self_recorded && !x.can_decide ? 'ממתין לאישור של מישהו אחר' : 'ממתין לאישור');
        return '<div class="pay-row st-' + E(x.status) + '" data-pay="' + E(x.id) + '">' +
          '<div class="pay-main">' +
            '<div class="t"><span class="pay-amt">' + E(YM.nis(x.amount)) + '</span> · ' + E(x.method_he) + ' · ' + fmtDate(x.paid_on) +
              ' <span class="pay-st st-' + E(x.status) + '">' + E(x.status_he) + '</span></div>' +
            '<div class="s">' + E(x.payer_type_he || '') + (x.payer_name ? ': ' + E(x.payer_name) : '') +
              (x.reference ? ' · אסמכתא ' + E(x.reference) : '') + (x.note ? ' · ' + E(x.note) : '') + '</div>' +
            (x.moved_from_title ? '<div class="s">נזקף מיתרת זכות — שולם במקור על ' + E(x.moved_from_title) + (x.moved_by_name ? ' · העביר ' + E(x.moved_by_name) + ' · ' + fmtDT(x.moved_at) : '') + '</div>' : '') +
            '<div class="s">נרשם ע"י ' + E(x.recorded_by_name || '') + ' · ' + fmtDT(x.recorded_at) + ' · ' + who + '</div>' +
            (flags.length ? '<div class="pay-flags">' + flags.map(function (f) { return '<span>' + E(f.he) + '</span>'; }).join('') + '</div>' : '') +
          '</div>' +
          '<div class="pay-ctl">' +
            (x.proof_url ? '<a class="btn-icon" href="' + E(x.proof_url) + '" target="_blank" rel="noopener">אסמכתא</a>' : '') +
            (x.can_decide ? '<button class="btn-icon primary pay-ok" type="button">אישור</button><button class="btn-icon pay-no" type="button">דחייה</button>' : '') +
            (x.can_cancel ? '<button class="btn-icon danger pay-cancel" type="button">ביטול</button>' : '') +
          '</div></div>';
      }).join('') + '</div>';
      if (live.length !== list.length) h += '<div class="terms-note">תשלומים שנדחו או בוטלו נשארים ברשימה לתיעוד ולא נספרים ביתרה.</div>';
    }

    h += '<div class="pay-inv"><span class="k">חשבונית סופית</span>' +
      (inv.length ? inv.map(function (x) {
        return '<a class="doc" href="' + E(x.url || '#') + '" target="_blank" rel="noopener">חשבונית · ' + fmtDate(x.uploaded_at) + (x.uploaded_by_name ? ' · ' + E(x.uploaded_by_name) : '') + '</a>';
      }).join('') : '<span class="s">עוד לא הועלתה</span>') +
      (p.can_upload_invoice ? '<button class="btn-icon pay-inv-up" type="button">העלאת חשבונית</button>' : '') + '</div>';
    return h + '</div>';
  }

  async function payCall(payload) {
    payload.token = session.token;
    var r;
    try { r = await YM.api('/payments/action', payload); } catch (err) { r = { ok: false, message_he: err.message }; }
    notice(r.message_he || (r.ok ? 'עודכן.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) { openCard(state.cardId); load(false); }
    return r;
  }

  function bindPayments(el, dealId) {
    var box = el.querySelector('.pay');
    if (!box) return;
    var add = box.querySelector('.pay-add');
    if (add) add.addEventListener('click', function () { startPayment(dealId); });
    var crBtn = box.querySelector('.pay-credit-apply');
    if (crBtn) crBtn.addEventListener('click', async function () {
      var cr = ((state.pay && state.pay[dealId]) || {}).customer_credit || {};
      if (!await uiConfirm('לזקוף את יתרת הזכות של הלקוח (' + YM.nis(cr.total) + ') לרכב הזה? הסכום ירד מהיתרה של הרכב.', 'זקיפת היתרה')) return;
      crBtn.disabled = true;
      payCall({ action: 'apply_credit', deal_id: dealId });
    });
    var invUp = box.querySelector('.pay-inv-up');
    if (invUp) invUp.addEventListener('click', function () {
      pickFile({ scope: 'deal', target_id: dealId, document_id: null, doc_type: 'final_invoice' });
    });
    box.querySelectorAll('.pay-row').forEach(function (row) {
      var pid = row.getAttribute('data-pay');
      var ok = row.querySelector('.pay-ok');
      if (ok) ok.addEventListener('click', async function () {
        if (!await uiConfirm('לאשר שהתשלום התקבל? הסכום ירד מהיתרה של הרכב.', 'אישור התשלום')) return;
        ok.disabled = true;
        payCall({ action: 'decide', payment_id: pid, decision: 'approve' });
      });
      var no = row.querySelector('.pay-no');
      if (no) no.addEventListener('click', async function () {
        var why = await uiPrompt('סיבת הדחייה (חובה):', '', 'דחיית התשלום');
        if (why === null || !String(why).trim()) return;
        payCall({ action: 'decide', payment_id: pid, decision: 'reject', note: why });
      });
      var cn = row.querySelector('.pay-cancel');
      if (cn) cn.addEventListener('click', async function () {
        var approved = row.classList.contains('st-approved');
        var why = await uiPrompt(approved ? 'ביטול תשלום שכבר אושר — הסכום יחזור ליתרה של הרכב.\nסיבת הביטול (חובה):' : 'לבטל את רישום התשלום?\nסיבה (לא חובה):', '', 'ביטול התשלום');
        if (why === null || (approved && !String(why).trim())) return;
        payCall({ action: 'cancel', payment_id: pid, note: why });
      });
    });
  }

  /* רישום תשלום: קודם האסמכתא (חובה), אחריה סריקה שממלאת את השדות, ואז בדיקה ואישור */
  function startPayment(dealId) {
    var inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.pdf,.jpg,.jpeg,.png,.heic,.webp'; inp.hidden = true;
    document.body.appendChild(inp);
    inp.addEventListener('change', async function () {
      var f = inp.files && inp.files[0];
      inp.remove();
      if (!f) return;
      if (f.size > 15 * 1024 * 1024) { notice('הקובץ גדול מדי (עד 15MB).', 'err'); return; }
      notice('מעלה את האסמכתא "' + f.name + '"…', 'info');
      var fd = new FormData();
      fd.append('token', session.token); fd.append('scope', 'deal'); fd.append('target_id', dealId);
      fd.append('doc_type', 'payment_proof'); fd.append('file', f, f.name);
      var up;
      try {
        var resp = await fetch(YM.API_BASE + '/documents/upload', { method: 'POST', body: fd });
        up = await resp.json().catch(function () { return { ok: false, message_he: 'תשובה לא תקינה מהשרת.' }; });
      } catch (err) { up = { ok: false, message_he: 'אין תקשורת עם השרת.' }; }
      var docId = up && up.ok && up.document && up.document.id;
      if (!docId) { notice((up && up.message_he) || 'העלאת האסמכתא נכשלה.', 'err'); return; }
      notice('האסמכתא הועלתה. סורקים אותה כדי למלא את הפרטים…', 'info');
      var sc;
      try { sc = await YM.api('/payments/scan', { token: session.token, document_id: docId }); } catch (err) { sc = { ok: false }; }
      notice('');
      paymentDialog(dealId, docId, sc && sc.ok ? sc.scan : null, up.document.drive_url || null);
    });
    inp.click();
  }

  function paymentDialog(dealId, docId, scan, proofUrl) {
    var p = (state.pay && state.pay[dealId]) || {}, s = p.summary || {};
    scan = scan && scan.status === 'done' ? scan : null;
    var today = new Date(); today = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    var method = (scan && scan.method) || 'bank_transfer';
    var payer = method === 'financing' ? 'financing_company' : 'customer';
    var opt = function (list, cur) {
      return list.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === cur ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
    };
    var wrap = document.createElement('div');
    wrap.className = 'modal ui-dialog pay-dialog';
    wrap.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true"><form class="form" novalidate>' +
      '<h2>רישום תשלום</h2>' +
      '<div class="sub">' + E(p.title || '') + (s.balance != null ? ' · יתרה על הרכב ' + E(YM.nis(s.balance)) : '') + '</div>' +
      '<div class="banner info pay-scan">' + (scan
        ? 'הפרטים מולאו מסריקת האסמכתא. בדקו שהם נכונים ותקנו אם צריך.'
        : 'לא הצלחנו לקרוא את האסמכתא אוטומטית — מלאו את הפרטים ידנית.') +
        (proofUrl ? ' <a href="' + E(proofUrl) + '" target="_blank" rel="noopener">פתיחת האסמכתא</a>' : '') + '</div>' +
      (scan && (scan.beneficiary_name || scan.bank) ? '<div class="hint">באסמכתא: ' +
        E([scan.beneficiary_name ? 'מוטב ' + scan.beneficiary_name : null, scan.beneficiary_account ? 'חשבון ' + scan.beneficiary_account : null, scan.bank].filter(Boolean).join(' · ')) + '</div>' : '') +
      '<div class="grid2">' +
        '<div class="field"><label for="py-amount">סכום (₪)</label><input id="py-amount" inputmode="decimal" dir="ltr" autocomplete="off" value="' + E(scan && scan.amount != null ? scan.amount : '') + '"></div>' +
        '<div class="field"><label for="py-date">תאריך התשלום</label><input id="py-date" type="date" dir="ltr" max="' + today + '" value="' + E((scan && scan.paid_on) || today) + '"></div>' +
        '<div class="field"><label for="py-method">אמצעי תשלום</label><select id="py-method">' + opt(PAY_METHODS, method) + '</select></div>' +
        '<div class="field"><label for="py-ref">אסמכתא / מספר צ׳ק</label><input id="py-ref" dir="ltr" autocomplete="off" value="' + E((scan && scan.reference) || '') + '"></div>' +
        '<div class="field"><label for="py-payer-type">מי שילם</label><select id="py-payer-type">' + opt(PAY_PAYERS, payer) + '</select></div>' +
        '<div class="field"><label for="py-payer">שם המשלם</label><input id="py-payer" autocomplete="off" value="' + E((scan && scan.payer_name) || '') + '"></div>' +
      '</div>' +
      '<div class="field"><label for="py-note">הערה (לא חובה)</label><input id="py-note" autocomplete="off"></div>' +
      '<div class="modal-actions">' +
        (p.can_confirm ? '<button class="btn-primary" type="submit" data-confirm="1">אישור קבלת התשלום</button>' : '') +
        '<button class="' + (p.can_confirm ? 'btn-ghost' : 'btn-primary') + '" type="submit" data-confirm="0">' + (p.can_confirm ? 'שמירה כממתין לאישור' : 'רישום התשלום') + '</button>' +
        '<button class="btn-ghost ui-cancel" type="button">ביטול</button></div>' +
      (p.can_confirm ? '' : '<div class="hint">התשלום יירשם כממתין — מנהל או הנהלת חשבונות מאשרים אותו, ורק אז הוא יורד מהיתרה.</div>') +
      '</form></div>';
    document.body.appendChild(wrap);
    var q = function (id) { return wrap.querySelector(id); };
    var done = function () { document.removeEventListener('keydown', onKey, true); wrap.remove(); };
    var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } };
    var cancel = function () {
      done();
      notice('הרישום בוטל. האסמכתא שהועלתה נשארה בתיק העסקה ולא נספרה כתשלום.', 'info');
    };
    document.addEventListener('keydown', onKey, true);
    q('.ui-cancel').addEventListener('click', cancel);
    q('#py-method').addEventListener('change', function () {
      if (q('#py-method').value === 'financing') q('#py-payer-type').value = 'financing_company';
    });
    var confirmFlag = false;
    wrap.querySelectorAll('button[type=submit]').forEach(function (b) {
      b.addEventListener('click', function () { confirmFlag = b.getAttribute('data-confirm') === '1'; });
    });
    q('form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var amount = String(q('#py-amount').value).replace(/[^0-9.]/g, '');
      if (!amount || !(Number(amount) > 0)) { notice('חסר סכום תקין.', 'err'); q('#py-amount').focus(); return; }
      if (!q('#py-date').value) { notice('חסר תאריך התשלום.', 'err'); return; }
      if (q('#py-method').value === 'check' && !q('#py-ref').value.trim()) { notice('לצ׳ק חובה להזין מספר צ׳ק.', 'err'); q('#py-ref').focus(); return; }
      wrap.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
      var r = await payCall({ action: 'record', deal_id: dealId, proof_document_id: docId, confirm: confirmFlag,
        amount: amount, paid_on: q('#py-date').value, method: q('#py-method').value, reference: q('#py-ref').value.trim(),
        payer_type: q('#py-payer-type').value, payer_name: q('#py-payer').value.trim(), note: q('#py-note').value.trim() });
      if (r && r.ok) {
        done();
        var fl = ((r.proof_check || {}).flags || []).filter(function (f) { return f.code !== 'NO_SCAN'; });
        if (fl.length) notice((r.message_he || '') + ' שימו לב: ' + fl.map(function (f) { return f.he; }).join(' · '), 'info');
      } else {
        wrap.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
      }
    });
    setTimeout(function () { q('#py-amount').focus(); }, 30);
  }

  /* ---------- הסרת רכב מעסקה ----------
     סיבה חובה. בלי תשלומים — מוסר מיד. עם תשלום חלקי או מלא — בקשה שמנהל מאשר. אחרי שהרישוי התחיל — חסום. */
  var REMOVE_REASONS = [['customer_changed_mind', 'הלקוח לא רוצה את הרכב'], ['not_paid', 'הלקוח לא שילם'], ['price', 'מחיר'],
    ['color', 'צבע'], ['model', 'דגם'], ['year', 'שנתון'], ['other', 'סיבה אחרת']];

  /* כמה רכבים פעילים נוספים יש בהזמנה של העסקה הזו (מתמלא בזמן ציור ההזמנה) */
  function siblingsActive(dealId) { return (state.siblings && state.siblings[dealId]) || 0; }

  function removalState(d) {
    var p = state.pay && state.pay[d.id];
    return (p && p.removal) || {};
  }

  function removalHtml(d) {
    var r = removalState(d);
    // הסרת שיוך שבה העסקה נשארה פתוחה — מציגים מה היה הרכב הקודם
    if (d.deal_status !== 'cancelled' && r.mode === 'unassign' && (r.decision === 'direct' || r.decision === 'approved') && r.removed_vehicle) {
      return '<div class="rm-note">' + (r.has_vehicle ? 'רכב קודם הוסר מהעסקה: ' : 'הרכב הוסר מהעסקה: ') + E(r.removed_vehicle) + ' · ' + E(r.reason_he || '') + (r.reason ? ': ' + E(r.reason) : '') +
        (r.decided_by_name ? ' · ' + E(r.decided_by_name) + ' · ' + fmtDT(r.decided_at) : '') +
        (!r.has_vehicle ? '<span class="warn-txt"> · העסקה פתוחה — לשייך רכב אחר ב"שיוך רכב" ולקבוע לו מחיר</span>' : '') + '</div>';
    }
    if (d.deal_status === 'cancelled' && r.decision && r.decision !== 'rejected') {
      return '<div class="rm-note">הרכב הוסר מהעסקה' + (r.removed_vehicle ? ' (' + E(r.removed_vehicle) + ')' : '') + ' · ' + E(r.reason_he || '') + (r.reason ? ': ' + E(r.reason) : '') +
        (r.decided_by_name ? ' · ' + E(r.decided_by_name) + ' · ' + fmtDT(r.decided_at) : '') +
        (Number(r.removed_paid_amount) ? '<span class="warn-txt"> · נרשמו עליו תשלומים מאושרים בסך ' + E(YM.nis(r.removed_paid_amount)) + ' — נשארו כיתרת זכות ללקוח</span>' : '') + '</div>';
    }
    if (!r.pending) {
      return r.decision === 'rejected' && d.deal_status !== 'cancelled'
        ? '<div class="rm-note">בקשת הסרה נדחתה ע"י ' + E(r.decided_by_name || '') + (r.decision_note ? ': ' + E(r.decision_note) : '') + '</div>' : '';
    }
    return '<div class="rm-req"><div><b>ממתין לאישור מנהל: ' + (r.mode === 'cancel' ? 'ביטול העסקה והסרת הרכב' : 'הסרת הרכב מהעסקה (העסקה נשארת פתוחה)') + '</b>' +
      '<span class="s">' + E(r.reason_he || '') + (r.reason ? ': ' + E(r.reason) : '') + ' · ביקש ' + E(r.requested_by_name || '') + ' · ' + fmtDT(r.requested_at) + '</span></div>' +
      '<div class="rm-acts">' +
        (r.can_approve ? '<button class="btn-icon primary rm-ok" type="button">אישור ההסרה</button><button class="btn-icon rm-no" type="button">דחייה</button>' : '') +
        (r.requested_by_me || r.can_approve ? '<button class="btn-icon rm-back" type="button">ביטול הבקשה</button>' : '') +
      '</div></div>';
  }

  async function removalCall(payload) {
    payload.token = session.token;
    var r;
    try { r = await YM.api('/deals/remove-vehicle', payload); } catch (err) { r = { ok: false, message_he: err.message }; }
    if (r.error !== 'CONFIRM_PAYMENTS') notice(r.message_he || (r.ok ? 'עודכן.' : 'הפעולה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) { openCard(state.cardId); load(false); }
    return r;
  }

  function bindRemoval(el, dealId) {
    var btn = el.querySelector('.deal-remove');
    if (btn) btn.addEventListener('click', function () {
      if (btn.getAttribute('data-blocked')) { notice('הרישוי של הרכב כבר התחיל — אי אפשר להסיר אותו מהעסקה.', 'err'); return; }
      removalDialog(dealId);
    });
    var line = el.querySelector('.deal-remove-line');
    if (line) line.addEventListener('click', function () { removalDialog(dealId, 'cancel'); });
    var ok = el.querySelector('.rm-ok');
    if (ok) ok.addEventListener('click', async function () {
      var pp = (state.pay && state.pay[dealId]) || {}, s = pp.summary || {}, cancelMode = (pp.removal || {}).mode === 'cancel';
      if (!await uiConfirm((cancelMode ? 'לאשר את ביטול העסקה והסרת הרכב?' : 'לאשר את הסרת הרכב מהעסקה? העסקה תישאר פתוחה לרכב אחר.') +
        (cancelMode
          ? (Number(s.approved) ? '\nעל הרכב נרשמו תשלומים מאושרים בסך ' + YM.nis(s.approved) + ' — הם יישארו כיתרת זכות ללקוח עד שייבחר רכב חדש.' : '') +
            (Number(s.pending) ? '\nתשלומים שממתינים לאישור (' + YM.nis(s.pending) + ') יבוטלו.' : '')
          : (Number(s.approved) + Number(s.pending || 0) ? '\nהתשלומים שנרשמו נשארים בעסקה ויקוזזו מהרכב החדש. המחיר וההנחה יאופסו.' : '')), 'אישור ההסרה', true)) return;
      removalCall({ action: 'decide', deal_id: dealId, decision: 'approve' });
    });
    var no = el.querySelector('.rm-no');
    if (no) no.addEventListener('click', async function () {
      var why = await uiPrompt('סיבת הדחייה (חובה):', '', 'דחיית הבקשה');
      if (why === null || !String(why).trim()) return;
      removalCall({ action: 'decide', deal_id: dealId, decision: 'reject', note: why });
    });
    var back = el.querySelector('.rm-back');
    if (back) back.addEventListener('click', function () { removalCall({ action: 'withdraw', deal_id: dealId }); });
  }

  function removalDialog(dealId, startMode) {
    function rmOpt(val, title, lines) {
      return '<label class="radio rm-opt"><input type="radio" name="rm-mode" value="' + val + '"' + (mode === val ? ' checked' : '') + '>' +
        '<span><b>' + title + '</b><ul>' + lines.map(function (x) { return '<li>' + E(x) + '</li>'; }).join('') + '</ul></span></label>';
    }
    var p = (state.pay && state.pay[dealId]) || {}, s = p.summary || {}, r = p.removal || {};
    // בהזמנה עם עוד רכבים, "הסרה" = השורה יורדת מההזמנה (שאר הרכבים לא נפגעים). להחליף רכב — בבחירה מפורשת.
    var multi = siblingsActive(dealId) > 0, empty = r.has_vehicle === false;
    var mode = startMode === 'cancel' || empty || multi ? 'cancel' : 'unassign';
    var paid = (Number(s.approved) || 0) + (Number(s.pending) || 0);
    var wrap = document.createElement('div');
    wrap.className = 'modal ui-dialog pay-dialog';
    wrap.innerHTML = '<div class="modal-box" role="dialog" aria-modal="true"><form class="form" novalidate>' +
      '<h2>' + (empty && multi ? 'הסרת השורה מההזמנה' : multi ? 'הסרת הרכב מההזמנה' : 'הסרת הרכב מהעסקה') + '</h2><div class="sub">' + E(p.title || '') + '</div>' +
      (!empty ? '<div class="field"><label>' + (multi ? 'מה קורה עם השורה של הרכב?' : 'מה קורה עם העסקה?') + '</label>' +
        (multi ? rmOpt('cancel', 'להסיר את הרכב מההזמנה', [
                   'הלשונית של הרכב יורדת מההזמנה; שאר הרכבים בהזמנה לא משתנים',
                   'הרכב חוזר למלאי',
                   paid ? 'תשלומים מאושרים עוברים ליתרת זכות של הלקוח; ממתינים מבוטלים' : 'הסיבה ומי הסיר נשמרים ב"רכבים שהוסרו" בתחתית ההזמנה']) +
                 rmOpt('unassign', 'להחליף ברכב אחר', [
                   'הלשונית נשארת בהזמנה כ"ללא רכב" עד ששייכים לה רכב חדש',
                   'הרכב חוזר למלאי; המחיר וההנחה מתאפסים ונקבעים לרכב החדש',
                   paid ? 'התשלומים נשארים בשורה ויקוזזו מהרכב החדש' : 'אפשר להוריד את השורה הריקה אחר כך בכפתור "הסרת השורה מההזמנה"'])
               : rmOpt('unassign', 'להחליף ברכב אחר', [
                   'העסקה נשארת פתוחה בלי רכב, עד ששייכים לה רכב חדש',
                   'הרכב חוזר למלאי; המחיר וההנחה מתאפסים ונקבעים לרכב החדש',
                   paid ? 'התשלומים נשארים בעסקה ויקוזזו מהרכב החדש' : 'פרטי הלקוח, המסמכים והרישום נשארים']) +
                 rmOpt('cancel', 'לבטל את העסקה', [
                   'העסקה מסומנת "בוטלה" והרכב חוזר למלאי',
                   paid ? 'תשלומים מאושרים עוברים ליתרת זכות של הלקוח; ממתינים מבוטלים' : 'כדי למכור ללקוח רכב אחר פותחים עסקה חדשה'])) + '</div>' : '') +
      '<div class="rm-explain"></div>' +
      '<div class="field"><label for="rm-code">סיבת ההסרה</label><select id="rm-code"><option value="">בחירת סיבה…</option>' +
        REMOVE_REASONS.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label for="rm-text">פירוט</label><input id="rm-text" autocomplete="off" placeholder="למשל: הלקוח מעדיף את הדגם בצבע שחור"></div>' +
      '<div class="modal-actions"><button class="btn-primary danger rm-submit" type="submit"></button>' +
      '<button class="btn-ghost ui-cancel" type="button">ביטול</button></div></form></div>';
    document.body.appendChild(wrap);
    var done = function () { document.removeEventListener('keydown', onKey, true); wrap.remove(); };
    var onKey = function (e) { if (e.key === 'Escape') { e.stopPropagation(); done(); } };
    document.addEventListener('keydown', onKey, true);
    wrap.querySelector('.ui-cancel').addEventListener('click', done);
    function explain() {
      var m = wrap.querySelector('input[name="rm-mode"]:checked');
      mode = m ? m.value : mode;
      var txt;
      if (!paid) txt = '<div class="hint">' + (empty ? 'השורה תרד מההזמנה. שאר הרכבים בהזמנה לא משתנים.' :
        'על הרכב לא רשום תשלום — הוא יוסר מיד ויחזור למלאי.' +
        (mode === 'unassign' ? (multi ? ' השורה נשארת בהזמנה בלי רכב, ואפשר לשייך לה רכב אחר ולקבוע לו מחיר.' : ' העסקה נשארת פתוחה, ואפשר לשייך לה רכב אחר ולקבוע לו מחיר.')
                             : (multi ? ' השורה תרד מההזמנה; שאר הרכבים לא משתנים.' : ' העסקה תבוטל.'))) + '</div>';
      else txt = '<div class="banner">על הרכב רשומים תשלומים: ' + E(YM.nis(Number(s.approved) || 0)) + ' מאושרים' +
        (Number(s.pending) ? ' ו-' + E(YM.nis(s.pending)) + ' ממתינים לאישור' : '') + '. ' +
        (mode === 'unassign'
          ? 'התשלומים נשארים בעסקה ויקוזזו מהרכב החדש. המחיר וההנחה של הרכב הזה יאופסו.'
          : (multi ? 'הסרת השורה מבטלת את הממתינים; ' : 'ביטול העסקה מבטל את הממתינים; ') + 'המאושרים יישארו כיתרת זכות ללקוח עד שייבחר רכב חדש.') +
        (r.can_approve ? '' : ' ההסרה תישלח לאישור מנהל, והרכב יישאר בעסקה עד שיאשר.') + '</div>';
      wrap.querySelector('.rm-explain').innerHTML = txt;
      wrap.querySelector('.rm-submit').textContent = paid && !r.can_approve ? 'שליחה לאישור מנהל' : (mode === 'cancel' ? (empty && multi ? 'הסרת השורה' : multi ? 'הסרת הרכב מההזמנה' : 'ביטול העסקה') : 'הסרת הרכב');
    }
    // שורה ריקה — הסיבה בדרך כלל זו שבגללה הרכב הוסר ממנה
    if (empty && r.reason_code) wrap.querySelector('#rm-code').value = r.reason_code;
    if (empty && r.reason) wrap.querySelector('#rm-text').value = r.reason;
    wrap.querySelectorAll('input[name="rm-mode"]').forEach(function (x) { x.addEventListener('change', explain); });
    explain();
    wrap.querySelector('form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var code = wrap.querySelector('#rm-code').value, text = wrap.querySelector('#rm-text').value.trim();
      if (!code) { notice('חובה לבחור סיבה להסרת הרכב.', 'err'); return; }
      if (code === 'other' && !text) { notice('בסיבה אחרת — חובה לפרט.', 'err'); return; }
      wrap.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
      var res = await removalCall({ action: 'request', deal_id: dealId, reason_code: code, reason: text, mode: mode, confirm: !!(paid && r.can_approve) });
      if (res && res.ok) done(); else wrap.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
    });
  }

  /* ---------- העלאת קבצים ל-Drive ---------- */
  var fileInput = document.getElementById('file-input');
  var pendingUpload = null;
  function pickFile(ctx) { pendingUpload = ctx; fileInput.value = ''; fileInput.click(); }
  fileInput.addEventListener('change', async function () {
    var f = fileInput.files && fileInput.files[0];
    if (!f || !pendingUpload) return;
    if (f.size > 15 * 1024 * 1024) { notice('הקובץ גדול מדי (עד 15MB).', 'err'); return; }
    notice('מעלה את "' + f.name + '"…', 'info');
    var fd = new FormData();
    fd.append('token', session.token);
    fd.append('scope', pendingUpload.scope);
    fd.append('target_id', pendingUpload.target_id);
    if (pendingUpload.document_id) fd.append('document_id', pendingUpload.document_id);
    fd.append('doc_type', pendingUpload.doc_type);
    fd.append('file', f, f.name);
    var r;
    try {
      var resp = await fetch(YM.API_BASE + '/documents/upload', { method: 'POST', body: fd });
      r = await resp.json().catch(function () { return { ok: false, message_he: 'תשובה לא תקינה מהשרת.' }; });
    } catch (err) { r = { ok: false, message_he: 'אין תקשורת עם השרת.' }; }
    notice(r.message_he || (r.ok ? 'הועלה.' : 'ההעלאה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) {
      var knownChecks = ((state.card && state.card.id_checks) || []).map(function (k) { return k.id; });
      openCard(state.cardId); load(false);
      if (pendingUpload.scope === 'customer' || pendingUpload.scope === 'deal') {
        notice('המסמך הועלה. סורקים אותו ומשווים ללקוח, לעסקה ולהזמנה — התוצאה תופיע בעוד כמה שניות.', 'ok');
        watchIdChecks(state.cardId, knownChecks);
      }
    }
    pendingUpload = null;
  });

  /* ---------- חלונות ---------- */
  function show(id) { document.getElementById(id).hidden = false; }
  function hide(id) { document.getElementById(id).hidden = true; }
  document.querySelectorAll('[data-close]').forEach(function (b) {
    b.addEventListener('click', function () { hide(b.getAttribute('data-close')); });
  });
  document.querySelectorAll('.modal').forEach(function (m) {
    m.addEventListener('click', function (e) { if (e.target === m) m.hidden = true; });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') document.querySelectorAll('.modal').forEach(function (m) { m.hidden = true; });
  });

  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + d.getFullYear();
  }
  function fmtDT(iso) { return iso ? fmtDate(iso) + ' ' + YM.hhmm(new Date(iso)) : '—'; }

  var searchTimer;
  document.getElementById('search').addEventListener('input', function (e) {
    clearTimeout(searchTimer);
    var v = e.target.value.trim();
    searchTimer = setTimeout(function () { state.q = v; load(false); }, 280);
  });
  document.getElementById('signout').addEventListener('click', function () { YM.logout(); });
})();
