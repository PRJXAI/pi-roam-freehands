import { defineFacet, type ParamsOf, type PersonId, Translations } from "@earendil-works/pi-roam/v1";
import { AgentConversation, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { type ConversationView, PageConnection, useHeld, useMe, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { usePaneShown } from "@earendil-works/pi-roam/v1/web/layout";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useSyncExternalStore } from "react";
import type { Calls } from "./calls.ts";
import { Live } from "./live.tsx";
import { messages } from "./messages.ts";
import { freehands } from "./plugin.ts";

type Target = {
	where: ComposerButtonProps["where"];
	params: ParamsOf<typeof Calls>;
	person: PersonId;
	focus: ComposerButtonProps["focus"];
};
function VoiceButton({ where, focus }: ComposerButtonProps) {
	const { session, conversation } = where;
	const me = useMe();
	const shown = usePaneShown();
	// The server independently checks the exact admitted origin and privileges.
	if (
		!shown ||
		!session ||
		!conversation ||
		me?.kind !== "person" ||
		!me.owner ||
		location.protocol !== "http:" ||
		!["localhost", "127.0.0.1"].includes(location.hostname)
	)
		return null;
	return (
		<Connection
			key={JSON.stringify([me.person, session, conversation])}
			where={where}
			params={{ session, conversation }}
			person={me.person}
			focus={focus}
		/>
	);
}

// The browser can go offline before the live Pi connection notices.
function followNetwork(changed: () => void) {
	window.addEventListener("offline", changed);
	window.addEventListener("online", changed);
	return () => {
		window.removeEventListener("offline", changed);
		window.removeEventListener("online", changed);
	};
}

function Connection({ params, person, focus, where }: Target) {
	const feed = useHeld(AgentConversation, params, ["view"]);
	const choice = useHeld(ConversationChoice, params, ["archived"]);
	const connection = useRegistry(PageConnection);
	const online = useSyncExternalStore(followNetwork, () => navigator.onLine);
	const offline = !online || (connection !== undefined && connection !== "connected");
	if (feed.kind !== "ready" || choice.kind !== "ready") return null;
	const view = feed.held.data.view as ConversationView | null;
	if (!view || !feed.held.can.send || choice.held.data.archived !== false) return null;
	return (
		<Live
			where={where}
			params={params}
			sender={feed.held.can.send}
			view={view}
			person={person}
			focus={focus}
			offline={offline}
		/>
	);
}
export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, { slot: "controls", part: freehands.id("voice"), component: VoiceButton });
});
