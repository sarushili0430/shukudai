import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { DM_ALICE, ME, MINUTE, harness } from "../../testkit.ts";
import { startSend } from "../send/send.ts";
import { applyEvent, listTickets, updateDraft } from "../tickets/store.ts";
import { getRaw, RAW_RUNS_KEPT, recentRuns } from "./runs.ts";
import { createSyncer, runSync } from "./sync.ts";
import { runReport } from "./report.ts";
import { CATCH_UP_SEC, OVERLAP_SEC } from "./window.ts";

describe("sync", () => {
	it("turns an unreplied mention into an open ticket with a draft", async () => {
		const h = harness();
		h.say({ text: "<@UME> レビューお願いします", minutesAgo: 30, draftHint: { kind: "reply", summary: "レビュー依頼", draft: "見ます" } });
		const out = await runSync(h.deps);
		expect(out).toMatchObject({ kind: "done", ok: true });
		expect(h.all()).toMatchObject([{ status: "open", kind: "reply", summary: "レビュー依頼", draft: "見ます" }]);
	});

	it("skips mentions I already answered and messages that do not address me", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> 質問です", minutesAgo: 30 });
		h.reply({ channelId: asked.channelId, threadTs: asked.ts });
		h.say({ text: "雑談", minutesAgo: 20, mentionsMe: false });
		await runSync(h.deps);
		expect(h.all()).toEqual([]);
	});

	it("files a kind=none ticket under not_needed", async () => {
		const h = harness();
		h.say({ text: "<!channel> お知らせ", minutesAgo: 30, draftHint: { kind: "none", summary: "お知らせ", draft: "" } });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "not_needed", kind: "none" }]);
	});

	it("dedupes a message seen by two overlapping windows", async () => {
		const h = harness();
		h.say({ text: "<@UME> 5分前の依頼", minutesAgo: 5 });
		await runSync(h.deps);
		h.advance(10 * MINUTE);
		h.say({ text: "<@UME> 別件", minutesAgo: 1 });
		await runSync(h.deps);

		const [second, first] = recentRuns(h.db);
		expect(second!.searchedAfter).toBe(first!.searchedUntil! - OVERLAP_SEC);
		expect(second!.itemsFound).toBe(2);
		expect(h.all().map((t) => t.context[0]?.text)).toEqual(["<@UME> 5分前の依頼", "<@UME> 別件"]);
	});

	it("never resurrects a dismissed or sent ticket", async () => {
		const h = harness();
		h.say({ text: "<@UME> A", minutesAgo: 3 });
		h.say({ text: "<@UME> B", minutesAgo: 2, channelId: DM_ALICE });
		await runSync(h.deps);
		const [a, b] = h.all();
		applyEvent(h.db, a!.id, { type: "dismiss" }, h.now());
		startSend(h.db, b!.id, "了解です", h.now());
		applyEvent(h.db, b!.id, { type: "send_succeeded", sentTs: b!.triggerTs, sentText: "了解です", mismatch: false }, h.now());

		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.all().map((t) => t.status)).toEqual(["dismissed", "sent"]);
	});

	it("on ok:false records a failed run and leaves tickets untouched", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> 確認ください", minutesAgo: 5 });
		await runSync(h.deps);
		const before = h.all();

		h.runner.controls.failCollect = true;
		h.reply({ channelId: asked.channelId, threadTs: asked.ts });
		h.say({ text: "<@UME> 新しい依頼", minutesAgo: 1 });
		h.advance(10 * MINUTE);
		const out = await runSync(h.deps);

		expect(out).toMatchObject({ kind: "done", ok: false });
		expect(recentRuns(h.db)[0]).toMatchObject({ status: "failed", error: expect.stringContaining("unreachable") });
		expect(h.all()).toEqual(before);

		// The next good run searches from the last successful window, so nothing is lost.
		h.runner.controls.failCollect = false;
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		const [latest, , firstOk] = recentRuns(h.db);
		expect(latest!.searchedAfter).toBe(firstOk!.searchedUntil! - OVERLAP_SEC);
		expect(h.all().map((t) => t.status)).toEqual(["auto_done", "open"]);
	});

	it("marks a ticket auto_done when I reply in Slack, and pulls in newer messages", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> どうですか", minutesAgo: 5, channelId: DM_ALICE });
		await runSync(h.deps);
		h.say({ text: "追加の質問です", minutesAgo: 0, channelId: DM_ALICE, mentionsMe: false });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open" }]);
		expect(h.all()[0]!.context.map((m) => m.text)).toEqual(["<@UME> どうですか", "追加の質問です"]);

		h.advance(MINUTE);
		h.reply({ channelId: asked.channelId, threadTs: null });
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "auto_done" }]);
		expect(recentRuns(h.db)[0]!.autoDone).toBe(1);
	});

	it("opens a new ticket for a question asked after my reply closed the old one", async () => {
		const h = harness();
		const asked = h.say({ text: "どうですか", minutesAgo: 5, channelId: DM_ALICE });
		await runSync(h.deps);
		h.reply({ channelId: asked.channelId, threadTs: null });
		h.advance(MINUTE);
		h.say({ text: "もう一つ質問です", minutesAgo: 0, channelId: DM_ALICE });
		h.advance(MINUTE);
		await runSync(h.deps);
		expect(h.all().map((t) => [t.context.at(-1)?.text, t.status])).toEqual([
			["どうですか", "auto_done"],
			["もう一つ質問です", "open"],
		]);
	});

	it("reads a whole conversation only for new candidates, and just what is new for live tickets", async () => {
		const h = harness();
		h.say({ text: "<@UME> 一つ目", minutesAgo: 5 });
		await runSync(h.deps);
		expect(h.runner.calls.threads).toBe(1);
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.runner.calls).toMatchObject({ collect: 2, channels: 2, threads: 1, follow: 1, draft: 1 });
		expect(h.all()).toMatchObject([{ status: "open" }]);
	});

	it("on a failed threads run records a failed run, creates nothing, and retries the window", async () => {
		const h = harness({ failThreads: true });
		h.say({ text: "<@UME> 確認ください", minutesAgo: 5 });
		const out = await runSync(h.deps);
		expect(out).toMatchObject({ kind: "done", ok: false });
		expect(h.all()).toEqual([]);

		h.runner.controls.failThreads = false;
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open" }]);
	});

	it("reopens a snoozed ticket once its time passes, even when collect fails", async () => {
		const h = harness();
		h.say({ text: "<@UME> 後で", minutesAgo: 5 });
		await runSync(h.deps);
		const [t] = h.all();
		applyEvent(h.db, t!.id, { type: "snooze", until: h.now() + 60 * MINUTE }, h.now());

		h.advance(30 * MINUTE);
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "snoozed" }]);

		h.runner.controls.failCollect = true;
		h.advance(31 * MINUTE);
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open", snoozeUntil: null }]);
	});

	it("does not touch a ticket that is being sent", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> 送ってください", minutesAgo: 5 });
		await runSync(h.deps);
		startSend(h.db, h.all()[0]!.id, "送ります", h.now());
		h.reply({ channelId: asked.channelId, threadTs: asked.ts });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "sending" }]);
	});

	it("records where every collected message went, per channel kind", async () => {
		const h = harness();
		const answered = h.say({ text: "<@UME> もう返した件", minutesAgo: 30 });
		h.reply({ channelId: answered.channelId, threadTs: answered.ts });
		h.say({ text: "<@UME> 新しい依頼", minutesAgo: 20 });
		h.say({ text: "自分のDM", minutesAgo: 12, channelId: DM_ALICE, userId: ME, userName: "自分" });
		h.say({ text: "DMの質問", minutesAgo: 10, channelId: DM_ALICE });
		h.say({ text: "DMの補足", minutesAgo: 9, channelId: DM_ALICE });
		h.say({ text: "通知", minutesAgo: 7, channelId: DM_ALICE, isBot: true });
		await runSync(h.deps);

		const { breakdown, itemsFound } = recentRuns(h.db)[0]!;
		expect(itemsFound).toBe(6);
		expect(breakdown).toMatchObject({
			total: 6,
			byKind: {
				channel: { became_ticket: 1, already_replied: 1 },
				dm: { became_ticket: 1, merged_into_live_ticket: 1, from_self: 1, from_bot: 1 },
			},
		});
	});

	it("keeps the raw collect output of the latest runs only", async () => {
		const h = harness();
		h.say({ text: "<@UME> 確認ください", minutesAgo: 5 });
		for (let i = 0; i < RAW_RUNS_KEPT + 2; i++) {
			await runSync(h.deps);
			h.advance(10 * MINUTE);
		}
		const [latest] = recentRuns(h.db);
		expect(getRaw(h.db, latest!.id)).toMatchObject({ runs: [{ name: "search" }, { name: "channels" }, { name: "follow" }], search: { ok: true } });
		expect(getRaw(h.db, 1)).toBeNull();
		expect(getRaw(h.db, latest!.id - RAW_RUNS_KEPT + 1)).not.toBeNull();
	});

	it("runs one sync at a time", async () => {
		const h = harness();
		const syncer = createSyncer(h.deps);
		const first = syncer.trigger();
		expect(syncer.trigger()).toBeNull();
		await first;
		expect(syncer.trigger()).not.toBeNull();
	});
});

const thanks = { kind: "none", summary: "お礼", draft: "" } as const;

describe("following a conversation", () => {
	it("updates a live ticket when others go on in its thread without naming me", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> 対応お願いします", minutesAgo: 5, draftHint: { kind: "action", summary: "対応の依頼", draft: "確認します" } });
		await runSync(h.deps);
		h.advance(10 * MINUTE);
		h.say({
			text: "期限は金曜になりました",
			minutesAgo: 1,
			threadTs: asked.ts,
			mentionsMe: false,
			draftHint: { kind: "action", summary: "金曜までに対応", draft: "金曜までに対応します" },
		});
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open", summary: "金曜までに対応", draft: "金曜までに対応します", triggerTs: asked.ts }]);
		expect(h.all()[0]!.context.map((m) => m.text)).toEqual(["<@UME> 対応お願いします", "期限は金曜になりました"]);

		// Nothing new, so nothing is drafted again.
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.runner.calls.draft).toBe(2);
	});

	it("moves a ticket to not_needed once someone else settled it", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> 誰か見られますか", minutesAgo: 5 });
		await runSync(h.deps);
		h.advance(10 * MINUTE);
		h.say({ text: "私が対応しました", minutesAgo: 1, threadTs: asked.ts, mentionsMe: false, draftHint: { kind: "none", summary: "対応済み", draft: "" } });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "not_needed", summary: "対応済み" }]);
	});

	it("keeps a reply I edited, and keeps its ticket open, while the summary moves on", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> どうしますか", minutesAgo: 5 });
		await runSync(h.deps);
		updateDraft(h.db, h.all()[0]!.id, "自分で書いた返信", h.now());
		h.advance(10 * MINUTE);
		h.say({ text: "ちなみに急ぎません", minutesAgo: 1, threadTs: asked.ts, mentionsMe: false, draftHint: { kind: "none", summary: "急がない", draft: "" } });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open", summary: "急がない", draft: "自分で書いた返信", draftAuthor: "user" }]);
	});

	it("keeps a snoozed ticket snoozed", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> 後で", minutesAgo: 5 });
		await runSync(h.deps);
		const until = h.now() + 600 * MINUTE;
		applyEvent(h.db, h.all()[0]!.id, { type: "snooze", until }, h.now());
		h.advance(10 * MINUTE);
		h.say({ text: "補足です", minutesAgo: 1, threadTs: asked.ts, mentionsMe: false, draftHint: { kind: "reply", summary: "補足あり", draft: "はい" } });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "snoozed", snoozeUntil: until, summary: "補足あり" }]);
	});

	it("drafts again next time when the redraft failed", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> お願いします", minutesAgo: 5 });
		await runSync(h.deps);
		h.advance(10 * MINUTE);
		h.say({ text: "変更です", minutesAgo: 1, threadTs: asked.ts, mentionsMe: false, draftHint: { kind: "reply", summary: "変更後", draft: "はい" } });
		const draft = h.runner.draft.bind(h.runner);
		h.runner.draft = async (input) => ({ ...(await draft(input)), result: { ok: false, error: "boom" } });
		await runSync(h.deps);
		expect(h.all()[0]!.summary).not.toBe("変更後");
		h.runner.draft = draft;
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open", summary: "変更後" }]);
	});

	it("does not fail the sync when live threads cannot be read, and catches up later", async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> お願いします", minutesAgo: 5 });
		await runSync(h.deps);
		h.advance(10 * MINUTE);
		h.say({ text: "続き", minutesAgo: 1, threadTs: asked.ts, mentionsMe: false });
		h.runner.controls.failFollow = true;
		expect(await runSync(h.deps)).toMatchObject({ ok: true });
		expect(h.all()[0]!.context).toHaveLength(1);
		h.runner.controls.failFollow = false;
		h.advance(60 * MINUTE);
		await runSync(h.deps);
		expect(h.all()[0]!.context).toHaveLength(2);
	});

	it("does not bring back a message that a dismissed ticket already held", async () => {
		const h = harness();
		h.say({ text: "一つ目", minutesAgo: 5, channelId: DM_ALICE });
		h.say({ text: "二つ目", minutesAgo: 4, channelId: DM_ALICE });
		await runSync(h.deps);
		applyEvent(h.db, h.all()[0]!.id, { type: "dismiss" }, h.now());
		h.advance(5 * MINUTE);
		await runSync(h.deps);
		expect(h.all().map((t) => t.status)).toEqual(["dismissed"]);
	});
});

describe("messages that do not name me", () => {
	it("opens a ticket for an unnamed reply in a thread I started, and in one I joined", async () => {
		const h = harness();
		const mine = h.say({ text: "どちらがいいですか？", minutesAgo: 40, userId: ME, mentionsMe: false });
		const theirs = h.say({ text: "相談です", minutesAgo: 30, mentionsMe: false });
		h.say({ text: "見ますね", minutesAgo: 25, threadTs: theirs.ts, userId: ME, mentionsMe: false });
		h.say({ text: "A がいいです", minutesAgo: 10, threadTs: mine.ts, mentionsMe: false });
		h.say({ text: "どうでした？", minutesAgo: 9, threadTs: theirs.ts, mentionsMe: false });
		await runSync(h.deps);
		expect(h.all().map((t) => [t.status, t.context.at(-1)!.text])).toEqual([
			["open", "A がいいです"],
			["open", "どうでした？"],
		]);
	});

	it("keeps one not_needed row for a thread that chats on, and opens it when the ball comes to me", async () => {
		const h = harness();
		const mine = h.say({ text: "共有です", minutesAgo: 40, userId: ME, mentionsMe: false });
		h.say({ text: "ありがとうございます", minutesAgo: 10, threadTs: mine.ts, mentionsMe: false, draftHint: thanks });
		await runSync(h.deps);
		h.advance(10 * MINUTE);
		h.say({ text: "助かりました", minutesAgo: 1, threadTs: mine.ts, mentionsMe: false, draftHint: thanks });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "not_needed" }]);

		h.advance(10 * MINUTE);
		const question = h.say({ text: "ここはどういう意味ですか？", minutesAgo: 1, threadTs: mine.ts, mentionsMe: false, draftHint: { kind: "reply", summary: "意味の質問", draft: "それは" } });
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open", summary: "意味の質問", triggerTs: question.ts }]);
	});

	it("keeps separate rows for separate requests in a DM", async () => {
		const h = harness();
		h.say({ text: "ありがとうございました", minutesAgo: 5, channelId: DM_ALICE, draftHint: thanks });
		await runSync(h.deps);
		h.advance(10 * MINUTE);
		h.say({ text: "別件で質問です", minutesAgo: 1, channelId: DM_ALICE });
		await runSync(h.deps);
		expect(h.all().map((t) => t.status)).toEqual(["not_needed", "open"]);
	});

	it("picks up @channel and @here, and drops the noise their word search brings", async () => {
		const h = harness();
		h.say({ text: "<!channel> アンケートに回答してください", minutesAgo: 9, mentionsMe: false });
		h.say({ text: "<!here|here> 出欠をお願いします", minutesAgo: 8, mentionsMe: false });
		h.say({ text: "https://x.example/?channel=C1", minutesAgo: 7, mentionsMe: false });
		await runSync(h.deps);
		expect(h.all().map((t) => t.context[0]!.text)).toEqual(["<!channel> アンケートに回答してください", "<!here|here> 出欠をお願いします"]);
	});

	it("fails the sync when the channel search fails, so the window is searched again", async () => {
		const h = harness({ failChannels: true });
		h.say({ text: "<!channel> アンケート", minutesAgo: 5, mentionsMe: false });
		expect(await runSync(h.deps)).toMatchObject({ ok: false });
		h.runner.controls.failChannels = false;
		h.advance(30 * MINUTE);
		await runSync(h.deps);
		expect(h.all()).toHaveLength(1);
	});
});

describe("catching up on @channel", () => {
	const DAY = 24 * 60 * MINUTE;
	const survey = { text: "<!channel> 年末調整の入力をお願いします", minutesAgo: (5.5 * DAY) / MINUTE, mentionsMe: false };
	// A database whose last sync was 10 minutes ago, and whose earlier 30-day catch-up was recorded as finished.
	const upgraded = (controls = {}) => {
		const h = harness(controls);
		h.db.exec("ALTER TABLE sync_runs ADD COLUMN broadcasts_after INTEGER");
		h.db.prepare("INSERT INTO sync_runs (started_at, finished_at, status, my_user_id, searched_after, searched_until, broadcasts_after) VALUES (?, ?, 'ok', ?, 0, ?, 0)")
			.run(h.now() - 10 * MINUTE, h.now() - 10 * MINUTE, ME, Math.floor(h.now() / 1000) - 600);
		return h;
	};
	const syncTimes = async (h: ReturnType<typeof harness>, n: number) => {
		for (let i = 0; i < n; i++) {
			expect(await runSync(h.deps)).toMatchObject({ ok: true });
			h.advance(10 * MINUTE);
		}
	};
	const days = (h: ReturnType<typeof harness>) =>
		h.db.prepare("SELECT after_sec, before_sec, attempts, done_at IS NOT NULL AS done FROM broadcast_days ORDER BY after_sec DESC").all()
			.map((r) => ({ after: Number(r.after_sec), before: Number(r.before_sec), attempts: Number(r.attempts), done: r.done === 1 }));

	it("searches the last 14 days again, one day per sync, even where the old catch-up was recorded as done", async () => {
		const h = upgraded();
		const now = Math.floor(h.now() / 1000);
		h.say(survey);
		h.say({ ...survey, text: "<!channel> 古すぎるお知らせ", minutesAgo: (15 * DAY) / MINUTE });
		const mine = h.say({ text: "共有です", minutesAgo: 3000, userId: ME, mentionsMe: false });
		h.say({ text: "これは？", minutesAgo: 2900, threadTs: mine.ts, mentionsMe: false });
		await syncTimes(h, 5);
		expect(h.all()).toEqual([]);
		expect(days(h).map((d) => d.done)).toEqual([...Array(5).fill(true), ...Array(9).fill(false)]);

		await syncTimes(h, 12);
		expect(h.all().map((t) => t.context[0]!.text)).toEqual([survey.text]);
		expect(h.runner.calls.broadcasts).toBe(14);
		// The days meet, from the first sync's own window back to 14 days before it.
		const laidOut = days(h);
		expect(laidOut[0]!.before).toBe(now - 600 - OVERLAP_SEC);
		expect(laidOut.at(-1)!.after).toBe(now - CATCH_UP_SEC);
		expect(laidOut.slice(1).map((d) => d.before)).toEqual(laidOut.slice(0, -1).map((d) => d.after));
	});

	it("searches only a failed day again, without failing the sync", async () => {
		const h = upgraded();
		h.say(survey);
		const surveySec = Math.floor(h.now() / 1000) - 5.5 * 24 * 3600;
		let failing = true;
		h.runner.controls.failBroadcasts = (afterSec) => failing && afterSec <= surveySec && surveySec < afterSec + 24 * 3600;
		await syncTimes(h, 14);
		expect(days(h).filter((d) => !d.done)).toHaveLength(1);
		expect(h.all()).toEqual([]);

		failing = false;
		await syncTimes(h, 3);
		expect(h.all()).toHaveLength(1);
		expect(days(h).map((d) => d.attempts).sort()).toEqual([...Array(13).fill(1), 2]);
	});

	it("does not count a day as done when its threads could not be read", async () => {
		const h = upgraded({ failThreads: true });
		h.say({ ...survey, minutesAgo: (0.5 * DAY) / MINUTE });
		await syncTimes(h, 1);
		expect(days(h)[0]).toMatchObject({ attempts: 1, done: false });
		expect(runReport(h.db, recentRuns(h.db)[0]!)).toContain("threads: Slack read failed (fake); 0 of 14 days done");
		h.runner.controls.failThreads = false;
		await syncTimes(h, 14);
		expect(h.all()).toHaveLength(1);
		expect(days(h).every((d) => d.done)).toBe(true);
	});

	it("gives up on a day after ten failed tries", async () => {
		const h = upgraded({ failBroadcasts: () => true });
		await syncTimes(h, 145);
		expect(days(h).map((d) => d.attempts)).toEqual(Array(14).fill(10));
		expect(h.runner.calls.broadcasts).toBe(140);
	});

	it("leaves the days alone while the ordinary search fails", async () => {
		const h = upgraded({ failChannels: true });
		expect(await runSync(h.deps)).toMatchObject({ ok: false });
		expect(h.runner.calls.broadcasts).toBe(0);
		expect(days(h)).toEqual([]);
	});
});

describe("settled tickets with age", () => {
	const DAY = 24 * 60 * MINUTE;
	// As if every search had to start over from the beginning of time.
	const searchAllAgain = (h: ReturnType<typeof harness>) => {
		h.db.exec("UPDATE sync_runs SET searched_until = 0");
		return runSync(h.deps);
	};
	const settled = async () => {
		const h = harness();
		const asked = h.say({ text: "<@UME> 依頼です", minutesAgo: 5 });
		h.say({ text: "<@UME> 補足です", minutesAgo: 4, threadTs: asked.ts });
		h.say({ text: "<@UME> お知らせ", minutesAgo: 3, channelId: DM_ALICE, draftHint: { kind: "none", summary: "お知らせ", draft: "" } });
		await runSync(h.deps);
		const ticket = h.all().find((t) => t.status === "open")!;
		expect(ticket.context).toHaveLength(2);
		applyEvent(h.db, ticket.id, { type: "dismiss" }, h.now());
		return { h, asked };
	};

	it("leave the list after 7 days but stay in the database", async () => {
		const { h } = await settled();
		h.advance(7 * DAY);
		expect(listTickets(h.db, h.now()).map((t) => t.status).sort()).toEqual(["dismissed", "not_needed"]);
		h.advance(1);
		expect(listTickets(h.db, h.now())).toEqual([]);
		await runSync(h.deps);
		expect(h.all()).toHaveLength(2);
	});

	it("are deleted after 30 days, and no later search files their messages again", async () => {
		const { h, asked } = await settled();
		h.advance(30 * DAY + 1);
		await runSync(h.deps);
		expect(h.all()).toEqual([]);
		// Nothing of the text is left behind.
		expect(Object.keys(h.db.prepare("SELECT * FROM seen_messages").get()!)).toEqual(["channel_id", "ts"]);

		await searchAllAgain(h);
		expect(recentRuns(h.db)[0]!.itemsFound).toBe(3);
		expect(h.all()).toEqual([]);

		// A new message in the same thread is a new request.
		h.say({ text: "<@UME> もう一度お願いします", minutesAgo: 0, threadTs: asked.ts });
		h.advance(MINUTE);
		await runSync(h.deps);
		expect(h.all()).toMatchObject([{ status: "open" }]);
	});

	it("never go while they still wait for me, or for the draft step", async () => {
		const h = harness();
		h.say({ text: "<@UME> 依頼です", minutesAgo: 5 });
		h.say({ text: "お知らせ", minutesAgo: 3, channelId: DM_ALICE, draftHint: { kind: "none", summary: "お知らせ", draft: "" } });
		await runSync(h.deps);
		h.db.exec("UPDATE tickets SET needs_redraft = 1 WHERE status = 'not_needed'");
		h.advance(60 * DAY);
		await runSync(h.deps);
		expect(h.all().map((t) => t.status).sort()).toEqual(["not_needed", "open"]);
		expect(listTickets(h.db, h.now()).map((t) => t.status)).toContain("open");
	});
});

describe("sync lock across processes", () => {
	// A sync_runs row as another process would leave it.
	const otherRun = (h: ReturnType<typeof harness>, pid: number, startedAt = h.now()) =>
		Number(
			h.db
				.prepare("INSERT INTO sync_runs (started_at, status, searched_after, pid) VALUES (?, 'running', 0, ?)")
				.run(startedAt, pid).lastInsertRowid,
		);
	// The pid of a process that has already exited.
	const deadPid = () => spawnSync("true").pid!;

	it("refuses to start while another live process has a sync in progress, in sync:once and the scheduler", async () => {
		const h = harness();
		const held = otherRun(h, process.pid);
		expect(await runSync(h.deps)).toMatchObject({ kind: "busy", heldBy: { runId: held } });
		expect(h.runner.calls.collect).toBe(0);
		expect(recentRuns(h.db)).toHaveLength(1);
		expect(createSyncer(h.deps).running()).toBe(true);
	});

	it("takes over from a run whose process died, and marks that run interrupted", async () => {
		const h = harness();
		const dead = otherRun(h, deadPid());
		expect(await runSync(h.deps)).toMatchObject({ kind: "done", ok: true });
		expect(recentRuns(h.db).find((r) => r.id === dead)).toMatchObject({ status: "failed", error: "interrupted" });
	});

	it("takes over from a live process's run once it is older than the timeout", async () => {
		const h = harness();
		otherRun(h, process.pid, h.now() - h.deps.syncTimeoutMs - 1);
		expect(await runSync(h.deps)).toMatchObject({ kind: "done", ok: true });
	});

	it("holds the lock through the draft phase, after collect already marked the run ok", async () => {
		const h = harness();
		h.say({ text: "<@UME> 依頼です", minutesAgo: 5 });
		let during: unknown;
		const draft = h.runner.draft.bind(h.runner);
		h.runner.draft = async (input) => {
			h.runner.draft = draft;
			during = await runSync(h.deps);
			return draft(input);
		};
		await runSync(h.deps);
		expect(during).toMatchObject({ kind: "busy" });
		expect(createSyncer(h.deps).running()).toBe(false);
	});
});
