import { describe, expect, it } from "vitest";
import { TODO_STATUSES, canApplyTodo, transitionTodo, type TodoEvent, type TodoStatus } from "./todo.ts";

const EVENTS: Record<string, TodoEvent> = {
	snooze: { type: "snooze", until: 1 },
	snooze_expired: { type: "snooze_expired" },
	done: { type: "done" },
	reopen: { type: "reopen" },
};

// docs/design.md todo transition table, written out independently of the implementation.
const SPEC: Array<[TodoStatus[], string, TodoStatus]> = [
	[["open"], "snooze", "snoozed"],
	[["snoozed"], "snooze_expired", "open"],
	[["open", "snoozed"], "done", "done"],
	[["snoozed", "done"], "reopen", "open"],
];

function expected(from: TodoStatus, eventName: string): TodoStatus | null {
	const row = SPEC.find(([froms, e]) => e === eventName && froms.includes(from));
	return row ? row[2] : null;
}

describe("todo transitions", () => {
	for (const from of TODO_STATUSES) {
		for (const [name, event] of Object.entries(EVENTS)) {
			const want = expected(from, name);
			it(`${from} --${name}--> ${want ?? "rejected"}`, () => {
				expect(transitionTodo(from, event)?.status ?? null).toBe(want);
				expect(canApplyTodo(from, event.type)).toBe(want !== null);
			});
		}
	}

	it("snooze_until is set only while snoozed", () => {
		expect(transitionTodo("open", { type: "snooze", until: 123 })).toEqual({ status: "snoozed", snoozeUntil: 123 });
		expect(transitionTodo("snoozed", EVENTS.snooze_expired!)).toEqual({ status: "open", snoozeUntil: null });
		expect(transitionTodo("snoozed", EVENTS.done!)).toEqual({ status: "done", snoozeUntil: null });
		expect(transitionTodo("snoozed", EVENTS.reopen!)).toEqual({ status: "open", snoozeUntil: null });
	});
});
