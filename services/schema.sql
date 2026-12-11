CREATE TABLE IF NOT EXISTS bookings (
  id uuid PRIMARY KEY,
  station text NOT NULL,
  fault text NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  booked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  valid_until timestamptz NOT NULL,
  http_status integer,
  span_id text NOT NULL,
  trace_id text NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  booking_id uuid PRIMARY KEY REFERENCES bookings(id),
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  paid_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS tickets (
  booking_id uuid PRIMARY KEY REFERENCES payments(booking_id),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recovered boolean NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  booking_id uuid NOT NULL REFERENCES bookings(id),
  name text NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS events_booking ON events(booking_id, id);
CREATE TABLE IF NOT EXISTS violations (
  booking_id uuid PRIMARY KEY REFERENCES bookings(id),
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  trace_id text NOT NULL
);
CREATE TABLE IF NOT EXISTS assurance_jobs (
  booking_id uuid PRIMARY KEY REFERENCES payments(booking_id),
  due_at timestamptz NOT NULL,
  checked_at timestamptz,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','unknown','verified','violated')),
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS assurance_jobs_due ON assurance_jobs(due_at) WHERE state IN ('pending','unknown');
CREATE TABLE IF NOT EXISTS refunds (
  booking_id uuid PRIMARY KEY REFERENCES payments(booking_id),
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  refunded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'app';
CREATE TABLE IF NOT EXISTS recovery_jobs (
  booking_id uuid PRIMARY KEY REFERENCES violations(booking_id),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','complete','escalated')),
  last_outcome text
);
CREATE INDEX IF NOT EXISTS recovery_jobs_due ON recovery_jobs(available_at) WHERE state='pending';
CREATE TABLE IF NOT EXISTS payment_outbox (
  booking_id uuid PRIMARY KEY REFERENCES payments(booking_id),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','suppressed','dead')),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);
CREATE INDEX IF NOT EXISTS payment_outbox_due ON payment_outbox(available_at) WHERE state='pending';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS request_key text;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_request_key ON bookings(request_key);
