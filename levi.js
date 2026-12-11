/* ============================================================
   ידידיה מוטורס — מחירון לוי יצחק לפי קוד דגם
   מנהל הרכש מזין פעם בחודש מחיר לכל קוד דגם ושנה (מהמנוי של לוי יצחק).
   השרת (levi_prices_admin) משתיל את המחיר בכל רכב פעיל עם אותו קוד ושנה.
   כולם רואים; רק מי שיש לו set_vehicle_price עורך — נאכף בשרת.
   ============================================================ */
(function () {
  'use strict';

  var E = YM.escapeHtml;
  var session = YM.getSession();
  if (!session) return;
  var data = null;

  var btn = document.getElementById('levi-open');
  var modal = document.getElementById('levi-modal');
  if (!btn || !modal) return;
  btn.hidden = false;
  btn.addEventListener('click', open);
  modal.querySelectorAll('[data-close="levi-modal"]').forEach(function (b) {
    b.addEventListener('click', function () { modal.hidden = true; });
  });

  function msg(text, kind) {
    var el = document.getElementById('levi-msg');
    el.innerHTML = text ? '<div class="banner ' + (kind === 'err' ? '' : 'info') + '">' + E(text) + '</div>' : '';
  }

  async function open() {
    modal.hidden = false;
    msg('');
    document.getElementById('levi-body').innerHTML = '<div class="empty">טוען…</div>';
    await load();
  }

  async function call(body) {
    var r;
    try { r = await YM.api('/levi/prices', Object.assign({ token: session.token }, body)); }
    catch (err) { r = { ok: false, message_he: err.message }; }
    return r || { ok: false };
  }

  async function load() {
    var r = await call({ action: 'list' });
    if (r.ok !== true) {
      document.getElementById('levi-body').innerHTML = '<div class="empty">' + E(r.message_he || 'לא ניתן לטעון את המחירון.') + '</div>';
      return;
    }
    data = r;
    render();
  }

  function fmtMonth(m) {
    if (!m) return '';
    var p = String(m).split('-');
    return p.length === 2 ? p[1] + '/' + p[0] : m;
  }

  function render() {
    var years = (data.years || []).slice(0, 3);   // שלוש שנות הדגם האחרונות
    var codes = data.codes || [];
    var stale = 0, missing = 0;
    codes.forEach(function (c) {
      if (!c.active_vehicles) return;
      (c.years_in_stock || []).forEach(function (y) {
        var p = (c.prices || {})[String(y)];
        if (!p) missing++; else if (p.stale) stale++;
      });
    });

    var h = '<p class="levi-sub">החודש: ' + E(fmtMonth(data.current_month)) +
      (data.can_set ? ' · מקלידים מחיר ולוחצים Enter או יוצאים מהשדה. המחיר נכנס לכל רכב פעיל עם אותו קוד ושנה.'
                    : ' · רק מנהל הרכש מעדכן את המחירון.') + '</p>';
    if (missing || stale) {
      h += '<div class="banner">' +
        (missing ? missing + ' צירופי קוד+שנה שיש להם רכבים במלאי בלי מחיר. ' : '') +
        (stale ? stale + ' מחירים לא עודכנו החודש.' : '') + '</div>';
    }

    h += '<div class="levi-table" style="--levi-years:' + years.length + '">' +
      '<div class="levi-row levi-head"><div>דגם</div><div>קוד</div><div>במלאי</div>' +
      years.map(function (y) { return '<div>מחיר ' + E(y) + '</div>'; }).join('') + '</div>';

    codes.forEach(function (c) {
      h += '<div class="levi-row" data-id="' + E(c.id) + '">' +
        '<div><div class="t">' + E(c.make + ' · ' + c.label) + '</div></div>' +
        '<div class="ltr">' + E(c.code) + '</div>' +
        '<div class="num">' + (c.active_vehicles || '—') + '</div>';
      years.forEach(function (y) {
        var p = (c.prices || {})[String(y)];
        var need = (c.years_in_stock || []).indexOf(y) > -1;
        var cls = 'levi-cell' + (p && p.stale ? ' is-stale' : '') + (!p && need ? ' is-missing' : '');
        var title = p ? 'מחירון ' + fmtMonth(p.month) + (p.by ? ' · ' + p.by : '') : (need ? 'יש רכבים בשנה הזו בלי מחיר' : '');
        if (data.can_set) {
          h += '<div class="' + cls + '" title="' + E(title) + '"><input dir="ltr" inputmode="decimal" data-year="' + y + '"' +
            ' value="' + (p ? E(Math.round(p.price)) : '') + '" data-orig="' + (p ? E(Math.round(p.price)) : '') + '"' +
            ' aria-label="מחיר ' + E(c.code) + ' שנת ' + y + '">' +
            (p ? '<span class="m">' + E(fmtMonth(p.month)) + '</span>' : '') + '</div>';
        } else {
          h += '<div class="' + cls + '" title="' + E(title) + '">' + (p ? E(YM.nis(p.price)) + '<span class="m">' + E(fmtMonth(p.month)) + '</span>' : '—') + '</div>';
        }
      });
      h += '</div>';
    });
    h += '</div>';

    if (data.can_set) {
      h += '<form class="levi-add" id="levi-add" novalidate><h3>הוספת קוד דגם</h3>' +
        '<div class="levi-add-row">' +
        '<input name="make" placeholder="יצרן (GMC)" dir="ltr" required>' +
        '<input name="label" placeholder="דגם (Sierra EV Denali)" required>' +
        '<input name="code" placeholder="קוד לוי יצחק" dir="ltr" inputmode="numeric" required>' +
        '<input name="keywords" placeholder="מילות זיהוי, בפסיקים (DENALI)" dir="ltr">' +
        '<button class="btn-primary" type="submit">הוספה</button></div>' +
        '<div class="hint">מילות הזיהוי משייכות את הקוד אוטומטית לרכבים שבשם הדגם שלהם מופיעה המילה. ' +
        'קוד של משרד התחבורה אפשר להמיר לקוד לוי יצחק בדף ההמרה הציבורי שלהם.</div></form>';
    }

    var body = document.getElementById('levi-body');
    body.innerHTML = h;

    body.querySelectorAll('.levi-cell input').forEach(function (inp) {
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
      inp.addEventListener('change', function () { save(inp); });
    });
    var add = document.getElementById('levi-add');
    if (add) add.addEventListener('submit', addCode);
  }

  async function save(inp) {
    var row = inp.closest('.levi-row');
    var val = inp.value.replace(/[^0-9.]/g, '');
    if (val === (inp.getAttribute('data-orig') || '')) return;
    if (!val && !confirm('למחוק את המחיר הזה מהמחירון? מחיר שכבר נרשם ברכבים יישאר.')) { inp.value = inp.getAttribute('data-orig') || ''; return; }
    inp.disabled = true;
    var r = await call({ action: 'save', model_code_id: row.getAttribute('data-id'), model_year: inp.getAttribute('data-year'), price: val });
    inp.disabled = false;
    msg(r.message_he || (r.ok ? 'נשמר.' : 'השמירה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) await load();
  }

  async function addCode(e) {
    e.preventDefault();
    var f = e.target;
    var r = await call({ action: 'add_code', make: f.make.value, label: f.label.value, code: f.code.value, keywords: f.keywords.value });
    msg(r.message_he || (r.ok ? 'נוסף.' : 'ההוספה נכשלה.'), r.ok ? 'ok' : 'err');
    if (r.ok) await load();
  }
})();
