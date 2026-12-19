/* ============================================================
   ידידיה מוטורס — מרכז הדרכה
   מציג לכל עובד את המסלול של התפקיד שלו (help-content.js).
   אין קריאות לשרת: התפקיד מגיע מהסשן, וההתקדמות נשמרת בדפדפן.
   מנהל מערכת יכול לעבור בין המסלולים ולראות מה כל תפקיד לומד.
   ============================================================ */
(function () {
  'use strict';

  var E = YM.escapeHtml;
  var session = YM.getSession();
  if (!session) { location.replace('login.html'); return; }

  var H = window.YM_HELP;
  var user = session.user || {};
  var myRole = user.role || 'sales';
  var isAdmin = myRole === 'admin';
  var ROLE_ORDER = ['admin', 'sales_manager', 'sales', 'accountant', 'import_manager', 'installer'];

  var DONE_KEY = 'ym_help_done_' + (user.id || user.phone || 'me');
  var done = loadDone();
  var viewRole = H.TRACKS[myRole] ? myRole : 'sales';
  var openId = null;
  var lastFocus = null;

  function loadDone() {
    try { return JSON.parse(localStorage.getItem(DONE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveDone() {
    try { localStorage.setItem(DONE_KEY, JSON.stringify(done)); } catch (e) {}
  }

  function lessonsFor(role) {
    return H.LESSONS.filter(function (l) { return l.roles.indexOf(role) > -1; });
  }
  function byId(id) {
    for (var i = 0; i < H.LESSONS.length; i++) if (H.LESSONS[i].id === id) return H.LESSONS[i];
    return null;
  }

  /* ---------- מסך ---------- */
  function render() {
    YM.renderNav('nav', 'help.html', session.permissions || []);
    document.getElementById('avatar').textContent = YM.initials(user.name);
    document.getElementById('eyebrow').textContent = YM.roleHe(myRole);
    var first = String(user.name || '').trim().split(/\s+/)[0];
    document.getElementById('greeting').textContent = first ? 'היי ' + first + ' 👋' : 'מרכז הדרכה';
    renderSwitch();
    renderHero();
    renderGrid();
    renderSideBox();
  }

  function renderSwitch() {
    var host = document.getElementById('switch');
    if (!isAdmin) { host.hidden = true; return; }
    host.hidden = false;
    host.innerHTML = '<span class="hp-switch-l">לראות את המסלול של:</span>' +
      ROLE_ORDER.map(function (r) {
        return '<button class="chip' + (r === viewRole ? ' is-active' : '') + '" type="button" data-role="' + r + '">' +
          H.TRACKS[r].emoji + ' ' + E(YM.roleHe(r)) + '</button>';
      }).join('');
    host.querySelectorAll('[data-role]').forEach(function (b) {
      b.addEventListener('click', function () {
        viewRole = b.getAttribute('data-role');
        renderSwitch(); renderHero(); renderGrid();
      });
    });
  }

  function progress(role) {
    var list = lessonsFor(role);
    var n = list.filter(function (l) { return done[l.id]; }).length;
    var mins = list.reduce(function (a, l) { return a + (l.mins || 1); }, 0);
    return { total: list.length, done: n, mins: mins, pct: list.length ? Math.round(n * 100 / list.length) : 0 };
  }

  function nextLesson(role) {
    var list = lessonsFor(role);
    for (var i = 0; i < list.length; i++) if (!done[list[i].id]) return list[i];
    return null;
  }

  function renderHero() {
    var t = H.TRACKS[viewRole];
    var p = progress(viewRole);
    var nxt = nextLesson(viewRole);
    var finished = p.total > 0 && p.done === p.total;
    var who = viewRole === myRole ? 'המסלול שלך' : 'תצוגה: ' + YM.roleHe(viewRole);
    document.getElementById('hero').innerHTML =
      '<div class="hp-hero-main">' +
        '<div class="hp-badge">' + t.emoji + '</div>' +
        '<div class="hp-hero-txt">' +
          '<div class="hp-kicker">' + E(who) + '</div>' +
          '<h2>' + E(t.title) + '</h2>' +
          '<p>' + E(t.hello) + '</p>' +
        '</div>' +
      '</div>' +
      '<div class="hp-prog">' +
        '<div class="hp-prog-top"><span><b>' + p.done + '</b> מתוך ' + p.total + ' שיעורים</span>' +
          '<span>כ-' + p.mins + ' דקות בסך הכל</span></div>' +
        '<div class="hp-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + p.pct + '">' +
          '<i style="width:' + p.pct + '%"></i></div>' +
        (finished
          ? '<div class="hp-trophy">🏆 סיימת את כל המסלול! אלוף/ה. מוזמנים לחזור לכל שיעור מתי שרוצים.</div>'
          : '<button class="btn-primary" type="button" id="hp-next">' +
              (p.done ? 'ממשיכים ← ' : 'מתחילים ← ') + E(nxt ? nxt.title : '') + '</button>') +
      '</div>';
    var btn = document.getElementById('hp-next');
    if (btn && nxt) btn.addEventListener('click', function () { openLesson(nxt.id); });
  }

  function renderGrid() {
    var list = lessonsFor(viewRole);
    var host = document.getElementById('grid');
    host.innerHTML = list.map(function (l, i) {
      var ok = !!done[l.id];
      return '<button class="hp-card' + (ok ? ' is-done' : '') + '" type="button" data-id="' + l.id + '">' +
        '<span class="hp-num">' + (ok ? '✓' : (i + 1)) + '</span>' +
        '<span class="hp-emoji" aria-hidden="true">' + l.emoji + '</span>' +
        '<span class="hp-title">' + E(l.title) + '</span>' +
        '<span class="hp-intro">' + E(l.intro) + '</span>' +
        '<span class="hp-meta">' + (ok ? 'הושלם 🎉' : (l.mins || 1) + ' דק׳ · ' + l.steps.length + ' צעדים') + '</span>' +
      '</button>';
    }).join('');
    host.querySelectorAll('.hp-card').forEach(function (c) {
      c.addEventListener('click', function () { openLesson(c.getAttribute('data-id')); });
    });
  }

  function renderSideBox() {
    var p = progress(myRole);
    document.getElementById('side-box').innerHTML =
      '<div class="stat-box">' +
        '<div class="label">ההתקדמות שלי</div>' +
        '<div class="stat-figure">' + p.pct + '%</div>' +
        '<div class="stat-note">' + p.done + ' מתוך ' + p.total + ' שיעורים</div>' +
      '</div>';
  }

  /* ---------- שיעור ---------- */
  function openLesson(id) {
    var l = byId(id);
    if (!l) return;
    openId = id;
    lastFocus = document.activeElement;
    var list = lessonsFor(viewRole);
    var idx = list.indexOf(l);
    var q = l.quiz;
    var html =
      '<div class="ls-head"><span class="ls-emoji" aria-hidden="true">' + l.emoji + '</span>' +
        '<div><div class="hp-kicker">שיעור ' + (idx + 1) + ' מתוך ' + list.length + ' · ' + (l.mins || 1) + ' דק׳</div>' +
        '<h2 id="ls-title">' + E(l.title) + '</h2></div></div>' +
      '<p class="ls-intro">' + E(l.intro) + '</p>' +
      '<ol class="ls-steps">' + l.steps.map(function (s) { return '<li>' + s + '</li>'; }).join('') + '</ol>' +
      (l.tip ? '<div class="ls-box tip"><b>💡 טיפ</b><span>' + l.tip + '</span></div>' : '') +
      (l.dont ? '<div class="ls-box dont"><b>✋ שימו לב</b><span>' + l.dont + '</span></div>' : '') +
      (q ? '<div class="ls-quiz" id="ls-quiz"><div class="ls-q">🧠 שאלה קטנה: ' + E(q.q) + '</div>' +
        '<div class="ls-opts">' + q.options.map(function (o, i) {
          return '<button type="button" class="ls-opt" data-i="' + i + '">' + E(o) + '</button>';
        }).join('') + '</div><div class="ls-fb" id="ls-fb" aria-live="polite"></div></div>' : '') +
      '<div class="modal-actions ls-actions">' +
        (done[l.id] ? '<span class="ls-done">✓ השיעור הושלם</span>' : '') +
        '<button class="btn-ghost" type="button" id="ls-back">חזרה לרשימה</button>' +
        (list[idx + 1] ? '<button class="btn-primary" type="button" id="ls-next">השיעור הבא ←</button>' : '') +
      '</div>';
    document.getElementById('ls-body').innerHTML = html;
    var modal = document.getElementById('lesson');
    modal.hidden = false;
    modal.scrollTop = 0;
    document.body.classList.add('hp-noscroll');

    modal.querySelectorAll('.ls-opt').forEach(function (b) {
      b.addEventListener('click', function () { answer(l, Number(b.getAttribute('data-i'))); });
    });
    document.getElementById('ls-back').addEventListener('click', closeLesson);
    var nx = document.getElementById('ls-next');
    if (nx) nx.addEventListener('click', function () { openLesson(list[idx + 1].id); });
    document.getElementById('ls-close').focus();
  }

  function answer(l, i) {
    var q = l.quiz;
    var fb = document.getElementById('ls-fb');
    var btns = document.querySelectorAll('.ls-opt');
    if (i === q.answer) {
      btns.forEach(function (b) {
        b.disabled = true;
        if (Number(b.getAttribute('data-i')) === q.answer) b.classList.add('is-right');
      });
      fb.className = 'ls-fb ok';
      fb.innerHTML = '🎉 ' + E(q.why || 'נכון!') + ' <b>השיעור הושלם.</b>';
      var first = !done[l.id];
      done[l.id] = new Date().toISOString();
      saveDone();
      renderHero(); renderGrid(); renderSideBox();
      if (first) burst();
      var nx = document.getElementById('ls-next');
      if (nx) nx.focus();
    } else {
      btns[i].classList.add('is-wrong');
      btns[i].disabled = true;
      fb.className = 'ls-fb no';
      fb.textContent = 'כמעט 🙂 נסו שוב — התשובה מסתתרת בצעדים למעלה.';
    }
  }

  function closeLesson() {
    document.getElementById('lesson').hidden = true;
    document.body.classList.remove('hp-noscroll');
    openId = null;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  // קונפטי קטן בלי ספריות — אימוג׳ים שנופלים ונעלמים
  function burst() {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var host = document.createElement('div');
    host.className = 'hp-burst';
    var bits = ['🎉', '⭐', '🚗', '✨', '🏁'];
    for (var i = 0; i < 18; i++) {
      var s = document.createElement('span');
      s.textContent = bits[i % bits.length];
      s.style.left = (5 + Math.random() * 90) + '%';
      s.style.animationDelay = (Math.random() * 0.35) + 's';
      s.style.fontSize = (16 + Math.random() * 14) + 'px';
      host.appendChild(s);
    }
    document.body.appendChild(host);
    setTimeout(function () { host.remove(); }, 2200);
  }

  document.getElementById('ls-close').addEventListener('click', closeLesson);
  document.getElementById('lesson').addEventListener('click', function (e) {
    if (e.target.id === 'lesson') closeLesson();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && openId) closeLesson();
  });
  document.getElementById('signout').addEventListener('click', function () { YM.logout(); });

  render();
  document.getElementById('boot').hidden = true;
  document.getElementById('shell').hidden = false;

  // קישור ישיר לשיעור: help.html#payments
  var hash = (location.hash || '').replace('#', '');
  if (hash && byId(hash)) {
    var l = byId(hash);
    if (l.roles.indexOf(viewRole) === -1 && isAdmin) {
      viewRole = l.roles[0]; renderSwitch(); renderHero(); renderGrid();
    }
    if (l.roles.indexOf(viewRole) > -1) openLesson(hash);
  }
})();
