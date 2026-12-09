import { CheckCircle2 } from 'lucide-react';
import { formatRupees } from '../format';
import type { BookingConfirmation } from '../types';

interface BookingReceiptProps {
  booking: BookingConfirmation;
  onClose: () => void;
}

export function BookingReceipt({ booking, onClose }: BookingReceiptProps) {
  return (
    <div className="receipt-card" role="status" aria-live="polite">
      <div className="receipt-header">
        <CheckCircle2 size={24} className="receipt-icon" />
        <div>
          <h2>Booking Confirmed</h2>
          <p className="muted-copy">Reference {booking.id}</p>
        </div>
      </div>

      <dl className="receipt-details">
        <div>
          <dt>Ticket Holder</dt>
          <dd>{booking.customerName}</dd>
        </div>
        <div>
          <dt>Email</dt>
          <dd>{booking.customerEmail}</dd>
        </div>
        <div>
          <dt>Seats</dt>
          <dd>{booking.seatIds.join(', ')}</dd>
        </div>
        <div>
          <dt>Total Paid</dt>
          <dd>{formatRupees(booking.totalCents)}</dd>
        </div>
      </dl>

      <button type="button" className="btn btn-primary btn-full" onClick={onClose}>
        Back to Seat Map
      </button>
    </div>
  );
}
