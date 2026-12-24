import { describe, expect, it, vi } from "vitest";
import { runSync } from "./features/sync/sync.ts";
import { getTicket } from "./features/tickets/store.ts";
import { ME, MINUTE, harness, testApp } from "./testkit.ts";

async function setup(controls = {}) {
	const h = harness({ sendDelayMs: 20, ...controls });
	const asked = h.say({ text: "<@UME> 資料ください", minutesAgo: 10 });
	await runSync(h.deps);
	return { ...h, ...testApp(h), ticket: h.all()[0]!, asked };
}

describe("api", () => {
	it("returns who wrote a draft after an edit, a snooze and a fresh list request", async () => {
		const s = await setup();
		expect(s.ticket.draftAuthor).toBe("ai");
		const path = `/api/tickets/${s.ticket.id}`;
		const response = await s.app.request(`${path}/draft`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ draft: "自分で編集" }),
		});
		const edited = { draft: "自分で編集", draftAuthor: "user" };
		expect(await response.json()).toMatchObject({ ticket: edited });
		await s.post(`${path}/snooze`, { preset: "3h" });
		expect(await (await s.app.request("/api/tickets")).json()).toMatchObject({ tickets: [{ ...edited, status: "snoozed" }] });
	});

	it("a double click on 送信 sends one message", async () => {
		const s = await setup();
		const [a, b] = await Promise.all([
			s.post(`/api/tickets/${s.ticket.id}/send`, { text: "お送りします" }),
			s.post(`/api/tickets/${s.ticket.id}/send`, { text: "お送りします" }),
		]);
		expect([a.status, b.status].sort()).toEqual([202, 409]);
		await vi.waitFor(() => expect(getTicket(s.db, s.ticket.id)!.status).toBe("sent"));
		expect(s.slack.messages.filter((m) => m.userId === ME).map((m) => m.text)).toEqual(["お送りします"]);
		expect(s.runner.calls.post).toBe(1);
	});

	it("sends the edited text, not the generated draft", async () => {
		const s = await setup();
		await s.post(`/api/tickets/${s.ticket.id}/send`, { text: "編集した返信" });
		await vi.waitFor(() => expect(getTicket(s.db, s.ticket.id)!.sentText).toBe("編集した返信"));
	});

	it("rejects transitions the table does not allow", async () => {
		const s = await setup();
		expect((await s.post(`/api/tickets/${s.ticket.id}/reopen`)).status).toBe(409);
		expect((await s.post(`/api/tickets/${s.ticket.id}/dismiss`)).status).toBe(200);
		expect((await s.post(`/api/tickets/${s.ticket.id}/snooze`, { preset: "3h" })).status).toBe(409);
	});

	it("does not reopen a ticket whose conversation a newer ticket holds", async () => {
		const s = await setup();
		expect((await s.post(`/api/tickets/${s.ticket.id}/dismiss`)).status).toBe(200);
		s.say({ text: "<@UME> やっぱりお願いします", minutesAgo: 5, threadTs: s.asked.ts });
		await runSync(s.deps);
		const live = s.all().filter((t) => t.id !== s.ticket.id && t.status !== "dismissed");
		expect(live).toHaveLength(1);
		const res = await s.post(`/api/tickets/${s.ticket.id}/reopen`);
		expect(res.status).toBe(409);
		expect(await res.json()).toEqual({ error: "claimed" });
		expect(getTicket(s.db, s.ticket.id)!.status).toBe("dismissed");
	});

	it("undoes a snooze and a dismiss", async () => {
		const s = await setup();
		const apply = async (path: string) => {
			const res = await s.post(`/api/tickets/${s.ticket.id}/${path}`, path === "snooze" ? { preset: "3h" } : {});
			expect(res.status).toBe(200);
			return ((await res.json()) as { ticket: { status: string; snoozeUntil: number | null } }).ticket;
		};
		expect(await apply("snooze")).toMatchObject({ status: "snoozed" });
		expect(await apply("reopen")).toMatchObject({ status: "open", snoozeUntil: null });
		expect(await apply("dismiss")).toMatchObject({ status: "dismissed" });
		expect(await apply("reopen")).toMatchObject({ status: "open" });
	});

	it("snoozes until tomorrow 9:00", async () => {
		const s = await setup();
		const res = await s.post(`/api/tickets/${s.ticket.id}/snooze`, { preset: "tomorrow_morning" });
		const { ticket } = (await res.json()) as { ticket: { status: string; snoozeUntil: number } };
		expect(ticket.status).toBe("snoozed");
		expect(new Date(ticket.snoozeUntil).getHours()).toBe(9);
	});

	it("reports consecutive sync failures for the red header", async () => {
		const s = await setup();
		s.runner.controls.failCollect = true;
		await runSync(s.deps);
		const status = (await (await s.app.request("/api/status")).json()) as { consecutiveFailures: number; lastSuccessAt: number };
		expect(status.consecutiveFailures).toBe(1);
		expect(status.lastSuccessAt).not.toBeNull();
	});

	it("says since when new tickets are being judged, until the draft step is over", async () => {
		const s = await setup();
		const judgingSince = async () =>
			((await (await s.app.request("/api/status")).json()) as { judgingSince: number | null }).judgingSince;
		const seen: Record<string, number | null> = {};
		const { draft, research } = s.runner;
		s.runner.draft = async (input) => {
			seen.draft = await judgingSince();
			return draft(input);
		};
		s.runner.research = async (input) => {
			seen.research = await judgingSince();
			return research(input);
		};
		s.advance(MINUTE);
		s.say({ text: "<@UME> 仕様は？", minutesAgo: 0, draftHint: { kind: "reply", summary: "仕様", draft: "確認します", research: "仕様" } });
		const startedAt = s.now();
		await runSync(s.deps);
		expect(seen).toEqual({ draft: startedAt, research: null });
		expect(await judgingSince()).toBeNull();
	});

	it("refuses foreign Host headers and non-JSON writes", async () => {
		const s = await setup();
		expect((await s.app.request("http://evil.example/api/tickets")).status).toBe(403);
		const form = await s.app.request(`/api/tickets/${s.ticket.id}/dismiss`, {
			method: "POST",
			headers: { "content-type": "text/plain" },
			body: "x",
		});
		expect(form.status).toBe(415);
		expect(getTicket(s.db, s.ticket.id)!.status).toBe("open");
	});
});
