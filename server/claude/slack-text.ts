// Reads the text the Slack connector's tools return (format measured 2026-12-23). Slack puts "> " before every line
// someone typed, so a line without it is always Slack's own. Anything unexpected throws: a format change has to fail
// the run, never read as zero messages.
import {
	compareTs,
	parseChannelId,
	parseSlackTs,
	parseUserId,
	type ChannelKind,
	type SlackMessage,
	type UserId,
} from "../slack.ts";
import type { SearchHit } from "./schemas.ts";

export type Page<T> = { items: T[]; next: string | null };

function toolText(response: unknown): string {
	if (typeof response === "string") return response;
	if (!Array.isArray(response)) return JSON.stringify(response);
	return response.map((block: { text?: unknown }) => (typeof block?.text === "string" ? block.text : "")).join("");
}

function pageOf(response: unknown, key: "results" | "messages"): { text: string; next: string | null } {
	const raw = toolText(response);
	let body: Record<string, unknown> | null;
	try {
		body = JSON.parse(raw) as Record<string, unknown> | null;
	} catch {
		throw new Error(`Slack tool output is not JSON: ${raw.slice(0, 100)}`);
	}
	const text = body?.[key];
	const pagination = body?.pagination_info;
	if (typeof text !== "string" || typeof pagination !== "string") throw new Error(`Slack tool output has no ${key} or pagination_info`);
	const next = /cursor:? `([^`]+)`/.exec(pagination)?.[1] ?? null;
	if (next === null && !/no more/i.test(pagination)) throw new Error(`cannot tell whether a page follows: ${pagination.slice(0, 100)}`);
	return { text, next };
}

const unquote = (line: string) => line.replace(/^> ?/, "");

function must(re: RegExp, lines: readonly string[], what: string): RegExpExecArray {
	for (const line of lines) {
		const m = re.exec(line);
		if (m) return m;
	}
	throw new Error(`a Slack search result has no readable ${what} line`);
}

function toHit(header: readonly string[], text: string, me: UserId): SearchHit {
	const [, place, name, channelId] = must(/^Channel: (#(.+)|DM|Group DM) \(ID: ([A-Z0-9]+)\)\s*$/, header, "Channel");
	const [, userName, userId, bot] = must(/^From: (.*?)(?: <[^<>]*>)? \(ID: ([A-Z0-9]+)\)\s*(\[BOT\])?\s*$/, header, "From");
	const [, ts] = must(/^Message_ts: (\d+\.\d+)\s*$/, header, "Message_ts");
	const [, permalink] = must(/^Permalink: \[link\]\((\S+)\)\s*$/, header, "Permalink");
	const threadTs = new URL(permalink!).searchParams.get("thread_ts");
	const channelKind: ChannelKind = place === "DM" ? "dm" : place === "Group DM" ? "group_dm" : "channel";
	return {
		channelId: parseChannelId(channelId!),
		channelName: channelKind === "channel" ? name! : othersIn(header, me),
		channelKind,
		ts: parseSlackTs(ts!),
		threadTs: threadTs === null ? null : parseSlackTs(threadTs),
		permalink: permalink!,
		userId: parseUserId(userId!),
		userName: userName!,
		text,
		isBot: bot !== undefined,
	};
}

// I am in every DM the search returns, so one without me means the model searched with a wrong id.
function othersIn(header: readonly string[], me: UserId): string {
	const [, list] = must(/^Participants: (.+)$/, header, "Participants");
	const people = [...list!.matchAll(/(.*?) \(ID: ([A-Z0-9]+)\)(?:, |\s*$)/g)].map(([, name, id]) => ({ name: name!, id }));
	if (!people.some((p) => p.id === me)) throw new Error(`a DM search result without ${me} in it`);
	const others = people.filter((p) => p.id !== me);
	return (others.length > 0 ? others : people).map((p) => p.name).join(", ");
}

export function parseSearchPage(response: unknown, me: UserId): Page<SearchHit> {
	const { text, next } = pageOf(response, "results");
	const lines = text.split("\n");
	const results: { header: string[]; typed: string[]; inText: boolean }[] = [];
	for (const line of lines) {
		const current = results.at(-1);
		if (/^### Result \d+ of \d+\s*$/.test(line)) results.push({ header: [], typed: [], inText: false });
		else if (!current) continue;
		else if (/^Text:\s*$/.test(line)) current.inText = true;
		else if (!current.inText) current.header.push(line);
		else if (line.startsWith(">")) current.typed.push(unquote(line));
	}
	const announced = lines.map((l) => /^## Messages \((\d+) results?\)\s*$/.exec(l)?.[1]).find((n) => n !== undefined);
	const expected = announced !== undefined ? Number(announced) : lines.some((l) => l.startsWith("No results found")) ? 0 : null;
	if (expected !== results.length) throw new Error(`Slack announced ${expected ?? "an unknown number of"} search results, ${results.length} were readable`);
	return { items: results.map((r) => toHit(r.header, r.typed.join("\n"), me)), next };
}

const AUTHOR = /^(?:=== Message from|From:) (.*?)(?: <([^<>]*)>)? \(([A-Z0-9]+)\)(?: at .*===)?\s*$/;

// Slack adds these below the typed lines, also behind "> ". Only the ones that say nothing about the message go.
const FOOTER = /^(Thread: \d+ repl(y|ies) \(latest: .+\)|Reactions: .+ \(\d+\)|Files: .+ \(ID: .+\))$/;

function withoutFooter(typed: readonly string[]): string {
	let end = typed.length;
	while (end > 0 && FOOTER.test(typed[end - 1]!)) end--;
	return [...typed.slice(0, end), ...typed.slice(end).filter((l) => l.startsWith("Files: "))].join("\n");
}

// One page of slack_read_thread or slack_read_channel. Every page of a thread repeats its parent.
export function parseReadPage(response: unknown): Page<SlackMessage> {
	const { text, next } = pageOf(response, "messages");
	const read: { message: Omit<SlackMessage, "text">; typed: string[] }[] = [];
	let author: Omit<SlackMessage, "text" | "ts"> | null = null;
	let open = false;
	let announced: number | null = null;
	let unknown = 0;
	for (const line of text.split("\n")) {
		if (line.startsWith(">")) {
			if (!open) throw new Error("Slack returned message text without a readable author and ts");
			read.at(-1)!.typed.push(unquote(line));
			continue;
		}
		if (line.trim() === "" || line.startsWith("Time: ")) continue;
		const ts = /^Message TS: (\d+\.\d+)\s*$/.exec(line)?.[1];
		if (ts !== undefined) {
			if (!author) throw new Error("Slack returned a message without a readable author");
			read.push({ message: { ts: parseSlackTs(ts), ...author }, typed: [] });
			author = null;
			open = true;
			continue;
		}
		open = false;
		const from = AUTHOR.exec(line);
		const replies = /^=== THREAD REPLIES \((\d+) of \d+ repl/.exec(line)?.[1];
		if (from) {
			const [, userName, email, id] = from;
			const isBot = id!.startsWith("B") || email?.endsWith("@slack-bots.com") === true;
			author = { userId: parseUserId(id!), userName: userName!, isBot };
		} else if (replies !== undefined) announced = read.length + Number(replies);
		else if (!line.startsWith("Channel: ")) unknown++;
	}
	if (author) throw new Error("Slack returned an author without a message");
	if (announced !== null && announced !== read.length) throw new Error(`Slack announced ${announced} thread messages, ${read.length} were readable`);
	if (read.length === 0 && unknown > 0) throw new Error("Slack returned a conversation in an unknown format");
	return { items: read.map((r) => ({ ...r.message, text: withoutFooter(r.typed) })), next };
}

export function oldestFirst(messages: readonly SlackMessage[]): SlackMessage[] {
	const byTs = new Map(messages.map((m) => [m.ts, m]));
	return [...byTs.values()].sort((a, b) => compareTs(a.ts, b.ts));
}
