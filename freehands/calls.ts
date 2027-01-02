import {
	arr,
	bool,
	bytes,
	lit,
	method,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { freehands } from "./plugin.ts";

// A public label and destination, never a credential or arbitrary connection
// parameters. The server verifies the selection again when the user calls.
const Route = obj({
	id: str({ max: 64 }),
	protocol: oneOf("codex", "live", "realtime"),
	model: str({ max: 128 }),
	origin: str({ max: 2048 }),
	revision: str({ max: 64 }),
});
export type Route = Static<typeof Route>;
const Recognition = union([
	obj({ state: oneOf("quiet", "hearing", "unclear", "long", "reset") }),
	obj({ state: lit("final"), language: str({ max: 8 }), text: str({ max: 4096 }) }),
]);
export type Recognition = Static<typeof Recognition>;
const Input = union([
	obj({ state: oneOf("started", "paused", "quietLimit") }),
	obj({ state: lit("frame"), level: num(), seconds: num(), result: Recognition }),
	obj({ state: lit("clip"), pcm: bytes({ max: 896000 }) }),
]);
export type Input = Static<typeof Input>;
const id = str({ min: 36, max: 36 });
const sdp = str({ min: 1, max: 65536 });
export const Calls = freehands.remote(
	"calls",
	{
		version: 6,
		params: { session: SessionId, conversation: ConversationKey },
		hostAddress: () => Server(),
		admission: obj({}),
		state: {},
		methods: {
			list: method(obj({}), obj({ routes: arr(Route), invalid: bool() })),
			listen: method(
				obj({ id, mac: opt(bool()) }),
				union([oneOf("ready", "rust", "blocked", "busy", "unavailable", "device"), obj({ pair: str({ max: 6 }) })]),
			),
			authorize: method(obj({ id, record: bool() }), bool()),
			capture: method(obj({ id, action: oneOf("start", "read", "pause", "finish") }), nullable(Input)),
			outputMuted: method(obj({ id }), bool()),
			feed: method(obj({ id, pcm: bytes({ max: 32768 }) }), nullable(Recognition)),
			transcribe: method(
				obj({ id, pcm: bytes({ max: 896000 }) }),
				nullable(obj({ language: str({ max: 8 }), text: str({ max: 4096 }) })),
			),
			start: method(
				obj({ id, route: Route, offer: sdp }),
				union([
					obj({ kind: lit("ok"), answer: sdp }),
					obj({ kind: oneOf("blocked", "config", "busy", "codex", "auth", "rate", "provider", "timeout") }),
				]),
			),
			check: method(obj({ id }), bool()),
			end: method(obj({ id })),
		},
	},
	{ linger: false },
);
