(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const BIND_KEY = 'calc_m';           // أي حساب مربوط بهالجهاز
  const PAGE = 60;                     // عدد الرسائل بكل تحميل
  const MAX_REC_SEC = 300;             // أقصى مدة للتسجيل الصوتي

  // ================= الحاسبة =================
  let cs = Calc.create();
  const out = $('out'), hist = $('hist');

  function render() {
    const txt = cs.expr === '' ? '0' : cs.expr;
    out.textContent = txt;
    out.className = txt.length > 16 ? 's3' : txt.length > 11 ? 's2' : txt.length > 8 ? 's1' : '';
    hist.textContent = cs.hist;
  }

  function codeFor(expr) {
    const n = Calc.normalize(expr);
    return Object.keys(CFG.ACCOUNTS || {}).find((c) => Calc.normalize(c) === n) || null;
  }

  function onKey(k) {
    if (k === '=') {
      const code = !cs.done && codeFor(cs.expr);
      const bound = localStorage.getItem(BIND_KEY);
      if (code && configured() && (!bound || bound === code)) {
        cs = Calc.create(); render();
        unlock(code);
        return;
      }
      cs = Calc.equals(cs);
    } else {
      cs = Calc.press(cs, k);
    }
    render();
  }

  document.querySelector('.keys').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (b) onKey(b.dataset.k);
  });
  document.addEventListener('keydown', (e) => {
    if ($('calc').classList.contains('hidden')) return;
    const map = { '*': '×', '/': '÷', '-': '−', '+': '+', Enter: '=', '=': '=', Backspace: 'back', Escape: 'AC', '%': '%', '.': '.', ',': '.' };
    const k = /^\d$/.test(e.key) ? e.key : map[e.key];
    if (k) { e.preventDefault(); onKey(k); }
  });
  render();

  // ================= Supabase =================
  function configured() {
    return CFG.SUPABASE_URL && !/XXXX/.test(CFG.SUPABASE_URL) && CFG.SUPABASE_ANON_KEY && !/PASTE/.test(CFG.SUPABASE_ANON_KEY);
  }
  let sb = null;
  function client() {
    if (!sb) {
      sb = supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
        auth: { storageKey: 'calc-s', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
      });
    }
    return sb;
  }

  function show(id) {
    ['calc', 'login', 'chat'].forEach((s) => $(s).classList.toggle('hidden', s !== id));
  }

  let activeCode = null;
  async function unlock(code) {
    activeCode = code;
    const acc = CFG.ACCOUNTS[code];
    const { data } = await client().auth.getSession();
    const s = data && data.session;
    if (s && s.user && s.user.email && s.user.email.toLowerCase() === acc.email.toLowerCase()) {
      openChat(s.user);
    } else {
      $('pw').value = ''; $('loginErr').textContent = '';
      show('login');
      setTimeout(() => $('pw').focus(), 50);
    }
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const acc = CFG.ACCOUNTS[activeCode];
    if (!acc) return lock();
    $('loginBtn').disabled = true; $('loginErr').textContent = '';
    const { data, error } = await client().auth.signInWithPassword({ email: acc.email, password: $('pw').value });
    $('loginBtn').disabled = false;
    $('pw').value = '';
    if (error) {
      $('loginErr').textContent = /fetch|network/i.test(error.message) ? 'ما في إنترنت' : 'كلمة السر غلط';
      return;
    }
    localStorage.setItem(BIND_KEY, activeCode);
    openChat(data.user);
  });
  $('loginCancel').addEventListener('click', () => lock());

  // ================= الدردشة =================
  let me = null, channel = null, oldestId = null, newestId = null, hasMore = false, loadingOlder = false;
  const seen = new Set();
  const list = $('list');
  let lastDay = null, firstDay = null;

  function partnerName() {
    const other = Object.keys(CFG.ACCOUNTS).find((c) => c !== activeCode);
    return other ? CFG.ACCOUNTS[other].name : '';
  }

  async function openChat(user) {
    me = user;
    $('peerName').textContent = partnerName();
    $('status').textContent = 'جاري التحميل…';
    show('chat');
    resetList();
    const ok = await loadInitial();
    if (!ok) return;
    await loadReads();
    markRead();
    subscribe();
    startPresence();
    refreshNotifBtn();
    subscribePush();
  }

  function resetList() {
    list.innerHTML = '';
    seen.clear(); oldestId = newestId = null; hasMore = false; lastDay = firstDay = null;
    partnerRead = 0; lastMarked = 0; bannerShown = false;
  }

  // ---------- إشارات القراءة (✓✓ رمادي = وصلت، ✓✓ أزرق = انشافت) ----------
  let partnerRead = 0, lastMarked = 0;

  async function loadReads() {
    const { data } = await client().from('reads').select('user_id,last_read_id');
    (data || []).forEach((r) => { if (r.user_id !== me.id) setPartnerRead(r.last_read_id); });
  }

  function setPartnerRead(v) {
    v = Number(v) || 0;
    if (v <= partnerRead) return;
    partnerRead = v;
    list.querySelectorAll('.msg.me[data-id]').forEach(paintTicks);
  }

  function paintTicks(el) {
    const tk = el.querySelector('.ticks');
    if (tk) tk.classList.toggle('seen', Number(el.dataset.id) <= partnerRead);
  }

  // منسجّل إنه شفنا الرسائل (بس والدردشة مفتوحة وقدامنا)
  async function markRead() {
    if (!me || newestId == null || newestId <= lastMarked || document.hidden) return;
    const id = newestId;
    lastMarked = id;
    const { error } = await client().rpc('mark_read', { p_id: id });
    if (error) { console.error(error); lastMarked = 0; }
  }

  // ---------- آخر ظهور (بيشوفه صاحب الحساب الأول بس، والسيرفر بيمنع التاني) ----------
  let partnerSeen = null, hbTimer = null, presTimer = null, bannerShown = false;
  const canSeeLastSeen = () => activeCode === (CFG.LAST_SEEN_VIEWER || '1+2+8');

  let sessionId = null;
  function touchPresence() {
    if (!me) return;
    client().rpc('touch_presence').then(({ error }) => { if (error) console.error(error); });
    if (sessionId) client().rpc('touch_session', { p_id: sessionId }).then(({ error }) => { if (error) console.error(error); });
  }

  // كل فتحة للدردشة بتنسجّل كسطر (وقت الفتح + آخر لحظة كانت فاتحة)
  async function openSession() {
    const { data, error } = await client().rpc('log_open');
    if (error) { console.error(error); return; }
    if (me) sessionId = data;
  }

  // ---------- سجل الدخول (بيطلع لصاحب الحساب الأول بس) ----------
  async function openLog() {
    $('menu').classList.add('hidden');
    const box = $('logList');
    box.textContent = 'جاري التحميل…';
    $('logPanel').classList.remove('hidden');
    const { data, error } = await client().from('session_log')
      .select('opened_at,last_seen_at').order('opened_at', { ascending: false }).limit(500);
    if (error) { box.textContent = 'خطأ بالتحميل'; console.error(error); return; }
    box.textContent = '';
    if (!data.length) { box.textContent = 'لسا ما في سجل'; return; }
    let day = null;
    data.forEach((r) => {
      const a = new Date(r.opened_at), b = new Date(r.last_seen_at);
      const d = dayKey(a);
      if (d !== day) { box.appendChild(daySep(r.opened_at)); day = d; }
      const mins = Math.max(0, Math.round((b - a) / 60000));
      const row = document.createElement('div'); row.className = 'logrow';
      const live = Date.now() - b < 45000;
      row.textContent = timeStr(a) + '  ←  ' + (live ? 'هلأ' : timeStr(b)) + '   (' + (mins < 1 ? 'أقل من دقيقة' : mins + ' د') + ')';
      box.appendChild(row);
    });
  }
  function closeLog() { $('logPanel').classList.add('hidden'); $('logList').textContent = ''; }
  $('logBtn').addEventListener('click', (e) => { e.stopPropagation(); openLog(); });
  function toast(msg) {
    const d = document.createElement('div'); d.className = 'pbanner'; d.textContent = msg;
    document.body.appendChild(d);
    setTimeout(() => d.classList.add('hide'), 2200);
    setTimeout(() => { if (d.parentNode) d.remove(); }, 2800);
  }
  async function nudgePartner() {
    $('menu').classList.add('hidden');
    const btn = $('nudgeBtn'); btn.disabled = true;
    const { data, error } = await client().rpc('nudge_partner');
    btn.disabled = false;
    if (error) { toast('ما انبعت — جرّب بعدين'); console.error(error); return; }
    if (data === 'no_subs') { toast('خطيبتك ما فعّلت الإشعارات بعد'); return; }
    const h = String(data).split(':')[1] || '';
    toast('انبعت ✓ (غايبة ' + h + ' ساعة');
  }
  $('nudgeBtn').addEventListener('click', (e) => { e.stopPropagation(); nudgePartner(); });
  $('logClose').addEventListener('click', closeLog);
  async function openNotifLog() {
    $('menu').classList.add('hidden');
    const box = $('notifList'); box.textContent = 'جاري التحميل…';
    $('notifPanel').classList.remove('hidden');
    const { data, error } = await client().from('notif_log').select('body,created_at,recipient').order('id', { ascending: false }).limit(200);
    if (error) { box.textContent = 'خطأ بالتحميل'; console.error(error); return; }
    box.textContent = '';
    if (!data.length) { box.textContent = 'لسا ما في إشعارات'; return; }
    let day = null;
    data.forEach((r) => {
      const a = new Date(r.created_at); const dk = dayKey(a);
      if (dk !== day) { box.appendChild(daySep(r.created_at)); day = dk; }
      const row = document.createElement('div'); row.className = 'logrow';
      const who = r.recipient === me.id ? 'إلك' : 'لخطيبتك';
      row.textContent = timeStr(a) + '  ·  ' + r.body + '  (' + who + ')';
      box.appendChild(row);
    });
  }
  function closeNotif() { $('notifPanel').classList.add('hidden'); $('notifList').textContent = ''; }
  $('notifLogBtn').addEventListener('click', (e) => { e.stopPropagation(); openNotifLog(); });
  $('notifClose').addEventListener('click', closeNotif);

  async function loadPresence() {
    const { data } = await client().from('presence').select('user_id,last_seen_at');
    (data || []).forEach((r) => { if (r.user_id !== me.id) partnerSeen = r.last_seen_at; });
    renderPresence();
    if (!bannerShown) { showPresenceBanner(); bannerShown = true; }
  }

  function onlineWord() {
    const other = Object.keys(CFG.ACCOUNTS).find((c) => c !== activeCode);
    return (other && CFG.ACCOUNTS[other].online) || 'متصل الآن';
  }
  function presenceText() {
    if (!partnerSeen) return '';
    const t = new Date(partnerSeen), now = new Date();
    if (now - t < 45000) return onlineWord();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    let day;
    if (dayKey(t) === dayKey(now)) day = 'اليوم';
    else if (dayKey(t) === dayKey(y)) day = 'مبارح';
    else day = t.toLocaleDateString('ar-SY-u-nu-latn', { day: 'numeric', month: 'long' });
    return 'آخر ظهور ' + day + ' ' + timeStr(t);
  }
  function renderPresence() {
    $('status').textContent = me ? presenceText() : '';
  }
  function showPresenceBanner() {
    const KEY = 'lsp_' + activeCode;
    if (localStorage.getItem(KEY)) return;
    const txt = presenceText(); if (!txt) return;
    localStorage.setItem(KEY, '1');
    const online = txt === onlineWord();
    const line = online ? (partnerName() + ' ' + onlineWord()) : ('آخر ظهور ' + partnerName() + ' كان ' + txt.replace('آخر ظهور ', ''));
    const ov = document.createElement('div'); ov.className = 'lspov';
    const card = document.createElement('div'); card.className = 'lspcard';
    const ttl = document.createElement('div'); ttl.className = 'lspttl'; ttl.textContent = 'آخر ظهور';
    const tx = document.createElement('div'); tx.className = 'lsptxt'; tx.textContent = line;
    const ok = document.createElement('button'); ok.className = 'lspok'; ok.textContent = 'تمام';
    card.appendChild(ttl); card.appendChild(tx); card.appendChild(ok); ov.appendChild(card);
    const close = () => ov.remove();
    ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
    ok.addEventListener('click', close);
    document.body.appendChild(ov);
  }

  function startPresence() {
    stopPresence();
    touchPresence();
    openSession();
    $('logBtn').classList.toggle('hidden', !canSeeLastSeen());
    $('nudgeBtn').classList.toggle('hidden', !canSeeLastSeen());
    $('notifLogBtn').classList.remove('hidden');
    hbTimer = setInterval(touchPresence, 20000);
    loadPresence(); presTimer = setInterval(renderPresence, 15000);
  }
  function stopPresence() {
    clearInterval(hbTimer); clearInterval(presTimer); hbTimer = presTimer = null;
    sessionId = null;
  }

  async function loadInitial() {
    const { data, error } = await client().from('messages').select('*').order('id', { ascending: false }).limit(PAGE);
    if (error) { $('status').textContent = 'خطأ بالاتصال'; console.error(error); return false; }
    renderPresence();
    let myRead = 0, unreadN = 0;
    try {
      const { data: rd } = await client().from('reads').select('last_read_id').eq('user_id', me.id).maybeSingle();
      myRead = rd ? Number(rd.last_read_id) : 0;
      const { count } = await client().from('messages').select('id', { count: 'exact', head: true }).gt('id', myRead).neq('sender', me.id);
      unreadN = count || 0;
    } catch (_) {}
    hasMore = data.length === PAGE;
    data.reverse().forEach((m) => append(m));
    updateMoreMarker();
    showUnreadDivider(myRead, unreadN);
    return true;
  }

  function unreadLabel(n) {
    if (n <= 1) return n + ' رسالة غير مقروءة';
    if (n === 2) return 'رسالتين غير مقروءة';
    if (n <= 10) return n + ' رسائل غير مقروءة';
    return n + ' رسالة غير مقروءة';
  }
  function showUnreadDivider(myRead, n) {
    list.querySelectorAll('.unread').forEach((e) => e.remove());
    if (!n || n <= 0) { scrollBottom(true); return; }
    const first = [...list.querySelectorAll('.msg.them[data-id]')].find((el) => Number(el.dataset.id) > myRead);
    if (!first) { scrollBottom(true); return; }
    const div = document.createElement('div'); div.className = 'unread'; div.textContent = unreadLabel(n);
    list.insertBefore(div, first);
    requestAnimationFrame(() => { div.scrollIntoView({ block: 'center' }); });
  }

  async function loadOlder() {
    if (!hasMore || loadingOlder || oldestId == null) return;
    loadingOlder = true;
    const { data, error } = await client().from('messages').select('*').lt('id', oldestId).order('id', { ascending: false }).limit(PAGE);
    loadingOlder = false;
    if (error || !data) return;
    hasMore = data.length === PAGE;
    const prevH = list.scrollHeight;
    // نحذف فاصل اليوم الأول لأنه رح ينعاد رسمه إذا لزم
    const firstSep = list.querySelector('.day');
    const marker = list.querySelector('.more');
    if (marker) marker.remove();
    const frag = document.createDocumentFragment();
    let day = null;
    data.reverse().forEach((m) => {
      if (seen.has(m.id)) return;
      seen.add(m.id);
      const d = dayKey(m.created_at);
      if (d !== day) { frag.appendChild(daySep(m.created_at)); day = d; }
      frag.appendChild(bubble(m));
      if (oldestId == null || m.id < oldestId) oldestId = m.id;
    });
    if (firstSep && day === firstDay) firstSep.remove();
    if (data.length) firstDay = dayKey(data[0].created_at);
    list.insertBefore(frag, list.firstChild);
    updateMoreMarker();
    list.scrollTop = list.scrollHeight - prevH;
  }

  function updateMoreMarker() {
    let m = list.querySelector('.more');
    if (hasMore && !m) {
      m = document.createElement('button'); m.className = 'more'; m.textContent = 'رسائل أقدم';
      m.onclick = loadOlder; list.insertBefore(m, list.firstChild);
    } else if (!hasMore && m) m.remove();
  }
  list.addEventListener('scroll', () => { if (list.scrollTop < 40) loadOlder(); });

  function subscribe() {
    unsubscribe();
    channel = client().channel('room')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => {
        const near = isNearBottom();
        append(p.new);
        if (near || p.new.sender === me.id) scrollBottom();
        if (p.new.sender !== me.id) markRead();
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (p) => {
        if (me && p.new) onMsgUpdate(p.new);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reads' }, (p) => {
        if (me && p.new && p.new.user_id !== me.id) setPartnerRead(p.new.last_read_id);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'presence' }, (p) => {
        if (me && p.new && p.new.user_id !== me.id) { partnerSeen = p.new.last_seen_at; renderPresence(); }
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') catchUp();
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') $('status').textContent = 'جاري إعادة الاتصال…';
      });
  }
  function unsubscribe() {
    if (channel) { client().removeChannel(channel); channel = null; }
  }
  async function catchUp() {
    renderPresence();
    loadPresence();
    if (newestId == null) return;
    const { data } = await client().from('messages').select('*').gt('id', newestId).order('id', { ascending: true });
    if (data && data.length) { data.forEach(append); scrollBottom(); }
    await loadReads();
    markRead();
  }

  function dayKey(ts) { const d = new Date(ts); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  function daySep(ts) {
    const d = new Date(ts), now = new Date();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    let label;
    if (dayKey(d) === dayKey(now)) label = 'اليوم';
    else if (dayKey(d) === dayKey(y)) label = 'مبارح';
    else label = d.toLocaleDateString('ar-SY-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' });
    const el = document.createElement('div'); el.className = 'day'; el.textContent = label; return el;
  }
  function timeStr(ts) {
    return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  function append(m) {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    const d = dayKey(m.created_at);
    if (d !== lastDay) { list.appendChild(daySep(m.created_at)); lastDay = d; if (!firstDay) firstDay = d; }
    list.appendChild(bubble(m));
    if (oldestId == null || m.id < oldestId) oldestId = m.id;
    if (newestId == null || m.id > newestId) newestId = m.id;
  }

  function bubble(m) {
    const el = document.createElement('div');
    el.className = 'msg ' + (m.sender === me.id ? 'me' : 'them');
    el.dataset.id = m.id;
    if (m.kind === 'voice') el.appendChild(voiceEl(m));
    else if (m.kind === 'image') { el.classList.add('img'); el.appendChild(imageEl(m)); }
    else el.appendChild(document.createTextNode(m.body || ''));
    const t = document.createElement('span'); t.className = 't'; t.textContent = timeStr(m.created_at);
    if (m.sender === me.id) {
      const tk = document.createElement('span'); tk.className = 'ticks'; tk.textContent = '✓✓';
      t.appendChild(tk);
    }
    el.appendChild(t);
    if (m.sender === me.id) paintTicks(el);
    return el;
  }

  function isNearBottom() { return list.scrollHeight - list.scrollTop - list.clientHeight < 120; }
  function scrollBottom(instant) { requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; }); }

  // ---------- الرسائل الصوتية (تشغيل) ----------
  const blobUrls = new Map();
  let playing = null;
  const io = 'IntersectionObserver' in window ? new IntersectionObserver((ents) => {
    ents.forEach((en) => { if (en.isIntersecting) { io.unobserve(en.target); (en.target.classList.contains('photo') ? prepareImage : prepareAudio)(en.target); } });
  }, { root: list, rootMargin: '300px' }) : null;

  function fmtDur(sec) { sec = Math.max(0, Math.round(sec || 0)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }

  function voiceEl(m) {
    const w = document.createElement('div'); w.className = 'voice'; w.dataset.path = m.audio_path;
    w.innerHTML = '<button class="play">▶</button><div class="track"><div class="fill"></div></div><span class="len"></span><span class="vmic"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/></svg></span>';
    w._m = m; paintPlayed(w);
    w.querySelector('.len').textContent = fmtDur(m.duration);
    const audio = new Audio(); audio.preload = 'auto';
    w._audio = audio;
    const btn = w.querySelector('.play'), fill = w.querySelector('.fill'), len = w.querySelector('.len');
    audio.ontimeupdate = () => {
      const d = audio.duration && isFinite(audio.duration) ? audio.duration : (m.duration || 1);
      fill.style.width = Math.min(100, audio.currentTime / d * 100) + '%';
      len.textContent = fmtDur(audio.currentTime);
    };
    audio.onended = () => { btn.textContent = '▶'; fill.style.width = '0'; len.textContent = fmtDur(m.duration); playing = null; };
    audio.onpause = () => { btn.textContent = '▶'; };
    audio.onplay = () => {
      btn.textContent = '❚❚';
      if (me && m.sender !== me.id && !m.played_at) {
        m.played_at = new Date().toISOString(); paintPlayed(w);
        client().rpc('mark_played', { p_id: m.id }).then(({ error }) => { if (error) console.error(error); });
      }
    };
    btn.onclick = async () => {
      if (!audio.src) { btn.textContent = '…'; await prepareAudio(w); }
      if (!audio.src) { btn.textContent = '!'; return; }
      if (audio.paused) {
        if (playing && playing !== audio) playing.pause();
        playing = audio;
        audio.play().catch(() => { btn.textContent = '▶'; });
      } else audio.pause();
    };
    if (io) io.observe(w);
    return w;
  }

  // أخضر = لسا ما انسمعت (عند المستلم)، أزرق = انسمعت، رمادي = عند المرسل قبل ما تنسمع
  function paintPlayed(w) {
    const m = w._m, ic = w.querySelector('.vmic');
    if (!ic || !me) return;
    ic.className = 'vmic ' + (m.played_at ? 'played' : (m.sender === me.id ? 'sent' : 'new'));
  }

  function onMsgUpdate(n) {
    const el = list.querySelector('.msg[data-id="' + n.id + '"]');
    const w = el && el.querySelector('.voice');
    if (w && w._m) { w._m.played_at = n.played_at; paintPlayed(w); }
  }

  // ---------- الصور ----------
  function imageEl(m) {
    const w = document.createElement('div'); w.className = 'photo'; w.dataset.path = m.image_path;
    const img = document.createElement('img'); img.alt = '';
    w.appendChild(img);
    w.onclick = () => { if (img.src) openViewer(img.src); else prepareImage(w); };
    if (io) io.observe(w); else prepareImage(w);
    return w;
  }

  async function prepareImage(w) {
    const path = w.dataset.path, img = w.querySelector('img');
    if (img.src) return;
    let url = blobUrls.get(path);
    if (!url) {
      const { data, error } = await client().storage.from('photos').download(path);
      if (error || !data) { w.classList.add('broken'); return; }
      url = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
      blobUrls.set(path, url);
    }
    const near = isNearBottom();
    img.onload = () => { w.classList.add('ready'); if (near) scrollBottom(); };
    img.src = url;
  }

  function openViewer(src) { $('viewerImg').src = src; $('viewer').classList.remove('hidden'); }
  function closeViewer() { $('viewer').classList.add('hidden'); $('viewerImg').removeAttribute('src'); }
  $('viewer').addEventListener('click', closeViewer);

  // تصغير الصورة قبل الإرسال (أقصى ضلع 1600 بكسل، JPEG)
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => {
        const max = 1600, sc = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(im.naturalWidth * sc); c.height = Math.round(im.naturalHeight * sc);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob((b) => b ? resolve(b) : reject(new Error('encode')), 'image/jpeg', 0.82);
      };
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('load')); };
      im.src = url;
    });
  }

  async function sendImage(file) {
    if (!me || !file) return;
    const tmp = pendingBubble('📷 …');
    let blob;
    try { blob = await shrinkImage(file); } catch (e) { tmp.classList.add('failed'); tmp.querySelector('.t').textContent = 'الصورة ما انفتحت'; return; }
    const path = me.id + '/' + Date.now() + '.jpg';
    const up = await client().storage.from('photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
    if (up.error) { console.error(up.error); tmp.classList.add('failed'); tmp.querySelector('.t').textContent = 'ما انبعتت'; return; }
    blobUrls.set(path, URL.createObjectURL(blob));
    const { data, error } = await client().from('messages').insert({ kind: 'image', image_path: path }).select().single();
    if (error) { console.error(error); tmp.classList.add('failed'); tmp.querySelector('.t').textContent = 'ما انبعتت'; return; }
    tmp.remove(); append(data); scrollBottom();
  }

  $('photoBtn').addEventListener('click', () => $('photoInput').click());
  $('photoInput').addEventListener('change', (e) => {
    const files = [...(e.target.files || [])].slice(0, 10);
    e.target.value = '';
    files.reduce((p, f) => p.then(() => sendImage(f)), Promise.resolve());
  });

  async function prepareAudio(w) {
    const path = w.dataset.path;
    if (w._audio.src) return;
    let url = blobUrls.get(path);
    if (!url) {
      const { data, error } = await client().storage.from('voice').download(path);
      if (error || !data) return;
      url = URL.createObjectURL(new Blob([data], { type: mimeOf(path) }));
      blobUrls.set(path, url);
    }
    w._audio.src = url;
    w.querySelector('.play').textContent = '▶';
  }

  // ---------- إرسال نص ----------
  const text = $('text');
  function syncComposer() {
    const has = text.value.trim().length > 0;
    $('sendBtn').classList.toggle('hidden', !has);
    $('micBtn').classList.toggle('hidden', has);
    text.style.height = 'auto';
    text.style.height = Math.min(120, text.scrollHeight) + 'px';
  }
  text.addEventListener('input', syncComposer);

  $('sendBtn').addEventListener('click', async () => {
    const body = text.value.trim();
    if (!body) return;
    text.value = ''; syncComposer(); text.focus();
    const tmp = pendingBubble(body);
    const { data, error } = await client().from('messages').insert({ kind: 'text', body }).select().single();
    if (error) { tmp.classList.add('failed'); tmp.querySelector('.t').textContent = 'ما انبعتت — اضغط لتعيد'; tmp.onclick = () => { text.value = body; syncComposer(); tmp.remove(); }; return; }
    tmp.remove();
    append(data); scrollBottom();
  });

  function pendingBubble(body) {
    const el = document.createElement('div'); el.className = 'msg me pending';
    el.appendChild(document.createTextNode(body));
    const t = document.createElement('span'); t.className = 't'; t.textContent = '…'; el.appendChild(t);
    list.appendChild(el); scrollBottom();
    return el;
  }

  // ---------- تسجيل صوت (WAV يشتغل على آيفون وأندرويد) ----------
  let rec = null, recTimer = null;
  const AAC = 'audio/mp4;codecs=mp4a.40.2';
  function mimeOf(path) { return /\.m4a$/.test(path) ? 'audio/mp4' : 'audio/wav'; }

  async function startRec() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { alertStatus('التسجيل مو مدعوم'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      // إذا الجهاز بيدعم AAC (بيشتغل على آيفون وأندرويد وحجمه صغير) منستعمله، وإلا WAV
      if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(AAC)) {
        const mr = new MediaRecorder(stream, { mimeType: AAC, audioBitsPerSecond: 64000 });
        const parts = [];
        mr.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
        mr.start(1000);
        rec = { stream, mr, parts, start: Date.now() };
        startRecUi();
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC();
      await ctx.resume();
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const chunks = [];
      proc.onaudioprocess = (e) => { if (rec) chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
      src.connect(proc); proc.connect(ctx.destination);
      rec = { stream, ctx, src, proc, chunks, start: Date.now() };
      startRecUi();
    } catch (e) {
      console.error(e);
      alertStatus('لازم تسمح بالمايكروفون');
    }
  }

  function startRecUi() {
    $('composer').classList.add('hidden'); $('recBar').classList.remove('hidden');
    $('recTime').textContent = '0:00';
    recTimer = setInterval(() => {
      if (!rec) return;
      const s = (Date.now() - rec.start) / 1000;
      $('recTime').textContent = fmtDur(s);
      if (s >= MAX_REC_SEC) stopRec(true);
    }, 250);
  }

  function stopRec(send) {
    if (!rec) return;
    const r = rec; rec = null;
    clearInterval(recTimer);
    $('recBar').classList.add('hidden'); $('composer').classList.remove('hidden');
    const dur = (Date.now() - r.start) / 1000;
    const ok = send && dur >= 0.7;
    if (r.mr) {
      r.mr.onstop = () => {
        r.stream.getTracks().forEach((t) => t.stop());
        if (ok) sendVoice(new Blob(r.parts, { type: 'audio/mp4' }), dur, 'm4a');
      };
      try { r.mr.stop(); } catch (_) { r.stream.getTracks().forEach((t) => t.stop()); }
      return;
    }
    try { r.src.disconnect(); r.proc.disconnect(); } catch (_) {}
    r.stream.getTracks().forEach((t) => t.stop());
    const rate = r.ctx.sampleRate;
    r.ctx.close().catch(() => {});
    if (ok) sendVoice(encodeWav(r.chunks, rate, 16000), dur, 'wav');
  }

  function encodeWav(chunks, inRate, outRate) {
    let total = 0; chunks.forEach((c) => total += c.length);
    const pcm = new Float32Array(total);
    let off = 0; chunks.forEach((c) => { pcm.set(c, off); off += c.length; });
    // تخفيض معدل العينات لتصغير الحجم
    const ratio = inRate / outRate;
    const n = Math.floor(pcm.length / ratio);
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    ws(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio), b = Math.min(pcm.length, Math.floor((i + 1) * ratio));
      let sum = 0; for (let j = a; j < b; j++) sum += pcm[j];
      let s = b > a ? sum / (b - a) : pcm[a] || 0;
      s = Math.max(-1, Math.min(1, s));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  async function sendVoice(blob, dur, ext) {
    if (!me) return;
    const tmp = pendingBubble('🎤 ' + fmtDur(dur));
    const path = me.id + '/' + Date.now() + '.' + ext;
    const up = await client().storage.from('voice').upload(path, blob, { contentType: mimeOf(path), upsert: false });
    if (up.error) { console.error(up.error); tmp.classList.add('failed'); tmp.querySelector('.t').textContent = 'ما انبعتت'; return; }
    blobUrls.set(path, URL.createObjectURL(blob));
    const { data, error } = await client().from('messages').insert({ kind: 'voice', audio_path: path, duration: Math.round(dur * 10) / 10 }).select().single();
    if (error) { console.error(error); tmp.classList.add('failed'); tmp.querySelector('.t').textContent = 'ما انبعتت'; return; }
    tmp.remove(); append(data); scrollBottom();
  }

  function alertStatus(msg) { $('status').textContent = msg; setTimeout(() => { if ($('status').textContent === msg) renderPresence(); }, 3000); }

  $('micBtn').addEventListener('click', startRec);
  $('recCancel').addEventListener('click', () => stopRec(false));
  $('recSend').addEventListener('click', () => stopRec(true));

  // ---------- القائمة ----------
  $('menuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('menu').classList.toggle('hidden'); });
  document.addEventListener('click', () => $('menu').classList.add('hidden'));
  $('lockBtn').addEventListener('click', () => lock());
  $('logoutBtn').addEventListener('click', async () => {
    if (!confirm('أكيد بدك تطلع من هالجهاز؟')) return;
    localStorage.removeItem(BIND_KEY);
    try { await client().auth.signOut(); } catch (_) {}
    lock();
  });

  // ================= القفل التلقائي =================
  function lock() {
    stopRec(false);
    if (playing) { try { playing.pause(); } catch (_) {} playing = null; }
    unsubscribe();
    list.querySelectorAll('.voice').forEach((w) => { if (w._audio) w._audio.removeAttribute('src'); });
    resetList();
    blobUrls.forEach((u) => URL.revokeObjectURL(u)); blobUrls.clear();
    text.value = ''; syncComposer();
    $('pw').value = '';
    $('menu').classList.add('hidden');
    touchPresence(); stopPresence(); partnerSeen = null; closeViewer(); closeLog(); closeNotif();
    me = null; activeCode = null;
    cs = Calc.create(); render();
    show('calc');
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) lock(); });
  window.addEventListener('pagehide', lock);

  // ================= الإشعارات =================
  let swReg = null;
  function notifSupported() { return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window; }

  function urlB64ToUint8(b64) {
    const pad = '='.repeat((4 - b64.length % 4) % 4);
    const s = (b64 + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(s), arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  async function subscribePush() {
    if (!me || !notifSupported() || Notification.permission !== 'granted' || !CFG.VAPID_PUBLIC) return;
    const reg = swReg || await navigator.serviceWorker.ready;
    if (!reg || !reg.pushManager) return;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      try { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(CFG.VAPID_PUBLIC) }); }
      catch (e) { console.error('subscribe', e); return; }
    }
    const j = sub.toJSON();
    if (!j.keys) return;
    const { error } = await client().from('push_subs').upsert(
      { endpoint: sub.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth },
      { onConflict: 'endpoint', ignoreDuplicates: true });
    if (error) console.error('push_subs', error);
  }

  async function enableNotifications() {
    $('menu').classList.add('hidden');
    if (!notifSupported()) { alertStatus('الإشعارات مو مدعومة بهالجهاز'); return; }
    if (Notification.permission === 'denied') { alertStatus('الإشعارات مرفوضة من إعدادات الموبايل'); return; }
    let p = Notification.permission;
    if (p !== 'granted') { try { p = await Notification.requestPermission(); } catch (_) {} }
    if (p !== 'granted') { alertStatus('ما تفعّلت الإشعارات'); refreshNotifBtn(); return; }
    try {
      const reg = swReg || await navigator.serviceWorker.ready;
      const existing = reg && await reg.pushManager.getSubscription();
      if (existing) await existing.unsubscribe();
    } catch (_) {}
    await subscribePush();
    refreshNotifBtn();
    alertStatus('تفعّلت الإشعارات ✓');
  }

  function refreshNotifBtn() {
    const b = $('notifBtn');
    if (b) b.classList.toggle('hidden', !notifSupported() || Notification.permission === 'denied');
  }
  $('notifBtn').addEventListener('click', enableNotifications);

  // ================= PWA =================
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => { try { swReg = await navigator.serviceWorker.register('sw.js'); } catch (_) {} });
  }
})();
