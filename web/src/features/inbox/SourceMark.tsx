import { IconCheckbox } from "../../ui/icons.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";
import type { Source } from "./inbox.ts";

export function SourceMark({ source, labelled = false }: { source: Source; labelled?: boolean }) {
	if (source === "slack") return <ServiceMark service={source} labelled={labelled} />;
	return (
		<span className="manual-mark">
			<IconCheckbox />
			<span className={labelled ? undefined : "sr-only"}>自分のToDo</span>
		</span>
	);
}
