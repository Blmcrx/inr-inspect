/* INR Inspect – génération des documents (Word, Excel, check-lists).
   Fonctionne dans le navigateur (window.INRGen) et sous Node (module.exports) pour les tests. */
(function (root) {
  'use strict';

  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const stripAcc = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');

  // ---------- Plan de charge ----------
  // "ANALYSEUR SO2 101U 000AE301" -> {desig:"ANALYSEUR SO2", ligne:"101U", tag:"101U 000AE301"}
  function parseEquip(s) {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    const m = t.match(/^(.*?)\s+(10\d[A-Z])\s*(.*)$/);
    if (!m) return { desig: t, ligne: '', tag: t, core: normKey(t) };
    const tag = (m[2] + ' ' + m[3]).trim();
    return { desig: m[1].trim(), ligne: m[2], tag, core: coreKey(m[3]) };
  }
  const normKey = s => stripAcc(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const coreKey = s => normKey(s).replace(/^0+/, '');

  /* Rows: [{row, ot, equip, desig, ligne, tag, core, date:'YYYY-MM-DD', dayCol:'M'}] */
  function parsePlan(XLSX, data) {
    const wb = XLSX.read(data, { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
    let h = aoa.findIndex(r => r && r.some(c => String(c || '').trim().toLowerCase() === 'equipement') && r.some(c => String(c || '').trim().toUpperCase() === 'OT'));
    if (h < 0) throw new Error("En-tête 'Equipement / OT' introuvable dans le plan de charge.");
    const H = aoa[h].map(c => stripAcc(String(c || '')).trim().toLowerCase());
    const col = name => H.findIndex(x => x === name);
    const cE = col('equipement'), cOT = col('ot'), cD = H.findIndex(x => x.startsWith('date'));
    const days = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map(col);
    const letter = i => XLSX.utils.encode_col(i);
    let week = '';
    for (let r = 0; r < h; r++) for (const c of aoa[r] || []) { const m = String(c || '').match(/S\s?\d{1,2}\b.*?(\d{2}\/\d{2}\/\d{4}).*?(\d{2}\/\d{2}\/\d{4})/); if (m) week = String(c).replace(/\s+/g, ' ').trim(); }
    const rows = [];
    for (let r = h + 1; r < aoa.length; r++) {
      const a = aoa[r]; if (!a || !a[cE] || !a[cOT]) continue;
      let d = a[cD];
      if (typeof d === 'number') d = new Date(Math.round((d - 25569) * 864e5));
      if (!(d instanceof Date) || isNaN(d)) continue;
      const iso = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12)).toISOString().slice(0, 10);
      const wd = (new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7; // 0 = lundi
      const e = parseEquip(a[cE]);
      rows.push(Object.assign({ row: r + 1, ot: String(a[cOT]).trim(), equip: String(a[cE]).replace(/\s+/g, ' ').trim(), date: iso, dayCol: days[wd] >= 0 ? letter(days[wd]) : null }, e));
    }
    return { week, rows };
  }

  // ---------- Correspondance tag saisi -> ligne du plan ----------
  function lev(a, b) {
    const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  /* -> {row, sure:boolean} | null */
  function matchTag(input, rows) {
    let k = normKey(input).replace(/^10(\d)/, '');
    if (!k) return null;
    const cands = r => { const L = r.ligne ? r.ligne.slice(-1) : ''; return [r.core, L + r.core, '0' + r.core, L + '0' + r.core]; };
    const exact = rows.filter(r => cands(r).includes(k) || cands(r).includes(k.replace(/^([UED])0+/, '$1')));
    if (exact.length === 1) return { row: exact[0], sure: true };
    if (exact.length > 1) return { row: exact[0], sure: false };
    let best = null, bd = 99;
    for (const r of rows) for (const c of cands(r)) { const v = lev(k, c); if (v < bd) { bd = v; best = r; } }
    return best && bd <= 2 ? { row: best, sure: false } : null;
  }

  // ---------- Type de check-list d'après la désignation ----------
  const CL_TYPES = ['Transmetteur-de-pression', 'Manometre', 'Thermometre', 'Thermocouple', 'Sonde-RTD', 'pH-metre', 'Conductimetre', 'Concentrimetre', 'Analyseur-de-gaz', 'Debitmetre-electromagnetique', 'Debitmetre-a-ultrasons', 'Debitmetre-tube-de-Pitot', 'Debitmetre-rotametre', 'Vanne-de-regulation', 'Detecteur-de-flamme', 'Transmetteur-de-niveau-radar', 'DCS', 'Moto-soufflante', 'Protection-anodique'];
  function checklistType(desig, tag) {
    const d = stripAcc(desig).toUpperCase(), t = normKey(tag).replace(/^10\d[A-Z]/, '');
    const has = re => re.test(d);
    if (has(/THERMOCOUPLE/)) return 'Thermocouple';
    if (has(/THERMOMETRE/)) return 'Thermometre';
    if (has(/TEMPERATURE|TAMPERATURE|\bRTD\b|PT100/)) return 'Sonde-RTD';
    if (has(/VANNE|POSITION|FIN DE COURSE/) || /^(XV|ZS|PCV|FV|TV|LV|HV)/.test(t)) return 'Vanne-de-regulation';
    if (has(/FLAMME/)) return 'Detecteur-de-flamme';
    if (has(/MANOMET/)) return 'Manometre';
    if (has(/INDICATEUR DE PRESSION LOCAL/) || /^PI\d/.test(t)) return 'Manometre';
    if (has(/H2SO4|CONCENTR/)) return 'Concentrimetre';
    if (has(/\bPH\b/)) return 'pH-metre';
    if (has(/CONDUCTIV|CONDUCTIM/)) return 'Conductimetre';
    if (has(/SO2|\bO2\b|GAZ|OXYGENE/)) return 'Analyseur-de-gaz';
    if (has(/ULTRASON/)) return 'Debitmetre-a-ultrasons';
    if (has(/PITOT/)) return 'Debitmetre-tube-de-Pitot';
    if (has(/ROTAMET/)) return 'Debitmetre-rotametre';
    if (has(/DEBIT/) || /^F(E|IT|T)\d/.test(t)) return 'Debitmetre-electromagnetique';
    if (has(/NIVEAU|RADAR/) || /^L(IT|T)\d/.test(t)) return 'Transmetteur-de-niveau-radar';
    if (has(/PRESSION/) || /^P(D)?(IT|T)\d/.test(t)) return 'Transmetteur-de-pression';
    if (has(/\bDCS\b/)) return 'DCS';
    if (has(/SOUFFLANTE/)) return 'Moto-soufflante';
    if (has(/ANODIQUE/)) return 'Protection-anodique';
    return 'Transmetteur-de-pression';
  }

  // ---------- Observation -> point de contrôle ----------
  const OBS_RULES = [
    { kw: /glycerine/, pt: [/glycerine/] },
    { kw: /plexiglas|verre|cadran|aiguille|graduation/, pt: [/verre|plexiglas|cadran/] },
    { kw: /air instrument|fuite d.air|pneumatique|detendeur|electrovanne/, pt: [/circuit d.air|electrovanne/] },
    { kw: /positionneur/, pt: [/positionneur/] },
    { kw: /fuite|vapeur|suintement|egouttement/, pt: [/absence de fuites|connexion process|fuites? /, /raccord|garniture|corps et des brides|tete de raccordement/, /etancheite/] },
    { kw: /absence|manque|inexistant|non installe|demonte/, pt: [/repere \(tag\)|repere|tag/] },
    { kw: /presse.?etoupe|cable|cheminement|connexion electrique|borne/, pt: [/cable|presse/] },
    { kw: /fixation|support|desserr|vibration/, pt: [/fixation|support/] },
    { kw: /afficheur|affichage|ecran|lcd|display/, pt: [/afficheur|affichage|lcd/] },
    { kw: /hors service|ne fonctionne|en panne|defaillant|defaut de mesure|mesure (erronee|instable)|ecart|bloque/, pt: [/indication|comparaison|signal|valeur affichee|fonctionnement/] },
    { kw: /fin de course/, pt: [/fins? de course/] },
    { kw: /servomoteur|actionneur|membrane/, pt: [/servomoteur/] },
    { kw: /corrosion|rouille|oxyd/, pt: [/corrosion/, /corps|servomoteur/] },
    { kw: /poussiere|soufre|propre|sale|depot|encrass|accumulation/, pt: [/proprete|poussiere|salissure/, /etat general du coffret|etat du coffret|coffret transmetteur|coffret, des cables|armoire/, /corps du transmetteur|afficheur, corps/] },
    { kw: /coffret|vitre|joint|etanch|humidite|infiltration/, pt: [/etancheite du coffret|coffret|joint/] },
    { kw: /tag|repere|plaque/, pt: [/repere|tag/] }
  ];
  function mapObs(points, obs) {
    const o = stripAcc(obs).toLowerCase();
    const P = points.map(p => stripAcc(p).toLowerCase());
    const last = P.length - 1;
    for (const r of OBS_RULES) if (r.kw.test(o)) {
      for (const re of r.pt) { const i = P.findIndex((p, k) => re.test(p) && !(k === last && /consign|signalement|documentation/.test(p))); if (i >= 0) return i; }
    }
    const i = P.findIndex(p => /consign|signalement|documentation|defauts/.test(p));
    return i >= 0 ? i : last;
  }

  // ---------- Helpers zip ----------
  async function loadB64Zip(JSZip, b64) { return JSZip.loadAsync(b64, { base64: true }); }
  const outType = () => (typeof window !== 'undefined' && typeof process === 'undefined') ? 'blob' : 'nodebuffer';
  const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  // ---------- Rapport journalier ----------
  /* items: [{desig, tag, ligne, obs, nok, jpeg (Uint8Array|ArrayBuffer|Blob)}], dateFr: "04/12/2026" */
  async function buildReport(T, JSZip, dateFr, items) {
    const R = T.report;
    const z = await loadB64Zip(JSZip, R.base);
    let rels = await z.file('word/_rels/document.xml.rels').async('string');
    let body = '';
    const CX = 2106000, CY = 2700000; // cadre photo (ratio 0,78)
    items.forEach((it, n) => {
      const rid = 'rIdPh' + (n + 1);
      z.file('word/media/photo' + (n + 1) + '.jpeg', it.jpeg);
      rels = rels.replace('</Relationships>', '<Relationship Id="' + rid + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/photo' + (n + 1) + '.jpeg"/></Relationships>');
      const obs = (it.obs || '').trim() || 'Rien à signaler.';
      const run = it.nok
        ? '<w:r><w:rPr><w:b/><w:bCs/><w:color w:val="EE0000"/></w:rPr><w:t xml:space="preserve">' + esc(obs) + '</w:t></w:r>'
        : '<w:r><w:rPr><w:color w:val="9B9C9E"/></w:rPr><w:t xml:space="preserve">' + esc(obs) + '</w:t></w:r>';
      body += R.block
        .split('{{NUM}}').join(String(n + 1).padStart(2, '0'))
        .split('{{DESIG}}').join(esc(it.desig) + ' ')
        .split('{{TAG}}').join(esc(it.tag))
        .split('{{LIGNE}}').join(esc(it.ligne) + ' ')
        .split('{{OBSRUN}}').join(run)
        .split('{{RID}}').join(rid)
        .split('{{CX}}').join(String(CX)).split('{{CY}}').join(String(CY))
        .split('{{PICID}}').join(String(9000 + n)) + (n < items.length - 1 ? R.spacer : '');
    });
    const doc = R.head.split('{{DATE}}').join(esc(dateFr)) + body + R.tail;
    z.file('word/document.xml', doc);
    z.file('word/_rels/document.xml.rels', rels);
    let ct = await z.file('[Content_Types].xml').async('string');
    if (!/Extension="jpeg"/i.test(ct)) ct = ct.replace('<Types ', '<Types ').replace(/(<Types[^>]*>)/, '$1<Default Extension="jpeg" ContentType="image/jpeg"/>');
    z.file('[Content_Types].xml', ct);
    return z.generateAsync({ type: outType(), mimeType: DOCX_MIME, compression: 'DEFLATE' });
  }

  // ---------- Check-list ----------
  /* c: {type, tag, ot, insp, dateFr, obs, nok} */
  async function buildChecklist(T, JSZip, c) {
    const tpl = T.checklists[c.type];
    if (!tpl) throw new Error('Check-list inconnue : ' + c.type);
    const z = await loadB64Zip(JSZip, T.clBase);
    let x = tpl.xml.split('{{TAG}}').join(esc(c.tag)).split('{{OT}}').join(esc(c.ot))
      .split('{{INSP}}').join(esc(c.insp)).split('{{DATE}}').join(esc(c.dateFr)).split('{{NOM}}').join(esc(c.insp));
    const bad = c.nok && c.obs ? mapObs(tpl.points, c.obs) : -1;
    tpl.points.forEach((p, i) => {
      const k = i + 1, isBad = i === bad;
      x = x.split('{{OK_' + k + '}}').join(isBad ? '' : 'X')
        .split('{{NOK_' + k + '}}').join(isBad ? 'X' : '')
        .split('{{OBS_' + k + '}}').join(isBad ? esc(c.obs) : '');
    });
    x = x.split('{{COMMENT}}').join(esc(c.nok && c.obs ? c.obs : 'Rien à signaler.'));
    z.file('word/document.xml', x);
    return { data: await z.generateAsync({ type: outType(), mimeType: DOCX_MIME, compression: 'DEFLATE' }), badPoint: bad >= 0 ? tpl.points[bad] : null };
  }

  // ---------- Mise à jour du plan de charge (.xlsx) ----------
  /* updates: [{row, dayCol, obs, nok}] — Avis non touché */
  async function updatePlan(JSZip, xlsxData, updates) {
    const z = await JSZip.loadAsync(xlsxData);
    const wbx = await z.file('xl/workbook.xml').async('string');
    const wbr = await z.file('xl/_rels/workbook.xml.rels').async('string');
    const rid = (wbx.match(/<sheet\b[^>]*r:id="([^"]+)"/) || [])[1];
    let target = (wbr.match(new RegExp('<Relationship[^>]*Id="' + rid + '"[^>]*Target="([^"]+)"')) || wbr.match(new RegExp('<Relationship[^>]*Target="([^"]+)"[^>]*Id="' + rid + '"')) || [])[1] || 'worksheets/sheet1.xml';
    target = target.replace(/^\/?xl\//, '').replace(/^\//, '');
    const path = 'xl/' + target;
    let sx = await z.file(path).async('string');
    // chaînes partagées (pour retrouver le style d'une cellule "Réalisé")
    let ss = [];
    if (z.file('xl/sharedStrings.xml')) {
      const s = await z.file('xl/sharedStrings.xml').async('string');
      ss = (s.match(/<si>[\s\S]*?<\/si>/g) || []).map(si => (si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map(t => t.replace(/<[^>]+>/g, '')).join(''));
    }
    let styleRealise = null;
    const reC = /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g; let m;
    while ((m = reC.exec(sx))) {
      if (/t="s"/.test(m[3]) && m[4]) { const v = (m[4].match(/<v>(\d+)<\/v>/) || [])[1]; if (v != null && ss[+v] === 'Réalisé') { styleRealise = (m[3].match(/s="(\d+)"/) || [])[1]; break; } }
    }
    // style "Réalisé" absent : on le crée (copie du style du jour + remplissage du modèle OCP)
    let stylesXml = z.file('xl/styles.xml') ? await z.file('xl/styles.xml').async('string') : null;
    function ensureRealiseStyle(baseS) {
      if (styleRealise != null || !stylesXml || baseS == null) return styleRealise;
      const fillsM = stylesXml.match(/<fills count="(\d+)">([\s\S]*?)<\/fills>/);
      const xfsM = stylesXml.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
      if (!fillsM || !xfsM) return null;
      const xfs = xfsM[2].match(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) || [];
      const base = xfs[+baseS]; if (!base) return null;
      const fillId = +fillsM[1];
      const newFill = '<fill><patternFill patternType="solid"><fgColor theme="6" tint="0.59999389629810485"/><bgColor indexed="64"/></patternFill></fill>';
      stylesXml = stylesXml.replace(fillsM[0], '<fills count="' + (fillId + 1) + '">' + fillsM[2] + newFill + '</fills>');
      let nx = base.replace(/fillId="\d+"/, 'fillId="' + fillId + '"');
      if (!/applyFill=/.test(nx)) nx = nx.replace('<xf ', '<xf applyFill="1" ');
      const xfId = +xfsM[1];
      const xfsM2 = stylesXml.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
      stylesXml = stylesXml.replace(xfsM2[0], '<cellXfs count="' + (xfId + 1) + '">' + xfsM2[2] + nx + '</cellXfs>');
      styleRealise = String(xfId);
      return styleRealise;
    }
    // chaînes partagées : réutiliser / ajouter
    let ssXml = z.file('xl/sharedStrings.xml') ? await z.file('xl/sharedStrings.xml').async('string') : null;
    const ssAdded = [];
    function ssIndex(v) {
      let i = ss.indexOf(v);
      if (i < 0) { ss.push(v); ssAdded.push(v); i = ss.length - 1; }
      return i;
    }
    const xmlT = v => '<is><t xml:space="preserve">' + esc(v) + '</t></is>';
    function setCell(rowXml, ref, val, forceStyle) {
      const re = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>[\\s\\S]*?</c>)');
      const mm = rowXml.match(re);
      let attrs = mm ? mm[1].replace(/\s*t="[^"]*"/, '') : '';
      if (forceStyle != null) attrs = /s="/.test(attrs) ? attrs.replace(/s="\d+"/, 's="' + forceStyle + '"') : attrs + ' s="' + forceStyle + '"';
      const cell = ssXml ? '<c r="' + ref + '"' + attrs + ' t="s"><v>' + ssIndex(val) + '</v></c>' : '<c r="' + ref + '"' + attrs + ' t="inlineStr">' + xmlT(val) + '</c>';
      if (mm) return rowXml.replace(re, cell);
      // insérer à la bonne position
      const col = ref.replace(/\d+/, ''), idx = colIdx(col);
      const cells = [...rowXml.matchAll(/<c r="([A-Z]+)\d+"/g)];
      const after = cells.find(c => colIdx(c[1]) > idx);
      if (after) return rowXml.slice(0, after.index) + cell + rowXml.slice(after.index);
      return rowXml.replace('</row>', cell + '</row>');
    }
    const colIdx = c => c.split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
    for (const u of updates) {
      const reRow = new RegExp('<row r="' + u.row + '"[^>]*?(?:/>|>[\\s\\S]*?</row>)');
      const mr = sx.match(reRow); if (!mr) continue;
      let rx = mr[0];
      if (rx.endsWith('/>')) rx = rx.slice(0, -2) + '></row>';
      rx = setCell(rx, 'F' + u.row, 'Terminée');
      rx = setCell(rx, 'G' + u.row, (u.obs || '').trim() || 'Etat normal');
      rx = setCell(rx, 'H' + u.row, u.nok ? 'NOK' : 'OK');
      if (u.dayCol) {
        const cur = rx.match(new RegExp('<c r="' + u.dayCol + u.row + '"[^>]*?s="(\\d+)"'));
        rx = setCell(rx, u.dayCol + u.row, 'Réalisé', ensureRealiseStyle(cur ? cur[1] : null));
      }
      sx = sx.replace(mr[0], rx);
    }
    z.file(path, sx);
    if (stylesXml) z.file('xl/styles.xml', stylesXml);
    if (ssXml && ssAdded.length) {
      const add = ssAdded.map(v => '<si><t xml:space="preserve">' + esc(v) + '</t></si>').join('');
      ssXml = ssXml.replace('</sst>', add + '</sst>')
        .replace(/uniqueCount="\d+"/, 'uniqueCount="' + ss.length + '"');
      z.file('xl/sharedStrings.xml', ssXml);
    }
    if (z.file('xl/calcChain.xml')) { /* rien à recalculer ici */ }
    return z.generateAsync({ type: outType(), mimeType: XLSX_MIME, compression: 'DEFLATE' });
  }

  const api = { parseEquip, parsePlan, matchTag, checklistType, mapObs, buildReport, buildChecklist, updatePlan, normKey, CL_TYPES, DOCX_MIME, XLSX_MIME };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.INRGen = api;
})(typeof window !== 'undefined' ? window : globalThis);
