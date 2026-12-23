import { brandChecked, type Brand } from "../../slack.ts";

export type TodoId = Brand<string, "TodoId">;
export const parseTodoId = (raw: string) => brandChecked<TodoId>(/^[0-9a-f-]{36}$/, "todo id", raw);

type RoutineId = Brand<string, "RoutineId">;
export const parseRoutineId = (raw: string) => brandChecked<RoutineId>(/^[0-9a-f-]{36}$/, "routine id", raw);

export const TODO_STATUSES = ["open", "snoozed", "done"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];

// A todo I wrote down myself, as opposed to a ticket that sync made from Slack.
export type Todo = {
	id: TodoId;
	title: string;
	status: TodoStatus;
	snoozeUntil: number | null;
	// The routine this is one day's todo of, or null for a todo that comes once.
	routineId: RoutineId | null;
	createdAt: number;
	updatedAt: number;
};

export type TodoEvent = { type: "snooze"; until: number } | { type: "snooze_expired" } | { type: "done" } | { type: "reopen" };

// The whole todo lifecycle. A (status, event) pair missing here is rejected.
const TRANSITIONS: { [T in TodoEvent["type"]]: { from: readonly TodoStatus[]; to: TodoStatus } } = {
	snooze: { from: ["open"], to: "snoozed" },
	snooze_expired: { from: ["snoozed"], to: "open" },
	done: { from: ["open", "snoozed"], to: "done" },
	reopen: { from: ["snoozed", "done"], to: "open" },
};

export const canApplyTodo = (from: TodoStatus, type: TodoEvent["type"]) => TRANSITIONS[type].from.includes(from);

// Every column a transition writes. snooze_until is non-null exactly when the status is snoozed.
type TodoPatch = { status: TodoStatus; snoozeUntil: number | null };

export function transitionTodo(from: TodoStatus, event: TodoEvent): TodoPatch | null {
	if (!canApplyTodo(from, event.type)) return null;
	return { status: TRANSITIONS[event.type].to, snoozeUntil: event.type === "snooze" ? event.until : null };
}

// The server refuses a title longer than this, after trimming.
export const MAX_TITLE_LENGTH = 500;
