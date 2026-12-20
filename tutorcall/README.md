# TutorCall

Live tutoring sessions in plain JS: 1-on-1 and group video (Agora), live whiteboard,
session chat, notes, raise hand, screen share and a 3G Lite data saver.

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

Camera and microphone only work on `localhost` or `https://`. To test with a second person,
deploy it (see below) or open two browsers on the same machine (use different profiles).

## How it works

- `server.js`: Express + WebSocket. It creates rooms, **issues Agora tokens** (the app
  certificate stays on the server) and relays chat, whiteboard strokes, notes and hand raises.
- `public/index.html`: create or join a session.
- `public/room.html` + `public/js/room.js`: lobby (camera preview), call, board, chat.
- Rooms are held in memory. Restarting the server ends all running sessions.

## Config (`.env`)

| Variable | Meaning |
|---|---|
| `AGORA_APP_ID`, `AGORA_APP_CERTIFICATE` | From the Agora Console |
| `MAX_PARTICIPANTS` | People allowed in a **group** room (1-on-1 is always 2) |
| `TOKEN_TTL` | Token lifetime in seconds. The page renews tokens automatically |

## Free minutes

Agora gives 10,000 free minutes per month, counted **per participant**:
a 1-hour 1-on-1 is about 120 minutes; a 1-hour class with 5 people is about 300.
Video is capped at 480p, and 3G Lite drops it to 240p, to stretch the allowance.
Recording is not covered by the free minutes, so it is not included.

## Before going public

1. **Regenerate your App Certificate** in the Agora Console (it was shared in a chat) and
   put the new one in `.env`. Never commit `.env`.
2. Deploy on any Node host with HTTPS (Render, Railway, Fly.io...). Start command: `npm start`.
   Set the same variables in the host's settings.
3. Embedding in your existing website: link to `/room.html?r=ROOM_ID`, or put the page in an
   `<iframe allow="camera; microphone; display-capture; fullscreen">`.
4. Tutors are whoever creates the room (a private key is saved in their browser). If you need
   real accounts, put your login in front of `POST /api/rooms`.
