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
- server → `{type:'player_joined', player}` / `{type:'player_left', id}` to others
- relayed as-is to others: `state`, `event`, `start`, `enemies`, `player_data`
- server → `{type:'host_changed', hostId}` if the host leaves
