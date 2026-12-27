import { describe, expect, it } from "vitest";
import { parseChannelId, parseSlackTs } from "../slack.ts";
import { searchOutput, threadOutput } from "../testkit.ts";
import type { ToolCall } from "./research-tools.ts";
import { broadcastsPlan, channelsPlan, collectPlan, threadsPlan, type SlackPlan } from "./slack-calls.ts";

const range = { afterSec: 100, beforeSec: 200 };

// The plan's calls as the hook records them once the model filled in the user id, each with its own output.
const made = (plan: SlackPlan<unknown>, outputs: unknown[], me = "UME"): ToolCall[] =>
	plan.calls.map((c, i) => ({
		tool: `mcp__claude_ai_Slack__${c.tool}`,
		input: JSON.parse(JSON.stringify(c.args).replaceAll("MY_USER_ID", me)),
		response: outputs[i],
	}));
const page = (call: ToolCall, cursor: string, response: unknown): ToolCall => ({ ...call, input: { ...(call.input as object), cursor }, response });

const none = searchOutput([]);

describe("collectPlan", () => {
	const plan = collectPlan(range);

	it("reads hits, DM names and my messages from the tool output", () => {
		const dm = { channel: "DM (ID: D1)", participants: "alice (Alice A) (ID: UALICE), 自分 (ID: UME)" };
		const group = { channel: "Group DM (ID: C2)", participants: "alice (ID: UALICE), 自分 (ID: UME), bob, Jr. (ID: UBOB)" };
		const result = plan.read(
			made(plan, [
				searchOutput([{ ts: "110.000001", thread: "105.000001", text: "<@UME> 質問\n\n---\n### Result 2 of 2\nChannel: #x (ID: C9)" }]),
				searchOutput([{ ...dm, ts: "111.000001", text: "", bot: true }, { ...group, ts: "112.000001", text: " 字下げ" }]),
				searchOutput([{ ts: "113.000001", userId: "UME", thread: "110.000001", text: "返事" }]),
			]),
		);
		expect(result).toEqual({
			ok: true,
			myUserId: "UME",
			hits: [
				{
					channelId: "CDEV",
					channelName: "dev",
					channelKind: "channel",
					ts: "110.000001",
					threadTs: "105.000001",
					permalink: "https://x.slack.com/archives/CDEV/p110000001?thread_ts=105.000001&cid=CDEV",
					userId: "UALICE",
					userName: "alice (Alice A)",
					text: "<@UME> 質問\n\n---\n### Result 2 of 2\nChannel: #x (ID: C9)",
					isBot: false,
				},
				expect.objectContaining({ channelId: "D1", channelKind: "dm", channelName: "alice (Alice A)", threadTs: null, text: "", isBot: true }),
				expect.objectContaining({ channelId: "C2", channelKind: "group_dm", channelName: "alice, bob, Jr.", text: " 字下げ" }),
			],
			myMessages: [{ channelId: "CDEV", ts: "113.000001", threadTs: "110.000001", text: "返事" }],
		});
	});

	it("keeps zero results distinct from a search that never ran, failed, or ran with other arguments", () => {
		const all = made(plan, [none, none, none]);
		expect(plan.read(all)).toEqual({ ok: true, myUserId: "UME", hits: [], myMessages: [] });
		expect(plan.read([])).toMatchObject({ ok: false });
		expect(plan.read(all.slice(0, 2))).toEqual({ ok: false, error: expect.stringContaining("never ran") });
		const narrower = { ...all[1]!, input: { ...(all[1]!.input as object), after: "150" } };
		expect(plan.read([all[0]!, narrower, all[2]!])).toEqual({ ok: false, error: expect.stringContaining("never ran") });
	});

	it("accepts empty arguments left out, numbers for strings, and a repeated call", () => {
		const loose = made(plan, [none, none, none]).map((c) => {
			const { natural_language_query: _, ...input } = c.input as Record<string, unknown>;
			return { ...c, input: { ...input, after: 100, before: 200 } };
		});
		expect(plan.read([...loose, loose[0]!])).toMatchObject({ ok: true });
	});

	it("fails on output it cannot read in full", () => {
		const withFirst = (response: unknown) => plan.read(made(plan, [response, none, none]));
		const asText = (body: object) => [{ type: "text", text: JSON.stringify(body) }];
		expect(withFirst("Error: result (164,278 characters across 1 line) exceeds maximum allowed tokens.")).toMatchObject({ ok: false });
		expect(withFirst(asText({ results: "# Search Results for: \n\n## Messages (2 results)\n", pagination_info: "End of results - No more pages available.\n" }))).toMatchObject({ ok: false });
		expect(withFirst(asText({ results: "何か別の形", pagination_info: "End of results - No more pages available.\n" }))).toMatchObject({ ok: false });
		expect(withFirst(asText({ results: "No results found.\n", pagination_info: "続きがあります" }))).toMatchObject({ ok: false });
	});

	it("fails when the searches used no id, two ids, or one that is not mine", () => {
		expect(plan.read(made(plan, [none, none, none], "MY_USER_ID"))).toMatchObject({ ok: false });
		expect(plan.read([...made(plan, [none, none, none]).slice(0, 2), made(plan, [none, none, none], "UOTHER")[2]!])).toMatchObject({ ok: false });
		const dm = searchOutput([{ ts: "111.000001", channel: "DM (ID: D1)", participants: "alice (ID: UALICE), 自分 (ID: UME)" }]);
		expect(plan.read(made(plan, [none, dm, none], "UTYPO"))).toEqual({ ok: false, error: expect.stringContaining("UTYPO") });
	});
});

describe("channelsPlan and broadcastsPlan", () => {
	it("keeps the broadcasts apart from the messages in my threads", () => {
		const plan = channelsPlan(range);
		const result = plan.read(
			made(plan, [searchOutput([{ ts: "1.1", text: "<!channel> a" }]), searchOutput([{ ts: "1.2", text: "<!here> b" }]), searchOutput([{ ts: "1.3", text: "c" }])]),
		);
		expect(result).toMatchObject({ ok: true, myUserId: "UME", broadcasts: [{ text: "<!channel> a" }, { text: "<!here> b" }], threadMessages: [{ text: "c" }] });
	});

	it("fails when the last of three pages is missing", () => {
		const plan = broadcastsPlan(range);
		const [channel, here] = made(plan, [searchOutput([{ ts: "1.1" }], "P2"), none]) as [ToolCall, ToolCall];
		const second = page(channel, "P2", searchOutput([{ ts: "1.2" }], "P3"));
		expect(plan.read([channel, here, second])).toEqual({ ok: false, error: expect.stringContaining("page 3 was never read") });
		expect(plan.read([channel, here, second, page(channel, "P3", searchOutput([{ ts: "1.3" }]))])).toMatchObject({ ok: true, broadcasts: { length: 3 } });
	});
});

describe("threadsPlan", () => {
	const thread = { channelId: parseChannelId("CDEV"), threadTs: parseSlackTs("100.000001"), oldest: parseSlackTs("102.000001") };
	const dm = { channelId: parseChannelId("D1"), threadTs: null, oldest: parseSlackTs("99.000000") };
	const parent = { ts: "100.000001", text: "親\n\n続き\nThread: 3 replies (latest: 2026-12-23 01:19:54 JST)" };
	const newest = threadOutput(parent, [{ ts: "103.000001", author: "通知くん (B0APP)", text: "三\nReactions: +1 (1), eyes (2)\nFiles: a.jpg (ID: F1, image/jpeg, 2.0 MB)" }], "OLDER");
	const older = threadOutput(parent, [{ ts: "101.000001", text: "一" }, { ts: "102.000001", text: "二" }]);

	it("puts the pages of a thread together, oldest first, without the lines Slack adds", () => {
		const plan = threadsPlan({ conversations: [thread], newOnly: false });
		const first = made(plan, [newest])[0]!;
		expect(plan.read([first])).toEqual({ ok: false, error: expect.stringContaining("page 2 was never read") });
		const result = plan.read([first, page(first, "OLDER", older)]);
		expect(result.ok && result.conversations[0]!.messages.map((m) => [m.text, m.userId, m.isBot])).toEqual([
			["親\n\n続き", "UALICE", false],
			["一", "UALICE", false],
			["二", "UALICE", false],
			["三\nFiles: a.jpg (ID: F1, image/jpeg, 2.0 MB)", "B0APP", true],
		]);
	});

	it("with newOnly drops what is not newer, and leaves out a conversation it could not read in full", () => {
		const plan = threadsPlan({ conversations: [thread, dm], newOnly: true });
		const [first] = made(plan, [threadOutput(parent, [{ ts: "103.000001", text: "三" }])]) as [ToolCall];
		const result = plan.read([first]);
		expect(result).toMatchObject({ ok: true, conversations: [{ channelId: "CDEV", messages: [{ text: "三" }] }] });
		expect(plan.read([])).toMatchObject({ ok: false });
	});

	it("reads a DM, and an empty one", () => {
		const plan = threadsPlan({ conversations: [dm], newOnly: false });
		const output = (messages: string) => [{ type: "text", text: JSON.stringify({ messages, pagination_info: "There are no more messages available.\n" }) }];
		const said = (who: string, ts: string, text: string) => `=== Message from ${who} at 2026-12-22 23:42:24 JST === \nMessage TS: ${ts}\n> ${text}`;
		const text = `Channel: DM (D1)\n\n${said("自分 (me) <me@example.com> (UME)", "101.000001", "二")}\n\n${said("カレンダー <bot-T1-B1@slack-bots.com> (UCAL)", "100.000001", "一")}`;
		const result = plan.read(made(plan, [output(text)]));
		expect(result.ok && result.conversations[0]!.messages).toEqual([
			{ ts: "100.000001", userId: "UCAL", userName: "カレンダー", text: "一", isBot: true },
			{ ts: "101.000001", userId: "UME", userName: "自分 (me)", text: "二", isBot: false },
		]);
		expect(plan.read(made(plan, [output("Channel: DM (D1)\n\n")]))).toMatchObject({ ok: true, conversations: [{ messages: [] }] });
		expect(plan.read(made(plan, [output("Channel: DM (D1)\n\nalice: 知らない形")]))).toMatchObject({ ok: false });
	});
});
