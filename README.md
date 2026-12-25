# Cadence — Autonomous AI Career & Recruitment Agent

**Live Cloud Prototype:** https://cadence-prototype-kohl.vercel.app  
**Repository:** https://github.com/GitIshteaque/cadence-prototype  

Cadence is an end-to-end **autonomous job discovery, ATS CV tailoring, portal application, and HR email outreach platform** built with **React 19 + TypeScript + Express + Firebase + Multi-Provider LLM Routing**, plus a companion **Native Android APK (`android/`)**.

---

## Key Capabilities
- **CV-Strict Job Discovery (`server/jobScraperService.ts`, `server/pipelineStages.ts`)**: Scrapes live openings from **LinkedIn**, **Naukri**, **Foundit**, **Apna**, **Shine**, **Internshala**, and remote boards—sorted newest-first (7-day window) with strict fresher/seniority, domain-mismatch, and duplicate-history filtering.
- **Autonomous Multi-Provider LLM Pipeline (`server/geminiClient.ts`)**: Supports **Free LLM API**, **OpenRouter**, and **Google Gemini** with automatic rate-limit failover, live telemetry, and startup health verification.
- **Two-Step Application Engine**:
  - **Step 1 (Portal Application)**: Local headless Chromium auto-apply (`server/browserAgentService.ts`) or 1-click **Open & Apply** → **Mark Applied & Email** on cloud.
  - **Step 2 (Direct HR Email + ATS PDF)**: Extracts verified HR emails and phone numbers from company career pages, generates a tailored ATS PDF (`server/pdfGenerator.ts`), and dispatches via Gmail SMTP (`server/emailService.ts`).
- **Self-Learning Master Agent Memory (`server/masterAgentService.ts`)**: Automatically records portal interactions, learned DOM actions, and application outcomes per user in the background.
- **Follow-Ups & Excel Tracking (`src/components/FollowUpsView.tsx`, `server/excelExporter.ts`)**: List view + Excel-style Grid view, 1-click follow-up emails, WhatsApp/call links, and `.xlsx` export.
- **Native Android App (`android/`)**: Kotlin + Jetpack Compose app with `EncryptedSharedPreferences`, persistent `WebView` + `CookieManager`, and 1-tap `ACTION_DIAL`.

---

## System Architecture

```mermaid
flowchart LR
    U[User / Browser / Android APK] --> FE[React 19 + Vite UI]
    FE --> Auth[Firebase Google Auth & Firestore]
    FE --> API[Express / Vercel Serverless API]
    API --> Scraper[Multi-Portal Job Scraper]
    API --> LLM[LLM Router: FreeLLMAPI / OpenRouter / Gemini]
    API --> PDF[PDFKit ATS CV + Excel Exporter]
    API --> Mail[Gmail SMTP Outreach]
    API --> Browser[Playwright / @sparticuz/chromium]
```

---

## Repository Structure
| Path | Purpose |
| :--- | :--- |
| `src/` | React 19 + Tailwind CSS frontend (`Overview`, `Find Jobs`, `Apply Queue`, `Follow-Ups`, `Logs`, `Settings`, `Profile & CV`) |
| `server.ts` & `server/` | Express backend, scrapers, LLM router, PDF/Excel generators, email dispatch, Master Agent memory |
| `api/index.ts` & `vercel.json` | Vercel Serverless entrypoint & build configuration |
| `android/` | Native Kotlin + Jetpack Compose Android project |
| `Start Cadence.bat` | One-click Windows launcher (starts server + opens browser) |
| `Install & Start Cadence.bat` | First-time Windows installer (Node.js check, `npm install`, Playwright Chromium, `.env` setup, launch) |

---

## A-to-Z Local Setup SOP (Windows)

### Prerequisites
1. **Node.js 22+ LTS** — https://nodejs.org/
2. **Google Chrome** (for 1-Click Chrome Sync extension)
3. **Android Studio** *(optional, only if building the Android APK in `android/`)* — https://developer.android.com/studio

### Option 1: One-Click Setup (Recommended)
1. Double-click **`Install & Start Cadence.bat`** on a fresh computer (installs dependencies, Playwright Chromium, and creates `.env` from `.env.example`).
2. For daily launches afterward, double-click **`Start Cadence.bat`**.

### Option 2: Manual Terminal Setup
```bash
git clone https://github.com/GitIshteaque/cadence-prototype.git
cd cadence-prototype
npm install --legacy-peer-deps
cp .env.example .env
npx playwright-core install chromium
npm run dev
```
Open **http://localhost:3000** in Chrome.

---

## How to Create & Configure API Keys (Free Tiers)

You can paste these directly in **Settings → AI / LLM API Keys & Live Status** inside the app (or in `.env`):

1. **Google Gemini API (Recommended Free Cloud Key — 1,500 req/day)**
   * Create a free key at: https://aistudio.google.com/apikey
   * Set `GEMINI_API_KEY` and `DISABLE_GEMINI_FALLBACK=false`.
2. **OpenRouter API (50 free req/day, or 1,000/day with \$10 credit)**
   * Create a key at: https://openrouter.ai/keys
   * Set `OPENROUTER_API_KEY` (and `PRIMARY_LLM_PROVIDER=openrouter` for cloud deployments).
3. **Free LLM API (Local Gateway)**
   * If running a local OpenAI-compatible gateway (e.g., on `http://127.0.0.1:31415/v1`), set `FREE_LLM_API_KEY` and `FREE_LLM_API_BASE_URL`.
4. **Gmail SMTP (For Direct HR Emails & Follow-Ups)**
   * Enable 2-Step Verification on your Google Account, then generate an App Password at: https://myaccount.google.com/apppasswords
   * Set `GMAIL_USER` and `GMAIL_APP_PASSWORD` in `.env` or Vercel Environment Variables.

---

## Cloud Deployment (Vercel)
1. Import `GitIshteaque/cadence-prototype` at https://vercel.com/new.
2. Add Environment Variables: `PRIMARY_LLM_PROVIDER=openrouter`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `GMAIL_USER`, `GMAIL_APP_PASSWORD`.
3. Add your `*.vercel.app` domain under **Firebase Console → Authentication → Settings → Authorized domains**.

---

## Building the Android APK (`android/`)
1. Open `cadence-prototype/android` in **Android Studio**.
2. Let Gradle sync, then click **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
3. Install the generated APK on your Android device, enter your Google email and backend URL (`https://cadence-prototype-kohl.vercel.app`) in **Settings**, and sign into LinkedIn/Naukri/Apna once in the built-in **Portals** tab.
