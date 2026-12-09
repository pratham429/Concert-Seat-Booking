export interface Config {
  port: number;
  dbPath: string;
  holdTtlMs: number;
  maxSeatsPerHold: number;
  sweepIntervalMs: number;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const holdTtlSeconds = Number(process.env.HOLD_TTL_SECONDS ?? 120);
  const maxSeatsPerHold = Number(process.env.MAX_SEATS_PER_HOLD ?? 6);
  const sweepIntervalMs = Number(process.env.SWEEP_INTERVAL_MS ?? 2000);
  const port = Number(process.env.PORT ?? 3001);

  return {
    port: Number.isFinite(port) && port > 0 ? port : 3001,
    dbPath: process.env.DB_PATH ?? './concert-booking.db',
    holdTtlMs: (Number.isFinite(holdTtlSeconds) && holdTtlSeconds > 0 ? holdTtlSeconds : 120) * 1000,
    maxSeatsPerHold: Number.isFinite(maxSeatsPerHold) && maxSeatsPerHold > 0 ? maxSeatsPerHold : 6,
    sweepIntervalMs: Number.isFinite(sweepIntervalMs) && sweepIntervalMs >= 250 ? sweepIntervalMs : 2000,
    ...overrides,
  };
}
