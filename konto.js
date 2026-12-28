// Accounts, wallet, daily shop and (switched off by default) the checkout.
// Secrets come from the hosting service's environment settings, never from a file.
const crypto = require('crypto');
const { promisify } = require('util');
const SKINS = require('./skins.json');
const scrypt = promisify(crypto.scrypt);

const env = process.env;
const DB = env.DATABASE_URL || '';
const KEY = env.STRIPE_KEY || '', HOOK = env.STRIPE_WEBHOOK || '';
const STRIPE = env.STRIPE_API || 'https://api.stripe.com';
const BASE = (env.BASE_URL || env.RENDER_EXTERNAL_URL || 'http://127.0.0.1:' + (env.PORT || 27470)).replace(/\/$/, '');
const IMPRESSUM = (env.IMPRESSUM || '').trim(), MAIL = (env.KONTAKT_MAIL || '').trim();
const TESTER = (env.TESTER || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);

const CENT_PRO_KR = 1;              // 100 Kristalle = 1 Euro, always, so nobody has to convert
const KR_MIN = 100, KR_MAX = 5000;  // per purchase
const MONAT_MAX_CENT = 10000;       // at most 100 Euro in 30 days per account
const FUNKEN_START = 1000, FUNKEN_SPIEL = 400, FUNKEN_TAG = 3000;

// Real money only when everything that belongs to it is there.
function pruefeModus() {
  if (!DB || !KEY) return ['aus', KEY ? 'Datenbank fehlt' : 'kein Bezahlkonto eingetragen'];
  if (!HOOK) return ['aus', 'STRIPE_WEBHOOK fehlt'];
  if (/^(sk|rk)_test_/.test(KEY)) return ['test', 'nur Tester: ' + (TESTER.join(', ') || 'niemand (TESTER fehlt)')];
  if (!/^(sk|rk)_live_/.test(KEY)) return ['aus', 'STRIPE_KEY hat ein falsches Format'];
  if (env.GEWERBE_OK !== 'ja') return ['aus', 'GEWERBE_OK ist nicht auf ja gestellt'];
  if (IMPRESSUM.length < 30 || !/@/.test(MAIL)) return ['aus', 'IMPRESSUM oder KONTAKT_MAIL fehlt'];
  return ['live', 'echte Zahlungen sind an'];
}
const [MODUS, GRUND] = pruefeModus();

let pool = null, bereit = false, raeume = () => 0, rauswurf = () => {}, alleRaus = () => {}, festZu = false;
const q = (t, p) => pool.query(t, p);
async function start() {
  console.log(`Konten: ${DB ? 'an' : 'aus (DATABASE_URL fehlt)'} · Codes per E-Mail: ${T.GRUND} · Bezahlen: ${MODUS} (${GRUND})`);
  if (!DB) return;
  const { Pool } = require('pg');
  const lokal = /@(localhost|127\.0\.0\.1)[:/]/.test(DB);
  pool = new Pool({ connectionString: DB.replace(/([?&])(sslmode|channel_binding)=[^&]*/g, '$1').replace(/[?&]+$/, ''), ssl: lokal ? false : { rejectUnauthorized: true }, max: 8, idleTimeoutMillis: 20000, connectionTimeoutMillis: 15000 });
  pool.on('error', (e) => console.error('Datenbank:', e.message));
  for (let i = 0; ; i++) {
    try {
      await q(`
        create table if not exists konto(id serial primary key, name text not null, klein text unique not null, pw text not null, rettung text not null,
          funken int not null default 0 check(funken>=0), kristalle int not null default 0, tag int not null default 0, tag_summe int not null default 0, letzt bigint not null default 0, am timestamptz not null default now());
        create table if not exists besitz(konto int not null references konto(id) on delete cascade, skin text not null, preis int not null default 0, art text not null default '', am timestamptz not null default now(), primary key(konto,skin));
        create table if not exists sitzung(token text primary key, konto int not null references konto(id) on delete cascade, bis timestamptz not null);
        create table if not exists bestellung(id text primary key, konto int references konto(id) on delete set null, kristalle int not null, cent int not null, stand text not null default 'neu', modus text not null,
          stripe text, zahlung text, zurueck int not null default 0, am timestamptz not null default now(), bezahlt timestamptz);
        create index if not exists b_konto on bestellung(konto); create index if not exists b_zahlung on bestellung(zahlung);
        create table if not exists widerruf(id serial primary key, bestellung text not null, name text not null, mail text not null, ergebnis text not null, am timestamptz not null default now());`);
      await q(G.SCHEMA); await q(T.SCHEMA); await q(R.SCHEMA); await q(W.SCHEMA); await G.schalterLaden();
      bereit = true; console.log('Datenbank bereit'); W.dateien().catch(() => {}); return;
    } catch (e) { console.error('Datenbank nicht erreichbar:', e.message); await new Promise((r) => setTimeout(r, Math.min(60000, 3000 * (i + 1)))); }
  }
}
async function tx(f) {
  const c = await pool.connect();
  try { await c.query('begin'); const r = await f(c); await c.query('commit'); return r; }
  catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}

// ---------- shop of the day ----------
const tag = () => Math.floor(Date.now() / 86400000);
function mischen(L, seed) {
  const a = [...L];
  for (let k = a.length - 1; k > 0; k--) { const h = crypto.createHash('sha256').update(seed + ':' + k).digest().readUInt32BE(0) % (k + 1); [a[k], a[h]] = [a[h], a[k]]; }
  return a;
}
function wahl(art, n, d, bis = 7) { // bis = newest version whose skins this game knows
  const L = Object.keys(SKINS).filter((k) => SKINS[k].art === art && SKINS[k].stufe !== 'OG' && SKINS[k].stufe !== 'Pfad' && SKINS[k].stufe !== 'Team' && (SKINS[k].ab || 0) <= bis), out = [];
  for (let i = d * n; out.length < n; i++) {
    const p = mischen(L, art + Math.floor(i / L.length)); let j = i % L.length;
    while (out.includes(p[j])) j = (j + 1) % L.length;
    out.push(p[j]);
  }
  return out;
}
const TEAM = Object.keys(SKINS).filter((k) => SKINS[k].stufe === 'Team');
const OG = Object.keys(SKINS).filter((k) => SKINS[k].stufe === 'OG'), ogs = (bis) => (bis > 7 ? Object.keys(SKINS).filter((k) => SKINS[k].stufe === 'OG' && (SKINS[k].ab || 0) <= bis) : OG);
const angebot = (d = tag(), bis = 7) => [ogs(bis)[d % ogs(bis).length], ...wahl('fig', 8, d, bis), ...wahl('waf', 9, d, bis), ...wahl('hac', 3, d, bis), ...wahl('gle', 3, d, bis)];
const angebotAlt = (d = tag()) => [...wahl('fig', 4, d, 0), ...wahl('waf', 6, d, 0), ...wahl('hac', 3, d, 0), ...wahl('gle', 3, d, 0)]; // games before 5.0 do not know the new skins
const klein = (L) => [...L.filter((k) => SKINS[k].art === 'fig').slice(0, 2), ...L.filter((k) => SKINS[k].art === 'waf').slice(0, 4)]; // what games before 3.2 can show
const modusFuer = (name) => (MODUS === 'test' ? (TESTER.includes(name.toLowerCase()) ? 'test' : 'aus') : MODUS);
function preis(id, modus) { // f = Funken (earned), k = Kristalle (bought)
  const s = SKINS[id];
  if (modus === 'aus') return { f: s.funken, k: 0 };
  return { f: 0, k: s.kristalle }; // with payment on, skins cost Kristalle only
}
const laden = (modus) => ({ tag: tag(), konten: bereit, modus, angebot: klein(angebotAlt()), angebot2: angebotAlt(), angebot3: angebot(tag(), 5), angebot4: angebot(), angebot5: angebot(tag(), 8), preise: Object.fromEntries(Object.keys(SKINS).map((k) => [k, preis(k, modus)])), kr_pro_euro: 100 / CENT_PRO_KR, kr_min: KR_MIN, kr_max: KR_MAX });

// ---------- small helpers ----------
class Nein extends Error { constructor(t, c = 400) { super(t); this.code = c; } }
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const zeichen = (n) => Array.from({ length: n }, () => ABC[crypto.randomInt(ABC.length)]).join('');
const bremse = new Map();
function zuviel(k, max, sek) {
  const t = Date.now(), e = bremse.get(k);
  if (!e || e.bis < t) { bremse.set(k, { n: 1, bis: t + sek * 1000 }); return false; }
  return ++e.n > max;
}
setInterval(() => { const t = Date.now(); for (const [k, e] of bremse) if (e.bis < t) bremse.delete(k); }, 60000).unref();
let laufend = 0;
async function kdf(pw, salz) {
  if (laufend > 20) throw new Nein('Gerade ist viel los. Versuch es gleich nochmal.', 503);
  laufend++; try { return await scrypt(pw, salz, 32, { N: 16384, r: 8, p: 1 }); } finally { laufend--; }
}
const geheim = async (pw) => { const s = crypto.randomBytes(16); return s.toString('hex') + ':' + (await kdf(pw, s)).toString('hex'); };
async function stimmt(pw, g) { const [s, h] = g.split(':'); return crypto.timingSafeEqual(await kdf(pw, Buffer.from(s, 'hex')), Buffer.from(h, 'hex')); }
const nameOk = (n) => typeof n === 'string' && /^[A-Za-z0-9ÄÖÜäöüß_\-]{3,14}$/.test(n);
const pwOk = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 72;
const kMerk = new Map(); // login token -> { t, k }, one minute, only for calls that change nothing
const vergissKonto = (id) => { for (const [t, m] of kMerk) if (m.k.id === id) kMerk.delete(t); };
async function wer(req, merk = false, gesperrtOk = false) {
  const t = String(req.headers.authorization || '').replace(/^Bearer /, '');
  if (!/^[0-9a-f]{64}$/.test(t)) throw new Nein('Bitte melde dich an.', 401);
  const h = hash(t), m = kMerk.get(h); let k = merk && m && Date.now() - m.t < 60000 ? m.k : null;
  if (!k) {
    k = (await q('select k.* from sitzung s join konto k on k.id=s.konto where s.token=$1 and s.bis>now()', [h])).rows[0];
    if (!k) throw new Nein('Bitte melde dich neu an.', 401);
    if (kMerk.size > 5000) kMerk.clear(); kMerk.set(h, { t: Date.now(), k });
    const g = String(req.headers['x-geraet'] || '');
    if (/^[0-9a-f]{64}$/.test(g) && g !== k.geraet) { k.geraet = g; await q('update konto set geraet=$2 where id=$1', [k.id, g]); }
  }
  const s = gesperrtOk ? null : G.sperre(k) || (k.geraet && !G.rolle(k) ? await G.geraetSperre(k.geraet) : null);
  if (s) { const e = new Nein(`Du bist gebannt (${s.bis}). Grund: ${s.grund}`, 403); e.sperre = s; throw e; }
  return k;
}
async function sitzung(id, art = '', tage = 60) {
  const t = crypto.randomBytes(32).toString('hex');
  await q("insert into sitzung(token,konto,bis,art) values($1,$2,now()+$4*interval '1 day',$3)", [hash(t), id, art, tage]);
  await q('delete from sitzung where konto=$1 and art=$2 and token not in (select token from sitzung where konto=$1 and art=$2 order by bis desc limit 5)', [id, art]);
  return t;
}
async function stand(id) {
  const v = (await q('select * from konto where id=$1', [id])).rows[0], c = await G.creatorVon(v), k = { name: v.name, funken: v.funken, kristalle: v.kristalle, rolle: G.rolle(v), entwickler: W.darf(v), creator: c ? c.code : '', mail: v.mail_ok ? T.maske(v.mail) : '', mitbringen: v.mitbringen === true };
  const b = (await q('select skin from besitz where konto=$1', [id])).rows.map((r) => r.skin); if (W.darf(v)) b.push(...TEAM); // comes with the role and goes with it
  const o = (await q("select id,kristalle,cent,stand,to_char(bezahlt,'DD.MM.YYYY') am from bestellung where konto=$1 and stand<>'neu' order by bezahlt desc limit 6", [id])).rows;
  return { ...k, besitz: b, bestellungen: o, laden: laden(modusFuer(k.name)) };
}
// Skins of a login token, for the relay: null = nobody checks (no money involved)
async function besitzVon(token) {
  if (MODUS !== 'live' || !bereit) return null;
  try { return (await q('select b.skin from sitzung s join besitz b on b.konto=s.konto where s.token=$1 and s.bis>now()', [hash(String(token || ''))])).rows.map((r) => r.skin); } catch { return []; }
}

// ---------- API for the game ----------
const API = {
  async laden() { return laden(MODUS === 'live' ? 'live' : 'aus'); },
  async neu(req, d, ip) {
    if (!nameOk(d.name)) throw new Nein('Der Name braucht 3 bis 14 Zeichen, nur Buchstaben, Zahlen, - und _.');
    if (!pwOk(d.pw)) throw new Nein('Das Passwort braucht mindestens 8 Zeichen.');
    if (zuviel('neu' + ip, 5, 3600)) throw new Nein('Zu viele neue Konten. Versuch es später nochmal.', 429);
    const rettung = zeichen(16); let funken = FUNKEN_START, skins = [];
    if (MODUS !== 'live') { // what was earned without an account comes along, as long as no money is involved
      if (Number.isInteger(d.funken)) funken = Math.min(20000, Math.max(0, d.funken));
      if (Array.isArray(d.besitz)) skins = [...new Set(d.besitz)].filter((x) => typeof x === 'string' && Object.hasOwn(SKINS, x) && SKINS[x].stufe !== 'Team');
    }
    const pw = await geheim(d.pw), re = await geheim(rettung);
    const id = await tx(async (c) => {
      const r = await c.query('insert into konto(name,klein,pw,rettung,funken) values($1,$2,$3,$4,$5) on conflict(klein) do nothing returning id', [d.name, d.name.toLowerCase(), pw, re, funken]);
      if (!r.rows[0]) throw new Nein('Diesen Namen gibt es schon.');
      for (const s of skins) await c.query("insert into besitz(konto,skin,art) values($1,$2,'mitgebracht')", [r.rows[0].id, s]);
      return r.rows[0].id;
    });
    return { token: await sitzung(id), rettung, ...(await stand(id)) };
  },
  async anmelden(req, d, ip) {
    const n = String(d.name || '').toLowerCase().slice(0, 14);
    if (zuviel('an' + ip, 30, 600) || zuviel('an:' + n, 10, 600)) throw new Nein('Zu viele Versuche. Warte 10 Minuten.', 429);
    const k = (await q('select * from konto where klein=$1', [n])).rows[0];
    const ok = await stimmt(String(d.pw || '').slice(0, 72), k ? k.pw : '00'.repeat(16) + ':' + '00'.repeat(32));
    if (!k || !ok) throw new Nein('Name oder Passwort stimmt nicht.', 401);
    return { token: await sitzung(k.id), ...(await stand(k.id)) };
  },
  async vergessen(req, d, ip) {
    const n = String(d.name || '').toLowerCase().slice(0, 14);
    if (!pwOk(d.pw)) throw new Nein('Das neue Passwort braucht mindestens 8 Zeichen.');
    if (zuviel('ve' + ip, 10, 3600) || zuviel('ve:' + n, 5, 3600)) throw new Nein('Zu viele Versuche. Warte eine Stunde.', 429);
    const k = (await q('select * from konto where klein=$1', [n])).rows[0];
    const ok = await stimmt(String(d.rettung || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20), k ? k.rettung : '00'.repeat(16) + ':' + '00'.repeat(32));
    if (!k || !ok) throw new Nein('Name oder Rettungscode stimmt nicht.', 401);
    const rettung = zeichen(16);
    await q('update konto set pw=$2,rettung=$3 where id=$1', [k.id, await geheim(d.pw), await geheim(rettung)]); await q('delete from sitzung where konto=$1', [k.id]);
    return { token: await sitzung(k.id), rettung, ...(await stand(k.id)) };
  },
  async ich(req) { return stand((await wer(req)).id); },
  async abmelden(req) { await wer(req, false, true); await q('delete from sitzung where token=$1', [hash(String(req.headers.authorization).slice(7))]); return {}; },
  async loeschen(req, d) {
    const k = await wer(req, false, true);
    if (zuviel('lo' + k.id, 5, 600) || !(await stimmt(String(d.pw || '').slice(0, 72), k.pw))) throw new Nein('Das Passwort stimmt nicht.', 401);
    await q('delete from konto where id=$1', [k.id]); return {};
  },
  async verdienen(req, d) {
    const k = await wer(req), n = d.n, chef = TESTER.includes(k.klein) && MODUS !== 'live';
    if (!Number.isSafeInteger(n) || n <= 0) throw new Nein('Ungültig.');
    await tx(async (c) => {
      const r = (await c.query('select tag,tag_summe,letzt from konto where id=$1 for update', [k.id])).rows[0], heute = tag(), t = Date.now();
      if (!chef && t - Number(r.letzt) < 45000) throw new Nein('Zu schnell.', 429);
      const summe = r.tag === heute ? r.tag_summe : 0, plus = chef ? Math.min(n, 5000) : Math.max(0, Math.min(n, FUNKEN_SPIEL, FUNKEN_TAG - summe));
      await c.query('update konto set funken=least(funken+$2,1000000),tag=$3,tag_summe=$4,letzt=$5 where id=$1', [k.id, plus, heute, summe + plus, t]);
    });
    return stand(k.id);
  },
  async kaufen(req, d) {
    const k = await wer(req), id = String(d.skin || ''), mit = d.mit === 'k' ? 'kristalle' : 'funken';
    if (!Object.hasOwn(SKINS, id) || SKINS[id].stufe === 'Pfad' || !(angebot().includes(id) || angebot(tag(), 8).includes(id) || angebot(tag(), 5).includes(id) || angebotAlt().includes(id))) throw new Nein('Das gibt es heute nicht im Laden.');
    const p = preis(id, modusFuer(k.name))[mit === 'kristalle' ? 'k' : 'f'];
    if (!p) throw new Nein('Dafür kann man das nicht kaufen.');
    if (d.preis !== p) throw new Nein('Der Preis hat sich geändert. Schau nochmal nach.', 409); // buyers pay exactly what they saw
    await tx(async (c) => {
      const r = (await c.query(`select ${mit} as geld from konto where id=$1 for update`, [k.id])).rows[0];
      if ((await c.query('select 1 from besitz where konto=$1 and skin=$2', [k.id, id])).rows[0]) throw new Nein('Das gehört dir schon.');
      if (r.geld < p) throw new Nein('Dafür reicht es noch nicht.');
      await c.query(`update konto set ${mit}=${mit}-$2 where id=$1`, [k.id, p]);
      await c.query('insert into besitz(konto,skin,preis,art) values($1,$2,$3,$4)', [k.id, id, p, mit]);
      await G.gekauft(c, k, mit, p);
    });
    return stand(k.id);
  },
  async kasse(req, d) {
    const k = await wer(req), modus = modusFuer(k.name), kr = d.kristalle;
    if (modus === 'aus') throw new Nein('Kristalle kann man noch nicht kaufen.');
    if (!Number.isInteger(kr) || kr < KR_MIN || kr > KR_MAX) throw new Nein(`Zwischen ${KR_MIN} und ${KR_MAX} Kristalle.`);
    if (zuviel('ka' + k.id, 20, 3600)) throw new Nein('Zu viele Versuche. Warte etwas.', 429);
    await grenze(k.id, kr * CENT_PRO_KR);
    const id = 'GK-' + zeichen(12);
    await q('insert into bestellung(id,konto,kristalle,cent,modus) values($1,$2,$3,$4,$5)', [id, k.id, kr, kr * CENT_PRO_KR, modus]);
    return { url: `${BASE}/kasse/${id}` };
  },
};
const G = require('./gemein')({ q, tx, Nein, zuviel, hash, geheim, stimmt, SKINS, wer, stand, vergissKonto, sicher: BASE.startsWith('https'), bereit: () => bereit, raeume: () => raeume(), mail: () => T.lage(), alleRaus: () => alleRaus(), festZu: () => festZu, rauswurf: (...x) => rauswurf(...x) });
Object.assign(API, G.API);
const R = require('./rang')({ q, tx, Nein, zuviel, wer, stand, SKINS, bereit: () => bereit });
G.dazu(R.ADMIN);
const W = require('./werkbank')({ q, tx, Nein, zuviel, wer, G, vergissKonto, SKINS });
G.dazu(W.panel);
const T = require('./tor')({ q, tx, Nein, zuviel, hash, geheim, stimmt, wer, stand, sitzung, zeichen, nameOk, pwOk, SKINS, vergissKonto, FUNKEN_START, MODUS });
if (T.AN) for (const w of ['neu', 'anmelden', 'vergessen']) API[w] = async () => { throw new Nein('Anmelden geht jetzt im Launcher Funkenwerk. Starte das Spiel von dort.'); }; // no way around the code
Object.assign(API, T.API); Object.assign(API, R.API); Object.assign(API, W.API);
async function grenze(konto, cent) {
  const s = Number((await q("select coalesce(sum(cent),0) s from bestellung where konto=$1 and stand='bezahlt' and bezahlt>now()-interval '30 days'", [konto])).rows[0].s);
  if (s + cent > MONAT_MAX_CENT) throw new Nein(`Mehr als ${MONAT_MAX_CENT / 100} € in 30 Tagen geht nicht. Das schützt vor zu hohen Ausgaben.`);
}

// ---------- payment ----------
async function stripe(pfad, felder) {
  const r = await fetch(STRIPE + '/v1/' + pfad, { method: 'POST', headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/x-www-form-urlencoded', ...(felder._einmal ? { 'Idempotency-Key': felder._einmal } : {}) }, body: new URLSearchParams(Object.entries(felder).filter(([k]) => k !== '_einmal')), signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (!r.ok) { console.error('Stripe:', j.error && j.error.type, j.error && j.error.code); throw new Nein('Der Bezahldienst antwortet gerade nicht. Es wurde nichts abgebucht.', 502); }
  return j;
}
function unterschrift(roh, kopf) {
  const teile = String(kopf || '').split(',').map((x) => x.split('=')), t = (teile.find((x) => x[0] === 't') || [])[1];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const soll = crypto.createHmac('sha256', HOOK).update(t + '.').update(roh).digest();
  return teile.some(([k, v]) => { if (k !== 'v1' || !/^[0-9a-f]{64}$/.test(v || '')) return false; return crypto.timingSafeEqual(Buffer.from(v, 'hex'), soll); });
}
async function meldung(e) {
  const o = e.data && e.data.object;
  if (!o || (MODUS === 'live') !== !!e.livemode) return;
  if ((e.type === 'checkout.session.completed' && o.payment_status === 'paid') || e.type === 'checkout.session.async_payment_succeeded') {
    await tx(async (c) => {
      const b = (await c.query('select * from bestellung where id=$1 for update', [String((o.metadata || {}).bestellung || '')])).rows[0];
      if (!b || b.stand !== 'neu') return;
      if (o.amount_total !== b.cent || o.currency !== 'eur') return console.error('Betrag passt nicht:', b.id);
      await c.query("update bestellung set stand='bezahlt',bezahlt=now(),zahlung=$2 where id=$1", [b.id, String(o.payment_intent || '')]);
      if (b.konto) await c.query('update konto set kristalle=kristalle+$2 where id=$1', [b.konto, b.kristalle]);
    });
  } else if (e.type === 'charge.refunded' || e.type === 'charge.dispute.created') {
    const betrag = e.type === 'charge.refunded' ? o.amount_refunded : o.amount;
    await tx(async (c) => {
      const b = (await c.query("select * from bestellung where zahlung=$1 and zahlung<>'' for update", [String(o.payment_intent || '')])).rows[0];
      if (!b) return;
      const ziel = Math.min(b.kristalle, Math.ceil((betrag / b.cent) * b.kristalle)), weg = ziel - b.zurueck;
      if (weg <= 0) return;
      await c.query('update bestellung set zurueck=$2,stand=$3 where id=$1', [b.id, ziel, ziel >= b.kristalle ? 'erstattet' : b.stand]);
      if (b.konto) await c.query('update konto set kristalle=kristalle-$2 where id=$1', [b.konto, weg]);
    });
  }
}

// ---------- web pages ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const euro = (c) => (c / 100).toFixed(2).replace('.', ',') + ' €';
const seite = (titel, inhalt) => `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(titel)} · Glutkern</title>
<style>body{margin:0;background:#0e1220;color:#f3ede0;font:18px/1.55 system-ui,sans-serif}main{max-width:620px;margin:0 auto;padding:40px 22px 30px}h1{font-size:36px;line-height:1.15;margin:0 0 18px}b.p{font-size:30px;color:#ffb03a}.k{background:#171d33;border-radius:10px;padding:20px 22px;margin:20px 0}label{display:block;margin:14px 0}input[type=text],input[type=email]{display:block;box-sizing:border-box;width:100%;margin-top:6px;padding:12px;font:inherit;border-radius:8px;border:2px solid #394262;background:#0e1220;color:inherit}input[type=checkbox]{width:20px;height:20px;vertical-align:-4px;margin-right:10px;accent-color:#ffb03a}button,a.b{display:inline-block;font:700 19px system-ui;background:#ffb03a;color:#0e1220;border:0;border-radius:8px;padding:15px 26px;cursor:pointer;text-decoration:none}a{color:#ffcf7d}.test{background:#7a2f12;padding:12px 18px;border-radius:8px}footer{max-width:620px;margin:0 auto;padding:0 22px 40px;font-size:16px;color:#aeb4c6}footer a{margin-right:18px}:focus-visible{outline:3px solid #7db4ff;outline-offset:2px}</style>
<main>${inhalt}</main><footer><a href="/widerruf"><b>Vertrag widerrufen</b></a><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></footer></html>`;
const testhinweis = MODUS === 'test' ? '<p class="test"><b>Testbetrieb:</b> Hier fließt kein echtes Geld.</p>' : '';
const WIDERRUF_INFO = `<p>Du kannst den Kauf 14 Tage lang ohne Grund widerrufen. Kristalle, die du noch nicht ausgegeben hast, bekommst du als Geld zurück.</p>`;
async function kasseSeite(id, fehler = '') {
  const b = (await q('select b.*,k.name from bestellung b join konto k on k.id=b.konto where b.id=$1', [id])).rows[0];
  if (!b) throw new Nein('Diese Bestellung gibt es nicht.', 404);
  if (b.stand !== 'neu') return seite('Bezahlt', `<h1>Diese Bestellung ist schon bezahlt</h1><p>Du kannst das Fenster schließen und weiterspielen.</p>`);
  return seite('Kasse', `<h1>Kasse</h1>${testhinweis}${fehler ? `<p class="test">${esc(fehler)}</p>` : ''}
<div class="k">${b.kristalle} Kristalle für das Konto <b>${esc(b.name)}</b><br><b class="p">${euro(b.cent)}</b> einmalig, kein Abo<br><small>100 Kristalle kosten immer 1,00 €. Mit Kristallen kaufst du Skins. Sie machen dich im Spiel nicht stärker.</small></div>
${WIDERRUF_INFO}<form method="post"><label><input type="checkbox" name="alt" value="1" required>Ich bin mindestens 18 Jahre alt, oder meine Eltern haben diesem Kauf zugestimmt.</label>
<label><input type="checkbox" name="wid" value="1" required>Die Kristalle sollen sofort auf mein Konto kommen. Ich weiß, dass ich ausgegebene Kristalle nicht zurückgeben kann.</label>
<button>Zahlungspflichtig bestellen</button></form><p><small>Bestellnummer ${esc(b.id)}. Bezahlt wird beim Dienst Stripe. Deine Kartendaten sehen wir nicht.</small></p>`);
}
async function losgehts(id, f) {
  if (f.alt !== '1' || f.wid !== '1') return [200, await kasseSeite(id, 'Bitte bestätige beide Punkte.')];
  const b = (await q("select * from bestellung where id=$1 and stand='neu' and am>now()-interval '1 day'", [id])).rows[0];
  if (!b || !b.konto || MODUS === 'aus' || b.modus !== MODUS) throw new Nein('Diese Bestellung ist abgelaufen. Starte sie im Spiel neu.', 404);
  await grenze(b.konto, b.cent);
  const s = await stripe('checkout/sessions', { _einmal: 'k-' + id + '-' + Math.floor(Date.now() / 1800000), mode: 'payment', locale: 'de', success_url: `${BASE}/danke`, cancel_url: `${BASE}/kasse/${id}`, 'line_items[0][quantity]': 1, 'line_items[0][price_data][currency]': 'eur', 'line_items[0][price_data][unit_amount]': b.cent, 'line_items[0][price_data][product_data][name]': `${b.kristalle} Kristalle für Glutkern`, 'metadata[bestellung]': id, 'payment_intent_data[description]': `Glutkern ${id}: ${b.kristalle} Kristalle` });
  await q('update bestellung set stripe=$2 where id=$1', [id, s.id]);
  if (!/^https:\/\//.test(s.url) && STRIPE.startsWith('https')) throw new Nein('Der Bezahldienst antwortet gerade nicht.', 502);
  return [303, s.url];
}
const widerrufSeite = (f = {}, t = '') => seite('Vertrag widerrufen', `<h1>Vertrag widerrufen</h1>${t}${WIDERRUF_INFO}
<form method="post"><label>Dein Kontoname<input type="text" name="name" maxlength="14" required value="${esc(f.name || '')}"></label><label>Bestellnummer (im Spiel unter Konto, fängt mit GK- an)<input type="text" name="nr" maxlength="20" required value="${esc(f.nr || '')}"></label><label>E-Mail für die Bestätigung<input type="email" name="mail" maxlength="120" required value="${esc(f.mail || '')}"></label>
${f.stufe ? '<input type="hidden" name="ja" value="1"><p><b>Willst du diesen Kauf wirklich widerrufen?</b></p><button>Widerruf bestätigen</button>' : '<button>Vertrag widerrufen</button>'}</form>`);
async function widerrufen(f, ip) {
  const nr = String(f.nr || '').trim().toUpperCase(), name = String(f.name || '').trim().slice(0, 14), mail = String(f.mail || '').trim().slice(0, 120);
  if (f.ja !== '1') return widerrufSeite({ name, nr, mail, stufe: 1 });
  if (zuviel('wi' + ip, 10, 3600)) throw new Nein('Zu viele Versuche. Warte eine Stunde.', 429);
  if (!/^GK-[A-Z0-9]{12}$/.test(nr) || !/^\S+@\S+\.\S+$/.test(mail)) return widerrufSeite({ name, nr, mail }, '<p class="test">Prüfe bitte Bestellnummer und E-Mail.</p>');
  // take the crystals first, then send the money back; the refund itself is idempotent
  const r = await tx(async (c) => {
    const b = (await c.query("select b.*,k.kristalle haben,(b.bezahlt>now()-interval '14 days') frist from bestellung b join konto k on k.id=b.konto where b.id=$1 and k.klein=$2 for update", [nr, name.toLowerCase()])).rows[0];
    let e = 'hand', g = 0;
    if (b && b.stand === 'bezahlt' && b.frist && b.zahlung) {
      g = Math.min(b.kristalle - b.zurueck, Math.max(0, b.haben));
      if (g > 0) { e = 'erstattung'; await c.query('update konto set kristalle=kristalle-$2 where id=$1', [b.konto, g]); await c.query('update bestellung set zurueck=zurueck+$2,stand=case when zurueck+$2>=kristalle then \'erstattet\' else stand end where id=$1', [nr, g]); }
    }
    const w = (await c.query('insert into widerruf(bestellung,name,mail,ergebnis) values($1,$2,$3,$4) returning id', [nr, name, mail, e])).rows[0].id;
    return { e, g, zahlung: b && b.zahlung, w };
  });
  if (r.e === 'erstattung') {
    try { await stripe('refunds', { _einmal: 'w-' + r.w, payment_intent: r.zahlung, amount: r.g * CENT_PRO_KR, 'metadata[bestellung]': nr }); }
    catch { await q("update widerruf set ergebnis='geld offen' where id=$1", [r.w]); console.error('Erstattung von Hand noetig, Widerruf', r.w); r.e = 'hand'; }
  }
  const zeit = new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin' });
  return seite('Widerruf eingegangen', `<h1>Dein Widerruf ist eingegangen</h1><div class="k">Bestellung ${esc(nr)}<br>Konto ${esc(name)}<br>Eingang: ${esc(zeit)}<br>Vorgang W${r.w}</div><p>${r.e === 'erstattung' ? `Du bekommst <b>${euro(r.g * CENT_PRO_KR)}</b> zurück, auf demselben Weg, wie du bezahlt hast.` : 'Wir prüfen ihn und melden uns per E-Mail.'}</p><p>Speichere diese Seite als Beleg.</p>`);
}
const IMPRESSUM_SEITE = seite('Impressum', `<h1>Impressum</h1><p>${IMPRESSUM ? esc(IMPRESSUM).replace(/\\n|\n/g, '<br>') + (MAIL ? '<br>E-Mail: ' + esc(MAIL) : '') : 'Hier wird noch nichts verkauft. Vor dem Start kommt hier die Anschrift des Anbieters hin.'}</p>`);
const DATENSCHUTZ_SEITE = seite('Datenschutz', `<h1>Datenschutz</h1><p>Für dein Konto speichern wir: deinen Spielnamen, dein Passwort und deinen Rettungscode (nur verschlüsselt als Prüfwert), deine Funken, Kristalle, Skins, Käufe und Freunde. Damit wir Betrüger aussperren können, merken wir uns einen Prüfwert deines PCs. Daraus kann man nicht lesen, wer du bist. Wenn die Anmeldung mit Code an ist, speichern wir auch deine E-Mail-Adresse. Wir nutzen sie nur für die Anmeldung, für ein neues Passwort und für wichtige Nachrichten zu deinem Konto. Andere Spieler sehen sie nicht. Verschickt werden die E-Mails über Google (Gmail).</p><p>Beim Spielen leitet der Server die Spieldaten weiter und speichert sie nicht. Die IP-Adresse nutzen wir kurz, um Missbrauch zu bremsen.</p><p>Dein Konto löschst du im Spiel unter „Konto“. Dann ist auch deine E-Mail-Adresse weg. Kaufbelege müssen nach dem Gesetz länger aufbewahrt werden, dann ohne deinen Namen.</p><p>Der Server läuft bei Render, die Datenbank bei Neon, bezahlt wird über Stripe.</p>${MAIL ? `<p>Fragen: ${esc(MAIL)}</p>` : ''}`);

// ---------- http ----------
const lesen = (req, max) => new Promise((ok, nein) => { let n = 0; const t = []; req.on('data', (d) => { n += d.length; if (n > max) { nein(new Nein('Zu groß.', 413)); req.destroy(); } else t.push(d); }); req.on('end', () => ok(Buffer.concat(t))); req.on('error', nein); });
async function http(req, res, ip) { // true when the request was handled here
  const pfad = req.url.split('?')[0], post = req.method === 'POST', api = pfad.startsWith('/api/');
  if (await G.http(req, res, ip, pfad, lesen)) return true;
  if (!api && !/^\/(kasse\/|danke$|widerruf$|impressum$|datenschutz$|stripe$)/.test(pfad)) return false;
  const weg = (c, typ, t, h = {}) => { res.writeHead(c, { 'Content-Type': typ + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", ...h }); res.end(t); };
  const html = (t, c = 200) => weg(c, 'text/html', t), json = (o, c = 200) => weg(c, 'application/json', JSON.stringify(o));
  try {
    if (zuviel('alle' + ip, 300, 60)) throw new Nein('Zu viele Anfragen. Warte kurz.', 429);
    if (pfad === '/impressum') return html(IMPRESSUM_SEITE), true;
    if (pfad === '/datenschutz') return html(DATENSCHUTZ_SEITE), true;
    if (pfad === '/danke') return html(seite('Danke', `<h1>Danke!</h1>${testhinweis}<p>Deine Kristalle sind in wenigen Sekunden im Spiel. Du kannst das Fenster schließen.</p>`)), true;
    if (pfad === '/widerruf' && !post) return html(widerrufSeite()), true;
    if (!bereit && pfad !== '/api/laden') throw new Nein(DB ? 'Die Konten starten gerade. Versuch es gleich nochmal.' : 'Konten gibt es auf diesem Server noch nicht.', 503);
    if (pfad === '/stripe') {
      const roh = await lesen(req, 300000);
      if (!post || MODUS === 'aus' || !unterschrift(roh, req.headers['stripe-signature'])) return json({ fehler: 'nein' }, 400), true;
      await meldung(JSON.parse(roh)); return json({ ok: 1 }), true;
    }
    if (api) {
      const f = API[pfad.slice(5)];
      if (!Object.hasOwn(API, pfad.slice(5)) || !post) throw new Nein('Gibt es nicht.', 404);
      let d = {};
      try { d = JSON.parse((await lesen(req, pfad === '/api/werkbank_senden' ? 14000000 : /_inhalt$|_holen$/.test(pfad) ? 60000 : 6000)).toString() || '{}'); } catch (e) { if (e instanceof Nein) throw e; throw new Nein('Ungültig.'); }
      return json(await f(req, d && typeof d === 'object' ? d : {}, ip)), true;
    }
    const form = post ? Object.fromEntries(new URLSearchParams((await lesen(req, 4000)).toString())) : {};
    if (pfad === '/widerruf') return html(await widerrufen(form, ip)), true;
    const id = pfad.slice(7);
    if (!/^GK-[A-Z0-9]{12}$/.test(id)) throw new Nein('Diese Bestellung gibt es nicht.', 404);
    if (!post) return html(await kasseSeite(id)), true;
    const [c, t] = await losgehts(id, form);
    return c === 303 ? weg(303, 'text/plain', '', { Location: t }) : html(t), true;
  } catch (e) {
    const c = e instanceof Nein ? e.code : 500, t = e instanceof Nein ? e.message : 'Da ging etwas schief. Versuch es gleich nochmal.';
    if (c === 500) console.error(pfad, e.message);
    if (!res.headersSent) api || pfad === '/stripe' ? json({ fehler: t, ...(e.sperre ? { gesperrt: e.sperre } : {}) }, c) : html(seite('Fehler', `<h1>Das hat nicht geklappt</h1><p>${esc(t)}</p>`), c);
    return true;
  }
}
// Who is behind this connection, and is the door closed for him
async function einlass(token, geraet) {
  if (!bereit) return { besitz: null };
  try {
    const g = /^[0-9a-f]{64}$/.test(String(geraet || '')) ? geraet : ''; let k = null;
    if (/^[0-9a-f]{64}$/.test(String(token || ''))) k = (await q('select k.* from sitzung s join konto k on k.id=s.konto where s.token=$1 and s.bis>now()', [hash(token)])).rows[0];
    const s = (k && G.sperre(k)) || (g && !(k && G.rolle(k)) ? await G.geraetSperre(g) : null);
    return { besitz: await besitzVon(token), konto: k ? k.id : 0, geraet: g, sperre: s, team: !!(k && G.rolle(k)) };
  } catch { return { besitz: MODUS === 'live' ? [] : null }; }
}
const verbinde = (r, w, alle, fest) => { raeume = r; rauswurf = w; alleRaus = alle; festZu = fest; };
const zustand = () => (DB && !bereit ? null : G.zustand()); // null = not known yet
const neuigkeiten = async () => { try { return bereit ? await G.neuigkeiten() : []; } catch { return []; } };
module.exports = { anzahl: () => G.anzahl(), start, http, besitzVon, einlass, verbinde, neuigkeiten, zustand, MODUS };
