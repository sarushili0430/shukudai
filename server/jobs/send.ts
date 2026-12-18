import type { ClaudeRunner, PostTarget } from "../claude/runner.ts";
import type { CheckResult, PostResult } from "../claude/schemas.ts";
import { myUserId, type Db } from "../db.ts";
import { applyEvent, getTicket, ticketsWithStatus, type ApplyResult } from "../features/tickets/store.ts";
import { replyTarget, type TicketEvent, type TicketId } from "../features/tickets/ticket.ts";
import { compareTs, type SlackTs, type UserId } from "../slack.ts";

const normalize = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();

export const sameText = (a: string, b: string) => normalize(a) === normalize(b);

const sameThread = (a: SlackTs | null, b: SlackTs | null) => (a === null || b === null ? a === b : compareTs(a, b) === 0);

// After the read-only check: the text is already in Slack (a retry after a crash), it still needs a post, or the check failed.
export function afterCheck(check: CheckResult, me: UserId, triggerTs: SlackTs, text: string): TicketEvent | { type: "post" } {
	if (!check.ok) return { type: "send_failed", error: `check failed: ${check.error}` };
	const earlier = check.myMessages.find((m) => m.userId === me && compareTs(m.ts, triggerTs) > 0 && sameText(m.text, text));
	if (earlier) return { type: "send_succeeded", sentTs: earlier.ts, sentText: earlier.text, mismatch: false };
	return { type: "post" };
}

// A post that landed in another channel or thread, or with other text, is still sent but flagged for the user.
export function afterPost(post: PostResult, target: PostTarget): TicketEvent {
	if (!post.ok) return { type: "send_failed", error: post.error };
	const misplaced = post.channelId !== target.channelId || !sameThread(post.threadTs, target.threadTs);
	return {
		type: "send_succeeded",
		sentTs: post.ts,
		sentText: post.postedText,
		mismatch: misplaced || !sameText(post.postedText, target.text),
	};
}

// The compare-and-set to sending is the double-send guard: only the caller that wins it may send.
export const startSend = (db: Db, id: TicketId, text: string, now: number): ApplyResult =>
	applyEvent(db, id, { type: "send_started", text }, now);

// Runs claude for a ticket already in sending, in two runs. The check run reads Slack and cannot post, so a
// retry after a crash finds the earlier post instead of posting twice. The post run can post but sees only the
// target and the text, so nothing a coworker wrote can steer it.
export async function performSend(db: Db, runner: ClaudeRunner, id: TicketId, now: () => number): Promise<ApplyResult> {
	const ticket = getTicket(db, id);
	if (!ticket) return { ok: false, reason: "not_found" };
	if (ticket.status !== "sending" || ticket.draft === null) return { ok: false, reason: "rejected" };
	const me = myUserId(db);
	if (!me) return applyEvent(db, id, { type: "send_failed", error: "no successful sync yet, user id unknown" }, now());
	const target = { ...replyTarget(ticket), text: ticket.draft };
	const check = await runner.check({ myUserId: me, ...replyTarget(ticket), triggerTs: ticket.triggerTs });
	const step = afterCheck(check.result, me, ticket.triggerTs, target.text);
	if (step.type !== "post") return applyEvent(db, id, step, now());
	const posted = await runner.post(target);
	return applyEvent(db, id, afterPost(posted.result, target), now());
}

export async function reconcileSending(db: Db, runner: ClaudeRunner, now: () => number): Promise<void> {
	for (const t of ticketsWithStatus(db, ["sending"])) await performSend(db, runner, t.id, now);
}
