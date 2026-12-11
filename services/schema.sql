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
