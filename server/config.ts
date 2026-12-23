import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { createFakeRunner } from "./claude/fake.ts";
import { demoSlack } from "./claude/fixtures.ts";
import { createClaudeRunner, type ClaudeRunner } from "./claude/runner.ts";
import { canConnect } from "./online.ts";

const REPO = resolve(import.meta.dirname, "..");

const envSchema = z.object({
	SHUKUDAI_CLAUDE: z.enum(["real", "fake"]).default("real"),
	SHUKUDAI_PORT: z.coerce.number().int().min(1).max(65535).default(4870),
	SHUKUDAI_HOME: z.string().default(join(homedir(), ".shukudai")),
	SHUKUDAI_DB: z.string().optional(),
	SHUKUDAI_MODEL: z.string().default("sonnet"),
	SHUKUDAI_MODEL_COLLECT: z.string().default("haiku"),
	SHUKUDAI_MODEL_DRAFT: z.string().optional(),
	SHUKUDAI_MODEL_SEND: z.string().optional(),
	SHUKUDAI_MODEL_RESEARCH: z.string().optional(),
	SHUKUDAI_RESEARCH_PER_SYNC: z.coerce.number().int().min(0).default(3),
	SHUKUDAI_INTERVAL_MIN: z.coerce.number().positive().default(10),
	SHUKUDAI_CLAUDE_BIN: z.string().default(join(homedir(), ".local", "bin", "claude")),
	SHUKUDAI_CLAUDE_TIMEOUT_MIN: z.coerce.number().positive().default(10),
	// How long an unfinished sync run blocks the next one while its process still lives.
	SHUKUDAI_SYNC_TIMEOUT_MIN: z.coerce.number().positive().default(60),
	SHUKUDAI_FAKE_FAIL_COLLECT_AFTER: z.coerce.number().int().min(0).optional(),
	// Set by 宿題.app, which holds the other end of stdin.
	SHUKUDAI_EXIT_WITH_STDIN: z.enum(["0", "1"]).default("0"),
});

export function loadConfig(env: NodeJS.ProcessEnv) {
	const e = envSchema.parse(env);
	const fake = e.SHUKUDAI_CLAUDE === "fake";
	return {
		fake,
		port: e.SHUKUDAI_PORT,
		// The fake never shares a database with real tickets.
		dbPath: e.SHUKUDAI_DB ?? (fake ? ":memory:" : join(e.SHUKUDAI_HOME, "shukudai.db")),
		intervalMs: e.SHUKUDAI_INTERVAL_MIN * 60_000,
		syncTimeoutMs: e.SHUKUDAI_SYNC_TIMEOUT_MIN * 60_000,
		researchPerSync: e.SHUKUDAI_RESEARCH_PER_SYNC,
		staticRoot: join(REPO, "web", "dist"),
		claude: {
			bin: e.SHUKUDAI_CLAUDE_BIN,
			// An empty directory, so no project CLAUDE.md or settings load into the run.
			cwd: join(e.SHUKUDAI_HOME, "claude-cwd"),
			promptsDir: join(REPO, "prompts"),
			models: {
				collect: e.SHUKUDAI_MODEL_COLLECT,
				draft: e.SHUKUDAI_MODEL_DRAFT ?? e.SHUKUDAI_MODEL,
				research: e.SHUKUDAI_MODEL_RESEARCH ?? e.SHUKUDAI_MODEL,
				send: e.SHUKUDAI_MODEL_SEND ?? e.SHUKUDAI_MODEL,
			},
			timeoutMs: e.SHUKUDAI_CLAUDE_TIMEOUT_MIN * 60_000,
		},
		fakeFailCollectAfter: e.SHUKUDAI_FAKE_FAIL_COLLECT_AFTER ?? null,
		exitWithStdin: e.SHUKUDAI_EXIT_WITH_STDIN === "1",
	};
}
type Config = ReturnType<typeof loadConfig>;

export function createRunner(config: Config): ClaudeRunner {
	if (!config.fake) return createClaudeRunner(config.claude);
	return createFakeRunner(demoSlack(Date.now()), { sendDelayMs: 1500, failCollectAfter: config.fakeFailCollectAfter });
}

// Probes the host claude -p needs: without it a sync can only fail.
export function createOnlineCheck(config: Config): () => Promise<boolean> {
	if (config.fake) return async () => true;
	return () => canConnect("api.anthropic.com", 443, 5_000);
}
