import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { getRaw, RAW_RUNS_KEPT, recentRuns } from "../db.ts";
import { OVERLAP_SEC } from "../domain/window.ts";
import { startSend } from "../features/send/send.ts";
import { applyEvent } from "../features/tickets/store.ts";
import { DM_ALICE, ME, MINUTE, harness } from "../testkit.ts";
import { createSyncer, runSync } from "./sync.ts";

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

	it("reads only the conversations of new candidates, never those of live tickets", async () => {
		const h = harness();
		h.say({ text: "<@UME> 一つ目", minutesAgo: 5 });
		await runSync(h.deps);
		expect(h.runner.calls.threads).toBe(1);
		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.runner.calls).toMatchObject({ collect: 2, threads: 1 });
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
		expect(getRaw(h.db, latest!.id)).toMatchObject({ runs: [{ name: "search" }], search: { ok: true } });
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
