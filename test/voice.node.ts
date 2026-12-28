import { BACKGROUND_CONTEXT as ctx, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { caseServer, owner, thingsStore } from "@earendil-works/pi-roam/v1/testing";

export function server() {
	return { options: {} };
}

export async function voiceSession(workspace: WorkspaceId) {
	const test = caseServer();
	const by = await owner(test, ctx);
	const store = await thingsStore(test.host, ctx);
	return sessionOf(
		await store.makeWorkspace(
			{
				workspace,
				kind: SessionWorkspace.name,
				name: "Voice",
				by: { kind: "person", person: by.person },
				input: { shared: true },
			},
			ctx,
		),
	);
}
