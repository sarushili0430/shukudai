import type { KeyboardEvent } from "react";
import { snoozeUntil } from "../../../../server/features/tickets/ticket.ts";
import type { SnoozePreset, Ticket } from "../../api.ts";
import { IconClock } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { Modal } from "../../ui/Modal.tsx";
import { clock } from "../../ui/time.ts";

const PRESETS: readonly { id: SnoozePreset; label: string }[] = [
	{ id: "3h", label: "3時間後" },
	{ id: "tomorrow_morning", label: "明日の朝" },
];

const STEP: Record<string, number> = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 };

export function SnoozeDialog(props: { ticket: Ticket; onPick: (preset: SnoozePreset) => void; onClose: () => void }) {
	const now = Date.now();
	const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
		const step = STEP[e.key];
		if (step === undefined) return;
		e.preventDefault();
		const options = [...e.currentTarget.querySelectorAll("button")];
		const at = options.indexOf(document.activeElement as HTMLButtonElement);
		options[(at + step + options.length) % options.length]?.focus();
	};
	return (
		<Modal label="スヌーズ" className="palette" onClose={props.onClose}>
			<p className="palette-head">
				<span className="palette-title">いつ戻しますか</span>
				<span className="palette-subject">{props.ticket.summary ?? props.ticket.authorName}</span>
			</p>
			<ul onKeyDown={onKeyDown}>
				{PRESETS.map((p) => (
					<li key={p.id}>
						<button className="option" onClick={() => props.onPick(p.id)}>
							<IconClock />
							<span>{p.label}</span>
							<time>{clock(snoozeUntil(p.id, now), now)}</time>
						</button>
					</li>
				))}
			</ul>
			<p className="palette-foot">
				<span>
					<Kbd cap="↑" />
					<Kbd cap="↓" />
					選ぶ
				</span>
				<span>
					<Kbd cap="↵" />
					スヌーズ
				</span>
				<span>
					<Kbd cap="esc" />
					やめる
				</span>
			</p>
		</Modal>
	);
}
