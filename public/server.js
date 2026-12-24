const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

const USERS_FILE = path.join(__dirname, 'users.json');
let usersDB = {};
try {
  if (fs.existsSync(USERS_FILE)) usersDB = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
} catch { usersDB = {}; }

function saveUsersDB() {
  try { fs.writeFileSync(USERS_FILE, JSON.stringify(usersDB, null, 2)); } catch {}
}

app.get('/robots.txt', (req, res) => {
  res.type('text/plain');
  res.send('User-agent: *\nAllow: /\nSitemap: https://indoor-players.onrender.com/sitemap.xml\n');
});

app.post('/api/auth', (req, res) => {
  const { action, username, password, profile, history } = req.body || {};
  const uname = (username || '').trim().toLowerCase();
  if (!uname || !password || uname.length < 3) {
    return res.json({ ok: false, msg: 'Username (min 3 letters) aur password zaroori hai.' });
  }
  if (action === 'register') {
    if (usersDB[uname]) return res.json({ ok: false, msg: 'Ye username pehle se liya ja chuka hai.' });
    usersDB[uname] = { password, profile: { ...profile, username: uname, name: username.trim() }, history: history || [] };
    saveUsersDB();
    return res.json({ ok: true, profile: usersDB[uname].profile, history: usersDB[uname].history });
  }
  if (action === 'login') {
    const user = usersDB[uname];
    if (!user || user.password !== password) return res.json({ ok: false, msg: 'Galat username ya password!' });
    return res.json({ ok: true, profile: user.profile, history: user.history });
  }
  res.json({ ok: false, msg: 'Invalid request.' });
});

app.post('/api/sync', (req, res) => {
  const { username, password, profile, history } = req.body || {};
  const uname = (username || '').trim().toLowerCase();
  if (usersDB[uname] && usersDB[uname].password === password) {
    usersDB[uname].profile = profile;
    if (history) usersDB[uname].history = history;
    saveUsersDB();
    return res.json({ ok: true });
  }
  res.json({ ok: false });
});

app.get('/api/leaderboard', (req, res) => {
  const list = Object.values(usersDB)
    .map(u => ({
      name: u.profile?.name || 'Player',
      flag: u.profile?.flag || '🇮🇳',
      avatar: u.profile?.eqAvatar || '🧑',
      elo: u.profile?.elo || 800,
      coins: u.profile?.coins || 500,
      wins: u.profile?.wins || 0
    }))
    .sort((a, b) => b.elo - a.elo)
    .slice(0, 15);
  res.json(list);
});

app.get('/', (req, res) => {
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  const rootIndex = path.join(__dirname, 'index.html');
  if (fs.existsSync(publicIndex)) res.sendFile(publicIndex);
  else if (fs.existsSync(rootIndex)) res.sendFile(rootIndex);
  else res.status(404).send('index.html nahi mila!');
});

const rooms = new Map();
const onlinePlayers = new Map();
let quickQueue = [];

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateCode() : code;
}

function broadcastOnline() {
  io.emit('onlineCount', io.engine.clientsCount);
  io.emit('onlineList', Array.from(onlinePlayers.values()));
}

function pairPlayers(p1Sock, p2Sock, gameType, timeControl) {
  const code = generateCode();
  const p1 = onlinePlayers.get(p1Sock.id) || { name: 'Player 1' };
  const p2 = onlinePlayers.get(p2Sock.id) || { name: 'Player 2' };

  rooms.set(code, {
    code,
    gameType: gameType || 'chess',
    timeControl: timeControl ?? 600,
    players: { w: { id: p1Sock.id, name: p1.name }, b: { id: p2Sock.id, name: p2.name } }
  });

  p1Sock.join(code); p2Sock.join(code);
  p1Sock.data.roomCode = code; p1Sock.data.color = 'w';
  p2Sock.data.roomCode = code; p2Sock.data.color = 'b';

  if (onlinePlayers.has(p1Sock.id)) onlinePlayers.get(p1Sock.id).inGame = true;
  if (onlinePlayers.has(p2Sock.id)) onlinePlayers.get(p2Sock.id).inGame = true;
  broadcastOnline();

  p1Sock.emit('directMatchStart', { code, gameType: gameType || 'chess', color: 'w', timeControl: timeControl ?? 600, opponentName: p2.name });
  p2Sock.emit('directMatchStart', { code, gameType: gameType || 'chess', color: 'b', timeControl: timeControl ?? 600, opponentName: p1.name });
}

io.on('connection', (socket) => {
  onlinePlayers.set(socket.id, { id: socket.id, username: 'guest', name: 'Guest', flag: '🇮🇳', avatar: '🧑', elo: 800, inGame: false });
  broadcastOnline();

  // Ping & Network Status Relay
  socket.on('pingCheck', (cb) => { if (typeof cb === 'function') cb(); });
  socket.on('netStatus', ({ code, status, ping }) => {
    if (code) socket.to(code).emit('oppNetStatus', { status, ping });
  });

  socket.on('globalChat', ({ sender, flag, avatar, text }) => {
    if (!text || !text.trim()) return;
    io.emit('globalChat', {
      sender: sender || 'Player',
      flag: flag || '🇮🇳',
      avatar: avatar || '🧑',
      text: text.trim().slice(0, 200)
    });
  });

  socket.on('registerPresence', (p) => {
    if (!p) return;
    onlinePlayers.set(socket.id, {
      id: socket.id,
      username: (p.username || 'guest').toLowerCase(),
      name: p.name || 'Player',
      flag: p.flag || '🇮🇳',
      avatar: p.avatar || '🧑',
      elo: p.elo || 800,
      inGame: Boolean(socket.data.roomCode)
    });
    broadcastOnline();
  });

  socket.on('quickMatch', ({ gameType, timeControl }) => {
    const gt = gameType || 'chess';
    quickQueue = quickQueue.filter(q => q.id !== socket.id && io.sockets.sockets.has(q.id));
    const idx = quickQueue.findIndex(q => q.gameType === gt);
    if (idx !== -1) {
      const opp = quickQueue.splice(idx, 1)[0];
      const oppSock = io.sockets.sockets.get(opp.id);
      if (oppSock) {
        pairPlayers(oppSock, socket, gt, opp.timeControl ?? timeControl ?? 600);
        return;
      }
    }
    quickQueue.push({ id: socket.id, gameType: gt, timeControl: timeControl ?? 600 });
    socket.emit('quickMatchWaiting', { gameType: gt });
  });

  socket.on('cancelQuickMatch', () => {
    quickQueue = quickQueue.filter(q => q.id !== socket.id);
  });

  socket.on('sendChallenge', ({ toId, gameType, timeControl }) => {
    const target = io.sockets.sockets.get(toId);
    const from = onlinePlayers.get(socket.id);
    if (!target || !from) return socket.emit('roomError', 'Player abhi offline hai.');
    target.emit('incomingChallenge', {
      fromId: socket.id,
      fromName: from.name,
      fromUsername: from.username,
      fromFlag: from.flag,
      fromAvatar: from.avatar,
      fromElo: from.elo,
      gameType: gameType || 'chess',
      timeControl: timeControl ?? 600
    });
  });

  socket.on('respondChallenge', ({ fromId, accept, gameType, timeControl }) => {
    const fromSock = io.sockets.sockets.get(fromId);
    if (!fromSock) return;
    if (!accept) {
      const me = onlinePlayers.get(socket.id);
      return fromSock.emit('challengeDeclined', { byName: me?.name || 'Player' });
    }
    pairPlayers(fromSock, socket, gameType || 'chess', timeControl ?? 600);
  });

  socket.on('createRoom', ({ playerName, gameType, timeControl }) => {
    const code = generateCode();
    const gt = gameType || 'chess';
    rooms.set(code, {
      code,
      gameType: gt,
      timeControl: timeControl ?? 600,
      players: { w: { id: socket.id, name: playerName || 'Player 1' }, b: null }
    });
    socket.join(code);
    socket.data.roomCode = code; socket.data.color = 'w';
    if (onlinePlayers.has(socket.id)) onlinePlayers.get(socket.id).inGame = true;
    broadcastOnline();
    socket.emit('roomCreated', { code, gameType: gt, color: 'w', timeControl: timeControl ?? 600 });
  });

  socket.on('joinRoom', ({ code, playerName }) => {
    const roomCode = (code || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('roomError', 'Room not found. Code check karo.');
    if (room.players.b) return socket.emit('roomError', 'Room full hai.');

    room.players.b = { id: socket.id, name: playerName || 'Player 2' };
    socket.join(roomCode);
    socket.data.roomCode = roomCode; socket.data.color = 'b';
    if (onlinePlayers.has(socket.id)) onlinePlayers.get(socket.id).inGame = true;
    broadcastOnline();

    socket.emit('roomJoined', { code: roomCode, gameType: room.gameType, color: 'b', timeControl: room.timeControl, opponentName: room.players.w.name });
    io.to(room.players.w.id).emit('opponentJoined', { opponentName: room.players.b.name });
  });

  socket.on('makeMove', ({ code, move }) => socket.to(code).emit('opponentMove', move));
  socket.on('gameAction', ({ code, action }) => socket.to(code).emit('gameAction', action));
  socket.on('emojiReaction', ({ code, emoji }) => socket.to(code).emit('emojiReaction', { emoji }));
  socket.on('chatMessage', ({ code, sender, text }) => {
    if (!text || !text.trim()) return;
    io.to(code).emit('chatMessage', { sender, text: text.trim().slice(0, 200) });
  });
  socket.on('resign', ({ code, color }) => socket.to(code).emit('opponentResigned', { color }));

  socket.on('rtcOffer', ({ code, offer, fromName }) => socket.to(code).emit('rtcOffer', { offer, fromName }));
  socket.on('rtcAnswer', ({ code, answer }) => socket.to(code).emit('rtcAnswer', { answer }));
  socket.on('rtcIce', ({ code, candidate }) => socket.to(code).emit('rtcIce', { candidate }));
  socket.on('callEnd', ({ code }) => socket.to(code).emit('callEnd'));

  socket.on('offerDraw', ({ code }) => socket.to(code).emit('drawOffered'));
  socket.on('respondDraw', ({ code, accept }) => io.to(code).emit('drawResult', { accept }));
  socket.on('requestRematch', ({ code }) => socket.to(code).emit('rematchRequested'));
  socket.on('respondRematch', ({ code, accept }) => {
    if (accept) io.to(code).emit('rematchStart');
    else socket.to(code).emit('rematchDeclined');
  });

  socket.on('leaveRoom', () => handleDisconnect(socket, false));
  socket.on('disconnect', () => handleDisconnect(socket, true));
});

function handleDisconnect(socket, isFullDisconnect) {
  quickQueue = quickQueue.filter(q => q.id !== socket.id);
  const code = socket.data.roomCode;
  if (code && rooms.has(code)) {
    socket.to(code).emit('opponentDisconnected');
    socket.to(code).emit('callEnd');
    socket.leave(code);
    rooms.delete(code);
    socket.data.roomCode = null;
  }
  if (isFullDisconnect) onlinePlayers.delete(socket.id);
  else if (onlinePlayers.has(socket.id)) onlinePlayers.get(socket.id).inGame = false;
  broadcastOnline();
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`♛ Indoor Players v13 running on port ${PORT}`));
