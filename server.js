// Robot Wars — tiny room-relay multiplayer server
// Mirrors the game's existing Ably protocol: join / room_state / player_joined /
// player_left / state / event / start / enemies / player_data (+ host_changed).
// It does NOT know about levels/modes/effects — it only owns rooms and relays.
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;

// code -> { clients:Map(id->ws), order:[ids], hostId, meta:{id->playerState} }
const rooms = new Map();

const server = http.createServer((req, res) => {
  // health check / cold-start ping
  if (req.url === '/' || req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('robot-wars-server ok · rooms=' + rooms.size);
    return;
  }
  res.writeHead(404); res.end();
});

const wss = new WebSocketServer({ server });

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(room, obj, exceptId) {
  for (const [id, ws] of room.clients) if (id !== exceptId) send(ws, obj);
}
function genId() { return 'p_' + Math.random().toString(36).slice(2, 10); }

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.id = null; ws.room = null;

  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch (e) { return; }

    // ---- JOIN: create/enter a room ----
    if (msg.type === 'join') {
      const code = String(msg.room || 'LOBBY').toUpperCase();
      let room = rooms.get(code);
      if (!room) { room = { clients: new Map(), order: [], hostId: null, meta: {} }; rooms.set(code, room); }

      ws.id = genId(); ws.room = code;
      const isFirst = room.clients.size === 0;
      const meta = { id: ws.id, name: msg.name || 'Pilot', color: room.clients.size % 4,
                     x: 0, y: 0, z: 0, aim: 0, hp: 3, dead: false };
      room.meta[ws.id] = meta;
      room.clients.set(ws.id, ws);
      room.order.push(ws.id);
      if (isFirst) room.hostId = ws.id;

      // tell the newcomer who's already here + who the host is
      const players = {};
      for (const [pid, pm] of Object.entries(room.meta)) if (pid !== ws.id) players[pid] = pm;
      send(ws, { type: 'room_state', yourId: ws.id, players, hostId: room.hostId, playerCount: room.clients.size });

      // tell everyone else a player joined
      broadcast(room, { type: 'player_joined', player: meta }, ws.id);
      return;
    }

    // ---- everything else: relay within the room ----
    const room = ws.room && rooms.get(ws.room);
    if (!room) return;
    if (!msg.id) msg.id = ws.id;

    // keep names/colors fresh for late joiners
    if (msg.type === 'player_data' && room.meta[ws.id]) Object.assign(room.meta[ws.id], msg);
    // server is source of truth for who the host is
    if (msg.type === 'start') msg.hostId = room.hostId;

    broadcast(room, msg, ws.id);
  });

  ws.on('close', () => {
    const room = ws.room && rooms.get(ws.room);
    if (!room) return;
    room.clients.delete(ws.id);
    delete room.meta[ws.id];
    room.order = room.order.filter(x => x !== ws.id);
    broadcast(room, { type: 'player_left', id: ws.id });
    // host migration: promote the next player in
    if (room.hostId === ws.id) {
      room.hostId = room.order[0] || null;
      if (room.hostId) broadcast(room, { type: 'host_changed', hostId: room.hostId });
    }
    if (room.clients.size === 0) rooms.delete(ws.room);
  });
});

// drop dead sockets every 30s (gameplay traffic keeps live ones alive)
setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
}, 30000);

server.listen(PORT, () => console.log('robot-wars-server listening on ' + PORT));
