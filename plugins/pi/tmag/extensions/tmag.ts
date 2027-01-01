// tmag's sensor for Pi: reports the session's state to tmag, which shows it in
// tmux and lets other agents and clients see and prompt it. Runs `tmag hook
// pi` for each event that changes the state (see report.ts), under Pi's names
// for the events; tmag maps them in internal/adapter.
import { randomBytes } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	type Decision,
	inbox,
	InvalidDecision,
	lastStop,
	lastTurn,
	NoTurn,
	quietly,
	reporter,
	session,
	SessionChanged,
	type ShownDialog,
	turnOf,
	UnsupportedRequest,
} from "./report.ts";

// binpath.HookCommand("pi"): the tmux plugin's tmag, else tmag on PATH.
const hook = "for r in \"${TMUX_PLUGIN_MANAGER_PATH%/}\" \"$HOME/.tmux/plugins\" \"${XDG_CONFIG_HOME:-$HOME/.config}/tmux/plugins\"; do case $r in /*) t=\"$r/tmux-agent-experience/bin/tmag\"; [ -x \"$t\" ] && exec \"$t\" hook pi 2>/dev/null;; esac; done; t=$(command -v tmag) && exec \"$t\" hook pi 2>/dev/null; exit 0";

type DialogKind = "confirm" | "select" | "input";
type DialogOptions = { signal?: AbortSignal; timeout?: number };
interface DialogUI {
	confirm?(title: string, message: string, opts?: DialogOptions): Promise<boolean>;
	select?(title: string, options: string[], opts?: DialogOptions): Promise<string | undefined>;
	input?(title: string, placeholder?: string, opts?: DialogOptions): Promise<string | undefined>;
}
type PiContext = Parameters<typeof session>[0] & { ui?: DialogUI };

interface PendingDialog {
	id: string;
	session: string;
	tool: DialogKind;
	title: string;
	options?: string[];
	input: Record<string, unknown>;
	controller: AbortController;
	decided: boolean;
	result: boolean | string | undefined;
}

function showInput(kind: DialogKind, title: string, detail?: string, options?: string[]): Record<string, unknown> {
	const question: Record<string, unknown> = { question: title, ...(detail ? { header: detail } : {}) };
	if (kind === "confirm") {
		question.options = [{ label: "Confirm" }];
		return { title, ...(detail ? { message: detail } : {}), questions: [question] };
	}
	if (kind === "select") {
		question.options = (options ?? []).map((label) => ({ label }));
		return { title, options: options ?? [], questions: [question] };
	}
	return { title, ...(detail ? { placeholder: detail } : {}), questions: [question] };
}

function decideDialog(dialog: PendingDialog, decision: Decision): boolean | string | undefined {
	if (decision.behavior !== "allow" && decision.behavior !== "deny") throw new InvalidDecision("invalid decision behavior");
	if (decision.message !== undefined && decision.message !== "") throw new InvalidDecision("dialog decisions take no message");
	const answers = decision.answers;
	if (answers !== undefined && (!answers || typeof answers !== "object" || Array.isArray(answers))) {
		throw new InvalidDecision("invalid answers");
	}
	const entries = answers ? Object.entries(answers) : [];
	if (entries.some(([, v]) => typeof v !== "string")) throw new InvalidDecision("invalid answers");
	if (decision.behavior === "deny") {
		if (entries.length > 0) throw new InvalidDecision("answers go with allow only");
		return dialog.tool === "confirm" ? false : undefined;
	}
	if (dialog.tool === "confirm") {
		if (entries.length === 0 || (entries.length === 1 && entries[0][0] === dialog.title && entries[0][1] === "Confirm")) return true;
		throw new InvalidDecision("confirm takes no answers except Confirm");
	}
	if (entries.length !== 1 || entries[0][0] !== dialog.title) throw new InvalidDecision("expected one answer keyed by dialog title");
	const choice = entries[0][1];
	if (dialog.tool === "select" && !dialog.options?.includes(choice)) throw new InvalidDecision("answer is not one of the options");
	return choice;
}

export default function (pi: ExtensionAPI) {
	const { report, drained } = reporter(hook);
	// Only the rendered Markdown changes. A matching line is no proof of a
	// sender, and custom messages would lose the user entry naming the turn.
	pi.registerMarkdownTransformer?.((markdown, context) => {
		if (context.messageType !== "user") return markdown;
		return markdown.replace(/^\[tmag\] ((?:From |Reply from |Notice: )[^\n]*)(\n|$)/, (_, header, end) =>
			"**[tmag]** " + header + (end ? "  \n" : ""),
		);
	}, { messageTypes: ["user"] });
	// A send is a steer: Pi starts a turn with it when idle and joins the
	// running one when streaming. The session is read from the live manager
	// in the same step as the call, so a switch before its event is caught.
	let latest: PiContext | undefined;
	// Open in-turn confirm/select/input dialog held in memory only for remote
	// show and answer over the inbox.
	let pending: PendingDialog | undefined;
	// An extension's dialog is open during a turn, waiting on the user.
	let asking = false;
	let wrappedUi: DialogUI | undefined;
	const restorers: (() => void)[] = [];
	const restoreUI = () => {
		for (const restore of restorers.splice(0)) restore();
		wrappedUi = undefined;
	};
	const deliver = (text: string, session: string) => {
		const ctx = latest;
		const now = ctx?.sessionManager.getSessionId();
		if (!ctx || now !== session) throw new SessionChanged(now ? `this agent now serves ${now}` : "this agent serves no session");
		return pi.sendUserMessage(text, { deliverAs: "steer" });
	};
	// An interrupt stops the live session's turn, as Escape does, without a
	// key reaching a dialog the agent may have open.
	const abort = (session: string) => {
		const ctx = latest;
		const now = ctx?.sessionManager.getSessionId();
		if (!ctx || now !== session) throw new SessionChanged(now ? `this agent now serves ${now}` : "this agent serves no session");
		if (ctx.isIdle()) throw new NoTurn("this agent runs no turn to interrupt");
		ctx.abort();
	};
	const dialog = (sessionId: string, requestId: string, decision?: Decision): ShownDialog | void => {
		const ctx = latest;
		const now = ctx?.sessionManager.getSessionId();
		if (pending && (!ctx || now !== pending.session || ctx.isIdle())) pending = undefined;
		if (!ctx || now !== sessionId) throw new SessionChanged(now ? `this agent now serves ${now}` : "this agent serves no session");
		if (ctx.mode !== "tui") throw new UnsupportedRequest("dialog requests require tui mode");
		if (ctx.isIdle()) throw new SessionChanged("this agent has no open dialog");
		const current = pending;
		if (!current && asking) throw new UnsupportedRequest("answer this dialog in Pi");
		if (!current || current.decided || current.id !== requestId) throw new SessionChanged("dialog request is no longer open");
		if (!decision) return { tool: current.tool, input: current.input };
		const chosen = decideDialog(current, decision);
		current.decided = true;
		current.result = chosen;
		pending = undefined;
		current.controller.abort();
	};
	// The inbox serves from load; tmag learns its path only from a report,
	// and by then the latest ctx names the session a send, interrupt or dialog
	// request may reach. A failure to listen leaves its path undefined.
	const box = inbox("pi", deliver, abort, dialog);
	const payload = (ctx: Parameters<typeof session>[0]) => session(ctx, box.path);
	// A run a prompt of the user's starts is reported with the prompt's
	// message, which names its turn; any other run when it starts, and one
	// whose prompt turns out to be no user message when the run goes on.
	let prompted = false;
	const begin = (ctx: Parameters<typeof session>[0]) => {
		if (!prompted) return;
		prompted = false;
		report({ hook_event_name: "agent_start", ...payload(ctx) });
	};
	const runDialog = async (
		kind: DialogKind,
		ui: DialogUI,
		orig: (...args: unknown[]) => Promise<boolean | string | undefined>,
		args: unknown[],
	) => {
		const ctx = latest;
		const sid = ctx?.sessionManager.getSessionId();
		if (pending && pending.session !== sid) pending = undefined;
		if (!ctx || !sid || ctx.isIdle() || asking || pending) return orig.apply(ui, args);
		const [title, second, opts, ...rest] = args as [string, string | string[] | undefined, DialogOptions | undefined, ...unknown[]];
		if (opts?.signal?.aborted) return orig.apply(ui, args);
		const controller = new AbortController();
		const signal = opts?.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
		const options = kind === "select" ? [...(second as string[])] : undefined;
		const detail = kind !== "select" && typeof second === "string" && second ? second : undefined;
		const current: PendingDialog = {
			id: randomBytes(6).toString("hex"),
			session: sid,
			tool: kind,
			title,
			options,
			input: showInput(kind, title, detail, options),
			controller,
			decided: false,
			result: undefined,
		};
		pending = current;
		const onAbort = () => {
			if (pending === current) pending = undefined;
		};
		opts?.signal?.addEventListener("abort", onAbort, { once: true });
		try {
			const value = await orig.call(ui, title, second, { ...opts, signal }, ...rest);
			return current.decided ? current.result : value;
		} finally {
			opts?.signal?.removeEventListener("abort", onAbort);
			if (pending === current) pending = undefined;
		}
	};
	const wrapUI = (ctx: PiContext) => {
		if (ctx.mode !== "tui" || !ctx.ui || wrappedUi === ctx.ui) return;
		restoreUI();
		const ui = ctx.ui;
		const raw = ui as Partial<Record<DialogKind, unknown>>;
		for (const kind of ["confirm", "select", "input"] as const) {
			const orig = raw[kind];
			if (typeof orig !== "function") continue;
			const fn = orig as (...args: unknown[]) => Promise<boolean | string | undefined>;
			const wrapped = function (this: DialogUI, ...args: unknown[]) {
				return runDialog(kind, this, fn, args);
			};
			raw[kind] = wrapped;
			restorers.push(() => {
				if (raw[kind] === wrapped) raw[kind] = orig;
			});
		}
		if (restorers.length > 0) wrappedUi = ui;
	};

	pi.on(
		"session_start",
		quietly((event, ctx) => {
			latest = ctx;
			if (event.reason !== "reload") asking = false;
			if (event.reason !== "reload" || pending?.session !== ctx.sessionManager.getSessionId()) pending = undefined;
			wrapUI(ctx);
			report({ hook_event_name: "session_start", ...payload(ctx), source: event.reason, turn_id: lastTurn(ctx) });
		}),
	);
	pi.on(
		"session_shutdown",
		quietly(async (event, ctx) => {
			latest = ctx;
			asking = false;
			pending = undefined;
			restoreUI();
			report({ hook_event_name: "session_shutdown", ...payload(ctx), reason: event.reason });
			await drained(4_000);
			box.close();
		}),
	);
	pi.on(
		"before_agent_start",
		quietly((event, ctx) => {
			latest = ctx;
			prompted = event.messageType === "user";
		}),
	);
	pi.on(
		"agent_start",
		quietly((_event, ctx) => {
			latest = ctx;
			if (!prompted) report({ hook_event_name: "agent_start", ...payload(ctx) });
		}),
	);
	pi.on(
		"message_end",
		quietly((event, ctx) => {
			latest = ctx;
			if (event.message.role !== "user") {
				// A system prompt may go ahead of the user's.
				if (event.message.role !== "system") begin(ctx);
				return;
			}
			prompted = false;
			const reported = payload(ctx);
			const sent = event.message.timestamp;
			report(async () => ({ hook_event_name: "message_end", ...reported, turn_id: await turnOf(ctx, sent) }));
		}),
	);
	for (const name of ["tool_execution_start", "tool_execution_end"] as const) {
		pi.on(
			name,
			quietly((event, ctx) => {
				latest = ctx;
				// A call another tool makes runs within that tool's.
				if (event.parentToolCallId) return;
				begin(ctx);
				report({ hook_event_name: name, ...payload(ctx), tool_name: event.toolName, tool_use_id: event.toolCallId });
			}),
		);
	}
	pi.on(
		"ui_prompt_start",
		quietly((event, ctx) => {
			latest = ctx;
			// Outside a turn, the person opened the dialog and is at it.
			if (asking || ctx.isIdle()) return;
			begin(ctx);
			asking = true;
			const kind = (event as { kind?: string } | undefined)?.kind;
			const id =
				pending && pending.session === ctx.sessionManager.getSessionId() && (kind === undefined || kind === pending.tool)
					? pending.id
					: undefined;
			report({ hook_event_name: "ui_prompt_start", ...payload(ctx), ...(id ? { prompt_id: id } : {}) });
		}),
	);
	pi.on(
		"ui_prompt_end",
		quietly((_event, ctx) => {
			latest = ctx;
			if (!asking) return;
			asking = false;
			pending = undefined;
			report({ hook_event_name: "ui_prompt_end", ...payload(ctx) });
		}),
	);
	// Compaction qualifies the turn it runs in. A failed one ends a
	// compaction tmag marked; a failure that never started one changes
	// nothing there, as the adapter decides from the record.
	for (const name of ["session_before_compact", "session_compact", "session_compact_failed"] as const) {
		pi.on(
			name,
			quietly((event, ctx) => {
				latest = ctx;
				report({ hook_event_name: name, ...payload(ctx), trigger: event.reason, turn_id: lastTurn(ctx) });
			}),
		);
	}
	pi.on(
		"agent_settled",
		quietly((event, ctx) => {
			latest = ctx;
			prompted = asking = false;
			pending = undefined;
			report({ hook_event_name: "agent_settled", ...payload(ctx), stop_reason: event.aborted ? "aborted" : lastStop(ctx) });
		}),
	);
}
