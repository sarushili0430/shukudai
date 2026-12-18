import type { KeyboardEvent } from "react";
import { snoozeUntil } from "../../server/features/tickets/ticket.ts";
import type { SnoozePreset, Ticket } from "./api.ts";
import { SHORTCUTS, type Shortcut } from "./keys.ts";
import { IconClock, IconClose } from "./ui/icons.tsx";
import { Kbd } from "./ui/Kbd.tsx";
import { Modal } from "./ui/Modal.tsx";
import { clock } from "./ui/time.ts";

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

const GROUPS: readonly Shortcut["group"][] = ["宿題", "移動", "タブ"];

export function KeysDialog(props: { onClose: () => void }) {
	return (
		<Modal label="キーボードショートカット" className="sheet" onClose={props.onClose}>
			<div className="sheet-head">
				<h2>キーボードショートカット</h2>
				<button className="icon-button" aria-label="閉じる" onClick={props.onClose}>
					<IconClose />
				</button>
			</div>
			<div className="sheet-body">
				{GROUPS.map((group) => (
					<section key={group}>
						<h3>{group}</h3>
						<dl>
							{SHORTCUTS.filter((s) => s.group === group).map((s) => (
								<div key={s.label}>
									<dt>{s.label}</dt>
									<dd>
										{s.caps.map((cap) => (
											<Kbd key={cap} cap={cap} />
										))}
									</dd>
								</div>
							))}
						</dl>
					</section>
				))}
			</div>
		</Modal>
	);
}
