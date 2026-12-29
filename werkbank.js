// Developers: they hand in changes to scripts, maps, models, skins, pictures and sounds; only the owner releases them in the admin panel.
// A release is a short list of files that lies over the game; every game fetches it when it starts.
// Every content is kept once under its checksum (wb2_inhalt); releases and suggestions only name the checksums.
const crypto = require('crypto');
const BASIS = require('./basis.json'); // { ver, h: { path: sha256 of the text in the last big update } }

module.exports = (K) => {
  const { q, tx, Nein, zuviel, wer, G, SKINS } = K;
  const SCHEMA = `
    alter table konto add column if not exists entwickler boolean not null default false;
    create table if not exists wb2_inhalt(h text primary key, t text not null);
    create table if not exists wb2_vorschlag(id serial primary key, konto int references konto(id) on delete set null, name text not null, titel text not null, text text not null default '', ver text not null, basis int not null default 0, dateien text not null, stand text not null default 'offen', antwort text not null default '', von text not null default '', am timestamptz not null default now(), fertig timestamptz);
    create table if not exists wb2_stand(nr serial primary key, ver text not null, titel text not null, name text not null, von text not null, dateien text not null, geaendert text not null default '[]', aktiv boolean not null default true, am timestamptz not null default now());`;
  const FEST = (p) => p === 'scripts/vor.gd' || p === 'scripts/werkbank.gd' || p.startsWith('scripts/wb_'); // the loader and the Werkbank itself
  const HEIKEL = { 'scripts/konto.gd': 'Diese Datei macht die Anmeldung und das Konto. Ein Fehler hier kann Konten in Gefahr bringen.', 'scripts/owner.gd': 'Diese Datei macht dein Besitzer-Menü. Ein Fehler hier kann es für andere öffnen.', 'scripts/upd.gd': 'Diese Datei macht Updates und die Sperre vom Server.' };
  const PFAD = /^(scripts\/[a-z0-9_]{1,40}\.gd|shaders\/[a-z0-9_]{1,40}\.(gdshader|gdshaderinc)|(karten|modelle|skins|daten|animationen|effekte|stoffe|logik)\/[a-z0-9_]{1,40}\.json|assets\/([a-z0-9_]{1,30}\/){0,3}[a-z0-9_]{1,50}\.(png|jpg|ogg|wav|glb))$/;
  const BIN = /\.(png|jpg|ogg|wav|glb)$/;
  const MAX_TEXT = 1200000, MAX_BIN = 5600000, MAX_ALLES = 12000000, MAX_DATEIEN = 120; // characters
  const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
  const klar = (v, n) => String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, n);
  const wann = (d) => (d ? new Date(d).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  // Things a game script normally does not need. They are not forbidden, but the owner sees them in red.
  const WARNUNG = [
    [/\bOS\s*\.\s*(execute|create_process|create_instance|shell_open|kill|set_environment|get_environment|move_to_trash|read_string_from_stdin)|\bexecute_with_pipe\b/, 'startet Programme oder liest das System'],
    [/\b(FileAccess|DirAccess|ConfigFile|ResourceSaver|ZIPReader|ZIPPacker|PCKPacker)\b/, 'liest oder schreibt Dateien auf dem PC'],
    [/\b(HTTPRequest|HTTPClient|WebSocketPeer|StreamPeerTCP|StreamPeerTLS|PacketPeerUDP|TCPServer|UDPServer|ENetConnection|IP)\b/, 'geht ins Internet'],
    [/\b(Expression|ClassDB|GDExtensionManager|JavaScriptBridge|GDScript|Engine\s*\.\s*get_singleton|load_resource_pack|str_to_var|bytes_to_var_with_objects|set_script|source_code)\b/, 'kann versteckten Code ausführen'],
    [/\bKt\s*\.\s*(token|ruf|kaufen|loeschen|abmelden|_\w+)|\bVor\s*\./, 'greift auf das Konto oder den Update-Lader zu'],
    [/\bDisplayServer\s*\.\s*clipboard|\bOS\s*\.\s*(get_unique_id|get_cmdline)/, 'liest Daten vom PC'],
    [/\b(call|callv|call_deferred|get|set)\s*\(\s*["'].*["']\s*\+/, 'ruft zusammengesetzte Namen auf'],
  ];
  const treffer = (s, r) => { const R = new RegExp(r.source, 'g'), M = new Map(); for (const m of s.matchAll(R)) { const k = m[0].replace(/\s+/g, ''); if (!M.has(k)) M.set(k, []); M.get(k).push(m.index); } return M; };
  function hinweise(alt, neu) { // what appears more often than before
    const L = [];
    for (const [r, was] of WARNUNG) {
      const A = treffer(alt || '', r);
      for (const [k, W] of treffer(neu, r)) if (W.length > (A.get(k) || []).length) for (const i of W) {
        const v = neu.lastIndexOf('\n', i) + 1, e = neu.indexOf('\n', i), z = neu.slice(v, e < 0 ? undefined : e); if ((alt || '').includes(z.trim())) continue;
        const n = neu.slice(0, i).split('\n').length; if (L.some((x) => x.zeile === n && x.was === was)) continue;
        L.push({ zeile: n, was, text: neu.slice(Math.max(v, i - 60), Math.min(v + z.length, i + 140)).trim() });
      }
    }
    return L.sort((x, y) => x.zeile - y.zeile).slice(0, 80);
  }
  function unterschied(alt, neu) { // changed lines with three around them
    const a = (alt ?? '').split('\n'), b = (neu ?? '').split('\n'); let s = 0, e = 0;
    while (s < a.length && s < b.length && a[s] === b[s]) s++;
    while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
    const A = a.slice(s, a.length - e), B = b.slice(s, b.length - e), L = [];
    if (A.length * B.length > 4e6) { A.forEach((t, i) => L.push(['-', s + i + 1, t])); B.forEach((t, i) => L.push(['+', s + i + 1, t])); }
    else {
      const n = A.length, m = B.length, T = new Uint16Array((n + 1) * (m + 1)), w = m + 1;
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i * w + j] = A[i] === B[j] ? T[(i + 1) * w + j + 1] + 1 : Math.max(T[(i + 1) * w + j], T[i * w + j + 1]);
      let i = 0, j = 0;
      while (i < n || j < m) {
        if (i < n && j < m && A[i] === B[j]) { L.push([' ', s + j + 1, B[j]]); i++; j++; }
        else if (i < n && (j >= m || T[(i + 1) * w + j] >= T[i * w + j + 1])) L.push(['-', s + i + 1, A[i++]]);
        else L.push(['+', s + j + 1, B[j++]]);
      }
    }
    const vor = b.slice(Math.max(0, s - 3), s).map((t, i) => [' ', Math.max(0, s - 3) + i + 1, t]), nach = b.slice(b.length - e, b.length - e + 3).map((t, i) => [' ', b.length - e + i + 1, t]);
    const V = [...vor, ...L, ...nach], zeigen = V.map((x, i) => V.slice(Math.max(0, i - 3), i + 4).some((y) => y[0] !== ' ')), R = [];
    V.forEach((x, i) => { if (zeigen[i]) R.push(x); else if (R.length && R[R.length - 1][0] !== '…') R.push(['…', 0, '']); });
    return { zeilen: R.slice(0, 1500), mehr: Math.max(0, R.length - 1500), plus: L.filter((x) => x[0] === '+').length, minus: L.filter((x) => x[0] === '-').length };
  }

  // ---------- contents ----------
  async function lege(L) { for (const t of L) await q('insert into wb2_inhalt(h,t) values($1,$2) on conflict do nothing', [sha(t), t]); }
  async function hole(H) { const U = [...new Set(H.filter(Boolean))]; return U.length ? new Map((await q('select h,t from wb2_inhalt where h=any($1)', [U])).rows.map((r) => [r.h, r.t])) : new Map(); }
  async function teile(H) { // as many as fit into one answer, at least one
    const U = [...new Set(H)].slice(0, 400), G_ = (await q('select h,length(t)::int n from wb2_inhalt where h=any($1)', [U])).rows, W = []; let n = 0;
    for (const x of G_) { if (W.length && n + x.n > 5000000) break; W.push(x.h); n += x.n; }
    return Object.fromEntries(await hole(W));
  }
  async function putzen() { // contents nobody names any more
    const D = new Set(); for (const r of (await q('select dateien from wb2_vorschlag')).rows) for (const x of Object.values(JSON.parse(r.dateien))) { D.add(x.alt); D.add(x.neu); }
    for (const r of (await q('select dateien from wb2_stand')).rows) for (const h of Object.values(JSON.parse(r.dateien))) D.add(h);
    await q('delete from wb2_inhalt where not (h=any($1))', [[...D].filter(Boolean)]);
  }
  async function groesse(H) { const U = [...new Set(H)]; return U.length ? (await q('select coalesce(sum(length(t)),0)::int n from wb2_inhalt where h=any($1)', [U])).rows[0].n : 0; }

  // ---------- what is released right now ----------
  let merk = null; // { nr, dateien }
  // Skins the developers made come into the shop with everything else
  const GELD = { fig: { selten: [900, 300], episch: [1400, 500], 'legendär': [2000, 800], OG: [2500, 1000] }, waf: { selten: [400, 150], episch: [700, 250], 'legendär': [1000, 400] }, hac: { selten: [500, 200], episch: [900, 350], 'legendär': [1300, 500] }, gle: { selten: [600, 200], episch: [1000, 350], 'legendär': [1400, 500] } };
  async function eigeneSkins(D) {
    const P = Object.keys(D).filter((p) => p.startsWith('skins/')), M = await hole(P.map((p) => D[p])), N = {};
    for (const p of P) try {
      const id = p.slice(6, -5), j = JSON.parse(M.get(D[p])), g = GELD[j.art] && GELD[j.art][j.r]; if (!g || j.an === false || (Object.hasOwn(SKINS, id) && !SKINS[id].dev)) continue;
      const f = Math.min(5000, Math.max(100, Math.round(Number(j.p) || g[0]))); N[id] = { name: klar(j.n, 24) || 'Neuer Skin', art: j.art, stufe: j.r, funken: f, kristalle: Math.max(50, Math.round((g[1] * f) / g[0] / 50) * 50), ab: 8, dev: true };
    } catch {}
    for (const k of Object.keys(SKINS)) if (SKINS[k].dev) delete SKINS[k]; Object.assign(SKINS, N);
  }
  async function aktuell() {
    if (merk) return merk;
    const r = (await q('select nr,dateien from wb2_stand where aktiv and ver=$1 order by nr desc limit 1', [BASIS.ver])).rows[0];
    const m = r ? { nr: r.nr, dateien: JSON.parse(r.dateien) } : { nr: 0, dateien: {} }; await eigeneSkins(m.dateien); return (merk = m);
  }
  const darf = (k) => k.entwickler === true || G.rolle(k) === 'manager';
  async function dev(req) { const k = await wer(req); if (!darf(k)) throw new Nein('Dafür brauchst du die Entwickler-Rolle. Der Besitzer vergibt sie im Admin-Panel.', 403); return k; }
  const chef = (k) => G.istChef(k); // only the names in CHEF on the server: the owner
  const kurz = (r) => ({ id: r.id, name: r.name, titel: r.titel, text: r.text, stand: r.stand, antwort: r.antwort, ver: r.ver, am: wann(r.am), dateien: Object.keys(JSON.parse(r.dateien)) });

  const API = {
    async stand(req, d) { // every game asks this when it starts
      const s = String(d.ver || '') === BASIS.ver ? await aktuell() : { nr: 0, dateien: {} }; return s.nr === (d.nr | 0) ? { nr: s.nr } : { nr: s.nr, dateien: s.dateien };
    },
    async stand_inhalt(req, d) { // only what belongs to the release
      const s = String(d.ver || '') === BASIS.ver ? await aktuell() : { dateien: {} }, E = new Set(Object.values(s.dateien)); return { i: await teile((Array.isArray(d.h) ? d.h : []).map(String).filter((h) => E.has(h))) };
    },
    async werkbank_inhalt(req, d) { // released contents for the Werkbank
      await dev(req); const s = await aktuell(), E = new Set(Object.values(s.dateien)); return { i: await teile((Array.isArray(d.h) ? d.h : []).map(String).filter((h) => E.has(h))) };
    },
    async werkbank(req) {
      const k = await dev(req), s = await aktuell(), ch = chef(k);
      const L = (await q(`select * from wb2_vorschlag ${ch ? '' : 'where konto=$1'} order by id desc limit 40`, ch ? [] : [k.id])).rows.map(kurz);
      const S = (await q('select nr,titel,name,aktiv,am from wb2_stand where ver=$1 order by nr desc limit 20', [BASIS.ver])).rows.map((r) => ({ ...r, am: wann(r.am) }));
      return { name: k.name, chef: ch, ver: BASIS.ver, nr: s.nr, dateien: s.dateien, vorschlaege: L, staende: S };
    },
    async werkbank_senden(req, d) {
      const k = await dev(req), titel = klar(d.titel, 60), text = klar(d.text, 1200), D = d.dateien;
      if (titel.length < 3) throw new Nein('Gib deiner Änderung einen Titel.');
      if (String(d.ver || '') !== BASIS.ver) throw new Nein('Dein Spiel ist nicht auf dem neuesten Stand. Hol dir zuerst das Update im Launcher.', 409);
      if (!D || typeof D !== 'object' || Array.isArray(D)) throw new Nein('Es fehlen die Dateien.');
      const P = Object.keys(D); if (!P.length) throw new Nein('Du hast noch nichts geändert.'); if (P.length > MAX_DATEIEN) throw new Nein(`Höchstens ${MAX_DATEIEN} Dateien auf einmal.`);
      if (zuviel('wb' + k.id, 20, 3600)) throw new Nein('Zu viele Änderungen in einer Stunde. Warte etwas.', 429);
      const s = await aktuell(), V = {}, I = [];
      for (const p of P) {
        const x = D[p], b = BIN.test(p); if (!PFAD.test(p) || FEST(p)) throw new Nein(`Die Datei ${klar(p, 60)} ist geschützt und kann nicht geändert werden.`);
        if (!x || (x.neu !== null && typeof x.neu !== 'string') || (x.alt !== null && typeof x.alt !== 'string')) throw new Nein('Ungültig.');
        if (x.neu === null) { if (!Object.hasOwn(s.dateien, p)) throw new Nein(`${p} gibt es nicht im Spiel.`); await echt(p, x.alt, s, b); V[p] = { alt: s.dateien[p], neu: null }; continue; } // back to the file of the last big update
        if (x.neu.length > (b ? MAX_BIN : MAX_TEXT)) throw new Nein(`${p} ist zu groß.`);
        if (b) { if (!/^b64:[A-Za-z0-9+/]+={0,2}$/.test(x.neu) || !magie(p, Buffer.from(x.neu.slice(4, 28), 'base64'))) throw new Nein(`${p} ist keine richtige Datei von dieser Art.`); }
        else if (/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(x.neu)) throw new Nein(`${p} enthält unsichtbare Zeichen. Lösche sie zuerst.`); // they could hide code from the owner
        if (p.endsWith('.json')) { try { JSON.parse(x.neu); } catch { throw new Nein(`Die Datei ${p} ist beschädigt.`); } }
        await echt(p, x.alt, s, b); I.push(x.neu); if (x.alt !== null && !b) I.push(x.alt); V[p] = { alt: x.alt === null ? null : b ? x.alt : sha(x.alt), neu: sha(x.neu) };
      }
      if (I.reduce((n, t) => n + t.length, 0) > MAX_ALLES) throw new Nein('Die Änderung ist zu groß. Reich sie in kleineren Teilen ein.');
      if ((await q("select count(*)::int n from wb2_vorschlag where konto=$1 and stand='offen'", [k.id])).rows[0].n >= 10) throw new Nein('Es warten schon 10 Änderungen von dir. Zieh erst eine zurück.');
      await q("delete from wb2_vorschlag where stand<>'offen' and fertig<now()-interval '30 days'"); await putzen(); await lege(I);
      const r = (await q('insert into wb2_vorschlag(konto,name,titel,text,ver,basis,dateien) values($1,$2,$3,$4,$5,$6,$7) returning id', [k.id, k.name, titel, text, BASIS.ver, s.nr, JSON.stringify(V)])).rows[0];
      return { id: r.id, gut: 'Eingereicht. Der Besitzer sieht deine Änderung jetzt im Admin-Panel.' };
    },
    async werkbank_weg(req, d) { const k = await dev(req); const r = await q("update wb2_vorschlag set stand='zurück',fertig=now() where id=$1 and konto=$2 and stand='offen' returning id", [d.id | 0, k.id]); if (!r.rows[0]) throw new Nein('Diese Änderung wartet nicht mehr.'); return { gut: 'Zurückgezogen.' }; },
    async werkbank_holen(req, d) { // to try out a suggestion before it is released
      const k = await dev(req), r = (await q('select * from wb2_vorschlag where id=$1', [d.id | 0])).rows[0]; if (!r || (r.konto !== k.id && !chef(k))) throw new Nein('Diese Änderung gibt es nicht.', 404);
      const D = JSON.parse(r.dateien), H = Object.values(D).map((x) => x.neu).filter(Boolean); if (!d.h) return { ...kurz(r), inhalt: Object.fromEntries(Object.entries(D).map(([p, x]) => [p, x.neu])) }; // first the list, then the contents in portions
      const E = new Set(H); return { i: await teile((Array.isArray(d.h) ? d.h : []).map(String).filter((h) => E.has(h))) };
    },
  };
  // The old text has to be exactly what players have now. Otherwise the comparison in the panel could hide something.
  // Pictures, sounds and models only send the checksum of the old file; for files of the big update that is the word "basis".
  const magie = (p, b) => { const a = b.toString('latin1', 0, 4); return p.endsWith('.glb') ? a === 'glTF' : /\.(ogg|wav)$/.test(p) ? a === 'OggS' || a === 'RIFF' : (b[0] === 137 && b[1] === 80) || (b[0] === 255 && b[1] === 216) || a === 'RIFF'; };
  async function echt(p, alt, s, b) {
    const jetzt = Object.hasOwn(s.dateien, p) ? s.dateien[p] : b ? (alt === 'basis' ? 'basis' : '') : BASIS.h[p] || '';
    if ((alt === null ? '' : b ? alt : /^[0-9a-f]{64}$/.test(alt) ? alt : sha(alt)) !== jetzt) throw new Nein(`${p} wurde inzwischen von jemand anderem geändert. Klick in der Werkbank auf „Neu laden“ und bau deine Änderung dort ein.`, 409);
  }

  const nurChef = (a) => { if (!chef({ klein: String(a.name).toLowerCase() })) throw new Nein('Das darf nur der Besitzer.', 403); };
  const art = (p) => p.split('/')[0];
  const panel = (merke, nurManager, ziel) => ({
    async werkbank(a) {
      nurChef(a); const s = await aktuell(), R = (await q('select * from wb2_vorschlag order by (stand=\'offen\') desc,id desc limit 40')).rows, H = [];
      for (const r of R) if (r.stand === 'offen') for (const [p, x] of Object.entries(JSON.parse(r.dateien))) if (/^(scripts|shaders)/.test(p)) H.push(x.alt, x.neu);
      const M = await hole(H), L = R.map((r) => ({ ...kurz(r), warnungen: r.stand !== 'offen' ? 0 : Object.entries(JSON.parse(r.dateien)).reduce((n, [p, x]) => n + (HEIKEL[p] ? 1 : 0) + (/^(scripts|shaders)/.test(p) && x.neu ? hinweise(M.get(x.alt), M.get(x.neu) || '').length : 0), 0) }));
      const E = (await q('select name,klein from konto where entwickler order by klein')).rows.map((r) => r.name);
      const S = (await q('select nr,titel,name,von,aktiv,am,geaendert from wb2_stand where ver=$1 order by nr desc limit 30', [BASIS.ver])).rows.map((r) => ({ ...r, am: wann(r.am), geaendert: JSON.parse(r.geaendert) }));
      return { ver: BASIS.ver, nr: s.nr, liste: L, entwickler: E, staende: S };
    },
    async werkbank_sehen(a, d) {
      nurChef(a); const r = (await q('select * from wb2_vorschlag where id=$1', [d.id | 0])).rows[0]; if (!r) throw new Nein('Diese Änderung gibt es nicht.', 404);
      const D = JSON.parse(r.dateien), M = await hole(Object.values(D).flatMap((x) => [x.alt, x.neu]));
      return { ...kurz(r), inhalt: Object.entries(D).map(([p, x]) => {
        const alt = x.alt === null || x.alt === 'basis' ? null : M.get(x.alt) ?? null, neu = x.neu === null ? '' : M.get(x.neu) || '', o = { pfad: p, art: art(p), neu: x.alt === null, weg: x.neu === null, karte: art(p) !== 'scripts' && art(p) !== 'shaders', heikel: HEIKEL[p] || '', warnungen: [], zeilen: [], mehr: 0, plus: 0, minus: 0, groesse: neu.length };
        if (o.karte) { if (/\.(png|jpg)$/.test(p) && neu.length < 3000000) o.bild = neu.slice(4); else if (p.endsWith('.json')) { try { const j = JSON.parse(neu); o.name = String(j.name || j.n || '').slice(0, 60); if (art(p) === 'skins' || art(p) === 'daten') Object.assign(o, unterschied(alt, neu)); } catch {} } return o; }
        return { ...o, warnungen: hinweise(alt, neu), ...unterschied(alt, neu) };
      }) };
    },
    async werkbank_ja(a, d) {
      nurChef(a); const r = (await q("select * from wb2_vorschlag where id=$1 and stand='offen'", [d.id | 0])).rows[0]; if (!r) throw new Nein('Diese Änderung wartet nicht mehr.');
      if (r.ver !== BASIS.ver) throw new Nein('Diese Änderung gehört zu einer älteren Version vom Spiel. Lehne sie ab und lass sie neu einreichen.');
      const D = JSON.parse(r.dateien), s = await aktuell(); for (const p in D) await echt(p, D[p].alt, s, BIN.test(p));
      const neu = { ...s.dateien }; for (const p in D) if (D[p].neu === null) delete neu[p]; else neu[p] = D[p].neu;
      const t = JSON.stringify(neu); if ((await groesse(Object.values(neu))) > MAX_ALLES * 2) throw new Nein('Alle Änderungen zusammen sind zu groß. Sie müssen zuerst fest in das Spiel eingebaut werden.');
      let nr = 0; await tx(async (c) => {
        const w = await c.query("update wb2_vorschlag set stand='angenommen',von=$2,fertig=now() where id=$1 and stand='offen' returning id", [r.id, a.name]); if (!w.rows[0]) throw new Nein('Diese Änderung wartet nicht mehr.');
        nr = (await c.query('insert into wb2_stand(ver,titel,name,von,dateien,geaendert) values($1,$2,$3,$4,$5,$6) returning nr', [BASIS.ver, r.titel, r.name, a.name, t, JSON.stringify(Object.keys(D))])).rows[0].nr;
        await c.query('delete from wb2_stand where nr not in (select nr from wb2_stand order by nr desc limit 30)');
      });
      merk = null; await aktuell(); await merke(a, `Änderung ${nr} freigegeben: ${r.titel}`, r.name); return { gut: `Freigegeben. Jeder Spieler bekommt die Änderung beim nächsten Start vom Spiel.` };
    },
    async werkbank_nein(a, d) {
      nurChef(a); const grund = klar(d.grund, 300); if (grund.length < 3) throw new Nein('Schreib kurz dazu, warum. Der Entwickler sieht es.');
      const r = (await q("update wb2_vorschlag set stand='abgelehnt',antwort=$2,von=$3,fertig=now() where id=$1 and stand='offen' returning titel,name", [d.id | 0, grund, a.name])).rows[0]; if (!r) throw new Nein('Diese Änderung wartet nicht mehr.');
      await merke(a, 'Änderung abgelehnt: ' + r.titel, r.name); return { gut: 'Abgelehnt.' };
    },
    async werkbank_schalten(a, d) { // take a release back, or put it back in place
      nurChef(a); const nr = d.nr | 0; if (nr) { const r = await q('select nr from wb2_stand where nr=$1 and ver=$2', [nr, BASIS.ver]); if (!r.rows[0]) throw new Nein('Diesen Stand gibt es nicht mehr.'); }
      await q('update wb2_stand set aktiv=(nr<=$1) where ver=$2', [nr, BASIS.ver]); merk = null; await aktuell(); await merke(a, nr ? `Spiel auf Änderung ${nr} gestellt` : 'Alle Änderungen aus'); return { gut: nr ? `Das Spiel läuft jetzt mit Stand ${nr}.` : 'Das Spiel läuft jetzt ohne Änderungen.' };
    },
    async entwickler(a, d) {
      nurChef(a); const k = await ziel(d.name), an = d.an === true; if (an && G.sperre(k)) throw new Nein('Dieser Spieler ist gebannt.');
      await q('update konto set entwickler=$2 where id=$1', [k.id, an]); K.vergissKonto(k.id); await merke(a, an ? 'Entwickler-Rolle gegeben' : 'Entwickler-Rolle weggenommen', k.name);
      return { gut: an ? `${k.name} ist jetzt Entwickler.` : `${k.name} ist kein Entwickler mehr.` };
    },
  });
  const dateien = async () => (await aktuell()).dateien;
  return { SCHEMA, API, panel, darf, dateien, hole };
};
