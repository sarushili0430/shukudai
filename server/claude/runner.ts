// The only place that spawns claude -p.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TicketId } from "../features/tickets/ticket.ts";
import { DENIED_BUILTINS, keepSeenUrls, sourcesUsed, type ToolCall } from "./research-tools.ts";
import type { ChannelId, ChannelKind, SlackMessage, SlackTs, UserId } from "../slack.ts";
import {
	CHANNELS_JSON_SCHEMA,
	CHECK_JSON_SCHEMA,
	COLLECT_JSON_SCHEMA,
	DRAFT_JSON_SCHEMA,
	POST_JSON_SCHEMA,
	RESEARCH_JSON_SCHEMA,
	THREADS_JSON_SCHEMA,
	parseChannels,
	parseCheck,
	parseCollect,
	parseDraft,
	parsePost,
	parseResearch,
	parseThreads,
	type ChannelsResult,
	type CheckResult,
	type CollectResult,
	type ConversationRequest,
	type DraftResult,
	type PostResult,
	type ResearchResult,
	type ThreadsResult,
} from "./schemas.ts";

type CollectInput = { afterSec: number; beforeSec: number };
// The @channel and @here searches start at broadcastsAfterSec, the one for my threads at afterSec.
type ChannelsInput = CollectInput & { broadcastsAfterSec: number };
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

export interface ClaudeRunner {
	// Three searches: mentions of me, my DMs and group DMs, and my own messages. Reads no conversation.
	collect(input: CollectInput): Promise<Run<CollectResult>>;
	// Three more searches, for channel messages that concern me without naming me: @channel, @here, and the
	// threads I have posted in. Apart from collect so that neither run has too much to copy out.
	collectChannels(input: ChannelsInput): Promise<Run<ChannelsResult>>;
	// Reads the conversations of new candidates, or what is new in those of live tickets.
	threads(input: ThreadsInput): Promise<Run<ThreadsResult>>;
	draft(input: DraftInput): Promise<Run<DraftResult>>;
	research(input: ResearchInput): Promise<Run<ResearchResult>>;
	// Reads the reply conversation. Has no tool that writes.
	check(input: CheckInput): Promise<Run<CheckResult>>;
	// Posts the text. Has no tool that reads, and its input holds nothing read from Slack.
	post(input: PostTarget): Promise<Run<PostResult>>;
}

const SLACK = "mcp__claude_ai_Slack__";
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
	// collect covers both search runs and the threads runs, send the check and post runs.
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
	noMcp: boolean;
};

const gateSettings = (allowedLog: string, callLog: string) => {
	const command = [process.execPath, GATE, allowedLog, callLog].map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(" ");
	const hook = [{ matcher: "*", hooks: [{ type: "command", command }] }];
	return JSON.stringify({ hooks: { PreToolUse: hook, PostToolUse: hook } });
};

const readLines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);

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
		const child = spawn(opts.bin, args, { cwd: opts.cwd, stdio: ["ignore", "pipe", "pipe"] });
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
	let text = readFileSync(join(opts.promptsDir, `${name}.md`), "utf8");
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

export function createClaudeRunner(opts: RealRunnerOptions): ClaudeRunner {
	const search = (prompt: string, schema: object, input: CollectInput): Invocation => ({
		prompt: render(opts, prompt, {
			HIT: readFileSync(join(opts.promptsDir, "hit.md"), "utf8").trim(),
			INPUT_JSON: json(input),
		}),
		model: opts.models.collect,
		schema,
		allowedTools: SEARCH_TOOLS,
		noMcp: false,
	});
	return {
		collect: (input) => run(opts, search("collect", COLLECT_JSON_SCHEMA, input), parseCollect),
		collectChannels: (input) => run(opts, search("collect-channels", CHANNELS_JSON_SCHEMA, input), parseChannels),
		threads: (input) =>
			run(
				opts,
				{
					prompt: render(opts, "threads", { INPUT_JSON: json(input) }),
					model: opts.models.collect,
					schema: THREADS_JSON_SCHEMA,
					allowedTools: READ_TOOLS,
					noMcp: false,
				},
				parseThreads,
			),
		draft: (input) =>
			run(
				opts,
				{
					prompt: render(opts, "draft", {
						STYLE: readFileSync(join(opts.promptsDir, "style.md"), "utf8"),
						INPUT_JSON: json(input),
					}),
					model: opts.models.draft,
					schema: DRAFT_JSON_SCHEMA,
					allowedTools: [],
					noMcp: true,
				},
				parseDraft,
			),
		research: async (input) => {
			const dir = mkdtempSync(join(tmpdir(), "shukudai-research-"));
			const allowedLog = join(dir, "allowed.log");
			const callLog = join(dir, "calls.log");
			try {
				const out = await run(
					opts,
					{
						prompt: render(opts, "research", { INPUT_JSON: json(input) }),
						model: opts.models.research,
						schema: RESEARCH_JSON_SCHEMA,
						allowedTools: [],
						disallowedTools: DENIED_BUILTINS,
						settings: gateSettings(allowedLog, callLog),
						noMcp: false,
					},
					parseResearch,
				);
				const { result } = out;
				if (!result.ok) return { ...out, result };
				const searched = sourcesUsed(readLines(allowedLog));
				const calls = readLines(callLog).map((line) => JSON.parse(line) as ToolCall);
				return { ...out, result: { ...result, docs: keepSeenUrls(result.docs, calls, input.context.map((m) => m.text)), searched } };
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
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
