export type SeatStatus = 'AVAILABLE' | 'HELD' | 'SOLD';

export interface PublicSeat {
  id: string;
  section: string;
  rowLabel: string;
  seatNumber: number;
  priceCents: number;
  status: SeatStatus;
  holdId: string | null;
  holdExpiresAt: number | null;
}

export interface ConcertInfo {
  id: string;
  title: string;
  venue: string;
  startsAt: string;
  holdTtlSeconds: number;
  maxSeatsPerHold: number;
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
  concert: ConcertInfo;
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

export interface ActiveHold {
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
