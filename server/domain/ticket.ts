import { compareTs } from "./types.ts";
import type { ChannelId, CheckResult, PostResult, SlackTs, Ticket, TicketKind, TicketStatus, UserId } from "./types.ts";

export type TicketEvent =
	| { type: "drafted"; kind: TicketKind; summary: string; draft: string }
	| { type: "replied_in_slack" }
	| { type: "snooze"; until: number }
	| { type: "snooze_expired" }
	| { type: "dismiss" }
	| { type: "reopen" }
	| { type: "send_started"; text: string }
	| { type: "send_succeeded"; sentTs: SlackTs; sentText: string; mismatch: boolean }
	| { type: "send_failed"; error: string };

type EventOf<T extends TicketEvent["type"]> = Extract<TicketEvent, { type: T }>;

// The whole ticket lifecycle. A (status, event) pair missing here is rejected.
const TRANSITIONS: {
	[T in TicketEvent["type"]]: { from: readonly TicketStatus[]; to: (event: EventOf<T>) => TicketStatus };
} = {
	drafted: { from: ["drafting"], to: (e) => (e.kind === "none" ? "not_needed" : "open") },
	replied_in_slack: { from: ["drafting", "open", "snoozed", "not_needed"], to: () => "auto_done" },
	snooze: { from: ["open"], to: () => "snoozed" },
	snooze_expired: { from: ["snoozed"], to: () => "open" },
	dismiss: { from: ["open", "snoozed", "not_needed"], to: () => "dismissed" },
	reopen: { from: ["not_needed", "snoozed", "dismissed"], to: () => "open" },
	send_started: { from: ["open", "snoozed"], to: () => "sending" },
	send_succeeded: { from: ["sending"], to: () => "sent" },
	send_failed: { from: ["sending"], to: () => "open" },
};

export const canApply = (from: TicketStatus, type: TicketEvent["type"]) => TRANSITIONS[type].from.includes(from);

export function nextStatus(from: TicketStatus, event: TicketEvent): TicketStatus | null {
	const rule = TRANSITIONS[event.type] as { from: readonly TicketStatus[]; to: (e: TicketEvent) => TicketStatus };
	return rule.from.includes(from) ? rule.to(event) : null;
}

// Every column a transition writes. snooze_until is non-null exactly when the status is snoozed.
export type TicketPatch = {
	status: TicketStatus;
	snoozeUntil: number | null;
	lastError: string | null;
	kind?: TicketKind;
	summary?: string;
	draft?: string;
	sentText?: string;
	sentTs?: SlackTs;
	sendMismatch?: boolean;
};

export function transition(from: TicketStatus, event: TicketEvent): TicketPatch | null {
	const status = nextStatus(from, event);
	if (status === null) return null;
	const base: TicketPatch = {
		status,
		snoozeUntil: event.type === "snooze" ? event.until : null,
		lastError: event.type === "send_failed" ? event.error : null,
	};
	switch (event.type) {
		case "drafted":
			return { ...base, kind: event.kind, summary: event.summary, draft: event.draft };
		case "send_started":
			return { ...base, draft: event.text };
		case "send_succeeded":
			return { ...base, sentText: event.sentText, sentTs: event.sentTs, sendMismatch: event.mismatch };
		default:
			return base;
	}
}

// The server rejects a draft or a reply longer than this.
export const MAX_TEXT_LENGTH = 10_000;

export const DRAFT_EDITABLE: ReadonlySet<TicketStatus> = new Set(["open", "snoozed", "not_needed"]);

// Statuses that sync may still change. sending belongs to the send job alone.
export const SYNC_OWNED: readonly TicketStatus[] = TRANSITIONS.replied_in_slack.from;

// Statuses that claim a conversation, so a later message there does not open a second ticket.
export const CLAIMS_CONVERSATION: readonly TicketStatus[] = ["drafting", "open", "snoozed", "sending"];

type Located = Pick<Ticket, "channelId" | "channelKind" | "threadTs" | "triggerTs">;

// Channel messages are answered in their thread; DMs and group DMs inline unless already threaded.
export function replyTarget(t: Located): { channelId: ChannelId; threadTs: SlackTs | null } {
	if (t.threadTs !== null) return { channelId: t.channelId, threadTs: t.threadTs };
	return { channelId: t.channelId, threadTs: t.channelKind === "channel" ? t.triggerTs : null };
}

export function conversationKey(t: Located): string {
	const { channelId, threadTs } = replyTarget(t);
	return `${channelId}/${threadTs ?? ""}`;
}

export const ticketKey = (t: { channelId: ChannelId; triggerTs: SlackTs }) => `${t.channelId}@${t.triggerTs}`;

export type SnoozePreset = "3h" | "tomorrow_morning";

export function snoozeUntil(preset: SnoozePreset, now: number): number {
	if (preset === "3h") return now + 3 * 60 * 60 * 1000;
	const d = new Date(now);
	d.setDate(d.getDate() + 1);
	d.setHours(9, 0, 0, 0);
	return d.getTime();
}

const normalize = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();

export const sameText = (a: string, b: string) => normalize(a) === normalize(b);

// The post run's whole input. Nothing read from Slack goes in it.
export type PostTarget = { channelId: ChannelId; threadTs: SlackTs | null; text: string };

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
