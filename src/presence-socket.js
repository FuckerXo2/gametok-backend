/**
 * Realtime presence module.
 *
 * Tracks userId → { status, lastBeat, socketId } in memory.
 * Statuses: 'online' | 'in-game' | 'idle' | 'offline'. In a game, also which one: gameId (the Games screen shows it).
 *
 * Wire-up:
 *   import { initializePresenceSocket, presenceRouter } from './presence-socket.js';
 *   initializePresenceSocket(httpServer);
 *   app.use('/api/presence', presenceRouter);
 *
 * Client (Socket.IO):
 *   const sock = io(`${SOCKET_URL}/presence`, { auth: { userId } });
 *   sock.emit('presence:set', { status: 'in-game' });   // change status
 *   sock.emit('presence:beat');                         // heartbeat (every 25s)
 *   sock.on('presence:update', ({ userId, status }) => {...}); // friend status change
 *
 * Statuses time-out:
 *   - online → idle if no beat for 60s
 *   - idle → offline if no beat for 120s (we just remove the entry)
 */

import { Server } from 'socket.io';
import express from 'express';
import pool from './db.js';

const HEARTBEAT_GRACE_MS = 60_000;       // mark idle after 60s of no beat
const OFFLINE_GRACE_MS = 120_000;         // remove from online list after 120s

let io = null;

// When each player was last on, and the last game they were in (the Games screen: "tobi was in No Rules FC · 2h ago").
// Written when they go offline and when they enter a game; kept in the database (the live map is lost on redeploy).
pool.query(`CREATE TABLE IF NOT EXISTS presence_last (
  user_id UUID PRIMARY KEY, last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_game VARCHAR(80))`).catch((e) => console.error('[Presence] table:', e.message));
function remember(userId, gameId) {
  pool.query(`INSERT INTO presence_last (user_id, last_seen, last_game) VALUES ($1, NOW(), $2)
    ON CONFLICT (user_id) DO UPDATE SET last_seen = NOW(), last_game = COALESCE($2, presence_last.last_game)`, [userId, gameId || null])
    .catch(() => {});   // (not a real user id: nothing to remember)
}

// userId -> { status, lastBeat, socketId, prevStatus }
const presence = new Map();

// userId -> Set<userId> follower cache (refreshed lazily)
const followersCache = new Map();
const FOLLOWERS_TTL_MS = 30_000;
const followersFetchedAt = new Map();

async function getFollowersOf(userId) {
    const fetchedAt = followersFetchedAt.get(userId) || 0;
    if (Date.now() - fetchedAt < FOLLOWERS_TTL_MS && followersCache.has(userId)) {
        return followersCache.get(userId);
    }
    try {
        const res = await pool.query(
            'SELECT follower_id FROM followers WHERE following_id = $1',
            [userId]
        );
        const ids = new Set(res.rows.map((r) => r.follower_id));
        followersCache.set(userId, ids);
        followersFetchedAt.set(userId, Date.now());
        return ids;
    } catch {
        return new Set();
    }
}

async function broadcastPresence(userId, status, gameId = null) {
    if (!io) return;
    const followers = await getFollowersOf(userId);
    for (const followerId of followers) {
        const entry = presence.get(followerId);
        if (entry?.socketId) {
            io.to(entry.socketId).emit('presence:update', { userId, status, gameId });
        }
    }
    // Also emit to the user themselves (so other devices/tabs sync)
    const self = presence.get(userId);
    if (self?.socketId) {
        io.to(self.socketId).emit('presence:update', { userId, status, gameId });
    }
}

function setStatus(userId, status, socketId, gameId = null) {
    const prev = presence.get(userId);
    const now = Date.now();
    if (status !== 'in-game') gameId = null;
    else if (gameId === null) gameId = prev?.gameId ?? null;   // (an idle -> in-game bounce keeps the game)
    presence.set(userId, {
        status,
        gameId,
        lastBeat: now,
        socketId: socketId || prev?.socketId || null,
        prevStatus: prev?.status,
    });
    if (gameId && prev?.gameId !== gameId) remember(userId, gameId);
    if (!prev || prev.status !== status || prev.gameId !== gameId) {
        broadcastPresence(userId, status, gameId).catch(() => {});
    }
}

function dropUser(userId) {
    remember(userId, presence.get(userId)?.gameId);
    presence.delete(userId);
    broadcastPresence(userId, 'offline').catch(() => {});
}

// Sweep: demote stale entries
setInterval(() => {
    const now = Date.now();
    for (const [userId, entry] of presence.entries()) {
        const age = now - entry.lastBeat;
        if (entry.status !== 'idle' && age > HEARTBEAT_GRACE_MS && age <= OFFLINE_GRACE_MS) {
            setStatus(userId, 'idle', entry.socketId);
        } else if (age > OFFLINE_GRACE_MS) {
            dropUser(userId);
        }
    }
}, 15_000);

export function initializePresenceSocket(httpServer) {
    io = new Server(httpServer, {
        cors: { origin: '*', methods: ['GET', 'POST'] },
        path: '/presence',
        transports: ['websocket', 'polling'],
    });

    io.on('connection', (socket) => {
        const userId = socket.handshake.auth?.userId;
        if (!userId) {
            socket.disconnect(true);
            return;
        }

        setStatus(userId, 'online', socket.id);
        remember(userId, null);   // last seen = now (the Friends screen's "On Pixil now" reads this across both regions)

        socket.on('presence:set', ({ status, gameId }) => {
            const allowed = ['online', 'in-game', 'idle'];
            const next = allowed.includes(status) ? status : 'online';
            setStatus(userId, next, socket.id, typeof gameId === 'string' ? gameId.slice(0, 80) : null);
        });

        socket.on('presence:beat', () => {
            const entry = presence.get(userId);
            if (entry) {
                entry.lastBeat = Date.now();
                if (entry.status === 'idle') {
                    setStatus(userId, 'online', socket.id);
                }
            } else {
                setStatus(userId, 'online', socket.id);
            }
        });

        socket.on('disconnect', () => {
            const entry = presence.get(userId);
            if (entry?.socketId === socket.id) {
                dropUser(userId);
            }
        });
    });

    console.log('[Presence] Socket.IO listening on path=/presence');
    return io;
}

// --- REST router ------------------------------------------------------------

export const presenceRouter = express.Router();

presenceRouter.get('/', async (req, res) => {
    const userIdsParam = String(req.query.userIds || '').trim();
    if (!userIdsParam) {
        return res.json({ online: presence.size, statuses: {} });
    }
    const ids = userIdsParam.split(',').map((s) => s.trim()).filter(Boolean);
    const statuses = {}, games = {}, last = {};
    for (const id of ids) {
        statuses[id] = presence.get(id)?.status || 'offline';
        if (presence.get(id)?.gameId) games[id] = presence.get(id).gameId;
    }
    // the offline ones: when they were last on, and in what
    const off = ids.filter((id) => statuses[id] === 'offline' && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 200);
    if (off.length) {
        try {
            const r = await pool.query('SELECT user_id, last_seen, last_game FROM presence_last WHERE user_id = ANY($1::uuid[])', [off]);
            for (const row of r.rows) last[row.user_id] = { at: row.last_seen, gameId: row.last_game };
        } catch { /* no history: just offline */ }
    }
    res.json({ statuses, games, last });
});

presenceRouter.get('/online', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const out = [];
    for (const [userId, entry] of presence.entries()) {
        if (out.length >= limit) break;
        out.push({ userId, status: entry.status });
    }
    res.json({ count: presence.size, users: out });
});

presenceRouter.get('/:userId', (req, res) => {
    const status = presence.get(req.params.userId)?.status || 'offline';
    res.json({ userId: req.params.userId, status });
});

// For the admin dashboard: how many are connected (to this server instance), by status and by game.
export function getPresenceSummary() {
    const byStatus = {}, byGame = {};
    for (const entry of presence.values()) {
        byStatus[entry.status] = (byStatus[entry.status] || 0) + 1;
        if (entry.gameId) byGame[entry.gameId] = (byGame[entry.gameId] || 0) + 1;
    }
    return { connected: presence.size, byStatus, byGame };
}

// one player's live status on this server instance (null = not connected here)
export function getLivePresence(userId) {
    const e = presence.get(userId);
    return e ? { status: e.status, gameId: e.gameId || null } : null;
}

// everyone connected to this server instance
export function getLiveUserIds() {
    return [...presence.keys()];
}

export function getPresenceSnapshot() {
    const out = {};
    for (const [userId, entry] of presence.entries()) {
        out[userId] = entry.status;
    }
    return out;
}
