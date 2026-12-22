// The one date and time formatter of the dashboard, in the active language (see datetime-core.js for the rules):
//   date: weekday + day + month ("Sen, 14 Des"), with the year only when it is not the current year
//   time: 24 hour, in the language's own style ("15.00" in id, "15:00" in en)
// Raw ISO strings never reach the screen.
import { getLang } from '/assets/js/i18n.js';
import * as core from '/assets/js/components/datetime-core.js';

export const formatDate = value => core.formatDate(value, getLang());
export const formatTime = value => core.formatTime(value, getLang());
export const formatMonth = value => core.formatMonth(value, getLang());
export const formatWeekday = (value, style) => core.formatWeekday(value, getLang(), style);
export const formatDateTime = value => core.formatDateTime(value, getLang());
