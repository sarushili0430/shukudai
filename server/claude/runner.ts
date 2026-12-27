// The only place that spawns claude -p.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TicketId } from "../features/tickets/ticket.ts";
import { DENIED_BUILTINS, keepSeenUrls, sourcesUsed, type ToolCall } from "./research-tools.ts";
import type { ChannelId, ChannelKind, SlackMessage, SlackTs, UserId } from "../slack.ts";
import {
	CALLS_JSON_SCHEMA,
	CHECK_JSON_SCHEMA,
	DRAFT_JSON_SCHEMA,
	POST_JSON_SCHEMA,
	RESEARCH_JSON_SCHEMA,
	parseCheck,
	parseDraft,
	parsePost,
	parseProblem,
	parseResearch,
	type BroadcastsResult,
	type ChannelsResult,
	type CheckResult,
	type CollectResult,
	type ConversationRequest,
	type DraftResult,
	type PostResult,
	type ResearchResult,
	type ThreadsResult,
} from "./schemas.ts";
import { SLACK, broadcastsPlan, channelsPlan, collectPlan, threadsPlan, type SearchRange, type SlackPlan } from "./slack-calls.ts";

// newOnly reads just the messages after each `oldest`, and leaves out a conversation it cannot read.
type ThreadsInput = { conversations: ConversationRequest[]; newOnly: boolean };

type DraftTicket = {
	ticketId: TicketId;
	channelName: string;
	channelKind: ChannelKind;
	authorName: string;
	triggerTs: SlackTs;
	context: SlackMessage[];
};
type DraftInput = { myUserId: UserId; today: string; tickets: DraftTicket[] };

type ResearchInput = {
	question: string;
	channelName: string;
	channelKind: ChannelKind;
	authorName: string;
	triggerTs: SlackTs;
	myUserId: UserId;
	context: SlackMessage[];
	today: string;
};

type CheckInput = { myUserId: UserId; channelId: ChannelId; threadTs: SlackTs | null; triggerTs: SlackTs };

// The post run's whole input. Nothing read from Slack goes in it.
export type PostTarget = { channelId: ChannelId; threadTs: SlackTs | null; text: string };

// Token counts from the result event, kept to explain what a run cost.
export type Usage = { cacheWrite: number; cacheRead: number; input: number; output: number; turns: number };
export const NO_USAGE: Usage = { cacheWrite: 0, cacheRead: 0, input: 0, output: 0, turns: 0 };

export type Run<R> = { result: R; costUsd: number; durationMs: number; usage: Usage };

// Which model and which prompt wrote the drafts. The hash covers draft.md with style.md in it, without the input.
type DraftedBy = { model: string; promptHash: string };

export interface ClaudeRunner {
	// Three searches: mentions of me, my DMs and group DMs, and my own messages. Reads no conversation.
	collect(input: SearchRange): Promise<Run<CollectResult>>;
	// Three more searches, for channel messages that concern me without naming me: @channel, @here, and the
	// threads I have posted in.
	collectChannels(input: SearchRange): Promise<Run<ChannelsResult>>;
	// Only the @channel and @here searches, for catching up on days before the first sync.
	broadcasts(input: SearchRange): Promise<Run<BroadcastsResult>>;
	// Reads the conversations of new candidates, or what is new in those of live tickets.
	threads(input: ThreadsInput): Promise<Run<ThreadsResult>>;
	draft(input: DraftInput): Promise<Run<DraftResult> & { by: DraftedBy }>;
	research(input: ResearchInput): Promise<Run<ResearchResult>>;
	// Reads the reply conversation. Has no tool that writes.
	check(input: CheckInput): Promise<Run<CheckResult>>;
	// Posts the text. Has no tool that reads, and its input holds nothing read from Slack.
	post(input: PostTarget): Promise<Run<PostResult>>;
}

const SEARCH_TOOLS = [`${SLACK}slack_search_public_and_private`];
const READ_TOOLS = [`${SLACK}slack_read_thread`, `${SLACK}slack_read_channel`];
const POST_TOOLS = [`${SLACK}slack_send_message`];
const GATE = join(import.meta.dirname, "research-gate.ts");

type Measured = { costUsd: number; durationMs: number; usage: Usage };
type ClaudeOutput = ({ ok: true; structured: unknown } | { ok: false; error: string }) & Measured;

const count = (v: unknown) => (typeof v === "number" ? v : 0);

function usageOf(result: Record<string, unknown>): Usage {
	const u = (typeof result.usage === "object" && result.usage !== null ? result.usage : {}) as Record<string, unknown>;
	return {
		cacheWrite: count(u.cache_creation_input_tokens),
		cacheRead: count(u.cache_read_input_tokens),
		input: count(u.input_tokens),
		output: count(u.output_tokens),
		turns: count(result.num_turns),
	};
}

// stdout of `claude -p --output-format json` is an array of events ending in a "result" event.
export function parseClaudeOutput(stdout: string): ClaudeOutput {
	const unmeasured = { costUsd: 0, durationMs: 0, usage: NO_USAGE };
	let events: unknown;
	try {
		events = JSON.parse(stdout);
	} catch {
		return { ok: false, error: `claude printed non-JSON output: ${stdout.slice(0, 300)}`, ...unmeasured };
	}
	const list = Array.isArray(events) ? events : [events];
	const result = list.find((e): e is Record<string, unknown> => typeof e === "object" && e !== null && e.type === "result");
	if (!result) return { ok: false, error: "claude output has no result event", ...unmeasured };
	const measured = { costUsd: count(result.total_cost_usd), durationMs: count(result.duration_ms), usage: usageOf(result) };
	if (result.is_error === true || result.structured_output === undefined) {
		const detail = typeof result.result === "string" ? result.result : String(result.subtype ?? "unknown");
		return { ok: false, error: `claude run failed: ${detail.slice(0, 500)}`, ...measured };
	}
	return { ok: true, structured: result.structured_output, ...measured };
}

type RealRunnerOptions = {
	bin: string;
	cwd: string;
	promptsDir: string;
	// collect covers the search runs and the threads runs, send the check and post runs.
	models: { collect: string; draft: string; research: string; send: string };
	timeoutMs: number;
};

type Invocation = {
	prompt: string;
	model: string;
	schema: object;
	allowedTools: string[];
	disallowedTools?: string[];
	// --setting-sources "" still applies --settings.
	settings?: string;
	env?: Record<string, string>;
	noMcp: boolean;
};

type HookLogs = { allowedLog: string; callLog: string };

// PreToolUse decides which tools may run, PostToolUse records what they returned. It does not fire for a failed call.
const hookSettings = ({ allowedLog, callLog }: HookLogs, events: readonly ("PreToolUse" | "PostToolUse")[]) => {
	const command = [process.execPath, GATE, allowedLog, callLog].map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(" ");
	const hook = [{ matcher: "*", hooks: [{ type: "command", command }] }];
	return JSON.stringify({ hooks: Object.fromEntries(events.map((e) => [e, hook])) });
};

const readLines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);
const readCalls = (path: string) => readLines(path).map((line) => JSON.parse(line) as ToolCall);

async function withHookLogs<T>(use: (logs: HookLogs) => Promise<T>): Promise<T> {
	const dir = mkdtempSync(join(tmpdir(), "shukudai-calls-"));
	try {
		return await use({ allowedLog: join(dir, "allowed.log"), callLog: join(dir, "calls.log") });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function spawnClaude(opts: RealRunnerOptions, inv: Invocation): Promise<ClaudeOutput> {
	// The prompt must come before --allowedTools, or the CLI reads it as a tool name.
	const args = ["-p", inv.prompt];
	if (inv.allowedTools.length > 0) args.push("--allowedTools", inv.allowedTools.join(","));
	if (inv.disallowedTools?.length) args.push("--disallowedTools", inv.disallowedTools.join(","));
	if (inv.settings) args.push("--settings", inv.settings);
	// Draft gets no MCP servers at all, so Slack is absent rather than merely denied.
	if (inv.noMcp) args.push("--strict-mcp-config");
	args.push(
		"--disable-slash-commands",
		"--setting-sources",
		"",
		"--no-session-persistence",
		"--model",
		inv.model,
		"--output-format",
		"json",
		"--json-schema",
		JSON.stringify(inv.schema),
	);
	mkdirSync(opts.cwd, { recursive: true });
	const started = Date.now();
	return new Promise((resolve) => {
		const child = spawn(opts.bin, args, { cwd: opts.cwd, env: { ...process.env, ...inv.env }, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d: Buffer) => (stdout += d));
		child.stderr.on("data", (d: Buffer) => (stderr += d));
		const timer = setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs);
		const fail = (error: string) => resolve({ ok: false, error, costUsd: 0, durationMs: Date.now() - started, usage: NO_USAGE });
		child.on("error", (err) => {
			clearTimeout(timer);
			fail(`could not start claude: ${err.message}`);
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			if (signal) return fail(`claude killed by ${signal} after ${Date.now() - started}ms`);
			const out = parseClaudeOutput(stdout);
			if (!out.ok && code !== 0) return resolve({ ...out, error: `${out.error} (exit ${code}) ${stderr.slice(0, 300)}` });
			resolve(out);
		});
	});
}

function render(opts: RealRunnerOptions, name: string, vars: Record<string, string>): string {
	// Read on every run so prompt edits apply without a restart.
	return fill(readFileSync(join(opts.promptsDir, `${name}.md`), "utf8"), vars);
}

function fill(text: string, vars: Record<string, string>): string {
	for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{{${k}}}`, v);
	return text;
}

async function run<R>(
	opts: RealRunnerOptions,
	inv: Invocation,
	parse: (raw: unknown) => R,
): Promise<Run<R | { ok: false; error: string }>> {
	const out = await spawnClaude(opts, inv);
	return {
		result: out.ok ? parse(out.structured) : { ok: false, error: out.error },
		costUsd: out.costUsd,
		durationMs: out.durationMs,
		usage: out.usage,
	};
}

const json = (v: unknown) => JSON.stringify(v, null, 2);

// Claude Code replaces an MCP result over its limit (25k tokens by default) with an error, for the hook as well.
const RAISED_OUTPUT_LIMIT = { MAX_MCP_OUTPUT_TOKENS: "200000" };

// The model makes the plan's calls, and the hook's log of what Slack returned is the result.
function callSlack<R extends { ok: true } | { ok: false; error: string }>(
	opts: RealRunnerOptions,
	allowedTools: string[],
	plan: SlackPlan<R>,
): Promise<Run<R | { ok: false; error: string }>> {
	return withHookLogs(async (logs) => {
		const { costUsd, durationMs, usage, ...out } = await spawnClaude(opts, {
			prompt: render(opts, "slack", { INPUT_JSON: json({ calls: plan.calls }) }),
			model: opts.models.collect,
			schema: CALLS_JSON_SCHEMA,
			allowedTools,
			settings: hookSettings(logs, ["PostToolUse"]),
			env: RAISED_OUTPUT_LIMIT,
			noMcp: false,
		});
		const result = plan.read(readCalls(logs.callLog));
		const said = out.ok ? parseProblem(out.structured) : out.error;
		return { result: result.ok || !said ? result : { ok: false, error: `${result.error} (${said})` }, costUsd, durationMs, usage };
	});
}

export function createClaudeRunner(opts: RealRunnerOptions): ClaudeRunner {
	return {
		collect: (input) => callSlack(opts, SEARCH_TOOLS, collectPlan(input)),
		collectChannels: (input) => callSlack(opts, SEARCH_TOOLS, channelsPlan(input)),
		broadcasts: (input) => callSlack(opts, SEARCH_TOOLS, broadcastsPlan(input)),
		threads: (input) => callSlack(opts, READ_TOOLS, threadsPlan(input)),
		draft: async (input) => {
			const template = render(opts, "draft", { STYLE: readFileSync(join(opts.promptsDir, "style.md"), "utf8") });
			const model = opts.models.draft;
			const out = await run(
				opts,
				{
					prompt: fill(template, { INPUT_JSON: json(input) }),
					model,
					schema: DRAFT_JSON_SCHEMA,
					allowedTools: [],
					noMcp: true,
				},
				parseDraft,
			);
			return { ...out, by: { model, promptHash: createHash("sha256").update(template).digest("hex").slice(0, 12) } };
		},
		research: (input) =>
			withHookLogs(async (logs) => {
				const out = await run(
					opts,
					{
						prompt: render(opts, "research", { INPUT_JSON: json(input) }),
						model: opts.models.research,
						schema: RESEARCH_JSON_SCHEMA,
						allowedTools: [],
						disallowedTools: DENIED_BUILTINS,
						settings: hookSettings(logs, ["PreToolUse", "PostToolUse"]),
						noMcp: false,
					},
					parseResearch,
				);
				const { result } = out;
				if (!result.ok) return { ...out, result };
				const searched = sourcesUsed(readLines(logs.allowedLog));
				const docs = keepSeenUrls(result.docs, readCalls(logs.callLog), input.context.map((m) => m.text));
				return { ...out, result: { ...result, docs, searched } };
			}),
		check: (input) =>
			run(
				opts,
				{
					prompt: render(opts, "check", { INPUT_JSON: json(input) }),
					model: opts.models.send,
					schema: CHECK_JSON_SCHEMA,
					allowedTools: READ_TOOLS,
					noMcp: false,
				},
				parseCheck,
			),
		post: (input) =>
			run(
				opts,
				{
					prompt: render(opts, "post", { INPUT_JSON: json(input) }),
					model: opts.models.send,
					schema: POST_JSON_SCHEMA,
					allowedTools: POST_TOOLS,
					noMcp: false,
				},
				parsePost,
			),
	};
}
