/* INR Inspect – application terrain / bureau (PWA) */
'use strict';
const $ = id => document.getElementById(id);
const G = window.INRGen; let T = null;
const RATIO = 0.78, OUT_W = 1170, OUT_H = Math.round(OUT_W / RATIO);
const ICON = {"cam": "<svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M4 8h3l2-3h6l2 3h3v11H4z\"/><circle cx=\"12\" cy=\"13\" r=\"3.5\"/></svg>", "sync": "<svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M20 11a8 8 0 0 0-14.9-3.5M4 4v4h4\"/><path d=\"M4 13a8 8 0 0 0 14.9 3.5M20 20v-4h-4\"/></svg>", "doc": "<svg class=\"i\" viewBox=\"0 0 24 24\"><path d=\"M6 3h8l4 4v14H6z\"/><path d=\"M14 3v4h4M9 12h6M9 16h6\"/></svg>"};
const DEFAULT_ANOM = [
  'Accumulation de poussière au niveau du transmetteur.',
  'Accumulation de poussière au niveau de la vanne.',
  'Accumulation de soufre au niveau du manomètre.',
  'Niveau de glycérine insuffisant.',
  'Absence de manomètre.',
  'Fuite de vapeur au niveau de la bride du transmetteur.',
  'Fuite d\'air au niveau du positionneur.',
  'Afficheur éteint.',
  'Presse-étoupe desserré.',
  'Vitre du coffret cassée.',
  'Analyseur hors service.'
].join('\n');

/* ================= Stockage (IndexedDB) ================= */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('inr-inspect', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        const s = d.createObjectStore('entries', { keyPath: 'id' }); s.createIndex('date', 'date');
        d.createObjectStore('kv');
      };
      r.onsuccess = () => { DB.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = DB.db.transaction(store, mode), s = t.objectStore(store); let out;
      const q = fn(s); if (q) q.onsuccess = () => { out = q.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error);
    });
  },
  get: (k) => DB.tx('kv', 'readonly', s => s.get(k)),
  set: (k, v) => DB.tx('kv', 'readwrite', s => s.put(v, k)),
  entry: (id) => DB.tx('entries', 'readonly', s => s.get(id)),
  put: (e) => DB.tx('entries', 'readwrite', s => s.put(e)),
  del: (id) => DB.tx('entries', 'readwrite', s => s.delete(id)),
  byDate: (d) => DB.tx('entries', 'readonly', s => s.index('date').getAll(d)),
  all: () => DB.tx('entries', 'readonly', s => s.getAll())
};

/* ================= État ================= */
const S = { plan: null, planXlsx: null, planName: '', settings: {}, cur: null, crop: null };
const DEFAULT_CLIENT_ID = '873334398409-dk3mra0pqieve0020dpmd6iflt1okaj3.apps.googleusercontent.com';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fr = iso => iso.split('-').reverse().join('/');
function toast(msg, ms = 2600) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', ms); }
const planRows = date => (S.plan ? S.plan.rows.filter(r => r.date === date) : []);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ================= Google Drive ================= */
const Drive = {
  token: null, exp: 0, folder: null, gisLoaded: false,
  get ready() { return this.token && Date.now() < this.exp - 60000; },
  loadGis() {
    if (this.gisLoaded) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client';
      s.onload = () => { this.gisLoaded = true; res(); }; s.onerror = () => rej(new Error('Google indisponible (hors ligne ?)'));
      document.head.appendChild(s);
    });
  },
  redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); },
  async connect(interactive = true) {
    const cid = (S.settings.clientId || '').trim();
    if (!cid) throw new Error('Renseignez le Client ID Google dans Réglages.');
    if (!interactive) throw new Error('Connexion Google nécessaire');
    const st = uid(); sessionStorage.setItem('oauthState', st);
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: cid, redirect_uri: this.redirectUri(), response_type: 'token', scope: 'https://www.googleapis.com/auth/drive.file', include_granted_scopes: 'true', state: st, prompt: 'select_account' });
    return new Promise(() => { });
  },
  async restore() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get('access_token')) {
      this.token = h.get('access_token'); this.exp = Date.now() + (+h.get('expires_in') || 3600) * 1000;
      await DB.set('tok', { t: this.token, exp: this.exp });
      history.replaceState(null, '', location.pathname); return true;
    }
    if (h.get('error')) { history.replaceState(null, '', location.pathname); toast('Google : ' + h.get('error'), 4500); }
    const k = await DB.get('tok'); if (k && Date.now() < k.exp - 60000) { this.token = k.t; this.exp = k.exp; }
    return false;
  },
  async connectPopup() {
    const cid = (S.settings.clientId || '').trim();
    await this.loadGis();
    return new Promise((res, rej) => {
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: cid, scope: 'https://www.googleapis.com/auth/drive.file',
        callback: r => {
          if (r.error) return rej(new Error(r.error));
          this.token = r.access_token; this.exp = Date.now() + (r.expires_in || 3600) * 1000;
          DB.set('driveOK', true); UI.netDot(); res();
        },
        error_callback: e => rej(new Error(e.message || e.type || 'Connexion refusée'))
      });
      tc.requestAccessToken({ prompt: interactive ? '' : 'none' });
    });
  },
  async ensure() { if (!this.ready) { toast('Connexion à Google…'); await this.connect(true); } },
  async api(path, opt = {}) {
    await this.ensure();
    const r = await fetch('https://www.googleapis.com' + path, Object.assign({}, opt, { headers: Object.assign({ Authorization: 'Bearer ' + this.token }, opt.headers || {}) }));
    if (r.status === 401) { this.token = null; DB.set('tok', null); throw new Error('Session Google expirée, relancez la synchro.'); }
    if (!r.ok) throw new Error('Drive ' + r.status + ' : ' + (await r.text()).slice(0, 160));
    return r;
  },
  async getFolder() {
    if (this.folder) return this.folder;
    const q = encodeURIComponent("name='INR_Inspect' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    const j = await (await this.api('/drive/v3/files?q=' + q + '&fields=files(id)&spaces=drive')).json();
    if (j.files.length) return (this.folder = j.files[0].id);
    const c = await (await this.api('/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'INR_Inspect', mimeType: 'application/vnd.google-apps.folder' }) })).json();
    return (this.folder = c.id);
  },
  multipart(meta, blob, mime) {
    const b = 'inr' + uid();
    return { body: new Blob(['--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n', blob, '\r\n--' + b + '--'], { type: 'multipart/related; boundary=' + b }), type: 'multipart/related; boundary=' + b };
  },
  async upload(meta, blob, mime, fileId) {
    const mp = this.multipart(meta, blob, mime);
    const path = fileId ? '/upload/drive/v3/files/' + fileId + '?uploadType=multipart&fields=id' : '/upload/drive/v3/files?uploadType=multipart&fields=id';
    return (await this.api(path, { method: fileId ? 'PATCH' : 'POST', headers: { 'Content-Type': mp.type }, body: mp.body })).json();
  },
  async list(query) {
    const f = await this.getFolder(); let out = [], tok = '';
    do {
      const q = encodeURIComponent("'" + f + "' in parents and trashed=false" + (query ? ' and ' + query : ''));
      const j = await (await this.api('/drive/v3/files?q=' + q + '&fields=nextPageToken,files(id,name,description,properties,modifiedTime)&pageSize=200' + (tok ? '&pageToken=' + tok : ''))).json();
      out = out.concat(j.files); tok = j.nextPageToken;
    } while (tok);
    return out;
  },
  async download(id) { return (await this.api('/drive/v3/files/' + id + '?alt=media')).blob(); },
  async remove(id) { try { await this.api('/drive/v3/files/' + id, { method: 'DELETE' }); } catch (e) { if (!/404/.test(e.message)) throw e; } }
};

const Sync = {
  busy: false,
  async push() {
    const f = await Drive.getFolder();
    const all = await DB.all();
    for (const e of all.filter(x => x.dirty)) {
      const meta = { name: e.date + '_' + (e.tagInput || e.ot || e.id).replace(/[^\w-]+/g, '_') + '.jpg', description: JSON.stringify({ tag: e.tagInput, ot: e.ot || '', obs: e.obs || '', nok: !!e.nok, at: e.createdAt }), properties: { kind: 'entry', date: e.date, entryId: e.id } };
      if (!e.driveId) meta.parents = [f];
      const r = await Drive.upload(meta, e.photo || new Blob([]), 'image/jpeg', e.driveId);
      e.driveId = r.id || e.driveId; e.dirty = false; await DB.put(e);
    }
    const tomb = (await DB.get('tomb')) || [];
    for (const id of tomb) await Drive.remove(id);
    await DB.set('tomb', []);
  },
  async pull(date) {
    const files = await Drive.list("properties has { key='kind' and value='entry' } and properties has { key='date' and value='" + date + "' }");
    const local = await DB.byDate(date); const byId = new Map(local.map(e => [e.id, e]));
    let n = 0;
    for (const f of files) {
      const id = f.properties.entryId; const ex = byId.get(id);
      let meta = {}; try { meta = JSON.parse(f.description || '{}'); } catch (_) { }
      if (ex && ex.dirty) continue;
      if (ex && ex.remoteTime === f.modifiedTime) continue;
      const photo = await Drive.download(f.id);
      await DB.put({ id, date, ot: meta.ot || '', tagInput: meta.tag || '', obs: meta.obs || '', nok: !!meta.nok, createdAt: meta.at || Date.now(), photo, driveId: f.id, dirty: false, remoteTime: f.modifiedTime });
      n++;
    }
    // supprimées ailleurs
    const ids = new Set(files.map(f => f.properties.entryId));
    for (const e of local) if (e.driveId && !e.dirty && !ids.has(e.id)) await DB.del(e.id);
    return n;
  },
  async planRemote() { const l = await Drive.list("properties has { key='kind' and value='plan' }"); return l[0] || null; },
  async syncPlan() {
    const rem = await this.planRemote();
    let remAt = 0, j = null;
    if (rem) { j = JSON.parse(await (await Drive.download(rem.id)).text()); remAt = j.at || 0; }
    const locAt = (S.plan && S.plan.at) || 0;
    if (j && remAt > locAt) {
      S.plan = { week: j.week, rows: j.rows, at: j.at }; S.planName = j.name || S.planName;
      S.planXlsx = j.xlsx ? Uint8Array.from(atob(j.xlsx), c => c.charCodeAt(0)).buffer : S.planXlsx;
      await DB.set('plan', S.plan); await DB.set('planName', S.planName); if (S.planXlsx) await DB.set('planXlsx', S.planXlsx);
      toast('Plan de charge reçu depuis Drive');
    } else if (S.plan && locAt > remAt) {
      let b64 = null;
      if (S.planXlsx) { const u = new Uint8Array(S.planXlsx); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); b64 = btoa(s); }
      const blob = new Blob([JSON.stringify({ week: S.plan.week, rows: S.plan.rows, name: S.planName, at: locAt, xlsx: b64 })], { type: 'application/json' });
      await Drive.upload(rem ? { name: 'plan_de_charge.json' } : { name: 'plan_de_charge.json', parents: [await Drive.getFolder()], properties: { kind: 'plan' } }, blob, 'application/json', rem && rem.id);
    }
  },
  async pushTemplates() {
    if (!T || (await DB.get('tplPushed'))) return;
    const old = await Drive.list("properties has { key='kind' and value='templates' }");
    const blob = new Blob([JSON.stringify(T)], { type: 'application/json' });
    await Drive.upload(old[0] ? { name: 'INR_templates.json' } : { name: 'INR_templates.json', parents: [await Drive.getFolder()], properties: { kind: 'templates' } }, blob, 'application/json', old[0] && old[0].id);
    await DB.set('tplPushed', true);
  },
  async pullTemplates() {
    if (T) return;
    const old = await Drive.list("properties has { key='kind' and value='templates' }");
    if (!old[0]) return;
    const j = JSON.parse(await (await Drive.download(old[0].id)).text());
    if (j.report && j.checklists) { T = j; await DB.set('templates', j); toast('Modèles reçus depuis Drive'); }
  },
  async run(date, quiet) {
    if (this.busy) return; this.busy = true; $('syncBtn').querySelector('span').textContent = 'Synchronisation…';
    try {
      await Drive.ensure();
      await this.push();
      await this.syncPlan();
      if (T) await this.pushTemplates(); else await this.pullTemplates();
      const n = await this.pull(date || UI.curDate());
      if (!quiet) toast('Synchronisé' + (n ? ' – ' + n + ' inspection(s) reçue(s)' : ''));
      UI.refresh();
    } catch (e) { if (!quiet) toast(e.message, 4500); console.warn(e); }
    finally { this.busy = false; $('syncBtn').querySelector('span').textContent = 'Synchroniser'; UI.netDot(); }
  }
};

/* ================= Recadrage photo ================= */
const Crop = {
  img: null, s: 1, cx: 0, cy: 0, ptrs: new Map(), last: null,
  async load(file) {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (_) { bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
    // limite la taille de travail
    const max = 2600, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    this.img = c; this.fit(); this.show();
  },
  show() { $('cPick').classList.add('hide'); $('cropWrap').classList.remove('hide'); this.size(); this.draw(); },
  hide() { $('cPick').classList.remove('hide'); $('cropWrap').classList.add('hide'); this.img = null; },
  size() { const cv = $('cropCanvas'), w = cv.clientWidth || 360, dpr = window.devicePixelRatio || 1; cv.width = Math.round(w * dpr); cv.height = Math.round(w / RATIO * dpr); },
  minS() { const cv = $('cropCanvas'); return Math.max(cv.width / this.img.width, cv.height / this.img.height); },
  fit() { this.size(); this.s = this.minS(); this.cx = this.img.width / 2; this.cy = this.img.height / 2; },
  clamp() {
    const cv = $('cropCanvas'); this.s = Math.max(this.s, this.minS());
    const hw = cv.width / 2 / this.s, hh = cv.height / 2 / this.s;
    this.cx = Math.min(Math.max(this.cx, hw), this.img.width - hw); this.cy = Math.min(Math.max(this.cy, hh), this.img.height - hh);
  },
  draw(ctx, W, H) {
    if (!this.img) return;
    const cv = $('cropCanvas'); const k = W ? W / cv.width : 1;
    ctx = ctx || cv.getContext('2d'); W = W || cv.width; H = H || cv.height;
    this.clamp(); const s = this.s * k;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(this.img, W / 2 - this.cx * s, H / 2 - this.cy * s, this.img.width * s, this.img.height * s);
  },
  zoom(f) { this.s *= f; this.draw(); },
  rotate() {
    const c = document.createElement('canvas'); c.width = this.img.height; c.height = this.img.width;
    const x = c.getContext('2d'); x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(this.img, 0, 0);
    this.img = c; this.fit(); this.draw();
  },
  export() {
    const c = document.createElement('canvas'); c.width = OUT_W; c.height = OUT_H;
    this.draw(c.getContext('2d'), OUT_W, OUT_H);
    return new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
  },
  bind() {
    const cv = $('cropCanvas');
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); this.last = null; });
    const end = e => { this.ptrs.delete(e.pointerId); this.last = null; };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointermove', e => {
      if (!this.ptrs.has(e.pointerId) || !this.img) return;
      const dpr = cv.width / cv.clientWidth;
      const prev = this.ptrs.get(e.pointerId); this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.ptrs.size === 1) { this.cx -= (e.clientX - prev.x) * dpr / this.s; this.cy -= (e.clientY - prev.y) * dpr / this.s; }
      else if (this.ptrs.size === 2) {
        const [a, b] = [...this.ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (this.last) this.s *= d / this.last; this.last = d;
      }
      this.draw();
    });
    cv.addEventListener('wheel', e => { e.preventDefault(); this.zoom(e.deltaY < 0 ? 1.08 : 1 / 1.08); }, { passive: false });
    $('zIn').onclick = () => this.zoom(1.15); $('zOut').onclick = () => this.zoom(1 / 1.15);
    $('zRot').onclick = () => this.rotate(); $('zFit').onclick = () => { this.fit(); this.draw(); };
    $('zNew').onclick = () => { this.hide(); S.cur.photoChanged = true; UI.step(1); };
    window.addEventListener('resize', () => { if (this.img) { const os = this.s / this.minS(); this.size(); this.s = this.minS() * os; this.draw(); } });
  }
};

/* ================= Interface ================= */
const UI = {
  view: 'terrain',
  curDate() { return this.view === 'rapport' ? $('rDate').value : $('tDate').value; },
  go(v) {
    this.view = v;
    document.querySelectorAll('main > section').forEach(s => s.classList.toggle('hide', s.id !== 'v-' + v));
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('act', b.dataset.v === v));
    this.refresh();
  },
  netDot() { $('netDot').classList.toggle('on', Drive.ready); $('sDriveState').textContent = Drive.ready ? 'Connecté' : 'Non connecté'; },
  refresh() { if (this.view === 'terrain') this.terrain(); else if (this.view === 'rapport') this.rapport(); else this.reglages(); },
  urls: [],
  thumb(blob) { const u = URL.createObjectURL(blob); this.urls.push(u); return u; },
  freeUrls() { this.urls.forEach(u => URL.revokeObjectURL(u)); this.urls = []; },

  async terrain() {
    this.freeUrls();
    const date = $('tDate').value, rows = planRows(date), entries = await DB.byDate(date);
    $('tNoPlan').classList.toggle('hide', !!(S.plan && S.plan.rows.length));
    const byOt = new Map(entries.filter(e => e.ot).map(e => [e.ot, e]));
    let html = '';
    for (const r of rows) {
      const e = byOt.get(r.ot);
      const st = e ? (e.nok ? '<span class="chip nok">NOK</span>' : '<span class="chip ok">OK</span>') + (e.dirty ? ' <span class="chip sync">à sync</span>' : '') : '<span class="chip todo">À faire</span>';
      html += '<div class="it" data-ot="' + esc(r.ot) + '"><div class="th" ' + (e && e.photo ? 'style="background-image:url(' + this.thumb(e.photo) + ')"' : '') + '></div><div class="grow"><div class="t1">' + esc(r.tag) + '</div><div class="t2">' + esc(r.desig) + ' · OT ' + esc(r.ot) + '</div></div>' + st + (e ? '' : '<span class="cam">' + ICON.cam + '</span>') + '</div>';
    }
    for (const e of entries.filter(e => !e.ot || !rows.some(r => r.ot === e.ot))) {
      html += '<div class="it" data-id="' + esc(e.id) + '"><div class="th" style="background-image:url(' + (e.photo ? this.thumb(e.photo) : '') + ')"></div><div class="grow"><div class="t1">' + esc(e.tagInput || '(sans tag)') + '</div><div class="t2">Hors liste · ' + esc((e.obs || 'Etat normal').slice(0, 60)) + '</div></div>' + (e.nok ? '<span class="chip nok">NOK</span>' : '<span class="chip ok">OK</span>') + (e.dirty ? ' <span class="chip sync">à sync</span>' : '') + '</div>';
    }
    $('tList').innerHTML = html || '<p class="muted" style="text-align:center">Rien de planifié ce jour.</p>';
    const done = rows.filter(r => byOt.has(r.ot)).length;
    $('tStats').textContent = rows.length ? done + ' / ' + rows.length + ' réalisés' + (entries.length > done ? ' · +' + (entries.length - done) + ' hors liste' : '') : entries.length + ' inspection(s)';
    $('tProg').style.width = rows.length ? (100 * done / rows.length) + '%' : '0';
    $('tList').querySelectorAll('.it').forEach(el => el.onclick = () => {
      if (el.dataset.ot) { const r = rows.find(x => x.ot === el.dataset.ot); const ex = byOt.get(r.ot) || null; this.openCap(ex, r); if (!ex) $('cCam').click(); }
      else DB.entry(el.dataset.id).then(e => this.openCap(e, null));
    });
  },

  openCap(entry, row) {
    const date = $('tDate').value;
    S.cur = entry ? Object.assign({}, entry) : { id: uid(), date, ot: row ? row.ot : '', tagInput: row ? row.tag : '', obs: '', nok: false, createdAt: Date.now() };
    S.cur.row = row || (S.cur.ot && planRows(S.cur.date).find(r => r.ot === S.cur.ot)) || null;
    S.cur.photoChanged = !entry;
    const r = S.cur.row;
    $('cTagBox').classList.toggle('hide', !!r);
    $('cEquip').classList.toggle('hide', !r);
    if (r) $('cEquip').innerHTML = '<div class="t1" style="font-weight:700;color:var(--navy)">' + esc(r.tag) + '</div><div class="muted">' + esc(r.desig) + ' · OT ' + esc(r.ot) + '</div>';
    $('cTag').value = r ? '' : (S.cur.tagInput || '');
    $('cPlanSel').innerHTML = '<option value="">— choisir —</option>' + planRows(S.cur.date).map(x => '<option value="' + esc(x.ot) + '"' + (x.ot === S.cur.ot ? ' selected' : '') + '>' + esc(x.tag) + ' · ' + esc(x.desig) + '</option>').join('');
    $('tagList').innerHTML = planRows(S.cur.date).map(x => '<option value="' + esc(x.tag) + '">').join('');
    $('cObs').value = S.cur.obs || '';
    this.setNok(!!S.cur.nok);
    $('cDel').classList.toggle('hide', !entry);
    $('cTitle').textContent = r ? r.tag : 'Équipement hors liste';
    this.step(entry && entry.photo ? 2 : 1);
    $('cChips').innerHTML = (S.settings.anom || DEFAULT_ANOM).split('\n').map(s => s.trim()).filter(Boolean).map(s => '<button>' + esc(s) + '</button>').join('');
    $('cChips').querySelectorAll('button').forEach(b => b.onclick = () => { $('cObs').value = b.textContent; });
    $('cap').classList.add('open');
    if (entry && entry.photo) { Crop.load(entry.photo).then(() => { S.cur.photoChanged = false; }); } else Crop.hide();
  },
  step(n) {
    S.cur.step = n;
    $('st1').classList.toggle('on', n === 1); $('st2').classList.toggle('on', n >= 2);
    $('cStep2').classList.toggle('hide', n < 2);
    $('cValPhoto').classList.toggle('hide', n >= 2);
    $('cSave').classList.toggle('hide', !(n >= 2 && S.cur.nok));
    if (n >= 2) setTimeout(() => $('cStep2').scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  },
  setNok(v) { S.cur.nok = v; $('cOK').className = (v || S.cur.step < 2) ? '' : 'okOn'; $('cNOK').className = v ? 'nokOn' : ''; $('cObsBox').classList.toggle('hide', !v); $('cSave').classList.toggle('hide', !(S.cur.step >= 2 && v)); },
  closeCap() { $('cap').classList.remove('open'); Crop.hide(); S.cur = null; },
  async saveCap() {
    const c = S.cur;
    if (!Crop.img) return toast('Prenez une photo.');
    const selOt = $('cPlanSel').value, freeTag = $('cTag').value.trim();
    if (selOt) { const pr = planRows(c.date).find(x => x.ot === selOt); c.ot = selOt; c.tagInput = pr ? pr.tag : c.tagInput; }
    else if (freeTag) { c.tagInput = freeTag; const m = G.matchTag(freeTag, planRows(c.date)); c.ot = m && m.sure ? m.row.ot : ''; }
    else if (!c.row) return toast("Choisissez l'équipement ou saisissez le tag.");
    c.obs = c.nok ? $('cObs').value.trim() : '';
    if (c.nok && !c.obs) return toast("Décrivez l'anomalie.");
    c.photo = await Crop.export();
    c.dirty = true; c.updatedAt = Date.now();
    const e = Object.assign({}, c); delete e.row; delete e.photoChanged;
    await DB.put(e);
    this.closeCap(); this.refresh(); toast('Enregistré');
    if (Drive.ready && navigator.onLine) Sync.run(e.date, true);
  },
  async delCap() {
    if (!confirm('Supprimer cette inspection ?')) return;
    const c = S.cur;
    if (c.driveId) { const t = (await DB.get('tomb')) || []; t.push(c.driveId); await DB.set('tomb', t); }
    await DB.del(c.id); this.closeCap(); this.refresh();
  },

  /* ---------- Rapport (PC) ---------- */
  rev: [],
  async rapport() {
    this.freeUrls();
    const date = $('rDate').value, rows = planRows(date);
    const entries = (await DB.byDate(date)).sort((a, b) => a.createdAt - b.createdAt);
    $('rInfo').textContent = S.plan ? (S.plan.week || 'Plan chargé') + ' · ' + rows.length + ' OT planifiés le ' + fr(date) + (S.planXlsx ? '' : ' · Fichier Excel du plan absent sur cet appareil (importez-le dans Réglages)') : 'Importez le plan de charge dans Réglages.';
    this.rev = entries.map(e => {
      let r = e.ot ? rows.find(x => x.ot === e.ot) : null, sure = !!r;
      if (!r) { const m = G.matchTag(e.tagInput, rows); if (m) { r = m.row; sure = m.sure; } }
      const desig = r ? r.desig : '';
      const ti = String(e.tagInput || '').toUpperCase().replace(/\s+/g, ' ').trim();
      const lm = ti.match(/^(10\d[A-Z])\s*(.*)$/) || ti.match(/^([UED])\s*(.*)$/);
      const ligne = lm ? (lm[1].length === 1 ? '101' + lm[1] : lm[1]) : '101U';
      const core = lm ? lm[2] : ti;
      return { e, ot: r ? r.ot : '', sure, include: !!r && sure, extra: false, xDesig: '', xTag: ligne + ' ' + core.replace(/\//g, '_'), xLigne: ligne, type: r ? G.checklistType(r.desig, r.tag) : '', obs: e.obs || '', nok: !!e.nok };
    });
    // doublons : un seul par OT
    const seen = new Set(); this.rev.forEach(v => { if (v.ot && seen.has(v.ot)) v.include = false; if (v.ot) seen.add(v.ot); });
    this.drawRev(rows);
  },
  drawRev(rows) {
    const opts = (ot, ex) => '<option value="">— Exclure du rapport —</option><option value="__extra"' + (ex ? ' selected' : '') + '>Hors plan : rapport Word seulement</option>' + rows.map(r => '<option value="' + esc(r.ot) + '"' + (r.ot === ot ? ' selected' : '') + '>' + esc(r.tag) + ' · ' + esc(r.desig) + '</option>').join('');
    const typeOpts = t => G.CL_TYPES.map(x => '<option' + (x === t ? ' selected' : '') + '>' + x + '</option>').join('');
    $('rBody').innerHTML = this.rev.map((v, i) => '<tr class="' + (v.extra ? '' : (!v.ot ? 'excl' : (!v.sure ? 'warn' : ''))) + '" data-i="' + i + '">' +
      '<td><img src="' + (v.e.photo ? this.thumb(v.e.photo) : '') + '"></td>' +
      '<td>' + esc(v.e.tagInput || '') + (!v.ot ? '<br><span class="chip nok">hors plan</span>' : (!v.sure ? '<br><span class="chip todo">à vérifier</span>' : '')) + '</td>' +
      '<td><select class="sOt">' + opts(v.include ? v.ot : '', v.extra) + '</select>' + (!v.include && !v.extra && v.ot ? '<div class="muted">Suggestion : ' + esc((rows.find(r => r.ot === v.ot) || {}).tag || '') + '</div>' : '') +
      (v.extra ? '<input class="xD" placeholder="Désignation" value="' + esc(v.xDesig) + '" style="margin-top:4px"><input class="xT" placeholder="Tag (ex : 101U LIT209)" value="' + esc(v.xTag) + '" style="margin-top:4px"><input class="xL" placeholder="Ligne" value="' + esc(v.xLigne) + '" style="margin-top:4px">' : '') + '</td>' +
      '<td class="hm"><select class="sTy">' + typeOpts(v.type) + '</select></td>' +
      '<td><label class="muted"><input type="checkbox" class="sNok" style="width:auto"' + (v.nok ? ' checked' : '') + '> Anomalie</label><input class="sObs" value="' + esc(v.obs) + '" placeholder="Etat normal"></td></tr>').join('') ||
      '<tr><td colspan="5" class="muted">Aucune inspection pour ce jour. Utilisez « Récupérer depuis Drive ».</td></tr>';
    $('rBody').querySelectorAll('tr[data-i]').forEach(tr => {
      const v = this.rev[+tr.dataset.i];
      tr.querySelector('.sOt').onchange = ev => { const val = ev.target.value; v.extra = val === '__extra'; v.ot = v.extra ? '' : val; v.include = !!v.ot; v.sure = true; const r = rows.find(x => x.ot === v.ot); if (r) v.type = G.checklistType(r.desig, r.tag); this.drawRev(rows); };
      const xd = tr.querySelector('.xD'); if (xd) { xd.oninput = ev => { v.xDesig = ev.target.value; }; tr.querySelector('.xT').oninput = ev => { v.xTag = ev.target.value; }; tr.querySelector('.xL').oninput = ev => { v.xLigne = ev.target.value; }; }
      tr.querySelector('.sTy').onchange = ev => { v.type = ev.target.value; };
      tr.querySelector('.sObs').oninput = ev => { v.obs = ev.target.value; };
      tr.querySelector('.sNok').onchange = ev => { v.nok = ev.target.checked; };
    });
    const used = new Set(this.rev.filter(v => v.include).map(v => v.ot));
    const miss = rows.filter(r => !used.has(r.ot));
    $('rMissing').textContent = miss.length ? 'Sans photo : ' + miss.map(r => r.tag).join(', ') + ($('rOptBlank').checked ? ' : ajoutés avec cadre photo vide.' : ' : restent « Planifié ».') : (rows.length ? 'Tous les OT du jour sont couverts.' : '');
  },
  async generate() {
    const date = $('rDate').value, dateFr = fr(date), rows = planRows(date);
    if (!T) return toast('Importez d\'abord INR_templates.json dans Réglages.', 4500);
    const sel = this.rev.filter(v => (v.include && v.ot) || v.extra);
    const blanks = $('rOptBlank').checked ? rows.filter(r => !sel.some(v => v.ot === r.ot)) : [];
    if (!sel.length && !blanks.length) return toast('Aucune inspection retenue.');
    if (sel.some(v => v.extra && (!v.xTag.trim() || !v.xDesig.trim()))) return toast('Complétez désignation et tag des équipements hors plan.', 4000);
    const insp = S.settings.insp || 'BELAMRI Abderrahim';
    $('rGen').disabled = true; $('rOut').textContent = 'Génération…';
    try {
      const items = [];
      for (const v of sel) {
        if (v.extra) { items.push({ r: null, v, desig: v.xDesig.trim().toUpperCase(), tag: v.xTag.trim().toUpperCase(), ligne: v.xLigne.trim().toUpperCase(), obs: v.nok ? v.obs : '', nok: v.nok && !!v.obs.trim(), jpeg: await v.e.photo.arrayBuffer() }); continue; }
        const r = rows.find(x => x.ot === v.ot);
        items.push({ r, v, desig: r.desig, tag: r.tag, ligne: r.ligne, obs: v.nok ? v.obs : '', nok: v.nok && !!v.obs.trim(), jpeg: await v.e.photo.arrayBuffer() });
      }
      if (blanks.length) { const bj = await blankJpeg(); for (const r of blanks) items.push({ r, v: { type: G.checklistType(r.desig, r.tag) }, desig: r.desig, tag: r.tag, ligne: r.ligne, obs: '', nok: false, jpeg: bj, blank: true }); }
      const planItems = items.filter(it => it.r);
      const tag = dateFr.replace(/\//g, '-'); const out = []; Files.reset();
      if ($('rOptRP').checked) { const b = await G.buildReport(T, JSZip, dateFr, items); save(b, 'Rapport_journalier_INR_' + tag + '.docx'); out.push('Rapport'); }
      if ($('rOptXL').checked) {
        if (!S.planXlsx) toast('Fichier Excel du plan absent sur cet appareil : plan non mis à jour.', 4500);
        else {
          const b = await G.updatePlan(JSZip, S.planXlsx, planItems.map(it => ({ row: it.r.row, dayCol: it.r.dayCol, obs: it.obs, nok: it.nok })));
          S.planXlsx = await b.arrayBuffer(); await DB.set('planXlsx', S.planXlsx);
          S.plan.at = Date.now(); await DB.set('plan', S.plan);
          if (Drive.ready) Sync.syncPlan().catch(() => { });
          save(b, S.planName || 'Plan_de_charge.xlsx'); out.push('Plan de charge');
        }
      }
      if ($('rOptCL').checked) {
        const z = new JSZip();
        for (const it of planItems) {
          const c = await G.buildChecklist(T, JSZip, { type: it.v.type, tag: it.tag, ot: it.r.ot, insp, dateFr, obs: it.obs, nok: it.nok });
          z.file('CL_' + it.tag.replace(/[^\w-]+/g, '_') + '_' + tag + '.docx', c.data);
        }
        save(await z.generateAsync({ type: 'blob' }), 'Check-lists_INR_' + tag + '.zip'); out.push(planItems.length + ' check-lists');
      }
      $('rOut').textContent = 'Généré : ' + out.join(' · ') + ' (' + items.length + ' équipements dont ' + blanks.length + ' sans photo)';
      Files.render();
    } catch (e) { console.error(e); $('rOut').textContent = 'Erreur : ' + e.message; }
    finally { $('rGen').disabled = false; }
  },

  /* ---------- Réglages ---------- */
  async reglages() {
    $('sClient').value = S.settings.clientId || ''; $('sInsp').value = S.settings.insp || 'BELAMRI Abderrahim'; $('sAnom').value = S.settings.anom || DEFAULT_ANOM;
    $('sPlanInfo').textContent = S.plan ? (S.planName || 'Plan') + ' · ' + (S.plan.week || '') + ' · ' + S.plan.rows.length + ' OT' + (S.planXlsx ? '' : ' (reçu via Drive, sans fichier Excel)') : 'Aucun plan importé.';
    $('sPlanDl').classList.toggle('hide', !S.planXlsx);
    $('sTplInfo').textContent = T ? 'Modèles chargés (' + Object.keys(T.checklists).length + ' check-lists)' : 'Aucun modèle importé (nécessaire uniquement sur le PC qui génère les documents).';
    const all = await DB.all(); const size = all.reduce((a, e) => a + (e.photo ? e.photo.size : 0), 0);
    $('sStore').textContent = all.length + ' inspection(s) stockée(s) · ' + (size / 1048576).toFixed(1) + ' Mo';
    this.netDot();
  },
  async importPlan(file) {
    try {
      const buf = await file.arrayBuffer();
      const p = G.parsePlan(XLSX, buf); p.at = Date.now();
      if (!p.rows.length) throw new Error('Aucun OT trouvé.');
      S.plan = p; S.planXlsx = buf; S.planName = file.name;
      await DB.set('plan', p); await DB.set('planXlsx', buf); await DB.set('planName', file.name);
      toast('Plan importé : ' + p.rows.length + ' OT');
      const dates = [...new Set(p.rows.map(r => r.date))].sort();
      const t = todayISO(); const d = dates.includes(t) ? t : dates[0];
      $('tDate').value = $('rDate').value = d;
      this.refresh();
      if (Drive.ready) Sync.syncPlan().catch(e => toast(e.message));
    } catch (e) { toast('Import impossible : ' + e.message, 4500); }
  }
};

async function blankJpeg() {
  const c = document.createElement('canvas'); c.width = OUT_W; c.height = OUT_H; const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, OUT_W, OUT_H); x.strokeStyle = '#D0D3DA'; x.lineWidth = 6; x.strokeRect(3, 3, OUT_W - 6, OUT_H - 6);
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92)); return b.arrayBuffer();
}
const Files = {
  list: [],
  reset() { this.list = []; $('rFiles').innerHTML = ''; },
  add(blob, name) { this.list.push(new File([blob], name, { type: blob.type || 'application/octet-stream' })); },
  render() {
    const canShare = navigator.canShare && navigator.canShare({ files: this.list });
    $('rFiles').innerHTML = (canShare ? '<button class="btn" id="fShare">Partager les fichiers</button>' : '') +
      this.list.map((f, i) => '<button class="btn sec" data-f="' + i + '">' + esc(f.name) + '</button>').join('');
    $('rFiles').querySelectorAll('[data-f]').forEach(b => b.onclick = () => download(this.list[+b.dataset.f], this.list[+b.dataset.f].name));
    const s = $('fShare'); if (s) s.onclick = () => navigator.share({ files: this.list, title: 'Rapport INR' }).catch(() => { });
  }
};
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function save(blob, name) { Files.add(blob, name); if (!isIOS) download(blob, name); }
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

/* ================= Démarrage ================= */
(async function init() {
  await DB.open();
  S.settings = (await DB.get('settings')) || {};
  if (!S.settings.clientId) S.settings.clientId = DEFAULT_CLIENT_ID;
  T = (await DB.get('templates')) || null;
  S.plan = (await DB.get('plan')) || null; S.planXlsx = (await DB.get('planXlsx')) || null; S.planName = (await DB.get('planName')) || '';
  $('tDate').value = $('rDate').value = todayISO();
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => UI.go(b.dataset.v));
  $('tDate').onchange = () => UI.refresh(); $('rDate').onchange = () => UI.refresh();
  $('tFree').onclick = () => UI.openCap(null, null);
  $('tMulti').onchange = async ev => {
    const files = [...ev.target.files]; ev.target.value = ''; if (!files.length) return;
    const date = $('tDate').value; let n = 0; toast('Import de ' + files.length + ' photo(s)…', 8000);
    for (const f of files) {
      try {
        await Crop.load(f); const photo = await Crop.export(); Crop.hide();
        await DB.put({ id: uid(), date, ot: '', tagInput: '', obs: '', nok: false, createdAt: Date.now() + n, photo, dirty: true });
        n++;
      } catch (e) { console.warn(e); }
    }
    toast(n + ' photo(s) importée(s) : touchez chacune pour choisir l\'équipement et l\'observation.', 4500); UI.refresh();
  };
  $('cClose').onclick = () => UI.closeCap(); $('cSave').onclick = () => UI.saveCap(); $('cDel').onclick = () => UI.delCap();
  $('cOK').onclick = () => { UI.setNok(false); UI.saveCap(); };
  $('cNOK').onclick = () => UI.setNok(true);
  $('cValPhoto').onclick = () => { if (!Crop.img) return toast('Prenez la photo.'); UI.step(2); };
  const pick = ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) { S.cur.photoChanged = true; UI.step(1); Crop.load(f).catch(e => toast('Photo illisible : ' + e.message)); } };
  $('cCam').onchange = pick; $('cGal').onchange = pick;
  Crop.bind();
  $('syncBtn').onclick = () => Sync.run(UI.curDate());
  $('rPull').onclick = () => Sync.run($('rDate').value);
  $('rGen').onclick = () => UI.generate();
  $('sPlanFile').onchange = ev => { const f = ev.target.files[0]; ev.target.value = ''; if (f) UI.importPlan(f); };
  $('sTplFile').onchange = async ev => { const f = ev.target.files[0]; ev.target.value = ''; if (!f) return; try { const j = JSON.parse(await f.text()); if (!j.report || !j.checklists) throw new Error('fichier invalide'); T = j; await DB.set('templates', j); await DB.set('tplPushed', false); toast('Modèles importés'); UI.refresh(); } catch (e) { toast('Import impossible : ' + e.message, 4500); } };
  $('sPlanDl').onclick = () => S.planXlsx && save(new Blob([S.planXlsx], { type: G.XLSX_MIME }), S.planName || 'Plan_de_charge.xlsx');
  $('sSave').onclick = async () => { S.settings.clientId = $('sClient').value.trim(); S.settings.insp = $('sInsp').value.trim(); S.settings.anom = $('sAnom').value; await DB.set('settings', S.settings); toast('Enregistré'); };
  $('sConnect').onclick = async () => { S.settings.clientId = $('sClient').value.trim(); await DB.set('settings', S.settings); try { await Drive.connect(true); } catch (e) { toast(e.message, 4500); } };
  $('rOptBlank').onchange = () => UI.refresh();
  $('sPurge').onclick = async () => {
    const lim = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10); let n = 0;
    for (const e of await DB.all()) if (e.date < lim && !e.dirty && e.driveId) { await DB.del(e.id); n++; }
    toast(n + ' inspection(s) supprimée(s) de cet appareil'); UI.refresh();
  };
  window.addEventListener('online', () => Drive.ready && Sync.run(UI.curDate(), true));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
  const back = await Drive.restore();
  UI.go('terrain'); UI.netDot();
  if (back) { toast('Google Drive connecté'); Sync.run(UI.curDate()); }
})();
