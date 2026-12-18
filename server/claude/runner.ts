// The only place that spawns claude -p.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ChannelId,
	ChannelKind,
	CollectResult,
	DraftResult,
	SendResult,
	SlackMessage,
	SlackTs,
	TicketId,
	UserId,
} from "../domain/types.ts";
import {
	COLLECT_JSON_SCHEMA,
	DRAFT_JSON_SCHEMA,
	SEND_JSON_SCHEMA,
	parseCollect,
	parseDraft,
	parseSend,
} from "./schemas.ts";

export type RecheckRequest = {
	ticketId: TicketId;
	channelId: ChannelId;
	channelKind: ChannelKind;
	threadTs: SlackTs | null;
	triggerTs: SlackTs;
};
export type CollectInput = { afterSec: number; beforeSec: number; rechecks: RecheckRequest[] };

export type DraftTicket = {
	ticketId: TicketId;
	channelName: string;
	channelKind: ChannelKind;
	authorName: string;
	triggerTs: SlackTs;
	context: SlackMessage[];
};
export type DraftInput = { myUserId: UserId; tickets: DraftTicket[] };

export type SendInput = {
	myUserId: UserId;
	channelId: ChannelId;
	threadTs: SlackTs | null;
	triggerTs: SlackTs;
	text: string;
};

export type Run<R> = { result: R; costUsd: number; durationMs: number };

export interface ClaudeRunner {
	collect(input: CollectInput): Promise<Run<CollectResult>>;
	draft(input: DraftInput): Promise<Run<DraftResult>>;
	send(input: SendInput): Promise<Run<SendResult>>;
}

const SLACK = "mcp__claude_ai_Slack__";
const READ_TOOLS = [`${SLACK}slack_search_public_and_private`, `${SLACK}slack_read_thread`, `${SLACK}slack_read_channel`];
const SEND_TOOLS = [`${SLACK}slack_read_thread`, `${SLACK}slack_read_channel`, `${SLACK}slack_send_message`];

export type ClaudeOutput =
	| { ok: true; structured: unknown; costUsd: number; durationMs: number }
	| { ok: false; error: string; costUsd: number; durationMs: number };

// stdout of `claude -p --output-format json` is an array of events ending in a "result" event.
export function parseClaudeOutput(stdout: string): ClaudeOutput {
	let events: unknown;
	try {
		events = JSON.parse(stdout);
	} catch {
		return { ok: false, error: `claude printed non-JSON output: ${stdout.slice(0, 300)}`, costUsd: 0, durationMs: 0 };
	}
	const list = Array.isArray(events) ? events : [events];
	const result = list.find((e): e is Record<string, unknown> => typeof e === "object" && e !== null && e.type === "result");
	if (!result) return { ok: false, error: "claude output has no result event", costUsd: 0, durationMs: 0 };
	const costUsd = typeof result.total_cost_usd === "number" ? result.total_cost_usd : 0;
	const durationMs = typeof result.duration_ms === "number" ? result.duration_ms : 0;
	if (result.is_error === true || result.structured_output === undefined) {
		const detail = typeof result.result === "string" ? result.result : String(result.subtype ?? "unknown");
		return { ok: false, error: `claude run failed: ${detail.slice(0, 500)}`, costUsd, durationMs };
	}
	return { ok: true, structured: result.structured_output, costUsd, durationMs };
}

export type RealRunnerOptions = {
	bin: string;
	cwd: string;
	promptsDir: string;
	models: { collect: string; draft: string; send: string };
	timeoutMs: number;
};

type Invocation = { prompt: string; model: string; schema: object; allowedTools: string[]; noMcp: boolean };

function spawnClaude(opts: RealRunnerOptions, inv: Invocation): Promise<ClaudeOutput> {
	// The prompt must come before --allowedTools, or the CLI reads it as a tool name.
	const args = ["-p", inv.prompt];
	if (inv.allowedTools.length > 0) args.push("--allowedTools", inv.allowedTools.join(","));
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
		const fail = (error: string) => resolve({ ok: false, error, costUsd: 0, durationMs: Date.now() - started });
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
	fail: (error: string) => R,
): Promise<Run<R>> {
	const out = await spawnClaude(opts, inv);
	return {
		result: out.ok ? parse(out.structured) : fail(out.error),
		costUsd: out.costUsd,
		durationMs: out.durationMs,
	};
}

const failed = (error: string) => ({ ok: false as const, error });
const json = (v: unknown) => JSON.stringify(v, null, 2);

export function createClaudeRunner(opts: RealRunnerOptions): ClaudeRunner {
	return {
		collect: (input) =>
			run(
				opts,
				{
					prompt: render(opts, "collect", { INPUT_JSON: json(input) }),
					model: opts.models.collect,
					schema: COLLECT_JSON_SCHEMA,
					allowedTools: READ_TOOLS,
					noMcp: false,
				},
				parseCollect,
				failed,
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
				failed,
			),
		send: (input) =>
			run(
				opts,
				{
					prompt: render(opts, "send", { INPUT_JSON: json(input) }),
					model: opts.models.send,
					schema: SEND_JSON_SCHEMA,
					allowedTools: SEND_TOOLS,
					noMcp: false,
				},
				parseSend,
				failed,
			),
	};
}
