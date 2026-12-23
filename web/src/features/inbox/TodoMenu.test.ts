import { describe, expect, it } from "vitest";
import { parseRoutineId, parseTodoId, type Todo } from "../../../../server/features/todos/todo.ts";
import { todoMenu } from "./TodoMenu.tsx";

const routineId = parseRoutineId("00000000-0000-4000-a000-000000000001");
const entries = (over: Partial<Todo>) =>
	todoMenu({
		source: "manual",
		id: parseTodoId("00000000-0000-4000-9000-000000000001"),
		title: "日報",
		status: "open",
		snoozeUntil: null,
		routineId: null,
		createdAt: 0,
		updatedAt: 0,
		...over,
	}).map((e) => [e.type, e.label]);

describe("todoMenu", () => {
	it("offers to repeat or delete an ordinary todo, and only to delete a finished one", () => {
		expect(entries({})).toEqual([["repeat", "毎日くり返す"], ["delete", "削除"]]);
		expect(entries({ status: "done" })).toEqual([["delete", "削除"]]);
	});

	it("tells one day of a routine from the whole of it", () => {
		expect(entries({ routineId })).toEqual([["delete", "今日の分を削除"], ["delete_routine", "毎日やることごと削除"]]);
		expect(entries({ routineId, status: "done" })[0]).toEqual(["delete", "この記録を削除"]);
	});
});
