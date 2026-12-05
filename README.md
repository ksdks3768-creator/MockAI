# MockAI (Coach.AI) — AI Interview Coach

An AI-powered mock interview coach that parses job descriptions, generates tailored multi-language interview questions across HR, Technical, and Panel formats, evaluates spoken or typed answers with actionable feedback, and syncs your session history to Cloud Firestore per Google account.

## Architecture

- **Frontend**: React 19 + TypeScript + Vite
- **Authentication & Database**: Firebase Authentication (Google Sign-In) + Cloud Firestore (`firestore.rules` included)
- **Backend AI API**:
  - **Local / Self-Hosted**: Express server (`server.ts`) mounting Vite middleware in dev and serving `dist/` in production.
  - **Vercel**: Serverless Functions under `/api/interview/*` sharing the exact same server logic (`server/interviewService.ts`) with `vercel.json` SPA rewrites.
- **Security**: `GEMINI_API_KEY` stays strictly on the server. Every `/api/interview/*` endpoint verifies the caller's Firebase Google ID token before invoking Gemini.

---

## Prerequisites

- **Node.js** `20+` (recommended `22+`)
- A **Gemini API Key** from [Google AI Studio](https://aistudio.google.com/apikey)
- A **Firebase Project** from [Firebase Console](https://console.firebase.google.com/)

---

## 1. Clone & Install

```bash
git clone <your-github-repo-url>
cd <your-repo-folder>
npm install
```

---

## 2. Set Up Your Own Firebase Project

Anyone cloning this repository can connect their own Firebase project in a few minutes:

1. Open [Firebase Console](https://console.firebase.google.com/) and create a new project (or select an existing one).
2. **Register a Web App**:
   - Go to **Project Settings → General → Your apps → Add app → Web (`</>`)**.
   - Copy the `firebaseConfig` values (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`).
3. **Enable Google Sign-In**:
   - Go to **Build → Authentication → Get Started → Sign-in method**.
   - Enable **Google**, set a support email, and click **Save**.
4. **Authorize Your Domains** *(Important — fixes `auth/unauthorized-domain`)*:
   - Go to **Build → Authentication → Settings → Authorized domains**.
   - Confirm `localhost` is listed (for local development).
   - After deploying to Vercel (or any custom domain), click **Add domain** and add your domain (e.g., `your-app-name.vercel.app`).
5. **Create Firestore Database & Apply Security Rules**:
   - Go to **Build → Firestore Database → Create database** (Production mode).
   - Open the **Rules** tab, paste the contents of `firestore.rules` from this repo, and click **Publish**.

> **Note:** If you cloned this repo from AI Studio and it contains an existing `firebase-applet-config.json`, your `.env.local` / Vercel `VITE_FIREBASE_*` variables automatically override it. You can also delete `firebase-applet-config.json` in your own fork if you only want to use environment variables.

---

## 3. Configure Environment Variables (Local Development)

Copy `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

Edit `.env.local` and fill in your values:

```env
# Server-side (kept private on the backend)
GEMINI_API_KEY=your-gemini-api-key
# Optional: defaults to gemini-4-hydrogen. If using a standard Gemini API key,
# you can set e.g. gemini-2.5-flash
GEMINI_MODEL=
FIREBASE_PROJECT_ID=your-firebase-project-id

# Client-side Firebase Web Config (from Firebase Console -> Project Settings)
VITE_FIREBASE_API_KEY=your-firebase-web-api-key
VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your-firebase-project-id
VITE_FIREBASE_STORAGE_BUCKET=your-project.firebasestorage.app
VITE_FIREBASE_MESSAGING_SENDER_ID=123456789012
VITE_FIREBASE_APP_ID=1:123456789012:web:abcdef123456
# Leave blank if you created the standard "(default)" Firestore database
VITE_FIREBASE_DATABASE_ID=
```

---

## 4. Run Locally

```bash
npm run dev
```

Open **http://localhost:3000** in your browser and sign in with Google.

### Production Build & Self-Hosting

```bash
npm run build
NODE_ENV=production npm start
```

---

## 5. Deploy to Vercel

This repo includes `vercel.json` and Vercel Serverless Functions under `api/interview/`, so deployment works out of the box:

1. Push this repository to your GitHub account.
2. Go to [Vercel](https://vercel.com/new) and **Import** your GitHub repository.
3. Keep the detected settings (`Build Command: npm run build`, `Output Directory: dist`).
4. Under **Environment Variables**, add the same variables from `.env.local`:
   - `GEMINI_API_KEY`
   - `GEMINI_MODEL` *(optional)*
   - `FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_API_KEY`
   - `VITE_FIREBASE_AUTH_DOMAIN`
   - `VITE_FIREBASE_PROJECT_ID`
   - `VITE_FIREBASE_STORAGE_BUCKET`
   - `VITE_FIREBASE_MESSAGING_SENDER_ID`
   - `VITE_FIREBASE_APP_ID`
   - `VITE_FIREBASE_DATABASE_ID` *(leave empty for default Firestore DB)*
5. Click **Deploy**.
6. **Authorize your Vercel URL in Firebase**:
   - Copy your deployed Vercel domain (e.g., `my-mockai.vercel.app`).
   - Open **Firebase Console → Authentication → Settings → Authorized domains → Add domain** and add `my-mockai.vercel.app`.
   - Refresh your Vercel app — Google Sign-In will now work smoothly!

---

## Troubleshooting

| Issue | Fix |
| :--- | :--- |
| **`Domain "..." is not authorized` (`auth/unauthorized-domain`)** | Add the exact hostname shown in the error message to **Firebase Console → Authentication → Settings → Authorized domains**. |
| **`Pop-up was blocked`** | Allow pop-ups for `localhost:3000` or your Vercel domain in browser settings. |
| **`Gemini API key is not configured`** | Ensure `GEMINI_API_KEY` is set in `.env.local` (locally) or in **Vercel → Project Settings → Environment Variables**, then redeploy/restart. |
| **`Missing or insufficient permissions` in Firestore** | Make sure you published `firestore.rules` in **Firebase Console → Firestore Database → Rules**, and verify `VITE_FIREBASE_DATABASE_ID` matches your database ID (leave empty for `(default)`). |
| **Model not found (`404`) with a custom API key** | Set `GEMINI_MODEL=gemini-2.5-flash` (or any model enabled on your key) in `.env.local` or Vercel Environment Variables. |
