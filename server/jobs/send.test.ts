import { describe, expect, it } from "vitest";
import { getTicket } from "../db.ts";
import { ME, harness } from "./testkit.ts";
import { performSend, reconcileSending, startSend } from "./send.ts";
import { runSync } from "./sync.ts";

async function withOpenTicket(controls = {}) {
	const h = harness(controls);
	const asked = h.say({ text: "<@UME> 明日の件どうしますか", minutesAgo: 10 });
	await runSync(h.deps);
	const ticket = h.all()[0]!;
	const myPosts = () => h.slack.messages.filter((m) => m.userId === ME && m.threadTs === asked.ts);
	return { ...h, ticket, asked, myPosts };
}

describe("send", () => {
	it("a second start while sending is rejected, so a double click sends once", async () => {
		const h = await withOpenTicket();
		expect(startSend(h.db, h.ticket.id, "明日やります", h.now()).ok).toBe(true);
		expect(startSend(h.db, h.ticket.id, "明日やります", h.now())).toEqual({ ok: false, reason: "rejected" });
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(h.myPosts().map((m) => m.text)).toEqual(["明日やります"]);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", sentText: "明日やります", sendMismatch: false });
	});

	it("replies in the thread of a top-level channel message", async () => {
		const h = await withOpenTicket();
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(h.myPosts()).toHaveLength(1);
		expect(getTicket(h.db, h.ticket.id)!.sentTs).toBe(h.myPosts()[0]!.ts);
	});

	it("reconcile on startup does not resend text that already reached Slack", async () => {
		const h = await withOpenTicket();
		startSend(h.db, h.ticket.id, "明日やります", h.now());
		// The process died after Slack accepted the message but before the DB recorded it.
		const earlier = h.reply({ channelId: h.asked.channelId, threadTs: h.asked.ts }, "明日やります");

		await reconcileSending(h.db, h.runner, h.now);
		expect(h.myPosts()).toHaveLength(1);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", sentTs: earlier.ts });
	});

	it("reconcile sends when the interrupted attempt never reached Slack", async () => {
		const h = await withOpenTicket();
		startSend(h.db, h.ticket.id, "明日やります", h.now());
		await reconcileSending(h.db, h.runner, h.now);
		expect(h.myPosts().map((m) => m.text)).toEqual(["明日やります"]);
		expect(getTicket(h.db, h.ticket.id)!.status).toBe("sent");
	});

	it("flags a mismatch when Slack holds different text than was sent", async () => {
		const h = await withOpenTicket({ mangleSent: (t: string) => `${t} (edited)` });
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({
			status: "sent",
			sentText: "了解です (edited)",
			sendMismatch: true,
		});
	});

	it("a failed send returns the ticket to open with the error, and the user can retry", async () => {
		const h = await withOpenTicket({ failSend: true });
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "open", draft: "了解です", lastError: expect.any(String) });
		expect(h.myPosts()).toEqual([]);

		h.runner.controls.failSend = false;
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", lastError: null });
	});
});
