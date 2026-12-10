# PEN: Student Recruitment Workspace and AI Evaluation Lab

A working web app built from the PEN prototypes. The screens reuse the V6 prototype's stylesheet and layout (header, queue columns, sticky profile summary, document gallery, inline field states), wired to a real API. Agents work a queue of 80 fictional students, complete a continuous profile, verify evidence, resolve a date-of-birth conflict, and convert students that meet every requirement. A separate internal lab tests the validation rules and checks model output.

Everything runs on synthetic data. There is no real student data in this repo.

## Run it

Requires Node 22.13 or later (it uses the built-in `node:sqlite`).

```bash
npm install
npm run dev        # API on :8787, web on http://localhost:5173
# or, one process serving the built app:
npm start          # builds the web app, then http://127.0.0.1:8787
npm test           # 51 tests: validation rules + API
npm run typecheck
```

The first start creates and seeds `server/data/pen.db`. "Reset demo data" in the queue re-seeds it.

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | 8787 | API port |
| `PEN_TODAY` | 2026-12-07 | Fixed "today" so deadlines and passport warnings stay stable |
| `PEN_DATA_DIR` | `server/data` | Where the SQLite file lives |
| `PEN_LAB_ENABLED` | true | Set `false` to turn off the lab API |

## Try the key scenarios

- **Student 1, Ayesha Siddiqua**: a verified passport, a date-of-birth conflict between two education records, a passport expiring within 3 months (amber warning), a 2-day deadline, and no English evidence.
- **Student 3**: fully ready. Convert it from the footer button.
- **Student 23**: expired passport (red, blocks conversion).
- **Concurrent editing**: open two browser windows, switch one to "Shohan" in the header, and focus the same field. The second agent sees "Rafiq Ahmed is editing this field." and the input is locked. Stale saves are rejected with the colleague's version shown.

## Structure

```
packages/rules   shared, pure validation rules (injected "today"), eval cases, tests
server           Express 5 + SQLite API, seed data, API tests
web              React 19 + TypeScript + Vite: queue, profile, lab
```

## Rules implemented

- Required fields and required evidence (passport, English) drive conversion readiness. Optional items never block.
- Colours: missing orange, expiring soon amber (non-blocking), expired red (blocking). The warning window is 3 months.
- A discrepancy is stored once and linked to its fields. It reopens if the underlying evidence changes.
- Unknown deadlines are shown as "—". They are never estimated.
- AI never overwrites student data or authorises conversion. Nothing in the app calls a model.
- Conversion is re-validated on the server with six checks: fields, evidence, verified, conflicts, saved, no concurrent edit.
- Uploads are checked by extension, magic bytes, size (10 MB) and hashed; identical files trigger a duplicate warning.

## What is real and what is simulated

Real: the rules, the API, SQLite persistence, field locks (30 s, refreshed), stale-write rejection, uploads, audit log, conversion.

Simulated or not built:

- **Sign-in.** The `X-PEN-Agent` header picks one of two demo agents. This is not authentication. Add real sign-in before any non-demo use.
- **OCR and AI.** No extraction model is connected. Sample documents are synthetic PDFs marked "Sample". In the lab, 14 of 20 scenarios run as deterministic rule checks; 6 need OCR or a model and show "Not run". Model mode compares JSON you paste in; it does not call a model.
- **Not built:** image/multimodal evaluation, a Python extraction backend, API benchmarking.
- **Assumption to confirm:** a near-expiry passport is treated as a warning, not a course-matching blocker. This needs a business decision.
- **Metrics.** No accuracy or success figure is claimed. Any proposed targets are hypotheses, not measurements.
- **Scale.** Rules are recomputed per request, which is fine for 80 students and would need caching or stored status for much more.

## Connecting a GitHub repo

No repository was attached when this was built. To publish it: create a repo, then `git init && git add . && git commit && git remote add origin <url> && git push -u origin main`, or attach the repo in the project settings so future work can open pull requests. `.gitignore` already excludes `node_modules`, `dist` and `server/data`.

## Deploying to Vercel

`vercel.json` serves `web/dist` as static files and routes `/api/*` to `api/index.js`, a bundled copy of the Express app (`npm run build:api` regenerates it from `server/src/vercel.ts`; commit the result). The SQLite file lives in `/tmp` and is re-seeded on cold start, so edits are per-instance and not durable. This is for demos only. Use `npm start` on a host with a persistent disk for anything longer-lived.
