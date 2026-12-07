CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), username text UNIQUE NOT NULL, display_name text NOT NULL,
 password_hash text NOT NULL, settings jsonb NOT NULL DEFAULT '{"theme":"system","removeAfter":3,"dailyGoal":20,"showPracticeProgress":true,"fontScale":1}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS banks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name text NOT NULL,description text NOT NULL DEFAULT '',color text NOT NULL DEFAULT 'mint',icon text NOT NULL DEFAULT 'book',auto_next boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS questions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bank_id uuid NOT NULL REFERENCES banks(id) ON DELETE CASCADE,position int NOT NULL,body jsonb NOT NULL);
ALTER TABLE questions ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS progress (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
 wrong boolean NOT NULL DEFAULT false,streak int NOT NULL DEFAULT 0,bookmarked boolean NOT NULL DEFAULT false,last_correct boolean,last_answered_at timestamptz,
 PRIMARY KEY(user_id,question_id)
);
ALTER TABLE progress ADD COLUMN IF NOT EXISTS practice_reset_at timestamptz;
-- 错题复习自己的重置点：和按题库练习的 practice_reset_at 分开，互不影响。
ALTER TABLE progress ADD COLUMN IF NOT EXISTS wrong_reset_at timestamptz;
CREATE TABLE IF NOT EXISTS attempts (
 id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
 answer jsonb NOT NULL,correct boolean NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Use insertion time for new answers waiting behind a practice reset; preserve all existing timestamps.
ALTER TABLE attempts ALTER COLUMN created_at SET DEFAULT clock_timestamp();
-- An attempt copied in by importing an exported bank points at the attempt it was
-- first made as; statistics count each origin once, so the old and new bank
-- together don't double the totals.
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS origin_id uuid;
CREATE TABLE IF NOT EXISTS ai_configs (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,base_url text NOT NULL,model text NOT NULL,
 encrypted_key text,max_tokens int NOT NULL DEFAULT 2048,temperature real NOT NULL DEFAULT 0.3,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS banks_user_idx ON banks(user_id);
CREATE INDEX IF NOT EXISTS questions_bank_idx ON questions(bank_id,position);
CREATE INDEX IF NOT EXISTS attempts_user_time_idx ON attempts(user_id,created_at);
CREATE INDEX IF NOT EXISTS progress_wrong_idx ON progress(user_id) WHERE wrong;

CREATE TABLE IF NOT EXISTS bank_practice_positions (
 bank_id uuid PRIMARY KEY REFERENCES banks(id) ON DELETE CASCADE,
 question_id uuid REFERENCES questions(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS attempts_question_latest_idx ON attempts(user_id,question_id,created_at DESC,id DESC);

-- Pending AI requests only; existing answers and progress stay unchanged.
CREATE TABLE IF NOT EXISTS ai_grading_jobs (
 attempt_id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
 request_hash text NOT NULL,token uuid NOT NULL,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- One AI conversation per user and question bank, so follow-up questions keep
-- their thread while the user moves between the bank's questions.
CREATE TABLE IF NOT EXISTS ai_conversations (
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 bank_id uuid NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
 messages jsonb NOT NULL DEFAULT '[]'::jsonb,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id, bank_id)
);
