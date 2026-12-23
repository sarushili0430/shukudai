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
	it("links each URL with its destination icon, showing a label or a short URL instead of the raw one", async () => {
		const url = "https://team.notion.site/plan?a=1&amp;b=2";
		const html = await renderThread(`<@UME> <${url}|https://github.com/label> ${url}。<https://figma.com/file|資料>`);
		expect(html).toContain('<span class="mention">@自分</span>');
		expect(html).not.toContain("github.com/label");
		expect(html).not.toContain('alt="GitHub"');
		expect(html.match(/alt="Notion"/g)).toHaveLength(2);
		expect(html.match(/href="https:\/\/team.notion.site\/plan\?a=1&amp;b=2"/g)).toHaveLength(2);
		expect(html.match(/>team.notion.site\/plan…</g)).toHaveLength(2);
		expect(html).toMatch(/<a class="rich-link" href="https:\/\/figma.com\/file"[^>]*>.*Figma.*資料<\/a>/);
	});

	it("does not decorate an unrelated URL, and keeps the request outside the history disclosure", async () => {
		const html = await renderThread("<@UME> <https://example.org|https://www.notion.so/wrong> を確認");
		expect(html).not.toContain('alt="Notion"');
		const [history, request] = html.split("</details>");
		expect(history).toContain("以前の相談");
		expect(request).toContain(">example.org</a>");
		expect(request).toContain("を確認");
	});

	it("renders Slack mrkdwn instead of showing its markers", async () => {
		const html = await renderThread("<@UME> *至急* 確認を:pray::ok_neko:\n• `main` を _更新_\n&gt; 前の発言");
		expect(html).toContain("<strong>至急</strong>");
		expect(html).toContain("<code>main</code>");
		expect(html).toContain("<em>更新</em>");
		expect(html).toContain("確認を🙏</p>");
		expect(html).not.toContain("ok_neko");
		expect(html).toContain("<blockquote><p>前の発言</p></blockquote>");
		expect(html).not.toMatch(/\*至急\*|&gt; 前/);
	});
});
