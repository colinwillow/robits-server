// Robot Wars — tiny room-relay multiplayer server
// Mirrors the game's existing Ably protocol: join / room_state / player_joined /
// player_left / state / event / start / enemies / player_data (+ host_changed).
// It does NOT know about levels/modes/effects — it only owns rooms and relays.
//
// Lobby layer on top of the relay:
//   create_room / room_created / create_denied   — rooms with metadata
//   list_rooms  / room_list                      — browse public in-lobby rooms
//   join + password / join_denied                — private rooms
//   join_pending / join_request / approve_join / deny_join / join_request_cancelled
//   quick_match                                  — auto-bucket into public rooms
//   room_open                                    — host re-opens a started room
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const QUICK_MATCH_CAP = 4;

// code -> { clients:Map(id->ws), order:[ids], hostId, meta:{id->playerState},
//           pending:Map(id->{ws,name,char}), started, info:{name,public,password,mode,approval,quickMatch} }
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

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function makeRoom(code, info) {
  const room = {
    clients: new Map(), order: [], hostId: null, meta: {},
    pending: new Map(), started: false,
    info: Object.assign(
      { name: code, public: false, password: null, mode: null, approval: false, quickMatch: false },
      info),
  };
  rooms.set(code, room);
  return room;
}

function roomSummary(code, room) {
  return {
    room: code, name: room.info.name, mode: room.info.mode,
    playerCount: room.clients.size, hasPassword: !!room.info.password,
    approval: room.info.approval, quickMatch: room.info.quickMatch,
  };
}

// put ws into the room and send the classic room_state / player_joined pair
function completeJoin(ws, code, room, name, char) {
  if (!ws.id) ws.id = genId();
  ws.room = code;
  const isFirst = room.clients.size === 0;
  const meta = { id: ws.id, name: name || 'Pilot', color: room.clients.size % 4,
                 x: 0, y: 0, z: 0, aim: 0, hp: 3, dead: false };
  if (char != null) meta.char = char;
  room.meta[ws.id] = meta;
  room.clients.set(ws.id, ws);
  room.order.push(ws.id);
  if (isFirst) room.hostId = ws.id;

  // tell the newcomer who's already here + who the host is
  const players = {};
  for (const [pid, pm] of Object.entries(room.meta)) if (pid !== ws.id) players[pid] = pm;
  send(ws, { type: 'room_state', room: code, yourId: ws.id, players,
             hostId: room.hostId, playerCount: room.clients.size });

  // tell everyone else a player joined
  broadcast(room, { type: 'player_joined', player: meta }, ws.id);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.id = null; ws.room = null; ws.pendingRoom = null;

  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch (e) { return; }

    // ---- CREATE ROOM: explicit creation with lobby metadata ----
    if (msg.type === 'create_room') {
      const code = msg.room ? String(msg.room).toUpperCase() : genRoomCode();
      if (rooms.get(code)) { send(ws, { type: 'create_denied', room: code, reason: 'room_exists' }); return; }
      const room = makeRoom(code, {
        name: (typeof msg.roomName === 'string' && msg.roomName.trim())
          ? msg.roomName.trim().slice(0, 32) : code,
        public: !!msg.public,
        password: (typeof msg.password === 'string' && msg.password)
          ? msg.password.slice(0, 64) : null,
        mode: typeof msg.mode === 'string' ? msg.mode : null,
        approval: !!msg.approval,
      });
      send(ws, { type: 'room_created', room: code, settings: {
        name: room.info.name, public: room.info.public, hasPassword: !!room.info.password,
        mode: room.info.mode, approval: room.info.approval,
      } });
      completeJoin(ws, code, room, msg.name, msg.char);
      return;
    }

    // ---- LIST ROOMS: public rooms still in the lobby ----
    if (msg.type === 'list_rooms') {
      const list = [];
      for (const [code, room] of rooms)
        if (room.info.public && !room.started) list.push(roomSummary(code, room));
      send(ws, { type: 'room_list', rooms: list });
      return;
    }

    // ---- QUICK MATCH: fill the fullest open public bucket, else start a new one ----
    if (msg.type === 'quick_match') {
      const mode = typeof msg.mode === 'string' ? msg.mode : null;
      let bestCode = null, best = null;
      for (const [code, room] of rooms) {
        if (!room.info.quickMatch || room.started) continue;
        if (room.info.mode !== mode) continue;
        if (room.clients.size >= QUICK_MATCH_CAP) continue;
        if (!best || room.clients.size > best.clients.size) { best = room; bestCode = code; }
      }
      if (!best) { bestCode = genRoomCode(); best = makeRoom(bestCode, { name: 'Quick Match', public: true, quickMatch: true, mode }); }
      completeJoin(ws, bestCode, best, msg.name, msg.char);
      return;
    }

    // ---- JOIN: create/enter a room (unchanged shape; password/approval only
    // apply to rooms that opted in via create_room) ----
    if (msg.type === 'join') {
      const code = String(msg.room || 'LOBBY').toUpperCase();
      let room = rooms.get(code);
      if (!room) {
        room = makeRoom(code, {}); // back-compat: plain join auto-creates
      } else {
        if (room.info.password && String(msg.password || '') !== room.info.password) {
          send(ws, { type: 'join_denied', room: code,
                     reason: msg.password ? 'wrong_password' : 'password_required' });
          return;
        }
        if (room.info.approval && room.clients.size > 0) {
          // limbo: wait for the host's verdict
          if (!ws.id) ws.id = genId();
          ws.pendingRoom = code;
          const name = msg.name || 'Pilot';
          room.pending.set(ws.id, { ws, name, char: msg.char });
          send(ws, { type: 'join_pending', room: code });
          const hostWs = room.clients.get(room.hostId);
          if (hostWs) send(hostWs, { type: 'join_request', room: code,
                                     player: { id: ws.id, name, char: msg.char ?? null } });
          return;
        }
      }
      completeJoin(ws, code, room, msg.name, msg.char);
      return;
    }

    // ---- APPROVE / DENY: host verdict on a pending joiner ----
    if (msg.type === 'approve_join' || msg.type === 'deny_join') {
      const room = ws.room && rooms.get(ws.room);
      if (!room || ws.id !== room.hostId) return;
      const p = room.pending.get(msg.id);
      if (!p) return;
      room.pending.delete(msg.id);
      p.ws.pendingRoom = null;
      if (msg.type === 'approve_join') completeJoin(p.ws, ws.room, room, p.name, p.char);
      else send(p.ws, { type: 'join_denied', room: ws.room, reason: 'denied_by_host' });
      return;
    }

    // ---- everything else: relay within the room ----
    const room = ws.room && rooms.get(ws.room);
    if (!room) return;
    if (!msg.id) msg.id = ws.id;

    // keep names/colors fresh for late joiners
    if (msg.type === 'player_data' && room.meta[ws.id]) Object.assign(room.meta[ws.id], msg);
    // server is source of truth for who the host is; a start hides the room from the lobby
    if (msg.type === 'start') { msg.hostId = room.hostId; room.started = true; }
    // host can put the room back in the lobby after a match (not relayed)
    if (msg.type === 'room_open') { if (ws.id === room.hostId) room.started = false; return; }

    broadcast(room, msg, ws.id);
  });

  ws.on('close', () => {
    // pending joiner gave up before the host answered
    if (ws.pendingRoom) {
      const r = rooms.get(ws.pendingRoom);
      if (r && r.pending.delete(ws.id)) {
        const hostWs = r.clients.get(r.hostId);
        if (hostWs) send(hostWs, { type: 'join_request_cancelled', room: ws.pendingRoom, id: ws.id });
      }
      return;
    }
    const room = ws.room && rooms.get(ws.room);
    if (!room) return;
    room.clients.delete(ws.id);
    delete room.meta[ws.id];
    room.order = room.order.filter(x => x !== ws.id);
    broadcast(room, { type: 'player_left', id: ws.id });
    // host migration: promote the next player in
    if (room.hostId === ws.id) {
      room.hostId = room.order[0] || null;
      if (room.hostId) {
        broadcast(room, { type: 'host_changed', hostId: room.hostId });
        // the new host inherits any unanswered join requests
        const hostWs = room.clients.get(room.hostId);
        if (hostWs) for (const [pid, p] of room.pending)
          send(hostWs, { type: 'join_request', room: ws.room,
                         player: { id: pid, name: p.name, char: p.char ?? null } });
      }
    }
    if (room.clients.size === 0) {
      for (const [, p] of room.pending) {
        p.ws.pendingRoom = null;
        send(p.ws, { type: 'join_denied', room: ws.room, reason: 'room_closed' });
      }
      rooms.delete(ws.room);
    }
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
