// The front door: login happens in the launcher, with a code that is sent by e-mail.
// The mail goes out through a small Google script that runs in the owner's own Gmail account (see MAIL-SKRIPT.txt).
const crypto = require('crypto');
const env = process.env;
const URL_ = String(env.MAIL_URL || '').trim(), KEY = String(env.MAIL_SCHLUESSEL || '').trim();
const URL_OK = /^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/(u\/\d+\/)?s\/[\w-]+\/exec$/.test(URL_) || /^http:\/\/127\.0\.0\.1:\d+\//.test(URL_);
const AN = URL_OK && KEY.length >= 20;
const MINUTEN = 10, VERSUCHE = 5, TAG_MAX = 90; // a Gmail account may send to about 100 people a day
const GRUND = AN ? 'an' : !URL_ && !KEY ? 'aus (MAIL_URL und MAIL_SCHLUESSEL fehlen)' : !URL_OK ? 'aus (MAIL_URL ist nicht der Link von der Web-App, er muss auf /exec enden)' : 'aus (MAIL_SCHLUESSEL ist zu kurz)';

module.exports = (K) => {
  const { q, tx, Nein, zuviel, hash, geheim, stimmt, wer, stand, sitzung, zeichen, nameOk, pwOk, SKINS } = K;
  const SCHEMA = `
    alter table konto add column if not exists mail text not null default '';
    alter table konto add column if not exists mail_id text not null default '';
    alter table konto add column if not exists mail_ok boolean not null default false;
    alter table konto add column if not exists mitbringen boolean not null default false;
    alter table sitzung add column if not exists art text not null default '';
    create unique index if not exists k_mail on konto(mail_id) where mail_ok;`;
  const offen = new Map(); // id -> what waits for its code; only in memory, gone after ten minutes
  const tickets = new Map(); // hash -> { konto, bis }: how the launcher hands the login to the game
  const zahl = { tag: 0, n: 0, fehler: '' };
  setInterval(() => { const t = Date.now(); for (const M of [offen, tickets]) for (const [k, e] of M) if (e.bis < t) M.delete(k); }, 30000).unref();

  const mailOk = (m) => m.length <= 120 && /^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(m) && !/\.\.|^\.|\.@/.test(m);
  const glatt = (m) => String(m || '').trim().toLowerCase();
  function mailId(m) { // the same mailbox can be written in several ways at Gmail
    let [a, b] = m.split('@'); if (b === 'googlemail.com') b = 'gmail.com';
    if (b === 'gmail.com') a = a.split('+')[0].replace(/\./g, ''); return a + '@' + b;
  }
  const maske = (m) => { const [a, b] = m.split('@'); return a.slice(0, Math.min(2, a.length - 1) || 1) + '•••@' + b; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  async function senden(an, betreff, zeilen, code = '') {
    const heute = Math.floor(Date.now() / 86400000); if (zahl.tag !== heute) { zahl.tag = heute; zahl.n = 0; }
    if (zahl.n >= TAG_MAX) throw new Nein('Heute wurden schon zu viele Codes verschickt. Versuch es morgen nochmal.', 429);
    zahl.n++;
    const text = [...zeilen.slice(0, 1), ...(code ? ['', code, ''] : []), ...zeilen.slice(1), '', 'Glutkern'].join('\n');
    const html = `<div style="background:#0e1220;padding:32px 16px;font-family:Arial,sans-serif;color:#f3ede0"><div style="max-width:460px;margin:auto;background:#161c31;border-radius:12px;padding:30px"><div style="font-size:26px;font-weight:bold;color:#ffb03a">Glutkern</div><p style="font-size:16px;line-height:1.5">${esc(zeilen[0])}</p>${code ? `<div style="font-size:38px;font-weight:bold;letter-spacing:10px;background:#0a0e1a;border-radius:8px;padding:18px;text-align:center;color:#ffb03a">${code}</div>` : ''}${zeilen.slice(1).map((z) => `<p style="font-size:14px;line-height:1.5;color:#a3abc4">${esc(z)}</p>`).join('')}</div></div>`;
    let t = '';
    try {
      const r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schluessel: KEY, an, betreff, text, html }), redirect: 'follow', signal: AbortSignal.timeout(30000) });
      t = await r.text(); const j = JSON.parse(t); if (j.ok !== true) throw new Error(String(j.fehler || 'nein').slice(0, 200)); zahl.fehler = '';
    } catch (e) {
      zahl.n--; zahl.fehler = t.startsWith('<') ? 'Das Google-Skript zeigt eine Webseite statt zu antworten. Stell „Zugriff“ auf „Jeder“ und bereitstelle neu.' : e.message; console.error('E-Mail:', zahl.fehler);
      throw new Nein('Der Code konnte nicht verschickt werden. Versuch es gleich nochmal.', 502);
    }
  }
  const TEXTE = { neu: 'Willkommen! Mit diesem Code machst du dein Konto fertig:', an: 'Mit diesem Code meldest du dich an:', mail: 'Mit diesem Code gehört diese E-Mail zu deinem Konto:', weg: 'Mit diesem Code bekommst du dein neues Passwort:' };
  async function code(e) { // makes a fresh code and sends it
    if (zuviel('ma' + e.ip, 12, 3600) || (!e.blind && zuviel('mm:' + mailId(e.mail), 6, 3600))) throw new Nein('Zu viele Codes angefordert. Warte eine Stunde.', 429);
    const c = String(crypto.randomInt(1000000)).padStart(6, '0'); e.code = hash(e.id + c); e.versuche = 0; e.sende = Date.now(); e.bis = Date.now() + MINUTEN * 60000;
    if (!e.blind) await senden(e.mail, 'Dein Glutkern-Code: ' + c, [TEXTE[e.art], `Der Code gilt ${MINUTEN} Minuten. Gib ihn niemandem weiter, auch nicht dem Glutkern-Team.`, 'Du wolltest das gar nicht? Dann lösch diese E-Mail einfach.'], c);
  }
  async function warte(e) {
    if (offen.size > 5000) throw new Nein('Gerade ist viel los. Versuch es gleich nochmal.', 503);
    e.id = crypto.randomBytes(32).toString('hex'); e.mal = 1; await code(e); offen.set(e.id, e); return { schritt: 'code', id: e.id, mail: maske(e.mail) };
  }
  const hole = (id) => { const e = offen.get(String(id || '')); if (!e || e.bis < Date.now()) throw new Nein('Das hat zu lange gedauert. Fang nochmal von vorne an.', 410); return e; };
  const drin = async (id, mehr = {}) => ({ schritt: 'fertig', token: await sitzung(id), ...mehr, ...(await stand(id)) });
  async function weiter(k, ip) { // name and password were right
    if (!AN) return drin(k.id);
    if (k.mail_ok) return warte({ art: 'an', konto: k.id, mail: k.mail, ip });
    const e = { art: 'mail', konto: k.id, ip, id: crypto.randomBytes(32).toString('hex'), bis: Date.now() + 15 * 60000 }; offen.set(e.id, e); return { schritt: 'mail', id: e.id, name: k.name };
  }
  const suche = async (n) => { n = glatt(n).slice(0, 120); return (await q(n.includes('@') ? 'select * from konto where mail_ok and mail_id=$1' : 'select * from konto where klein=$1', [n.includes('@') ? mailId(n) : n])).rows[0]; };
  const LEER = '00'.repeat(16) + ':' + '00'.repeat(32);
  const besetzt = async (m, ausser = 0) => (await q('select name from konto where mail_ok and mail_id=$1 and id<>$2', [mailId(m), ausser])).rows[0];
  async function anlegen(e) {
    const rettung = AN ? '' : zeichen(16), re = await geheim(rettung || crypto.randomBytes(24).toString('hex'));
    const r = await q('insert into konto(name,klein,pw,rettung,funken,mail,mail_id,mail_ok,mitbringen) values($1,$2,$3,$4,$5,$6,$7,$8,true) on conflict do nothing returning id', [e.name, e.name.toLowerCase(), e.pw, re, K.FUNKEN_START, e.mail || '', e.mail ? mailId(e.mail) : '', !!e.mail]);
    if (!r.rows[0]) throw new Nein('Diesen Namen gibt es schon. Nimm einen anderen.'); return drin(r.rows[0].id, rettung ? { rettung } : {});
  }
  const API = {
    async tor() { return { codes: AN }; },
    async tor_neu(req, d, ip) {
      const mail = glatt(d.mail);
      if (!nameOk(d.name)) throw new Nein('Der Name braucht 3 bis 14 Zeichen, nur Buchstaben, Zahlen, - und _.');
      if (AN && !mailOk(mail)) throw new Nein('Diese E-Mail-Adresse stimmt nicht.');
      if (!pwOk(d.pw)) throw new Nein('Das Passwort braucht mindestens 8 Zeichen.');
      if (zuviel('neu' + ip, 8, 3600)) throw new Nein('Zu viele neue Konten. Versuch es später nochmal.', 429);
      if ((await q('select 1 from konto where klein=$1', [d.name.toLowerCase()])).rows[0]) throw new Nein('Diesen Namen gibt es schon. Nimm einen anderen.');
      const e = { art: 'neu', name: d.name, pw: await geheim(d.pw), mail: AN ? mail : '', ip }; return AN ? warte(e) : anlegen(e);
    },
    async tor_an(req, d, ip) {
      const n = glatt(d.name).slice(0, 120); if (zuviel('an' + ip, 30, 600) || zuviel('an:' + n, 10, 600)) throw new Nein('Zu viele Versuche. Warte 10 Minuten.', 429);
      const k = await suche(n), ok = await stimmt(String(d.pw || '').slice(0, 72), k ? k.pw : LEER); if (!k || !ok) throw new Nein('Name oder Passwort stimmt nicht.', 401);
      return weiter(k, ip);
    },
    async tor_mail(req, d) { // an account from before gets its address
      const e = hole(d.id), mail = glatt(d.mail); if (e.art !== 'mail' || e.code) throw new Nein('Fang nochmal von vorne an.', 410);
      if (!mailOk(mail)) throw new Nein('Diese E-Mail-Adresse stimmt nicht.');
      e.mail = mail; e.mal = 1; try { await code(e); } catch (x) { e.code = ''; throw x; } return { schritt: 'code', id: e.id, mail: maske(mail) };
    },
    async tor_nochmal(req, d) {
      const e = hole(d.id); if (!e.code) throw new Nein('Fang nochmal von vorne an.', 410);
      if (Date.now() - e.sende < (AN && URL_.startsWith('http:') ? 0 : 45000)) throw new Nein('Warte kurz, der Code ist noch unterwegs. Schau auch im Spam-Ordner nach.', 429);
      if (e.mal >= 3) throw new Nein('Mehr Codes gehen nicht. Fang nochmal von vorne an.', 429); e.mal++; await code(e); return { schritt: 'code', id: e.id, mail: maske(e.mail) };
    },
    async tor_code(req, d) {
      const e = hole(d.id), c = String(d.code || '').replace(/\D/g, ''); if (!e.code) throw new Nein('Fang nochmal von vorne an.', 410);
      if (++e.versuche > VERSUCHE) { offen.delete(e.id); throw new Nein('Zu oft falsch. Fang nochmal von vorne an.', 410); }
      if (c.length !== 6 || e.blind || !crypto.timingSafeEqual(Buffer.from(hash(e.id + c)), Buffer.from(e.code))) throw new Nein('Der Code stimmt nicht.', 401);
      offen.delete(e.id); const b = e.art === 'an' || e.art === 'weg' ? null : await besetzt(e.mail, e.konto || 0);
      if (b) throw new Nein(`Zu dieser E-Mail gehört schon das Konto ${b.name}. Melde dich damit an.`, 410); // only the owner of the mailbox gets to read this
      if (e.art === 'neu') return anlegen(e);
      if (e.art === 'mail') { try { await q('update konto set mail=$2,mail_id=$3,mail_ok=true where id=$1', [e.konto, e.mail, mailId(e.mail)]); } catch { throw new Nein('Zu dieser E-Mail gehört schon ein Konto.', 410); } K.vergissKonto(e.konto); if (e.alt) senden(e.alt, 'Glutkern: neue E-Mail-Adresse', ['Zu deinem Glutkern-Konto gehört jetzt eine andere E-Mail-Adresse.', 'Warst du das nicht? Dann melde dich beim Glutkern-Team.']).catch(() => {}); if (e.bleibt) return { schritt: 'geaendert', mail: maske(e.mail) }; }
      if (e.art === 'weg') { await q('update konto set pw=$2 where id=$1', [e.konto, e.pw]); await q('delete from sitzung where konto=$1', [e.konto]); K.vergissKonto(e.konto); }
      return drin(e.konto);
    },
    async tor_weg(req, d, ip) { // password forgotten: the answer never tells whether the account exists
      if (!AN) throw new Nein('Das geht gerade nur mit deinem Rettungscode.');
      if (!pwOk(d.pw)) throw new Nein('Das neue Passwort braucht mindestens 8 Zeichen.');
      const n = glatt(d.name).slice(0, 120); if (zuviel('ve' + ip, 10, 3600)) throw new Nein('Zu viele Versuche. Warte eine Stunde.', 429);
      const k = await suche(n), ok = k && k.mail_ok, e = { art: 'weg', konto: ok ? k.id : 0, mail: ok ? k.mail : 'niemand@example.invalid', pw: await geheim(d.pw), ip, blind: true }, r = await warte(e);
      if (ok && !zuviel('mm:' + k.mail_id, 6, 3600)) { const c = String(crypto.randomInt(1000000)).padStart(6, '0'); e.code = hash(e.id + c); e.blind = false; senden(k.mail, 'Dein Glutkern-Code: ' + c, [TEXTE.weg, `Der Code gilt ${MINUTEN} Minuten. Gib ihn niemandem weiter, auch nicht dem Glutkern-Team.`, 'Du wolltest das gar nicht? Dann lösch diese E-Mail einfach. Dein altes Passwort gilt weiter.'], c).catch(() => {}); }
      e.mal = 3; return { ...r, mail: n.includes('@') && mailOk(n) ? maske(n) : 'deine E-Mail-Adresse' };
    },
    async tor_rettung(req, d, ip) { // old accounts have a rescue code instead of an address
      if (!pwOk(d.pw)) throw new Nein('Das neue Passwort braucht mindestens 8 Zeichen.');
      const n = glatt(d.name).slice(0, 14); if (zuviel('ve' + ip, 10, 3600) || zuviel('ve:' + n, 5, 3600)) throw new Nein('Zu viele Versuche. Warte eine Stunde.', 429);
      const k = (await q('select * from konto where klein=$1', [n])).rows[0], ok = await stimmt(String(d.rettung || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20), k ? k.rettung : LEER);
      if (!k || !ok) throw new Nein('Name oder Rettungscode stimmt nicht.', 401);
      await q('update konto set pw=$2 where id=$1', [k.id, await geheim(d.pw)]); await q('delete from sitzung where konto=$1', [k.id]); K.vergissKonto(k.id); return weiter(k, ip);
    },
    async mail_neu(req, d, ip) { // another address for the account
      if (!AN) throw new Nein('E-Mails sind auf diesem Server noch nicht an.'); const k = await wer(req), mail = glatt(d.mail);
      if (zuviel('pw' + k.id, 8, 600) || !(await stimmt(String(d.pw || '').slice(0, 72), k.pw))) throw new Nein('Das Passwort stimmt nicht.', 403);
      if (!mailOk(mail)) throw new Nein('Diese E-Mail-Adresse stimmt nicht.');
      return warte({ art: 'mail', konto: k.id, mail, alt: k.mail_ok ? k.mail : '', bleibt: true, ip });
    },
    async ticket(req) {
      const k = await wer(req); if (tickets.size > 20000) tickets.clear();
      const t = crypto.randomBytes(32).toString('hex'); tickets.set(hash(t), { konto: k.id, bis: Date.now() + 300000 }); return { ticket: t, name: k.name };
    },
    async einloesen(req, d, ip) {
      if (zuviel('ti' + ip, 40, 600)) throw new Nein('Zu viele Versuche. Warte kurz.', 429);
      const h = hash(String(d.ticket || '')), t = tickets.get(h); tickets.delete(h); if (!t || t.bis < Date.now()) throw new Nein('Starte das Spiel nochmal aus dem Launcher.', 410);
      return { token: await sitzung(t.konto, 'spiel', 3), ...(await stand(t.konto)) };
    },
    async mitbringen(req, d) { // a new account takes along what was earned on this PC, once
      const k = await wer(req); let n = 0; if (K.MODUS === 'live') return stand(k.id);
      await tx(async (c) => {
        const r = (await c.query('update konto set mitbringen=false where id=$1 and mitbringen returning id', [k.id])).rows[0]; if (!r) return; n = 1;
        const f = Number.isInteger(d.funken) ? Math.min(20000, Math.max(0, d.funken)) : 0; await c.query('update konto set funken=greatest(funken,$2) where id=$1', [k.id, f]);
        if (Array.isArray(d.besitz)) for (const s of [...new Set(d.besitz)].filter((x) => typeof x === 'string' && Object.hasOwn(SKINS, x) && SKINS[x].stufe !== 'Team')) await c.query("insert into besitz(konto,skin,art) values($1,$2,'mitgebracht') on conflict do nothing", [k.id, s]);
      });
      return { ...(await stand(k.id)), uebernommen: n === 1 };
    },
  };
  const lage = () => ({ an: AN, grund: GRUND, heute: zahl.tag === Math.floor(Date.now() / 86400000) ? zahl.n : 0, max: TAG_MAX, fehler: zahl.fehler });
  return { SCHEMA, API, AN, GRUND, lage, maske };
};
