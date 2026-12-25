# Implementation Plan — A&I Career Consultancy: Simple Hands-Free Overhaul & Account Isolation

A complete simplification and reliability overhaul of **A&I Career Consultancy** designed so any non-technical job seeker can upload their CV, link their job portals once, and let the app find fresh roles and complete both portal applications and HR follow-up emails automatically—while strictly isolating every user's Google and portal accounts so another person's sessions never appear.

> [!IMPORTANT]
> **User Review & Confirmed Decisions**
> Please review the confirmed choices and sensible defaults below before proceeding:
> - **Simplified 6-Tab Sidebar**: `Home`, `Find Jobs`, `Apply Queue`, `Follow-Ups`, `Interviews`, and `Settings` (the standalone `Browser Agent` tab is completely removed). *Default:* Your **Candidate Profile & CV** stays 1 click away via the top bar profile shortcut, a Home quick-setup card, and the top of Settings—keeping all profile editing accessible without crowding the sidebar.
> - **Silent Background Auto-Apply + On-Demand OTP Popup**: Job portal navigation and applying run quietly in the background. A clean popup modal appears on screen *only* when a portal genuinely asks for a 1-time OTP, CAPTCHA, or quick sign-in confirmation, then closes automatically once you click continue.
> - **Fully Automatic 2-Step Apply Flow**: Clicking Auto-Apply runs **Step 1 (Apply on Job Portal)** and immediately transitions into **Step 2 (Extract HR Email & Phone → Tailor CV & Cover Letter → Auto-Send via SMTP)** with zero manual redirects. Confirmed applied roles move automatically from `Apply Queue` to `Follow-Ups`. *Default:* If a job posting has no reachable HR email anywhere on the portal or company site, Step 2 safely completes as **Portal Applied** and moves the role to `Follow-Ups` with Call / WhatsApp / Portal Check options.
> - **1-Click Chrome Sync + Simple Built-In Login Fallback**: The upgraded **A&I Main Browser Sync** extension auto-detects portals already logged in inside your main Chrome browser for 1-click linking, paired with a simple inline **Sign In Here** popup inside Settings for anyone who prefers not to install an extension.

---

## 1. Overview & Core Concept

The goal is to eliminate technical clutter, broken portal loops, duplicate job recommendations, and cross-account sign-in leaks so the user never has to manually juggle job portals again.

**The 5-Step Everyday Workflow:**
1. **Sign In & Upload Your CV Once**: Your workspace, saved portals, and job history belong strictly to your currently signed-in account—never mixed with any other Google or portal account.
2. **Link Your Portals Once**: Use 1-click **A&I Main Browser Sync** (or the inline Sign-In modal in Settings) to connect LinkedIn, Naukri, Apna, Shine, or Internshala. Only portals you actively connect will be searched.
3. **Discover Truly Fresh Jobs**: Click **Find Fresh Jobs** to pull live openings from your connected portals. A persistent backend history log permanently skips any role you've already seen, queued, or applied to—while still surfacing genuinely *new* openings from the same company (for example, skipping `Meowtel — Community Specialist` once seen, while showing a newly posted `Meowtel — Customer Support`).
4. **Hands-Free 2-Step Auto-Apply**: From `Apply Queue`, start auto-apply for one role or the entire queue (with live **Pause**, **Stop**, and **Force Stop** controls). The background engine submits your portal application first, then immediately finds the company's HR email, generates your tailored CV and cover letter, and sends the email via your connected SMTP account.
5. **Track Follow-Ups & Interviews**: Confirmed applied jobs leave `Apply Queue` automatically and appear cleanly in `Follow-Ups` with clear delivery status (`Portal Applied` · `HR Email Sent`), scheduled follow-up reminders, and 1-click promotion to `Interviews`.

---

## 2. User Experience & Visual Design

### Visual Identity & Workspace Architecture
- **Calm, High-Trust SaaS Workspace**: Dual light and dark themes (`#F8FAFC` / `#FFFFFF` crisp light canvas; `#0B1120` / `#111827` deep slate dark mode) anchored by a disciplined 60-30-10 neutral palette and a single confident Sapphire Blue primary accent (`#2563EB` / `#3B82F6`).
- **Clear Semantic Status Language**: Every status pairs color with plain-English text (Green `#16A34A` for Applied / Connected, Amber `#D97706` for 1-Time Verification Needed / Pending, Crimson `#DC2626` for Failed / Needs Reconnect).
- **Scannable Typography**: `Plus Jakarta Sans` for headings and navigation, `DM Sans` for crisp readable body copy, and `JetBrains Mono` (`tabular-nums`) for match scores, application counts, and timestamps so numbers align cleanly in rows.
- **Zero-Clutter Discipline**: Single-elevation flat cards with subtle `1px` borders, generous spacing, and inline dot-separated metadata (`LinkedIn · Bengaluru · ₹6–9 LPA · Posted 2d ago`) instead of noisy badge stacks. Every label uses plain everyday English—no developer or agent jargon.

### Navigation & Screen-by-Screen Experience
- **Fixed 248px Left Sidebar (6 Tabs)** + **Clean 1-Row Top Bar** (current section title, active signed-in user shortcut opening Candidate Profile/CV, light/dark toggle, and 1 contextual primary action button).
- **Live Background Progress Strip**: Whenever Auto-Apply is active in the background, a compact non-intrusive bar sits cleanly at the top of the workspace showing current company, step (`Step 1 of 2: Submitting on Apna` → `Step 2 of 2: Sending HR Email`), and instant **Pause**, **Stop**, and **Force Stop** buttons.

| Tab | What the User Sees & Does |
| --- | --- |
| **Home** | Clean 3-step setup guide for first-time users (Upload CV → Link Portals → Start Auto-Apply), 4 scannable summary metrics (Connected Portals, Ready to Apply, Applied & Following Up, Interviews), recent activity feed, and 1-click shortcuts to find jobs or update CV. |
| **Find Jobs** | Shows only your connected portals (e.g., LinkedIn, Naukri, Apna). One clear **Find Fresh Jobs** button, optional keyword/location filters, a subtle count of duplicates automatically skipped by your history log, and clean job rows with 1-click **Add to Queue** or **Auto-Apply Now**. |
| **Apply Queue** | Strictly holds unapplied or currently running jobs. Displays a 2-step progress indicator per job (`Portal Apply` → `HR Email & CV`), a top **Auto-Apply Queue** toggle with **Pause / Stop / Force Stop**, and quick preview of tailored CV & cover letter. Applied jobs move out automatically. |
| **Follow-Ups** | Strictly holds **confirmed applied** jobs. Shows clear delivery status (`Portal Applied · HR Email Sent` or `Portal Applied · Call / WhatsApp`), extracted HR email & contact number when found, scheduled follow-up dates, 1-click **Send Follow-Up Email** / **Copy WhatsApp** / **View Sent CV & Letter** drawer, and **Move to Interviews**. |
| **Interviews** | Dedicated shortlist tracker for active interviews with interview date/time, round notes, company prep brief, and outcome tracking. |
| **Settings** | Clean 4-part layout: **(1) Your Profile & CV** (upload/edit CV & target preferences), **(2) Connected Job Portals** (1-click **A&I Main Browser Sync** card + simple per-portal **Sign In Here** fallback modal + Disconnect), **(3) Email Sending (SMTP)** (Gmail setup & 1-click test), and **(4) Data & History Controls** (inspect/reset Seen Jobs Log and Clear All Data). |

### On-Demand 1-Time Verification (OTP) Popup Modal
- Stays completely invisible during smooth background runs.
- Appears as a focused centered modal *only* when a portal genuinely asks for a phone/email OTP, CAPTCHA, or sign-in confirmation.
- Displays the interactive portal check screen, a single clean verification/OTP input field, and a primary **Continue Auto-Apply** button. The moment verification succeeds, the modal closes and background automation finishes both steps silently.

---

## 3. Key Product Decisions & Trade-Offs

### 1. Fixing the 2-Account Leak (Strict Per-User Isolation & Auto-Select)
- **Root Cause Solved**: Previously, the backend browser profile, saved login vault, and session state were stored in one shared folder across all users—causing a previously logged-in Google account (`zoyanaushad21@gmail.com`) to appear alongside the active user (`ishteaqueahmed123@gmail.com`) inside Google's account chooser.
- **Decision**: Partition backend browser profiles, saved portal cookies, encrypted credentials, and job discovery logs strictly by the currently signed-in user's account identity. On Google sign-in and Google-SSO portals (LinkedIn, etc.), pass `login_hint` for the active user, automatically select the matching active user row, and discard any foreign Google cookies so another user's account can never appear.
- **Trade-Off**: Switching between two different user accounts on the same machine creates a fresh, isolated portal session per user (requiring each user to link their own portals once), which is essential for privacy and zero cross-account bleed.

### 2. Persistent Backend Discovery & Application History Log (Fixing Duplicate Roles)
- **Root Cause Solved**: Previously, duplicate filtering depended on temporary browser-side lists, allowing previously shown or applied openings (such as `Meowtel — Community Specialist`) to reappear on later searches.
- **Decision**: Maintain a durable per-user backend history log indexed by normalized `(company, roleTitle)` and normalized posting URL.
  - **Same company + same role** (`Meowtel — Community Specialist`) → Permanently skipped from future fresh scans once seen, queued, applied, or dismissed.
  - **Same company + genuinely new role** (`Meowtel — Customer Support`) → Allowed through cleanly as a fresh opportunity.
- **Trade-Off**: Users who deliberately want to re-discover previously dismissed roles can inspect or reset their Seen Jobs Log from Settings at any time.

### 3. Fixing Naukri.com "Access Denied", Live Naukri/LinkedIn Scraping & Chrome Sync v2.0
- **Root Cause Solved**: Naukri's anti-bot firewall (Akamai) blocked raw headless login checks with `Access Denied`, Naukri lacked a dedicated live job search scraper, and the Chrome Sync extension required awkward manual token re-pasting without detecting logged-in portals.
- **Decision**:
  - **Akamai-Safe Naukri Sync & Live Scraper**: Apply realistic Chrome browser headers/fingerprints inherited from the user's synced Chrome session, verify Naukri authentication directly via synced session cookies instead of hitting blocked login redirects, and add a dedicated live Naukri job scraper alongside LinkedIn, Apna, Shine, and Internshala.
  - **A&I Main Browser Sync v2.0**: Upgrade the downloadable Chrome extension so it automatically detects which portals are already logged in inside Chrome (with green checkmarks), binds synced sessions strictly to the active signed-in user email, captures cookies + storage + browser User-Agent in 1 click, and uses longer-lived auto-refreshing pairing tokens.
  - **Simple Built-In Login Fallback**: Keep an inline **Sign In Here** popup directly inside Settings for users who prefer not to install a Chrome extension.

### 4. Fully Automatic 2-Step Apply State Machine
- **Root Cause Solved**: Previously, clicking "Mark Applied & Move to Follow-Up" could fail to persist or leave applied jobs sitting inside Apply Queue without running the HR email step.
- **Decision**: Unify Step 1 (Portal Apply) and Step 2 (HR Email Extraction + Tailored CV/Cover Letter Generation + SMTP Send) into one atomic orchestrator with clear states (`portalStatus` and `emailStatus`). The instant Step 1 confirms submission, Step 2 runs automatically and promotes the role cleanly from `Apply Queue` to `Follow-Ups`, recording it permanently in the backend history log.

---

## 4. Technical Architecture & Data Strategy

### High-Level System Flow

```text
┌───────────────────────────────────────────────────────────────────────────┐
│                 FRONTEND WORKSPACE (6-TAB SIMPLIFIED UI)                  │
│  [Home] [Find Jobs] [Apply Queue] [Follow-Ups] [Interviews] [Settings]    │
│                                                                           │
│  • Compact Background Progress Strip (Pause / Stop / Force Stop)          │
│  • On-Demand OTP / Verification Popup Modal (hidden unless triggered)     │
│  • Inline Portal Login Fallback Modal (inside Settings)                   │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ Active User Context (verified email/UID)
                                ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                  BACKEND ORCHESTRATOR & API LAYER                         │
│                                                                           │
│  ┌───────────────────────┐   ┌─────────────────────────────────────────┐  │
│  │ Live Portal Scrapers  │   │ 2-Step Hands-Free Auto-Apply Engine     │  │
│  │ (Connected Only)      │   │ Step 1: Headless Stealth Portal Apply   │  │
│  │ • LinkedIn  • Naukri  │   │   └─ pauses + triggers OTP modal if req │  │
│  │ • Apna      • Shine   │   │ Step 2: HR Email/Phone Extraction       │  │
│  │ • Internshala         │   │   └─ Tailored CV + Cover Letter → SMTP  │  │
│  └──────────┬────────────┘   └────────────────────┬────────────────────┘  │
│             │                                     │                       │
│             ▼                                     ▼                       │
│  ┌─────────────────────────────────────────────────────────────────────┐  │
│  │       PER-USER ISOLATED STORAGE NAMESPACE (keyed by user hash)      │  │
│  │  • Isolated Browser Profile & Synced Portal Cookies / User-Agent    │  │
│  │  • Encrypted Portal Credential Vault (active user only)             │  │
│  │  • Persistent Discovery & Application History Log (company + role)  │  │
│  └─────────────────────────────────────────────────────────────────────┘  │
└───────────────────────────────────────────────────────────────────────────┘
                                ▲
                                │ 1-Click User-Bound Sync (cookies + storage)
┌───────────────────────────────┴───────────────────────────────────────────┐
│            A&I MAIN BROWSER SYNC v2.0 (CHROME EXTENSION)                  │
│  Auto-detects active logged-in portals in user's real Chrome browser      │
└───────────────────────────────────────────────────────────────────────────┘
```

### Core Data Models
- **Per-User Isolated Session Namespace**:
  - `userHash`: Deterministic isolated key derived from the active signed-in user's normalized email/UID.
  - `activeEmail`: The sole permitted Google/Gmail identity for auto-select and account filtering.
  - `connectedPortals`: Map of portal status (`connected` | `disconnected`), sync method (`chrome_sync` | `inline_login`), `syncedUserAgent`, and last verified timestamp.
- **Persistent Discovery & Application History Entry**:
  - `companyKey`: Normalized company name (strips legal suffixes like Pvt. Ltd., punctuation, and whitespace).
  - `roleKey`: Normalized role title (groups identical titles while keeping distinct roles like `Community Specialist` vs. `Customer Support` separate).
  - `urlKey`: Canonical job posting URL without tracking query parameters.
  - `status`: `'seen' | 'queued' | 'applied' | 'dismissed'`, with `firstSeenAt` and `updatedAt` timestamps.
- **2-Step Auto-Apply Job Record**:
  - `portalStatus`: `'queued' | 'applying' | 'otp_needed' | 'applied' | 'failed'`
  - `emailStatus`: `'pending' | 'extracting' | 'sending' | 'sent' | 'no_email' | 'failed'`
  - `extractedHrEmail`, `extractedPhone`, `appliedAt`, `followUpScheduledAt`, and linked tailored CV / cover letter snapshot.

### Interactive Component & State Mapping

| UI Control / Screen | Backend Action & Live State Transition |
| --- | --- |
| **Sync Now (Chrome Extension v2.0)** | Uploads detected portal cookies, storage, and Chrome User-Agent strictly into the active user's isolated namespace; updates Settings portal status immediately to Connected. |
| **Sign In Here (Settings Fallback)** | Opens an inline verification popup bound to the active user's isolated browser profile with `login_hint` auto-selecting their Google account; saves session on completion. |
| **Find Fresh Jobs (Find Jobs Tab)** | Queries only connected portals (including live Naukri & LinkedIn scrapers), filters every result against the user's persistent Discovery History Log, records newly surfaced openings, and displays exact duplicate-skip counts. |
| **Auto-Apply / Auto-Apply Queue** | Starts sequential background Step 1 (Portal Apply) → Step 2 (HR Email + Tailored CV/Cover Letter + SMTP Send); exposes live Pause / Stop / Force Stop controls; atomically moves confirmed applied jobs from `Apply Queue` to `Follow-Ups`. |
| **Continue Auto-Apply (OTP Modal)** | Sends the user's 1-time verification code/click to the paused background session, closes the modal automatically upon confirmation, and resumes the 2-step flow. |
| **Reset Seen History / Clear All Data** | Clears the active user's Discovery History Log or wipes their isolated workspace records, sessions, and saved credentials cleanly without affecting any other account. |

### Security & Privacy Safeguards
- **Strict Account Isolation**: Every user's browser profile, portal cookies, saved logins, and job history live inside a strictly separated, validated user-scoped storage directory so one account's Google or portal sessions can never leak into another user's view.
- **Server-Side Secret Protection**: Portal credentials and SMTP passwords are encrypted and stored solely on the server—never exposed to client-side browser code or logs.
- **User-Bound Sync Tokens**: Chrome Extension pairing tokens are tied to the currently signed-in account with clear expiration and 1-click Disconnect / Wipe controls in Settings.
