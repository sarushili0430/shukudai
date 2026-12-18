import { describe, expect, it } from "vitest";
import { parseClaudeOutput } from "./runner.ts";
import { parseCollect, parseSend } from "./schemas.ts";

// Shape measured from a real `claude -p --output-format json --json-schema` run.
const output = (result: object) =>
	JSON.stringify([
		{ type: "system", subtype: "init", tools: [] },
		{ type: "assistant", message: { content: [] } },
		{ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.05, duration_ms: 8000, ...result },
	]);

describe("parseClaudeOutput", () => {
	it("returns structured_output, cost and duration from the result event", () => {
		expect(parseClaudeOutput(output({ structured_output: { drafts: [] } }))).toEqual({
			ok: true,
			structured: { drafts: [] },
			costUsd: 0.05,
			durationMs: 8000,
		});
	});
	it("fails on is_error, on a missing structured_output, and on non-JSON", () => {
		expect(parseClaudeOutput(output({ is_error: true, result: "rate limited" }))).toMatchObject({ ok: false, costUsd: 0.05 });
		expect(parseClaudeOutput(output({}))).toMatchObject({ ok: false });
		expect(parseClaudeOutput("Error: not logged in")).toMatchObject({ ok: false });
	});
});

const emptyOk = { ok: true, error: null, myUserId: "U0FAKEUSER1", searchedUntil: 1_800_000_000, items: [], rechecks: [] };

describe("parseCollect", () => {
	it("keeps zero results distinct from a failed run", () => {
		expect(parseCollect(emptyOk)).toMatchObject({ ok: true, items: [] });
		expect(parseCollect({ ...emptyOk, ok: false, error: "Slack unreachable" })).toEqual({
			ok: false,
			error: "Slack unreachable",
		});
	});
	it("rejects ok without myUserId, and malformed ts", () => {
		expect(parseCollect({ ...emptyOk, myUserId: null })).toMatchObject({ ok: false });
		const badItem = {
			channelId: "C1",
			channelName: "dev",
			channelKind: "channel",
			triggerTs: "yesterday",
			threadTs: null,
			permalink: "x",
			authorName: "a",
			context: [],
		};
		expect(parseCollect({ ...emptyOk, items: [badItem] })).toMatchObject({ ok: false });
	});
});

describe("parseSend", () => {
	it("requires ts and postedText on success", () => {
		const sent = { ok: true, error: null, outcome: "sent", ts: "1.000001", postedText: "了解です" };
		expect(parseSend(sent)).toMatchObject({ ok: true, outcome: "sent", ts: "1.000001" });
		expect(parseSend({ ...sent, ts: null })).toMatchObject({ ok: false });
	});
});
