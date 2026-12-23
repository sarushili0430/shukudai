import { Hono } from "hono";
import { myUserId, type Db } from "../../db.ts";
import { recentRuns, type SyncRun } from "./runs.ts";
import type { Syncer } from "./sync.ts";

export type SyncHealth = {
	running: boolean;
	// The last probe found no connection. Sync waits for one, and the failures below are not news until then.
	offline: boolean;
	lastSuccessAt: number | null;
	lastRun: SyncRun | null;
	// Failed runs since the last success. The header turns red when this is above zero.
	consecutiveFailures: number;
};

function syncHealth(runs: readonly SyncRun[], running: boolean, offline: boolean): SyncHealth {
	const finished = runs.filter((r) => r.status !== "running");
	const lastOk = finished.find((r) => r.status === "ok");
	const failures = lastOk ? finished.indexOf(lastOk) : finished.length;
	return {
		running,
		offline,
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
			...syncHealth(recentRuns(db), syncer.running(), syncer.offline()),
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
