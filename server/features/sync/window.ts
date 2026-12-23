// All values here are unix seconds, the unit Slack search takes.
const INITIAL_LOOKBACK_SEC = 3 * 24 * 60 * 60;
// Search indexing lags, so each window reaches back past the previous one.
export const OVERLAP_SEC = 15 * 60;
// How far the catch-up on @channel and @here looks. Surveys and paperwork often stay open for weeks.
export const BROADCAST_CATCH_UP_SEC = 30 * 24 * 60 * 60;

// broadcastsAfterSec is where the @channel and @here searches start: afterSec, or earlier on a catch-up.
export type SearchWindow = { afterSec: number; beforeSec: number; broadcastsAfterSec: number };

export function searchWindow(lastSearchedUntilSec: number | null, nowSec: number, catchUpOnBroadcasts: boolean): SearchWindow {
	const afterSec = lastSearchedUntilSec === null ? nowSec - INITIAL_LOOKBACK_SEC : lastSearchedUntilSec - OVERLAP_SEC;
	const broadcastsAfterSec = catchUpOnBroadcasts ? Math.min(afterSec, nowSec - BROADCAST_CATCH_UP_SEC) : afterSec;
	return { afterSec, beforeSec: nowSec, broadcastsAfterSec };
}

// Claude reports how far it searched. Never trust it past the window we asked for.
export const clampSearchedUntil = (reportedSec: number, w: SearchWindow) =>
	Math.min(Math.max(reportedSec, w.afterSec), w.beforeSec);
