import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { ClaudeRunner } from "./claude/runner.ts";
import {
	applyEvent,
	getTicket,
	listTickets,
	myUserId,
	recentRuns,
	updateDraft,
	type ApplyResult,
	type Db,
	type SyncRun,
} from "./db.ts";
import { MAX_TEXT_LENGTH, snoozeUntil, type TicketEvent } from "./domain/ticket.ts";
import { parseTicketId, type TicketId } from "./domain/types.ts";
import { performSend, startSend } from "./jobs/send.ts";
import type { Syncer } from "./jobs/sync.ts";

export type AppDeps = {
	db: Db;
	runner: ClaudeRunner;
	syncer: Syncer;
	now: () => number;
	// host[:port] values the browser may use. Anything else is a DNS-rebinding attempt.
	allowedHosts: readonly string[];
	staticRoot: string | null;
	mode: "real" | "fake";
	intervalMs: number;
};

export type SyncHealth = {
	running: boolean;
	lastSuccessAt: number | null;
	lastRun: SyncRun | null;
	// Failed runs since the last success. The header turns red when this is above zero.
	consecutiveFailures: number;
};

export function syncHealth(runs: readonly SyncRun[], running: boolean): SyncHealth {
	const finished = runs.filter((r) => r.status !== "running");
	const lastOk = finished.find((r) => r.status === "ok");
	const failures = lastOk ? finished.indexOf(lastOk) : finished.length;
	return {
		running,
		lastSuccessAt: lastOk ? (lastOk.finishedAt ?? lastOk.startedAt) : null,
		lastRun: finished[0] ?? null,
		consecutiveFailures: failures,
	};
}

const sendBody = z.object({ text: z.string().max(MAX_TEXT_LENGTH).refine((s) => s.trim().length > 0, "empty") });
const draftBody = z.object({ draft: z.string().max(MAX_TEXT_LENGTH) });
const snoozeBody = z.object({ preset: z.enum(["3h", "tomorrow_morning"]) });

function ticketId(c: Context): TicketId | null {
	try {
		return parseTicketId(c.req.param("id") ?? "");
	} catch {
		return null;
	}
}

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
	const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
	return parsed.success ? parsed.data : null;
}

function respond(c: Context, r: ApplyResult, okStatus: 200 | 202 = 200) {
	if (r.ok) return c.json({ ticket: r.ticket }, okStatus);
	return c.json({ error: r.reason }, r.reason === "not_found" ? 404 : 409);
}

export function createApp(deps: AppDeps) {
	const { db, runner, syncer, now } = deps;
	const app = new Hono();

	app.use("*", async (c, next) => {
		if (!deps.allowedHosts.includes(new URL(c.req.url).host)) return c.text("forbidden host", 403);
		await next();
	});

	// A cross-site page cannot send application/json without a CORS preflight, which this server never answers.
	app.use("/api/*", async (c, next) => {
		if (c.req.method !== "GET" && !c.req.header("content-type")?.startsWith("application/json")) {
			return c.json({ error: "content-type must be application/json" }, 415);
		}
		await next();
	});

	app.get("/api/tickets", (c) => c.json({ tickets: listTickets(db) }));

	app.get("/api/status", (c) =>
		c.json({
			...syncHealth(recentRuns(db), syncer.running()),
			myUserId: myUserId(db),
			mode: deps.mode,
			intervalMs: deps.intervalMs,
		}),
	);

	app.post("/api/sync", (c) => {
		const run = syncer.trigger();
		run?.catch((err) => console.error("sync failed", err));
		return c.json({ started: run !== null }, 202);
	});

	app.put("/api/tickets/:id/draft", async (c) => {
		const id = ticketId(c);
		const b = await body(c, draftBody);
		if (!id || !b) return c.json({ error: "bad request" }, 400);
		if (!updateDraft(db, id, b.draft, now())) {
			return getTicket(db, id) ? c.json({ error: "not editable" }, 409) : c.json({ error: "not_found" }, 404);
		}
		return c.json({ ticket: getTicket(db, id) });
	});

	app.post("/api/tickets/:id/send", async (c) => {
		const id = ticketId(c);
		const b = await body(c, sendBody);
		if (!id || !b) return c.json({ error: "bad request" }, 400);
		const started = startSend(db, id, b.text, now());
		if (started.ok) {
			performSend(db, runner, id, now).catch((err) => console.error("send failed", id, err));
		}
		return respond(c, started, 202);
	});

	app.post("/api/tickets/:id/snooze", async (c) => {
		const id = ticketId(c);
		const b = await body(c, snoozeBody);
		if (!id || !b) return c.json({ error: "bad request" }, 400);
		return respond(c, applyEvent(db, id, { type: "snooze", until: snoozeUntil(b.preset, now()) }, now()));
	});

	const simple = (path: string, event: TicketEvent) =>
		app.post(`/api/tickets/:id/${path}`, (c) => {
			const id = ticketId(c);
			if (!id) return c.json({ error: "bad request" }, 400);
			return respond(c, applyEvent(db, id, event, now()));
		});
	simple("dismiss", { type: "dismiss" });
	simple("reopen", { type: "reopen" });

	if (deps.staticRoot) {
		app.use("/*", serveStatic({ root: deps.staticRoot }));
		app.get("*", serveStatic({ root: deps.staticRoot, path: "index.html" }));
	}
	return app;
}
