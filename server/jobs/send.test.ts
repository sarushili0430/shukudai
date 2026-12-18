import { describe, expect, it } from "vitest";
import type { PostTarget } from "../domain/ticket.ts";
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
	it("a second start while sending is rejected, so a double click posts once", async () => {
		const h = await withOpenTicket();
		expect(startSend(h.db, h.ticket.id, "明日やります", h.now()).ok).toBe(true);
		expect(startSend(h.db, h.ticket.id, "明日やります", h.now())).toEqual({ ok: false, reason: "rejected" });
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(h.myPosts().map((m) => m.text)).toEqual(["明日やります"]);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", sentText: "明日やります", sendMismatch: false });
	});

	it("the post run receives only the target and the text, nothing read from Slack", async () => {
		const h = await withOpenTicket();
		const seen: PostTarget[] = [];
		const post = h.runner.post.bind(h.runner);
		h.runner.post = (input) => {
			seen.push(input);
			return post(input);
		};
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(seen).toEqual([{ channelId: h.asked.channelId, threadTs: h.asked.ts, text: "了解です" }]);
		expect(getTicket(h.db, h.ticket.id)!.sentTs).toBe(h.myPosts()[0]!.ts);
	});

	it("reconcile after a crash where the post landed does not post again", async () => {
		const h = await withOpenTicket();
		startSend(h.db, h.ticket.id, "明日やります", h.now());
		// The process died after Slack accepted the message but before the DB recorded it.
		const earlier = h.reply({ channelId: h.asked.channelId, threadTs: h.asked.ts }, "明日やります");

		await reconcileSending(h.db, h.runner, h.now);
		expect(h.myPosts()).toHaveLength(1);
		expect(h.runner.calls.post).toBe(0);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", sentTs: earlier.ts });
	});

	it("reconcile posts when the interrupted attempt never reached Slack", async () => {
		const h = await withOpenTicket();
		startSend(h.db, h.ticket.id, "明日やります", h.now());
		await reconcileSending(h.db, h.runner, h.now);
		expect(h.myPosts().map((m) => m.text)).toEqual(["明日やります"]);
		expect(getTicket(h.db, h.ticket.id)!.status).toBe("sent");
	});

	it("a post that landed but reported failure is not posted again on retry", async () => {
		const h = await withOpenTicket({ failPost: "after" });
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "open", lastError: expect.any(String) });

		h.runner.controls.failPost = null;
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(h.myPosts().map((m) => m.text)).toEqual(["了解です"]);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", sentTs: h.myPosts()[0]!.ts });
	});

	it("a check run that fails does not post", async () => {
		const h = await withOpenTicket({ failCheck: true });
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(h.runner.calls.post).toBe(0);
		expect(h.myPosts()).toEqual([]);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "open", draft: "了解です", lastError: expect.any(String) });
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

	it("flags a mismatch when the post lands outside the asked thread", async () => {
		const h = await withOpenTicket({ misroutePost: { threadTs: null } });
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", sentText: "了解です", sendMismatch: true });
	});

	it("a failed post returns the ticket to open with the error, and the user can retry", async () => {
		const h = await withOpenTicket({ failPost: "before" });
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "open", draft: "了解です", lastError: expect.any(String) });
		expect(h.myPosts()).toEqual([]);

		h.runner.controls.failPost = null;
		startSend(h.db, h.ticket.id, "了解です", h.now());
		await performSend(h.db, h.runner, h.ticket.id, h.now);
		expect(getTicket(h.db, h.ticket.id)).toMatchObject({ status: "sent", lastError: null });
		expect(h.myPosts()).toHaveLength(1);
	});
});
