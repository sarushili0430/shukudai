// Wire schemas for claude -p structured output, and the results they parse into. Each schema is a flat
// object (no top-level union) so it works as a tool input schema; the parse functions turn it into the result unions.
import { z } from "zod";
import {
	TICKET_KINDS,
	parseTicketId,
	type ResearchDoc,
	type ResearchSource,
	type TicketId,
	type TicketKind,
} from "../features/tickets/ticket.ts";
import { RESEARCH_SOURCE_IDS } from "./research-tools.ts";
import {
	CHANNEL_KINDS,
	SLACK_ID_PATTERN,
	SLACK_TS_PATTERN,
	parseChannelId,
	parseSlackTs,
	parseUserId,
	type ChannelId,
	type ChannelKind,
	type SlackMessage,
	type SlackTs,
	type UserId,
} from "../slack.ts";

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

// The channel messages that concern me without naming me. broadcasts is a loose word match, so it holds noise.
export type ChannelsResult =
	| { ok: true; broadcasts: SearchHit[]; threadMessages: SearchHit[] }
	| { ok: false; error: string };

// A conversation to read: a thread when threadTs is set, else a DM or group DM from `oldest` on.
export type ConversationRequest = { channelId: ChannelId; threadTs: SlackTs | null; oldest: SlackTs };
export type ConversationRead = { channelId: ChannelId; threadTs: SlackTs | null; messages: SlackMessage[] };
export type ThreadsResult = { ok: true; conversations: ConversationRead[] } | { ok: false; error: string };

export type DraftOutput = { ticketId: TicketId; kind: TicketKind; summary: string; draft: string; research: string | null };
export type DraftResult = { ok: true; drafts: DraftOutput[] } | { ok: false; error: string };

type ResearchFindings = { findings: string; docs: ResearchDoc[] };
export type ResearchResult = ({ ok: true; searched: ResearchSource[] } & ResearchFindings) | { ok: false; error: string };

// What the read-only check run found: my messages after the trigger in the reply conversation.
export type CheckResult =
	| { ok: true; myMessages: { ts: SlackTs; userId: UserId; text: string }[] }
	| { ok: false; error: string };

// Where the write-only post run says Slack put the message.
export type PostResult =
	| { ok: true; channelId: ChannelId; threadTs: SlackTs | null; ts: SlackTs; postedText: string }
	| { ok: false; error: string };

const slackTs = z.string().regex(new RegExp(SLACK_TS_PATTERN)).describe("Slack message ts, e.g. 1734480000.123456");
const slackId = z.string().regex(new RegExp(SLACK_ID_PATTERN));
const ticketId = z.string().regex(/^[0-9a-f-]{36}$/).describe("ticketId copied verbatim from the input");

const message = z.object({
	ts: slackTs,
	userId: slackId.describe("Slack user id of the author, e.g. U012ABCDEF"),
	userName: z.string().describe("display name of the author"),
	text: z.string().describe("full message text, verbatim"),
	isBot: z.boolean(),
});

const threadTsFromPermalink = slackTs.nullable().describe("the thread_ts query parameter of the permalink, else null");

const searchHit = z.object({
	channelId: slackId,
	channelName: z.string().describe("channel name without #, or the other participants' display names for a DM"),
	channelKind: z.enum(CHANNEL_KINDS),
	ts: slackTs.describe("Message_ts of the result"),
	threadTs: threadTsFromPermalink,
	permalink: z.string(),
	userId: slackId.describe("Slack user id of the author"),
	userName: z.string().describe("display name of the author"),
	text: z.string().describe("full message text, verbatim"),
	isBot: z.boolean().describe("true when the author line says [BOT]"),
});

const collectWire = z.object({
	ok: z.boolean().describe("false if any Slack call failed; never report a failure as zero results"),
	error: z.string().nullable().describe("why the run failed, when ok is false"),
	myUserId: slackId.nullable().describe("the user's own Slack user id, from the search tool description"),
	searchedUntil: z.number().int().nullable().describe("unix seconds up to which every message was collected"),
	hits: z.array(searchHit).describe("every result of the mention search and the DM search, unfiltered"),
	myMessages: z
		.array(z.object({ channelId: slackId, ts: slackTs, threadTs: threadTsFromPermalink }))
		.describe("every result of the from:<@me> search"),
});

const channelsWire = z.object({
	ok: z.boolean().describe("false if any Slack call failed; never report a failure as zero results"),
	error: z.string().nullable().describe("why the run failed, when ok is false"),
	broadcasts: z.array(searchHit).describe("every result of the <!channel> and <!here> searches whose text holds <!channel>, <!here> or <!everyone>"),
	threadMessages: z.array(searchHit).describe("every result of the with:<@me> search, unfiltered"),
});

const threadsWire = z.object({
	ok: z.boolean().describe("false if any Slack call failed"),
	error: z.string().nullable(),
	conversations: z.array(
		z.object({
			channelId: slackId.describe("copied verbatim from the input"),
			threadTs: slackTs.nullable().describe("copied verbatim from the input"),
			messages: z.array(message).describe("every message read, oldest first"),
		}),
	),
});

const draftWire = z.object({
	drafts: z.array(
		z.object({
			ticketId,
			kind: z.enum(TICKET_KINDS),
			summary: z.string(),
			draft: z.string(),
			research: z
				.string()
				.nullable()
				.describe("for a reply or action ticket that needs facts from the user's Slack, Drive, Gmail, Calendar, GitHub or Notion: what to look up, in one or two Japanese sentences; else null"),
		}),
	),
});

const researchWire = z.object({
	ok: z.boolean().describe("false if the run could not look anything up at all"),
	error: z.string().nullable(),
	findings: z
		.string()
		.describe(
			"material for the user to think with, in readable Japanese, at most about 400 characters: one summary paragraph with the background woven in, then optionally up to four '- ' bullets of concrete facts; no headings, no decisions or recommendations, no notes about failed tools",
		),
	docs: z
		.array(
			z.object({
				title: z.string().describe("the document, thread or page title as the tool showed it"),
				url: z
					.string()
					.nullable()
					.describe("its url or Slack permalink exactly as the tool returned it; for a Drive file known only by id, https://drive.google.com/open?id=<id>; else null"),
				source: z.enum(RESEARCH_SOURCE_IDS).nullable().describe("the connector it was found through"),
			}),
		)
		.describe("every document actually opened or found in search results and used, most relevant first"),
});

const checkWire = z.object({
	ok: z.boolean().describe("false if any Slack call failed"),
	error: z.string().nullable(),
	myMessages: z
		.array(z.object({ ts: slackTs, userId: slackId, text: z.string().describe("full message text, verbatim") }))
		.describe("every message by myUserId after triggerTs in the conversation, oldest first; empty if none"),
});

const postWire = z.object({
	ok: z.boolean().describe("false if slack_send_message failed"),
	error: z.string().nullable(),
	channelId: slackId.nullable().describe("channel of the posted message, as the tool response gives it"),
	threadTs: slackTs.nullable().describe("thread_ts of the posted message as the tool response gives it; null for a top-level post"),
	ts: slackTs.nullable().describe("ts of the posted message"),
	postedText: z.string().nullable().describe("text of the posted message as Slack returned it"),
});

const jsonSchema = (schema: z.ZodType) => {
	const { $schema: _, ...rest } = z.toJSONSchema(schema);
	return rest;
};

export const COLLECT_JSON_SCHEMA = jsonSchema(collectWire);
export const CHANNELS_JSON_SCHEMA = jsonSchema(channelsWire);
export const THREADS_JSON_SCHEMA = jsonSchema(threadsWire);
export const DRAFT_JSON_SCHEMA = jsonSchema(draftWire);
export const RESEARCH_JSON_SCHEMA = jsonSchema(researchWire);
export const CHECK_JSON_SCHEMA = jsonSchema(checkWire);
export const POST_JSON_SCHEMA = jsonSchema(postWire);

const toMessage = (m: z.infer<typeof message>): SlackMessage => ({
	ts: parseSlackTs(m.ts),
	userId: parseUserId(m.userId),
	userName: m.userName,
	text: m.text,
	isBot: m.isBot,
});

const toHit = (h: z.infer<typeof searchHit>): SearchHit => ({
	channelId: parseChannelId(h.channelId),
	channelName: h.channelName,
	channelKind: h.channelKind,
	ts: parseSlackTs(h.ts),
	threadTs: h.threadTs === null ? null : parseSlackTs(h.threadTs),
	permalink: h.permalink,
	userId: parseUserId(h.userId),
	userName: h.userName,
	text: h.text,
	isBot: h.isBot,
});

const invalid = (error: z.ZodError) => ({ ok: false as const, error: `invalid output: ${z.prettifyError(error)}` });

export function parseCollect(raw: unknown): CollectResult {
	const r = collectWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	const w = r.data;
	if (!w.ok) return { ok: false, error: w.error ?? "collect reported failure" };
	if (w.myUserId === null || w.searchedUntil === null) return { ok: false, error: "ok without myUserId or searchedUntil" };
	return {
		ok: true,
		myUserId: parseUserId(w.myUserId),
		searchedUntil: w.searchedUntil,
		hits: w.hits.map(toHit),
		myMessages: w.myMessages.map((m) => ({
			channelId: parseChannelId(m.channelId),
			ts: parseSlackTs(m.ts),
			threadTs: m.threadTs === null ? null : parseSlackTs(m.threadTs),
		})),
	};
}

export function parseChannels(raw: unknown): ChannelsResult {
	const r = channelsWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	const w = r.data;
	if (!w.ok) return { ok: false, error: w.error ?? "channel search reported failure" };
	return { ok: true, broadcasts: w.broadcasts.map(toHit), threadMessages: w.threadMessages.map(toHit) };
}

export function parseThreads(raw: unknown): ThreadsResult {
	const r = threadsWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	const w = r.data;
	if (!w.ok) return { ok: false, error: w.error ?? "threads reported failure" };
	return {
		ok: true,
		conversations: w.conversations.map((c) => ({
			channelId: parseChannelId(c.channelId),
			threadTs: c.threadTs === null ? null : parseSlackTs(c.threadTs),
			messages: c.messages.map(toMessage),
		})),
	};
}

export function parseDraft(raw: unknown): DraftResult {
	const r = draftWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	return { ok: true, drafts: r.data.drafts.map((d) => ({ ...d, ticketId: parseTicketId(d.ticketId) })) };
}

const MAX_DOCS = 20;

const toDoc = (d: z.infer<typeof researchWire>["docs"][number]): ResearchDoc => ({
	title: d.title.trim(),
	url: d.url?.trim() || null,
	source: d.source,
});

export function parseResearch(raw: unknown): ({ ok: true } & ResearchFindings) | { ok: false; error: string } {
	const r = researchWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	const w = r.data;
	if (!w.ok) return { ok: false, error: w.error ?? "research reported failure" };
	return {
		ok: true,
		findings: w.findings.trim(),
		docs: w.docs.filter((d) => d.title.trim() !== "").slice(0, MAX_DOCS).map(toDoc),
	};
}

export function parseCheck(raw: unknown): CheckResult {
	const r = checkWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	const w = r.data;
	if (!w.ok) return { ok: false, error: w.error ?? "check reported failure" };
	return {
		ok: true,
		myMessages: w.myMessages.map((m) => ({ ts: parseSlackTs(m.ts), userId: parseUserId(m.userId), text: m.text })),
	};
}

export function parsePost(raw: unknown): PostResult {
	const r = postWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	const w = r.data;
	if (!w.ok) return { ok: false, error: w.error ?? "post reported failure" };
	if (w.channelId === null || w.ts === null || w.postedText === null) {
		return { ok: false, error: "ok without channelId, ts or postedText" };
	}
	return {
		ok: true,
		channelId: parseChannelId(w.channelId),
		threadTs: w.threadTs === null ? null : parseSlackTs(w.threadTs),
		ts: parseSlackTs(w.ts),
		postedText: w.postedText,
	};
}
