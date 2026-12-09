import Database from 'better-sqlite3';

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'PAYING' | 'SOLD';

export interface ConcertRow {
  id: string;
  title: string;
  venue: string;
  starts_at: string;
  hold_ttl_seconds: number;
}

export interface SeatRow {
  id: string;
  concert_id: string;
  section: string;
  row_label: string;
  seat_number: number;
  price_cents: number;
  status: SeatStatus;
  hold_id: string | null;
  hold_token: string | null;
  hold_expires_at: number | null;
  booking_id: string | null;
}

export interface BookingRow {
  id: string;
  concert_id: string;
  hold_id: string;
  idempotency_key: string;
  customer_name: string;
  customer_email: string;
  total_cents: number;
  seat_ids_json: string;
  status: string;
  created_at: number;
}

export const DEFAULT_CONCERT_ID = 'show-1';

export function openDatabase(dbPath: string, holdTtlSeconds: number): Database.Database {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS concerts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      venue TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      hold_ttl_seconds INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS seats (
      id TEXT NOT NULL,
      concert_id TEXT NOT NULL REFERENCES concerts(id),
      section TEXT NOT NULL,
      row_label TEXT NOT NULL,
      seat_number INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('AVAILABLE', 'HELD', 'PAYING', 'SOLD')),
      hold_id TEXT,
      hold_token TEXT,
      hold_expires_at INTEGER,
      booking_id TEXT,
      PRIMARY KEY (concert_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_seats_concert_status ON seats (concert_id, status);
    CREATE INDEX IF NOT EXISTS idx_seats_hold_id ON seats (hold_id);

    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      concert_id TEXT NOT NULL REFERENCES concerts(id),
      hold_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      seat_ids_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('CONFIRMED')),
      created_at INTEGER NOT NULL
    );
  `);

  seedConcertsIfEmpty(db, holdTtlSeconds);
  return db;
}

function seedConcertsIfEmpty(db: Database.Database, holdTtlSeconds: number): void {
  const existing = db.prepare('SELECT id FROM concerts WHERE id = ?').get(DEFAULT_CONCERT_ID);
  if (existing) {
    db.prepare('UPDATE concerts SET hold_ttl_seconds = ?').run(holdTtlSeconds);
    return;
  }

  const insertConcert = db.prepare(`
    INSERT INTO concerts (id, title, venue, starts_at, hold_ttl_seconds)
    VALUES (?, ?, ?, ?, ?)
  `);

  const insertSeat = db.prepare(`
    INSERT INTO seats (id, concert_id, section, row_label, seat_number, price_cents, status)
    VALUES (?, ?, ?, ?, ?, ?, 'AVAILABLE')
  `);

  const concerts = [
    {
      id: 'show-1',
      title: 'Midnight Echoes — Stadium World Tour',
      venue: 'DY Patil Stadium, Mumbai',
      startsAt: '2026-12-20T19:30:00+05:30',
    },
    {
      id: 'show-2',
      title: 'Midnight Echoes — Stadium World Tour',
      venue: 'DY Patil Stadium, Mumbai',
      startsAt: '2026-12-22T19:30:00+05:30',
    },
    {
      id: 'show-3',
      title: 'Midnight Echoes — Finale Night',
      venue: 'DY Patil Stadium, Mumbai',
      startsAt: '2026-12-26T20:00:00+05:30',
    },
  ];

  // Prices stored in paise (minor INR units): ₹4,500 / ₹2,500 / ₹1,200
  const sections = [
    { name: 'VIP Floor', rows: ['A', 'B'], seatsPerRow: 10, priceCents: 450000 },
    { name: 'Lower Bowl', rows: ['C', 'D', 'E'], seatsPerRow: 10, priceCents: 250000 },
    { name: 'Upper Balcony', rows: ['F', 'G', 'H'], seatsPerRow: 10, priceCents: 120000 },
  ];

  const seed = db.transaction(() => {
    for (const concert of concerts) {
      insertConcert.run(
        concert.id,
        concert.title,
        concert.venue,
        concert.startsAt,
        holdTtlSeconds
      );

      for (const section of sections) {
        for (const row of section.rows) {
          for (let num = 1; num <= section.seatsPerRow; num++) {
            const seatId = `${row}${num}`;
            insertSeat.run(
              seatId,
              concert.id,
              section.name,
              row,
              num,
              section.priceCents
            );
          }
        }
      }
    }

    const now = Date.now();

    db.prepare(
      `UPDATE seats
       SET status = 'SOLD', booking_id = 'BK-SEED1001'
       WHERE concert_id = 'show-1' AND id IN ('A9', 'A10')`
    ).run();
    db.prepare(
      `INSERT INTO bookings (
         id, concert_id, hold_id, idempotency_key,
         customer_name, customer_email, total_cents, seat_ids_json, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
    ).run(
      'BK-SEED1001',
      'show-1',
      'seed-hold-1',
      'seed-idem-1',
      'Aarav Mehta',
      'aarav.mehta@example.in',
      900000,
      JSON.stringify(['A9', 'A10']),
      now - 180_000
    );

    db.prepare(
      `UPDATE seats
       SET status = 'SOLD', booking_id = 'BK-SEED1002'
       WHERE concert_id = 'show-1' AND id IN ('D9', 'D10')`
    ).run();
    db.prepare(
      `INSERT INTO bookings (
         id, concert_id, hold_id, idempotency_key,
         customer_name, customer_email, total_cents, seat_ids_json, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
    ).run(
      'BK-SEED1002',
      'show-1',
      'seed-hold-2',
      'seed-idem-2',
      'Priya Nair',
      'priya.nair@example.in',
      500000,
      JSON.stringify(['D9', 'D10']),
      now - 90_000
    );

    // Seed two HELD seats by another fan with a 90s expiry so Held -> Available auto-expiry is visible.
    db.prepare(
      `UPDATE seats
       SET status = 'HELD',
           hold_id = 'demo-other-fan-hold',
           hold_token = 'demo-other-fan-token',
           hold_expires_at = ?
       WHERE concert_id = 'show-1' AND id IN ('E9', 'E10')`
    ).run(now + 90_000);

    db.prepare(
      `UPDATE seats
       SET status = 'SOLD', booking_id = 'BK-SEED2001'
       WHERE concert_id = 'show-2' AND id IN ('B9', 'B10')`
    ).run();
    db.prepare(
      `INSERT INTO bookings (
         id, concert_id, hold_id, idempotency_key,
         customer_name, customer_email, total_cents, seat_ids_json, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
    ).run(
      'BK-SEED2001',
      'show-2',
      'seed-hold-3',
      'seed-idem-3',
      'Rohan Kapoor',
      'rohan.k@example.in',
      900000,
      JSON.stringify(['B9', 'B10']),
      now - 60_000
    );
  });

  seed();
}
