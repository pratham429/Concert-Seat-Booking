import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Config } from './config.js';
import {
  DEFAULT_CONCERT_ID,
  type BookingRow,
  type ConcertRow,
  type SeatRow,
} from './db.js';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface PublicSeat {
  id: string;
  section: string;
  rowLabel: string;
  seatNumber: number;
  priceCents: number;
  status: 'AVAILABLE' | 'HELD' | 'SOLD';
  holdId: string | null;
  holdExpiresAt: number | null;
}

export interface ShowSummary {
  id: string;
  title: string;
  venue: string;
  startsAt: string;
  availableCount: number;
  totalCount: number;
}

export interface ConcertSnapshot {
  concert: {
    id: string;
    title: string;
    venue: string;
    startsAt: string;
    holdTtlSeconds: number;
    maxSeatsPerHold: number;
  };
  shows: ShowSummary[];
  summary: {
    total: number;
    available: number;
    held: number;
    sold: number;
  };
  seats: PublicSeat[];
  serverTime: number;
}

export interface HoldResult {
  concertId: string;
  holdId: string;
  holdToken: string;
  expiresAt: number;
  ttlMs: number;
  totalCents: number;
  seats: PublicSeat[];
}

export interface BookingConfirmation {
  id: string;
  concertId: string;
  holdId: string;
  customerName: string;
  customerEmail: string;
  totalCents: number;
  seatIds: string[];
  status: string;
  createdAt: number;
  idempotentReplay?: boolean;
}

export type PaymentOutcome = 'success' | 'decline' | 'timeout';

export interface PaymentGateway {
  charge(params: {
    amountCents: number;
    idempotencyKey: string;
    simulateOutcome?: PaymentOutcome;
  }): Promise<{ chargeId: string }>;
}

export const defaultPaymentGateway: PaymentGateway = {
  async charge({ simulateOutcome = 'success' }) {
    await new Promise((resolve) => setTimeout(resolve, 40));

    if (simulateOutcome === 'decline') {
      throw new AppError(
        402,
        'PAYMENT_DECLINED',
        'Payment was declined by the card issuer. Your seats remain held until the timer expires.'
      );
    }

    if (simulateOutcome === 'timeout') {
      throw new AppError(
        504,
        'PAYMENT_GATEWAY_TIMEOUT',
        'Payment gateway timed out before charging your card. Please retry.'
      );
    }

    return { chargeId: `chg_${crypto.randomBytes(8).toString('hex')}` };
  },
};

function toPublicSeat(row: SeatRow): PublicSeat {
  const status = row.status === 'PAYING' ? 'HELD' : row.status;
  return {
    id: row.id,
    section: row.section,
    rowLabel: row.row_label,
    seatNumber: row.seat_number,
    priceCents: row.price_cents,
    status,
    holdId: status === 'HELD' ? row.hold_id : null,
    holdExpiresAt: status === 'HELD' ? row.hold_expires_at : null,
  };
}

function toBookingConfirmation(row: BookingRow, idempotentReplay = false): BookingConfirmation {
  return {
    id: row.id,
    concertId: row.concert_id,
    holdId: row.hold_id,
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    totalCents: row.total_cents,
    seatIds: JSON.parse(row.seat_ids_json) as string[],
    status: row.status,
    createdAt: row.created_at,
    idempotentReplay,
  };
}

export class BookingService {
  private readonly payingSafetyBufferMs = 30_000;

  constructor(
    private readonly db: Database.Database,
    private readonly config: Config,
    private readonly paymentGateway: PaymentGateway = defaultPaymentGateway
  ) {}

  sweepExpiredHolds(now = Date.now()): string[] {
    const run = this.db.transaction(() => {
      const expired = this.db
        .prepare(
          `SELECT id FROM seats
           WHERE (status = 'HELD' AND hold_expires_at <= ?)
              OR (status = 'PAYING' AND hold_expires_at <= ?)`
        )
        .all(now, now - this.payingSafetyBufferMs) as { id: string }[];

      if (expired.length === 0) {
        return [];
      }

      this.db
        .prepare(
          `UPDATE seats
           SET status = 'AVAILABLE',
               hold_id = NULL,
               hold_token = NULL,
               hold_expires_at = NULL
           WHERE (status = 'HELD' AND hold_expires_at <= ?)
              OR (status = 'PAYING' AND hold_expires_at <= ?)`
        )
        .run(now, now - this.payingSafetyBufferMs);

      return expired.map((r) => r.id);
    });

    return run.immediate();
  }

  getConcertSnapshot(concertId = DEFAULT_CONCERT_ID, now = Date.now()): ConcertSnapshot {
    const read = this.db.transaction(() => {
      this.expireInline(now);

      const concert = this.db
        .prepare('SELECT * FROM concerts WHERE id = ?')
        .get(concertId) as ConcertRow | undefined;

      if (!concert) {
        throw new AppError(404, 'CONCERT_NOT_FOUND', 'Concert show not found.');
      }

      const showsRows = this.db
        .prepare(
          `SELECT c.id, c.title, c.venue, c.starts_at,
                  COUNT(s.id) AS total_count,
                  SUM(CASE WHEN s.status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available_count
           FROM concerts c
           LEFT JOIN seats s ON s.concert_id = c.id
           GROUP BY c.id
           ORDER BY c.starts_at ASC`
        )
        .all() as Array<{
          id: string;
          title: string;
          venue: string;
          starts_at: string;
          total_count: number;
          available_count: number;
        }>;

      const rows = this.db
        .prepare(
          `SELECT * FROM seats
           WHERE concert_id = ?
           ORDER BY row_label ASC, seat_number ASC`
        )
        .all(concertId) as SeatRow[];

      const seats = rows.map(toPublicSeat);
      let available = 0;
      let held = 0;
      let sold = 0;
      for (const seat of seats) {
        if (seat.status === 'AVAILABLE') available++;
        else if (seat.status === 'HELD') held++;
        else sold++;
      }

      return {
        concert: {
          id: concert.id,
          title: concert.title,
          venue: concert.venue,
          startsAt: concert.starts_at,
          holdTtlSeconds: Math.round(this.config.holdTtlMs / 1000),
          maxSeatsPerHold: this.config.maxSeatsPerHold,
        },
        shows: showsRows.map((s) => ({
          id: s.id,
          title: s.title,
          venue: s.venue,
          startsAt: s.starts_at,
          availableCount: s.available_count ?? 0,
          totalCount: s.total_count ?? 0,
        })),
        summary: {
          total: seats.length,
          available,
          held,
          sold,
        },
        seats,
        serverTime: now,
      };
    });

    return read.immediate();
  }

  holdSeats(rawSeatIds: string[], concertId = DEFAULT_CONCERT_ID, now = Date.now()): HoldResult {
    const seatIds = Array.from(
      new Set(rawSeatIds.map((id) => id.trim()).filter((id) => id.length > 0))
    );

    if (seatIds.length === 0) {
      throw new AppError(400, 'EMPTY_SELECTION', 'Select at least one seat to hold.');
    }

    if (seatIds.length > this.config.maxSeatsPerHold) {
      throw new AppError(
        400,
        'TOO_MANY_SEATS',
        `You can hold at most ${this.config.maxSeatsPerHold} seats at once.`
      );
    }

    const placeholders = seatIds.map(() => '?').join(', ');

    const acquire = this.db.transaction(() => {
      this.expireInline(now);

      const found = this.db
        .prepare(
          `SELECT * FROM seats
           WHERE concert_id = ? AND id IN (${placeholders})
           ORDER BY row_label ASC, seat_number ASC`
        )
        .all(concertId, ...seatIds) as SeatRow[];

      if (found.length !== seatIds.length) {
        const foundIds = new Set(found.map((s) => s.id));
        const missing = seatIds.filter((id) => !foundIds.has(id));
        throw new AppError(404, 'SEAT_NOT_FOUND', `Unknown seat(s): ${missing.join(', ')}`, {
          missingSeatIds: missing,
        });
      }

      const unavailable = found.filter((s) => s.status !== 'AVAILABLE');
      if (unavailable.length > 0) {
        const unavailableIds = unavailable.map((s) => s.id);
        throw new AppError(
          409,
          'SEATS_UNAVAILABLE',
          `Seat(s) ${unavailableIds.join(', ')} are no longer available.`,
          { unavailableSeatIds: unavailableIds }
        );
      }

      const holdId = crypto.randomUUID();
      const holdToken = crypto.randomBytes(16).toString('hex');
      const expiresAt = now + this.config.holdTtlMs;

      const updateResult = this.db
        .prepare(
          `UPDATE seats
           SET status = 'HELD',
               hold_id = ?,
               hold_token = ?,
               hold_expires_at = ?
           WHERE concert_id = ? AND id IN (${placeholders}) AND status = 'AVAILABLE'`
        )
        .run(holdId, holdToken, expiresAt, concertId, ...seatIds);

      if (updateResult.changes !== seatIds.length) {
        throw new AppError(
          409,
          'SEATS_UNAVAILABLE',
          'One or more selected seats were just claimed by another fan.'
        );
      }

      const heldRows = this.db
        .prepare(
          `SELECT * FROM seats
           WHERE concert_id = ? AND id IN (${placeholders})
           ORDER BY row_label ASC, seat_number ASC`
        )
        .all(concertId, ...seatIds) as SeatRow[];

      const totalCents = heldRows.reduce((sum, s) => sum + s.price_cents, 0);

      return {
        concertId,
        holdId,
        holdToken,
        expiresAt,
        ttlMs: this.config.holdTtlMs,
        totalCents,
        seats: heldRows.map(toPublicSeat),
      };
    });

    return acquire.immediate();
  }

  releaseHold(
    holdId: string,
    holdToken: string,
    concertId = DEFAULT_CONCERT_ID,
    now = Date.now()
  ): { releasedSeatIds: string[] } {
    if (!holdId || !holdToken) {
      throw new AppError(400, 'INVALID_HOLD', 'holdId and holdToken are required.');
    }

    const release = this.db.transaction(() => {
      this.expireInline(now);

      const seats = this.db
        .prepare('SELECT * FROM seats WHERE concert_id = ? AND hold_id = ?')
        .all(concertId, holdId) as SeatRow[];

      if (seats.length === 0) {
        return { releasedSeatIds: [] };
      }

      if (seats.some((s) => s.hold_token !== holdToken)) {
        throw new AppError(403, 'INVALID_HOLD_TOKEN', 'Invalid hold token.');
      }

      if (seats.some((s) => s.status === 'PAYING')) {
        throw new AppError(
          409,
          'PAYMENT_IN_PROGRESS',
          'Cannot release hold while payment is being processed.'
        );
      }

      this.db
        .prepare(
          `UPDATE seats
           SET status = 'AVAILABLE',
               hold_id = NULL,
               hold_token = NULL,
               hold_expires_at = NULL
           WHERE concert_id = ? AND hold_id = ? AND status = 'HELD'`
        )
        .run(concertId, holdId);

      return { releasedSeatIds: seats.map((s) => s.id) };
    });

    return release.immediate();
  }

  async payForHold(params: {
    concertId?: string;
    holdId: string;
    holdToken: string;
    idempotencyKey: string;
    customerName: string;
    customerEmail: string;
    simulateOutcome?: PaymentOutcome;
  }): Promise<BookingConfirmation> {
    const concertId = params.concertId?.trim() || DEFAULT_CONCERT_ID;
    const holdId = params.holdId?.trim();
    const holdToken = params.holdToken?.trim();
    const idempotencyKey = params.idempotencyKey?.trim();
    const customerName = params.customerName?.trim();
    const customerEmail = params.customerEmail?.trim().toLowerCase();

    if (!holdId || !holdToken || !idempotencyKey) {
      throw new AppError(
        400,
        'MISSING_PAYMENT_FIELDS',
        'holdId, holdToken, and idempotencyKey are required.'
      );
    }

    if (!customerName || customerName.length < 2) {
      throw new AppError(400, 'INVALID_CUSTOMER_NAME', 'Enter your full name (at least 2 characters).');
    }

    if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      throw new AppError(400, 'INVALID_CUSTOMER_EMAIL', 'Enter a valid email address.');
    }

    const startTime = Date.now();

    const lockResult = this.db.transaction(() => {
      const existingBooking = this.db
        .prepare('SELECT * FROM bookings WHERE idempotency_key = ?')
        .get(idempotencyKey) as BookingRow | undefined;

      if (existingBooking) {
        if (existingBooking.hold_id !== holdId) {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'This idempotency key was already used for a different hold.'
          );
        }
        return { existingBooking, lockedSeats: null as SeatRow[] | null, originalExpiresAt: 0 };
      }

      this.expireInline(startTime);

      const seats = this.db
        .prepare(
          `SELECT * FROM seats
           WHERE concert_id = ? AND hold_id = ?
           ORDER BY row_label ASC, seat_number ASC`
        )
        .all(concertId, holdId) as SeatRow[];

      if (seats.length === 0) {
        const alreadyBooked = this.db
          .prepare('SELECT id FROM bookings WHERE hold_id = ?')
          .get(holdId) as { id: string } | undefined;

        if (alreadyBooked) {
          throw new AppError(
            409,
            'HOLD_ALREADY_PAID',
            'This hold has already been converted into a confirmed booking.'
          );
        }

        throw new AppError(
          410,
          'HOLD_EXPIRED',
          'Your hold has expired and the seats were released. No payment was charged.'
        );
      }

      if (seats.some((s) => s.hold_token !== holdToken)) {
        throw new AppError(403, 'INVALID_HOLD_TOKEN', 'Hold token does not match.');
      }

      if (seats.some((s) => s.status === 'PAYING')) {
        throw new AppError(
          409,
          'PAYMENT_IN_PROGRESS',
          'A payment for this hold is already in progress.'
        );
      }

      if (seats.some((s) => s.status !== 'HELD' || (s.hold_expires_at ?? 0) <= startTime)) {
        throw new AppError(
          410,
          'HOLD_EXPIRED',
          'Your hold has expired. No payment was charged.'
        );
      }

      const originalExpiresAt = Math.min(...seats.map((s) => s.hold_expires_at ?? startTime));
      const processingDeadline = Math.max(originalExpiresAt, startTime + this.payingSafetyBufferMs);

      const lockUpdate = this.db
        .prepare(
          `UPDATE seats
           SET status = 'PAYING',
               hold_expires_at = ?
           WHERE concert_id = ? AND hold_id = ? AND hold_token = ? AND status = 'HELD'`
        )
        .run(processingDeadline, concertId, holdId, holdToken);

      if (lockUpdate.changes !== seats.length) {
        throw new AppError(
          409,
          'HOLD_STATE_CHANGED',
          'Hold state changed before payment could begin. No payment was charged.'
        );
      }

      return {
        existingBooking: undefined,
        lockedSeats: seats,
        originalExpiresAt,
      };
    }).immediate();

    if (lockResult.existingBooking) {
      return toBookingConfirmation(lockResult.existingBooking, true);
    }

    const lockedSeats = lockResult.lockedSeats!;
    const totalCents = lockedSeats.reduce((sum, s) => sum + s.price_cents, 0);

    try {
      await this.paymentGateway.charge({
        amountCents: totalCents,
        idempotencyKey,
        simulateOutcome: params.simulateOutcome,
      });
    } catch (error) {
      this.revertPayingSeats(concertId, holdId, lockResult.originalExpiresAt);
      throw error;
    }

    const finalize = this.db.transaction(() => {
      const bookingId = `BK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const seatIds = lockedSeats.map((s) => s.id);
      const createdAt = Date.now();

      const updateSeats = this.db
        .prepare(
          `UPDATE seats
           SET status = 'SOLD',
               booking_id = ?,
               hold_token = NULL,
               hold_expires_at = NULL
           WHERE concert_id = ? AND hold_id = ? AND status = 'PAYING'`
        )
        .run(bookingId, concertId, holdId);

      if (updateSeats.changes !== lockedSeats.length) {
        throw new AppError(
          500,
          'FINALIZATION_FAILED',
          'Could not finalize seat ownership after payment.'
        );
      }

      this.db
        .prepare(
          `INSERT INTO bookings (
             id, concert_id, hold_id, idempotency_key,
             customer_name, customer_email, total_cents, seat_ids_json, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
        )
        .run(
          bookingId,
          concertId,
          holdId,
          idempotencyKey,
          customerName,
          customerEmail,
          totalCents,
          JSON.stringify(seatIds),
          createdAt
        );

      return {
        id: bookingId,
        concertId,
        holdId,
        customerName,
        customerEmail,
        totalCents,
        seatIds,
        status: 'CONFIRMED',
        createdAt,
        idempotentReplay: false,
      } satisfies BookingConfirmation;
    });

    return finalize.immediate();
  }

  listRecentBookings(concertId = DEFAULT_CONCERT_ID, limit = 20): BookingConfirmation[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM bookings
         WHERE concert_id = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(concertId, limit) as BookingRow[];

    return rows.map((row) => toBookingConfirmation(row));
  }

  private revertPayingSeats(concertId: string, holdId: string, originalExpiresAt: number): void {
    const now = Date.now();
    const revert = this.db.transaction(() => {
      if (originalExpiresAt > now) {
        this.db
          .prepare(
            `UPDATE seats
             SET status = 'HELD',
                 hold_expires_at = ?
             WHERE concert_id = ? AND hold_id = ? AND status = 'PAYING'`
          )
          .run(originalExpiresAt, concertId, holdId);
      } else {
        this.db
          .prepare(
            `UPDATE seats
             SET status = 'AVAILABLE',
                 hold_id = NULL,
                 hold_token = NULL,
                 hold_expires_at = NULL
             WHERE concert_id = ? AND hold_id = ? AND status = 'PAYING'`
          )
          .run(concertId, holdId);
      }
    });

    revert.immediate();
  }

  private expireInline(now: number): void {
    this.db
      .prepare(
        `UPDATE seats
         SET status = 'AVAILABLE',
             hold_id = NULL,
             hold_token = NULL,
             hold_expires_at = NULL
         WHERE (status = 'HELD' AND hold_expires_at <= ?)
            OR (status = 'PAYING' AND hold_expires_at <= ?)`
      )
      .run(now, now - this.payingSafetyBufferMs);
  }
}
