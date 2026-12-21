import { describe, expect, it } from "vitest";
import { MINUTE, harness } from "../../testkit.ts";
import { applyEvent } from "../tickets/store.ts";
import { MAX_RESEARCH_ATTEMPTS } from "./research.ts";
import { recentRuns } from "./runs.ts";
import { runSync } from "./sync.ts";

const asked = (research: string | undefined, kind: "reply" | "action" = "action") => ({
	text: "<@UME> 前回の結論を調べてもらえますか",
	draftHint: { kind, summary: "調査依頼", draft: "調べます", research },
});

describe("research", () => {
	it("looks into an action ticket the draft step marked", async () => {
		const h = harness();
		h.say({
			...asked("前回の結論"),
			minutesAgo: 10,
			researchHint: {
				ok: true,
				searched: ["slack", "drive"],
				findings: "15% で仮決定",
				docs: [{ title: "議事録", url: "https://docs.google.com/document/d/x", source: "drive", note: "仮決定" }],
				openQuestions: ["正式決定か"],
			},
		});
		const out = await runSync(h.deps);

		expect(out).toMatchObject({ kind: "done", ok: true, error: null });
		expect(h.all()[0]!.research).toEqual({
			status: "done",
			question: "前回の結論",
			findings: "15% で仮決定",
			docs: [{ title: "議事録", url: "https://docs.google.com/document/d/x", source: "drive", note: "仮決定" }],
			openQuestions: ["正式決定か"],
			searched: ["slack", "drive"],
			at: h.now(),
		});
		expect(recentRuns(h.db)[0]).toMatchObject({ researched: 1, finishedAt: h.now() });
	});

	it("looks into a scheduling reply the draft step marked", async () => {
		const h = harness();
		h.say({
			text: "<@UME> 来週の打ち合わせ、12/24 15時か 12/25 10時でご都合いかがですか",
			draftHint: { kind: "reply", summary: "打ち合わせの日程調整", draft: "〇〇でお願いします", research: "12/24 15時と 12/25 10時の予定" },
			minutesAgo: 10,
			researchHint: {
				ok: true,
				searched: ["calendar"],
				findings: "12/24 15時は空き、12/25 10時は定例と重なる",
				docs: [],
				openQuestions: [],
			},
		});
		await runSync(h.deps);

		expect(h.all()[0]!.research).toMatchObject({ status: "done", findings: "12/24 15時は空き、12/25 10時は定例と重なる" });
	});

	it("leaves unmarked tickets alone, and starts no claude run for them", async () => {
		const h = harness();
		h.say({ ...asked(undefined, "reply"), minutesAgo: 10 });
		h.say({ ...asked(undefined), minutesAgo: 9 });
		await runSync(h.deps);

		expect(h.all().map((t) => t.research)).toEqual([null, null]);
		expect(h.runner.calls.research).toBe(0);
	});

	it("looks into at most researchPerSync tickets a sync, oldest first", async () => {
		const h = harness();
		for (const minutesAgo of [40, 30, 20]) h.say({ ...asked(`問い${minutesAgo}`), minutesAgo });
		await runSync({ ...h.deps, researchPerSync: 2 });
		expect(h.all().map((t) => t.research?.status)).toEqual(["done", "done", "pending"]);

		h.advance(10 * MINUTE);
		await runSync({ ...h.deps, researchPerSync: 2 });
		expect(h.all().map((t) => t.research?.status)).toEqual(["done", "done", "done"]);
	});

	it("skips a ticket I closed before it was looked into", async () => {
		const h = harness();
		h.say({ ...asked("問い"), minutesAgo: 10 });
		await runSync({ ...h.deps, researchPerSync: 0 });
		const [t] = h.all();
		applyEvent(h.db, t!.id, { type: "dismiss" }, h.now());

		await runSync(h.deps);
		expect(h.all()[0]!.research).toMatchObject({ status: "pending" });
		expect(h.runner.calls.research).toBe(0);
	});

	it("retries a failed run on the next syncs, then gives up, without reporting it as a sync error", async () => {
		const h = harness();
		h.say({ ...asked("問い"), minutesAgo: 10, researchHint: { ok: false, error: "Drive unreachable" } });
		for (let i = 1; i < MAX_RESEARCH_ATTEMPTS; i++) {
			const out = await runSync(h.deps);
			expect(out).toMatchObject({ ok: true, error: null });
			expect(recentRuns(h.db)[0]).toMatchObject({ status: "ok", error: null });
			expect(h.all()[0]!.research).toMatchObject({ status: "pending", attempts: i, lastError: "Drive unreachable" });
			h.advance(10 * MINUTE);
		}
		await runSync(h.deps);
		expect(h.all()[0]!.research).toMatchObject({ status: "failed", error: "Drive unreachable" });

		h.advance(10 * MINUTE);
		await runSync(h.deps);
		expect(h.runner.calls.research).toBe(MAX_RESEARCH_ATTEMPTS);
	});

	it("counts a run that reached no connector as a failed attempt", async () => {
		const h = harness();
		const nothing = { ok: true as const, searched: [], findings: "何も見つかりませんでした", docs: [], openQuestions: [] };
		h.say({ ...asked("問い"), minutesAgo: 10, researchHint: nothing });
		for (let i = 1; i < MAX_RESEARCH_ATTEMPTS; i++) {
			await runSync(h.deps);
			expect(h.all()[0]!.research).toMatchObject({ status: "pending", attempts: i, lastError: "どのコネクターにも届きませんでした" });
			h.advance(10 * MINUTE);
		}
		await runSync(h.deps);
		expect(h.all()[0]!.research).toMatchObject({ status: "failed", error: "どのコネクターにも届きませんでした" });
	});

	it("keeps the other tickets' results when one research run throws", async () => {
		const h = harness();
		h.say({ ...asked("壊れる問い"), minutesAgo: 20 });
		h.say({ ...asked("ふつうの問い"), minutesAgo: 10 });
		const runner = {
			...h.runner,
			research: (input: Parameters<typeof h.runner.research>[0]) =>
				input.question === "壊れる問い" ? Promise.reject(new Error("spawn EAGAIN")) : h.runner.research(input),
		};
		const out = await runSync({ ...h.deps, runner });

		expect(out).toMatchObject({ ok: true, error: null });
		expect(h.all().map((t) => t.research)).toMatchObject([
			{ status: "pending", attempts: 1, lastError: expect.stringContaining("spawn EAGAIN") },
			{ status: "done", question: "ふつうの問い" },
		]);
		expect(recentRuns(h.db)[0]).toMatchObject({ researched: 1, finishedAt: h.now() });
	});
});
