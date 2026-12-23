// All values here are unix seconds, the unit Slack search takes.
const DAY_SEC = 24 * 60 * 60;
const INITIAL_LOOKBACK_SEC = 3 * DAY_SEC;
// Search indexing lags, so each window reaches back past the previous one.
export const OVERLAP_SEC = 15 * 60;
// How far the catch-up on @channel and @here looks.
export const CATCH_UP_SEC = 14 * DAY_SEC;

export type SearchWindow = { afterSec: number; beforeSec: number };

export const searchWindow = (lastSearchedUntilSec: number | null, nowSec: number): SearchWindow => ({
	afterSec: lastSearchedUntilSec === null ? nowSec - INITIAL_LOOKBACK_SEC : lastSearchedUntilSec - OVERLAP_SEC,
	beforeSec: nowSec,
});

// The days before `window` that the catch-up still has to search, the latest first.
export function daysBefore(window: SearchWindow): SearchWindow[] {
	const oldest = window.beforeSec - CATCH_UP_SEC;
	const days: SearchWindow[] = [];
	for (let end = window.afterSec; end > oldest; end -= DAY_SEC) days.push({ afterSec: Math.max(end - DAY_SEC, oldest), beforeSec: end });
	return days;
}
