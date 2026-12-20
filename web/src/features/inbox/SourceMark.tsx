import { IconCheckbox } from "../../ui/icons.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";
import { kindLabel, type Source } from "./inbox.ts";

export function SourceMark({ source, labelled = false }: { source: Source; labelled?: boolean }) {
	if (source === "slack") return <ServiceMark service={source} labelled={labelled} />;
	return (
		<span className="manual-mark">
			<IconCheckbox />
			<span className={labelled ? undefined : "sr-only"}>{kindLabel(source)}</span>
		</span>
	);
}
