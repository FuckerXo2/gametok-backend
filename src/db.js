// PostgreSQL Database Connection
import 'dotenv/config';
import pg from 'pg';


const { Pool } = pg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: (process.env.DATABASE_URL && (process.env.DATABASE_URL.includes('sslmode=require') || process.env.DATABASE_URL.includes('neon.tech') || process.env.DATABASE_URL.includes('railway') || process.env.DATABASE_URL.includes('render.com'))) || process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  connectionTimeoutMillis: 30000,
  keepAlive: true,
});

pool.on('error', (err) => {
  console.warn('⚠️ [pg pool] Idle client disconnect/error (handled):', err.message);
});


// Initialize database tables
export const initDB = async () => {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username VARCHAR(50) UNIQUE,
        email VARCHAR(255) UNIQUE,
        password VARCHAR(255),
        display_name VARCHAR(100),
        avatar TEXT,
        bio TEXT DEFAULT '',
        total_score INTEGER DEFAULT 0,
        games_played INTEGER DEFAULT 0,
        token VARCHAR(255),
        oauth_provider VARCHAR(20),
        oauth_id VARCHAR(255),
        email_verified BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      );
      ALTER TABLE users ADD COLUMN IF NOT EXISTS birthday DATE;

      CREATE TABLE IF NOT EXISTS followers (
        follower_id UUID REFERENCES users(id) ON DELETE CASCADE,
        following_id UUID REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (follower_id, following_id)
      );

      CREATE TABLE IF NOT EXISTS games (
        id VARCHAR(100) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        icon VARCHAR(10),
        color VARCHAR(20),
        thumbnail TEXT,
        preview_video_url TEXT,
        category VARCHAR(50),
        subcategory VARCHAR(64),
        primary_tab VARCHAR(32),
        interaction_type VARCHAR(64),
        classification_confidence REAL,
        classification_tags JSONB DEFAULT '[]'::jsonb,
        discovery_chips JSONB DEFAULT '[]'::jsonb,
        embed_url TEXT,
        plays INTEGER DEFAULT 0,
        like_count INTEGER DEFAULT 0,
        save_count INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS scores (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        score INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS game_plays (
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        play_count INTEGER DEFAULT 1,
        first_played_at TIMESTAMP DEFAULT NOW(),
        last_played_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (user_id, game_id)
      );

      CREATE TABLE IF NOT EXISTS anonymous_game_plays (
        client_id VARCHAR(255) NOT NULL,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        play_count INTEGER DEFAULT 1,
        first_played_at TIMESTAMP DEFAULT NOW(),
        last_played_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (client_id, game_id)
      );

      CREATE TABLE IF NOT EXISTS search_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        client_id VARCHAR(255),
        query TEXT NOT NULL,
        normalized_query TEXT NOT NULL,
        source VARCHAR(32) DEFAULT 'explore',
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS likes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, game_id)
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        participant1_id UUID REFERENCES users(id) ON DELETE CASCADE,
        participant2_id UUID REFERENCES users(id) ON DELETE CASCADE,
        streak INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
        sender_id UUID REFERENCES users(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        read_by UUID[] DEFAULT '{}',
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS comments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        gif_url TEXT,
        likes INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      );

      ALTER TABLE comments ADD COLUMN IF NOT EXISTS gif_url TEXT;

      CREATE TABLE IF NOT EXISTS comment_likes (
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (user_id, comment_id)
      );

      -- User reports table for flagging objectionable content
      CREATE TABLE IF NOT EXISTS reports (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        reporter_id UUID REFERENCES users(id) ON DELETE CASCADE,
        reported_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        reason VARCHAR(100) NOT NULL,
        details TEXT,
        content_type VARCHAR(50), -- 'profile', 'message', 'comment'
        content_id UUID,
        status VARCHAR(20) DEFAULT 'pending', -- 'pending', 'reviewed', 'actioned', 'dismissed'
        created_at TIMESTAMP DEFAULT NOW(),
        reviewed_at TIMESTAMP
      );

      -- Blocked users table
      CREATE TABLE IF NOT EXISTS blocked_users (
        blocker_id UUID REFERENCES users(id) ON DELETE CASCADE,
        blocked_id UUID REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (blocker_id, blocked_id)
      );
      
      -- Scan progress table for tracking game size scans
      CREATE TABLE IF NOT EXISTS scan_progress (
        id INTEGER PRIMARY KEY DEFAULT 1,
        is_scanning BOOLEAN DEFAULT FALSE,
        scanned_games INTEGER DEFAULT 0,
        total_games INTEGER DEFAULT 0,
        current_game VARCHAR(255),
        started_at TIMESTAMP,
        updated_at TIMESTAMP DEFAULT NOW(),
        CHECK (id = 1)
      );
      
      -- Saved games table (separate from likes)
      CREATE TABLE IF NOT EXISTS saved_games (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, game_id)
      );

      CREATE TABLE IF NOT EXISTS push_tokens (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        token TEXT NOT NULL,
        device_type VARCHAR(20),
        created_at TIMESTAMP DEFAULT NOW(),
        last_used_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, token)
      );

      CREATE TABLE IF NOT EXISTS notification_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        type VARCHAR(40) NOT NULL,
        action VARCHAR(60) NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        data JSONB DEFAULT '{}'::jsonb,
        dedupe_key TEXT,
        push_sent_at TIMESTAMP,
        read_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS ai_games (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        prompt TEXT NOT NULL,
        title VARCHAR(255),
        html_payload TEXT NOT NULL,
        raw_code TEXT NOT NULL,
        artist_code TEXT,
        game_url TEXT,
        thumbnail TEXT,
        preview_video_url TEXT,
        category VARCHAR(50),
        subcategory VARCHAR(64),
        primary_tab VARCHAR(32),
        interaction_type VARCHAR(64),
        classification_confidence REAL,
        classification_tags JSONB DEFAULT '[]'::jsonb,
        discovery_chips JSONB DEFAULT '[]'::jsonb,
        edit_history JSONB DEFAULT '[]'::jsonb,
        privacy VARCHAR(20) DEFAULT 'public',
        is_draft BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS generation_jobs (
        id UUID PRIMARY KEY,
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        kind VARCHAR(32) NOT NULL DEFAULT 'dream',
        status VARCHAR(32) NOT NULL DEFAULT 'queued',
        prompt TEXT NOT NULL,
        payload JSONB DEFAULT '{}'::jsonb,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 2,
        progress INTEGER NOT NULL DEFAULT 0,
        phase VARCHAR(64) DEFAULT 'queued',
        status_message TEXT,
        locked_by TEXT,
        locked_at TIMESTAMP,
        run_after TIMESTAMP DEFAULT NOW(),
        error TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        completed_at TIMESTAMP,
        canceled_at TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_scores_game ON scores(game_id);
      CREATE INDEX IF NOT EXISTS idx_scores_user ON scores(user_id);
      CREATE INDEX IF NOT EXISTS idx_game_plays_game ON game_plays(game_id);
      CREATE INDEX IF NOT EXISTS idx_game_plays_user ON game_plays(user_id);
      CREATE INDEX IF NOT EXISTS idx_anonymous_game_plays_game ON anonymous_game_plays(game_id);
      CREATE INDEX IF NOT EXISTS idx_anonymous_game_plays_client ON anonymous_game_plays(client_id);
      CREATE INDEX IF NOT EXISTS idx_search_events_normalized_query ON search_events(normalized_query);
      CREATE INDEX IF NOT EXISTS idx_search_events_created_at ON search_events(created_at);
      CREATE INDEX IF NOT EXISTS idx_users_token ON users(token);
      CREATE INDEX IF NOT EXISTS idx_likes_user ON likes(user_id);
      CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status);
      CREATE INDEX IF NOT EXISTS idx_blocked_users ON blocked_users(blocker_id);
      CREATE INDEX IF NOT EXISTS idx_saved_games_user ON saved_games(user_id);
      CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id);
      DELETE FROM push_tokens a
      USING push_tokens b
      WHERE a.token = b.token
        AND a.id <> b.id
        AND (
          a.last_used_at < b.last_used_at
          OR (a.last_used_at = b.last_used_at AND a.created_at < b.created_at)
          OR (a.last_used_at = b.last_used_at AND a.created_at = b.created_at AND a.id::text < b.id::text)
        );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_push_tokens_token_unique ON push_tokens(token);
      CREATE INDEX IF NOT EXISTS idx_notification_events_user_created ON notification_events(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notification_events_dedupe ON notification_events(user_id, dedupe_key, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notification_events_push_sent ON notification_events(user_id, push_sent_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ai_games_user ON ai_games(user_id);
      CREATE INDEX IF NOT EXISTS idx_generation_jobs_claim ON generation_jobs(status, run_after, created_at);
      CREATE INDEX IF NOT EXISTS idx_generation_jobs_user_created ON generation_jobs(user_id, created_at DESC);
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS progress INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS phase VARCHAR(64) DEFAULT 'queued';
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS status_message TEXT;
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS dimension VARCHAR(8);
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS lane VARCHAR(64);
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS engine VARCHAR(32);
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS result_title TEXT;
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS duration_ms INTEGER;
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS log TEXT;
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS spend_usd NUMERIC(8,4) DEFAULT 0;
      ALTER TABLE generation_jobs ADD COLUMN IF NOT EXISTS spend_breakdown JSONB DEFAULT '{}'::jsonb;
      
      -- Insert initial scan progress row
      INSERT INTO scan_progress (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
      
      -- Add OAuth columns if they don't exist (migration)
      DO $$ 
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'oauth_provider') THEN
          ALTER TABLE users ADD COLUMN oauth_provider VARCHAR(20);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'oauth_id') THEN
          ALTER TABLE users ADD COLUMN oauth_id VARCHAR(255);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'email_verified') THEN
          ALTER TABLE users ADD COLUMN email_verified BOOLEAN DEFAULT FALSE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'verified') THEN
          ALTER TABLE users ADD COLUMN verified BOOLEAN DEFAULT FALSE;
        END IF;
        UPDATE users SET verified = TRUE WHERE LOWER(username) = 'gametok' AND verified IS DISTINCT FROM TRUE;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'embed_url') THEN
          ALTER TABLE games ADD COLUMN embed_url TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'file_size') THEN
          ALTER TABLE games ADD COLUMN file_size INTEGER;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'save_count') THEN
          ALTER TABLE games ADD COLUMN save_count INTEGER DEFAULT 0;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'developer') THEN
          ALTER TABLE games ADD COLUMN developer VARCHAR(255);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'multiplayer_only') THEN
          ALTER TABLE games ADD COLUMN multiplayer_only BOOLEAN DEFAULT FALSE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'preview_video_url') THEN
          ALTER TABLE games ADD COLUMN preview_video_url TEXT;
        END IF;
        -- Remix lineage: which game this was remixed from + denormalized creator name for credit display
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'remixed_from') THEN
          ALTER TABLE ai_games ADD COLUMN remixed_from UUID;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'remixed_from_username') THEN
          ALTER TABLE ai_games ADD COLUMN remixed_from_username VARCHAR(64);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'remixed_from') THEN
          ALTER TABLE games ADD COLUMN remixed_from UUID;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'remixed_from_username') THEN
          ALTER TABLE games ADD COLUMN remixed_from_username VARCHAR(64);
        END IF;
        -- Native Engine Dual-Runtime Support: 'web' (default legacy) vs 'native' (Metal C++ QuickJS)
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'runtime') THEN
          ALTER TABLE games ADD COLUMN runtime VARCHAR(32) DEFAULT 'web';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'script_payload') THEN
          ALTER TABLE games ADD COLUMN script_payload TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'runtime') THEN
          ALTER TABLE ai_games ADD COLUMN runtime VARCHAR(32) DEFAULT 'web';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'script_payload') THEN
          ALTER TABLE ai_games ADD COLUMN script_payload TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'edit_history') THEN
          ALTER TABLE ai_games ADD COLUMN edit_history JSONB DEFAULT '[]'::jsonb;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'search_events') THEN
          CREATE TABLE search_events (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id UUID REFERENCES users(id) ON DELETE SET NULL,
            client_id VARCHAR(255),
            query TEXT NOT NULL,
            normalized_query TEXT NOT NULL,
            source VARCHAR(32) DEFAULT 'explore',
            created_at TIMESTAMP DEFAULT NOW()
          );
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'primary_tab') THEN
          ALTER TABLE games ADD COLUMN primary_tab VARCHAR(32);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'subcategory') THEN
          ALTER TABLE games ADD COLUMN subcategory VARCHAR(64);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'interaction_type') THEN
          ALTER TABLE games ADD COLUMN interaction_type VARCHAR(64);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'classification_confidence') THEN
          ALTER TABLE games ADD COLUMN classification_confidence REAL;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'classification_tags') THEN
          ALTER TABLE games ADD COLUMN classification_tags JSONB DEFAULT '[]'::jsonb;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'discovery_chips') THEN
          ALTER TABLE games ADD COLUMN discovery_chips JSONB DEFAULT '[]'::jsonb;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'thumbnail') THEN
          ALTER TABLE ai_games ADD COLUMN thumbnail TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'preview_video_url') THEN
          ALTER TABLE ai_games ADD COLUMN preview_video_url TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'category') THEN
          ALTER TABLE ai_games ADD COLUMN category VARCHAR(50);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'subcategory') THEN
          ALTER TABLE ai_games ADD COLUMN subcategory VARCHAR(64);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'primary_tab') THEN
          ALTER TABLE ai_games ADD COLUMN primary_tab VARCHAR(32);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'interaction_type') THEN
          ALTER TABLE ai_games ADD COLUMN interaction_type VARCHAR(64);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'classification_confidence') THEN
          ALTER TABLE ai_games ADD COLUMN classification_confidence REAL;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'classification_tags') THEN
          ALTER TABLE ai_games ADD COLUMN classification_tags JSONB DEFAULT '[]'::jsonb;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'discovery_chips') THEN
          ALTER TABLE ai_games ADD COLUMN discovery_chips JSONB DEFAULT '[]'::jsonb;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'is_template') THEN
          ALTER TABLE ai_games ADD COLUMN is_template BOOLEAN DEFAULT FALSE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'artist_code') THEN
          ALTER TABLE ai_games ADD COLUMN artist_code TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'edit_history') THEN
          ALTER TABLE ai_games ADD COLUMN edit_history JSONB DEFAULT '[]'::jsonb;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'maker_project') THEN
          ALTER TABLE ai_games ADD COLUMN maker_project JSONB;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'privacy') THEN
          ALTER TABLE ai_games ADD COLUMN privacy VARCHAR(20) DEFAULT 'public';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'game_url') THEN
          ALTER TABLE ai_games ADD COLUMN game_url TEXT;
        END IF;
        -- Play orientation, chosen by the creator in the Forge and fixed for the life of the game.
        -- Denormalized onto the games table as well so the ~14 feed queries (all SELECT g.* with a
        -- LEFT JOIN onto ai_games) pick it up without edits. Safe to duplicate because orientation
        -- is immutable after generation: there is deliberately no edit-orientation affordance.
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ai_games' AND column_name = 'orientation') THEN
          ALTER TABLE ai_games ADD COLUMN orientation VARCHAR(16) DEFAULT 'portrait';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'games' AND column_name = 'orientation') THEN
          ALTER TABLE games ADD COLUMN orientation VARCHAR(16) DEFAULT 'portrait';
        END IF;
        -- Make password nullable for OAuth users
        ALTER TABLE users ALTER COLUMN password DROP NOT NULL;
        -- Make username nullable for OAuth users (they pick it during onboarding)
        ALTER TABLE users ALTER COLUMN username DROP NOT NULL;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END $$;
    `);

    // Players in each game right now, as the online hub reports them (POST /api/developer/live, every
    // ~15 s while anyone's on). A row older than a minute means nobody: the hub sleeps when it's empty.
    await client.query(`
      CREATE TABLE IF NOT EXISTS games_live (
        game_id VARCHAR(100) PRIMARY KEY,
        playing INTEGER NOT NULL DEFAULT 0,
        at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // Discovery categories. Multi-label on purpose — a game can be Action AND Adventure — which is
    // why this is a join table rather than more columns on `games`. Replaces the old single-bucket
    // category/subcategory/primary_tab classification (see src/categories.js).
    //
    // `source` distinguishes 'ai' / 'heuristic' / 'creator', so a backfill can safely skip anything
    // the creator chose themselves.
    await client.query(`
      CREATE TABLE IF NOT EXISTS game_categories (
        game_id VARCHAR(100) NOT NULL,
        category VARCHAR(32) NOT NULL,
        source VARCHAR(16) NOT NULL DEFAULT 'ai',
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (game_id, category)
      );
      CREATE INDEX IF NOT EXISTS idx_game_categories_category ON game_categories (category);
      CREATE INDEX IF NOT EXISTS idx_game_categories_game ON game_categories (game_id);
    `);

    // Blog posts and announcements. One table with a `kind` discriminator rather
    // than two: an announcement is a short post that also surfaces as a card on
    // the home hero, so the home modal's "read the announcement" can resolve to a
    // real post without a parallel system.
    //
    // Body is markdown. It is rendered client-side and MUST be sanitised there —
    // this column is authored content, not trusted HTML.
    await client.query(`
      CREATE TABLE IF NOT EXISTS posts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        slug VARCHAR(160) UNIQUE NOT NULL,
        kind VARCHAR(16) NOT NULL DEFAULT 'blog',
        title TEXT NOT NULL,
        excerpt TEXT,
        cover_image TEXT,
        body_markdown TEXT,
        author_name VARCHAR(120),
        author_avatar TEXT,
        categories TEXT[] DEFAULT '{}',
        published BOOLEAN DEFAULT FALSE,
        published_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_posts_published ON posts (published, published_at DESC);
      CREATE INDEX IF NOT EXISTS idx_posts_kind ON posts (kind);
      CREATE INDEX IF NOT EXISTS idx_posts_categories ON posts USING GIN (categories);
    `);

    // Spend log for generated blog imagery. The cover-art pipeline has no cost
    // accounting of its own, and blog posts use several images each rather than
    // one per game, so this is the only visibility into what is being spent.
    await client.query(`
      CREATE TABLE IF NOT EXISTS blog_image_generations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        prompt TEXT,
        url TEXT,
        provider VARCHAR(32),
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS community_assets (
        id VARCHAR(100) PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        category VARCHAR(50) NOT NULL,
        style VARCHAR(50) DEFAULT 'style:realistic',
        tags TEXT[] DEFAULT '{}',
        image_url TEXT NOT NULL,
        thumbnail_url TEXT,
        uses_count INTEGER DEFAULT 0,
        creator_id UUID REFERENCES users(id) ON DELETE SET NULL,
        is_transparent BOOLEAN DEFAULT TRUE,
        is_system BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_community_assets_cat_uses ON community_assets (category, uses_count DESC);
      CREATE INDEX IF NOT EXISTS idx_community_assets_uses ON community_assets (uses_count DESC);
      CREATE INDEX IF NOT EXISTS idx_community_assets_style ON community_assets (style);
      CREATE INDEX IF NOT EXISTS idx_community_assets_tags ON community_assets USING GIN (tags);
    `);

    // Ensure removed games are purged from database (e.g. cyber dodge 3d)
    try {
      await client.query(`
        DELETE FROM games WHERE id ILIKE '%cyber%dodge%' OR name ILIKE '%cyber dodge%';
        DELETE FROM ai_games WHERE name ILIKE '%cyber dodge%' OR prompt ILIKE '%cyber dodge%';
        DELETE FROM game_categories WHERE game_id ILIKE '%cyber%dodge%';
      `);
    } catch (e) {
      console.warn('⚠️ [DB] Could not purge blacklisted games:', e.message);
    }

    console.log('✅ Database tables initialized');
  } finally {
    client.release();
  }
};

export default pool;

// Run additional migrations for game_progress table
export const runMigrations = async () => {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS game_progress (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        storage_data JSONB DEFAULT '{}',
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, game_id)
      );
      
      CREATE INDEX IF NOT EXISTS idx_game_progress_user_game ON game_progress(user_id, game_id);

      CREATE TABLE IF NOT EXISTS forge_sessions (
        id VARCHAR(128) PRIMARY KEY,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        prompt TEXT,
        game_title VARCHAR(255),
        journey_view VARCHAR(64),
        visual_directions JSONB DEFAULT '[]'::jsonb,
        selected_direction JSONB,
        perspectives JSONB DEFAULT '[]'::jsonb,
        selected_perspective JSONB,
        status VARCHAR(32) DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      ALTER TABLE forge_sessions ADD COLUMN IF NOT EXISTS step INTEGER DEFAULT 0;
      ALTER TABLE forge_sessions ADD COLUMN IF NOT EXISTS status_message TEXT;
      ALTER TABLE forge_sessions ADD COLUMN IF NOT EXISTS phase VARCHAR(64);

      CREATE INDEX IF NOT EXISTS idx_forge_sessions_user ON forge_sessions(user_id);

      -- Developer Platform: Games status, versioning and sessions
      ALTER TABLE games ADD COLUMN IF NOT EXISTS status VARCHAR(32) DEFAULT 'published';
      ALTER TABLE games ADD COLUMN IF NOT EXISTS version VARCHAR(32) DEFAULT '1.0.0';
      ALTER TABLE games ADD COLUMN IF NOT EXISTS verification_status VARCHAR(32) DEFAULT 'unverified';
      ALTER TABLE games ADD COLUMN IF NOT EXISTS verification_notes TEXT;

      -- On the Pixil app's Games/Explore when TRUE (the catalog has many older games that aren't).
      -- List or hide a game with SQL, no app update:  UPDATE games SET listed = TRUE WHERE id = 'tennis';
      ALTER TABLE games ADD COLUMN IF NOT EXISTS listed BOOLEAN DEFAULT FALSE;
      -- first run only: the games the app used to list from its own built-in list
      UPDATE games SET listed = TRUE
        WHERE (id IN ('no-rules-fc','street-5s','knockout','supreme-fight-club','who-among-us','tennis','hide-and-seek','power-clash'))
          AND NOT EXISTS (SELECT 1 FROM games WHERE listed = TRUE);

      -- Personal developer API keys (games.gametok.co → Settings → API Keys). Only a sha256 of
      -- the key is stored; the plaintext is shown once at creation.
      CREATE TABLE IF NOT EXISTS developer_api_keys (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(100) NOT NULL DEFAULT 'Default',
        key_prefix VARCHAR(24) NOT NULL,
        key_hash VARCHAR(64) NOT NULL UNIQUE,
        created_at TIMESTAMP DEFAULT NOW(),
        last_used_at TIMESTAMP,
        revoked_at TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_developer_api_keys_user ON developer_api_keys(user_id);
      -- 'test' keys (gtk_test_...) only create/update drafts and verify test-mode sessions.
      ALTER TABLE developer_api_keys ADD COLUMN IF NOT EXISTS mode VARCHAR(8) NOT NULL DEFAULT 'live';
      -- HMAC secret for signing match results (shown once with the key; needed in plaintext to verify).
      ALTER TABLE developer_api_keys ADD COLUMN IF NOT EXISTS results_secret VARCHAR(80);

      -- Multiplayer lobby: GameTok pairs players and records the result; the developer's own
      -- server runs the gameplay. No stakes.
      CREATE TABLE IF NOT EXISTS game_matches (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id VARCHAR(100) NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        mode VARCHAR(8) NOT NULL,
        code VARCHAR(6) NOT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'open',
        seats SMALLINT NOT NULL,
        quick BOOLEAN NOT NULL DEFAULT FALSE,
        nonce VARCHAR(64) NOT NULL,
        created_by VARCHAR(40) NOT NULL,
        winner VARCHAR(40),
        result JSONB,
        created_at TIMESTAMP DEFAULT NOW(),
        started_at TIMESTAMP,
        ends_at TIMESTAMP,
        settled_at TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_matches_game_status ON game_matches(game_id, mode, status);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_matches_open_code ON game_matches(code) WHERE status = 'open';
      CREATE TABLE IF NOT EXISTS game_match_players (
        match_id UUID NOT NULL REFERENCES game_matches(id) ON DELETE CASCADE,
        player_id VARCHAR(40) NOT NULL,
        name VARCHAR(100),
        joined_at TIMESTAMP DEFAULT NOW(),
        left_at TIMESTAMP,
        PRIMARY KEY (match_id, player_id)
      );
      CREATE INDEX IF NOT EXISTS idx_match_players_player ON game_match_players(player_id);

      -- A game's own numbers for each player (XP, wins…), kept by the game's server through its API key
      -- (/api/developer/games/:id/players/:playerId/stats). Progress lives on the GameTok account, not in the game.
      CREATE TABLE IF NOT EXISTS game_player_stats (
        game_id VARCHAR(100) NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        player_id VARCHAR(80) NOT NULL,
        stats JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (game_id, player_id)
      );

      -- Server-side secrets generated on first boot (e.g. player-session signing key), so they
      -- don't depend on deploy-time env configuration.
      CREATE TABLE IF NOT EXISTS platform_secrets (
        name VARCHAR(64) PRIMARY KEY,
        value TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );

      -- Integration checklist ticks recorded from the test player / API (bridge loaded, ...).
      ALTER TABLE games ADD COLUMN IF NOT EXISTS integration JSONB NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE games ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();
      -- Where games.orientation came from: 'developer' (chosen), 'detected' (from the game itself)
      -- or 'default' (portrait, nothing conclusive). Detection never overrides 'developer'.
      ALTER TABLE games ADD COLUMN IF NOT EXISTS orientation_source VARCHAR(12);
      -- Devices the game is shown on: 'all' or 'desktop' (NULL = all). Source like orientation_source.
      -- mobile_check holds why: developer choice, measured size and controls, reasons/warnings.
      ALTER TABLE games ADD COLUMN IF NOT EXISTS platform VARCHAR(12);
      ALTER TABLE games ADD COLUMN IF NOT EXISTS platform_source VARCHAR(12);
      ALTER TABLE games ADD COLUMN IF NOT EXISTS mobile_check JSONB;
      -- Accounts allowed into the admin site (games.gametok.co/admin); see requireAdmin.
      ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
      -- Team, studio and test accounts: left out of the admin numbers (players, sign-ups, retention).
      ALTER TABLE users ADD COLUMN IF NOT EXISTS is_internal BOOLEAN NOT NULL DEFAULT FALSE;
      -- When a game was included in the daily "new games" push (src/new-game-push.js).
      ALTER TABLE games ADD COLUMN IF NOT EXISTS announced_at TIMESTAMP;
      -- The line under a game's picture in the app: what kind of game it is ("Football · 5v5").
      ALTER TABLE games ADD COLUMN IF NOT EXISTS tagline VARCHAR(40);
      -- App downloads per store per day, from the App Store / Google Play (src/store-stats.js).
      CREATE TABLE IF NOT EXISTS app_store_daily (
        store TEXT NOT NULL,
        day DATE NOT NULL,
        downloads INTEGER NOT NULL DEFAULT 0,
        redownloads INTEGER,
        updates INTEGER,
        uninstalls INTEGER,
        active_devices INTEGER,
        updated_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (store, day)
      );
      -- Last run of once-a-day jobs, claimed atomically so only one server instance runs them.
      CREATE TABLE IF NOT EXISTS scheduled_job_runs (
        name TEXT PRIMARY KEY,
        last_run_at TIMESTAMP NOT NULL
      );
      -- A game shown to someone (the active card in a feed, or a game page). Against
      -- game_sessions (opened/played) this gives how many who see a game play it.
      CREATE TABLE IF NOT EXISTS game_views (
        id BIGSERIAL PRIMARY KEY,
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        client_id VARCHAR(255),
        platform VARCHAR(16),
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS game_views_created_idx ON game_views (created_at);
      CREATE INDEX IF NOT EXISTS game_views_game_idx ON game_views (game_id, created_at);
      -- Zipped builds hosted by POST /api/developer/uploads, so publish knows their size at once.
      CREATE TABLE IF NOT EXISTS game_uploads (
        url TEXT PRIMARY KEY,
        developer_id TEXT NOT NULL,
        bytes BIGINT NOT NULL,
        files INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );
      -- Uploaded HTML games were stored as gametok.co/api/... which serves the website, not the game.
      UPDATE games SET embed_url = replace(embed_url, 'https://gametok.co/api/', 'https://gametok-backend-267787411422.europe-west2.run.app/api/')
        WHERE embed_url LIKE 'https://gametok.co/api/games/%/play-html';
      -- the Iowa backend was deleted 2026-12-05: anything still pointing there points at London
      UPDATE games SET embed_url = replace(embed_url, 'https://gametok-backend-267787411422.us-central1.run.app/', 'https://gametok-backend-267787411422.europe-west2.run.app/')
        WHERE embed_url LIKE 'https://gametok-backend-267787411422.us-central1.run.app/%';

      CREATE TABLE IF NOT EXISTS game_versions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        version VARCHAR(32) NOT NULL,
        entry_point TEXT,
        script_payload TEXT,
        changelog TEXT,
        status VARCHAR(32) DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(game_id, version)
      );
      CREATE INDEX IF NOT EXISTS idx_game_versions_game ON game_versions(game_id);

      CREATE TABLE IF NOT EXISTS game_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        game_id VARCHAR(100) REFERENCES games(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        client_id VARCHAR(255),
        duration_seconds INTEGER DEFAULT 0,
        score INTEGER DEFAULT 0,
        platform VARCHAR(32) DEFAULT 'web',
        started_at TIMESTAMP DEFAULT NOW(),
        ended_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_game_sessions_game ON game_sessions(game_id);
      CREATE INDEX IF NOT EXISTS idx_game_sessions_time ON game_sessions(started_at DESC);

      -- Email verification codes and trusted devices
      CREATE TABLE IF NOT EXISTS email_verification_codes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email VARCHAR(255) NOT NULL,
        code VARCHAR(10) NOT NULL,
        purpose VARCHAR(32) DEFAULT 'login',
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        attempts INTEGER DEFAULT 0,
        expires_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_email_verification_codes_lookup 
        ON email_verification_codes(LOWER(email), purpose);

      -- Sign in with the Pixil app (2026-12-02): another app of ours asks, the signed-in Pixil app says yes
      CREATE TABLE IF NOT EXISTS app_handoffs (
        id VARCHAR(40) PRIMARY KEY,
        secret_hash VARCHAR(64) NOT NULL,
        app VARCHAR(40) NOT NULL,
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        approved_at TIMESTAMP,
        claimed_at TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS user_devices (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        device_id VARCHAR(255) NOT NULL,
        device_name VARCHAR(255),
        ip_address VARCHAR(64),
        user_agent TEXT,
        last_used_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(user_id, device_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_devices_lookup 
        ON user_devices(user_id, device_id);

      ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS developer_agreement_version VARCHAR(20);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS developer_agreement_accepted_at TIMESTAMP;
      -- display-name changes (2026-11-27): free, at most once a week (src/index.js PUT /api/users/:id)
      ALTER TABLE users ADD COLUMN IF NOT EXISTS name_changed_at TIMESTAMP;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS name_changes INTEGER NOT NULL DEFAULT 0;
    `);
    console.log('✅ Game progress, forge sessions, & developer platform tables ready');
  } catch (e) {
    console.log('Game progress migration:', e.message);
  } finally {
    client.release();
  }
};

// Gamification tables
export const runGamificationMigrations = async () => {
  try {
    // Gamification system removed
    console.log('✅ Gamification tables skipped (system removed)');
  } catch (e) {
    console.log('Gamification migration error:', e.message);
  }
};

// Coin economy config
export const runCoinConfigMigration = async () => {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS coin_config (
        id INTEGER PRIMARY KEY DEFAULT 1,
        coins_per_usd INTEGER DEFAULT 5667,
        earn_rate_per_second DECIMAL(10,4) DEFAULT 0.2,
        min_withdrawal_usd DECIMAL(10,2) DEFAULT 10.00,
        withdrawal_fee_percent INTEGER DEFAULT 15,
        payouts_enabled BOOLEAN DEFAULT FALSE,
        updated_at TIMESTAMP DEFAULT NOW(),
        CONSTRAINT single_row CHECK (id = 1)
      );
      
      -- Insert or force update to correct rate
      INSERT INTO coin_config (id, coins_per_usd) VALUES (1, 5667) 
      ON CONFLICT (id) DO UPDATE SET coins_per_usd = 5667;
    `);
    console.log('✅ Coin config table ready');
  } catch (e) {
    console.log('Coin config migration error:', e.message);
  } finally {
    client.release();
  }
};

// Deleted games tracking - prevents re-importing games that were deleted
export const runDeletedGamesMigration = async () => {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS deleted_games (
        id VARCHAR(100) PRIMARY KEY,
        name VARCHAR(255),
        reason VARCHAR(100),
        deleted_at TIMESTAMP DEFAULT NOW()
      );
      
      CREATE INDEX IF NOT EXISTS idx_deleted_games_reason ON deleted_games(reason);
    `);
    console.log('✅ Deleted games tracking table ready');
  } catch (e) {
    console.log('Deleted games migration error:', e.message);
  } finally {
    client.release();
  }
};

// Game leaderboard table - tracks points per user per game
export const runLeaderboardMigration = async () => {
  const client = await pool.connect();
  try {
    // First check if table exists and has the FK constraint issue
    const tableCheck = await client.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_name = 'game_leaderboard'
      );
    `);

    if (tableCheck.rows[0].exists) {
      // Try to drop the FK constraint if it exists
      try {
        await client.query(`
          ALTER TABLE game_leaderboard DROP CONSTRAINT IF EXISTS game_leaderboard_game_id_fkey;
        `);
        console.log('✅ Dropped FK constraint on game_leaderboard');
      } catch (e) {
        console.log('No FK constraint to drop or already dropped');
      }
    } else {
      // Create the table fresh without FK on game_id
      await client.query(`
        CREATE TABLE game_leaderboard (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id UUID REFERENCES users(id) ON DELETE CASCADE,
          game_id VARCHAR(100) NOT NULL,
          points INTEGER DEFAULT 0,
          play_time INTEGER DEFAULT 0,
          last_played TIMESTAMP DEFAULT NOW(),
          updated_at TIMESTAMP DEFAULT NOW(),
          UNIQUE(user_id, game_id)
        );
        
        CREATE INDEX idx_game_leaderboard_game ON game_leaderboard(game_id);
        CREATE INDEX idx_game_leaderboard_points ON game_leaderboard(game_id, points DESC);
        CREATE INDEX idx_game_leaderboard_user ON game_leaderboard(user_id);
      `);
      console.log('✅ Created game_leaderboard table');
    }

    console.log('✅ Game leaderboard table ready');
  } catch (e) {
    console.log('Leaderboard migration error:', e.message);
  } finally {
    client.release();
  }
};

// Stories table - 24h expiring stories
export const runStoriesMigration = async () => {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS stories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        media_url TEXT NOT NULL,
        media_type VARCHAR(20) DEFAULT 'image',
        caption TEXT,
        views INTEGER DEFAULT 0,
        expires_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );
      
      CREATE TABLE IF NOT EXISTS story_views (
        story_id UUID REFERENCES stories(id) ON DELETE CASCADE,
        viewer_id UUID REFERENCES users(id) ON DELETE CASCADE,
        viewed_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (story_id, viewer_id)
      );
      
      CREATE INDEX IF NOT EXISTS idx_stories_user ON stories(user_id);
      CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at);
      CREATE INDEX IF NOT EXISTS idx_story_views_story ON story_views(story_id);
    `);
    console.log('✅ Stories tables ready');
  } catch (e) {
    console.log('Stories migration error:', e.message);
  } finally {
    client.release();
  }
};


// ============================================
// PUSH NOTIFICATIONS / UTILS
// ============================================

export const getUserById = async (userId) => {
  const client = await pool.connect();
  try {
    const result = await client.query('SELECT id, username, display_name as "displayName", avatar FROM users WHERE id = $1', [userId]);
    return result.rows[0] || null;
  } finally {
    client.release();
  }
};

export const savePushToken = async (userId, token, deviceType = 'mobile') => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // A push token identifies one app install/device. If a tester logs into
    // multiple accounts on the same phone, move the token to the current user
    // instead of leaving it attached to old users and sending creation alerts
    // to whoever previously used that device.
    await client.query(
      'DELETE FROM push_tokens WHERE token = $1 AND user_id <> $2',
      [token, userId]
    );
    await client.query(
      `INSERT INTO push_tokens (user_id, token, device_type, last_used_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_id, token) 
       DO UPDATE SET last_used_at = NOW()`,
      [userId, token, deviceType]
    );
    await client.query('COMMIT');
    return { success: true };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

export const removePushToken = async (userId, token = null) => {
  const client = await pool.connect();
  try {
    if (token) {
      // Remove specific token
      await client.query(
        'DELETE FROM push_tokens WHERE user_id = $1 AND token = $2',
        [userId, token]
      );
    } else {
      // Remove all tokens for user (logout)
      await client.query(
        'DELETE FROM push_tokens WHERE user_id = $1',
        [userId]
      );
    }
    return { success: true };
  } finally {
    client.release();
  }
};

export const getPushTokens = async (userIds) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      'SELECT DISTINCT token FROM push_tokens WHERE user_id = ANY($1::uuid[])',
      [userIds]
    );
    return result.rows.map(row => row.token);
  } finally {
    client.release();
  }
};

export const getInactiveUsers = async (hoursInactive = 2) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT u.id, u.username, u.display_name,
              EXTRACT(HOUR FROM NOW() - COALESCE(MAX(s.created_at), u.created_at)) as hours_inactive
       FROM users u
       LEFT JOIN scores s ON u.id = s.user_id
       WHERE u.id IN (SELECT DISTINCT user_id FROM push_tokens)
       GROUP BY u.id
       HAVING COALESCE(MAX(s.created_at), u.created_at) < NOW() - INTERVAL '${hoursInactive} hours'`,
      []
    );
    return result.rows;
  } finally {
    client.release();
  }
};

// Get ALL users who have push tokens registered (for blast notifications)
export const getAllUsersWithTokens = async () => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT DISTINCT u.id, u.username, u.display_name
       FROM users u
       INNER JOIN push_tokens pt ON u.id = pt.user_id`
    );
    return result.rows;
  } finally {
    client.release();
  }
};

export const getUsersWithPendingRewards = async () => {
  const client = await pool.connect();
  try {
    // Users who haven't claimed today's reward
    const result = await client.query(
      `SELECT u.id, u.username, 100 as reward_amount
       FROM users u
       WHERE u.id IN (SELECT DISTINCT user_id FROM push_tokens)
         AND NOT EXISTS (
           SELECT 1 FROM points_transactions pt
           WHERE pt.user_id = u.id
             AND pt.type = 'daily_reward'
             AND pt.created_at::date = CURRENT_DATE
         )
       LIMIT 1000`,
      []
    );
    return result.rows;
  } finally {
    client.release();
  }
};

export const getUsersWithActiveFriends = async () => {
  const client = await pool.connect();
  try {
    // Users whose friends played in the last hour
    const result = await client.query(
      `SELECT u.id, u.username,
              ARRAY_AGG(DISTINCT fu.display_name) as active_friend_names
       FROM users u
       INNER JOIN followers f ON u.id = f.follower_id
       INNER JOIN users fu ON f.following_id = fu.id
       INNER JOIN scores s ON fu.id = s.user_id
       WHERE u.id IN (SELECT DISTINCT user_id FROM push_tokens)
         AND s.created_at > NOW() - INTERVAL '1 hour'
       GROUP BY u.id
       HAVING COUNT(DISTINCT fu.id) > 0
       LIMIT 100`,
      []
    );
    return result.rows;
  } finally {
    client.release();
  }
};
