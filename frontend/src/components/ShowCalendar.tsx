import { CalendarDays } from 'lucide-react';
import type { ShowSummary } from '../types';

interface ShowCalendarProps {
  shows: ShowSummary[];
  activeConcertId: string;
  disabled: boolean;
  onSelectShow: (concertId: string) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function ShowCalendar({
  shows,
  activeConcertId,
  disabled,
  onSelectShow,
}: ShowCalendarProps) {
  const activeShow = shows.find((s) => s.id === activeConcertId) ?? shows[0];
  const anchorDate = activeShow ? new Date(activeShow.startsAt) : new Date('2026-12-20T19:30:00+05:30');
  const year = anchorDate.getFullYear();
  const month = anchorDate.getMonth();

  const monthLabel = anchorDate.toLocaleString('en-IN', {
    month: 'long',
    year: 'numeric',
  });

  const firstDayOfMonth = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();

  const showByDay = new Map<number, ShowSummary>();
  for (const show of shows) {
    const d = new Date(show.startsAt);
    if (d.getFullYear() === year && d.getMonth() === month) {
      showByDay.set(d.getDate(), show);
    }
  }

  const cells: Array<number | null> = [
    ...Array.from({ length: firstDayOfMonth }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];

  return (
    <section className="panel-card calendar-card" aria-label="Show dates calendar">
      <div className="panel-header calendar-header">
        <div className="calendar-title">
          <CalendarDays size={18} />
          <h2>Select Show Date</h2>
        </div>
        <span className="calendar-month">{monthLabel}</span>
      </div>

      <div className="calendar-grid">
        {WEEKDAYS.map((day) => (
          <div key={day} className="calendar-weekday">
            {day}
          </div>
        ))}

        {cells.map((day, idx) => {
          if (day === null) {
            return <div key={`empty-${idx}`} className="calendar-empty" />;
          }

          const show = showByDay.get(day);
          if (!show) {
            return (
              <div key={day} className="calendar-day calendar-day-off">
                <span>{day}</span>
              </div>
            );
          }

          const isSelected = show.id === activeConcertId;
          return (
            <button
              key={day}
              type="button"
              disabled={disabled}
              onClick={() => onSelectShow(show.id)}
              className={`calendar-day calendar-day-show ${isSelected ? 'calendar-day-active' : ''}`}
              title={`${new Date(show.startsAt).toLocaleDateString('en-IN', {
                day: 'numeric',
                month: 'short',
              })} · ${show.availableCount} seats available`}
            >
              <strong>{day}</strong>
              <span className="calendar-badge">{show.availableCount} left</span>
            </button>
          );
        })}
      </div>

      {disabled && (
        <p className="calendar-hint">Release or complete your active hold before changing dates.</p>
      )}
    </section>
  );
}
