import { formatRupees } from '../format';
import type { PublicSeat } from '../types';

interface SeatMapProps {
  seats: PublicSeat[];
  selectedSeatIds: string[];
  activeHoldId: string | null;
  disabled: boolean;
  onToggleSeat: (seatId: string) => void;
}

export function SeatMap({
  seats,
  selectedSeatIds,
  activeHoldId,
  disabled,
  onToggleSeat,
}: SeatMapProps) {
  const selectedSet = new Set(selectedSeatIds);

  let availableCount = 0;
  let heldByYouCount = 0;
  let heldByOthersCount = 0;
  let soldCount = 0;

  for (const seat of seats) {
    if (seat.status === 'SOLD') {
      soldCount++;
    } else if (seat.status === 'HELD') {
      if (activeHoldId && seat.holdId === activeHoldId) {
        heldByYouCount++;
      } else {
        heldByOthersCount++;
      }
    } else {
      availableCount++;
    }
  }

  const sections: Array<{
    name: string;
    priceCents: number;
    rows: Array<{ rowLabel: string; seats: PublicSeat[] }>;
  }> = [];

  for (const seat of seats) {
    let section = sections.find((s) => s.name === seat.section);
    if (!section) {
      section = { name: seat.section, priceCents: seat.priceCents, rows: [] };
      sections.push(section);
    }

    let row = section.rows.find((r) => r.rowLabel === seat.rowLabel);
    if (!row) {
      row = { rowLabel: seat.rowLabel, seats: [] };
      section.rows.push(row);
    }

    row.seats.push(seat);
  }

  return (
    <div className="seat-map-card">
      <div className="stage-banner" aria-hidden="true">
        <span>STAGE</span>
      </div>

      <div className="legend" aria-label="Seat status legend">
        <span className="legend-item">
          <span className="legend-swatch swatch-available" />
          Available ({availableCount - selectedSeatIds.length})
        </span>
        <span className="legend-item">
          <span className="legend-swatch swatch-selected" />
          Selected ({selectedSeatIds.length})
        </span>
        <span className="legend-item">
          <span className="legend-swatch swatch-mine" />
          Held by you ({heldByYouCount})
        </span>
        <span className="legend-item">
          <span className="legend-swatch swatch-held" />
          Held ({heldByOthersCount})
        </span>
        <span className="legend-item">
          <span className="legend-swatch swatch-sold" />
          Sold ({soldCount})
        </span>
      </div>

      <div className="sections-list">
        {sections.map((section) => (
          <section key={section.name} className="venue-section">
            <div className="section-header">
              <h3>{section.name}</h3>
              <span className="section-price">{formatRupees(section.priceCents)} / seat</span>
            </div>

            <div className="rows-grid">
              {section.rows.map((row) => (
                <div key={row.rowLabel} className="seat-row">
                  <span className="row-label" aria-hidden="true">
                    {row.rowLabel}
                  </span>
                  <div className="row-seats">
                    {row.seats.map((seat) => {
                      const isMine =
                        seat.status === 'HELD' &&
                        activeHoldId !== null &&
                        seat.holdId === activeHoldId;
                      const isSelected = selectedSet.has(seat.id);
                      const isAvailable = seat.status === 'AVAILABLE';
                      const canClick = isAvailable && !disabled;

                      let stateClass = 'seat-available';
                      let stateText = 'Available';
                      if (seat.status === 'SOLD') {
                        stateClass = 'seat-sold';
                        stateText = 'Sold';
                      } else if (isMine) {
                        stateClass = 'seat-mine';
                        stateText = 'Held by you';
                      } else if (seat.status === 'HELD') {
                        stateClass = 'seat-held';
                        stateText = 'Held by another fan';
                      } else if (isSelected) {
                        stateClass = 'seat-selected';
                        stateText = 'Selected';
                      }

                      return (
                        <button
                          key={seat.id}
                          type="button"
                          className={`seat-btn ${stateClass}`}
                          disabled={!canClick}
                          onClick={() => onToggleSeat(seat.id)}
                          aria-pressed={isSelected}
                          aria-label={`Seat ${seat.id}, ${seat.section}, ${formatRupees(seat.priceCents)}, ${stateText}`}
                          title={`${seat.id} · ${seat.section} · ${formatRupees(seat.priceCents)} (${stateText})`}
                        >
                          {seat.seatNumber}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
