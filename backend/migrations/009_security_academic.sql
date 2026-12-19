CREATE TABLE auth_codes (
  code_hash    text        PRIMARY KEY,
  binding_hash text        NOT NULL,
  user_id      integer     NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL
);
ALTER TABLE assignment_roster ADD COLUMN withdrawn_at timestamptz;
ALTER TABLE debts DROP CONSTRAINT debts_status_check;
ALTER TABLE debts ADD CONSTRAINT debts_status_check CHECK (status IN ('open','closed','cancelled'));
ALTER TABLE debts ADD COLUMN cancel_reason varchar(255);
