# AirGuard AI

Industrial air-hazard predictor with a plain-text database (JSON) — fully readable and editable in VS Code. No SQLite, no binary files, no native modules.

## Data files (in `data/`)
| File | Purpose | Commit to git? |
|---|---|---|
| `training_data.json` | Emission readings of non-polluting industries (the model learns from this). **Replace with your real data.** Never sent to the browser. | yes |
| `config.json` | Hazard ranges & rules saved from the ☰ Rules panel | no |
| `users.json`, `sessions.json` | Accounts (passwords are salted+hashed) | no |
| `history.json` | Saved analysis results per user/device | no |

Each row of `training_data.json` looks like: `{ "co2": 0.04, "no2": 0.0002, "so2": 0.0002, "hg": 0.000001, "co": 0.0005 }`.
If you make a JSON typo the server stops with a message naming the file, so your data is never silently overwritten.

## Run in VS Code
```bash
npm install
npm run seed      # creates sample training data (skip if you pasted your own)
npm start         # http://localhost:3000
```

## Deploy
Docker-based (`Dockerfile`, `render.yaml` = Render free plan). Free hosts wipe files on restart, so training data is re-seeded
from `data/training_data.json` committed in your repo; history, accounts and saved rules reset. For permanent storage use a host
with a persistent disk (set `DATA_DIR` to its mount path).

## AI assistant
Works with a built-in rule-based assistant. Set `ANTHROPIC_API_KEY` (and optionally `ANTHROPIC_MODEL`) on the server for free-form Claude answers.
Only aggregate statistics and the current result are sent — never the raw training rows.

## Pages
Home · Air Quality · Forecast · Analytics · AI Assistant · Login · ☰ Rules. Area strictness factors: `AREA` in `server.js`.
