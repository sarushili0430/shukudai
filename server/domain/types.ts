declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type SlackTs = Brand<string, "SlackTs">;
export type ChannelId = Brand<string, "ChannelId">;
export type UserId = Brand<string, "UserId">;
export type TicketId = Brand<string, "TicketId">;

export const SLACK_TS_PATTERN = "^\\d+\\.\\d+$";
export const SLACK_ID_PATTERN = "^[A-Z0-9]+$";

const slackTsRe = new RegExp(SLACK_TS_PATTERN);
const slackIdRe = new RegExp(SLACK_ID_PATTERN);

function brandChecked<T extends string>(re: RegExp, what: string, raw: string): T {
	if (!re.test(raw)) throw new Error(`invalid ${what}: ${JSON.stringify(raw)}`);
	return raw as T;
}

export const parseSlackTs = (raw: string) => brandChecked<SlackTs>(slackTsRe, "Slack ts", raw);
export const parseChannelId = (raw: string) => brandChecked<ChannelId>(slackIdRe, "channel id", raw);
export const parseUserId = (raw: string) => brandChecked<UserId>(slackIdRe, "user id", raw);
export const parseTicketId = (raw: string) => brandChecked<TicketId>(/^[0-9a-f-]{36}$/, "ticket id", raw);

// Slack ts is "<unix seconds>.<micro seconds>". Compare as integers so "9.5" < "10.1".
function tsMicros(ts: SlackTs): bigint {
	const [sec = "0", frac = ""] = ts.split(".");
	return BigInt(sec) * 1_000_000n + BigInt(frac.padEnd(6, "0").slice(0, 6));
}

export const compareTs = (a: SlackTs, b: SlackTs): number => {
	const d = tsMicros(a) - tsMicros(b);
	return d < 0n ? -1 : d > 0n ? 1 : 0;
};

export const tsToMs = (ts: SlackTs): number => Number(tsMicros(ts) / 1000n);

export type SlackMessage = {
	ts: SlackTs;
	userId: UserId;
	userName: string;
	text: string;
	isBot: boolean;
};

export const CHANNEL_KINDS = ["channel", "dm", "group_dm"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

export type CollectedItem = {
	channelId: ChannelId;
	channelName: string;
	channelKind: ChannelKind;
	triggerTs: SlackTs;
	threadTs: SlackTs | null;
	permalink: string;
	authorName: string;
	// Always contains the trigger and every message after it.
	context: SlackMessage[];
};

// One search result: a message that mentions me, or any message in one of my DMs or group DMs.
export type SearchHit = {
	channelId: ChannelId;
	channelName: string;
	channelKind: ChannelKind;
	ts: SlackTs;
	threadTs: SlackTs | null;
	permalink: string;
	userId: UserId;
	userName: string;
	text: string;
	isBot: boolean;
};

// One of my own messages, from the from:<@me> search. Enough to tell which conversations I answered.
export type MyMessage = { channelId: ChannelId; ts: SlackTs; threadTs: SlackTs | null };

export type CollectResult =
	| { ok: true; myUserId: UserId; searchedUntil: number; hits: SearchHit[]; myMessages: MyMessage[] }
	| { ok: false; error: string };

// A conversation to read: a thread when threadTs is set, else a DM or group DM from `oldest` on.
export type ConversationRequest = { channelId: ChannelId; threadTs: SlackTs | null; oldest: SlackTs };
export type ConversationRead = { channelId: ChannelId; threadTs: SlackTs | null; messages: SlackMessage[] };
export type ThreadsResult = { ok: true; conversations: ConversationRead[] } | { ok: false; error: string };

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
	status: TicketStatus;
	snoozeUntil: number | null;
	sentText: string | null;
	sentTs: SlackTs | null;
	sendMismatch: boolean;
	lastError: string | null;
	createdAt: number;
	updatedAt: number;
};

export type DraftOutput = { ticketId: TicketId; kind: TicketKind; summary: string; draft: string };
export type DraftResult = { ok: true; drafts: DraftOutput[] } | { ok: false; error: string };

// What the read-only check run found: my messages after the trigger in the reply conversation.
export type CheckResult =
	| { ok: true; myMessages: { ts: SlackTs; userId: UserId; text: string }[] }
	| { ok: false; error: string };

// Where the write-only post run says Slack put the message.
export type PostResult =
	| { ok: true; channelId: ChannelId; threadTs: SlackTs | null; ts: SlackTs; postedText: string }
	| { ok: false; error: string };
