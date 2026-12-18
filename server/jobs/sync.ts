import type { ClaudeRunner } from "../claude/runner.ts";
import {
	applyEvent,
	failRun,
	lastSearchedUntil,
	recordCollectFailure,
	recordCollectSuccess,
	recordDraft,
	startSyncRun,
	ticketsWithStatus,
	tx,
	type Db,
} from "../db.ts";
import { clampSearchedUntil, searchWindow, type SearchWindow } from "../domain/window.ts";
import { applyCollect, runCollect } from "./collect.ts";
import { draftPending } from "./draft.ts";

export type SyncDeps = { db: Db; runner: ClaudeRunner; now: () => number };
export type SyncOutcome = { runId: number; ok: boolean; error: string | null };

function expireSnoozes(db: Db, now: number): number {
	let n = 0;
	for (const t of ticketsWithStatus(db, ["snoozed"])) {
		if (t.snoozeUntil !== null && t.snoozeUntil <= now && applyEvent(db, t.id, { type: "snooze_expired" }, now).ok) n++;
	}
	return n;
}

// The steps of "sync の流れ" in docs/design.md, in order. Sync never touches a ticket in sending.
export async function runSync({ db, runner, now }: SyncDeps): Promise<SyncOutcome> {
	const startedAt = now();
	const expired = expireSnoozes(db, startedAt);
	const window = searchWindow(lastSearchedUntil(db), Math.floor(startedAt / 1000));
	const runId = startSyncRun(db, startedAt, window, expired);
	try {
		return await collectAndDraft({ db, runner, now }, runId, window);
	} catch (err) {
		const error = `internal error: ${err instanceof Error ? err.message : String(err)}`;
		failRun(db, runId, now(), error);
		return { runId, ok: false, error };
	}
}

async function collectAndDraft({ db, runner, now }: SyncDeps, runId: number, window: SearchWindow): Promise<SyncOutcome> {
	const collect = await runCollect(db, runner, window);
	const result = collect.result;
	if (!result.ok) {
		recordCollectFailure(db, runId, now(), result.error, collect.costUsd, collect.durationMs);
		return { runId, ok: false, error: result.error };
	}

	tx(db, () => {
		const applied = applyCollect(db, result, now());
		recordCollectSuccess(db, runId, {
			myUserId: result.myUserId,
			searchedUntil: clampSearchedUntil(result.searchedUntil, window),
			itemsFound: result.items.length,
			ticketsCreated: applied.ticketsCreated,
			autoDone: applied.autoDone,
			cost: collect.costUsd,
			ms: collect.durationMs,
		});
	});

	const draft = await draftPending(db, runner, result.myUserId, now);
	recordDraft(db, runId, now(), draft);
	return { runId, ok: true, error: draft.error };
}

// At most one sync at a time. A trigger while one runs is skipped.
export function createSyncer(deps: SyncDeps) {
	let inFlight: Promise<SyncOutcome> | null = null;
	return {
		running: () => inFlight !== null,
		trigger(): Promise<SyncOutcome> | null {
			if (inFlight) return null;
			inFlight = runSync(deps).finally(() => {
				inFlight = null;
			});
			return inFlight;
		},
	};
}
export type Syncer = ReturnType<typeof createSyncer>;
