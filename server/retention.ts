// How long what needs nothing more from me stays, counted from when it last changed.
const DAY_MS = 24 * 60 * 60 * 1000;

// Listed in 不要に分類 and 完了 this long.
export const LISTED_DAYS = 7;
// Then a ticket stays in the database, unlisted, until this old. See forgetOldTickets.
const KEPT_DAYS = 30;

export const listedSince = (now: number) => now - LISTED_DAYS * DAY_MS;
export const keptSince = (now: number) => now - KEPT_DAYS * DAY_MS;
