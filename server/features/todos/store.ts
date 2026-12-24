import { randomUUID } from "node:crypto";
import { numOrNull, str, tx, type Db, type Row } from "../../db.ts";
import { dayOf, isWorkday } from "../../day.ts";
import { listedSince } from "../../retention.ts";
import { parseRoutineId, parseTodoId, transitionTodo, type Todo, type TodoEvent, type TodoId, type TodoStatus } from "./todo.ts";

function rowToTodo(r: Row): Todo {
	return {
		id: parseTodoId(str(r.id!)),
		title: str(r.title!),
		status: str(r.status!) as TodoStatus,
		snoozeUntil: numOrNull(r.snooze_until!),
		routineId: r.live_routine_id === null ? null : parseRoutineId(str(r.live_routine_id!)),
		createdAt: Number(r.created_at),
		updatedAt: Number(r.updated_at),
	};
}

// Every read goes through this, so a deleted todo is never seen, nor a routine that has ended.
const SELECT_TODOS = `SELECT t.*, r.id AS live_routine_id FROM todos t
	LEFT JOIN routines r ON r.id = t.routine_id AND r.deleted_at IS NULL WHERE t.deleted_at IS NULL`;

function getTodo(db: Db, id: TodoId): Todo | null {
	const row = db.prepare(`${SELECT_TODOS} AND t.id = ?`).get(id);
	return row ? rowToTodo(row) : null;
}

export type TodoResult = { ok: true; todo: Todo } | { ok: false; reason: "not_found" | "rejected" | "conflict" };

const found = (todo: Todo | null): TodoResult => (todo ? { ok: true, todo } : { ok: false, reason: "not_found" });

export function insertTodo(db: Db, title: string, now: number, repeat = false): Todo {
	const id = parseTodoId(randomUUID());
	return tx(db, () => {
		db.prepare("INSERT INTO todos (id, title, status, created_at, updated_at) VALUES (?, ?, 'open', ?, ?)").run(id, title, now, now);
		if (repeat) startRoutine(db, id, title, now);
		return getTodo(db, id)!;
	});
}

// The todo itself stands for today, even on a weekend, so the next one comes on the next workday.
function startRoutine(db: Db, id: TodoId, title: string, now: number): void {
	const routineId = randomUUID();
	db.prepare("INSERT INTO routines (id, title, created_at) VALUES (?, ?, ?)").run(routineId, title, now);
	db.prepare("UPDATE todos SET routine_id = ?, routine_day = ?, updated_at = ? WHERE id = ?").run(routineId, dayOf(now), now, id);
}

export function repeatTodo(db: Db, id: TodoId, now: number): TodoResult {
	return tx(db, () => {
		const current = getTodo(db, id);
		if (current && current.routineId === null) startRoutine(db, id, current.title, now);
		return found(getTodo(db, id));
	});
}

// Only marked, so the toast can bring it back, and so a routine does not make the same day's todo again.
export function deleteTodo(db: Db, id: TodoId, now: number): TodoResult {
	const current = getTodo(db, id);
	db.prepare("UPDATE todos SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").run(now, id);
	return found(current);
}

// Ends the routine this todo belongs to, along with what it has left to do. The finished ones stay as a record.
// All of them share one deleted_at, which is how restoreTodo knows what went together.
export function deleteRoutine(db: Db, id: TodoId, now: number): TodoResult {
	return tx(db, () => {
		const current = getTodo(db, id);
		if (!current) return found(null);
		if (current.routineId === null) return { ok: false, reason: "rejected" };
		db.prepare("UPDATE routines SET deleted_at = ? WHERE id = ?").run(now, current.routineId);
		db.prepare("UPDATE todos SET deleted_at = ? WHERE routine_id = ? AND status <> 'done' AND deleted_at IS NULL").run(
			now,
			current.routineId,
		);
		return found(getTodo(db, id) ?? current);
	});
}

// Undoes deleteTodo, or deleteRoutine from any of its todos.
export function restoreTodo(db: Db, id: TodoId): TodoResult {
	return tx(db, () => {
		const routine = db
			.prepare("SELECT id, deleted_at FROM routines WHERE deleted_at IS NOT NULL AND id = (SELECT routine_id FROM todos WHERE id = ?)")
			.get(id);
		if (routine) {
			db.prepare("UPDATE todos SET deleted_at = NULL WHERE routine_id = ? AND deleted_at = ?").run(routine.id!, routine.deleted_at!);
			db.prepare("UPDATE routines SET deleted_at = NULL WHERE id = ?").run(routine.id!);
		}
		db.prepare("UPDATE todos SET deleted_at = NULL WHERE id = ?").run(id);
		return found(getTodo(db, id));
	});
}

const DELETED_KEPT_MS = 24 * 60 * 60 * 1000;

// Turns the page to today: drops unfinished routine todos of earlier days, unless touched today, and makes today's.
// Like waking, listing does this rather than a timer, and doing it again changes nothing more.
function rollRoutines(db: Db, now: number): void {
	const today = dayOf(now);
	const midnight = new Date(now).setHours(0, 0, 0, 0);
	for (const table of ["todos", "routines"]) db.prepare(`DELETE FROM ${table} WHERE deleted_at <= ?`).run(now - DELETED_KEPT_MS);
	db.prepare("DELETE FROM todos WHERE status <> 'done' AND routine_day < ? AND updated_at < ?").run(today, midnight);
	if (!isWorkday(now)) return;
	const add = db.prepare(
		`INSERT INTO todos (id, title, status, created_at, updated_at, routine_id, routine_day) VALUES (?, ?, 'open', ?, ?, ?, ?)
		ON CONFLICT (routine_id, routine_day) DO NOTHING`,
	);
	for (const r of db.prepare("SELECT id, title FROM routines WHERE deleted_at IS NULL ORDER BY created_at, rowid").all()) {
		add.run(randomUUID(), str(r.title!), now, now, str(r.id!), today);
	}
}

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
	const due = db.prepare("SELECT id FROM todos WHERE status = 'snoozed' AND snooze_until <= ? AND deleted_at IS NULL").all(now);
	for (const r of due) applyTodoEvent(db, parseTodoId(str(r.id!)), { type: "snooze_expired" }, now);
}

// Every open or snoozed todo, oldest first, then the lately done. Older done ones stay in the database, their only copy.
export function listTodos(db: Db, now: number): Todo[] {
	tx(db, () => rollRoutines(db, now));
	wakeSnoozed(db, now);
	const live = db.prepare(`${SELECT_TODOS} AND t.status <> 'done' ORDER BY t.created_at, t.rowid`).all();
	const done = db.prepare(`${SELECT_TODOS} AND t.status = 'done' AND t.updated_at >= ? ORDER BY t.updated_at DESC`).all(listedSince(now));
	return [...live, ...done].map(rowToTodo);
}
