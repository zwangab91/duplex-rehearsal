CREATE SCHEMA IF NOT EXISTS rehearsal;
REVOKE ALL ON SCHEMA rehearsal FROM PUBLIC;
CREATE TABLE IF NOT EXISTS rehearsal.members (
  id uuid PRIMARY KEY,
  disabled boolean NOT NULL DEFAULT false,
  invite_hash text UNIQUE,
  invite_expires timestamptz,
  session_hash text UNIQUE,
  session_expires timestamptz,
  stripe_customer text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Grant one non-renewing block of credits for a pilot or a paid Stripe period.
-- The database lock on the member and the monthly row serializes admissions.
CREATE TABLE IF NOT EXISTS rehearsal.grants (
  member_id uuid NOT NULL REFERENCES rehearsal.members(id),
  grant_key text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('pilot','subscription')),
  expires timestamptz NOT NULL,
  credits integer NOT NULL CHECK(credits BETWEEN 1 AND 1000),
  used integer NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND credits),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY(member_id, grant_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_paid_period ON rehearsal.grants(member_id) WHERE active AND kind='subscription';
CREATE TABLE IF NOT EXISTS rehearsal.budgets (
  month text PRIMARY KEY CHECK(month ~ '^[0-9]{4}-[0-9]{2}$'),
  ceiling integer NOT NULL CHECK(ceiling>=0),
  spent integer NOT NULL DEFAULT 0 CHECK(spent BETWEEN 0 AND ceiling),
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS rehearsal.runs (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES rehearsal.members(id),
  grant_key text NOT NULL,
  scenario text NOT NULL,
  month text NOT NULL REFERENCES rehearsal.budgets(month),
  cost integer NOT NULL CHECK(cost>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz NOT NULL,
  finished_at timestamptz,
  state text NOT NULL DEFAULT 'reserved'
);
CREATE INDEX IF NOT EXISTS active_runs ON rehearsal.runs(lease_until);
CREATE TABLE IF NOT EXISTS rehearsal.events (
  event_id text PRIMARY KEY,
  handled_at timestamptz NOT NULL DEFAULT now()
);
