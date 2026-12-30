# ULTRON — Phase 1: Linux VoIP Calling Setup Guide (Linux Mint + Android)

## 1. Architecture Summary
- **Media & Signaling Server:** Lightweight zero-dependency Node.js server (`voip-server/server.mjs`) running on Linux Mint (`127.0.0.1:3478`).
- **Transport & Security:** Audio-only WebRTC + RFC-6455 WebSocket (`wss://`) over **Tailscale** (`tailscale serve`), with short-lived (120s) HMAC-SHA256 call tokens and bearer-authenticated `/admin/*` endpoints.
- **AI Inference & Voice:** Stays on the existing ULTRON backend (`/api/chat`) and assistant voice engine (`UltronVoiceEngine`), completely isolated from YouTube Studio narration.
- **Cost:** ₹0/month (no Twilio, no paid SIP trunks, no Docker/LiveKit RAM overhead).

### Resource Estimates (Intel i3-6006U, 3.6 GB RAM)
- **Estimated idle RAM:** ~25–40 MB RSS (capped at `128M` in `systemd` via `MemoryMax=128M`).
- **Estimated idle CPU:** < 1% (capped at `35%` via `CPUQuota=35%`).
- *Note:* These are architectural estimates; actual RSS is reported live by `voip-server/scripts/diagnose.sh` once running.

### Honest Availability Note
- This server runs on your Linux Mint laptop. **When the laptop is shut down, suspended, or disconnected from Tailscale, VoIP calling is unavailable** and the ULTRON UI honestly reports `OFFLINE` (no fake 24/7 availability).

---

## 2. Linux Mint Installation & Auto-Start

```bash
cd ~/Desktop/ultron-app
chmod +x voip-server/server.mjs voip-server/scripts/*.sh
./voip-server/scripts/install.sh
```

What `install.sh` does:
1. Creates `~/.ultron-voip/config.json` (permissions `600`) with randomly generated `voipSecret` and `adminToken`.
2. Installs and enables `~/.config/systemd/user/ultron-voip.service` so the server starts automatically on boot/login.
3. To allow auto-start even before desktop login:
   ```bash
   sudo loginctl enable-linger "$USER"
   ```

### Management Commands
- **Start:** `./voip-server/scripts/start.sh`
- **Stop:** `./voip-server/scripts/stop.sh`
- **Restart:** `./voip-server/scripts/restart.sh`
- **Status:** `./voip-server/scripts/status.sh`
- **Diagnostics:** `./voip-server/scripts/diagnose.sh`

---

## 3. Tailscale & HTTPS/WSS Setup (Required for Android)
Android Chrome blocks microphone access (`getUserMedia`) and `wss://` connections from plain `http://` non-localhost addresses. Use **Tailscale Serve** (₹0/month) for automatic trusted HTTPS/WSS over your private Tailnet:

1. **Install Tailscale on Linux Mint:**
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
2. **Enable HTTPS/WSS proxy to the local VoIP server:**
   ```bash
   sudo tailscale serve --bg 3478
   tailscale serve status
   ```
   Note your Tailnet hostname, e.g. `https://mint-laptop.tailXXXX.ts.net` (and `wss://mint-laptop.tailXXXX.ts.net/ws`).
3. **Install Tailscale on Android:**
   - Install **Tailscale** from Google Play, sign in to the same Tailnet, and turn the VPN toggle **ON**.

---

## 4. Environment Variables & Config (`~/.ultron-voip/config.json`)
Read `~/.ultron-voip/config.json` on your laptop (never commit it), add `"appUrl"` pointing to your ULTRON backend (e.g. `"https://your-ultron-app.vercel.app"` or `"http://127.0.0.1:3000"`), and set these on `.env.local` / Vercel:
- `ULTRON_VOIP_HTTP_URL=https://<your-tailnet-host>.ts.net`
- `ULTRON_VOIP_WS_URL=wss://<your-tailnet-host>.ts.net/ws`
- `ULTRON_VOIP_SECRET=<voipSecret from ~/.ultron-voip/config.json>`
- `ULTRON_VOIP_ADMIN_TOKEN=<adminToken from ~/.ultron-voip/config.json>`

### Tailscale Serve vs. Tailnet UDP Media (Important)
- **Signaling (`https://` / `wss://`):** Proxied by `tailscale serve --bg 3478`.
- **Audio Media (WebRTC RTP/UDP):** Flows directly between Android and Linux over Tailscale's `100.64.0.0/10` (`tailscale0`) UDP mesh (or Tailscale DERP if direct UDP is NAT-blocked). Tailscale Serve does **not** carry UDP media.
- **Fallback Behavior:** If a restrictive firewall/NAT blocks both direct UDP and DERP relay traversal, `RTCPeerConnection` transitions to `failed` with `"WebRTC ICE/DTLS media connection failed (UDP may be blocked)"` instead of faking audio or using paid TURN servers. Run `./voip-server/scripts/diagnose.sh` to verify `/admin/tailnet-check` reports `udpBindOk: true` and a `100.x` IP.

---

## 5. Real-Device Android-to-Linux Testing Procedure
1. **Install & Start Linux VoIP Server:** Run `./voip-server/scripts/install.sh` (and `sudo loginctl enable-linger "$USER"`).
2. **Verify Tailnet Signaling & UDP:** Run `./voip-server/scripts/diagnose.sh` and confirm both `/admin/status` and `/admin/tailnet-check` succeed with a `100.x` IP, and `tailscale serve status` shows `https://<host>.ts.net`.
3. **Connect Android:** Enable Tailscale VPN on your Android phone, open ULTRON in Chrome, and navigate to **`/call`**.
4. **Test Outbound Call (Android → Linux):** Tap **Call ULTRON**, allow Microphone access, speak a sentence, pause ~1s, and verify:
   - Call state transitions `connecting` → `connected`.
   - Your spoken transcript and ULTRON's reply appear in **Live Call Transcript**.
   - ULTRON's voice plays back through Android's speaker over WebRTC RTP.
   - Speak a second follow-up turn without tapping any button (continuous turn-taking).
5. **Test Incoming Call (ULTRON → Android):** Hang up, tap **Ring This Device (ULTRON → Android)**, verify `ringing` banner appears, and test **Answer** and **Reject**.
6. **Test Controls & Reconnect:** Toggle **Mic Muted** / **Speaker Off**, and briefly toggle Android Wi-Fi/5G to confirm `reconnecting` → `connected` recovery.
