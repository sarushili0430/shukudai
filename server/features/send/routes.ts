import { Hono } from "hono";
import { z } from "zod";
import type { ClaudeRunner } from "../../claude/runner.ts";
import type { Db } from "../../db.ts";
import { body } from "../../http.ts";
import { respond, ticketId } from "../tickets/routes.ts";
import { MAX_TEXT_LENGTH } from "../tickets/ticket.ts";
import { performSend, startSend } from "./send.ts";

const sendBody = z.object({ text: z.string().max(MAX_TEXT_LENGTH).refine((s) => s.trim().length > 0, "empty") });

export function sendRoutes({ db, runner, now }: { db: Db; runner: ClaudeRunner; now: () => number }) {
	const app = new Hono();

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

	return app;
}
