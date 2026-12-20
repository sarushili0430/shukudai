import { describe, expect, it } from "vitest";
import { slackParts, slackText } from "./slackText.ts";

const ME = "UME";

describe("slackText", () => {
	it("shows user mentions by name, and the viewer as 自分", () => {
		expect(slackText("<@U1|佐藤> と <@U2> と <@UME>", ME)).toBe("@佐藤 と @U2 と @自分");
	});

	it("shows broadcast mentions with or without a label", () => {
		expect(slackText("<!here> <!channel> <!everyone>", ME)).toBe("@here @channel @everyone");
		expect(slackText("<!here|here> <!channel|channel>", ME)).toBe("@here @channel");
	});

	it("shows user groups by label, or a generic name without one", () => {
		expect(slackText("<!subteam^S123|@dev-team> 確認を", ME)).toBe("@dev-team 確認を");
		expect(slackText("<!subteam^S123> 確認を", ME)).toBe("@グループ 確認を");
	});

	it("shows channels by name, or a generic name without one", () => {
		expect(slackText("<#C123|general> へ", ME)).toBe("#general へ");
		expect(slackText("<#C123|> へ", ME)).toBe("#チャンネル へ");
		expect(slackText("<#C123> へ", ME)).toBe("#チャンネル へ");
	});

	it("shows mail links as label and address", () => {
		expect(slackText("<mailto:a@example.com|窓口>", ME)).toBe("窓口 (a@example.com)");
		expect(slackText("<mailto:a@example.com|a@example.com>", ME)).toBe("a@example.com");
		expect(slackText("<mailto:a@example.com>", ME)).toBe("a@example.com");
	});

	it("shows dates by their fallback text", () => {
		expect(slackText("締切は <!date^1797558071^{date_short} {time}|12月18日 10:41> です", ME)).toBe("締切は 12月18日 10:41 です");
	});

	it("shows web links as label and URL, or the bare URL", () => {
		expect(slackText("<https://example.com/a?b=1&amp;c=2|資料>", ME)).toBe("資料 (https://example.com/a?b=1&c=2)");
		expect(slackText("<https://example.com>", ME)).toBe("https://example.com");
	});

	it("distinguishes actual destinations from labels and preserves Japanese punctuation", () => {
		const raw = "<https://notion.so/a?x=1&amp;y=2|https://github.com/b>、https://figma.com/file。";
		const parts = slackParts(raw, ME);
		expect(parts.map((p) => p.url).filter(Boolean)).toEqual(["https://notion.so/a?x=1&y=2", "https://figma.com/file"]);
		expect(parts.map((p) => p.text).join("")).toBe("https://github.com/b (https://notion.so/a?x=1&y=2)、https://figma.com/file。");
	});

	it("omits the hidden URL in a Slack date token", () => {
		expect(slackParts("<!date^1797558071^{date_short}^https://notion.so/a|12月18日>", ME)).toEqual([{ text: "12月18日" }]);
	});

	it("decodes entities without turning escaped text into tokens", () => {
		expect(slackText("a &amp; b &lt;3 &gt; 2", ME)).toBe("a & b <3 > 2");
		expect(slackText("&lt;@U1|佐藤&gt;", ME)).toBe("<@U1|佐藤>");
	});
});
