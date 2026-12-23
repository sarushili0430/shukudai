// @channel and @here messages from before the first window that searched for them, one day per sync. A day is done only
// once its searches and its threads were read in full, so a failed day is searched again and the others are not.
import type { ClaudeRunner } from "../../claude/runner.ts";
import type { BroadcastsResult, ThreadsResult } from "../../claude/schemas.ts";
import { tx, type Db } from "../../db.ts";
import type { UserId } from "../../slack.ts";
import type { RunMetric } from "./collect.ts";
import { addToTickets, createTickets, planFiling } from "./filing.ts";
import { onlyBroadcasts, type HitFate } from "./unreplied.ts";
import { daysBefore, type SearchWindow } from "./window.ts";

const MAX_DAY_ATTEMPTS = 10;

export type CatchUpTrace = { day: SearchWindow; error: string | null; search: BroadcastsResult | null; threads: ThreadsResult | null };
type CatchUp = { trace: CatchUpTrace; runs: RunMetric[]; fates: HitFate[]; ticketsCreated: number };

// The days are fixed by the first sync that gets this far. Untried days go before failed ones.
function nextDay(db: Db, window: SearchWindow): SearchWindow | null {
	return tx(db, () => {
		if (db.prepare("SELECT count(*) AS n FROM broadcast_days").get()!.n === 0) {
			const insert = db.prepare("INSERT INTO broadcast_days (after_sec, before_sec) VALUES (?, ?)");
			for (const day of daysBefore(window)) insert.run(day.afterSec, day.beforeSec);
		}
		const row = db
			.prepare("SELECT after_sec, before_sec FROM broadcast_days WHERE done_at IS NULL AND attempts < ? ORDER BY attempts, after_sec DESC LIMIT 1")
			.get(MAX_DAY_ATTEMPTS);
		return row ? { afterSec: Number(row.after_sec), beforeSec: Number(row.before_sec) } : null;
	});
}

// Runs after the ordinary collect of a sync succeeded, and never fails that sync. null when no day is left.
export async function catchUpOneDay(db: Db, runner: ClaudeRunner, me: UserId, window: SearchWindow, now: () => number): Promise<CatchUp | null> {
	const day = nextDay(db, window);
	if (!day) return null;
	// Counted before the run, so a crash counts too.
	db.prepare("UPDATE broadcast_days SET attempts = attempts + 1 WHERE after_sec = ?").run(day.afterSec);
	const out: CatchUp = { trace: { day, error: null, search: null, threads: null }, runs: [], fates: [], ticketsCreated: 0 };
	const { trace } = out;
	const fail = (error: string) => {
		trace.error = error;
		db.prepare("UPDATE broadcast_days SET error = ? WHERE after_sec = ?").run(error, day.afterSec);
		return out;
	};
	try {
		const { result: search, ...cost } = await runner.broadcasts(day);
		out.runs.push({ name: "catch_up", ...cost });
		trace.search = search;
		if (!search.ok) return fail(search.error);
		// Whether I answered shows in the conversations it reads.
		const filing = await planFiling(db, runner, { hits: onlyBroadcasts(search.broadcasts), me, mine: [], answered: new Set() });
		if (filing.threads) {
			const { result, ...threadsCost } = filing.threads;
			out.runs.push({ name: "catch_up_threads", ...threadsCost });
			trace.threads = result;
		}
		if (!filing.ok) return fail(filing.error);
		out.ticketsCreated = tx(db, () => {
			const at = now();
			const created = createTickets(db, filing.planned, at);
			addToTickets(db, filing.merges, at);
			db.prepare("UPDATE broadcast_days SET done_at = ?, error = NULL WHERE after_sec = ?").run(at, day.afterSec);
			return created;
		});
		out.fates = filing.fates;
		return out;
	} catch (err) {
		return fail(`internal error: ${err instanceof Error ? err.message : String(err)}`);
	}
}

export function catchUpProgress(db: Db): { days: number; done: number; givenUp: number } {
	const row = db
		.prepare("SELECT count(*) AS days, count(done_at) AS done, count(*) FILTER (WHERE done_at IS NULL AND attempts >= ?) AS given_up FROM broadcast_days")
		.get(MAX_DAY_ATTEMPTS)!;
	return { days: Number(row.days), done: Number(row.done), givenUp: Number(row.given_up) };
}
