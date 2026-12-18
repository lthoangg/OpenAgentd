-- Type definitions for OpenAgentd Luau plugins (`dev.openagentd/plugin.luau`).
-- Require with: `local oad = require("@openagentd")`

export type JsonValue = any
export type JsonObject = { [string]: any }

export type ToolContext = {
	sessionId: string?,
	agentName: string,
	workspace: string?,
	callId: string,
	-- The calling session's workspace (`permissions.workspace`); `opts.encoding` is "utf8" or "base64".
	files: {
		read: (path: string, opts: { encoding: string? }?) -> string,
		write: (path: string, data: string, opts: { encoding: string? }?) -> { path: string, bytes: number },
		exists: (path: string) -> boolean,
	},
}

export type ToolContentBlock =
	{ type: "text", text: string }
	| { type: "image", data: string, mimeType: string }

export type ToolResult = string | { ToolContentBlock } | {
	text: string?,
	parts: { ToolContentBlock }?,
	ui: { entry: string, data: JsonObject? }?,
}

export type ToolDefinition = {
	name: string,
	description: string,
	input: JsonObject,
	readOnly: boolean?,
	run: (args: JsonObject, ctx: ToolContext) -> ToolResult,
}

export type CommandContext = {
	settings: JsonObject,
	workspace: string?,
	sessionId: string?,
	toast: (message: string, kind: ("info" | "success" | "error")?) -> (),
	openPanel: (panelId: string) -> (),
	composeMessage: (text: string) -> (),
}

export type FetchResponse = {
	status: number,
	statusText: string,
	ok: boolean,
	url: string,
	headers: { { string } },
	-- `body`, or `bodyBase64` when the request set `binary = true`.
	body: string?,
	bodyBase64: string?,
	text: (self: FetchResponse) -> string,
	json: (self: FetchResponse) -> any,
	base64: (self: FetchResponse) -> string,
}

-- What `hooks["tool.before"]` and `hooks["tool.after"]` receive.
export type ToolInput = {
	tool: string,
	session_id: string?,
	run_id: string,
	agent_name: string,
	call_id: string,
	args: any?, -- tool.after only
}

-- Returned from `hooks["tool.before"]` (Plugin API 2): allow, deny (the reason
-- becomes the tool result), modify (new args), or ask: the user approves the
-- call on a card first, and with nobody there to answer it is refused.
-- Older OpenAgentd versions ignore `ask` and run the call.
export type ToolBeforeDecision =
	{ action: "allow" }
	| { action: "deny", reason: string? }
	| { action: "ask", reason: string? }
	| { action: "modify", args: JsonObject }

export type ToolHooks = {
	["tool.before"]: ((input: ToolInput, state: { args: any }) -> ToolBeforeDecision?)?,
	["tool.after"]: ((input: ToolInput, state: { output: string }) -> ())?,
	["turn.context"]: ((ctx: JsonObject) -> string?)?,
	["turn.stopping"]: ((ctx: JsonObject) -> { continue: boolean, message: string? }?)?,
	["turn.completed"]: ((ctx: TurnCompletedContext) -> ())?,
	applies_to: ((agentName: string, role: string) -> boolean)?,
}

export type TurnCompletedContext = {
	sessionId: string?,
	runId: string,
	workspace: string?,
	agentName: string,
	-- "completed", "error" or "stopped", as on `session_turn_completed`.
	status: string,
	responseText: string,
}

export type OpenAgentd = {
	API_VERSION: number,
	defineTool: (spec: ToolDefinition) -> ToolDefinition,
	definePlugin: (spec: JsonObject) -> JsonObject,
	fetch: (url: string, init: JsonObject?) -> FetchResponse,
	fs: {
		readText: (path: string) -> string?,
		writeText: (path: string, text: string) -> (),
		readJson: (path: string) -> any,
		writeJson: (path: string, data: any) -> (),
		exists: (path: string) -> boolean,
		remove: (path: string) -> boolean,
		mkdir: (path: string) -> (),
	},
	env: {
		get: (name: string) -> string?,
		all: () -> { [string]: string },
	},
	subprocess: {
		run: (cmd: string, args: { string }?, opts: JsonObject?) -> { code: number?, stdout: string, stderr: string, timedOut: boolean },
		which: (name: string) -> string?,
	},
	crypto: {
		randomHex: (n: number) -> string,
		sha256: (text: string) -> string,
		uuid: (version: number?) -> string,
	},
	base64: {
		encode: (text: string, opts: JsonObject?) -> string,
		decode: (text: string, opts: JsonObject?) -> string,
	},
	url: {
		parseQuery: (qs: string) -> { [string]: { string } },
		query: (rawUrl: string) -> string,
	},
	regex: {
		compile: (pattern: string, flags: string?) -> {
			test: (self: any, text: string) -> boolean,
			first: (self: any, text: string) -> any,
			all: (self: any, text: string) -> { any },
		},
	},
	credentialStore: (providerId: string, opts: JsonObject?) -> JsonObject,
	-- Saved key ({ apiKey }) or ChatGPT sign-in ({ accessToken, accountId }) of a provider in `permissions.credentials`.
	credentials: {
		get: (provider: string) -> JsonObject,
	},
	bundle: { name: string, root: string, dataDir: string }?,
	settings: () -> JsonObject,
	sleep: (ms: number) -> (),
	platform: () -> string,
	version: () -> string,
	native: (name: string, arg: any) -> any,
	log: {
		debug: (msg: string) -> (),
		info: (msg: string) -> (),
		warn: (msg: string) -> (),
		error: (msg: string) -> (),
	},
	json: {
		encode: (val: any) -> string,
		decode: (text: string) -> any,
	},
}
