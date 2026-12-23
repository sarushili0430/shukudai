import { describe, expect, it } from "vitest";
import { linkUrls, plainText, richBlocks, shortUrl } from "./richText.ts";

const ME = "UME";

describe("plainText", () => {
	it("shows user mentions by name, and the viewer as 自分", () => {
		expect(plainText("<@U1|佐藤> と <@U2> と <@UME>", ME)).toBe("@佐藤 と @U2 と @自分");
	});

	it("shows broadcast mentions with or without a label", () => {
		expect(plainText("<!here> <!channel> <!everyone>", ME)).toBe("@here @channel @everyone");
		expect(plainText("<!here|here> <!channel|channel>", ME)).toBe("@here @channel");
	});

	it("shows user groups by label, or a generic name without one", () => {
		expect(plainText("<!subteam^S123|@dev-team> 確認を", ME)).toBe("@dev-team 確認を");
		expect(plainText("<!subteam^S123> 確認を", ME)).toBe("@グループ 確認を");
	});

	it("shows channels by name, or a generic name without one", () => {
		expect(plainText("<#C123|general> へ", ME)).toBe("#general へ");
		expect(plainText("<#C123|> へ", ME)).toBe("#チャンネル へ");
		expect(plainText("<#C123> へ", ME)).toBe("#チャンネル へ");
	});

	it("shows mail links as label and address", () => {
		expect(plainText("<mailto:a@example.com|窓口>", ME)).toBe("窓口 (a@example.com)");
		expect(plainText("<mailto:a@example.com|a@example.com>", ME)).toBe("a@example.com");
		expect(plainText("<mailto:a@example.com>", ME)).toBe("a@example.com");
	});

	it("shows dates by their fallback text, without the hidden URL", () => {
		expect(plainText("締切は <!date^1797558071^{date_short} {time}|12月18日 10:41> です", ME)).toBe("締切は 12月18日 10:41 です");
		expect(plainText("<!date^1797558071^{date_short}^https://notion.so/a|12月18日>", ME)).toBe("12月18日");
	});

	it("shows a link by its label, and a URL in short", () => {
		expect(plainText("<https://example.com/a?b=1&amp;c=2|資料>", ME)).toBe("資料");
		expect(plainText("<https://example.com>", ME)).toBe("example.com");
		expect(plainText("https://figma.com/file/abc。", ME)).toBe("figma.com/file/abc。");
	});

	it("drops mrkdwn markers, and the quote the connector puts around a whole message", () => {
		expect(plainText("> *大事* と _斜体_ と ~消し~ と `code`\n> 2行目", ME)).toBe("大事 と 斜体 と 消し と code\n2行目");
	});

	it("shows standard emoji codes as emoji, with skin tones", () => {
		expect(plainText(":round_pushpin:*週次*:round_pushpin: :pray: :+1::skin-tone-3: :heart:", ME)).toBe("📍週次📍 🙏 👍🏼 ❤\uFE0F");
	});

	it("leaves out a workspace's own emoji, with the space and the lines it took up", () => {
		expect(plainText("了解:ok_neko: :ok_neko::skin-tone-2:", ME)).toBe("了解");
		expect(plainText(":ok_neko: 了解 :ok_neko: です:pray:", ME)).toBe("了解 です🙏");
		expect(plainText("https://a.com/x :ok_neko: *確認*", ME)).toBe("a.com/x 確認");
		expect(plainText("一行目\n:ok_neko: :ok_neko:\n二行目\n• :ok_neko:\n• 項目", ME)).toBe("一行目\n二行目\n• 項目");
		expect(richBlocks("*:alert_red: 重要*です", ME)).toEqual([
			{ type: "para", lines: [[{ type: "strong", children: [{ type: "text", text: "重要" }] }, { type: "text", text: "です" }]] },
		]);
	});

	it("names a workspace's own emoji when the message says nothing else", () => {
		expect(plainText("> :ok_neko:", ME)).toBe(":ok_neko:");
		expect(richBlocks("", ME)).toEqual([]);
	});

	it("leaves times, labels and code alone", () => {
		expect(plainText("12:30:45 に ID:abc: と `:pray:` `:ok_neko:`", ME)).toBe("12:30:45 に ID:abc: と :pray: :ok_neko:");
	});

	it("decodes entities without turning escaped text into tokens", () => {
		expect(plainText("a &amp; b &lt;3 &gt; 2", ME)).toBe("a & b <3 > 2");
		expect(plainText("&lt;@U1|佐藤&gt;", ME)).toBe("<@U1|佐藤>");
	});
});

describe("richBlocks", () => {
	it("reads Slack bold next to Japanese and emoji codes, but not inside words or URLs", () => {
		const [p] = richBlocks(":round_pushpin:*wk50 週次*:round_pushpin: snake_case_name 3 * 4 https://a.com/x_y_z", ME);
		expect(p).toEqual({
			type: "para",
			lines: [
				[
					{ type: "text", text: "📍" },
					{ type: "strong", children: [{ type: "text", text: "wk50 週次" }] },
					{ type: "text", text: "📍 snake_case_name 3 * 4 " },
					{ type: "link", url: "https://a.com/x_y_z", label: null },
				],
			],
		});
	});

	it("reads Markdown bold, links and lists the way research writes them", () => {
		expect(richBlocks("**要約**です。[議事録](https://docs.google.com/d/1)\n\n- 一つ目\n- 二つ目", null)).toEqual([
			{
				type: "para",
				lines: [
					[
						{ type: "strong", children: [{ type: "text", text: "要約" }] },
						{ type: "text", text: "です。" },
						{ type: "link", url: "https://docs.google.com/d/1", label: "議事録" },
					],
				],
			},
			{
				type: "list",
				items: [
					{ depth: 0, marker: "•", content: [{ type: "text", text: "一つ目" }] },
					{ depth: 0, marker: "•", content: [{ type: "text", text: "二つ目" }] },
				],
			},
		]);
	});

	it("keeps Slack's own numbering and nests indented items", () => {
		const [list] = richBlocks("3. 訂正\n    a. 実際は −58%\n• 次", ME);
		expect(list).toMatchObject({
			type: "list",
			items: [
				{ depth: 0, marker: "3." },
				{ depth: 1, marker: "a." },
				{ depth: 0, marker: "•" },
			],
		});
	});

	it("quotes only the quoted lines of a message that also says something", () => {
		expect(richBlocks("&gt; 元の発言\n了解です", ME).map((b) => b.type)).toEqual(["quote", "para"]);
	});

	it("reads code fences, whether on one line or across lines", () => {
		expect(richBlocks("```\nnpm run\n```", ME)).toEqual([{ type: "code", text: "npm run" }]);
		expect(richBlocks("```DI―eMoBi 契約書```", ME)).toEqual([{ type: "para", lines: [[{ type: "code", text: "DI―eMoBi 契約書" }]] }]);
	});
});

describe("links", () => {
	it("keeps actual destinations apart from URL-shaped labels", () => {
		const raw = "<https://notion.so/a?x=1&amp;y=2|https://github.com/b>、https://figma.com/file。";
		expect(linkUrls(raw)).toEqual(["https://notion.so/a?x=1&y=2", "https://figma.com/file"]);
		expect(plainText(raw, ME)).toBe("notion.so/a…、figma.com/file。");
	});

	it("shortens a URL to its host and first path segments", () => {
		expect(shortUrl("https://future-crewbit.slack.com/archives/C0BNM2J6656/p1797835948878639?thread_ts=1")).toBe(
			"future-crewbit.slack.com/archives/…",
		);
		expect(shortUrl("https://docs.google.com/presentation/d/1cH9bExl4aOj2hhFJFqXViKj8AWFaQqiC01907b0G7L8/edit")).toBe(
			"docs.google.com/presentation/d/…",
		);
		expect(shortUrl("https://github.com/org/repo/pull/12")).toBe("github.com/org/repo/pull/12");
		expect(shortUrl("https://www.notion.so/%E8%AD%B0%E4%BA%8B%E9%8C%B2-0123456789abcdef0123456789abcdef")).toBe("notion.so/議事録");
		expect(shortUrl("https://example.com/" + "x".repeat(60))).toHaveLength(40);
	});
});
