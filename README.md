# TutorCall

Live tutoring sessions in plain JS: 1-on-1 and group video (Agora), live whiteboard,
session chat, notes, raise hand, screen share and a 3G Lite data saver.

## Folder layout

```
server.js          Express + WebSocket server (also issues Agora tokens)
package.json       dependencies and the "start" script
.env.example       copy to .env and fill in
public/
  index.html       home page: start or join a session
  room.html        the live room
  css/ js/         styles and scripts
```

Keep `package.json` and `server.js` in the SAME folder, and put this folder at the
root of your repo (or set Render's "Root Directory" to the folder that holds them).

## Run it locally

```bash
npm install
copy .env.example .env      # Windows (use cp on Mac/Linux), then edit .env
npm start                   # http://localhost:3000
```

Camera and microphone only work on `localhost` or `https://`.

## Tests

```bash
npm test
```

Checks the server with dummy Agora keys. Video, camera and screen share still need testing on real devices.

Health check path for your host: `/healthz`

## Config (`.env` or your host's Environment settings)

| Variable | Meaning |
|---|---|
| `AGORA_APP_ID` | From the Agora Console (exact name, no extra characters) |
| `AGORA_APP_CERTIFICATE` | The project's primary certificate. Keep it secret |
| `MAX_PARTICIPANTS` | People allowed in a group room (1-on-1 is always 2). Default 6 |
| `TOKEN_TTL` | Token lifetime in seconds. Default 3600 |
| `PORT` | Leave unset on Render, it provides one |

## Deploy on Render

1. Push this folder to GitHub (never commit `.env`).
2. New > Web Service > pick the repo.
3. Build Command: `npm install`   Start Command: `npm start`
   (Root Directory: blank if this folder is the repo root.)
4. Environment: add `AGORA_APP_ID` and `AGORA_APP_CERTIFICATE`.
5. Deploy, open the `onrender.com` link, and test with a second device.

Rooms are held in memory and the app must run as ONE always-on instance.
Free plans that sleep when idle will drop live rooms. This app will not work on Vercel
or other serverless hosts, because rooms and WebSockets need a long-running server.

## Free minutes

Agora gives 10,000 free minutes per month, counted per participant: a 1-hour 1-on-1 is
about 120 minutes; a 1-hour class with 5 people is about 300. Video is capped at 480p and
3G Lite drops it to 240p.

## Security

Regenerate your Agora App Certificate if it was ever shared or screenshotted.
