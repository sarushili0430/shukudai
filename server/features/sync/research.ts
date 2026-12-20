import type { ClaudeRunner } from "../../claude/runner.ts";
import type { Db } from "../../db.ts";
import type { UserId } from "../../slack.ts";
import { finishResearch, ticketsAwaitingResearch } from "../tickets/store.ts";
import type { PendingResearch, Research } from "../tickets/ticket.ts";

export const MAX_RESEARCH_ATTEMPTS = 3;

type ResearchSummary = { researched: number; cost: number; ms: number };
type ResearchRunResult = Awaited<ReturnType<ClaudeRunner["research"]>>["result"];

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function researchPending(
	db: Db,
	runner: ClaudeRunner,
	me: UserId,
	now: () => number,
	limit: number,
): Promise<ResearchSummary> {
	const out: ResearchSummary = { researched: 0, cost: 0, ms: 0 };
	const due = limit > 0 ? ticketsAwaitingResearch(db, limit) : [];
	const runs = await Promise.allSettled(
		due.map(({ ticket: t, pending }) =>
			runner.research({
				question: pending.question,
				channelName: t.channelName,
				channelKind: t.channelKind,
				authorName: t.authorName,
				triggerTs: t.triggerTs,
				myUserId: me,
				context: t.context,
				today: isoDate(now()),
			}),
		),
	);
	for (const [i, { ticket, pending }] of due.entries()) {
		const run = runs[i]!;
		if (run.status === "fulfilled") {
			out.cost += run.value.costUsd;
			out.ms = Math.max(out.ms, run.value.durationMs);
		}
		const result: ResearchRunResult =
			run.status === "fulfilled" ? run.value.result : { ok: false, error: `internal error: ${errorText(run.reason)}` };
		const next = outcome(pending, result, now());
		if (finishResearch(db, ticket.id, next, now()) && next.status === "done") out.researched++;
	}
	return out;
}

function outcome(pending: PendingResearch, result: ResearchRunResult, at: number): Research {
	if (result.ok && result.searched.length > 0) {
		const { findings, docs, openQuestions, searched } = result;
		return { status: "done", question: pending.question, findings, docs, openQuestions, searched, at };
	}
	const error = result.ok ? "どのコネクターにも届きませんでした" : result.error;
	const attempts = pending.attempts + 1;
	if (attempts >= MAX_RESEARCH_ATTEMPTS) return { status: "failed", question: pending.question, error, at };
	return { ...pending, attempts, lastError: error };
}
