require('dotenv').config();
const express = require('express');
const bcrypt  = require('bcryptjs');
const jwt     = require('jsonwebtoken');
const path    = require('path');
const db      = require('./db');

const app        = express();
const PORT       = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'escalize_dev_secret_CHANGE_IN_PROD';
const AI_KEY     = process.env.ANTHROPIC_API_KEY || '';
const AI_MODEL   = 'claude-sonnet-4-5';

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── PONTUAÇÃO ────────────────────────────────────────────────
const calcPoints = (m) => {
  if (!m) return 0;
  const l=m.ligacoes||0, c=m.conexoes||0, d=m.decisores||0;
  const r=m.reunioes||0, f=m.follow_ups||0, dis=m.disparos||0, con=m.contratos||0;
  let s = l*1 + c*2 + d*5 + r*20 + f*2 + dis*1 + con*50;
  if (r>=3) s+=30; if (l>=50) s+=20; if (f>=15) s+=30; if (d>=10) s+=40;
  if (c>0 && d/c>=0.40) s+=50;
  return s;
};

// ── AUTH MIDDLEWARE ──────────────────────────────────────────
const auth = (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Token obrigatório' });
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Token inválido ou expirado' }); }
};

const adminOnly = (req, res, next) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Acesso restrito a admins' });
  next();
};

// ── AUTH ─────────────────────────────────────────────────────
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const u = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get((email||'').toLowerCase().trim());
  if (!u || !bcrypt.compareSync(password||'', u.password))
    return res.status(401).json({ error: 'Email ou senha incorretos' });
  const token = jwt.sign(
    { id:u.id, name:u.name, email:u.email, role:u.role, team:u.team },
    JWT_SECRET, { expiresIn:'7d' }
  );
  res.json({ token, user: { id:u.id, name:u.name, email:u.email, role:u.role, team:u.team } });
});

app.get('/api/me', auth, (req, res) => {
  const u = db.prepare('SELECT id,name,email,role,team FROM users WHERE id=?').get(req.user.id);
  if (!u) return res.status(404).json({ error: 'Usuário não encontrado' });
  res.json(u);
});

app.post('/api/logout', (_req, res) => res.json({ ok: true }));

// ── MÉTRICAS ─────────────────────────────────────────────────
app.get('/api/metrics/today', auth, (req, res) => {
  const today = new Date().toISOString().slice(0,10);
  const m = db.prepare('SELECT * FROM daily_metrics WHERE user_id=? AND date=?').get(req.user.id, today);
  res.json(m || { user_id:req.user.id, date:today, ligacoes:0, conexoes:0, decisores:0,
    reunioes:0, follow_ups:0, disparos:0, contratos:0, notes:'', score:0 });
});

app.post('/api/metrics', auth, (req, res) => {
  const { date, ligacoes=0, conexoes=0, decisores=0, reunioes=0,
          follow_ups=0, disparos=0, contratos=0, notes='' } = req.body;
  const d = date || new Date().toISOString().slice(0,10);
  const score = calcPoints({ ligacoes, conexoes, decisores, reunioes, follow_ups, disparos, contratos });
  db.prepare(`
    INSERT INTO daily_metrics (user_id,date,ligacoes,conexoes,decisores,reunioes,follow_ups,disparos,contratos,notes,score)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(user_id,date) DO UPDATE SET
      ligacoes=excluded.ligacoes, conexoes=excluded.conexoes, decisores=excluded.decisores,
      reunioes=excluded.reunioes, follow_ups=excluded.follow_ups, disparos=excluded.disparos,
      contratos=excluded.contratos, notes=excluded.notes, score=excluded.score,
      updated_at=datetime('now')
  `).run(req.user.id, d, ligacoes, conexoes, decisores, reunioes, follow_ups, disparos, contratos, notes, score);
  res.json({ score });
});

app.get('/api/metrics/history', auth, (req, res) => {
  const days = Math.min(parseInt(req.query.days||30), 90);
  res.json(db.prepare('SELECT * FROM daily_metrics WHERE user_id=? ORDER BY date DESC LIMIT ?').all(req.user.id, days));
});

// ── RANKING ──────────────────────────────────────────────────
const buildRanking = (period) => {
  const now = new Date();
  let filter = '';
  if (period === 'daily') {
    filter = `AND date='${now.toISOString().slice(0,10)}'`;
  } else if (period === 'weekly') {
    const ws = new Date(now); ws.setDate(now.getDate() - now.getDay());
    filter = `AND date>='${ws.toISOString().slice(0,10)}'`;
  } else if (period === 'monthly') {
    filter = `AND date>='${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-01'`;
  }
  const users = db.prepare("SELECT id,name,team FROM users WHERE active=1 AND role='bdr'").all();
  return users.map(u => {
    const m = db.prepare(`
      SELECT COALESCE(SUM(ligacoes),0) as ligacoes, COALESCE(SUM(conexoes),0) as conexoes,
             COALESCE(SUM(decisores),0) as decisores, COALESCE(SUM(reunioes),0) as reunioes,
             COALESCE(SUM(follow_ups),0) as follow_ups, COALESCE(SUM(disparos),0) as disparos,
             COALESCE(SUM(contratos),0) as contratos
      FROM daily_metrics WHERE user_id=? ${filter}
    `).get(u.id);
    return { ...u, ...m, score: calcPoints(m) };
  }).sort((a,b) => b.score - a.score);
};

app.get('/api/ranking/:period', auth, (req, res) => {
  res.json(buildRanking(req.params.period));
});

// ── AI COACH ─────────────────────────────────────────────────
const runCoach = async (userId, userName) => {
  if (!AI_KEY) throw new Error('ANTHROPIC_API_KEY não configurada no servidor');
  const today = new Date().toISOString().slice(0,10);
  const m = db.prepare('SELECT * FROM daily_metrics WHERE user_id=? AND date=?').get(userId, today) || {};
  const hist = db.prepare('SELECT date,ligacoes,reunioes,score FROM daily_metrics WHERE user_id=? ORDER BY date DESC LIMIT 7').all(userId);
  const convCD = m.conexoes > 0 ? ((m.decisores/m.conexoes)*100).toFixed(1) : 'N/A';
  const convDR = m.decisores > 0 ? ((m.reunioes/m.decisores)*100).toFixed(1) : 'N/A';

  const system = `Você é o coach comercial da Escalize, assessoria comercial de elite do Brasil.
METAS DIÁRIAS: Ligações 50-60, Decisores 10, Reuniões 2-3, Follow-ups 15-20, Disparos 40-50.
BENCHMARK: Taxa Conexão→Decisor deve ser 40-45%. Time atual está em 18-24% — MAIOR gargalo.
FRAMEWORKS: Mapeamento de Conexão, Técnica das 3 Frases, Pomodoro 50/10, OAE.
Seja direto e exigente. Aponte O ÚNICO gargalo principal. Termine com EXATAMENTE 3 ações concretas.
Responda em português. Máximo 300 palavras.`;

  const msg = `BDR: ${userName} | Hoje: ${today}
Lig: ${m.ligacoes||0} | Con: ${m.conexoes||0} | Dec: ${m.decisores||0} | Reu: ${m.reunioes||0}
FU: ${m.follow_ups||0} | Dis: ${m.disparos||0} | Contratos: ${m.contratos||0}
Score: ${m.score||0} | C→D: ${convCD}% (meta 40-45%) | D→R: ${convDR}%
Histórico: ${JSON.stringify(hist)}`;

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type':'application/json', 'x-api-key':AI_KEY, 'anthropic-version':'2023-06-01' },
    body: JSON.stringify({ model:AI_MODEL, max_tokens:1024, system, messages:[{ role:'user', content:msg }] })
  });
  const data = await resp.json();
  if (data.error) throw new Error(data.error.message);
  const feedback = data.content[0].text;
  db.prepare('INSERT INTO ai_feedback (user_id,date,feedback) VALUES (?,?,?)').run(userId, today, feedback);
  return feedback;
};

app.post('/api/ai/analyze', auth, async (req, res) => {
  try { res.json({ feedback: await runCoach(req.user.id, req.user.name) }); }
  catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/ai/analyze/:userId', auth, adminOnly, async (req, res) => {
  const u = db.prepare('SELECT name FROM users WHERE id=?').get(req.params.userId);
  if (!u) return res.status(404).json({ error: 'Usuário não encontrado' });
  try { res.json({ feedback: await runCoach(parseInt(req.params.userId), u.name) }); }
  catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/ai/latest', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM ai_feedback WHERE user_id=? ORDER BY created_at DESC LIMIT 1').get(req.user.id) || null);
});

// ── ADMIN ────────────────────────────────────────────────────
app.get('/api/stats/today', auth, adminOnly, (req, res) => {
  const today = new Date().toISOString().slice(0,10);
  res.json(db.prepare(`
    SELECT COUNT(DISTINCT user_id) as bdrs_ativos,
           COALESCE(SUM(reunioes),0) as total_reunioes,
           COALESCE(SUM(contratos),0) as total_contratos,
           COALESCE(SUM(ligacoes),0) as total_ligacoes
    FROM daily_metrics WHERE date=?
  `).get(today));
});

app.get('/api/metrics/all', auth, adminOnly, (req, res) => {
  const today = new Date().toISOString().slice(0,10);
  const users = db.prepare("SELECT id,name,team FROM users WHERE active=1 AND role='bdr'").all();
  const result = users.map(u => {
    const m = db.prepare('SELECT * FROM daily_metrics WHERE user_id=? AND date=?').get(u.id, today)
      || { ligacoes:0, conexoes:0, decisores:0, reunioes:0, follow_ups:0, disparos:0, contratos:0, notes:'', score:0 };
    return { ...u, ...m, score: calcPoints(m) };
  }).sort((a,b) => b.score - a.score);
  res.json(result);
});

app.get('/api/users', auth, adminOnly, (req, res) => {
  res.json(db.prepare('SELECT id,name,email,role,team,active,created_at FROM users ORDER BY created_at').all());
});

app.post('/api/users', auth, adminOnly, (req, res) => {
  const { name, email, password, role='bdr', team='' } = req.body;
  if (!name||!email||!password) return res.status(400).json({ error: 'Campos obrigatórios faltando' });
  try {
    const r = db.prepare('INSERT INTO users (name,email,password,role,team) VALUES (?,?,?,?,?)')
      .run(name, email.toLowerCase().trim(), bcrypt.hashSync(password,10), role, team);
    res.json({ id:r.lastInsertRowid, name, email, role, team, active:1 });
  } catch(e) {
    res.status(400).json({ error: e.message.includes('UNIQUE') ? 'Email já cadastrado' : e.message });
  }
});

app.patch('/api/users/:id', auth, adminOnly, (req, res) => {
  const { active } = req.body;
  db.prepare('UPDATE users SET active=? WHERE id=?').run(active?1:0, req.params.id);
  res.json({ ok: true });
});

app.listen(PORT, () => console.log(`🚀 Escalize BDR Tracker → http://localhost:${PORT}`));
