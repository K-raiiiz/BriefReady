# BriefReady

Turn raw client requests into structured, evidence-checked project briefs.

## Live Links
- **Live Demo (Frontend):** https://brief-ready-ruby-two.vercel.app
- **Backend API:** https://briefready-pnja.onrender.com/health
- **Repository:** https://github.com/K-raiiiz/BriefReady

> **Note:** The backend runs on Render's free tier. If the instance is idle, the first **Review Brief** request may take ~30–50 seconds to wake up.

## What It Does
1. **Locks the original request** as unmodified, read-only source evidence.
2. **Extracts structured requirements** with priority levels, quote verification, and open questions.
3. **Flags vague terms** (such as *"fast"*, *"user-friendly"*, *"secure"*, *"maybe"*) with specific clarification prompts.
4. **Generates client questions** and a **confirmed deliverables checklist**.
5. **Supports human-in-the-loop review** — edit items, tick deliverables, toggle **Approve Brief**, and export clean Markdown via **Copy Brief**.

## Tech Stack
- **Frontend:** React + Vite (deployed on Vercel)
- **Backend:** FastAPI + Python (deployed on Render)
- **Security:** CORS restricted to the production Vercel origin via `ALLOWED_ORIGINS`

## Project Structure
```text
BriefReady/
├── backend/       # FastAPI server (/health, /api/analyze)
└── frontend/      # React + Vite web app
