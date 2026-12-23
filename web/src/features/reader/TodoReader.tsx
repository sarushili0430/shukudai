import { IconCheck, IconClock } from "../../ui/icons.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";
import { todoService } from "../../ui/services.ts";
import { clock } from "../../ui/time.ts";
import { Age } from "../inbox/Age.tsx";
import { canAct, type ManualItem } from "../inbox/inbox.ts";
import { SourceMark } from "../inbox/SourceMark.tsx";
import type { Point } from "../inbox/TodoMenu.tsx";
import { ActionButton, ReaderBar, type ReaderCommand } from "./Reader.tsx";

type Props = {
	todo: ManualItem;
	now: number;
	pending: string | null;
	error: string | null;
	position: { index: number; total: number };
	onMove: (step: 1 | -1) => void;
	onBack: () => void;
	onCommand: (type: ReaderCommand) => void;
	onMenu: (at: Point) => void;
};

// A todo I wrote down myself. There is nothing to read or answer, only the title and what to do with it.
export function TodoReader(props: Props) {
	const { todo: t, now } = props;
	const done = t.status === "done";
	const service = todoService(t.title);
	return (
		<section
			className="reader"
			aria-label="ToDoの詳細"
			onContextMenu={(e) => {
				e.preventDefault();
				props.onMenu({ x: e.clientX, y: e.clientY });
			}}
		>
			<ReaderBar position={props.position} onMove={props.onMove} onBack={props.onBack} />
			<div className="column">
				<header className="lede">
					<p className="where">
						<SourceMark source={t.source} labelled />
						{service && <ServiceMark service={service} labelled />}
						{!done && <Age item={t} now={now} suffix="経過" />}
					</p>
					<h2 className="title">{t.title}</h2>
				</header>
				<div className="todo-actions">
					{done ? (
						<p>
							<IconCheck />
							完了にしました。
						</p>
					) : (
						t.status === "snoozed" &&
						t.snoozeUntil !== null && (
							<p>
								<IconClock />
								{clock(t.snoozeUntil, now)}に戻ります
							</p>
						)
					)}
					<div className="draft-actions">
						{canAct(t, "dismiss") && <ActionButton {...props} type="dismiss" label="完了にする" className="primary" />}
						{canAct(t, "snooze") && <ActionButton {...props} type="snooze" label="スヌーズ" />}
						{canAct(t, "reopen") && (
							<ActionButton {...props} type="reopen" label={done ? "未対応に戻す" : "スヌーズを解除"} />
						)}
					</div>
					{props.error && <p className="error">{props.error}</p>}
				</div>
			</div>
		</section>
	);
}
