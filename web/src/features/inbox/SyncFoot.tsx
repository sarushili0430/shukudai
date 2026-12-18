import type { Status } from "../../api.ts";
import { IconSync } from "../../ui/icons.tsx";
import { clock, elapsed } from "../../ui/time.ts";

export function SyncFoot(props: { status: Status | null; now: number; cleared: number; failing: boolean; onSync: () => void }) {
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
				<span className="last-sync">
					{running
						? "同期中…"
						: status?.lastSuccessAt
							? `最終同期 ${clock(status.lastSuccessAt, now)}（${elapsed(status.lastSuccessAt, now)}前）`
							: "まだ同期していません"}
				</span>
			</p>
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
