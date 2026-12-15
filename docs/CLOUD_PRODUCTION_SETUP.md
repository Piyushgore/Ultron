# ULTRON Autonomous YouTube Studio — Cloud Production Setup Guide

This guide separates what is **already implemented in code** from the **manual setup steps** required to enable ₹0/month cloud video rendering on GitHub Actions + Google Drive.

---

## Completed in Code
- **GitHub OIDC Authentication** (`lib/server/youtube-studio/cloud/github-oidc.ts`) and 7 OIDC-verified worker endpoints (`/api/youtube-studio/worker/*`).
- **Cloud Worker Provider Abstraction** (`lib/server/youtube-studio/cloud/worker-provider.ts`) dispatching only the opaque `job_id` via `workflow_dispatch`.
- **Google Drive (`drive.file`) Integration & Token Broker** (`lib/server/youtube-studio/cloud/drive.ts`, `/api/youtube-studio/drive`, `/api/youtube-studio/worker/drive-token`) — short-lived access tokens only, never refresh tokens.
- **Durable Job Persistence & Stale Heartbeat Reconciler** (`lib/server/youtube-studio/cloud/worker-jobs.ts`).
- **Studio UI Upgrades** (`components/YouTubeProductionPanel.tsx`) with Drive Picker / Folder verification, cloud worker status, and job metadata.
- **Public Worker Repository** prepared locally at `~/Desktop/ultron-cloud-worker`.

---

## Manual Setup Required

### 1. GitHub (Public Worker Repository)
1. Create a new **PUBLIC** GitHub repository named `ultron-cloud-worker`.
2. **Keep the main `Ultron` application repository PRIVATE.** Never make the main repository public.
3. Push the prepared local worker repository manually when ready:
   ```bash
   cd ~/Desktop/ultron-cloud-worker
   git remote add origin https://github.com/<YOUR_GITHUB_USERNAME>/ultron-cloud-worker.git
   git push -u origin main
   ```
4. Confirm `.github/workflows/production.yml` is present on `main` in `ultron-cloud-worker`.
5. Create a **Fine-Grained Personal Access Token** in GitHub (`Settings -> Developer settings -> Personal access tokens -> Fine-grained tokens`):
   - **Repository access:** Only select repositories -> `ultron-cloud-worker`
   - **Permissions:** `Actions` -> **Read and write** (no other write permissions needed)
6. Add that token as `ULTRON_WORKER_GITHUB_TOKEN` in Vercel (see Section 3 below). Never paste it into chat or commit it to Git.

---

### 2. Google Cloud (Drive & Picker Incremental OAuth)
1. In Google Cloud Console (same project as your existing OAuth client):
   - Enable **Google Drive API**.
   - Enable **Google Picker API** (optional if using the built-in `Create / Verify ULTRON Studio` button; required only for interactive folder picking via Google Picker).
2. Do **not** remove or replace existing YouTube/Calendar/Gmail OAuth scopes. ULTRON requests `https://www.googleapis.com/auth/drive.file` incrementally only when you click **Connect Google Drive** in `/studio`.
3. Do **not** grant full `drive` or `drive.readonly` scopes.

---

### 3. Vercel Environment Variables
Add these server-side environment variables in your Vercel project (**Production**):

| Variable | Purpose |
|---|---|
| `ULTRON_WORKER_GITHUB_OWNER` | Your GitHub username/org owning `ultron-cloud-worker` |
| `ULTRON_WORKER_GITHUB_REPOSITORY` | `ultron-cloud-worker` |
| `ULTRON_WORKER_GITHUB_WORKFLOW` | `production.yml` |
| `ULTRON_WORKER_GITHUB_REF` | `main` |
| `ULTRON_WORKER_GITHUB_TOKEN` | Fine-grained token with Actions read/write on `ultron-cloud-worker` |
| `ULTRON_WORKER_OIDC_AUDIENCE` | `ultron-cloud-worker` (must match workflow OIDC audience) |
| `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` | *(Optional)* Google Cloud API key restricted to Google Picker API + your Vercel origin |

*(Note: GitHub's free public-repository `ubuntu-latest` runners do not guarantee unlimited throughput, unlimited storage, or uninterrupted execution. ULTRON enforces a 1 active job limit, max 2 retries, and 250 MB artifact cap to stay within free tier limits.)*

---

## First Cloud Production Test
1. Push `main` in `~/Desktop/ultron-app` to deploy to Vercel.
2. Open your deployed `/studio` page.
3. Click **Connect Google Drive (`drive.file`)** and approve consent.
4. Click **Create / Verify ULTRON Studio** (or **Google Picker**) and confirm **Folder Verified** appears.
5. In Phase 2, generate & **Approve** a test idea.
6. In Phase 3, select **Preview (480p CPU-Friendly)** and click **Start Production**.
7. Confirm GitHub Actions runs `production.yml` on `ultron-cloud-worker`.
8. Close your browser, reopen `/studio` later, and verify the job reaches `READY_FOR_REVIEW`.
9. Inspect the MP4 player, quality control report, and Google Drive `ULTRON Studio` subfolders.
