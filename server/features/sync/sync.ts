import type { ClaudeRunner } from "../../claude/runner.ts";
import type { Db } from "../../db.ts";
import { applyEvent, forgetOldTickets, ticketsWithStatus } from "../tickets/store.ts";
import { catchUpOneDay, type CatchUpTrace } from "./catch-up.ts";
import { collect, type CollectTrace } from "./collect.ts";
import { draftPending } from "./draft.ts";
import { researchPending } from "./research.ts";
import {
	failRun,
	finishRun,
	recordCollectFailure,
	recordCollectSuccess,
	recordDraft,
	recordRaw,
	recordResearch,
	recordSnoozesExpired,
	startSyncRun,
	syncLockHolder,
} from "./runs.ts";
import { breakdown } from "./unreplied.ts";
import type { SearchWindow } from "./window.ts";

type SyncDeps = { db: Db; runner: ClaudeRunner; now: () => number; syncTimeoutMs: number; researchPerSync: number };
export type SyncTrace = CollectTrace & { catchUp: CatchUpTrace | null };
type SyncOutcome =
	| { kind: "done"; runId: number; ok: boolean; error: string | null }
	| { kind: "busy"; heldBy: { runId: number; pid: number | null; startedAt: number } };

function expireSnoozes(db: Db, now: number): number {
	let n = 0;
	for (const t of ticketsWithStatus(db, ["snoozed"])) {
		if (t.snoozeUntil !== null && t.snoozeUntil <= now && applyEvent(db, t.id, { type: "snooze_expired" }, now).ok) n++;
	}
	return n;
}

// The steps of "sync の流れ" in docs/design.md, in order. Sync never touches a ticket in sending.
// Refuses to start while another process, or this one, has a sync in progress.
export async function runSync(deps: SyncDeps): Promise<SyncOutcome> {
	const { db, now } = deps;
	const startedAt = now();
	const start = startSyncRun(db, startedAt, deps.syncTimeoutMs);
	if ("heldBy" in start) {
		const { id, pid, startedAt: since } = start.heldBy;
		return { kind: "busy", heldBy: { runId: id, pid, startedAt: since } };
	}
	const { runId, window } = start;
	try {
		recordSnoozesExpired(db, runId, expireSnoozes(db, startedAt));
		forgetOldTickets(db, startedAt);
		return await collectAndDraft(deps, runId, window);
	} catch (err) {
		const error = `internal error: ${err instanceof Error ? err.message : String(err)}`;
		failRun(db, runId, now(), error);
		return { kind: "done", runId, ok: false, error };
	}
}

async function collectAndDraft({ db, runner, now, researchPerSync }: SyncDeps, runId: number, window: SearchWindow): Promise<SyncOutcome> {
	const collected = await collect(db, runner, window, now);
	const caughtUp = collected.ok ? await catchUpOneDay(db, runner, collected.myUserId, window, now) : null;
	const runs = [...collected.trace.runs, ...(caughtUp?.runs ?? [])];
	const trace: SyncTrace = { ...collected.trace, runs, catchUp: caughtUp?.trace ?? null };
	recordRaw(db, runId, trace);
	if (!collected.ok) {
		recordCollectFailure(db, runId, now(), collected.error, collected.cost, collected.ms);
		return { kind: "done", runId, ok: false, error: collected.error };
	}
	recordCollectSuccess(db, runId, {
		myUserId: collected.myUserId,
		searchedUntil: window.beforeSec,
		breakdown: breakdown([...collected.fates, ...(caughtUp?.fates ?? [])]),
		ticketsCreated: collected.ticketsCreated + (caughtUp?.ticketsCreated ?? 0),
		autoDone: collected.autoDone,
		cost: runs.reduce((sum, r) => sum + r.costUsd, 0),
		ms: runs.reduce((sum, r) => sum + r.durationMs, 0),
	});

	const draft = await draftPending(db, runner, collected.myUserId, now);
	recordDraft(db, runId, draft);
	recordResearch(db, runId, await researchPending(db, runner, collected.myUserId, now, researchPerSync));
	finishRun(db, runId, now());
	return { kind: "done", runId, ok: true, error: draft.error };
}

// At most one sync at a time in this process. runSync's lock covers other processes.
export function createSyncer(deps: SyncDeps) {
	let inFlight: Promise<SyncOutcome> | null = null;
	return {
		running: () => inFlight !== null || syncLockHolder(deps.db, deps.now(), deps.syncTimeoutMs) !== null,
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
