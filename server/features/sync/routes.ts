import { Hono } from "hono";
import { myUserId, type Db } from "../../db.ts";
import { recentRuns, type SyncRun } from "./runs.ts";
import type { Syncer } from "./sync.ts";

export type SyncHealth = {
	running: boolean;
	// When the sync in progress started, until its draft step is over. Tickets it made may still turn out to need nothing.
	judgingSince: number | null;
	lastSuccessAt: number | null;
	lastRun: SyncRun | null;
	// Failed runs since the last success. The header turns red when this is above zero.
	consecutiveFailures: number;
};

function syncHealth(runs: readonly SyncRun[], running: boolean): SyncHealth {
	const finished = runs.filter((r) => r.status !== "running");
	const lastOk = finished.find((r) => r.status === "ok");
	const current = running ? runs.find((r) => r.finishedAt === null) : undefined;
	const failures = lastOk ? finished.indexOf(lastOk) : finished.length;
	return {
		running,
		judgingSince: current && current.drafted === null ? current.startedAt : null,
		lastSuccessAt: lastOk ? (lastOk.finishedAt ?? lastOk.startedAt) : null,
		lastRun: finished[0] ?? null,
		consecutiveFailures: failures,
	};
}

type SyncRouteDeps = { db: Db; syncer: Syncer; mode: "real" | "fake"; intervalMs: number };

export function syncRoutes({ db, syncer, mode, intervalMs }: SyncRouteDeps) {
	const app = new Hono();

	app.get("/api/status", (c) =>
		c.json({
			...syncHealth(recentRuns(db), syncer.running()),
			myUserId: myUserId(db),
			mode,
			intervalMs,
		}),
	);

	app.post("/api/sync", (c) => {
		const run = syncer.trigger();
		run?.catch((err) => console.error("sync failed", err));
		return c.json({ started: run !== null }, 202);
	});

	return app;
}
