import { brandChecked, type Brand, type ChannelId, type ChannelKind, type SlackMessage, type SlackTs, type UserId } from "../../slack.ts";

export type TicketId = Brand<string, "TicketId">;
export const parseTicketId = (raw: string) => brandChecked<TicketId>(/^[0-9a-f-]{36}$/, "ticket id", raw);

export const TICKET_KINDS = ["reply", "action", "none"] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];

export const TICKET_STATUSES = [
	"drafting",
	"open",
	"snoozed",
	"not_needed",
	"sending",
	"sent",
	"dismissed",
	"auto_done",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export type ResearchSource = "slack" | "drive" | "gmail" | "calendar" | "github" | "notion";

export type ResearchDoc = { title: string; url: string | null; source: ResearchSource | null; note: string };

export type PendingResearch = { status: "pending"; question: string; attempts: number; lastError: string | null };
export type Research =
	| PendingResearch
	| {
			status: "done";
			question: string;
			findings: string;
			docs: ResearchDoc[];
			openQuestions: string[];
			searched: ResearchSource[];
			at: number;
	  }
	| { status: "failed"; question: string; error: string; at: number };

export type Ticket = {
	id: TicketId;
	channelId: ChannelId;
	channelName: string;
	channelKind: ChannelKind;
	triggerTs: SlackTs;
	threadTs: SlackTs | null;
	permalink: string;
	authorId: UserId;
	authorName: string;
	receivedAt: number;
	context: SlackMessage[];
	kind: TicketKind | null;
	summary: string | null;
	draft: string | null;
	draftAuthor: "ai" | "user" | null;
	research: Research | null;
	status: TicketStatus;
	snoozeUntil: number | null;
	sentText: string | null;
	sentTs: SlackTs | null;
	sendMismatch: boolean;
	lastError: string | null;
	createdAt: number;
	updatedAt: number;
};

export type TicketEvent =
	| { type: "drafted"; kind: TicketKind; summary: string; draft: string; research: string | null }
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
	draftAuthor?: Ticket["draftAuthor"];
	research?: Research | null;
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
			return {
				...base,
				kind: event.kind,
				summary: event.summary,
				draft: event.draft,
				draftAuthor: event.draft ? "ai" : null,
				research: researchFor(event),
			};
		case "send_started":
			return { ...base, draft: event.text };
		case "send_succeeded":
			return { ...base, sentText: event.sentText, sentTs: event.sentTs, sendMismatch: event.mismatch };
		default:
			return base;
	}
}

function researchFor(e: EventOf<"drafted">): PendingResearch | null {
	const question = e.research?.trim();
	if (e.kind !== "action" || !question) return null;
	return { status: "pending", question, attempts: 0, lastError: null };
}

// The server rejects a draft or a reply longer than this.
export const MAX_TEXT_LENGTH = 10_000;

export const DRAFT_EDITABLE: ReadonlySet<TicketStatus> = new Set(["open", "snoozed", "not_needed"]);

// Statuses that sync may still change. sending belongs to the send job alone.
export const SYNC_OWNED: readonly TicketStatus[] = TRANSITIONS.replied_in_slack.from;

// Statuses that claim a conversation, so a later message there does not open a second ticket.
export const CLAIMS_CONVERSATION: readonly TicketStatus[] = ["drafting", "open", "snoozed", "sending"];

export type Located = Pick<Ticket, "channelId" | "channelKind" | "threadTs" | "triggerTs">;
type ReplyTarget = { channelId: ChannelId; threadTs: SlackTs | null };

// Channel messages are answered in their thread; DMs and group DMs inline unless already threaded.
export function replyTarget(t: Located): ReplyTarget {
	if (t.threadTs !== null) return { channelId: t.channelId, threadTs: t.threadTs };
	return { channelId: t.channelId, threadTs: t.channelKind === "channel" ? t.triggerTs : null };
}

export const targetKey = (t: ReplyTarget) => `${t.channelId}/${t.threadTs ?? ""}`;

export const conversationKey = (t: Located) => targetKey(replyTarget(t));

export const ticketKey = (t: { channelId: ChannelId; triggerTs: SlackTs }) => `${t.channelId}@${t.triggerTs}`;
