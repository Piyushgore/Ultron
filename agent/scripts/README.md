# ULTRON Phase 3 Local Computer Agent

Lightweight local companion agent connecting your Linux Mint X11 desktop to ULTRON's Vercel backend via outbound HTTPS polling (no inbound ports, tunnels, or root privileges).

## Emergency Stop & Manual Kill
- **Global Hotkey (X11):** Press `Ctrl + Alt + Shift + X` at any time. Works offline; persists `~/.ultron-agent/stop-state.json` and notifies `/api/agent/stop` best-effort.
- **PyAutoGUI Failsafe:** Move the mouse cursor to the top-left corner `(0, 0)` of the screen to abort PyAutoGUI input.
- **Manual CLI Stop:** `./agent/scripts/stop.sh` (or `Ctrl+C` in the terminal running `start.sh`, or `pkill -f '.agent-dist/agent/cli.js'`).
- **Reset After Stop:** Only after confirming it is safe, run `./agent/scripts/stop.sh --reset` (and reset the cloud kill switch in ULTRON UI if cloud-triggered).
- **Limitations:** Underlying OS operations already dispatched (e.g., an already-pressed key or a launched GUI app) cannot be rolled back; if interrupted mid side-effecting step, the agent reports `outcome_unknown`.

## Uninstall
1. Stop the agent: `./agent/scripts/stop.sh`
2. Remove local state and isolated browser profile: `rm -rf ~/.ultron-agent`
3. Remove compiled agent artifacts if desired: `rm -rf .agent-dist`
4. (No systemd/cron background service is installed by default.)

## Vercel Production vs. Preview Isolation

When sharing one Upstash Redis database between Vercel **Production** and **Preview**:

- **Production prefix (`ULTRON_CU_KEY_PREFIX`):** Defaults to `ultron:cu` when unset (or explicitly `ultron:cu`).
- **Preview prefix (`ULTRON_CU_KEY_PREFIX`):** **Required** in `VERCEL_ENV=preview` and must be a distinct non-production value such as `ultron:cu:preview`. Preview fails closed if `ULTRON_CU_KEY_PREFIX` is unset or set to `ultron:cu`.
- **Shared monthly usage counter:** `ultron:cu:usage:<YYYY-MM>` remains globally shared across Production and Preview so the single Upstash database monthly command quota is enforced across both environments.
- **Required Preview-scoped Vercel env vars (distinct from Production):**
  - `ULTRON_CU_KEY_PREFIX` (Preview only, e.g. `ultron:cu:preview`)
  - `ULTRON_AGENT_TOKEN` (Preview only)
  - `ULTRON_AGENT_TOKEN_PREVIOUS` (Preview only, optional rotation)
  - `ULTRON_AGENT_APPROVAL_SECRET` (Preview only, 32+ chars — server-only proposal token signing)
  - `ULTRON_APPROVAL_PRIVATE_KEY` (Preview only, PKCS8 Ed25519 private key PEM — server-only task signing)
  - `ULTRON_APPROVAL_KEY_ID` (optional, default `ed25519-v1`)
  - `ULTRON_VAULT_SECRET` / `ULTRON_VAULT_KEY` / `APP_SESSION_SECRET` (Preview only)
  - `ULTRON_ACCESS_PASSCODE` / `ULTRON_PASSCODE_HASH` (Preview only)
- **Warning:** Never connect a Preview local agent (`~/.ultron-agent/config.json`) to Production `backendUrl` or Production `agentToken`, and never scope Preview to `ultron:cu`. Never put `ULTRON_APPROVAL_PRIVATE_KEY` on the local machine; only `approvalPublicKey` belongs in `~/.ultron-agent/config.json`. Remember both environments still share the same Upstash monthly command quota.

## Ed25519 Approval Key Generation & Rotation

Generate a dedicated Ed25519 keypair (separate pairs for Preview and Production):

```bash
node -e '
const crypto = require("node:crypto");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
console.log("=== VERCEL SERVER ONLY: ULTRON_APPROVAL_PRIVATE_KEY ===");
console.log(privateKey);
console.log("=== LOCAL AGENT CONFIG: approvalPublicKey ===");
console.log(publicKey);
'
```

- **Server (Vercel Preview / Production):** Set `ULTRON_APPROVAL_PRIVATE_KEY` (literal newlines or `\n`-escaped) and optional `ULTRON_APPROVAL_KEY_ID` (default `ed25519-v1`).
- **Local Agent (`~/.ultron-agent/config.json` or `ULTRON_APPROVAL_PUBLIC_KEY`):** Set `approvalPublicKey` to the SPKI public key PEM and `approvalKeyId` to match `ULTRON_APPROVAL_KEY_ID`.
- **Rotation:** Generate a new keypair with a new `keyId` (e.g. `ed25519-v2`), update `approvalPublicKey` + `approvalKeyId` on the local agent (or redeploy after), and update `ULTRON_APPROVAL_PRIVATE_KEY` + `ULTRON_APPROVAL_KEY_ID` on Vercel. Do not generate keys dynamically on deploy.
