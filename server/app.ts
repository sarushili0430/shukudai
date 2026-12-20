import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { ClaudeRunner } from "./claude/runner.ts";
import type { Db } from "./db.ts";
import { sendRoutes } from "./features/send/routes.ts";
import { syncRoutes } from "./features/sync/routes.ts";
import type { Syncer } from "./features/sync/sync.ts";
import { ticketRoutes } from "./features/tickets/routes.ts";
import { todoRoutes } from "./features/todos/routes.ts";

type AppDeps = {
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

export function createApp(deps: AppDeps) {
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

	app.route("/", ticketRoutes(deps));
	app.route("/", sendRoutes(deps));
	app.route("/", syncRoutes(deps));
	app.route("/", todoRoutes(deps));

	if (deps.staticRoot) {
		app.use("/*", serveStatic({ root: deps.staticRoot }));
		app.get("*", serveStatic({ root: deps.staticRoot, path: "index.html" }));
	}
	return app;
}
