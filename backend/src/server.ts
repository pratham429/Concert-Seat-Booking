import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import { loadConfig, type Config } from './config.js';
import { DEFAULT_CONCERT_ID, openDatabase } from './db.js';
import {
  AppError,
  BookingService,
  defaultPaymentGateway,
  type PaymentGateway,
  type PaymentOutcome,
} from './bookingService.js';
import { SeatEventBus } from './sse.js';

export interface AppInstance {
  app: express.Express;
  service: BookingService;
  events: SeatEventBus;
  startSweeper: () => void;
  close: () => void;
}

const VALID_OUTCOMES = new Set<PaymentOutcome>(['success', 'decline', 'timeout']);

export function createApp(
  configOverrides: Partial<Config> = {},
  paymentGateway: PaymentGateway = defaultPaymentGateway
): AppInstance {
  const config = loadConfig(configOverrides);
  const db = openDatabase(config.dbPath, Math.round(config.holdTtlMs / 1000));
  const service = new BookingService(db, config, paymentGateway);
  const events = new SeatEventBus();

  const app = express();
  app.use(cors());
  app.use(express.json());

  let sweeperTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;

  const broadcastUpdate = (reason: string) => {
    events.broadcast('seats-updated', {
      reason,
      serverTime: Date.now(),
    });
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, serverTime: Date.now() });
  });

  app.get('/api/concert', (req, res, next) => {
    try {
      const concertId =
        typeof req.query.concertId === 'string' && req.query.concertId.trim()
          ? req.query.concertId.trim()
          : DEFAULT_CONCERT_ID;
      const snapshot = service.getConcertSnapshot(concertId);
      res.json(snapshot);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ serverTime: Date.now() })}\n\n`);
    const unsubscribe = events.subscribe(res);

    req.on('close', () => {
      unsubscribe();
    });
  });

  app.post('/api/holds', (req, res, next) => {
    try {
      const seatIds = req.body?.seatIds;
      const concertId =
        typeof req.body?.concertId === 'string' && req.body.concertId.trim()
          ? req.body.concertId.trim()
          : DEFAULT_CONCERT_ID;
      if (!Array.isArray(seatIds) || !seatIds.every((id) => typeof id === 'string')) {
        throw new AppError(400, 'INVALID_PAYLOAD', 'seatIds must be an array of seat IDs.');
      }

      const hold = service.holdSeats(seatIds, concertId);
      broadcastUpdate('hold-created');
      res.status(201).json(hold);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/holds/release', (req, res, next) => {
    try {
      const { holdId, holdToken, concertId } = req.body ?? {};
      if (typeof holdId !== 'string' || typeof holdToken !== 'string') {
        throw new AppError(400, 'INVALID_PAYLOAD', 'holdId and holdToken must be strings.');
      }

      const targetConcertId =
        typeof concertId === 'string' && concertId.trim() ? concertId.trim() : DEFAULT_CONCERT_ID;
      const result = service.releaseHold(holdId, holdToken, targetConcertId);
      if (result.releasedSeatIds.length > 0) {
        broadcastUpdate('hold-released');
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/bookings/pay', async (req, res, next) => {
    try {
      const {
        concertId,
        holdId,
        holdToken,
        idempotencyKey,
        customerName,
        customerEmail,
        simulateOutcome,
      } = req.body ?? {};

      if (
        typeof holdId !== 'string' ||
        typeof holdToken !== 'string' ||
        typeof idempotencyKey !== 'string' ||
        typeof customerName !== 'string' ||
        typeof customerEmail !== 'string'
      ) {
        throw new AppError(
          400,
          'INVALID_PAYLOAD',
          'holdId, holdToken, idempotencyKey, customerName, and customerEmail are required.'
        );
      }

      let outcome: PaymentOutcome | undefined;
      if (simulateOutcome !== undefined) {
        if (typeof simulateOutcome !== 'string' || !VALID_OUTCOMES.has(simulateOutcome as PaymentOutcome)) {
          throw new AppError(
            400,
            'INVALID_OUTCOME',
            'simulateOutcome must be one of: success, decline, timeout.'
          );
        }
        outcome = simulateOutcome as PaymentOutcome;
      }

      const targetConcertId =
        typeof concertId === 'string' && concertId.trim() ? concertId.trim() : DEFAULT_CONCERT_ID;

      const booking = await service.payForHold({
        concertId: targetConcertId,
        holdId,
        holdToken,
        idempotencyKey,
        customerName,
        customerEmail,
        simulateOutcome: outcome,
      });

      broadcastUpdate('booking-confirmed');
      res.status(booking.idempotentReplay ? 200 : 201).json(booking);
    } catch (error) {
      broadcastUpdate('payment-attempted');
      next(error);
    }
  });

  app.get('/api/bookings', (req, res) => {
    const concertId =
      typeof req.query.concertId === 'string' && req.query.concertId.trim()
        ? req.query.concertId.trim()
        : DEFAULT_CONCERT_ID;
    res.json({ bookings: service.listRecentBookings(concertId) });
  });

  const frontendDist = path.resolve(process.cwd(), '..', 'frontend', 'dist');
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ?? {}),
        },
      });
      return;
    }

    console.error('Unhandled server error:', err);
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
      },
    });
  });

  const startSweeper = () => {
    if (sweeperTimer) return;

    sweeperTimer = setInterval(() => {
      const released = service.sweepExpiredHolds();
      if (released.length > 0) {
        broadcastUpdate('holds-expired');
      }
    }, config.sweepIntervalMs);
    sweeperTimer.unref();

    heartbeatTimer = setInterval(() => {
      events.broadcast('heartbeat', { serverTime: Date.now() });
    }, 25_000);
    heartbeatTimer.unref();
  };

  const close = () => {
    if (sweeperTimer) {
      clearInterval(sweeperTimer);
      sweeperTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    events.closeAll();
    db.close();
  };

  return { app, service, events, startSweeper, close };
}
