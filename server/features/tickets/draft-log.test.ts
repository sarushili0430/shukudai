import { describe, expect, it } from "vitest";
import { DM_ALICE, MINUTE, harness, testApp } from "../../testkit.ts";
import { performSend, startSend } from "../send/send.ts";
import { runSync } from "../sync/sync.ts";
import { draftReport, listAiDrafts } from "./draft-log.ts";
import { applyEvent, updateDraft } from "./store.ts";
import type { TicketKind } from "./ticket.ts";

const DAY = 24 * 60 * MINUTE;

async function judged(kind: TicketKind, draft: string) {
	const h = harness();
	const asked = h.say({ text: "<@UME> 明日どうしますか", minutesAgo: 5, draftHint: { kind, summary: "s", draft } });
	await runSync(h.deps);
	const { id } = h.all()[0]!;
	return {
		...h,
		h,
		id,
		asked,
		apply: (type: "dismiss" | "reopen") => applyEvent(h.db, id, { type }, h.now()),
		send: async (text: string) => {
			startSend(h.db, id, text, h.now());
			await performSend(h.db, h.runner, id, h.now);
		},
		// Someone goes on in the thread, and the next sync judges the ticket again.
		moveOn: async (nextKind: TicketKind, nextDraft: string) => {
			h.advance(10 * MINUTE);
			h.say({ text: "補足です", minutesAgo: 1, threadTs: asked.ts, mentionsMe: false, draftHint: { kind: nextKind, summary: "s", draft: nextDraft } });
			await runSync(h.deps);
		},
	};
}

describe("the AI's draft next to what I sent", () => {
	it("survives an edit and a send of other text", async () => {
		const h = await judged("reply", "AIの案");
		updateDraft(h.db, h.id, "直した案", h.now());
		expect(listAiDrafts(h.db)).toMatchObject([{ ticketId: h.id, kind: "reply", draft: "AIの案", shown: true, submittedText: null, sentText: null }]);
		await h.send("さらに直した案");
		expect(listAiDrafts(h.db)).toMatchObject([
			{ draft: "AIの案", submittedText: "さらに直した案", sentText: "さらに直した案", sentAt: h.now() },
		]);
	});

	it("keeps every redraft, and pairs what I sent with the one on screen", async () => {
		const h = await judged("reply", "最初の案");
		await h.moveOn("reply", "次の案");
		await h.send("次の案です");
		expect(listAiDrafts(h.db)).toMatchObject([
			{ draft: "最初の案", shown: true, sentText: null },
			{ draft: "次の案", shown: true, sentText: "次の案です" },
		]);
	});

	it("pairs an edited reply with the draft it came from, not with a later one I never saw", async () => {
		const h = await judged("reply", "最初の案");
		updateDraft(h.db, h.id, "直した案", h.now());
		await h.moveOn("reply", "見ていない案");
		await h.send("直した案");
		expect(listAiDrafts(h.db)).toMatchObject([
			{ draft: "最初の案", shown: true, sentText: "直した案" },
			{ draft: "見ていない案", shown: false, sentText: null },
		]);
	});

	it("records nothing as sent while the send fails, then the text of the retry", async () => {
		const h = await judged("reply", "AIの案");
		h.runner.controls.failPost = "before";
		await h.send("一回目");
		expect(listAiDrafts(h.db)).toMatchObject([{ submittedText: null, sentText: null }]);
		h.runner.controls.failPost = null;
		await h.send("二回目");
		expect(listAiDrafts(h.db)).toMatchObject([{ draft: "AIの案", sentText: "二回目" }]);
	});

	it("tells what I submitted from what Slack held", async () => {
		const h = await judged("reply", "AIの案");
		h.runner.controls.mangleSent = (t) => `${t} (edited)`;
		await h.send("送る文面");
		expect(listAiDrafts(h.db)).toMatchObject([{ submittedText: "送る文面", sentText: "送る文面 (edited)" }]);
	});

	it("outlives the ticket", async () => {
		const h = await judged("reply", "AIの案");
		await h.send("送る文面");
		h.advance(30 * DAY + 1);
		await runSync(h.deps);
		expect(h.all()).toEqual([]);
		expect(listAiDrafts(h.db)).toMatchObject([{ ticketId: h.id, draft: "AIの案", sentText: "送る文面" }]);
	});
});

describe("what the AI was given, and what I wrote in Slack instead", () => {
	it("keeps the whole input with the model and the prompt", async () => {
		const h = await judged("reply", "AIの案");
		expect(listAiDrafts(h.db)[0]!.source).toMatchObject({
			model: "fake",
			promptHash: "fake",
			input: { myUserId: "UME", today: "2026-12-18", ticket: { ticketId: h.id, triggerTs: h.asked.ts, context: [{ text: "<@UME> 明日どうしますか" }] } },
		});
	});

	it("keeps my replies to the ticket, and nothing else I said", async () => {
		const h = await judged("reply", "AIの案");
		const thread = { channelId: h.asked.channelId, threadTs: h.asked.ts };
		h.advance(MINUTE);
		h.reply(thread, "15時で大丈夫です！");
		h.reply(thread, "会議室も取り直しておきますね");
		h.reply({ channelId: DM_ALICE, threadTs: null }, "宿題と関係のない発言");
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "auto_done" }]);
		expect(listAiDrafts(h.db)).toMatchObject([
			{ draft: "AIの案", submittedText: null, replyTexts: ["15時で大丈夫です！", "会議室も取り直しておきますね"], repliedAt: h.now() },
		]);
	});

	it("never reaches the page, not even once the ticket is gone", async () => {
		const h = await judged("reply", "AIの案");
		await h.send("送る文面");
		const { app } = testApp(h.h);
		const served = async () => {
			const paths = ["/api/tickets", "/api/todos", "/api/status"];
			return (await Promise.all(paths.map(async (p) => (await app.request(`http://localhost${p}`)).text()))).join("\n");
		};
		expect(await served()).toContain("送る文面");
		expect(await served()).not.toContain("AIの案");
		h.advance(30 * DAY + 1);
		await runSync(h.deps);
		expect(await served()).not.toMatch(/送る文面|明日どうしますか/);
		expect(listAiDrafts(h.db)[0]!.source!.input.ticket.context[0]!.text).toBe("<@UME> 明日どうしますか");
	});
});

describe("draftReport", () => {
	const line = (db: Parameters<typeof draftReport>[0], label: string) => draftReport(db).split("\n").find((l) => l.includes(label))?.trim();

	it("tells an untouched draft from an edited one", async () => {
		const asIs = await judged("reply", "AIの案");
		await asIs.send("AIの案\n");
		expect(line(asIs.db, "割合")).toBe("返信案を直さずに送れた割合: 100% (1/1)");
		const edited = await judged("reply", "AIの案");
		await edited.send("直した案");
		expect(line(edited.db, "割合")).toBe("返信案を直さずに送れた割合: 0% (0/1)");
	});

	it("leaves a text written without a draft out of the rate, and counts a reply to a none apart", async () => {
		const own = await judged("none", "");
		own.apply("reopen");
		await own.send("ありがとうございます");
		expect(line(own.db, "割合")).toBe("返信案を直さずに送れた割合: -");
		expect(line(own.db, "未対応に戻した")).toMatch(/^1 /);

		const missed = await judged("none", "");
		missed.reply({ channelId: missed.asked.channelId, threadTs: missed.asked.ts });
		missed.advance(10 * MINUTE);
		await runSync(missed.deps);
		expect(line(missed.db, "不要に分類したが、Slackで返信")).toMatch(/^1 /);
		expect(line(missed.db, "使わず")).toMatch(/^0 /);
	});
});

describe("overriding the AI's kind", () => {
	const overrides = (h: { db: Parameters<typeof listAiDrafts>[0] }) => listAiDrafts(h.db).map((d) => [d.kind, d.kindOverride]);

	it("records a none I reopened, and clears it when I dismiss the ticket after all", async () => {
		const h = await judged("none", "");
		h.apply("reopen");
		expect(listAiDrafts(h.db)).toMatchObject([{ kind: "none", kindOverride: "reopen", overriddenAt: h.now() }]);
		h.apply("dismiss");
		expect(listAiDrafts(h.db)).toMatchObject([{ kindOverride: null, overriddenAt: null }]);
	});

	it("records a reply I dismissed, and clears it when I undo that", async () => {
		const h = await judged("reply", "AIの案");
		h.apply("dismiss");
		expect(overrides(h)).toEqual([["reply", "dismiss"]]);
		h.apply("reopen");
		expect(overrides(h)).toEqual([["reply", null]]);
	});

	it("does not count finishing an action, agreeing with a none, or ending a snooze", async () => {
		const action = await judged("action", "");
		action.apply("dismiss");
		expect(overrides(action)).toEqual([["action", null]]);

		const none = await judged("none", "");
		none.apply("dismiss");
		expect(overrides(none)).toEqual([["none", null]]);

		const reopened = await judged("none", "");
		reopened.apply("reopen");
		applyEvent(reopened.db, reopened.id, { type: "snooze", until: reopened.now() + 1 }, reopened.now());
		reopened.apply("reopen");
		expect(overrides(reopened)).toEqual([["none", "reopen"]]);
	});

	it("stays with the judgement it was about when the AI judges again", async () => {
		const h = await judged("none", "");
		h.apply("reopen");
		await h.moveOn("reply", "次の案");
		expect(overrides(h)).toEqual([["none", "reopen"], ["reply", null]]);
	});
});
