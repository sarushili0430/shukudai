import type { ClaudeRunner } from "../../claude/runner.ts";
import type { Db } from "../../db.ts";
import { applyEvent, ticketsWithStatus } from "../tickets/store.ts";
import { collect } from "./collect.ts";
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
import { clampSearchedUntil, searchWindow, type SearchWindow } from "./window.ts";

type SyncDeps = {
	db: Db;
	runner: ClaudeRunner;
	online: () => Promise<boolean>;
	now: () => number;
	syncTimeoutMs: number;
	researchPerSync: number;
};
type SyncOutcome =
	| { kind: "done"; runId: number; ok: boolean; error: string | null }
	| { kind: "offline" }
	| { kind: "busy"; heldBy: { runId: number; pid: number | null; startedAt: number } };

function expireSnoozes(db: Db, now: number): number {
	let n = 0;
	for (const t of ticketsWithStatus(db, ["snoozed"])) {
		if (t.snoozeUntil !== null && t.snoozeUntil <= now && applyEvent(db, t.id, { type: "snooze_expired" }, now).ok) n++;
	}
	return n;
}

// The steps of "sync の流れ" in docs/design.md, in order. Sync never touches a ticket in sending.
// Refuses to start while another process, or this one, has a sync in progress. Offline it only wakes snoozes,
// and leaves no run behind, so that being offline never counts as a failed sync.
export async function runSync(deps: SyncDeps): Promise<SyncOutcome> {
	const { db, now } = deps;
	if (!(await deps.online())) {
		expireSnoozes(db, now());
		return { kind: "offline" };
	}
	const startedAt = now();
	const start = startSyncRun(db, startedAt, deps.syncTimeoutMs, (last) => searchWindow(last, Math.floor(startedAt / 1000)));
	if ("heldBy" in start) {
		const { id, pid, startedAt: since } = start.heldBy;
		return { kind: "busy", heldBy: { runId: id, pid, startedAt: since } };
	}
	const { runId, window } = start;
	try {
		recordSnoozesExpired(db, runId, expireSnoozes(db, startedAt));
		return await collectAndDraft(deps, runId, window);
	} catch (err) {
		const error = `internal error: ${err instanceof Error ? err.message : String(err)}`;
		failRun(db, runId, now(), error);
		return { kind: "done", runId, ok: false, error };
	}
}

async function collectAndDraft({ db, runner, now, researchPerSync }: SyncDeps, runId: number, window: SearchWindow): Promise<SyncOutcome> {
	const collected = await collect(db, runner, window, now);
	recordRaw(db, runId, collected.trace);
	if (!collected.ok) {
		recordCollectFailure(db, runId, now(), collected.error, collected.cost, collected.ms);
		return { kind: "done", runId, ok: false, error: collected.error };
	}
	recordCollectSuccess(db, runId, {
		myUserId: collected.myUserId,
		searchedUntil: clampSearchedUntil(collected.searchedUntil, window),
		breakdown: breakdown(collected.fates),
		ticketsCreated: collected.ticketsCreated,
		autoDone: collected.autoDone,
		cost: collected.cost,
		ms: collected.ms,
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
	let offline = false;
	// Set as each probe answers, not when the sync ends, so the page shows a sync that got through as running.
	const online = async () => {
		const answer = await deps.online();
		offline = !answer;
		return answer;
	};
	return {
		offline: () => offline,
		running: () => inFlight !== null || syncLockHolder(deps.db, deps.now(), deps.syncTimeoutMs) !== null,
		trigger(): Promise<SyncOutcome> | null {
			if (inFlight) return null;
			inFlight = runSync({ ...deps, online }).finally(() => {
				inFlight = null;
			});
			return inFlight;
		},
	};
}
export type Syncer = ReturnType<typeof createSyncer>;
