CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL
);

CREATE TABLE sessions (
  digest text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id),
  expires_at timestamptz NOT NULL
);

CREATE TABLE groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  group_id uuid NOT NULL REFERENCES groups(id),
  account_id uuid NOT NULL REFERENCES accounts(id),
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  PRIMARY KEY (group_id, account_id)
);

CREATE TABLE invites (
  digest text PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES groups(id),
  expires_at timestamptz NOT NULL
);

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  creator_id uuid NOT NULL,
  title text NOT NULL,
  date date NOT NULL,
  total integer NOT NULL CHECK (total > 0),
  mode text NOT NULL CHECK (mode IN ('equal', 'exact', 'percentage', 'shares')),
  payers jsonb NOT NULL,
  participants jsonb NOT NULL,
  allocations jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  FOREIGN KEY (group_id, creator_id) REFERENCES memberships(group_id, account_id)
);

CREATE TABLE repayments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  creator_id uuid NOT NULL,
  from_id uuid NOT NULL,
  to_id uuid NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (from_id <> to_id),
  FOREIGN KEY (group_id, creator_id) REFERENCES memberships(group_id, account_id),
  FOREIGN KEY (group_id, from_id) REFERENCES memberships(group_id, account_id),
  FOREIGN KEY (group_id, to_id) REFERENCES memberships(group_id, account_id)
);

CREATE INDEX memberships_account ON memberships (account_id);
CREATE INDEX expenses_group ON expenses (group_id, date DESC) WHERE deleted_at IS NULL;
CREATE INDEX repayments_group ON repayments (group_id, date DESC) WHERE deleted_at IS NULL;
CREATE INDEX sessions_expiry ON sessions (expires_at);
