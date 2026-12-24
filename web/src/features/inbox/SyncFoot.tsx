import type { Status } from "../../api.ts";
import { IconSync } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { clock, elapsed } from "../../ui/time.ts";

export function SyncFoot(props: {
	status: Status | null;
	// New tickets not listed yet, because the AI has not said whether they need anything.
	judging: number;
	now: number;
	cleared: number;
	failing: boolean;
	onSync: () => void;
}) {
	const { status, now } = props;
	const running = status?.running === true;
	return (
		<footer className={props.failing ? "side-foot failing" : "side-foot"}>
			<p className="foot-lines">
				{props.cleared > 0 && (
					<span className="cleared">
						今日 <strong>{props.cleared}</strong>件 片付けました
					</span>
				)}
				<span
					className={`last-sync${status?.lastSuccessAt && !running ? " synced" : ""}`}
					title={status?.lastSuccessAt ? `${elapsed(status.lastSuccessAt, now)}前に同期` : undefined}
				>
					{running
						? props.judging > 0
							? `新着${props.judging}件を確認中…`
							: "同期中…"
						: status?.lastSuccessAt
							? `最終同期 ${clock(status.lastSuccessAt, now)}`
							: "まだ同期していません"}
				</span>
			</p>
			<span className="move-tip"><Kbd cap="J" /><Kbd cap="K" />で移動</span>
			<button
				className="icon-button sync"
				aria-label="今すぐ同期"
				title="今すぐ同期"
				onClick={props.onSync}
				aria-busy={running || undefined}
			>
				<IconSync />
			</button>
		</footer>
	);
}
