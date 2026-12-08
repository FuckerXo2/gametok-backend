// The player's 3D avatar on their GameTok account: what they wear (a small record), the items they own,
// and their TokBux. Prices live here, not in the app, and every purchase is checked here.
// The record follows the player into games (it rides in the player session; see /api/games/:id/player-session).
// The 3D side: games/avatar-editor (js/avatar-core.js); the app's item list: gametok/src/avatar/catalog.ts.
//
//   GET  /api/avatar/me                 { avatar, owned, tokbux, prices }
//   PUT  /api/avatar/me   { avatar }    saves what they wear (only free or owned items)
//   GET  /api/avatar/looks, PUT { looks }  their saved looks [{ id, name, look }]
//   POST /api/avatar/buy  { itemId }    spends TokBux on an item
//   PUT  /api/avatar/headshot { png }   the 3D avatar's head (rendered by the app's stage) becomes the profile picture

import { ITEMS, SLOTS, HAIR_COLORS, HAIR_STYLES, COLOURED_HAIR, ALL_HAIR, CHARACTERS, CHARACTER_PRICES, SHOP_CHARACTERS } from './avatar-items.js';
import { renderPictures } from './avatar-pictures.js';
import { HERO_RENAMED, heroId, itemId as renamedItem } from './hero-renames.js';
import { feedFor } from './avatar-feed.js';
import crypto from 'crypto';
import fs from 'fs';
import express from 'express';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import pool from './db.js';

const R2_BUCKET = process.env.R2_BUCKET_NAME || 'gametok-games-assets';
const R2_PUBLIC_URL = (process.env.R2_PUBLIC_URL || `https://pub-${process.env.R2_ACCOUNT_ID}.r2.dev`).replace(/\/$/, '');
const s3 = process.env.R2_ACCOUNT_ID
  ? new S3Client({ region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } })
  : null;

// Like Robux and V-Bucks: everyone starts with none. TokBux are bought.
export const WELCOME_TOKBUX = 0;

// item id -> price in TokBux, from the Shop's list (src/avatar-items.js). Body types and skin tones aren't items:
// everyone has them. Outfits aren't bought themselves: their pieces are.
export const PRICES = {};
for (const i of ITEMS) if (i.kind !== 'outfit') PRICES[i.id] = i.price;
// the new avatar's (v2, Synty Sidekick) items: one per colourway of each piece (sk-<piece>~<colourway>) and per colour of
// each hairstyle (sk-hair-<n>-<Colour>). From games/avatar-editor/tools/sidekick_catalog.py, which writes this copy.
const V2 = JSON.parse(fs.readFileSync(new URL('./avatar-items-v2.json', import.meta.url), 'utf8'));
Object.assign(PRICES, V2.prices);
// the old (v1) clothes, hair and beard: retired 2026-11-25 (every app now draws the Synty avatar); what
// players paid for them was refunded by scripts/refund-v1-avatar-items.mjs --go
const V1_ITEMS_ON_SALE = false;
const V1_ITEM = new Set(ITEMS.filter((i) => ['part', 'hair', 'beard'].includes(i.kind)).map((i) => i.id));
// the same thing under two ids (a character bought here or in its game; a hair from before colours): owning one
// owns the other
const ALIAS = {};
for (const i of ITEMS) if (i.ownedAs) {
  (ALIAS[i.id] ||= []).push(i.ownedAs);
  if (i.kind === 'character') {
    (ALIAS[i.ownedAs] ||= []).push(i.id);
    const m = i.ownedAs.split(':')[1];
    if (m) {
      (ALIAS[`supreme-fight-club:${m}`] ||= []).push(i.id, i.ownedAs);
      (ALIAS[`knockout:${m}`] ||= []).push(i.id, i.ownedAs);
      (ALIAS[i.id] ||= []).push(`supreme-fight-club:${m}`, `knockout:${m}`);
      (ALIAS[i.ownedAs] ||= []).push(`supreme-fight-club:${m}`, `knockout:${m}`);
    }
  }
}
// a hair now sold in its own colours, bought before in some colour: that one owns it
for (const style of Object.keys(COLOURED_HAIR)) for (const i of ITEMS) if (i.kind === 'hair' && i.hair === style)
  ALIAS[i.id].push(...Object.keys(HAIR_COLORS).map((c) => `hair-${style}-${c}`));
// the starter outfits (see profile()): bomber jacket + cargo pants + boots, puffer jacket + joggers + boots
const STARTER_GIFT = ['sk-bomber~olive', 'sk-cargos~khaki', 'sk-boots~brown', 'sk-puffer~red', 'sk-joggers~grey'];
const owns = (owned, id) => owned.includes(id) || (ALIAS[id] || []).some((a) => owned.includes(a));
for (const [style, [, price]] of Object.entries(ALL_HAIR)) PRICES[`hair-${style}`] = price;   // (bought before colours)
// Items that were free once and aren't now: whoever was wearing one keeps it (see profile)
const ONCE_FREE = new Set(['Male_Peasant', 'Male_Ranger'].flatMap((set) => SLOTS.map((k) => `${set}-${k}`)).filter((id) => id in PRICES));

// What games sell, in TokBux, owned on the GameTok account: '<game id>:<item>'. A game shows them and asks the app
// to buy (the player confirms in the app); its server sees what's owned in the player session.
// Prices live HERE: the game's own copy (e.g. No Rules FC's HEROES.price) is only for display.
export const GAME_ITEMS = {
  'no-rules-fc': CHARACTER_PRICES,   // (its heroes are also GameTok characters: src/avatar-items.js)
  // + powers for plain avatars (2026-12-06): bought for good, used only in Supreme Fight Club ('power-<id>', game.js POWERS)
  'supreme-fight-club': { ...CHARACTER_PRICES, 'power-fire': 500, 'power-lightning': 500, 'power-ice': 500, 'power-shadow': 600, 'power-wind': 400 },
  'knockout': { revive: 100, ...CHARACTER_PRICES },
};
for (const [game, items] of Object.entries(GAME_ITEMS))
  for (const [id, p] of Object.entries(items)) PRICES[`${game}:${id}`] = p;

// Hero RENTALS (2026-11-28): heroes are rented for a while, not bought (the user and Amy's call). '<game>:<hero>~<days>d'
// is sold like any game item (so the app's buy popup needs no update), and renting one gives '<game>:<hero>' (and its
// aliases: every game) until it runs out. Renting again adds the time on. Priced by the hero's tier, kept high on
// purpose (the first, cheaper try was turned down). Heroes bought for good before this stay owned.
// (2026-12-05: 30 days dropped, 3 days added; running 30-day rentals keep their time)
export const RENT_DAYS = [1, 3, 7];
export const RENT_PRICES = { 500: [150, 350, 600], 800: [250, 550, 900], 1200: [350, 800, 1300] };
const RENT_ID = /^([a-z0-9-]+):([a-z0-9]+)~(\d+)d$/;
for (const game of Object.keys(GAME_ITEMS))
  for (const [hero, p] of Object.entries(CHARACTER_PRICES))
    RENT_DAYS.forEach((d, i) => { PRICES[`${game}:${hero}~${d}d`] = (RENT_PRICES[p] || RENT_PRICES[800])[i]; });
// the rentals still running: { '<game>:<hero>': expiry ms }
const liveRentals = (r, now = Date.now()) => Object.fromEntries(Object.entries(r || {}).filter(([, t]) => Number(t) > now).map(([k, t]) => [k, Number(t)]));

// Sales: a real price cut for a while. The crossed-out "was" price is the item's normal price (above), and every
// sale ends: a made-up "was" price, or a sale that never ends, is deceptive pricing (FTC / EU rules, Apple review).
// Add one here when asked, e.g. { item: 'no-rules-fc:bulk', off: 30, until: '2026-11-02T00:00:00Z' } (optional from).
const SALES = [];   // none for now: no discounts unless decided
// item id -> { price, was, off, until } for everything on sale right now (prices rounded to 5)
export function activeSales(now = Date.now()) {
  const out = {};
  for (const s of SALES.filter((x) => Date.parse(x.until) > now && !(x.from && Date.parse(x.from) > now))) {
    const was = PRICES[s.item];
    if (!was || out[s.item]) continue;
    out[s.item] = { price: Math.round(was * (100 - s.off) / 500) * 5, was, off: s.off, until: s.until };
  }
  return out;
}
// what an item costs right now: the sale price while one runs
const pricesNow = (sales = activeSales()) => ({ ...PRICES, ...Object.fromEntries(Object.entries(sales).map(([id, x]) => [id, x.price])) });

// What one game has on sale now (ids without the game prefix): for the player session, signed in or not
export const gameSales = (gameId) => Object.fromEntries(Object.entries(activeSales())
  .filter(([id]) => id.startsWith(`${gameId}:`)).map(([id, x]) => [id.slice(gameId.length + 1), x]));

// What a player owns in one game (ids without the game prefix), and their TokBux: for the player session.
export async function gameEntitlements(userId, gameId) {
  const r = await pool.query('SELECT owned, tokbux, rentals FROM avatar_profiles WHERE user_id = $1', [userId]);
  const p = r.rows[0] || { owned: [], tokbux: WELCOME_TOKBUX };
  const all = [...new Set(p.owned.flatMap((id) => [id, ...(ALIAS[id] || [])]))];   // (a character bought in the GameTok store)
  // rented heroes count as owned while the rental runs (in every game: aliases); rentals = when each runs out
  const rentals = {};
  for (const [id, t] of Object.entries(liveRentals(p.rentals)))
    for (const a of [id, ...(ALIAS[id] || [])]) if (a.startsWith(`${gameId}:`) && !all.includes(a)) rentals[a.slice(gameId.length + 1)] = Math.max(t, rentals[a.slice(gameId.length + 1)] || 0);
  // clothes: the Pixil avatar items they own (sk-…), so a game's wardrobe can offer them (No Rules FC, 2026-11-27)
  return { owned: [...all.filter((id) => id.startsWith(`${gameId}:`)).map((id) => id.slice(gameId.length + 1)), ...Object.keys(rentals)], rentals,
    clothes: all.filter((id) => id.startsWith('sk-')), tokbux: p.tokbux, sales: gameSales(gameId) };
}

const HEX = /^#[0-9a-f]{6}$/i;
// a hair colour from before they were fixed (any colour went): the nearest one sold now
function nearestHair(hex) {
  if (!HEX.test(hex)) return HAIR_COLORS.Brown;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = rgb(hex);
  const d = (h) => { const [R, G, B] = rgb(h); return (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2; };
  return Object.values(HAIR_COLORS).reduce((best, h) => (d(h) < d(best) ? h : best));
}
// Checked field by field, so nothing else rides along (same rules as games/street-5s/server cleanAvatar).
export function cleanAvatar(v, nested = false) {
  if (!v || typeof v !== 'object') return null;
  const out = {
    body: v.body === 'Female' ? 'Female' : 'Male', skin: Math.max(0, Math.min(5, v.skin | 0)), face: Math.max(0, Math.min(5, v.face | 0)), beard: !!v.beard, fit: v.fit !== false,
    hair: typeof v.hair === 'string' && v.hair in ALL_HAIR ? v.hair : null,
    character: typeof v.character === 'string' && (heroId(v.character) in CHARACTERS || v.character in SHOP_CHARACTERS) ? heroId(v.character) : null,   // worn instead of the avatar
    hairColor: nearestHair(v.hairColor), parts: {}, colors: {},
  };
  // body size (Me > Body Shape): 1 is the default; only stored when set
  const size = (x, lo, hi) => Math.round(Math.max(lo, Math.min(hi, x)) * 100) / 100;
  if (Number.isFinite(v.height)) out.height = size(v.height, 0.9, 1.1);
  if (Number.isFinite(v.width)) out.width = size(v.width, 0.9, 1.1);
  if (Number.isFinite(v.head)) out.head = size(v.head, 0.9, 1.15);
  // the Body Type triangle: across (-1 curvy .. 1 broad) and down (0..1, a smaller build)
  if (Number.isFinite(v.shapeX)) out.shapeX = size(v.shapeX, -1, 1);
  if (Number.isFinite(v.compact)) out.compact = size(v.compact, 0, 1);
  for (const k of SLOTS) {
    const set = v.parts?.[k];
    out.parts[k] = typeof set === 'string' && `${set}-${k}` in PRICES ? set : null;
    out.colors[k] = HEX.test(v.colors?.[k]) ? v.colors[k] : '#ffffff';
  }
  // v2 (Synty Sidekick) choices beside the v1 record (gametok src/avatar/v2.ts): face parts by number, what's worn by
  // catalog id, item colours. Checked field by field like the rest.
  if (v.sk && typeof v.sk === 'object') {
    const n = (x, lo, hi) => (Number.isInteger(x) && x >= lo && x <= hi ? x : null);
    const id = (x) => (typeof x === 'string' && /^[a-z0-9-]{1,40}$/.test(x) ? x : null);
    const hex6 = (x) => (typeof x === 'string' && /^[0-9A-Fa-f]{6}$/.test(x) ? x.toUpperCase() : null);
    const s = v.sk, sk = {};
    for (const [k, lo] of [['head', 1], ['hair', 0], ['brows', 1], ['nose', 1], ['ears', 1], ['facial', 0]]) { const x = n(s[k], lo, 40); if (x !== null) sk[k] = x; }
    if (hex6(s.eyeColor)) sk.eyeColor = hex6(s.eyeColor);
    sk.wear = {};
    for (const k of ['top', 'bottom', 'shoes', 'hands', 'full']) sk.wear[k] = id(s.wear?.[k]);
    sk.colors = {};
    for (const [item, ch] of Object.entries(s.colors || {}).slice(0, 12)) {
      if (!id(item) || !ch || typeof ch !== 'object') continue;
      const c = {}; for (const [name, hx] of Object.entries(ch).slice(0, 6)) if (/^[a-z]{1,12}$/.test(name) && hex6(hx)) c[name] = hex6(hx);
      sk.colors[item] = c;
    }
    out.sk = sk;
  }
  // the look of their other body (male and female each keep their own; switching swaps them)
  if (!nested && v.other && typeof v.other === 'object' && v.other.body !== undefined && (v.other.body === 'Female' ? 'Female' : 'Male') !== out.body) out.other = cleanAvatar(v.other, true);
  return out;
}

// the items a record wears
function wornItems(a) {
  const ids = [];
  if (a.character) ids.push(`char-${a.character}`);
  // a v2 look: its own pieces and hair are what shows (the v1 fields under it no longer draw anywhere)
  if (a.sk) return [...ids, ...wornV2(a)];
  if (a.hair) ids.push(`hair-${a.hair}-${Object.keys(HAIR_COLORS).find((c) => HAIR_COLORS[c] === a.hairColor)}`);
  if (a.beard) ids.push('beard');
  for (const k of SLOTS) if (a.parts[k]) ids.push(`${a.parts[k]}-${k}`);
  return ids;
}
// v2: each piece worn, in the colourway its colours match (else its first: every colourway costs the same), and the
// hairstyle in its colour (hairColor is always one of the seven: nearestHair)
function wornV2(a) {
  const ids = [];
  for (const piece of Object.values(a.sk.wear || {})) {
    const ways = piece && V2.pieces[piece]; if (!ways) continue;
    const c = a.sk.colors?.[piece] || {};
    const cw = ways.find((w) => Object.entries(w.channels).every(([k, v]) => (c[k] || '').toUpperCase() === v.toUpperCase())) || ways[0];
    ids.push(`sk-${piece}~${cw.id}`);
  }
  if (a.sk.hair > 0) ids.push(`sk-hair-${a.sk.hair}-${Object.keys(V2.hairColors).find((c) => `#${V2.hairColors[c]}`.toLowerCase() === (a.hairColor || '').toLowerCase()) || 'Black'}`);
  return ids;
}

// the heroes renamed (2026-11-16, src/hero-renames.js): what players own, wear and saved, moved to the new ids.
// Safe to run every start: rows already moved don't match.
async function renameHeroes() {
  const old = Object.keys(HERO_RENAMED);
  const like = old.flatMap((o) => [`char-${o}`, `%:${o}`]);
  const r = await pool.query(`SELECT user_id, owned, record, looks FROM avatar_profiles
    WHERE EXISTS (SELECT 1 FROM unnest(owned) AS i WHERE i LIKE ANY($1)) OR record->>'character' = ANY($2)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(looks) = 'array' THEN looks ELSE '[]' END) AS l
                 WHERE l->'look'->>'character' = ANY($2))`, [like, old]);
  for (const row of r.rows) {
    const owned = [...new Set(row.owned.map(renamedItem))];
    const record = row.record && row.record.character ? { ...row.record, character: heroId(row.record.character) } : row.record;
    const looks = Array.isArray(row.looks) ? row.looks.map((l) => (l?.look?.character ? { ...l, look: { ...l.look, character: heroId(l.look.character) } } : l)) : row.looks;
    await pool.query('UPDATE avatar_profiles SET owned = $2, record = $3, looks = $4 WHERE user_id = $1', [row.user_id, owned, record, JSON.stringify(looks)]);
  }
  if (r.rows.length) console.log(`[Avatar] heroes renamed for ${r.rows.length} players`);
}

export async function runAvatarMigration() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS avatar_profiles (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      record JSONB,
      owned TEXT[] NOT NULL DEFAULT '{}',
      tokbux INTEGER NOT NULL DEFAULT ${WELCOME_TOKBUX} CHECK (tokbux >= 0),
      updated_at TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS tokbux_ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL,
      reason VARCHAR(40) NOT NULL,
      item_id VARCHAR(80),
      created_at TIMESTAMP DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS tokbux_ledger_user ON tokbux_ledger (user_id, created_at);
    -- what a store purchase or refund was (its transaction id): the same one is never counted twice
    ALTER TABLE tokbux_ledger ADD COLUMN IF NOT EXISTS ref VARCHAR(160);
    CREATE UNIQUE INDEX IF NOT EXISTS tokbux_ledger_ref ON tokbux_ledger (ref) WHERE ref IS NOT NULL;
    ALTER TABLE avatar_profiles ALTER COLUMN tokbux SET DEFAULT ${WELCOME_TOKBUX};
    -- saved looks (Me > Customize > Avatars): [{ id, name, look }], newest first
    ALTER TABLE avatar_profiles ADD COLUMN IF NOT EXISTS looks JSONB NOT NULL DEFAULT '[]';
    -- hero rentals: { '<game>:<hero>': expiry ms } (see RENT_DAYS)
    ALTER TABLE avatar_profiles ADD COLUMN IF NOT EXISTS rentals JSONB NOT NULL DEFAULT '{}';
  `);
  await renameHeroes();
  console.log('✅ Avatar profiles + TokBux ready');
}

// Add (or, for a refund, take back) TokBux, once per ref. Returns the new balance, or null if that ref was
// already counted. A refund never takes the balance below 0 (what was already spent stays spent).
export async function creditTokbux(userId, amount, reason, ref) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO avatar_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
    const seen = await client.query('INSERT INTO tokbux_ledger (user_id, amount, reason, ref) VALUES ($1, $2, $3, $4) ON CONFLICT (ref) WHERE ref IS NOT NULL DO NOTHING RETURNING id',
      [userId, amount, reason, ref]);
    if (!seen.rowCount) { await client.query('ROLLBACK'); return null; }
    const r = await client.query('UPDATE avatar_profiles SET tokbux = GREATEST(0, tokbux + $2), updated_at = NOW() WHERE user_id = $1 RETURNING tokbux', [userId, amount]);
    await client.query('COMMIT');
    return r.rows[0].tokbux;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// the saved record (cleaned), or null: what the player session carries into games
export async function avatarRecordOf(userId) {
  const r = await pool.query('SELECT record FROM avatar_profiles WHERE user_id = $1', [userId]);
  return r.rows[0]?.record ? cleanAvatar(r.rows[0].record) : null;
}

async function userFrom(req, res) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  const r = token ? await pool.query('SELECT id FROM users WHERE id = session_user_id($1)', [token]) : { rows: [] };
  if (!r.rows[0]) { res.status(401).json({ error: 'Sign in to save your avatar', code: 'SIGN_IN' }); return null; }
  return r.rows[0];
}

async function profile(client, userId, lock = false) {
  // the starter outfits, a gift to every new player (2026-11-25), go in WITH the new row: a second request arriving
  // at the same moment (a new account's app asks twice) must never see the profile without them, or the app takes
  // the starter look off and the new player stands in underwear (seen 2026-12-06).
  const fresh = await client.query('INSERT INTO avatar_profiles (user_id, owned) VALUES ($1, $2::text[]) ON CONFLICT (user_id) DO NOTHING RETURNING user_id', [userId, STARTER_GIFT]);
  if (fresh.rowCount && WELCOME_TOKBUX) await client.query('INSERT INTO tokbux_ledger (user_id, amount, reason) VALUES ($1, $2, $3)', [userId, WELCOME_TOKBUX, 'welcome']);
  const r = await client.query(`SELECT record, owned, tokbux, rentals FROM avatar_profiles WHERE user_id = $1${lock ? ' FOR UPDATE' : ''}`, [userId]);
  const p = r.rows[0];
  const kept = p.record ? wornItems(cleanAvatar(p.record)).filter((id) => ONCE_FREE.has(id) && !p.owned.includes(id)) : [];
  if (kept.length) {
    await client.query('UPDATE avatar_profiles SET owned = owned || $2::text[] WHERE user_id = $1', [userId, kept]);
    p.owned = [...p.owned, ...kept];
  }
  return p;
}

// prices: what each item costs now (sale prices included, so older apps charge and show the right amount); sales:
// what's on sale, for the crossed-out price
const view = (p) => { const sales = activeSales(); return { avatar: p.record ? cleanAvatar(p.record) : null, owned: p.owned, tokbux: p.tokbux, rentals: liveRentals(p.rentals), prices: pricesNow(sales), sales }; };

const router = express.Router();
router.use(express.json({ limit: '400kb' }));   // (a headshot PNG; everything else is tiny)

// the Shop: every item sold (the app builds its Shop from this, so new items need no app update)
router.get('/items', (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ items: ITEMS });
});

// the Shop's pictures: renders the missing or out-of-date ones (src/avatar-pictures.js; the deploy calls it)
// only the server itself (src/index.js after start): it proves it with a key made from the server's own secret
router.post('/pictures/render', async (req, res) => {
  const row = (await pool.query("SELECT value FROM platform_secrets WHERE name = 'player_session_signing'").catch(() => ({ rows: [] }))).rows[0];
  const expected = row ? crypto.createHash('sha256').update('pictures:' + row.value).digest('hex') : '';
  const provided = String(req.headers['x-internal-key'] || '');
  if (!expected || provided.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) return res.status(404).end();
  if (!s3) return res.status(503).json({ error: 'Storage is not configured' });
  try { res.json(await renderPictures({ s3, bucket: R2_BUCKET, publicUrl: R2_PUBLIC_URL })); }
  catch (err) { console.error('[Pictures]', err); res.status(500).json({ error: err.message }); }
});

// the Shop's front page: the order of its items (src/avatar-feed.js), for this person if signed in
router.get('/feed', async (req, res) => {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    const r = token ? await pool.query('SELECT u.id, p.record FROM users u LEFT JOIN avatar_profiles p ON p.user_id::text = u.id::text WHERE u.id = session_user_id($1)', [token]) : { rows: [] };
    const body = r.rows[0]?.record?.body || req.query.body;   // (signed out: the app says which body it shows)
    res.set('Cache-Control', 'private, max-age=300');
    res.json({ order: feedFor(r.rows[0]?.id, body) });
  } catch (err) { console.error('[Avatar] feed:', err); res.status(500).json({ error: 'Could not load the Shop' }); }
});

// Saved looks: what the player put together, named, kept on the account (any phone). The app keeps their pictures.
const MAX_LOOKS = 24;
const cleanLooks = (v) => (Array.isArray(v) ? v : []).slice(0, MAX_LOOKS).map((l) => ({
  id: String(l?.id || '').slice(0, 40), name: String(l?.name || '').trim().slice(0, 24), look: cleanAvatar(l?.look, true),
})).filter((l) => l.id && l.name && l.look);
router.get('/looks', async (req, res) => {
  try {
    const user = await userFrom(req, res); if (!user) return;
    await profile(pool, user.id);
    const r = await pool.query('SELECT looks FROM avatar_profiles WHERE user_id = $1', [user.id]);
    res.json({ looks: cleanLooks(r.rows[0]?.looks) });
  } catch (err) {
    console.error('[Avatar] looks:', err);
    res.status(500).json({ error: 'Could not load your looks' });
  }
});
router.put('/looks', async (req, res) => {
  try {
    const user = await userFrom(req, res); if (!user) return;
    const looks = cleanLooks(req.body?.looks);
    await profile(pool, user.id);
    await pool.query('UPDATE avatar_profiles SET looks = $2 WHERE user_id = $1', [user.id, JSON.stringify(looks)]);
    res.json({ looks });
  } catch (err) {
    console.error('[Avatar] save looks:', err);
    res.status(500).json({ error: 'Could not save your looks' });
  }
});

router.get('/me', async (req, res) => {
  try {
    const user = await userFrom(req, res); if (!user) return;
    res.json(view(await profile(pool, user.id)));
  } catch (err) {
    console.error('[Avatar] me:', err);
    res.status(500).json({ error: 'Could not load your avatar' });
  }
});

router.put('/me', async (req, res) => {
  try {
    const user = await userFrom(req, res); if (!user) return;
    const avatar = cleanAvatar(req.body?.avatar);
    if (!avatar) return res.status(400).json({ error: 'No avatar', code: 'BAD_AVATAR' });
    const p = await profile(pool, user.id);
    const missing = [...wornItems(avatar), ...(avatar.other ? wornItems(avatar.other) : [])].filter((id) => PRICES[id] > 0 && !owns(p.owned, id));
    if (missing.length) return res.status(402).json({ error: 'Buy these first', code: 'NOT_OWNED', missing });
    await pool.query('UPDATE avatar_profiles SET record = $2, updated_at = NOW() WHERE user_id = $1', [user.id, avatar]);
    // what changed, for tracing a look that "changed by itself" (e.g. hair: Hair_Buzzed -> null)
    const before = p.record ? cleanAvatar(p.record) : null, diff = [];
    for (const k of ['body', 'skin', 'face', 'hair', 'beard', 'hairColor', 'character']) if (before?.[k] !== avatar[k]) diff.push(`${k}: ${before?.[k]} -> ${avatar[k]}`);
    for (const k of SLOTS) if (before?.parts[k] !== avatar.parts[k]) diff.push(`${k}: ${before?.parts[k]} -> ${avatar.parts[k]}`);
    if (diff.length) console.log(`[Avatar] ${user.id} saved: ${diff.join(', ')}`);
    res.json(view({ ...p, record: avatar }));
  } catch (err) {
    console.error('[Avatar] save:', err);
    res.status(500).json({ error: 'Could not save your avatar' });
  }
});

router.post('/buy', async (req, res) => {
  const itemId = renamedItem(String(req.body?.itemId || ''));   // (an app from before the heroes were renamed)
  const price = pricesNow()[itemId];
  if (price === undefined) return res.status(404).json({ error: 'No such item', code: 'NO_ITEM' });
  if (!V1_ITEMS_ON_SALE && (V1_ITEM.has(itemId) || /^hair-Hair_/.test(itemId))) return res.status(410).json({ error: 'No longer sold', code: 'RETIRED' });
  // the price the player was shown (newer apps send it): a sale that just ended doesn't charge more without asking
  const shown = req.body?.price;
  if (typeof shown === 'number' && shown !== price) return res.status(409).json({ error: `The price is now ${price} Pixils`, code: 'PRICE_CHANGED', price });
  let client;
  try {
    const user = await userFrom(req, res); if (!user) return;
    client = await pool.connect();
    await client.query('BEGIN');
    const p = await profile(client, user.id, true);
    const isConsumable = itemId === 'knockout:revive';
    const rent = RENT_ID.exec(itemId);
    if (rent) {                                  // a hero rental: time on '<game>:<hero>', added to what's left
      const base = `${rent[1]}:${rent[2]}`;
      if (owns(p.owned, base)) { await client.query('ROLLBACK'); return res.json(view(p)); }   // theirs for good already
      if (p.tokbux < price) {
        await client.query('ROLLBACK');
        return res.status(402).json({ error: `You need ${price - p.tokbux} more Pixils`, code: 'NOT_ENOUGH_TOKBUX', tokbux: p.tokbux, price });
      }
      const rentals = liveRentals(p.rentals), now = Date.now();
      rentals[base] = Math.max(now, rentals[base] || 0) + Number(rent[3]) * 864e5;
      const r = await client.query('UPDATE avatar_profiles SET tokbux = tokbux - $2, rentals = $3, updated_at = NOW() WHERE user_id = $1 RETURNING record, owned, tokbux, rentals',
        [user.id, price, JSON.stringify(rentals)]);
      await client.query('INSERT INTO tokbux_ledger (user_id, amount, reason, item_id) VALUES ($1, $2, $3, $4)', [user.id, -price, 'hero_rental', itemId]);
      await client.query('COMMIT');
      return res.json(view(r.rows[0]));
    }
    if (!isConsumable && (price === 0 || owns(p.owned, itemId))) { await client.query('ROLLBACK'); return res.json(view(p)); }
    if (p.tokbux < price) {
      await client.query('ROLLBACK');
      return res.status(402).json({ error: `You need ${price - p.tokbux} more Pixils`, code: 'NOT_ENOUGH_TOKBUX', tokbux: p.tokbux, price });
    }
    const r = await client.query(
      isConsumable
        ? 'UPDATE avatar_profiles SET tokbux = tokbux - $2, updated_at = NOW() WHERE user_id = $1 RETURNING record, owned, tokbux'
        : 'UPDATE avatar_profiles SET tokbux = tokbux - $2, owned = array_append(owned, $3), updated_at = NOW() WHERE user_id = $1 RETURNING record, owned, tokbux',
      isConsumable ? [user.id, price] : [user.id, price, itemId]);
    await client.query('INSERT INTO tokbux_ledger (user_id, amount, reason, item_id) VALUES ($1, $2, $3, $4)', [user.id, -price, isConsumable ? 'game_revive' : 'avatar_item', itemId]);
    await client.query('COMMIT');
    res.json(view(r.rows[0]));
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[Avatar] buy:', err);
    res.status(500).json({ error: 'Could not buy that' });
  } finally {
    client?.release();
  }
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
router.put('/headshot', async (req, res) => {
  try {
    const user = await userFrom(req, res); if (!user) return;
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.png || ''));
    const png = m && Buffer.from(m[1], 'base64');
    if (!png || png.length > 300 * 1024 || !png.subarray(0, 8).equals(PNG)) return res.status(400).json({ error: 'Not a headshot', code: 'BAD_IMAGE' });
    if (!s3) return res.status(503).json({ error: 'Storage is not configured' });
    // named after its contents: the same look is the same file, and a new look is a new address (no stale caches)
    const key = `avatars/headshots/${user.id}/${crypto.createHash('sha256').update(png).digest('hex').slice(0, 16)}.png`;
    await s3.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, Body: png, ContentType: 'image/png', CacheControl: 'public, max-age=31536000, immutable' }));
    const avatar = `${R2_PUBLIC_URL}/${key}`;
    await pool.query('UPDATE users SET avatar = $2 WHERE id = $1', [user.id, avatar]);
    res.json({ avatar });
  } catch (err) {
    console.error('[Avatar] headshot:', err);
    res.status(500).json({ error: 'Could not save your picture' });
  }
});

export default router;
