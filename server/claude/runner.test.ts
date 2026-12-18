import { describe, expect, it } from "vitest";
import { parseClaudeOutput } from "./runner.ts";
import { parseCheck, parseCollect, parsePost } from "./schemas.ts";

// Shape measured from a real `claude -p --output-format json --json-schema` run.
const output = (result: object) =>
	JSON.stringify([
		{ type: "system", subtype: "init", tools: [] },
		{ type: "assistant", message: { content: [] } },
		{ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.05, duration_ms: 8000, ...result },
	]);

describe("parseClaudeOutput", () => {
	it("returns structured_output, cost, duration and token usage from the result event", () => {
		const usage = { input_tokens: 4, cache_creation_input_tokens: 12122, cache_read_input_tokens: 20257, output_tokens: 300 };
		expect(parseClaudeOutput(output({ structured_output: { drafts: [] }, usage, num_turns: 3 }))).toEqual({
			ok: true,
			structured: { drafts: [] },
			costUsd: 0.05,
			durationMs: 8000,
			usage: { cacheWrite: 12122, cacheRead: 20257, input: 4, output: 300, turns: 3 },
		});
	});
	it("fails on is_error, on a missing structured_output, and on non-JSON", () => {
		expect(parseClaudeOutput(output({ is_error: true, result: "rate limited" }))).toMatchObject({ ok: false, costUsd: 0.05 });
		expect(parseClaudeOutput(output({}))).toMatchObject({ ok: false });
		expect(parseClaudeOutput("Error: not logged in")).toMatchObject({ ok: false });
	});
});

const emptyOk = { ok: true, error: null, myUserId: "U0FAKEUSER1", searchedUntil: 1_800_000_000, hits: [], myMessages: [] };

describe("parseCollect", () => {
	it("keeps zero results distinct from a failed run", () => {
		expect(parseCollect(emptyOk)).toMatchObject({ ok: true, hits: [] });
		expect(parseCollect({ ...emptyOk, ok: false, error: "Slack unreachable" })).toEqual({
			ok: false,
			error: "Slack unreachable",
		});
	});
	it("rejects ok without myUserId, and malformed ts", () => {
		expect(parseCollect({ ...emptyOk, myUserId: null })).toMatchObject({ ok: false });
		const badHit = {
			channelId: "C1",
			channelName: "dev",
			channelKind: "channel",
			ts: "yesterday",
			threadTs: null,
			permalink: "x",
			userId: "U1",
			userName: "a",
			text: "t",
			isBot: false,
		};
		expect(parseCollect({ ...emptyOk, hits: [badHit] })).toMatchObject({ ok: false });
	});
});

describe("parseCheck", () => {
	it("keeps no messages distinct from a failed read", () => {
		expect(parseCheck({ ok: true, error: null, myMessages: [] })).toEqual({ ok: true, myMessages: [] });
		expect(parseCheck({ ok: false, error: "channel_not_found", myMessages: [] })).toEqual({ ok: false, error: "channel_not_found" });
	});
});

describe("parsePost", () => {
	it("requires channelId, ts and postedText on success", () => {
		const sent = { ok: true, error: null, channelId: "C1", threadTs: "1.000000", ts: "1.000001", postedText: "了解です" };
		expect(parsePost(sent)).toMatchObject({ ok: true, channelId: "C1", threadTs: "1.000000", ts: "1.000001" });
		expect(parsePost({ ...sent, ts: null })).toMatchObject({ ok: false });
		expect(parsePost({ ...sent, channelId: null })).toMatchObject({ ok: false });
	});
});
