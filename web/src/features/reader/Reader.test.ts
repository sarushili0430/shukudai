import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { runSync } from "../../../../server/features/sync/sync.ts";
import { updateDraft } from "../../../../server/features/tickets/store.ts";
import { DM_ALICE, ME, harness } from "../../../../server/testkit.ts";
import type { Edit, SlackItem } from "../inbox/inbox.ts";
import { Reader } from "./Reader.tsx";

it("labels only a known, unedited generated reply as AI, including after reloading tickets", async () => {
	const h = harness();
	const render = (ticket: SlackItem, edit?: Edit) =>
		renderToStaticMarkup(createElement(Reader, {
			ticket, edit, text: edit?.text ?? ticket.draft ?? "", me: ME, now: h.now(),
			position: { index: 0, total: 1 }, syncRunning: false, pending: null, error: null, draftRef: { current: null },
			onEdit() {}, onSave() {}, onMove() {}, onBack() {}, onCommand() {},
		}));
	try {
		h.say({ text: "<@UME> ご確認ください", minutesAgo: 10 });
		await runSync(h.deps);
		const read = (): SlackItem => ({ ...h.all()[0]!, source: "slack" });
		expect(render(read())).toContain("AIの返信案");
		expect(render(read(), { text: "保存待ち", state: "dirty" })).not.toContain("AIの返信案");
		expect(render({ ...read(), draftAuthor: null })).not.toContain("AIの返信案");
		expect(updateDraft(h.db, read().id, "編集済み", h.now())).toBe(true);
		const reloaded = render(read());
		expect(reloaded).toContain("編集済み");
		expect(reloaded).not.toContain("AIの返信案");
	} finally {
		h.db.close();
	}
});

it("shows what the AI looked up, with links only to the documents it cited", async () => {
	const h = harness();
	const render = (ticket: SlackItem, syncRunning = false) =>
		renderToStaticMarkup(createElement(Reader, {
			ticket, edit: undefined, text: ticket.draft ?? "", me: ME, now: h.now(),
			position: { index: 0, total: 1 }, syncRunning, pending: null, error: null, draftRef: { current: null },
			onEdit() {}, onSave() {}, onMove() {}, onBack() {}, onCommand() {},
		}));
	try {
		h.say({
			text: "<@UME> 前回の結論を調べてください",
			minutesAgo: 10,
			draftHint: { kind: "action", summary: "調査", draft: "調べます", research: "前回の結論" },
			researchHint: {
				ok: true,
				searched: ["slack", "drive"],
				findings: "15% で仮決定",
				docs: [
					{ title: "議事録", url: "https://docs.google.com/document/d/x", source: "drive", note: "仮決定と記載" },
					{ title: "口頭の話", url: null, source: null, note: "" },
				],
				openQuestions: ["正式決定か"],
			},
		});
		await runSync({ ...h.deps, researchPerSync: 0 });
		const read = (): SlackItem => ({ ...h.all()[0]!, source: "slack" });
		expect(render(read(), true)).toContain("同期のときに下調べします。");
		expect(render(read(), true)).not.toContain("探しています");
		expect(render({ ...read(), status: "dismissed" })).toContain("閉じたチケットなので、下調べしていません。");

		await runSync(h.deps);
		const done = render(read());
		expect(done).toContain("15% で仮決定");
		expect(done).toContain('<a href="https://docs.google.com/document/d/x" target="_blank" rel="noreferrer">議事録</a>');
		expect(done).toContain("口頭の話");
		for (const gone of ["正式決定か", "自分で確かめること", "仮決定と記載", "見た資料", "前回の結論</p>"]) {
			expect(done).not.toContain(gone);
		}
		expect(done).toContain("Slack・Google Driveを調べました");
		const t = read();
		if (t.research?.status !== "done") throw new Error("expected a finished research");
		const searchedNothing = render({ ...t, research: { ...t.research, searched: [] } });
		expect(searchedNothing).toContain("15% で仮決定");
		expect(searchedNothing).not.toContain("を調べました");

		h.say({ text: "<@UME> 返事だけ", minutesAgo: 1, channelId: DM_ALICE, draftHint: { kind: "reply", summary: "返事", draft: "はい" } });
		await runSync(h.deps);
		expect(render({ ...h.all()[1]!, source: "slack" })).not.toContain("AIの下調べ");
	} finally {
		h.db.close();
	}
});
