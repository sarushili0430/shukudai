// The Slack calls a run has to make, and what their recorded output says. The model only makes the calls. Whether all
// of them were made, down to the last page, is decided here from the hook's log, never from what the model reports.
import { compareTs, parseUserId, type SlackMessage, type UserId } from "../slack.ts";
import type { ToolCall } from "./research-tools.ts";
import type {
	BroadcastsResult,
	ChannelsResult,
	CollectResult,
	ConversationRead,
	ConversationRequest,
	SearchHit,
	ThreadsResult,
} from "./schemas.ts";
import { oldestFirst, parseReadPage, parseSearchPage, type Page } from "./slack-text.ts";

export type SearchRange = { afterSec: number; beforeSec: number };

type SlackTool = "slack_search_public_and_private" | "slack_read_thread" | "slack_read_channel";
type SlackCall = { tool: SlackTool; args: Record<string, string | number | boolean | string[]> };

export const SLACK = "mcp__claude_ai_Slack__";

// The model puts my id here. Only the search tool's description tells it.
const ME = "<@MY_USER_ID>";
const ANY_USER = /<@([A-Z0-9]+)>/g;

const search = (range: SearchRange, args: SlackCall["args"]): SlackCall => ({
	tool: "slack_search_public_and_private",
	args: {
		...args,
		natural_language_query: "",
		after: String(range.afterSec),
		before: String(range.beforeSec),
		sort: "timestamp",
		sort_dir: "asc",
		include_context: false,
		response_format: "detailed",
		limit: 20,
	},
});

const CHANNELS = "public_channel,private_channel";

// A mention goes in keywords: Slack ignores it in filters and returns every message.
const collectSearches = (range: SearchRange) => ({
	mentions: search(range, { keywords: [ME], filters: "" }),
	dms: search(range, { keywords: [], filters: "", channel_types: "im,mpim" }),
	mine: search(range, { keywords: [], filters: `from:${ME}` }),
});

const broadcastSearches = (range: SearchRange) => ({
	channel: search(range, { keywords: ["<!channel>"], filters: "", channel_types: CHANNELS, only_my_channels: true }),
	here: search(range, { keywords: ["<!here>"], filters: "", channel_types: CHANNELS, only_my_channels: true }),
});

const threadSearch = (range: SearchRange) =>
	search(range, { keywords: [], filters: `with:${ME} -from:${ME}`, channel_types: CHANNELS });

// A page over about 25k tokens reaches neither the model nor the hook, so conversations are read in small pages.
const READ_LIMIT = 30;

const readCall = (c: ConversationRequest, newOnly: boolean): SlackCall =>
	c.threadTs === null
		? { tool: "slack_read_channel", args: { channel_id: c.channelId, oldest: c.oldest, limit: READ_LIMIT } }
		: {
				tool: "slack_read_thread",
				args: { channel_id: c.channelId, message_ts: c.threadTs, ...(newOnly ? { oldest: c.oldest } : {}), limit: READ_LIMIT },
			};

// The same call whatever the key order, the user id filled in, or an empty argument left out.
function signature(tool: string, args: Record<string, unknown>): string {
	const given = Object.entries(args)
		.filter(([key, v]) => key !== "cursor" && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0))
		.map(([key, v]) => [key, Array.isArray(v) ? v.map(String) : String(v)] as const)
		.sort(([a], [b]) => (a < b ? -1 : 1));
	return JSON.stringify([tool, given]).replace(ANY_USER, ME);
}

const inputOf = (c: ToolCall) => (typeof c.input === "object" && c.input !== null ? c.input : {}) as Record<string, unknown>;

const isFor = (call: SlackCall) => {
	const wanted = signature(call.tool, call.args);
	return (made: ToolCall) => signature(made.tool.replace(SLACK, ""), inputOf(made)) === wanted;
};

const describeCall = ({ tool, args }: SlackCall) =>
	tool === "slack_search_public_and_private"
		? `search ${JSON.stringify([args.keywords, args.filters, args.channel_types ?? "all"])}`
		: `${tool} ${args.channel_id}`;

// Follows the cursors from the first page to the last. Throws when a page was never read.
function readAll<T>(call: SlackCall, made: readonly ToolCall[], parse: (response: unknown) => Page<T>): T[] {
	const mine = made.filter(isFor(call));
	const items: T[] = [];
	const seen = new Set<string>();
	let cursor: string | null = null;
	for (;;) {
		const page = mine.findLast((c) => (inputOf(c).cursor || null) === cursor);
		if (!page) throw new Error(`${describeCall(call)}: ${cursor === null ? "never ran" : `page ${seen.size + 1} was never read`}`);
		const { items: found, next } = parse(page.response);
		items.push(...found);
		if (next === null) return items;
		if (seen.has(next)) throw new Error(`${describeCall(call)}: the pages go round in a circle`);
		seen.add(next);
		cursor = next;
	}
}

function myIdIn(calls: readonly SlackCall[], made: readonly ToolCall[]): UserId {
	const inputs = made.filter((c) => calls.some((call) => isFor(call)(c))).map((c) => JSON.stringify(c.input));
	const ids = new Set(inputs.flatMap((input) => [...input.matchAll(ANY_USER)].map((m) => m[1]!)));
	if (ids.size !== 1) throw new Error(ids.size === 0 ? "no search ran with my user id" : `searched with different user ids: ${[...ids].join(", ")}`);
	return parseUserId([...ids][0]!);
}

const errorOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function orFailure<R>(read: () => R): R | { ok: false; error: string } {
	try {
		return read();
	} catch (err) {
		return { ok: false, error: errorOf(err) };
	}
}

// Calls to ask for, and how to read what came back.
export type SlackPlan<R> = { calls: SlackCall[]; read: (made: readonly ToolCall[]) => R };

export function collectPlan(range: SearchRange): SlackPlan<CollectResult> {
	const s = collectSearches(range);
	return {
		calls: [s.mentions, s.dms, s.mine],
		read: (made) =>
			orFailure(() => {
				const me = myIdIn([s.mentions, s.mine], made);
				const hits = (call: SlackCall) => readAll(call, made, (r) => parseSearchPage(r, me));
				const myMessages = hits(s.mine).map(({ channelId, ts, threadTs, text }) => ({ channelId, ts, threadTs, text }));
				return { ok: true, myUserId: me, hits: [...hits(s.mentions), ...hits(s.dms)], myMessages };
			}),
	};
}

export function channelsPlan(range: SearchRange): SlackPlan<ChannelsResult> {
	const broadcasts = broadcastsPlan(range);
	const inMyThreads = threadSearch(range);
	return {
		calls: [...broadcasts.calls, inMyThreads],
		read: (made) =>
			orFailure(() => {
				const found = broadcasts.read(made);
				if (!found.ok) return found;
				const me = myIdIn([inMyThreads], made);
				return { ok: true, myUserId: me, broadcasts: found.broadcasts, threadMessages: channelHits(inMyThreads, made) };
			}),
	};
}

export function broadcastsPlan(range: SearchRange): SlackPlan<BroadcastsResult> {
	const s = broadcastSearches(range);
	return {
		calls: [s.channel, s.here],
		read: (made) =>
			orFailure(() => ({ ok: true, broadcasts: [...channelHits(s.channel, made), ...channelHits(s.here, made)] })),
	};
}

// Channel results name no participants, so they read the same whoever I am.
const NOBODY = parseUserId("0");
const channelHits = (call: SlackCall, made: readonly ToolCall[]): SearchHit[] => readAll(call, made, (r) => parseSearchPage(r, NOBODY));

export function threadsPlan({ conversations, newOnly }: { conversations: ConversationRequest[]; newOnly: boolean }): SlackPlan<ThreadsResult> {
	const wanted = conversations.map((c) => ({ ...c, call: readCall(c, newOnly) }));
	const readOne = (w: (typeof wanted)[number], made: readonly ToolCall[]): ConversationRead => {
		// Slack returns a thread's parent even when it is older than `oldest`.
		const isNew = (m: SlackMessage) => !newOnly || compareTs(m.ts, w.oldest) > 0;
		return { channelId: w.channelId, threadTs: w.threadTs, messages: oldestFirst(readAll(w.call, made, parseReadPage)).filter(isNew) };
	};
	return {
		calls: wanted.map((w) => w.call),
		read: (made) => {
			const reads: ConversationRead[] = [];
			const errors: string[] = [];
			for (const w of wanted) {
				try {
					reads.push(readOne(w, made));
				} catch (err) {
					errors.push(errorOf(err));
				}
			}
			const failed = errors.length > 0 && (!newOnly || reads.length === 0);
			return failed ? { ok: false, error: errors.join("; ") } : { ok: true, conversations: reads };
		},
	};
}
