import type { ActiveHold, BookingConfirmation, ConcertSnapshot } from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly unavailableSeatIds?: string[]
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const err = body?.error;
    throw new ApiError(
      response.status,
      err?.code ?? 'REQUEST_FAILED',
      err?.message ?? `Request failed (${response.status})`,
      Array.isArray(err?.unavailableSeatIds) ? err.unavailableSeatIds : undefined
    );
  }

  return body as T;
}

export function fetchConcert(concertId?: string): Promise<ConcertSnapshot> {
  const query = concertId ? `?concertId=${encodeURIComponent(concertId)}` : '';
  return request<ConcertSnapshot>(`/api/concert${query}`);
}

export function holdSeats(seatIds: string[], concertId: string): Promise<ActiveHold> {
  return request<ActiveHold>('/api/holds', {
    method: 'POST',
    body: JSON.stringify({ seatIds, concertId }),
  });
}

export function releaseHold(
  holdId: string,
  holdToken: string,
  concertId: string
): Promise<{ releasedSeatIds: string[] }> {
  return request<{ releasedSeatIds: string[] }>('/api/holds/release', {
    method: 'POST',
    body: JSON.stringify({ holdId, holdToken, concertId }),
  });
}

export function payForHold(params: {
  concertId: string;
  holdId: string;
  holdToken: string;
  idempotencyKey: string;
  customerName: string;
  customerEmail: string;
}): Promise<BookingConfirmation> {
  return request<BookingConfirmation>('/api/bookings/pay', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function fetchBookings(concertId?: string): Promise<BookingConfirmation[]> {
  const query = concertId ? `?concertId=${encodeURIComponent(concertId)}` : '';
  const data = await request<{ bookings: BookingConfirmation[] }>(`/api/bookings${query}`);
  return data.bookings;
}
