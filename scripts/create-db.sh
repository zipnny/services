#!/usr/bin/env bash
# Single script: create PostgreSQL database + MVP schema for Exam Portal.
# Aligns with tester/TECH-GUIDE.md (§3) and current in-memory entities.
#
# Usage:
#   ./scripts/create-db.sh
#   DB_NAME=exam_portal DB_USER=postgres ./scripts/create-db.sh
#   DATABASE_URL=postgres://user:pass@localhost:5432/exam_portal ./scripts/create-db.sh
#
# Requires: psql on PATH. Creates the database if missing, then applies schema (idempotent).

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-5432}"
DB_USER="${DB_USER:-postgres}"
DB_PASSWORD="${DB_PASSWORD:-}"
DB_NAME="${DB_NAME:-exam_portal}"
ADMIN_DB="${ADMIN_DB:-postgres}"

export PGPASSWORD="${DB_PASSWORD}"

psql_admin() {
  if [[ -n "${DATABASE_URL:-}" ]]; then
    # Prefer URL for schema apply; for create-db we still need admin DB when name missing.
    psql "$1" -v ON_ERROR_STOP=1 "${@:2}"
  else
    psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$1" -v ON_ERROR_STOP=1 "${@:2}"
  fi
}

echo "==> Ensuring database '${DB_NAME}' exists…"

if [[ -n "${DATABASE_URL:-}" ]]; then
  # When DATABASE_URL points at target DB, try connect; if fail, create via admin URL pattern is ambiguous —
  # fall back to discrete host vars for CREATE DATABASE.
  if ! psql "$DATABASE_URL" -c 'SELECT 1' >/dev/null 2>&1; then
    echo "DATABASE_URL not reachable yet; creating via ${DB_HOST}/${ADMIN_DB}…"
    EXISTS=$(psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$ADMIN_DB" -Atqc \
      "SELECT 1 FROM pg_database WHERE datname = '${DB_NAME}'" || true)
    if [[ "$EXISTS" != "1" ]]; then
      psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$ADMIN_DB" -v ON_ERROR_STOP=1 \
        -c "CREATE DATABASE ${DB_NAME} WITH ENCODING 'UTF8' TEMPLATE template0;"
      echo "    created ${DB_NAME}"
    else
      echo "    already exists"
    fi
  else
    echo "    reachable via DATABASE_URL"
  fi
  TARGET_URL="$DATABASE_URL"
else
  EXISTS=$(psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$ADMIN_DB" -Atqc \
    "SELECT 1 FROM pg_database WHERE datname = '${DB_NAME}'" || true)
  if [[ "$EXISTS" != "1" ]]; then
    psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$ADMIN_DB" -v ON_ERROR_STOP=1 \
      -c "CREATE DATABASE ${DB_NAME} WITH ENCODING 'UTF8' TEMPLATE template0;"
    echo "    created ${DB_NAME}"
  else
    echo "    already exists"
  fi
  TARGET_URL=""
fi

run_schema() {
  if [[ -n "${TARGET_URL:-}" ]]; then
    psql "$TARGET_URL" -v ON_ERROR_STOP=1
  else
    psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1
  fi
}

echo "==> Applying schema…"

run_schema <<'SQL'
BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Shared trigger: updated_at
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Platform / orgs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orgs (
  id              text PRIMARY KEY,
  name            text NOT NULL,
  subdomain       text NOT NULL UNIQUE,
  whitelisted     boolean NOT NULL DEFAULT false,
  active          boolean NOT NULL DEFAULT true,
  brand           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS platform_config (
  id              text PRIMARY KEY DEFAULT 'platform',
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS feature_flags (
  id              text PRIMARY KEY DEFAULT 'default',
  flags           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS login_configs (
  id              text PRIMARY KEY,           -- subdomain or '_platform'
  tenant_id       text NOT NULL,
  tenant_name     text NOT NULL,
  subdomain       text NOT NULL DEFAULT '',
  active          boolean NOT NULL DEFAULT true,
  status          text NOT NULL DEFAULT 'published',
  version         integer NOT NULL DEFAULT 1,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS login_config_drafts (
  id              text PRIMARY KEY,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plan_templates (
  id              text PRIMARY KEY,
  name_en         text NOT NULL,
  name_hi         text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS signup_fields (
  id              text PRIMARY KEY,
  field_key       text NOT NULL UNIQUE,
  enabled         boolean NOT NULL DEFAULT true,
  required        boolean NOT NULL DEFAULT false,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order      integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cms_pages (
  id              text PRIMARY KEY,
  slug            text NOT NULL,
  org_id          text REFERENCES orgs(id) ON DELETE RESTRICT,
  title_en        text NOT NULL,
  title_hi        text,
  body_en         text,
  body_hi         text,
  published       boolean NOT NULL DEFAULT true,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug)
);

CREATE TABLE IF NOT EXISTS notification_templates (
  id              text PRIMARY KEY,
  org_id          text REFERENCES orgs(id) ON DELETE RESTRICT,
  template_key    text NOT NULL,
  subject_en      text,
  subject_hi      text,
  body_en         text,
  body_hi         text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, template_key)
);

-- ---------------------------------------------------------------------------
-- Auth / memberships (phone-first; multi-role + multi-institution)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id              text PRIMARY KEY,
  phone           text NOT NULL UNIQUE,
  name            text NOT NULL DEFAULT '',
  locale          text NOT NULL DEFAULT 'en',
  profile         jsonb NOT NULL DEFAULT '{}'::jsonb,
  extra_time_percent integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS otp_challenges (
  id              bigserial PRIMARY KEY,
  phone           text NOT NULL,
  code_hash       text NOT NULL,
  channel         text NOT NULL DEFAULT 'sms',
  attempts        integer NOT NULL DEFAULT 0,
  expires_at      timestamptz NOT NULL,
  consumed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_challenges_phone_idx ON otp_challenges (phone, created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token           text PRIMARY KEY,
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL,
  membership_id   text,
  org_id          text,
  permissions     jsonb,
  impersonator_id text,
  device_id       text,
  device_label    text,
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS memberships (
  id              text PRIMARY KEY,
  phone           text NOT NULL,
  name            text NOT NULL,
  institution_id  text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  institution_name text NOT NULL,
  subdomain       text,
  role            text NOT NULL CHECK (role IN (
                    'super_admin','admin','sub_admin','teacher','student','parent'
                  )),
  active          boolean NOT NULL DEFAULT true,
  permissions     jsonb,
  limits          jsonb,
  created_by_phone text,
  onboarder_phones text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX IF NOT EXISTS memberships_phone_idx ON memberships (phone) WHERE active;
CREATE INDEX IF NOT EXISTS memberships_org_role_idx ON memberships (institution_id, role) WHERE active;

-- ---------------------------------------------------------------------------
-- Teachers / configs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS teachers (
  id              text PRIMARY KEY,
  org_id          text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  phone           text NOT NULL,
  name            text NOT NULL,
  status          text NOT NULL DEFAULT 'active',
  bio_en          text,
  bio_hi          text,
  subjects_en     text,
  subjects_hi     text,
  rating          numeric(3,2) NOT NULL DEFAULT 0,
  rating_count    integer NOT NULL DEFAULT 0,
  kyc_verified    boolean NOT NULL DEFAULT false,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  UNIQUE (org_id, phone)
);

CREATE TABLE IF NOT EXISTS teacher_plans (
  id              text PRIMARY KEY,
  name_en         text NOT NULL,
  name_hi         text,
  limits          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS teacher_configs (
  teacher_id      text PRIMARY KEY REFERENCES teachers(id) ON DELETE CASCADE,
  org_id          text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  plan_id         text REFERENCES teacher_plans(id) ON DELETE SET NULL,
  rails           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS institution_configs (
  org_id          text PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
  teacher_defaults jsonb NOT NULL DEFAULT '{}'::jsonb,
  student_defaults jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS teacher_student_configs (
  teacher_id      text PRIMARY KEY REFERENCES teachers(id) ON DELETE CASCADE,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS student_user_configs (
  membership_id   text PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
  config          jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS teacher_ratings (
  id              bigserial PRIMARY KEY,
  teacher_id      text NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  user_id         text NOT NULL,
  stars           integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (teacher_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Question bank / papers
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS exam_categories (
  code            text PRIMARY KEY,
  label_en        text NOT NULL,
  label_hi        text,
  active          boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS question_bank (
  id              text PRIMARY KEY,
  org_id          text REFERENCES orgs(id) ON DELETE RESTRICT,
  owner_teacher_id text REFERENCES teachers(id) ON DELETE SET NULL,
  type            text NOT NULL,
  stem_en         text NOT NULL,
  stem_hi         text,
  options         jsonb NOT NULL DEFAULT '[]'::jsonb,
  correct_option_id text,
  correct_option_ids text[],
  numeric_answer  numeric(18,6),
  numeric_tolerance numeric(18,6),
  marks           numeric(10,3) NOT NULL DEFAULT 1,
  negative_marks  numeric(10,3) NOT NULL DEFAULT 0,
  topic_en        text,
  topic_hi        text,
  explanation_en  text,
  explanation_hi  text,
  meta            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS papers (
  id              text PRIMARY KEY,
  org_id          text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  owner_teacher_id text REFERENCES teachers(id) ON DELETE SET NULL,
  teacher_id      text REFERENCES teachers(id) ON DELETE SET NULL,
  teacher_name    text,
  title_en        text NOT NULL,
  title_hi        text,
  category        text NOT NULL REFERENCES exam_categories(code),
  languages       text[] NOT NULL DEFAULT ARRAY['en','hi'],
  duration_sec    integer NOT NULL DEFAULT 3600,
  price_paise     integer NOT NULL DEFAULT 0,
  seat_cap        integer,
  seats_left      integer,
  status          text NOT NULL DEFAULT 'draft',
  question_count  integer NOT NULL DEFAULT 0,
  preview_count   integer NOT NULL DEFAULT 0,
  is_pyq          boolean NOT NULL DEFAULT false,
  pyq_year        integer,
  pyq_session     text,
  is_certificate_test boolean NOT NULL DEFAULT false,
  certificate_min_percent numeric(5,2),
  certificate_only_once boolean NOT NULL DEFAULT false,
  certificate_title_en text,
  certificate_title_hi text,
  is_cbt_tutorial boolean NOT NULL DEFAULT false,
  cover_image_url text,
  instructions_en text,
  instructions_hi text,
  marking_scheme  jsonb NOT NULL DEFAULT '{}'::jsonb,
  integrity       jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX IF NOT EXISTS papers_org_status_idx ON papers (org_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS papers_teacher_idx ON papers (owner_teacher_id, status) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS paper_sections (
  id              text PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  title_en        text NOT NULL,
  title_hi        text,
  duration_sec    integer,
  sort_order      integer NOT NULL DEFAULT 0,
  question_ids    text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS paper_questions (
  id              bigserial PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  question_id     text NOT NULL REFERENCES question_bank(id) ON DELETE RESTRICT,
  sort_order      integer NOT NULL DEFAULT 0,
  section_id      text,
  UNIQUE (paper_id, question_id)
);

CREATE TABLE IF NOT EXISTS paper_snapshots (
  id              text PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE RESTRICT,
  version         integer NOT NULL DEFAULT 1,
  snapshot        jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (paper_id, version)
);

CREATE TABLE IF NOT EXISTS paper_edit_locks (
  paper_id        text PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  locked_by       text NOT NULL,
  locked_at       timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS hidden_papers (
  paper_id        text PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  reason          text,
  hidden_at       timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Series / study plans
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS series (
  id              text PRIMARY KEY,
  org_id          text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  owner_teacher_id text NOT NULL REFERENCES teachers(id) ON DELETE RESTRICT,
  teacher_id      text,
  title_en        text NOT NULL,
  title_hi        text,
  status          text NOT NULL DEFAULT 'draft',
  price_paise     integer NOT NULL DEFAULT 0,
  paper_ids       text[] NOT NULL DEFAULT '{}',
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS series_enrollments (
  id              text PRIMARY KEY,
  series_id       text NOT NULL REFERENCES series(id) ON DELETE RESTRICT,
  user_id         text NOT NULL,
  status          text NOT NULL DEFAULT 'active',
  payment_id      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (series_id, user_id)
);

CREATE TABLE IF NOT EXISTS study_plans (
  id              text PRIMARY KEY,
  org_id          text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  owner_teacher_id text NOT NULL REFERENCES teachers(id) ON DELETE RESTRICT,
  title_en        text NOT NULL,
  title_hi        text,
  status          text NOT NULL DEFAULT 'draft',
  items           jsonb NOT NULL DEFAULT '[]'::jsonb,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS study_plan_enrollments (
  id              text PRIMARY KEY,
  plan_id         text NOT NULL REFERENCES study_plans(id) ON DELETE RESTRICT,
  user_id         text NOT NULL,
  status          text NOT NULL DEFAULT 'active',
  progress        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, user_id)
);

-- ---------------------------------------------------------------------------
-- Entitlements / attempts / scoring
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS entitlements (
  id              text PRIMARY KEY,
  user_id         text NOT NULL,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE RESTRICT,
  source          text NOT NULL DEFAULT 'purchase',
  payment_id      text,
  amount_paise    integer NOT NULL DEFAULT 0,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, paper_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS entitlements_user_idx ON entitlements (user_id) WHERE active;

CREATE TABLE IF NOT EXISTS attempts (
  id              text PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE RESTRICT,
  snapshot_id     text REFERENCES paper_snapshots(id) ON DELETE RESTRICT,
  user_id         text NOT NULL,
  student_name    text,
  status          text NOT NULL DEFAULT 'in_progress',
  started_at      timestamptz NOT NULL DEFAULT now(),
  server_ends_at  timestamptz NOT NULL,
  submitted_at    timestamptz,
  device_id       text,
  question_order  text[],
  option_order    jsonb NOT NULL DEFAULT '{}'::jsonb,
  marked          text[] NOT NULL DEFAULT '{}',
  visited         text[] NOT NULL DEFAULT '{}',
  current_index   integer NOT NULL DEFAULT 0,
  dwell_ms        jsonb NOT NULL DEFAULT '{}'::jsonb,
  tab_switch_count integer NOT NULL DEFAULT 0,
  instructions_ack_at timestamptz,
  current_section_index integer,
  section_ends_at timestamptz,
  locked_section_ids text[] NOT NULL DEFAULT '{}',
  scratch_notes   text,
  result          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attempts_user_created_idx ON attempts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS attempts_paper_status_idx ON attempts (paper_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS attempts_one_in_progress_idx
  ON attempts (user_id, paper_id) WHERE status = 'in_progress';

CREATE TABLE IF NOT EXISTS attempt_answers (
  attempt_id      text NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id     text NOT NULL,
  response        jsonb NOT NULL DEFAULT '{}'::jsonb,
  client_seq      bigint,
  saved_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS answer_keys (
  id              text PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE RESTRICT,
  version         integer NOT NULL DEFAULT 1,
  keys            jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (paper_id, version)
);

CREATE TABLE IF NOT EXISTS scores (
  attempt_id      text PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE RESTRICT,
  user_id         text NOT NULL,
  raw_score       numeric(10,3) NOT NULL DEFAULT 0,
  max_score       numeric(10,3) NOT NULL DEFAULT 0,
  percent         numeric(7,3) NOT NULL DEFAULT 0,
  rank            integer,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  scored_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rank_jobs (
  id              bigserial PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'pending',
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);

CREATE TABLE IF NOT EXISTS objections (
  id              text PRIMARY KEY,
  attempt_id      text REFERENCES attempts(id) ON DELETE SET NULL,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE RESTRICT,
  question_id     text NOT NULL,
  user_id         text NOT NULL,
  message         text NOT NULL,
  status          text NOT NULL DEFAULT 'open',
  resolution      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS certificates (
  id              text PRIMARY KEY,
  attempt_id      text NOT NULL UNIQUE REFERENCES attempts(id) ON DELETE RESTRICT,
  user_id         text NOT NULL,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE RESTRICT,
  title_en        text,
  title_hi        text,
  percent         numeric(7,3),
  issued_at       timestamptz NOT NULL DEFAULT now(),
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS flashcard_reviews (
  id              text PRIMARY KEY,
  user_id         text NOT NULL,
  attempt_id      text,
  paper_id        text,
  question_id     text NOT NULL,
  review_status   text NOT NULL DEFAULT 'new',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, question_id, attempt_id)
);

-- ---------------------------------------------------------------------------
-- Money
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS coupons (
  id              text PRIMARY KEY,
  code            text NOT NULL UNIQUE,
  org_id          text REFERENCES orgs(id) ON DELETE RESTRICT,
  percent_off     numeric(5,2),
  amount_off_paise integer,
  active          boolean NOT NULL DEFAULT true,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payments (
  id              text PRIMARY KEY,
  user_id         text NOT NULL,
  paper_id        text REFERENCES papers(id) ON DELETE SET NULL,
  series_id       text REFERENCES series(id) ON DELETE SET NULL,
  provider        text NOT NULL DEFAULT 'demo',
  provider_payment_id text UNIQUE,
  amount_paise    integer NOT NULL DEFAULT 0,
  discount_paise  integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'created',
  coupon_code     text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoices (
  id              text PRIMARY KEY,
  org_id          text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  user_id         text NOT NULL,
  paper_id        text REFERENCES papers(id) ON DELETE SET NULL,
  teacher_id      text REFERENCES teachers(id) ON DELETE SET NULL,
  payment_id      text REFERENCES payments(id) ON DELETE SET NULL,
  amount_paise    integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'paid',
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoices_org_idx ON invoices (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payouts (
  id              text PRIMARY KEY,
  org_id          text NOT NULL REFERENCES orgs(id) ON DELETE RESTRICT,
  teacher_id      text REFERENCES teachers(id) ON DELETE SET NULL,
  amount_paise    integer NOT NULL DEFAULT 0,
  status          text NOT NULL DEFAULT 'pending',
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Social / support / audit
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wishlists (
  user_id         text NOT NULL,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, paper_id)
);

CREATE TABLE IF NOT EXISTS waitlists (
  id              bigserial PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  user_id         text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (paper_id, user_id)
);

CREATE TABLE IF NOT EXISTS discussions (
  id              text PRIMARY KEY,
  paper_id        text NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  user_id         text NOT NULL,
  body            text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS discussions_paper_idx ON discussions (paper_id, created_at DESC);

CREATE TABLE IF NOT EXISTS moderation_flags (
  id              text PRIMARY KEY,
  paper_id        text REFERENCES papers(id) ON DELETE SET NULL,
  user_id         text,
  reason          text,
  status          text NOT NULL DEFAULT 'open',
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id              text PRIMARY KEY,
  user_id         text NOT NULL,
  org_id          text REFERENCES orgs(id) ON DELETE SET NULL,
  subject         text NOT NULL,
  body            text,
  status          text NOT NULL DEFAULT 'open',
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id              bigserial PRIMARY KEY,
  action          text NOT NULL,
  summary_en      text,
  summary_hi      text,
  target          text,
  actor_id        text,
  actor_role      text,
  actor_phone     text,
  impersonator_id text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at DESC);

-- ---------------------------------------------------------------------------
-- updated_at triggers (core mutable tables)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'orgs','platform_config','feature_flags','login_configs','plan_templates','signup_fields',
    'cms_pages','notification_templates','users','memberships','teachers','teacher_plans',
    'teacher_configs','institution_configs','question_bank','papers','paper_sections','series',
    'series_enrollments','study_plans','study_plan_enrollments','attempts','objections',
    'flashcard_reviews','coupons','payments','invoices','payouts','moderation_flags','support_tickets'
  ]
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS trg_%s_updated ON %I; CREATE TRIGGER trg_%s_updated BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at();',
      t, t, t, t
    );
  END LOOP;
END $$;

COMMIT;

-- Seed exam categories used by the portal picker
INSERT INTO exam_categories (code, label_en, label_hi) VALUES
  ('school', 'School', 'स्कूल'),
  ('cbse', 'CBSE', 'सीबीएसई'),
  ('ssc', 'SSC', 'एसएससी'),
  ('banking', 'Banking', 'बैंकिंग'),
  ('jee', 'JEE', 'जेईई'),
  ('neet', 'NEET', 'नीट'),
  ('upsc', 'UPSC', 'यूपीएससी'),
  ('other', 'Other', 'अन्य')
ON CONFLICT (code) DO NOTHING;

SELECT 'exam_portal schema ready' AS status;
SQL

echo "==> Done."
echo "    DB_NAME=${DB_NAME}"
echo "    Connect: psql -h ${DB_HOST} -p ${DB_PORT} -U ${DB_USER} -d ${DB_NAME}"
echo "    Or set DATABASE_URL=postgres://${DB_USER}@${DB_HOST}:${DB_PORT}/${DB_NAME}"
