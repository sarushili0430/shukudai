import { describe, expect, it } from "vitest";
import type { FakeMessage } from "../../claude/fake.ts";
import { DM_ALICE, MINUTE, harness, testApp } from "../../testkit.ts";
import { performSend, startSend } from "../send/send.ts";
import { runSync } from "../sync/sync.ts";
import { historyReport, readHistory, type HistoryEvent } from "./history.ts";
import { applyEvent, updateDraft } from "./store.ts";

const DAY = 24 * 60 * MINUTE;
const AI_DRAFT = "AIが最初に書いた返信案";
const hint = (kind: "reply" | "action" | "none", draft = AI_DRAFT) => ({ kind, summary: "要約", draft: kind === "none" ? "" : draft });

async function withTicket(draftHint: FakeMessage["draftHint"] = hint("reply")) {
	const h = harness();
	const asked = h.say({ text: "<@UME> 明日の件どうしますか", minutesAgo: 10, draftHint });
	await runSync(h.deps);
	const id = h.all()[0]!.id;
	const send = async (text: string) => {
		startSend(h.db, id, text, h.now());
		await performSend(h.db, h.runner, id, h.now);
	};
	const judgements = () => h.db.prepare("SELECT * FROM judgements ORDER BY id").all();
	const events = () => h.db.prepare("SELECT type, from_status, to_status, texts_json FROM ticket_events ORDER BY id").all();
	return { ...h, h, asked, id, send, judgements, events };
}

describe("what is recorded", () => {
	it("keeps the AI's draft and its whole input after I rewrite it, next to the text I sent", async () => {
		const t = await withTicket();
		updateDraft(t.db, t.id, "書きかけ", t.now());
		await t.send("15時で大丈夫です");
		expect(t.all()[0]!.draft).toBe("15時で大丈夫です");

		const [judgement] = t.judgements();
		expect(judgement).toMatchObject({ ticket_id: t.id, kind: "reply", draft: AI_DRAFT, draft_used: 1, model: "fake" });
		expect(JSON.parse(judgement!.input_json as string)).toMatchObject({
			myUserId: "UME",
			today: "2026-12-18",
			ticket: { ticketId: t.id, triggerTs: t.asked.ts, context: [{ text: "<@UME> 明日の件どうしますか" }] },
		});
		expect(t.events()).toEqual([
			{ type: "drafted", from_status: "drafting", to_status: "open", texts_json: null },
			{ type: "send_started", from_status: "open", to_status: "sending", texts_json: '["15時で大丈夫です"]' },
			{ type: "send_succeeded", from_status: "sending", to_status: "sent", texts_json: null },
		]);
	});

	it("keeps what I wrote straight in Slack, and only for a ticket", async () => {
		const t = await withTicket();
		const thread = { channelId: t.asked.channelId, threadTs: t.asked.ts };
		t.advance(MINUTE);
		t.reply(thread, "15時で大丈夫です！");
		t.reply(thread, "会議室も取り直しておきますね");
		t.reply({ channelId: DM_ALICE, threadTs: null }, "宿題と関係のない発言");
		t.advance(10 * MINUTE);
		await runSync(t.deps);
		expect(t.all()).toMatchObject([{ status: "auto_done" }]);
		expect(t.events().map((e) => e.texts_json)).toEqual([null, '["15時で大丈夫です！","会議室も取り直しておきますね"]']);
	});

	it("records nothing for a transition that is refused", async () => {
		const t = await withTicket();
		expect(applyEvent(t.db, t.id, { type: "reopen" }, t.now()).ok).toBe(false);
		expect(t.events()).toHaveLength(1);
	});

	it("never reaches the page, and stays after the ticket is gone from it", async () => {
		const t = await withTicket();
		await t.send("自分で書いた返信");
		const { app } = testApp(t.h);
		const served = async () => {
			const paths = ["/api/tickets", "/api/todos", "/api/status"];
			return (await Promise.all(paths.map(async (p) => (await app.request(`http://localhost${p}`)).text()))).join("\n");
		};
		expect(await served()).toContain("自分で書いた返信");
		expect(await served()).not.toContain(AI_DRAFT);

		t.advance(40 * DAY);
		await runSync(t.deps);
		expect(t.all()).toEqual([]);
		expect(await served()).not.toContain("自分で書いた返信");
		expect(t.judgements()).toMatchObject([{ draft: AI_DRAFT }]);
		expect(historyReport(t.db)).toContain("0% (0/1)");
	});
});

describe("readHistory", () => {
	const judged = (type: "drafted" | "redrafted", kind: "reply" | "action" | "none", draft: string, draftUsed = true): HistoryEvent => {
		const to = kind === "none" ? "not_needed" : "open";
		return { type, from: type === "drafted" ? "drafting" : "open", to, judgement: { kind, draft, draftUsed }, texts: null };
	};
	const step = (type: HistoryEvent["type"], from: HistoryEvent["from"], to: HistoryEvent["to"], texts: string[] | null = null): HistoryEvent => ({
		type,
		from,
		to,
		judgement: null,
		texts,
	});
	const sent = (text: string) => [step("send_started", "open", "sending", [text]), step("send_succeeded", "sending", "sent")];

	it.each<[string, HistoryEvent[], string]>([
		["sent untouched", [judged("drafted", "reply", "見ます"), ...sent("見ます\n")], "sent_as_drafted"],
		["sent rewritten", [judged("drafted", "reply", "見ます"), ...sent("明日見ます")], "sent_edited"],
		["compared with the last draft I was shown", [judged("drafted", "reply", "古い案"), judged("redrafted", "reply", "新しい案"), ...sent("新しい案")], "sent_as_drafted"],
		["not with one my own text kept out", [judged("drafted", "reply", "見ます"), judged("redrafted", "reply", "別の案", false), ...sent("別の案")], "sent_edited"],
		["a dismissed reply", [judged("drafted", "reply", "見ます"), step("dismiss", "open", "dismissed")], "reply_dismissed"],
		["a finished action", [judged("drafted", "action", "見ます"), step("dismiss", "open", "dismissed")], "action_finished"],
		["an undone dismissal", [judged("drafted", "reply", "見ます"), step("dismiss", "open", "dismissed"), step("reopen", "dismissed", "open")], "unfinished"],
		["none left alone", [judged("drafted", "none", "")], "left_as_none"],
		["none I replied to", [judged("drafted", "none", ""), step("replied_in_slack", "not_needed", "auto_done", ["了解"])], "replied_though_none"],
	])("%s", (_, events, outcome) => {
		expect(readHistory(events)).toEqual({ outcome, reopenedNone: false });
	});

	it("notes that I took a ticket back out of the ones classed as needing nothing", () => {
		const events = [judged("drafted", "none", ""), step("reopen", "not_needed", "open"), ...sent("ありがとうございます")];
		expect(readHistory(events)).toEqual({ outcome: "sent_own_text", reopenedNone: true });
	});

	it("says nothing about a ticket from before judgements were recorded", () => {
		expect(readHistory(sent("見ます"))).toBeNull();
	});
});
