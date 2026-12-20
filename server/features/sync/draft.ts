import type { ClaudeRunner } from "../../claude/runner.ts";
import type { Db } from "../../db.ts";
import type { UserId } from "../../slack.ts";
import { applyEvent, ticketsWithStatus } from "../tickets/store.ts";

// Keeps one claude -p prompt to a size the model handles well.
const CHUNK = 10;

type DraftSummary = { drafted: number; cost: number; ms: number; error: string | null };

// Tickets that fail to draft stay in drafting and are retried by the next sync.
export async function draftPending(db: Db, runner: ClaudeRunner, me: UserId, now: () => number): Promise<DraftSummary> {
	const pending = ticketsWithStatus(db, ["drafting"]);
	const out: DraftSummary = { drafted: 0, cost: 0, ms: 0, error: null };
	for (let i = 0; i < pending.length; i += CHUNK) {
		const chunk = pending.slice(i, i + CHUNK);
		const run = await runner.draft({
			myUserId: me,
			tickets: chunk.map((t) => ({
				ticketId: t.id,
				channelName: t.channelName,
				channelKind: t.channelKind,
				authorName: t.authorName,
				triggerTs: t.triggerTs,
				context: t.context,
			})),
		});
		out.cost += run.costUsd;
		out.ms += run.durationMs;
		if (!run.result.ok) {
			out.error = run.result.error;
			continue;
		}
		const ids = new Set(chunk.map((t) => t.id));
		for (const d of run.result.drafts) {
			if (!ids.has(d.ticketId)) continue;
			const event = { type: "drafted", kind: d.kind, summary: d.summary, draft: d.draft, research: d.research } as const;
			if (applyEvent(db, d.ticketId, event, now()).ok) out.drafted++;
		}
	}
	return out;
}
