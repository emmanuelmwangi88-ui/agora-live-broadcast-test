# Agora live broadcast (Web, TypeScript, SDK 4.x)

Live profile with host and audience roles. Hosts publish audio and video; audience members only receive.

## Run
    npm install
    npm run dev          # http://localhost:5173  (Web SDK needs localhost or HTTPS)

## Test with Console temporary tokens
1. Agora Console > your project > Manage credentials > Generate Temp Token.
2. Generate one token per participant: same channel name, a different user ID each (for example host 1001, audience 2001).
3. Tab 1: open http://localhost:5173/?role=host&channel=live-demo&uid=1001 and paste the App ID and host token.
4. Tab 2 (or another device on HTTPS): open http://localhost:5173/?role=audience&channel=live-demo&uid=2001, paste the audience token.
5. Use headphones, or mute tab 2, to avoid echo when both tabs are on one machine.

Tokens are typed into the page only; they are never stored or read from the URL.
Never put the App Certificate in this app. For production use a token server and renew tokens.
Tunables in src/main.ts: AUDIENCE_LATENCY_LEVEL (1 low, 2 ultra-low) and VIDEO_PROFILE.
