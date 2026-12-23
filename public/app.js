/* LSPD site — عرض + وضع أدمن (تحرير / حفظ / صور) */
(() => {
  'use strict';

  // ---------- أدوات عامة ----------
  const $ = (s, r = document) => r.querySelector(s);
  const enc = encodeURIComponent;
  const uid = (p) => `${p}-${Math.random().toString(36).slice(2, 8)}`;

  // ---------- صوت تنقّل خفيف (Web Audio، بدون أي ملف صوتي) ----------
  let navAudioCtx = null;
  function playNavSound() {
    try {
      if (!navAudioCtx) navAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (navAudioCtx.state === 'suspended') navAudioCtx.resume();
      const ctx = navAudioCtx;
      const t0 = ctx.currentTime;
      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass';
      filt.frequency.setValueAtTime(2600, t0);
      filt.connect(ctx.destination);
      // نغمة أساسية صاعدة خفيفة
      const o1 = ctx.createOscillator();
      const g1 = ctx.createGain();
      o1.type = 'sine';
      o1.frequency.setValueAtTime(620, t0);
      o1.frequency.exponentialRampToValueAtTime(980, t0 + 0.085);
      g1.gain.setValueAtTime(0.0001, t0);
      g1.gain.exponentialRampToValueAtTime(0.14, t0 + 0.012);
      g1.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      o1.connect(g1).connect(filt);
      o1.start(t0); o1.stop(t0 + 0.18);
      // طبقة علوية خفيفة جداً تعطي لمسة تقنية
      const o2 = ctx.createOscillator();
      const g2 = ctx.createGain();
      o2.type = 'triangle';
      o2.frequency.setValueAtTime(1760, t0 + 0.02);
      g2.gain.setValueAtTime(0.0001, t0 + 0.02);
      g2.gain.exponentialRampToValueAtTime(0.05, t0 + 0.03);
      g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
      o2.connect(g2).connect(filt);
      o2.start(t0 + 0.02); o2.stop(t0 + 0.14);
    } catch {}
  }

  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of kids.flat()) {
      if (c == null || c === false) continue;
      n.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  const safeLink = (u) => {
    u = (u || '').trim();
    if (/^(discord\.gg|discord\.com)\//i.test(u)) u = 'https://' + u;
    return /^(https?:\/\/|mailto:|\/api\/img\/)/i.test(u) ? u : '';
  };
  const safeImg = (u) => {
    u = (u || '').trim();
    // سمحنا كمان بمسار /academy/*.jpg الثابت (صور كتيب الأكاديمية نفسها مرفوعة ضمن public/academy
    // وتُخدَّم كملفات ثابتة من الووركر، فما تحتاج رفع عبر /api/upload أو رابط https خارجي).
    return /^(https:\/\/|\/api\/img\/[a-f0-9]{32}$|\/academy\/[a-z0-9_.-]+\.(?:jpe?g|png|webp)$|\/gear\/[a-z0-9_.-]+\.(?:jpe?g|png|webp)$)/i.test(u) ? u : '';
  };

  function shield() {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" class="shield"><path d="M32 3 57 13v19c0 15-10 26-25 29C17 58 7 47 7 32V13z" fill="#0b1a3a" stroke="#e0b24a" stroke-width="3"/><path d="M32 9 51 17v15c0 11-7 19-19 22C20 51 13 43 13 32V17z" fill="#12306b"/><path d="m32 20 4.2 9.2 10 1-7.5 6.7 2.2 9.9L32 41.5l-8.9 5.3 2.2-9.9-7.5-6.7 10-1z" fill="#e0b24a"/></svg>';
    return new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  }

  // ---------- الحالة ----------
  const S = {
    data: null,
    version: 0,
    token: '',
    role: '',
    admin: false,
    staff: false,
    ledger: { version: 0, data: {} },
    editing: false,
    dirty: false,
    saving: false,
    offline: false,
    sec: '',
    tab: '',
    trainer: false,
    trainingOpen: false,
  };
  const LS_TOKEN = 'lspd_admin_token';
  // ربط ديسكورد إلزامي بنموذج «طلب إنشاء حساب»: الصفحة كلها تعيد تحميل عند الرجوع من موافقة ديسكورد (OAuth2)،
  // فنحفظ مؤقتاً (قبل التوجيه) أننا بانتظار الرجوع من مسار التسجيل تحديداً (لا مسار ربط حساب مسجّل دخوله أصلاً)،
  // ونحفظ باقي حقول النموذج (غير كلمة السر — تُكتب من جديد لحماية أكبر) عشان ما يضيع تعبئته.
  const LS_SIGNUP_WAIT = 'lspd_signup_dc_wait';
  const LS_SIGNUP_RESULT = 'lspd_signup_dc_result';
  const LS_SIGNUP_DRAFT = 'lspd_signup_draft';
  let rosterScope = false; // الشؤون يحرّرون جداول الأفراد فقط
  const editing = () => S.editing && (S.admin || (S.canSave && rosterScope));
  const can = (k) => !!(S.admin || (S.perms && S.perms.has(k)));
  // الونقات: S.wings = { id: 'member' | 'lead' } أو null (الأدمن: كل الونقات)
  const hasWings = () => !!(S.admin || S.wings === null || (S.wings && Object.keys(S.wings).length));
  // رتبة الحساب في ونق معيّن: chief | deputy | supervisor | member | ''
  const WING_RANK = { member: 1, supervisor: 2, deputy: 3, chief: 4 };
  const myWing = (id) => (S.admin || S.wings === null ? 'chief' : (S.wings && (S.wings[id] || S.wings['*'])) || '');
  const ROLE_EN = { chief: 'Chief', deputy: 'Deputy', supervisor: 'Supervisor', member: 'Member' };
  const roleTitle = (role, wingName) => (role === 'member' ? `عضو · ${wingName}` : `${ROLE_EN[role] || role} ${wingName}`);
  const detAccess = () => can('detective') || !!myWing('detective');
  function setRole(role, who, title, perms, extra) {
    S.who = who || '';
    S.title = title || '';
    S.role = role || '';
    S.perms = new Set(Array.isArray(perms) ? perms : []);
    S.acct = !!(extra && extra.acct);
    S.wings = extra && extra.wings !== undefined ? extra.wings : {}; // رتب الفِرق
    S.wingHead = (extra && Array.isArray(extra.wingHead) && extra.wingHead) || []; // رئيس أي ونق من ونقات LSPD
    S.admin = S.role === 'admin';
    S.in = !!S.role;
    S.canSave = S.admin || S.perms.has('roster') || S.perms.has('rosterAdd') || S.perms.has('rosterDel');
    S.staff = S.admin || S.perms.has('reports') || S.perms.has('strikes') || S.perms.has('promote');
    S.acad = S.admin || S.perms.has('academy');
    S.trainer = !!(extra && extra.trainer);
    S.discordUsername = (extra && extra.discordUsername) || '';
    S.discordLinked = !!(extra && extra.discordLinked);
    S.discordRequired = !!(extra && extra.discordRequired);
    if (!S.canSave) S.editing = false;
    if (S.in) refreshTrainingOpen(); else S.trainingOpen = false;
    checkDiscordRequireGate();
  }

  // ربط الديسكورد إلزامي لأي حساب شخصي (acct) بعد تفعيل البوت بالضبط كما طلب العميل — تظهر شاشة مانعة
  // (ما تُغلق إلا بالربط أو تسجيل الخروج) لأي حساب شخصي مسجّل دخوله وما ربط ديسكورده بعد، طالما البوت مفعّل.
  // نعتمد على discordLinked (= عنده discordId فعلياً، حتى لو ضُبط يدوياً من الأدمن بدون اسم مستخدم ديسكورد)
  // وليس discordUsername، عشان من يربطه الأدمن يدوياً بآيدي الديسكورد ما تُحجب عنه الشاشة.
  function checkDiscordRequireGate() {
    if (S.in && S.acct && S.discordRequired && !S.discordLinked) showDiscordRequireGate();
    else hideDiscordRequireGate();
  }
  function hideDiscordRequireGate() {
    const o = document.getElementById('dc-require');
    if (o) o.remove();
  }
  function showDiscordRequireGate() {
    if (document.getElementById('dc-require')) return;
    const err = el('div', { class: 'err-t' });
    const btn = el('button', { class: 'tb pri big dc-link-btn', type: 'button', text: '🔗 ربط الحساب بالديسكورد الآن', onclick: async () => {
      err.textContent = '';
      let r = null;
      try { r = await api('discord/oauth-url', { auth: true }); } catch { r = null; }
      if (r && r.ok && r.body.url) location.href = r.body.url;
      else err.textContent = 'تعذر فتح ربط الديسكورد حالياً — حاول بعد قليل';
    } });
    const logoutBtn = tb('تسجيل الخروج', () => { S.token = ''; try { localStorage.removeItem(LS_TOKEN); } catch {} location.reload(); }, 'ghost');
    // صف الأيقونات أعلى البطاقة: شارة رتبة (رمز الحساب العسكري) — سلسلة ربط — فقاعة الديسكورد (بلون العلامة فقط، بدون نسخ شعارها)
    const badgeIc = el('div', { class: 'dc-ic dc-ic-badge', 'aria-hidden': 'true' },
      (() => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 64 64');
        svg.innerHTML = '<path d="M32 6c7 6 15 9 24 10-1 17-9 29-24 36-15-7-23-19-24-36 9-1 17-4 24-10Z" fill="none" stroke="currentColor" stroke-width="2.4"/>' +
          '<path d="M18 30l14-9 14 9M18 40l14-9 14 9" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>';
        return svg;
      })());
    const linkIc = el('div', { class: 'dc-ic dc-ic-link', text: '🔗', 'aria-hidden': 'true' });
    const discordIc = el('div', { class: 'dc-ic dc-ic-discord', 'aria-hidden': 'true' },
      (() => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 64 64');
        svg.innerHTML = '<path d="M14 44c-3-12-2-23 4-30 5-3 10-4 10-4l2 4c5-1 9-1 14 0l2-4s5 1 10 4c6 7 7 18 4 30-6 5-12 7-12 7l-3-5c2-1 4-2 6-4-8 4-18 4-26 0 2 2 4 3 6 4l-3 5s-6-2-12-7Z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>';
        return svg;
      })());
    const card = el('div', { class: 'gate-card dc-require-card', style: 'max-width:460px;margin:48px auto' },
      el('div', { class: 'dc-icrow' }, badgeIc, linkIc, discordIc),
      el('div', { class: 'dc-tri', 'aria-hidden': 'true' }, '!'),
      el('div', { class: 'dc-banner' },
        el('div', { class: 'dc-banner-line' }, 'لن تقدر تستخدم الموقع'),
        el('div', { class: 'dc-banner-line' }, 'حتى يتم ربط حسابك العسكري بحسابك في الديسكورد')),
      el('div', { class: 'rf-hint', style: 'text-align:center' }, 'اضغط الزر وسجّل الدخول بحساب الديسكورد نفسه المسجّل في سيرفر LSPD — الربط يتم خلال ثوانٍ.'),
      err,
      el('div', { class: 'mbtns', style: 'justify-content:center' }, btn, logoutBtn));
    const overlay = el('div', { id: 'dc-require', class: 'gate', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'ربط الديسكورد مطلوب' }, card);
    document.body.append(overlay);
  }

  // حالة غرفة «إعادة الهيكلة للقطاع»: مفتوحة للعساكر العاديين أو مقفلة — يتحكم فيها مسؤول الأكاديمية
  async function refreshTrainingOpen() {
    let r = null;
    try { r = await api('training/status', { auth: true }); } catch { r = null; }
    if (r && r.ok) { S.trainingOpen = !!r.body.open; render(false); }
  }

  // مهلة ثابتة لكل طلبات الـ API: بدونها كان أي طلب يعلق (مثلاً اتصال بطيء أو ازدحام لحظي) يبقى عالقاً على
  // "جاري التحميل…" إلى الأبد بلا أي رسالة خطأ ولا طريقة يتعافى منها غير تحديث الصفحة بالكامل — هذا بالضبط
  // السبب اللي كان يخلي أقسام مثل «اللوج» و«الشؤون» تعلّق أحياناً (لاحظنا ذلك بفيديو العميل). الحين أي طلب
  // يتجاوز 10 ثوانٍ يُعتبر فاشلاً فوراً وتظهر رسالة خطأ واضحة بدل التعليق الصامت.
  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.auth && S.token) headers.Authorization = 'Bearer ' + S.token;
    const ctrl = new AbortController();
    const timeoutMs = opts.timeout || 10000;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch('/api/' + path, { method: opts.method || 'GET', headers, body: opts.body, cache: 'no-store', signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* ليس JSON */
    }
    return { ok: res.ok, status: res.status, body: body || {} };
  }

  function fix(d) {
    d.site = Object.assign(
      { name: 'LSPD', fullName: 'Los Santos Police Department', heroTitle: '', heroSub: '', motto: '', mottoEn: '', logo: '', ticker: '', footer: '' },
      d.site || {}
    );
    d.sections = Array.isArray(d.sections) ? d.sections : [];
    d.settings = Object.assign({ mode: 'each', official: false }, d.settings || {});
    d.sections.forEach((s) => {
      if (!s.id) s.id = uid('sec');
      s.blocks = Array.isArray(s.blocks) ? s.blocks : [];
      s.blocks.forEach((x) => x && x.type === 'table' && ensureProg(x));
      if (s.tabs && !Array.isArray(s.tabs)) delete s.tabs;
      (s.tabs || []).forEach((t) => {
        if (!t.id) t.id = uid('tab');
        t.blocks = Array.isArray(t.blocks) ? t.blocks : [];
        t.blocks.forEach((x) => x && x.type === 'table' && ensureProg(x));
      });
    });
    if (!d.sections.length) d.sections.push({ id: uid('sec'), title: 'الرئيسية', en: 'HOME', blocks: [] });
    ensureExtras(d);
    return d;
  }

  function takeLedger(b) {
    if (b && b.leaves && typeof b.leaves === 'object') S.leaves = b.leaves;
    if (b && b.memberWings && typeof b.memberWings === 'object') S.memberWings = b.memberWings;
    if (b && b.ledger) S.ledger = { version: b.ledgerVersion || 0, data: b.ledger };
    else if (b && b.ledgerVersion != null && S.ledger) S.ledger.version = b.ledgerVersion;
  }

  async function loadContent() {
    let r = null;
    try {
      r = await api('content');
    } catch {
      r = null;
    }
    if (r && r.ok) takeLedger(r.body);
    if (r && r.ok && r.body.content) {
      S.data = fix(r.body.content);
      S.version = r.body.version || 0;
      S.offline = false;
      return;
    }
    S.offline = !(r && r.ok);
    S.version = 0;
    const d = await fetch('/default-content.json', { cache: 'no-cache' }).then((x) => x.json());
    S.data = fix(d);
  }

  // ---------- الحفظ ----------
  let rev = 0;
  let saveTimer = null;
  let navDragSrc = null; // سحب رأس قسم من قائمة التنقل لإعادة ترتيبه (انظر renderNav/reorderSections)
  let pendingSave = false;

  function setSave(state, msg) {
    const st = $('#st');
    if (!st) return;
    const map = {
      ok: ['ok', 'محفوظ ✓ — التعديلات ظاهرة للجميع'],
      dirty: ['dirty', 'تغييرات غير محفوظة…'],
      busy: ['busy', 'جاري الحفظ…'],
      err: ['err', msg || 'تعذر الحفظ'],
    };
    const [cls, label] = map[state];
    st.className = 'st ' + cls;
    st.replaceChildren(el('i'), label);
  }

  function touch() {
    if (!S.canSave) return;
    rev++;
    S.dirty = true;
    setSave('dirty');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 1400);
  }

  async function save() {
    if (!S.canSave || !S.data) return;
    clearTimeout(saveTimer);
    if (S.saving) {
      pendingSave = true;
      return;
    }
    S.saving = true;
    setSave('busy');
    const mine = rev;
    let r = null;
    try {
      r = await api('content', {
        method: 'PUT',
        auth: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseVersion: S.version, content: S.data }),
      });
    } catch {
      r = null;
    }
    S.saving = false;

    if (r && r.ok) {
      S.version = r.body.version;
      if (mine === rev) {
        S.dirty = false;
        setSave('ok');
      }
    } else if (r && r.status === 409) {
      conflictModal(r.body.currentVersion);
      return;
    } else if (r && r.status === 401) {
      S.token = '';
      localStorage.removeItem(LS_TOKEN);
      setRole('');
      render(false);
      showGate(true, 'انتهت الجلسة — سجّل الدخول من جديد لحفظ تعديلاتك.');
      return;
    } else if (r && r.status === 413) {
      setSave('err', 'المحتوى كبير جداً — احذف بعض الصور/النصوص');
      return;
    } else {
      setSave('err', 'تعذر الحفظ — إعادة المحاولة…');
      saveTimer = setTimeout(save, 8000);
      return;
    }
    if (pendingSave || mine !== rev) {
      pendingSave = false;
      saveTimer = setTimeout(save, 300);
    }
  }

  window.addEventListener('beforeunload', (e) => {
    if (S.dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ---------- نافذة منبثقة / إشعار ----------
  const modalEl = $('#modal');
  let modalCloseTimer = null;
  function closeModal() {
    if (modalEl.hidden || modalEl.classList.contains('closing')) return;
    clearTimeout(modalCloseTimer);
    if (reduceMotion()) {
      modalEl.hidden = true;
      modalEl.replaceChildren();
      return;
    }
    modalEl.classList.add('closing');
    modalCloseTimer = setTimeout(() => {
      modalEl.hidden = true;
      modalEl.classList.remove('closing');
      modalEl.replaceChildren();
    }, 190);
  }
  function openModal(title, desc, build) {
    clearTimeout(modalCloseTimer);
    modalEl.classList.remove('closing');
    const box = el('div', { class: 'mbox', role: 'dialog', 'aria-modal': 'true' }, el('h3', { text: title }), desc ? el('p', { text: desc }) : null);
    build(box);
    modalEl.replaceChildren(box);
    modalEl.hidden = false;
    modalEl.onclick = (e) => {
      if (e.target === modalEl) closeModal();
    };
    const f = box.querySelector('input, button');
    if (f) setTimeout(() => f.focus(), 30);
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      const lb = $('.lightbox');
      if (lb) lb.remove();
    }
  });

  let toastTimer;
  function toast(msg, ms = 2600, kind = '') {
    const t = $('#toast');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.innerHTML = '';
    t.append(el('span', { class: 't-ic', 'aria-hidden': 'true', text: kind === 'err' ? '!' : kind === 'ok' ? '✓' : '●' }), el('span', { text: msg }));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), ms);
  }

  function promptModal(title, desc, initial, cb, type = 'text') {
    openModal(title, desc, (box) => {
      const inp = el('input', { type, value: initial || '' });
      const go = () => {
        const v = inp.value.trim();
        closeModal();
        cb(v);
      };
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') go();
      });
      box.append(
        inp,
        el('div', { class: 'mbtns' }, el('button', { class: 'tb pri', onclick: go, text: 'تأكيد' }), el('button', { class: 'tb', onclick: closeModal, text: 'إلغاء' }))
      );
    });
  }

  function lightbox(src) {
    const lb = el('div', { class: 'lightbox', onclick: () => lb.remove() }, el('img', { src, alt: '' }));
    document.body.append(lb);
  }

  // ---------- شاشة الدخول الأولى: Visitor / Login / Create Account ----------
  const GATE_KEY = 'lspd_gate';
  const gateSeen = () => { try { return sessionStorage.getItem(GATE_KEY) === '1'; } catch { return false; } };
  function hideGate() {
    try { sessionStorage.setItem(GATE_KEY, '1'); } catch {}
    const g = document.getElementById('gate');
    if (g) g.remove();
  }
  // صوت الترحيب: تسجيل صوتي حقيقي (مو صوت اصطناعي من المتصفح) — نفس النتيجة لكل زائر بغض النظر عن جهازه
  const WELCOME_AUDIO_SRC = '/welcome-voice.mp3';
  let welcomeAudioEl = null;
  function getWelcomeAudio() {
    if (!welcomeAudioEl) { welcomeAudioEl = new Audio(WELCOME_AUDIO_SRC); welcomeAudioEl.preload = 'auto'; }
    return welcomeAudioEl;
  }
  try { getWelcomeAudio(); } catch {} // تحميل مبكر من أول فتح للصفحة حتى يكون جاهزاً فوراً لحظة الضغط على «ادخل»

  // اختيار صوت عربي من أصوات المتصفح (Web Speech API) — بدون أي اتصال بالإنترنت
  function pickArabicVoice() {
    try {
      const voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
      return voices.find((v) => /^ar/i.test(v.lang)) || null;
    } catch { return null; }
  }
  // تحميل قائمة الأصوات مبكراً (من أول تحميل للصفحة، لا من لحظة الضغط على الدخول) — بعض المتصفحات (خصوصاً سفاري
  // على الآيفون) تحمّل الأصوات بشكل غير متزامن (voiceschanged)، فإن انتظرنا هذا الحدث بعد نقرة المستخدم ينقطع
  // الارتباط المباشر بين النقرة واستدعاء speak()، فيرفض المتصفح تشغيل الصوت بصمت دون أي خطأ ظاهر. تحميلها الآن
  // (قبل أي تفاعل) يضمن أنها جاهزة بالفعل لحظة الضغط، فيصير استدعاء speak() متزامناً تماماً مع نقرة المستخدم.
  try {
    if (window.speechSynthesis) {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.addEventListener('voiceschanged', () => { try { window.speechSynthesis.getVoices(); } catch {} });
    }
  } catch {}
  // حل لعلة معروفة في كروم: الأصوات الطويلة (أكثر من ~15 ثانية) أو تبديل التبويب أثناء الكلام قد يجعل speechSynthesis
  // "يتجمد" فيتوقف الصوت في منتصف الجملة دون أي خطأ. الحل الشائع: نبضة pause()/resume() دورية أثناء الكلام فقط.
  let speechKicker = null;
  function startSpeechKicker() {
    stopSpeechKicker();
    speechKicker = setInterval(() => {
      try {
        if (!window.speechSynthesis) return;
        if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
          window.speechSynthesis.pause();
          window.speechSynthesis.resume();
        }
      } catch {}
    }, 4000);
  }
  function stopSpeechKicker() { if (speechKicker) { clearInterval(speechKicker); speechKicker = null; } }
  function speakWelcome(text, onstart, onend) {
    try {
      if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ar-SA';
      const v = pickArabicVoice();
      if (v) u.voice = v;
      u.rate = 0.88; u.pitch = 1; u.volume = 1;
      u.onstart = () => { onstart && onstart(); startSpeechKicker(); };
      u.onend = () => { stopSpeechKicker(); onend && onend(); };
      u.onerror = () => { stopSpeechKicker(); onend && onend(); };
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch {}
  }

  // حقل نجوم متلألئة (نفس نمط شاشة الترحيب) — يُستخدم كخلفية متحركة هنا وفي شاشة الدخول وفي كامل الموقع
  function makeStars(count) {
    // ملاحظة: نتجاهل تفضيل "تقليل الحركة" هنا عمداً — النجوم المتلألئة خفيفة وبطيئة (ليست وميضاً مزعجاً)،
    // وتبيّن أن كثيراً من الأجهزة (خصوصاً ويندوز بعد إيقاف "تأثيرات الحركة" لرفع الأداء) تفعّل هذا التفضيل افتراضياً
    // رغم أن الشخص لا يعاني حساسية حركة فعلية، فكانت تختفي الخلفية بالكامل لمعظم الزوار.
    const wrap = el('div', { class: 'wstars' });
    for (let i = 0; i < count; i++) {
      const big = Math.random() < 0.26;
      const sz = big ? (2.6 + Math.random() * 1.8) : (1.6 + Math.random() * 1);
      wrap.append(el('span', {
        class: 'wstar',
        style: `left:${(Math.random() * 100).toFixed(2)}%;top:${(Math.random() * 100).toFixed(2)}%;width:${sz.toFixed(1)}px;height:${sz.toFixed(1)}px;--op:${(0.55 + Math.random() * 0.45).toFixed(2)};animation-delay:${(Math.random() * 4).toFixed(2)}s;animation-duration:${(2.4 + Math.random() * 2.2).toFixed(2)}s`,
      }));
    }
    return wrap;
  }
  // ---------- تأثير 3D خفيف يتبع الماوس (إمالة + توهج) — فقط للواجهة الرئيسية، ولا يُفعَّل إلا مع ماوس حقيقي ----------
  let _tiltFine = null;
  function tiltSupported() {
    if (_tiltFine === null) { try { _tiltFine = matchMedia('(pointer: fine)').matches; } catch { _tiltFine = false; } }
    return _tiltFine;
  }
  // جهاز لمس (جوال/تابلت) — لا نطفئ عليه تجربة الـ3D بالكامل، فقط نخفّف جودتها (حسب توجيه العميل صراحة)
  let _coarse = null;
  function isCoarsePointer() {
    if (_coarse === null) { try { _coarse = matchMedia('(pointer: coarse)').matches; } catch { _coarse = false; } }
    return _coarse;
  }
  // جهاز ضعيف فعلاً (عدد أنوية قليل جداً / ذاكرة قليلة جداً / كرت شاشة برمجي بلا تسريع حقيقي) — نكتشفه
  // بحذر (نطفئ التأثيرات الثقيلة المستمرة فقط عند دليل واضح، لا مجرد غياب خاصية) حتى ما نحرم أجهزة قوية
  // من التجربة الكاملة لمجرد أن متصفحها ما يدعم navigator.deviceMemory مثلاً.
  let _lowEnd = null;
  function isLowEndDevice() {
    if (_lowEnd !== null) return _lowEnd;
    _lowEnd = false;
    try {
      if (typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 2) _lowEnd = true;
      if (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 2) _lowEnd = true;
      if (!_lowEnd) {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
        if (gl) {
          const dbg = gl.getExtension('WEBGL_debug_renderer_info');
          const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
          if (/swiftshader|llvmpipe|software|basic render/i.test(renderer)) _lowEnd = true;
        } else {
          _lowEnd = true; // ولا WebGL أصلاً
        }
      }
    } catch {}
    return _lowEnd;
  }
  // إمالة البطاقات (دوران rotateX/rotateY مع الماوس) أُلغيت بطلب العميل — بس الضوء (spotlight) اللي يتحرك
  // مع الماوس فوق البطاقة (.tilt-glow، نفس الإحداثيات --glow-x/--glow-y) طلب إرجاعه صراحة، فأبقيناه وحده
  // بدون أي دوران/إمالة فعلية للبطاقة.
  function enhanceTilt(node) {
    if (!node || !tiltSupported() || node.__tiltInit) return node;
    node.__tiltInit = true;
    node.classList.add('tilt3d');
    node.appendChild(el('div', { class: 'tilt-glow', 'aria-hidden': 'true' }));
    const apply = (e) => {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height) return;
      node.style.setProperty('--glow-x', (((e.clientX - r.left) / r.width) * 100).toFixed(1) + '%');
      node.style.setProperty('--glow-y', (((e.clientY - r.top) / r.height) * 100).toFixed(1) + '%');
    };
    node.addEventListener('pointermove', (e) => { node.classList.add('tilt-active'); apply(e); });
    node.addEventListener('pointerleave', () => node.classList.remove('tilt-active'));
    return node;
  }
  // إمالة+توهج بالماوس لبطاقات متكررة (.rcard) بدون أي كلفة أداء إضافية مهما كثر عددها: مستمع واحد فقط على
  // الحاوية الأب (main#main) يكتشف البطاقة تحت المؤشر عبر closest() ويحرّك هذي الواحدة فقط — بدل مستمع لكل بطاقة.
  function enhanceTiltDelegated(container, selector) {
    if (!container || container.__tiltDelegated || !tiltSupported()) return;
    container.__tiltDelegated = true;
    let active = null;
    const reset = (node) => { if (!node) return; node.classList.remove('tilt-active'); };
    const apply = (e) => {
      if (!active) return;
      const r = active.getBoundingClientRect();
      if (!r.width || !r.height) return;
      active.style.setProperty('--glow-x', (((e.clientX - r.left) / r.width) * 100).toFixed(1) + '%');
      active.style.setProperty('--glow-y', (((e.clientY - r.top) / r.height) * 100).toFixed(1) + '%');
    };
    container.addEventListener('pointermove', (e) => {
      const card = e.target.closest(selector);
      if (card !== active) {
        reset(active);
        active = card;
        if (active) {
          active.classList.add('tilt3d');
          if (!active.querySelector(':scope > .tilt-glow')) active.appendChild(el('div', { class: 'tilt-glow', 'aria-hidden': 'true' }));
          active.classList.add('tilt-active');
        }
      }
      apply(e);
    }, { passive: true });
    container.addEventListener('pointerleave', () => { reset(active); active = null; }, { passive: true });
  }

  // ---------- دخول العناصر عند التمرير (Section Reveal) — مراقب واحد فقط للصفحة كلها مهما كثرت العناصر ----------
  let _revealObs = null;
  function revealObserver() {
    if (_revealObs) return _revealObs;
    try {
      _revealObs = new IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) { en.target.classList.add('in'); _revealObs.unobserve(en.target); }
        });
      }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    } catch { _revealObs = false; }
    return _revealObs;
  }
  function markReveal(node, delay) {
    if (!node || reduceMotion()) return node;
    node.classList.add('reveal');
    if (delay) node.style.transitionDelay = delay + 'ms';
    const obs = revealObserver();
    if (obs) obs.observe(node); else node.classList.add('in');
    return node;
  }

  // ---------- عداد رقمي متحرك لبطاقات الإحصائيات (Animated Counters) ----------
  function animateCount(node, target) {
    if (!node) return node;
    const n = Number(target) || 0;
    if (reduceMotion() || n <= 0) { node.textContent = String(n); return node; }
    const dur = 900, t0 = performance.now();
    const ease = (x) => 1 - Math.pow(1 - x, 3);
    function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      node.textContent = String(Math.round(ease(p) * n));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
    return node;
  }

  // ---------- مغناطيسية خفيفة للأزرار الأساسية (Button Magnetic Hover) — مستمع واحد مفوَّض على الصفحة كلها ----------
  let magnetDone = false;
  function enhanceMagnetDelegated() {
    if (magnetDone || !tiltSupported()) return;
    magnetDone = true;
    const sel = '.btn-admin, .lnk, .tb.pri, .gate-circle .gi';
    let active = null, raf = null, lastEvt = null;
    const apply = () => {
      raf = null;
      if (!active || !lastEvt) return;
      const r = active.getBoundingClientRect();
      const mx = ((lastEvt.clientX - (r.left + r.width / 2)) * 0.18).toFixed(1);
      const my = ((lastEvt.clientY - (r.top + r.height / 2)) * 0.18).toFixed(1);
      active.style.setProperty('--mx', mx);
      active.style.setProperty('--my', my);
    };
    document.addEventListener('pointermove', (e) => {
      const btn = e.target.closest(sel);
      if (btn !== active) {
        if (active) { active.classList.remove('magnet'); active.style.removeProperty('--mx'); active.style.removeProperty('--my'); }
        active = btn;
        if (active) active.classList.add('magnet');
      }
      lastEvt = e;
      if (active && !raf) raf = requestAnimationFrame(apply);
    }, { passive: true });
    document.addEventListener('pointerleave', () => {
      if (active) { active.classList.remove('magnet'); active.style.removeProperty('--mx'); active.style.removeProperty('--my'); }
      active = null;
    }, { passive: true });
  }

  // ---------- مؤشر فأرة نجمي (Comet Cursor) — توهج بنفسجي فاتح يتبع حركة الماوس بذيل متلاشٍ، مثل مذنّب صغير ----------
  // مستوحى من طلب العميل (فيديو مرجعي): ذيل جسيمات متوهج يتبع المؤشر بنعومة، بلون بنفسجي فاتح (بدل الذهبي السابق،
  // حسب طلب العميل صراحة) ويحل محل مؤشر الفأرة الافتراضي بالكامل. مفعّل فقط مع فأرة حقيقية (pointer: fine) —
  // بلا شرط إضافي على prefers-reduced-motion عمداً: هذا تأثير
  // يتبع حركة المستخدم هو نفسه (رد فعل مباشر لتحريكه الماوس)، مو حركة تلقائية مستمرة تشغّل نفسها بدون تفاعله،
  // فإخفاؤه عند من يفعّل خيار "تقليل الحركة" بنظامه كان يُسقطه صامتاً لبعض الأجهزة رغم أنه مطلوب بوضوح من العميل.
  // باليتات ألوان ذيل النجوم المتاحة للزائر يختار منها بنفسه (زر أقصى يسار الشاشة) — كل باليت تعطي نفس التأثير
  // بتدرّج لون مختلف فقط (core = قلب التوهج، mid = لون الذيل، ring = لون الحلقة، halo = هالة نقطة المؤشر).
  const COMET_PALETTES = {
    purple: { core: '243,232,255', mid: '167,139,250', ring: '196,167,231', flashCore: '245,240,255', flashMid: '196,167,231', flashEdge: '167,139,250', halo: '196,167,231', swatch: '#a78bfa' },
    gold: { core: '255,236,200', mid: '198,161,91', ring: '232,214,170', flashCore: '255,248,230', flashMid: '232,214,170', flashEdge: '198,161,91', halo: '232,214,170', swatch: '#c6a15b' },
    blue: { core: '222,234,255', mid: '91,140,255', ring: '150,180,255', flashCore: '236,243,255', flashMid: '150,180,255', flashEdge: '91,140,255', halo: '150,180,255', swatch: '#5b8cff' },
    pink: { core: '255,228,240', mid: '244,114,182', ring: '249,168,212', flashCore: '255,240,247', flashMid: '249,168,212', flashEdge: '244,114,182', halo: '249,168,212', swatch: '#f472b6' },
    red: { core: '255,221,210', mid: '239,83,80', ring: '252,165,150', flashCore: '255,236,230', flashMid: '252,165,150', flashEdge: '239,83,80', halo: '252,165,150', swatch: '#ef5350' },
  };
  const COMET_COLOR_KEY = 'lspd_comet_color';
  function readCometColorKey() {
    try { const v = localStorage.getItem(COMET_COLOR_KEY); return COMET_PALETTES[v] ? v : 'purple'; } catch { return 'purple'; }
  }
  let cometPalette = COMET_PALETTES[readCometColorKey()];
  // زر صغير ثابت أقصى يسار الشاشة (الجهة الفارغة تماماً عندنا، مقابل الشريط الجانبي باليمين) يفتح لوحة صغيرة
  // فيها 5 دوائر ألوان — أي زائر (حتى بدون تسجيل دخول) يقدر يغيّر لون نجوم الماوس براحته، ويُحفظ اختياره في
  // متصفحه فقط (localStorage) فيبقى محفوظاً له بزياراته القادمة بنفس الجهاز.
  function initCometColorPicker() {
    if (!tiltSupported()) return;
    const order = ['purple', 'blue', 'pink', 'red', 'gold'];
    let curKey = readCometColorKey();
    const tab = el('button', { class: 'comet-picker-tab', type: 'button', 'aria-label': 'لون نجوم الماوس', title: 'لون نجوم الماوس' }, '✦');
    const NAMES = { purple: 'بنفسجي', blue: 'أزرق', pink: 'وردي', red: 'أحمر', gold: 'ذهبي' };
    const swatches = order.map((k) => el('button', {
      class: 'comet-swatch' + (k === curKey ? ' on' : ''), type: 'button', style: `--sw:${COMET_PALETTES[k].swatch}`,
      'aria-label': NAMES[k], title: NAMES[k],
      onclick: () => {
        curKey = k;
        cometPalette = COMET_PALETTES[k];
        try { localStorage.setItem(COMET_COLOR_KEY, k); } catch {}
        swatches.forEach((b, i) => b.classList.toggle('on', order[i] === k));
      },
    }));
    const panel = el('div', { class: 'comet-picker-panel' }, el('div', { class: 'comet-picker-title', text: 'لون نجوم الماوس' }), el('div', { class: 'comet-picker-row' }, ...swatches));
    const wrap = el('div', { class: 'comet-picker', id: 'cometPicker' }, tab, panel);
    document.body.appendChild(wrap);
    tab.addEventListener('click', () => wrap.classList.toggle('open'));
    document.addEventListener('click', (e) => { if (wrap.classList.contains('open') && !wrap.contains(e.target)) wrap.classList.remove('open'); });
  }
  let cometDone = false;
  function initCursorComet() {
    if (cometDone || !tiltSupported()) return;
    // جهاز ضعيف فعلاً → نطفئ تأثير مذنّب الماوس (حلقة رسم مستمرة كل إطار طوال بقاء الزائر بأي صفحة) ونكتفي
    // بمؤشر النظام العادي، بدل ما يضيف حملاً دائماً فوق أي ثقل آخر بالصفحة.
    if (isLowEndDevice()) { cometDone = true; return; }
    cometDone = true;
    initCometColorPicker();
    const canvas = document.createElement('canvas');
    canvas.id = 'cursorComet';
    canvas.setAttribute('aria-hidden', 'true');
    // ملاحظة سلامة مهمة: pointer-events:none عبر class ثابت بملف CSS (وليس فقط inline) حتى لا يُحتمل تجاوزه؛
    // z-index معتدل (أقل من .modal و.gate) حتى لا تطغى هذه الطبقة الزخرفية فوق أي عنصر تفاعلي بأي ظرف.
    canvas.className = 'cursor-comet-canvas';
    document.body.appendChild(canvas);
    // يخفي مؤشر نظام التشغيل الافتراضي ليحل محله تماماً مؤشر النجوم المتوهج (حسب طلب العميل صراحة) —
    // فقط على سطح مكتب بفأرة حقيقية (tiltSupported())، فلا يتأثر أي جهاز لمس بهذا إطلاقاً.
    document.documentElement.classList.add('comet-cursor-on');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(innerWidth * dpr);
      canvas.height = Math.round(innerHeight * dpr);
      canvas.style.width = innerWidth + 'px';
      canvas.style.height = innerHeight + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener('resize', resize);
    let particles = [];
    let mx = -999, my = -999, lastMx = -999, lastMy = -999, visible = false, hideT = null;
    window.addEventListener('pointermove', (e) => {
      try {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        mx = e.clientX; my = e.clientY;
        visible = true;
        clearTimeout(hideT);
        hideT = setTimeout(() => { visible = false; }, 2200);
        if (lastMx < -500) { lastMx = mx; lastMy = my; }
        const dx = mx - lastMx, dy = my - lastMy;
        const dist = Math.hypot(dx, dy);
        const steps = Math.min(Math.max(Math.floor(dist / 7), 1), 5);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          particles.push({ x: lastMx + dx * t, y: lastMy + dy * t, life: 1, r: 2 + Math.random() * 1.8 });
        }
        lastMx = mx; lastMy = my;
        if (particles.length > 90) particles.splice(0, particles.length - 90);
      } catch {}
    }, { passive: true, capture: false });
    window.addEventListener('pointerleave', () => { visible = false; }, { passive: true });
    // ملاحظة: مستمع تمويهي فقط (لا يستدعي preventDefault/stopPropagation إطلاقاً) حتى لا يتدخّل بأي شكل
    // مع تنقّل الروابط أو أزرار الموقع — تأثير بصري صرف يضيف جسيمات بمكان الضغط فقط.
    let rings = [], flashes = [];
    window.addEventListener('pointerdown', (e) => {
      try {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        for (let i = 0; i < 18; i++) {
          const a = (Math.PI * 2 * i) / 18 + Math.random() * 0.2;
          const sp = 1.8 + Math.random() * 2.2;
          particles.push({ x: e.clientX, y: e.clientY, life: 1, r: 2.6 + Math.random() * 2, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, burst: true });
        }
        rings.push({ x: e.clientX, y: e.clientY, life: 1, delay: 0 });
        rings.push({ x: e.clientX, y: e.clientY, life: 1, delay: 0.16 });
        flashes.push({ x: e.clientX, y: e.clientY, life: 1 });
      } catch {}
    }, { passive: true, capture: false });
    // سبرايت جسيم/ومضة مُحضّر مرة واحدة (Offscreen) بدل إنشاء Radial Gradient جديد لكل جسيم كل فريم — كان هذا
    // سبب التقطّع/التهنيج المتكرر على أجهزة كمبيوتر متوسطة (ضغط GC من مئات التدرجات بكل ثانية مع Three.js
    // شغّال بنفس الوقت بالصفحة الرئيسية). نفس الشكل البصري تماماً، بس الآن برسمة drawImage رخيصة بدل التدرج.
    let particleSprite = null, flashSprite = null, spritePaletteKey = null;
    function buildCometSprites() {
      spritePaletteKey = cometPalette;
      const mk = (core, mid, edge) => {
        const c = document.createElement('canvas');
        c.width = c.height = 64;
        const cx = c.getContext('2d');
        const g = cx.createRadialGradient(32, 32, 0, 32, 32, 32);
        g.addColorStop(0, `rgba(${core},1)`);
        g.addColorStop(0.55, `rgba(${mid},.55)`);
        g.addColorStop(1, `rgba(${edge},0)`);
        cx.fillStyle = g;
        cx.beginPath(); cx.arc(32, 32, 32, 0, Math.PI * 2); cx.fill();
        return c;
      };
      particleSprite = mk(cometPalette.core, cometPalette.mid, cometPalette.mid);
      flashSprite = mk(cometPalette.flashCore, cometPalette.flashMid, cometPalette.flashEdge);
    }
    buildCometSprites();
    let raf = null;
    function tick() {
      raf = requestAnimationFrame(tick);
      try {
        if (spritePaletteKey !== cometPalette) buildCometSprites();
        ctx.clearRect(0, 0, innerWidth, innerHeight);
        // ومضة سريعة ساطعة لحظة الضغط (إحساس "فرقعة" فورية قبل تمدد الحلقة والجسيمات)
        for (let i = flashes.length - 1; i >= 0; i--) {
          const f = flashes[i];
          f.life -= 0.09;
          if (f.life <= 0) { flashes.splice(i, 1); continue; }
          const rad = 26 * (1.3 - f.life * 0.3);
          ctx.globalAlpha = f.life;
          ctx.drawImage(flashSprite, f.x - rad, f.y - rad, rad * 2, rad * 2);
          ctx.globalAlpha = 1;
        }
        // حلقتان متتاليتان متمددتان (موجة صدمة مزدوجة أرقى من حلقة واحدة)
        for (let i = rings.length - 1; i >= 0; i--) {
          const r = rings[i];
          if (r.delay > 0) { r.delay -= 0.016; continue; }
          r.life -= 0.04;
          if (r.life <= 0) { rings.splice(i, 1); continue; }
          const rad = (1 - r.life) * 40 + 5;
          ctx.beginPath();
          ctx.strokeStyle = `rgba(${cometPalette.ring},${(0.8 * r.life).toFixed(3)})`;
          ctx.lineWidth = 2.4 * r.life + 0.5;
          ctx.arc(r.x, r.y, rad, 0, Math.PI * 2);
          ctx.stroke();
        }
        for (let i = particles.length - 1; i >= 0; i--) {
          const p = particles[i];
          p.life -= p.burst ? 0.02 : 0.032;
          if (p.vx) { p.x += p.vx; p.y += p.vy; p.vx *= 0.95; p.vy *= 0.95; }
          if (p.life <= 0) { particles.splice(i, 1); continue; }
          const rad = p.r * (p.burst ? 4.4 : 3.2) * p.life + 0.6;
          ctx.globalAlpha = (p.burst ? 0.9 : 0.55) * p.life;
          ctx.drawImage(particleSprite, p.x - rad, p.y - rad, rad * 2, rad * 2);
        }
        ctx.globalAlpha = 1;
        if (visible) {
          ctx.beginPath();
          ctx.fillStyle = 'rgba(255,255,255,.95)';
          ctx.arc(mx, my, 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.fillStyle = `rgba(${cometPalette.halo},.5)`;
          ctx.arc(mx, my, 5, 0, Math.PI * 2);
          ctx.fill();
        }
      } catch {}
    }
    tick();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = null; }
      else if (!raf) tick();
    });
  }

  // ---------- مشهد 3D سينمائي (Three.js) للصفحة الرئيسية: درع LSPD معدني فاخر بإضاءة سينمائية ----------
  // ملاحظة أمان: Three.js تُحمَّل من CDN خارجي عبر وسم <script> في index.html. إن تعذّر تحميلها لأي سبب
  // (حجب شبكة، بطء، إلخ) أو حدث أي خطأ أثناء الإعداد، يبقى الموقع يعمل تماماً بالخلفية العادية (نجوم CSS)
  // دون أي كسر — هذه الدالة لا تُستدعى إلا من renderMain وتتحمّل فشلها بصمت.
  // الدرع مبني بالكامل إجرائياً بهندسة Three.js (Shape/Extrude) — لا يعتمد على أي ملف GLB/GLTF خارجي
  // لأن بيئة التطوير لا تصل للإنترنت لتنزيل نماذج جاهزة.
  let hero3D = null; // null = لم تتم المحاولة بعد، false = فشلت/غير متاحة، object = جاهزة
  function initHero3D() {
    if (hero3D !== null) return hero3D;
    hero3D = false;
    // جهاز ضعيف فعلاً → نكتفي بالخلفية العادية (نجوم CSS) ونتجنب حلقة render ثلاثية الأبعاد مستمرة طوال بقاء
    // الزائر بالصفحة الرئيسية، وهذا أكثر سبب واقعي لشكوى "الموقع ثقيل" عند أجهزة ضعيفة أو فيها نوافذ/بث كثير شغّال
    if (isLowEndDevice()) return hero3D;
    // مراجع يُحتاج إليها لتحرير الموارد بشكل صحيح (مستمعات + raf + renderer) سواء عند فشل الإعداد
    // في المنتصف، أو عبر hero3D.dispose() إن احتاج الموقع مستقبلاً تفكيك المشهد فعلياً (WebGL Resource Disposal)
    let onPointerMove = null, onResize = null, onVisChange = null, raf = null, renderer = null;
    const disposables = [];
    function cleanupHero3D() {
      try { if (onPointerMove) window.removeEventListener('pointermove', onPointerMove); } catch {}
      try { if (onResize) window.removeEventListener('resize', onResize); } catch {}
      try { if (onVisChange) document.removeEventListener('visibilitychange', onVisChange); } catch {}
      try { if (raf) cancelAnimationFrame(raf); } catch {}
      disposables.forEach((d) => { try { d && d.dispose && d.dispose(); } catch {} });
      try { renderer && renderer.dispose && renderer.dispose(); } catch {}
      try { const c = document.getElementById('hero3d'); if (c) c.remove(); } catch {}
    }
    try {
      if (!window.THREE) return hero3D;
      const THREE = window.THREE;
      // على الجوال/التابلت (pointer: coarse) لا نحذف تجربة الـ3D، بل نخفّف جودتها: نسبة بكسل أقل
      // وتفاصيل هندسية أبسط، حفاظاً على الأداء دون التضحية بالتجربة بالكامل.
      const lowQ = isCoarsePointer();
      const segHi = lowQ ? 14 : 24, segLo = lowQ ? 8 : 12, ringSeg = lowQ ? 48 : 80;
      const canvas = document.createElement('canvas');
      canvas.id = 'hero3d';
      canvas.setAttribute('aria-hidden', 'true');
      const starsEl = document.getElementById('site-stars');
      document.body.insertBefore(canvas, starsEl || document.body.firstChild);

      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: !lowQ });
      const basePR = Math.min(window.devicePixelRatio || 1, lowQ ? 1 : 2);
      renderer.setPixelRatio(basePR);
      renderer.setSize(window.innerWidth, window.innerHeight);

      const scene = new THREE.Scene();
      // عمق سينمائي هادئ (ضباب خفيف) بدل خلفية مليئة بالنجوم/النيازك — الخلفية الفعلية تأتي من تدرّج CSS خلف القماشة الشفافة
      scene.fog = new THREE.FogExp2(0x050812, 0.05);
      const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 100);
      camera.position.set(0, 0, 22); // تبدأ الكاميرا بعيدة لإحساس سينمائي بالدخول

      // ---- بناء درع شرطة ثلاثي الأبعاد إجرائياً: جسم كحلي معدني + حافة ذهبية + نجمة بارزة بالمنتصف ----
      function shieldOutline(s) {
        const sh = new THREE.Shape();
        sh.moveTo(-1 * s, 1.05 * s);
        sh.bezierCurveTo(-1 * s, 1.35 * s, -0.55 * s, 1.5 * s, 0, 1.5 * s);
        sh.bezierCurveTo(0.55 * s, 1.5 * s, 1 * s, 1.35 * s, 1 * s, 1.05 * s);
        sh.lineTo(1 * s, 0.1 * s);
        sh.bezierCurveTo(1 * s, -0.95 * s, 0.55 * s, -1.55 * s, 0, -1.9 * s);
        sh.bezierCurveTo(-0.55 * s, -1.55 * s, -1 * s, -0.95 * s, -1 * s, 0.1 * s);
        sh.lineTo(-1 * s, 1.05 * s);
        return sh;
      }
      function starShape(outerR, innerR, points) {
        const sh = new THREE.Shape();
        for (let i = 0; i < points * 2; i++) {
          const rr = i % 2 === 0 ? outerR : innerR;
          const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
          const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
          if (i === 0) sh.moveTo(x, y); else sh.lineTo(x, y);
        }
        sh.closePath();
        return sh;
      }
      const bodyGeo = new THREE.ExtrudeGeometry(shieldOutline(1.55), { depth: 0.34, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 4, curveSegments: segHi });
      bodyGeo.center();
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x101b32, metalness: 0.55, roughness: 0.42, emissive: 0x050812, emissiveIntensity: 0.4 });
      const shieldBody = new THREE.Mesh(bodyGeo, bodyMat);
      disposables.push(bodyGeo, bodyMat);

      const rimGeo = new THREE.ExtrudeGeometry(shieldOutline(1.62), { depth: 0.18, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3, curveSegments: segHi });
      rimGeo.center();
      const rimMat = new THREE.MeshStandardMaterial({ color: 0xc6a15b, metalness: 0.9, roughness: 0.22, emissive: 0x3a2d12, emissiveIntensity: 0.35 });
      const shieldRim = new THREE.Mesh(rimGeo, rimMat);
      shieldRim.position.z = -0.05;
      disposables.push(rimGeo, rimMat);

      const starGeo = new THREE.ExtrudeGeometry(starShape(0.52, 0.22, 5), { depth: 0.12, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.015, bevelSegments: 2, curveSegments: segLo });
      starGeo.center();
      disposables.push(starGeo);
      const star = new THREE.Mesh(starGeo, rimMat.clone());
      star.position.z = 0.26;

      const shield = new THREE.Group();
      shield.add(shieldRim, shieldBody, star);
      shield.scale.setScalar(0.001); // يبدأ صغيراً جداً — يكبر خلال مرحلة الدخول السينمائي
      shield.position.set(0, 0, -34); // يبدأ من العمق
      scene.add(shield);

      // حلقتان معدنيتان رفيعتان تظهران حول الدرع بعد دخوله (تدوران ببطء كل واحدة بسرعة مستقلة)
      const ringMat1 = new THREE.MeshStandardMaterial({ color: 0xc6a15b, metalness: 0.85, roughness: 0.25, transparent: true, opacity: 0 });
      const ring1Geo = new THREE.TorusGeometry(2.3, 0.025, 12, ringSeg);
      const ring1 = new THREE.Mesh(ring1Geo, ringMat1);
      ring1.rotation.x = Math.PI / 2.3;
      const ringMat2 = ringMat1.clone();
      const ring2Geo = new THREE.TorusGeometry(2.65, 0.018, 12, ringSeg);
      const ring2 = new THREE.Mesh(ring2Geo, ringMat2);
      ring2.rotation.x = Math.PI / 1.7;
      ring2.rotation.y = 0.4;
      scene.add(ring1, ring2);
      disposables.push(ring1Geo, ring2Geo, ringMat1, ringMat2);

      // ---- إضاءة سينمائية: Rim ذهبي + Fill أزرق + محيطة ناعمة + ضوء لمعان متحرك لمرحلة الدخول ----
      const ambient = new THREE.AmbientLight(0x3a4a7a, 0);
      const rimLight = new THREE.DirectionalLight(0xe8d6aa, 0);
      rimLight.position.set(-6, 4, -6);
      const fillLight = new THREE.PointLight(0x5b8cff, 0, 40);
      fillLight.position.set(5, -2, 6);
      const keyLight = new THREE.PointLight(0xffffff, 0, 40);
      keyLight.position.set(0, 5, 10);
      const sweepLight = new THREE.PointLight(0xffe9b8, 0, 18);
      sweepLight.position.set(-6, 0, 3);
      scene.add(ambient, rimLight, fillLight, keyLight, sweepLight);

      let mx = 0, my = 0, tx = 0, ty = 0;
      onPointerMove = (e) => {
        mx = (e.clientX / window.innerWidth - 0.5) * 2;
        my = (e.clientY / window.innerHeight - 0.5) * 2;
      };
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      onResize = () => {
        try {
          renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowQ ? 1 : 2));
          renderer.setSize(window.innerWidth, window.innerHeight);
          camera.aspect = window.innerWidth / window.innerHeight;
          camera.updateProjectionMatrix();
        } catch {}
      };
      window.addEventListener('resize', onResize);

      const clamp01 = (x) => Math.max(0, Math.min(1, x));
      const easeOut = (x) => 1 - Math.pow(1 - x, 3);
      const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

      let running = true;
      const clock = new THREE.Clock();
      function animate() {
        if (!running) { raf = null; return; }
        raf = requestAnimationFrame(animate);
        try {
          const t = clock.getElapsedTime();
          const skipIntro = reduceMotion(); // دخول فوري بدون تسلسل درامي لمن يفضّل حركة أقل
          // المرحلة 0 (0–0.8s): ظهور الإضاءة تدريجياً
          const p0 = skipIntro ? 1 : easeOut(clamp01(t / 0.8));
          ambient.intensity = 0.55 * p0;
          rimLight.intensity = 1.3 * p0;
          fillLight.intensity = 0.7 * p0;
          keyLight.intensity = 0.5 * p0;
          // المرحلة 1 (0.8–1.8s): دخول الدرع من العمق + تقدّم الكاميرا
          const p1 = skipIntro ? 1 : easeOut(clamp01((t - 0.8) / 1.0));
          shield.scale.setScalar(0.001 + 0.999 * p1);
          shield.position.z = -34 + 34 * p1;
          camera.position.z = 22 - 8 * p1;
          // المرحلة 2 (1.8–2.6s): ظهور الحلقتين
          const p2 = skipIntro ? 1 : easeOut(clamp01((t - 1.8) / 0.8));
          ringMat1.opacity = 0.9 * p2;
          ringMat2.opacity = 0.6 * p2;
          // المرحلة 3 (2.6–3.4s): مرور لمعان ذهبي عابر على سطح الدرع، مرة واحدة فقط
          if (!skipIntro) {
            const p3 = clamp01((t - 2.6) / 0.8);
            sweepLight.intensity = t >= 2.6 && t < 3.4 ? Math.sin(p3 * Math.PI) * 2.2 : 0;
            sweepLight.position.x = -6 + 12 * easeInOut(p3);
          }
          // الحالة المستقرة: دوران بطيء + Floating + Parallax بالماوس + استجابة خفيفة للتمرير — بلا أي اهتزاز عشوائي
          tx += (mx - tx) * 0.045;
          ty += (my - ty) * 0.045;
          const idle = clamp01((t - (skipIntro ? 0.1 : 1.0)) / 1.0);
          const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
          const scrollN = Math.min(1, scrollTop / 600);
          camera.position.x = tx * 0.8 * idle;
          camera.position.y = -ty * 0.5 * idle + scrollN * 0.6;
          camera.lookAt(0, 0, 0);
          if (p1 >= 1) {
            shield.rotation.y = t * 0.28;
            shield.position.y = Math.sin(t * 0.7) * 0.18;
            shield.rotation.x = Math.sin(t * 0.5) * 0.045 - scrollN * 0.15;
          }
          ring1.rotation.z = t * 0.15;
          ring2.rotation.z = -t * 0.11;
          renderer.render(scene, camera);
        } catch { running = false; }
      }
      animate();
      onVisChange = () => {
        if (canvas.style.display === 'none') return; // مخفية أصلاً (قسم غير الرئيسية)
        running = !document.hidden;
        if (running && !raf) animate();
      };
      document.addEventListener('visibilitychange', onVisChange);

      hero3D = {
        show() { canvas.style.display = ''; if (!running) { running = true; animate(); } },
        hide() { canvas.style.display = 'none'; running = false; },
        // تفكيك كامل وصحيح للمشهد: إيقاف الحلقة، فك كل المستمعات، تحرير هندسة/مواد/renderer، وحذف القماشة
        // (غير مستخدمة حاليًا لأن القماشة تعيش طوال عمر الصفحة، لكنها متاحة ومُطبّقة فعليًا لا مجرد توثيق)
        dispose() { running = false; cleanupHero3D(); hero3D = null; },
      };
    } catch {
      hero3D = false;
      cleanupHero3D();
    }
    return hero3D;
  }

  // نيازك متساقطة بشكل قطري — تُستخدم خلف شاشة الترحيب
  function makeMeteors(count, opts) {
    opts = opts || {};
    const wrap = el('div', { class: opts.wrapClass || 'wsplash-meteors' });
    const delayMax = opts.delayMax || 6;
    for (let i = 0; i < count; i++) {
      wrap.append(el('span', {
        class: 'meteor',
        style: `left:${(Math.random() * 100).toFixed(2)}%;height:${(130 + Math.random() * 120).toFixed(0)}px;animation-delay:${(Math.random() * delayMax).toFixed(2)}s;animation-duration:${(1.5 + Math.random() * 1.3).toFixed(2)}s`,
      }));
    }
    return wrap;
  }

  // ---------- ظهور نص الترحيب كلمة كلمة بخط عربي أنيق (بدون أي تأثير نجوم/جسيمات) ----------
  // يبني سطراً كعناصر <span> منفصلة لكل كلمة، ثم يكشفها كلمة بعد كلمة بحركة انسياب ناعمة (fade + rise + blur-out) تتزامن مع وتيرة الصوت
  function buildWordsLine(words, cls) {
    const line = el('div', { class: 'wsp-line ' + (cls || '') });
    const wordEls = [];
    words.forEach((w, i) => {
      const span = el('span', { class: 'wsp-word', text: w });
      wordEls.push(span);
      line.append(span);
      if (i < words.length - 1) line.append(document.createTextNode(' '));
    });
    return { line, wordEls };
  }
  // يكشف كلمات سطر واحدة تلو الأخرى، وينادي onAllShown بعد ظهور آخر كلمة بوقتها الكامل
  function revealWordsSeq(wordEls, opts) {
    let cancelled = false;
    const timers = [];
    const perWordDuration = opts.perWordDuration || 420;
    const gapAfterWord = opts.gapAfterWord != null ? opts.gapAfterWord : 90;
    const showWord = (idx) => {
      if (cancelled) return;
      if (idx >= wordEls.length) { opts.onAllShown && opts.onAllShown(); return; }
      wordEls[idx].classList.add('show');
      opts.onWordShown && opts.onWordShown(idx);
      timers.push(setTimeout(() => showWord(idx + 1), perWordDuration + gapAfterWord));
    };
    showWord(0);
    return () => { cancelled = true; timers.forEach(clearTimeout); };
  }
  // يعرض أسطراً (كل سطر مصفوفة كلمات) بالتسلسل: كل كلمة تظهر بدورها، ثم ينادي onAllShown بعد اكتمال آخر سطر
  function playWelcomeLines(lines, onAllShown, opts) {
    opts = opts || {};
    const perWordDuration = opts.perWordDuration || 420;
    const gapAfterWord = opts.gapAfterWord != null ? opts.gapAfterWord : 90;
    const holdBetweenLines = opts.holdBetweenLines != null ? opts.holdBetweenLines : 600;
    let stop = () => {};
    const stepLine = (i) => {
      if (i >= lines.length) return onAllShown && onAllShown();
      stop = revealWordsSeq(lines[i].wordEls, {
        perWordDuration, gapAfterWord,
        onAllShown: () => {
          if (i === lines.length - 1) return onAllShown && onAllShown();
          setTimeout(() => stepLine(i + 1), holdBetweenLines);
        },
      });
    };
    stepLine(0);
    return () => stop();
  }

  // بوابة "اضغط للدخول": المتصفحات تمنع تشغيل أي صوت قبل أول تفاعل حقيقي من المستخدم (سياسة أمان عامة في كل المتصفحات، وليست قيداً في كودنا)،
  // فنطلب ضغطة واحدة بسيطة هنا؛ بمجرد الضغط نبدأ تشغيل الصوت فوراً من داخل نفس حدث الضغطة، وهذا هو الأسلوب الوحيد المضمون لعمل الصوت تلقائياً بعدها طوال شاشة الترحيب
  function showEnterGate() {
    if (S.in || gateSeen() || document.getElementById('gate') || document.getElementById('welcome-splash') || document.getElementById('enter-gate')) return showGate();
    const canSpeak = !!(window.speechSynthesis && window.SpeechSynthesisUtterance);
    if (!canSpeak) return showWelcomeSplash();
    const tapBtn = el('button', { class: 'enter-tap', type: 'button' },
      logoNode(),
      el('div', { class: 'enter-tap-text', text: 'اضغط للدخول' }));
    const overlay = el('div', { id: 'enter-gate', class: 'enter-gate', role: 'button', tabindex: '0', 'aria-label': 'اضغط للدخول' },
      makeStars(50), tapBtn);
    document.body.append(overlay);
    let started = false;
    const begin = () => {
      if (started) return;
      started = true;
      overlay.classList.add('out');
      setTimeout(() => overlay.remove(), 260);
      showWelcomeSplash();
    };
    overlay.addEventListener('click', begin);
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') begin(); });
  }
  // شاشة ترحيب كاملة منتصف الصفحة، تظهر وحدها قبل شاشة الدخول/الزائر/إنشاء الحساب
  // سديم بنفسجي متحرك + نيازك متساقطة + النجوم نفسها تتجمّع لتكوّن جمل الترحيب، متزامنة مع صوت عربي
  function showWelcomeSplash() {
    if (S.in || gateSeen() || document.getElementById('gate') || document.getElementById('welcome-splash')) return showGate();
    // ملاحظة: لا نقصّر هذه الشاشة بناءً على "تقليل الحركة" — كثير من الأجهزة تفعّله افتراضياً (خصوصاً بعد إيقاف
    // تأثيرات ويندوز لرفع الأداء) رغم عدم وجود حساسية حركة فعلية، وهذا كان يُسقِط الترحيب والصوت تماماً لمعظم الزوار.
    // زر «تخطي» أسفل الشاشة كافٍ لمن يريد تجاوزها فوراً.
    const noMotion = false;
    const line1 = 'أهلاً وسهلاً بكم';
    const line2 = 'في الموقع الرسمي الخاص بالشرطة';
    const words1 = line1.split(/\s+/).filter(Boolean);
    const words2 = line2.split(/\s+/).filter(Boolean);
    const fullText = line1 + '، ' + line2;
    const l1 = buildWordsLine(words1, 'wsp-1');
    const l2 = buildWordsLine(words2, 'wsp-2');
    const barI = el('i');
    const bar = el('div', { class: 'wsplash-bar' }, barI);
    const skipBtn = el('button', { class: 'wsp-skip', type: 'button', text: 'تخطي ⏭' });
    const overlay = el('div', { id: 'welcome-splash', class: 'wsplash', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Welcome' },
      makeStars(60), makeMeteors(14),
      el('div', { class: 'wsplash-inner' }, logoNode(), el('div', { class: 'wsp-text' }, l1.line, l2.line)),
      bar, skipBtn);
    document.body.append(overlay);
    let done = false, stopWords = () => {};
    // عرّفنا retryPlay هنا (قبل advance) بدل تعريفه لاحقاً — تفادياً لأي مشكلة ترتيب/نطاق زمني (TDZ) وقت التنفيذ.
    const audio = getWelcomeAudio();
    const tryPlay = () => { if (!audio.paused) return; try { audio.currentTime = 0; } catch {} const p = audio.play(); if (p && p.catch) p.catch(() => {}); };
    const retryPlay = () => { if (audio.paused) tryPlay(); };
    const advance = () => {
      if (done) return;
      done = true;
      stopWords();
      try { audio.pause(); audio.currentTime = 0; } catch {}
      document.removeEventListener('pointerdown', retryPlay, true);
      document.removeEventListener('keydown', retryPlay, true);
      overlay.classList.add('out');
      setTimeout(() => { overlay.remove(); showGate(); }, noMotion ? 0 : 450);
    };
    skipBtn.addEventListener('click', advance);
    if (noMotion) {
      l1.wordEls.concat(l2.wordEls).forEach((w) => w.classList.add('show'));
      setTimeout(advance, 1500);
      return;
    }
    // نزامن حركة ظهور الكلمات مع طول التسجيل الصوتي الفعلي (مو تقدير ثابت)، حتى تنتهي الكتابة مع نهاية الصوت تقريباً.
    // لو ما قدرنا نعرف مدة الصوت (بطء تحميل مثلاً) نرجع للتقدير الثابت كاحتياط.
    const wordCount = words1.length + words2.length;
    const holdBetweenLines = 600, holdAfterDone = 950, startDelay = 150;
    const fallbackPerWord = 420, fallbackGap = 90;
    const timingFor = (durMs) => {
      if (!durMs || !isFinite(durMs) || durMs < 1500) return { perWordDuration: fallbackPerWord, gapAfterWord: fallbackGap };
      const budget = Math.max(800, durMs - holdBetweenLines - 300);
      const per = budget / wordCount;
      return { perWordDuration: Math.max(160, Math.min(650, per * 0.78)), gapAfterWord: Math.max(35, per * 0.22) };
    };
    const start = (durMs) => {
      const { perWordDuration, gapAfterWord } = timingFor(durMs);
      const estTotal = startDelay + wordCount * (perWordDuration + gapAfterWord) + holdBetweenLines + holdAfterDone;
      barI.style.animationDuration = estTotal + 'ms';
      let settled = false;
      const finishAndAdvance = () => { if (settled) return; settled = true; setTimeout(advance, holdAfterDone); };
      setTimeout(() => {
        stopWords = playWelcomeLines([l1, l2], finishAndAdvance, { perWordDuration, gapAfterWord, holdBetweenLines });
      }, startDelay);
      tryPlay();
      document.addEventListener('pointerdown', retryPlay, true);
      document.addEventListener('keydown', retryPlay, true);
      setTimeout(advance, Math.max(estTotal + 2500, 9000)); // سقف أقصى احتياطي
    };
    if (isFinite(audio.duration) && audio.duration > 0) {
      start(audio.duration * 1000);
    } else {
      let started = false;
      const onMeta = () => { if (started) return; started = true; start(audio.duration * 1000); };
      audio.addEventListener('loadedmetadata', onMeta, { once: true });
      setTimeout(() => { if (!started) { started = true; audio.removeEventListener('loadedmetadata', onMeta); start(0); } }, 400);
    }
  }

  // شاشة الدخول: بطاقة واحدة تنقلب (flip) بين «تسجيل الدخول» و«طلب إنشاء حساب» بدل القفز المفاجئ — نفس الواجهة دائماً سواء أول دخول أو لاحقاً من زر «🔒 دخول»
  // force=true: تُفتح الشاشة حتى لو سبق للشخص أن رآها هذه الجلسة (تُستخدم لإعادة فتحها بعد الدخول كزائر). reason: رسالة تنبيه تظهر أعلى نموذج الدخول (مثل انتهاء الجلسة)
  function showGate(force, reason, startFace) {
    if (S.in || document.getElementById('gate')) return;
    if (!force && gateSeen()) return;
    const s = (S.data && S.data.site) || {};
    const circleOpt = (icon, ar, fn, cls) => el('button', { class: 'gate-circle' + (cls ? ' ' + cls : ''), type: 'button', onclick: fn }, el('span', { class: 'gi', text: icon }), el('b', { text: ar }));
    const uInp = el('input', { type: 'text', placeholder: 'اسمك داخل الرول أو اسم المستخدم', autocomplete: 'username', autocapitalize: 'none' });
    const pInp = el('input', { type: 'password', placeholder: 'كلمة المرور', autocomplete: 'current-password' });
    const err = el('div', { class: 'err-t' });
    const hint = el('div', { class: 'rf-hint', style: 'margin-bottom:8px' }, reason || '');
    if (!reason) hint.style.display = 'none';
    let busy = false;
    const go = async () => {
      if (busy || !pInp.value) return;
      busy = true; err.textContent = '';
      let r = null;
      try { r = await api('login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: uInp.value, password: pInp.value }) }); } catch { r = null; }
      busy = false;
      if (r && r.ok && r.body.token) {
        S.token = r.body.token; localStorage.setItem(LS_TOKEN, S.token);
        setRole(r.body.role || 'admin', r.body.who, r.body.title, r.body.perms, r.body);
        S.editing = S.admin;
        render(false); toast(S.admin ? 'تم تسجيل الدخول — وضع التحرير مفعّل' : 'تم تسجيل الدخول' + (S.who ? ' — ' + S.who : ''));
        closeGate(); if (S.dirty) save();
        if (S.admin) { notifySignups(); startSignupPoll(); }
      } else if (r && r.status === 403 && r.body.error === 'signup_pending') err.textContent = 'طلب حسابك ما زال قيد المراجعة عند الأدمن.';
      else if (r && r.status === 403 && r.body.error === 'signup_rejected') err.textContent = 'تم رفض طلب حسابك' + (r.body.reason ? ' — السبب: ' + r.body.reason : '.');
      else if (r && r.status === 401) err.textContent = 'الاسم أو كلمة السر غير صحيحة';
      else if (r && r.status === 403 && r.body.error === 'account_disabled') err.textContent = 'هذا الحساب موقوف حالياً.';
      else if (r && r.status === 429) err.textContent = `محاولات كثيرة، حاول بعد ${r.body.minutes || 10} دقيقة`;
      else if (r && r.status === 503) err.textContent = 'لم يتم ضبط ADMIN_PASSWORD في إعدادات Netlify بعد';
      else err.textContent = 'تعذر الاتصال بالخادم (تأكد أن الموقع منشور مع الـ Functions)';
    };
    pInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    uInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });

    const overlay = el('div', { id: 'gate', class: 'gate', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Welcome' });
    let mo = null;
    function closeGate() {
      overlay.classList.add('out');
      if (mo) mo.disconnect();
      setTimeout(hideGate, reduceMotion() ? 0 : 380);
    }
    const loginFace = el('div', { class: 'gate-card gate-face gate-face-front' },
      el('h2', { text: 'تسجيل الدخول' }),
      hint,
      el('label', { text: 'اسمك داخل الرول / اسم المستخدم' }), uInp,
      el('label', { text: 'كلمة المرور' }), pInp,
      err,
      el('button', { class: 'tb pri big', type: 'button', text: busy ? '…' : 'تسجيل الدخول', onclick: go }),
      el('div', { class: 'rf-hint', style: 'text-align:center;margin-top:10px' }, 'ما عندك حساب؟ ', el('a', { href: '#', text: 'اطلب إنشاء حساب', onclick: (e) => { e.preventDefault(); flipTo('signup'); } })));
    const signupCard = el('div', { class: 'gate-card gate-signup-card gate-face gate-face-back' }, el('h2', { text: 'طلب إنشاء حساب' }));
    buildSignupForm(signupCard, () => flipTo('login'));
    const flip = el('div', { class: 'gate-flip' + (startFace === 'signup' ? ' flipped' : '') }, loginFace, signupCard);
    const flash = el('div', { class: 'gate-flash' });
    const flipWrap = el('div', { class: 'gate-flip-wrap' }, flip, flash);
    function syncHeight() {
      const active = flip.classList.contains('flipped') ? signupCard : loginFace;
      flipWrap.style.height = active.scrollHeight + 'px';
    }
    let flipAnim = null;
    function flipTo(which) {
      const toSignup = which === 'signup';
      if (flip.classList.contains('flipped') === toSignup) return;
      if (reduceMotion() || !flip.animate) {
        flip.classList.toggle('flipped', toSignup);
        syncHeight();
        return;
      }
      if (flipAnim) { try { flipAnim.cancel(); } catch {} flipAnim = null; }
      // المرحلة ١: الشاشة الحالية تنكمش إلى معين صغير متوهّج (إغلاق)
      const outAnim = flip.animate(
        [
          { transform: 'scale(1) rotate(0deg)', opacity: 1, filter: 'blur(0px)' },
          { transform: 'scale(.05) rotate(45deg)', opacity: .22, filter: 'blur(1px)' },
        ],
        { duration: 260, easing: 'cubic-bezier(.4,0,.7,1)', fill: 'forwards' }
      );
      flipAnim = outAnim;
      outAnim.onfinish = () => {
        flip.classList.toggle('flipped', toSignup);
        syncHeight();
        flash.classList.add('go');
        setTimeout(() => flash.classList.remove('go'), 520);
        // المرحلة ٢: الشاشة الجديدة تتفتح من نفس المعين (فتح)
        const inAnim = flip.animate(
          [
            { transform: 'scale(.05) rotate(45deg)', opacity: .22, filter: 'blur(1px)' },
            { transform: 'scale(1) rotate(0deg)', opacity: 1, filter: 'blur(0px)' },
          ],
          { duration: 420, easing: 'cubic-bezier(.2,.8,.25,1)', fill: 'forwards' }
        );
        flipAnim = inAnim;
        inAnim.onfinish = () => { try { outAnim.cancel(); inAnim.cancel(); } catch {} flipAnim = null; };
      };
    }
    const panelMain = el('div', { class: 'gate-panel show' },
      el('div', { class: 'gate-split' },
        el('div', { class: 'gate-left' },
          logoNode(), el('h1', { text: s.fullName || 'Los Santos Police Department' }), el('p', { class: 'gate-sub', text: (s.name || 'LSPD') + ' · OFFICIAL PORTAL' }),
          el('div', { class: 'gate-circles' },
            circleOpt('➕', 'إنشاء حساب', () => flipTo('signup'), 'pri'),
            circleOpt('👁', 'زائر', closeGate))),
        flipWrap));
    overlay.append(makeStars(50), panelMain);
    document.body.append(overlay);
    requestAnimationFrame(syncHeight);
    mo = new MutationObserver(() => requestAnimationFrame(syncHeight));
    mo.observe(flip, { childList: true, subtree: true, characterData: true });
  }

  // ---------- طلب إنشاء حساب (يقدّمه الشخص ويقبله الأدمن) ----------
  const SIGNUP_ERR = {
    bad_name: 'اكتب اسمك داخل الرول (3 أحرف على الأقل، حروف وأرقام ومسافات فقط).', bad_discord: 'اربط حساب الديسكورد أولاً (انتهت صلاحية الربط أو صار خطأ — اضغط الزر وكرر الموافقة).', bad_rank: 'اختر رتبتك.',
    bad_password: 'كلمة السر 6 أحرف على الأقل.', bad_transferring: 'حدد هل أنت قادم بنقل أو عسكري حالياً داخل المدينة.', exists: 'يوجد حساب بهذا الاسم مسبقاً — سجّل دخولك من زر «🔒 دخول».', already_pending: 'لديك طلب قيد المراجعة بنفس الاسم.',
    rate_limited: 'محاولات كثيرة، حاول بعد قليل.', full: 'الطلبات ممتلئة حالياً.',
  };
  // يبني نموذج «طلب إنشاء حساب» داخل أي حاوية (نافذة منبثقة عادية أو لوحة شاشة الدخول) — onClose تُستدعى بعد الإغلاق/الإلغاء/الرجوع
  function buildSignupForm(container, onClose) {
    const f = { icName: '', rank: '', password: '', password2: '', transferring: '', verifyToken: '', discordUsername: '' };
    let ranks = null, busy = false, msg = '', done = false, linking = false;
    // نحاول نرجّع مسودة النموذج (غير كلمة السر) + نتيجة ربط الديسكورد لو كنا رجعنا من موافقة ديسكورد (OAuth2) للتو
    try {
      const draft = JSON.parse(localStorage.getItem(LS_SIGNUP_DRAFT) || 'null');
      if (draft) { f.icName = draft.icName || ''; f.rank = draft.rank || ''; f.transferring = draft.transferring || ''; }
      const res = JSON.parse(localStorage.getItem(LS_SIGNUP_RESULT) || 'null');
      if (res && res.verifyToken) { f.verifyToken = res.verifyToken; f.discordUsername = res.discordUsername || ''; }
      localStorage.removeItem(LS_SIGNUP_RESULT);
    } catch {}
    const body = el('div', { style: 'display:grid;gap:4px' });
    const inp = (key, id, ph, type = 'text') => {
      const i = el('input', { id, type, placeholder: ph, maxlength: type === 'password' ? 100 : 40, autocomplete: type === 'password' ? 'new-password' : 'off' });
      i.value = f[key];
      i.addEventListener('input', () => { f[key] = i.value; });
      i.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
      return i;
    };
    const saveDraft = () => { try { localStorage.setItem(LS_SIGNUP_DRAFT, JSON.stringify({ icName: f.icName, rank: f.rank, transferring: f.transferring })); } catch {} };
    const linkDiscord = async () => {
      if (linking) return;
      linking = true; msg = ''; paint();
      saveDraft();
      let r = null;
      try { r = await api('discord/oauth-url-signup'); } catch { r = null; }
      linking = false;
      if (!r || !r.ok || !r.body.url) { msg = 'تعذر فتح ربط الديسكورد حالياً (تأكد البوت مفعّل من الأدمن)'; return paint(); }
      try { localStorage.setItem(LS_SIGNUP_WAIT, '1'); } catch {}
      location.href = r.body.url;
    };
    const unlinkDiscord = () => { f.verifyToken = ''; f.discordUsername = ''; paint(); };
    const submit = async () => {
      if (busy) return;
      msg = '';
      if (!f.transferring) msg = SIGNUP_ERR.bad_transferring;
      else if (f.icName.trim().length < 3) msg = SIGNUP_ERR.bad_name;
      else if (!f.verifyToken) msg = SIGNUP_ERR.bad_discord;
      else if (!f.rank) msg = SIGNUP_ERR.bad_rank;
      else if (f.password.length < 6) msg = SIGNUP_ERR.bad_password;
      else if (f.password !== f.password2) msg = 'كلمتا السر غير متطابقتين.';
      if (msg) return paint();
      busy = true; paint();
      let r = null;
      try { r = await api('signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ icName: f.icName, verifyToken: f.verifyToken, rank: f.rank, password: f.password, transferring: f.transferring }) }); } catch { r = null; }
      busy = false;
      if (r && r.ok) { done = true; try { localStorage.removeItem(LS_SIGNUP_DRAFT); } catch {} return paint(); }
      if (r && r.body && r.body.error === 'bad_discord') { f.verifyToken = ''; f.discordUsername = ''; }
      msg = r ? SIGNUP_ERR[r.body.error] || 'تعذر الإرسال' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const paint = () => {
      if (done) return body.replaceChildren(el('div', { class: 'note', text: '✓ وصل طلبك إلى الأدمن. بعد قبوله ادخل من زر «🔒 دخول» باسمك داخل الرول وكلمة السر.' }), el('div', { class: 'mbtns' }, tb('إغلاق', () => onClose && onClose())));
      if (!ranks) return body.replaceChildren(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      const dcField = f.verifyToken
        ? el('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap' },
            el('span', { class: 'note', style: 'padding:4px 10px', dir: 'ltr', text: '✓ ' + f.discordUsername }),
            tb('تغيير', unlinkDiscord, 'gold'))
        : el('button', { class: 'tb pri', type: 'button', text: linking ? '…' : '🔗 ربط حساب الديسكورد (مطلوب)', onclick: linkDiscord });
      body.replaceChildren(...[
        field('1. هل أنت قادم بنقل أم عسكري حالياً داخل المدينة؟', 'su-tr', selectEl('su-tr', f.transferring, [['', 'اختر...'], ['transfer', 'قادم بنقل'], ['local', 'عسكري حالياً داخل المدينة']], (v) => { f.transferring = v; })),
        field('2. اسمك داخل الرول', 'su-ic', inp('icName', 'su-ic', 'الاسم الأول والأخير')),
        field('3. ربط حساب الديسكورد', 'su-dc', dcField),
        field('4. رتبتك', 'su-rank', selectEl('su-rank', f.rank, [['', 'اختر رتبتك'], ...ranks.map((r) => [r, r])], (v) => { f.rank = v; })),
        field('5. كلمة السر التي تريدها', 'su-pw', inp('password', 'su-pw', '6 أحرف على الأقل', 'password')),
        field('6. أعد كتابة كلمة السر', 'su-pw2', inp('password2', 'su-pw2', 'نفس كلمة السر', 'password')),
        msg ? el('div', { class: 'err-t', text: msg }) : null,
        el('div', { class: 'mbtns' }, el('button', { class: 'tb pri', type: 'button', text: busy ? '…' : 'إرسال الطلب', onclick: submit }), tb('إلغاء', () => { try { localStorage.removeItem(LS_SIGNUP_DRAFT); } catch {} onClose && onClose(); })),
      ].filter(Boolean));
    };
    container.append(body);
    paint();
    // ملاحظة: كان هذا يجيب القائمة من "hr/ranks" (ميزة HR الملغاة) فصار هذا الحقل يطلع فاضي دوماً بعد إلغائها —
    // رجعناه يقرأ قائمة الرتب مباشرة من محتوى الموقع المحمَّل أصلاً (نفس المصدر اللي تستخدمه كل الصفحة).
    const all = rankListClient();
    const i = all.indexOf('Captain');
    ranks = i >= 0 ? all.slice(i) : all; // طلب إنشاء الحساب: Captain وما دونه فقط
    paint();
  }
  function signupModal() {
    openModal('طلب إنشاء حساب', 'عبّئ بياناتك فيصل طلبك إلى الأدمن. بعد القبول تدخل باسمك داخل الرول وكلمة السر التي تختارها هنا.', (box) => {
      buildSignupForm(box, closeModal);
    });
  }

  // شارة دائمة على قسم «طلبات الحسابات» في القائمة الجانبية بعدد الطلبات الجديدة (تبقى ظاهرة، مو بس تنبيه عابر)
  let signupPollTimer = null;
  function paintSignupBadge(n) {
    const b = $('#navSignupBadge');
    if (!b) return;
    b.textContent = n > 99 ? '99+' : String(n);
    b.style.display = n > 0 ? '' : 'none';
  }
  async function refreshSignupBadge() {
    if (!S.admin) return;
    let r = null;
    try { r = await api('signup/list', { auth: true }); } catch { r = null; }
    if (r && r.ok) paintSignupBadge((r.body.requests || []).filter((q) => q.status === 'pending').length);
  }
  function startSignupPoll() {
    stopSignupPoll();
    refreshSignupBadge();
    signupPollTimer = setInterval(refreshSignupBadge, 900000);
  }
  function stopSignupPoll() { if (signupPollTimer) { clearInterval(signupPollTimer); signupPollTimer = null; } paintSignupBadge(0); }

  // تنبيه الأدمن بعد الدخول إذا فيه طلبات حسابات جديدة
  function notifySignups() {
    api('signup/list', { auth: true }).then((r) => {
      const n = r.ok ? (r.body.requests || []).filter((q) => q.status === 'pending').length : 0;
      if (n) setTimeout(() => toast(`📝 لديك ${n} طلب إنشاء حساب بانتظار مراجعتك — من قسم «✅ قبول الحسابات» أعلى القائمة الجانبية`, 6000), 2800);
    }).catch(() => {});
  }

  // مراجعة طلبات إنشاء الحسابات (للأدمن)
  function signupRequestsModal() {
    openModal('طلبات إنشاء الحسابات', 'اختر صلاحيات الشخص ثم «قبول». بعدها يدخل باسمه داخل الرول وكلمة السر التي اختارها.', (box) => {
      box.append(signupInboxNode(true));
    });
  }
  // طلبات الحسابات: تُعرض كقسم للأدمن (أو داخل نافذة من الإعدادات)
  function signupInboxNode(inModal) {
    const box = el('div', { class: inModal ? '' : 'rep-admin' });
    {
      const list = el('div', inModal ? { class: 'strk-list', style: 'max-height:62vh' } : null);
      const msg = el('div', { class: 'rf-hint', style: 'margin:6px 0' });
      const hdr = { 'Content-Type': 'application/json' };
      const ERR = { exists: 'يوجد حساب بنفس الاسم مسبقاً', too_many: 'وصلت للحد الأقصى من الحسابات (200)', bad_perms: 'صلاحيات غير صحيحة', already_decided: 'تم البت في الطلب مسبقاً', unauthorized: 'انتهت الجلسة، سجّل الدخول من جديد', pending: 'لا يمكن حذف طلب قيد المراجعة', not_found: 'الطلب غير موجود' };
      let TEAMS = [];
      const call = async (path, method, b) => {
        let r = null;
        try { r = await api(path, { method, auth: true, headers: hdr, body: b ? JSON.stringify(b) : undefined }); } catch { r = null; }
        if (!r) { msg.textContent = 'تعذر الاتصال بالخادم'; return null; }
        if (!r.ok) { msg.textContent = ERR[r.body.error] || 'تعذر تنفيذ العملية'; return null; }
        return r.body;
      };
      const card = (q) => {
        const items = [
          el('b', { text: '👤 ' + q.icName }),
          el('div', { class: 'rline' }, el('b', { text: 'الاسم داخل الرول: ' }), q.icName),
          el('div', { class: 'rline' }, el('b', { text: 'الحالة: ' }), q.transferring === 'transfer' ? '🔁 قادم بنقل' : q.transferring === 'local' ? 'عسكري حالياً داخل المدينة' : '—'),
          el('div', { class: 'rline' }, el('b', { text: 'الرتبة: ' }), q.rank || '—'),
          el('div', { class: 'rline' }, el('b', { text: 'الديسكورد: ' }), el('span', { dir: 'ltr', text: q.discord || '—' })),
          el('div', { class: 'rline' }, el('b', { text: 'اسم الدخول: ' }), el('span', { dir: 'ltr', text: q.username || q.icName })),
          el('div', { class: 'rline' }, el('b', { text: 'جدول الأفراد: ' }), q.inRoster ? `✓ موجود (${q.inRoster})` : '⚠ غير موجود في الجدول'),
          el('div', { class: 'rmeta', text: 'تاريخ الطلب: ' + whenOf(q.at) }),
        ];
        if (q.status === 'pending') {
          const pb = permBox([]);
          const wp = wingPicker({}, TEAMS);
          const reason = el('input', { type: 'text', placeholder: 'سبب الرفض (اختياري)', maxlength: 400 });
          items.push(
            el('b', { text: 'الصلاحيات التي تعطيها له' }), pb.node, wp.node,
            el('div', { class: 'mbtns' }, tb('✓ قبول وإنشاء الحساب', async () => {
              const perms = pb.get();
              const b = await call('signup/' + q.id + '/accept', 'POST', { perms, role: presetOf(perms), wings: wp.get() });
              if (b) { load(); msg.textContent = `تم إنشاء حساب ${q.icName} ✓ — يدخل باسمه داخل الرول وكلمة السر التي اختارها.`; }
            }, 'pri')),
            reason,
            el('div', { class: 'mbtns' }, tb('✕ رفض', async () => {
              const b = await call('signup/' + q.id + '/reject', 'POST', { reason: reason.value });
              if (b) { load(); msg.textContent = 'تم رفض الطلب.'; }
            }, 'danger')));
        } else {
          items.push(
            el('div', { class: 'rmeta', text: `${q.status === 'accepted' ? '✓ تم القبول' : '✕ مرفوض' + (q.reason ? ' — ' + q.reason : '')} · ${whenOf(q.decidedAt)}${q.decidedBy ? ' · بواسطة ' + q.decidedBy : ''}` }),
            el('div', { class: 'mbtns' }, tb('🗑 حذف من السجل', async () => { const b = await call('signup/' + q.id, 'DELETE'); if (b) load(); })));
        }
        return el(inModal ? 'div' : 'article', { class: inModal ? 'strk-item' : 'rcard ' + (q.status === 'pending' ? 'pending' : q.status === 'accepted' ? 'accepted' : 'rejected') }, ...items);
      };
      const draw = (reqs) => {
        // الطلبات المنتهية (مقبولة/مرفوضة) تنتقل تلقائياً إلى «اللوج» فور البتّ فيها، فهذه القائمة تبقى خفيفة دائماً
        const pend = reqs.filter((q) => q.status === 'pending').reverse();
        list.replaceChildren(
          el('h3', { text: `طلبات جديدة (${pend.length})` }),
          ...(pend.length ? pend.map(card) : [el('div', { class: 'rf-hint', text: 'لا توجد طلبات جديدة.' })]),
          el('div', { class: 'rf-hint', style: 'margin-top:8px', text: 'الطلبات المنتهية (مقبولة أو مرفوضة) تجدها في قسم «📜 اللوج».' })
        );
      };
      const load = async () => { const b = await call('signup/list', 'GET'); if (b) draw(b.requests || []); };
      list.append(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      api('units', { auth: true }).then((r) => { if (r.ok) TEAMS = r.body.teams || []; }).catch(() => {}).finally(load);
      box.append(list, msg, el('div', { class: 'mbtns', style: 'margin-top:10px' }, tb('👥 كل الحسابات', () => { closeModal(); accountsModal(); }), inModal ? tb('إغلاق', closeModal) : null));
    }
    return box;
  }

  // ---------- اللوج: أرشيف طلبات HR وقبول الحسابات بعد البتّ فيها ----------
  // كل طلب HR أو طلب إنشاء حساب يُقبل أو يُرفض ينتقل هنا تلقائياً من السيرفر فور اتخاذ القرار (ويُحذف من قائمته
  // الأصلية)، فتبقى صفحات «طلبات HR» و«قبول الحسابات» خفيفة وسريعة دائماً بغض النظر عن عدد الطلبات المتراكمة.
  function affairsLogBlock() {
    const root = el('div', { class: 'rep-admin' });
    const st = { list: [], err: '', loaded: false };
    const KIND_LABEL = { hr: 'طلب HR (توثيق رتبة)', signup: 'طلب إنشاء حساب', apply: 'تقديم إلى LSPD' };
    const head = el('h3', { text: 'اللوج' });
    const search = el('input', { type: 'search', placeholder: 'ابحث بالاسم أو الديسكورد…', style: 'margin-bottom:10px' });
    const results = el('div');
    const load = async () => {
      let r = null;
      try { r = await api('affairs-log', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.list = r.body.entries || []; st.err = ''; } else st.err = r ? (r.status === 401 ? 'انتهت الجلسة، سجّل الدخول من جديد' : 'تعذر التحميل') : 'تعذر الاتصال بالخادم';
      st.loaded = true;
      paintResults();
    };
    const cardFor = (e) => {
      const name = e.icName || e.name || '—';
      const ok = e.status === 'accepted';
      const items = [
        el('div', { class: 'rcard-h' }, el('h4', { text: name }), el('span', { class: 'rpts', text: KIND_LABEL[e.kind] || e.kind || '—' })),
        el('div', { class: 'rline' }, el('b', { text: 'الديسكورد: ' }), el('span', { dir: 'ltr', text: e.discord || '—' })),
        e.rank ? el('div', { class: 'rline' }, el('b', { text: 'الرتبة: ' }), e.rank) : null,
        (e.kind === 'hr' && e.proof) ? proofImg(e.proof) : null,
        el('div', { class: 'rline', text: `${ok ? '✓ تم القبول' : '✕ تم الرفض'}${e.reason ? ' — ' + e.reason : ''}` }),
        el('div', { class: 'rmeta', text: `${whenOf(e.decidedAt || e.at)}${e.decidedBy ? ' · بواسطة ' + e.decidedBy : ''}` }),
      ];
      return el('article', { class: 'rcard ' + (ok ? 'accepted' : 'rejected') }, ...items.filter(Boolean));
    };
    const low = (s) => String(s || '').trim().toLowerCase();
    const paintResults = () => {
      const q = low(search.value);
      const shown = st.list.filter((e) => !q || low(e.icName || e.name || '').includes(q) || low(e.discord || '').includes(q));
      head.textContent = `اللوج (${shown.length}${shown.length !== st.list.length ? ' من ' + st.list.length : ''})`;
      results.replaceChildren(...[
        st.err ? el('div', { class: 'err-t' }, el('span', { text: st.err + ' ' }), el('button', { class: 'tb', type: 'button', onclick: () => { st.loaded = false; st.err = ''; paintResults(); load(); } }, 'إعادة المحاولة')) : null,
        ...(st.loaded ? (shown.length ? shown.map(cardFor) : [el('div', { class: 'rf-hint', text: st.list.length ? 'لا توجد نتائج مطابقة.' : 'لا يوجد شيء في اللوج بعد — أي طلب HR أو حساب يُقبل أو يُرفض بيطلع هنا تلقائياً.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
      ].filter(Boolean));
    };
    search.addEventListener('input', paintResults);
    root.append(head, search, results);
    paintResults();
    load();
    return root;
  }

  // ---------- التقديم إلى LSPD ----------
  const APPLY_ERR = {
    closed: 'التقديم مغلق حالياً.', bad_name: 'اكتب اسم شخصيتك داخل الرول (3 أحرف على الأقل).', bad_discord: 'اكتب اسم الديسكورد / صاحب التكت.',
    bad_age: 'العمر غير صحيح.', already_member: 'هذا الاسم موجود مسبقاً ضمن أفراد LSPD.', already_pending: 'لديك طلب قيد المراجعة بالفعل.',
    rejected_this_round: 'تم رفض طلبك في هذه الجولة، قدّم في التقديم القادم.', rate_limited: 'محاولات كثيرة، حاول لاحقاً.', full: 'الطلبات ممتلئة حالياً.',
  };
  function applyFormBlock() {
    const root = el('div', { class: 'rep' });
    const box = el('div', { class: 'rep-form' });
    root.append(box);
    const f = { icName: '', discord: '', age: '', experience: '', why: '' };
    let msg = '', done = false, busy = false;
    const paint = (open) => {
      if (done) return box.replaceChildren(el('div', { class: 'note', text: '✓ تم إرسال طلبك إلى الأكاديمية. سيتم التواصل معك بعد الاختبار.' }));
      if (!open) return box.replaceChildren(el('div', { class: 'note warn', text: 'التقديم إلى LSPD مغلق حالياً. تابع الإعلانات لمعرفة موعد فتح التقديم.' }));
      const inp = (id, label, key, ph, type = 'text') => {
        const i = el('input', { id, type, placeholder: ph, value: f[key] });
        i.addEventListener('input', () => { f[key] = i.value; });
        return field(label, id, i);
      };
      const ta = (id, label, key, ph) => {
        const t = el('textarea', { id, class: 'ta', placeholder: ph, rows: 3 });
        t.value = f[key];
        t.addEventListener('input', () => { f[key] = t.value; });
        return field(label, id, t);
      };
      box.replaceChildren(...[
        el('div', { class: 'note', text: 'التقديم مفتوح. عبّئ المعلومات بدقة وسيصل طلبك تلقائياً إلى الأكاديمية.' }),
        inp('ap-ic', '1. اسم شخصيتك داخل الرول', 'icName', 'الاسم الأول والأخير'),
        inp('ap-dc', '2. اسم الديسكورد / صاحب التكت', 'discord', 'مثال: user#0000'),
        inp('ap-age', '3. العمر (الحقيقي)', 'age', 'مثال: 18', 'number'),
        ta('ap-exp', '4. خبرتك السابقة في الشرطة (اختياري)', 'experience', 'سيرفرات أو رتب سابقة…'),
        ta('ap-why', '5. لماذا تريد الانضمام؟ (اختياري)', 'why', ''),
        msg ? el('div', { class: 'err-t', text: msg }) : null,
        el('button', { class: 'tb pri big', type: 'button', text: busy ? '…' : 'إرسال الطلب', onclick: submit }),
      ].filter(Boolean));
    };
    const submit = async () => {
      if (busy) return;
      busy = true; msg = ''; paint(true);
      let r = null;
      try { r = await api('apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) }); } catch { r = null; }
      busy = false;
      if (r && r.ok) { done = true; paint(true); return; }
      msg = r ? APPLY_ERR[r.body.error] || 'تعذر الإرسال' : 'تعذر الاتصال بالخادم';
      if (r && r.body.error === 'closed') return paint(false);
      paint(true);
    };
    box.replaceChildren(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
    api('apply/status').then((r) => paint(!!(r.ok && r.body.open))).catch(() => paint(false));
    return root;
  }

  // قبول الأفراد يلتزم بخانات الجدول (الخادم يختار أول خانة فاضية في الرتبة)
  const SLOT_HINT = 'رقم الشارة (اختياري — اتركه فارغاً ليأخذ أول خانة فاضية في الجدول)';
  const SLOT_ERR = {
    rank_full: 'لا توجد خانة فاضية في جدول هذه الرتبة. أضف خانة في الجدول أولاً.',
    badge_not_free: 'رقم الشارة هذا ليس خانة فاضية في جدول الرتبة. اتركه فارغاً أو اكتب رقم خانة فاضية.',
    badge_taken: 'رقم الشارة هذا مستخدم لشخص آخر.',
  };

  function applyInboxBlock() {
    const root = el('div', { class: 'rep-admin' });
    const st = { open: false, list: [], ranks: ['Cadet', 'Officer I'], busy: '', err: '', loaded: false };
    const hdr = { 'Content-Type': 'application/json' };
    const act = async (path, body, okMsg) => {
      st.busy = path; st.err = ''; paint();
      let r = null;
      try { r = await api(path, { method: 'POST', auth: true, headers: hdr, body: JSON.stringify(body || {}) }); } catch { r = null; }
      st.busy = '';
      if (!r || !r.ok) st.err = r ? ({ no_reason: 'اكتب سبب الرفض', already_member: 'هذا الاسم موجود في الجدول', no_table: 'لم أجد جدول هذه الرتبة في الأفراد', already_decided: 'تم البت في الطلب مسبقاً', unauthorized: 'انتهت الجلسة، سجّل الدخول من جديد', ...SLOT_ERR }[r.body.error] || 'تعذر التنفيذ') : 'تعذر الاتصال بالخادم';
      else if (okMsg) toast(okMsg);
      await load();
    };
    const load = async () => {
      let r = null;
      try { r = await api('apply/list', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.open = r.body.open; st.list = r.body.applications || []; if (r.body.ranks && r.body.ranks.length) st.ranks = r.body.ranks; st.loaded = true; }
      else if (r && r.status === 401) st.err = 'انتهت الجلسة، سجّل الدخول من جديد';
      paint();
      if (r && r.ok && S.data) { try { await loadContent(); } catch {} }
    };
    const cardFor = (a) => {
      const pend = a.status === 'pending';
      const c = el('article', { class: 'rcard ' + a.status });
      addKids(c,
        el('div', { class: 'rcard-h' }, el('h4', { text: a.icName }), el('span', { class: 'rpts', text: pend ? 'قيد المراجعة' : a.status === 'accepted' ? 'مقبول' : 'مرفوض' })),
        el('div', { class: 'rline' }, el('b', { text: 'الديسكورد / التكت: ' }), a.discord),
        el('div', { class: 'rline' }, el('b', { text: 'العمر: ' }), String(a.age)),
        a.experience ? el('div', { class: 'rline' }, el('b', { text: 'الخبرة: ' }), a.experience) : null,
        a.why ? el('div', { class: 'rline' }, el('b', { text: 'سبب الانضمام: ' }), a.why) : null,
        el('div', { class: 'rmeta', text: whenOf(a.at) })
      );
      if (pend) {
        const rank = el('select', { class: 'sel' }, ...st.ranks.map((r) => el('option', { value: r, text: 'يُقبل برتبة ' + r })));
        const badge = el('input', { type: 'text', placeholder: SLOT_HINT, style: 'margin-top:6px' });
        const reason = el('textarea', { class: 'ta', rows: 2, placeholder: 'سبب الرفض (مطلوب عند الرفض)' });
        addKids(c,
          el('div', { class: 'rf' }, rank, badge),
          el('div', { class: 'tools' }, tb(st.busy ? '…' : '✓ قبول وإضافته للجدول', () => act('apply/' + a.id + '/accept', { rank: rank.value, badge: badge.value }, 'تم القبول وإضافته إلى جدول الأفراد'), 'pri')),
          el('div', { class: 'rf' }, reason),
          el('div', { class: 'tools' }, tb('✕ رفض مع السبب', () => act('apply/' + a.id + '/reject', { reason: reason.value }, 'تم الرفض'), 'del'))
        );
      } else {
        addKids(c,
          el('div', { class: 'rline', text: `${a.status === 'accepted' ? 'قُبل كـ ' + a.rank : 'رُفض'} · ${whenOf(a.decidedAt)}${a.decidedBy ? ' · بواسطة ' + a.decidedBy : ''}` }),
          a.reason ? el('div', { class: 'rline note-t', text: 'السبب: ' + a.reason }) : null,
          can('cancel') ? el('div', { class: 'tools' }, tb('حذف من السجل', async () => {
            if (!confirm('حذف هذا الطلب من السجل؟')) return;
            try { await api('apply/' + a.id, { method: 'DELETE', auth: true }); } catch {}
            await load();
          }, 'del')) : null
        );
      }
      return c;
    };
    const paint = () => {
      const pend = st.list.filter((a) => a.status === 'pending').reverse();
      const done = st.list.filter((a) => a.status !== 'pending').slice(0, 30);
      root.replaceChildren(...[
        el('div', { class: 'rcard' },
          el('div', { class: 'rcard-h' }, el('h4', { text: 'التقديم إلى LSPD' }), el('span', { class: 'rpts', text: st.open ? 'مفتوح' : 'مغلق' })),
          el('div', { class: 'rline', text: st.open ? 'يظهر النموذج للجميع ويستقبل الطلبات.' : 'النموذج يظهر للجميع كـ «التقديم مغلق».' }),
          el('div', { class: 'tools' }, tb(st.open ? '⏹ إغلاق التقديم' : '▶ فتح التقديم', () => act('apply/toggle', { open: !st.open }, st.open ? 'تم إغلاق التقديم' : 'تم فتح التقديم'), st.open ? 'del' : 'pri'))),
        st.err ? el('div', { class: 'err-t', text: st.err }) : null,
        el('h3', { text: `طلبات جديدة (${pend.length})` }),
        ...(st.loaded ? (pend.length ? pend.map(cardFor) : [el('div', { class: 'rf-hint', text: 'لا توجد طلبات قيد المراجعة.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
        done.length ? el('h3', { text: 'طلبات التقديم المنتهية' }) : null,
        ...done.map(cardFor),
      ].filter(Boolean));
    };
    paint();
    load();
    return root;
  }

  // ---------- HR · الوحدات · وزارة العدل · إحصائيات الشؤون ----------
  function ensureExtras(d) {
    const secs = d.sections;
    const has = (id) => secs.some((s) => s.id === id);
    const after = (id, sec) => { const i = secs.findIndex((s) => s.id === id); secs.splice(i < 0 ? secs.length : i + 1, 0, sec); };
    // ميزة HR (توثيق الرتبة بصورة) أُلغيت بالكامل بطلب العميل — نشيل قسمها لو كان موجود بمحتوى قديم محفوظ.
    { const i = secs.findIndex((s) => s.id === 'sec-hr'); if (i >= 0) secs.splice(i, 1); }
    // "رفع تقارير النقاط" (تقرير جماعي: مسؤول + مشتركون + حالة بنقاط) اندمج داخل MDT (وضع "تقرير جماعي" بصفحة الـMDT،
    // والمراجعة من "الشؤون ← تقارير MDT") بطلب العميل — نشيل أي تبويب قديم فيه هذا النموذج لو كان موجود بمحتوى محفوظ.
    for (const s of secs) if (Array.isArray(s.tabs)) s.tabs = s.tabs.filter((t) => !(t.blocks || []).some((b) => b.type === 'report' || b.type === 'reportInbox'));
    const teamsTab = { id: 'tab-teams', title: 'الفرق', en: 'TEAMS', blocks: [{ type: 'units' }] };
    const jrepTab = { id: 'tab-jrep', title: 'تقرير لوزارة العدل', en: 'JUSTICE REPORT', blocks: [{ type: 'text', text: 'اختر رتبة الشخص ثم اسمه واكتب تقريرك. يُحفظ التقرير عندك وعند المستلم.' }, { type: 'justice' }] };
    if (!has('sec-units')) after('sec-11', { id: 'sec-units', title: 'الونقات', en: 'WINGS', unitsOnly: true,
      blocks: [{ type: 'note', text: WINGS_NOTE, tone: 'info' }],
      tabs: [teamsTab, jrepTab] });
    const su = secs.find((s) => s.id === 'sec-units');
    if (su) {
      su.tabs = (su.tabs || []).filter((t) => t.id !== 'tab-swat' && t.id !== 'tab-gang');
      if (!su.tabs.some((t) => t.id === 'tab-teams')) su.tabs.unshift(teamsTab);
      if (!su.tabs.some((t) => t.id === 'tab-jrep')) su.tabs.push(jrepTab);
      // هذا القسم صار «ونقات LSPD»: مسؤول الونقات ورؤساء الونقات يعطون الونقات للأفراد
      if (su.title === 'الوحدات الخاصة' || su.title === 'الفرق الخاصة') su.title = 'الونقات';
      if (su.title === 'الونقات') su.en = 'LSPD WINGS';
      const tt = su.tabs.find((t) => t.id === 'tab-teams');
      if (tt) { if (tt.title === 'الفرق' || tt.title === 'الونقات') { tt.title = 'الونقات'; tt.en = 'LSPD WINGS'; } tt.blocks = (tt.blocks || []).map((b) => (b.type === 'units' && !b.wing ? { type: 'lspdWings' } : b)); }
      for (const b of su.blocks || []) if (b.type === 'note' && (/يظهر فقط لرئيس الشرطة وحسابات الفرق الخاصة/.test(b.text || '') || b.text === WINGS_NOTE_OLD)) b.text = WINGS_NOTE;
    }
    // MDT للعسكري (يظهر بعد تسجيل الدخول بحسابه)
    if (!has('sec-mdt')) after('sec-4', { id: 'sec-mdt', title: 'MDT', en: 'MOBILE DATA TERMINAL', mdtOnly: true, blocks: [{ type: 'mdt' }] });
    // قسم التحقيقات (Detective): يظهر لمن عنده صلاحية «التحقيقات»
    if (!has('sec-detective')) after(has('sec-units') ? 'sec-units' : 'sec-mdt', { id: 'sec-detective', title: 'Detective', en: 'INVESTIGATIONS & CASES', detectiveOnly: true,
      blocks: [{ type: 'note', tone: 'info', text: DET_NOTE }],
      tabs: [
        { id: 'tab-det-inv', title: 'التحقيقات والقضايا', en: 'INVESTIGATIONS', blocks: [{ type: 'detInv' }] },
        { id: 'tab-det-net', title: 'الشبكة الإجرامية', en: 'CRIMINAL NETWORK', blocks: [{ type: 'detNet' }] },
        { id: 'tab-det-cases', title: 'سجل قضايا MDT', en: 'CASE RECORDS', blocks: [{ type: 'text', text: 'كل القضايا المرفوعة من الـ MDT. ابحث باسم المتهم أو رقم بصمته.' }, { type: 'casesSearch' }] },
      ] });
    const det = secs.find((s) => s.id === 'sec-detective');
    if (det) {
      det.tabs = det.tabs || [];
      if (!det.tabs.some((t) => t.id === 'tab-det-access')) det.tabs.push({ id: 'tab-det-access', title: 'الأعضاء والصلاحيات', en: 'MEMBERS & ACCESS', blocks: [{ type: 'text', text: TEAM_ACCESS_TEXT }, { type: 'wingAccess', wing: 'detective' }] });
      for (const b of det.blocks || []) if (b.type === 'note' && /صلاحية «قسم التحقيقات»|ونق الـ Detective/.test(b.text || '')) b.text = DET_NOTE;
    }
    // قسم السوات القديم (من نسخة سابقة) ← صار Gang Unit
    const oldSwat = secs.findIndex((s) => s.id === 'sec-swat' && (s.blocks || []).some((b) => b.type === 'heading' && b.text === 'SWAT · Special Weapons And Tactics'));
    if (oldSwat >= 0) secs.splice(oldSwat, 1);
    // الفِرق: كل فرقة لها قسم خاص ما يشوفه إلا أعضاؤها (team = معرّف الفرقة)
    const teamTabs = teamTabsOf;
    if (!has('sec-gangunit')) after(has('sec-detective') ? 'sec-detective' : 'sec-units', { id: 'sec-gangunit', title: 'Gang Unit', en: 'ANTI-GANG UNIT', team: 'gang', blocks: GANG_BLOCKS(), tabs: teamTabs('gang') });
    if (!has('sec-team-swat')) after('sec-gangunit', { id: 'sec-team-swat', title: 'SWAT', en: 'SPECIAL WEAPONS AND TACTICS', team: 'swat', blocks: SWAT_BLOCKS(), tabs: teamTabs('swat') });
    for (const s of secs) {
      if (s.id === 'sec-detective') s.team = 'detective';
      if (s.id === 'sec-gangunit') { s.team = 'gang'; delete s.gangOnly; }
      if (s.team) for (const t of s.tabs || []) {
        if (t.title === 'جدول الونق') { t.title = 'جدول الفرقة'; t.en = 'TEAM ROSTER'; }
        if (t.title === 'الصلاحيات' && (t.blocks || []).some((b) => b.type === 'wingAccess')) { t.title = 'الأعضاء والصلاحيات'; t.en = 'MEMBERS & ACCESS'; for (const b of t.blocks) if (b.type === 'text') b.text = TEAM_ACCESS_TEXT; }
      }
    }
    for (const b of (secs.find((s) => s.id === 'sec-gangunit') || {}).blocks || []) if (b.type === 'note' && /ونق الـ Gang Unit/.test(b.text || '')) b.text = GANG_NOTE;
    // الإعلانات: للعساكر فقط (مو الزوار)
    if (!has('sec-announce')) after('sec-mdt', { id: 'sec-announce', title: 'الإعلانات', en: 'ANNOUNCEMENTS', loginOnly: true, blocks: [{ type: 'announcements' }] });
    // طلبات الحسابات: قسم للأدمن فقط
    // قسم مستقل وواضح، أول شي تحت الرئيسية (مو داخل الشؤون ولا نافذة إعدادات)، بعدد الطلبات على اسمه مباشرة
    if (!has('sec-accounts')) after('sec-1', { id: 'sec-accounts', title: '✅ قبول الحسابات', en: 'ACCOUNT REQUESTS', siteOnly: true, blocks: [{ type: 'text', text: 'الأشخاص اللي طلبوا إنشاء حساب: معلومات حساب كل شخص، وتختار صلاحياته وفرقته ثم «قبول» أو «رفض». الحساب يصير فعلياً بعد القبول، وتقدر تحذفه في أي وقت من «كل الحسابات».' }, { type: 'signupInbox' }] });
    else {
      const i = secs.findIndex((x) => x.id === 'sec-accounts');
      const sec = secs[i];
      sec.title = '✅ قبول الحسابات';
      const homeIdx = secs.findIndex((x) => x.id === 'sec-1');
      if (i !== homeIdx + 1) { secs.splice(i, 1); secs.splice(secs.findIndex((x) => x.id === 'sec-1') + 1, 0, sec); }
    }
    if (!has('sec-memberprofiles')) {
      const j = secs.findIndex((x) => x.id === 'sec-accounts');
      secs.splice(j + 1, 0, { id: 'sec-memberprofiles', title: '🗂 حسابات الأفراد', en: 'PERSONNEL FILES', affairsOnly: true, blocks: [
        { type: 'text', text: 'ملف كل عسكري باسمه داخل الرول: نقاطه، ستريكاته الفعّالة، وما صار له من تقارير وقضايا — بدون ديسكورد ولا اسم تسجيل دخوله.' },
        { type: 'memberProfiles' },
      ] });
    }
    // اللوج: أرشيف طلبات HR وقبول الحسابات بعد البتّ فيها (تنتقل هنا أوتوماتيكياً من السيرفر فور القبول/الرفض)
    if (!has('sec-log')) {
      const j = secs.findIndex((x) => x.id === 'sec-memberprofiles');
      secs.splice((j >= 0 ? j : secs.findIndex((x) => x.id === 'sec-accounts')) + 1, 0, { id: 'sec-log', title: '📜 اللوج', en: 'ACTIVITY LOG', siteOnly: true, blocks: [
        { type: 'text', text: 'أرشيف كل طلبات HR وطلبات إنشاء الحساب بعد قبولها أو رفضها — تُنقل هنا تلقائياً فور اتخاذ القرار، حتى تبقى صفحتا «قبول الحسابات» و«طلبات HR» خفيفتين وسريعتين دائماً مهما تراكمت الطلبات.' },
        { type: 'affairsLog' },
      ] });
    }
    // إعادة الهيكلة للقطاع: تدريب وتقييم شفهي بأسئلة الاختبار الرسمي + ترقية/تنزيل عبر موافقة المشرف
    if (!has('sec-training')) after(has('sec-mdt') ? 'sec-mdt' : 'sec-4', { id: 'sec-training', title: 'إعادة الهيكلة للقطاع', en: 'SECTOR RESTRUCTURING', trainingOnly: true,
      blocks: [
        { type: 'note', tone: 'info', text: 'غرفة تقييم وتدريب العساكر: مدرّب مُعيَّن يسمع إجابات المتدرب على أسئلة الاختبار الرسمي نفسها شفهياً ويسجّلها، ثم يُرسل التقرير إلى مشرف (صلاحية الترقية) ليوافق عليه فتُطبَّق الرتبة المقترحة تلقائياً ترقيةً أو تنزيلاً.' },
      ],
      tabs: [
        { id: 'tab-tr-eval', title: 'تقييم متدرب', en: 'EVALUATE TRAINEE', blocks: [{ type: 'trainingEval' }] },
        { id: 'tab-tr-review', title: 'مراجعة التقارير', en: 'REVIEW REPORTS', blocks: [{ type: 'trainingReview' }] },
        { id: 'tab-tr-settings', title: 'إعدادات الغرفة', en: 'ROOM SETTINGS', blocks: [{ type: 'trainingSettings' }] },
      ] });
    // طلبات داخلية إلى فرقة أو حساب فرد: صلاحية تُمنح للحساب (مثلاً وزير العدل) فتسمح له بإرسال رسالة/مهمة لفرقة معيّنة أو لشخص محدد
    if (!has('sec-requests')) after('sec-training', { id: 'sec-requests', title: '📨 الطلبات الداخلية', en: 'INTERNAL REQUESTS', loginOnly: true,
      blocks: [{ type: 'note', tone: 'info', text: 'إرسال طلب أو مهمة نصية إلى فرقة كاملة (يشوفها كل أعضائها) أو إلى حساب فرد محدد. صلاحية الإرسال تُعطى لكل حساب من «حسابات الأفراد»، وتظهر كل فرقة جديدة كخيار تلقائياً دون أي إعداد إضافي.' }],
      tabs: [
        { id: 'tab-req-send', title: 'إرسال طلب', en: 'SEND REQUEST', blocks: [{ type: 'reqCompose' }] },
        { id: 'tab-req-inbox', title: 'الواردة والمُرسلة', en: 'INBOX', blocks: [{ type: 'reqInbox' }] },
      ] });
    // الإجازات: طلب إجازة (للعساكر) + لوحة الإجازات (لكل من سجّل دخول)
    if (!has('sec-leave')) after('sec-mdt', { id: 'sec-leave', title: 'طلب إجازة', en: 'LEAVE REQUEST', mdtOnly: true, blocks: [{ type: 'leaveForm' }] });
    if (!has('sec-leaves')) after('sec-leave', { id: 'sec-leaves', title: 'الإجازات', en: 'ON LEAVE', loginOnly: true, blocks: [{ type: 'text', text: 'العساكر اللي عندهم إجازة مقبولة حالياً أو قادمة.' }, { type: 'leaveBoard' }] });
    if (!has('sec-justice')) after('sec-units', { id: 'sec-justice', title: 'وزارة العدل', en: 'MINISTRY OF JUSTICE', justiceOnly: true,
      blocks: [{ type: 'text', text: 'التقارير المرفوعة إليك من الوحدات الخاصة.' }, { type: 'justice' }] });
    const aff = secs.find((s) => s.id === 'sec-11');
    if (aff) {
      if (!aff.blocks.some((b) => b.type === 'affStats')) aff.blocks.unshift({ type: 'affStats' });
      aff.tabs = aff.tabs || [];
      // ميزة HR أُلغيت بالكامل بطلب العميل — نشيل تبويبها لو كان موجود بمحتوى قديم محفوظ، واستبدلناها بـ"إصدار أمر استدعاء".
      aff.tabs = aff.tabs.filter((t) => t.id !== 'tab-hr');
      if (!aff.tabs.some((t) => t.id === 'tab-summons')) aff.tabs.unshift({ id: 'tab-summons', title: 'إصدار أمر استدعاء', en: 'SUMMONS ORDER', blocks: [{ type: 'text', text: 'اختر الشخص اللي ينفّذ المحكمة، اكتب اسم (أو أسماء) الطرف المطلوب حضوره، والوقت المقترح، ثم أصدر الأمر.' }, { type: 'summons' }] });
      // تقارير MDT في تبويب لحالها (بعد تقارير النقاط) — ويشمل الآن تقارير النقاط الجماعية بعد دمجها مع MDT
      const MDT_TAB_HINT = 'تقارير العساكر المرفوعة من الـ MDT، بما فيها تقارير النقاط الجماعية (مسؤول + مشتركون). عند القبول تنضاف النقاط تلقائياً ويُسجَّل اسمك في سجل المراجعة.';
      if (!aff.tabs.some((t) => t.id === 'tab-mdt')) {
        const i = aff.tabs.findIndex((t) => (t.blocks || []).some((b) => b.type === 'reportInbox'));
        aff.tabs.splice(i < 0 ? Math.min(1, aff.tabs.length) : i + 1, 0, { id: 'tab-mdt', title: 'تقارير MDT', en: 'MDT REPORTS', blocks: [{ type: 'text', text: MDT_TAB_HINT }, { type: 'mdtInbox' }] });
      } else {
        const tm = aff.tabs.find((t) => t.id === 'tab-mdt');
        const tb2 = (tm.blocks || []).find((b) => b.type === 'text');
        if (tb2) tb2.text = MDT_TAB_HINT;
      }
      // قضايا MDT في تبويب لحالها
      if (!aff.tabs.some((t) => t.id === 'tab-cases')) {
        const i = aff.tabs.findIndex((t) => t.id === 'tab-mdt');
        aff.tabs.splice(i < 0 ? aff.tabs.length : i + 1, 0, { id: 'tab-cases', title: 'قضايا MDT', en: 'MDT CASES', blocks: [{ type: 'text', text: 'القضايا اللي رفعها العساكر. النقطة تنحسب للعسكري مباشرة، وإذا فيها غلط اضغط «رفض» فتنسحب منه.' }, { type: 'casesInbox' }] });
      }
      // الفصل (مع سبب): ينشال من الجدول ويفقد ونقاته وصلاحياته
      if (!aff.tabs.some((t) => t.id === 'tab-dismiss')) aff.tabs.push({ id: 'tab-dismiss', title: 'الفصل', en: 'DISMISSAL', blocks: [{ type: 'text', text: 'فصل عسكري مع ذكر السبب: ينشال اسمه من جدول الأفراد، وتنشال منه كل الونقات، ويفقد حسابه كل الصلاحيات والفِرق.' }, { type: 'dismiss' }] });
      // الإجازات في تبويب لحالها
      if (!aff.tabs.some((t) => t.id === 'tab-leaves')) {
        const i = aff.tabs.findIndex((t) => t.id === 'tab-cases');
        aff.tabs.splice(i < 0 ? aff.tabs.length : i + 1, 0, { id: 'tab-leaves', title: 'الإجازات', en: 'LEAVES', blocks: [{ type: 'text', text: 'طلبات الإجازة: متى تبدأ ومتى تنتهي وكم المدة. عند القبول تطلع علامة صفراء عند العسكري في جدول الأفراد، وتقدر تشيلها من هنا.' }, { type: 'leaveInbox' }] });
      }
    }
  }
  const DET_NOTE = 'قسم التحقيقات (Detective) مخصص للقضايا والتحقيقات وتتبّع عناصر الشبكات الإجرامية. يظهر فقط للأدمن ولأعضاء فرقة الـ Detective (Chief / Deputy / Supervisor / عضو).';
  const GANG_NOTE = 'هذا القسم يظهر فقط لأعضاء فرقة الـ Gang Unit. الـ Chief والـ Deputy والـ Supervisor يضيفون أعضاء من تبويب «الأعضاء والصلاحيات».';
  const TEAM_ACCESS_TEXT = 'مسؤول الفرقة (Chief) ونائبه (Deputy) والمشرف (Supervisor) يضيفون أعضاء للفرقة عشان يشوفون قسمها وجدولها — كل واحد يعطي رتبة أقل منه فقط.';
  const WINGS_NOTE_OLD = 'هذا القسم يظهر فقط للأدمن ولأعضاء الونقات. كل عضو يشوف ونقاته فقط، وقائد الونق يعدّل جدول ونقه وأموره الخاصة.';
  const SWAT_BLOCKS = () => [
    { type: 'heading', text: 'SWAT · Special Weapons And Tactics' },
    { type: 'text', text: 'فرقة السوات (SWAT) هي الوحدة التكتيكية الخاصة في LSPD، وتختص بالعمليات عالية الخطورة: المداهمات، وتحرير الرهائن، والتعامل مع المتحصّنين والمسلحين، وتنفيذ أوامر القبض الخطرة.' },
    { type: 'note', tone: 'info', text: 'هذا القسم يظهر فقط لأعضاء فرقة SWAT. الـ Chief والـ Deputy والـ Supervisor يضيفون أعضاء من تبويب «الأعضاء والصلاحيات».' },
  ];
  const GANG_BLOCKS = () => [
    { type: 'heading', text: 'Gang Unit · وحدة مكافحة العصابات' },
    { type: 'text', text: 'الـ Gang Unit هي الوحدة المتخصصة في LSPD بمكافحة العصابات والتنظيمات الإجرامية. تعمل على رصد نشاط العصابات وتتبّع أفرادها وقادتها ومناطق نفوذها، وجمع المعلومات الاستخباراتية عنها، والتدخل لإيقاف جرائمها قبل وقوعها، بالتنسيق مع قسم التحقيقات (Detective) وبقية الوحدات.' },
    { type: 'heading', text: 'مهام الـ Gang Unit · Duties' },
    { type: 'text', text: '• رصد العصابات وتحديد مناطق نفوذها وأفرادها وقادتها.\n• جمع المعلومات عن تحركات العصابات وتجارتها (الأسلحة والممنوعات).\n• مداهمة أوكار العصابات والقبض على المطلوبين من أفرادها.\n• التعامل مع حروب العصابات وإطلاق النار بينها وفضّ التجمعات المسلحة.\n• التنسيق مع Detective في القضايا المرتبطة بالشبكات الإجرامية.\n• متابعة أفراد العصابات بعد الإفراج عنهم ومنع عودتهم للنشاط الإجرامي.' },
    { type: 'note', tone: 'info', text: GANG_NOTE },
  ];
  const WINGS_NOTE = 'ونقات LSPD: Interceptor · Air Ship · Motorcycle · Dispatch · Negotiation. مسؤول الونقات يعيّن رئيس لكل ونق، ورئيس الونق يعطي ونقه للأفراد فيطلع عندهم في جدول الأفراد. الونق ما يعطي صلاحيات في الموقع.';

  const toDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
  const secImgCache = new Map();
  async function secureImg(id, img) {
    try {
      let u = secImgCache.get(id);
      if (!u) {
        const res = await fetch('/api/secure-img/' + id, { headers: { Authorization: 'Bearer ' + S.token }, cache: 'no-store' });
        if (!res.ok) throw new Error('x');
        u = URL.createObjectURL(await res.blob());
        secImgCache.set(id, u);
      }
      img.src = u;
      img.onclick = () => lightbox(u);
    } catch { img.replaceWith(el('div', { class: 'rf-hint', text: 'تعذر تحميل الصورة' })); }
  }
  const proofImg = (id) => { const i = el('img', { class: 'proof', alt: 'صورة', loading: 'lazy' }); secureImg(id, i); return i; };
  function proofPicker(f) {
    const box = el('div', { class: 'proofbox' });
    const paint = () => box.replaceChildren(
      f.url ? el('img', { src: f.url, class: 'proof', alt: 'معاينة' }) : el('div', { class: 'rf-hint', text: 'لم تختر صورة بعد' }),
      tb(f.url ? 'تغيير الصورة' : '📎 اختر صورة', async () => {
        const file = await pickFile();
        if (!file) return;
        try { f.blob = await prepImage(file); if (f.url) URL.revokeObjectURL(f.url); f.url = URL.createObjectURL(f.blob); } catch (e) { toast(e.message || 'تعذر قراءة الصورة'); }
        paint();
      }, 'gold'));
    paint();
    return box;
  }
  const TOO_BIG = 3_900_000;

  function hrFormBlock() {
    const root = el('div', { class: 'rep-form' });
    const f = { name: '', discord: '', rank: '', blob: null, url: '' };
    let ranks = null, busy = false, msg = '', done = false;
    const ERR = { bad_name: 'اكتب اسمك (3 أحرف على الأقل)', bad_discord: 'اكتب اسم حسابك في الديسكورد (لإعطائك الرتبة هناك)', bad_rank: 'اختر رتبتك', bad_image: 'ارفع صورة صالحة', too_large: 'الصورة كبيرة، صغّرها', already_member: 'هذا الاسم موجود مسبقاً في جدول الأفراد', already_pending: 'لديك طلب قيد المراجعة بنفس الاسم', rate_limited: 'محاولات كثيرة، حاول بعد قليل', full: 'الطلبات ممتلئة حالياً' };
    const submit = async () => {
      if (busy) return;
      msg = '';
      if (f.name.trim().length < 3) msg = ERR.bad_name; else if (f.discord.trim().length < 2) msg = ERR.bad_discord; else if (!f.rank) msg = ERR.bad_rank; else if (!f.blob) msg = 'ارفع صورة تثبت رتبتك'; else if (f.blob.size > TOO_BIG) msg = ERR.too_large;
      if (msg) return paint();
      busy = true; paint();
      let r = null;
      try { r = await api('hr', { method: 'POST', timeout: 60000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: f.name, discord: f.discord, rank: f.rank, image: await toDataUrl(f.blob) }) }); } catch { r = null; }
      busy = false;
      if (r && r.ok) { done = true; return paint(); }
      msg = r ? ERR[r.body.error] || 'تعذر الإرسال' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const paint = () => {
      if (done) return root.replaceChildren(el('div', { class: 'note', text: '✓ وصل طلبك إلى الشؤون. بعد مراجعة صورة الإثبات وقبولها يُضاف اسمك تلقائياً إلى جدول الأفراد.' }), tb('طلب جديد', () => { done = false; f.name = ''; f.discord = ''; f.rank = ''; f.blob = null; f.url = ''; paint(); }));
      if (!ranks) return root.replaceChildren(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      const nameI = el('input', { type: 'text', id: 'hr-name', placeholder: 'اسم شخصيتك داخل الرول', maxlength: 40 });
      nameI.value = f.name;
      nameI.addEventListener('input', () => { f.name = nameI.value; });
      const dcI = el('input', { type: 'text', id: 'hr-dc', placeholder: 'اسم حسابك في الديسكورد (لإعطائك الرتبة هناك)', maxlength: 40 });
      dcI.value = f.discord;
      dcI.addEventListener('input', () => { f.discord = dcI.value; });
      root.replaceChildren(...[
        field('الاسم', 'hr-name', nameI),
        field('حسابك في الديسكورد', 'hr-dc', dcI),
        field('رتبتك', 'hr-rank', selectEl('hr-rank', f.rank, [['', 'اختر رتبتك'], ...ranks.map((r) => [r, r])], (v) => { f.rank = v; })),
        field('صورة تثبت رتبتك', 'hr-img', proofPicker(f)),
        msg ? el('div', { class: 'err-t', text: msg }) : null,
        el('button', { class: 'tb pri big', type: 'button', text: busy ? '…' : 'إرسال إلى الشؤون', onclick: submit }),
      ].filter(Boolean));
    };
    paint();
    api('hr/ranks').then((r) => { ranks = (r.ok && r.body.ranks) || []; paint(); }).catch(() => { ranks = []; paint(); });
    return root;
  }

  // ---------- إصدار أمر استدعاء (الشؤون) — بديل ميزة HR الملغاة ----------
  function summonsBlock() {
    const root = el('div', { class: 'rep-admin' });
    const f = { condRank: '', conductorId: '', rows: [{ rank: '', id: '' }] };
    let accounts = null, list = null, note = '', busy = false, msg = '';
    const ERR = { bad_conductor: 'اختر الشخص اللي ينفّذ المحكمة', bad_defendants: 'اختر شخص واحد على الأقل', full: 'القائمة ممتلئة حالياً' };
    const load = async () => {
      let ra = null, rl = null;
      try { [ra, rl] = await Promise.all([api('summons/accounts', { auth: true }), api('summons', { auth: true })]); } catch {}
      accounts = (ra && ra.ok && ra.body.accounts) || [];
      list = (rl && rl.ok && rl.body.list) || [];
      note = (rl && rl.ok && rl.body.note) || '';
      paint();
    };
    const ranksOf = () => rankListClient().filter((r) => (accounts || []).some((a) => a.rank === r));
    const byRank = (r) => (accounts || []).filter((a) => a.rank === r);
    const defName = (id) => { const a = (accounts || []).find((x) => x.id === id); return a ? a.display : ''; };
    const orderText = (s) => `📋 أمر استدعاء\n\nالمحكمة: ${s.conductorName}\nالمستدعى: ${(s.defendants || []).map((d) => d.name).join('، ')}\n\n${note}\n\nصادر من: ${s.issuedBy}`;
    const submit = async () => {
      if (busy) return;
      msg = '';
      const defIds = [...new Set(f.rows.map((r) => r.id).filter(Boolean))];
      if (!f.conductorId) msg = ERR.bad_conductor;
      else if (!defIds.length) msg = ERR.bad_defendants;
      if (msg) return paint();
      busy = true; paint();
      let r = null;
      try { r = await api('summons', { method: 'POST', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conductorId: f.conductorId, defendantIds: defIds }) }); } catch { r = null; }
      busy = false;
      if (r && r.ok) {
        toast('تم إصدار أمر الاستدعاء ✓');
        f.condRank = ''; f.conductorId = ''; f.rows = [{ rank: '', id: '' }];
        list = [r.body.summons, ...(list || [])];
        return paint();
      }
      msg = r ? ERR[r.body.error] || 'تعذر الإصدار' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const paint = () => {
      if (accounts === null) return root.replaceChildren(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      const ranks = ranksOf();
      const condRankSel = selectEl('sm-cond-rank', f.condRank, [['', 'اختر الرتبة'], ...ranks.map((r) => [r, r])], (v) => { f.condRank = v; f.conductorId = ''; paint(); });
      const condList = byRank(f.condRank);
      const condNameSel = selectEl('sm-cond-name', f.conductorId, [['', f.condRank ? 'اختر الاسم' : 'اختر الرتبة أولاً'], ...condList.map((a) => [a.id, a.display])], (v) => { f.conductorId = v; });
      condNameSel.disabled = !f.condRank;
      const defRows = el('div', null, ...f.rows.map((row, i) => {
        const rSel = selectEl('sm-def-rank-' + i, row.rank, [['', 'اختر الرتبة'], ...ranks.map((r) => [r, r])], (v) => { row.rank = v; row.id = ''; paint(); });
        const nList = byRank(row.rank);
        const nSel = selectEl('sm-def-name-' + i, row.id, [['', row.rank ? 'اختر الاسم' : 'اختر الرتبة أولاً'], ...nList.map((a) => [a.id, a.display])], (v) => { row.id = v; });
        nSel.disabled = !row.rank;
        return el('div', { class: 'tools', style: 'margin-bottom:6px' }, rSel, nSel, f.rows.length > 1 ? tb('✕', () => { f.rows.splice(i, 1); paint(); }, 'del') : null);
      }));
      root.replaceChildren(
        el('div', { class: 'rcard' },
          el('div', { class: 'rcard-h' }, el('h4', { text: '📋 إصدار أمر استدعاء جديد' })),
          field('الشخص اللي ينفّذ المحكمة — الرتبة', 'sm-cond-rank', condRankSel),
          field('الاسم', 'sm-cond-name', condNameSel),
          el('div', { class: 'pg-title', style: 'margin-top:10px', text: 'الشخص (أو الأشخاص) المطلوب حضورهم' }),
          defRows,
          f.rows.length < 6 ? tb('＋ إضافة شخص', () => { f.rows.push({ rank: '', id: '' }); paint(); }, 'gold') : null,
          note ? el('div', { class: 'rf-hint', style: 'margin-top:6px', text: 'يُضاف تلقائياً بآخر الأمر: «' + note + '»' }) : null,
          msg ? el('div', { class: 'err-t', text: msg }) : null,
          el('button', { class: 'tb pri big', type: 'button', text: busy ? '…' : '📨 إصدار الأمر', onclick: submit })),
        el('h3', { style: 'margin-top:18px', text: `الأوامر الصادرة (${(list || []).length})` }),
        ...((list && list.length) ? list.map((s) => el('div', { class: 'rcard' },
          el('div', { class: 'rcard-h' }, el('h4', { text: 'المحكمة: ' + s.conductorName }), el('span', { class: 'rpts', text: whenOf(s.at) })),
          el('div', { class: 'rline' }, el('b', { text: 'المستدعى: ' }), (s.defendants || []).map((d) => d.name).join('، ')),
          el('div', { class: 'rline' }, el('b', { text: 'صادر من: ' }), s.issuedBy),
          el('div', { class: 'tools' }, tb('📋 نسخ النص', () => {
            try { navigator.clipboard.writeText(orderText(s)); toast('تم النسخ ✓'); } catch { toast('تعذر النسخ'); }
          })),
        )) : [el('div', { class: 'rf-hint', text: 'لا يوجد أوامر صادرة بعد.' })]),
      );
    };
    paint();
    load();
    return root;
  }

  // ---------- حسابات الأفراد (ملف كل عسكري بدون ديسكورد ولا اسم دخوله) ----------
  function memberProfilesBlock() {
    const root = el('div', { class: 'rep-admin two-pane' });
    const st = { q: '', sel: '' };
    const hdr = { 'Content-Type': 'application/json' };
    const call = async (path, method, body) => {
      let r = null;
      try { r = await api(path, { method, auth: true, headers: hdr, body: body ? JSON.stringify(body) : undefined }); } catch { r = null; }
      return r;
    };
    const kindLabel = { strike: 'ستريك', report: 'تقرير نقاط', case: 'قضية', mdt: 'تقرير MDT', 'case-reject': 'رفض قضية' };

    // النافذة المنبثقة: ملف العسكري + صلاحياته (صلاحيات الموقع / الرتبة / الونق) — نفس شكل البطاقة المطلوب
    function customPermsEditor(initial) {
      const items = (Array.isArray(initial) ? initial : []).map((x) => ({ name: x.name, on: !!x.on }));
      const grp = el('div', { class: 'pcat' });
      const nameInp = el('input', { type: 'text', placeholder: 'اكتب اسم المسمى (مثال: مسؤول الأرشيف)' });
      const paint2 = () => {
        grp.replaceChildren(
          el('div', { class: 'pcat-title', text: '🏷 مسميات (تضيفها أنت بنفسك — بدون أي صلاحية على الموقع)' }),
          el('div', { class: 'pcat-grid' }, ...items.map((it, i) =>
            el('div', { class: 'pill-wrap' },
              tb('✕', () => { items.splice(i, 1); paint2(); }, 'del'),
              pillTog(it.name, it.on, (on) => { it.on = on; })))),
          el('div', { class: 'tools', style: 'margin-top:8px' }, nameInp, tb('＋ إضافة', () => {
            const v = nameInp.value.trim();
            if (!v) return;
            items.push({ name: v, on: true });
            nameInp.value = '';
            paint2();
          }, 'gold')));
      };
      paint2();
      return { node: grp, get: () => items.filter((x) => x.name) };
    }

    // تحويل الفِرق إلى مفاتيح تبديل بسيطة: عنده الفريق (منتسب) أو لا، بدون قائمة منسدلة
    function teamToggles(state, wings) {
      const wrap = el('div', { class: 'pcat' });
      const paint2 = () => {
        wrap.replaceChildren(...pillCat('🏷 الفِرق — تشغّل الفريق فيصير منتسباً له ويشوف قسمه وأفراده',
          wings.length ? wings.map((w) => pillTog('فريق ' + w.name, !!state[w.id], (on) => { state[w.id] = on ? 'member' : ''; if (!on) delete state[w.id]; })) : [el('div', { class: 'rf-hint', text: 'لا توجد فرق بعد.' })]).children);
      };
      paint2();
      return { node: wrap, get: () => { const o = {}; for (const w of wings) if (state[w.id]) o[w.id] = state[w.id]; return o; }, repaint: paint2 };
    }

    // صلاحية إرسال طلب/مهمة إلى فرقة معيّنة أو إلى أي حساب فرد — تُحسب تلقائياً من قائمة الفرق الموجودة فعلياً
    function reqTeamToggles(initialIds, teams) {
      const ids = new Set(initialIds || []);
      const wrap = el('div', { class: 'pcat' });
      const paint2 = () => {
        wrap.replaceChildren(...pillCat('📨 يرسل طلب/مهمة لفرقة…',
          teams.length ? teams.map((t) => pillTog('فرقة ' + t.name, ids.has(t.id), (on) => { if (on) ids.add(t.id); else ids.delete(t.id); })) : [el('div', { class: 'rf-hint', text: 'لا توجد فرق بعد.' })]).children);
      };
      paint2();
      return { node: wrap, get: () => [...ids] };
    }
    function reqAccountsToggle(initial) {
      let checked = !!initial;
      return {
        node: pillCat('📨 يرسل طلب لحساب فرد', [pillTog('يختار أي حساب من حسابات الأفراد ويرسل له طلباً مباشراً', checked, (on) => { checked = on; })]),
        get: () => checked,
      };
    }

    async function openMemberModal(m) {
      let TEAMS = [], teamsLoaded = false, p = null, err = '', msg = '';
      openModal(m.name + (m.rank ? ' (' + m.rank + ')' : ''), '', (box) => {
        box.classList.add('set-box', 'perm-card');
        const body = el('div', { class: 'set-body rf-hint', text: 'جاري التحميل…' });
        box.append(body, el('div', { class: 'mbtns', style: 'margin-top:12px' }, tb('إغلاق', closeModal)));
        const newAcc = { username: '', password: '' };
        const kindLabel = { strike: 'ستريك', report: 'تقرير نقاط', case: 'قضية', mdt: 'تقرير MDT', 'case-reject': 'رفض قضية' };
        const paint = () => {
          if (err) return body.replaceChildren(el('div', { class: 'err-t', text: err }));
          if (!p) return body.replaceChildren(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
          const nodes = [];
          let cp = null;
          if (p.canManage) {
            cp = customPermsEditor((p.account && p.account.customPerms) || []);
            nodes.push(cp.node);
          }
          nodes.push(
            el('h3', { text: '📑 تقاريره وستريكاته' }),
            el('div', { class: 'rline' }, el('b', { text: 'الرصيد الحالي: ' }), String(p.points), ' نقطة'),
            el('div', { class: 'rline' }, el('b', { text: 'الستريكات الفعّالة: ' }), String(p.strikes.length)),
            ...(p.strikes.length ? p.strikes.map((s) => el('div', { class: 'rline' }, `${s.code} — ${s.text} · ${s.reason} · ${whenOf(s.at)}`)) : []),
            el('div', { class: 'rline' }, el('b', { text: 'سجله الكامل: ' })),
            ...(p.history.length ? p.history.map((h) => el('div', { class: 'rline' }, `${h.delta >= 0 ? '+' : ''}${h.delta} · ${kindLabel[h.kind] || h.kind}${h.what ? ' — ' + h.what : ''} · ${whenOf(h.t)}`)) : [el('div', { class: 'rf-hint', text: 'لا يوجد سجل بعد.' })]),
            msg ? el('div', { class: 'rf-hint', text: msg }) : null,
          );
          if (p.canManage) {
            const pb = permBox((p.account && p.account.perms) || []);
            const tt = teamToggles(Object.assign({}, (p.account && p.account.wings) || {}), TEAMS);
            const rt = reqTeamToggles((p.account && p.account.reqTeams) || [], TEAMS);
            const ra = reqAccountsToggle(p.account && p.account.reqAccounts);
            const rankRO = el('div', { class: 'rank-ro' }, el('span', { text: 'الرتبة (من جدول الأفراد — تتغيّر فقط عبر الترقية): ' }), el('b', { text: p.member.rank || '—' }));
            const POSITION_OPTS = [
              ['', 'بدون'],
              ['iaCommander', 'IA — Commander'], ['iaDeputy', 'IA — Deputy'], ['iaSupervisor', 'IA — Supervisor'], ['iaManagement', 'IA — Management'], ['iaMember', 'IA — Member'],
              ['academyCommander', 'Academy — Commander'], ['academyDeputy', 'Academy — Deputy'], ['academySupervisor', 'Academy — Supervisor'], ['academyManagement', 'Academy — Management'], ['academyMember', 'Academy — Member'],
              ['wingCommander', 'Wing — Commander (عام)'], ['deputyWingCommander', 'Wing — Deputy Commander (عام)'],
              ['airWingCommander', 'Wing — Air Commander'], ['motorcycleWingCommander', 'Wing — Motorcycle Commander'], ['dispatchWingCommander', 'Wing — Dispatch Commander'], ['negotiationWingCommander', 'Wing — Negotiation Commander'], ['interceptorWingCommander', 'Wing — Interceptor Commander'],
            ];
            const LEGACY_POSITION_ALIAS = { affairs: 'iaCommander' };
            const curPosVal = (p.account && p.account.position) ? (LEGACY_POSITION_ALIAS[p.account.position] || p.account.position) : '';
            const posSel = p.canManage && p.account && p.account.id ? selectEl('mm-position', curPosVal, POSITION_OPTS, () => {}) : null;
            const dcIdInp = el('input', { type: 'text', dir: 'ltr', placeholder: 'آيدي ديسكورد الشخص (أرقام فقط)', value: (p.account && p.account.discordId) || '' });
            const dcLinkStatus = p.account && p.account.discordUsername ? `مربوط عبر الديسكورد (ربط بنفسه): ${p.account.discordUsername}`
              : p.account && p.account.discordId ? `مربوط يدوياً من الأدمن (آيدي: ${p.account.discordId})` : 'غير مربوط بالديسكورد';
            const permsBlock = el('div', null,
              el('h3', { text: '📋 الصلاحيات' }),
              rankRO,
              p.account && p.account.responsibility ? el('div', { class: 'rank-ro' }, el('span', { text: 'المسؤولية الإدارية: ' }), el('b', { text: p.account.responsibility })) : null,
              posSel ? field('المسؤولية الإدارية (تمنح صلاحيات فعلية — للأدمن الكامل فقط)', 'mm-position', posSel) : null,
              el('div', { class: 'rank-ro' }, el('span', { text: 'ربط الديسكورد: ' }), el('b', { text: dcLinkStatus })),
              field('آيدي الديسكورد (يدوي — لمن ما يعرف يربط حسابه بنفسه، فاضي = بدون ربط)', 'mm-discord-id', dcIdInp),
              el('div', { class: 'set-grid' }, tt.node, rt.node, ra.node),
              el('div', { class: 'set-full' }, pb.node));
            if (p.account && p.account.id) {
              nodes.push(permsBlock,
                el('div', { class: 'mbtns' }, tb('حفظ', async () => {
                  const perms = pb.get();
                  const body2 = { perms, role: presetOf(perms), rank: p.member.rank, wings: teamsLoaded ? tt.get() : undefined, customPerms: cp.get(), reqTeams: rt.get(), reqAccounts: ra.get(), discordId: dcIdInp.value.trim() };
                  if (posSel) body2.position = posSel.value;
                  const r = await call('affairs-accounts/' + p.account.id, 'PUT', body2);
                  msg = r && r.ok ? 'تم الحفظ ✓' : r ? { bad_discord_id: 'آيدي الديسكورد غير صالح', discord_taken: 'هذا آيدي الديسكورد مربوط بحساب ثاني مسبقاً' }[r.body.error] || 'تعذر الحفظ' : 'تعذر الحفظ'; paint();
                }, 'pri')));
            } else {
              const uInp = el('input', { type: 'text', placeholder: 'اسم المستخدم لحسابه', value: newAcc.username });
              uInp.addEventListener('input', () => { newAcc.username = uInp.value; });
              const pInp = el('input', { type: 'text', placeholder: 'كلمة السر (6 أحرف فأكثر)', value: newAcc.password });
              pInp.addEventListener('input', () => { newAcc.password = pInp.value; });
              nodes.push(el('div', { class: 'pg-title', text: '🔑 بدون حساب — أنشئ له واحداً وحدّد كل شي' }), uInp, pInp, permsBlock,
                el('div', { class: 'mbtns' }, tb('إنشاء الحساب وحفظ كل شي', async () => {
                  const perms = pb.get();
                  const r = await call('affairs-accounts', 'POST', { username: newAcc.username, password: newAcc.password, display: p.member.name, rank: p.member.rank, role: presetOf(perms), perms, memberId: p.member.id, wings: teamsLoaded ? tt.get() : undefined, customPerms: cp.get(), reqTeams: rt.get(), reqAccounts: ra.get(), discordId: dcIdInp.value.trim() });
                  if (r && r.ok) { msg = 'تم الإنشاء ✓'; await load(); } else msg = r ? { bad_username: 'اسم المستخدم 3–24 حرفاً', bad_password: 'كلمة السر قصيرة', username_taken: 'اسم المستخدم مستخدَم', bad_discord_id: 'آيدي الديسكورد غير صالح', discord_taken: 'هذا آيدي الديسكورد مربوط بحساب ثاني مسبقاً' }[r.body.error] || 'تعذر الإنشاء' : 'تعذر الاتصال بالخادم';
                  paint();
                }, 'gold')));
            }
          }
          body.replaceChildren(...nodes.filter(Boolean));
        };
        const load = async () => {
          const r = await call('member-profile/' + m.id, 'GET');
          if (r && r.ok) { p = r.body; err = ''; } else err = r ? (r.body.error === 'bad_member' ? 'هذا العسكري ما عاد موجود بالجدول' : 'تعذر التحميل') : 'تعذر الاتصال بالخادم';
          paint();
          if (!teamsLoaded) { const u = await call('units', 'GET'); if (u && u.ok) { TEAMS = u.body.teams || []; teamsLoaded = true; paint(); } }
        };
        load();
      });
    }
    const paint = () => {
      const members = getMembers(S.data).filter((m) => m.name);
      const q = st.q.trim().toLowerCase();
      const filtered = q ? members.filter((m) => m.name.toLowerCase().includes(q) || (m.badge || '').toLowerCase().includes(q) || (m.rank || '').toLowerCase().includes(q)) : members;
      const inp = el('input', { type: 'search', placeholder: 'ابحث بالاسم أو الشارة أو الرتبة…' });
      inp.value = st.q;
      inp.addEventListener('input', () => { st.q = inp.value; paint(); });
      const list = el('div', { class: 'tp-list' }, ...(filtered.length ? filtered.map((m) => el('button', { type: 'button', class: 'tp-row', onclick: () => openMemberModal(m) },
        el('b', { text: m.name }), el('small', { text: (m.badge ? m.badge + ' · ' : '') + m.rank }))) : [el('div', { class: 'rf-hint', text: 'لا يوجد أحد.' })]));
      root.replaceChildren(el('div', { class: 'tp-side', style: 'grid-column:1/-1;max-width:420px' }, inp, list));
    };
    paint();
    return root;
  }

  function hrInboxBlock() {
    const root = el('div', { class: 'rep-admin' });
    const st = { list: [], busy: '', err: '', loaded: false, showDone: false };
    const hdr = { 'Content-Type': 'application/json' };
    const MSG = { no_reason: 'اكتب سبب الرفض', already_member: 'هذا الاسم موجود في الجدول', no_table: 'لم أجد جدول هذه الرتبة في الأفراد', already_decided: 'سبق البت في هذا الطلب', ...SLOT_ERR };
    const act = async (path, body, ok) => {
      st.busy = path; st.err = ''; paint();
      let r = null;
      try { r = await api(path, { method: 'POST', auth: true, headers: hdr, body: JSON.stringify(body || {}) }); } catch { r = null; }
      st.busy = '';
      if (!r || !r.ok) st.err = r ? MSG[r.body.error] || 'تعذر تنفيذ العملية' : 'تعذر الاتصال بالخادم'; else if (ok) toast(ok);
      await load();
    };
    const load = async () => {
      let r = null;
      try { r = await api('hr/list', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.list = r.body.requests || []; st.loaded = true; } else if (r && r.status === 401) st.err = 'انتهت الجلسة، سجّل الدخول من جديد';
      paint();
      if (r && r.ok && S.data) { try { await loadContent(); } catch {} }
    };
    const cardFor = (a) => {
      const pend = a.status === 'pending';
      const c = el('article', { class: 'rcard ' + a.status });
      addKids(c,
        el('div', { class: 'rcard-h' }, el('h4', { text: a.name }), el('span', { class: 'rpts', text: pend ? 'قيد المراجعة' : a.status === 'accepted' ? 'مقبول' : 'مرفوض' })),
        el('div', { class: 'rline' }, el('b', { text: 'الرتبة المطلوبة: ' }), a.rank),
        el('div', { class: 'rline' }, el('b', { text: 'الديسكورد: ' }), a.discord || '—'),
        a.proof ? proofImg(a.proof) : null,
        el('div', { class: 'rmeta', text: whenOf(a.at) }));
      if (pend) {
        const badge = el('input', { type: 'text', placeholder: SLOT_HINT, style: 'margin-top:6px' });
        const reason = el('textarea', { class: 'ta', rows: 2, placeholder: 'سبب الرفض (مطلوب عند الرفض)' });
        addKids(c,
          el('div', { class: 'rf' }, badge),
          el('div', { class: 'tools' }, tb(st.busy ? '…' : '✓ قبول وإضافته للجدول', () => act('hr/' + a.id + '/accept', { badge: badge.value }, 'تم القبول وأُضيف إلى الجدول'), 'pri')),
          el('div', { class: 'rf' }, reason),
          el('div', { class: 'tools' }, tb('✕ رفض مع السبب', () => act('hr/' + a.id + '/reject', { reason: reason.value }, 'تم الرفض'), 'del')));
      } else {
        addKids(c,
          el('div', { class: 'rline', text: `${a.status === 'accepted' ? 'أُضيف برتبة ' + a.rank + (a.badge ? ' · ' + a.badge : '') : 'رُفض'} · ${whenOf(a.decidedAt)}${a.decidedBy ? ' · بواسطة ' + a.decidedBy : ''}` }),
          a.reason ? el('div', { class: 'rline note-t', text: 'السبب: ' + a.reason }) : null);
      }
      return c;
    };
    const paint = () => {
      // الطلبات المنتهية (مقبولة/مرفوضة) تنتقل تلقائياً إلى «اللوج» فور البتّ فيها، فهذه القائمة تبقى خفيفة دائماً
      const pend = st.list.filter((a) => a.status === 'pending').reverse();
      root.replaceChildren(...[
        st.err ? el('div', { class: 'err-t', text: st.err }) : null,
        el('h3', { text: `طلبات جديدة (${pend.length})` }),
        ...(st.loaded ? (pend.length ? pend.map(cardFor) : [el('div', { class: 'rf-hint', text: 'لا توجد طلبات قيد المراجعة.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
        el('div', { class: 'rf-hint', style: 'margin-top:8px', text: 'الطلبات المنتهية (مقبولة أو مرفوضة) تجدها في قسم «📜 اللوج».' }),
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  function affStatsBlock() {
    if (!(can('reports') || can('rosterAdd'))) return null;
    const root = el('div', { class: 'stats' });
    const tile = (k, v) => el('div', { class: 'stat' }, el('span', { text: k }), el('b', { text: v == null ? '…' : String(v) }));
    const g = (d, k, f) => (d && d[k] ? d[k][f] : null);
    const draw = (d) => root.replaceChildren(
      tile('تقارير النقاط المتبقية', g(d, 'reports', 'pending')), tile('تقارير النقاط المنتهية', g(d, 'reports', 'done')),
      tile('تقارير MDT المتبقية', g(d, 'mdt', 'pending')), tile('تقارير MDT المنتهية', g(d, 'mdt', 'done')),
      tile('قضايا MDT بانتظار المراجعة', g(d, 'cases', 'pending')), tile('قضايا MDT المراجَعة', g(d, 'cases', 'done')),
      tile('طلبات الإجازة الجديدة', g(d, 'leaves', 'pending')), tile('طلبات الإجازة المنتهية', g(d, 'leaves', 'done')));
    const load = async (retry = true) => {
      try {
        const r = await api('affairs-stats', { auth: true });
        if (r.ok) draw(r.body);
        else if (retry) setTimeout(() => load(false), 2000);
      } catch { if (retry) setTimeout(() => load(false), 2000); }
    };
    draw(null); load();
    const t = setInterval(() => { if (!root.isConnected) return clearInterval(t); load(); }, 900000);
    return root;
  }

  // ---------- الونقات: كل عضو يشوف ونقاته، والقائد يعدّل ونقه، والأدمن يدير الكل ----------
  const UNITS_ALL = { teams: null, canManage: false, sel: '' };
  // b.wing = عرض ونق واحد فقط (مثل جدول الـ Gang Unit داخل قسمها)
  function unitsBlock(b) {
    const only = (b && b.wing) || '';
    if (only ? !myWing(only) : !hasWings()) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية هذا القسم.' });
    const UNITS = only ? { teams: null, canManage: false, sel: only } : UNITS_ALL;
    const root = el('div');
    let err = '';
    const hdr = { 'Content-Type': 'application/json' };
    const load = async () => {
      let r = null;
      try { r = await api('units', { auth: true }); } catch { r = null; }
      if (r && r.ok) {
        UNITS.teams = (r.body.teams || []).filter((t) => !only || t.id === only);
        UNITS.canManage = !only && !!(r.body.canManage || r.body.canEdit);
        err = '';
      } else err = r && r.status === 401 ? 'ليست لديك صلاحية هذا القسم.' : 'تعذر تحميل بيانات الونقات';
      paint();
    };
    // الأدمن يحفظ القائمة كاملة، والقائد يحفظ ونقه فقط
    const save = async (msg, u) => {
      let r = null;
      try {
        r = UNITS.canManage
          ? await api('units', { method: 'PUT', auth: true, headers: hdr, body: JSON.stringify({ teams: UNITS.teams }) })
          : await api('units/' + u.id, { method: 'PUT', auth: true, headers: hdr, body: JSON.stringify({ note: u.note, members: u.members }) });
      } catch { r = null; }
      if (r && r.ok) { toast(msg || 'تم الحفظ ✓'); await load(); } else toast('تعذر الحفظ');
    };
    const addTeam = () => {
      const name = (prompt('اسم الونق الجديد:') || '').trim();
      if (!name) return;
      const t = { id: 'w' + Date.now().toString(36), name: name.slice(0, 40), note: '', members: [] };
      UNITS.teams.push(t); UNITS.sel = t.id;
      save('تمت إضافة الونق ✓ — أعطِ الأشخاص صلاحيته من «الحسابات والصلاحيات»');
    };
    const roleTxt = (t) => (UNITS.canManage || !t.role ? '' : ' · ' + (ROLE_EN[t.role] || t.role));
    const paint = () => {
      const T = UNITS.teams, mg = UNITS.canManage;
      if (!T) return root.replaceChildren(err ? el('div', { class: 'err-t', text: err }) : el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      if (!T.some((t) => t.id === UNITS.sel)) UNITS.sel = T[0] ? T[0].id : '';
      const u = T.find((t) => t.id === UNITS.sel);
      const picker = only ? (u && u.role && !S.admin ? el('div', { class: 'rf-pts', style: 'margin-bottom:12px', text: 'رتبتك في الفرقة: ' + roleTitle(u.role, u.name) }) : null) : el('div', { class: 'tools', style: 'margin-bottom:12px' },
        ...T.map((t) => el('button', { class: 'chip' + (t.id === UNITS.sel ? ' on' : ''), type: 'button', text: t.name + roleTxt(t), onclick: () => { UNITS.sel = t.id; paint(); } })),
        mg ? tb('＋ ونق جديد', addTeam, 'gold') : null);
      if (!u) return root.replaceChildren(...[picker, el('div', { class: 'rf-hint', text: 'لا توجد ونقات متاحة لك.' })].filter(Boolean));
      const ed = mg || u.canEdit;
      const mk = (m, key, ph) => { if (!ed) return m[key] || '—'; const i = el('input', { type: 'text', placeholder: ph, value: m[key] || '' }); i.addEventListener('input', () => { m[key] = i.value; }); return i; };
      const rows = u.members.map((m, i) => el('tr', null, el('td', null, mk(m, 'badge', 'الشارة')), el('td', null, mk(m, 'name', 'الاسم')), el('td', null, mk(m, 'rank', 'الرتبة')),
        ed ? el('td', null, tb('✕', () => { u.members.splice(i, 1); paint(); }, 'del')) : null));
      const nameI = el('input', { type: 'text', placeholder: 'اسم الونق', value: u.name }); nameI.addEventListener('input', () => { u.name = nameI.value; });
      const note = el('textarea', { class: 'ta', rows: 5, placeholder: 'أمور الفرقة الخاصة: التعليمات، المهام، المركبات، الملاحظات…' }); note.value = u.note || ''; note.addEventListener('input', () => { u.note = note.value; });
      root.replaceChildren(...[
        picker,
        mg ? field('اسم الفرقة', 'tm-name', nameI) : null,
        ed ? field('أمور الفرقة الخاصة', 'tm-note', note) : (u.note ? el('div', { class: 'note', style: 'white-space:pre-wrap', text: u.note }) : null),
        el('h3', { text: 'جدول ' + u.name }),
        el('div', { class: 'tbl' }, el('div', { class: 'tbl-w' }, el('table', null,
          el('thead', null, el('tr', null, el('th', { text: 'الشارة' }), el('th', { text: 'الاسم' }), el('th', { text: 'الرتبة' }), ed ? el('th') : null)),
          el('tbody', null, ...(rows.length ? rows : [el('tr', null, el('td', { colspan: 4, text: 'لا يوجد أفراد مسجّلون بعد.' }))]))))),
        ed ? el('div', { class: 'tools' },
          tb('＋ إضافة فرد', () => { u.members.push({ badge: '', name: '', rank: '' }); paint(); }, 'gold'),
          tb('حفظ', () => save('', u), 'pri'),
          mg ? tb('🗑 حذف الونق', () => { if (!confirm('حذف ونق ' + u.name + ' وكل أفراده؟')) return; UNITS.teams = T.filter((t) => t !== u); save('تم حذف الونق'); }, 'del') : null) : null,
        err ? el('div', { class: 'err-t', text: err }) : null,
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  // ---------- MDT: العسكري يرفع تقاريره ويتابع نقاطه وسجلها ----------
  const MDT_ERR = {
    bad_title: 'اكتب عنوان التقرير (3 أحرف على الأقل).', bad_text: 'اكتب تفاصيل التقرير.', not_linked: 'حسابك غير مربوط باسمك في جدول الأفراد — راجع الأدمن.',
    dismissed: 'لا يمكنك رفع تقارير لأنك مفصول.', rate_limited: 'تقارير كثيرة، حاول بعد قليل.', full: 'التقارير ممتلئة حالياً.', bad_image: 'الصورة غير صالحة.',
    too_large: 'الصورة كبيرة، صغّرها.', unauthorized: 'انتهت الجلسة، سجّل الدخول من جديد.', no_image: 'لازم ترفق صورة إثبات مع التقرير.',
  };
  const PT_KIND = { report: 'تقرير نقاط', mdt: 'تقرير MDT', case: 'قضية MDT', 'case-reject': 'رفض قضية', strike: 'ستريك', 'strike-cancel': 'إلغاء ستريك' };
  const CASE_ERR = {
    bad_suspect: 'اكتب اسم المتهم.', no_charges: 'أضف تهمة واحدة على الأقل.', bad_charge: 'تهمة غير موجودة في دفتر المخالفات — حدّث الصفحة.',
    not_linked: 'حسابك غير مربوط باسمك في جدول الأفراد — راجع الأدمن.', dismissed: 'لا يمكنك رفع قضايا لأنك مفصول.', rate_limited: 'قضايا كثيرة، حاول بعد قليل.', full: 'القضايا ممتلئة حالياً.',
  };
  const money = (n) => '$' + (Number(n) || 0).toLocaleString('en-US');
  const digitsOf = (v) => { const n = Number(String(v == null ? '' : v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : 0; };
  // التهم من جداول «دفتر المخالفات» (نوع المخالفة + السجن + الغرامة)
  function penalCodeOf(d) {
    const out = [];
    blocksOf(d).forEach((b) => {
      if (!(b && b.type === 'table' && hasCols(b, 'نوع المخالفة', 'السجن', 'الغرامة'))) return;
      const ni = colIdx(b, 'نوع المخالفة', 0), ji = colIdx(b, 'السجن', 1), fi = colIdx(b, 'الغرامة', 2), ci = colIdx(b, 'المصادرة', -1), ai = colIdx(b, 'الإجراءات', -1);
      const cat = String(b.title || '').trim() || 'أخرى';
      (b.rows || []).forEach((r) => {
        const name = String((r && r[ni]) || '').trim();
        if (!name) return;
        const clean = (i) => { const v = i >= 0 ? String(r[i] || '').trim() : ''; return v === '0' || v === '-' || v === '—' ? '' : v; };
        out.push({ cat, name, jail: digitsOf(r[ji]), fine: digitsOf(r[fi]), confiscate: clean(ci), action: clean(ai) });
      });
    });
    return out;
  }
  // جدول التهم مع الإجمالي (onQty = null للعرض فقط)
  function chargesTable(list, onQty) {
    const tj = list.reduce((s, c) => s + c.jail * c.qty, 0), tf = list.reduce((s, c) => s + c.fine * c.qty, 0);
    const extra = [...new Set(list.flatMap((c) => [c.confiscate, c.action]).filter(Boolean))];
    const rows = list.map((c, i) => el('tr', null,
      el('td', null, el('b', { text: c.name }), el('div', { class: 'rmeta', text: c.cat })),
      el('td', { text: String(c.jail * c.qty) }),
      el('td', { text: money(c.fine * c.qty) }),
      el('td', null, onQty ? el('span', { style: 'display:inline-flex;gap:6px;align-items:center' }, tb('−', () => onQty(i, -1)), el('b', { text: String(c.qty) }), tb('+', () => onQty(i, 1))) : String(c.qty))));
    return el('div', null,
      el('div', { class: 'tbl' }, el('div', { class: 'tbl-w' }, el('table', null,
        el('thead', null, el('tr', null, el('th', { text: 'التهمة' }), el('th', { text: 'السجن (شهر)' }), el('th', { text: 'الغرامة' }), el('th', { text: 'العدد' }))),
        el('tbody', null, ...(rows.length ? rows : [el('tr', null, el('td', { colspan: 4, text: 'لم تُضف أي تهمة بعد.' }))]))))),
      list.length ? el('div', { class: 'rf-pts', style: 'margin-top:8px' }, `إجمالي السجن: ${tj} شهر · إجمالي الغرامة: `, el('span', { dir: 'ltr', text: money(tf) })) : null,
      extra.length ? el('div', { class: 'rf-hint', style: 'margin-top:6px', text: 'المصادرة / الإجراءات: ' + extra.join(' · ') }) : null);
  }
  const CASE_STATUS = { active: 'انحسبت · بانتظار مراجعة الشؤون', confirmed: 'تمت المراجعة ✓', rejected: 'مرفوضة — انسحبت النقطة' };
  function caseCard(k, ...extra) {
    const o = k.officer || {};
    return el('article', { class: 'rcard ' + (k.status === 'rejected' ? 'rejected' : k.status === 'confirmed' ? 'accepted' : 'pending') }, ...[
      el('div', { class: 'rcard-h' }, el('h4', { text: '⚖ ' + k.suspect }), el('span', { class: 'rpts', text: CASE_STATUS[k.status] || k.status })),
      k.fingerprint ? el('div', { class: 'rline' }, el('b', { text: 'البصمة: ' }), el('span', { dir: 'ltr', text: k.fingerprint })) : null,
      el('div', { class: 'rline' }, el('b', { text: 'العسكري: ' }), `${o.rank ? o.rank + ' · ' : ''}${o.badge ? o.badge + ' · ' : ''}${o.name || '—'}`),
      k.photo ? proofImg(k.photo) : null,
      chargesTable((k.charges || []).map((c) => ({ ...c })), null),
      k.note ? el('div', { class: 'rline', style: 'white-space:pre-wrap', text: k.note }) : null,
      el('div', { class: 'rmeta', text: whenOf(k.at) + (k.points ? ` · ${k.points} نقطة` : '') + (k.decidedBy ? ` · راجعها: ${k.decidedBy} (${whenOf(k.decidedAt)})` : '') }),
      k.status === 'rejected' && k.reason ? el('div', { class: 'rline note-t', text: 'سبب الرفض: ' + k.reason }) : null,
      ...extra,
    ].filter(Boolean));
  }
  const ptSign = (n) => (Number(n) > 0 ? '+' : '') + String(Number(n) || 0);
  function pointsTable(list) {
    const rows = list.map((e) => el('tr', null,
      el('td', { text: whenOf(e.t) }),
      el('td', { style: 'font-weight:700;color:' + (Number(e.delta) > 0 ? '#5fd38d' : Number(e.delta) < 0 ? '#ff7a7a' : 'inherit') }, el('span', { dir: 'ltr', text: ptSign(e.delta) })),
      el('td', { text: e.what || PT_KIND[e.kind] || '—' }),
      el('td', { text: e.by || '—' })));
    return el('div', { class: 'tbl' }, el('div', { class: 'tbl-w' }, el('table', null,
      el('thead', null, el('tr', null, el('th', { text: 'التاريخ' }), el('th', { text: 'النقاط' }), el('th', { text: 'السبب' }), el('th', { text: 'قَبِلها / أضافها' }))),
      el('tbody', null, ...(rows.length ? rows : [el('tr', null, el('td', { colspan: 4, text: 'لا توجد نقاط مسجّلة بعد.' }))])))));
  }
  const mdtStatus = (r) => (r.status === 'pending' ? 'قيد المراجعة' : r.status === 'accepted' ? 'مقبول' + (r.points ? ` · أُضيفت ${r.points} نقطة` : '') : 'مرفوض');
  function mdtBlock() {
    if (!S.acct) return el('div', { class: 'note', text: S.admin ? 'الـ MDT خاص بالعساكر: كل عسكري يدخل بحسابه ويرفع تقاريره من هنا. مراجعة التقارير من «الشؤون ← تقارير MDT».' : 'سجّل دخولك بحسابك العسكري لاستخدام الـ MDT.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { d: null, err: '', busy: false, msg: '', f: { title: '', text: '', blob: null, url: '' } };
    const tile = (k, v) => el('div', { class: 'stat' }, el('span', { text: k }), el('b', { text: v == null ? '—' : String(v), style: typeof v === 'number' ? null : 'font-size:20px;line-height:1.35' }));
    const load = async () => {
      let r = null;
      try { r = await api('mdt/me', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.d = r.body; st.err = ''; } else st.err = r && r.status === 401 ? MDT_ERR.unauthorized : 'تعذر تحميل الـ MDT';
      paint();
    };
    const submit = async () => {
      if (st.busy) return;
      const f = st.f;
      st.msg = '';
      if (f.title.trim().length < 3) st.msg = MDT_ERR.bad_title; else if (f.text.trim().length < 5) st.msg = MDT_ERR.bad_text; else if (!f.blob) st.msg = MDT_ERR.no_image; else if (f.blob.size > TOO_BIG) st.msg = MDT_ERR.too_large;
      if (st.msg) return paint();
      st.busy = true; paint();
      let r = null;
      try { r = await api('mdt', { method: 'POST', auth: true, timeout: 60000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: f.title, text: f.text, image: f.blob ? await toDataUrl(f.blob) : '' }) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok) { toast('تم رفع التقرير إلى الشؤون ✓'); if (f.url) URL.revokeObjectURL(f.url); st.f = { title: '', text: '', blob: null, url: '' }; return load(); }
      st.msg = r ? MDT_ERR[r.body.error] || 'تعذر رفع التقرير' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const repCard = (r) => el('article', { class: 'rcard ' + r.status },
      el('div', { class: 'rcard-h' }, el('h4', { text: r.title }), el('span', { class: 'rpts', text: mdtStatus(r) })),
      el('div', { class: 'rline', style: 'white-space:pre-wrap', text: r.text }),
      r.proof ? proofImg(r.proof) : null,
      el('div', { class: 'rmeta', text: whenOf(r.at) + (r.decidedBy ? ' · راجعه: ' + r.decidedBy : '') }),
      r.status === 'rejected' && r.reason ? el('div', { class: 'rline note-t', text: 'سبب الرفض: ' + r.reason }) : null);
    // ---- القضية: متهم + بصمة + صورة + تهم من «دفتر المخالفات» ----
    st.mode = 'report';
    st.c = { suspect: '', fingerprint: '', note: '', blob: null, url: '', charges: [], cat: '', pick: '' };
    const submitCase = async () => {
      if (st.busy) return;
      const c = st.c;
      st.msg = '';
      if (c.suspect.trim().length < 2) st.msg = CASE_ERR.bad_suspect; else if (!c.charges.length) st.msg = CASE_ERR.no_charges; else if (c.blob && c.blob.size > TOO_BIG) st.msg = MDT_ERR.too_large;
      if (st.msg) return paint();
      st.busy = true; paint();
      let r = null;
      try { r = await api('cases', { method: 'POST', auth: true, timeout: 60000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ suspect: c.suspect, fingerprint: c.fingerprint, note: c.note, image: c.blob ? await toDataUrl(c.blob) : '', charges: c.charges.map((x) => ({ cat: x.cat, name: x.name, qty: x.qty })) }) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok) {
        takeLedger(r.body);
        toast(r.body.case.points ? `تم رفع القضية ✓ — انحسبت لك ${r.body.case.points} نقطة` : 'تم رفع القضية ✓');
        if (c.url) URL.revokeObjectURL(c.url);
        st.c = { suspect: '', fingerprint: '', note: '', blob: null, url: '', charges: [], cat: c.cat, pick: '' };
        return load();
      }
      st.msg = r ? CASE_ERR[r.body.error] || MDT_ERR[r.body.error] || 'تعذر رفع القضية' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const caseForm = (d) => {
      const c = st.c;
      const code = penalCodeOf(S.data);
      const cats = [...new Set(code.map((x) => x.cat))];
      if (!cats.includes(c.cat)) c.cat = cats[0] || '';
      const inp = (key, id, ph, max) => { const i = el('input', { type: 'text', id, placeholder: ph, maxlength: max }); i.value = c[key]; i.addEventListener('input', () => { c[key] = i.value; }); return i; };
      const items = code.filter((x) => x.cat === c.cat);
      const catSel = selectEl('cs-cat', c.cat, cats.map((x) => [x, x]), (v) => { c.cat = v; c.pick = ''; paint(); });
      const pickSel = selectEl('cs-pick', c.pick, [['', items.length ? 'اختر التهمة' : 'لا توجد تهم في هذا القسم'], ...items.map((x) => [x.name, `${x.name} — سجن ${x.jail} · غرامة ${money(x.fine)}`])], (v) => { c.pick = v; });
      const addCharge = () => {
        const x = items.find((i) => i.name === c.pick);
        if (!x) return toast('اختر التهمة أولاً');
        const prev = c.charges.find((y) => y.cat === x.cat && y.name === x.name);
        if (prev) prev.qty = Math.min(10, prev.qty + 1); else c.charges.push({ ...x, qty: 1 });
        c.pick = '';
        paint();
      };
      const nt = el('textarea', { class: 'ta', id: 'cs-note', rows: 3, placeholder: 'تفاصيل القبض، المضبوطات، ملاحظات… (اختياري)', maxlength: 2000 });
      nt.value = c.note; nt.addEventListener('input', () => { c.note = nt.value; });
      return el('div', { class: 'rep-form' }, ...[
        el('div', { class: 'rf-hint', text: `تنحسب لك ${d.casePoints} نقطة مباشرة عند رفع القضية، وتوصل للشؤون للمراجعة (إذا فيها غلط يرفضونها وتنسحب النقطة).` }),
        el('div', { class: 'rf-grid' }, field('اسم المتهم', 'cs-sus', inp('suspect', 'cs-sus', 'الاسم الأول والأخير', 60)), field('بصمة المتهم', 'cs-fp', inp('fingerprint', 'cs-fp', 'رقم / كود البصمة', 40))),
        field('صورة المتهم', 'cs-img', proofPicker(c)),
        el('h4', { text: 'التهم' }),
        cats.length ? el('div', { class: 'rf-grid' }, field('القسم', 'cs-cat', catSel), field('التهمة', 'cs-pick', pickSel)) : el('div', { class: 'note warn', text: 'لا يوجد «دفتر مخالفات» في الموقع لاختيار التهم منه.' }),
        cats.length ? el('div', { class: 'tools' }, tb('＋ إضافة التهمة', addCharge, 'gold')) : null,
        chargesTable(c.charges, (i, delta) => { const x = c.charges[i]; x.qty += delta; if (x.qty < 1) c.charges.splice(i, 1); else if (x.qty > 10) x.qty = 10; paint(); }),
        field('ملاحظات', 'cs-note', nt),
        st.msg ? el('div', { class: 'err-t', text: st.msg }) : null,
        el('button', { class: 'tb pri big', type: 'button', text: st.busy ? '…' : 'رفع القضية', onclick: submitCase }),
      ].filter(Boolean));
    };
    const paint = () => {
      const d = st.d;
      if (!d) return root.replaceChildren(el('div', { class: st.err ? 'err-t' : 'rf-hint', text: st.err || 'جاري التحميل…' }));
      const parts = [];
      if (d.linked) {
        const m = d.member;
        parts.push(el('div', { class: 'stats' }, tile('العسكري', m.name), tile('الرتبة', m.rank || '—'), tile('الشارة', m.badge || '—'), tile('نقاطي', d.goal ? `${d.points} / ${d.goal}` : d.points), tile('ستريكات فعّالة', d.activeStrikes)));
        if (d.dismissed) parts.push(el('div', { class: 'note warn', text: 'أنت مفصول حالياً — لا يمكنك رفع تقارير أو قضايا MDT.' }));
      } else parts.push(el('div', { class: 'note warn', text: `حسابك (${d.name || S.who}) غير مربوط باسمك في جدول الأفراد، لذلك لا يمكنك رفع تقارير أو قضايا MDT. اطلب من الأدمن ربط حسابك من «الحسابات والصلاحيات».` }));
      if (d.linked && !d.dismissed) {
        parts.push(el('div', { class: 'tools', style: 'margin:14px 0 4px' },
          el('button', { class: 'chip' + (st.mode === 'report' ? ' on' : ''), type: 'button', text: '📝 رفع تقرير', onclick: () => { st.mode = 'report'; st.msg = ''; paint(); } }),
          el('button', { class: 'chip' + (st.mode === 'case' ? ' on' : ''), type: 'button', text: '⚖ قضية جديدة', onclick: () => { st.mode = 'case'; st.msg = ''; paint(); } }),
          el('button', { class: 'chip' + (st.mode === 'group' ? ' on' : ''), type: 'button', text: '👥 تقرير جماعي (نقاط)', onclick: () => { st.mode = 'group'; st.msg = ''; paint(); } })));
      }
      if (d.linked && !d.dismissed && st.mode === 'case') parts.push(el('h3', { text: 'قضية جديدة' }), caseForm(d));
      if (d.linked && !d.dismissed && st.mode === 'group') parts.push(
        el('h3', { text: 'تقرير جماعي جديد' }),
        el('div', { class: 'rf-hint' }, 'لحادثة شارك فيها أكثر من عسكري (مثل مطاردة أو عملية): اختر نوع الحالة ومسؤولها والمشتركين، وتُوزَّع نقاط الحالة عليهم بعد موافقة الشؤون.'),
        el('div', { class: 'rep-form' }, ...buildForm(() => paint())));
      if (d.linked && !d.dismissed && st.mode === 'report') {
        const f = st.f;
        const ti = el('input', { type: 'text', id: 'mdt-title', placeholder: 'مثال: مطاردة في وسط المدينة', maxlength: 120 });
        ti.value = f.title; ti.addEventListener('input', () => { f.title = ti.value; });
        const tx = el('textarea', { class: 'ta', id: 'mdt-text', rows: 5, placeholder: 'اكتب تفاصيل الحالة: ماذا حدث، من شارك، النتيجة…', maxlength: 3000 });
        tx.value = f.text; tx.addEventListener('input', () => { f.text = tx.value; });
        parts.push(el('h3', { text: 'رفع تقرير جديد' }), el('div', { class: 'rep-form' }, ...[
          el('div', { class: 'rf-hint', text: `يوصل تقريرك للشؤون، وكل تقرير مقبول يضيف لك ${d.mdtPoints} نقطة.` }),
          field('عنوان التقرير', 'mdt-title', ti),
          field('تفاصيل التقرير', 'mdt-text', tx),
          field('صورة (اختياري)', 'mdt-img', proofPicker(f)),
          st.msg ? el('div', { class: 'err-t', text: st.msg }) : null,
          el('button', { class: 'tb pri big', type: 'button', text: st.busy ? '…' : 'رفع التقرير إلى الشؤون', onclick: submit }),
        ].filter(Boolean)));
      }
      const myCases = d.cases || [];
      parts.push(el('h3', { text: `قضاياي (${myCases.length})` }), ...(myCases.length ? myCases.map((k) => caseCard(k)) : [el('div', { class: 'rf-hint', text: 'لم ترفع أي قضية بعد.' })]));
      parts.push(el('h3', { text: `تقاريري (${d.reports.length})` }), ...(d.reports.length ? d.reports.map(repCard) : [el('div', { class: 'rf-hint', text: 'لم ترفع أي تقرير بعد.' })]));
      if (d.linked) parts.push(el('h3', { text: 'سجل نقاطي' }), pointsTable(d.history || []));
      root.replaceChildren(...parts);
    };
    paint(); load();
    return root;
  }

  // الشؤون: تقارير MDT (تبويب لحاله)
  function mdtInboxBlock() {
    const root = el('div', { class: 'rep-admin' });
    const st = { list: [], greports: [], err: '', loaded: false, busy: false };
    const hdr = { 'Content-Type': 'application/json' };
    const MSG = { already_decided: 'سبق البت في هذا التقرير', unauthorized: 'انتهت الجلسة، سجّل الدخول من جديد', pending: 'لا يمكن حذف تقرير قيد المراجعة', not_found: 'التقرير غير موجود' };
    const pts = () => { const n = Number(S.data && S.data.settings && S.data.settings.mdtPoints); return Number.isFinite(n) && n >= 0 ? n : 1; };
    const act = async (path, method, body, ok) => {
      if (st.busy) return;
      st.busy = true; st.err = ''; paint();
      let r = null;
      try { r = await api(path, { method, auth: true, headers: hdr, body: body ? JSON.stringify(body) : undefined }); } catch { r = null; }
      st.busy = false;
      if (!r || !r.ok) st.err = r ? MSG[r.body.error] || 'تعذر تنفيذ العملية' : 'تعذر الاتصال بالخادم';
      else { if (r.body.ledger) takeLedger(r.body); if (ok) toast(ok); }
      await load();
    };
    const load = async () => {
      let r = null, rg = null;
      try { [r, rg] = await Promise.all([api('mdt/list', { auth: true }), api('reports', { auth: true })]); } catch { r = null; rg = null; }
      if (r && r.ok) { st.list = r.body.reports || []; st.loaded = true; } else if (r && r.status === 401) st.err = MSG.unauthorized;
      if (rg && rg.ok) st.greports = rg.body.reports || [];
      paint();
    };
    const groupCardFor = (a) => {
      const pend = a.status === 'pending';
      const c = el('article', { class: 'rcard ' + a.status });
      addKids(c,
        el('div', { class: 'rcard-h' }, el('h4', { text: '👥 ' + a.caseName }), el('span', { class: 'rpts', text: mdtStatus(a) })),
        el('div', { class: 'rline' }, el('b', { text: 'مسؤول الحالة: ' }), a.official ? `${a.official.name}${a.official.rank ? ' · ' + a.official.rank : ''}` : '—'),
        el('div', { class: 'rline' }, el('b', { text: 'المشتركون: ' }), (a.participants || []).map((p) => p.name).join('، ') || '—'),
        a.note ? el('div', { class: 'rline', style: 'white-space:pre-wrap' }, el('b', { text: 'ملاحظات: ' }), a.note) : null,
        a.proof ? proofImg(a.proof) : null,
        el('div', { class: 'rmeta', text: whenOf(a.createdAt) }));
      if (pend) {
        const reason = el('input', { type: 'text', placeholder: 'سبب الرفض (اختياري)', maxlength: 400, style: 'margin-top:6px' });
        addKids(c,
          el('div', { class: 'tools' }, tb(st.busy ? '…' : '✓ قبول وتوزيع النقاط', () => act('reports/' + a.id + '/accept', 'POST', null, 'تم القبول ✓'), 'pri')),
          el('div', { class: 'rf' }, reason),
          el('div', { class: 'tools' }, tb('✕ رفض', () => act('reports/' + a.id + '/reject', 'POST', { reason: reason.value }, 'تم الرفض'), 'del')));
      } else {
        const awardsTxt = (a.awards || []).length ? ' · ' + a.awards.map((w) => `${w.name}: +${w.delta}`).join('، ') : (a.skipped || []).length ? ' · بدون نقاط لبعضهم (غير موجودين أو مفصولين)' : '';
        addKids(c,
          el('div', { class: 'rline', text: `${a.status === 'accepted' ? 'مقبول' + awardsTxt : 'مرفوض' + (a.reason ? ' — ' + a.reason : '')} · ${whenOf(a.decidedAt)}${a.decidedBy ? ' · بواسطة ' + a.decidedBy : ''}` }));
      }
      return c;
    };
    const cardFor = (a) => {
      const pend = a.status === 'pending';
      const m = a.member || {};
      const c = el('article', { class: 'rcard ' + a.status });
      addKids(c,
        el('div', { class: 'rcard-h' }, el('h4', { text: (m.badge ? m.badge + ' · ' : '') + (m.name || '—') }), el('span', { class: 'rpts', text: mdtStatus(a) })),
        el('div', { class: 'rline' }, el('b', { text: 'الرتبة: ' }), m.rank || '—'),
        el('div', { class: 'rline' }, el('b', { text: 'العنوان: ' }), a.title),
        el('div', { class: 'rline', style: 'white-space:pre-wrap', text: a.text }),
        a.proof ? proofImg(a.proof) : null,
        el('div', { class: 'rmeta', text: whenOf(a.at) }));
      if (pend) {
        const reason = el('input', { type: 'text', placeholder: 'سبب الرفض (اختياري)', maxlength: 400, style: 'margin-top:6px' });
        addKids(c,
          el('div', { class: 'tools' }, tb(st.busy ? '…' : `✓ قبول (يضيف ${pts()} نقطة)`, () => act('mdt/' + a.id + '/accept', 'POST', {}, 'تم القبول وأُضيفت النقاط ✓'), 'pri')),
          el('div', { class: 'rf' }, reason),
          el('div', { class: 'tools' }, tb('✕ رفض', () => act('mdt/' + a.id + '/reject', 'POST', { reason: reason.value }, 'تم الرفض'), 'del')));
      } else {
        addKids(c,
          el('div', { class: 'rline', text: `${a.status === 'accepted' ? 'مقبول' + (a.points ? ` · أُضيفت ${a.points} نقطة` : a.skipped ? ' · بدون نقاط (العسكري غير موجود أو مفصول)' : '') : 'مرفوض' + (a.reason ? ' — ' + a.reason : '')} · ${whenOf(a.decidedAt)}${a.decidedBy ? ' · بواسطة ' + a.decidedBy : ''}` }),
          can('cancel') ? el('div', { class: 'tools' }, tb('🗑 حذف من السجل', () => { if (confirm('حذف هذا التقرير من السجل؟ (النقاط تبقى)')) act('mdt/' + a.id, 'DELETE', null, 'تم الحذف'); })) : null);
      }
      return c;
    };
    const at = (a) => a.at || a.createdAt || '';
    const paint = () => {
      const pendMdt = st.list.filter((a) => a.status === 'pending').map((a) => ({ a, node: cardFor(a) }));
      const pendGrp = st.greports.filter((a) => a.status === 'pending').map((a) => ({ a, node: groupCardFor(a) }));
      const pend = [...pendMdt, ...pendGrp].sort((x, y) => (at(y.a) > at(x.a) ? 1 : -1));
      const doneMdt = st.list.filter((a) => a.status !== 'pending').map((a) => ({ a, node: cardFor(a) }));
      const doneGrp = st.greports.filter((a) => a.status !== 'pending').map((a) => ({ a, node: groupCardFor(a) }));
      const done = [...doneMdt, ...doneGrp].sort((x, y) => (at(y.a) > at(x.a) ? 1 : -1)).slice(0, 30);
      root.replaceChildren(...[
        st.err ? el('div', { class: 'err-t', text: st.err }) : null,
        el('h3', { text: `تقارير MDT جديدة (${pend.length})` }),
        ...(st.loaded ? (pend.length ? pend.map((x) => x.node) : [el('div', { class: 'rf-hint', text: 'لا توجد تقارير قيد المراجعة.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
        done.length ? el('h3', { text: 'تقارير MDT المنتهية' }) : null,
        ...done.map((x) => x.node),
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  function justiceBlock() {
    if (!(can('units') || can('justice'))) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية هذا القسم.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { recips: [], reports: [], rank: '', to: '', title: '', text: '', blob: null, url: '', busy: false, msg: '', loaded: false };
    const send = can('units');
    const ERR = { bad_recipient: 'اختر الشخص المستلم', bad_title: 'اكتب عنواناً للتقرير', bad_text: 'اكتب نص التقرير', bad_image: 'الصورة غير صالحة', rate_limited: 'محاولات كثيرة، حاول بعد قليل' };
    const load = async () => {
      try {
        const [a, b] = await Promise.all([api('justice', { auth: true }), send ? api('justice/recipients', { auth: true }) : Promise.resolve(null)]);
        if (a.ok) st.reports = a.body.reports || [];
        if (b && b.ok) st.recips = b.body.recipients || [];
        st.loaded = true;
        st.reports.filter((r) => r.dir === 'in' && !r.readAt).forEach((r) => { api('justice/' + r.id + '/read', { method: 'POST', auth: true }).catch(() => {}); });
      } catch {}
      paint();
    };
    const doSend = async () => {
      if (st.busy) return;
      st.msg = '';
      if (!st.to) st.msg = ERR.bad_recipient; else if (st.title.trim().length < 3) st.msg = ERR.bad_title; else if (st.text.trim().length < 5) st.msg = ERR.bad_text; else if (st.blob && st.blob.size > TOO_BIG) st.msg = 'الصورة كبيرة، صغّرها';
      if (st.msg) return paint();
      st.busy = true; paint();
      let r = null;
      try { r = await api('justice', { method: 'POST', auth: true, timeout: 60000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toId: st.to, title: st.title, text: st.text, image: st.blob ? await toDataUrl(st.blob) : '' }) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok) { st.title = ''; st.text = ''; st.blob = null; st.url = ''; toast('تم رفع التقرير ✓ وحُفظ عندك وعند المستلم'); return load(); }
      st.msg = r ? ERR[r.body.error] || 'تعذر الإرسال' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const compose = () => {
      if (!send) return null;
      if (!st.recips.length) return el('div', { class: 'note warn', text: 'لا يوجد أفراد في وزارة العدل بعد. الأدمن ينشئ لهم حسابات من «الحسابات والصلاحيات» برتبة ⚖ وزارة العدل.' });
      const ranks = [...new Set(st.recips.map((x) => x.rank))];
      const people = st.recips.filter((x) => x.rank === st.rank);
      const ti = el('input', { type: 'text', placeholder: 'عنوان التقرير', maxlength: 120 }); ti.value = st.title; ti.addEventListener('input', () => { st.title = ti.value; });
      const tx = el('textarea', { class: 'ta', rows: 6, placeholder: 'نص التقرير…' }); tx.value = st.text; tx.addEventListener('input', () => { st.text = tx.value; });
      return el('div', { class: 'rep-form' },
        el('b', { text: 'رفع تقرير إلى وزارة العدل' }),
        field('رتبة المستلم', 'jr-rank', selectEl('jr-rank', st.rank, [['', 'اختر الرتبة'], ...ranks.map((r) => [r, r])], (v) => { st.rank = v; st.to = ''; paint(); })),
        field('المستلم', 'jr-to', (() => { const s = selectEl('jr-to', st.to, [['', st.rank ? 'اختر الشخص' : 'اختر الرتبة أولاً'], ...people.map((x) => [x.id, x.name])], (v) => { st.to = v; }); s.disabled = !st.rank; return s; })()),
        field('العنوان', 'jr-ti', ti), field('التقرير', 'jr-tx', tx),
        field('صورة مرفقة (اختياري)', 'jr-img', proofPicker(st)),
        st.msg ? el('div', { class: 'err-t', text: st.msg }) : null,
        el('button', { class: 'tb pri big', type: 'button', text: st.busy ? '…' : 'رفع التقرير', onclick: doSend }));
    };
    const card = (r) => el('article', { class: 'rcard' },
      el('div', { class: 'rcard-h' }, el('h4', { text: r.title }), el('span', { class: 'rpts', text: r.dir === 'in' ? (r.readAt ? 'مستلم' : 'مستلم · جديد') : r.dir === 'out' ? 'مُرسل' : 'تقرير' })),
      el('div', { class: 'rline', text: `من: ${r.from.name}  ←  إلى: ${r.to.rank} ${r.to.name}` }),
      el('div', { class: 'rline', style: 'white-space:pre-wrap', text: r.text }),
      r.proof ? proofImg(r.proof) : null,
      el('div', { class: 'rmeta', text: whenOf(r.at) }));
    const paint = () => root.replaceChildren(...[
      compose(),
      el('h3', { text: `التقارير المحفوظة (${st.reports.length})` }),
      ...(st.loaded ? (st.reports.length ? st.reports.map(card) : [el('div', { class: 'rf-hint', text: 'لا توجد تقارير بعد.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
    ].filter(Boolean));
    paint(); load();
    return root;
  }

  // ---------- طلبات داخلية إلى فرقة أو إلى حساب فرد (رسالة/مهمة) ----------
  const reqApi = (path, method, body) => api(path, { method, auth: true, headers: { 'Content-Type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });

  function reqComposeBlock() {
    const root = el('div', { class: 'rep-form' });
    const st = { targets: null, kind: 'team', targetId: '', title: '', text: '', busy: false, msg: '', sent: null };
    const load = async () => {
      let r = null;
      try { r = await reqApi('requests/targets', 'GET'); } catch { r = null; }
      if (r && r.ok) { st.targets = r.body; st.kind = r.body.teams.length ? 'team' : 'account'; }
      paint();
    };
    const send = async () => {
      if (st.busy) return;
      st.msg = '';
      if (!st.targetId) st.msg = 'اختر الجهة المُرسَل إليها'; else if (st.title.trim().length < 3) st.msg = 'اكتب عنواناً للطلب'; else if (st.text.trim().length < 5) st.msg = 'اكتب نص الطلب';
      if (st.msg) return paint();
      st.busy = true; paint();
      const r = await reqApi('requests', 'POST', { targetType: st.kind, targetId: st.targetId, title: st.title, text: st.text });
      st.busy = false;
      if (r && r.ok) { st.sent = r.body.request; } else st.msg = r ? { bad_target: 'اختر جهة صحيحة', bad_title: 'اكتب عنواناً للطلب', bad_text: 'اكتب نص الطلب أطول' }[r.body.error] || 'تعذر الإرسال' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const reset = () => { st.sent = null; st.title = ''; st.text = ''; st.targetId = ''; paint(); };
    const paint = () => {
      if (!st.targets) return root.replaceChildren(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      if (!st.targets.canSend) return root.replaceChildren(el('div', { class: 'note warn', text: 'ما عندك صلاحية إرسال طلبات. تُعطى هذي الصلاحية من «حسابات الأفراد» — تفعيل «يرسل طلب لفرقة…» أو «يرسل طلب لحساب فرد».' }));
      if (st.sent) return root.replaceChildren(el('div', { class: 'rep-ok' },
        el('h4', { text: '✓ تم إرسال الطلب' }),
        el('p', { text: `وصل الطلب إلى: ${st.sent.targetLabel}` }),
        tb('إرسال طلب آخر', reset, 'pri')));
      const hasTeams = st.targets.teams.length, hasAccounts = st.targets.accounts.length;
      const kindSel = hasTeams && hasAccounts ? selectEl('req-kind', st.kind, [['team', 'فرقة'], ['account', 'حساب فرد']], (v) => { st.kind = v; st.targetId = ''; paint(); }) : null;
      const list = st.kind === 'team' ? st.targets.teams : st.targets.accounts;
      const label = (x) => (st.kind === 'team' ? x.name : x.display + (x.rank ? ' · ' + x.rank : ''));
      const targetSel = selectEl('req-target', st.targetId, [['', 'اختر الجهة المُرسَل إليها'], ...list.map((x) => [x.id, label(x)])], (v) => { st.targetId = v; });
      const ti = el('input', { type: 'text', placeholder: 'عنوان الطلب', maxlength: 120 }); ti.value = st.title; ti.addEventListener('input', () => { st.title = ti.value; });
      const tx = el('textarea', { class: 'ta', rows: 6, placeholder: 'نص الطلب أو المهمة بالتفصيل…' }); tx.value = st.text; tx.addEventListener('input', () => { st.text = tx.value; });
      root.replaceChildren(
        el('b', { text: '📨 إرسال طلب أو مهمة' }),
        kindSel ? field('نوع الجهة', 'req-kind', kindSel) : null,
        field(st.kind === 'team' ? 'الفرقة' : 'الحساب', 'req-target', targetSel),
        field('العنوان', 'req-ti', ti),
        field('نص الطلب', 'req-tx', tx),
        st.msg ? el('div', { class: 'err-t', text: st.msg }) : null,
        el('button', { class: 'tb pri big', type: 'button', text: st.busy ? '…' : 'إرسال الطلب', onclick: send })
      );
    };
    paint(); load();
    return root;
  }

  function reqInboxBlock() {
    const root = el('div', { class: 'rep-admin' });
    const st = { list: [], loaded: false };
    const load = async () => {
      let r = null;
      try { r = await reqApi('requests', 'GET'); } catch { r = null; }
      if (r && r.ok) {
        st.list = r.body.requests || []; st.loaded = true;
        st.list.filter((x) => x.dir === 'in' && !x.read).forEach((x) => { reqApi('requests/' + x.id + '/read', 'POST').catch(() => {}); });
      }
      paint();
    };
    const card = (x) => el('article', { class: 'rcard' },
      el('div', { class: 'rcard-h' }, el('h4', { text: x.title }), el('span', { class: 'rpts', text: x.dir === 'in' ? (x.read ? 'واردة' : 'واردة · جديد') : 'مُرسلة' })),
      el('div', { class: 'rline' }, x.dir === 'in' ? `من: ${x.fromName}` : `إلى: ${x.targetLabel}`),
      el('div', { class: 'rline', style: 'white-space:pre-wrap', text: x.text }),
      el('div', { class: 'rmeta', text: whenOf(x.at) }));
    const paint = () => {
      const inbox = st.list.filter((x) => x.dir === 'in');
      const sent = st.list.filter((x) => x.dir === 'out');
      root.replaceChildren(...[
        el('h3', { text: `الطلبات الواردة (${inbox.length})` }),
        ...(st.loaded ? (inbox.length ? inbox.map(card) : [el('div', { class: 'rf-hint', text: 'لا توجد طلبات واردة إليك.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
        sent.length ? el('h3', { text: `الطلبات اللي أرسلتها (${sent.length})` }) : null,
        ...sent.map(card),
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  // ---------- إعادة الهيكلة للقطاع: تدريب وتقييم شفهي بأسئلة الاختبار الرسمي ----------
  const trApi = (path, method, body) => api(path, { method, auth: true, headers: { 'Content-Type': 'application/json' }, body: body !== undefined ? JSON.stringify(body) : undefined });

  function trainingSettingsBlock() {
    if (!S.acad) return el('div', { class: 'note warn', text: 'هذه الإعدادات لمسؤول الأكاديمية فقط.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { open: S.trainingOpen, accs: [], q: '', loaded: false, busy: false };
    const load = async () => {
      let r = null;
      try { r = await api('training/trainers', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.accs = r.body.accounts || []; st.loaded = true; }
      paint();
    };
    const toggle = async () => {
      if (st.busy) return;
      st.busy = true; paint();
      const r = await trApi('training/toggle', 'PUT', { open: !st.open });
      st.busy = false;
      if (r && r.ok) { st.open = r.body.open; S.trainingOpen = r.body.open; toast(st.open ? 'الغرفة صارت مفتوحة للعساكر' : 'تم إغلاق الغرفة عن العساكر'); }
      paint();
    };
    const setTrainer = async (acc, on) => {
      const r = await trApi('affairs-accounts/' + acc.id + '/trainer', 'PUT', { trainer: on });
      if (r && r.ok) { acc.trainer = on; toast(on ? 'تم تعيينه مدرّباً' : 'تم إلغاء تعيينه مدرّباً'); } else toast('تعذر التنفيذ');
      paint();
    };
    const paint = () => {
      const q = st.q.trim().toLowerCase();
      const list = st.accs.filter((a) => !q || a.display.toLowerCase().includes(q) || a.username.toLowerCase().includes(q));
      const inp = el('input', { type: 'search', placeholder: 'ابحث عن حساب لتعيينه مدرّباً…' });
      inp.value = st.q;
      inp.addEventListener('input', () => { st.q = inp.value; paint(); });
      root.replaceChildren(
        el('div', { class: 'rcard' },
          el('div', { class: 'rcard-h' }, el('h4', { text: 'ظهور الغرفة للعساكر' }), el('span', { class: 'rpts', text: st.open ? 'مفتوحة' : 'مغلقة' })),
          el('div', { class: 'rline', text: st.open ? 'يشوفها كل عسكري مسجّل دخول.' : 'لا يشوفها إلا مسؤول الأكاديمية والمدرّبون والمشرفون.' }),
          el('div', { class: 'tools' }, tb(st.open ? '⏹ إغلاق الغرفة عن العساكر' : '▶ فتح الغرفة للعساكر', toggle, st.open ? 'del' : 'pri'))),
        el('h3', { text: 'تعيين المدرّبين' }),
        el('div', { class: 'rf-hint', text: 'اختر من الحسابات الموجودة من تكون «فرقة إعادة الهيكلة»، وهم وحدهم من يقدر يفتح تقييم متدرب.' }),
        inp,
        el('div', { class: 'tp-list' }, ...(st.loaded ? (list.length ? list.map((a) => el('div', { class: 'rcard', style: 'display:flex;align-items:center;justify-content:space-between;gap:10px' },
          el('div', null, el('b', { text: a.display }), el('small', { style: 'display:block', text: '@' + a.username + (a.rank ? ' · ' + a.rank : '') })),
          tb(a.trainer ? '🎓 مدرّب: مفعّل' : '🎓 مدرّب: معطّل', () => setTrainer(a, !a.trainer), a.trainer ? 'pri' : ''))) : [el('div', { class: 'rf-hint', text: 'لا توجد حسابات.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]))
      );
    };
    paint(); load();
    return root;
  }

  function trainingEvalBlock() {
    if (!(S.admin || S.trainer)) return el('div', { class: 'note warn', text: 'تقييم المتدربين لمدرّبي «إعادة الهيكلة» فقط. مسؤول الأكاديمية يعيّنك من تبويب «إعدادات الغرفة».' });
    const root = el('div', { class: 'rep-form' });
    const st = { rank: '', trainee: null, qs: null, answers: [], note: '', busy: false, err: '', result: null };
    const loadQs = async () => {
      let r = null;
      // طلب بسيط لأسئلة ثابتة بالسيرفر (ما فيه أي بطء فعلي بالمعالجة) — فننزّل مهلة الانتظار من 10 ثواني
      // الافتراضية إلى 5، حتى ما يضل المدرّب واقف ينتظر طويل قبل ما يشوف أي رد فعل بالشاشة.
      try { r = await api('training/questions', { auth: true, timeout: 5000 }); } catch { r = null; }
      if (r && r.ok) { st.qs = r.body.questions || []; st.answers = st.qs.map(() => -1); }
      else st.err = r && r.body && r.body.error === 'unauthorized' ? 'حسابك غير مسجّل كمدرّب حالياً — راجع تبويب «إعدادات الغرفة» مع مسؤول الأكاديمية' : 'تعذر تحميل الأسئلة، تأكد من اتصالك بالإنترنت';
      paint();
    };
    // نرسم فوراً (تظهر "جاري تحميل الأسئلة…" مباشرة لحظة الضغط) وبعدها نطلب الأسئلة بالخلفية — قبل هذا
    // التصحيح كانت الشاشة تضل مجمّدة بلا أي رد فعل طول مدة الطلب، وما يظهر "جاري التحميل" إلا بعد لحظات
    // من انتهائه فعلياً (أو فشله)، فيبدو الموقع متجمّداً.
    const pick = (m) => { st.trainee = m; st.rank = ''; paint(); if (!st.qs) loadQs(); };
    const answered = () => st.answers.filter((a) => a >= 0).length;
    const submit = async () => {
      if (st.busy) return;
      if (answered() < st.qs.length) return;
      st.busy = true; st.err = ''; paint();
      const r = await trApi('training', 'POST', { traineeId: st.trainee.id, answers: st.answers, note: st.note });
      st.busy = false;
      if (r && r.ok) { st.result = r.body.report; toast('تم إرسال التقرير إلى المشرف ✓'); } else st.err = r ? (r.body.error === 'closed' ? 'الغرفة مغلقة حالياً' : r.body.error === 'incomplete' ? 'أجب على كل الأسئلة' : 'تعذر الإرسال') : 'تعذر الاتصال بالخادم';
      paint();
    };
    const reset = () => { st.trainee = null; st.qs = null; st.answers = []; st.note = ''; st.result = null; st.err = ''; paint(); };
    const paint = () => {
      if (st.result) {
        const rp = st.result;
        return root.replaceChildren(el('div', { class: 'rep-ok' },
          el('h4', { text: '✓ أُرسل تقرير التدريب' }),
          el('p', null, el('b', { text: rp.traineeName }), ` (${rp.traineeRank}) — الدرجة: `, el('b', { text: rp.score + ' / 100' })),
          el('p', { text: rp.suggestedRank ? 'الرتبة المقترحة: ' + rp.suggestedRank : 'الدرجة أقل من 50 — لا يوجد ترقية (إعادة الاختبار).' }),
          el('p', { class: 'rf-hint', text: 'التقرير الآن عند المشرف بانتظار الموافقة؛ عندها تُطبَّق الرتبة فعلياً.' }),
          tb('تقييم متدرب آخر', reset, 'pri')));
      }
      if (!st.trainee) {
        const members = getMembers(S.data).filter((m) => m.name);
        const allRanks = rankListClient().filter((r) => members.some((m) => m.rank === r));
        const rankSel = selectEl('tr-rank', st.rank, [['', 'اختر الرتبة'], ...allRanks.map((r) => [r, r])], (v) => { st.rank = v; paint(); });
        const list = st.rank ? members.filter((m) => m.rank === st.rank) : [];
        return root.replaceChildren(
          el('b', { text: '١. اختر رتبة المتدرب، بعدها اسمه' }),
          field('الرتبة', 'tr-rank', rankSel),
          el('div', { class: 'tp-list' }, ...(st.rank
            ? (list.length ? list.map((m) => el('button', { type: 'button', class: 'tp-row', onclick: () => pick(m) },
                el('b', { text: m.name }), el('small', { text: m.rank || '—' }))) : [el('div', { class: 'rf-hint', text: 'لا يوجد أحد بهذي الرتبة.' })])
            : [el('div', { class: 'rf-hint', text: 'اختر الرتبة أولاً لتظهر أسماء أفرادها.' })]))
        );
      }
      if (!st.qs) {
        return root.replaceChildren(
          st.err
            ? el('div', { class: 'rep-form' }, el('div', { class: 'err-t', text: st.err }), tb('🔄 إعادة المحاولة', () => { st.err = ''; loadQs(); }, 'pri'))
            : el('div', { class: 'rf-hint loading', text: 'جاري تحميل الأسئلة…' })
        );
      }
      const qnodes = st.qs.map((q, i) => el('div', { class: 'rcard' },
        el('div', { class: 'rline' }, el('b', { text: `${i + 1}. ` }), q.text),
        el('div', { class: 'tools', style: 'flex-wrap:wrap' }, ...q.options.map((op, oi) =>
          tb(op, () => { st.answers[i] = oi; paint(); }, st.answers[i] === oi ? 'pri' : '')))));
      const noteI = el('textarea', { class: 'ta', rows: 2, placeholder: 'ملاحظات عن أداء المتدرب (اختياري)' });
      noteI.value = st.note;
      noteI.addEventListener('input', () => { st.note = noteI.value; });
      root.replaceChildren(
        el('div', { class: 'rcard' },
          el('div', { class: 'rcard-h' }, el('h4', { text: st.trainee.name }), el('span', { class: 'rpts', text: st.trainee.rank || '—' })),
          el('div', { class: 'rline', text: 'سجّل إجابته على كل سؤال وهو يجاوبك شفهياً، بنفس أسئلة الاختبار الرسمي.' }),
          tb('✕ تغيير المتدرب', reset)),
        el('b', { text: `٢. الأسئلة (${answered()} / ${st.qs.length})` }),
        ...qnodes,
        field('ملاحظات', 'tr-note', noteI),
        st.err ? el('div', { class: 'err-t', text: st.err }) : null,
        el('button', { class: 'tb pri big', type: 'button', text: st.busy ? '…' : `إرسال التقرير إلى المشرف (${answered()}/${st.qs.length})`, disabled: answered() < st.qs.length || st.busy, onclick: submit })
      );
    };
    paint();
    return root;
  }

  function trainingReviewBlock() {
    if (!can('promote')) return el('div', { class: 'note warn', text: 'مراجعة تقارير التدريب تحتاج صلاحية الترقية.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { list: [], loaded: false, busy: '' };
    const load = async () => {
      let r = null;
      try { r = await api('training', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.list = r.body.reports || []; st.loaded = true; }
      paint();
    };
    const accept = async (rp) => {
      st.busy = rp.id; paint();
      const r = await trApi('training/' + rp.id + '/accept', 'POST');
      st.busy = '';
      if (r && r.ok) toast('تمت الموافقة وتطبيق الرتبة ✓'); else toast(r ? { already_decided: 'سبق البت في هذا التقرير', no_rank_for_score: 'الدرجة لا تقابل رتبة (أقل من 50)' }[r.body.error] || 'تعذر التنفيذ' : 'تعذر الاتصال بالخادم');
      await load();
    };
    const reject = async (rp, reasonEl) => {
      const reason = reasonEl.value.trim();
      if (!reason) return toast('اكتب سبب الرفض');
      st.busy = rp.id; paint();
      const r = await trApi('training/' + rp.id + '/reject', 'POST', { reason });
      st.busy = '';
      if (r && r.ok) toast('تم الرفض'); else toast('تعذر التنفيذ');
      await load();
    };
    const card = (rp) => {
      const c = el('article', { class: 'rcard' },
        el('div', { class: 'rcard-h' }, el('h4', { text: rp.traineeName }), el('span', { class: 'rpts', text: rp.status === 'pending' ? 'بانتظار موافقتك' : rp.status === 'accepted' ? 'مقبول' : 'مرفوض' })),
        el('div', { class: 'rline' }, el('b', { text: 'الرتبة الحالية: ' }), rp.traineeRank, ' · ', el('b', { text: 'المدرّب: ' }), rp.trainerName),
        el('div', { class: 'rline' }, el('b', { text: 'الدرجة: ' }), rp.score + ' / 100', ' · ', el('b', { text: 'الرتبة المقترحة: ' }), rp.suggestedRank || '— (أقل من 50)'),
        rp.note ? el('div', { class: 'rline note-t', text: 'ملاحظات المدرّب: ' + rp.note }) : null,
        el('div', { class: 'rmeta', text: whenOf(rp.at) }));
      if (rp.status === 'pending') {
        const reasonEl = el('textarea', { class: 'ta', rows: 2, placeholder: 'سبب الرفض (مطلوب عند الرفض)' });
        addKids(c,
          el('div', { class: 'tools' }, tb(st.busy === rp.id ? '…' : (rp.suggestedRank ? '✓ موافقة وتطبيق الرتبة ' + rp.suggestedRank : '✓ موافقة (بدون تغيير رتبة)'), () => accept(rp), 'pri')),
          el('div', { class: 'rf' }, reasonEl),
          el('div', { class: 'tools' }, tb('✕ رفض مع السبب', () => reject(rp, reasonEl), 'del')));
      } else {
        addKids(c, el('div', { class: 'rline', text: `${rp.status === 'accepted' ? 'طُبّقت الرتبة' : 'رُفض'} · ${whenOf(rp.decidedAt)}${rp.decidedBy ? ' · بواسطة ' + rp.decidedBy : ''}` }),
          rp.reason ? el('div', { class: 'rline note-t', text: 'سبب الرفض: ' + rp.reason }) : null);
      }
      return c;
    };
    const paint = () => {
      const pend = st.list.filter((r) => r.status === 'pending');
      const done = st.list.filter((r) => r.status !== 'pending').slice(0, 30);
      root.replaceChildren(...[
        el('h3', { text: `تقارير بانتظار الموافقة (${pend.length})` }),
        ...(st.loaded ? (pend.length ? pend.map(card) : [el('div', { class: 'rf-hint', text: 'لا توجد تقارير بانتظار الموافقة.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
        done.length ? el('h3', { text: 'تقارير التدريب المنتهية' }) : null,
        ...done.map(card),
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  // ---------- ونقات LSPD (مؤهلات تطلع في جدول الأفراد) ----------
  const LSPD_WING_NAMES = { interceptor: 'Interceptor', air: 'Air Ship', bikes: 'Motorcycle', dispatch: 'Dispatch', negotiation: 'Negotiation' };
  function lspdWingsBlock() {
    if (!(S.admin || can('wingsHead') || (S.wingHead && S.wingHead.length))) return el('div', { class: 'note', text: 'إدارة ونقات LSPD لمسؤول الونقات ورؤساء الونقات فقط. ونقاتك تطلع عندك في جدول الأفراد.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { d: null, err: '', sel: '', rank: '', pick: '', head: '', busy: false };
    const ERR = { unauthorized: 'ليست لديك صلاحية', not_head: 'أنت مو رئيس هذا الونق', bad_member: 'اختر العسكري', bad_wing: 'ونق غير صحيح', not_found: 'غير موجود' };
    const load = async () => {
      let r = null;
      try { r = await api('lspd-wings', { auth: true }); } catch { r = null; }
      // نتأكد إن الرد فيه "me" فعلاً قبل القبول — تفادياً لانهيار الصفحة لو رجع رد ناقص/غير متوقع
      if (r && r.ok && r.body && r.body.me) { st.d = r.body; st.err = ''; } else st.err = r && r.body ? ERR[r.body.error] || 'تعذر التحميل' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const put = async (sub, body, ok) => {
      if (st.busy) return;
      st.busy = true;
      let r = null;
      try { r = await api('lspd-wings/' + sub, { method: 'PUT', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok && r.body && r.body.me) { st.d = r.body; st.err = ''; toast(ok); if (sub === 'give') { S.memberWings = S.memberWings || {}; const cur = new Set(S.memberWings[body.memberId] || []); if (body.on) cur.add(body.wing); else cur.delete(body.wing); S.memberWings[body.memberId] = [...cur]; } }
      else st.err = r && r.body ? ERR[r.body.error] || 'تعذر التنفيذ' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const paint = () => {
      const d = st.d;
      if (!d || !d.me) return root.replaceChildren(el('div', { class: st.err ? 'err-t' : 'rf-hint', text: st.err || 'جاري التحميل…' }));
      const mine = d.me.headOf;
      if (!mine.includes(st.sel)) st.sel = mine[0] || '';
      const parts = [el('div', { class: 'rf-pts', text: d.me.commander ? 'أنت مسؤول الونقات: تعيّن رئيس لكل ونق، وتقدر تعطي أي ونق.' : 'أنت رئيس: ' + mine.map((id) => LSPD_WING_NAMES[id] || id).join('، ') })];
      // تعيين رؤساء الونقات (لمسؤول الونقات)
      if (d.me.commander) {
        parts.push(el('h3', { text: 'رؤساء الونقات' }));
        const rows = d.wings.map((w) => el('tr', null,
          el('td', null, el('b', { text: w.name })),
          el('td', null, ...(d.heads[w.id].length ? d.heads[w.id].map((a) => el('span', { class: 'chip on', style: 'margin:2px' }, (a.rank ? a.rank + ' · ' : '') + a.display + ' ', el('button', { type: 'button', class: 'x', text: '✕', title: 'إزالة', onclick: () => put('heads', { wing: w.id, accountId: a.id, on: false }, 'تمت إزالة الرئيس') }))) : [el('span', { class: 'rmeta', text: 'بدون رئيس' })]))));
        const accSel = selectEl('lw-head-acc', st.head, [['', 'اختر الحساب'], ...d.accounts.map((a) => [a.id, (a.rank ? a.rank + ' · ' : '') + a.display])], (v) => { st.head = v; });
        const wingSel = selectEl('lw-head-wing', st.headWing || d.wings[0].id, d.wings.map((w) => [w.id, w.name]), (v) => { st.headWing = v; });
        parts.push(el('div', { class: 'tbl' }, el('div', { class: 'tbl-w' }, el('table', null, el('thead', null, el('tr', null, el('th', { text: 'الونق' }), el('th', { text: 'الرئيس' }))), el('tbody', null, ...rows)))),
          el('div', { class: 'rf-grid' }, field('الحساب', 'lw-head-acc', accSel), field('رئيس لونق', 'lw-head-wing', wingSel)),
          el('div', { class: 'tools' }, tb('＋ تعيين رئيس ونق', () => { if (!st.head) return toast('اختر الحساب أولاً'); put('heads', { wing: st.headWing || d.wings[0].id, accountId: st.head, on: true }, 'تم تعيين رئيس الونق ✓'); st.head = ''; }, 'gold')));
      }
      // إعطاء الونق للأفراد (لرئيس الونق)
      if (mine.length) {
        parts.push(el('h3', { text: 'إعطاء الونق للأفراد' }), el('div', { class: 'tools', style: 'margin-bottom:8px' },
          ...mine.map((id) => el('button', { class: 'chip' + (id === st.sel ? ' on' : ''), type: 'button', text: `${LSPD_WING_NAMES[id] || id} (${(d.holders[id] || []).length})`, onclick: () => { st.sel = id; paint(); } }))));
        const holders = d.holders[st.sel] || [];
        const members = getMembers(S.data);
        const have = new Set(holders.map((h) => h.memberId));
        const ranks = [...new Set(members.map((m) => m.rank))];
        const rankSel = selectEl('lw-rank', st.rank, [['', 'اختر الرتبة'], ...ranks.map((r) => [r, r || '(بدون رتبة)'])], (v) => { st.rank = v; st.pick = ''; paint(); });
        const nameSel = selectEl('lw-name', st.pick, [['', st.rank ? 'اختر الاسم' : 'اختر الرتبة أولاً'], ...members.filter((m) => m.rank === st.rank && !have.has(m.id)).map((m) => [m.id, (m.badge ? m.badge + ' · ' : '') + m.name])], (v) => { st.pick = v; });
        nameSel.disabled = !st.rank;
        const hrows = holders.map((h) => el('tr', null, el('td', { text: h.badge || '—' }), el('td', null, el('b', { text: h.name })), el('td', { text: h.rank || '—' }), el('td', { text: (h.by || '—') + (h.at ? ' · ' + whenOf(h.at) : '') }),
          el('td', null, tb('✕ سحب الونق', () => { if (confirm('سحب ونق ' + (LSPD_WING_NAMES[st.sel] || '') + ' من ' + h.name + '؟')) put('give', { wing: st.sel, memberId: h.memberId, on: false }, 'تم سحب الونق'); }, 'del'))));
        parts.push(el('div', { class: 'rf-grid' }, field('الرتبة', 'lw-rank', rankSel), field('العسكري', 'lw-name', nameSel)),
          el('div', { class: 'tools' }, tb('＋ إعطاء ونق ' + (LSPD_WING_NAMES[st.sel] || ''), () => { if (!st.pick) return toast('اختر العسكري أولاً'); const id = st.pick; st.pick = ''; put('give', { wing: st.sel, memberId: id, on: true }, 'تم إعطاء الونق ✓ — طلع في جدول الأفراد'); }, 'gold')),
          el('h4', { text: `حاملين ونق ${LSPD_WING_NAMES[st.sel] || ''} (${holders.length})` }),
          el('div', { class: 'tbl' }, el('div', { class: 'tbl-w' }, el('table', null,
            el('thead', null, el('tr', null, ...['الشارة', 'الاسم', 'الرتبة', 'أعطاه', ''].map((t) => el('th', { text: t })))),
            el('tbody', null, ...(hrows.length ? hrows : [el('tr', null, el('td', { colspan: 5, text: 'محد عنده هذا الونق بعد.' }))]))))));
      }
      if (st.err) parts.push(el('div', { class: 'err-t', text: st.err }));
      root.replaceChildren(...parts);
    };
    paint(); load();
    return root;
  }
  // خانة «الونقات» في جدول الأفراد
  function wingsCell(memberId) {
    const ids = (S.memberWings && S.memberWings[memberId]) || [];
    return el('td', { class: 'wingc' }, ...ids.map((id) => el('span', { class: 'wing-chip', text: LSPD_WING_NAMES[id] || id })));
  }

  // خانة الديسكورد (يوزر نيم) في آخر الجدول — تُعبّأ أوتوماتيكياً عند قبول طلب إنشاء الحساب، ولا يعدّلها إلا الأدمن الكامل
  function discordCell(b, ri) {
    const p = b.prog[ri];
    if (!p || typeof p !== 'object') return el('td', { class: 'dcc' });
    if (editing() && S.admin) return ed('td', p, 'discord', { cls: 'dcc', single: true, ph: 'يوزر الديسكورد' });
    return el('td', { class: 'dcc', dir: 'ltr', text: p.discord || '—' });
  }

  // ---------- الإعلانات (للعساكر فقط) ----------
  function announcementsBlock() {
    if (!S.in) return el('div', { class: 'note warn', text: 'الإعلانات للعساكر فقط — سجّل دخولك.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { items: null, canPost: false, err: '', busy: false, msg: '', f: { title: '', text: '', blob: null, url: '' } };
    const ERR = { bad_title: 'اكتب عنوان الإعلان', bad_text: 'اكتب نص الإعلان', rate_limited: 'إعلانات كثيرة، حاول بعد قليل', unauthorized: 'ليست لديك صلاحية النشر', too_large: 'الصورة كبيرة', bad_image: 'الصورة غير صالحة', not_owner: 'تقدر تحذف إعلاناتك فقط' };
    const load = async () => {
      let r = null;
      try { r = await api('announcements', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.items = r.body.items || []; st.canPost = !!r.body.canPost; st.err = ''; } else st.err = 'تعذر تحميل الإعلانات';
      paint();
    };
    const publish = async () => {
      if (st.busy) return;
      const f = st.f;
      st.msg = '';
      if (f.title.trim().length < 3) st.msg = ERR.bad_title; else if (f.text.trim().length < 3) st.msg = ERR.bad_text;
      if (st.msg) return paint();
      st.busy = true; paint();
      let r = null;
      try { r = await api('announcements', { method: 'POST', auth: true, timeout: 60000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: f.title, text: f.text, image: f.blob ? await toDataUrl(f.blob) : '' }) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok) { toast('تم نشر الإعلان ✓'); if (f.url) URL.revokeObjectURL(f.url); st.f = { title: '', text: '', blob: null, url: '' }; return load(); }
      st.msg = r ? ERR[r.body.error] || 'تعذر النشر' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const del = async (it) => {
      if (!confirm('حذف إعلان «' + it.title + '»؟')) return;
      let r = null;
      try { r = await api('announcements/' + it.id, { method: 'DELETE', auth: true }); } catch { r = null; }
      if (r && r.ok) { toast('تم الحذف'); load(); } else toast(r ? ERR[r.body.error] || 'تعذر الحذف' : 'تعذر الاتصال بالخادم');
    };
    const paint = () => {
      if (!st.items) return root.replaceChildren(el('div', { class: st.err ? 'err-t' : 'rf-hint', text: st.err || 'جاري التحميل…' }));
      const parts = [];
      if (st.canPost) {
        const f = st.f;
        const ti = el('input', { type: 'text', id: 'an-title', maxlength: 120, placeholder: 'عنوان الإعلان' });
        ti.value = f.title; ti.addEventListener('input', () => { f.title = ti.value; });
        const tx = el('textarea', { class: 'ta', id: 'an-text', rows: 4, maxlength: 3000, placeholder: 'نص الإعلان…' });
        tx.value = f.text; tx.addEventListener('input', () => { f.text = tx.value; });
        parts.push(el('h3', { text: 'نشر إعلان' }), el('div', { class: 'rep-form' }, ...[
          field('العنوان', 'an-title', ti), field('النص', 'an-text', tx), field('صورة (اختياري)', 'an-img', proofPicker(f)),
          st.msg ? el('div', { class: 'err-t', text: st.msg }) : null,
          el('button', { class: 'tb pri big', type: 'button', text: st.busy ? '…' : 'نشر الإعلان', onclick: publish }),
        ].filter(Boolean)));
      }
      parts.push(el('h3', { text: `الإعلانات (${st.items.length})` }), ...(st.items.length ? st.items.map((it) => el('article', { class: 'rcard accepted' }, ...[
        el('div', { class: 'rcard-h' }, el('h4', { text: '📢 ' + it.title }), el('span', { class: 'rpts', text: whenOf(it.at) })),
        el('div', { class: 'rline', style: 'white-space:pre-wrap', text: it.text }),
        it.image ? proofImg(it.image) : null,
        el('div', { class: 'rmeta', text: 'نشره: ' + (it.by || '—') }),
        st.canPost ? el('div', { class: 'tools' }, tb('🗑 حذف', () => del(it), 'del')) : null,
      ].filter(Boolean))) : [el('div', { class: 'rf-hint', text: 'لا توجد إعلانات بعد.' })]));
      root.replaceChildren(...parts);
    };
    paint(); load();
    return root;
  }

  // ---------- الشؤون: الفصل (مع سبب) ----------
  function dismissBlock() {
    if (!can('rosterDel')) return el('div', { class: 'note warn', text: 'الفصل يحتاج صلاحية «حذف أفراد».' });
    const root = el('div', { class: 'rep-admin' });
    const st = { rank: '', id: '', reason: '', list: null, busy: false, msg: '' };
    const undo = async (id) => {
      if (!confirm('إلغاء الفصل وإرجاعه لجدول الأفراد بنفس اسمه ونقاطه وستريكاته؟')) return;
      let r = null;
      try { r = await api('dismiss/' + id + '/undo', { method: 'POST', auth: true }); } catch { r = null; }
      if (r && r.ok) { toast('تم إلغاء الفصل ✓ — رجع للجدول'); try { await loadContent(); } catch {} render(false); load(); } else toast(r && r.body.error === 'already_undone' ? 'سبق إلغاء هذا الفصل' : 'تعذر الإلغاء');
    };
    const ERR = { no_reason: 'اكتب سبب الفصل', bad_member: 'اختر العسكري', protected: 'ما تقدر تفصل حساب أدمن', self: 'ما تقدر تفصل نفسك', unauthorized: 'ليست لديك صلاحية' };
    const load = async () => {
      let r = null;
      try { r = await api('dismiss', { auth: true }); } catch { r = null; }
      st.list = r && r.ok ? r.body.list || [] : [];
      paint();
    };
    const submit = async () => {
      if (st.busy) return;
      st.msg = '';
      if (!st.id) st.msg = ERR.bad_member; else if (st.reason.trim().length < 3) st.msg = ERR.no_reason;
      if (st.msg) return paint();
      const m = getMembers(S.data).find((x) => x.id === st.id);
      if (!confirm(`فصل ${m ? m.name : ''}؟\nينشال من جدول الأفراد، وتنشال منه كل الونقات، ويفقد حسابه كل الصلاحيات.`)) return;
      st.busy = true; paint();
      let r = null;
      try { r = await api('dismiss', { method: 'POST', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ memberId: st.id, reason: st.reason }) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok) {
        toast('تم الفصل ✓ — انشال من الجدول');
        try { await loadContent(); } catch {}
        render(false);
        return;
      }
      st.msg = r ? ERR[r.body.error] || 'تعذر الفصل' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const paint = () => {
      const members = getMembers(S.data);
      const ranks = [...new Set(members.map((m) => m.rank))];
      const rs = selectEl('ds-rank', st.rank, [['', 'اختر الرتبة'], ...ranks.map((r) => [r, r || '(بدون رتبة)'])], (v) => { st.rank = v; st.id = ''; paint(); });
      const ns = selectEl('ds-name', st.id, [['', st.rank ? 'اختر العسكري' : 'اختر الرتبة أولاً'], ...members.filter((m) => m.rank === st.rank).map((m) => [m.id, (m.badge ? m.badge + ' · ' : '') + m.name])], (v) => { st.id = v; });
      ns.disabled = !st.rank;
      const ta = el('textarea', { class: 'ta', id: 'ds-reason', rows: 3, maxlength: 600, placeholder: 'سبب الفصل…' });
      ta.value = st.reason; ta.addEventListener('input', () => { st.reason = ta.value; });
      root.replaceChildren(...[
        el('div', { class: 'rep-form' }, ...[
          el('div', { class: 'rf-grid' }, field('الرتبة', 'ds-rank', rs), field('العسكري', 'ds-name', ns)),
          field('سبب الفصل', 'ds-reason', ta),
          st.msg ? el('div', { class: 'err-t', text: st.msg }) : null,
          el('button', { class: 'tb big del', type: 'button', text: st.busy ? '…' : '⛔ فصل العسكري', onclick: submit }),
        ].filter(Boolean)),
        el('h3', { text: 'سجل الفصل' }),
        ...(!st.list ? [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })] : st.list.length ? st.list.map((x) => el('article', { class: 'rcard rejected' },
          el('div', { class: 'rcard-h' }, el('h4', { text: '⛔ ' + ((x.member && x.member.badge) ? x.member.badge + ' · ' : '') + ((x.member && x.member.name) || '—') }), el('span', { class: 'rpts', text: (x.member && x.member.rank) || '' })),
          el('div', { class: 'rline', style: 'white-space:pre-wrap' }, el('b', { text: 'السبب: ' }), x.reason),
          x.accounts && x.accounts.length ? el('div', { class: 'rline' }, el('b', { text: 'الحساب: ' }), x.accounts.join('، ') + ' (انسحبت صلاحياته)') : null,
          el('div', { class: 'rmeta', text: `فصله: ${x.by || '—'} · ${whenOf(x.at)}` }),
          el('div', { class: 'tools' }, tb('↩ إلغاء الفصل', () => undo(x.id), 'gold')))) : [el('div', { class: 'rf-hint', text: 'ما فيه أحد مفصول بعد.' })]),
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  // ---------- الإجازات ----------
  const LEAVE_ERR = {
    bad_dates: 'اختر تاريخ البداية والنهاية (النهاية بعد البداية).', too_long: 'أقصى مدة للإجازة 90 يوم.', past: 'تاريخ البداية قديم.', bad_reason: 'اكتب العذر.',
    not_linked: 'حسابك غير مربوط باسمك في جدول الأفراد — راجع الأدمن.', already_pending: 'عندك طلب إجازة قيد المراجعة.', rate_limited: 'طلبات كثيرة، حاول بعد قليل.', full: 'الطلبات ممتلئة حالياً.',
    already_decided: 'سبق البت في هذا الطلب.', not_active: 'الإجازة مو فعّالة.', unauthorized: 'انتهت الجلسة أو لا تملك الصلاحية.',
  };
  const isoToday = () => new Date().toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;
  const fmtDate = (s) => (s ? String(s).split('-').reverse().join('/') : '—');
  const LEAVE_STATUS = { pending: 'قيد المراجعة', approved: 'مقبولة', rejected: 'مرفوضة', ended: 'أُزيلت العلامة' };
  function leaveCard(v, ...extra) {
    const m = v.member || {};
    const cls = v.status === 'rejected' ? 'rejected' : v.status === 'pending' ? 'pending' : 'accepted';
    return el('article', { class: 'rcard ' + cls }, ...[
      el('div', { class: 'rcard-h' }, el('h4', { text: (m.badge ? m.badge + ' · ' : '') + (m.name || '—') }), el('span', { class: 'rpts', text: LEAVE_STATUS[v.status] || v.status })),
      m.rank ? el('div', { class: 'rline' }, el('b', { text: 'الرتبة: ' }), m.rank) : null,
      el('div', { class: 'rline' }, el('b', { text: 'تبدأ: ' }), fmtDate(v.from), ' · ', el('b', { text: 'تنتهي: ' }), fmtDate(v.to), ' · ', el('b', { text: 'المدة: ' }), `${v.days} يوم`),
      el('div', { class: 'rline', style: 'white-space:pre-wrap' }, el('b', { text: 'العذر: ' }), v.reason || '—'),
      el('div', { class: 'rmeta', text: 'تاريخ الطلب: ' + whenOf(v.at) + (v.decidedBy ? ` · راجعه: ${v.decidedBy}` : '') + (v.endedBy ? ` · أزال العلامة: ${v.endedBy}` : '') }),
      v.rejectReason ? el('div', { class: 'rline note-t', text: 'سبب الرفض: ' + v.rejectReason }) : null,
      ...extra,
    ].filter(Boolean));
  }
  // طلب إجازة (للعسكري)
  function leaveFormBlock() {
    if (!S.acct) return el('div', { class: 'note', text: S.admin ? 'طلب الإجازة للعساكر: كل عسكري يدخل بحسابه ويطلب من هنا. المراجعة من «الشؤون ← الإجازات».' : 'سجّل دخولك بحسابك العسكري لطلب إجازة.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { d: null, err: '', busy: false, msg: '', f: { from: isoToday(), to: isoToday(), reason: '' } };
    const load = async () => {
      let r = null;
      try { r = await api('leaves/mine', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.d = r.body; st.err = ''; } else st.err = r ? LEAVE_ERR[r.body.error] || 'تعذر التحميل' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const submit = async () => {
      if (st.busy) return;
      const f = st.f;
      st.msg = '';
      if (!f.from || !f.to || daysBetween(f.from, f.to) < 1) st.msg = LEAVE_ERR.bad_dates; else if (daysBetween(f.from, f.to) > 90) st.msg = LEAVE_ERR.too_long; else if (f.reason.trim().length < 3) st.msg = LEAVE_ERR.bad_reason;
      if (st.msg) return paint();
      st.busy = true; paint();
      let r = null;
      try { r = await api('leaves', { method: 'POST', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok) { toast('تم إرسال طلب الإجازة إلى الشؤون ✓'); st.f = { from: isoToday(), to: isoToday(), reason: '' }; return load(); }
      st.msg = r ? LEAVE_ERR[r.body.error] || 'تعذر الإرسال' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const paint = () => {
      const d = st.d;
      if (!d) return root.replaceChildren(el('div', { class: st.err ? 'err-t' : 'rf-hint', text: st.err || 'جاري التحميل…' }));
      const parts = [];
      if (!d.linked) parts.push(el('div', { class: 'note warn', text: LEAVE_ERR.not_linked }));
      else {
        const f = st.f;
        const dur = el('div', { class: 'rf-pts' });
        const showDur = () => { const n = f.from && f.to ? daysBetween(f.from, f.to) : 0; dur.textContent = n >= 1 ? `مدة الإجازة: ${n} يوم` : 'تاريخ النهاية لازم يكون بعد البداية'; };
        const date = (key, id) => { const i = el('input', { type: 'date', id, min: isoToday() }); i.value = f[key]; i.addEventListener('input', () => { f[key] = i.value; showDur(); }); return i; };
        const rs = el('textarea', { class: 'ta', id: 'lv-reason', rows: 3, maxlength: 600, placeholder: 'سبب الإجازة (سفر، ظرف خاص، اختبارات…)' });
        rs.value = f.reason; rs.addEventListener('input', () => { f.reason = rs.value; });
        showDur();
        parts.push(el('h3', { text: 'طلب إجازة جديد' }), el('div', { class: 'rep-form' }, ...[
          el('div', { class: 'rf-grid' }, field('من تاريخ', 'lv-from', date('from', 'lv-from')), field('إلى تاريخ', 'lv-to', date('to', 'lv-to'))),
          dur,
          field('العذر', 'lv-reason', rs),
          st.msg ? el('div', { class: 'err-t', text: st.msg }) : null,
          el('button', { class: 'tb pri big', type: 'button', text: st.busy ? '…' : 'إرسال الطلب إلى الشؤون', onclick: submit }),
        ].filter(Boolean)));
      }
      parts.push(el('h3', { text: `طلباتي (${d.leaves.length})` }), ...(d.leaves.length ? d.leaves.map((v) => leaveCard(v)) : [el('div', { class: 'rf-hint', text: 'ما طلبت أي إجازة بعد.' })]));
      root.replaceChildren(...parts);
    };
    paint(); load();
    return root;
  }
  // لوحة الإجازات (لكل من سجّل دخول، مو للزوار)
  function leaveBoardBlock() {
    if (!S.in) return el('div', { class: 'note warn', text: 'سجّل دخولك لعرض الإجازات.' });
    const root = el('div');
    root.append(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
    api('leaves/board', { auth: true }).then((r) => {
      if (!r.ok) return root.replaceChildren(el('div', { class: 'err-t', text: 'تعذر تحميل الإجازات' }));
      const rows = (r.body.leaves || []).map((v) => el('tr', { class: v.active ? 'on-leave' : '' },
        el('td', null, el('b', { text: (v.member && v.member.name) || '—' })),
        el('td', { text: (v.member && v.member.rank) || '—' }),
        el('td', { text: (v.member && v.member.badge) || '—' }),
        el('td', { text: fmtDate(v.from) }), el('td', { text: fmtDate(v.to) }), el('td', { text: `${v.days} يوم` }),
        el('td', null, el('span', { class: 'leave-chip', text: v.active ? '🟡 في إجازة الآن' : '⏳ تبدأ ' + fmtDate(v.from) }))));
      root.replaceChildren(el('div', { class: 'tbl' }, el('div', { class: 'tbl-w' }, el('table', null,
        el('thead', null, el('tr', null, ...['العسكري', 'الرتبة', 'الشارة', 'من', 'إلى', 'المدة', 'الحالة'].map((t) => el('th', { text: t })))),
        el('tbody', null, ...(rows.length ? rows : [el('tr', null, el('td', { colspan: 7, text: 'لا يوجد أحد في إجازة حالياً.' }))]))))));
    }).catch(() => root.replaceChildren(el('div', { class: 'err-t', text: 'تعذر الاتصال بالخادم' })));
    return root;
  }
  // الشؤون: الإجازات (قبول/رفض + إزالة العلامة)
  function leaveInboxBlock() {
    if (!(can('reports') || can('rosterAdd'))) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية هذا القسم.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { list: [], today: isoToday(), err: '', loaded: false, busy: false };
    const act = async (path, body, ok) => {
      if (st.busy) return;
      st.busy = true; st.err = ''; paint();
      let r = null;
      try { r = await api(path, { method: 'POST', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); } catch { r = null; }
      st.busy = false;
      if (!r || !r.ok) st.err = r ? LEAVE_ERR[r.body.error] || 'تعذر التنفيذ' : 'تعذر الاتصال بالخادم';
      else { if (r.body.leaves) S.leaves = r.body.leaves; if (ok) toast(ok); }
      await load();
    };
    const load = async () => {
      let r = null;
      try { r = await api('leaves/list', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.list = r.body.leaves || []; st.today = r.body.today || isoToday(); st.loaded = true; } else if (r && r.status === 401) st.err = LEAVE_ERR.unauthorized;
      paint();
    };
    const paint = () => {
      const pend = st.list.filter((v) => v.status === 'pending').reverse();
      const active = st.list.filter((v) => v.status === 'approved' && v.to >= st.today).sort((a, b) => (a.to < b.to ? -1 : 1));
      const done = st.list.filter((v) => v.status !== 'pending' && !(v.status === 'approved' && v.to >= st.today)).slice(0, 30);
      const pendCard = (v) => {
        const reason = el('input', { type: 'text', placeholder: 'سبب الرفض (اختياري)', maxlength: 400, style: 'margin-top:6px' });
        return leaveCard(v,
          el('div', { class: 'tools' }, tb(st.busy ? '…' : '✓ قبول الإجازة', () => act('leaves/' + v.id + '/approve', {}, 'تم قبول الإجازة ✓ — طلعت العلامة الصفراء في الجدول'), 'pri')),
          el('div', { class: 'rf' }, reason),
          el('div', { class: 'tools' }, tb('✕ رفض', () => act('leaves/' + v.id + '/reject', { reason: reason.value }, 'تم الرفض'), 'del')));
      };
      const activeCard = (v) => leaveCard(v, el('div', { class: 'tools' }, tb('إزالة علامة الإجازة', () => { if (confirm('إزالة علامة الإجازة عن ' + ((v.member && v.member.name) || '') + '؟')) act('leaves/' + v.id + '/end', {}, 'تمت إزالة العلامة'); }, 'del')));
      root.replaceChildren(...[
        st.err ? el('div', { class: 'err-t', text: st.err }) : null,
        el('h3', { text: `طلبات إجازة جديدة (${pend.length})` }),
        ...(st.loaded ? (pend.length ? pend.map(pendCard) : [el('div', { class: 'rf-hint', text: 'لا توجد طلبات جديدة.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
        el('h3', { text: `إجازات فعّالة (${active.length})` }),
        ...(active.length ? active.map(activeCard) : [el('div', { class: 'rf-hint', text: 'لا يوجد أحد في إجازة حالياً.' })]),
        done.length ? el('h3', { text: 'طلبات الإجازات المنتهية' }) : null,
        ...done.map((v) => leaveCard(v)),
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  // ---------- الشؤون: قضايا MDT (مراجعة أو رفض وسحب النقطة) ----------
  function casesInboxBlock() {
    const root = el('div', { class: 'rep-admin' });
    const st = { list: [], err: '', loaded: false, busy: false, showDone: false };
    const hdr = { 'Content-Type': 'application/json' };
    const MSG = { already_decided: 'سبق البت في هذه القضية', unauthorized: 'انتهت الجلسة أو لا تملك الصلاحية', pending: 'لا يمكن حذف قضية قبل مراجعتها', not_found: 'القضية غير موجودة' };
    const act = async (path, method, body, ok) => {
      if (st.busy) return;
      st.busy = true; st.err = ''; paint();
      let r = null;
      try { r = await api(path, { method, auth: true, headers: hdr, body: body ? JSON.stringify(body) : undefined }); } catch { r = null; }
      st.busy = false;
      if (!r || !r.ok) st.err = r ? MSG[r.body.error] || 'تعذر تنفيذ العملية' : 'تعذر الاتصال بالخادم';
      else { if (r.body.ledger) takeLedger(r.body); if (ok) toast(ok); }
      await load();
    };
    const load = async () => {
      let r = null;
      try { r = await api('cases/list', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.list = r.body.cases || []; st.loaded = true; } else if (r && r.status === 401) st.err = MSG.unauthorized;
      paint();
    };
    const cardFor = (k) => {
      if (k.status === 'active') {
        const reason = el('input', { type: 'text', placeholder: 'سبب الرفض (اختياري)', maxlength: 400, style: 'margin-top:6px' });
        return caseCard(k,
          el('div', { class: 'tools' }, tb(st.busy ? '…' : '✓ تمت المراجعة', () => act('cases/' + k.id + '/review', 'POST', {}, 'تمت مراجعة القضية ✓'), 'pri')),
          el('div', { class: 'rf' }, reason),
          el('div', { class: 'tools' }, tb('✕ رفض وسحب النقطة', () => act('cases/' + k.id + '/reject', 'POST', { reason: reason.value }, 'تم رفض القضية وسحب النقطة'), 'del')));
      }
      return caseCard(k, ...[
        k.status === 'confirmed' ? el('div', { class: 'tools' }, tb('✕ رفض وسحب النقطة', () => { const why = prompt('سبب الرفض (اختياري):'); if (why !== null) act('cases/' + k.id + '/reject', 'POST', { reason: why }, 'تم رفض القضية وسحب النقطة'); }, 'del')) : null,
        can('cancel') ? el('div', { class: 'tools' }, tb('🗑 حذف من السجل', () => { if (confirm('حذف هذه القضية من السجل؟ (النقاط ما تتغير)')) act('cases/' + k.id, 'DELETE', null, 'تم الحذف'); })) : null,
      ].filter(Boolean));
    };
    const paint = () => {
      const pend = st.list.filter((k) => k.status === 'active').reverse();
      const done = st.list.filter((k) => k.status !== 'active').slice(0, 30);
      const doneBtn = done.length ? el('div', { class: 'tools', style: 'margin-top:4px' },
        tb((st.showDone ? '▲ إخفاء' : '▼ عرض') + ` آخر القضايا المراجَعة (${done.length})`, () => { st.showDone = !st.showDone; paint(); })) : null;
      root.replaceChildren(...[
        st.err ? el('div', { class: 'err-t', text: st.err }) : null,
        el('h3', { text: `قضايا بانتظار المراجعة (${pend.length})` }),
        ...(st.loaded ? (pend.length ? pend.map(cardFor) : [el('div', { class: 'rf-hint', text: 'لا توجد قضايا بانتظار المراجعة.' })]) : [el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' })]),
        doneBtn,
        ...(st.showDone ? done.map(cardFor) : []),
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }

  // ---------- سجل قضايا MDT (بحث باسم المتهم أو بصمته) ----------
  function casesSearchBlock() {
    if (!(detAccess() || can('reports'))) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية هذا القسم.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { list: null, q: '', err: '' };
    const q = el('input', { type: 'text', placeholder: '🔍 ابحث باسم المتهم أو رقم البصمة…', style: 'width:100%;margin-bottom:10px' });
    q.addEventListener('input', () => { st.q = q.value; paintList(); });
    const listBox = el('div');
    const paintList = () => {
      if (!st.list) return listBox.replaceChildren(el('div', { class: st.err ? 'err-t' : 'rf-hint', text: st.err || 'جاري التحميل…' }));
      const t = normU(st.q);
      const hits = st.list.filter((k) => !t || normU(k.suspect).includes(t) || normU(k.fingerprint).includes(t));
      const people = new Set(hits.map((k) => normU(k.suspect)));
      listBox.replaceChildren(el('div', { class: 'rf-hint', text: `${hits.length} قضية · ${people.size} متهم` }), ...hits.slice(0, 80).map((k) => caseCard(k)));
    };
    root.append(el('div', { class: 'rf' }, q), listBox);
    api('cases/list', { auth: true }).then((r) => { if (r.ok) st.list = r.body.cases || []; else st.err = 'تعذر تحميل القضايا'; paintList(); }).catch(() => { st.err = 'تعذر الاتصال بالخادم'; paintList(); });
    paintList();
    return root;
  }

  // ---------- قسم التحقيقات: التحقيقات والقضايا + الشبكة الإجرامية ----------
  const DET = {
    inv: {
      label: 'تحقيق', add: '＋ تحقيق جديد',
      statuses: [['open', 'مفتوح'], ['hold', 'معلّق'], ['closed', 'مغلق']],
      fields: [['title', 'عنوان التحقيق / القضية', 'input'], ['lead', 'المحقق المسؤول', 'input'], ['suspects', 'المشتبه بهم', 'input'], ['summary', 'ملخص القضية', 'ta'], ['evidence', 'الأدلة والملاحظات', 'ta']],
    },
    net: {
      label: 'عنصر', add: '＋ إضافة عنصر للشبكة',
      statuses: [['wanted', 'مطلوب'], ['watch', 'تحت المراقبة'], ['arrested', 'مقبوض عليه'], ['dead', 'متوفى'], ['unknown', 'غير معروف']],
      fields: [['name', 'الاسم', 'input'], ['alias', 'اللقب / الاسم المستعار', 'input'], ['org', 'العصابة / المنظمة', 'input'], ['role', 'دوره في الشبكة (زعيم، عضو، مورّد…)', 'input'], ['fingerprint', 'البصمة', 'input'], ['notes', 'ملاحظات', 'ta']],
    },
  };
  const detStatus = (kind, v) => (DET[kind].statuses.find((s) => s[0] === v) || DET[kind].statuses[0])[1];
  function detEditor(kind, item, done) {
    const K = DET[kind];
    const f = Object.assign({ status: K.statuses[0][0], blob: null, url: '' }, item ? JSON.parse(JSON.stringify(item)) : {});
    openModal(item ? 'تعديل ' + K.label : K.add.replace('＋ ', ''), '', (box) => {
      const msg = el('div', { class: 'err-t' });
      const nodes = K.fields.map(([key, label, type]) => {
        const i = type === 'ta' ? el('textarea', { class: 'ta', rows: 4 }) : el('input', { type: 'text' });
        i.value = f[key] || '';
        i.addEventListener('input', () => { f[key] = i.value; });
        return el('div', { class: 'rf', style: 'margin-bottom:8px' }, el('label', { text: label }), i);
      });
      const stSel = el('select', { class: 'sel' }, ...K.statuses.map(([v, l]) => el('option', { value: v, text: l })));
      stSel.value = f.status; stSel.addEventListener('change', () => { f.status = stSel.value; });
      let busy = false;
      const save = async () => {
        if (busy) return;
        busy = true; msg.textContent = '';
        const body = {};
        K.fields.forEach(([key]) => { body[key] = f[key] || ''; });
        body.status = f.status;
        if (f.blob) body.image = await toDataUrl(f.blob);
        let r = null;
        try { r = await api('detective/' + kind + (item ? '/' + item.id : ''), { method: item ? 'PUT' : 'POST', auth: true, timeout: 60000, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch { r = null; }
        busy = false;
        if (r && r.ok) { closeModal(); toast('تم الحفظ ✓'); done(); return; }
        msg.textContent = r ? ({ bad_title: 'اكتب العنوان', bad_name: 'اكتب الاسم', too_large: 'الصورة كبيرة', bad_image: 'الصورة غير صالحة', unauthorized: 'ليست لديك صلاحية' }[r.body.error] || 'تعذر الحفظ') : 'تعذر الاتصال بالخادم';
      };
      box.append(...nodes, el('div', { class: 'rf', style: 'margin-bottom:8px' }, el('label', { text: 'الحالة' }), stSel),
        el('div', { class: 'rf', style: 'margin-bottom:8px' }, el('label', { text: 'صورة (اختياري)' }), item && item.photo && !f.blob ? proofImg(item.photo) : null, proofPicker(f)),
        msg, el('div', { class: 'mbtns' }, tb('حفظ', save, 'pri'), tb('إلغاء', closeModal)));
    });
  }
  function detBlock(kind) {
    if (!detAccess()) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية قسم التحقيقات.' });
    const K = DET[kind];
    const root = el('div', { class: 'rep-admin' });
    const st = { list: null, err: '', q: '', filter: '' };
    const load = async () => {
      let r = null;
      try { r = await api('detective', { auth: true }); } catch { r = null; }
      if (r && r.ok) { st.list = r.body[kind] || []; st.err = ''; } else st.err = r && r.status === 401 ? 'ليست لديك صلاحية قسم التحقيقات.' : 'تعذر التحميل';
      paint();
    };
    const del = async (it) => {
      if (!confirm('حذف «' + (it.title || it.name) + '» نهائياً؟')) return;
      let r = null;
      try { r = await api('detective/' + kind + '/' + it.id, { method: 'DELETE', auth: true }); } catch { r = null; }
      if (r && r.ok) { toast('تم الحذف'); load(); } else toast(r && r.body && r.body.error === 'not_owner' ? 'الحذف للأدمن أو لمن أضافه فقط' : 'تعذر الحذف');
    };
    const card = (it) => {
      const lines = K.fields.filter(([key]) => key !== 'title' && key !== 'name' && it[key]).map(([key, label, type]) =>
        el('div', { class: 'rline', style: type === 'ta' ? 'white-space:pre-wrap' : null }, el('b', { text: label + ': ' }), it[key]));
      return el('article', { class: 'rcard ' + (['closed', 'arrested', 'dead'].includes(it.status) ? 'accepted' : it.status === 'wanted' ? 'rejected' : 'pending') }, ...[
        el('div', { class: 'rcard-h' }, el('h4', { text: (kind === 'inv' ? '🗂 ' : '👤 ') + (it.title || it.name) }), el('span', { class: 'rpts', text: detStatus(kind, it.status) })),
        it.photo ? proofImg(it.photo) : null,
        ...lines,
        el('div', { class: 'rmeta', text: `أضافه: ${it.createdBy || '—'} · ${whenOf(it.at)}${it.updatedBy && it.updatedAt !== it.at ? ` · آخر تعديل: ${it.updatedBy} (${whenOf(it.updatedAt)})` : ''}` }),
        el('div', { class: 'tools' }, tb('✎ تعديل', () => detEditor(kind, it, load)), tb('🗑 حذف', () => del(it), 'del')),
      ].filter(Boolean));
    };
    const q = el('input', { type: 'text', placeholder: '🔍 بحث…', style: 'width:100%' });
    q.addEventListener('input', () => { st.q = q.value; paintList(); });
    const listBox = el('div');
    const filters = el('div', { class: 'tools', style: 'margin:8px 0' });
    const paintList = () => {
      if (!st.list) return listBox.replaceChildren(el('div', { class: st.err ? 'err-t' : 'rf-hint', text: st.err || 'جاري التحميل…' }));
      const t = normU(st.q);
      const hits = st.list.filter((it) => (!st.filter || it.status === st.filter) && (!t || K.fields.some(([key]) => normU(it[key]).includes(t))));
      if (!hits.length) return listBox.replaceChildren(el('div', { class: 'rf-hint', text: st.list.length ? 'لا توجد نتائج.' : 'لا يوجد شيء بعد — أضف أول ' + K.label + '.' }));
      if (kind === 'net') {
        const groups = new Map();
        hits.forEach((it) => { const g = (it.org || '').trim() || 'بدون منظمة'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); });
        listBox.replaceChildren(...[...groups].flatMap(([g, items]) => [el('h3', { text: `${g} (${items.length})` }), ...items.map(card)]));
      } else listBox.replaceChildren(...hits.map(card));
    };
    const paintFilters = () => filters.replaceChildren(
      ...[['', 'الكل'], ...K.statuses].map(([v, l]) => el('button', { class: 'chip' + (st.filter === v ? ' on' : ''), type: 'button', text: l + (st.list ? ` (${v ? st.list.filter((x) => x.status === v).length : st.list.length})` : ''), onclick: () => { st.filter = v; paintFilters(); paintList(); } })));
    const paint = () => { paintFilters(); paintList(); };
    root.append(el('div', { class: 'tools', style: 'margin-bottom:10px' }, tb(K.add, () => detEditor(kind, null, load), 'gold')), el('div', { class: 'rf' }, q), filters, listBox);
    paint(); load();
    return root;
  }

  // ---------- حسابات الشؤون (للأدمن) ----------
  const PERM_LABELS = [
    ['site', 'إدارة كاملة: تعديل كل الموقع والإعدادات والحسابات وأرشيف الدخول'],
    ['roster', 'تعديل خلايا جدول الأفراد ونقاطهم'],
    ['rosterAdd', 'إضافة صفوف وأسماء إلى جدول الأفراد'],
    ['rosterDel', 'حذف صفوف من جدول الأفراد'],
    ['strikes', 'إصدار الستريكات'],
    ['reports', 'استلام تقارير النقاط وقبولها ورفضها'],
    ['promote', 'ترقية الأفراد (ونقلهم بين الرتب)'],
    ['academy', 'الأكاديمية: طلبات التقديم وفتح/إغلاق التقديم'],
    ['cancel', 'الإلغاء والحذف: إلغاء ستريك وحذف تقرير أو طلب من السجل'],
    ['units', 'رفع تقارير وزارة العدل'],
    ['justice', 'وزارة العدل: استلام التقارير (يظهر اسمه في قائمة المستلمين)'],
    ['detective', 'قسم التحقيقات (Detective) كامل — أو أعطه فرقة Detective بالأسفل'],
    ['wingsHead', 'مسؤول الونقات (رئيس كل ونقات LSPD): يعيّن رؤساء Interceptor / Air Ship / Motorcycle / Dispatch / Negotiation'],
    ['announce', 'نشر الإعلانات في قسم «الإعلانات»'],
  ];
  const PERM_GROUPS = [
    ['إدارة الموقع', ['site', 'announce']],
    ['إدارة الأفراد', ['roster', 'rosterAdd', 'rosterDel', 'promote']],
    ['الانضباط والتقارير', ['strikes', 'reports', 'cancel']],
    ['أقسام وفرق خاصة', ['academy', 'units', 'justice', 'detective', 'wingsHead']],
  ];
  const PERM_PRESETS = {
    chief: ['site', 'roster', 'rosterAdd', 'rosterDel', 'strikes', 'reports', 'promote', 'academy', 'cancel', 'units', 'detective', 'wingsHead', 'announce'],
    affairs: ['roster', 'rosterAdd', 'rosterDel', 'strikes', 'reports', 'promote'],
    academy: ['academy'],
    units: ['units'],
    justice: ['justice'],
    detective: ['detective'],
    custom: [],
  };
  const PRESET_NAMES = { chief: '👑 رئيس الشرطة', affairs: '🛡 الشؤون', academy: '🎓 الأكاديمية', units: '🎯 الونقات', justice: '⚖ وزارة العدل', detective: '🔎 التحقيقات', custom: '⚙ مخصّص' };
  const permShort = { site: 'إدارة كاملة', roster: 'تعديل الجدول', rosterAdd: 'إضافة أفراد', rosterDel: 'حذف أفراد', strikes: 'ستريكات', reports: 'التقارير', promote: 'ترقيات', academy: 'الأكاديمية', cancel: 'إلغاء/حذف السجلات', units: 'تقارير العدل', justice: 'وزارة العدل', detective: 'التحقيقات', wingsHead: 'مسؤول الونقات', announce: 'الإعلانات' };
  const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  const presetOf = (perms) => Object.keys(PERM_PRESETS).find((k) => k !== 'custom' && sameSet(PERM_PRESETS[k], perms)) || 'custom';

  // مربعات الصلاحيات: يعيد {node, get(), set(list)}
  function permBox(initial) {
    const cur = new Set(initial);
    const labelOf = new Map(PERM_LABELS);
    const wrap = el('div', { class: 'perm-box' });
    const preset = el('select', { class: 'sel' }, ...Object.keys(PERM_PRESETS).map((k) => el('option', { value: k, text: 'الرتبة: ' + PRESET_NAMES[k] })));
    const boxes = new Map();
    const sync = () => {
      const site = cur.has('site');
      boxes.forEach((btn, k) => setPillState(btn, site || cur.has(k), site && k !== 'site'));
      preset.value = presetOf([...cur]);
    };
    PERM_GROUPS.forEach(([title, keys]) => {
      const pills = [];
      keys.forEach((k) => {
        const label = labelOf.get(k);
        if (!label) return;
        const btn = pillTog(label, cur.has(k), (on) => { if (on) cur.add(k); else cur.delete(k); sync(); });
        boxes.set(k, btn);
        pills.push(btn);
      });
      wrap.append(pillCat(title, pills));
    });
    preset.addEventListener('change', () => { cur.clear(); PERM_PRESETS[preset.value].forEach((k) => cur.add(k)); sync(); });
    sync();
    return { node: el('div', null, preset, wrap), get: () => [...cur], set: (l) => { cur.clear(); l.forEach((k) => cur.add(k)); sync(); } };
  }

  // الونقات وصلاحية كل ونق لحساب: state = { wingId: 'member' | 'lead' } (يتعدّل مباشرة)
  function wingPicker(state, wings) {
    const wrap = el('div', { class: 'perm-group' });
    if (state['*']) { for (const w of wings) if (!state[w.id]) state[w.id] = state['*']; delete state['*']; }
    wrap.append(...(wings.length ? wings.map((w) => {
      const s = el('select', { class: 'sel' }, ...WING_OPTS.map(([v, l]) => el('option', { value: v, text: l })));
      s.value = state[w.id] === 'lead' ? 'chief' : state[w.id] || '';
      s.addEventListener('change', () => { if (s.value) state[w.id] = s.value; else delete state[w.id]; });
      return el('label', { class: 'perm-row wing-row' }, el('span', { text: w.name }), s);
    }) : [el('div', { class: 'rf-hint', text: 'جاري تحميل الفِرق…' })]));
    wrap.prepend(el('div', { class: 'pg-title', text: 'الفِرق (SWAT / Gang Unit / Detective …) ورتبته في كل فرقة' }));
    return { node: wrap, get: () => { const o = {}; for (const w of wings) if (state[w.id]) o[w.id] = state[w.id]; return o; } };
  }
  const wingSummary = (wings, all) => {
    const ks = Object.keys(wings || {});
    if (!ks.length) return 'بدون';
    if (ks.includes('*')) return 'كل الونقات (عضو)';
    return ks.map((k) => { const n = (all.find((w) => w.id === k) || {}).name || k; const r = wings[k] === 'lead' ? 'chief' : wings[k]; return r === 'member' ? n : roleTitle(r, n); }).join('، ');
  };
  const WING_OPTS = [['', '— ليس في الفرقة'], ['member', 'عضو (يشوف الفرقة)'], ['supervisor', 'Supervisor (يعدّل ويضيف أعضاء)'], ['deputy', 'Deputy (نائب المسؤول)'], ['chief', 'Chief (مسؤول الفرقة)']];

  // صلاحيات الونق: الـ Chief / Deputy / Supervisor يعطون الونق ورتبة فيه لغيرهم (رتبة أقل منهم فقط)
  function wingAccessBlock(b) {
    const wing = (b && b.wing) || '';
    const mine = WING_RANK[myWing(wing)] || 0;
    if (mine < WING_RANK.supervisor) return el('div', { class: 'note', text: 'إضافة الأعضاء لمسؤول الفرقة (Chief) ونائبه (Deputy) والمشرف (Supervisor) فقط.' });
    const root = el('div', { class: 'rep-admin' });
    const st = { d: null, err: '', add: '', addRole: 'member', busy: false };
    const ERR = { too_high: 'ما تقدر تعطي أو تعدّل رتبة مساوية لرتبتك أو أعلى', self: 'ما تقدر تعدّل رتبتك بنفسك', is_admin: 'هذا حساب أدمن', unauthorized: 'ليست لديك صلاحية', not_found: 'الحساب غير موجود' };
    const load = async () => {
      let r = null;
      try { r = await api('wings/' + wing + '/access', { auth: true }); } catch { r = null; }
      // نتحقق من شكل الرد (members موجودة كمصفوفة) قبل القبول — رد ناقص أو غير متوقع كان يكسر الصفحة كاملة بدل عرض رسالة خطأ بسيطة
      if (r && r.ok && r.body && Array.isArray(r.body.members)) { st.d = r.body; st.err = ''; } else st.err = r && r.body ? ERR[r.body.error] || 'تعذر التحميل' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const setWingRole = async (id, role, okMsg) => {
      if (st.busy) return;
      st.busy = true;
      let r = null;
      try { r = await api('wings/' + wing + '/access/' + id, { method: 'PUT', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }) }); } catch { r = null; }
      st.busy = false;
      if (r && r.ok && r.body && Array.isArray(r.body.members)) { st.d = r.body; st.err = ''; toast(okMsg); } else st.err = r && r.body ? ERR[r.body.error] || 'تعذر التنفيذ' : 'تعذر الاتصال بالخادم';
      paint();
    };
    const paint = () => {
      const d = st.d;
      if (!d || !Array.isArray(d.members)) return root.replaceChildren(el('div', { class: st.err ? 'err-t' : 'rf-hint', text: st.err || 'جاري التحميل…' }));
      const myR = d.admin ? 5 : WING_RANK[d.myRole] || 0;
      const allowed = WING_OPTS.filter(([v]) => v && WING_RANK[v] < myR);
      const order = (a, b2) => (WING_RANK[b2.role] || 0) - (WING_RANK[a.role] || 0);
      const rows = d.members.slice().sort(order).map((m) => {
        const canTouch = (WING_RANK[m.role] || 0) < myR;
        const sel = el('select', { class: 'sel', style: 'width:auto;min-width:150px' }, ...allowed.map(([v, l]) => el('option', { value: v, text: l })));
        sel.value = m.role;
        return el('tr', null,
          el('td', null, el('b', { text: m.display }), m.rank ? el('div', { class: 'rmeta', text: m.rank }) : null),
          el('td', { text: roleTitle(m.role, d.wing.name) }),
          el('td', null, canTouch ? el('span', { style: 'display:inline-flex;gap:6px;flex-wrap:wrap' }, sel, tb('حفظ', () => setWingRole(m.id, sel.value, 'تم تعديل الرتبة ✓'), 'pri'), tb('إزالة', () => { if (confirm('إزالة ' + m.display + ' من الونق؟')) setWingRole(m.id, '', 'تمت الإزالة'); }, 'del')) : el('span', { class: 'rmeta', text: '—' })));
      });
      const have = new Set(d.members.map((m) => m.id));
      const cands = d.candidates.filter((c) => !have.has(c.id));
      const addSel = selectEl('wa-add-' + wing, st.add, [['', 'اختر الحساب'], ...cands.map((c) => [c.id, (c.rank ? c.rank + ' · ' : '') + c.display])], (v) => { st.add = v; });
      const roleSel = selectEl('wa-role-' + wing, st.addRole, allowed, (v) => { st.addRole = v; });
      root.replaceChildren(...[
        el('div', { class: 'rf-pts', text: d.admin ? 'أنت أدمن: تقدر تعطي أي رتبة في ' + d.wing.name : 'رتبتك: ' + roleTitle(d.myRole, d.wing.name) + ' — تقدر تعطي رتب أقل منك فقط.' }),
        el('h3', { text: `أعضاء ${d.wing.name} (${d.members.length})` }),
        el('div', { class: 'tbl' }, el('div', { class: 'tbl-w' }, el('table', null,
          el('thead', null, el('tr', null, el('th', { text: 'الحساب' }), el('th', { text: 'الرتبة في الفرقة' }), el('th', { text: 'تعديل' }))),
          el('tbody', null, ...(rows.length ? rows : [el('tr', null, el('td', { colspan: 3, text: 'لا يوجد أحد في الفرقة بعد.' }))]))))),
        el('h3', { text: 'إضافة عضو للفرقة' }),
        el('div', { class: 'rf-grid' }, field('الحساب', 'wa-add-' + wing, addSel), field('الرتبة', 'wa-role-' + wing, roleSel)),
        el('div', { class: 'tools' }, tb('＋ إضافة للفرقة', () => { if (!st.add) return toast('اختر الحساب أولاً'); const id = st.add; st.add = ''; setWingRole(id, st.addRole || 'member', 'تمت الإضافة للفرقة ✓'); }, 'gold')),
        el('div', { class: 'rf-hint', text: 'إذا الشخص ما عنده حساب، يسوي «طلب إنشاء حساب» من زر الدخول، وبعد قبول الأدمن يطلع هنا.' }),
        st.err ? el('div', { class: 'err-t', text: st.err }) : null,
        d.admin && !['swat', 'gang', 'detective'].includes(wing) ? el('div', { class: 'tools', style: 'margin-top:16px' }, tb('🗑 حذف الفرقة', async () => {
          if (!confirm('حذف فرقة ' + d.wing.name + ' وقسمها نهائياً؟')) return;
          let r = null;
          try { r = await api('teams/' + wing, { method: 'DELETE', auth: true }); } catch { r = null; }
          if (!r || !r.ok) return toast('تعذر حذف الفرقة');
          S.data.sections = S.data.sections.filter((s) => s.team !== wing);
          touch();
          location.hash = '#/' + enc(S.data.sections[0].id);
          render(true);
          toast('تم حذف الفرقة');
        }, 'del')) : null,
      ].filter(Boolean));
    };
    paint(); load();
    return root;
  }
  // ربط الحساب باسمه في جدول الأفراد (للـ MDT والنقاط)
  const normU = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
  function linkedMember(a, members) {
    if (a.memberId) { const m = members.find((x) => x.id === a.memberId); if (m) return m; }
    const d = normU(a.display);
    const hits = members.filter((m) => normU(m.name) === d || normU(`${m.rank} ${m.name}`) === d);
    return hits.length === 1 ? hits[0] : null;
  }
  const memberLabel = (m) => `${m.rank || '—'} · ${m.badge ? m.badge + ' · ' : ''}${m.name}`;

  function accountsModal() {
    openModal('الحسابات والصلاحيات', 'أنت من ينشئ الحسابات ويحدد صلاحيات كل شخص. اختر حساباً من القائمة لتعديله، أو أضف حساباً جديداً.', (box) => {
      const msg = el('div', { class: 'rf-hint', style: 'margin:6px 0' });
      const hdr = { 'Content-Type': 'application/json' };
      const errText = { bad_username: 'اسم المستخدم 3–24 حرفاً (حروف/أرقام/_ . -)', no_display: 'اختر الشخص من الرتبة والاسم', bad_password: 'كلمة السر 6 أحرف على الأقل', username_taken: 'اسم المستخدم مستخدَم', not_found: 'الحساب غير موجود', protected: 'ما تقدر تعدّل هذا الحساب' };
      const call = async (path, method, body) => {
        let r = null;
        try { r = await api(path, { method, auth: true, headers: hdr, body: body ? JSON.stringify(body) : undefined }); } catch { r = null; }
        if (!r) { msg.textContent = 'تعذر الاتصال بالخادم'; return null; }
        if (!r.ok) { msg.textContent = errText[r.body.error] || 'تعذر تنفيذ العملية'; return null; }
        msg.textContent = '';
        return r.body;
      };
      const summary = (a) => (a.perms.includes('site') ? 'إدارة كاملة' : a.perms.map((k) => permShort[k]).join(' · ') || 'بدون صلاحيات');
      let lastAccs = [], TEAMS = [], teamsLoaded = false;
      const members = getMembers(S.data);
      const left = el('div', { class: 'tp-list' });
      const right = el('div', { class: 'tp-main' });
      const search = el('input', { type: 'search', placeholder: 'ابحث باسم الحساب أو الرتبة…' });
      const st = { selId: '', mode: '', q: '' };

      const paintLeft = () => {
        const q = st.q.trim().toLowerCase();
        const rows = !q ? lastAccs : lastAccs.filter((a) => a.display.toLowerCase().includes(q) || a.username.toLowerCase().includes(q) || (a.rank || '').toLowerCase().includes(q));
        left.replaceChildren(
          el('button', { type: 'button', class: 'tb gold', style: 'width:100%;margin-bottom:8px', onclick: () => { st.mode = 'add'; st.selId = ''; paintRight(); paintLeft(); } }, '＋ إضافة حساب جديد'),
          ...(rows.length ? rows.map((a) => el('button', { type: 'button', class: 'tp-row' + (a.id === st.selId ? ' on' : '') + (a.disabled ? ' off' : ''), onclick: () => { st.mode = 'view'; st.selId = a.id; paintRight(); paintLeft(); } },
            el('b', { text: a.display }), el('small', { text: (a.rank ? a.rank + ' · ' : '') + a.username + (a.disabled ? ' · موقوف' : '') }))) : [el('div', { class: 'rf-hint', text: 'لا توجد حسابات بعد.' })]));
      };

      const draw = (accs) => { lastAccs = accs; if (st.selId && !accs.some((a) => a.id === st.selId)) { st.selId = ''; st.mode = ''; } paintLeft(); paintRight(); };

      const paintDetail = (a) => {
        const editor = el('div', { style: 'display:grid;gap:10px;margin-top:10px' });
        const pb = permBox(a.perms);
        const wp = wingPicker(Object.assign({}, a.wings || {}), TEAMS);
        const lk = { id: a.memberId || '' };
        const linkSel = selectEl('ac-link-' + a.id, lk.id, [['', 'تلقائي (حسب الاسم)'], ...members.map((m) => [m.id, memberLabel(m)])], (v) => { lk.id = v; });
        const rankInp = el('input', { type: 'text', placeholder: 'رتبة الحساب (تظهر بالقائمة)', value: a.rank || '' });
        editor.append(
          el('div', { class: 'perm-group' }, el('div', { class: 'pg-title', text: 'رتبة الحساب' }), rankInp, tb('حفظ الرتبة', async () => { const b = await call('affairs-accounts/' + a.id, 'PUT', { rank: rankInp.value }); if (b) { msg.textContent = 'تم حفظ الرتبة ✓'; draw(b.accounts); } }, 'gold')),
          pb.node, wp.node,
          el('div', { class: 'perm-group' }, el('div', { class: 'pg-title', text: 'ربط الحساب بجدول الأفراد (للـ MDT والنقاط)' }), linkSel),
          el('div', { class: 'mbtns' }, tb('حفظ الصلاحيات والفِرق', async () => {
            const perms = pb.get();
            const b = await call('affairs-accounts/' + a.id, 'PUT', { perms, role: presetOf(perms), wings: teamsLoaded ? wp.get() : undefined, memberId: lk.id });
            if (b) { draw(b.accounts); msg.textContent = 'تم الحفظ ✓'; }
          }, 'pri')));
        const lm = linkedMember(a, members);
        right.replaceChildren(
          el('div', { class: 'rcard-h' }, el('h4', { text: a.display }), el('div', { class: 'tools' },
            tb(a.disabled ? '▶ تفعيل الحساب' : '⏸ إيقاف الحساب', async () => { const b = await call('affairs-accounts/' + a.id, 'PUT', { disabled: !a.disabled }); if (b) { draw(b.accounts); msg.textContent = a.disabled ? 'تم تفعيل الحساب ✓' : 'تم إيقاف الحساب — ما يقدر يدخل حتى تفعّله'; } }, a.disabled ? 'pri' : 'gold'),
            tb('🗑 حذف من السجل', async () => { if (!confirm('حذف حساب ' + a.display + ' نهائياً؟')) return; const b = await call('affairs-accounts/' + a.id, 'DELETE'); if (b) { st.selId = ''; st.mode = ''; draw(b.accounts); } }, 'danger'))),
          el('div', { class: 'rmeta', text: `${PRESET_NAMES[a.role] || PRESET_NAMES.custom} · اسم المستخدم: ${a.username}${a.discord ? ' · الديسكورد: ' + a.discord : ''}${a.disabled ? ' · ⏸ موقوف حالياً' : ''}` }),
          el('div', { class: 'rmeta', text: 'الصلاحيات: ' + summary(a) + (a.perms.includes('site') ? '' : ' · الفِرق: ' + wingSummary(a.wings, TEAMS)) }),
          (a.customPerms || []).some((x) => x.on) ? el('div', { class: 'rmeta', text: 'أشياء مخصّصة مفعّلة: ' + a.customPerms.filter((x) => x.on).map((x) => x.name).join('، ') }) : null,
          el('div', { class: 'rmeta', text: lm ? 'مربوط بالجدول: ' + memberLabel(lm) : '⚠ غير مربوط بجدول الأفراد (الـ MDT ما يشتغل له)' }),
          tb('كلمة السر', async () => { const pw = prompt('كلمة السر الجديدة (6 أحرف على الأقل):'); if (!pw) return; const b = await call('affairs-accounts/' + a.id, 'PUT', { password: pw }); if (b) msg.textContent = 'تم تغيير كلمة السر ✓'; }),
          editor);
      };

      const newWings = {};
      const paintAddForm = () => {
        const ranks = [...new Set(members.map((m) => m.rank))];
        const fst = { rank: '', id: '' };
        const uInp = el('input', { type: 'text', placeholder: 'اسم المستخدم (إنجليزي أو عربي)', autocapitalize: 'none' });
        const pInp = el('input', { type: 'text', placeholder: 'كلمة السر (6 أحرف على الأقل)', autocomplete: 'off' });
        const nInp = el('input', { type: 'text', placeholder: 'اسم يدوي (اختياري)' });
        const rInp = el('input', { type: 'text', placeholder: 'رتبة يدوية (اختياري) — مثال: وزير العدل' });
        const pb = permBox(PERM_PRESETS.affairs);
        const draw2 = () => {
          const rs = selectEl('ac-rank', fst.rank, [['', 'اختر رتبة الشخص'], ...ranks.map((r) => [r, r || '(بدون رتبة)'])], (v) => { fst.rank = v; fst.id = ''; draw2(); });
          const ns = selectEl('ac-name', fst.id, [['', fst.rank ? 'اختر الاسم' : 'اختر الرتبة أولاً'], ...members.filter((m) => m.rank === fst.rank).map((m) => [m.id, m.name])], (v) => { fst.id = v; });
          ns.disabled = !fst.rank;
          const wp = wingPicker(newWings, TEAMS);
          right.replaceChildren(el('b', { text: 'إضافة حساب جديد' }), rs, ns, el('div', { class: 'rf-hint', text: 'أو اكتب الاسم والرتبة يدوياً (لأفراد وزارة العدل غير الموجودين بجدول الأفراد):' }), nInp, rInp, uInp, pInp, el('b', { text: 'الصلاحيات' }), pb.node, wp.node,
            el('div', { class: 'mbtns' }, tb('＋ إضافة الحساب', async () => {
              const m = members.find((x) => x.id === fst.id);
              const perms = pb.get();
              const b = await call('affairs-accounts', 'POST', { role: presetOf(perms), perms, username: uInp.value, password: pInp.value, display: nInp.value.trim() || (m ? `${m.rank} ${m.name}` : ''), rank: nInp.value.trim() ? rInp.value : '', memberId: fst.id, wings: teamsLoaded ? newWings : undefined });
              if (b) { for (const k of Object.keys(newWings)) delete newWings[k]; st.mode = ''; st.selId = ''; msg.textContent = 'تمت إضافة الحساب ✓'; draw(b.accounts); }
            }, 'gold')));
        };
        draw2();
      };

      const paintRight = () => {
        if (st.mode === 'add') return paintAddForm();
        const a = lastAccs.find((x) => x.id === st.selId);
        if (!a) return right.replaceChildren(el('div', { class: 'rf-hint', text: 'اختر حساباً من القائمة، أو أضف حساباً جديداً.' }));
        paintDetail(a);
      };

      search.addEventListener('input', () => { st.q = search.value; paintLeft(); });
      call('affairs-accounts', 'GET').then((b) => b && draw(b.accounts));
      api('units', { auth: true }).then((r) => { if (r.ok) { TEAMS = r.body.teams || []; teamsLoaded = true; draw(lastAccs); } }).catch(() => {});
      paintLeft(); paintRight();
      box.append(search, el('div', { class: 'two-pane', style: 'margin-top:10px' }, left, right), msg, el('div', { class: 'mbtns', style: 'margin-top:10px' }, tb('إغلاق', closeModal)));
    });
  }

  // أرشيف تسجيل الدخول (آخر 24 ساعة)
  function loginLogModal() {
    openModal('أرشيف تسجيل الدخول', 'يُحفظ هنا من دخل الموقع (ومن فشلت محاولته) خلال آخر 24 ساعة، ثم يُمسح تلقائياً. لا تُحفظ كلمات السر.', (box) => {
      const body = el('div', { class: 'strk-list', style: 'max-height:55vh' }, el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      const paint = (list) => body.replaceChildren(...(list.length ? list.map((e) => el('div', { class: 'strk-item' + (e.ok ? '' : ' cancelled') },
        el('b', { text: (e.ok ? '✓ ' : '✕ ') + (e.who || e.user) }),
        el('div', { class: 'rmeta', text: `${dateFull(new Date(e.t).toISOString())} · ${e.ok ? 'دخول ناجح' : 'محاولة فاشلة'} · المستخدم: ${e.user}` }))) : [el('div', { class: 'rf-hint', text: 'لا توجد عمليات دخول في آخر 24 ساعة.' })]));
      api('login-log', { auth: true }).then((r) => { if (r && r.ok) paint(r.body.list || []); else body.replaceChildren(el('div', { class: 'err-t', text: 'تعذر تحميل الأرشيف' })); }).catch(() => body.replaceChildren(el('div', { class: 'err-t', text: 'تعذر الاتصال بالخادم' })));
      box.append(body, el('div', { class: 'mbtns', style: 'margin-top:10px' }, tb('إغلاق', closeModal)));
    });
  }

  // ---------- الترقيات ----------
  const PF = { rank: '', id: '', to: '', note: '', busy: false, err: '', last: null };
  function rankListClient() {
    const out = [];
    blocksOf(S.data).filter(isRosterT).forEach((t) => {
      const ki = (t.columns || []).findIndex((c) => String(c).trim() === 'الرتبة');
      (t.rows || []).forEach((r) => { const k = String((r && r[ki < 0 ? 2 : ki]) || '').trim(); if (k && !out.includes(k)) out.push(k); });
    });
    return out;
  }
  function promoteBlock() {
    if (!can('promote')) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية الترقيات.' });
    const root = el('div', { class: 'rep-form' });
    const draw = () => {
      const members = getMembers(S.data);
      const allRanks = rankListClient();
      const ranks = allRanks.filter((r) => members.some((m) => m.rank === r));
      if (!members.length) return root.replaceChildren(el('div', { class: 'note warn', text: 'لا توجد أسماء في جدول الأفراد بعد.' }));
      const m = members.find((x) => x.id === PF.id);
      if (PF.id && !m) PF.id = '';
      const rs = selectEl('pf-rank', PF.rank, [['', 'اختر رتبة الفرد'], ...ranks.map((r) => [r, r])], (v) => { PF.rank = v; PF.id = ''; PF.to = ''; draw(); });
      const ns = selectEl('pf-name', PF.id, [['', PF.rank ? 'اختر الاسم' : 'اختر الرتبة أولاً'], ...members.filter((x) => x.rank === PF.rank).map((x) => [x.id, x.name])], (v) => { PF.id = v; PF.to = ''; draw(); });
      ns.disabled = !PF.rank;
      const cur = m ? m.rank : '';
      const to = selectEl('pf-to', PF.to, [['', m ? 'اختر الرتبة الجديدة' : 'اختر الفرد أولاً'], ...allRanks.filter((r) => r !== cur).map((r) => [r, r])], (v) => { PF.to = v; draw(); });
      to.disabled = !m;
      const note = el('textarea', { class: 'ta', rows: 2, maxlength: 300, placeholder: 'ملاحظة (اختياري)' });
      note.value = PF.note;
      note.addEventListener('input', () => { PF.note = note.value; });
      let prev = null;
      if (m && PF.to) {
        const up = allRanks.indexOf(PF.to) < allRanks.indexOf(cur);
        prev = el('div', { class: 'strk-prev' }, el('b', { text: `${up ? '⬆ ترقية' : '⬇ تنزيل'}: ${m.name}` }), el('div', { text: `من ${cur} إلى ${PF.to}` }), el('div', { class: 'note-t', text: 'ينتقل اسمه تلقائياً إلى جدول الرتبة الجديدة بشارته الجديدة، وتبقى نقاطه وستريكاته، ويُحفظ تاريخ الترقية.' }));
      }
      const submit = async () => {
        PF.err = ''; PF.last = null;
        if (!PF.id) PF.err = 'اختر الفرد (الرتبة ثم الاسم)';
        else if (!PF.to) PF.err = 'اختر الرتبة الجديدة';
        if (PF.err) return draw();
        PF.busy = true; draw();
        let r = null;
        try { r = await api('promotions', { method: 'POST', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ memberId: PF.id, toRank: PF.to, note: PF.note }) }); } catch { r = null; }
        PF.busy = false;
        if (r && r.ok) {
          const p = r.body.promotion;
          PF.last = `${p.kind === 'up' ? 'تمت ترقية' : 'تم تنزيل'} ${p.name} من ${p.from} إلى ${p.to}${p.badgeTo ? ' · الشارة الجديدة: ' + p.badgeTo : ''}`;
          Object.assign(PF, { rank: '', id: '', to: '', note: '' });
          try { await loadContent(); } catch {}
          draw();
          return;
        }
        PF.err = r ? ({ already_dismissed: 'هذا الفرد مفصول', same_rank: 'الرتبة الجديدة نفس الحالية', bad_rank: 'رتبة غير موجودة في الجداول', unauthorized: 'انتهت الجلسة أو لا تملك الصلاحية' }[r.body.error] || 'تعذر تنفيذ الترقية') : 'تعذر الاتصال بالخادم';
        draw();
      };
      root.replaceChildren(...[
        PF.last ? el('div', { class: 'rep-ok', style: 'padding:12px' }, el('h4', { text: 'تم ✓' }), el('p', { text: PF.last })) : null,
        el('div', { class: 'rf-grid' }, field('1. الفرد — الرتبة الحالية', 'pf-rank', rs), field('الاسم', 'pf-name', ns)),
        field('2. الرتبة الجديدة', 'pf-to', to),
        field('3. ملاحظة', 'pf-note', note),
        prev,
        el('div', { class: 'err-t', role: 'alert', text: PF.err }),
        el('button', { type: 'button', class: 'tb pri big', disabled: PF.busy ? '' : null, onclick: submit, text: PF.busy ? 'جاري التنفيذ…' : 'تنفيذ الترقية وتحديث الجدول' }),
      ].filter(Boolean));
    };
    draw();
    return root;
  }
  function promoLogBlock() {
    if (!can('promote')) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية عرض سجل الترقيات.' });
    const box = el('div', { class: 'tbl' }, el('div', { class: 'tbl-h' }, el('h4', { text: 'سجل الترقيات' })));
    const holder = el('div', { class: 'tbl-empty', text: 'جاري التحميل…' });
    box.append(holder);
    api('promotions', { auth: true }).then((r) => {
      if (!r || !r.ok) return (holder.textContent = 'تعذر تحميل السجل');
      const list = r.body.list || [];
      if (!list.length) return (holder.textContent = 'لا توجد ترقيات مسجلة بعد.');
      holder.remove();
      const cols = ['التاريخ', 'الفرد', 'من', 'إلى', 'الشارة', 'بواسطة', 'ملاحظة'];
      const tbody = el('tbody', null, ...list.map((p) => el('tr', null,
        el('td', { text: dateFull(p.at) }), el('td', { text: p.name }),
        el('td', { text: p.from }), el('td', { text: (p.kind === 'up' ? '⬆ ' : '⬇ ') + p.to }),
        el('td', { text: `من ${p.badgeFrom || '—'} إلى ${p.badgeTo || '—'}` }),
        el('td', { text: p.by || '' }), el('td', { text: p.note || '' }))));
      box.append(el('div', { class: 'tbl-w' }, el('table', null, el('thead', null, el('tr', null, ...cols.map((c) => el('th', { text: c })))), tbody)));
    }).catch(() => { holder.textContent = 'تعذر الاتصال بالخادم'; });
    return box;
  }

  async function logout() {
    if (S.dirty) {
      await save();
      if (S.dirty && !confirm('توجد تعديلات لم تُحفظ بعد. تسجيل الخروج وفقدانها؟')) return;
    }
    S.token = '';
    localStorage.removeItem(LS_TOKEN);
    setRole('');
    stopSignupPoll();
    S.dirty = false;
    render(false);
    toast('تم تسجيل الخروج');
  }

  function conflictModal(serverVersion) {
    openModal('تعارض في التعديلات', 'تم تعديل الموقع من جهاز آخر أثناء عملك. اختر ما تريد:', (box) => {
      box.append(
        el(
          'div',
          { class: 'mbtns' },
          el('button', {
            class: 'tb pri',
            text: 'حفظ نسختي (استبدال نسخة الخادم)',
            onclick: () => {
              S.version = serverVersion || S.version;
              closeModal();
              save();
            },
          }),
          el('button', {
            class: 'tb',
            text: 'تحميل نسخة الخادم (حذف تعديلاتي)',
            onclick: async () => {
              closeModal();
              await loadContent();
              S.dirty = false;
              render(false);
            },
          })
        )
      );
    });
  }

  // ---------- مساعدات التحرير ----------
  // صورة ثابتة فوق خانة معيّنة بالجدول (ri:ci)، يرفعها الأدمن/الشؤون من جهازهم ويتحكمون بحجمها
  function cellImageNode(b, ri, ci) {
    const key = ri + ':' + ci;
    const canEdit = editing() && S.admin;
    if (!b.images) b.images = {};
    const cur = b.images[key];
    if (!cur && !canEdit) return null;
    const wrap = el('div', { class: 'cell-img-wrap' });
    const paint = () => {
      const c2 = b.images[key];
      wrap.replaceChildren(
        c2 ? el('img', { class: 'cell-img', src: c2.url, style: 'width:' + (c2.w || 60) + 'px' }) : null,
        canEdit ? el('div', { class: 'cell-img-tools' }, ...[
          tb(c2 ? 'تغيير' : '📎 صورة', () => uploadImage((u) => { b.images[key] = { url: u, w: (c2 && c2.w) || 60 }; touch(); render(false); }), 'gold'),
          c2 ? el('input', { type: 'range', min: 24, max: 220, value: c2.w || 60, title: 'حجم الصورة', oninput: (e) => { c2.w = Number(e.target.value); touch(); paint(); } }) : null,
          c2 ? tb('✕', () => { delete b.images[key]; touch(); render(false); }, 'del') : null,
        ].filter(Boolean)) : null
      );
    };
    paint();
    return wrap;
  }

  function ed(tag, obj, key, o = {}) {
    const n = el(tag, o.cls ? { class: o.cls } : null);
    n.textContent = obj[key] == null ? '' : String(obj[key]);
    if (editing()) {
      try {
        n.contentEditable = 'plaintext-only';
      } catch {
        /* متصفح قديم */
      }
      if (n.contentEditable !== 'plaintext-only') n.contentEditable = 'true';
      n.spellcheck = false;
      if (o.ph) n.dataset.ph = o.ph;
      n.addEventListener('input', () => {
        obj[key] = n.innerText.replace(/ /g, ' ').replace(/\n+$/, '');
        touch();
      });
      n.addEventListener('paste', (e) => {
        e.preventDefault();
        let t = (e.clipboardData || window.clipboardData).getData('text/plain');
        if (o.single) t = t.replace(/\s*\n\s*/g, ' ');
        document.execCommand('insertText', false, t);
      });
      if (o.single)
        n.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            n.blur();
          }
        });
    }
    return n;
  }

  function move(arr, i, d) {
    const j = i + d;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    touch();
    render(false);
  }
  // سحب رأس قسم من قائمة التنقل وإفلاته على قسم ثاني يعيد ترتيب S.data.sections فعلياً (نفس مصفوفة الموقع
  // المحفوظة بالسيرفر)، فيُحفظ ويظهر الترتيب الجديد عند الجميع تماماً مثل أزرار «تقديم/تأخير القسم».
  function reorderSections(srcId, targetId, cur) {
    const arr = S.data.sections;
    if (srcId === targetId) return;
    const srcIdx = arr.findIndex((s) => s.id === srcId);
    const tgtIdx = arr.findIndex((s) => s.id === targetId);
    if (srcIdx < 0 || tgtIdx < 0) return;
    const [item] = arr.splice(srcIdx, 1);
    let insertAt = arr.findIndex((s) => s.id === targetId);
    if (srcIdx < tgtIdx) insertAt += 1; // كان قبل الهدف وانسحب تحته → يُحط بعده
    arr.splice(insertAt, 0, item);
    touch();
    renderNav(cur);
  }
  function remove(arr, i, what) {
    if (what && !confirm(`حذف ${what}؟`)) return;
    arr.splice(i, 1);
    touch();
    render(false);
  }
  const tb = (text, onclick, cls = '', title = '') => el('button', { class: 'tb ' + cls, onclick, text, title: title || null, type: 'button' });
  // كبسولة تشغيل/إيقاف (ON/OFF) لعنصر صلاحية واحد — تُستخدم داخل .pcat-grid
  function pillTog(label, checked, onChange, disabled) {
    const badge = el('span', { class: 'pb', text: checked ? 'ON' : 'OFF' });
    const btn = el('button', { type: 'button', class: 'pill-tog' + (checked ? ' on' : '') }, el('span', { text: label }), badge);
    if (disabled) { btn.disabled = true; btn.style.opacity = '.55'; btn.style.cursor = 'default'; }
    else btn.addEventListener('click', () => {
      checked = !checked;
      btn.classList.toggle('on', checked);
      badge.textContent = checked ? 'ON' : 'OFF';
      onChange(checked);
    });
    return btn;
  }
  // فئة من الكبسولات بعنوان — تُرجع عنصر .pcat جاهز
  function pillCat(title, pills) {
    return el('div', { class: 'pcat' }, el('div', { class: 'pcat-title', text: title }), el('div', { class: 'pcat-grid' }, ...pills));
  }
  // يحدّث كبسولة موجودة برمجياً (بدون نقرة المستخدم) — تُستخدم لصلاحيات تعتمد على بعضها (site يشغّل الكل)
  function setPillState(btn, checked, disabled) {
    btn.classList.toggle('on', checked);
    const badge = btn.querySelector('.pb');
    if (badge) badge.textContent = checked ? 'ON' : 'OFF';
    btn.disabled = !!disabled;
    btn.style.opacity = disabled ? '.55' : '';
    btn.style.cursor = disabled ? 'default' : 'pointer';
  }

  async function prepImage(file) {
    const LIM = 4_400_000;
    if (file.type === 'image/gif') {
      if (file.size > LIM) throw new Error('حجم الـ GIF كبير (الحد 4MB)');
      return file;
    }
    let bmp;
    try {
      bmp = await createImageBitmap(file);
    } catch {
      throw new Error('تعذر قراءة الصورة');
    }
    const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
    const draw = (max, white) => {
      const sc = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * sc));
      c.height = Math.max(1, Math.round(bmp.height * sc));
      const x = c.getContext('2d');
      if (white) {
        x.fillStyle = '#fff';
        x.fillRect(0, 0, c.width, c.height);
      }
      x.drawImage(bmp, 0, 0, c.width, c.height);
      return c;
    };
    let out = await toBlob(draw(1920, false), 'image/webp', 0.86);
    if (out && out.size <= LIM) return out;
    for (const max of [1920, 1400, 1000]) {
      out = await toBlob(draw(max, true), 'image/jpeg', 0.8);
      if (out && out.size <= LIM) return out;
    }
    throw new Error('الصورة كبيرة جداً');
  }

  function pickFile() {
    return new Promise((res) => {
      const i = el('input', { type: 'file', accept: 'image/*' });
      i.addEventListener('change', () => res(i.files[0] || null));
      i.click();
    });
  }

  async function uploadImage(cb) {
    const f = await pickFile();
    if (!f) return;
    try {
      toast('جاري رفع الصورة…', 20000);
      const blob = await prepImage(f);
      const r = await api('upload', { method: 'POST', auth: true, timeout: 60000, headers: { 'Content-Type': blob.type }, body: blob });
      if (r.ok && r.body.url) {
        cb(r.body.url);
        touch();
        render(false);
        toast('تم رفع الصورة ✓');
      } else if (r.status === 401) toast('انتهت الجلسة، أعد الدخول');
      else if (r.status === 413) toast('الصورة كبيرة جداً');
      else toast('فشل رفع الصورة');
    } catch (e) {
      toast(e.message || 'فشل رفع الصورة');
    }
  }

  // ---------- العناصر (blocks) ----------
  const TYPE_LABEL = { heading: 'عنوان', text: 'نص', note: 'ملاحظة', table: 'جدول', cards: 'بطاقات', image: 'صورة', links: 'أزرار روابط', report: 'نموذج تقرير نقاط', reportInbox: 'تقارير الحالات (شؤون)', strikeForm: 'نموذج ستريك (شؤون)', strikeLog: 'سجل الستريكات (شؤون)', apply: 'نموذج التقديم إلى LSPD', promote: 'ترقية فرد (شؤون)', promoLog: 'سجل الترقيات (شؤون)', applyInbox: 'طلبات التقديم (أكاديمية)', uniformCard: 'بطاقة زي (رتبة + أرقام + صورة)' };
  const NEW_BLOCK = {
    heading: () => ({ type: 'heading', text: 'عنوان جديد' }),
    text: () => ({ type: 'text', text: 'نص جديد…' }),
    note: () => ({ type: 'note', text: 'ملاحظة…', tone: 'info' }),
    table: () => ({ type: 'table', title: 'جدول جديد', columns: ['العمود 1', 'العمود 2', 'العمود 3'], rows: [['', '', ''], ['', '', '']] }),
    cards: () => ({ type: 'cards', cols: 3, items: [{ title: 'عنوان البطاقة', subtitle: '', text: '', image: '' }] }),
    image: () => ({ type: 'image', url: '', caption: '' }),
    links: () => ({ type: 'links', items: [{ label: 'رابط جديد', url: '' }] }),
    report: () => ({ type: 'report' }),
    reportInbox: () => ({ type: 'reportInbox' }),
    strikeForm: () => ({ type: 'strikeForm' }),
    strikeLog: () => ({ type: 'strikeLog' }),
    apply: () => ({ type: 'apply' }),
    promote: () => ({ type: 'promote' }),
    promoLog: () => ({ type: 'promoLog' }),
    applyInbox: () => ({ type: 'applyInbox' }),
    mdt: () => ({ type: 'mdt' }),
    mdtInbox: () => ({ type: 'mdtInbox' }),
    casesInbox: () => ({ type: 'casesInbox' }),
    casesSearch: () => ({ type: 'casesSearch' }),
    detInv: () => ({ type: 'detInv' }),
    detNet: () => ({ type: 'detNet' }),
    lspdWings: () => ({ type: 'lspdWings' }),
    announcements: () => ({ type: 'announcements' }),
    dismiss: () => ({ type: 'dismiss' }),
    signupInbox: () => ({ type: 'signupInbox' }),
    leaveForm: () => ({ type: 'leaveForm' }),
    leaveBoard: () => ({ type: 'leaveBoard' }),
    leaveInbox: () => ({ type: 'leaveInbox' }),
    uniformCard: () => ({ type: 'uniformCard', rank: 'رتبة جديدة', rows: UNIFORM_CATS_DEFAULT.map((c) => [c, '', '']) }),
  };
  // نفس فئات قطع اللبس المستخدمة ببطاقات «ملابس LSPD» الافتراضية (تُستنسخ عند إضافة بطاقة زي جديدة يدوياً)
  const UNIFORM_CATS_DEFAULT = ['Mask', 'Scarf And Chains', 'Jackets', 'Shirt', 'Body Armor', 'Bags And Parachute', 'Hands', 'Legs', 'Shoes', 'Decals'];

  function addBlockModal(list) {
    openModal('إضافة عنصر', 'اختر نوع العنصر الذي تريد إضافته:', (box) => {
      const g = el('div', { class: 'pick' });
      const items = [
        ['heading', 'عنوان فرعي', 'HEADING'],
        ['text', 'نص / فقرة', 'TEXT'],
        ['note', 'ملاحظة / تنبيه', 'NOTE'],
        ['table', 'جدول', 'TABLE'],
        ['cards', 'بطاقات', 'CARDS'],
        ['image', 'صورة', 'IMAGE'],
        ['links', 'أزرار روابط', 'LINKS'],
        ['strikeForm', 'نموذج ستريك (شؤون)', 'STRIKE'],
        ['strikeLog', 'سجل الستريكات (شؤون)', 'LOG'],
        ['apply', 'نموذج التقديم إلى LSPD', 'APPLY'],
        ['promote', 'ترقية فرد (شؤون)', 'PROMOTE'],
        ['promoLog', 'سجل الترقيات (شؤون)', 'PROMO LOG'],
        ['applyInbox', 'طلبات التقديم (أكاديمية)', 'ACADEMY'],
        ['mdt', 'MDT العسكري (رفع تقارير + سجل النقاط)', 'MDT'],
        ['mdtInbox', 'تقارير MDT (شؤون)', 'MDT INBOX'],
        ['casesInbox', 'قضايا MDT (شؤون)', 'CASES'],
        ['casesSearch', 'سجل قضايا MDT (بحث)', 'CASE SEARCH'],
        ['detInv', 'التحقيقات والقضايا (Detective)', 'INVESTIGATIONS'],
        ['detNet', 'الشبكة الإجرامية (Detective)', 'NETWORK'],
        ['lspdWings', 'ونقات LSPD (إعطاء الونقات)', 'WINGS'],
        ['announcements', 'الإعلانات', 'NEWS'],
        ['dismiss', 'الفصل (شؤون)', 'DISMISS'],
        ['signupInbox', 'طلبات الحسابات (أدمن)', 'ACCOUNTS'],
        ['leaveForm', 'طلب إجازة (للعساكر)', 'LEAVE'],
        ['leaveBoard', 'لوحة الإجازات', 'ON LEAVE'],
        ['leaveInbox', 'الإجازات (شؤون)', 'LEAVES'],
        ['uniformCard', 'بطاقة زي (رتبة + أرقام يسار + صورة يمين)', 'UNIFORM'],
      ];
      for (const [t, label, en] of items)
        g.append(
          el('button', {
            type: 'button',
            onclick: () => {
              list.push(NEW_BLOCK[t]());
              touch();
              closeModal();
              render(false);
              toast('تمت الإضافة');
            },
          }, label, el('small', { text: en }))
        );
      box.append(g, el('div', { class: 'mbtns' }, el('button', { class: 'tb', onclick: closeModal, text: 'إلغاء' })));
    });
  }

  function blockBar(list, i, b) {
    const extra = [];
    if (b.type === 'note')
      extra.push(
        tb(b.tone === 'warn' ? 'نوع: تحذير' : 'نوع: معلومة', () => {
          b.tone = b.tone === 'warn' ? 'info' : 'warn';
          touch();
          render(false);
        })
      );
    if (b.type === 'cards')
      extra.push(
        tb(`أعمدة: ${b.cols === 2 ? 2 : 3}`, () => {
          b.cols = b.cols === 2 ? 3 : 2;
          touch();
          render(false);
        })
      );
    return el(
      'div',
      { class: 'blk-bar' },
      el('span', { class: 'ty', text: (TYPE_LABEL[b.type] || b.type).toUpperCase() }),
      el('div', { class: 'tools' }, extra, tb('▲', () => move(list, i, -1), '', 'للأعلى'), tb('▼', () => move(list, i, 1), '', 'للأسفل'), tb('✕', () => remove(list, i, 'هذا العنصر'), 'del', 'حذف'))
    );
  }

  function rowTools(arr, i, what) {
    return el('span', { class: 'tools' }, tb('▲', () => move(arr, i, -1)), tb('▼', () => move(arr, i, 1)), tb('✕', () => remove(arr, i, what), 'del'));
  }

  // ---------- صفوف الجداول وأشرطة التقدم ----------
  function ensureProg(b) {
    if (!Array.isArray(b.rows)) b.rows = [];
    if (!Array.isArray(b.prog)) b.prog = [];
    while (b.prog.length < b.rows.length) b.prog.push({ id: uid('r'), v: 0, m: b.defMax || 100 });
    b.prog.length = b.rows.length;
    b.prog.forEach((p, i) => {
      if (!p || typeof p !== 'object') b.prog[i] = { id: uid('r'), v: 0, m: b.defMax || 100 };
      else if (!p.id) p.id = uid('r');
    });
  }
  // نوع كل عمود: 'text' (مربع كتابة يتكرر كل صف) أو 'image' (صورة تُرفع لكل صف) — يُختار مرة وحدة عند إضافة العمود
  function ensureColTypes(b) {
    if (!Array.isArray(b.colTypes)) {
      b.colTypes = b.columns.map((_, ci) => {
        const hasImg = b.images && Object.keys(b.images).some((k) => Number(k.split(':')[1]) === ci);
        return hasImg ? 'image' : 'text';
      });
    }
    while (b.colTypes.length < b.columns.length) b.colTypes.push('text');
    b.colTypes.length = b.columns.length;
  }
  function chooseColumnType(cb) {
    openModal('نوع العمود الجديد', 'اختر شكل الخانة لهذا العمود في كل صفوف الجدول.', (box) => {
      box.append(el('div', { class: 'mbtns', style: 'flex-direction:column;align-items:stretch;gap:10px' },
        tb('📝 نص — مربع كتابة يتكرر لكل صف', () => { closeModal(); cb('text'); }, 'pri'),
        tb('🖼 صورة — ترفع صورة لكل صف بدل الكتابة', () => { closeModal(); cb('image'); }, 'gold')));
    });
  }
  const pctOf = (p) => {
    const m = Number(p.m) || 0;
    const v = Number(p.v) || 0;
    return m > 0 ? Math.max(0, Math.min(100, (v / m) * 100)) : 0;
  };
  function addRow(b, at) {
    ensureProg(b);
    b.rows.splice(at, 0, b.columns.map(() => ''));
    b.prog.splice(at, 0, { id: uid('r'), v: 0, m: b.defMax || 100 });
    touch();
    render(false);
  }
  function moveRow(b, i, d) {
    const j = i + d;
    if (j < 0 || j >= b.rows.length) return;
    [b.rows[i], b.rows[j]] = [b.rows[j], b.rows[i]];
    [b.prog[i], b.prog[j]] = [b.prog[j], b.prog[i]];
    touch();
    render(false);
  }
  function delRow(b, i) {
    if (!confirm('حذف هذا الصف؟')) return;
    b.rows.splice(i, 1);
    b.prog.splice(i, 1);
    touch();
    render(false);
  }
  function barCell(b, ri) {
    const p = b.prog[ri];
    const pts = Number((ledOf(p.id) || {}).pts) || 0;
    const total = () => Math.round(((Number(p.v) || 0) + pts) * 100) / 100;
    const td = el('td', { class: 'barc' });
    const fill = el('i');
    const track = el('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0' }, fill);
    const paint = () => {
      const pc = pctOf({ v: total(), m: p.m });
      fill.style.width = pc + '%';
      track.classList.toggle('full', pc >= 100);
      track.setAttribute('aria-valuemax', String(p.m));
      track.setAttribute('aria-valuenow', String(total()));
    };
    paint();
    td.append(track);
    if (editing() && (S.admin || can('roster'))) {
      const mk = (key, label) => {
        const inp = el('input', { type: 'number', min: '0', step: 'any', class: 'bar-in', value: String(key === 'v' ? total() : p[key] ?? 0), 'aria-label': label, title: label });
        inp.addEventListener('input', () => {
          const n = inp.value === '' ? 0 : Math.max(0, Number(inp.value) || 0);
          p[key] = key === 'v' ? n - pts : n;
          paint();
          touch();
        });
        return inp;
      };
      td.append(el('div', { class: 'bar-ed', dir: 'ltr' }, mk('v', 'الرقم الحالي'), el('span', { text: '/' }), mk('m', 'الرقم الذي يمتلئ عنده الشريط')));
    } else {
      td.append(el('span', { class: 'bar-n', dir: 'ltr', text: total() + ' / ' + p.m }));
    }
    return td;
  }

  // ---------- تقارير النقاط ----------
  const hasCols = (b, ...names) => names.every((n) => (b.columns || []).some((c) => String(c).trim() === n));
  const colIdx = (b, name, fb) => {
    const i = (b.columns || []).findIndex((c) => String(c).trim() === name);
    return i >= 0 ? i : fb;
  };
  const blocksOf = (d) => {
    const out = [];
    d.sections.forEach((s) => {
      out.push(...s.blocks);
      (s.tabs || []).forEach((t) => out.push(...t.blocks));
    });
    return out;
  };
  const isRosterT = (b) => b && b.type === 'table' && (b.role === 'roster' || hasCols(b, 'الاسم', 'الرتبة'));
  const isCasesT = (b) => b && b.type === 'table' && (b.role === 'cases' || hasCols(b, 'السبب', 'النقاط'));
  const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  function parsePts(v) {
    const t = String(v == null ? '' : v).trim().replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d));
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : 0;
  }
  function getMembers(d) {
    const out = [];
    blocksOf(d).forEach((b) => {
      if (!isRosterT(b)) return;
      const ni = colIdx(b, 'الاسم', 1), ki = colIdx(b, 'الرتبة', 2), bi = colIdx(b, 'الشارة', 0);
      ensureProg(b);
      b.rows.forEach((row, i) => {
        const name = String((row && row[ni]) || '').trim();
        if (!name) return;
        if (statusOf(ledOf(b.prog[i].id)).dismissed) return;
        out.push({ id: b.prog[i].id, name, badge: String(row[bi] || '').trim(), rank: String(row[ki] || '').trim() });
      });
    });
    return out;
  }
  function getCases(d) {
    const out = [];
    blocksOf(d).forEach((b) => {
      if (!isCasesT(b)) return;
      const ri = colIdx(b, 'السبب', 1), pi = colIdx(b, 'النقاط', 2);
      ensureProg(b);
      b.rows.forEach((row, i) => {
        const name = String((row && row[ri]) || '').trim();
        if (!name) return;
        const text = String(row[pi] || '').trim();
        out.push({ id: b.prog[i].id, name, points: parsePts(text), text });
      });
    });
    return out;
  }

  const fmt = (n) => String(Math.round(Number(n) * 100) / 100);
  const who = (m) => m.name + (m.badge && m.badge !== '—' ? ' · ' + m.badge : '');

  // حالة النموذج تبقى محفوظة حتى لو أُعيد رسم الصفحة
  const RF = { caseId: '', offRank: '', offId: '', pRank: '', picked: [], note: '', blob: null, url: '', busy: false, err: '', done: null };

  function selectEl(id, value, opts, onChange) {
    const s = el('select', { id, class: 'sel' }, ...opts.map(([v, l]) => el('option', { value: v, text: l })));
    s.value = value;
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }
  const field = (label, id, ...kids) => el('div', { class: 'rf' }, el('label', { for: id, text: label }), ...kids);

  function buildForm(draw) {
    if (RF.done) {
      return [
        el(
          'div',
          { class: 'rep-ok' },
          el('h4', { text: 'تم رفع التقرير ✓' }),
          el('p', { text: `تقرير «${RF.done.caseName}» وصل للأدمن. بعد موافقته تُضاف النقاط تلقائياً للمشتركين.` }),
          tb('رفع تقرير آخر', () => { RF.done = null; draw(); }, 'pri')
        ),
      ];
    }

    const members = getMembers(S.data);
    const cases = getCases(S.data);
    if (!cases.length) return [el('div', { class: 'note warn', text: 'لم تتم إضافة أنواع الحالات بعد.' })];
    if (!members.length) return [el('div', { class: 'note warn', text: 'لم تتم إضافة أسماء الأفراد بعد — يضيفها الأدمن من قسم «الأفراد».' })];

    const ranks = [...new Set(members.map((m) => m.rank))];
    const byId = new Map(members.map((m) => [m.id, m]));
    RF.picked = RF.picked.filter((id) => byId.has(id));
    if (RF.offId && !byId.has(RF.offId)) RF.offId = '';
    const cur = cases.find((c) => c.id === RF.caseId);
    const st = S.data.settings || {};
    const rankOpts = [['', 'اختر الرتبة'], ...ranks.map((r) => [r, r || '(بدون رتبة)'])];

    // 1) نوع الحالة
    const caseSel = selectEl('rf-case', RF.caseId, [['', 'اختر نوع الحالة'], ...cases.map((c) => [c.id, `${c.name} — ${c.points > 0 ? fmt(c.points) + ' نقطة' : c.text || 'بدون نقاط'}`])], (v) => {
      RF.caseId = v;
      draw();
    });

    let prev = '';
    if (cur) {
      const n = RF.picked.length;
      if (!(cur.points > 0)) prev = cur.text ? `هذه الحالة «${cur.text}» ولا تُضاف لها نقاط تلقائياً` : 'هذه الحالة بدون نقاط';
      else if (!n) prev = `نقاط الحالة: ${fmt(cur.points)}`;
      else if (st.mode === 'split') prev = `تُقسّم ${fmt(cur.points)} نقطة على المشتركين (≈ ${fmt(cur.points / n)} لكل فرد)`;
      else prev = `كل مشترك يحصل على ${fmt(cur.points)} نقطة`;
      if (cur.points > 0 && st.official) prev += ' (ويشمل مسؤول الحالة)';
    }

    // 2) مسؤول الحالة: رتبة ثم اسم
    const offList = members.filter((m) => m.rank === RF.offRank);
    const offRank = selectEl('rf-off-rank', RF.offRank, rankOpts, (v) => {
      RF.offRank = v;
      RF.offId = '';
      draw();
    });
    const offName = selectEl('rf-off', RF.offId, [['', RF.offRank ? 'اختر الاسم' : 'اختر الرتبة أولاً'], ...offList.map((m) => [m.id, who(m)])], (v) => {
      RF.offId = v;
      draw();
    });
    offName.disabled = !RF.offRank;

    // 3) المشتركون: رتبة ثم أسماء (اختيار متعدد، يستمر بين الرتب)
    const pRank = selectEl('rf-p-rank', RF.pRank, rankOpts, (v) => {
      RF.pRank = v;
      draw();
    });
    const pList = members.filter((m) => m.rank === RF.pRank);
    const chips = el(
      'div',
      { class: 'chips', role: 'group', 'aria-label': 'أسماء الرتبة' },
      ...(RF.pRank
        ? pList.map((m) => {
            const on = RF.picked.includes(m.id);
            return el('button', {
              type: 'button',
              class: 'chip' + (on ? ' on' : ''),
              'aria-pressed': String(on),
              text: who(m),
              onclick: () => {
                RF.picked = on ? RF.picked.filter((x) => x !== m.id) : [...RF.picked, m.id];
                draw();
              },
            });
          })
        : [el('span', { class: 'rf-hint', text: 'اختر رتبة لتظهر أسماء أفرادها' })])
    );
    const rankTools = RF.pRank
      ? el(
          'div',
          { class: 'sub-tools' },
          tb('تحديد كل هذه الرتبة', () => {
            RF.picked = [...new Set([...RF.picked, ...pList.map((m) => m.id)])];
            draw();
          }),
          tb('إلغاء تحديد هذه الرتبة', () => {
            const ids = new Set(pList.map((m) => m.id));
            RF.picked = RF.picked.filter((x) => !ids.has(x));
            draw();
          })
        )
      : null;
    const pickedBox = el(
      'div',
      { class: 'picked' },
      el('div', { class: 'picked-h', text: `المشتركون المختارون (${RF.picked.length})` }),
      el(
        'div',
        { class: 'chips' },
        ...(RF.picked.length
          ? RF.picked.map((id) => {
              const m = byId.get(id);
              return el('button', {
                type: 'button',
                class: 'chip on',
                title: 'إزالة',
                text: `${who(m)} — ${m.rank} ✕`,
                onclick: () => {
                  RF.picked = RF.picked.filter((x) => x !== id);
                  draw();
                },
              });
            })
          : [el('span', { class: 'rf-hint', text: 'لم تختر أحداً بعد' })])
      )
    );

    const ta = el('textarea', { id: 'rf-note', class: 'ta', rows: '3', maxlength: '500', placeholder: 'تفاصيل إضافية (اختياري)' });
    ta.value = RF.note;
    ta.addEventListener('input', () => (RF.note = ta.value));
    const imgBox = field('صورة إثبات (اختياري)', 'rf-img', proofPicker(RF));

    const submit = async () => {
      RF.err = '';
      if (!RF.caseId) RF.err = 'اختر نوع الحالة';
      else if (!RF.offId) RF.err = 'اختر مسؤول الحالة (الرتبة ثم الاسم)';
      else if (!RF.picked.length) RF.err = 'اختر عسكرياً واحداً على الأقل من المشتركين';
      if (RF.err) return draw();
      RF.busy = true;
      draw();
      let r = null;
      try {
        r = await api('reports', {
          method: 'POST',
          timeout: 60000,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ caseId: RF.caseId, officialId: RF.offId, participantIds: RF.picked, note: RF.note, image: RF.blob ? await toDataUrl(RF.blob) : '' }),
        });
      } catch {
        r = null;
      }
      RF.busy = false;
      if (r && r.ok) {
        RF.done = { caseName: cur.name };
        Object.assign(RF, { caseId: '', offRank: '', offId: '', pRank: '', picked: [], note: '', blob: null, url: '', err: '' });
      } else if (r && r.status === 429) RF.err = 'رفعت عدداً كبيراً من التقارير، حاول بعد قليل';
      else if (r && r.status === 413) RF.err = 'الصورة كبيرة جداً، اختر صورة أصغر وحاول من جديد';
      else if (r && r.status === 400) RF.err = 'بيانات التقرير لم تعد صحيحة — حدّث الصفحة وحاول من جديد';
      else RF.err = 'تعذر رفع التقرير، تأكد من الاتصال وحاول مرة ثانية';
      draw();
    };

    return [
      el('div', { class: 'rep-wizard' },
        field('نوع الحالة', 'rf-case', caseSel, prev ? el('div', { class: 'rf-pts', text: prev }) : null),
        el('div', { class: 'rf-grid' }, field('مسؤول الحالة — الرتبة', 'rf-off-rank', offRank), field('الاسم', 'rf-off', offName)),
        field('العساكر المشتركون — اختر الرتبة ثم اضغط على الأسماء', 'rf-p-rank', pRank, rankTools, chips),
        pickedBox,
        field('ملاحظات', 'rf-note', ta),
        imgBox
      ),
      RF.err ? el('div', { class: 'err-t', role: 'alert', text: RF.err }) : null,
      el('button', { type: 'button', class: 'tb pri big' + (RF.busy ? ' busy' : ''), disabled: RF.busy ? '' : null, onclick: submit, text: RF.busy ? 'جاري الرفع…' : 'رفع التقرير' }),
    ].filter(Boolean);
  }

  // ---------- مراجعة الأدمن ----------
  const RP = { list: null, at: 0, loading: false, err: '', busy: '' };

  async function loadReports() {
    if (RP.loading) return;
    RP.loading = true;
    try {
      const r = await api('reports', { auth: true });
      if (r.ok) {
        RP.list = r.body.reports || [];
        RP.at = Date.now();
        RP.err = '';
      } else RP.err = r.status === 401 ? 'انتهت الجلسة، سجّل الدخول من جديد' : 'تعذر تحميل التقارير';
    } catch {
      RP.err = 'تعذر الاتصال بالخادم';
    }
    RP.loading = false;
  }

  async function decide(r, action, paint) {
    if (RP.busy) return;
    RP.busy = r.id;
    paint();
    let res = null;
    try {
      res = await api(`reports/${r.id}/${action}`, { method: 'POST', auth: true });
    } catch {
      res = null;
    }
    RP.busy = '';
    if (res && res.ok) {
      const i = RP.list.findIndex((x) => x.id === r.id);
      if (i >= 0 && res.body.report) RP.list[i] = res.body.report;
      if (action === 'accept') {
        if (res.body.ledger) S.ledger = { version: res.body.ledgerVersion, data: res.body.ledger };
        const n = ((res.body.report || {}).awards || []).length;
        toast(n ? `تم القبول — وُزّعت النقاط على ${n} فرد` : 'تم القبول (بدون نقاط تلقائية)');
        render(false);
        return;
      }
      toast('تم رفض التقرير');
    } else if (res && res.status === 409) {
      toast('تم البتّ في هذا التقرير مسبقاً');
      await loadReports();
    } else if (res && res.status === 401) toast('انتهت الجلسة، سجّل الدخول من جديد');
    else toast('تعذر تنفيذ العملية');
    paint();
  }

  async function removeReport(r, paint) {
    if (!confirm('حذف هذا التقرير من السجل؟')) return;
    let res = null;
    try {
      res = await api(`reports/${r.id}`, { method: 'DELETE', auth: true });
    } catch {
      res = null;
    }
    if (res && res.ok) RP.list = RP.list.filter((x) => x.id !== r.id);
    else toast('تعذر الحذف');
    paint();
  }

  const whenOf = (iso) => {
    try {
      return new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: false });
    } catch {
      return '';
    }
  };
  const STATUS = { pending: 'بانتظار الموافقة', accepted: 'مقبول', rejected: 'مرفوض' };

  const addKids = (n, ...kids) => kids.flat().forEach((k) => k && n.append(k));

  function reportCard(r, paint) {
    const st = S.data.settings || {};
    const pending = r.status === 'pending';
    const card = el('article', { class: 'rcard ' + r.status });
    addKids(card, 
      el('div', { class: 'rcard-h' }, el('h4', { text: r.caseName }), el('span', { class: 'rpts', text: r.points > 0 ? fmt(r.points) + ' نقطة' : r.pointsText || 'بدون نقاط' })),
      el('div', { class: 'rline' }, el('b', { text: 'مسؤول الحالة: ' }), `${who(r.official)} — ${r.official.rank}`),
      el('div', { class: 'rline' }, el('b', { text: `المشتركون (${r.participants.length}): ` }), r.participants.map((p) => `${who(p)} (${p.rank})`).join('، ')),
      r.note ? el('div', { class: 'rline note-t', text: 'ملاحظات: ' + r.note }) : null,
      r.proof ? proofImg(r.proof) : null,
      el('div', { class: 'rmeta', text: whenOf(r.createdAt) })
    );
    if (pending) {
      const n = r.participants.length + (st.official ? 1 : 0);
      const each = st.mode === 'split' ? r.points / Math.max(1, n) : r.points;
      addKids(card, 
        r.points > 0 ? el('div', { class: 'rf-pts', text: `عند القبول: ${fmt(each)} نقطة لكل فرد (حتى ${n} أفراد)` }) : el('div', { class: 'rf-pts', text: 'لا نقاط تلقائية لهذه الحالة' }),
        el(
          'div',
          { class: 'tools' },
          tb(RP.busy === r.id ? '…' : '✓ قبول وتوزيع النقاط', () => decide(r, 'accept', paint), 'pri'),
          tb('✕ رفض', () => decide(r, 'reject', paint), 'del')
        )
      );
    } else {
      const aw = r.awards || [];
      addKids(card, 
        el('div', { class: 'rline', text: `${STATUS[r.status]} · ${whenOf(r.decidedAt)}` + (r.decidedBy ? ` · بواسطة ${r.decidedBy}` : '') + (aw.length ? ` · تم توزيع النقاط على ${aw.length} فرد` : '') }),
        aw.length ? el('div', { class: 'rline note-t', text: aw.map((a) => `${a.name} +${fmt(a.delta)}`).join('، ') }) : null,
        r.skipped && r.skipped.length ? el('div', { class: 'rline note-t', text: 'لم تُضف لهم (حُذفوا من الأفراد): ' + r.skipped.join('، ') }) : null,
        can('cancel') ? el('div', { class: 'tools' }, tb('حذف من السجل', () => removeReport(r, paint), 'del')) : null
      );
    }
    return card;
  }

  function adminPanelNodes(paint) {
    const list = RP.list || [];
    const pending = list.filter((r) => r.status === 'pending').reverse();
    const done = list.filter((r) => r.status !== 'pending').slice(0, 20);
    const nodes = [
      el(
        'div',
        { class: 'rep-ah' },
        el('h3', { text: `تقارير بانتظار الموافقة (${pending.length})` }),
        tb(RP.loading ? '…' : '↻ تحديث', async () => {
          await loadReports();
          paint();
        }, 'gold')
      ),
    ];
    if (RP.err) nodes.push(el('div', { class: 'note warn', text: RP.err }));
    if (!RP.list && !RP.err) nodes.push(el('div', { class: 'lock-empty', text: 'جاري تحميل التقارير…' }));
    else if (!pending.length) nodes.push(el('div', { class: 'lock-empty', text: 'لا توجد تقارير معلّقة.' }));
    pending.forEach((r) => nodes.push(reportCard(r, paint)));
    if (done.length) {
      const d = el('details', { class: 'rep-hist' }, el('summary', { text: `السجل (${done.length})` }));
      done.forEach((r) => d.append(reportCard(r, paint)));
      nodes.push(d);
    }
    return nodes;
  }

  function mountAdminPanel(node) {
    const paint = () => node.replaceChildren(...adminPanelNodes(paint));
    paint();
    if (!RP.list || Date.now() - RP.at > 20000)
      loadReports().then(() => {
        if (node.isConnected) paint();
      });
  }

  // ---------- الستريكات والشؤون ----------
  const nz = (s) => String(s == null ? '' : s).trim();
  const ledOf = (id) => ((S.ledger && S.ledger.data) || {})[id] || null;
  const dateShort = (t) => new Date(t).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit' });
  const dateFull = (t) => {
    try {
      return new Date(t).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: false });
    } catch {
      return '';
    }
  };
  const lvName = (label) => nz(String(label || '').split('·')[0].replace('المخالفات', '')) || 'مستوى';

  function statusOf(L, now = Date.now()) {
    const act = ((L && L.strikes) || []).filter((s) => s.status === 'active');
    let susp = 0, ban = 0;
    act.forEach((s) => {
      const t = Date.parse(s.at) || 0;
      if (s.effects.suspendDays > 0) susp = Math.max(susp, t + s.effects.suspendDays * 864e5);
      if (s.effects.banDays > 0) ban = Math.max(ban, t + s.effects.banDays * 864e5);
    });
    return { dismissed: act.some((s) => s.effects.dismiss), suspendedUntil: susp > now ? susp : 0, banUntil: ban > now ? ban : 0 };
  }

  // نفس منطق الخادم تماماً (الخادم هو المرجع، وهذا للمعاينة قبل الإرسال)
  function getStrikeSystem(d) {
    const levels = [];
    let cur = null;
    blocksOf(d).forEach((b) => {
      if (b.type !== 'table') return;
      const c0 = nz((b.columns || [])[0]);
      if (c0 === 'الرقم' && hasCols(b, 'المخالفة')) {
        const ti = colIdx(b, 'المخالفة', 1);
        cur = { label: nz(b.title), codes: [], penalties: null };
        levels.push(cur);
        (b.rows || []).forEach((row) => {
          const code = nz(row[0]);
          if (code) cur.codes.push({ code, text: nz(row[ti]) });
        });
      } else if (c0 === 'الستريك' && cur && !cur.penalties) {
        cur.penalties = (b.rows || []).map((row) => ({ no: parseInt(nz(row[0]).replace(/\D/g, ''), 10) || 0, officer: nz(row[1]), cadet: nz(row[2]) }));
      }
    });
    return levels.map((l, i) => ({ ...l, index: i })).filter((l) => l.penalties && l.penalties.length);
  }
  const isDash = (t) => !t || /^[—–\-\s]+$/.test(t);
  function penaltyFor(level, no, isCadet) {
    const rows = level.penalties;
    let idx = rows.findIndex((r) => r.no === no);
    if (idx < 0) idx = rows.length - 1;
    for (let i = idx; i >= 0; i--) {
      const t = isCadet ? rows[i].cadet : rows[i].officer;
      if (!isDash(t)) return t;
    }
    return '';
  }
  function daysFrom(part, def = 7) {
    if (/أسبوعين/.test(part)) return 14;
    const m = part.match(/(\d+)\s*(?:أسبوع|اسبوع)/);
    if (m) return 7 * Number(m[1]);
    if (/شهر/.test(part)) return 30;
    if (/أسبوع|اسبوع/.test(part)) return 7;
    return def;
  }
  function parseEffects(text) {
    const e = { deduct: 0, dismiss: false, permanent: false, suspendDays: 0, banDays: 0, manual: [] };
    const s = nz(text).replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d));
    s.split('+').forEach((raw) => {
      const part = nz(raw);
      if (!part) return;
      const m = part.match(/خصم\s*(\d+)/);
      if (m) e.deduct += Number(m[1]);
      else if (/فصل/.test(part)) {
        e.dismiss = true;
        if (/نهائي|أبداً|ابدا/.test(part)) e.permanent = true;
      } else if (/إيقاف عن العمل/.test(part)) e.suspendDays += daysFrom(part);
      else if (/حرمان من الترقي/.test(part)) e.banDays += daysFrom(part);
      else e.manual.push(part);
    });
    return e;
  }
  function directPenalty(text) {
    const m = nz(text).match(/\[\s*([^\]]+?)\s*\]/);
    return m && /فصل|إيقاف|كسر|حرمان|خصم/.test(m[1]) ? m[1] : '';
  }
  function effectsList(e, deducted) {
    const out = [];
    if (e.deduct > 0) out.push(`خصم ${fmt(deducted)} نقطة` + (deducted < e.deduct ? ` (المطلوب ${e.deduct} وهو أكثر من رصيده)` : ''));
    if (e.dismiss) out.push(e.permanent ? 'فصل نهائي من الخدمة' : 'فصل');
    if (e.suspendDays) out.push(`إيقاف عن العمل ${e.suspendDays} يوم`);
    if (e.banDays) out.push(`حرمان من الترقية ${e.banDays} يوم`);
    (e.manual || []).forEach((m) => out.push(`${m} (تنفيذ يدوي)`));
    return out;
  }

  function rosterProg(id) {
    let found = null;
    blocksOf(S.data).forEach((b) => {
      if (found || !isRosterT(b)) return;
      ensureProg(b);
      const i = b.prog.findIndex((p) => p.id === id);
      if (i >= 0) found = b.prog[i];
    });
    return found;
  }

  // ---------- عرض الستريكات داخل جدول الأفراد ----------
  function strikesModal(name, id) {
    const L = ledOf(id) || { strikes: [] };
    const list = (L.strikes || []).filter((s) => s.status !== 'cancelled').sort((a, b) => (a.at < b.at ? 1 : -1));
    openModal(`ستريكات ${name}`, `${list.filter((s) => s.status === 'active').length} ستريك فعّال`, (box) => {
      const wrap = el('div', { class: 'strk-list' });
      list.forEach((s) => {
        wrap.append(
          el(
            'div',
            { class: 'strk-item ' + s.status },
            el('b', { text: `${lvName(s.levelLabel)} · ستريك ${s.no} — ${s.code}` }),
            el('div', { text: s.text }),
            el('div', { class: 'note-t', text: 'السبب: ' + s.reason }),
            el('div', { class: 'note-t', text: `العقوبة: ${s.penaltyText || '—'}${s.direct ? ' (عقوبة مباشرة من البند)' : ''}` }),
            el('div', { class: 'rmeta', text: `${dateFull(s.at)} · المشرف: ${s.by.name}${s.issuedBy ? ' · سجّله: ' + s.issuedBy : ''}` })
          )
        );
      });
      if (!list.length) wrap.append(el('div', { class: 'rf-hint', text: 'لا توجد ستريكات.' }));
      box.append(wrap, el('div', { class: 'mbtns' }, el('button', { class: 'tb pri', onclick: closeModal, text: 'إغلاق' })));
    });
  }

  function strikeCell(b, ri) {
    const td = el('td', { class: 'strk' });
    const id = b.prog[ri].id;
    const L = ledOf(id);
    if (!L) return td;
    const st = statusOf(L);
    const act = (L.strikes || []).filter((s) => s.status === 'active');
    const name = nz(b.rows[ri][colIdx(b, 'الاسم', 1)]) || 'العسكري';
    const box = el('div', { class: 'strk-box' });
    if (st.dismissed) box.append(el('span', { class: 'tag dis', text: 'مفصول' }));
    else {
      if (st.suspendedUntil) box.append(el('span', { class: 'tag sus', text: 'موقوف حتى ' + dateShort(st.suspendedUntil) }));
      if (st.banUntil) box.append(el('span', { class: 'tag ban', text: 'محروم من الترقية حتى ' + dateShort(st.banUntil) }));
    }
    const byLevel = new Map();
    act.forEach((s) => byLevel.set(s.level, { n: (byLevel.has(s.level) ? byLevel.get(s.level).n : 0) + 1, label: s.levelLabel }));
    [...byLevel.entries()].sort((a, c) => a[0] - c[0]).forEach(([lv, v]) =>
      box.append(el('button', { type: 'button', class: `tag lv lv${Math.min(2, lv)}`, title: 'عرض الستريكات', text: `${lvName(v.label)} ×${v.n}`, onclick: () => strikesModal(name, id) }))
    );
    if (!byLevel.size && (L.strikes || []).length) box.append(el('button', { type: 'button', class: 'tag lv', text: 'ستريكات ملغاة', onclick: () => strikesModal(name, id) }));
    td.append(box);
    return td;
  }

  // ---------- نموذج إصدار ستريك ----------
  const SF = { supRank: '', supId: '', solRank: '', solId: '', q: '', codes: [], reason: '', busy: false, err: '', last: null };

  function strikeFormBlock() {
    if (!can('strikes')) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية إصدار الستريكات.' });
    const root = el('div', { class: 'rep-form' });
    const draw = () => root.replaceChildren(...buildStrikeForm(draw));
    draw();
    return root;
  }

  function buildStrikeForm(draw) {
    const members = getMembers(S.data);
    const sys = getStrikeSystem(S.data);
    if (!members.length) return [el('div', { class: 'note warn', text: 'لم تتم إضافة أسماء الأفراد بعد — يضيفها الأدمن من قسم «الأفراد».' })];
    if (!sys.length) return [el('div', { class: 'note warn', text: 'لم يتم العثور على جداول بنود الشرطة والستريكات (قسم القوانين ← بنود LSPD).' })];

    const ranks = [...new Set(members.map((m) => m.rank))];
    const byId = new Map(members.map((m) => [m.id, m]));
    if (SF.supId && !byId.has(SF.supId)) SF.supId = '';
    if (SF.solId && !byId.has(SF.solId)) SF.solId = '';
    const rankOpts = [['', 'اختر الرتبة'], ...ranks.map((r) => [r, r || '(بدون رتبة)'])];
    const nameSel = (id, rank, value, set) => {
      const list = members.filter((m) => m.rank === rank);
      const s = selectEl(id, value, [['', rank ? 'اختر الاسم' : 'اختر الرتبة أولاً'], ...list.map((m) => [m.id, who(m)])], (v) => {
        set(v);
        draw();
      });
      s.disabled = !rank;
      return s;
    };

    const supRank = selectEl('sf-sup-rank', SF.supRank, rankOpts, (v) => { SF.supRank = v; SF.supId = ''; draw(); });
    const supName = nameSel('sf-sup', SF.supRank, SF.supId, (v) => (SF.supId = v));
    const solRank = selectEl('sf-sol-rank', SF.solRank, rankOpts, (v) => { SF.solRank = v; SF.solId = ''; draw(); });
    const solName = nameSel('sf-sol', SF.solRank, SF.solId, (v) => (SF.solId = v));

    // بند الشرطة مع بحث
    const codeBox = el('div', { class: 'rf-code' });
    const fillCodes = () => {
      const q = SF.q.trim().toLowerCase();
      const sel = el('select', { id: 'sf-code', class: 'sel' }, el('option', { value: '', text: SF.codes.length ? '＋ أضف بنداً آخر' : 'اختر بند الشرطة' }));
      sys.forEach((l) => {
        const list = l.codes.filter((c) => !SF.codes.includes(c.code) && (!q || c.code.toLowerCase().includes(q) || c.text.toLowerCase().includes(q)));
        if (!list.length) return;
        sel.append(el('optgroup', { label: l.label }, ...list.map((c) => el('option', { value: c.code, text: `${c.code} — ${c.text}` }))));
      });
      sel.value = '';
      sel.addEventListener('change', () => {
        if (sel.value && SF.codes.length < 10 && !SF.codes.includes(sel.value)) SF.codes.push(sel.value);
        draw();
      });
      codeBox.replaceChildren(sel);
    };
    const qInp = el('input', { type: 'search', id: 'sf-q', class: 'sel', placeholder: 'ابحث برقم البند أو نصه…', value: SF.q });
    qInp.addEventListener('input', () => {
      SF.q = qInp.value;
      fillCodes();
    });
    fillCodes();
    const allCodes = new Map();
    sys.forEach((l) => l.codes.forEach((c) => allCodes.set(c.code, { level: l, ...c })));
    const chosen = SF.codes.length
      ? el('div', { class: 'chips' }, ...SF.codes.map((c) => el('button', { type: 'button', class: 'chip on', title: 'إزالة البند', text: `${c} ✕`, onclick: () => { SF.codes = SF.codes.filter((x) => x !== c); draw(); } })))
      : null;

    // معاينة العقوبة
    let preview = null;
    const sol = byId.get(SF.solId);
    if (sol && SF.codes.length) {
      const L = ledOf(sol.id);
      const prog = rosterProg(sol.id);
      let total = Math.max(0, (Number(prog && prog.v) || 0) + (Number(L && L.pts) || 0));
      const counts = {};
      ((L && L.strikes) || []).filter((x) => x.status === 'active').forEach((x) => { counts[x.level] = (counts[x.level] || 0) + 1; });
      let dis = statusOf(L).dismissed;
      const items = [];
      SF.codes.forEach((code) => {
        const info = allCodes.get(code);
        if (!info) return;
        if (dis) { items.push(el('div', { class: 'note-t', text: `${code}: يُتخطى لأن العسكري سيُفصل بالبند السابق.` })); return; }
        const level = info.level;
        const no = (counts[level.index] || 0) + 1;
        counts[level.index] = no;
        const direct = directPenalty(info.text);
        const text = direct || penaltyFor(level, no, /cadet/i.test(sol.rank));
        const e = parseEffects(text);
        const deducted = Math.min(e.deduct, total);
        total = Math.max(0, total - deducted);
        if (e.dismiss) dis = true;
        const list = effectsList(e, deducted);
        items.push(el('div', null,
          el('b', { text: `${code} · ${lvName(level.label)} · ستريك رقم ${no}` }),
          el('div', { text: `العقوبة: ${text || '—'}${direct ? ' (مباشرة من البند)' : ''}` }),
          list.length ? el('ul', null, ...list.map((t) => el('li', { text: t }))) : el('div', { class: 'note-t', text: 'لا توجد عقوبة تلقائية.' })));
      });
      preview = el('div', { class: 'strk-prev' }, el('b', { text: `ستريكات على ${sol.name} (${SF.codes.length})` }), ...items, el('div', { class: 'note-t', text: `الرصيد بعد الخصم: ${fmt(total)}` }));
    }

    const ta = el('textarea', { id: 'sf-reason', class: 'ta', rows: '3', maxlength: '400', placeholder: 'اكتب سبب الستريك (إلزامي)' });
    ta.value = SF.reason;
    ta.addEventListener('input', () => (SF.reason = ta.value));

    const submit = async () => {
      SF.err = '';
      SF.last = null;
      if (!SF.supId) SF.err = 'اختر المشرف المسؤول (الرتبة ثم الاسم)';
      else if (!SF.solId) SF.err = 'اختر العسكري (الرتبة ثم الاسم)';
      else if (SF.supId === SF.solId) SF.err = 'لا يمكن إصدار ستريك على نفس الشخص';
      else if (!SF.codes.length) SF.err = 'اختر بنداً واحداً على الأقل';
      else if (!SF.reason.trim()) SF.err = 'اكتب سبب الستريك';
      if (SF.err) return draw();
      SF.busy = true;
      draw();
      let r = null;
      try {
        r = await api('strikes', {
          method: 'POST',
          auth: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ codes: SF.codes, supervisorId: SF.supId, soldierId: SF.solId, reason: SF.reason }),
        });
      } catch {
        r = null;
      }
      SF.busy = false;
      if (r && r.ok) {
        S.ledger = { version: r.body.ledgerVersion, data: r.body.ledger };
        const made = r.body.strikes || [r.body.strike];
        const who1 = made[0].soldier.name;
        SF.last = made.map((s) => `${s.code} (${lvName(s.levelLabel)} · رقم ${s.no}): ${effectsList(s.effects, s.deducted).join(' · ') || 'بدون عقوبة تلقائية'}`).join('\n') ;
        SF.last = `تم تسجيل ${made.length} ستريك على ${who1}\n` + SF.last + ((r.body.skipped || []).length ? `\nتم تخطي: ${r.body.skipped.join('، ')} (العسكري مفصول)` : '');
        Object.assign(SF, { codes: [], q: '', reason: '' });
        render(false);
        return;
      }
      if (r && r.status === 409) SF.err = 'هذا العسكري مفصول مسبقاً';
      else if (r && r.status === 401) SF.err = 'انتهت الجلسة، سجّل الدخول من جديد';
      else if (r && r.status === 400) SF.err = 'البيانات غير صحيحة — حدّث الصفحة وحاول من جديد';
      else SF.err = 'تعذر تسجيل الستريك، حاول مرة ثانية';
      draw();
    };

    return [
      SF.last ? el('div', { class: 'rep-ok', style: 'padding:12px' }, el('h4', { text: 'تم ✓' }), el('p', { text: SF.last, style: 'white-space:pre-line' })) : null,
      el('div', { class: 'rf-grid' }, field('1. المشرف المسؤول — الرتبة', 'sf-sup-rank', supRank), field('الاسم', 'sf-sup', supName)),
      el('div', { class: 'rf-grid' }, field('2. العسكري — الرتبة', 'sf-sol-rank', solRank), field('الاسم', 'sf-sol', solName)),
      field('3. بنود الشرطة (يمكن اختيار أكثر من بند)', 'sf-q', qInp, codeBox, chosen),
      field('4. السبب', 'sf-reason', ta),
      preview,
      el('div', { class: 'err-t', role: 'alert', text: SF.err }),
      el('button', { type: 'button', class: 'tb pri big', disabled: SF.busy ? '' : null, onclick: submit, text: SF.busy ? 'جاري التسجيل…' : 'تسجيل الستريك وتطبيق العقوبة' }),
    ].filter(Boolean);
  }

  // ---------- سجل الستريكات ----------
  async function cancelStrike(s) {
    if (!confirm('إلغاء هذا الستريك؟ سيُعاد ما خُصم من النقاط ويُرفع الفصل/الإيقاف المرتبط به.')) return;
    let r = null;
    try {
      r = await api(`strikes/${s.id}/cancel`, { method: 'POST', auth: true });
    } catch {
      r = null;
    }
    if (r && r.ok) {
      S.ledger = { version: r.body.ledgerVersion, data: r.body.ledger };
      toast('تم إلغاء الستريك');
      render(false);
    } else toast('تعذر الإلغاء');
  }

  function strikeLogBlock() {
    if (!can('strikes') && !can('promote') && !can('reports')) return el('div', { class: 'note warn', text: 'هذا السجل للشؤون فقط.' });
    const all = [];
    Object.values((S.ledger && S.ledger.data) || {}).forEach((L) => (L.strikes || []).forEach((s) => { if (s.status !== 'cancelled') all.push(s); }));
    all.sort((a, b) => (a.at < b.at ? 1 : -1));
    const list = all.slice(0, 200);
    const box = el('div', { class: 'tbl' });
    const head = el('div', { class: 'tbl-h' }, el('h4', { text: 'سجل الستريكات' }));
    const cnt = el('span', { class: 'cnt', text: `${list.length} ستريك` });
    const trs = [];
    const inp = el('input', { type: 'search', placeholder: 'بحث في السجل…', 'aria-label': 'بحث' });
    inp.addEventListener('input', () => {
      const q = inp.value.trim().toLowerCase();
      let n = 0;
      trs.forEach((tr) => {
        const hit = !q || tr.textContent.toLowerCase().includes(q);
        tr.hidden = !hit;
        if (hit) n++;
      });
      cnt.textContent = `${n} ستريك`;
    });
    head.append(el('div', { class: 'tbl-s' }, inp), cnt);
    box.append(head);
    const cols = ['التاريخ', 'العسكري', 'البند', 'السبب', 'المشرف', 'العقوبة'].concat(can('cancel') ? [''] : []);
    const tbody = el('tbody');
    list.forEach((s) => {
      const tr = el(
        'tr',
        null,
        el('td', { text: dateFull(s.at) }),
        el('td', { text: `${s.soldier ? s.soldier.name : '—'} · ${s.soldier ? s.soldier.rank : ''}` }),
        el('td', { text: `${s.code} — ${s.text}` }),
        el('td', { text: s.reason }),
        el('td', { text: `${s.by.name} · ${s.by.rank}` }),
        el('td', { text: `${lvName(s.levelLabel)} #${s.no}: ${s.penaltyText || '—'}` })
      );
      if (can('cancel')) tr.append(el('td', null, tb('إلغاء', () => cancelStrike(s), 'del')));
      tbody.append(tr);
      trs.push(tr);
    });
    const table = el('table', null, el('thead', null, el('tr', null, ...cols.map((c) => el('th', { text: c })))), tbody);
    box.append(el('div', { class: 'tbl-w' }, table));
    if (!list.length) box.append(el('div', { class: 'tbl-empty', text: 'لا توجد ستريكات بعد.' }));
    return box;
  }

  // صورة رتبة واحدة (صندوق ثابت) لبطاقة الزي — نفس فكرة uploadImage الموجودة بالجدول، بس تُخزَّن بـ b.photo
  // مباشرة (رتبة وحدة بكل بطاقة، فما نحتاج مفتاح ri:ci كخانات الجدول العادي).
  function uniformPhotoNode(b) {
    const canEdit = editing() && S.admin;
    const wrap = el('div', { class: 'ucard-photo' });
    const paint = () => {
      const cur = b.photo;
      wrap.replaceChildren(
        cur ? el('img', { class: 'ucard-photo-img', src: cur.url }) : el('div', { class: 'ucard-photo-empty', text: '📷' }),
        canEdit
          ? el(
              'div',
              { class: 'ucard-photo-tools' },
              tb(cur ? 'تغيير الصورة' : '📎 رفع صورة', () => uploadImage((u) => { b.photo = { url: u }; touch(); render(false); }), 'gold'),
              cur ? tb('✕', () => { delete b.photo; touch(); render(false); }, 'del') : null
            )
          : null
      );
    };
    paint();
    return wrap;
  }

  const BLOCKS = {
    heading(b) {
      return ed('h3', b, 'text', { cls: 'h', single: true, ph: 'عنوان…' });
    },
    // بطاقة زي رتبة: اسم الرتبة فوق، وبالأسفل صف أفقي RTL — الصورة باليمين (أول عنصر بالـ DOM) وجدول
    // القطع/الأرقام (Item · Textures) باليسار، بالضبط زي ما طلب العميل («يمين الصورة ويسار الأرقام»).
    uniformCard(b) {
      if (!Array.isArray(b.rows)) b.rows = UNIFORM_CATS_DEFAULT.map((c) => [c, '', '']);
      const canEdit = editing() && S.admin;
      const card = el('div', { class: 'ucard' });
      card.append(canEdit ? ed('h4', b, 'rank', { cls: 'ucard-rank', single: true, ph: 'اسم الرتبة' }) : el('h4', { class: 'ucard-rank', text: b.rank || '' }));
      const tbl = el('table', { class: 'ucard-tbl' },
        el('thead', {}, el('tr', {}, el('th', { text: 'القطعة' }), el('th', { text: 'Item' }), el('th', { text: 'Textures' }))),
        el('tbody', {}, ...b.rows.map((r) =>
          el('tr', {},
            el('td', { class: 'ucard-cat', text: r[0] || '' }),
            el('td', {}, canEdit ? ed('span', r, 1, { single: true, ph: '0' }) : el('span', { text: r[1] || '' })),
            el('td', {}, canEdit ? ed('span', r, 2, { single: true, ph: '0' }) : el('span', { text: r[2] || '' }))
          )
        ))
      );
      const body = el('div', { class: 'ucard-body' }, uniformPhotoNode(b), el('div', { class: 'ucard-table-wrap' }, tbl));
      card.append(body);
      return card;
    },
    text(b) {
      return ed('p', b, 'text', { cls: 't', ph: 'اكتب النص هنا…' });
    },
    note(b) {
      const n = ed('div', b, 'text', { cls: 'note' + (b.tone === 'warn' ? ' warn' : ''), ph: 'ملاحظة…' });
      return editing() ? n : markReveal(n);
    },
    table(b) {
      rosterScope = b.role === 'roster';
      try { return BLOCKS.tableImpl(b); } finally { rosterScope = false; }
    },
    tableImpl(b) {
      if (!Array.isArray(b.columns)) b.columns = [];
      ensureProg(b);
      ensureColTypes(b);
      const box = el('div', { class: 'tbl' });
      if (!editing()) markReveal(box);
      const head = el('div', { class: 'tbl-h' });
      head.append(S.admin ? ed('h4', b, 'title', { single: true, ph: 'عنوان الجدول' }) : el('h4', { text: b.title || '' }));

      const trs = [];
      const cnt = el('span', { class: 'cnt', text: `${b.rows.length} صف` });
      if (editing()) {
        head.append(tb('＋ إضافة سطر', () => addRow(b, b.rows.length), 'pri', 'إضافة سطر جديد في آخر الجدول'));
      } else {
        if (b.rows.length >= 6) {
          const inp = el('input', { type: 'search', placeholder: 'بحث داخل الجدول…', 'aria-label': 'بحث' });
          inp.addEventListener('input', () => {
            const q = inp.value.trim().toLowerCase();
            let n = 0;
            trs.forEach((tr) => {
              const hit = !q || tr.textContent.toLowerCase().includes(q);
              tr.hidden = !hit;
              if (hit) n++;
            });
            cnt.textContent = q ? `${n} / ${b.rows.length}` : `${b.rows.length} صف`;
            empty.hidden = n > 0;
          });
          head.append(el('div', { class: 'tbl-s' }, inp));
        }
        head.append(cnt);
      }
      box.append(head);

      const wrap = el('div', { class: 'tbl-w' });
      const table = el('table');
      const thead = el('thead');
      const hr = el('tr');
      if (editing()) hr.append(el('th', { class: 'rowctl' }));
      if (b.bar) hr.append(el('th', { class: 'barh', text: 'التقدم' }));
      b.columns.forEach((c, ci) => {
        const th = el('th');
        if (editing() && S.admin) {
          const isImgCol = b.colTypes[ci] === 'image';
          th.append(
            el('div', { class: 'colctl' }, ed('span', b.columns, ci, { single: true, ph: 'عمود' }),
              tb(isImgCol ? '🖼 صورة' : '📝 نص', () => { b.colTypes[ci] = isImgCol ? 'text' : 'image'; touch(); render(false); }, isImgCol ? 'pri' : '', 'نوع خانات هذا العمود: نص أم صورة'),
              tb('✕', () => {
                if (!confirm('حذف هذا العمود؟')) return;
                b.columns.splice(ci, 1);
                b.colTypes.splice(ci, 1);
                b.rows.forEach((r) => Array.isArray(r) && r.splice(ci, 1));
                touch();
                render(false);
              }, 'del', 'حذف العمود'))
          );
        } else th.textContent = c;
        hr.append(th);
      });
      if (isRosterT(b)) hr.append(el('th', { class: 'strkh', text: 'الستريكات' }), el('th', { class: 'wingh', text: 'الونقات' }), el('th', { class: 'dch', text: 'الديسكورد (أدمن فقط)' }));
      thead.append(hr);
      table.append(thead);

      const tbody = el('tbody');
      b.rows.forEach((row, ri) => {
        if (!Array.isArray(row)) b.rows[ri] = row = [];
        const tr = el('tr');
        if (editing())
          tr.append(
            el('td', { class: 'rowctl' }, el('span', { class: 'tools' },
              can('rosterAdd') ? tb('＋', () => addRow(b, ri + 1), 'gold', 'إضافة سطر تحت هذا السطر') : null,
              can('roster') ? tb('▲', () => moveRow(b, ri, -1)) : null,
              can('roster') ? tb('▼', () => moveRow(b, ri, 1)) : null,
              can('rosterDel') ? tb('✕', () => delRow(b, ri), 'del') : null))
          );
        if (b.bar) tr.append(barCell(b, ri));
        const nameCi = isRosterT(b) ? b.columns.indexOf('الاسم') : -1;
        b.columns.forEach((_, ci) => {
          let td;
          if (b.colTypes[ci] === 'image') {
            td = el('td', { class: 'cell-img-cell' });
            const cimg = cellImageNode(b, ri, ci);
            if (cimg) td.append(cimg);
          } else {
            td = can('roster') || !rosterScope ? ed('td', row, ci, { ph: '…' }) : el('td', { text: row[ci] == null ? '' : String(row[ci]) });
          }
          if (ci === nameCi && row[ci]) {
            const ready = !!(b.prog[ri] && b.prog[ri].ready);
            if (ready) { td.classList.add('name-ready'); td.append(el('span', { class: 'ready-chip', text: '✓ جاهز' })); }
            if (editing() && can('roster')) {
              td.append(tb(ready ? '✕ إلغاء جاهز' : '✓ جاهز', () => { b.prog[ri].ready = !ready; touch(); render(false); }, ready ? 'del' : 'gold'));
            }
          }
          tr.append(td);
        });
        if (isRosterT(b)) {
          tr.append(strikeCell(b, ri));
          if (statusOf(ledOf(b.prog[ri].id)).dismissed) tr.classList.add('dismissed');
          // علامة الإجازة الصفراء
          const lv = S.leaves && S.leaves[b.prog[ri].id];
          if (lv) {
            tr.classList.add('on-leave');
            tr.title = `إجازة من ${fmtDate(lv.from)} إلى ${fmtDate(lv.to)}`;
            tr.lastChild.prepend(el('span', { class: 'leave-chip', text: '🟡 إجازة', title: tr.title }));
          }
          tr.append(wingsCell(b.prog[ri].id));
          tr.append(discordCell(b, ri));
        }
        tbody.append(tr);
        trs.push(tr);
      });
      table.append(tbody);
      wrap.append(table);
      const empty = el('div', { class: 'tbl-empty', text: 'لا توجد نتائج مطابقة', hidden: true });
      box.append(wrap, empty);

      if (editing() && !S.admin) {
        if (can('rosterAdd')) box.append(el('div', { class: 'sub-tools', style: 'padding:10px 12px' }, tb('＋ سطر', () => addRow(b, b.rows.length), 'gold')));
      } else if (editing()) {
        box.append(
          el(
            'div',
            { class: 'sub-tools', style: 'padding:10px 12px' },
            tb('＋ سطر', () => addRow(b, b.rows.length), 'gold'),
            tb('＋ عمود', () => {
              chooseColumnType((type) => {
                b.columns.push('عمود جديد');
                b.colTypes.push(type);
                b.rows.forEach((r) => Array.isArray(r) && r.push(''));
                touch();
                render(false);
              });
            }, 'gold'),
            tb(b.bar ? '📊 شريط التقدم: مفعّل' : '📊 شريط التقدم: معطّل', () => {
              b.bar = !b.bar;
              touch();
              render(false);
            }, b.bar ? 'pri' : ''),
            b.bar
              ? tb('⚙ الرقم الكامل للشريط (لكل الأسطر)', () =>
                  promptModal('الرقم الذي يمتلئ عنده الشريط', 'اكتب رقماً، وسيُطبّق على كل أسطر هذا الجدول وعلى الأسطر الجديدة (تقدر تغيّره لكل سطر لوحده).', String(b.defMax || 100), (v) => {
                    const n = Number(v);
                    if (!(n > 0)) return toast('اكتب رقماً أكبر من صفر');
                    b.defMax = n;
                    b.prog.forEach((p) => (p.m = n));
                    touch();
                    render(false);
                    toast('تم تحديث الرقم');
                  }, 'number'))
              : null
          )
        );
      }
      return box;
    },
    report() {
      const root = el('div', { class: 'rep' });
      const form = el('div', { class: 'rep-form' });
      const draw = () => form.replaceChildren(...buildForm(draw));
      draw();
      root.append(form);
      return root;
    },
    reportInbox() {
      if (!can('reports')) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية استلام التقارير.' });
      const panel = el('div', { class: 'rep-admin' });
      mountAdminPanel(panel);
      return panel;
    },
    strikeForm() {
      return strikeFormBlock();
    },
    strikeLog() {
      return strikeLogBlock();
    },
    memberProfiles() { return memberProfilesBlock(); },
    summons() { return summonsBlock(); },
    affStats() { return affStatsBlock(); },
    units(b) { return unitsBlock(b); },
    mdt() { return mdtBlock(); },
    mdtInbox() { return can('reports') ? mdtInboxBlock() : el('div', { class: 'note warn', text: 'ليست لديك صلاحية استلام التقارير.' }); },
    casesInbox() { return can('reports') ? casesInboxBlock() : el('div', { class: 'note warn', text: 'ليست لديك صلاحية استلام التقارير.' }); },
    casesSearch() { return casesSearchBlock(); },
    detInv() { return detBlock('inv'); },
    detNet() { return detBlock('net'); },
    wingAccess(b) { return wingAccessBlock(b); },
    lspdWings() { return lspdWingsBlock(); },
    announcements() { return announcementsBlock(); },
    dismiss() { return dismissBlock(); },
    signupInbox() { return S.admin ? signupInboxNode(false) : el('div', { class: 'note warn', text: 'للأدمن فقط.' }); },
    affairsLog() { return can('rosterAdd') ? affairsLogBlock() : el('div', { class: 'note warn', text: 'ليست لديك صلاحية.' }); },
    leaveForm() { return leaveFormBlock(); },
    leaveBoard() { return leaveBoardBlock(); },
    leaveInbox() { return leaveInboxBlock(); },
    justice() { return justiceBlock(); },
    reqCompose() { return reqComposeBlock(); },
    reqInbox() { return reqInboxBlock(); },
    trainingEval() { return trainingEvalBlock(); },
    trainingReview() { return trainingReviewBlock(); },
    trainingSettings() { return trainingSettingsBlock(); },
    apply() {
      return applyFormBlock();
    },
    promote() {
      return promoteBlock();
    },
    promoLog() {
      return promoLogBlock();
    },
    applyInbox() {
      if (!can('academy')) return el('div', { class: 'note warn', text: 'ليست لديك صلاحية الأكاديمية.' });
      return applyInboxBlock();
    },
    cards(b) {
      if (!Array.isArray(b.items)) b.items = [];
      const grid = el('div', { class: 'cards' + (b.cols === 2 ? ' c2' : '') });
      b.items.forEach((it, i) => {
        const card = el('div', { class: 'card' });
        if (!editing()) markReveal(card, (i % 6) * 55);
        const src = safeImg(it.image);
        if (src) card.append(el('div', { class: 'img' }, el('img', { src, alt: it.title || '', loading: 'lazy', onclick: () => lightbox(src) })));
        const cb = el('div', { class: 'cb' });
        cb.append(ed('h4', it, 'title', { single: true, ph: 'العنوان' }), ed('span', it, 'subtitle', { cls: 'sb', single: true, ph: 'عنوان فرعي (اختياري)' }), ed('p', it, 'text', { ph: 'الوصف…' }));
        if (editing())
          cb.append(
            el(
              'div',
              { class: 'sub-tools' },
              tb(src ? 'تغيير الصورة' : '＋ صورة', () => uploadImage((u) => (it.image = u)), 'gold'),
              tb('رابط صورة', () => promptModal('رابط الصورة', 'يجب أن يبدأ بـ https://', it.image, (v) => { it.image = v; touch(); render(false); }, 'url')),
              src ? tb('إزالة الصورة', () => { it.image = ''; touch(); render(false); }) : null,
              rowTools(b.items, i, 'هذه البطاقة')
            )
          );
        card.append(cb);
        grid.append(card);
      });
      const out = el('div', null, grid);
      if (editing()) out.append(el('div', { class: 'sub-tools' }, tb('＋ بطاقة', () => { b.items.push({ title: 'بطاقة جديدة', subtitle: '', text: '', image: '' }); touch(); render(false); }, 'gold')));
      return out;
    },
    image(b) {
      const src = safeImg(b.url);
      if (!src && !editing()) return null;
      const fig = el('figure', { class: 'fig' });
      if (src) fig.append(el('img', { src, alt: b.caption || '', loading: 'lazy', onclick: () => lightbox(src) }));
      else fig.append(el('div', { class: 'drop', text: 'لا توجد صورة — ارفع صورة أو ضع رابطاً' }));
      if (editing() || b.caption) fig.append(ed('figcaption', b, 'caption', { ph: 'وصف الصورة (اختياري)' }));
      if (editing())
        fig.append(
          el(
            'div',
            { class: 'sub-tools' },
            tb(src ? 'تغيير الصورة' : '＋ رفع صورة', () => uploadImage((u) => (b.url = u)), 'gold'),
            tb('رابط صورة', () => promptModal('رابط الصورة', 'يجب أن يبدأ بـ https://', b.url, (v) => { b.url = v; touch(); render(false); }, 'url')),
            src ? tb('إزالة', () => { b.url = ''; touch(); render(false); }) : null
          )
        );
      return fig;
    },
    links(b) {
      if (!Array.isArray(b.items)) b.items = [];
      const box = el('div', { class: 'lnks' });
      b.items.forEach((it, i) => {
        const u = safeLink(it.url);
        if (editing()) {
          const w = el('div', { class: 'tools', style: 'flex-wrap:wrap' });
          w.append(
            ed('span', it, 'label', { cls: 'lnk', single: true, ph: 'نص الزر' }),
            tb(u ? 'تغيير الرابط' : '＋ الرابط', () => promptModal('رابط الزر', 'مثال: https://discord.gg/xxxx', it.url, (v) => { it.url = v; touch(); render(false); }, 'url'), 'gold'),
            rowTools(b.items, i, 'هذا الزر')
          );
          if (u) w.append(el('small', { class: 'cnt', dir: 'ltr', text: u }));
          box.append(w);
        } else if (u) {
          box.append(el('a', { class: 'lnk', href: u, target: '_blank', rel: 'noopener noreferrer', text: it.label || u }));
        }
      });
      const out = el('div', null, box);
      if (!editing() && !box.children.length) return null;
      if (editing()) out.append(el('div', { class: 'sub-tools' }, tb('＋ زر', () => { b.items.push({ label: 'زر جديد', url: '' }); touch(); render(false); }, 'gold')));
      return out;
    },
  };

  function renderBlocks(list, parent, allowAdd = true) {
    list.forEach((b, i) => {
      const f = BLOCKS[b.type];
      if (!f) return;
      const node = f(b);
      if (!node && !editing()) return;
      const w = el('div', { class: 'blk' });
      if (editing()) w.append(blockBar(list, i, b));
      if (node) w.append(node);
      parent.append(w);
    });
    if (editing() && allowAdd) parent.append(el('div', { class: 'add-blk' }, tb('＋ إضافة عنصر (نص / جدول / صورة …)', () => addBlockModal(list), 'gold')));
  }

  // ---------- الواجهة ----------
  function logoNode() {
    const src = safeImg(S.data.site.logo);
    if (src) return el('img', { class: 'shield', src, alt: S.data.site.name || '' });
    return shield();
  }

  function renderHeader() {
    const s = S.data.site;
    const brand = $('#brand');
    brand.replaceChildren(logoNode(), el('span', { class: 'brand-t' }, el('b', { text: s.name || 'LSPD' }), el('small', { text: s.fullName || '' })));
    brand.href = '#/' + enc(S.data.sections[0].id);
    document.title = `${s.name || 'LSPD'} | ${s.fullName || ''}`.trim();

    const items = (s.ticker || '').split('·').map((x) => x.trim()).filter(Boolean);
    const track = $('#ticker');
    track.replaceChildren(...items.concat(items).map((t) => el('span', { text: t })));

    const b = $('#btnAdmin');
    b.className = 'btn-admin' + (S.in ? ' on' : '');
    b.textContent = !S.in ? '🔒 دخول' : !S.admin ? '👤 ' + (S.who || 'حسابي') + ' · خروج' : S.editing ? '👁 معاينة' : S.title === 'chief' ? '👑 تحرير' : '✎ تحرير';
    b.onclick = () => {
      if (!S.in) return showGate(true);
      if (!S.admin) return logout();
      S.editing = !S.editing;
      render(false);
    };
  }

  const wingsMgmt = () => S.admin || can('wingsHead') || (S.wingHead && S.wingHead.length > 0) || can('units');
  const trainingAccess = () => S.admin || S.acad || S.trainer || can('promote');
  const secVisible = (s) => (!s.staffOnly || S.staff) && (!s.acadOnly || S.acad) && (!s.unitsOnly || wingsMgmt()) && (!s.team || !!myWing(s.team)) && (!s.siteOnly || S.admin) && (!s.justiceOnly || can('justice')) && (!s.mdtOnly || S.acct || S.admin) && (!s.detectiveOnly || detAccess()) && (!s.gangOnly || !!myWing('gang')) && (!s.loginOnly || S.in) && (!s.affairsOnly || S.admin || can('rosterAdd') || can('reports') || can('strikes')) && (!s.trainingOnly || trainingAccess() || (S.in && S.trainingOpen));

  function curSection() {
    const vis = S.data.sections.filter(secVisible);
    return vis.find((s) => s.id === S.sec) || vis[0] || S.data.sections[0];
  }

  // ---------- تجميع القائمة الجانبية إلى فئات قابلة للطي (مثل لوحات MDT) ----------
  // كل قسم ينتمي لفئة: اختيار الأدمن اليدوي (s.group) إن وُجد، وإلا تصنيف تلقائي بالكلمات المفتاحية.
  const NAV_GROUPS = [
    { key: 'main', label: 'الرئيسية', kw: ['الرئيسية', 'رئيسية', 'لوحة التحكم', 'لوحة تحكم'] },
    { key: 'teams', label: 'الفرق والوحدات', kw: ['فرقة', 'الفرقة', 'وحدة', 'وحدات', 'الوحدات', 'فرق'] },
    { key: 'records', label: 'السجلات', kw: ['الأفراد', 'أفراد', 'القوانين', 'قانون', 'أنظمة', 'الرتب', 'رتب', 'الأعضاء', 'أعضاء', 'روستر', 'الحالات', 'حالة', 'سجل', 'سجلات'] },
    { key: 'docs', label: 'التوثيق', kw: ['تقرير', 'تقارير', 'بلاغ', 'بلاغات', 'نقاط', 'توثيق'] },
    { key: 'dept', label: 'الإدارة والشؤون', kw: ['الأكاديمية', 'أكاديمية', 'التقديم', 'الشؤون', 'شؤون', 'hr', 'HR', 'قبول', 'حسابات', 'تدريب', 'ترقية', 'استقالة', 'انسحاب'] },
    { key: 'surv', label: 'المراقبة والاتصال', kw: ['الخريطة', 'خريطة', 'التواصل', 'تواصل', 'كاميرا', 'كاميرات', 'مراقبة', 'اللوج', 'لوج', 'log'] },
    { key: 'other', label: 'أخرى', kw: [] },
  ];
  function autoGroupKey(s) {
    if (s.team) return 'teams';
    const hay = ((s.title || '') + ' ' + (s.en || '')).toLowerCase();
    for (const g of NAV_GROUPS) {
      if (!g.kw.length) continue;
      if (g.kw.some((k) => hay.includes(String(k).toLowerCase()))) return g.key;
    }
    return 'main';
  }
  const groupKeyOf = (s) => s.group || autoGroupKey(s);
  // اسم الفئة قابل لإعادة التسمية من الأدمن (مثلاً تغيير "الرئيسية" إلى اسم آخر) — يُحفظ كجزء من محتوى الموقع
  // نفسه (S.data.navGroupLabels)، فيظهر نفس الاسم لكل الزوار، لا تفضيل شخصي محلي.
  const groupLabelOf = (key, fallback) => (S.data && S.data.navGroupLabels && S.data.navGroupLabels[key]) || fallback;
  function renameGroupPrompt(key, fallback) {
    const name = (prompt('اسم الفئة الجديد:', groupLabelOf(key, fallback)) || '').trim();
    if (!name) return;
    S.data.navGroupLabels = S.data.navGroupLabels || {};
    S.data.navGroupLabels[key] = name.slice(0, 40);
    touch();
    renderNav(curSection());
  }
  const NAV_COLLAPSE_KEY = 'lspd_nav_collapsed';
  function readCollapsedMap() {
    try { return JSON.parse(localStorage.getItem(NAV_COLLAPSE_KEY) || '{}'); } catch { return {}; }
  }
  function toggleGroupCollapsed(key, allKeys) {
    const m = readCollapsedMap();
    if (allKeys && allKeys.length) {
      // سلوك أكورديون حسب طلب العميل بالضبط: الضغط على فئة يفتحها هي فقط ويطوي كل الفئات الأخرى تلقائياً،
      // سواء كانت تلك الفئة مفتوحة أو مطوية قبل الضغط — فلا يحتاج يطوي كل فئة يدوياً واحدة واحدة بعد الآن.
      allKeys.forEach((k) => { m[k] = (k !== key); });
    } else {
      m[key] = !m[key];
    }
    try { localStorage.setItem(NAV_COLLAPSE_KEY, JSON.stringify(m)); } catch {}
    return m;
  }
  // "تركيز" داخل نفس الفئة: وأنت واقف على عنصر نشط جوا فئة مفتوحة أصلاً (مثلاً "Gang Unit" داخل "الفرق والوحدات")،
  // الضغط على رأس تلك الفئة نفسها مرة ثانية يخفي بقية إخوتها (Detective، SWAT...) ويبقي العنصر النشط بس —
  // نفس فكرة الأكورديون بين الفئات، لكن هذي المرة بين عناصر الفئة الواحدة. ضغطة ثانية تُرجع إظهار الكل (تبديل).
  const NAV_SOLO_KEY = 'lspd_nav_solo_item';
  function readSoloMap() {
    try { return JSON.parse(localStorage.getItem(NAV_SOLO_KEY) || '{}'); } catch { return {}; }
  }
  function toggleGroupItemSolo(key) {
    const m = readSoloMap();
    m[key] = !m[key];
    try { localStorage.setItem(NAV_SOLO_KEY, JSON.stringify(m)); } catch {}
    return m;
  }
  function chooseGroupModal(s) {
    openModal('فئة القسم في القائمة', 'اختر الفئة التي يظهر تحتها «' + (s.title || 'القسم') + '» في الشريط الجانبي:', (box) => {
      const list = el('div', { class: 'mbtns', style: 'flex-wrap:wrap;justify-content:flex-start' });
      NAV_GROUPS.forEach((g) => {
        const cur = groupKeyOf(s) === g.key;
        list.append(el('button', { class: 'tb' + (cur ? ' pri' : ''), onclick: () => { s.group = g.key; closeModal(); touch(); render(true); } }, g.label));
      });
      box.append(list, el('div', { class: 'mbtns' }, el('button', { class: 'tb', onclick: closeModal, text: 'إغلاق' })));
    });
  }

  function renderNav(cur) {
    const nav = $('#nav');
    const navIc = (t) => { const ch = (t || 'ق').trim().charAt(0); return el('span', { class: 'nav-ic', 'aria-hidden': 'true' }, ch); };
    const visible = S.data.sections.filter(secVisible);
    const collapsedMap = readCollapsedMap();
    const soloMap = readSoloMap();
    const buckets = new Map();
    visible.forEach((s) => {
      const k = groupKeyOf(s);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(s);
    });
    const orderedKeys = [...NAV_GROUPS.map((g) => g.key), ...[...buckets.keys()].filter((k) => !NAV_GROUPS.some((g) => g.key === k))];
    const groupNodes = [];
    orderedKeys.forEach((key) => {
      const items = buckets.get(key);
      if (!items || !items.length) return;
      const meta = NAV_GROUPS.find((g) => g.key === key) || { key, label: key };
      const hasActive = items.some((s) => s.id === cur.id);
      const collapsed = !!collapsedMap[key] && !hasActive;
      // تركيز داخل الفئة: الفئة مفتوحة أصلاً وفيها العنصر النشط، والأدمن فعّل "تركيز" لها بضغطة ثانية على رأسها —
      // فنعرض العنصر النشط بس ونخفي إخوته (راجع تعليق toggleGroupItemSolo أعلاه).
      const solo = hasActive && !!soloMap[key];
      const shownItems = solo ? items.filter((s) => s.id === cur.id) : items;
      groupNodes.push(
        el('div', { class: 'nav-grp' + (collapsed ? ' closed' : '') + (solo ? ' solo' : '') },
          el('div', { class: 'nav-grp-h-row' },
            el('button', { class: 'nav-grp-h', type: 'button', 'aria-expanded': String(!collapsed), onclick: () => {
              if (hasActive) toggleGroupItemSolo(key);
              else toggleGroupCollapsed(key, orderedKeys.filter((k) => buckets.get(k) && buckets.get(k).length));
              renderNav(cur);
            } },
              el('span', { class: 'nav-grp-chev', 'aria-hidden': 'true' }, '▾'),
              el('span', { class: 'nav-grp-label', text: groupLabelOf(key, meta.label) })),
            editing() ? el('button', { class: 'nav-grp-rename', type: 'button', title: 'إعادة تسمية الفئة', onclick: (e) => { e.preventDefault(); e.stopPropagation(); renameGroupPrompt(key, meta.label); } }, '✏️') : null),
          el('div', { class: 'nav-grp-items' }, ...shownItems.map((s) => el('a', {
              href: '#/' + enc(s.id), class: s.id === cur.id ? 'on' : '', 'data-title': s.title || 'قسم',
              draggable: editing() && !solo ? 'true' : null,
              ondragstart: editing() ? (e) => { navDragSrc = s.id; e.currentTarget.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', s.id); } catch {} } : null,
              ondragend: editing() ? (e) => { e.currentTarget.classList.remove('dragging'); nav.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over')); navDragSrc = null; } : null,
              ondragover: editing() ? (e) => { if (!navDragSrc || navDragSrc === s.id) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('drag-over'); } : null,
              ondragleave: editing() ? (e) => { e.currentTarget.classList.remove('drag-over'); } : null,
              ondrop: editing() ? (e) => { e.preventDefault(); e.currentTarget.classList.remove('drag-over'); if (navDragSrc && navDragSrc !== s.id) reorderSections(navDragSrc, s.id, cur); navDragSrc = null; } : null,
            },
            editing() && !solo ? el('span', { class: 'nav-drag-handle', 'aria-hidden': 'true', title: 'اسحب لتغيير الترتيب', text: '⠿' }) : null,
            navIc(s.title),
            el('span', { class: 'nav-label', text: s.title || 'قسم' }),
            s.id === 'sec-accounts' && S.admin ? el('span', { id: 'navSignupBadge', class: 'nav-badge', style: 'display:none' }) : null,
            editing() ? el('button', { class: 'nav-tag', type: 'button', title: 'نقل القسم لفئة أخرى', onclick: (e) => { e.preventDefault(); e.stopPropagation(); chooseGroupModal(s); } }, '🏷') : null)))
        )
      );
    });
    nav.replaceChildren(
      ...[
        ...groupNodes,
        editing() ? el('button', { class: 'add', type: 'button', text: '＋ قسم', onclick: addSection }) : null,
        editing() && S.admin ? el('button', { class: 'add', type: 'button', text: '＋ فرقة', title: 'فرقة جديدة لها قسم خاص ما يشوفه إلا أعضاؤها', onclick: addTeamSection }) : null,
        editing() && S.admin ? el('a', { href: '#', class: 'add', type: 'button', onclick: (e) => { e.preventDefault(); settingsModal(); } }, '⚙ إعدادات الموقع') : null,
      ].filter(Boolean)
    );
    const on = nav.querySelector('a.on');
    if (on) on.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  // فرقة جديدة: تنضاف في الخادم + قسم خاص فيها (جدول الفرقة + الأعضاء والصلاحيات)
  async function addTeamSection() {
    const name = (prompt('اسم الفرقة الجديدة:') || '').trim();
    if (!name) return;
    let r = null;
    try { r = await api('teams', { method: 'POST', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }); } catch { r = null; }
    if (!r || !r.ok) return toast(r ? { exists: 'فيه فرقة بنفس الاسم', bad_name: 'اكتب اسم الفرقة', too_many: 'وصلت الحد الأقصى للفرق' }[r.body.error] || 'تعذر إضافة الفرقة' : 'تعذر الاتصال بالخادم');
    const t = r.body.team;
    const s = { id: 'sec-team-' + t.id, title: t.name, en: 'TEAM', team: t.id, blocks: [{ type: 'text', text: 'تعريف الفرقة ومهامها… (عدّل هذا النص من وضع التحرير)' }], tabs: teamTabsOf(t.id) };
    S.data.sections.push(s);
    touch();
    location.hash = '#/' + enc(s.id);
    render(true);
    toast('تمت إضافة الفرقة ✓ — أعطِ مسؤولها رتبة Chief من «الأعضاء والصلاحيات»', 5000);
  }
  function teamTabsOf(id) {
    return [
      { id: 'tab-' + id + '-table', title: 'جدول الفرقة', en: 'TEAM ROSTER', blocks: [{ type: 'units', wing: id }] },
      { id: 'tab-' + id + '-access', title: 'الأعضاء والصلاحيات', en: 'MEMBERS & ACCESS', blocks: [{ type: 'text', text: TEAM_ACCESS_TEXT }, { type: 'wingAccess', wing: id }] },
    ];
  }

  function addSection() {
    promptModal('قسم جديد', 'اكتب اسم القسم (يظهر في القائمة العلوية):', '', (v) => {
      if (!v) return;
      const s = { id: uid('sec'), title: v, en: '', blocks: [] };
      S.data.sections.push(s);
      touch();
      location.hash = '#/' + enc(s.id);
      render(true);
    });
  }

  function addTab(sec) {
    promptModal('تبويب جديد', 'اكتب اسم التبويب:', '', (v) => {
      if (!v) return;
      const t = { id: uid('tab'), title: v, en: '', blocks: [] };
      if (!sec.tabs) sec.tabs = [];
      sec.tabs.push(t);
      touch();
      location.hash = '#/' + enc(sec.id) + '/' + enc(t.id);
      render(true);
    });
  }

  function statsNode() {
    const secs = S.data.sections.filter(secVisible);
    let tabs = 0, ranks = 0, mem = 0;
    S.data.sections.forEach((s) => {
      tabs += (s.tabs || []).length;
      (s.blocks || []).forEach((b) => {
        if (b.type === 'table' && b.role === 'roster') { ranks++; (b.rows || []).forEach((r) => { if (r[1]) mem++; }); }
      });
    });
    const items = [['الأقسام', secs.length], ['التبويبات', tabs], ['الرتب', ranks], ['الأفراد المسجّلون', mem]];
    return el('div', { class: 'stats' }, ...items.map(([k, v], i) => {
      const bEl = el('b', { text: '0' });
      animateCount(bEl, v);
      return markReveal(enhanceTilt(el('div', { class: 'stat' }, el('span', { text: k }), bEl), 5), i * 70);
    }));
  }

  function heroNode() {
    const s = S.data.site;
    return enhanceTilt(el(
      'section',
      { class: 'hero' },
      logoNode(),
      el(
        'div',
        null,
        el('small', { class: 'k', text: `${s.name || 'LSPD'} · OFFICIAL PAGE` }),
        ed('h1', s, 'heroTitle', { single: true, ph: 'عنوان الصفحة' }),
        s.heroSub || editing() ? ed('div', s, 'heroSub', { cls: 'sub', single: true, ph: 'SUBTITLE' }) : null,
        el('div', { class: 'motto' }, ed('span', s, 'motto', { single: true, ph: 'الشعار' }), ed('em', s, 'mottoEn', { single: true, ph: 'MOTTO' }))
      )
    ), 3);
  }

  function renderMain(sec) {
    const main = $('#main');
    main.className = 'wrap' + (S.editing && S.canSave ? ' edit' : '');
    main.replaceChildren();
    const secs = S.data.sections;
    const idx = secs.indexOf(sec);
    const first = idx === 0;

    const h3d = initHero3D();
    if (h3d) { if (first) h3d.show(); else h3d.hide(); }

    if (first) { main.append(statsNode()); main.append(heroNode()); }

    if (!first || editing()) {
      // لون تمييز مختلف لكل قسم (هوية بصرية خفيفة لكل قسم دون تصميم ثقيل منفصل) — يدور على نفس لوحة الألوان الفاخرة
      const accent = `var(--c${idx % 5})`;
      main.append(el('div', { class: 'sec-head', style: `--acc:${accent}` }, el('div', null, ed('span', sec, 'en', { cls: 'en', single: true, ph: 'ENGLISH LABEL' }), ed('h2', sec, 'title', { single: true, ph: 'اسم القسم' }))));
    }
    if (editing()) {
      main.append(
        el(
          'div',
          { class: 'sub-tools', style: 'margin-bottom:14px' },
          tb('→ تقديم القسم', () => move(secs, idx, -1)),
          tb('تأخير القسم ←', () => move(secs, idx, 1)),
          tb('＋ تبويب', () => addTab(sec), 'gold'),
          tb(sec.staffOnly ? '🔒 للشؤون فقط: مفعّل' : '🔓 للشؤون فقط: معطّل', () => { sec.staffOnly = !sec.staffOnly; touch(); render(false); }, sec.staffOnly ? 'pri' : ''),
          tb(sec.acadOnly ? '🎓 للأكاديمية فقط: مفعّل' : '🎓 للأكاديمية فقط: معطّل', () => { sec.acadOnly = !sec.acadOnly; touch(); render(false); }, sec.acadOnly ? 'pri' : ''),
          tb('🗑 حذف القسم', () => {
            if (secs.length < 2) return toast('لا يمكن حذف آخر قسم');
            if (!confirm(`حذف القسم "${sec.title}" بكل محتواه؟`)) return;
            secs.splice(idx, 1);
            touch();
            location.hash = '#/' + enc(secs[0].id);
            render(true);
          }, 'del')
        )
      );
    }

    const hasTabs = sec.tabs && sec.tabs.length;
    const box = el('div');
    renderBlocks(sec.blocks, box, !hasTabs || sec.blocks.length > 0);
    main.append(box);

    if (hasTabs) {
      const cur = sec.tabs.find((t) => t.id === S.tab) || sec.tabs[0];
      // شبكة بطاقات بدل شريط التبويبات القديم: كل تبويب بطاقة (أيقونة + اسم إنجليزي + اسم عربي)، وبطاقة
      // التبويب المفتوح حالياً تتميز بإطار ذهبي. نفس فكرة «خيارات المكتب» بمواقع الشرطة المرجعية، بستايلنا.
      const bar = el('div', { class: 'tab-grid', role: 'tablist' });
      sec.tabs.forEach((t) => {
        const a = el('a', { href: `#/${enc(sec.id)}/${enc(t.id)}`, class: 'tab-card' + (t.id === cur.id ? ' on' : ''), role: 'tab' },
          el('span', { class: 'tab-card-en', text: (t.en || '').toUpperCase() || '—' }),
          el('span', { class: 'tab-card-ar', text: t.title || 'تبويب' }),
          el('span', { class: 'tab-card-ic', 'aria-hidden': 'true' }, (t.title || 'ق').trim().charAt(0)));
        bar.append(a);
      });
      if (editing()) bar.append(el('button', { class: 'tab-card add', type: 'button', text: '＋ تبويب', onclick: () => addTab(sec) }));
      main.append(bar);

      const ti = sec.tabs.indexOf(cur);
      if (editing()) {
        main.append(
          el(
            'div',
            { class: 'tab-title' },
            ed('h3', cur, 'title', { single: true, ph: 'اسم التبويب' }),
            ed('small', cur, 'en', { single: true, ph: 'ENGLISH' }),
            el(
              'span',
              { class: 'tools' },
              tb('→ تقديم', () => move(sec.tabs, ti, -1)),
              tb('تأخير ←', () => move(sec.tabs, ti, 1)),
              tb('🗑 حذف التبويب', () => {
                if (!confirm(`حذف التبويب "${cur.title}"؟`)) return;
                sec.tabs.splice(ti, 1);
                if (!sec.tabs.length) delete sec.tabs;
                touch();
                location.hash = '#/' + enc(sec.id);
                render(true);
              }, 'del')
            )
          )
        );
      }
      const tbox = el('div');
      renderBlocks(cur.blocks, tbox);
      main.append(tbox);
    }

    if (!main.querySelector('.blk') && !hasTabs && !first) main.append(el('p', { class: 'lock-empty', text: 'لا يوجد محتوى في هذا القسم بعد.' }));
  }

  function renderFoot() {
    $('#foot').textContent = S.data.site.footer || '';
  }

  function whoChip() {
    if (!S.who) return null;
    const ic = S.title === 'chief' ? '👑' : '👤';
    return el('span', { class: 'st', text: `${ic} ${S.who}` });
  }

  // زر ربط/إلغاء ربط حساب الديسكورد — يبني رابط OAuth2 من السيرفر ويفتحه بنفس التبويب (يرجع تلقائياً بـ code
  // بالرابط بعد موافقة العسكري على ديسكورد نفسه، ويكمل الربط init() عند رجوع الصفحة — راجع تعليق init أدناه).
  async function discordLinkStart() {
    let r = null;
    try { r = await api('discord/oauth-url', { auth: true }); } catch { r = null; }
    if (!r || !r.ok) return toast(r && r.body && r.body.error === 'not_configured' ? 'ربط الديسكورد غير مفعّل حالياً بالموقع' : 'تعذر بدء الربط');
    location.href = r.body.url;
  }
  async function discordUnlink() {
    if (!confirm('إلغاء ربط حساب الديسكورد؟')) return;
    let r = null;
    try { r = await api('discord/unlink', { method: 'POST', auth: true }); } catch { r = null; }
    if (r && r.ok) { S.discordUsername = ''; S.discordLinked = false; toast('تم إلغاء الربط'); checkDiscordRequireGate(); renderAdminBar(); } else toast('تعذر إلغاء الربط');
  }
  function discordLinkBtn() {
    if (!S.acct) return null; // الربط لحسابات الأفراد فقط (مو لأدمن/شؤون بدون حساب فردي)
    return S.discordUsername
      ? tb('🔗 ديسكورد: ' + S.discordUsername, discordUnlink, 'pri')
      : tb('🔗 ربط حساب الديسكورد', discordLinkStart, 'gold');
  }

  function renderAdminBar() {
    const bar = $('#adminbar');
    bar.hidden = !S.in;
    document.body.classList.toggle('is-admin', S.in);
    if (!S.in) return;
    if (!S.admin) {
      const duties = [
        S.canSave ? 'جدول الأفراد' : '', can('reports') ? 'التقارير' : '', can('strikes') ? 'الستريكات' : '',
        can('promote') ? 'الترقيات' : '', can('academy') ? 'الأكاديمية' : '', can('units') ? 'الفرق الخاصة' : '', can('justice') ? 'وزارة العدل' : '',
      ].filter(Boolean).join(' · ');
      bar.replaceChildren(...[
        S.canSave ? el('span', { class: 'st ok', id: 'st' }, el('i'), 'محفوظ ✓') : null,
        whoChip(),
        el('span', { class: 'st' }, duties ? 'صلاحياتك: ' + duties : 'لا توجد صلاحيات'),
        discordLinkBtn(),
        S.canSave ? tb(S.editing ? '👁 إنهاء التحرير' : '✎ تحرير جدول الأفراد', () => { S.editing = !S.editing; render(false); }, S.editing ? 'gold' : 'pri') : null,
        S.canSave && S.editing ? tb('حفظ الآن', () => save(), 'pri') : null,
        tb('تسجيل الخروج', logout, 'del'),
      ].filter(Boolean));
      if (S.canSave) setSave(S.dirty ? 'dirty' : 'ok');
      return;
    }
    bar.replaceChildren(
      ...[
        el('span', { class: 'st ok', id: 'st' }, el('i'), 'محفوظ ✓ — التعديلات ظاهرة للجميع'),
        whoChip(),
        tb(S.editing ? '👁 معاينة كمشاهد' : '✎ وضع التحرير', () => { S.editing = !S.editing; render(false); }, S.editing ? 'gold' : 'pri'),
        S.editing ? tb('حفظ الآن', () => save(), 'pri') : null,
        tb('تسجيل الخروج', logout, 'del'),
      ].filter(Boolean)
    );
    setSave(S.dirty ? 'dirty' : 'ok');
  }

  // إعدادات بوت الديسكورد (أدمن فقط): تفعيل/تعطيل، معرّف السيرفر، رول "Fired"، وجدول الرتبة ↔ آيدي الرول.
  // هذا مخزن منفصل بالسيرفر (discord-config) — له حفظ خاص به (مو جزء من حفظ محتوى الموقع العادي).
  function discordConfigModal() {
    openModal('🤖 بوت الديسكورد', '', async (box) => {
      const body = el('div', { class: 'set-body' });
      body.append(el('div', { class: 'rf-hint loading', text: 'جاري التحميل…' }));
      box.append(body);
      let r = null;
      try { r = await api('discord/config', { auth: true }); } catch { r = null; }
      if (!r || !r.ok) { body.replaceChildren(el('div', { class: 'err-t', text: 'تعذر تحميل إعدادات البوت' })); return; }
      const cfg = r.body.config;
      if (!r.body.clientConfigured) {
        body.replaceChildren(el('div', { class: 'note warn', text: 'لازم تُضبط متغيرات البيئة DISCORD_BOT_TOKEN وDISCORD_CLIENT_ID وDISCORD_CLIENT_SECRET وDISCORD_REDIRECT_URI أولاً بإعدادات Cloudflare Workers قبل تفعيل هذا.' }));
        return;
      }
      const ranks = rankListClient();
      let wings = [];
      try { const wr = await api('units', { auth: true }); if (wr.ok) wings = wr.body.teams || []; } catch {}
      const enChk = el('input', { type: 'checkbox', id: 'dc-en' });
      enChk.checked = !!cfg.enabled;
      const guildInp = el('input', { type: 'text', value: cfg.guildId || '', placeholder: 'آيدي السيرفر (Server ID)', dir: 'ltr' });
      const firedInp = el('input', { type: 'text', value: cfg.firedRoleId || '', placeholder: 'آيدي رول Fired', dir: 'ltr' });
      const promoteChInp = el('input', { type: 'text', value: cfg.promoteChannelId || '', placeholder: 'آيدي روم إعلانات الترقيات', dir: 'ltr' });
      const strikeChInp = el('input', { type: 'text', value: cfg.strikeChannelId || '', placeholder: 'آيدي روم إعلانات الستريكات', dir: 'ltr' });
      const fireChInp = el('input', { type: 'text', value: cfg.fireChannelId || '', placeholder: 'آيدي روم إعلانات الفصل', dir: 'ltr' });
      const rankInps = ranks.map((rk) => {
        const inp = el('input', { type: 'text', value: cfg.roleMap[rk] || '', placeholder: 'آيدي الرول', dir: 'ltr' });
        return { rk, inp };
      });
      const wingInps = wings.map((w) => {
        const inp = el('input', { type: 'text', value: (cfg.wingRoleMap || {})[w.id] || '', placeholder: 'آيدي الرول', dir: 'ltr' });
        return { id: w.id, name: w.name, inp };
      });
      const POSITION_GROUPS = [
        ['🛡 IA (الشؤون الداخلية)', [['iaCommander', 'IA Commander'], ['iaDeputy', 'IA Deputy'], ['iaSupervisor', 'IA Supervisor'], ['iaManagement', 'IA Management'], ['iaMember', 'IA Member']]],
        ['🎓 الأكاديمية', [['academyCommander', 'Academy Commander'], ['academyDeputy', 'Academy Deputy'], ['academySupervisor', 'Academy Supervisor'], ['academyManagement', 'Academy Management'], ['academyMember', 'Academy Member']]],
        ['✈ قيادة الونقات', [['wingCommander', 'Wing Commander (عام — يقود كل الونقات)'], ['deputyWingCommander', 'Deputy Wing Commander (عام — يقود كل الونقات)'], ['airWingCommander', 'Air Wing Commander'], ['motorcycleWingCommander', 'Motorcycle Wing Commander'], ['dispatchWingCommander', 'Dispatch Wing Commander'], ['negotiationWingCommander', 'Negotiation Wing Commander'], ['interceptorWingCommander', 'Interceptor Wing Commander']]],
      ];
      const posInps = POSITION_GROUPS.flatMap(([, items]) => items).map(([pos, label]) => {
        const inp = el('input', { type: 'text', value: (cfg.positionRoleMap || {})[pos] || '', placeholder: 'آيدي الرول', dir: 'ltr' });
        return { pos, label, inp };
      });
      const syncMsg = el('div', { class: 'rf-hint' });
      const syncBtn = tb('🔄 تحديث المسؤوليات من الديسكورد الآن', async () => {
        syncMsg.textContent = 'جاري التحديث…';
        let rr = null;
        try { rr = await api('discord/sync-positions', { method: 'POST', auth: true }); } catch { rr = null; }
        if (rr && rr.ok) {
          syncMsg.textContent = rr.body.updated ? `تم التحديث ✓ — تغيّر ${rr.body.updated}: ${rr.body.details.join(' / ')}` : 'تم الفحص — لا يوجد تغييرات.';
          if (rr.body.accounts) S.accountsCache = rr.body.accounts;
        } else syncMsg.textContent = rr ? ({ not_configured: 'فعّل البوت واحفظ آيدي السيرفر أولاً', no_position_roles: 'اكتب آيدي رول واحد على الأقل بالأسفل أولاً', discord_failed: 'تعذر الاتصال بديسكورد — تأكد من تفعيل Server Members Intent للبوت ببوابة المطورين' }[rr.body.error] || 'تعذر التحديث') : 'تعذر الاتصال بالخادم';
      }, 'gold');
      const err = el('div', { class: 'err-t' });
      const saveBtn = tb('💾 حفظ إعدادات البوت', async () => {
        const roleMap = {};
        rankInps.forEach(({ rk, inp }) => { const v = inp.value.trim(); if (v) roleMap[rk] = v; });
        const wingRoleMap = {};
        wingInps.forEach(({ id, inp }) => { const v = inp.value.trim(); if (v) wingRoleMap[id] = v; });
        const positionRoleMap = {};
        posInps.forEach(({ pos, inp }) => { const v = inp.value.trim(); if (v) positionRoleMap[pos] = v; });
        const payload = { enabled: enChk.checked, guildId: guildInp.value.trim(), firedRoleId: firedInp.value.trim(), promoteChannelId: promoteChInp.value.trim(), strikeChannelId: strikeChInp.value.trim(), fireChannelId: fireChInp.value.trim(), roleMap, wingRoleMap, positionRoleMap };
        let rr = null;
        try { rr = await api('discord/config', { method: 'PUT', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); } catch { rr = null; }
        if (rr && rr.ok) { toast('تم حفظ إعدادات البوت ✓'); err.textContent = ''; } else err.textContent = 'تعذر الحفظ';
      }, 'pri');
      const posInpByKey = new Map(posInps.map((x) => [x.pos, x]));
      body.replaceChildren(
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '⚙ عام' }),
          el('label', { style: 'display:flex;align-items:center;gap:8px;margin-bottom:10px' }, enChk, 'تفعيل تكامل بوت الديسكورد'),
          field('آيدي السيرفر', 'dc-guild', guildInp),
          field('آيدي رول Fired (يُعطى بدل الكيك عند الفصل)', 'dc-fired', firedInp)),
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '📢 الإعلانات (رومات الديسكورد)' }),
          field('آيدي روم إعلانات الترقيات (فاضي = بدون إعلان)', 'dc-promote-ch', promoteChInp),
          field('آيدي روم إعلانات الستريكات (فاضي = بدون إعلان)', 'dc-strike-ch', strikeChInp),
          field('آيدي روم إعلانات الفصل (فاضي = بدون إعلان)', 'dc-fire-ch', fireChInp),
          el('div', { class: 'rf-hint', text: 'الترقيات والستريكات والفصل تنزل كل واحدة بالروم المحدّد لها أعلاه فقط — بدون أي رسالة خاصة (DM) شخصية. الرسالة الخاصة الوحيدة اللي يرسلها البوت تلقائياً هي عند قبول طلب إنشاء الحساب.' })),
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '🎖 جدول الرتبة ↔ رول الديسكورد' }),
          el('div', { class: 'rf-hint', text: 'آيدي كل رول من سيرفر الديسكورد (فعّل Developer Mode وانقر يمين على الرول داخل إعدادات السيرفر > Roles > Copy Role ID). عند الترقية فقط، نيكنيم العسكري بالديسكورد يصير تلقائياً بصيغة "اليونت | الاسم" (حسب الونق اللي هو منتسب له — تحته)، وإذا ماكان منتسب لونق يصير الاسم فقط.' }),
          ...rankInps.map(({ rk, inp }) => field(rk, 'dc-r-' + rk, inp))),
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '🚓 جدول اليونت (الفرق الخاصة) ↔ رول الديسكورد' }),
          el('div', { class: 'rf-hint', text: 'لما تُعطى أي عضو ونق (SWAT / Gang Unit / Detective / …) بالموقع، يُضاف له رول الديسكورد المطابق هنا تلقائياً (ويُشال إذا سُحب منه الونق) — بدون أي تغيير بالنيكنيم أو الاسم؛ النيكنيم يتغيّر فقط وقت الترقية.' }),
          ...(wingInps.length ? wingInps.map(({ id, name, inp }) => field(name, 'dc-w-' + id, inp)) : [el('div', { class: 'rf-hint', text: 'لا يوجد ونقات/فرق مسجّلة بعد.' })])),
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '🛡 مسؤوليات الشؤون (IA) ↔ رول الديسكورد' }),
          el('div', { class: 'rf-hint', text: 'آيدي رول الديسكورد الخاص بكل درجة من تسلسل الشؤون الداخلية. Commander وDeputy يمنحون صلاحيات الشؤون الفعلية + قيادة الونقات؛ Supervisor وManagement وMember ألقاب فقط بدون صلاحية إضافية. لازم يكون الشخص مربوط بالديسكورد (بنفسه أو يدوياً من حسابه بجدول الأفراد) عشان تنعكس عليه الصلاحية.' }),
          ...POSITION_GROUPS[0][1].map(([pos, label]) => { const x = posInpByKey.get(pos); return field(label, 'dc-p-' + pos, x.inp); })),
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '🎓 مسؤوليات الأكاديمية ↔ رول الديسكورد' }),
          el('div', { class: 'rf-hint', text: 'آيدي رول الديسكورد الخاص بكل درجة من تسلسل الأكاديمية. Commander وDeputy يمنحون صلاحية الأكاديمية الفعلية + قيادة الونقات؛ Supervisor وManagement وMember ألقاب فقط بدون صلاحية إضافية.' }),
          ...POSITION_GROUPS[1][1].map(([pos, label]) => { const x = posInpByKey.get(pos); return field(label, 'dc-p-' + pos, x.inp); })),
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '✈ مسؤوليات الونقات (Wing Commander) ↔ رول الديسكورد' }),
          el('div', { class: 'rf-hint', text: 'Wing Commander وDeputy Wing Commander العامّين يقودون كل الونقات (نفس صلاحية "مسؤول الونقات" الكاملة). مسؤوليات الونقات المسمّاة (Air/Motorcycle/Dispatch/Negotiation/Interceptor) تجعل صاحبها رئيساً لذلك الونق بالتحديد فقط تلقائياً.' }),
          ...POSITION_GROUPS[2][1].map(([pos, label]) => { const x = posInpByKey.get(pos); return field(label, 'dc-p-' + pos, x.inp); })),
        el('div', { class: 'perm-group set-full' },
          el('div', { class: 'pg-title', text: '🔄 مزامنة المسؤوليات' }),
          el('div', { class: 'rf-hint', text: 'بعد ما تعطي/تسحب أي رول مسؤولية من شخص بالديسكورد، اضغط هذا الزر عشان تنعكس صلاحياته بالموقع — لازم يكون مسجّل دخوله وربط حسابه بالديسكورد أولاً، غير هذا ما تُعطى له أي صلاحية حتى لو عنده الرول.' }),
          syncBtn, syncMsg),
        err, saveBtn
      );
    });
  }

  function settingsModal() {
    const s = S.data.site;
    openModal('إعدادات الموقع', '', (box) => {
      box.classList.add('set-box');
      const h3 = box.querySelector('h3');
      if (h3) h3.insertAdjacentElement('afterend', el('p', { text: 'تغييرات الشعار والاسم والشريط تظهر للجميع بعد الحفظ.' }));
      const body = el('div', { class: 'set-body' });
      box.append(body);

      const f = (label, key, ph) => {
        const inp = el('input', { type: 'text', value: s[key] || '', placeholder: ph || '' });
        inp.addEventListener('input', () => { s[key] = inp.value; touch(); });
        return field(label, 'set-' + key, inp);
      };
      const ps = (S.data.settings = Object.assign({ mode: 'each', official: false }, S.data.settings));

      // بطاقة: الهوية
      const logoRow = el('div', { class: 'mbtns' },
        tb('رفع شعار', () => { closeModal(); uploadImage((u) => (s.logo = u)); }, 'gold'),
        safeImg(s.logo) ? tb('حذف الشعار', () => { s.logo = ''; touch(); closeModal(); render(false); }) : null
      );
      const identityCard = el('div', { class: 'perm-group' },
        el('div', { class: 'pg-title', text: '🏷 الهوية' }),
        f('الاسم المختصر', 'name', 'LSPD'),
        f('الاسم الكامل (إنجليزي)', 'fullName', 'Los Santos Police Department'),
        field('الشعار', 'set-logo', logoRow));

      // بطاقة: الشريط والتذييل
      const tickerCard = el('div', { class: 'perm-group' },
        el('div', { class: 'pg-title', text: '📰 الشريط والتذييل' }),
        f('الشريط المتحرك (افصل بين الجمل بـ ·)', 'ticker'),
        f('نص التذييل', 'footer'));

      // بطاقة: التقديم والترقية
      const rkInp = el('input', { type: 'text', value: Array.isArray(ps.applyRanks) ? ps.applyRanks.join('، ') : ps.applyRanks || 'Cadet، Solo Cadet', placeholder: 'Cadet، Solo Cadet' });
      rkInp.addEventListener('input', () => { ps.applyRanks = rkInp.value.split(/[,،]/).map((x) => x.trim()).filter(Boolean); touch(); });
      const applyCard = el('div', { class: 'perm-group' },
        el('div', { class: 'pg-title', text: '🎓 التقديم للأكاديمية' }),
        field('الرتب التي تُقبل بها طلبات التقديم (افصل بفاصلة)', 'set-ranks', rkInp));

      // بطاقة: توزيع النقاط
      const modeSel = el('select', { class: 'sel' }, el('option', { value: 'each', text: 'كل مشترك يحصل على نقاط الحالة كاملة' }), el('option', { value: 'split', text: 'تقسيم نقاط الحالة بين المشتركين' }));
      modeSel.value = ps.mode;
      modeSel.addEventListener('change', () => { ps.mode = modeSel.value; touch(); });
      const offChk = el('input', { type: 'checkbox', id: 'set-official' });
      offChk.checked = !!ps.official;
      offChk.addEventListener('change', () => { ps.official = offChk.checked; touch(); });
      const mdtInp = el('input', { type: 'number', min: 0, max: 100, step: 1, value: ps.mdtPoints == null ? 1 : ps.mdtPoints });
      mdtInp.addEventListener('input', () => { const n = Number(mdtInp.value); ps.mdtPoints = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 1; touch(); });
      const caseInp = el('input', { type: 'number', min: 0, max: 100, step: 1, value: ps.casePoints == null ? 1 : ps.casePoints });
      caseInp.addEventListener('input', () => { const n = Number(caseInp.value); ps.casePoints = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 1; touch(); });
      const pointsCard = el('div', { class: 'perm-group set-full' },
        el('div', { class: 'pg-title', text: '🧮 توزيع النقاط' }),
        el('div', { class: 'set-grid', style: 'margin-bottom:0' },
          field('طريقة توزيع نقاط التقارير', 'set-mode', modeSel),
          field('نقاط كل تقرير MDT مقبول', 'set-mdt', mdtInp),
          field('نقاط كل قضية MDT (تنحسب مباشرة)', 'set-case', caseInp),
          el('label', { for: 'set-official', class: 'rf', style: 'display:flex;flex-direction:row;align-items:center;gap:8px;font-size:14px;color:var(--ink)' }, offChk, 'منح النقاط لمسؤول الحالة أيضاً')));

      // بطاقة: الحسابات والأرشفة
      const accountsCard = el('div', { class: 'perm-group set-full' },
        el('div', { class: 'pg-title', text: '🔐 الحسابات والأرشفة' }),
        el('div', { class: 'mbtns' },
          tb('👥 الحسابات والصلاحيات', () => { closeModal(); accountsModal(); }, 'gold'),
          tb('📝 طلبات إنشاء الحسابات', () => { closeModal(); signupRequestsModal(); }, 'gold'),
          tb('🗂 أرشيف الدخول (24 ساعة)', () => { closeModal(); loginLogModal(); }),
          tb('🤖 بوت الديسكورد', () => { closeModal(); discordConfigModal(); }, 'gold')));

      // بطاقة: نسخة احتياطية
      const backupCard = el('div', { class: 'perm-group set-full' },
        el('div', { class: 'pg-title', text: '💾 نسخة احتياطية' }),
        el('div', { class: 'mbtns' },
          tb('⬇ تصدير نسخة', () => {
            const blob = new Blob([JSON.stringify(S.data, null, 1)], { type: 'application/json' });
            const a = el('a', { href: URL.createObjectURL(blob), download: `lspd-backup-${new Date().toISOString().slice(0, 10)}.json` });
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 2000);
          }),
          tb('⬆ استيراد نسخة', async () => {
            const i = el('input', { type: 'file', accept: 'application/json,.json' });
            i.addEventListener('change', async () => {
              try {
                const d = JSON.parse(await i.files[0].text());
                if (!d || !Array.isArray(d.sections)) throw new Error();
                if (!confirm('استبدال كل محتوى الموقع بهذه النسخة؟')) return;
                S.data = fix(d);
                touch();
                closeModal();
                render(true);
                toast('تم الاستيراد');
              } catch {
                toast('ملف غير صالح');
              }
            });
            i.click();
          })));

      body.append(
        el('div', { class: 'set-grid' }, identityCard, tickerCard, applyCard, pointsCard),
        accountsCard, backupCard
      );
      box.append(el('div', { class: 'mbtns', style: 'margin-top:14px' }, tb('إغلاق', () => { closeModal(); render(false); }, 'pri')));
    });
  }

  let lastSec = '';
  function render(resetScroll) {
    if (!S.data) return;
    const y = window.scrollY;
    const cur = curSection();
    lastSec = cur.id;
    renderHeader();
    renderNav(cur);
    const pt = $('#pageTitle'); if (pt) pt.textContent = cur.title || '';
    renderMain(cur);
    renderFoot();
    renderAdminBar();
    const hh = $('.top').offsetHeight;
    document.documentElement.style.setProperty('--hh', hh + 'px');
    window.scrollTo(0, resetScroll ? 0 : y);
  }

  function parseHash() {
    const p = location.hash.replace(/^#\/?/, '').split('/');
    try {
      S.sec = decodeURIComponent(p[0] || '');
      S.tab = decodeURIComponent(p[1] || '');
    } catch {
      S.sec = '';
      S.tab = '';
    }
  }
  // انتقال ناعم بين الأقسام والتبويبات (View Transitions) مع بديل بسيط
  const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.addEventListener('hashchange', () => {
    playNavSound();
    parseHash();
    if (!S.data || reduceMotion()) return render(true);
    const ids = S.data.sections.filter(secVisible).map((x) => x.id);
    const cur = curSection();
    const kind = !lastSec || cur.id === lastSec ? 'tab' : ids.indexOf(cur.id) > ids.indexOf(lastSec) ? 'fwd' : 'back';
    const root = document.documentElement;
    if (document.startViewTransition) {
      root.dataset.vt = kind;
      let t;
      try { t = document.startViewTransition(() => render(true)); } catch { delete root.dataset.vt; return render(true); }
      const done = () => { delete root.dataset.vt; };
      t.finished.then(done, done);
    } else {
      render(true);
      const m = $('#main');
      m.classList.remove('enter');
      void m.offsetWidth;
      m.classList.add('enter');
    }
  });
  window.addEventListener('resize', () => {
    const h = $('.top');
    if (h) document.documentElement.style.setProperty('--hh', h.offsetHeight + 'px');
  });

  // ---------- تحديث حي للمشاهدين ----------
  // ملاحظة استهلاك: هذا الاستعلام يتكرر لكل زائر فاتح للموقع (مو فقط الأدمن)، فهو المصدر الأكبر لعدد طلبات
  // الـ Worker على كلاود فلير. زيادة الفاصل الزمني (POLL_MS) وتقييد استعلام إعادة الدخول للتبويب (lastPollAt)
  // يقللان الاستهلاك اليومي بوضوح بدون أي تأثير يُذكر على سرعة ظهور تحديثات المحتوى للزوار.
  const POLL_MS = 900000; // 15 دقيقة (كانت 5 دقائق)
  let lastPollAt = 0;
  async function poll() {
    if (!S.data || S.offline || S.saving || S.dirty || !modalEl.hidden) return;
    const a = document.activeElement;
    if (a && (a.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName))) return;
    if (Date.now() - lastPollAt < 60000) return; // لا يكرر الاستعلام لو مضى أقل من دقيقة من آخر مرة (مثلاً تبديل تبويبات متكرر)
    lastPollAt = Date.now();
    let r = null;
    try {
      r = await api(`content?since=${S.version}&lsince=${(S.ledger && S.ledger.version) || 0}`);
    } catch {
      return;
    }
    if (!r || !r.ok) return;
    let changed = false;
    if (r.body.ledger) {
      S.ledger = { version: r.body.ledgerVersion || 0, data: r.body.ledger };
      changed = true;
    }
    if (r.body.leaves && JSON.stringify(r.body.leaves) !== JSON.stringify(S.leaves || {})) {
      S.leaves = r.body.leaves;
      changed = true;
    }
    if (r.body.memberWings && JSON.stringify(r.body.memberWings) !== JSON.stringify(S.memberWings || {})) {
      S.memberWings = r.body.memberWings;
      changed = true;
    }
    if (!r.body.unchanged && r.body.content && r.body.version !== S.version) {
      S.data = fix(r.body.content);
      S.version = r.body.version;
      changed = true;
      toast('تم تحديث محتوى الموقع');
    }
    if (changed) render(false);
  }
  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll();
  });

  // ---------- الساعة ----------
  function tick() {
    const c = $('#clock');
    if (c) c.textContent = new Date().toLocaleTimeString('en-GB', { hour12: false });
  }
  setInterval(tick, 1000);
  tick();

  // ---------- البدء ----------
  (async function init() {
    // ملاحظة تصميم: أُزيلت طبقة النجوم/النيازك الدائمة خلف كل الموقع (كانت فوق خلفية التدرّج دائمًا على كل صفحة)
    // لأن طلب العميل صراحة (قسم 05) كان تجنّب "خلفية مليئة بالنجوم والنيازك" والاكتفاء بعمق سينمائي هادئ —
    // المتوفر الآن: تدرّج داكن ثابت (bodyAurora أُلغيت لاحقاً لتفادي ثقل عام بالموقع) + مشهد الدرع ثلاثي الأبعاد بالرئيسية فقط.
    // نجوم/نيازك شاشة الترحيب (قبل الدخول) بقيت كما هي لأنها لحظة عبور لمرة واحدة فقط، مو خلفية دائمة.
    enhanceTiltDelegated($('#main'), '.rcard, .strk-item', 3.5);
    enhanceTiltDelegated($('#modal'), '.rcard, .strk-item', 3.5);
    enhanceMagnetDelegated();
    initCursorComet();
    parseHash();
    await loadContent();
    const t = localStorage.getItem(LS_TOKEN);
    if (t && !S.offline) {
      S.token = t;
      try {
        const r = await api('me', { auth: true });
        if (r.ok) {
          setRole(r.body.role || 'admin', r.body.who, r.body.title, r.body.perms, r.body);
          S.editing = S.admin;
          if (S.admin) startSignupPoll();
        } else {
          S.token = '';
          localStorage.removeItem(LS_TOKEN);
        }
      } catch {
        /* نتجاهل */
      }
    }
    // رجوع من صفحة موافقة ديسكورد (OAuth2) — الرابط يحمل ?code=... فنكمل الربط هنا وننظّف الرابط من الشريط.
    const dcode = new URLSearchParams(location.search).get('code');
    let backToSignup = false;
    if (dcode) {
      history.replaceState(null, '', location.pathname + location.hash);
      if (S.token) {
        // حالة ١: حساب مسجّل دخوله أصلاً (ربط اختياري من شاشته، أو ربط إلزامي من شاشة «ربط الديسكورد مطلوب»)
        try {
          const r = await api('discord/link', { method: 'POST', auth: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: dcode }) });
          if (r && r.ok) { S.discordUsername = r.body.discordUsername || ''; S.discordLinked = true; toast('تم ربط حسابك بالديسكورد ✓', 4000); checkDiscordRequireGate(); }
          else toast((r && r.body && { discord_taken: 'حساب الديسكورد هذا مربوط بحساب ثاني مسبقاً', not_configured: 'ربط الديسكورد غير مفعّل حالياً' }[r.body.error]) || 'تعذر ربط حساب الديسكورد، حاول مرة أخرى');
        } catch { toast('تعذر ربط حساب الديسكورد'); }
      } else {
        let wasWaiting = false;
        try { wasWaiting = localStorage.getItem(LS_SIGNUP_WAIT) === '1'; localStorage.removeItem(LS_SIGNUP_WAIT); } catch {}
        if (wasWaiting) {
          // حالة ٢: شخص بعد ما عنده حساب، جالس يعبّئ «طلب إنشاء حساب» وربط الديسكورد من داخل النموذج نفسه
          backToSignup = true;
          try {
            const r = await api('discord/identify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: dcode }) });
            if (r && r.ok) { try { localStorage.setItem(LS_SIGNUP_RESULT, JSON.stringify({ verifyToken: r.body.verifyToken, discordUsername: r.body.discordUsername })); } catch {} toast('تم ربط حساب الديسكورد ✓ أكمل تعبئة الطلب', 4000); }
            else toast('تعذر ربط حساب الديسكورد، حاول مرة أخرى');
          } catch { toast('تعذر ربط حساب الديسكورد'); }
        }
      }
    }
    render(true);
    if (backToSignup) showGate(true, null, 'signup');
    else showEnterGate();
  })();
})();

/* قائمة الجوال */
(function () {
  const b = document.body;
  const t = (v) => b.classList.toggle('nav-open', v);
  document.getElementById('burger').onclick = () => t(!b.classList.contains('nav-open'));
  document.getElementById('scrim').onclick = () => t(false);
  document.getElementById('side').addEventListener('click', (e) => { if (e.target.closest('a')) t(false); });
})();

/* طي/توسيع الشريط الجانبي (سطح المكتب) — نمط زجاجي قابل للطي بأيقونات فقط عند الطي */
(function () {
  const side = document.getElementById('side');
  const nav = document.getElementById('nav');
  const KEY = 'lspd_side_collapsed';
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.className = 'side-toggle'; toggle.setAttribute('aria-label', 'طي/توسيع القائمة الجانبية');
  side.insertBefore(toggle, nav);
  const apply = (v) => { document.body.classList.toggle('side-collapsed', v); toggle.textContent = v ? '›' : '‹'; };
  let saved = false;
  try { saved = localStorage.getItem(KEY) === '1'; } catch {}
  apply(saved);
  toggle.onclick = () => {
    const v = !document.body.classList.contains('side-collapsed');
    apply(v);
    try { localStorage.setItem(KEY, v ? '1' : '0'); } catch {}
    trackPillDuring(320);
  };

  /* مؤشر العنصر النشط: قطعة بيضاء تنزلق بسلاسة بين عناصر القائمة بدل القفز المفاجئ */
  const pill = document.createElement('div');
  pill.className = 'nav-pill';
  side.insertBefore(pill, nav);
  function syncPill(animate) {
    const on = nav.querySelector('a.on');
    if (!on) { pill.style.opacity = '0'; return; }
    if (!animate) pill.style.transition = 'none';
    // نقيس موضع المؤشر الفعلي (بدون أي إزاحة transform سابقة) بدل حسابه نسبةً إلى .side مباشرةً —
    // لأن left:0 الخاص بالعنصر المطلق التموضع يُحسب نسبةً إلى حافة الحشوة (padding) ويتأثر بأشياء مثل
    // scrollbar-gutter، بينما getBoundingClientRect لـ .side لا يعكس ذلك، فكان يُنتج إزاحة أفقية ثابتة خاطئة.
    // القياس المباشر لموضعي العنصرين الفعليين في نفس نظام الإحداثيات (viewport) يضمن الدقة دائماً.
    pill.style.transform = 'none';
    const pr = pill.getBoundingClientRect();
    const r = on.getBoundingClientRect();
    pill.style.opacity = '1';
    pill.style.width = r.width + 'px';
    pill.style.height = r.height + 'px';
    pill.style.transform = `translate(${(r.left - pr.left).toFixed(1)}px, ${(r.top - pr.top).toFixed(1)}px)`;
    if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
  }
  function trackPillDuring(ms) {
    const start = performance.now();
    const step = (now) => { syncPill(false); if (now - start < ms) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  let pillFirst = true;
  let pillRaf = null;
  const pillMo = new MutationObserver(() => {
    if (pillRaf) cancelAnimationFrame(pillRaf);
    const animate = !pillFirst;
    pillRaf = requestAnimationFrame(() => {
      syncPill(animate);
      pillFirst = false;
      // تغيير القسم يستدعي scrollIntoView بتمرير سلس (html{scroll-behavior:smooth})؛ نتابع موضع المؤشر طوال مدة التمرير
      // حتى لا يستقر على موضع منتصف التمرير (وهذا كان يُظهر المؤشر الأبيض على عنصر غير العنصر المختار فعلياً).
      // مدة التمرير السلس تختلف حسب طول القائمة وسرعة الجهاز، فمدة ثابتة وحدها غير موثوقة — لذا نضيف أيضاً
      // استماعاً مباشراً لحدث scroll على .side (أسفل) يبقي المؤشر متزامناً طوال فترة التمرير الفعلية مهما طالت.
      trackPillDuring(1200);
    });
  });
  pillMo.observe(nav, { childList: true, subtree: true });
  // مزامنة مستمرة أثناء أي تمرير داخل القائمة الجانبية (سواء من scrollIntoView أو تمرير يدوي بالماوس/اللمس) —
  // أدق وأوثق من انتظار مدة ثابتة، لأنها تتبع التمرير الفعلي إطاراً بإطار إلى أن يستقر فعلاً.
  let sideScrollRaf = null, sideScrollSettle = null;
  side.addEventListener('scroll', () => {
    if (sideScrollRaf) cancelAnimationFrame(sideScrollRaf);
    sideScrollRaf = requestAnimationFrame(() => { sideScrollRaf = null; syncPill(false); });
    if (sideScrollSettle) clearTimeout(sideScrollSettle);
    sideScrollSettle = setTimeout(() => { sideScrollSettle = null; syncPill(false); }, 180);
  }, { passive: true });
  window.addEventListener('resize', () => syncPill(false));
  // أي تغيّر بأبعاد الشريط الجانبي نفسه (ظهور/اختفاء شريط تمرير، تغيّر عدد عناصر القائمة، إلخ) قد يزيح
  // مكان الرابط النشط أفقياً دون أن يصاحبه حدث scroll — نتابعه بـ ResizeObserver لضمان بقاء المؤشر مطابقاً دائماً.
  try {
    new ResizeObserver(() => syncPill(false)).observe(side);
  } catch {}
  syncPill(false);

  /* تلميح عائم خارج .side (اللي فيه overflow-x:hidden) حتى ما ينقص */
  let tip = null;
  const showTip = (a) => {
    const title = a.getAttribute('data-title');
    if (!title || !document.body.classList.contains('side-collapsed')) return;
    if (!tip) { tip = document.createElement('div'); tip.className = 'side-float-tip'; document.body.append(tip); }
    tip.textContent = title;
    const r = a.getBoundingClientRect();
    tip.style.top = (r.top + r.height / 2) + 'px';
    tip.style.left = (r.left - 12) + 'px';
    tip.classList.add('show');
  };
  const hideTip = () => { if (tip) tip.classList.remove('show'); };
  nav.addEventListener('mouseover', (e) => { const a = e.target.closest('a[data-title]'); if (a) showTip(a); });
  nav.addEventListener('mouseout', (e) => { const a = e.target.closest('a[data-title]'); if (a) hideTip(); });
  nav.addEventListener('focusin', (e) => { const a = e.target.closest('a[data-title]'); if (a) showTip(a); });
  nav.addEventListener('focusout', (e) => { const a = e.target.closest('a[data-title]'); if (a) hideTip(); });
})();
