// All values here are unix seconds, the unit Slack search takes.
export const INITIAL_LOOKBACK_SEC = 3 * 24 * 60 * 60;
// Search indexing lags, so each window reaches back past the previous one.
export const OVERLAP_SEC = 15 * 60;

export type SearchWindow = { afterSec: number; beforeSec: number };

export function searchWindow(lastSearchedUntilSec: number | null, nowSec: number): SearchWindow {
	const afterSec = lastSearchedUntilSec === null ? nowSec - INITIAL_LOOKBACK_SEC : lastSearchedUntilSec - OVERLAP_SEC;
	return { afterSec, beforeSec: nowSec };
}

// Claude reports how far it searched. Never trust it past the window we asked for.
export const clampSearchedUntil = (reportedSec: number, w: SearchWindow) =>
	Math.min(Math.max(reportedSec, w.afterSec), w.beforeSec);
