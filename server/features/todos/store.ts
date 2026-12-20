import { randomUUID } from "node:crypto";
import { numOrNull, str, type Db, type Row } from "../../db.ts";
import { parseTodoId, transitionTodo, type Todo, type TodoEvent, type TodoId, type TodoStatus } from "./todo.ts";

function rowToTodo(r: Row): Todo {
	return {
		id: parseTodoId(str(r.id!)),
		title: str(r.title!),
		status: str(r.status!) as TodoStatus,
		snoozeUntil: numOrNull(r.snooze_until!),
		createdAt: Number(r.created_at),
		updatedAt: Number(r.updated_at),
	};
}

function getTodo(db: Db, id: TodoId): Todo | null {
	const row = db.prepare("SELECT * FROM todos WHERE id = ?").get(id);
	return row ? rowToTodo(row) : null;
}

export function insertTodo(db: Db, title: string, now: number): Todo {
	const id = parseTodoId(randomUUID());
	db.prepare("INSERT INTO todos (id, title, status, created_at, updated_at) VALUES (?, ?, 'open', ?, ?)").run(id, title, now, now);
	return getTodo(db, id)!;
}

export type TodoResult = { ok: true; todo: Todo } | { ok: false; reason: "not_found" | "rejected" | "conflict" };

// Compare-and-set: the UPDATE only lands if the status is still the one the transition was computed from.
export function applyTodoEvent(db: Db, id: TodoId, event: TodoEvent, now: number): TodoResult {
	const current = getTodo(db, id);
	if (!current) return { ok: false, reason: "not_found" };
	const patch = transitionTodo(current.status, event);
	if (!patch) return { ok: false, reason: "rejected" };
	const res = db
		.prepare("UPDATE todos SET status = ?, snooze_until = ?, updated_at = ? WHERE id = ? AND status = ?")
		.run(patch.status, patch.snoozeUntil, now, id, current.status);
	if (res.changes !== 1) return { ok: false, reason: "conflict" };
	return { ok: true, todo: getTodo(db, id)! };
}

// No timer wakes a todo. Listing them first returns every one whose snooze has run out, so running it
// again, or from two requests at once, changes nothing more.
function wakeSnoozed(db: Db, now: number): void {
	const due = db.prepare("SELECT id FROM todos WHERE status = 'snoozed' AND snooze_until <= ?").all(now);
	for (const r of due) applyTodoEvent(db, parseTodoId(str(r.id!)), { type: "snooze_expired" }, now);
}

// Every open or snoozed todo, oldest first, then the latest 100 done.
export function listTodos(db: Db, now: number): Todo[] {
	wakeSnoozed(db, now);
	const live = db.prepare("SELECT * FROM todos WHERE status <> 'done' ORDER BY created_at, rowid").all();
	const done = db.prepare("SELECT * FROM todos WHERE status = 'done' ORDER BY updated_at DESC LIMIT 100").all();
	return [...live, ...done].map(rowToTodo);
}
