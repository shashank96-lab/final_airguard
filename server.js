// AirGuard AI — backend
// Stores the non-polluting-industry training database as plain-text JSON files in ./data (see jsondb.js).
// The raw rows NEVER get sent to the browser — only aggregate statistics
// (mean / std-dev per gas) and prediction results cross the API boundary.

const path = require('path');
const express = require('express');
const { load, save } = require('./jsondb');


// ---------- schema ----------

const crypto = require('crypto');
// how strict each area type is (editable): >1 = stricter
const AREA = { rural: 0.9, urban: 1, industrial: 1.1, residential: 1.05, commercial: 1.05 };
const GASES = ['co2', 'no2', 'so2', 'hg', 'co'];
const GAS_LABEL = { co2: 'CO2', no2: 'NO2', so2: 'SO2', hg: 'Hg', co: 'CO' };
const GAS_WEIGHT = { co2: .15, no2: .2, so2: .2, hg: .3, co: .15 };

const DEFAULT_LEVELS = [
  ['Non-polluted', 0, '#16a34a'],
  ['Low', 10, '#65a30d'],
  ['Medium', 25, '#ca8a04'],
  ['Unhealthy', 40, '#ea580c'],
  ['Poor', 55, '#dc2626'],
  ['Dangerous', 70, '#b91c1c'],
  ['Hazardous', 82, '#7f1d1d'],
  ['More hazardous', 92, '#450a0a'],
];
const DEFAULT_CFG = { dispersionLength: 150, sensitivity: 2.5, maxLivableLevel: 2, closureTriggerLevel: 6, closureRadiusLimit: 500 };

function getConfig() {
  const c = load('config', {});
  return { levels: c.levels || DEFAULT_LEVELS, cfg: c.cfg || DEFAULT_CFG };
}
function setConfig(key, value) { load('config', {})[key] = value; save('config'); }

// ---------- stats (mean / std-dev learned from the training DB) ----------
// Only ever returns aggregates — never the individual rows.
function learnedStats() {
  const rows = load('training_data', []), n = rows.length;
  if (n === 0) {
    // fallback so the app still works before any data is added
    const fb = { co2: .04, no2: .0002, so2: .0002, hg: .000001, co: .0005 };
    return GASES.map(k => ({ gas: k, label: GAS_LABEL[k], mean: fb[k], std: Math.max(fb[k] * .2, 1e-9) }));
  }
  return GASES.map(k => {
    const v = rows.map(r => +r[k] || 0), mean = v.reduce((a, b) => a + b, 0) / n;
    const std = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    return { gas: k, label: GAS_LABEL[k], mean, std: Math.max(std, mean * .05, 1e-12) };
  });
}

// ---------- hazard model ----------
function scoreGas(x, stat, sensitivity) {
  const z = (x - stat.mean) / stat.std;
  return 100 * (1 - Math.exp(-Math.max(0, z) / sensitivity));
}
function hazardOf(input, stats, sensitivity) {
  const scores = stats.map(s => scoreGas(input[s.gas] || 0, s, sensitivity));
  const weighted = stats.reduce((sum, s, i) => sum + scores[i] * GAS_WEIGHT[s.gas], 0);
  const H = 0.5 * weighted + 0.5 * Math.max(...scores);
  return { scores, H };
}
function levelIndex(H, levels) {
  let idx = 0;
  levels.forEach((l, i) => { if (H >= l[1]) idx = i; });
  return idx;
}
function radiusAt(H, levelThreshold, dispersionLength) {
  return levelThreshold > 0 && H > levelThreshold ? dispersionLength * Math.log(H / levelThreshold) : 0;
}

// ---------- app ----------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Aggregate learned profile only — safe to expose, no raw rows.
app.get('/api/stats', (req, res) => {
  res.json({ stats: learnedStats(), rowCount: load('training_data', []).length });
});

app.get('/api/config', (req, res) => res.json(getConfig()));

app.post('/api/config', (req, res) => {
  const { levels, cfg } = req.body || {};
  if (levels) setConfig('levels', levels);
  if (cfg) setConfig('cfg', cfg);
  res.json(getConfig());
});

// Core prediction endpoint — the browser only ever sends/receives this shape.
function predict(input, area) {
  const { levels, cfg } = getConfig();
  const stats = learnedStats();
  const hz = hazardOf(input, stats, cfg.sensitivity);
  const scores = hz.scores;
  const H = Math.min(100, hz.H * (AREA[area] || 1));
  const li = levelIndex(H, levels);

  const radii = levels.map((l, i) => radiusAt(H, l[1], cfg.dispersionLength));
  const unsafeRadius = radii[cfg.maxLivableLevel + 1] || 0;
  const closureRadius = radii[cfg.closureTriggerLevel] || 0;
  const mustClose = closureRadius > cfg.closureRadiusLimit;

  // suggested reductions: bring any gas above mean+std back down to mean+std
  const suggestions = stats
    .map((s, i) => ({ gas: s.gas, label: s.label, value: input[s.gas] || 0, target: s.mean + s.std, score: scores[i] }))
    .filter(s => s.value > s.target)
    .sort((a, b) => b.score - a.score)
    .map(s => ({ ...s, cutPercent: Math.round((1 - s.target / s.value) * 100) }));

  return {
    hazardPercent: H,
    area: area || 'urban',
    levelIndex: li,
    levelName: levels[li][0],
    levelColor: levels[li][2],
    perGas: stats.map((s, i) => ({ gas: s.gas, label: s.label, score: scores[i] })),
    radii,
    unsafeRadius,
    closureRadius,
    mustClose,
    suggestions,
    levels,
    cfg,
  };
}
app.post('/api/predict', (req, res) => res.json(predict(req.body || {}, (req.body || {}).area)));

// ---------- AI assistant ----------
// Uses Claude if ANTHROPIC_API_KEY is set; otherwise a built-in rule-based assistant (free, no key).
// Only aggregate stats + the current prediction are given to the model — never the raw training rows.
function fmt(v) { return v === 0 ? '0' : (Math.abs(v) < 1e-4 ? v.toExponential(2) : +v.toPrecision(3)); }

function contextText(input, p) {
  const stats = learnedStats();
  return `Area type: ${p.area}.\nCurrent industry input (% in air): ${GASES.map(k => `${GAS_LABEL[k]}=${fmt(+input[k] || 0)}`).join(', ')}
Predicted hazard: ${p.hazardPercent.toFixed(1)}% -> level "${p.levelName}".
Per-gas hazard: ${p.perGas.map(g => `${g.label} ${g.score.toFixed(0)}%`).join(', ')}.
Unsafe zone (worse than "${p.levels[p.cfg.maxLivableLevel][0]}"): ${p.unsafeRadius.toFixed(0)} m. "${p.levels[p.cfg.closureTriggerLevel][0]}" zone: ${p.closureRadius.toFixed(0)} m (closure limit ${p.cfg.closureRadiusLimit} m). Must close industry: ${p.mustClose ? 'YES' : 'no'}.
Reduction advice: ${p.suggestions.length ? p.suggestions.map(s => `${s.label} cut ${s.cutPercent}% to <= ${fmt(s.target)}`).join('; ') : 'none needed'}.
Safe profile learned from non-polluting industries (mean, std): ${stats.map(s => `${s.label} ${fmt(s.mean)}, ${fmt(s.std)}`).join('; ')}.
Hazard levels (lower bound %): ${p.levels.map(l => `${l[0]} ${l[1]}`).join(', ')}.`;
}

function ruleAnswer(msg, input, p) {
  const m = msg.toLowerCase();
  const sug = p.suggestions.map(s => `reduce ${s.label} by ${s.cutPercent}% (to <= ${fmt(s.target)} %)`).join('; ');
  const worst = [...p.perGas].sort((a, b) => b.score - a.score)[0];
  if (/close|shut/.test(m))
    return p.mustClose ? `Yes. The "${p.levels[p.cfg.closureTriggerLevel][0]}" zone reaches ${p.closureRadius.toFixed(0)} m, beyond the ${p.cfg.closureRadiusLimit} m limit, so the industry should be closed.`
      : `No. The "${p.levels[p.cfg.closureTriggerLevel][0]}" zone is ${p.closureRadius.toFixed(0)} m, within the ${p.cfg.closureRadiusLimit} m limit.`;
  if (/reduc|fix|improv|lower|what should|advice|instruct/.test(m))
    return p.suggestions.length ? `To improve air quality: ${sug}. The biggest problem is ${worst.label} (${worst.score.toFixed(0)}% hazard).` : 'No gas is above the safe range, so no reduction is needed. Keep monitoring.';
  if (/radius|distance|how far|live|people|safe/.test(m))
    return p.unsafeRadius > 0 ? `Air is worse than "${p.levels[p.cfg.maxLivableLevel][0]}" up to about ${p.unsafeRadius.toFixed(0)} m from the industry, so people should not live inside that radius.` : `Air stays at "${p.levels[p.cfg.maxLivableLevel][0]}" or better outside the plant, so people can live nearby.`;
  if (/why|worst|cause|main|which gas/.test(m))
    return `${worst.label} contributes most (${worst.score.toFixed(0)}% hazard). Hazard is scored by how far each gas is above the average of the non-polluting industries in the training database.`;
  if (/level|range|categor/.test(m))
    return `Hazard levels (lower bound of hazard %): ${p.levels.map(l => `${l[0]} ${l[1]}%`).join(', ')}. You can change them in "Dynamic settings".`;
  if (/how.*work|model|train|database|data/.test(m))
    return 'The model learns the average and spread of CO₂, NO₂, SO₂, Hg and CO from non-polluting industries stored in a database. Your input is compared to that safe profile, each gas gets a hazard score, and they combine into one hazard %, which sets the levels and radii.';
  return `Current result: ${p.hazardPercent.toFixed(1)}% hazard (${p.levelName}); unsafe radius ${p.unsafeRadius.toFixed(0)} m. Ask me why it is high, what to reduce, whether people can live nearby, or whether to close the industry.`;
}

app.post('/api/assistant', async (req, res) => {
  const { message, input, history } = req.body || {};
  const msg = String(message || '').slice(0, 1000);
  if (!msg) return res.status(400).json({ error: 'Empty message' });
  const inp = input || {};
  const p = predict(inp, (req.body || {}).area);
  const key = process.env.ANTHROPIC_API_KEY;
  if (key) {
    try {
      const msgs = (Array.isArray(history) ? history : []).slice(-8)
        .filter(h => h && (h.role === 'user' || h.role === 'assistant') && h.content)
        .map(h => ({ role: h.role, content: String(h.content).slice(0, 1000) }));
      while (msgs.length && msgs[0].role !== 'user') msgs.shift();
      if (msgs.length && msgs[msgs.length - 1].role === 'user' && msgs[msgs.length - 1].content === msg) msgs.pop();
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
          max_tokens: 600,
          system: `You are AirGuard Assistant inside an industrial air-quality hazard website. Answer briefly and practically using only the data below. If asked about something unrelated, say you only help with this tool. You are not a certified environmental authority; recommend professional assessment for real decisions.\n\n${contextText(inp, p)}`,
          messages: [...msgs, { role: 'user', content: msg }],
        }),
      });
      if (!r.ok) throw new Error(await r.text());
      const d = await r.json();
      const text = (d.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
      if (text) return res.json({ reply: text, mode: 'claude' });
    } catch (e) { console.error('Assistant API error, using built-in:', String(e).slice(0, 200)); }
  }
  res.json({ reply: ruleAnswer(msg, inp, p), mode: 'built-in' });
});

// ---------- accounts & history (users.json, sessions.json, history.json) ----------
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const cleanId = v => String(v || '').replace(/[^\w-]/g, '').slice(0, 64);
function owner(req) {
  const t = req.get('x-token');
  if (t) { const s = load('sessions', []).find(x => x.token === t); if (s) return 'u:' + s.username; }
  const g = cleanId(req.get('x-guest'));
  return g ? 'g:' + g : null;
}
function startSession(username, guest) {
  const token = crypto.randomBytes(24).toString('hex');
  load('sessions', []).push({ token, username }); save('sessions');
  const g = cleanId(guest);
  if (g) { // keep what the guest already measured
    let changed = false;
    load('history', []).forEach(h => { if (h.owner === 'g:' + g) { h.owner = 'u:' + username; changed = true; } });
    if (changed) save('history');
  }
  return token;
}
app.post('/api/register', (req, res) => {
  const { username, password, guest } = req.body || {};
  if (!/^[\w.-]{3,30}$/.test(username || '') || String(password || '').length < 6)
    return res.status(400).json({ error: 'Username 3–30 characters (letters, numbers, . _ -) and password of at least 6 characters.' });
  const users = load('users', []);
  if (users.some(u => u.username === username)) return res.status(409).json({ error: 'That username is taken.' });
  const salt = crypto.randomBytes(16).toString('hex');
  users.push({ username, salt, hash: hashPw(password, salt) }); save('users');
  res.json({ username, token: startSession(username, guest) });
});
app.post('/api/login', (req, res) => {
  const { username, password, guest } = req.body || {};
  const u = load('users', []).find(x => x.username === String(username || ''));
  if (!u || !crypto.timingSafeEqual(Buffer.from(hashPw(String(password || ''), u.salt)), Buffer.from(u.hash)))
    return res.status(401).json({ error: 'Wrong username or password.' });
  res.json({ username: u.username, token: startSession(u.username, guest) });
});
app.get('/api/history', (req, res) => {
  const o = owner(req); if (!o) return res.json([]);
  res.json(load('history', []).filter(h => h.owner === o).sort((a, b) => a.t < b.t ? -1 : 1).slice(-1000)
    .map(({ id, area, input, hazard, level, t }) => ({ id, area, input, hazard, level, t })));
});
app.post('/api/history', (req, res) => {
  const o = owner(req); if (!o) return res.status(400).json({ error: 'No identity' });
  const { area, input, hazard, level, t } = req.body || {};
  const all = load('history', []);
  all.push({
    id: all.reduce((m, h) => Math.max(m, h.id || 0), 0) + 1, owner: o, area: String(area || 'urban'),
    input: input || {}, hazard: +hazard || 0, level: String(level || ''),
    t: t && !isNaN(new Date(t)) ? new Date(t).toISOString() : new Date().toISOString(),
  });
  save('history');
  res.json({ ok: true });
});
app.delete('/api/history', (req, res) => {
  const o = owner(req); if (o) save('history', load('history', []).filter(h => h.owner !== o));
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`AirGuard AI server running → http://localhost:${PORT}`));
