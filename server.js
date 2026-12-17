// Basra online — tek Node sunucusu: statik istemci + WebSocket oyun.
// Durum bellekte tutulur (ücretsiz barındırma için yeterli).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(PUBLIC, path.normalize(p));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('yok');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

// ---------- Oyun mantığı ----------
const SUITS = ['sinek', 'karo', 'kupa', 'maca'];
// rank: 1..10, 11=Vale, 12=Kız, 13=Papaz
function newDeck() {
  const d = [];
  for (const s of SUITS) for (let r = 1; r <= 13; r++) d.push({ suit: s, rank: r, id: s + r });
  for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}
const isVale = c => c.rank === 11;
const isFace = c => c.rank >= 11;

// Seçilen masa kartları, oynanan kartla geçerli bir yeme mi?
// Sayı kartı: seçilenler, her biri toplama eşit gruplara bölünebilmeli (tek aynı sayı da grup).
// Kız/Papaz: sadece aynı kart. Vale: masadaki her şey.
function validCapture(played, chosen, table) {
  if (!chosen.length) return false;
  if (isVale(played)) return chosen.length === table.length;
  if (played.rank >= 12) return chosen.length === 1 && chosen[0].rank === played.rank;
  const vals = chosen.map(c => c.rank);
  if (vals.some(v => v >= 11)) return false;
  // alt küme toplamı bölünmesi: geri izleme
  function canPartition(arr) {
    if (!arr.length) return true;
    const n = arr.length;
    for (let mask = 1; mask < (1 << n); mask++) {
      if (!(mask & 1)) continue; // ilk elemanı içeren gruplar
      let sum = 0; const rest = [];
      for (let i = 0; i < n; i++) { if (mask & (1 << i)) sum += arr[i]; else rest.push(arr[i]); }
      if (sum === played.rank && canPartition(rest)) return true;
    }
    return false;
  }
  return canPartition(vals);
}
function anyCapture(played, table) {
  if (isVale(played)) return table.length > 0;
  if (played.rank >= 12) return table.some(c => c.rank === played.rank);
  const nums = table.filter(c => c.rank < 11);
  for (let mask = 1; mask < (1 << nums.length); mask++) {
    const sub = nums.filter((_, i) => mask & (1 << i));
    if (validCapture(played, sub, table)) return true;
  }
  return false;
}
function scoreHand(captured, basras) {
  // captured: [takım0 kartları, takım1 kartları], basras: [sayı, sayı]
  const out = [0, 0]; const detail = [{}, {}];
  for (let t = 0; t < 2; t++) {
    const cards = captured[t];
    detail[t].kartSayisi = cards.length;
    detail[t].cogunluk = cards.length > 26 ? 13 : 0;
    detail[t].basra = basras[t] * 10;
    detail[t].sinek2 = cards.some(c => c.suit === 'sinek' && c.rank === 2) ? 2 : 0;
    detail[t].karo10 = cards.some(c => c.suit === 'karo' && c.rank === 10) ? 3 : 0;
    detail[t].as = cards.filter(c => c.rank === 1).length;
    detail[t].vale = cards.filter(c => c.rank === 11).length;
    out[t] = detail[t].cogunluk + detail[t].basra + detail[t].sinek2 + detail[t].karo10 + detail[t].as + detail[t].vale;
  }
  return { scores: out, detail };
}

// ---------- Durum ----------
const players = new Map(); // username -> {username, ws, friends:Set, requests:Set, roomId}
const rooms = new Map();   // id -> room
let roomSeq = 0;

function makeRoom(host, target) {
  const id = 'R' + (++roomSeq);
  const ABC = 'ABCDEFGHJKLMNPRSTUVYZ';
  const code = Array.from({ length: 5 }, () => ABC[Math.floor(Math.random() * ABC.length)]).join('');
  const room = {
    id, code, target: target || 151, host,
    seats: [host, null, null, null], // koltuk 0..3, takımlar 0&2, 1&3
    started: false, dealer: 0, handNo: 0,
    matchScore: [0, 0], phase: 'lobby', // lobby|cut|play|handEnd|matchEnd
    deck: [], table: [], hands: [[], [], [], []], captured: [[], []], basras: [0, 0],
    basraCards: [[], []], turn: 0, lastCapturer: null, daban: null,
    log: [], lastEvent: null, eventSeq: 0, lastPlay: null, cutBy: null, playsThisRound: 0, prevValeClear: false,
  };
  rooms.set(id, room);
  return room;
}
const seatName = (room, i) => room.seats[i] || ('Bot ' + (i + 1));
const isBot = (room, i) => !room.seats[i];

function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function sendTo(username, obj) { const p = players.get(username); if (p) send(p.ws, obj); }

function publicState(room, forUser) {
  const mySeat = room.seats.indexOf(forUser);
  return {
    type: 'state', roomId: room.id, code: room.code, target: room.target,
    seats: room.seats.map((s, i) => ({ name: seatName(room, i), bot: !s, online: s ? !!(players.get(s) && players.get(s).ws) : false })),
    mySeat, phase: room.phase, dealer: room.dealer, turn: room.turn, handNo: room.handNo,
    matchScore: room.matchScore, table: room.table, daban: room.daban,
    myHand: mySeat >= 0 ? room.hands[mySeat] : [],
    handCounts: room.hands.map(h => h.length),
    capturedCounts: room.captured.map(c => c.length), basras: room.basras,
    deckLeft: room.deck.length, log: room.log.slice(-6), lastEvent: room.lastEvent,
    cutBy: room.cutBy, handResult: room.handResult || null, matchWinner: room.matchWinner ?? null,
    eventSeq: room.eventSeq, lastPlay: room.lastPlay, host: room.host,
    basraCards: room.basraCards,
  };
}
function setEvent(room, ev) { room.lastEvent = ev; room.eventSeq++; }
function broadcast(room) {
  for (const s of room.seats) if (s) sendTo(s, publicState(room, s));
}
function friendState(username) {
  const p = players.get(username); if (!p) return;
  send(p.ws, {
    type: 'friends',
    friends: [...p.friends].map(f => ({ name: f, online: !!(players.get(f) && players.get(f).ws) })),
    requests: [...p.requests],
  });
}
function notifyFriends(username) {
  const p = players.get(username); if (!p) return;
  for (const f of p.friends) friendState(f);
}

// ---------- El akışı ----------
function startHand(room) {
  room.handNo++;
  room.deck = newDeck();
  room.table = []; room.hands = [[], [], [], []]; room.captured = [[], []];
  room.basras = [0, 0]; room.basraCards = [[], []]; room.lastCapturer = null;
  room.handResult = null; room.playsThisRound = 0; room.prevValeClear = false;
  room.phase = 'shuffle';
  room.cutBy = (room.dealer + 1) % 4; // dağıtanın solu keser
  setEvent(room, { kind: 'yeniOyun', text: room.handNo + '. oyun — ' + seatName(room, room.dealer) + ' dağıtıyor, ' + seatName(room, room.cutBy) + ' kesiyor' });
  broadcast(room);
  setTimeout(() => {
    if (room.phase !== 'shuffle') return;
    room.phase = 'cut';
    setEvent(room, { kind: 'kesme', text: seatName(room, room.cutBy) + ' desteyi kesiyor' });
    broadcast(room);
    maybeBotCut(room);
  }, 2000);
}
function doCut(room, at) {
  const n = room.deck.length;
  const k = Math.max(1, Math.min(n - 1, at || Math.floor(n / 2)));
  room.deck = room.deck.slice(k).concat(room.deck.slice(0, k));
  // Daban: en alttaki kart açık; Vale ise bir üstü, o da Vale ise bir üstü daha
  let di = room.deck.length - 1;
  while (di > 0 && isVale(room.deck[di])) di--;
  room.daban = room.deck[di];
  // Yere 4 açık: Vale açılırsa en alta (dabanın altına) gider, yerine yenisi
  room.table = [];
  while (room.table.length < 4) {
    const c = room.deck.shift();
    if (isVale(c)) { room.deck.push(c); continue; }
    room.table.push(c);
  }
  dealRound(room);
  room.phase = 'dealing';
  room.turn = (room.dealer + 1) % 4;
  setEvent(room, { kind: 'dagitiliyor', text: 'Kağıtlar dağıtılıyor. Daban: ' + cardName(room.daban) });
  broadcast(room);
  setTimeout(() => {
    if (room.phase !== 'dealing') return;
    room.phase = 'play';
    setEvent(room, { kind: 'dagitildi', text: 'Kağıtlar dağıtıldı. Daban: ' + cardName(room.daban) });
    broadcast(room);
    maybeBotPlay(room);
  }, 3400);
}
function dealRound(room) {
  // Sağdan başlayarak tek tek 4'er
  for (let round = 0; round < 4; round++)
    for (let i = 1; i <= 4; i++) {
      const seat = (room.dealer + i) % 4;
      if (room.deck.length) room.hands[seat].push(room.deck.shift());
    }
  room.playsThisRound = 0; room.prevValeClear = false;
}
function cardName(c) {
  const r = { 1: 'As', 11: 'Vale', 12: 'Kız', 13: 'Papaz' }[c.rank] || c.rank;
  const s = { sinek: 'Sinek', karo: 'Karo', kupa: 'Kupa', maca: 'Maça' }[c.suit];
  return s + ' ' + r;
}

function applyPlay(room, seat, cardId, chosenIds) {
  if (room.phase !== 'play' || room.turn !== seat) return 'Sıra sende değil';
  const hand = room.hands[seat];
  const idx = hand.findIndex(c => c.id === cardId);
  if (idx < 0) return 'Kart elinde yok';
  const card = hand[idx];
  const team = seat % 2;
  // Zorunlu Kız: yerde Kız varken elinde Kız varsa Kızla yemek zorunlu
  // (başka kart atmak serbest — kullanıcı düzeltmesi; ama Kız seçilirse yemeli)
  const chosen = (chosenIds || []).map(id => room.table.find(c => c.id === id)).filter(Boolean);
  const wantsCapture = chosen.length > 0;
  if (wantsCapture && !validCapture(card, chosen, room.table)) return 'Bu yeme geçerli değil';
  if (!wantsCapture && anyCapture(card, room.table)) return 'Bu kartla yiyebilirsin, Ye demelisin (başka kart seçebilirsin)';

  hand.splice(idx, 1);
  room.playsThisRound++;
  const isLastPlayOfRound = room.hands.every(h => h.length === 0);
  let event = null;

  if (wantsCapture) {
    const tableWas = room.table.length;
    room.table = room.table.filter(c => !chosen.includes(c));
    room.captured[team].push(card, ...chosen);
    room.lastCapturer = seat;
    const cleared = room.table.length === 0;
    if (cleared && !isVale(card)) {
      room.basras[team]++;
      room.basraCards[team].push(card);
      event = { kind: 'basra', seat, text: 'BASRA! ' + seatName(room, seat) + ' +10' };
    } else if (isVale(card)) {
      event = { kind: 'kelAlma', seat, text: seatName(room, seat) + ' vale ile hepsini aldı' };
    } else {
      event = { kind: 'yeme', seat, text: seatName(room, seat) + ' ' + cardName(card) + ' ile yedi' };
    }
    // Kel sesi koşulu için: sondan önceki oyun vale ile masayı temizledi mi?
    room.prevValeClear = cleared && isVale(card) && !isLastPlayOfRound && room.playsThisRound === 15;
  } else {
    // Yere atma
    const tableEmpty = room.table.length === 0;
    room.table.push(card);
    if (isVale(card) && tableEmpty && room.prevValeClear && isLastPlayOfRound) {
      event = { kind: 'kel', seat, text: 'Off ya, kel yere düştü!' };
    } else {
      event = { kind: 'atma', seat, text: seatName(room, seat) + ' ' + cardName(card) + ' attı' };
    }
    if (!(room.playsThisRound === 15)) room.prevValeClear = false;
  }
  setEvent(room, event); room.lastPlay = { seat, card, capturedIds: chosen.map(c=>c.id), kind: event.kind };
  room.log.push(event.text);

  // Tur bitti mi?
  if (room.hands.every(h => h.length === 0)) {
    if (room.deck.length >= 16) {
      dealRound(room);
      room.turn = (seat + 1) % 4;
      if (event.kind === 'basra' || event.kind === 'kel') setEvent(room, { ...event, text: event.text + ' · Yeni kağıtlar dağıtıldı' });
      else setEvent(room, { kind: 'yeniTur', text: 'Yeni kağıtlar dağıtıldı' });
      broadcast(room);
      setTimeout(() => maybeBotPlay(room), 1500);
      return null;
    }
    return endHand(room, event);
  }
  room.turn = (seat + 1) % 4;
  broadcast(room);
  maybeBotPlay(room);
  return null;
}

function endHand(room, prevEvent) {
  // Yerde kalanlar son yiyene
  if (room.table.length && room.lastCapturer !== null) {
    room.captured[room.lastCapturer % 2].push(...room.table);
    room.table = [];
  }
  const { scores, detail } = scoreHand(room.captured, room.basras);
  room.matchScore[0] += scores[0]; room.matchScore[1] += scores[1];
  room.handResult = {
    scores, detail, matchScore: [...room.matchScore],
    captured: room.captured, basraCards: room.basraCards,
  };
  const [a, b] = room.matchScore;
  if ((a >= room.target || b >= room.target) && a !== b) {
    room.phase = 'matchEnd';
    room.matchWinner = a > b ? 0 : 1;
    const macText = 'Maçı ' + (room.matchWinner === 0 ? '1. takım' : '2. takım') + ' kazandı! ' + a + ' - ' + b + ' Tebrikler!';
    if (prevEvent && (prevEvent.kind === 'kel' || prevEvent.kind === 'basra'))
      setEvent(room, { ...prevEvent, text: prevEvent.text + ' · ' + macText });
    else setEvent(room, { kind: 'macSonu', text: macText });
  } else {
    room.phase = 'handEnd';
    const elText = room.handNo + '. oyun bitti: ' + scores[0] + ' - ' + scores[1] + ' (maç: ' + a + ' - ' + b + ')';
    if (prevEvent && (prevEvent.kind === 'kel' || prevEvent.kind === 'basra'))
      setEvent(room, { ...prevEvent, text: prevEvent.text + ' · ' + elText });
    else setEvent(room, { kind: 'elSonu', text: elText });
  }
  broadcast(room);
  return null;
}

// ---------- Botlar ----------
function maybeBotCut(room) {
  if (room.phase === 'cut' && isBot(room, room.cutBy)) {
    setTimeout(() => { if (room.phase === 'cut') doCut(room, 5 + Math.floor(Math.random() * 40)); }, 900);
  }
}
function botMove(room, seat) {
  const hand = room.hands[seat];
  // Zorunlu kız / yeme seçenekleri
  let best = null;
  for (const card of hand) {
    if (isVale(card) && room.table.length >= 3) best = { card, chosen: [...room.table] };
    else if (anyCapture(card, room.table)) {
      // en çok kart alan geçerli alt küme
      const nums = room.table;
      let bestSub = null;
      for (let mask = 1; mask < (1 << nums.length); mask++) {
        const sub = nums.filter((_, i) => mask & (1 << i));
        if (validCapture(card, sub, room.table) && (!bestSub || sub.length > bestSub.length)) bestSub = sub;
      }
      if (bestSub && (!best || bestSub.length > best.chosen.length)) best = { card, chosen: bestSub };
    }
  }
  if (best) return applyPlay(room, seat, best.card.id, best.chosen.map(c => c.id));
  // Yemeyen en küçük kartı at (vale sakla)
  const sorted = [...hand].sort((a, b) => (isVale(a) ? 99 : a.rank) - (isVale(b) ? 99 : b.rank));
  const card = sorted.find(c => !anyCapture(c, room.table)) || sorted[0];
  if (anyCapture(card, room.table)) {
    const sub = room.table.filter(c => validCapture(card, [c], room.table));
    return applyPlay(room, seat, card.id, (sub.length ? [sub[0]] : room.table).map(c => c.id));
  }
  return applyPlay(room, seat, card.id, []);
}
function maybeBotPlay(room) {
  if (room.phase === 'play' && isBot(room, room.turn)) {
    const seat = room.turn;
    setTimeout(() => { if (room.phase === 'play' && room.turn === seat) botMove(room, seat); }, 800);
  }
}

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server });
wss.on('connection', ws => {
  let me = null;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const err = text => send(ws, { type: 'error', text });

    if (m.type === 'register') {
      const name = String(m.username || '').trim().replace(/\s+/g, ' ');
      if (!/^[\p{L}\p{N}_. ]{3,20}$/u.test(name)) return err('İsim 3-20 harf/rakam olmalı (örn. Hüso27)');
      const existing = players.get(name);
      if (existing && existing.ws && existing.ws !== ws) return err('Bu isim alınmış, başka isim seç');
      if (!existing) players.set(name, { username: name, ws, friends: new Set(), requests: new Set(), roomId: null });
      else existing.ws = ws;
      me = name;
      send(ws, { type: 'registered', username: name });
      friendState(name); notifyFriends(name);
      const p = players.get(name);
      if (p.roomId && rooms.has(p.roomId)) send(ws, publicState(rooms.get(p.roomId), name));
      return;
    }
    if (!me) return err('Önce isim koy');
    const P = players.get(me);

    if (m.type === 'search') {
      const q = String(m.query || '').trim().toLocaleLowerCase('tr');
      const results = [...players.keys()]
        .filter(n => n !== me && n.toLocaleLowerCase('tr').includes(q))
        .slice(0, 10)
        .map(n => ({ name: n, online: !!players.get(n).ws, friend: P.friends.has(n) }));
      return send(ws, { type: 'searchResults', results });
    }
    if (m.type === 'friendRequest') {
      const t = players.get(m.to); if (!t) return err('Oyuncu bulunamadı');
      t.requests.add(me); friendState(m.to);
      return send(ws, { type: 'info', text: m.to + ' kişisine arkadaşlık isteği gitti' });
    }
    if (m.type === 'friendAccept') {
      const from = m.from; if (!P.requests.has(from)) return;
      P.requests.delete(from); P.friends.add(from);
      const fp = players.get(from); if (fp) fp.friends.add(me);
      friendState(me); friendState(from);
      return;
    }
    if (m.type === 'friendDecline') { P.requests.delete(m.from); friendState(me); return; }
    if (m.type === 'createRoom') {
      const t = Math.floor(+m.target); const room = makeRoom(me, (t >= 21 && t <= 1001) ? t : 151);
      P.roomId = room.id;
      return broadcast(room);
    }
    if (m.type === 'joinCode') {
      const room = [...rooms.values()].find(r => r.code === String(m.code || '').toUpperCase());
      if (!room) return err('Kod bulunamadı');
      return joinRoom(room);
    }
    if (m.type === 'invite') {
      const room = rooms.get(P.roomId); if (!room) return err('Önce oda kur');
      if (!P.friends.has(m.to)) return err('Önce arkadaş olmalısınız');
      sendTo(m.to, { type: 'invite', from: me, roomId: room.id, code: room.code });
      return send(ws, { type: 'info', text: m.to + ' davet edildi' });
    }
    if (m.type === 'acceptInvite') {
      const room = rooms.get(m.roomId); if (!room) return err('Oda kapanmış');
      return joinRoom(room);
    }
    function joinRoom(room) {
      if (room.seats.includes(me)) { P.roomId = room.id; return broadcast(room); }
      const free = room.seats.indexOf(null);
      if (free < 0) return err('Masa dolu');
      room.seats[free] = me; P.roomId = room.id;
      room.log.push(me + ' masaya oturdu');
      broadcast(room);
    }
    if (m.type === 'startMatch') {
      const room = rooms.get(P.roomId); if (!room) return;
      if (room.host !== me) return err('Maçı oda kuran başlatır');
      room.started = true; room.matchScore = [0, 0]; room.handNo = 0; room.dealer = Math.floor(Math.random() * 4);
      room.matchWinner = null;
      return startHand(room);
    }
    if (m.type === 'cut') {
      const room = rooms.get(P.roomId); if (!room || room.phase !== 'cut') return;
      if (room.seats[room.cutBy] !== me) return err('Kesme sırası sende değil');
      return doCut(room, m.at);
    }
    if (m.type === 'play') {
      const room = rooms.get(P.roomId); if (!room) return;
      const seat = room.seats.indexOf(me);
      const e = applyPlay(room, seat, m.cardId, m.chosenIds || []);
      if (e) err(e);
      return;
    }
    if (m.type === 'nextHand') {
      const room = rooms.get(P.roomId); if (!room || room.phase !== 'handEnd') return;
      room.dealer = (room.dealer + 1) % 4;
      return startHand(room);
    }
    if (m.type === 'leaveRoom') {
      const room = rooms.get(P.roomId);
      if (room) { const i = room.seats.indexOf(me); if (i >= 0) room.seats[i] = null; broadcast(room); maybeBotPlay(room); maybeBotCut(room); }
      P.roomId = null;
      return send(ws, { type: 'leftRoom' });
    }
  });
  ws.on('close', () => {
    if (me && players.get(me) && players.get(me).ws === ws) {
      players.get(me).ws = null;
      notifyFriends(me);
      const rid = players.get(me).roomId;
      if (rid && rooms.has(rid)) broadcast(rooms.get(rid));
    }
  });
});

if (require.main === module) server.listen(PORT, () => console.log('Basra online: http://localhost:' + PORT));
module.exports = { validCapture, anyCapture, scoreHand, newDeck, _test: { makeRoom, applyPlay, rooms, players } };
