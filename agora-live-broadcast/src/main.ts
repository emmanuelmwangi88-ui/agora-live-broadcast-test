import AgoraRTC, {
  IAgoraRTCClient, IAgoraRTCRemoteUser, ICameraVideoTrack, IMicrophoneAudioTrack,
} from "agora-rtc-sdk-ng";
import "./style.css";

type Role = "host" | "audience";

// Audience latency: 1 = low (broadcast streaming), 2 = ultra-low (interactive). Level affects billing tier.
const AUDIENCE_LATENCY_LEVEL: 1 | 2 = 1;
const VIDEO_PROFILE = "480p_1";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  appId: $<HTMLInputElement>("appId"), channel: $<HTMLInputElement>("channel"), uid: $<HTMLInputElement>("uid"),
  token: $<HTMLInputElement>("token"), join: $<HTMLButtonElement>("join"), leave: $<HTMLButtonElement>("leave"),
  status: $("status"), renew: $("renew"), newToken: $<HTMLInputElement>("newToken"), renewBtn: $<HTMLButtonElement>("renewBtn"),
  hostControls: $("hostControls"), micBtn: $<HTMLButtonElement>("micBtn"), camBtn: $<HTMLButtonElement>("camBtn"),
  meter: $<HTMLProgressElement>("meter"), localWrap: $("localWrap"), liveTag: $("liveTag"),
  remote: $("remote"), remoteTitle: $("remoteTitle"), remoteInfo: $("remoteInfo"),
};
const roleInputs = () => Array.from(document.querySelectorAll<HTMLInputElement>("input[name=role]"));
const selectedRole = (): Role => (roleInputs().find((r) => r.checked)?.value as Role) ?? "host";

let client: IAgoraRTCClient | null = null;
let mic: IMicrophoneAudioTrack | null = null;
let cam: ICameraVideoTrack | null = null;
let meterTimer: number | undefined;

// Prefill non-secret fields: ?role=audience&channel=live-demo&uid=2001 (the token is never read from the URL).
const q = new URLSearchParams(location.search);
el.appId.value = import.meta.env.VITE_AGORA_APP_ID ?? "";
if (q.get("channel")) el.channel.value = q.get("channel")!;
if (q.get("uid")) el.uid.value = q.get("uid")!;
roleInputs().forEach((r) => (r.checked = r.value === (q.get("role") ?? "host")));

function setStatus(msg: string, isError = false) {
  el.status.textContent = msg;
  el.status.classList.toggle("error", isError);
}
function describe(e: unknown): string {
  const err = e as { code?: string; message?: string };
  const text = `${err.code ?? "ERROR"}: ${err.message ?? String(e)}`;
  if (/PERMISSION_DENIED|NOT_ALLOWED|NOT_READABLE|DEVICE_NOT_FOUND/.test(text)) return `${text}. Allow camera and microphone access, then try again.`;
  if (/GATEWAY|static key|INVALID_PARAMS|token/i.test(text)) return `${text}. Check the App ID, and that the token was generated for this exact channel name and user ID.`;
  return text;
}

// ---- remote players -------------------------------------------------------
function tileVideo(uid: string | number): HTMLElement {
  let tile = document.getElementById(`tile-${uid}`);
  if (!tile) {
    tile = document.createElement("div");
    tile.id = `tile-${uid}`; tile.className = "tile";
    tile.innerHTML = `<div class="video"></div><span class="tag">Host ${uid}</span>`;
    el.remote.appendChild(tile);
  }
  return tile.querySelector(".video") as HTMLElement;
}
function removeTile(uid: string | number) { document.getElementById(`tile-${uid}`)?.remove(); }
function renderRemoteInfo() {
  const users = client?.remoteUsers ?? [];
  el.remoteInfo.textContent = users.length
    ? users.map((u) => `Host ${u.uid}: video ${u.videoTrack ? "receiving" : "none"}, audio ${u.audioTrack ? "receiving" : "none"}`).join(" | ")
    : "Waiting for a host to start publishing.";
}

// ---- events (registered BEFORE join) ---------------------------------------
function bindEvents(c: IAgoraRTCClient) {
  c.on("user-published", async (user: IAgoraRTCRemoteUser, mediaType) => {
    await c.subscribe(user, mediaType); // fires separately for audio and video
    if (mediaType === "video") user.videoTrack?.play(tileVideo(user.uid));
    if (mediaType === "audio") user.audioTrack?.play();
    renderRemoteInfo();
  });
  c.on("user-unpublished", (user, mediaType) => { if (mediaType === "video") removeTile(user.uid); renderRemoteInfo(); });
  c.on("user-left", (user) => { removeTile(user.uid); renderRemoteInfo(); });
  c.on("connection-state-change", (cur, prev, reason) => setStatus(`Connection: ${prev} to ${cur}${reason ? ` (${reason})` : ""}`));
  c.on("token-privilege-will-expire", () => { el.renew.hidden = false; setStatus("Token expires soon. Paste a new temporary token and renew."); });
  c.on("token-privilege-did-expire", () => setStatus("Token expired. Leave, paste a new token, and join again.", true));
  c.on("exception", (e) => console.warn("SDK exception", e));
}
AgoraRTC.onAudioAutoplayFailed = () => setStatus("The browser blocked audio. Click anywhere on the page to hear the stream.");

// ---- join / leave ----------------------------------------------------------
function setJoined(joined: boolean, role: Role) {
  [el.appId, el.channel, el.uid, el.token, ...roleInputs()].forEach((i) => (i.disabled = joined));
  el.join.disabled = joined; el.leave.disabled = !joined;
  el.hostControls.hidden = !(joined && role === "host");
  el.localWrap.hidden = !(joined && role === "host");
  el.liveTag.hidden = !(joined && role === "host");
  el.remoteTitle.textContent = role === "host" ? "Other hosts in the channel" : "Audience player";
}

async function join() {
  const role = selectedRole();
  const appId = el.appId.value.trim(), channel = el.channel.value.trim(), uid = Number(el.uid.value);
  const token = el.token.value.trim() || null;
  if (!appId || !channel) return setStatus("Enter the App ID and a channel name.", true);
  if (!Number.isInteger(uid) || uid < 1) return setStatus("Enter a whole-number user ID of 1 or more. It must match the token.", true);
  el.join.disabled = true; setStatus("Joining...");
  try {
    client = AgoraRTC.createClient({ mode: "live", codec: "vp8", role });
    bindEvents(client);
    await client.setClientRole(role, role === "audience" ? { level: AUDIENCE_LATENCY_LEVEL } : undefined);
    if (role === "host") {
      // Create tracks first so a permission error shows before we enter the channel.
      [mic, cam] = await AgoraRTC.createMicrophoneAndCameraTracks({ encoderConfig: "speech_standard" }, { encoderConfig: VIDEO_PROFILE });
      cam.play("local");
      meterTimer = window.setInterval(() => (el.meter.value = mic?.getVolumeLevel() ?? 0), 200);
    }
    await client.join(appId, channel, token, uid);
    if (role === "host") await client.publish([mic!, cam!]); // audience never publishes
    setJoined(true, role);
    el.micBtn.textContent = "Mute microphone"; el.camBtn.textContent = "Turn camera off";
    renderRemoteInfo();
    setStatus(role === "host" ? `Joined "${channel}" as host ${uid}. Publishing audio and video.` : `Joined "${channel}" as audience ${uid}. Receiving only.`);
  } catch (e) {
    await cleanup();
    setStatus(describe(e), true);
  }
}

async function cleanup() {
  window.clearInterval(meterTimer); el.meter.value = 0;
  for (const t of [mic, cam]) { t?.stop(); t?.close(); } // stop() then close() releases the devices
  mic = cam = null;
  try { await client?.leave(); } catch { /* already left */ }
  client?.removeAllListeners(); client = null;
  el.remote.innerHTML = ""; el.renew.hidden = true;
  el.remoteInfo.textContent = "Join to start.";
  setJoined(false, selectedRole());
}

el.join.onclick = join;
el.leave.onclick = async () => { await cleanup(); setStatus("Left the channel."); };

// ---- host controls ---------------------------------------------------------
el.micBtn.onclick = async () => {
  if (!mic) return;
  const turnOff = mic.enabled;
  await mic.setEnabled(!turnOff);
  el.micBtn.textContent = turnOff ? "Unmute microphone" : "Mute microphone";
};
el.camBtn.onclick = async () => {
  if (!cam) return;
  const turnOff = cam.enabled;
  await cam.setEnabled(!turnOff);
  el.camBtn.textContent = turnOff ? "Turn camera on" : "Turn camera off";
};
el.renewBtn.onclick = async () => {
  const t = el.newToken.value.trim();
  if (!client || !t) return;
  try { await client.renewToken(t); el.newToken.value = ""; el.renew.hidden = true; setStatus("Token renewed."); }
  catch (e) { setStatus(describe(e), true); }
};
// Production: replace the pasted tokens with a call to your token server (keep the App Certificate server-side).
