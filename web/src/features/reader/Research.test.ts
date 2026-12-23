import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { runSync } from "../../../../server/features/sync/sync.ts";
import { harness } from "../../../../server/testkit.ts";
import { Research } from "./Research.tsx";

describe("Research", () => {
	it("renders the findings as Markdown, and keeps the cited sources folded until the reader opens them", async () => {
		const h = harness();
		try {
			h.say({ text: "見積もりの件どうなりました？", minutesAgo: 10 });
			await runSync(h.deps);
			const ticket = {
				...h.all()[0]!,
				research: {
					status: "done" as const,
					question: "見積もり",
					findings: "先週の見積もりは**承認済み**です。\n\n- 金額は 120 万円です。",
					docs: [
						{ title: "#sales 見積もりの承認", url: "https://example.slack.com/archives/C1/p1", source: "slack" as const },
						{ title: "見積もりメモ", url: null, source: null },
					],
					searched: [],
					at: h.now(),
				},
			};
			const html = renderToStaticMarkup(createElement(Research, { ticket }));
			expect(html).toContain("<p>先週の見積もりは<strong>承認済み</strong>です。</p>");
			expect(html).toMatch(/<ul><li>.*•.*金額は 120 万円です。.*<\/li><\/ul>/);
			expect(html).toMatch(/<details class="research-docs"><summary>引用元 2件/);
		} finally {
			h.db.close();
		}
	});
});
