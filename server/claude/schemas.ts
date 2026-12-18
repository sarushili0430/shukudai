// Wire schemas for claude -p structured output. Each is a flat object (no top-level union) so it
// works as a tool input schema; the parse functions turn it into the domain unions.
import { z } from "zod";
import {
	CHANNEL_KINDS,
	SLACK_ID_PATTERN,
	SLACK_TS_PATTERN,
	TICKET_KINDS,
	parseChannelId,
	parseSlackTs,
	parseTicketId,
	parseUserId,
	type CollectResult,
	type DraftResult,
	type SendResult,
	type SlackMessage,
} from "../domain/types.ts";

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

const collectWire = z.object({
	ok: z.boolean().describe("false if any Slack call failed; never report a failure as zero results"),
	error: z.string().nullable().describe("why the run failed, when ok is false"),
	myUserId: slackId.nullable().describe("the user's own Slack user id, from the search tool description"),
	searchedUntil: z.number().int().nullable().describe("unix seconds up to which every message was collected"),
	items: z.array(
		z.object({
			channelId: slackId,
			channelName: z.string().describe("channel name, or the other person's display name for a DM"),
			channelKind: z.enum(CHANNEL_KINDS),
			triggerTs: slackTs.describe("ts of the message that mentions the user or was sent to the user"),
			threadTs: slackTs.nullable().describe("ts of the thread parent when the trigger is in a thread, else null"),
			permalink: z.string(),
			authorName: z.string(),
			context: z.array(message).describe("the thread (or DM conversation); must include the trigger and every later message"),
		}),
	),
	rechecks: z.array(
		z.object({
			ticketId,
			messagesAfterTrigger: z.array(message),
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
		}),
	),
});

const sendWire = z.object({
	ok: z.boolean(),
	error: z.string().nullable(),
	outcome: z.enum(["sent", "already_posted"]).nullable(),
	ts: slackTs.nullable().describe("ts of the message now in Slack"),
	postedText: z.string().nullable().describe("text of that message as Slack returned it"),
});

const jsonSchema = (schema: z.ZodType) => {
	const { $schema: _, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
	return rest;
};

export const COLLECT_JSON_SCHEMA = jsonSchema(collectWire);
export const DRAFT_JSON_SCHEMA = jsonSchema(draftWire);
export const SEND_JSON_SCHEMA = jsonSchema(sendWire);

const toMessage = (m: z.infer<typeof message>): SlackMessage => ({
	ts: parseSlackTs(m.ts),
	userId: parseUserId(m.userId),
	userName: m.userName,
	text: m.text,
	isBot: m.isBot,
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
		items: w.items.map((i) => ({
			channelId: parseChannelId(i.channelId),
			channelName: i.channelName,
			channelKind: i.channelKind,
			triggerTs: parseSlackTs(i.triggerTs),
			threadTs: i.threadTs === null ? null : parseSlackTs(i.threadTs),
			permalink: i.permalink,
			authorName: i.authorName,
			context: i.context.map(toMessage),
		})),
		rechecks: w.rechecks.map((c) => ({
			ticketId: parseTicketId(c.ticketId),
			messagesAfterTrigger: c.messagesAfterTrigger.map(toMessage),
		})),
	};
}

export function parseDraft(raw: unknown): DraftResult {
	const r = draftWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	return { ok: true, drafts: r.data.drafts.map((d) => ({ ...d, ticketId: parseTicketId(d.ticketId) })) };
}

export function parseSend(raw: unknown): SendResult {
	const r = sendWire.safeParse(raw);
	if (!r.success) return invalid(r.error);
	const w = r.data;
	if (!w.ok) return { ok: false, error: w.error ?? "send reported failure" };
	if (w.outcome === null || w.ts === null || w.postedText === null) return { ok: false, error: "ok without outcome, ts or postedText" };
	return { ok: true, outcome: w.outcome, ts: parseSlackTs(w.ts), postedText: w.postedText };
}
