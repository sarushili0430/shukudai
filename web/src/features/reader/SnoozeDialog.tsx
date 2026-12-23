import { snoozeUntil } from "../../../../server/snooze.ts";
import type { SnoozePreset } from "../../api.ts";
import { IconClock } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { Modal, stepFocus } from "../../ui/Modal.tsx";
import { clock } from "../../ui/time.ts";

const PRESETS: readonly { id: SnoozePreset; label: string }[] = [
	{ id: "3h", label: "3時間後" },
	{ id: "tomorrow_morning", label: "明日の朝" },
];

export function SnoozeDialog(props: { subject: string; onPick: (preset: SnoozePreset) => void; onClose: () => void }) {
	const now = Date.now();
	return (
		<Modal label="スヌーズ" className="palette" onClose={props.onClose}>
			<p className="palette-head">
				<span className="palette-title">いつ戻しますか</span>
				<span className="palette-subject">{props.subject}</span>
			</p>
			<ul onKeyDown={stepFocus}>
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
