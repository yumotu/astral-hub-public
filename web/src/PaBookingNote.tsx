import { bookingNote, type Booking, type Live } from './pa-booking';

export function PaBookingNote({ booking, current }: { booking: Booking; current?: Live }) {
  const note = bookingNote(booking, current);
  if (!note) return null;
  if (typeof note === 'string') return <small>{note}</small>;
  const { date, time } = note.original;
  return (
    <small>
      {note.label && note.label + ' · '}
      <time dateTime={date + 'T' + time}>
        原定 {date} {time}
      </time>
    </small>
  );
}
