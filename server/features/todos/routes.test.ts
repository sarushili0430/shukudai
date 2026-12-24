import { describe, expect, it } from "vitest";
import { harness, MINUTE, testApp } from "../../testkit.ts";
import type { Todo } from "./todo.ts";

function setup() {
	const h = harness();
	const { app, post } = testApp(h);
	const list = async () => ((await (await app.request("/api/todos")).json()) as { todos: Todo[] }).todos;
	const add = async (title: string) => {
		const res = await post("/api/todos", { title });
		expect(res.status).toBe(201);
		return ((await res.json()) as { todo: Todo }).todo;
	};
	const act = async (todo: Todo, path: string, json: unknown = {}) => {
		const res = await post(`/api/todos/${todo.id}/${path}`, json);
		return { status: res.status, body: (await res.json()) as { todo?: Todo; error?: string } };
	};
	const del = (path: string) => app.request(path, { method: "DELETE", headers: { "content-type": "application/json" } });
	const remove = (todo: Todo) => del(`/api/todos/${todo.id}`);
	const removeRoutine = (todo: Todo) => del(`/api/todos/${todo.id}/routine`);
	return { ...h, post, list, add, act, remove, removeRoutine };
}

const DAY = 24 * 60 * MINUTE;

describe("todos api", () => {
	it("adds a todo with its title trimmed, open, and lists it", async () => {
		const s = setup();
		const todo = await s.add("  請求書を送る \n");
		expect(todo).toMatchObject({ title: "請求書を送る", status: "open", snoozeUntil: null, createdAt: s.now() });
		expect(await s.list()).toEqual([todo]);
	});

	it("refuses a missing, empty, blank or too long title and stores nothing", async () => {
		const s = setup();
		for (const json of [{}, { title: "" }, { title: " \n\t" }, { title: "あ".repeat(501) }, { title: 3 }]) {
			expect((await s.post("/api/todos", json)).status, JSON.stringify(json)).toBe(400);
		}
		expect(await s.list()).toEqual([]);
		expect((await s.add("あ".repeat(500))).title).toHaveLength(500);
	});

	it("lists open todos oldest first", async () => {
		const s = setup();
		const first = await s.add("一つ目");
		s.advance(MINUTE);
		const second = await s.add("二つ目");
		expect((await s.list()).map((t) => t.id)).toEqual([first.id, second.id]);
	});

	it("brings a snoozed todo back once its time has passed, however often it is listed", async () => {
		const s = setup();
		const todo = await s.add("見積もりを確認する");
		const snoozed = await s.act(todo, "snooze", { preset: "3h" });
		expect(snoozed.body.todo).toMatchObject({ status: "snoozed", snoozeUntil: s.now() + 180 * MINUTE });

		s.advance(180 * MINUTE - 1);
		expect(await s.list()).toMatchObject([{ status: "snoozed" }]);
		s.advance(1);
		expect(await s.list()).toMatchObject([{ status: "open", snoozeUntil: null }]);
		expect(await s.list()).toMatchObject([{ status: "open", snoozeUntil: null }]);
	});

	it("completes a todo and reopens it", async () => {
		const s = setup();
		const todo = await s.add("会議室を予約する");
		expect(await s.act(todo, "done")).toMatchObject({ status: 200, body: { todo: { status: "done" } } });
		expect(await s.list()).toMatchObject([{ id: todo.id, status: "done" }]);
		expect(await s.act(todo, "reopen")).toMatchObject({ status: 200, body: { todo: { status: "open" } } });
	});

	it("completes or unsnoozes a snoozed todo, clearing its snooze", async () => {
		const s = setup();
		const a = await s.add("a");
		const b = await s.add("b");
		await s.act(a, "snooze", { preset: "tomorrow_morning" });
		await s.act(b, "snooze", { preset: "3h" });
		expect((await s.act(a, "done")).body.todo).toMatchObject({ status: "done", snoozeUntil: null });
		expect((await s.act(b, "reopen")).body.todo).toMatchObject({ status: "open", snoozeUntil: null });
	});

	it("rejects transitions the table does not allow", async () => {
		const s = setup();
		const todo = await s.add("名刺を発注する");
		expect(await s.act(todo, "reopen")).toEqual({ status: 409, body: { error: "rejected" } });
		await s.act(todo, "done");
		expect(await s.act(todo, "done")).toEqual({ status: 409, body: { error: "rejected" } });
		expect(await s.act(todo, "snooze", { preset: "3h" })).toEqual({ status: 409, body: { error: "rejected" } });
		expect(await s.list()).toMatchObject([{ status: "done" }]);
	});

	it("answers 404 for an unknown todo and 400 for a malformed id or preset", async () => {
		const s = setup();
		const todo = await s.add("x");
		expect((await s.post("/api/todos/00000000-0000-4000-8000-000000000000/done")).status).toBe(404);
		expect((await s.post("/api/todos/not-an-id/done")).status).toBe(400);
		expect((await s.act(todo, "snooze", { preset: "forever" })).status).toBe(400);
	});

	it("lists done todos for 7 days, newest first, and open ones however old", async () => {
		const s = setup();
		const open = await s.add("まだ");
		const first = await s.add("一つ目");
		const second = await s.add("二つ目");
		await s.act(first, "done");
		s.advance(DAY);
		await s.act(second, "done");
		const listed = async () => (await s.list()).map((t) => t.title);
		s.advance(6 * DAY);
		expect(await listed()).toEqual(["まだ", "二つ目", "一つ目"]);
		s.advance(1);
		expect(await listed()).toEqual(["まだ", "二つ目"]);
		s.advance(60 * DAY);
		expect(await listed()).toEqual([open.title]);
		// Only unlisted: nothing else holds a copy.
		expect(s.db.prepare("SELECT count(*) AS n FROM todos WHERE status = 'done'").get()).toEqual({ n: 2 });
	});
});

describe("deleting a todo", () => {
	it("deletes in any status, and restore brings it back as it was", async () => {
		const s = setup();
		const open = await s.add("打ち間違い");
		const done = await s.add("済んだもの");
		await s.act(done, "done");
		expect((await s.remove(open)).status).toBe(200);
		expect((await s.remove(done)).status).toBe(200);
		expect(await s.list()).toEqual([]);
		expect((await s.act(open, "done")).status).toBe(404);
		expect((await s.remove(open)).status).toBe(404);

		expect(await s.act(open, "restore")).toMatchObject({ status: 200, body: { todo: { status: "open" } } });
		expect(await s.list()).toMatchObject([{ id: open.id }]);
	});

	it("forgets a deleted todo after a day", async () => {
		const s = setup();
		const todo = await s.add("x");
		await s.remove(todo);
		s.advance(DAY);
		await s.list();
		expect((await s.act(todo, "restore")).status).toBe(404);
	});
});

// The harness clock starts on Friday 2026-12-18.
describe("routines", () => {
	const routine = async (s: ReturnType<typeof setup>, title: string) => {
		const res = await s.post("/api/todos", { title, repeat: true });
		return ((await res.json()) as { todo: Todo }).todo;
	};
	const open = async (s: ReturnType<typeof setup>) => (await s.list()).filter((t) => t.status !== "done").map((t) => t.title);

	it("comes back on the next weekday, skipping the weekend, whether or not it was done", async () => {
		const s = setup();
		const clockIn = await routine(s, "出勤の打刻");
		await routine(s, "退勤の打刻");
		expect(clockIn.routineId).not.toBeNull();
		await s.act(clockIn, "done");
		expect(await open(s)).toEqual(["退勤の打刻"]);

		s.advance(DAY);
		expect(await open(s)).toEqual([]);
		s.advance(2 * DAY);
		expect(await open(s)).toEqual(["出勤の打刻", "退勤の打刻"]);
		// Listing again makes no more, and Friday's finished one stays in the done list.
		expect(await s.list()).toHaveLength(3);
	});

	it("does not carry an unfinished or snoozed one over, and leaves ordinary todos alone", async () => {
		const s = setup();
		await s.add("普通のToDo");
		const todo = await routine(s, "日報");
		await s.act(todo, "snooze", { preset: "tomorrow_morning" });
		s.advance(3 * DAY);
		const listed = await s.list();
		expect(listed.map((t) => [t.title, t.status])).toEqual([["普通のToDo", "open"], ["日報", "open"]]);
		expect(listed.map((t) => t.id)).not.toContain(todo.id);
	});

	it("deletes only today's one, which does not come back until the next weekday", async () => {
		const s = setup();
		await s.remove(await routine(s, "日報"));
		expect(await s.list()).toEqual([]);
		s.advance(3 * DAY);
		expect(await open(s)).toEqual(["日報"]);
	});

	it("makes an existing todo repeat, with itself as today's one", async () => {
		const s = setup();
		const todo = await s.add("日報");
		const first = (await s.act(todo, "repeat")).body.todo!;
		expect(first).toMatchObject({ id: todo.id, routineId: expect.any(String) });
		expect((await s.act(todo, "repeat")).body.todo!.routineId).toBe(first.routineId);
		expect(await s.list()).toHaveLength(1);
		s.advance(3 * DAY);
		expect(await open(s)).toEqual(["日報"]);
	});

	it("deletes a whole routine for good, keeping its finished todos as ordinary records", async () => {
		const s = setup();
		await s.act(await routine(s, "日報"), "done");
		s.advance(3 * DAY);
		const monday = (await s.list()).find((t) => t.status === "open")!;
		expect((await s.removeRoutine(monday)).status).toBe(200);
		expect(await s.list()).toMatchObject([{ title: "日報", status: "done", routineId: null }]);
		s.advance(DAY);
		expect(await open(s)).toEqual([]);
	});

	it("brings a whole routine back with restore, also when deleted from a finished todo", async () => {
		const s = setup();
		const friday = await routine(s, "日報");
		await s.act(friday, "done");
		s.advance(3 * DAY);
		const before = await s.list();
		expect((await s.removeRoutine(friday)).status).toBe(200);
		expect(await open(s)).toEqual([]);
		expect((await s.act(friday, "restore")).status).toBe(200);
		expect(await s.list()).toEqual(before);
		s.advance(DAY);
		expect(await open(s)).toEqual(["日報"]);
	});

	it("does not bring back a day deleted on its own when the routine is restored", async () => {
		const s = setup();
		const friday = await routine(s, "日報");
		await s.act(friday, "done");
		s.advance(3 * DAY);
		await s.remove((await s.list()).find((t) => t.status === "open")!);
		s.advance(MINUTE);
		await s.removeRoutine(friday);
		await s.act(friday, "restore");
		expect(await open(s)).toEqual([]);
	});

	it("refuses to delete the routine of a todo that has none", async () => {
		const s = setup();
		expect((await s.removeRoutine(await s.add("普通のToDo"))).status).toBe(409);
	});

	it("keeps a finished one that was reopened the next day", async () => {
		const s = setup();
		const todo = await routine(s, "日報");
		await s.act(todo, "done");
		s.advance(3 * DAY);
		await s.list();
		await s.act(todo, "reopen");
		expect((await s.list()).filter((t) => t.status === "open")).toHaveLength(2);
	});
});
