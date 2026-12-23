import { numOrNull, str, strOrNull, tx, type Db, type Row } from "../../db.ts";
import type { UserId } from "../../slack.ts";
import type { Breakdown } from "./unreplied.ts";
import { BROADCAST_CATCH_UP_SEC, searchWindow, type SearchWindow } from "./window.ts";

export const RAW_RUNS_KEPT = 20;

export type SyncRun = {
	id: number;
	startedAt: number;
	finishedAt: number | null;
	status: "running" | "ok" | "failed";
	error: string | null;
	searchedAfter: number;
	searchedUntil: number | null;
	itemsFound: number | null;
	ticketsCreated: number | null;
	autoDone: number | null;
	snoozesExpired: number | null;
	drafted: number | null;
	collectCostUsd: number | null;
	collectDurationMs: number | null;
	draftCostUsd: number | null;
	draftDurationMs: number | null;
	researched: number | null;
	researchCostUsd: number | null;
	researchDurationMs: number | null;
	breakdown: Breakdown | null;
	pid: number | null;
};

function rowToRun(r: Row): SyncRun {
	return {
		id: Number(r.id),
		startedAt: Number(r.started_at),
		finishedAt: numOrNull(r.finished_at!),
		status: str(r.status!) as SyncRun["status"],
		error: strOrNull(r.error!),
		searchedAfter: Number(r.searched_after),
		searchedUntil: numOrNull(r.searched_until!),
		itemsFound: numOrNull(r.items_found!),
		ticketsCreated: numOrNull(r.tickets_created!),
		autoDone: numOrNull(r.auto_done!),
		snoozesExpired: numOrNull(r.snoozes_expired!),
		drafted: numOrNull(r.drafted!),
		collectCostUsd: numOrNull(r.collect_cost_usd!),
		collectDurationMs: numOrNull(r.collect_duration_ms!),
		draftCostUsd: numOrNull(r.draft_cost_usd!),
		draftDurationMs: numOrNull(r.draft_duration_ms!),
		researched: numOrNull(r.researched!),
		researchCostUsd: numOrNull(r.research_cost_usd!),
		researchDurationMs: numOrNull(r.research_duration_ms!),
		breakdown: r.breakdown_json === null ? null : (JSON.parse(str(r.breakdown_json!)) as Breakdown),
		pid: numOrNull(r.pid!),
	};
}

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

// A sync is in progress until finished_at is set; status turns ok before the draft phase ends. An unfinished
// run holds the lock while its process lives and it is younger than staleMs. A crash leaves a row that fails
// either test, so the next sync takes over at once.
const holdsLock = (r: SyncRun, now: number, staleMs: number) =>
	r.finishedAt === null && r.pid !== null && now - r.startedAt < staleMs && pidAlive(r.pid);

const unfinishedRuns = (db: Db) =>
	db.prepare("SELECT * FROM sync_runs WHERE finished_at IS NULL").all().map(rowToRun);

export const syncLockHolder = (db: Db, now: number, staleMs: number): SyncRun | null =>
	unfinishedRuns(db).find((r) => holdsLock(r, now, staleMs)) ?? null;

type SyncStart = { runId: number; window: SearchWindow } | { heldBy: SyncRun };

// Check and insert in one write transaction, so two processes cannot both start a run.
export function startSyncRun(db: Db, now: number, staleMs: number): SyncStart {
	return tx(db, () => {
		const unfinished = unfinishedRuns(db);
		const holder = unfinished.find((r) => holdsLock(r, now, staleMs));
		if (holder) return { heldBy: holder };
		for (const r of unfinished) {
			db.prepare(
				`UPDATE sync_runs SET finished_at = ?, status = CASE status WHEN 'running' THEN 'failed' ELSE status END,
					error = coalesce(error, 'interrupted') WHERE id = ?`,
			).run(now, r.id);
		}
		const window = searchWindow(lastSearchedUntil(db), Math.floor(now / 1000), needsBroadcastCatchUp(db));
		const res = db
			.prepare("INSERT INTO sync_runs (started_at, status, searched_after, broadcasts_after, pid) VALUES (?, 'running', ?, ?, ?)")
			.run(now, window.afterSec, window.broadcastsAfterSec, process.pid);
		return { runId: Number(res.lastInsertRowid), window };
	});
}

export function recordSnoozesExpired(db: Db, runId: number, n: number): void {
	db.prepare("UPDATE sync_runs SET snoozes_expired = ? WHERE id = ?").run(n, runId);
}

export function recordCollectFailure(db: Db, runId: number, now: number, error: string, cost: number, ms: number): void {
	db.prepare(
		`UPDATE sync_runs SET status = 'failed', finished_at = ?, error = ?, collect_cost_usd = ?, collect_duration_ms = ?
		WHERE id = ?`,
	).run(now, error, cost, ms, runId);
}

export function recordCollectSuccess(
	db: Db,
	runId: number,
	r: {
		myUserId: UserId;
		searchedUntil: number;
		breakdown: Breakdown;
		ticketsCreated: number;
		autoDone: number;
		cost: number;
		ms: number;
	},
): void {
	db.prepare(
		`UPDATE sync_runs SET status = 'ok', my_user_id = ?, searched_until = ?, items_found = ?, breakdown_json = ?,
			tickets_created = ?, auto_done = ?, collect_cost_usd = ?, collect_duration_ms = ? WHERE id = ?`,
	).run(
		r.myUserId,
		r.searchedUntil,
		r.breakdown.total,
		JSON.stringify(r.breakdown),
		r.ticketsCreated,
		r.autoDone,
		r.cost,
		r.ms,
		runId,
	);
}

export function recordRaw(db: Db, runId: number, raw: unknown): void {
	db.prepare("INSERT OR REPLACE INTO sync_run_raw (run_id, raw_json) VALUES (?, ?)").run(runId, JSON.stringify(raw));
	db.prepare(
		"DELETE FROM sync_run_raw WHERE run_id NOT IN (SELECT run_id FROM sync_run_raw ORDER BY run_id DESC LIMIT ?)",
	).run(RAW_RUNS_KEPT);
}

export function getRaw(db: Db, runId: number): unknown {
	const row = db.prepare("SELECT raw_json FROM sync_run_raw WHERE run_id = ?").get(runId);
	return row ? JSON.parse(str(row.raw_json!)) : null;
}

export function recordDraft(db: Db, runId: number, r: { drafted: number; cost: number; ms: number; error: string | null }): void {
	db.prepare(`UPDATE sync_runs SET drafted = ?, draft_cost_usd = ?, draft_duration_ms = ?, error = ? WHERE id = ?`).run(
		r.drafted,
		r.cost,
		r.ms,
		r.error,
		runId,
	);
}

export function recordResearch(db: Db, runId: number, r: { researched: number; cost: number; ms: number }): void {
	db.prepare("UPDATE sync_runs SET researched = ?, research_cost_usd = ?, research_duration_ms = ? WHERE id = ?").run(
		r.researched,
		r.cost,
		r.ms,
		runId,
	);
}

export function finishRun(db: Db, runId: number, now: number): void {
	db.prepare("UPDATE sync_runs SET finished_at = ? WHERE id = ?").run(now, runId);
}

function lastSearchedUntil(db: Db): number | null {
	const row = db
		.prepare("SELECT searched_until FROM sync_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1")
		.get();
	return row ? numOrNull(row.searched_until!) : null;
}

const CATCH_UP_TRIES = 10;

// @channel and @here were not always searched for, and each sync only searches on from the last one. So one sync
// looks further back. After a failed try the next sync goes without, so that a catch-up that cannot finish never
// stops the ordinary syncs.
function needsBroadcastCatchUp(db: Db): boolean {
	const tries = db
		.prepare("SELECT id, status FROM sync_runs WHERE broadcasts_after <= started_at / 1000 - ? ORDER BY id DESC")
		.all(BROADCAST_CATCH_UP_SEC);
	if (tries.length >= CATCH_UP_TRIES || tries.some((r) => r.status === "ok")) return false;
	const last = db.prepare("SELECT max(id) AS id FROM sync_runs").get()!;
	return tries.length === 0 || tries[0]!.id !== last.id;
}

export function recentRuns(db: Db, limit = 20): SyncRun[] {
	return db.prepare("SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?").all(limit).map(rowToRun);
}

export function failRun(db: Db, runId: number, now: number, error: string): void {
	db.prepare("UPDATE sync_runs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").run(now, error, runId);
}
