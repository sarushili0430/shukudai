import { SERVICES, type Service } from "./services.ts";

export function ServiceMark({ service, labelled = false }: { service: Service; labelled?: boolean }) {
	const { name } = SERVICES[service];
	return (
		<span className="service" title={labelled ? undefined : name}>
			<img src={`/services/${service}.svg`} alt={labelled ? "" : name} width="16" height="16" />
			{labelled && name}
		</span>
	);
}
