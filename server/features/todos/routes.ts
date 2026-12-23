import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Db } from "../../db.ts";
import { body, idParam } from "../../http.ts";
import { SNOOZE_PRESETS, snoozeUntil } from "../../snooze.ts";
import {
	applyTodoEvent,
	deleteRoutine,
	deleteTodo,
	insertTodo,
	listTodos,
	repeatTodo,
	restoreTodo,
	type TodoResult,
} from "./store.ts";
import { MAX_TITLE_LENGTH, parseTodoId, type TodoId } from "./todo.ts";

const addBody = z.object({ title: z.string().trim().min(1).max(MAX_TITLE_LENGTH), repeat: z.boolean().default(false) });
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

	const simple = (method: "POST" | "DELETE", path: string, run: (id: TodoId) => TodoResult) =>
		app.on(method, `/api/todos/:id${path}`, (c) => {
			const id = idParam(c, parseTodoId);
			return id ? respond(c, run(id)) : c.json({ error: "bad request" }, 400);
		});
	simple("POST", "/done", (id) => applyTodoEvent(db, id, { type: "done" }, now()));
	simple("POST", "/reopen", (id) => applyTodoEvent(db, id, { type: "reopen" }, now()));
	simple("POST", "/repeat", (id) => repeatTodo(db, id, now()));
	simple("POST", "/restore", (id) => restoreTodo(db, id));
	simple("DELETE", "", (id) => deleteTodo(db, id, now()));
	simple("DELETE", "/routine", (id) => deleteRoutine(db, id, now()));

	return app;
}
