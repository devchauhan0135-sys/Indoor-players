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

// Auth API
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

// Global Leaderboard API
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
const onlinePlayers = new Map(); // socket.id -> { id, name, flag, avatar, elo, inGame }
let quickQueue = []; // [{ id, timeControl }]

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

function pairPlayers(wSock, bSock, timeControl) {
  const code = generateCode();
  const wInfo = onlinePlayers.get(wSock.id) || { name: 'White' };
  const bInfo = onlinePlayers.get(bSock.id) || { name: 'Black' };

  rooms.set(code, {
    code,
    timeControl: timeControl ?? 300,
    players: { w: { id: wSock.id, name: wInfo.name }, b: { id: bSock.id, name: bInfo.name } }
  });

  wSock.join(code); bSock.join(code);
  wSock.data.roomCode = code; wSock.data.color = 'w';
  bSock.data.roomCode = code; bSock.data.color = 'b';

  if (onlinePlayers.has(wSock.id)) onlinePlayers.get(wSock.id).inGame = true;
  if (onlinePlayers.has(bSock.id)) onlinePlayers.get(bSock.id).inGame = true;
  broadcastOnline();

  wSock.emit('directMatchStart', { code, color: 'w', timeControl: timeControl ?? 300, opponentName: bInfo.name });
  bSock.emit('directMatchStart', { code, color: 'b', timeControl: timeControl ?? 300, opponentName: wInfo.name });
}

io.on('connection', (socket) => {
  onlinePlayers.set(socket.id, { id: socket.id, name: 'Guest', flag: '🇮🇳', avatar: '🧑', elo: 800, inGame: false });
  broadcastOnline();

  socket.on('registerPresence', (p) => {
    if (!p) return;
    onlinePlayers.set(socket.id, {
      id: socket.id,
      name: p.name || 'Player',
      flag: p.flag || '🇮🇳',
      avatar: p.avatar || '🧑',
      elo: p.elo || 800,
      inGame: Boolean(socket.data.roomCode)
    });
    broadcastOnline();
  });

  // 1. Quick Match (Random Opponent)
  socket.on('quickMatch', ({ timeControl }) => {
    quickQueue = quickQueue.filter(q => q.id !== socket.id && io.sockets.sockets.has(q.id));
    if (quickQueue.length > 0) {
      const opp = quickQueue.shift();
      const oppSock = io.sockets.sockets.get(opp.id);
      if (oppSock) {
        pairPlayers(oppSock, socket, opp.timeControl ?? timeControl ?? 300);
        return;
      }
    }
    quickQueue.push({ id: socket.id, timeControl: timeControl ?? 300 });
    socket.emit('quickMatchWaiting');
  });

  socket.on('cancelQuickMatch', () => {
    quickQueue = quickQueue.filter(q => q.id !== socket.id);
  });

  // 2. Direct Challenge (Request / Accept)
  socket.on('sendChallenge', ({ toId, timeControl }) => {
    const target = io.sockets.sockets.get(toId);
    const from = onlinePlayers.get(socket.id);
    if (!target || !from) return socket.emit('roomError', 'Player abhi offline hai.');
    target.emit('incomingChallenge', {
      fromId: socket.id,
      fromName: from.name,
      fromFlag: from.flag,
      fromAvatar: from.avatar,
      fromElo: from.elo,
      timeControl: timeControl ?? 300
    });
  });

  socket.on('respondChallenge', ({ fromId, accept, timeControl }) => {
    const fromSock = io.sockets.sockets.get(fromId);
    if (!fromSock) return;
    if (!accept) {
      const me = onlinePlayers.get(socket.id);
      return fromSock.emit('challengeDeclined', { byName: me?.name || 'Player' });
    }
    pairPlayers(fromSock, socket, timeControl ?? 300);
  });

  // 3. Room Code
  socket.on('createRoom', ({ playerName, timeControl }) => {
    const code = generateCode();
    rooms.set(code, {
      code,
      timeControl: timeControl ?? 300,
      players: { w: { id: socket.id, name: playerName || 'White' }, b: null }
    });
    socket.join(code);
    socket.data.roomCode = code; socket.data.color = 'w';
    if (onlinePlayers.has(socket.id)) onlinePlayers.get(socket.id).inGame = true;
    broadcastOnline();
    socket.emit('roomCreated', { code, color: 'w', timeControl: timeControl ?? 300 });
  });

  socket.on('joinRoom', ({ code, playerName }) => {
    const roomCode = (code || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('roomError', 'Room not found. Code check karo.');
    if (room.players.b) return socket.emit('roomError', 'Room full hai.');

    room.players.b = { id: socket.id, name: playerName || 'Black' };
    socket.join(roomCode);
    socket.data.roomCode = roomCode; socket.data.color = 'b';
    if (onlinePlayers.has(socket.id)) onlinePlayers.get(socket.id).inGame = true;
    broadcastOnline();

    socket.emit('roomJoined', { code: roomCode, color: 'b', timeControl: room.timeControl, opponentName: room.players.w.name });
    io.to(room.players.w.id).emit('opponentJoined', { opponentName: room.players.b.name });
  });

  // In-game events
  socket.on('makeMove', ({ code, move }) => socket.to(code).emit('opponentMove', move));
  socket.on('emojiReaction', ({ code, emoji }) => socket.to(code).emit('emojiReaction', { emoji }));
  socket.on('chatMessage', ({ code, sender, text }) => {
    if (!text || !text.trim()) return;
    io.to(code).emit('chatMessage', { sender, text: text.trim().slice(0, 200) });
  });
  socket.on('resign', ({ code, color }) => socket.to(code).emit('opponentResigned', { color }));

  // Draw Offer & Rematch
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
    socket.leave(code);
    rooms.delete(code);
    socket.data.roomCode = null;
  }
  if (isFullDisconnect) onlinePlayers.delete(socket.id);
  else if (onlinePlayers.has(socket.id)) onlinePlayers.get(socket.id).inGame = false;
  broadcastOnline();
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`♛ Indoor Players v7 running on port ${PORT}`));
