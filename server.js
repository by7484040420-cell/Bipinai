// BIPIN AI — Phase 1: Jobs & Admit Card System
// Sirf Node.js built-in modules — koi npm install nahi chahiye

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'database.json');

function loadDB() {
  if (!fs.existsSync(DB_FILE)) return { users: {}, sessions: {}, jobs: {}, admitCards: {}, savedJobs: {} };
  const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  db.jobs = db.jobs || {};
  db.admitCards = db.admitCards || {};
  db.savedJobs = db.savedJobs || {};
  return db;
}
function saveDB(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}
function verifyPassword(password, salt, hash) { return crypto.scryptSync(password, salt, 64).toString('hex') === hash; }
function makeToken() { return crypto.randomBytes(24).toString('hex'); }

function sendJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); } });
  });
}
function getUserFromToken(db, req) {
  const auth = req.headers['authorization'];
  if (!auth) return null;
  return db.sessions[auth.replace('Bearer ', '')] || null;
}

// ---------- SEED DATA: Kuch real-jaisi jobs/admit cards taaki app khaali na dikhe ----------
function seedIfEmpty(db) {
  if (Object.keys(db.jobs).length > 0) return;
  const seedJobs = [
    { title: 'Railway Group D 2026', org: 'RRB', lastDate: '2026-08-15', category: 'Railway', link: 'https://rrbcdg.gov.in' },
    { title: 'SSC CGL 2026', org: 'SSC', lastDate: '2026-08-01', category: 'SSC', link: 'https://ssc.nic.in' },
    { title: 'IBPS PO Prelims 2026', org: 'IBPS', lastDate: '2026-07-30', category: 'Banking', link: 'https://ibps.in' },
    { title: 'Bihar Police Constable 2026', org: 'BPSSC', lastDate: '2026-08-10', category: 'Police', link: 'https://bihar.gov.in' },
  ];
  seedJobs.forEach(j => {
    const id = 'job_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    db.jobs[id] = { id, ...j, addedAt: Date.now() };
  });
  const seedAdmitCards = [
    { title: 'RRB Group D Admit Card 2026', org: 'RRB', examDate: '2026-09-05', category: 'Railway', link: 'https://rrbcdg.gov.in' },
    { title: 'SSC CGL Tier 1 Admit Card', org: 'SSC', examDate: '2026-08-20', category: 'SSC', link: 'https://ssc.nic.in' },
  ];
  seedAdmitCards.forEach(a => {
    const id = 'admit_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    db.admitCards[id] = { id, ...a, addedAt: Date.now() };
  });
  saveDB(db);
}

// ---------- NOTIFICATIONS: create + fetch ----------
function pushNotification(db, username, notif) {
  db.notifications = db.notifications || {};
  db.notifications[username] = db.notifications[username] || [];
  db.notifications[username].unshift({ id: 'notif_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), read: false, createdAt: Date.now(), ...notif });
  // Zyada purani notifications ka bojh na badhe — max 100 rakhte hain
  if (db.notifications[username].length > 100) db.notifications[username] = db.notifications[username].slice(0, 100);
}

// Reminder cycle: saved jobs ke last-date/admit-card exam-date paas aane par notify karo
// Yeh server ke andar hi har 6 ghante chalta hai (Render pe 24/7 hone ki wajah se)
function runReminderCycle() {
  const db = loadDB();
  const now = Date.now();
  const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;
  Object.keys(db.savedJobs || {}).forEach(username => {
    (db.savedJobs[username] || []).forEach(jobId => {
      const job = db.jobs[jobId];
      if (!job) return;
      const lastDateMs = new Date(job.lastDate).getTime();
      const timeLeft = lastDateMs - now;
      if (timeLeft > 0 && timeLeft <= THREE_DAYS) {
        db.notifications = db.notifications || {};
        const already = (db.notifications[username] || []).some(n => n.refId === job.id && n.type === 'deadline_reminder');
        if (!already) {
          pushNotification(db, username, {
            type: 'deadline_reminder', refId: job.id,
            title: '⏰ Last date paas hai!',
            message: `${job.title} — sirf 3 din baaki hain apply karne ke liye.`
          });
        }
      }
    });
  });
  saveDB(db);
}
setInterval(runReminderCycle, 6 * 60 * 60 * 1000); // har 6 ghante
setTimeout(runReminderCycle, 5000); // server start hote hi ek baar

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;
  if (req.method === 'OPTIONS') return sendJSON(res, 200, {});
  const db = loadDB();
  seedIfEmpty(db);

  try {
    // ---- SIGNUP ----
    if (pathname === '/api/signup' && req.method === 'POST') {
      const { username, password } = await readBody(req);
      if (!username || !password || username.trim().length < 3 || password.length < 4) {
        return sendJSON(res, 400, { error: 'Username 3+ characters, password 4+ characters chahiye' });
      }
      const uname = username.trim().toLowerCase();
      if (db.users[uname]) return sendJSON(res, 400, { error: 'Username pehle se hai' });
      const { salt, hash } = hashPassword(password);
      db.users[uname] = { username: username.trim(), salt, hash, createdAt: Date.now() };
      const token = makeToken();
      db.sessions[token] = uname;
      saveDB(db);
      return sendJSON(res, 200, { token, username: username.trim() });
    }

    // ---- LOGIN ----
    if (pathname === '/api/login' && req.method === 'POST') {
      const { username, password } = await readBody(req);
      const uname = (username || '').trim().toLowerCase();
      const user = db.users[uname];
      if (!user || !verifyPassword(password, user.salt, user.hash)) return sendJSON(res, 401, { error: 'Galat username ya password' });
      const token = makeToken();
      db.sessions[token] = uname;
      saveDB(db);
      return sendJSON(res, 200, { token, username: user.username });
    }

    // ---- LIST JOBS (with optional category filter) ----
    if (pathname === '/api/jobs' && req.method === 'GET') {
      let items = Object.values(db.jobs);
      const category = parsed.query.category;
      if (category && category !== 'All') items = items.filter(j => j.category === category);
      items.sort((a, b) => new Date(a.lastDate) - new Date(b.lastDate));
      return sendJSON(res, 200, { jobs: items });
    }

    // ---- LIST ADMIT CARDS ----
    if (pathname === '/api/admit-cards' && req.method === 'GET') {
      let items = Object.values(db.admitCards);
      items.sort((a, b) => new Date(a.examDate) - new Date(b.examDate));
      return sendJSON(res, 200, { admitCards: items });
    }

    // ---- SAVE/BOOKMARK A JOB ----
    if (pathname === '/api/saved-jobs' && req.method === 'POST') {
      const me = getUserFromToken(db, req);
      if (!me) return sendJSON(res, 401, { error: 'Login required' });
      const { jobId } = await readBody(req);
      db.savedJobs[me] = db.savedJobs[me] || [];
      if (!db.savedJobs[me].includes(jobId)) db.savedJobs[me].push(jobId);
      saveDB(db);
      return sendJSON(res, 200, { ok: true });
    }

    // ---- GET MY SAVED JOBS ----
    if (pathname === '/api/saved-jobs' && req.method === 'GET') {
      const me = getUserFromToken(db, req);
      if (!me) return sendJSON(res, 401, { error: 'Login required' });
      const savedIds = db.savedJobs[me] || [];
      const jobs = savedIds.map(id => db.jobs[id]).filter(Boolean);
      return sendJSON(res, 200, { jobs });
    }

    // ---- ADMIN: ADD NEW JOB (manual entry for now — automation aayegi Phase 3+ mein) ----
    if (pathname === '/api/jobs' && req.method === 'POST') {
      const me = getUserFromToken(db, req);
      if (!me) return sendJSON(res, 401, { error: 'Login required' });
      const { title, org, lastDate, category, link } = await readBody(req);
      if (!title || !lastDate) return sendJSON(res, 400, { error: 'Title aur lastDate chahiye' });
      const id = 'job_' + Date.now();
      db.jobs[id] = { id, title, org: org || '', lastDate, category: category || 'Other', link: link || '', addedAt: Date.now() };

      // Naya job add hote hi, jin users ne is category mein pehle koi job save kiya tha, unhe notify karo
      Object.keys(db.savedJobs || {}).forEach(userKey => {
        const hasInterestInCategory = (db.savedJobs[userKey] || []).some(savedId => db.jobs[savedId] && db.jobs[savedId].category === db.jobs[id].category);
        if (hasInterestInCategory) {
          pushNotification(db, db.users[userKey].username, {
            type: 'new_job', refId: id,
            title: '🆕 Nayi Job Aayi!',
            message: `${db.jobs[id].title} — ${db.jobs[id].category} category mein.`
          });
        }
      });

      saveDB(db);
      return sendJSON(res, 200, { job: db.jobs[id] });
    }

    // ---- GET MY NOTIFICATIONS ----
    if (pathname === '/api/notifications' && req.method === 'GET') {
      const me = getUserFromToken(db, req);
      if (!me) return sendJSON(res, 401, { error: 'Login required' });
      const uname = db.users[me].username;
      const list = (db.notifications && db.notifications[uname]) || [];
      const unreadCount = list.filter(n => !n.read).length;
      return sendJSON(res, 200, { notifications: list, unreadCount });
    }

    // ---- MARK NOTIFICATIONS AS READ ----
    if (pathname === '/api/notifications/read' && req.method === 'POST') {
      const me = getUserFromToken(db, req);
      if (!me) return sendJSON(res, 401, { error: 'Login required' });
      const uname = db.users[me].username;
      db.notifications = db.notifications || {};
      (db.notifications[uname] || []).forEach(n => n.read = true);
      saveDB(db);
      return sendJSON(res, 200, { ok: true });
    }

    // ---- Serve frontend ----
    if (pathname === '/' || pathname === '/index.html') {
      const filePath = path.join(__dirname, 'public', 'index.html');
      if (fs.existsSync(filePath)) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(fs.readFileSync(filePath));
      }
    }
    sendJSON(res, 404, { error: 'Not found' });
  } catch (e) {
    sendJSON(res, 500, { error: 'Server error: ' + e.message });
  }
});

server.listen(PORT, () => console.log(`BIPIN AI backend chal raha hai: http://localhost:${PORT}`));
