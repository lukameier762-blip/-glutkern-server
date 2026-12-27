// Arena points, levels of the Glutpfad and the leaderboards.
// The game reports how a match ended; the server works out points and rewards itself and refuses what cannot be true.
module.exports = (K) => {
  const { q, tx, Nein, zuviel, wer, stand, SKINS } = K;
  const SCHEMA = `
    alter table konto add column if not exists arena int not null default 0;
    alter table konto add column if not exists arena_best int not null default 0;
    alter table konto add column if not exists saison int not null default 0;
    alter table konto add column if not exists xp int not null default 0;
    alter table konto add column if not exists pfad int[] not null default '{}';
    alter table konto add column if not exists runden int not null default 0;
    alter table konto add column if not exists siege int not null default 0;
    alter table konto add column if not exists kills int not null default 0;
    alter table konto add column if not exists runde_am bigint not null default 0;
    alter table konto add column if not exists rang_aus boolean not null default false;
    create table if not exists runde(id serial primary key, konto int not null references konto(id) on delete cascade, modus text not null, platz int not null, von int not null, kills int not null, dauer int not null, punkte int not null default 0, xp int not null default 0, am timestamptz not null default now());
    create index if not exists r_konto on runde(konto,id desc); create index if not exists r_am on runde(am);
    create index if not exists k_arena on konto(arena desc) where arena>0;`;
  const START = Date.UTC(2026, 11, 27), TAGE = 56; // a season lasts eight weeks
  const saison = () => Math.max(1, Math.floor((Date.now() - START) / 86400000 / TAGE) + 1);
  const saisonEnde = () => START + saison() * TAGE * 86400000;
  // [points from, name, what one match costs] - the same table as in the game (rang.gd)
  const STUFEN = [[0, 'Asche', 0], [300, 'Kohle', 10], [700, 'Bronze', 20], [1200, 'Silber', 30], [1800, 'Gold', 40], [2600, 'Platin', 50], [3600, 'Diamant', 62], [4800, 'Glut', 75], [6500, 'Legende', 90]];
  const stufe = (p) => { let i = 0; while (i + 1 < STUFEN.length && p >= STUFEN[i + 1][0]) i++; return i; };
  function arenaPunkte(p, platz, von, kills) {
    const a = platz / von, ort = platz === 1 ? 110 : platz <= 3 ? 80 : a <= 0.1 ? 60 : a <= 0.2 ? 42 : a <= 0.35 ? 26 : a <= 0.5 ? 12 : 0;
    return ort + Math.min(kills, 12) * 14 - STUFEN[stufe(p)][2];
  }
  const MODI = { royal: 1, arena: 1.15, duell: 0.5, kern: 0.8, team: 0.7 };
  function erfahrung(m, platz, von, kills, dauer, sieg) { return Math.round(MODI[m] * (60 + Math.min(dauer, 1500) * 0.35 + Math.min(kills, 25) * 45 + (sieg ? 350 : von > 4 ? 220 * (1 - platz / von) : 0))); }
  const STUFE_XP = 900, STUFEN_MAX = 60;
  const level = (xp) => Math.min(STUFEN_MAX, Math.floor(xp / STUFE_XP) + 1);
  // every fifth level a skin that is not in the shop, otherwise Funken
  const PFAD_SKINS = Object.keys(SKINS).filter((k) => SKINS[k].stufe === 'Pfad').sort((a, b) => SKINS[a].pfad - SKINS[b].pfad);
  const lohn = (s) => { const sk = PFAD_SKINS.find((k) => SKINS[k].pfad === s); return sk ? { skin: sk } : { funken: s % 10 === 0 ? 400 : s % 2 ? 100 : 150 }; };
  async function saisonPruefen(c, k) { // a new season starts everybody a bit lower
    const s = saison(); if (k.saison === s) return k;
    const neu = k.saison === 0 ? 0 : Math.floor(k.arena * 0.45);
    await c.query('update konto set arena=$2,saison=$3,arena_best=$2 where id=$1', [k.id, neu, s]); return { ...k, arena: neu, saison: s, arena_best: neu };
  }
  const teil = (k) => ({ arena: k.arena, best: k.arena_best, stufe: STUFEN[stufe(k.arena)][1], saison: saison(), saison_ende: saisonEnde(), xp: k.xp, level: level(k.xp), pfad: k.pfad || [], runden: k.runden, siege: k.siege, kills: k.kills });
  async function platzVon(k) { return k.arena > 0 && !k.rang_aus ? Number((await q('select count(*) n from konto where saison=$2 and arena>$1 and not rang_aus', [k.arena, saison()])).rows[0].n) + 1 : 0; }
  let merk = { t: 0, L: [] };
  async function beste() {
    if (Date.now() - merk.t > 30000) merk = { t: Date.now(), L: (await q('select name,arena,siege,kills,xp from konto where saison=$1 and arena>0 and not rang_aus and (sperre_bis is null or sperre_bis<now()) order by arena desc,siege desc,id limit 100', [saison()])).rows.map((r, i) => ({ platz: i + 1, name: r.name, punkte: r.arena, stufe: STUFEN[stufe(r.arena)][1], siege: r.siege, kills: r.kills, level: level(r.xp) })) };
    return merk.L;
  }
  const API = {
    async rang(req) { const k = await tx(async (c) => saisonPruefen(c, (await c.query('select * from konto where id=$1 for update', [(await wer(req)).id])).rows[0])); return { ...teil(k), platz: await platzVon(k) }; },
    async bestenliste(req, d, ip) { if (zuviel('bl' + ip, 60, 60)) throw new Nein('Zu viele Anfragen. Warte kurz.', 429); return { saison: saison(), ende: saisonEnde(), liste: await beste() }; },
    async runde(req, d) { // one finished match
      const w = await wer(req), m = String(d.modus || ''), g = (v, a, b) => { if (!Number.isInteger(v) || v < a || v > b) throw new Nein('Diese Runde passt nicht.'); return v; };
      if (!Object.hasOwn(MODI, m)) throw new Nein('Diesen Modus gibt es nicht.');
      const von = g(d.von, 2, 100), platz = g(d.platz, 1, von), kills = g(d.kills, 0, 99), dauer = g(d.dauer, 0, 3600), sieg = platz === 1 && d.sieg === true;
      if (kills >= (m === 'royal' || m === 'arena' ? 100 : von * 40)) throw new Nein('Diese Runde passt nicht.');
      const mind = { royal: 20, arena: 20, duell: 15, kern: 60, team: 60 }[m]; if (dauer < mind) return { ...teil(w), plus: 0, xp_plus: 0, kurz: true };
      return tx(async (c) => {
        let k = await saisonPruefen(c, (await c.query('select * from konto where id=$1 for update', [w.id])).rows[0]); const t = Date.now();
        if (t - Number(k.runde_am) < Math.min(dauer * 1000 * 0.8, 240000)) throw new Nein('Zu schnell.', 429); // two matches cannot run at once
        const vorher = k.arena, plus = m === 'arena' && !k.rang_aus ? arenaPunkte(k.arena, platz, von, kills) : 0, arena = Math.max(0, k.arena + plus), xp = erfahrung(m, platz, von, kills, dauer, sieg);
        k = (await c.query('update konto set arena=$2,arena_best=greatest(arena_best,$2),xp=least(xp+$3,10000000),runden=runden+1,siege=siege+$4,kills=kills+$5,runde_am=$6 where id=$1 returning *', [k.id, arena, xp, sieg ? 1 : 0, kills, t])).rows[0];
        await c.query('insert into runde(konto,modus,platz,von,kills,dauer,punkte,xp) values($1,$2,$3,$4,$5,$6,$7,$8)', [k.id, m, platz, von, kills, dauer, arena - vorher, xp]);
        merk.t = 0; return { ...teil(k), plus: arena - vorher, xp_plus: xp };
      });
    },
    async pfad(req, d) { // take the reward of a level that has been reached
      const w = await wer(req), s = d.stufe;
      if (!Number.isInteger(s) || s < 1 || s > STUFEN_MAX) throw new Nein('Diese Stufe gibt es nicht.');
      await tx(async (c) => {
        const k = (await c.query('select id,xp,pfad from konto where id=$1 for update', [w.id])).rows[0];
        if (level(k.xp) < s) throw new Nein('Diese Stufe hast du noch nicht erreicht.');
        if ((k.pfad || []).includes(s)) throw new Nein('Diese Belohnung hast du schon.');
        const l = lohn(s); await c.query('update konto set pfad=array_append(pfad,$2),funken=least(funken+$3,1000000) where id=$1', [k.id, s, l.funken || 0]);
        if (l.skin) await c.query("insert into besitz(konto,skin,art) values($1,$2,'pfad') on conflict do nothing", [k.id, l.skin]);
      });
      return { ...(await stand(w.id)), lohn: lohn(s) };
    },
    async verlauf(req) { const k = await wer(req); return { liste: (await q("select modus,platz,von,kills,dauer,punkte,xp,to_char(am at time zone 'Europe/Berlin','DD.MM. HH24:MI') am from runde where konto=$1 order by id desc limit 20", [k.id])).rows }; },
  };
  // for the admin panel
  const ADMIN = (merke, nurManager, ziel) => ({
    async rangliste() { merk.t = 0; const L = await beste(), z = (await q("select (select count(*) from runde where am>now()-interval '24 hours')::int heute,(select count(*) from runde where am>now()-interval '7 days')::int woche,(select count(*) from konto where saison=$1 and arena>0)::int spieler", [saison()])).rows[0]; const v = (await q('select stufe,count(*)::int n from (select case ' + [...STUFEN].reverse().map((s) => `when arena>=${s[0]} then '${s[1]}'`).join(' ') + " end stufe from konto where saison=$1 and arena>0) x group by 1", [saison()])).rows; return { saison: saison(), ende: saisonEnde(), liste: L, ...z, verteilung: STUFEN.map((s) => ({ stufe: s[1], n: (v.find((x) => x.stufe === s[1]) || { n: 0 }).n })) }; },
    async runden(a, d) { const k = d.name ? await ziel(d.name) : null; return { liste: (await q(`select k.name,r.modus,r.platz,r.von,r.kills,r.dauer,r.punkte,r.xp,to_char(r.am at time zone 'Europe/Berlin','DD.MM. HH24:MI') am from runde r join konto k on k.id=r.konto ${k ? 'where k.id=$1' : ''} order by r.id desc limit 60`, k ? [k.id] : [])).rows }; },
    async rang_setzen(a, d) { nurManager(a); const k = await ziel(d.name), p = d.punkte; if (!Number.isInteger(p) || p < 0 || p > 20000) throw new Nein('Gib 0 bis 20000 Punkte ein.'); await q('update konto set arena=$2,arena_best=greatest(arena_best,$2),saison=$3 where id=$1', [k.id, p, saison()]); merk.t = 0; await merke(a, `Arena-Punkte auf ${p} gesetzt (vorher ${k.arena})`, k.name); return { gut: `${k.name} hat jetzt ${p} Punkte.` }; },
    async rang_sperre(a, d) { const k = await ziel(d.name), aus = d.aus === true; await q('update konto set rang_aus=$2 where id=$1', [k.id, aus]); merk.t = 0; await merke(a, aus ? 'Aus der Rangliste genommen' : 'Wieder in der Rangliste', k.name); return { gut: aus ? `${k.name} zählt nicht mehr für die Rangliste.` : `${k.name} zählt wieder für die Rangliste.` }; },
  });
  setInterval(() => { if (K.bereit()) q("delete from runde where am<now()-interval '60 days'").catch(() => {}); }, 6 * 3600000).unref();
  return { SCHEMA, API, ADMIN, teil, arenaPunkte, erfahrung, stufe, STUFEN, lohn, level, saison, PFAD_SKINS };
};
