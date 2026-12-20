import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SERVICES, linkedServices, todoService } from "./services.ts";

describe("service icons", () => {
	it("lists services in order, ignoring URL-shaped labels and duplicate links", () => {
		const text = "📄 <https://Team.Notion.site/board?q=1|https://figma.com/design> https://github.com/acme/project。https://notion.so/a";
		expect(linkedServices(text)).toEqual(["notion", "github"]);
	});

	it.each([
		"https://notion.so.example.org/file",
		"https://notnotion.so/",
		"https://example.org/?next=https://www.notion.so",
		"https://example.org@www.notion.so/path",
		"<https://example.org|https://www.notion.so/page>",
		"https://[invalid",
		"ftp://notion.so/file",
	])("does not brand an unrelated or invalid destination %s", (text) => {
		expect(linkedServices(text)).toEqual([]);
	});

	it("has a local SVG for every service and recognises its workspace hosts", () => {
		for (const [id, { domains }] of Object.entries(SERVICES)) {
			for (const host of domains) {
				expect(linkedServices(`https://${host}/file`)[0]).toBe(id);
			}
			const svg = readFileSync(new URL(`../../public/services/${id}.svg`, import.meta.url), "utf8");
			expect(svg).toContain("<svg");
			expect(svg).not.toMatch(/<script|<image|href=|url\(/i);
		}
	});

	it("recognises explicit personal task labels, or a link when there is no label", () => {
		expect(todoService("[Notion] 週報")).toBe("notion");
		expect(todoService("Notionで議事録を書く")).toBe("notion");
		expect(todoService("【github】PRを見る")).toBe("github");
		expect(todoService("Slackに https://www.notion.so/team/page を共有")).toBe("slack");
		expect(todoService("仕様書を確認 https://www.notion.com/team/page")).toBe("notion");
		expect(todoService("Notionaryの確認")).toBeUndefined();
		expect(todoService("請求書を経理に送る")).toBeUndefined();
	});
});
