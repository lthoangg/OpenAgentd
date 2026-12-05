-- Type definitions for OpenAgentd Luau plugins (`dev.openagentd/plugin.luau`).
-- Require with: `local oad = require("@openagentd")`

export type JsonValue = any
export type JsonObject = { [string]: any }

export type ToolContext = {
	sessionId: string?,
	agentName: string,
	workspace: string?,
	callId: string,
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
	body: string,
	text: (self: FetchResponse) -> string,
	json: (self: FetchResponse) -> any,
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
