import { useState, type FormEvent } from 'react';
import { Clock, CreditCard, Lock, Ticket, X } from 'lucide-react';
import { formatRupees } from '../format';
import type { ActiveHold, PublicSeat } from '../types';

interface BookingPanelProps {
  selectedSeats: PublicSeat[];
  maxSeatsPerHold: number;
  holdTtlSeconds: number;
  activeHold: ActiveHold | null;
  remainingMs: number;
  isHolding: boolean;
  isReleasing: boolean;
  isPaying: boolean;
  errorMessage: string | null;
  onClearError: () => void;
  onRemoveSeat: (seatId: string) => void;
  onHoldSeats: () => void;
  onReleaseHold: () => void;
  onPay: (customerName: string, customerEmail: string) => void;
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function BookingPanel({
  selectedSeats,
  maxSeatsPerHold,
  holdTtlSeconds,
  activeHold,
  remainingMs,
  isHolding,
  isReleasing,
  isPaying,
  errorMessage,
  onClearError,
  onRemoveSeat,
  onHoldSeats,
  onReleaseHold,
  onPay,
}: BookingPanelProps) {
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [touched, setTouched] = useState(false);

  const selectedTotal = selectedSeats.reduce((sum, s) => sum + s.priceCents, 0);

  const nameError =
    touched && customerName.trim().length < 2
      ? 'Enter your full name (at least 2 characters).'
      : null;
  const emailError =
    touched && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())
      ? 'Enter a valid email address.'
      : null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (customerName.trim().length < 2) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) return;
    onPay(customerName.trim(), customerEmail.trim());
  };

  const holdProgress = activeHold
    ? Math.max(0, Math.min(100, (remainingMs / activeHold.ttlMs) * 100))
    : 0;
  const isUrgent = activeHold !== null && remainingMs <= 30_000;

  return (
    <aside className="booking-panel">
      {errorMessage && (
        <div className="alert alert-error" role="alert">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="icon-btn"
            onClick={onClearError}
            aria-label="Dismiss error"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {!activeHold ? (
        <div className="panel-card">
          <div className="panel-header">
            <Ticket size={18} />
            <h2>Your Selection</h2>
          </div>

          {selectedSeats.length === 0 ? (
            <p className="muted-copy">
              Pick up to {maxSeatsPerHold} available seats on the map to hold them for{' '}
              {Math.round(holdTtlSeconds / 60)} minute
              {Math.round(holdTtlSeconds / 60) === 1 ? '' : 's'} while you check out.
            </p>
          ) : (
            <>
              <ul className="selected-list">
                {selectedSeats.map((seat) => (
                  <li key={seat.id} className="selected-item">
                    <div>
                      <strong>{seat.id}</strong>
                      <span className="seat-meta">{seat.section}</span>
                    </div>
                    <div className="selected-item-right">
                      <span>{formatRupees(seat.priceCents)}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onRemoveSeat(seat.id)}
                        aria-label={`Remove seat ${seat.id}`}
                        disabled={isHolding}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="summary-row">
                <span>
                  Subtotal ({selectedSeats.length} seat{selectedSeats.length > 1 ? 's' : ''})
                </span>
                <strong>{formatRupees(selectedTotal)}</strong>
              </div>
            </>
          )}

          <button
            type="button"
            className="btn btn-primary btn-full"
            disabled={selectedSeats.length === 0 || isHolding}
            onClick={onHoldSeats}
          >
            <Lock size={16} />
            {isHolding ? 'Holding Seats...' : `Hold Seats (${selectedSeats.length})`}
          </button>
        </div>
      ) : (
        <div className="panel-card">
          <div className="panel-header">
            <Lock size={18} />
            <h2>Held by You — Checkout</h2>
          </div>

          <div className={`timer-box ${isUrgent ? 'timer-urgent' : ''}`}>
            <div className="timer-row">
              <span className="timer-label">
                <Clock size={15} />
                Time left to pay
              </span>
              <strong className="timer-value">{formatCountdown(remainingMs)}</strong>
            </div>
            <div className="timer-track" aria-hidden="true">
              <div className="timer-fill" style={{ width: `${holdProgress}%` }} />
            </div>
          </div>

          <ul className="selected-list">
            {activeHold.seats.map((seat) => (
              <li key={seat.id} className="selected-item">
                <div>
                  <strong>{seat.id}</strong>
                  <span className="seat-meta">{seat.section}</span>
                </div>
                <span>{formatRupees(seat.priceCents)}</span>
              </li>
            ))}
          </ul>

          <div className="summary-row">
            <span>Total Due</span>
            <strong>{formatRupees(activeHold.totalCents)}</strong>
          </div>

          <form className="checkout-form" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label htmlFor="customerName">Full Name</label>
              <input
                id="customerName"
                type="text"
                placeholder="Ananya Sharma"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                disabled={isPaying || remainingMs <= 0}
                autoComplete="name"
                required
              />
              {nameError && <span className="field-error">{nameError}</span>}
            </div>

            <div className="field">
              <label htmlFor="customerEmail">Email for Tickets</label>
              <input
                id="customerEmail"
                type="email"
                placeholder="ananya@example.in"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                disabled={isPaying || remainingMs <= 0}
                autoComplete="email"
                required
              />
              {emailError && <span className="field-error">{emailError}</span>}
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-full"
              disabled={isPaying || isReleasing || remainingMs <= 0}
            >
              <CreditCard size={16} />
              {isPaying ? 'Processing Payment...' : `Pay ${formatRupees(activeHold.totalCents)}`}
            </button>

            <button
              type="button"
              className="btn btn-ghost btn-full"
              disabled={isPaying || isReleasing}
              onClick={onReleaseHold}
            >
              {isReleasing ? 'Releasing...' : 'Release Seats'}
            </button>
          </form>
        </div>
      )}
    </aside>
  );
}
