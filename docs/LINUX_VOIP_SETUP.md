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

## 4. Environment Variables for ULTRON App (`.env.local` / Vercel)
Read `~/.ultron-voip/config.json` on your laptop (never commit it) and set:
- `ULTRON_VOIP_HTTP_URL=https://<your-tailnet-host>.ts.net`
- `ULTRON_VOIP_WS_URL=wss://<your-tailnet-host>.ts.net/ws`
- `ULTRON_VOIP_SECRET=<voipSecret from ~/.ultron-voip/config.json>`
- `ULTRON_VOIP_ADMIN_TOKEN=<adminToken from ~/.ultron-voip/config.json>`

---

## 5. Android Calling Usage
1. Ensure Tailscale is active on both Linux Mint and Android.
2. Open ULTRON in Chrome on Android and navigate to **`/call`** (`VoIP Call`).
3. Allow Microphone permission when prompted.
4. Tap **Call ULTRON** to start a live two-way audio call, or tap **Ring This Device (ULTRON → Android)** to test incoming call **Answer / Reject** controls.
