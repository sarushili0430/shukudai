import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { SNOOZE_PRESETS, snoozeUntil } from "../../snooze.ts";
import { applyEvent, getTicket, listTickets, updateDraft, type ApplyResult } from "./store.ts";
import { MAX_TEXT_LENGTH, parseTicketId, type TicketEvent, type TicketId } from "./ticket.ts";

const draftBody = z.object({ draft: z.string().max(MAX_TEXT_LENGTH) });
const snoozeBody = z.object({ preset: z.enum(SNOOZE_PRESETS) });

export function ticketId(c: Context): TicketId | null {
	try {
		return parseTicketId(c.req.param("id") ?? "");
	} catch {
		return null;
	}
}

export async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
	const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
	return parsed.success ? parsed.data : null;
}

export function respond(c: Context, r: ApplyResult, okStatus: 200 | 202 = 200) {
	if (r.ok) return c.json({ ticket: r.ticket }, okStatus);
	return c.json({ error: r.reason }, r.reason === "not_found" ? 404 : 409);
}

export function ticketRoutes({ db, now }: { db: Db; now: () => number }) {
	const app = new Hono();

	app.get("/api/tickets", (c) => c.json({ tickets: listTickets(db) }));

	app.put("/api/tickets/:id/draft", async (c) => {
		const id = ticketId(c);
		const b = await body(c, draftBody);
		if (!id || !b) return c.json({ error: "bad request" }, 400);
		if (!updateDraft(db, id, b.draft, now())) {
			return getTicket(db, id) ? c.json({ error: "not editable" }, 409) : c.json({ error: "not_found" }, 404);
		}
		return c.json({ ticket: getTicket(db, id) });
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

	return app;
}
