const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_HTML = fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))
  ? path.join(PUBLIC_DIR, 'index.html')
  : path.join(__dirname, 'index.html');

app.use(express.json({ limit: '50mb' }));
app.use(express.static(PUBLIC_DIR));
app.use(express.static(__dirname));

let sseClients = [];
const onlineUsers = new Map();
const pendingLoginRequests = new Map();

function getOnlineIds() {
  const cutoff = Date.now() - 25000;
  const ids = [];
  for (const [uid, ts] of onlineUsers.entries()) {
    if (ts >= cutoff) ids.push(uid);
    else onlineUsers.delete(uid);
  }
  return ids;
}

function isUserAdmin(state, uid) {
  if (!uid) return false;
  if (uid === 'u1') return true;
  if (state && state.userRoles && state.userRoles[uid] === 'admin') return true;
  if (state && Array.isArray(state.customUsers)) {
    const cu = state.customUsers.find(u => u.id === uid);
    if (cu && cu.role === 'admin') return true;
  }
  return false;
}

function defaultChatState() {
  return {
    rooms: [
      { id: 'umumiy', name: '#umumiy', desc: '6-d sinf umumiy ochiq chati', createdBy: 'u1', locked: true },
      { id: 'uyvazifa', name: '#uyvazifa', desc: 'Uy vazifalar va dars masalalari', createdBy: 'u1', locked: false },
      { id: 'dasturlash', name: '#dasturlash', desc: 'IT, algoritmlar va loyihalar', createdBy: 'u1', locked: false },
      { id: 'oyinlar', name: '#oyinlar', desc: 'Shaxmat, o‘yinlar va dam olish', createdBy: 'u1', locked: false }
    ],
    roomMessages: {
      umumiy: [
        {
          id: 'msg_init_1',
          roomId: 'umumiy',
          userId: 'u1',
          senderName: 'Founder (JK)',
          role: 'admin',
          text: 'Assalomu alaykum, 6-d sinf! Alohida real-time chat saytimizga xush kelibsizlar! Bu yerda guruhlarda va 1v1 shaxsiy chatda bemalol yozishishingiz mumkin.',
          ts: Date.now() - 60000,
          time: '08:00',
          reactions: { '❤️': ['u1'], '🔥': [] }
        }
      ],
      uyvazifa: [],
      dasturlash: [],
      oyinlar: []
    },
    dms: {},
    deletedMessageIds: [],
    aiModerationEnabled: true,
    geminiApiKey: '',
    aiLogs: [],
    trustedDevices: {},
    customUsers: [],
    userRoles: {},
    deletedUserIds: [],
    reports: [],
    updatedAt: Date.now()
  };
}

function readState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {
    console.error('readState error:', e.message);
  }
  return defaultChatState();
}

function writeState(data) {
  data.updatedAt = Date.now();
  fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function broadcastEvent(payload) {
  const dataStr = `data: ${JSON.stringify(payload)}\n\n`;
  sseClients = sseClients.filter(res => {
    try {
      res.write(dataStr);
      return true;
    } catch (e) {
      return false;
    }
  });
}

setInterval(() => {
  if (sseClients.length > 0) {
    broadcastEvent({ type: 'presence', onlineIds: getOnlineIds() });
  }
}, 15000);

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders && res.flushHeaders();

  const uid = req.query.userId;
  if (uid) onlineUsers.set(String(uid), Date.now());

  sseClients.push(res);
  res.write(`data: ${JSON.stringify({ type: 'connected', onlineIds: getOnlineIds() })}\n\n`);
  broadcastEvent({ type: 'presence', onlineIds: getOnlineIds() });

  req.on('close', () => {
    sseClients = sseClients.filter(c => c !== res);
  });
});

app.post('/api/presence', (req, res) => {
  const { userId, offline } = req.body || {};
  if (userId) {
    if (offline) onlineUsers.delete(String(userId));
    else onlineUsers.set(String(userId), Date.now());
  }
  const onlineIds = getOnlineIds();
  broadcastEvent({ type: 'presence', onlineIds });
  res.json({ ok: true, onlineIds });
});

app.get('/api/state', (req, res) => {
  const state = readState();
  res.json({ ok: true, state, onlineIds: getOnlineIds() });
});

app.post('/api/room-msg', (req, res) => {
  const { roomId, msg } = req.body || {};
  if (!roomId || !msg || !msg.id) return res.status(400).json({ ok: false, error: 'Invalid payload' });
  const state = readState();
  if (!state.roomMessages) state.roomMessages = {};
  if (!Array.isArray(state.roomMessages[roomId])) state.roomMessages[roomId] = [];
  if (!state.roomMessages[roomId].some(m => m.id === msg.id)) {
    state.roomMessages[roomId].push(msg);
  }
  writeState(state);
  broadcastEvent({ type: 'room-msg', roomId, msg });
  res.json({ ok: true });
});

app.post('/api/dm', (req, res) => {
  const { dmKey, msg } = req.body || {};
  if (!dmKey || !msg || !msg.id) return res.status(400).json({ ok: false, error: 'Invalid payload' });
  const state = readState();
  if (!state.dms) state.dms = {};
  if (!Array.isArray(state.dms[dmKey])) state.dms[dmKey] = [];
  if (!state.dms[dmKey].some(m => m.id === msg.id)) {
    state.dms[dmKey].push(msg);
  }
  writeState(state);
  broadcastEvent({ type: 'dm', dmKey, msg });
  res.json({ ok: true });
});

app.post('/api/react', (req, res) => {
  const { targetType, targetKey, msgId, emoji, userId } = req.body || {};
  if (!targetType || !targetKey || !msgId || !emoji || !userId) {
    return res.status(400).json({ ok: false });
  }
  const state = readState();
  const list = targetType === 'room'
    ? (state.roomMessages && state.roomMessages[targetKey])
    : (state.dms && state.dms[targetKey]);
  if (Array.isArray(list)) {
    const msg = list.find(m => m.id === msgId);
    if (msg) {
      if (!msg.reactions) msg.reactions = {};
      if (!Array.isArray(msg.reactions[emoji])) msg.reactions[emoji] = [];
      const idx = msg.reactions[emoji].indexOf(userId);
      if (idx >= 0) msg.reactions[emoji].splice(idx, 1);
      else msg.reactions[emoji].push(userId);
      writeState(state);
      broadcastEvent({ type: 'react', targetType, targetKey, msgId, reactions: msg.reactions });
    }
  }
  res.json({ ok: true });
});

app.post('/api/create-room', (req, res) => {
  const { room, userId } = req.body || {};
  if (userId !== 'u1') return res.status(403).json({ ok: false, error: 'Faqat Founder guruh ocha oladi' });
  if (!room || !room.id || !room.name) return res.status(400).json({ ok: false });
  const state = readState();
  if (!Array.isArray(state.rooms)) state.rooms = [];
  if (!state.rooms.some(r => r.id === room.id)) {
    const cleanRoom = {
      ...room,
      isPrivate: !!room.isPrivate,
      members: room.isPrivate ? Array.from(new Set(['u1', ...(Array.isArray(room.members) ? room.members : [])])) : []
    };
    state.rooms.push(cleanRoom);
    if (!state.roomMessages) state.roomMessages = {};
    if (!state.roomMessages[cleanRoom.id]) state.roomMessages[cleanRoom.id] = [];
    writeState(state);
    broadcastEvent({ type: 'room-created', room: cleanRoom });
  }
  res.json({ ok: true });
});

app.post('/api/update-room-members', (req, res) => {
  const { roomId, isPrivate, members, userId } = req.body || {};
  if (userId !== 'u1') return res.status(403).json({ ok: false, error: 'Faqat Founder guruh a’zolarini boshqaradi' });
  const state = readState();
  const room = (state.rooms || []).find(r => r.id === roomId);
  if (!room) return res.status(404).json({ ok: false });
  room.isPrivate = !!isPrivate;
  room.members = room.isPrivate ? Array.from(new Set(['u1', ...(Array.isArray(members) ? members : [])])) : [];
  writeState(state);
  broadcastEvent({ type: 'room-updated', room });
  res.json({ ok: true, room });
});

app.post('/api/report', (req, res) => {
  const { report } = req.body || {};
  if (!report || !report.id || !report.reason) return res.status(400).json({ ok: false });
  const state = readState();
  if (!Array.isArray(state.reports)) state.reports = [];
  state.reports.unshift(report);
  if (state.reports.length > 150) state.reports = state.reports.slice(0, 150);
  writeState(state);
  broadcastEvent({ type: 'new-report', report });
  res.json({ ok: true });
});

app.post('/api/report-resolve', (req, res) => {
  const { reportId, userId } = req.body || {};
  const state = readState();
  if (!isUserAdmin(state, userId)) return res.status(403).json({ ok: false });
  if (!Array.isArray(state.reports)) state.reports = [];
  const rep = state.reports.find(r => r.id === reportId);
  if (rep) {
    rep.status = 'resolved';
    writeState(state);
    broadcastEvent({ type: 'report-resolved', reportId });
  }
  res.json({ ok: true });
});

app.post('/api/delete-msg', (req, res) => {
  const { targetType, targetKey, msgId, userId, aiModerated } = req.body || {};
  const stDel = readState();
  if (!aiModerated && !isUserAdmin(stDel, userId)) return res.status(403).json({ ok: false, error: 'Faqat Admin xabar o‘chirishi mumkin' });
  if (!targetType || !targetKey || !msgId) return res.status(400).json({ ok: false });
  const state = readState();
  if (targetType === 'room' && state.roomMessages && Array.isArray(state.roomMessages[targetKey])) {
    state.roomMessages[targetKey] = state.roomMessages[targetKey].filter(m => m.id !== msgId);
  } else if (targetType === 'dm' && state.dms && Array.isArray(state.dms[targetKey])) {
    state.dms[targetKey] = state.dms[targetKey].filter(m => m.id !== msgId);
  }
  if (!Array.isArray(state.deletedMessageIds)) state.deletedMessageIds = [];
  if (!state.deletedMessageIds.includes(msgId)) state.deletedMessageIds.push(msgId);
  writeState(state);
  broadcastEvent({ type: 'delete-msg', targetType, targetKey, msgId });
  res.json({ ok: true });
});

app.post('/api/clear-room', (req, res) => {
  const { targetType, targetKey, userId } = req.body || {};
  if (userId !== 'u1') return res.status(403).json({ ok: false, error: 'Faqat Founder xonani tozalashi mumkin' });
  if (!targetType || !targetKey) return res.status(400).json({ ok: false });
  const state = readState();
  if (targetType === 'room' && state.roomMessages) {
    state.roomMessages[targetKey] = [];
  } else if (targetType === 'dm' && state.dms) {
    state.dms[targetKey] = [];
  }
  writeState(state);
  broadcastEvent({ type: 'clear-room', targetType, targetKey });
  res.json({ ok: true });
});

app.post('/api/login-request', (req, res) => {
  const { userId, deviceId, deviceLabel, isAdmin } = req.body || {};
  if (!userId || !deviceId) return res.status(400).json({ ok: false });
  const stCheck = readState();
  if (isAdmin || isUserAdmin(stCheck, userId)) {
    return res.json({ ok: true, status: 'approved' });
  }
  const state = readState();
  if (!state.trustedDevices) state.trustedDevices = {};
  const list = Array.isArray(state.trustedDevices[userId]) ? state.trustedDevices[userId] : [];
  if (list.length === 0 || list.includes(deviceId)) {
    if (!list.includes(deviceId)) {
      state.trustedDevices[userId] = [deviceId];
      writeState(state);
    }
    return res.json({ ok: true, status: 'approved' });
  }
  const requestId = 'lreq_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  const reqObj = {
    id: requestId,
    userId,
    deviceId,
    deviceLabel: deviceLabel || 'Boshqa qurilma',
    status: 'pending',
    ts: Date.now()
  };
  pendingLoginRequests.set(requestId, reqObj);
  broadcastEvent({ type: 'login-challenge', request: reqObj });
  res.json({ ok: true, status: 'pending', requestId });
});

app.get('/api/login-status', (req, res) => {
  const { requestId } = req.query || {};
  const r = pendingLoginRequests.get(String(requestId || ''));
  if (!r) return res.json({ ok: false, status: 'expired' });
  res.json({ ok: true, status: r.status });
});

app.post('/api/login-respond', (req, res) => {
  const { requestId, userId, decision } = req.body || {};
  const r = pendingLoginRequests.get(String(requestId || ''));
  if (!r || r.userId !== userId) return res.status(404).json({ ok: false });
  if (decision === 'yes') {
    r.status = 'approved';
    const state = readState();
    if (!state.trustedDevices) state.trustedDevices = {};
    if (!Array.isArray(state.trustedDevices[userId])) state.trustedDevices[userId] = [];
    if (!state.trustedDevices[userId].includes(r.deviceId)) {
      state.trustedDevices[userId].push(r.deviceId);
    }
    writeState(state);
  } else {
    r.status = 'denied';
  }
  broadcastEvent({ type: 'login-decision', requestId: r.id, userId, decision: r.status });
  res.json({ ok: true, status: r.status });
});

app.post('/api/users-manage', (req, res) => {
  const { requesterId, action, user, targetUserId } = req.body || {};
  const state = readState();
  if (!isUserAdmin(state, requesterId)) {
    return res.status(403).json({ ok: false, error: 'Faqat Admin ruxsatiga ega' });
  }
  if (!Array.isArray(state.customUsers)) state.customUsers = [];
  if (!state.userRoles) state.userRoles = {};

  const isFounder = requesterId === 'u1';
  if (action === 'create' && user && user.id && user.login && user.password) {
    const cleanUser = { ...user, role: (isFounder && user.role === 'admin') ? 'admin' : 'student' };
    if (!state.customUsers.some(u => u.id === cleanUser.id || u.login.toLowerCase() === cleanUser.login.toLowerCase())) {
      state.customUsers.push(cleanUser);
      if (cleanUser.role === 'admin') state.userRoles[cleanUser.id] = 'admin';
    }
  } else if (action === 'toggle-role' && targetUserId && targetUserId !== 'u1') {
    if (!isFounder) return res.status(403).json({ ok: false, error: 'Faqat Founder Admin qila oladi' });
    const cu = state.customUsers.find(u => u.id === targetUserId);
    const curRole = state.userRoles[targetUserId] || (cu ? cu.role : 'student');
    const nextRole = curRole === 'admin' ? 'student' : 'admin';
    state.userRoles[targetUserId] = nextRole;
    if (cu) cu.role = nextRole;
  } else if (action === 'delete' && targetUserId && targetUserId !== 'u1') {
    if (!isFounder && isUserAdmin(state, targetUserId)) {
      return res.status(403).json({ ok: false, error: 'Admin boshqa Adminni o‘chira olmaydi' });
    }
    state.customUsers = state.customUsers.filter(u => u.id !== targetUserId);
    delete state.userRoles[targetUserId];
    if (!Array.isArray(state.deletedUserIds)) state.deletedUserIds = [];
    if (!state.deletedUserIds.includes(targetUserId)) state.deletedUserIds.push(targetUserId);
  }

  writeState(state);
  broadcastEvent({
    type: 'users-sync',
    customUsers: state.customUsers,
    userRoles: state.userRoles,
    deletedUserIds: state.deletedUserIds || []
  });
  res.json({ ok: true, customUsers: state.customUsers, userRoles: state.userRoles, deletedUserIds: state.deletedUserIds || [] });
});

app.post('/api/ai-config', (req, res) => {
  const { aiModerationEnabled, geminiApiKey } = req.body || {};
  const state = readState();
  if (typeof aiModerationEnabled === 'boolean') state.aiModerationEnabled = aiModerationEnabled;
  if (typeof geminiApiKey === 'string') state.geminiApiKey = geminiApiKey.trim();
  writeState(state);
  broadcastEvent({
    type: 'ai-config',
    aiModerationEnabled: state.aiModerationEnabled,
    geminiApiKey: state.geminiApiKey
  });
  res.json({ ok: true });
});

app.post('/api/ai-log', (req, res) => {
  const { entry } = req.body || {};
  if (!entry || !entry.id) return res.status(400).json({ ok: false });
  const state = readState();
  if (!Array.isArray(state.aiLogs)) state.aiLogs = [];
  state.aiLogs.unshift(entry);
  if (state.aiLogs.length > 100) state.aiLogs = state.aiLogs.slice(0, 100);
  writeState(state);
  broadcastEvent({ type: 'ai-log', entry });
  res.json({ ok: true });
});

app.post('/api/wipe-all', (req, res) => {
  const { userId } = req.body || {};
  if (userId !== 'u1') return res.status(403).json({ ok: false, error: 'Faqat Founder barcha chatlarni tozalashi mumkin' });
  const fresh = defaultChatState();
  fresh.roomMessages.umumiy = [];
  writeState(fresh);
  broadcastEvent({ type: 'wipe-all', state: fresh });
  res.json({ ok: true });
});

app.get('*', (req, res) => {
  if (fs.existsSync(INDEX_HTML)) return res.sendFile(INDEX_HTML);
  res.status(404).send('index.html not found');
});

app.listen(PORT, () => {
  console.log(`6-d Sinf Chat server running on port ${PORT}`);
});
