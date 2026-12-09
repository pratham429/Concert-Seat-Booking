import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, MapPin, Radio, RefreshCw } from 'lucide-react';
import {
  ApiError,
  fetchBookings,
  fetchConcert,
  holdSeats,
  payForHold,
  releaseHold,
} from './api';
import { BookingPanel } from './components/BookingPanel';
import { BookingReceipt } from './components/BookingReceipt';
import { SeatMap } from './components/SeatMap';
import { ShowCalendar } from './components/ShowCalendar';
import { formatRupees } from './format';
import type { ActiveHold, BookingConfirmation, ConcertSnapshot } from './types';

const HOLD_STORAGE_KEY = 'concert_active_hold_v2';
const CONCERT_STORAGE_KEY = 'concert_selected_show_v1';
const CONNECTION_ERROR_MSG = 'Unable to reach the booking server. Retrying...';

function loadStoredHold(): ActiveHold | null {
  try {
    const raw = sessionStorage.getItem(HOLD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveHold;
    if (!parsed?.holdId || !parsed?.holdToken || !parsed?.expiresAt || !parsed?.concertId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredHold(hold: ActiveHold | null): void {
  try {
    if (!hold) {
      sessionStorage.removeItem(HOLD_STORAGE_KEY);
    } else {
      sessionStorage.setItem(HOLD_STORAGE_KEY, JSON.stringify(hold));
    }
  } catch {
    // Ignore storage errors.
  }
}

function loadInitialConcertId(storedHold: ActiveHold | null): string {
  if (storedHold?.concertId) return storedHold.concertId;
  try {
    return sessionStorage.getItem(CONCERT_STORAGE_KEY) || 'show-1';
  } catch {
    return 'show-1';
  }
}

export function App() {
  const initialHold = loadStoredHold();
  const [concertId, setConcertId] = useState<string>(() => loadInitialConcertId(initialHold));
  const [snapshot, setSnapshot] = useState<ConcertSnapshot | null>(null);
  const [bookings, setBookings] = useState<BookingConfirmation[]>([]);
  const [selectedSeatIds, setSelectedSeatIds] = useState<string[]>([]);
  const [activeHold, setActiveHold] = useState<ActiveHold | null>(initialHold);
  const [confirmedBooking, setConfirmedBooking] = useState<BookingConfirmation | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [isHolding, setIsHolding] = useState(false);
  const [isReleasing, setIsReleasing] = useState(false);
  const [isPaying, setIsPaying] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const clockOffsetRef = useRef(0);
  const idempotencyKeyRef = useRef<string | null>(null);
  const activeHoldRef = useRef<ActiveHold | null>(activeHold);
  const concertIdRef = useRef<string>(concertId);
  activeHoldRef.current = activeHold;
  concertIdRef.current = concertId;

  const syncData = useCallback(async (targetConcertId?: string) => {
    const idToFetch = targetConcertId ?? concertIdRef.current;
    try {
      const [nextSnapshot, nextBookings] = await Promise.all([
        fetchConcert(idToFetch),
        fetchBookings(idToFetch),
      ]);
      clockOffsetRef.current = nextSnapshot.serverTime - Date.now();
      setSnapshot(nextSnapshot);
      setBookings(nextBookings);
      setErrorMessage((prev) => (prev === CONNECTION_ERROR_MSG ? null : prev));

      const availableSet = new Set(
        nextSnapshot.seats.filter((s) => s.status === 'AVAILABLE').map((s) => s.id)
      );
      setSelectedSeatIds((prev) => prev.filter((id) => availableSet.has(id)));

      const currentHold = activeHoldRef.current;
      if (currentHold && currentHold.concertId === idToFetch) {
        const stillOwned = currentHold.seats.every((heldSeat) => {
          const serverSeat = nextSnapshot.seats.find((s) => s.id === heldSeat.id);
          return serverSeat?.status === 'HELD' && serverSeat.holdId === currentHold.holdId;
        });

        if (!stillOwned) {
          setActiveHold(null);
          saveStoredHold(null);
          idempotencyKeyRef.current = null;
          setErrorMessage('Your hold expired and those seats returned on sale.');
        }
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage(CONNECTION_ERROR_MSG);
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void syncData(concertId);
  }, [concertId, syncData]);

  useEffect(() => {
    const eventSource = new EventSource('/api/events');
    eventSource.addEventListener('connected', () => {
      setLiveConnected(true);
      void syncData();
    });
    eventSource.addEventListener('seats-updated', () => {
      void syncData();
    });
    eventSource.onerror = () => {
      setLiveConnected(false);
    };

    const pollTimer = window.setInterval(() => {
      void syncData();
    }, 15_000);

    return () => {
      eventSource.close();
      window.clearInterval(pollTimer);
    };
  }, [syncData]);

  useEffect(() => {
    if (!activeHold) return;

    const timer = window.setInterval(() => {
      const serverNow = Date.now() + clockOffsetRef.current;
      setNowMs(Date.now());
      if (activeHold.expiresAt <= serverNow) {
        setActiveHold(null);
        saveStoredHold(null);
        idempotencyKeyRef.current = null;
        setErrorMessage('Your hold time ran out and the seats returned on sale.');
        void syncData();
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [activeHold, syncData]);

  const remainingMs = activeHold
    ? Math.max(0, activeHold.expiresAt - (nowMs + clockOffsetRef.current))
    : 0;

  const selectedSeats = useMemo(() => {
    if (!snapshot) return [];
    const byId = new Map(snapshot.seats.map((s) => [s.id, s]));
    return selectedSeatIds
      .map((id) => byId.get(id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s && s.status === 'AVAILABLE'));
  }, [snapshot, selectedSeatIds]);

  const currentStage = confirmedBooking
    ? 4
    : isPaying
      ? 3
      : activeHold
        ? 2
        : 1;

  const handleSelectShow = (nextConcertId: string) => {
    if (activeHold || isHolding || nextConcertId === concertId) return;
    setSelectedSeatIds([]);
    setConfirmedBooking(null);
    setErrorMessage(null);
    setConcertId(nextConcertId);
    try {
      sessionStorage.setItem(CONCERT_STORAGE_KEY, nextConcertId);
    } catch {
      // Ignore storage errors.
    }
  };

  const handleToggleSeat = (seatId: string) => {
    if (!snapshot || activeHold || isHolding) return;
    setErrorMessage(null);
    setConfirmedBooking(null);

    setSelectedSeatIds((prev) => {
      if (prev.includes(seatId)) {
        return prev.filter((id) => id !== seatId);
      }
      if (prev.length >= snapshot.concert.maxSeatsPerHold) {
        setErrorMessage(
          `You can select up to ${snapshot.concert.maxSeatsPerHold} seats per booking.`
        );
        return prev;
      }
      return [...prev, seatId];
    });
  };

  const handleHoldSeats = async () => {
    if (selectedSeatIds.length === 0 || isHolding) return;
    setIsHolding(true);
    setErrorMessage(null);
    setConfirmedBooking(null);

    try {
      const hold = await holdSeats(selectedSeatIds, concertId);
      idempotencyKeyRef.current = crypto.randomUUID();
      setActiveHold(hold);
      saveStoredHold(hold);
      setSelectedSeatIds([]);
      setNowMs(Date.now());
      await syncData();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
        if (err.unavailableSeatIds?.length) {
          const blocked = new Set(err.unavailableSeatIds);
          setSelectedSeatIds((prev) => prev.filter((id) => !blocked.has(id)));
        }
      } else {
        setErrorMessage('Could not hold seats. Please try again.');
      }
      await syncData();
    } finally {
      setIsHolding(false);
    }
  };

  const handleReleaseHold = async () => {
    if (!activeHold || isReleasing) return;
    setIsReleasing(true);
    setErrorMessage(null);

    try {
      await releaseHold(activeHold.holdId, activeHold.holdToken, activeHold.concertId);
      setActiveHold(null);
      saveStoredHold(null);
      idempotencyKeyRef.current = null;
      await syncData();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Could not release hold.');
      }
      await syncData();
    } finally {
      setIsReleasing(false);
    }
  };

  const handlePay = async (customerName: string, customerEmail: string) => {
    if (!activeHold || isPaying) return;
    setIsPaying(true);
    setErrorMessage(null);

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = crypto.randomUUID();
    }

    try {
      const booking = await payForHold({
        concertId: activeHold.concertId,
        holdId: activeHold.holdId,
        holdToken: activeHold.holdToken,
        idempotencyKey: idempotencyKeyRef.current,
        customerName,
        customerEmail,
      });

      setActiveHold(null);
      saveStoredHold(null);
      idempotencyKeyRef.current = null;
      setConfirmedBooking(booking);
      await syncData();
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
        if (err.status === 410 || err.code === 'HOLD_EXPIRED') {
          setActiveHold(null);
          saveStoredHold(null);
          idempotencyKeyRef.current = null;
        } else if (err.code === 'PAYMENT_DECLINED') {
          idempotencyKeyRef.current = crypto.randomUUID();
        }
      } else {
        setErrorMessage('Payment request failed. No seats were finalized.');
      }
      await syncData();
    } finally {
      setIsPaying(false);
    }
  };

  if (isLoading && !snapshot) {
    return (
      <main className="loading-shell">
        <div className="spinner" />
        <p>Loading concert seating...</p>
      </main>
    );
  }

  if (!snapshot) {
    return (
      <main className="loading-shell">
        <p>{errorMessage ?? 'Unable to load concert data.'}</p>
        <button type="button" className="btn btn-primary" onClick={() => void syncData()}>
          Retry
        </button>
      </main>
    );
  }

  const eventDate = new Date(snapshot.concert.startsAt).toLocaleString('en-IN', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

  const stages = [
    { step: 1, label: '1. Select Available Seats' },
    { step: 2, label: '2. Held by You' },
    { step: 3, label: '3. Payment' },
    { step: 4, label: '4. Sold / Confirmed' },
  ];

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div>
            <span className="eyebrow">Live Ticket Release</span>
            <h1>{snapshot.concert.title}</h1>
            <div className="concert-meta">
              <span>
                <MapPin size={15} />
                {snapshot.concert.venue}
              </span>
              <span>
                <CalendarDays size={15} />
                {eventDate}
              </span>
            </div>
          </div>

          <div className="stats-bar">
            <div className="stat-pill">
              <span className="stat-label">Available</span>
              <strong>{snapshot.summary.available}</strong>
            </div>
            <div className="stat-pill">
              <span className="stat-label">Held</span>
              <strong>{snapshot.summary.held}</strong>
            </div>
            <div className="stat-pill">
              <span className="stat-label">Sold</span>
              <strong>{snapshot.summary.sold}</strong>
            </div>
            <button
              type="button"
              className="live-pill"
              onClick={() => void syncData()}
              title="Refresh seat map"
            >
              <Radio size={14} className={liveConnected ? 'live-on' : 'live-off'} />
              <span>{liveConnected ? 'Live' : 'Sync'}</span>
              <RefreshCw size={13} />
            </button>
          </div>
        </div>
      </header>

      <div className="stage-bar-wrap">
        <ol className="stage-bar" aria-label="Booking stages">
          {stages.map((s) => {
            const state =
              s.step < currentStage
                ? 'stage-done'
                : s.step === currentStage
                  ? 'stage-active'
                  : 'stage-upcoming';
            return (
              <li key={s.step} className={`stage-pill ${state}`}>
                {s.label}
              </li>
            );
          })}
        </ol>
      </div>

      <main className="main-grid">
        <SeatMap
          seats={snapshot.seats}
          selectedSeatIds={selectedSeatIds}
          activeHoldId={activeHold?.holdId ?? null}
          disabled={Boolean(activeHold) || isHolding}
          onToggleSeat={handleToggleSeat}
        />

        <div className="sidebar-stack">
          <ShowCalendar
            shows={snapshot.shows}
            activeConcertId={snapshot.concert.id}
            disabled={Boolean(activeHold) || isHolding || isPaying}
            onSelectShow={handleSelectShow}
          />

          {confirmedBooking ? (
            <BookingReceipt
              booking={confirmedBooking}
              onClose={() => setConfirmedBooking(null)}
            />
          ) : (
            <BookingPanel
              selectedSeats={selectedSeats}
              maxSeatsPerHold={snapshot.concert.maxSeatsPerHold}
              holdTtlSeconds={snapshot.concert.holdTtlSeconds}
              activeHold={activeHold}
              remainingMs={remainingMs}
              isHolding={isHolding}
              isReleasing={isReleasing}
              isPaying={isPaying}
              errorMessage={errorMessage}
              onClearError={() => setErrorMessage(null)}
              onRemoveSeat={(id) =>
                setSelectedSeatIds((prev) => prev.filter((item) => item !== id))
              }
              onHoldSeats={() => void handleHoldSeats()}
              onReleaseHold={() => void handleReleaseHold()}
              onPay={(name, email) => void handlePay(name, email)}
            />
          )}

          {bookings.length > 0 && (
            <section className="panel-card bookings-ledger">
              <div className="panel-header">
                <h2>Recent Confirmed Orders</h2>
              </div>
              <ul className="ledger-list">
                {bookings.slice(0, 6).map((b) => (
                  <li key={b.id} className="ledger-item">
                    <div>
                      <strong>{b.id}</strong>
                      <span className="seat-meta">
                        {b.customerName} · Seats {b.seatIds.join(', ')}
                      </span>
                    </div>
                    <span className="ledger-amount">{formatRupees(b.totalCents)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
