// The Roam side: one socket to one session and its branches. Public /v1 names only.
import { isDeepStrictEqual } from "node:util";
import * as v1 from "@earendil-works/pi-roam/v1";
import { builtInKindOf, CompatibleKind, ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { AgentConversation, AgentKind, ConversationChoice, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { WebSocket } from "ws";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { mentionPart, rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { Fork, Summary, Tree } from "../../tree/contract.ts";
import { inTime } from "./connection.mjs";
import { line } from "./mirror.mjs";
import { NAMES } from "./names.mjs";

const ctx = v1.BACKGROUND_CONTEXT;

/** Calls on(value) now and at each change, when there is a value. `nulls`: null is a value too. */
async function follow(member, on, onError, nulls = false) {
	const read = () => {
		let value;
		try {
			value = member.value;
		} catch (error) {
			return onError(error);
		}
		if (value !== undefined && (nulls || value !== null)) on(value);
	};
	(await member.watch(ctx)).start(async () => read());
	read();
}

/** The value of a member now, null too. Roam sends no more of it. */
async function valueOf(member) {
	const watch = await member.watch(ctx);
	const { value } = watch;
	await watch.stop();
	return value;
}
/** For a new session. No folder: Roam makes a scratch folder. */
const inputOf = (model, folder) => ({ model, location: folder && { kind: "folder", location: folder } });

/** The sessions that this person may see, also in projects, with the time of the last change. */
async function sessionsOf(host) {
	const all = { under: v1.PI_WORKSPACE, kind: SessionWorkspace.name, containers: false, makes: "", activity: true };
	const places = await host.get(v1.RolePlaces, all, ctx);
	const { rows } = await valueOf(places.list);
	places.release();
	return rows;
}

/** The contract of a kind of model provider. Roam refuses one that differs from its own; then that provider has no models here. */
function providerOf(kind) {
	if (kind === CompatibleKind.name) return CompatibleKind.contract;
	const at = kind.lastIndexOf(".");
	const [plugin, name] = [kind.slice(0, at), kind.slice(at + 1)];
	const own = plugin === "pi.providers" && builtInKindOf(name);
	const plain = { implements: ModelProvider, version: 1, ticks: {}, input: v1.obj({}) };
	return (own || v1.plugin(plugin).thing(name, plain)).contract;
}

const readOnly = () => {
	throw new Error("you may only read this session");
};

/** Before a connection opens: without TLS, the token must not leave this machine. */
function checkAddress(url) {
	const { protocol, hostname } = URL.parse(url) ?? {};
	if (!hostname) throw new Error(`--url is not a web socket address: ${url}`);
	if (protocol !== "wss:" && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname))
		throw new Error(`${protocol}//${hostname} sends the token without encryption. Use wss:// for another machine.`);
}

/** Trying again helps, but not after a refusal: the token or the right is not good. */
const attachError = (text, refused) => Object.assign(new Error(text), { refused });

/**
 * Opens a connection. `heartbeat`: how long a silent link is good; after `ping` ms (15 s) this side asks, and after
 * `close` ms (30 s) the link is lost. `ready(what, ...works)` gives the first result of the works. Else it closes the
 * connection, and the error has `refused`.
 */
async function openHost({ url, token, timeout = 15_000, heartbeat }) {
	checkAddress(url);
	let lastError;
	const onError = (error) => (lastError = error?.error ?? error);
	const host = v1.createHost({ onError, heartbeat });
	await host.load([], ctx);
	const headers = { authorization: `Bearer ${token}` };
	// On a dead network no close frame comes back, so do not wait long for it.
	const socket = new WebSocket(url, v1.LINK_PROTOCOL, { headers, closeTimeout: 1000 });
	socket.addEventListener("error", onError);
	const closed = new Promise((resolve) => socket.addEventListener("close", () => resolve()));
	host.connect(v1.webSocketLink(socket), { principal: { kind: "server" } }, ctx);
	const lost = closed.then(() => {
		const wrongToken = lastError?.message === "Unexpected server response: 401";
		throw attachError("Roam closed the connection. Check --url and PI_ROAM_TOKEN.", wrongToken);
	});
	lost.catch(() => {});
	const ready = async (what, ...works) => {
		let timer;
		const late = new Promise((_, reject) => {
			const why = () => (lastError ? `: ${lastError.message ?? lastError}` : "");
			timer = setTimeout(() => reject(attachError(`Roam did not ${what}${why()}`, false)), timeout);
		});
		try {
			return await Promise.race([...works, late, lost]);
		} catch (error) {
			socket.close();
			throw error;
		} finally {
			clearTimeout(timer);
		}
	};
	return { host, socket, closed, onError, ready };
}

/** The sessions for a start without a session id. */
export async function listSessions(server) {
	const { host, socket, ready } = await openHost(server);
	const sessions = await ready("show the sessions", sessionsOf(host));
	socket.close();
	return sessions;
}

/** If the server has a thing of a plugin, by the state of its reference; undefined if that does not tell it. */
export function isServed({ kind, cause }) {
	if (kind === "live") return true;
	const { code, message = "" } = cause?.error ?? {};
	return code === "contract_mismatch" || message.endsWith("is not served here") ? false : undefined;
}

/** Connects to a session and finds its main conversation. `limit`: how many ms a call that must end waits (inTime). */
export async function attach({ session, limit, ...server }) {
	const { host, socket, closed, onError, ready } = await openHost(server);
	const first = (member, ready) =>
		new Promise((resolve, reject) => follow(member, (v) => ready(v) && resolve(v), onError).catch(reject));
	let agent;
	let main;
	let changed = () => {};
	const { promise: denied, reject: deny } = Promise.withResolvers();
	const hold = (type, params) => {
		const ref = host.hold(type, params, ctx);
		const look = ({ cause }) =>
			cause?.kind === "denied" && deny(attachError(`Roam did not open the session ${session}: ${cause.error.message}`, true));
		follow(ref.state, look, onError).catch(onError);
		return ref;
	};
	const open = async () => {
		const things = hold(v1.ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const { rows } = await first(things.list, (list) => list.rows.length > 0);
		agent = hold(AgentKind.contract, { workspace: session, thing: v1.idOf(AgentKind, rows[0]) });
		await first(agent.main, (key) => {
			main = key;
			changed();
			return true;
		});
	};
	await ready(`open the session ${session}`, open(), denied);
	denied.catch(() => socket.close()); // Roam took the right away: the next attach ends with the reason

	/** One conversation of the session. */
	const conversationOf = (key) => {
		const conversation = host.hold(AgentConversation, { session, conversation: key }, ctx);
		return {
			onView: (on) => follow(conversation.view, on, onError),
			// A person who may only read has no `returned`, `submit` and `abort`. Roam says so with the first view.
			onReturned: async (on) => conversation.returned && follow(conversation.returned, on, onError),
			/** The model of the branch: `{ provider, model, thinking }`, or null. */
			onModel: (on) => {
				const choice = host.hold(ConversationChoice, { session, conversation: key }, ctx);
				return follow(choice.model, on, onError, true);
			},
			setModel: (model) => agent.setModel({ conversation: key, model }, ctx),
			compact: (instructions) => conversation.compact({ instructions }, ctx),
			cancelCompaction: async (task) => (conversation.cancelCompaction ?? readOnly)({ task }, ctx),
			/** `text`: also the parts of partsOf (mentions.mjs). */
			submit: async (text, whenBusy, requestId) =>
				(conversation.submit ?? readOnly)({ parts: [text].flat(), whenBusy, requestId }, ctx),
			abort: async () => (conversation.abort ?? readOnly)(ctx),
			/** Takes a queued text of this person out of the queue: "withdrawn", or "gone" if it is not there. */
			withdraw: async (item) => (conversation.withdraw ?? readOnly)({ item }, ctx),
			/** The same for a text that a Stop took out of the queue: true, or false if it is not there. */
			take: async (item) => (conversation.take ?? readOnly)({ item }, ctx),
			/** The id of the newest entry; 0 for an empty conversation. */
			newest: async () => (await conversation.entries({ order: "descending", limit: 1 }, ctx)).items[0]?.id ?? 0,
			/** The entries with the ids `minEntry` to `maxEntry`, the oldest first; all entries without them. */
			async history(minEntry, maxEntry) {
				const all = [];
				for (let more = true; more; ) {
					const range = { order: "ascending", limit: 100, minEntry, maxEntry };
					const page = await inTime(conversation.entries(range, ctx), limit);
					all.push(...page.items);
					minEntry = all.at(-1)?.id + 1;
					more = page.more && page.items.length > 0;
				}
				return all;
			},
		};
	};
	let person;
	follow(host.hold(v1.Me, {}, ctx).me, (me) => (person = me.person), onError).catch(onError);
	const branches = new Map();
	const branch = (key) => branches.get(key) ?? branches.set(key, conversationOf(key)).get(key);
	/** If the server has a part of the plugin: true or false as Roam told it last; undefined before that. */
	const servedBy = (ref) => {
		let told;
		follow(ref.state, (state) => (told = isServed(state)), onError).catch(onError);
		return () => told;
	};
	const tree = host.hold(Tree, { session }, ctx);
	const forks = host.hold(Fork, {}, ctx);
	const summary = host.hold(Summary, { session }, ctx);

	const workspace = host.hold(v1.Workspace, { workspace: session }, ctx);
	let name = "";
	let named = () => {};
	const onInfo = (info) => {
		name = line(info.name);
		named();
	};
	follow(workspace.info, onInfo, onError).catch(onError);

	let [providers, modelsOf] = []; // undefined before Roam told them
	let offered = () => {};
	const { listed, complete } = host.hold(SessionModels, { workspace: session, agents: "own" }, ctx);
	const { list } = host.hold(v1.ThingsList, { workspace: session, kind: ModelProvider.name, from: "" }, ctx);
	const onListed = ({ rows }) => {
		providers = rows;
		offered();
	};
	follow(listed, onListed, onError).catch(onError);
	const onList = ({ rows }) => {
		modelsOf ??= new Map();
		for (const { thing, kind } of rows.filter((row) => !modelsOf.has(row.thing))) {
			modelsOf.set(thing, undefined);
			const { models, state } = host.hold(providerOf(kind), { workspace: session, thing }, ctx);
			const onModels = (value) => {
				modelsOf.set(thing, value.rows);
				offered();
			};
			follow(models, onModels, onError).catch(onError);
			follow(state, (now) => isServed(now) === false && modelsOf.set(thing, []), onError).catch(onError);
		}
	};
	follow(list, onList, onError).catch(onError);

	/** Where the agent works, with its files and skills; null for no folder, undefined before Roam told it. */
	let place;
	const onLocation = (location) => {
		if (isDeepStrictEqual(location ?? undefined, place?.location)) return;
		for (const ref of place?.refs ?? []) ref.release();
		place = null;
		if (location === null) return;
		const { machine, folder } = location;
		const files = host.hold(Files, { workspace: session, machine }, ctx);
		const list = host.hold(NAMES.SkillsList, { workspace: session, machine, folder }, ctx);
		const at = (place = { location, files, refs: [files, list], isServed: servedBy(list) });
		follow(list.status, (status) => (at.status = status), onError).catch(onError);
		follow(list.skills, ({ rows }) => (at.skills = rows), onError).catch(onError);
	};
	follow(agent.location, onLocation, onError, true).catch(onError);
	/** The names of the skills with their mentions; undefined before Roam told them, false if it does not show them. */
	const skills = () => {
		if (place === null || place?.status === "failed" || place?.isServed() === false) return false;
		if (place?.status !== "found" || !place.skills) return;
		return place.skills.map(({ name, description }) => {
			const label = line(name);
			return { label, description: line(description), mention: mentionPart(NAMES.SkillMention, { name }, label) };
		});
	};

	return {
		...{ closed, limit, skills },
		/** The files and the skills for a text after "@", the best first. */
		async names(query) {
			if (!place) return [];
			const { location, files } = place;
			const { machine, folder } = location;
			const found = await files.search({ folder, query: query.slice(0, 200) }, ctx);
			const paths = found.files.map(({ path, kind, score }) => {
				const label = `${line(path)}${kind === "directory" ? "/" : ""}`;
				// shortcut: a machine with paths of POSIX; take the separator from Roam for a Windows machine.
				const subject = { machine, path: `${folder.replace(/\/$/, "")}/${path}` };
				return { label, score, mention: mentionPart(NAMES.FileMention, subject, label) };
			});
			const named = (skills() || []).map((skill) => ({ ...skill, score: rankLabel(query, skill.label) }));
			return [...paths, ...named.filter(({ score }) => score > 0)].sort((a, b) => b.score - a.score);
		},
		/** A place on Roam for 1 file of a message. Only the end of `put` is a proof that Roam has the file. */
		async newFile(name) {
			if (!place) throw new Error("the session has no folder");
			const { machine } = place.location;
			const file = await place.files.attach({ name }, ctx);
			return {
				async put(body, signal) {
					const address = new URL(file.url, server.url.replace(/^ws/, "http"));
					const { ok, status } = await fetch(address, { method: "PUT", body, signal, redirect: "error" });
					if (!ok) throw new Error(`its answer was ${status}`);
				},
				mention: (label) => mentionPart(NAMES.FileMention, { machine, path: file.path }, label),
			};
		},
		/** The id of the person; undefined before Roam told it. */
		person: () => person,
		/** The id of the session. */
		session,
		sessions: () => sessionsOf(host),
		/** Where the agent works; null for no folder. */
		folder: () => valueOf(agent.location),
		/** Makes a session beside this one, with this folder. Answers its id and name; undefined without the right. */
		async makeSession(model, folder) {
			const { parent } = await valueOf(workspace.info);
			const place = await host.get(v1.Workspace, { workspace: parent }, ctx);
			const now = await valueOf(workspace.info); // the last wait before the make, as in ../../tree/server.ts
			// Without `shared`, the place decides, and then all its people could read what came from a private session.
			const own = now?.present && !now.private ? {} : { shared: false };
			const input = { ...inputOf(model, folder), nameFromFirstMessage: true, ...own };
			const name = "New session";
			const made = await place.makeWorkspace?.({ kind: SessionWorkspace.name, name, input }, ctx);
			place.release();
			return made && { id: made.workspace, name };
		},
		/** The server has the plugin with the copy (servedBy). */
		hasFork: servedBy(forks),
		/** Copies the branch `from` up to entry `at` into a session beside this one. Answers its id and name. */
		async fork({ from, at }, model, folder) {
			const copy = { session, conversation: from, at, name: `${name.slice(0, 190)} (fork)`, input: inputOf(model, folder) };
			return { id: (await forks.fork(copy, ctx)).session, name: copy.name };
		},
		close: () => socket.close(),
		isOpen: () => socket.readyState === WebSocket.OPEN,
		/** The key of the active branch now. A client can miss values between 2 calls of `on`. */
		main: () => main,
		onMain: (on) => (changed = on),
		branch,
		/** The name of the session, clean, on 1 line. */
		name: () => name,
		onName: (on) => (named = on),
		mayRename: () => v1.withTicks(workspace, "rename") !== undefined,
		rename: (name) => workspace.setName({ name }, ctx),
		/** The models that this session may use, with the id and the name of their provider. */
		models: () =>
			(providers ?? []).flatMap(({ provider, name }) => (modelsOf?.get(provider) ?? []).map((info) => ({ ...info, provider, from: name }))),
		/** The same when Roam told all of them; undefined before. A provider that it refuses or does not show here has none. */
		allModels() {
			const waits = ({ provider }) => modelsOf.has(provider) && !modelsOf.get(provider);
			if (providers && modelsOf && complete.value && !providers.some(waits)) return this.models();
		},
		mayConfigure: () => v1.withTicks(agent, "configure") !== undefined,
		onModels: (on) => (offered = on),
		/** For the terminal part of a plugin: the plugin's own remote of this session. Roam's own have no guards of a send. */
		hold(contract) {
			if (contract.name.startsWith("pi.")) throw new Error(`An extension cannot hold ${contract.name}.`);
			return host.hold(contract, { session }, ctx);
		},
		tree: {
			isServed: servedBy(tree),
			/** Without the plugin, `on` is never called. */
			onBranches: (on) => void follow(tree.branches, on, onError).catch(onError),
			mayMove: () => v1.withTicks(tree, "configure") !== undefined,
			move: (target) => tree.move(target, ctx),
		},
		/** A part of the plugin that an older server does not have (summary.mjs). */
		summary: {
			isServed: servedBy(summary),
			move: async (target) => summary.move(target, ctx),
			start: async (question) => summary.start(question, ctx),
			ended: async (question) => summary.ended(question, ctx),
			cancel: async (question) => summary.cancel(question, ctx),
			knows: async (question) => summary.knows(question, ctx),
		},
		/** The branch that was active at the start. */
		...branch(main),
	};
}
