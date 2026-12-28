// Friends, gifts, news, creator codes, bans and the admin panel.
// Roles: '' player, 'admin', 'manager' (may appoint admins). The names in CHEF are always managers.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PANEL = fs.readFileSync(path.join(__dirname, 'panel.html'), 'utf8');
const CHEF = (process.env.CHEF || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
const FREUNDE_MAX = 100, CREATOR_TAGE = 14, CREATOR_ANTEIL = 0.05;

module.exports = (K) => { // K: what konto.js lends us
  const { q, tx, Nein, zuviel, hash, geheim, stimmt, SKINS, wer } = K;
  const online = new Map();   // account id -> { t, name, wo, code }
  const freundeVon = new Map(); // account id -> { t, L } short memory, so a heartbeat costs no query
  const einladung = new Map(); // account id -> [{ von, code, t }]
  let news = { t: 0, L: [] };
  let schalter = { zu: false, text: '', von: '', am: '', bis: 0 }; // the game is closed for everybody but the team
  const istChef = (k) => CHEF.includes(k.klein); // the owner
  const rolle = (k) => (CHEF.includes(k.klein) ? 'manager' : k.rolle || '');
  const wann = (d) => (d ? new Date(d).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const klar = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, n);
  const SCHEMA = `
    alter table konto add column if not exists rolle text not null default '';
    alter table konto add column if not exists sperre_bis timestamptz;
    alter table konto add column if not exists sperre_grund text not null default '';
    alter table konto add column if not exists geraet text not null default '';
    alter table konto add column if not exists creator text not null default '';
    alter table konto add column if not exists creator_bis timestamptz;
    alter table konto add column if not exists zuletzt timestamptz;
    create table if not exists sperre_geraet(geraet text primary key, konto int references konto(id) on delete cascade, bis timestamptz not null, grund text not null default '');
    create table if not exists geschenk(id serial primary key, konto int not null references konto(id) on delete cascade, von text not null, skin text not null default '', funken int not null default 0, text text not null default '', gesehen boolean not null default false, am timestamptz not null default now());
    create index if not exists g_konto on geschenk(konto) where not gesehen;
    create table if not exists nachricht(id serial primary key, text text not null, art text not null default 'info', von text not null, am timestamptz not null default now(), bis timestamptz not null);
    create table if not exists creator(klein text primary key, code text not null, konto int references konto(id) on delete set null, aktiv boolean not null default true, von text not null, am timestamptz not null default now());
    create table if not exists creator_kauf(id serial primary key, code text not null references creator(klein) on delete cascade, funken int not null default 0, kristalle int not null default 0, am timestamptz not null default now());
    create table if not exists freund(a int not null references konto(id) on delete cascade, b int not null references konto(id) on delete cascade, ok boolean not null default false, am timestamptz not null default now(), primary key(a,b));
    create index if not exists f_b on freund(b);
    create table if not exists schalter(name text primary key, wert text not null);
    create table if not exists protokoll(id serial primary key, admin text not null, was text not null, ziel text not null default '', am timestamptz not null default now());
    create table if not exists admin_sitzung(token text primary key, konto int not null references konto(id) on delete cascade, bis timestamptz not null);`;

  // ---------- bans ----------
  function sperre(k) { return k.sperre_bis && new Date(k.sperre_bis) > new Date() ? { grund: k.sperre_grund, bis: new Date(k.sperre_bis).getFullYear() > 2090 ? 'für immer' : 'bis ' + wann(k.sperre_bis) } : null; }
  async function geraetSperre(g) {
    if (!/^[0-9a-f]{64}$/.test(g || '')) return null;
    const r = (await q('select bis,grund from sperre_geraet where geraet=$1 and bis>now()', [g])).rows[0];
    return r ? sperre({ sperre_bis: r.bis, sperre_grund: r.grund }) : null;
  }
  const gsMerk = new Map(); // device -> { t, s }
  async function geraetMerk(g) {
    const m = gsMerk.get(g); if (m && Date.now() - m.t < 60000) return m.s;
    const s = await geraetSperre(g); if (gsMerk.size > 5000) gsMerk.clear(); gsMerk.set(g, { t: Date.now(), s }); return s;
  }

  // ---------- friends ----------
  async function freunde(id) {
    const m = freundeVon.get(id); if (m && Date.now() - m.t < 300000) return m.L;
    const L = (await q('select k.id,k.name,k.entwickler,f.ok,(f.a=$1) as von_mir,k.zuletzt from freund f join konto k on k.id=case when f.a=$1 then f.b else f.a end where f.a=$1 or f.b=$1 order by k.klein', [id])).rows;
    freundeVon.set(id, { t: Date.now(), L }); return L;
  }
  const vergiss = (...ids) => ids.forEach((i) => freundeVon.delete(i));
  const da = (id) => { const o = online.get(id); return o && Date.now() - o.t < 70000 ? o : null; };
  async function liste(id) {
    const L = await freunde(id);
    return {
      freunde: L.filter((f) => f.ok).map((f) => { const o = da(f.id); return { name: f.name, dev: f.entwickler === true, online: !!o, wo: o ? o.wo : '', zuletzt: o ? '' : wann(f.zuletzt) }; }),
      anfragen: L.filter((f) => !f.ok && !f.von_mir).map((f) => f.name), gesendet: L.filter((f) => !f.ok && f.von_mir).map((f) => f.name),
    };
  }
  async function person(name) {
    const r = (await q('select id,name,klein from konto where klein=$1', [klar(name, 14).toLowerCase()])).rows[0];
    if (!r) throw new Nein('Diesen Spieler gibt es nicht. Prüfe den Namen.', 404);
    return r;
  }
  async function schalterLaden() { const r = (await q("select wert from schalter where name='zu'")).rows[0]; if (r) try { schalter = { ...schalter, ...JSON.parse(r.wert) }; } catch { /* stays open */ } }
  const zustand = () => ({ ...schalter, zu: schalter.zu && !(schalter.bis && Date.now() > schalter.bis) });
  async function neuigkeiten() {
    if (Date.now() - news.t > 60000) { news.L = (await q('select id,text,art from nachricht where bis>now() order by id desc limit 5')).rows; news.t = Date.now(); }
    return news.L;
  }
  const API = {
    async puls(req, d) { // every half minute while the game is open
      const k = await wer(req, true); const id = k.id;
      const o = online.get(id); online.set(id, { t: Date.now(), name: k.name, wo: ['lobby', 'spiel', 'gruppe'].includes(d.wo) ? d.wo : 'lobby' });
      if (!o || Date.now() - (o.db || 0) > 600000) { online.get(id).db = Date.now(); await q('update konto set zuletzt=now() where id=$1', [id]); } else online.get(id).db = o.db;
      const e = (einladung.get(id) || []).filter((x) => Date.now() - x.t < 120000); einladung.delete(id);
      return { rolle: rolle(k), ...(await liste(id)), einladungen: e.map((x) => ({ von: x.von, code: x.code })), nachrichten: await neuigkeiten(), geschenke: (await geschenke(id)) };
    },
    async freund_neu(req, d) {
      const k = await wer(req), p = await person(d.name);
      if (zuviel('fr' + k.id, 30, 3600)) throw new Nein('Zu viele Anfragen. Warte etwas.', 429);
      if (p.id === k.id) throw new Nein('Das bist du selbst.');
      const z = Number((await q('select count(*) n from freund where a=$1 or b=$1', [k.id])).rows[0].n); if (z >= FREUNDE_MAX) throw new Nein('Deine Liste ist voll.');
      await tx(async (c) => {
        const r = (await c.query('select * from freund where (a=$1 and b=$2) or (a=$2 and b=$1) for update', [k.id, p.id])).rows[0];
        if (r && r.ok) throw new Nein(`${p.name} ist schon dein Freund.`);
        if (r && r.a === k.id) throw new Nein('Deine Anfrage ist schon da.');
        if (r) await c.query('update freund set ok=true where a=$1 and b=$2', [p.id, k.id]);
        else await c.query('insert into freund(a,b) values($1,$2) on conflict do nothing', [k.id, p.id]);
      });
      vergiss(k.id, p.id); return liste(k.id);
    },
    async freundesliste(req) { return liste((await wer(req)).id); }, // for the launcher
    async freund_ja(req, d) { const k = await wer(req), p = await person(d.name); await q('update freund set ok=true where a=$1 and b=$2', [p.id, k.id]); vergiss(k.id, p.id); return liste(k.id); },
    async freund_weg(req, d) { const k = await wer(req), p = await person(d.name); await q('delete from freund where (a=$1 and b=$2) or (a=$2 and b=$1)', [k.id, p.id]); vergiss(k.id, p.id); return liste(k.id); },
    async einladen(req, d) {
      const k = await wer(req), p = await person(d.name), code = String(d.code || '').toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) throw new Nein('Mach zuerst eine Gruppe auf.');
      if (!(await freunde(k.id)).some((f) => f.ok && f.id === p.id)) throw new Nein('Einladen geht nur mit Freunden.');
      if (zuviel('ei' + k.id + ':' + p.id, 4, 60)) throw new Nein('Warte kurz, bevor du nochmal einlädst.', 429);
      if (!da(p.id)) throw new Nein(`${p.name} ist gerade nicht online.`);
      einladung.set(p.id, [...(einladung.get(p.id) || []).filter((x) => x.von !== k.name), { von: k.name, code, t: Date.now() }].slice(-5)); return {};
    },
    async geschenk_da(req, d) { const k = await wer(req), L = (Array.isArray(d.ids) ? d.ids : []).filter(Number.isInteger).slice(0, 50); await q('update geschenk set gesehen=true where konto=$1 and id=any($2)', [k.id, L]); geMerk.delete(k.id); return {}; },
    async creator(req, d) {
      const k = await wer(req), c = klar(d.code, 16).toLowerCase();
      if (zuviel('cr' + k.id, 20, 600)) throw new Nein('Zu viele Versuche. Warte etwas.', 429);
      if (!c) { await q("update konto set creator='',creator_bis=null where id=$1", [k.id]); return K.stand(k.id); }
      const r = (await q('select * from creator where klein=$1 and aktiv', [c])).rows[0];
      if (!r) throw new Nein('Diesen Creator-Code gibt es nicht.', 404);
      if (r.konto === k.id) throw new Nein('Deinen eigenen Code kannst du nicht nehmen.');
      await q(`update konto set creator=$2,creator_bis=now()+interval '${CREATOR_TAGE} days' where id=$1`, [k.id, r.klein]); return K.stand(k.id);
    },
  };
  const geMerk = new Map();
  async function geschenke(id) {
    const m = geMerk.get(id); if (m && Date.now() - m.t < 300000) return m.L;
    const L = (await q('select id,von,skin,funken,text from geschenk where konto=$1 and not gesehen order by id limit 20', [id])).rows;
    if (geMerk.size > 5000) geMerk.clear(); geMerk.set(id, { t: Date.now(), L }); return L;
  }
  async function creatorVon(k) {
    if (!k.creator || !k.creator_bis || new Date(k.creator_bis) < new Date()) return null;
    return (await q('select klein,code,konto from creator where klein=$1 and aktiv', [k.creator])).rows[0] || null;
  }
  async function gekauft(c, k, mit, p) { // inside the purchase
    const r = await creatorVon(k); if (!r) return;
    await c.query(`insert into creator_kauf(code,${mit}) values($1,$2)`, [r.klein, p]);
    if (r.konto && mit === 'funken') await c.query('update konto set funken=least(funken+$2,1000000) where id=$1', [r.konto, Math.floor(p * CREATOR_ANTEIL)]);
  }

  // ---------- admin panel ----------
  const merke = (a, was, ziel = '') => q('insert into protokoll(admin,was,ziel) values($1,$2,$3)', [a.name, was, ziel]);
  async function admin(req) {
    const t = (/(?:^|;\s*)gk_admin=([0-9a-f]{64})/.exec(req.headers.cookie || '') || [])[1]; if (!t) throw new Nein('Bitte melde dich an.', 401);
    const k = (await q('select k.* from admin_sitzung s join konto k on k.id=s.konto where s.token=$1 and s.bis>now()', [hash(t)])).rows[0];
    if (!k || !rolle(k) || sperre(k)) throw new Nein('Bitte melde dich an.', 401);
    return { ...k, rolle: rolle(k), t };
  }
  const nurManager = (a) => { if (a.rolle !== 'manager') throw new Nein('Das darf nur ein Admin-Manager.', 403); };
  const zeile = (k) => ({ name: k.name, rolle: rolle(k), dev: k.entwickler === true, funken: k.funken, kristalle: k.kristalle, seit: wann(k.am), zuletzt: wann(k.zuletzt), online: !!da(k.id), wo: (da(k.id) || {}).wo || '', sperre: sperre(k), arena: k.arena | 0, xp: k.xp | 0, runden: k.runden | 0, siege: k.siege | 0, kills: k.kills | 0, rang_aus: !!k.rang_aus });
  async function ziel(name) { const p = await person(name); return (await q('select * from konto where id=$1', [p.id])).rows[0]; }
  const A = {
    async ich(a) { return { name: a.name, rolle: a.rolle, chef: istChef({ klein: String(a.name).toLowerCase() }), skins: Object.fromEntries(Object.entries(SKINS).map(([k, s]) => [k, { name: s.name, art: s.art, stufe: s.stufe }])) }; },
    async zustand() { const z = zustand(); return { ...z, bis: z.zu && z.bis ? wann(z.bis) : '', fest: K.festZu(), mail: K.mail() }; },
    async schalten(a, d) {
      nurManager(a); const zu = d.zu === true, min = [0, 30, 60, 180, 720].includes(d.minuten) ? d.minuten : 0;
      const n = { zu, text: zu ? klar(d.text, 180) : '', von: a.name, am: wann(new Date()), bis: zu && min ? Date.now() + min * 60000 : 0 };
      await q("insert into schalter values('zu',$1) on conflict(name) do update set wert=$1", [JSON.stringify(n)]); schalter = n; if (zu) K.alleRaus();
      await merke(a, zu ? 'Server offline gestellt' + (n.text ? ': ' + n.text : '') : 'Server online gestellt'); return { gut: zu ? 'Das Spiel ist jetzt offline.' : 'Das Spiel ist wieder online.' };
    },
    async uebersicht() {
      const z = (await q("select (select count(*) from konto)::int konten,(select count(*) from konto where am>now()-interval '7 days')::int neu,(select count(*) from konto where sperre_bis>now())::int gesperrt,(select count(*) from runde where am>now()-interval '24 hours')::int spiele,(select count(*) from geschenk)::int geschenke,(select count(*) from creator where aktiv)::int codes")).rows[0];
      const tage = (await q("select to_char(d,'DD.MM.') tag,(select count(*) from konto where (am at time zone 'Europe/Berlin')::date=d::date)::int n from generate_series((now() at time zone 'Europe/Berlin')::date-13,(now() at time zone 'Europe/Berlin')::date,'1 day') d")).rows;
      const on = [...online.values()].filter((o) => Date.now() - o.t < 70000); return { ...z, online: on.length, spieler: on.slice(0, 60).map((o) => ({ name: o.name, wo: o.wo })), raeume: K.raeume(), tage };
    },
    async spieler(a, d) {
      const s = klar(d.suche, 14).toLowerCase().replace(/[%_\\]/g, '\\$&'), f = { gesperrt: 'and sperre_bis>now()', team: "and (rolle<>'' or klein=any($3))" }[d.filter] || '', ab = Math.max(0, Math.min(100000, d.ab | 0));
      const p = ['%' + s + '%', ab]; if (d.filter === 'team') p.push(CHEF);
      const L = (await q(`select * from konto where klein like $1 ${f} order by zuletzt desc nulls last,id desc limit 31 offset $2`, p)).rows; return { liste: L.slice(0, 30).map(zeile), mehr: L.length > 30 };
    },
    async einer(a, d) {
      const k = await ziel(d.name); const b = (await q("select skin,art,to_char(am,'DD.MM.YYYY') am from besitz where konto=$1 order by am desc", [k.id])).rows;
      return { ...zeile(k), skins: b, creator: (await creatorVon(k) || {}).code || '', freunde: (await freunde(k.id)).filter((f) => f.ok).length, protokoll: (await q('select admin,was,am from protokoll where lower(ziel)=$1 order by id desc limit 12', [k.klein])).rows.map((r) => ({ ...r, am: wann(r.am) })) };
    },
    async schenken(a, d) {
      const text = klar(d.text, 140), skin = String(d.skin || ''), n = d.funken | 0, alle = d.alle === true;
      if (skin && !Object.hasOwn(SKINS, skin)) throw new Nein('Diesen Skin gibt es nicht.');
      if (skin && SKINS[skin].stufe === 'Team') throw new Nein('Dieser Skin gehört zur Entwickler-Rolle. Man kann ihn nicht verschenken.');
      if (!skin && !(n >= 1 && n <= 50000)) throw new Nein('Such einen Skin aus oder gib 1 bis 50000 Funken ein.');
      const was = skin ? 'Geschenk: ' + SKINS[skin].name : `Geschenk: ${n} Funken`;
      if (alle) {
        nurManager(a);
        await tx(async (c) => {
          if (skin) { const r = await c.query("insert into besitz(konto,skin,art) select id,$1,'geschenk' from konto on conflict do nothing returning konto", [skin]); await c.query('insert into geschenk(konto,von,skin,text) select unnest($1::int[]),$2,$3,$4', [r.rows.map((x) => x.konto), a.name, skin, text]); }
          else { await c.query('update konto set funken=least(funken+$1,1000000)', [n]); await c.query('insert into geschenk(konto,von,funken,text) select id,$1,$2,$3 from konto', [a.name, n, text]); }
        });
        geMerk.clear(); await merke(a, was, 'alle'); return { gut: 'Alle Spieler haben das Geschenk bekommen.' };
      }
      const k = await ziel(d.name);
      await tx(async (c) => {
        if (skin) { const r = await c.query("insert into besitz(konto,skin,art) values($1,$2,'geschenk') on conflict do nothing returning skin", [k.id, skin]); if (!r.rows[0]) throw new Nein(`${k.name} hat diesen Skin schon.`); await c.query('insert into geschenk(konto,von,skin,text) values($1,$2,$3,$4)', [k.id, a.name, skin, text]); }
        else { await c.query('update konto set funken=least(funken+$2,1000000) where id=$1', [k.id, n]); await c.query('insert into geschenk(konto,von,funken,text) values($1,$2,$3,$4)', [k.id, a.name, n, text]); }
      });
      geMerk.delete(k.id); await merke(a, was, k.name); return { gut: `${k.name} hat das Geschenk bekommen.` };
    },
    async bannen(a, d) {
      const k = await ziel(d.name), grund = klar(d.grund, 140), tage = d.tage | 0;
      if (rolle(k)) throw new Nein('Leute aus dem Team kann man nicht bannen. Nimm ihnen zuerst die Rolle weg.');
      if (grund.length < 3) throw new Nein('Schreib einen Grund dazu. Der Spieler sieht ihn.');
      if (![1, 3, 7, 30, 0].includes(tage)) throw new Nein('Diese Dauer gibt es nicht.');
      const bis = tage ? new Date(Date.now() + tage * 86400000) : new Date('2099-01-01');
      await q('update konto set sperre_bis=$2,sperre_grund=$3 where id=$1', [k.id, bis, grund]);
      if (k.geraet) await q('insert into sperre_geraet values($1,$2,$3,$4) on conflict(geraet) do update set konto=$2,bis=$3,grund=$4', [k.geraet, k.id, bis, grund]);
      gsMerk.clear(); K.vergissKonto(k.id); online.delete(k.id); K.rauswurf(k.id, k.geraet); await merke(a, `Gebannt ${tage ? `für ${tage} ${tage === 1 ? 'Tag' : 'Tage'}` : 'für immer'}: ${grund}`, k.name); return { gut: `${k.name} ist gebannt.` };
    },
    async entbannen(a, d) { const k = await ziel(d.name); await q("update konto set sperre_bis=null,sperre_grund='' where id=$1", [k.id]); await q('delete from sperre_geraet where konto=$1', [k.id]); gsMerk.clear(); K.vergissKonto(k.id); await merke(a, 'Entbannt', k.name); return { gut: `${k.name} darf wieder spielen.` }; },
    async nachrichten() { return { liste: (await q('select id,text,art,von,am,bis,bis>now() as aktiv from nachricht order by id desc limit 30')).rows.map((r) => ({ ...r, am: wann(r.am), bis: wann(r.bis) })) }; },
    async nachricht(a, d) {
      const text = klar(d.text, 160), art = ['info', 'warnung', 'event'].includes(d.art) ? d.art : 'info', st = [1, 6, 24, 72, 168].includes(d.stunden) ? d.stunden : 1;
      if (text.length < 3) throw new Nein('Schreib zuerst einen Text.');
      if (zuviel('na' + a.id, 20, 3600)) throw new Nein('Zu viele Nachrichten. Warte etwas.', 429);
      await q("insert into nachricht(text,art,von,bis) values($1,$2,$3,now()+$4*interval '1 hour')", [text, art, a.name, st]); news.t = 0; await merke(a, 'Nachricht: ' + text); return { gut: 'Die Nachricht geht an alle im Spiel.' };
    },
    async nachricht_weg(a, d) { await q('update nachricht set bis=now() where id=$1', [d.id | 0]); news.t = 0; await merke(a, 'Nachricht beendet'); return { gut: 'Die Nachricht ist weg.' }; },
    async codes() { return { liste: (await q("select c.code,c.aktiv,c.von,c.am,k.name konto,(select count(*) from konto u where u.creator=c.klein and u.creator_bis>now())::int fans,(select count(*) from creator_kauf x where x.code=c.klein)::int kaeufe,(select coalesce(sum(funken),0) from creator_kauf x where x.code=c.klein)::int funken,(select coalesce(sum(kristalle),0) from creator_kauf x where x.code=c.klein)::int kristalle from creator c left join konto k on k.id=c.konto order by c.am desc limit 200")).rows.map((r) => ({ ...r, am: wann(r.am) })) }; },
    async code_neu(a, d) {
      const code = klar(d.code, 16); if (!/^[A-Za-z0-9_-]{3,16}$/.test(code)) throw new Nein('Der Code braucht 3 bis 16 Zeichen: Buchstaben, Zahlen, - und _.');
      const k = klar(d.konto, 14) ? await person(d.konto) : null;
      const r = await q('insert into creator(klein,code,konto,von) values($1,$2,$3,$4) on conflict do nothing returning klein', [code.toLowerCase(), code, k && k.id, a.name]); if (!r.rows[0]) throw new Nein('Diesen Code gibt es schon.');
      await merke(a, 'Creator-Code erstellt: ' + code, k ? k.name : ''); return { gut: `Der Code ${code} geht ab jetzt.` };
    },
    async code_an(a, d) { const c = klar(d.code, 16).toLowerCase(); await q('update creator set aktiv=$2 where klein=$1', [c, d.an === true]); await merke(a, `Creator-Code ${d.an === true ? 'an' : 'aus'}: ${c}`); return { gut: d.an === true ? 'Der Code geht wieder.' : 'Der Code ist aus.' }; },
    async team(a) { nurManager(a); return { liste: (await q("select * from konto where rolle<>'' or klein=any($1) order by klein", [CHEF])).rows.map((k) => ({ ...zeile(k), fest: CHEF.includes(k.klein) })) }; },
    async rolle(a, d) {
      nurManager(a); const k = await ziel(d.name), r = ['', 'admin', 'manager'].includes(d.rolle) ? d.rolle : null;
      if (r === null) throw new Nein('Diese Rolle gibt es nicht.');
      if (CHEF.includes(k.klein)) throw new Nein('Diese Rolle steht fest auf dem Server.');
      if (k.id === a.id) throw new Nein('Deine eigene Rolle kannst du nicht ändern.');
      if (sperre(k)) throw new Nein('Dieser Spieler ist gebannt.');
      await q('update konto set rolle=$2 where id=$1', [k.id, r]); if (!r) await q('delete from admin_sitzung where konto=$1', [k.id]); K.vergissKonto(k.id);
      await merke(a, r ? `Rolle: ${r === 'manager' ? 'Admin-Manager' : 'Admin'}` : 'Rolle weggenommen', k.name); return { gut: r ? `${k.name} ist jetzt ${r === 'manager' ? 'Admin-Manager' : 'Admin'}.` : `${k.name} ist nicht mehr im Team.` };
    },
    async protokoll(a, d) { const ab = Math.max(0, Math.min(100000, d.ab | 0)), L = (await q('select admin,was,ziel,am from protokoll order by id desc limit 51 offset $1', [ab])).rows; return { liste: L.slice(0, 50).map((r) => ({ ...r, am: wann(r.am) })), mehr: L.length > 50 }; },
    async abmelden(a) { await q('delete from admin_sitzung where token=$1', [hash(a.t)]); return { raus: true }; },
  };
  async function http(req, res, ip, pfad, lesen) {
    if (pfad !== '/admin' && !pfad.startsWith('/admin/')) return false;
    const n = crypto.randomBytes(16).toString('base64'), kopf = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'X-Frame-Options': 'DENY' };
    const json = (o, c = 200, h = {}) => { res.writeHead(c, { ...kopf, 'Content-Type': 'application/json; charset=utf-8', ...h }); res.end(JSON.stringify(o)); };
    if (req.method === 'GET' && pfad === '/admin') { res.writeHead(200, { ...kopf, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; connect-src 'self'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` }); res.end(PANEL.replaceAll('{{NONCE}}', n)); return true; }
    try {
      if (req.method !== 'POST' || req.headers['x-glutkern'] !== '1' || !String(req.headers['content-type']).startsWith('application/json')) throw new Nein('Das gibt es nicht.', 404);
      if (!K.bereit()) throw new Nein('Der Server startet noch. Versuch es gleich nochmal.', 503);
      if (zuviel('ad' + ip, 240, 60)) throw new Nein('Zu viele Anfragen. Warte kurz.', 429);
      let d; try { d = JSON.parse((await lesen(req, 4000)).toString() || '{}'); } catch { throw new Nein('Ungültig.'); } if (!d || typeof d !== 'object') throw new Nein('Ungültig.');
      const weg = pfad.slice(7);
      if (weg === 'anmelden') {
        const name = klar(d.name, 14).toLowerCase(); if (zuviel('aa' + ip, 10, 600) || zuviel('aa:' + name, 10, 600)) throw new Nein('Zu viele Versuche. Warte 10 Minuten.', 429);
        const k = (await q('select * from konto where klein=$1', [name])).rows[0], ok = await stimmt(String(d.pw || '').slice(0, 72), k ? k.pw : '00'.repeat(16) + ':' + '00'.repeat(32));
        if (!k || !ok) throw new Nein('Name oder Passwort stimmt nicht.', 401); if (!rolle(k)) throw new Nein('Dieses Konto ist nicht im Team.', 403);
        const t = crypto.randomBytes(32).toString('hex'); await q('delete from admin_sitzung where bis<now()'); await q("insert into admin_sitzung values($1,$2,now()+interval '8 hours')", [hash(t), k.id]); await merke(k, 'Im Panel angemeldet');
        return json({ ok: 1 }, 200, { 'Set-Cookie': `gk_admin=${t}; Path=/admin; Max-Age=28800; HttpOnly; SameSite=Strict${K.sicher ? '; Secure' : ''}` }), true;
      }
      if (!Object.hasOwn(A, weg)) throw new Nein('Das gibt es nicht.', 404);
      const o = await A[weg](await admin(req), d); return json(o, 200, o.raus ? { 'Set-Cookie': 'gk_admin=; Path=/admin; Max-Age=0; HttpOnly; SameSite=Strict' } : {}), true;
    } catch (e) { if (!(e instanceof Nein)) console.error('Admin:', e.message); json({ fehler: e instanceof Nein ? e.message : 'Da ist etwas schiefgegangen.' }, e instanceof Nein ? e.code : 500); return true; }
  }
  return { SCHEMA, API, http, istChef, rolle, sperre, geraetSperre: geraetMerk, creatorVon, gekauft, neuigkeiten, online, schalterLaden, zustand, anzahl: () => [...online.values()].filter((o) => Date.now() - o.t < 70000).length, dazu: (f) => Object.assign(A, f(merke, nurManager, ziel)) };
};
