const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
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

  socket.on('start', () => {
    const code = socket.data.room, r = rooms[code];
    if (!r || r.host !== socket.id || r.players.length < 2) return;
    r.started = true;
    io.to(code).emit('start');
    setTimeout(() => { if (rooms[code]) io.to(code).emit('liberar'); }, 13000);   // 3 s de contagem + 10 s de preparação: libera os 2 juntos
  });

  socket.on('revanche', () => {
    const code = socket.data.room, r = rooms[code];
    if (!r || r.players.length < 2) return;
    r.rev = r.rev || new Set();
    r.rev.add(socket.id);
    if (r.rev.size >= 2) {
      r.rev = null;
      io.to(code).emit('start');
      setTimeout(() => { if (rooms[code]) io.to(code).emit('liberar'); }, 13000);
    }
  });

  // posição, tiro e dano: só repassa para o outro jogador
  socket.on('pos', d => { const c = socket.data.room; if (c) socket.to(c).volatile.emit('pos', d); });
  socket.on('shot', d => { const c = socket.data.room; if (c) socket.to(c).emit('shot', d); });
  socket.on('hit', d => { const c = socket.data.room; if (c) socket.to(c).emit('hit', d); });

  socket.on('gelo', d => { const c = socket.data.room; if (c) socket.to(c).emit('gelo-outro', d); });

  socket.on('sair-sala', () => leave(socket));
  socket.on('disconnect', () => leave(socket));
});

server.listen(process.env.PORT || 3000, () => console.log('Fogogratis no ar'));
