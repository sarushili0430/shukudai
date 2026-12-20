import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { runSync } from "../../../../server/features/sync/sync.ts";
import { ME, harness } from "../../../../server/testkit.ts";
import { Thread } from "./Thread.tsx";

async function renderThread(text: string) {
	const h = harness();
	try {
		const parent = h.say({ text: "以前の相談", minutesAgo: 30, mentionsMe: false });
		h.say({ text, threadTs: parent.ts, minutesAgo: 10 });
		await runSync(h.deps);
		return renderToStaticMarkup(createElement(Thread, { ticket: h.all()[0]!, me: ME, now: h.now() }));
	} finally {
		h.db.close();
	}
}

describe("Thread", () => {
	it("renders every destination icon, even with repeated links, entities and URL-shaped labels", async () => {
		const url = "https://team.notion.site/plan?a=1&amp;b=2";
		const html = await renderThread(`<@UME> <${url}|https://github.com/label> ${url}。<https://figma.com/file|資料>`);
		expect(html).toContain('<span class="mention">@自分</span>');
		expect(html).toContain("https://github.com/label");
		expect(html).not.toContain('alt="GitHub"');
		expect(html.match(/alt="Notion"/g)).toHaveLength(2);
		expect(html).toContain('alt="Figma"');
		expect(html.split(url)).toHaveLength(3);
	});

	it("does not decorate an unrelated URL, and keeps the request outside the history disclosure", async () => {
		const html = await renderThread("<@UME> <https://example.org|https://www.notion.so/wrong> を確認");
		expect(html).not.toContain('alt="Notion"');
		const [history, request] = html.split("</details>");
		expect(history).toContain("以前の相談");
		expect(request).toContain("https://example.org");
		expect(request).toContain("を確認");
	});
});
