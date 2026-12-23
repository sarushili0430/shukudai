import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { body, idParam } from "../../http.ts";
import { SNOOZE_PRESETS, snoozeUntil } from "../../snooze.ts";
import { applyTodoEvent, deleteTodo, insertTodo, listTodos, restoreTodo, setRepeat, type TodoResult } from "./store.ts";
import { MAX_TITLE_LENGTH, parseTodoId } from "./todo.ts";

const addBody = z.object({ title: z.string().trim().min(1).max(MAX_TITLE_LENGTH), repeat: z.boolean().default(false) });
const repeatBody = z.object({ repeat: z.boolean() });
const snoozeBody = z.object({ preset: z.enum(SNOOZE_PRESETS) });

function respond(c: Context, r: TodoResult) {
	if (r.ok) return c.json({ todo: r.todo });
	return c.json({ error: r.reason }, r.reason === "not_found" ? 404 : 409);
}

export function todoRoutes({ db, now }: { db: Db; now: () => number }) {
	const app = new Hono();

	app.get("/api/todos", (c) => c.json({ todos: listTodos(db, now()) }));

	app.post("/api/todos", async (c) => {
		const b = await body(c, addBody);
		if (!b) return c.json({ error: "bad request" }, 400);
		return c.json({ todo: insertTodo(db, b.title, now(), b.repeat) }, 201);
	});

	app.post("/api/todos/:id/snooze", async (c) => {
		const id = idParam(c, parseTodoId);
		const b = await body(c, snoozeBody);
		if (!id || !b) return c.json({ error: "bad request" }, 400);
		return respond(c, applyTodoEvent(db, id, { type: "snooze", until: snoozeUntil(b.preset, now()) }, now()));
	});

	app.post("/api/todos/:id/repeat", async (c) => {
		const id = idParam(c, parseTodoId);
		const b = await body(c, repeatBody);
		if (!id || !b) return c.json({ error: "bad request" }, 400);
		return respond(c, setRepeat(db, id, b.repeat, now()));
	});

	app.post("/api/todos/:id/restore", (c) => {
		const id = idParam(c, parseTodoId);
		return id ? respond(c, restoreTodo(db, id)) : c.json({ error: "bad request" }, 400);
	});

	app.delete("/api/todos/:id", (c) => {
		const id = idParam(c, parseTodoId);
		return id ? respond(c, deleteTodo(db, id, now())) : c.json({ error: "bad request" }, 400);
	});

	for (const event of [{ type: "done" }, { type: "reopen" }] as const) {
		app.post(`/api/todos/:id/${event.type}`, (c) => {
			const id = idParam(c, parseTodoId);
			if (!id) return c.json({ error: "bad request" }, 400);
			return respond(c, applyTodoEvent(db, id, event, now()));
		});
	}

	return app;
}
