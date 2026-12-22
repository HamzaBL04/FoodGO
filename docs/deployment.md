# Deployment (US-31)

FoodGO's public demo runs on **Render's free web service**, configured by [`render.yaml`](../render.yaml) at the repository root. Every merge to `main` redeploys it.

## One-time setup (a team member with a Render account)

1. Sign in at [render.com](https://render.com) with GitHub.
2. **New → Blueprint**, pick the `foodGO` repository. Render reads `render.yaml` and proposes one web service called `foodgo`.
3. Leave `ANTHROPIC_API_KEY` empty unless the team accepts the API cost (the forecast works without it, using the template summary).
4. **Apply**. The first build takes a few minutes. The URL looks like `https://foodgo-xxxx.onrender.com`.
5. Check `https://<url>/health` returns `{"status":"ok"}`, then sign in with each demo account from the README.

## What the free plan means (be honest about this in the demo)

| Fact | Consequence |
|---|---|
| The service sleeps after 15 minutes without traffic and takes about a minute to wake | Open the link a minute before showing it |
| No persistent disk; local files are lost on restart, redeploy or sleep | The SQLite file is recreated with fresh demo data each time (`src/server.js` seeds an empty database). Orders placed during a demo disappear later |
| Demo mode is on (`FOODGO_DEMO_MODE=true`) | The customer's SMS code is shown on screen, because no real SMS provider is integrated (Q-22) |
| Demo passwords are in the public README | Anyone can sign in. Acceptable only because all data is fictional and payments are a sandbox |
| `TZ=Africa/Tunis` | Deadlines follow Tunis time: Kram Snack closes at 10:30, Dar Lella at 23:30 |

Real use would need a persistent database (a paid disk or a hosted database), a real SMS provider and demo mode off. None of these are decided.

## Settings in `render.yaml`

| Variable | Value | Why |
|---|---|---|
| `NODE_VERSION` | `22` | Matches `engines` in `package.json` |
| `NODE_ENV` | `production` | Secure session cookie |
| `FOODGO_DEMO_MODE` | `true` | See above |
| `TRUST_PROXY` | `1` | Render puts one reverse proxy in front of the app; without it every visitor shares one rate-limit bucket |
| `TZ` | `Africa/Tunis` | Deadline time zone |

`npm ci` works without a compiler because of `.npmrc` (`ignore-scripts=true`, ADR-0006): `better-sqlite3` uses its prebuilt Linux binary.
