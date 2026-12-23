import type { ResearchDoc, ResearchSource } from "../features/tickets/ticket.ts";

type SourceEntry = {
	id: ResearchSource;
	server: RegExp;
	sites: readonly string[];
};

const SOURCES = [
	{ id: "slack", server: /^claude_ai_Slack$/, sites: ["slack.com"] },
	{ id: "drive", server: /^claude_ai_Google_Drive$/, sites: ["drive.google.com", "docs.google.com"] },
	{ id: "gmail", server: /^claude_ai_Gmail$/, sites: ["mail.google.com"] },
	{ id: "calendar", server: /^claude_ai_Google_Calendar$/, sites: ["calendar.google.com", "www.google.com/calendar"] },
	{ id: "github", server: /github/i, sites: ["github.com"] },
	{ id: "notion", server: /notion/i, sites: ["notion.so", "notion.site", "notion.com"] },
] as const satisfies readonly SourceEntry[];

export const RESEARCH_SOURCE_IDS = SOURCES.map((s) => s.id);

const READ_WORDS = new Set(["search", "read", "get", "list", "fetch", "view", "download", "find"]);
const WRITE_WORDS = new Set([
	"acknowledge", "add", "append", "apply", "approve", "archive", "assign", "cancel", "change", "clear", "close",
	"comment", "copy", "create", "delete", "deploy", "disable", "dismiss", "dispatch", "draft", "duplicate", "edit",
	"enable", "execute", "export", "fork", "forward", "import", "insert", "install", "invite", "label", "lock", "manage",
	"mark", "merge", "modify", "move", "mute", "patch", "pin", "post", "publish", "push", "put", "react", "remove",
	"rename", "reopen", "replace", "reply", "request", "rerun", "reset", "resolve", "respond", "revoke", "run", "save",
	"schedule", "send", "set", "share", "star", "store", "submit", "subscribe", "sync", "transfer", "trash", "trigger",
	"unpin", "unstar", "unsubscribe", "update", "upload", "upsert", "write",
]);
const CONJUNCTIONS = new Set(["and", "or"]);

export function nameLooksReadOnly(tool: string): boolean {
	const words = tool
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/pull[^a-z0-9]?requests?/g, "pr")
		.replace(/public[^a-z0-9]?and[^a-z0-9]?private/g, "all")
		.split(/[^a-z0-9]+/);
	return words.some((w) => READ_WORDS.has(w)) && !words.some((w) => WRITE_WORDS.has(w) || CONJUNCTIONS.has(w));
}

export const DENIED_BUILTINS = ["Bash", "WebFetch", "WebSearch", "Write", "Edit", "NotebookEdit"];
// The only built-in tools a research run with --json-schema calls (measured 2026-12-20).
const PASSED_BUILTINS = ["ToolSearch", "StructuredOutput"];

type GateDecision = { allow: true; source: ResearchSource } | { allow: false; reason: string } | null;

export function gate(name: string): GateDecision {
	const [prefix, server, ...rest] = name.split("__");
	if (prefix !== "mcp") {
		return PASSED_BUILTINS.includes(name) ? null : { allow: false, reason: `${name} is not available while researching` };
	}
	const tool = rest.join("__");
	const source = server && tool ? SOURCES.find((s) => s.server.test(server)) : undefined;
	if (!source) return { allow: false, reason: "this connector is not a research source" };
	if (!nameLooksReadOnly(tool)) return { allow: false, reason: "research may only read" };
	return { allow: true, source: source.id };
}

export function sourcesUsed(allowedTools: readonly string[]): ResearchSource[] {
	const used = new Set(allowedTools.map((t) => gate(t)).flatMap((d) => (d?.allow ? [d.source] : [])));
	return SOURCES.map((s) => s.id).filter((id) => used.has(id));
}

export function sourceOfUrl(url: string): ResearchSource | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return null;
	const host = parsed.hostname.replace(/\.$/, "");
	const page = `${host}${parsed.pathname}`;
	const onSite = (site: string) =>
		site.includes("/") ? page.startsWith(site) : host === site || host.endsWith(`.${site}`);
	return SOURCES.find((s) => s.sites.some(onSite))?.id ?? null;
}

// A claude.ai connector's tool_response holds its result as JSON-encoded text (measured 2026-12-20).
const stripEscapes = (text: string) =>
	text.replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).replaceAll("\\", "");

const DRIVE_OPEN = /^https:\/\/drive\.google\.com\/open\?id=([\w-]+)$/;

export type ToolCall = { tool: string; input: unknown; response: unknown };

const flatten = (value: unknown) => stripEscapes(JSON.stringify(value));

const slackTokens = (text: string) => text.split(/[\s<>|]+/).map((t) => t.replaceAll("&amp;", "&"));

export function keepSeenUrls(
	docs: readonly ResearchDoc[],
	calls: readonly Omit<ToolCall, "tool">[],
	context: readonly string[],
): ResearchDoc[] {
	const texts = calls.map((c) => ({ input: flatten(c.input), response: flatten(c.response) }));
	const returned = (needle: string) => texts.some((t) => t.response.includes(needle) && !t.input.includes(needle));
	const inContext = new Set(context.flatMap(slackTokens));
	const wasSeen = (url: string) => {
		const driveId = DRIVE_OPEN.exec(url)?.[1];
		return inContext.has(url) || returned(stripEscapes(url)) || (driveId !== undefined && returned(driveId));
	};
	return docs.map((d) => {
		const fromUrl = d.url !== null && wasSeen(d.url) ? sourceOfUrl(d.url) : null;
		return { ...d, url: fromUrl ? d.url : null, source: fromUrl ?? d.source };
	});
}
