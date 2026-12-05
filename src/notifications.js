// Push + in-app notification service: only what a person did (follows, messages, comments). The old GameTok
// marketing pushes (daily come-back, rewards, streaks, trending, new games, 'someone played your game') were removed
// 2026-12-03.
// Everything routes through notifyUser so we can cap, dedupe, and avoid blast storms.
import { Expo } from 'expo-server-sdk';
import pool from './db.js';
import * as db from './db.js';

const expo = new Expo();

const DEFAULT_DAILY_LIMIT = Number(process.env.NOTIFICATION_DAILY_LIMIT || 8);
const DEFAULT_MIN_GAP_MINUTES = Number(process.env.NOTIFICATION_MIN_GAP_MINUTES || 10);

const RULES = {
  // Direct messages are transactional, not marketing. They must never be
  // suppressed by the min-gap / daily-limit governor — otherwise a recipient
  // silently stops getting texts once any other push fired in the last minute
  // or they cross the daily cap. priority:'high' skips the min-gap check and
  // dailyLimit:0 disables the daily cap; a 1-minute dedupe still collapses
  // duplicate fires (e.g. optimistic + server echo) for the same sender.
  message: { dailyLimit: 0, minGapMinutes: 0, cooldownMinutes: 1, priority: 'high' },
  // Follows are near-transactional too — people expect to hear about a new
  // follower. Skip min-gap, keep a generous daily cap + per-follower dedupe.
  follow: { dailyLimit: 40, minGapMinutes: 0, cooldownMinutes: 60, priority: 'high' },
};

function compactName(user) {
  return user?.displayName || user?.username || 'Someone';
}

function mergeRules(action, overrides = {}) {
  return {
    dailyLimit: DEFAULT_DAILY_LIMIT,
    minGapMinutes: DEFAULT_MIN_GAP_MINUTES,
    cooldownMinutes: 60,
    priority: 'normal',
    inApp: true,
    ...RULES[action],
    ...overrides,
  };
}

async function getNotificationDecision(userId, dedupeKey, rules) {
  if (rules.bypassThrottle) return { ok: true };

  const dailyLimit = Number(rules.dailyLimit ?? DEFAULT_DAILY_LIMIT);
  const minGapMinutes = Number(rules.minGapMinutes ?? DEFAULT_MIN_GAP_MINUTES);
  const cooldownMinutes = Number(rules.cooldownMinutes ?? 60);

  if (dedupeKey && cooldownMinutes > 0) {
    const recentSame = await pool.query(
      `SELECT id FROM notification_events
       WHERE user_id = $1
         AND dedupe_key = $2
         AND created_at > NOW() - ($3::text || ' minutes')::interval
       LIMIT 1`,
      [userId, dedupeKey, cooldownMinutes],
    );
    if (recentSame.rows.length > 0) return { ok: false, reason: 'dedupe_cooldown' };
  }

  if (minGapMinutes > 0 && rules.priority !== 'high') {
    const recentAny = await pool.query(
      `SELECT id FROM notification_events
       WHERE user_id = $1
         AND push_sent_at IS NOT NULL
         AND push_sent_at > NOW() - ($2::text || ' minutes')::interval
       LIMIT 1`,
      [userId, minGapMinutes],
    );
    if (recentAny.rows.length > 0) return { ok: false, reason: 'min_gap' };
  }

  if (dailyLimit > 0) {
    const today = await pool.query(
      `SELECT COUNT(*)::int AS count FROM notification_events
       WHERE user_id = $1
         AND push_sent_at IS NOT NULL
         AND push_sent_at > NOW() - INTERVAL '24 hours'`,
      [userId],
    );
    if (Number(today.rows[0]?.count || 0) >= dailyLimit) return { ok: false, reason: 'daily_limit' };
  }

  return { ok: true };
}

async function insertNotificationEvent(userId, payload, pushSentAt = null) {
  await pool.query(
    `INSERT INTO notification_events
       (user_id, actor_user_id, game_id, type, action, title, body, data, dedupe_key, push_sent_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
    [
      userId,
      payload.actorUserId || null,
      payload.gameId || null,
      payload.type || 'system',
      payload.action || 'notification',
      payload.title,
      payload.body,
      JSON.stringify(payload.data || {}),
      payload.dedupeKey || null,
      pushSentAt,
    ],
  );
}

async function sendExpoPushToUsers(userIds, title, body, data = {}) {
  const tokens = await db.getPushTokens(userIds);
  if (!tokens || tokens.length === 0) {
    console.log('[Notifications] No push tokens found for users:', userIds);
    return [];
  }

  const messages = tokens
    .filter((token) => Expo.isExpoPushToken(token))
    .map((token) => ({
      to: token,
      sound: 'default',
      title,
      body,
      data,
      badge: 1,
      channelId: 'default',
    }));

  if (messages.length === 0) {
    console.log('[Notifications] No valid Expo push tokens');
    return [];
  }

  const tickets = [];
  for (const chunk of expo.chunkPushNotifications(messages)) {
    try {
      const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
      tickets.push(...ticketChunk);
    } catch (error) {
      console.error('[Notifications] Error sending chunk:', error);
    }
  }

  console.log('[Notifications] Sent:', tickets.length, 'push tickets');
  return tickets;
}

async function sendPushToTokenOrUser({ userId, pushToken, title, body, data = {} }) {
  const tokens = new Set();
  if (pushToken && Expo.isExpoPushToken(pushToken)) {
    tokens.add(pushToken);
  }
  if (userId) {
    try {
      const userTokens = await db.getPushTokens([userId]);
      if (Array.isArray(userTokens)) {
        for (const t of userTokens) {
          if (Expo.isExpoPushToken(t)) tokens.add(t);
        }
      }
    } catch (e) {
      console.warn('[Notifications] Failed to fetch user tokens:', e.message);
    }
  }

  const tokenList = Array.from(tokens);
  if (tokenList.length === 0) {
    console.log('[Notifications] No valid Expo tokens to send to');
    return [];
  }

  const messages = tokenList.map((token) => ({
    to: token,
    sound: 'default',
    title,
    body,
    data,
    badge: 1,
    channelId: 'default',
  }));

  const tickets = [];
  for (const chunk of expo.chunkPushNotifications(messages)) {
    try {
      const ticketChunk = await expo.sendPushNotificationsAsync(chunk);
      tickets.push(...ticketChunk);
    } catch (error) {
      console.error('[Notifications] Error sending push chunk:', error);
    }
  }

  console.log(`[Notifications] Sent ${tickets.length} push notification(s) for "${title}"`);
  return tickets;
}

async function notifyUser(userId, payload, ruleOverrides = {}) {
  if (!userId || !payload?.title || !payload?.body) return { sent: false, reason: 'invalid_payload' };

  const rules = mergeRules(payload.action, ruleOverrides);
  const decision = await getNotificationDecision(userId, payload.dedupeKey, rules);
  if (!decision.ok) {
    if (rules.inApp === true && ruleOverrides.persistWhenThrottled === true) {
      await insertNotificationEvent(userId, payload, null);
    }
    console.log('[Notifications] Throttled:', { userId, action: payload.action, reason: decision.reason });
    return { sent: false, reason: decision.reason };
  }

  let tickets = [];
  try {
    tickets = await sendExpoPushToUsers([userId], payload.title, payload.body, payload.data || {});
  } finally {
    if (rules.inApp !== false) {
      await insertNotificationEvent(userId, payload, tickets.length > 0 ? new Date() : null);
    }
  }

  return { sent: tickets.length > 0, tickets };
}

// Kept for old callers, but now protected by the same governor.
async function sendPushNotification(userIds, title, body, data = {}, options = {}) {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  const results = [];
  for (const userId of ids) {
    const action = options.action || data.action || data.type || 'notification';
    results.push(await notifyUser(userId, {
      type: data.type || options.type || 'system',
      action,
      title,
      body,
      data,
      dedupeKey: options.dedupeKey || `${action}:${JSON.stringify(data).slice(0, 160)}`,
      actorUserId: options.actorUserId || data.userId || null,
      gameId: options.gameId || data.gameId || null,
    }, options));
  }
  return results;
}

async function notifyFollow(followerId, followedUserId) {
  try {
    const follower = await db.getUserById(followerId);
    if (!follower || followerId === followedUserId) return;

    // Pixil has friends, not followers: a one-way follow is a friend request; following back accepts it
    const back = await pool.query('SELECT 1 FROM followers WHERE follower_id = $1 AND following_id = $2', [followedUserId, followerId]);
    await notifyUser(followedUserId, {
      type: 'social',
      action: 'follow',
      title: compactName(follower),
      body: back.rows.length ? 'accepted your friend request' : 'sent you a friend request',
      actorUserId: followerId,
      data: { type: 'social', action: 'follow', userId: followerId },
      dedupeKey: `follow:${followerId}:${followedUserId}`,
    });
  } catch (error) {
    console.error('[Notifications] Follow notification error:', error);
  }
}

async function notifyMessage(senderId, recipientId, messagePreview) {
  try {
    const sender = await db.getUserById(senderId);
    if (!sender || senderId === recipientId) return;

    await notifyUser(recipientId, {
      type: 'message',
      action: 'message',
      title: compactName(sender),
      body: String(messagePreview || '').slice(0, 100),
      actorUserId: senderId,
      data: { type: 'message', userId: senderId, avatar: sender.avatar },
      dedupeKey: `message:${senderId}:${recipientId}`,
    });
  } catch (error) {
    console.error('[Notifications] Message notification error:', error);
  }
}

export {
  sendPushToTokenOrUser,
  sendPushNotification,
  notifyUser,
  notifyFollow,
  notifyMessage,
};
