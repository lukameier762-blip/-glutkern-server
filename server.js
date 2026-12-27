// Glutkern server: puts strangers into rooms and relays their packets.
// One player of a room is the host (id 1) and runs the match; the server never looks into game data.
const http = require('http');
const { WebSocketServer } = require('ws');
const { randomInt } = require('crypto');
const konto = require('./konto');

const PORT = Number(process.env.PORT) || 27470;
const MAX_ROOM = 10, MAX_ROOMS = 200, MAX_PER_IP = 20, MAX_ALL = 800;
const MAX_MSG = 64 * 1024, MAX_BYTES_S = 512 * 1024, MAX_MSGS_S = 400, MAX_BACKLOG = 2 * 1024 * 1024;
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Pause: the admin panel has a switch for this (page "Server"). The setting below is the emergency brake:
// set WARTUNG to "an" and nobody gets into the game, "aus" opens it again
const ZU = /^(1|an|ja|on|true)$/i.test(String(process.env.WARTUNG || '').trim());
const ZU_TEXT = String(process.env.WARTUNG_TEXT || '').trim().slice(0, 200);
const platz = (mode) => (mode === 'duell' ? 2 : MAX_ROOM); // a duel is over with two
const rooms = new Map(); // code -> { code, ver, mode, open, public, peers: Map(id -> ws) }
const ips = new Map();

const say = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 6; i++) c += ABC[randomInt(ABC.length)];
    if (!rooms.has(c)) return c;
  }
}
function join(ws, room) {
  const host = room.peers.size === 0;
  let id = 1;
  if (!host) do { id = randomInt(2, 0x7ffffffe); } while (room.peers.has(id));
  ws.room = room; ws.id = id;
  const others = [...room.peers.keys()];
  room.peers.set(id, ws);
  const wirt = room.peers.get(1);
  say(ws, { t: 'drin', id, code: room.code, peers: others, wirt: wirt && wirt.besitz });
  for (const p of room.peers.values()) if (p !== ws) say(p, { t: 'neu', id, besitz: ws.besitz });
}
function create(ws, ver, mode, pub) {
  if (rooms.size >= MAX_ROOMS) return say(ws, { t: 'nein', grund: 'voll' });
  const room = { code: newCode(), ver, mode, open: true, public: pub, peers: new Map() };
  rooms.set(room.code, room);
  join(ws, room);
}
function leave(ws) {
  const r = ws.room;
  if (!r) return;
  ws.room = null;
  r.peers.delete(ws.id);
  if (ws.id === 1) { // without its host a room is over
    rooms.delete(r.code);
    for (const p of r.peers.values()) { p.room = null; say(p, { t: 'ende' }); p.close(1000); }
  } else for (const p of r.peers.values()) say(p, { t: 'weg', id: ws.id });
}
function control(ws, m) {
  const ver = text(m.v, 12), mode = text(m.mode, 12);
  if (m.t === 'suche' && !ws.room) {
    let best = null;
    for (const r of rooms.values())
      if (r.open && r.public && r.ver === ver && r.mode === mode && r.peers.size < platz(mode) && (!best || r.peers.size > best.peers.size)) best = r;
    if (best) join(ws, best); else create(ws, ver, mode, true);
  } else if (m.t === 'privat' && !ws.room) create(ws, ver, mode, false);
  else if (m.t === 'code' && !ws.room) {
    const r = rooms.get(text(m.code, 6).toUpperCase());
    if (!r || !r.open) say(ws, { t: 'nein', grund: 'code' });
    else if (r.ver !== ver) say(ws, { t: 'nein', grund: 'version' });
    else if (r.peers.size >= (r.public ? platz(r.mode) : MAX_ROOM)) say(ws, { t: 'nein', grund: 'voll' });
    else join(ws, r);
  } else if (ws.room && ws.id === 1) {
    if (m.t === 'oeffnen') { ws.room.public = true; ws.room.mode = mode; }
    else if (m.t === 'start') ws.room.open = false;
    else if (m.t === 'raus') { const p = ws.room.peers.get(m.id); if (p && p !== ws) p.close(1000); }
  }
}
function relay(ws, b) { // first 4 bytes: receiver (0 = all, -x = all but x), replaced by the sender
  const r = ws.room;
  if (!r || b.length < 6) return;
  const to = b.readInt32LE(0);
  if (ws.id !== 1 && to !== 1) return; // guests only talk to the host
  b.writeInt32LE(ws.id, 0);
  const lossy = b[4] !== 2;
  const send = (p) => {
    if (p.readyState !== 1) return;
    if (p.bufferedAmount > MAX_BACKLOG) return p.terminate();
    if (lossy && p.bufferedAmount > 48 * 1024) return; // slow line: drop old positions, keep events
    p.send(b, { binary: true });
  };
  if (to > 0) { const p = r.peers.get(to); if (p) send(p); }
  else for (const [id, p] of r.peers) if (p !== ws && id !== -to) send(p);
}

const adresse = (q) => String(q.headers['x-forwarded-for'] || q.socket.remoteAddress || '').split(',')[0].trim();
const server = http.createServer(async (q, a) => {
  if (q.url === '/status') {
    const nachrichten = await konto.neuigkeiten();
    const z = konto.zustand();
    a.writeHead(z || ZU ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); // 503: the game keeps what it knew last
    return a.end(JSON.stringify({ zu: ZU || !!(z && z.zu), text: ZU ? ZU_TEXT : z && z.zu ? z.text : '', nachrichten, spieler: konto.anzahl() }));
  }
  if (await konto.http(q, a, adresse(q))) return;
  a.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  let n = 0;
  for (const r of rooms.values()) n += r.peers.size;
  a.end(`Glutkern-Server laeuft. Spieler: ${n}, Raeume: ${rooms.size}\n`);
});
const zuFuer = (team) => { const z = konto.zustand(); return ZU || (!!(z && z.zu) && !team); }; // the team may still play while the game is closed
const wss = new WebSocketServer({ server, maxPayload: MAX_MSG, perMessageDeflate: false });
wss.on('connection', (ws, q) => {
  const ip = adresse(q);
  const n = (ips.get(ip) || 0) + 1;
  ips.set(ip, n);
  ws.on('close', () => { leave(ws); const k = ips.get(ip) - 1; if (k > 0) ips.set(ip, k); else ips.delete(ip); });
  ws.on('error', () => ws.terminate());
  if (ZU) return ws.close(1013);
  if (n > MAX_PER_IP || wss.clients.size > MAX_ALL) return ws.close(1008);
  q.socket.setNoDelay(true);
  ws.alive = true; ws.room = null; ws.bytes = 0; ws.msgs = 0; ws.born = Date.now();
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (d, bin) => {
    ws.bytes += d.length; ws.msgs++;
    if (ws.bytes > MAX_BYTES_S * 5 || ws.msgs > MAX_MSGS_S * 5) return ws.terminate();
    if (bin) return relay(ws, d);
    if (d.length > 500) return;
    let m;
    try { m = JSON.parse(d.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (ws.room || ws.fragt) { if (ws.room) control(ws, m); return; }
    ws.fragt = true; // look up which skins belong to this player, then let them in
    konto.einlass(m.k, m.g).then((e) => {
      if (e.sperre) { say(ws, { t: 'nein', grund: 'gebannt', text: `Du bist gebannt (${e.sperre.bis}). Grund: ${e.sperre.grund}` }); return ws.close(1000); }
      if (zuFuer(e.team)) return ws.close(1013);
      ws.team = e.team; ws.besitz = e.besitz; ws.konto = e.konto; ws.geraet = e.geraet; ws.fragt = false; if (ws.readyState === 1) control(ws, m);
    });
  });
});
setInterval(() => {
  for (const ws of wss.clients) {
    ws.bytes = 0; ws.msgs = 0;
    if (!ws.room && Date.now() - ws.born > 20000) { ws.terminate(); continue; }
  }
}, 5000);
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); }
}, 20000);
konto.verbinde(() => rooms.size, (id, g) => { for (const ws of wss.clients) if ((id && ws.konto === id) || (g && ws.geraet === g)) ws.close(1000); }, () => { for (const ws of wss.clients) if (!ws.team) ws.close(1013); }, ZU);
konto.start();
server.listen(PORT, () => console.log('Glutkern-Server laeuft auf Port ' + PORT + (ZU ? ' · PAUSE: niemand kommt ins Spiel' : '')));
