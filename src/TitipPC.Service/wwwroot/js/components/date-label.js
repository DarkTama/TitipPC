// Short date label shared by the schedule tab, its editor and the request card.
// Kept as a name for formatDate (datetime.js): dateLabel('2026-12-13') -> 'Sab, 13 Des' (id) or
// 'Sun, 13 Dec' (en), with the year added when it is not the current one.
// Input that is not yyyy-MM-dd is returned unchanged rather than shown as "Invalid Date".
import { formatDate } from '/assets/js/components/datetime.js';

export const dateLabel = formatDate;
