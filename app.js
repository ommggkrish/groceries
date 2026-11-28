(() => {
  const KEY = 'grocery-entries';
  const LINK_KEY = 'grocery-sync-link';
  const PENDING_KEY = 'grocery-pending';
  const LAST_SYNC_KEY = 'grocery-last-sync';
  const $ = (id) => document.getElementById(id);

  // ---------- storage ----------
  function readJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  }
  const load = () => readJSON(KEY, []);
  const save = (list) => localStorage.setItem(KEY, JSON.stringify(list));
  const getLink = () => localStorage.getItem(LINK_KEY) || '';
  const loadPending = () => readJSON(PENDING_KEY, { add: [], del: [] });
  const savePending = (p) => localStorage.setItem(PENDING_KEY, JSON.stringify(p));

  // ---------- helpers ----------
  const fmt = (cents) => '€' + (cents / 100).toFixed(2);
  const pad = (n) => String(n).padStart(2, '0');
  const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // Monday of the week containing d
  function weekStart(d) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }
  const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

  function parseAmount(str) {
    const s = str.trim().replace(/\s/g, '').replace(',', '.');
    if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
    const cents = Math.round(parseFloat(s) * 100);
    return cents > 0 ? cents : null;
  }

  // ---------- data changes (local first, then queued for the sheet) ----------
  function addEntry(entry) {
    save([...load(), entry]);
    if (getLink()) {
      const p = loadPending();
      p.add.push(entry);
      savePending(p);
    }
    sync();
  }

  function deleteEntry(id) {
    save(load().filter((x) => x.id !== id));
    if (getLink()) {
      const p = loadPending();
      p.add = p.add.filter((x) => x.id !== id);
      if (!p.del.includes(id)) p.del.push(id);
      savePending(p);
    }
    sync();
  }

  // ---------- Google Sheet sync ----------
  let syncing = false;
  let syncAgain = false;
  let lastError = '';

  async function callSheet(link, body) {
    const res = await fetch(link, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids a CORS preflight
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    if (!Array.isArray(data.entries)) throw new Error('Unexpected reply');
    return data.entries;
  }

  // Sends queued adds/deletes, then replaces local data with what the sheet has.
  async function sync() {
    const link = getLink();
    if (!link) { renderSync(); return; }
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    renderSync();
    try {
      const sent = loadPending();
      const server = await callSheet(link, { add: sent.add, del: sent.del });

      // drop what we just sent; keep anything queued while the request was in flight
      const now = loadPending();
      const sentAdd = new Set(sent.add.map((x) => x.id));
      const sentDel = new Set(sent.del);
      now.add = now.add.filter((x) => !sentAdd.has(x.id));
      now.del = now.del.filter((id) => !sentDel.has(id));
      savePending(now);

      const del = new Set(now.del);
      const merged = server.filter((x) => !del.has(x.id));
      const ids = new Set(merged.map((x) => x.id));
      for (const x of now.add) if (!ids.has(x.id)) merged.push(x);
      save(merged);

      localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
      lastError = '';
    } catch (err) {
      lastError = navigator.onLine === false ? 'offline' : 'error';
    } finally {
      syncing = false;
    }
    if (syncAgain) { syncAgain = false; return sync(); }
    render();
  }

  function renderSync() {
    const link = getLink();
    $('sync-setup').hidden = !!link;
    $('sync-connected').hidden = !link;
    const status = $('sync-status');
    status.classList.remove('ok', 'warn');
    if (!link) {
      status.textContent = 'Not backed up. If you delete the app, your bills are lost.';
      status.classList.add('warn');
      return;
    }
    const p = loadPending();
    const waiting = p.add.length + p.del.length;
    if (syncing) {
      status.textContent = 'Syncing with Google Sheet…';
    } else if (lastError) {
      status.textContent = (lastError === 'offline' ? 'Offline' : 'Could not reach Google Sheet') +
        (waiting ? ` · ${waiting} change${waiting > 1 ? 's' : ''} will upload later` : '');
      status.classList.add('warn');
    } else {
      const t = localStorage.getItem(LAST_SYNC_KEY);
      const when = t ? new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      status.textContent = '✓ Backed up to Google Sheet' + (when ? ` · ${when}` : '');
      status.classList.add('ok');
    }
  }

  $('sync-connect').addEventListener('click', async () => {
    const input = $('sync-link');
    const link = input.value.trim();
    const err = $('sync-error');
    err.textContent = '';
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(link)) {
      err.textContent = 'That doesn\'t look like the Web app link. It should start with https://script.google.com/macros/s/ and end with /exec';
      return;
    }
    const btn = $('sync-connect');
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    try {
      // upload whatever is on the phone now; the sheet ignores bills it already has
      const local = load();
      const server = await callSheet(link, { add: local, del: [] });
      localStorage.setItem(LINK_KEY, link);
      savePending({ add: [], del: [] });
      save(server);
      localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
      lastError = '';
      input.value = '';
      render();
    } catch {
      err.textContent = 'Could not connect. Check the link and your internet, then try again.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Connect';
    }
  });

  $('sync-disconnect').addEventListener('click', () => {
    if (!confirm('Stop backing up to Google Sheet? Bills stay on this phone and in the sheet.')) return;
    localStorage.removeItem(LINK_KEY);
    localStorage.removeItem(PENDING_KEY);
    localStorage.removeItem(LAST_SYNC_KEY);
    render();
  });

  $('sync-now').addEventListener('click', () => sync());

  // ---------- tabs ----------
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.page').forEach((p) => p.classList.toggle('active', p.id === btn.dataset.page));
      if (btn.dataset.page === 'page-stats') render();
      window.scrollTo(0, 0);
    });
  });

  // ---------- add page ----------
  const amountEl = $('amount');
  const dateEl = $('date');
  const msgEl = $('msg');
  dateEl.value = isoDate(new Date());
  dateEl.max = isoDate(new Date());
  let msgTimer;

  function showMsg(text, isError) {
    msgEl.textContent = text;
    msgEl.classList.toggle('error', !!isError);
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { msgEl.textContent = ''; }, 2500);
  }

  $('add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const cents = parseAmount(amountEl.value);
    if (cents === null) { showMsg('Enter an amount like 9 or 9,50', true); return; }
    const date = dateEl.value || isoDate(new Date());
    addEntry({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), amount: cents, date });
    amountEl.value = '';
    amountEl.blur();
    dateEl.value = isoDate(new Date());
    showMsg('Saved ' + fmt(cents));
  });

  // ---------- spending page ----------
  let mode = 'week';
  $('mode-week').addEventListener('click', () => setMode('week'));
  $('mode-month').addEventListener('click', () => setMode('month'));
  function setMode(m) {
    mode = m;
    $('mode-week').classList.toggle('active', m === 'week');
    $('mode-month').classList.toggle('active', m === 'month');
    render();
  }

  function render() {
    const list = load();
    const now = new Date();
    const thisWeek = isoDate(weekStart(now));
    const thisMonth = monthKey(now);

    const byWeek = {}, byMonth = {};
    for (const e of list) {
      const d = parseISO(e.date);
      const wk = isoDate(weekStart(d));
      const mk = monthKey(d);
      byWeek[wk] = (byWeek[wk] || 0) + e.amount;
      byMonth[mk] = (byMonth[mk] || 0) + e.amount;
    }
    $('week-total').textContent = fmt(byWeek[thisWeek] || 0);
    $('month-total').textContent = fmt(byMonth[thisMonth] || 0);

    // chart: last 8 weeks or last 6 months (including empty ones)
    const bars = [];
    if (mode === 'week') {
      const start = weekStart(now);
      for (let i = 7; i >= 0; i--) {
        const d = new Date(start); d.setDate(d.getDate() - 7 * i);
        bars.push({ label: `${d.getDate()} ${MONTHS[d.getMonth()]}`, value: byWeek[isoDate(d)] || 0 });
      }
    } else {
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        bars.push({ label: MONTHS[d.getMonth()], value: byMonth[monthKey(d)] || 0 });
      }
    }
    const max = Math.max(1, ...bars.map((b) => b.value));
    const chart = $('chart');
    chart.innerHTML = '';
    for (const b of bars) {
      const col = document.createElement('div');
      col.className = 'bar-col';
      const bar = document.createElement('div');
      bar.className = 'bar' + (b.value ? '' : ' zero');
      bar.style.height = (b.value / max) * 100 + '%';
      const lbl = document.createElement('div');
      lbl.className = 'bar-label';
      lbl.textContent = b.label;
      col.append(bar, lbl);
      chart.append(col);
    }

    // period list (newest first, only periods with spending)
    const periods = $('periods');
    periods.innerHTML = '';
    const src = mode === 'week' ? byWeek : byMonth;
    Object.keys(src).sort().reverse().forEach((k) => {
      let label;
      if (mode === 'week') {
        const s = parseISO(k), e = new Date(s); e.setDate(e.getDate() + 6);
        label = k === thisWeek ? 'This week'
          : `${s.getDate()} ${MONTHS[s.getMonth()]} – ${e.getDate()} ${MONTHS[e.getMonth()]} ${e.getFullYear()}`;
      } else {
        const [y, m] = k.split('-').map(Number);
        label = k === thisMonth ? 'This month' : `${MONTHS[m - 1]} ${y}`;
      }
      const li = document.createElement('li');
      li.innerHTML = `<span></span><span class="amt"></span>`;
      li.children[0].textContent = label;
      li.children[1].textContent = fmt(src[k]);
      periods.append(li);
    });

    // recent entries (newest first)
    const entries = $('entries');
    entries.innerHTML = '';
    const sorted = [...list].sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id));
    for (const e of sorted.slice(0, 50)) {
      const d = parseISO(e.date);
      const li = document.createElement('li');
      li.innerHTML = `<span></span><span class="right"><span class="amt"></span><button class="del" type="button" aria-label="Delete">×</button></span>`;
      li.children[0].textContent = `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
      li.querySelector('.amt').textContent = fmt(e.amount);
      li.querySelector('.del').addEventListener('click', () => {
        if (confirm(`Delete ${fmt(e.amount)} from ${li.children[0].textContent}?`)) deleteEntry(e.id);
      });
      entries.append(li);
    }
    $('empty').style.display = list.length ? 'none' : 'block';
    renderSync();
  }

  // ---------- export ----------
  $('export').addEventListener('click', async () => {
    const list = load().sort((a, b) => a.date.localeCompare(b.date));
    const csv = 'date,amount_eur\n' + list.map((e) => `${e.date},${(e.amount / 100).toFixed(2)}`).join('\n');
    const file = new File([csv], 'groceries.csv', { type: 'text/csv' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Grocery backup' }); } catch {}
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = 'groceries.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  });

  // ---------- offline / background ----------
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

  render();
  sync();
})();
