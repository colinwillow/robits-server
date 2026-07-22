# Robot Wars multiplayer server

A ~120-line room relay. One client is still the host/authority (first to join the
room); the server owns rooms, relays packets, survives a player leaving, and gives
you a fixed `wss://` URL. It knows nothing about levels/modes/effects.

## Run locally
```
cd server
npm install
npm start            # listens on :8080 (or $PORT)
```
Local URL for the game: `ws://localhost:8080`

## Deploy to Render (free)
1. Push this `server/` folder to a GitHub repo (its own repo, or a subfolder).
2. render.com → New → Web Service → connect the repo.
3. If it's a subfolder, set Root Directory = `server`.
   Build command: `npm install`   Start command: `npm start`
   (Render auto-detects Node and these defaults usually.)
4. Deploy → you get `https://<name>.onrender.com`.
5. In the game, use the WebSocket form: `wss://<name>.onrender.com`
   (note: `wss://`, not `https://`).

Free tier sleeps after 15 min idle; the first person to connect waits ~1 min
while it wakes, then it stays up while you play. $7/mo removes the sleep.

## Protocol (matches the game's Ably messages)
- client → `{type:'join', room, name}` on connect
- server → `{type:'room_state', yourId, players, hostId, playerCount}` to newcomer
  (now also carries `room`, the room code)
- server → `{type:'player_joined', player}` / `{type:'player_left', id}` to others
- relayed as-is to others: `state`, `event`, `start`, `enemies`, `player_data`
- server → `{type:'host_changed', hostId}` if the host leaves

## Lobby protocol (additive — old clients keep working)
Plain `join` to a nonexistent room still auto-creates a private, unlisted room.

- client → `{type:'create_room', room?, roomName?, public?, password?, mode?, approval?, name, char}`
  - server → `{type:'room_created', room, settings:{name, public, hasPassword, mode, approval}}`
    then the normal `room_state`, or `{type:'create_denied', room, reason:'room_exists'}`
- client → `{type:'list_rooms'}`
  - server → `{type:'room_list', rooms:[{room, name, mode, playerCount, hasPassword, approval, quickMatch}]}`
    (public rooms that haven't started)
- client → `{type:'join', room, name, char, password?}`
  - server → `{type:'join_denied', room, reason}` on failure; reasons:
    `password_required`, `wrong_password`, `denied_by_host`, `room_closed`
- Join approval (rooms created with `approval:true`):
  - joiner gets `{type:'join_pending', room}`; host gets
    `{type:'join_request', room, player:{id, name, char}}`
  - host → `{type:'approve_join', id}` (joiner then gets `room_state`) or
    `{type:'deny_join', id}` (joiner gets `join_denied`)
  - host gets `{type:'join_request_cancelled', room, id}` if a pending joiner
    disconnects; a new host inherits unanswered requests
- client → `{type:'quick_match', name, char, mode?}` — joins the fullest open
  public quick-match bucket (cap 4) for that mode, creating one if all are full;
  responds with the normal `room_state` (read the code from its `room` field)
- host → `{type:'room_open'}` after a match to make the room listable again
  (`start` hides it from `list_rooms`)
