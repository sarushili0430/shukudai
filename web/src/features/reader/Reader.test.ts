import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { runSync } from "../../../../server/features/sync/sync.ts";
import { updateDraft } from "../../../../server/features/tickets/store.ts";
import { ME, harness } from "../../../../server/testkit.ts";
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
