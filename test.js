// Test: sunucuyu başlat, 4 istemciyle tam bir el oyna, kuralları doğrula.
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { validCapture, scoreHand } = require('./server.js');
const C = (suit, rank) => ({ suit, rank, id: suit + rank });
let fail = 0;
const ok = (cond, name) => { console.log((cond ? '✓ ' : '✗ ') + name); if (!cond) fail++; };

// Birim testleri
ok(validCapture(C('maca',10), [C('kupa',3),C('karo',7)], []), '10 ile 3+7 yenir');
ok(validCapture(C('maca',10), [C('kupa',3),C('karo',7),C('sinek',9),C('kupa',1)], []), '10 ile 3+7+9+1 hepsi yenir');
ok(!validCapture(C('maca',10), [C('kupa',3),C('sinek',9)], []), '10 ile 3+9 yenmez');
ok(validCapture(C('maca',12), [C('kupa',12)], []), 'Kız kızı yer');
ok(!validCapture(C('maca',12), [C('kupa',13)], []), 'Kız papazı yemez');
ok(validCapture(C('maca',11), [C('kupa',5),C('karo',12)], [C('kupa',5),C('karo',12)]), 'Vale hepsini alır');
const sc = scoreHand([[C('sinek',2),C('karo',10),C('kupa',1),C('maca',11)],[]],[1,0]);
ok(sc.scores[0] === 10+2+3+1+1, 'Puan: basra10+sinek2+karo10+as+vale = 17, geldi ' + sc.scores[0]);

// Canlı test: 4 istemci
const PORT = 3456;
const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT }, stdio: 'pipe' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

function client(name) {
  return new Promise(resolve => {
    const ws = new WebSocket('ws://localhost:' + PORT);
    const c = { name, ws, state: null, msgs: [],
      send: o => ws.send(JSON.stringify(o)),
      waitFor: async (pred, what) => { for (let i=0;i<200;i++){ if (pred(c)) return; await sleep(50);} throw new Error(name+' bekledi: '+what); } };
    ws.on('message', raw => { const m = JSON.parse(raw); c.msgs.push(m); if (m.type==='state') c.state = m; });
    ws.on('open', () => { c.send({type:'register', username:name}); resolve(c); });
  });
}
function canCap(card, table){
  if (card.rank===11) return table.length>0 ? table : null;
  if (card.rank>=12) { const m=table.find(c=>c.rank===card.rank); return m?[m]:null; }
  for (let mask=1; mask<(1<<table.length); mask++){
    const sub = table.filter((_,i)=>mask&(1<<i));
    if (validCapture(card, sub, table)) return sub;
  }
  return null;
}

(async () => {
  await sleep(600);
  const [huso, haso, ali, veli] = await Promise.all([client('Hüso27'), client('Haso27'), client('Ali34'), client('Veli34')]);
  await sleep(300);
  // Arkadaş arama + ekleme
  huso.send({type:'search', query:'Haso27'});
  await huso.waitFor(c=>c.msgs.some(m=>m.type==='searchResults'&&m.results.some(r=>r.name==='Haso27'&&r.online)), 'arama');
  ok(true, 'Arama Haso27 buldu, çevrimiçi');
  huso.send({type:'friendRequest', to:'Haso27'});
  await haso.waitFor(c=>c.msgs.some(m=>m.type==='friends'&&m.requests.includes('Hüso27')), 'istek');
  haso.send({type:'friendAccept', from:'Hüso27'});
  await huso.waitFor(c=>c.msgs.some(m=>m.type==='friends'&&m.friends.some(f=>f.name==='Haso27'&&f.online)), 'arkadaş');
  ok(true, 'Arkadaşlık kuruldu, yeşil nokta (online)');
  // Oda + davet + kod
  huso.send({type:'createRoom', target:51});
  await huso.waitFor(c=>c.state&&c.state.code, 'oda');
  const code = huso.state.code;
  ok(/^[A-Z]{5}$/.test(code), 'Oda kodu 5 harf: ' + code);
  huso.send({type:'invite', to:'Haso27'});
  await haso.waitFor(c=>c.msgs.some(m=>m.type==='invite'), 'davet');
  haso.send({type:'acceptInvite', roomId:haso.msgs.find(m=>m.type==='invite').roomId});
  ali.send({type:'joinCode', code}); veli.send({type:'joinCode', code});
  await huso.waitFor(c=>c.state.seats.every(s=>!s.bot), '4 kişi');
  ok(true, 'Davet + kodla 4 kişi masada');
  // Maç başlat, kes, oyna
  huso.send({type:'startMatch'});
  await huso.waitFor(c=>c.state.phase==='cut', 'kesme');
  const cutter = [huso,haso,ali,veli].find(c=>c.state.mySeat===c.state.cutBy);
  cutter.send({type:'cut', at:20});
  await huso.waitFor(c=>c.state.phase==='play', 'dağıtma');
  ok(huso.state.table.length===4 && huso.state.daban && huso.state.daban.rank!==11, 'Yerde 4 kart, daban vale değil: ' + JSON.stringify(huso.state.daban));
  ok(huso.state.myHand.length===4, 'Elde 4 kart');

  const clients = [huso,haso,ali,veli];
  let moves=0, basraSeen=false, kelSeen=false;
  while (moves < 200) {
    const st = huso.state;
    if (st.phase==='handEnd' || st.phase==='matchEnd') break;
    if (st.phase!=='play') { await sleep(100); continue; }
    const cur = clients.find(c=>c.state.mySeat===st.turn);
    if (!cur) { await sleep(100); continue; }
    await cur.waitFor(c=>c.state.turn===c.state.mySeat && c.state.phase==='play', 'sıra');
    const hand = cur.state.myHand, table = cur.state.table;
    let played=false;
    for (const card of hand) {
      const sub = canCap(card, table);
      if (sub) { cur.send({type:'play', cardId:card.id, chosenIds:sub.map(c=>c.id)}); played=true; break; }
    }
    if (!played) cur.send({type:'play', cardId:hand[0].id, chosenIds:[]});
    moves++;
    await sleep(60);
    if (huso.state.lastEvent?.kind==='basra') basraSeen=true;
    if (huso.state.lastEvent?.kind==='kel') kelSeen=true;
  }
  const st = huso.state;
  ok(st.phase==='handEnd'||st.phase==='matchEnd', 'Tam el oynandı, faz: ' + st.phase + ', hamle: ' + moves);
  const totalCaptured = st.handResult.captured[0].length + st.handResult.captured[1].length;
  ok(totalCaptured===52, '52 kartın hepsi toplandı: ' + totalCaptured);
  console.log('El puanı:', st.handResult.scores, 'Maç:', st.handResult.matchScore, 'Basra görüldü:', basraSeen, 'Kel:', kelSeen);
  srv.kill();
  console.log(fail ? ('\n' + fail + ' test BAŞARISIZ') : '\nTÜM TESTLER GEÇTİ');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HATA:', e.message); srv.kill(); process.exit(1); });
