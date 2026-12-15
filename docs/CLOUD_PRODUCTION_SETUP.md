# ULTRON Autonomous YouTube Studio — Cloud Production Setup Guide

This guide separates what is **already implemented in code** from the **manual setup steps** required to run ULTRON's ₹0/month GitHub Actions + Google Drive cloud rendering pipeline.

---

## Architecture & Security Summary

- **Private Application (`Piyushgore/Ultron` on Vercel):** Owns UI, authentication, encrypted Vault storage, Google OAuth refresh tokens, YouTube Data/Analytics access, script generation, and job state.
- **Public Worker (`Piyushgore/ultron-cloud-worker` on GitHub Actions):** Contains zero secrets. Receives only an opaque `job_id` via `workflow_dispatch`, authenticates to ULTRON using a short-lived GitHub Actions OIDC JWT (`id-token: write`), requests a short-lived `drive.file` access token only for the active job, renders with Kokoro (`am_michael`) / Piper + FFmpeg, and uploads finished artifacts to your `ULTRON Studio` Google Drive folder.

---

## A. GitHub Repository Variables (`Piyushgore/ultron-cloud-worker`)

Configure these under **GitHub -> `Piyushgore/ultron-cloud-worker` -> Settings -> Secrets and variables -> Actions -> Variables**:

| Exact Name | Type | Platform | Required | Purpose | Where Its Value Comes From |
|---|---|---|---|---|---|
| `ULTRON_APP_URL` | Non-secret **Variable** | GitHub Actions (`ultron-cloud-worker`) | **Required** | Base URL of your deployed ULTRON Vercel app for OIDC worker callbacks | Your Vercel Production URL (e.g. `https://<your-app>.vercel.app`, no trailing slash) |
| `ULTRON_WORKER_OIDC_AUDIENCE` | Non-secret **Variable** | GitHub Actions (`ultron-cloud-worker`) | Optional (defaults to `ultron-cloud-worker`) | Audience (`aud`) requested in the GitHub OIDC JWT | Must match `ULTRON_WORKER_OIDC_AUDIENCE` in Vercel (`ultron-cloud-worker`) |

---

## B. GitHub Repository Secrets (`Piyushgore/ultron-cloud-worker`)

**None required.** Because `Piyushgore/ultron-cloud-worker` is a public repository using GitHub Actions OIDC (`id-token: write`), you must **not** add any Vercel tokens, Google refresh tokens, or API keys to GitHub Secrets.

---

## C. Vercel Environment Variables (`Piyushgore/Ultron` — Production)

Configure these under **Vercel -> Project Settings -> Environment Variables (Production)**:

| Exact Name | Type | Platform | Required | Purpose | Where Its Value Comes From |
|---|---|---|---|---|---|
| `ULTRON_WORKER_GITHUB_OWNER` | Non-secret | Vercel | **Required** | GitHub owner/username validated in dispatch & OIDC `repository` claim | `Piyushgore` |
| `ULTRON_WORKER_GITHUB_REPOSITORY` | Non-secret | Vercel | **Required** | Public worker repo name validated in dispatch & OIDC `repository` claim | `ultron-cloud-worker` |
| `ULTRON_WORKER_GITHUB_WORKFLOW` | Non-secret | Vercel | Optional (defaults to `production.yml`) | Workflow filename dispatched and validated in OIDC `job_workflow_ref` | `production.yml` (must match `.github/workflows/production.yml`) |
| `ULTRON_WORKER_GITHUB_REF` | Non-secret | Vercel | Optional (defaults to `main`) | Branch ref dispatched and validated in OIDC `ref` (`refs/heads/<ref>`) | `main` |
| `ULTRON_WORKER_GITHUB_TOKEN` | **Secret** | Vercel | **Required** | Authenticates `workflow_dispatch`, run status polling, and run cancellation | GitHub -> Settings -> Developer settings -> Fine-grained PAT scoped **only** to `Piyushgore/ultron-cloud-worker` with **Actions: Read and write** |
| `ULTRON_WORKER_OIDC_AUDIENCE` | Non-secret | Vercel | Optional (defaults to `ultron-cloud-worker`) | Expected `aud` claim verified on incoming GitHub OIDC JWTs | `ultron-cloud-worker` (must match GitHub variable) |
| `GOOGLE_DRIVE_CLIENT_ID` | Non-secret | Vercel | **Recommended** (falls back to `GOOGLE_CLIENT_ID` if unset, but dedicated client guarantees zero YouTube/Drive scope conflict) | Dedicated Google OAuth 2.0 Web Client ID used exclusively for `/api/auth/google/drive` | Google Cloud Console -> APIs & Services -> Credentials -> Create OAuth Client ID (Web application) |
| `GOOGLE_DRIVE_CLIENT_SECRET` | **Secret** | Vercel | **Recommended** (required whenever `GOOGLE_DRIVE_CLIENT_ID` is set) | Dedicated Google OAuth 2.0 Client Secret for exchanging/refreshing `drive.file` tokens | Google Cloud Console -> same dedicated Drive OAuth Client |
| `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` | Public API Key (origin-restricted) | Vercel | Optional (only needed for interactive Google Picker; built-in `Create / Verify ULTRON Studio` works without it) | Browser key for Google Picker folder dialog | Google Cloud Console -> Credentials -> API key restricted to **Google Picker API** + your Vercel HTTPS origin |

*(Note: `VERCEL=1` is automatically set by Vercel in production and selects `GitHubActionsProductionWorkerProvider` automatically. Limits enforced: 1 active job, max 2 retries, 250 MB artifact cap.)*

---

## D. Google Cloud OAuth and Picker Configuration

1. In Google Cloud Console (same project as your existing ULTRON OAuth client):
   - Enable **Google Drive API**.
   - *(Optional)* Enable **Google Picker API** if you want to browse/select an existing Drive folder instead of using **Create / Verify ULTRON Studio**.
2. Create a **dedicated OAuth 2.0 Client ID (Web application)** for Google Drive (`GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET`) so Drive authorization is 100% isolated from your existing YouTube/Calendar/Gmail OAuth client:
   - **Authorized redirect URI (Production):** `https://<your-vercel-domain>/api/auth/google/drive/callback`
   - **Authorized redirect URI (Local dev, optional):** `http://localhost:3000/api/auth/google/drive/callback`
3. Do **not** modify or remove your existing `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` or existing YouTube, Calendar, or Gmail OAuth scopes.
4. ULTRON's Drive OAuth flow (`/api/auth/google/drive`) requests **only** `openid`, `userinfo.email`, and `https://www.googleapis.com/auth/drive.file`, without `include_granted_scopes=true`. Never grant full `drive` or `drive.readonly` scopes.

---

## E. Manual Drive Connection in ULTRON Studio

1. Open `https://<your-vercel-domain>/studio`.
2. In the **Google Drive Cloud Storage** section, click **Connect Google Drive (`drive.file`)** and approve the incremental consent prompt.
3. Click **Create / Verify ULTRON Studio** (or **Select Folder (Picker)**) to verify/create the 7 subfolders (`01 - Generated Videos` through `07 - Project Data`).
4. Confirm the UI displays **Folder Verified**.

---

## First-Test Readiness Checklist (12 Steps)

1. **Verify public worker workflow is visible** *(Manual)*: Open `https://github.com/Piyushgore/ultron-cloud-worker/actions` and confirm **ULTRON Cloud Video Production** (`production.yml`) is listed.
2. **Configure required GitHub repository variables** *(Manual)*: Set `ULTRON_APP_URL` (and optionally `ULTRON_WORKER_OIDC_AUDIENCE=ultron-cloud-worker`) in `ultron-cloud-worker` Actions Variables.
3. **Configure required Vercel environment variables** *(Manual)*: Set `ULTRON_WORKER_GITHUB_OWNER=Piyushgore`, `ULTRON_WORKER_GITHUB_REPOSITORY=ultron-cloud-worker`, `ULTRON_WORKER_GITHUB_TOKEN` (fine-grained PAT), and `ULTRON_WORKER_OIDC_AUDIENCE=ultron-cloud-worker`, then redeploy Production on Vercel.
4. **Connect Google Drive in ULTRON** *(Manual)*: Open `/studio` and click **Connect Google Drive (`drive.file`)**.
5. **Select the dedicated `ULTRON Studio` folder** *(Manual)*: Click **Create / Verify ULTRON Studio** (or **Google Picker**) and verify **Folder Verified** status.
6. **Verify worker authentication** *(Automatic on first run / observable)*: Ensure `ULTRON_APP_URL` matches your live Vercel origin (note: Vercel Deployment Protection / Password Protection must not block `/api/youtube-studio/worker/*`, or OIDC POST callbacks will get HTTP 401).
7. **Start one 480p test production** *(Manual)*: Approve an idea in Phase 2, select **Preview (480p CPU-Friendly)** in Phase 3, and click **Start Production**.
8. **Confirm GitHub Actions starts** *(Manual check)*: Confirm a new `workflow_dispatch` run starts on `Piyushgore/ultron-cloud-worker` with only `job_id` as input.
9. **Confirm actual worker progress reaches ULTRON** *(Observe in `/studio`)*: Status advances through `ASSET_GENERATION` -> `NARRATION` -> `RENDERING` -> `QUALITY_CHECK` -> `READY_FOR_REVIEW`.
10. **Confirm Kokoro narration and FFmpeg rendering** *(Observe in GitHub Actions logs & `/studio`)*: Worker reports `narrationProviderUsed: kokoro_local` (or `piper_local` fallback) and `qualityReport.overallPassed: true`.
11. **Confirm the MP4 and project artifacts appear in Drive** *(Manual check)*: Check `ULTRON Studio / 01 - Generated Videos` (`.mp4`), `05 - Subtitles` (`.srt`), and `07 - Project Data` (`-manifest.json`), and test playback in `/studio`.
12. **Reopen `/studio` and confirm job persistence** *(Manual check)*: Close the browser, reopen `/studio`, and confirm the completed `READY_FOR_REVIEW` draft and Drive playback persist across sessions.
