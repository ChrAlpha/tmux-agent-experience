// Drives one of tmag's extensions for Pi or oh-my-pi (node extension.mjs HOST
// EXTENSION) through a scenario of that host's events, with the context its
// handlers see, as TestExtensionsReport runs it. The extension's reports go
// to the tmag its hook command finds. oh-my-pi also gets a second API, as a
// subagent does, to check that only the main instance owns the inbox.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { pathToFileURL } from "node:url";

const [host, extension] = process.argv.slice(2);
const uid = process.getuid?.();
const base = uid === undefined ? "" : `/tmp/tmag-${uid}`;
const dir = uid === undefined ? "" : `${base}/inbox`;
const inbox = uid === undefined ? "" : `${dir}/${host}-${process.pid}.sock`;
const stale = uid === undefined ? "" : `${dir}/${host}-999999.sock`;
if (uid !== undefined) {
	for (const path of [base, dir]) {
		try {
			mkdirSync(path, { mode: 0o700 });
		} catch (err) {
			if (err.code !== "EEXIST") throw err;
		}
	}
	try {
		unlinkSync(stale);
	} catch {}
	// A refusing socket younger than a minute must survive the inbox's sweep.
	// A child that is killed leaves its socket path behind, refusing.
	const child = spawn(process.execPath, ["-e", 'const { createServer } = require("node:net"); createServer().listen(process.env.TMAG_STALE, () => {}); setInterval(() => {}, 1000);'], {
		env: { ...process.env, TMAG_STALE: stale },
		stdio: "ignore",
	});
	for (let n = 0; n < 200 && !existsSync(stale); n++) await new Promise((resolve) => setTimeout(resolve, 10));
	if (!existsSync(stale)) {
		child.kill("SIGKILL");
		throw new Error(`no stale socket at ${stale}`);
	}
	const exited = new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) resolve();
		else child.once("exit", resolve);
	});
	child.kill("SIGKILL");
	await exited;
}

const hookLog = process.env.TMAG_LOG ?? "";
const calls = process.env.TMAG_CALLS ?? "";
let formatUser;
let releaseIdle;
const makeApi = (name) => {
	const handlers = new Map();
	return {
		name,
		handlers,
		on: (event, handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
		registerMarkdownTransformer: (render, options) => {
			if (options.messageTypes.includes("user")) formatUser = render;
		},
		sendUserMessage: (content, options) => {
			if (content === "reject-before-start") return Promise.reject(new Error("prompt dropped"));
			if (calls) appendFileSync(calls, JSON.stringify({ api: name, text: String(content), ...(options ? { options } : {}) }) + "\n");
			if (host === "omp" && content === "send-idle") {
				return new Promise((resolve) => {releaseIdle = resolve; });
			}
			return Promise.resolve();
		},
	};
};
const main = makeApi("main");
const child = host === "omp" ? makeApi("child") : undefined;
const mod = await import(pathToFileURL(extension).href);
mod.default(main);
if (child) mod.default(child);

// A session as the host keeps it: entries up a branch from the leaf.
let id = "s1";
let idle = true;
const entries = [];
const append = (entry) => entries.push({ id: `e${entries.length}`, parentId: entries.at(-1)?.id ?? null, ...entry });
const sessionManager = {
	getSessionId: () => id,
	getSessionFile: () => `/sessions/${id}.jsonl`,
	getLeafEntry: () => entries.at(-1),
	getEntry: (entryId) => entries.find((e) => e.id === entryId),
};
let aborts = 0;
let finishLocal;
const openDialog = (kind, title, fallback, opts) => {
	const signal = opts?.signal;
	return new Promise((resolve) => {
		let done = false;
		const finish = (value) => {
			if (done) return;
			done = true;
			if (finishLocal === finish) finishLocal = undefined;
			signal?.removeEventListener("abort", onAbort);
			resolve(value);
			void emit("ui_prompt_end");
		};
		const onAbort = () => finish(fallback);
		finishLocal = finish;
		void emit("ui_prompt_start", { kind, title });
		if (signal?.aborted) {
			onAbort();
			return;
		}
		signal?.addEventListener("abort", onAbort, { once: true });
	});
};
const ui = {
	confirm: (title, _message, opts) => openDialog("confirm", title, false, opts),
	select: (title, _options, opts) => openDialog("select", title, undefined, opts),
	input: (title, _placeholder, opts) => openDialog("input", title, undefined, opts),
};
const ctx = (extra = {}) => ({
	cwd: "/work",
	mode: "tui",
	isIdle: () => idle,
	abort: () => {
		aborts += 1;
	},
	...(host === "pi" ? { ui } : {}),
	sessionManager,
	...extra,
});
const sub = { agent: { kind: "sub" } };

async function emit(name, event = {}, extra, api = main) {
	for (const handler of api.handlers.get(name) ?? []) await handler({ type: name, ...event }, ctx(extra));
}

/** Waits for the main instance's inbox to listen. */
async function waitInbox() {
	for (let n = 0; n < 200 && !existsSync(inbox); n++) await new Promise((resolve) => setTimeout(resolve, 10));
	if (!existsSync(inbox)) throw new Error(`no inbox at ${inbox}`);
}

const seenPrompts = new Set();
/** Polls $TMAG_LOG for a new Pi ui_prompt_start hook's prompt_id. */
async function waitPromptId() {
	const prefix = "hook pi ";
	for (let n = 0; n < 200; n++) {
		if (hookLog && existsSync(hookLog)) {
			const lines = readFileSync(hookLog, "utf8").split("\n");
			for (let i = lines.length - 1; i >= 0; i--) {
				if (!lines[i].startsWith(prefix)) continue;
				try {
					const payload = JSON.parse(lines[i].slice(prefix.length));
					if (payload.hook_event_name !== "ui_prompt_start") continue;
					if (typeof payload.prompt_id === "string" && payload.prompt_id && !seenPrompts.has(payload.prompt_id)) {
						seenPrompts.add(payload.prompt_id);
						return payload.prompt_id;
					}
					break;
				} catch {}
			}
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("no ui_prompt_start prompt_id in hook log");
}

/** Reads one answer line from an open inbox connection. */
function readAnswer(conn) {
	let buffer = "";
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("no inbox answer")), 2_000);
		conn.setEncoding("utf8");
		conn.on("data", (chunk) => {
			buffer += chunk;
			const at = buffer.indexOf("\n");
			if (at >= 0) {
				clearTimeout(timer);
				resolve(buffer.slice(0, at));
			}
		});
		conn.on("error", reject);
	});
}

/** Sends one request line and waits for its parsed answer. */
async function exchange(request) {
	const conn = connect(inbox);
	await new Promise((resolve, reject) => {
		conn.once("connect", resolve);
		conn.once("error", reject);
	});
	const answer = readAnswer(conn);
	conn.write(JSON.stringify(request) + "\n");
	const reply = await answer;
	conn.end();
	return JSON.parse(reply);
}

/** Sends one message for session and waits for it to be taken. */
async function deliver(text, session = id) {
	const parsed = await exchange({ send: text, session });
	if (!parsed.ok) throw new Error(`send refused: ${parsed.error}`);
}

/** Asks the extension to stop session's turn. */
function interrupt(session = id) {
	return exchange({ interrupt: true, session });
}

/** The inbox close unlinks its socket. */
function closed() {
	if (existsSync(inbox)) throw new Error(`inbox not unlinked: ${inbox}`);
}

/** An incomplete request is destroyed by close, not left to its timer. */
async function stalledAtClose() {
	const stalled = connect(inbox);
	stalled.on("error", () => {});
	await new Promise((resolve, reject) => {
		stalled.once("connect", resolve);
		stalled.once("error", reject);
	});
	stalled.unref?.();
	const gone = new Promise((resolve) => stalled.once("close", resolve));
	stalled.write('{"send":"incomplete"');
	await emit("session_shutdown", host === "pi" ? { reason: "quit" } : {});
	closed();
	await Promise.race([gone, new Promise((_, reject) => setTimeout(() => reject(new Error("a stalled inbox connection survived close")), 1_000))]);
}

const user = (text) => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() + entries.length });
const assistant = (stopReason) => ({ role: "assistant", content: [{ type: "text", text: "secret reply" }], stopReason });

append({ type: "message", message: user("an earlier prompt") });
append({ type: "message", message: assistant("stop") });
if (host === "pi") {
	await emit("session_start", { reason: "resume" });
	await waitInbox();
	if (uid !== undefined && !existsSync(stale)) throw new Error("a fresh refusing socket was removed");
	const changedInterrupt = await interrupt("s-other");
	if (changedInterrupt.ok !== false || changedInterrupt.refused !== "changed" || aborts !== 0)
		throw new Error(`an interrupt for another session was not refused: ${JSON.stringify(changedInterrupt)}`);
	const idleInterrupt = await interrupt();
	if (idleInterrupt.ok !== false || idleInterrupt.refused !== "idle" || aborts !== 0)
		throw new Error(`an idle interrupt was not refused: ${JSON.stringify(idleInterrupt)}`);
	const header = "[tmag] From codex s2, another agent. No answer needed.";
	if (!formatUser || formatUser(header + "\nhello", { messageType: "user" }) !== "**[tmag]** From codex s2, another agent. No answer needed.  \nhello") throw new Error("missing peer styling");
	if (formatUser("hello", { messageType: "user" }) !== "hello" || formatUser(header, { messageType: "assistant" }) !== header) throw new Error("styled ordinary content");
	await deliver("send-idle");
	// A prompt: Pi records the user message once the handlers return.
	idle = false;
	await emit("before_agent_start", { messageType: "user", prompt: "secret prompt" });
	await emit("agent_start");
	await emit("message_end", { message: { role: "system", content: "" } });
	const prompt = user("secret prompt");
	await emit("message_end", { message: prompt });
	append({ type: "message", message: prompt });
	await emit("tool_execution_start", { toolCallId: "c1", toolName: "bash", args: { command: "secret" } });
	await deliver("send-running");
	const workedInterrupt = await interrupt();
	if (workedInterrupt.ok !== true || aborts !== 1) throw new Error(`a working interrupt was not delivered: ${JSON.stringify(workedInterrupt)}`);
	await emit("tool_execution_start", { toolCallId: "c2", toolName: "read", parentToolCallId: "c1" });
	await emit("tool_execution_end", { toolCallId: "c2", toolName: "read", parentToolCallId: "c1" });
	const check = (ok, msg, value) => {
		if (!ok) throw new Error(`${msg}: ${JSON.stringify(value)}`);
	};
	const pendingConfirm = ui.confirm("secret confirm", "secret confirm message");
	const confirmId = await waitPromptId();
	await emit("ui_prompt_start", { kind: "select" }); // nested in the first
	const shownConfirm = await exchange({ session: id, request: confirmId });
	check(
		shownConfirm.ok === true && shownConfirm.tool === "confirm" && shownConfirm.input?.title === "secret confirm" && shownConfirm.input?.message === "secret confirm message",
		"confirm request mismatch",
		shownConfirm,
	);
	const allowedConfirm = await exchange({ session: id, request: confirmId, decision: { behavior: "allow" } });
	check(allowedConfirm.ok === true, "confirm decision refused", allowedConfirm);
	const confirmed = await pendingConfirm;
	check(confirmed === true, "confirm did not resolve true", confirmed);
	const staleDecision = await exchange({ session: id, request: confirmId, decision: { behavior: "allow" } });
	check(staleDecision.ok === false && (staleDecision.refused === "changed" || staleDecision.refused === "unsupported"), "stale confirm decision was not refused", staleDecision);

	const pendingSelect = ui.select("secret select", ["secret choice A", "secret choice B"]);
	const selectId = await waitPromptId();
	const shownSelect = await exchange({ session: id, request: selectId });
	check(
		shownSelect.ok === true && shownSelect.tool === "select" && shownSelect.input?.title === "secret select" && shownSelect.input?.options?.join(",") === "secret choice A,secret choice B",
		"select request mismatch",
		shownSelect,
	);
	const badSelect = await exchange({ session: id, request: selectId, decision: { behavior: "allow", answers: { "secret select": "wrong" } } });
	check(badSelect.ok === false && badSelect.refused === "invalid", "invalid select answer was not refused", badSelect);
	const okSelect = await exchange({ session: id, request: selectId, decision: { behavior: "allow", answers: { "secret select": "secret choice B" } } });
	check(okSelect.ok === true, "select decision refused", okSelect);
	const selected = await pendingSelect;
	check(selected === "secret choice B", "select did not resolve exact label", selected);

	const pendingInput = ui.input("secret input", "secret placeholder");
	const inputId = await waitPromptId();
	const shownInput = await exchange({ session: id, request: inputId });
	check(
		shownInput.ok === true && shownInput.tool === "input" && shownInput.input?.title === "secret input" && shownInput.input?.placeholder === "secret placeholder",
		"input request mismatch",
		shownInput,
	);
	const okInput = await exchange({ session: id, request: inputId, decision: { behavior: "allow", answers: { "secret input": "secret text" } } });
	check(okInput.ok === true, "input decision refused", okInput);
	const entered = await pendingInput;
	check(entered === "secret text", "input did not resolve exact text", entered);

	const pendingDeny = ui.confirm("secret deny", "secret deny message");
	const denyId = await waitPromptId();
	const denied = await exchange({ session: id, request: denyId, decision: { behavior: "deny" } });
	check(denied.ok === true, "deny decision refused", denied);
	const denyResult = await pendingDeny;
	check(denyResult === false, "deny did not cancel confirm", denyResult);

	const pendingLocal = ui.input("secret local", "secret hint");
	const localId = await waitPromptId();
	finishLocal("secret local value");
	const localResult = await pendingLocal;
	check(localResult === "secret local value", "local close did not return local value", localResult);
	const expiredShow = await exchange({ session: id, request: localId });
	check(expiredShow.ok === false && expiredShow.refused === "changed", "locally closed dialog show was not refused", expiredShow);
	const expiredDecide = await exchange({ session: id, request: localId, decision: { behavior: "allow", answers: { "secret local": "late" } } });
	check(expiredDecide.ok === false && expiredDecide.refused === "changed", "locally closed dialog decision was not refused", expiredDecide);
	await emit("tool_execution_end", { toolCallId: "c1", toolName: "bash" });
	append({ type: "message", message: assistant("stop") });
	await emit("agent_settled", { aborted: false });
	// A run an extension's message starts.
	await emit("before_agent_start", { messageType: "custom" });
	await emit("agent_start");
	await emit("agent_settled", { aborted: true });
	// A prompt that no user message carries, then a failed response.
	await emit("before_agent_start", { messageType: "user" });
	await emit("agent_start");
	append({ type: "message", message: assistant("error") });
	await emit("message_end", { message: assistant("error") });
	await emit("agent_settled", { aborted: false });
	// A dialog the person opens while Pi is idle.
	idle = true;
	await emit("ui_prompt_start", { kind: "select" });
	await emit("ui_prompt_end");
	// Compaction events, and a failure that may come without one before it.
	await emit("session_before_compact", { reason: "manual" });
	await emit("session_compact", { reason: "manual" });
	await emit("session_compact_failed", { reason: "auto", willRetry: false });
	await stalledAtClose();
	try {
		unlinkSync(stale);
	} catch {}
} else {
	await emit("session_start");
	await waitInbox();
	if (uid !== undefined && !existsSync(stale)) throw new Error("a fresh refusing socket was removed");
	const bad = await exchange({ send: "bad", session: id, attribution: "bogus" });
	if (bad.ok) throw new Error("invalid attribution");
	const rejected = await exchange({ send: "reject-before-start", session: id });
	if (rejected.ok || !rejected.error.includes("prompt dropped")) throw new Error("unreported rejection");
	let taken = false;
	const accepted = exchange({ send: "send-idle", session: id, attribution: "agent" }).then((r) => { taken = r.ok; });
	for (let i = 0; i < 100 && !releaseIdle; i++) await new Promise((resolve) => setTimeout(resolve, 5));
	if (!releaseIdle) throw new Error("no idle send");
	const delivered = { ...user("send-idle"), attribution: "agent" };
	await emit("message_end", { message: delivered }, sub, child);
	await new Promise((resolve) => setTimeout(resolve, 25));
	if (taken) throw new Error("unrelated message acknowledged delivery");
	append({ type: "message", message: delivered });
	await emit("message_end", { message: delivered });
	await accepted;
	if (!taken) throw new Error("admission was not acknowledged");
	releaseIdle();
	// Subagents run the extension too: a second API is bound to the child's
	// context, and its instance must not take the main inbox.
	await emit("tool_execution_start", { toolCallId: "x1", toolName: "bash" }, sub, child);
	// A prompt: oh-my-pi records the user message before reporting it.
	idle = false;
	await emit("before_agent_start", { reason: "prompt", prompt: "secret prompt" });
	await emit("agent_start");
	const prompt = user("secret prompt");
	append({ type: "message", message: prompt });
	await emit("message_end", { message: { ...prompt } });
	await emit("tool_execution_start", { toolCallId: "c1", toolName: "ask" });
	await emit("tool_execution_end", { toolCallId: "c1", toolName: "ask" });
	await emit("tool_execution_start", { toolCallId: "c2", toolName: "bash" });
	await emit("tool_approval_requested", { toolCallId: "c2", toolName: "bash" });
	await deliver("send-running");
	const unsupported = await interrupt();
	if (unsupported.ok !== false || unsupported.refused !== "unsupported")
		throw new Error(`oh-my-pi interrupt was not refused: ${JSON.stringify(unsupported)}`);
	await emit("tool_approval_resolved", { toolCallId: "c2", toolName: "bash", approved: true });
	await emit("tool_execution_end", { toolCallId: "c2", toolName: "bash" });
	append({ type: "message", message: assistant("stop") });
	await emit("agent_end", { willContinue: true });
	await emit("agent_end", { willContinue: true, awaitingAsyncWork: true });
	// A send opened for s1 is refused once the manager serves s2, even
	// before the switch event: the connection is already open, and the
	// request completes after the manager changed.
	const pending = connect(inbox);
	await new Promise((resolve, reject) => {
		pending.once("connect", resolve);
		pending.once("error", reject);
	});
	const partial = JSON.stringify({ send: "old session", session: id });
	pending.write(partial.slice(0, -1));
	id = "s2";
	const answer = readAnswer(pending);
	pending.write("}\n");
	const refused = JSON.parse(await answer);
	if (refused.ok !== false || refused.refused !== "changed") throw new Error(`an old session was not refused: ${JSON.stringify(refused)}`);
	pending.end();
	// /branch moves to a new session, and a contested session to another
	// without a word.
	await emit("session_branch", { reason: "branch" });
	id = "s3";
	await emit("before_agent_start", { reason: "revive" });
	await emit("agent_start");
	await emit("agent_end", {});
	await stalledAtClose();
}
try {
	unlinkSync(stale);
} catch {}
