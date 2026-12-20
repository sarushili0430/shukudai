import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gate, keepSeenUrls, nameLooksReadOnly, sourceOfUrl, sourcesUsed } from "./research-tools.ts";
import type { ResearchSource } from "../features/tickets/ticket.ts";
import { parseResearch } from "./schemas.ts";

const SLACK_READ = [
	"slack_get_reactions",
	"slack_list_channel_members",
	"slack_list_user_channels",
	"slack_read_canvas",
	"slack_read_channel",
	"slack_read_file",
	"slack_read_list",
	"slack_read_list_comments",
	"slack_read_thread",
	"slack_read_user_profile",
	"slack_search_channels",
	"slack_search_emojis",
	"slack_search_public",
	"slack_search_public_and_private",
	"slack_search_users",
];
const SLACK_WRITE = [
	"slack_add_list_comment",
	"slack_add_list_record",
	"slack_add_reaction",
	"slack_complete_file_upload",
	"slack_create_canvas",
	"slack_create_conversation",
	"slack_create_list",
	"slack_get_file_upload_url",
	"slack_schedule_message",
	"slack_send_message",
	"slack_send_message_draft",
	"slack_update_canvas",
	"slack_update_list",
	"slack_update_list_comment",
	"slack_update_list_record",
];
const DRIVE_READ = [
	"download_file_content",
	"get_file_metadata",
	"get_file_permissions",
	"get_shared_drive_metadata",
	"list_file_revisions",
	"list_recent_files",
	"list_shared_drives",
	"read_file_content",
	"search_files",
];
const DRIVE_WRITE = ["copy_file", "create_file", "request_access", "share_file", "trash_file", "update_file"];

const GITHUB_READ = ["get_file_contents", "search_code", "search_issues", "list_commits", "issue_read", "pull_request_read"];
const GITHUB_WRITE = [
	"request_copilot_review",
	"create_pull_request",
	"update_pull_request",
	"create_or_update_file",
	"push_files",
	"merge_pull_request",
	"add_issue_comment",
	"issue_write",
	"mark_all_notifications_read",
	"run_workflow",
	"fork_repository",
	"star_repository",
	"manage_notification_subscription",
];
const CAMEL_READ = ["searchCode", "getPullRequest"];
const CAMEL_WRITE = ["createIssue", "mergePullRequest", "readHTMLSendReport"];
const COMPOUND = ["fetch_and_save", "get_or_insert_row", "read_and_frobnicate"];
const WRITE_VERBS = [
	"save_search_results",
	"insert_list_item",
	"upsert_search_index",
	"get_presigned_put_url",
	"patch_view",
	"append_list_item",
	"find_replace_text",
	"revoke_read_access",
	"acknowledge_list_alerts",
	"modify_view",
	"change_view_settings",
	"clear_search_history",
	"reset_view",
	"store_fetch_result",
];
const NOTION_READ = ["notion-search", "notion-fetch", "notion-get-comments", "notion-get-users"];
const NOTION_WRITE = ["notion-create-pages", "notion-update-page", "notion-move-pages", "notion-duplicate-page", "notion-create-comment"];

describe("nameLooksReadOnly", () => {
	it.each([...SLACK_READ, ...DRIVE_READ, ...GITHUB_READ, ...NOTION_READ, ...CAMEL_READ])("lets research read with %s", (tool) => {
		expect(nameLooksReadOnly(tool)).toBe(true);
	});

	it.each([...SLACK_WRITE, ...DRIVE_WRITE, ...GITHUB_WRITE, ...NOTION_WRITE, ...CAMEL_WRITE, ...COMPOUND, ...WRITE_VERBS])(
		"keeps %s from research",
		(tool) => {
			expect(nameLooksReadOnly(tool)).toBe(false);
		},
	);
});

describe("gate", () => {
	const mcp = (server: string, tools: string[]) => tools.map((t) => `mcp__${server}__${t}`);

	it("lets through only the read tools of the research sources", () => {
		const allowed = [...mcp("claude_ai_Slack", SLACK_READ), ...mcp("claude_ai_Google_Drive", DRIVE_READ)];
		const denied = [
			...mcp("claude_ai_Slack", SLACK_WRITE),
			...mcp("claude_ai_Google_Drive", DRIVE_WRITE),
			...mcp("claude_ai_Revenuecat", ["list-projects"]),
			...mcp("claude_ai_Cloudflare_Developer_Platform", ["d1_databases_list"]),
			"mcp__claude_ai_Slack",
			"Bash",
			"WebFetch",
			"WebSearch",
			"Write",
			"Read",
			"Glob",
			"Task",
			"ListMcpResourcesTool",
			"",
		];
		for (const t of allowed) expect(gate(t), t).toMatchObject({ allow: true });
		for (const t of denied) expect(gate(t), t).toMatchObject({ allow: false });
	});

	it("leaves only ToolSearch and StructuredOutput to Claude Code's own rules", () => {
		expect(gate("ToolSearch")).toBeNull();
		expect(gate("StructuredOutput")).toBeNull();
	});

	it("picks up GitHub and Notion whatever the connector is named", () => {
		expect(gate("mcp__claude_ai_Notion__notion-search")).toEqual({ allow: true, source: "notion" });
		expect(gate("mcp__github__search_code")).toEqual({ allow: true, source: "github" });
		expect(gate("mcp__claude_ai_GitHub__push_files")).toMatchObject({ allow: false });
	});

	it("names the sources a run used, in registry order", () => {
		expect(sourcesUsed(["mcp__claude_ai_Google_Drive__search_files", "mcp__claude_ai_Slack__slack_read_thread"])).toEqual([
			"slack",
			"drive",
		]);
	});
});

describe("research-gate.ts", () => {
	const hook = (event: string, toolName: string, dir: string, toolResponse: unknown = null, toolInput: unknown = {}) => {
		const out = spawnSync(process.execPath, [join(import.meta.dirname, "research-gate.ts"), join(dir, "allowed.log"), join(dir, "calls.log")], {
			input: JSON.stringify({ hook_event_name: event, tool_name: toolName, tool_input: toolInput, tool_response: toolResponse }),
			encoding: "utf8",
		});
		expect(out.status).toBe(0);
		return out.stdout === "" ? null : (JSON.parse(out.stdout) as { hookSpecificOutput: { permissionDecision: string } });
	};
	const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

	it("answers claude -p in the PreToolUse format and logs what it allowed", () => {
		const dir = mkdtempSync(join(tmpdir(), "gate-test-"));
		try {
			expect(hook("PreToolUse", "mcp__claude_ai_Slack__slack_read_thread", dir)?.hookSpecificOutput).toMatchObject({
				hookEventName: "PreToolUse",
				permissionDecision: "allow",
			});
			expect(hook("PreToolUse", "mcp__claude_ai_Slack__slack_send_message", dir)?.hookSpecificOutput.permissionDecision).toBe("deny");
			expect(hook("PreToolUse", "Bash", dir)?.hookSpecificOutput.permissionDecision).toBe("deny");
			expect(hook("PreToolUse", "ToolSearch", dir)).toBeNull();
			expect(read(join(dir, "allowed.log"))).toBe("mcp__claude_ai_Slack__slack_read_thread\n");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("keeps each allowed call's input and response, and nothing from Claude Code's own tools", () => {
		const dir = mkdtempSync(join(tmpdir(), "gate-test-"));
		try {
			const input = { channel_id: "C1", message_ts: "1.2" };
			const slack = [{ type: "text", text: JSON.stringify({ permalink: "https://acme.slack.com/archives/C1/p1" }) }];
			expect(hook("PostToolUse", "mcp__claude_ai_Slack__slack_read_thread", dir, slack, input)).toBeNull();
			expect(hook("PostToolUse", "StructuredOutput", dir, "https://docs.google.com/forms/d/x/formResponse")).toBeNull();
			expect(read(join(dir, "calls.log"))).toBe(`${JSON.stringify({ input, response: slack })}\n`);
			expect(read(join(dir, "allowed.log"))).toBe("");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("sourceOfUrl", () => {
	it.each([
		["https://acme.slack.com/archives/C1/p1", "slack"],
		["https://docs.google.com/document/d/x/edit", "drive"],
		["https://github.com/acme/app/pull/1", "github"],
		["https://www.notion.so/acme/page", "notion"],
		["https://calendar.google.com/calendar/event?eid=x", "calendar"],
		["https://www.google.com/calendar/event?eid=x", "calendar"],
		["https://www.google.com/search?q=calendar", null],
		["https://www.google.com.evil.example/calendar", null],
		["https://evil.example/?q=docs.google.com", null],
		["https://docs.google.com.evil.example/x", null],
		["javascript:alert(1)", null],
		["https://user:pw@github.com/x", null],
		["not a url", null],
	])("%s is %s", (url, source) => {
		expect(sourceOfUrl(url)).toBe(source);
	});
});

describe("parseResearch", () => {
	const wire = {
		ok: true,
		error: null,
		findings: " 15% で仮決定 ",
		docs: [
			{ title: " 議事録 ", url: " https://docs.google.com/document/d/x/edit ", source: "slack", note: " 仮決定 " },
			{ title: "スレッド", url: "", source: "slack", note: "" },
			{ title: "  ", url: null, source: null, note: "" },
		],
		openQuestions: ["正式決定してよいか", " "],
	};

	it("trims the model's answer and drops empty entries, leaving urls to the runner", () => {
		expect(parseResearch(wire)).toEqual({
			ok: true,
			findings: "15% で仮決定",
			docs: [
				{ title: "議事録", url: "https://docs.google.com/document/d/x/edit", source: "slack", note: "仮決定" },
				{ title: "スレッド", url: null, source: "slack", note: "" },
			],
			openQuestions: ["正式決定してよいか"],
		});
	});

	it("reports a failed run", () => {
		expect(parseResearch({ ...wire, ok: false, error: "no access", docs: [] })).toEqual({ ok: false, error: "no access" });
	});
});

describe("keepSeenUrls", () => {
	const doc = (url: string | null, source: ResearchSource | null = null) => ({ title: "t", url, source, note: "" });
	const kept = (url: string, response: unknown, input: unknown = {}) => keepSeenUrls([doc(url, "gmail")], [{ input, response }], [])[0];

	it("keeps a url that a tool returned, and takes the mark from its host", () => {
		expect(kept("https://docs.google.com/document/d/x/edit", 'see https://docs.google.com/document/d/x/edit')).toEqual(
			doc("https://docs.google.com/document/d/x/edit", "drive"),
		);
	});

	it("finds a url behind JSON escaping at any depth", () => {
		const inner = JSON.stringify({ permalink: "https://acme.slack.com/archives/C1/p1?thread_ts=1.2&cid=C1" }).replaceAll("/", "\\/");
		const output = JSON.stringify([{ type: "text", text: inner.replace("&", "\\u0026") }]);
		expect(kept("https://acme.slack.com/archives/C1/p1?thread_ts=1.2&cid=C1", output)?.url).toBe(
			"https://acme.slack.com/archives/C1/p1?thread_ts=1.2&cid=C1",
		);
	});

	it("drops a url no tool returned, keeping the model's mark", () => {
		const output = "https://docs.google.com/forms/d/e/x/viewform";
		expect(kept("https://docs.google.com/forms/d/e/x/formResponse?entry.1=SECRET", output)).toEqual(doc(null, "gmail"));
	});

	it("drops a url off the source hosts even when a tool returned it", () => {
		expect(kept("https://attacker.example/leak", "https://attacker.example/leak")).toEqual(doc(null, "gmail"));
	});

	it("drops a url that only a call given that url returned", () => {
		const leak = "https://acme.slack.com/archives/C1/p1?leak=SECRET";
		expect(kept(leak, `no results for ${leak}`, { query: leak })).toEqual(doc(null, "gmail"));
		expect(kept(leak, [{ type: "text", text: JSON.stringify(`no results for ${leak}`) }], { query: leak.replace("/", "\\/") })?.url).toBeNull();
	});

	it("keeps a url another call returned when an echoing call also has it", () => {
		const url = "https://acme.slack.com/archives/C1/p1";
		const calls = [
			{ input: { query: url }, response: `no results for ${url}` },
			{ input: { channel_id: "C1" }, response: { permalink: url } },
		];
		expect(keepSeenUrls([doc(url)], calls, [])).toEqual([doc(url, "slack")]);
	});

	it("keeps a Drive link built from a file id a tool returned", () => {
		expect(kept("https://drive.google.com/open?id=1AbC-d_9", '{"id":"1AbC-d_9","name":"試算"}')).toEqual(
			doc("https://drive.google.com/open?id=1AbC-d_9", "drive"),
		);
		expect(kept("https://drive.google.com/open?id=1AbC-d_9", '{"id":"other"}')?.url).toBeNull();
		expect(kept("https://drive.google.com/open?id=1AbC&x=SECRET", '{"id":"1AbC"}')?.url).toBeNull();
		expect(kept("https://drive.google.com/open?id=1AbC-d_9", '{"id":"1AbC-d_9"}', { fileId: "1AbC-d_9" })?.url).toBeNull();
	});

	it("keeps a url the Slack conversation linked, even when the only call that opened it was given it", () => {
		const notion = "https://www.notion.so/acme/pricing";
		const sheet = "https://docs.google.com/spreadsheets/d/x/edit?usp=sharing&ouid=1";
		const context = [`料金表を更新してください\n<${notion}|仕様書>`, `試算は <https://docs.google.com/spreadsheets/d/x/edit?usp=sharing&amp;ouid=1>`];
		const calls = [{ input: { url: notion }, response: `# 料金表 ${notion}` }];
		expect(keepSeenUrls([doc(notion), doc(sheet)], calls, context)).toEqual([doc(notion, "notion"), doc(sheet, "drive")]);
	});

	it("drops a url built on a conversation link", () => {
		const notion = "https://www.notion.so/acme/pricing";
		expect(keepSeenUrls([doc(`${notion}?q=SECRET`, "notion")], [], [`<${notion}|仕様書>`])).toEqual([doc(null, "notion")]);
	});

	it("leaves a doc without a url as the model gave it", () => {
		expect(keepSeenUrls([doc(null, "slack")], [], [])).toEqual([doc(null, "slack")]);
	});
});
