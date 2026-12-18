const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
process.on('uncaughtException', e => console.error('uncaughtException', e));
process.on('unhandledRejection', e => console.error('unhandledRejection', e));
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'fogogratis.html')));

// rooms[codigo] = { host: socketId, players: [socketId...], started: bool }
const rooms = {};
const clean = c => String(c || '').replace(/\s/g, '').toUpperCase().slice(0, 4);

function leave(socket) {
  const code = socket.data.room;
  if (!code) return;
  socket.data.room = null;
  socket.leave(code);
  const r = rooms[code];
  if (!r) return;
  r.players = r.players.filter(id => id !== socket.id);
  socket.to(code).emit('saiu', 'Jogador saiu');
  if (r.players.length === 0 || r.host === socket.id) {
    io.in(code).socketsLeave(code);
    delete rooms[code];
  }
}

io.on('connection', socket => {
  socket.on('criar-sala', code => {
    code = clean(code);
    if (code.length !== 4) return socket.emit('erro', 'código inválido');
    if (rooms[code]) return socket.emit('erro', 'código em uso, tente de novo');
    leave(socket);
    rooms[code] = { host: socket.id, players: [socket.id], started: false };
    socket.join(code);
    socket.data.room = code;
    socket.emit('sala-criada', code);
  });

  socket.on('entrar-sala', code => {
    code = clean(code);
    const r = rooms[code];
    if (!r) return socket.emit('erro', 'sala não encontrada');
    if (r.started) return socket.emit('erro', 'a partida já começou');
    if (r.players.length >= 2) return socket.emit('erro', 'sala cheia');
    leave(socket);
    r.players.push(socket.id);
    socket.join(code);
    socket.data.room = code;
    socket.emit('sala-entrada', code);
    if (r.players.length === 2) io.to(code).emit('conectado', '2/2 - Conectado!');
  });

  socket.on('start', d => {
    const code = socket.data.room, r = rooms[code];
    if (!r || r.host !== socket.id || r.players.length < 2) return;
    r.started = true; r.rounds = !!(d && d.rounds); r.duo = !!(d && d.duo);
    io.to(code).emit('start', { rounds: r.rounds, duo: r.duo });
    setTimeout(() => { if (rooms[code]) io.to(code).emit('liberar'); }, 13000);   // 3 s de contagem + 10 s de preparação: libera os 2 juntos
  });

  socket.on('revanche', () => {
    const code = socket.data.room, r = rooms[code];
    if (!r || r.players.length < 2) return;
    r.rev = r.rev || new Set();
    r.rev.add(socket.id);
    if (r.rev.size >= 2) {
      r.rev = null;
      io.to(code).emit('start', { rounds: !!r.rounds, duo: !!r.duo });
      setTimeout(() => { if (rooms[code]) io.to(code).emit('liberar'); }, 13000);
    }
  });

  // chat global: manda a mensagem pra todos (limite de tamanho e de frequência)
  socket.on('chat', d => { const now = Date.now(); if (now - (socket.data.ct || 0) < 800) return; if (!d || typeof d.t !== 'string') return; const t = d.t.trim().slice(0, 120); if (!t) return; socket.data.ct = now; io.emit('chat', { n: String(d.n || 'JOGADOR').slice(0, 14), t }); });
  // posição, tiro e dano: só repassa para o outro jogador
  socket.on('pos', d => { const c = socket.data.room; if (c) { if (d && typeof d === 'object') d.pid = socket.data.uid || ''; socket.to(c).volatile.emit('pos', d); } });
  // dupla: estado do lobby, fim da partida e "assistindo" só repassam ao parceiro da sala
  socket.on('duo-st', d => { const c = socket.data.room; if (c) socket.to(c).emit('duo-st', d); });
  socket.on('duo-fim', d => { const c = socket.data.room; if (c) socket.to(c).emit('duo-fim', d); });
  socket.on('duo-w', d => { const c = socket.data.room; if (c) socket.to(c).emit('duo-w', d); });
  socket.on('shot', d => { const c = socket.data.room; if (c) socket.to(c).emit('shot', d); });
  socket.on('hit', d => { const c = socket.data.room; if (c) socket.to(c).emit('hit', d); });

  socket.on('gra', d => { const c = socket.data.room; if (c) socket.to(c).emit('gra-outro', d); });
  socket.on('gelo', d => { const c = socket.data.room; if (c) socket.to(c).emit('gelo-outro', d); });

  socket.on('sair-sala', () => leave(socket));
  socket.on('disconnect', () => leave(socket));
});

/* ===== AMIGOS POR ID (salvo em data.json no servidor) ===== */
const fs = require('fs');
const DB = path.join(__dirname, 'data.json');
let users = {};
try { users = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch (e) {}
let dirty = false;
const save = () => { dirty = true; };
setInterval(() => { if (dirty) { dirty = false; try { fs.writeFileSync(DB, JSON.stringify(users)); } catch (e) {} } }, 2000);
const online = {};   // id -> socket.id
const rnd = () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
const newId = () => { let id; do { id = String(1000000 + Math.floor(Math.random() * 9000000)); } while (users[id]); return id; };
const fview = id => { const u = users[id] || {}; return { id, name: u.name || 'JOGADOR', photo: u.photo || '', online: !!online[id], match: !!(online[id] && sockOf(id) && sockOf(id).data.match) }; };
const flist = id => ({ friends: users[id].friends.map(fview), reqs: users[id].reqs.map(fview) });
const sendList = id => { if (users[id] && online[id]) io.to(online[id]).emit('amigos', flist(id)); };
const sockOf = id => (online[id] ? io.sockets.sockets.get(online[id]) : null);

const rkAll = () => Object.keys(users).filter(k => users[k].name).sort((a, b) => ((users[b].pts | 0) - (users[a].pts | 0)) || a.localeCompare(b));
const rkPayload = (all, id) => ({ top: all.slice(0, 100).map(k => ({ id: k, n: users[k].name, p: users[k].pts | 0 })), me: { pos: id ? all.indexOf(id) + 1 : 0, p: id && users[id] ? users[id].pts | 0 : 0 } });
let rkT = null;
const rkBroadcast = () => {
  if (rkT) return;
  rkT = setTimeout(() => {
    rkT = null; const all = rkAll();
    for (const [, s] of io.sockets.sockets) if (s.rooms.has('rk')) s.emit('rank-up', rkPayload(all, s.data.uid));
  }, 800);
};

io.on('connection', socket => {
  const me = () => socket.data.uid;
  const err = m => socket.emit('amigo-erro', m);

  socket.on('reg', d => {
    d = d || {};
    let id = /^\d{7}$/.test(d.id) ? d.id : null, u = id && users[id];
    if (u && u.tok !== d.tok) { id = null; u = null; }       // token não bate: novo perfil
    if (!u) {
      if (!id) id = newId();
      users[id] = u = { tok: String(d.tok || rnd()), name: '', photo: '', friends: [], reqs: [] };
    }
    u.name = String(d.name || 'JOGADOR').slice(0, 12);
    u.photo = typeof d.photo === 'string' && d.photo.length < 30000 ? d.photo : '';
    if (d.pts !== undefined) u.pts = Math.max(0, Math.min(99999, d.pts | 0));
    socket.data.uid = id; online[id] = socket.id; save();
    socket.emit('reg-ok', Object.assign({ id, tok: u.tok }, flist(id)));
    u.reqs.forEach(r => socket.emit('amigo-pedido', fview(r)));   // pedidos que chegaram offline
    u.friends.forEach(sendList);
  });

  socket.on('upd', d => {
    const id = me(); if (!id || !users[id]) return; d = d || {};
    users[id].name = String(d.name || 'JOGADOR').slice(0, 12);
    users[id].photo = typeof d.photo === 'string' && d.photo.length < 30000 ? d.photo : '';
    if (d.pts !== undefined) users[id].pts = Math.max(0, Math.min(99999, d.pts | 0));
    save(); users[id].friends.forEach(sendList); rkBroadcast();
  });

  // ranking global ao vivo (top 100 por pontos = maior patente primeiro)
  socket.on('rank-sub', () => { socket.join('rk'); socket.emit('rank-up', rkPayload(rkAll(), me())); });
  socket.on('rank-unsub', () => socket.leave('rk'));
  socket.on('rank-fotos', d => {
    const out = {}; for (const k of ((d && d.ids) || []).slice(0, 30)) { const u = users[String(k)]; if (u && u.photo) out[k] = u.photo; }
    socket.emit('rank-fotos', out);
  });

  socket.on('amigo-add', d => {
    const id0 = me(); if (!id0) return;
    const id = String((d && d.id) || '').replace(/\D/g, '');
    if (id === id0) return err('Esse é o seu ID');
    const tg = users[id]; if (!tg) return err('ID não encontrado');
    if (users[id0].friends.includes(id)) return err('Já é seu amigo');
    if (tg.reqs.includes(id0)) return err('Pedido já enviado');
    if (users[id0].reqs.includes(id)) return err('Esse jogador já te enviou um pedido');
    tg.reqs.push(id0); save();
    socket.emit('aviso', 'Pedido enviado');
    if (online[id]) io.to(online[id]).emit('amigo-pedido', fview(id0));
  });

  socket.on('amigo-resp', d => {
    const id0 = me(); if (!id0 || !d) return;
    const id = String(d.id), u = users[id0], i = u.reqs.indexOf(id); if (i < 0) return;
    u.reqs.splice(i, 1);
    if (d.ok && users[id]) {
      if (!u.friends.includes(id)) u.friends.push(id);
      if (!users[id].friends.includes(id0)) users[id].friends.push(id0);
      const s = sockOf(id); if (s) s.emit('aviso', u.name + ' aceitou seu pedido');
    } else {
      const s = sockOf(id); if (s) s.emit('aviso', 'Pedido recusado');
    }
    save(); sendList(id0); sendList(id);
  });

  socket.on('amigo-rem', d => {
    const id0 = me(); if (!id0 || !d) return; const id = String(d.id);
    users[id0].friends = users[id0].friends.filter(x => x !== id);
    if (users[id]) users[id].friends = users[id].friends.filter(x => x !== id0);
    save(); sendList(id0); sendList(id);
  });

  // restaura amigos vindos do Firebase (só na lista de quem pede; o convite exige amizade dos dois lados)
  socket.on('amigos-restore', d => {
    const id0 = me(); if (!id0 || !d || !Array.isArray(d.ids)) return;
    for (let id of d.ids.slice(0, 200)) { id = String(id); if (id !== id0 && users[id] && !users[id0].friends.includes(id)) users[id0].friends.push(id); }
    save(); sendList(id0); d.ids.forEach(i => sendList(String(i)));
  });
  socket.on('convite', d => {
    const id0 = me(); if (!id0 || !d) return; const id = String(d.id);
    if (!users[id0].friends.includes(id) || !users[id] || !users[id].friends.includes(id0)) return;
    const s = sockOf(id), r = s && s.data.room;
    if (!s || (r && rooms[r] && rooms[r].started) || s.data.room === socket.data.room) return socket.emit('aviso', 'Amigo indisponível');
    s.emit('convite', Object.assign(fview(id0), { code: String(d.code || ''), duo: !!d.duo }));
  });

  socket.on('convite-resp', d => {
    if (!d || d.ok) return;
    const s = sockOf(String(d.id)); if (s) s.emit('aviso', 'Convite recusado');
  });

  // ===== espectador =====
  const endWatch = s => { if (s.data.watchers) { s.data.watchers.forEach(sid => { const w = io.sockets.sockets.get(sid); if (w) { w.data.watching = null; w.emit('spec-fim'); } }); s.data.watchers.clear(); } };
  const unwatch = s => { const t = io.sockets.sockets.get(s.data.watching); s.data.watching = null; if (t && t.data.watchers) { t.data.watchers.delete(s.id); if (!t.data.watchers.size) t.emit('spec-off'); } };
  socket.on('em-partida', d => {
    const id = me(); if (!id) return;
    socket.data.match = !!(d && d.on);
    if (!socket.data.match) endWatch(socket);
    if (users[id]) users[id].friends.forEach(sendList);
  });
  socket.on('spec-ver', d => {
    const id0 = me(); if (!id0 || !d) return; const id = String(d.id);
    const s = sockOf(id);
    if (!users[id0].friends.includes(id) || !users[id] || !users[id].friends.includes(id0) || !s || !s.data.match) return socket.emit('spec-erro', 'Amigo não está em partida');
    unwatch(socket);
    if (!s.data.watchers) s.data.watchers = new Set();
    s.data.watchers.add(socket.id); socket.data.watching = s.id;
    socket.emit('spec-ok', { name: users[id].name || 'JOGADOR', tid: s.id }); s.emit('spec-on');
  });
  socket.on('spec-st', d => { const w = socket.data.watchers; if (w && w.size) w.forEach(sid => io.to(sid).volatile.emit('spec-st', d)); });
  socket.on('spec-sair', () => unwatch(socket));
  // sinalização WebRTC (só entre espectador e jogador assistido)
  socket.on('rtc', d => {
    if (!d || !d.to) return;
    if (socket.data.watching !== d.to && !(socket.data.watchers && socket.data.watchers.has(d.to))) return;
    io.to(d.to).emit('rtc', { from: socket.id, sig: d.sig });
  });
  socket.on('disconnect', () => { unwatch(socket); endWatch(socket); });

  socket.on('disconnect', () => {
    const id = me();
    if (id && online[id] === socket.id) { delete online[id]; if (users[id]) users[id].friends.forEach(sendList); }
  });
});

server.listen(process.env.PORT || 3000, () => console.log('Fogogratis no ar'));
