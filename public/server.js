const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());

// SEO: Robots.txt & Sitemap (express.static ke UPAR)
app.get('/robots.txt', (req, res) => {
  res.type('text/plain');
  res.send('User-agent: *\nAllow: /\nSitemap: https://indoor-players.onrender.com/sitemap.xml\n');
});

app.get('/sitemap.xml', (req, res) => {
  res.type('application/xml');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://indoor-players.onrender.com/</loc>
    <priority>1.0</priority>
  </url>
</urlset>`);
});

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

app.post('/api/auth', (req, res) => {
  const { action, username, password, profile, history, provider } = req.body || {};
  const uname = (username || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (!uname || uname.length < 3) {
    return res.json({ ok: false, msg: 'Username kam se kam 3 letters ka hona chahiye.' });
  }
  if (action === 'social') {
    if (usersDB[uname]) {
      return res.json({ ok: true, isNew: false, profile: usersDB[uname].profile, history: usersDB[uname].history || [] });
    }
    usersDB[uname] = {
      password: password || `social_${provider || 'app'}`,
      provider: provider || 'google',
      profile: { ...profile, username: uname, likes: 0, likedBy: [] },
      history: history || []
    };
    saveUsersDB();
    return res.json({ ok: true, isNew: true, profile: usersDB[uname].profile, history: usersDB[uname].history });
  }
  if (!password || password.length < 3) {
    return res.json({ ok: false, msg: 'Password kam se kam 3 characters ka zaroori hai.' });
  }
  if (action === 'register') {
    if (usersDB[uname]) return res.json({ ok: false, msg: 'Ye username pehle se liya ja chuka hai.' });
    usersDB[uname] = {
      password,
      profile: { ...profile, username: uname, name: (profile?.name || username).trim(), likes: 0, likedBy: [] },
      history: history || []
    };
    saveUsersDB();
    return res.json({ ok: true, isNew: true, profile: usersDB[uname].profile, history: usersDB[uname].history });
  }
  if (action === 'login') {
    const user = usersDB[uname];
    if (!user || user.password !== password) return res.json({ ok: false, msg: 'Galat username ya password!' });
    return res.json({ ok: true, isNew: false, profile: user.profile, history: user.history || [] });
  }
  res.json({ ok: false, msg: 'Invalid request.' });
});

app.post('/api/sync', (req, res) => {
  const { username, password, profile, history } = req.body || {};
  const uname = (username || '').trim().toLowerCase();
  if (usersDB[uname] && (usersDB[uname].password === password || usersDB[uname].provider)) {
    const existingLikes = usersDB[uname].profile?.likes || 0;
    const existingLikedBy = usersDB[uname].profile?.likedBy || [];
    usersDB[uname].profile = { ...profile, likes: Math.max(existingLikes, profile.likes || 0), likedBy: existingLikedBy };
    if (history) usersDB[uname].history = history;
    saveUsersDB();
    return res.json({ ok: true, likes: usersDB[uname].profile.likes });
  }
  res.json({ ok: false });
});

app.get('/api/profile/:username', (req, res) => {
  const uname = (req.params.username || '').trim().toLowerCase();
  const u = usersDB[uname];
  if (!u) return res.json({ ok: false });
  const p = u.profile || {};
  res.json({
    ok: true,
    profile: {
      username: uname, name: p.name || uname, bio: p.bio || 'Indoor Players Member',
      flag: p.flag || 'IN', avatar: p.eqAvatar || 'P', elo: p.elo || 800,
      ratings: p.ratings || { bullet: 800, blitz: 800, rapid: p.elo || 800 },
      matches: p.matches || 0, wins: p.wins || 0, bestStreak: p.bestStreak || 0,
      xp: p.xp || 0, likes: p.likes || 0, likedBy: p.likedBy || [], tourneyWins: p.tourneyWins || 0
    }
  });
});

app.post('/api/like', (req, res) => {
  const { targetUsername, fromUsername } = req.body || {};
  const tUname = (targetUsername || '').trim().toLowerCase();
  const fUname = (fromUsername || '').trim().toLowerCase();
  if (!tUname || !fUname || tUname === fUname) return res.json({ ok: false, msg: 'Invalid like.' });
  if (!usersDB[tUname]) {
    return res.json({ ok: true, likes: 1, liked: true });
  }
  const p = usersDB[tUname].profile;
  if (!Array.isArray(p.likedBy)) p.likedBy = [];
  let liked = false;
  if (p.likedBy.includes(fUname)) {
    p.likedBy = p.likedBy.filter(x => x !== fUname);
    p.likes = Math.max(0, (p.likes || 1) - 1);
  } else {
    p.likedBy.push(fUname);
    p.likes = (p.likes || 0) + 1;
    liked = true;
  }
  saveUsersDB();
  res.json({ ok: true, likes: p.likes, liked });
});

app.get('/api/leaderboard', (req, res) => {
  const list = Object.values(usersDB)
    .map(u => ({
      username: u.profile?.username || 'player',
      name: u.profile?.name || 'Player',
      flag: u.profile?.flag || 'IN',
      avatar: u.profile?.eqAvatar || 'P',
      elo: u.profile?.elo || 800,
      coins: u.profile?.coins || 500,
      wins: u.profile?.wins || 0,
      likes: u.profile?.likes || 0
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
const disconnectTimers = new Map();
let quickQueue = [];
let tourneyQueue = [];
let tourneyFinalists = [];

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

function broadcastTourney() {
  const list = tourneyQueue
    .filter(id => io.sockets.sockets.has(id))
    .map(id => onlinePlayers.get(id)?.name || 'Player');
  io.emit('tourneyUpdate', { count: list.length, players: list });
}

function pairPlayers(p1Sock, p2Sock, gameType, timeControl, isTourney = false, tourneyRound = null) {
  const code = generateCode();
  const p1 = onlinePlayers.get(p1Sock.id) || { name: 'Player 1', username: 'p1' };
  const p2 = onlinePlayers.get(p2Sock.id) || { name: 'Player 2', username: 'p2' };

  rooms.set(code, {
    code,
    gameType: gameType || 'chess',
    timeControl: timeControl ?? 600,
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    isTourney,
    tourneyRound,
    players: {
      w: { id: p1Sock.id, name: p1.name, username: p1.username },
      b: { id: p2Sock.id, name: p2.name, username: p2.username }
    }
  });

  p1Sock.join(code); p2Sock.join(code);
  p1Sock.data.roomCode = code; p1Sock.data.color = 'w';
  p2Sock.data.roomCode = code; p2Sock.data.color = 'b';

  if (onlinePlayers.has(p1Sock.id)) { onlinePlayers.get(p1Sock.id).inGame = true; onlinePlayers.get(p1Sock.id).roomCode = code; onlinePlayers.get(p1Sock.id).gameType = gameType || 'chess'; }
  if (onlinePlayers.has(p2Sock.id)) { onlinePlayers.get(p2Sock.id).inGame = true; onlinePlayers.get(p2Sock.id).roomCode = code; onlinePlayers.get(p2Sock.id).gameType = gameType || 'chess'; }
  broadcastOnline();

  p1Sock.emit('directMatchStart', { code, gameType: gameType || 'chess', color: 'w', timeControl: timeControl ?? 600, opponentName: p2.name, opponentUsername: p2.username, isTourney, tourneyRound });
  p2Sock.emit('directMatchStart', { code, gameType: gameType || 'chess', color: 'b', timeControl: timeControl ?? 600, opponentName: p1.name, opponentUsername: p1.username, isTourney, tourneyRound });
}

io.on('connection', (socket) => {
  onlinePlayers.set(socket.id, { id: socket.id, username: 'guest', name: 'Guest', flag: 'IN', avatar: 'P', elo: 800, likes: 0, inGame: false, roomCode: null, gameType: null });
  broadcastOnline();
  broadcastTourney();

  socket.on('pingCheck', (cb) => { if (typeof cb === 'function') cb(); });
  socket.on('netStatus', ({ code, status, ping }) => {
    if (code) socket.to(code).emit('oppNetStatus', { status, ping });
  });

  socket.on('globalChat', ({ sender, flag, text }) => {
    if (!text || !text.trim()) return;
    io.emit('globalChat', { sender: sender || 'Player', flag: flag || 'IN', text: text.trim().slice(0, 200) });
  });

  socket.on('registerPresence', (p) => {
    if (!p) return;
    const prev = onlinePlayers.get(socket.id) || {};
    onlinePlayers.set(socket.id, {
      id: socket.id,
      username: (p.username || 'guest').toLowerCase(),
      name: p.name || 'Player',
      flag: p.flag || 'IN',
      avatar: p.avatar || 'P',
      elo: p.elo || 800,
      likes: p.likes || 0,
      inGame: Boolean(socket.data.roomCode),
      roomCode: socket.data.roomCode || prev.roomCode || null,
      gameType: prev.gameType || null
    });
    broadcastOnline();
  });

  socket.on('joinTournament', () => {
    tourneyQueue = tourneyQueue.filter(id => io.sockets.sockets.has(id));
    if (!tourneyQueue.includes(socket.id)) tourneyQueue.push(socket.id);
    broadcastTourney();
    if (tourneyQueue.length >= 4) {
      const [id1, id2, id3, id4] = tourneyQueue.splice(0, 4);
      tourneyFinalists = [];
      broadcastTourney();
      const s1 = io.sockets.sockets.get(id1), s2 = io.sockets.sockets.get(id2);
      const s3 = io.sockets.sockets.get(id3), s4 = io.sockets.sockets.get(id4);
      if (s1 && s2) pairPlayers(s1, s2, 'chess', 300, true, 'Semi-Final 1');
      if (s3 && s4) pairPlayers(s3, s4, 'chess', 300, true, 'Semi-Final 2');
    }
  });

  socket.on('leaveTournament', () => {
    tourneyQueue = tourneyQueue.filter(id => id !== socket.id);
    broadcastTourney();
  });

  socket.on('tourneyMatchWon', ({ code }) => {
    const room = rooms.get(code);
    if (!room || !room.isTourney) return;
    if (room.tourneyRound === 'Final') {
      socket.emit('tourneyChampion', { prize: 500 });
      return;
    }
    if (!tourneyFinalists.includes(socket.id)) tourneyFinalists.push(socket.id);
    socket.emit('tourneyWaitingFinal');
    if (tourneyFinalists.length >= 2) {
      const [f1, f2] = tourneyFinalists.splice(0, 2);
      const s1 = io.sockets.sockets.get(f1), s2 = io.sockets.sockets.get(f2);
      if (s1 && s2) setTimeout(() => pairPlayers(s1, s2, 'chess', 300, true, 'Final'), 1500);
    }
  });

  socket.on('spectateRoom', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.gameType !== 'chess') return socket.emit('roomError', 'Live match available nahi hai.');
    socket.join(code);
    socket.data.spectatingCode = code;
    socket.emit('spectateStart', {
      code, fen: room.fen,
      whiteName: room.players.w?.name || 'White',
      blackName: room.players.b?.name || 'Black'
    });
  });

  socket.on('rejoinRoom', ({ code, color }) => {
    const room = rooms.get(code);
    if (!room || !room.players[color]) return socket.emit('rejoinFailed');
    const timerKey = `${code}_${color}`;
    if (disconnectTimers.has(timerKey)) {
      clearTimeout(disconnectTimers.get(timerKey));
      disconnectTimers.delete(timerKey);
    }
    room.players[color].id = socket.id;
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.color = color;
    if (onlinePlayers.has(socket.id)) {
      onlinePlayers.get(socket.id).inGame = true;
      onlinePlayers.get(socket.id).roomCode = code;
      onlinePlayers.get(socket.id).gameType = room.gameType;
    }
    broadcastOnline();
    const oppColor = color === 'w' ? 'b' : 'w';
    socket.emit('rejoinSuccess', {
      code, gameType: room.gameType, color, timeControl: room.timeControl,
      fen: room.fen, opponentName: room.players[oppColor]?.name || 'Opponent'
    });
    socket.to(code).emit('opponentReconnected');
  });

  socket.on('quickMatch', ({ gameType, timeControl }) => {
    const gt = gameType || 'chess';
    quickQueue = quickQueue.filter(q => q.id !== socket.id && io.sockets.sockets.has(q.id));
    const idx = quickQueue.findIndex(q => q.gameType === gt);
    if (idx !== -1) {
      const opp = quickQueue.splice(idx, 1)[0];
      const oppSock = io.sockets.sockets.get(opp.id);
      if (oppSock) { pairPlayers(oppSock, socket, gt, opp.timeControl ?? timeControl ?? 600); return; }
    }
    quickQueue.push({ id: socket.id, gameType: gt, timeControl: timeControl ?? 600 });
    socket.emit('quickMatchWaiting', { gameType: gt });
  });

  socket.on('cancelQuickMatch', () => { quickQueue = quickQueue.filter(q => q.id !== socket.id); });

  socket.on('sendChallenge', ({ toId, gameType, timeControl }) => {
    const target = io.sockets.sockets.get(toId);
    const from = onlinePlayers.get(socket.id);
    if (!target || !from) return socket.emit('roomError', 'Player abhi offline hai.');
    target.emit('incomingChallenge', {
      fromId: socket.id, fromName: from.name, fromUsername: from.username,
      fromFlag: from.flag, fromAvatar: from.avatar, fromElo: from.elo,
      gameType: gameType || 'chess', timeControl: timeControl ?? 600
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
      code, gameType: gt, timeControl: timeControl ?? 600,
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      players: { w: { id: socket.id, name: playerName || 'Player 1' }, b: null }
    });
    socket.join(code);
    socket.data.roomCode = code; socket.data.color = 'w';
    if (onlinePlayers.has(socket.id)) { onlinePlayers.get(socket.id).inGame = true; onlinePlayers.get(socket.id).roomCode = code; onlinePlayers.get(socket.id).gameType = gt; }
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
    if (onlinePlayers.has(socket.id)) { onlinePlayers.get(socket.id).inGame = true; onlinePlayers.get(socket.id).roomCode = roomCode; onlinePlayers.get(socket.id).gameType = room.gameType; }
    broadcastOnline();

    socket.emit('roomJoined', { code: roomCode, gameType: room.gameType, color: 'b', timeControl: room.timeControl, opponentName: room.players.w.name });
    io.to(room.players.w.id).emit('opponentJoined', { opponentName: room.players.b.name });
  });

  socket.on('makeMove', ({ code, move, fen }) => {
    if (rooms.has(code) && fen) rooms.get(code).fen = fen;
    socket.to(code).emit('opponentMove', move);
  });
  socket.on('gameAction', ({ code, action }) => socket.to(code).emit('gameAction', action));
  socket.on('chatMessage', ({ code, sender, text }) => {
    if (!text || !text.trim()) return;
    io.to(code).emit('chatMessage', { sender, text: text.trim().slice(0, 200) });
  });
  socket.on('resign', ({ code, color }) => socket.to(code).emit('opponentResigned', { color }));

  // Synced Exit: jab ek player Exit confirm kare to opponent ka bhi game back ho jaye
  socket.on('playerExited', ({ code, playerName }) => {
    if (code && rooms.has(code)) {
      socket.to(code).emit('opponentExited', { playerName: playerName || 'Opponent' });
      socket.to(code).emit('callEnd');
      const room = rooms.get(code);
      ['w', 'b'].forEach(c => {
        const pid = room.players[c]?.id;
        if (pid && onlinePlayers.has(pid)) {
          onlinePlayers.get(pid).inGame = false;
          onlinePlayers.get(pid).roomCode = null;
        }
        const s = pid ? io.sockets.sockets.get(pid) : null;
        if (s) { s.leave(code); s.data.roomCode = null; }
      });
      rooms.delete(code);
      broadcastOnline();
    }
  });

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

  socket.on('leaveRoom', () => handleDisconnect(socket, false, true));
  socket.on('disconnect', () => handleDisconnect(socket, true, false));
});

function handleDisconnect(socket, isFullDisconnect, isExplicitLeave) {
  quickQueue = quickQueue.filter(q => q.id !== socket.id);
  tourneyQueue = tourneyQueue.filter(id => id !== socket.id);
  broadcastTourney();

  if (socket.data.spectatingCode) {
    socket.leave(socket.data.spectatingCode);
    socket.data.spectatingCode = null;
  }

  const code = socket.data.roomCode;
  const color = socket.data.color;
  if (code && rooms.has(code)) {
    if (isExplicitLeave) {
      socket.to(code).emit('opponentDisconnected');
      socket.to(code).emit('callEnd');
      socket.leave(code);
      rooms.delete(code);
    } else {
      socket.to(code).emit('opponentReconnecting');
      const timerKey = `${code}_${color}`;
      const t = setTimeout(() => {
        if (rooms.has(code)) {
          io.to(code).emit('opponentDisconnected');
          io.to(code).emit('callEnd');
          rooms.delete(code);
        }
        disconnectTimers.delete(timerKey);
      }, 30000);
      disconnectTimers.set(timerKey, t);
    }
    socket.data.roomCode = null;
  }

  if (isFullDisconnect) onlinePlayers.delete(socket.id);
  else if (onlinePlayers.has(socket.id)) {
    onlinePlayers.get(socket.id).inGame = false;
    onlinePlayers.get(socket.id).roomCode = null;
  }
  broadcastOnline();
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Indoor Players v15 running on port ${PORT}`));
