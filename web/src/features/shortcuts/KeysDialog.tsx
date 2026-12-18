import { IconClose } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { Modal } from "../../ui/Modal.tsx";
import { SHORTCUTS, type Shortcut } from "./keys.ts";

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
