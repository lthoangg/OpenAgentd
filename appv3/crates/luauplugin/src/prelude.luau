-- Runtime prelude for OpenAgentd Luau plugins.
-- Receives `__n` (the Rust host bridge) as its sole argument and returns the
-- internal bridge table used by `appv3-luauplugin`'s Rust runtime.
local __n = ...

local function makeError(name: string, message: string, props: { [string]: any }?)
	local err = setmetatable({
		__oad_err = true,
		name = name,
		message = message,
		props = props or {},
	}, {
		__tostring = function(self)
			return self.message
		end,
	})
	return err
end

local function unwrap(raw: string)
	local env = __n.jsonDecode(raw)
	if type(env) == "table" and env.err ~= nil then
		local e = env.err
		error(makeError(e.name or "Error", e.message or "host error", e.props), 0)
	end
	if type(env) == "table" then
		return env.ok
	end
	return nil
end

local function callSync(name: string, arg: any)
	return unwrap(__n.sync(name, __n.jsonEncode(arg or {})))
end

local function callAsync(name: string, arg: any)
	return unwrap(__n.async(name, __n.jsonEncode(arg or {})))
end

-- Strip functions/userdata so a table can safely encode to JSON.
local function jsonSafe(val: any): any
	local t = type(val)
	if t == "nil" or t == "boolean" or t == "number" or t == "string" then
		return val
	end
	if t == "table" then
		local out = {}
		for k, v in val do
			if type(k) == "string" or type(k) == "number" then
				local vt = type(v)
				if vt ~= "function" and vt ~= "userdata" and vt ~= "thread" then
					out[k] = jsonSafe(v)
				end
			end
		end
		return out
	end
	return nil
end

local function methodNames(tbl: any): { string }
	local out = {}
	if type(tbl) == "table" then
		for k, v in tbl do
			if type(k) == "string" and type(v) == "function" then
				table.insert(out, k)
			end
		end
		table.sort(out)
	end
	return out
end

-- CredentialStore helper matching JS `credentialStore(providerId, opts?)`.
local function makeCredentialStore(providerId: string, opts: { [string]: any }?)
	local o = opts or {}
	local credentialId = o.credentialId
	local overrides = o.overrides or {}
	local pinned = o.pinned
	local store = {
		providerId = providerId,
		credentialId = credentialId,
	}
	function store.get(name: string): string
		return callSync("native", {
			name = "creds.get",
			arg = {
				provider = providerId,
				credentialId = credentialId,
				overrides = overrides,
				pinned = pinned,
				name = name,
			},
		}) or ""
	end
	function store.tokenPath(file: string): string
		return callSync("tokenPath", {
			provider = providerId,
			credentialId = credentialId,
			file = file,
		})
	end
	function store.readJson(file: string): any
		local txt = callSync("readText", { path = store.tokenPath(file) })
		if txt == nil then
			return nil
		end
		return __n.jsonDecode(txt)
	end
	function store.writeJson(file: string, data: any)
		callSync("writeText", { path = store.tokenPath(file), text = __n.jsonEncode(data) })
	end
	function store.readOAuth(): any
		return callSync("native", {
			name = "creds.oauth",
			arg = { action = "read", provider = providerId, credentialId = credentialId },
		})
	end
	function store.writeOAuth(doc: any, writeOpts: { [string]: any }?): boolean
		local wo = writeOpts or {}
		return callSync("native", {
			name = "creds.oauth",
			arg = {
				action = "write",
				provider = providerId,
				credentialId = credentialId,
				document = doc,
				expected = wo.expected,
				label = wo.label,
			},
		})
	end
	function store.removeOAuth(expected: any): boolean
		return callSync("native", {
			name = "creds.oauth",
			arg = {
				action = "remove",
				provider = providerId,
				credentialId = credentialId,
				expected = expected,
			},
		})
	end
	return store
end

-- Hydrate Rust markers (`$oadCallback`, `$oadCredentials`) inside decoded args.
local function hydrate(val: any): any
	if type(val) ~= "table" then
		return val
	end
	if val["$oadCallback"] ~= nil then
		local id = val["$oadCallback"]
		return function(...)
			local packed = table.pack(...)
			local args = {}
			for i = 1, packed.n do
				args[i] = jsonSafe(packed[i])
			end
			return callSync("callback", { id = id, args = args })
		end
	end
	if type(val["$oadCredentials"]) == "table" then
		local c = val["$oadCredentials"]
		return makeCredentialStore(c.providerId or "", {
			credentialId = c.credentialId,
			overrides = c.overrides,
			pinned = c.pinned,
		})
	end
	local out = {}
	for k, v in val do
		out[k] = hydrate(v)
	end
	return out
end

-- Build the `@openagentd` module table.
local oad = {
	API_VERSION = 2,
	defineTool = function(spec: any)
		return spec
	end,
	definePlugin = function(spec: any)
		return spec
	end,
	platform = function(): string
		return callSync("platform", {})
	end,
	version = function(): string
		return callSync("version", {})
	end,
	sleep = function(ms: number)
		callAsync("sleep", { ms = ms })
	end,
	settings = function()
		return callSync("settings", {}) or {}
	end,
	ui = {
		emit = function(panelId: string, event: string, payload: any)
			callSync("uiEmit", { panel = panelId, event = event, payload = jsonSafe(payload) })
		end,
		setStatus = function(id: string, opts: { [string]: any }?)
			local o = opts or {}
			callSync("uiSetStatus", {
				id = id,
				label = o.label,
				tone = o.tone,
				tooltip = o.tooltip,
			})
		end,
		setTheme = function(theme: any)
			callSync("uiSetTheme", { theme = if type(theme) == "table" then jsonSafe(theme) else nil })
		end,
	},
	native = function(name: string, arg: any)
		return callSync("native", { name = name, arg = arg })
	end,
	credentialStore = makeCredentialStore,
	-- The user's saved key ({ apiKey }) or sign-in ({ accessToken, accountId })
	-- of a provider listed in `permissions.credentials`.
	credentials = {
		get = function(provider: string)
			return callAsync("credentialsGet", { provider = provider })
		end,
	},
	bundle = callSync("bundle", {}),
	json = {
		encode = function(val: any): string
			return __n.jsonEncode(val)
		end,
		decode = function(text: string): any
			return __n.jsonDecode(text)
		end,
	},
	log = {
		debug = function(msg: any) __n.log("debug", tostring(msg)) end,
		info = function(msg: any) __n.log("info", tostring(msg)) end,
		warn = function(msg: any) __n.log("warn", tostring(msg)) end,
		error = function(msg: any) __n.log("error", tostring(msg)) end,
	},
	fs = {
		readText = function(path: string): string?
			return callSync("readText", { path = path })
		end,
		writeText = function(path: string, text: string)
			callSync("writeText", { path = path, text = text })
		end,
		readJson = function(path: string): any
			local txt = callSync("readText", { path = path })
			if txt == nil then
				return nil
			end
			return __n.jsonDecode(txt)
		end,
		writeJson = function(path: string, data: any)
			callSync("writeText", { path = path, text = __n.jsonEncode(data) })
		end,
		exists = function(path: string): boolean
			return callSync("exists", { path = path }) == true
		end,
		remove = function(path: string): boolean
			return callSync("remove", { path = path }) == true
		end,
		mkdir = function(path: string)
			callSync("mkdir", { path = path })
		end,
	},
	env = {
		get = function(name: string): string?
			return callSync("envGet", { name = name })
		end,
		all = function()
			return callSync("envAll", {}) or {}
		end,
	},
	subprocess = {
		run = function(cmd: string, args: { string }?, opts: { [string]: any }?)
			local o = opts or {}
			return callAsync("run", {
				cmd = cmd,
				args = args or {},
				cwd = o.cwd,
				input = o.input,
				timeoutMs = o.timeoutMs,
			})
		end,
		which = function(name: string): string?
			return callSync("which", { name = name })
		end,
	},
	crypto = {
		randomHex = function(n: number): string
			return callSync("randomHex", { n = n })
		end,
		sha256 = function(text: string): string
			return callSync("sha256", { text = text })
		end,
		uuid = function(version: number?): string
			return callSync("uuid", { version = version })
		end,
	},
	base64 = {
		encode = function(text: string, opts: { [string]: any }?): string
			local o = opts or {}
			return callSync("base64Encode", { text = text, url = o.url, pad = o.pad })
		end,
		decode = function(text: string, opts: { [string]: any }?): string
			local o = opts or {}
			local hex = callSync("base64Decode", { text = text, url = o.url })
			return callSync("utf8Decode", { hex = hex })
		end,
	},
	url = {
		parseQuery = function(qs: string)
			return callSync("parseQuery", { text = qs }) or {}
		end,
		query = function(rawUrl: string): string
			return callSync("urlQuery", { text = rawUrl }) or ""
		end,
	},
	regex = {
		compile = function(pattern: string, flags: string?)
			local info = callSync("reCompile", { pattern = pattern, flags = flags or "" })
			local id = info.id
			return {
				test = function(_self, text: string): boolean
					return unwrap(__n.re("test", id, text)) == true
				end,
				first = function(_self, text: string): any
					return unwrap(__n.re("first", id, text))
				end,
				all = function(_self, text: string): any
					return unwrap(__n.re("all", id, text))
				end,
			}
		end,
	},
	fetch = function(rawUrl: string, init: { [string]: any }?)
		local o = init or {}
		local headers = {}
		if type(o.headers) == "table" then
			for k, v in o.headers do
				if type(k) == "string" then
					table.insert(headers, { k, tostring(v) })
				elseif type(v) == "table" and v[1] ~= nil then
					table.insert(headers, { tostring(v[1]), tostring(v[2] or "") })
				end
			end
		end
		local res = callAsync("fetch", {
			method = o.method or "GET",
			url = rawUrl,
			headers = headers,
			body = o.body,
			bodyBase64 = o.bodyBase64,
			multipart = o.multipart,
			binary = o.binary == true,
			timeoutMs = o.timeoutMs,
		})
		res.ok = res.status >= 200 and res.status < 300
		function res:text()
			if self.bodyBase64 ~= nil then
				local hex = callSync("base64Decode", { text = self.bodyBase64 })
				return callSync("utf8Decode", { hex = hex })
			end
			return self.body
		end
		function res:json()
			return __n.jsonDecode(self:text())
		end
		function res:base64()
			if self.bodyBase64 ~= nil then
				return self.bodyBase64
			end
			return callSync("base64Encode", { text = self.body })
		end
		return res
	end,
	listen = function(opts: { [string]: any }?)
		local o = opts or {}
		local info = callAsync("listen", { host = o.host or "127.0.0.1", port = o.port or 0 })
		local id = info.id
		return {
			port = info.port,
			accept = function(_self, timeoutMs: number?)
				return callAsync("accept", { id = id, timeoutMs = timeoutMs })
			end,
			respond = function(_self, conn: number, status: number, body: string?, headers: any?, reason: string?)
				callAsync("respond", { conn = conn, status = status, body = body or "", headers = headers or {}, reason = reason or "OK" })
			end,
			close = function(_self)
				return callSync("close", { id = id })
			end,
		}
	end,
	AuthError = function(msg: string) return makeError("AuthError", msg, { kind = "auth" }) end,
	ValueError = function(msg: string) return makeError("ValueError", msg, { kind = "invalid" }) end,
	UnconfiguredError = function(msg: string) return makeError("UnconfiguredError", msg, { kind = "unconfigured" }) end,
	NetworkError = function(msg: string) return makeError("NetworkError", msg, { kind = "network" }) end,
	HttpError = function(status: number, msg: string, body: string?, headers: any?)
		return makeError("HttpError", msg, { kind = "http", status = status, body = body or "", headers = headers or {} })
	end,
	PermissionError = function(msg: string, permission: string?, target: string?)
		return makeError("PermissionError", msg, { permission = permission, target = target })
	end,
}

-- Jailed module loader & cache.
local moduleCache: { [string]: any } = {}

local function makeEnv(currentPath: string)
	local env = setmetatable({
		require = function(spec: string)
			if spec == "@openagentd" or spec == "openagentd" then
				return oad
			end
			local resolved, src = __n.readModule(currentPath, spec)
			if moduleCache[resolved] ~= nil then
				return moduleCache[resolved]
			end
			local fn = __n.compileModule(resolved, src, makeEnv(resolved))
			local res = fn()
			moduleCache[resolved] = res
			return res
		end,
	}, { __index = _G })
	return env
end

local MOD: any = nil
local TOOLS: { [string]: any } = {}
local COMMANDS: { [string]: any } = {}
local HANDLES: { [number]: any } = {}
local NEXT_HANDLE = 1

local function isValidToolName(name: any): boolean
	if type(name) ~= "string" or #name == 0 or #name > 64 then
		return false
	end
	return string.match(name, "^[a-z][a-z0-9_]*$") ~= nil
end

local KNOWN_DEFAULT_KEYS = {
	tools = true,
	hooks = true,
	commands = true,
	provider = true,
	dispose = true,
	onUnload = true,
}

local KNOWN_HOOK_KEYS = {
	["tool.before"] = true,
	["tool.after"] = true,
	["applies_to"] = true,
	["turn.context"] = true,
	["turn.stopping"] = true,
}

local rawBridge = {}

function rawBridge.loadEntry(entryPath: string, entrySrc: string): string
	local fn = __n.compileModule(entryPath, entrySrc, makeEnv(entryPath))
	MOD = fn()
	if type(MOD) ~= "table" then
		MOD = {}
	end

	local warnings = {}
	for k, _ in MOD do
		if type(k) == "string" and not KNOWN_DEFAULT_KEYS[k] then
			table.insert(warnings, "unknown export key '" .. k .. "' ignored")
		end
	end

	local toolsOut = {}
	if MOD.tools ~= nil then
		if type(MOD.tools) ~= "table" then
			error(makeError("TypeError", "tools must be an array"), 0)
		end
		for idx, t in ipairs(MOD.tools) do
			if type(t) ~= "table" then
				error(makeError("TypeError", "tool #" .. tostring(idx) .. " must be an object"), 0)
			end
			if not isValidToolName(t.name) then
				error(makeError("TypeError", "tool #" .. tostring(idx) .. ": invalid name '" .. tostring(t.name) .. "' (use a-z, 0-9, '_')"), 0)
			end
			if TOOLS[t.name] ~= nil then
				error(makeError("TypeError", "duplicate tool name '" .. t.name .. "'"), 0)
			end
			if type(t.description) ~= "string" or #t.description == 0 then
				error(makeError("TypeError", "tool " .. t.name .. ": description must be a non-empty string"), 0)
			end
			if type(t.input) ~= "table" or t.input.type ~= "object" then
				error(makeError("TypeError", "tool " .. t.name .. ": input must be a JSON Schema object with type = 'object'"), 0)
			end
			if type(t.run) ~= "function" then
				error(makeError("TypeError", "tool " .. t.name .. ": run must be a function"), 0)
			end
			if type(t.input.properties) == "table" then
				for propName, propSchema in t.input.properties do
					if type(propName) == "string" and type(propSchema) == "table" and (type(propSchema.description) ~= "string" or #propSchema.description == 0) then
						table.insert(warnings, "tool " .. t.name .. ": input property '" .. propName .. "' has no description")
					end
				end
			end
			TOOLS[t.name] = t
			table.insert(toolsOut, {
				name = t.name,
				description = t.description,
				input = jsonSafe(t.input),
				readOnly = t.readOnly == true,
			})
		end
	end

	local commandsOut = {}
	if MOD.commands ~= nil then
		if type(MOD.commands) ~= "table" then
			error(makeError("TypeError", "commands must be an object of functions"), 0)
		end
		for k, v in MOD.commands do
			if type(k) == "string" then
				if type(v) ~= "function" then
					error(makeError("TypeError", "command '" .. k .. "' must be a function"), 0)
				end
				COMMANDS[k] = v
				table.insert(commandsOut, k)
			end
		end
		table.sort(commandsOut)
	end

	local def: { [string]: any } = {
		tools = toolsOut,
		commands = commandsOut,
		warnings = warnings,
		hasDispose = type(MOD.dispose) == "function" or type(MOD.onUnload) == "function",
	}

	if MOD.hooks ~= nil then
		if type(MOD.hooks) ~= "table" then
			def.hooksInvalid = type(MOD.hooks)
		else
			local hookNames = {}
			for k, v in MOD.hooks do
				if type(k) == "string" then
					if type(v) ~= "function" then
						error(makeError("TypeError", "hook '" .. k .. "' must be a function"), 0)
					end
					if not KNOWN_HOOK_KEYS[k] then
						table.insert(warnings, "unknown hook '" .. k .. "' ignored")
					end
					table.insert(hookNames, k)
				end
			end
			table.sort(hookNames)
			def.hooks = hookNames
		end
	end

	if MOD.provider ~= nil then
		if type(MOD.provider) ~= "table" then
			def.providerInvalid = type(MOD.provider)
		else
			def.provider = jsonSafe(MOD.provider)
			def.providerMethods = methodNames(MOD.provider)
		end
	end

	return __n.jsonEncode({ default = def })
end

local function resolveTarget(spec: any): any
	if spec.handle ~= nil then
		local obj = HANDLES[spec.handle]
		if obj == nil then
			error(makeError("Error", "plugin handle has been released"), 0)
		end
		return obj
	end
	local cur: any = { default = MOD }
	for _, seg in ipairs(spec.path or {}) do
		if type(cur) ~= "table" then
			return nil
		end
		cur = cur[seg]
	end
	return cur
end

function rawBridge.invoke(targetJson: string, method: string, argsJson: string, mode: string): string
	local target = resolveTarget(__n.jsonDecode(targetJson))
	if type(target) ~= "table" or type(target[method]) ~= "function" then
		error(makeError("TypeError", "target has no method '" .. method .. "'"), 0)
	end
	local rawArgs = __n.jsonDecode(argsJson)
	local args = {}
	local nArgs = 0
	if type(rawArgs) == "table" then
		nArgs = #rawArgs
		for i = 1, nArgs do
			args[i] = hydrate(rawArgs[i])
		end
	end
	local res = target[method](table.unpack(args, 1, nArgs))
	if mode == "keep" then
		if type(res) ~= "table" then
			return __n.jsonEncode({ value = jsonSafe(res), methods = {} })
		end
		local h = NEXT_HANDLE
		NEXT_HANDLE += 1
		HANDLES[h] = res
		return __n.jsonEncode({ handle = h, value = jsonSafe(res), methods = methodNames(res) })
	elseif mode == "args" then
		local outArgs = {}
		for i = 1, nArgs do
			outArgs[i] = jsonSafe(args[i])
		end
		return __n.jsonEncode({ value = jsonSafe(res), args = outArgs })
	else
		return __n.jsonEncode({ value = jsonSafe(res) })
	end
end

function rawBridge.runTool(name: string, argsJson: string, ctxJson: string): string
	local t = TOOLS[name]
	if t == nil then
		error(makeError("Error", "no tool named '" .. name .. "'"), 0)
	end
	local args = __n.jsonDecode(argsJson) or {}
	local ctx = __n.jsonDecode(ctxJson) or {}
	local callId = tostring(ctx.callId or "")
	-- `ctx.files`: the calling session's workspace (`permissions.workspace`).
	-- `opts.encoding` is "utf8" (default) or "base64".
	ctx.files = {
		read = function(path: string, opts: { [string]: any }?)
			local o = opts or {}
			return callSync("wsRead", { callId = callId, path = path, encoding = o.encoding or "utf8" })
		end,
		write = function(path: string, data: string, opts: { [string]: any }?)
			local o = opts or {}
			return callSync("wsWrite", { callId = callId, path = path, data = data, encoding = o.encoding or "utf8" })
		end,
		exists = function(path: string): boolean
			return callSync("wsExists", { callId = callId, path = path }) == true
		end,
	}
	local res = t.run(args, ctx)
	local rt = type(res)
	if rt == "string" then
		return __n.jsonEncode({ value = res })
	elseif rt == "table" then
		return __n.jsonEncode({ value = jsonSafe(res) })
	else
		error(makeError("TypeError", "tool " .. name .. " must return a string or table"), 0)
	end
end

function rawBridge.runCommand(name: string, ctxJson: string): string
	local fn = COMMANDS[name]
	if fn == nil then
		error(makeError("Error", "no command named '" .. name .. "'"), 0)
	end
	local ctx = __n.jsonDecode(ctxJson) or {}
	local actions = {}
	ctx.toast = function(message: string, kind: string?)
		local k = kind or "info"
		if k ~= "info" and k ~= "success" and k ~= "error" then
			k = "info"
		end
		table.insert(actions, { type = "toast", message = tostring(message), kind = k })
	end
	ctx.openPanel = function(panel: string)
		table.insert(actions, { type = "open_panel", panel = tostring(panel) })
	end
	ctx.composeMessage = function(text: string)
		table.insert(actions, { type = "compose_message", text = tostring(text) })
	end
	local res = fn(ctx)
	if type(res) == "table" and type(res.actions) == "table" then
		for _, a in ipairs(res.actions) do
			table.insert(actions, jsonSafe(a))
		end
	end
	return __n.jsonEncode({ value = { result = jsonSafe(res), actions = actions } })
end

-- Wrap bridge calls in `pcall` so structured `__oad_err` tables (PermissionError,
-- AuthError, HttpError, …) keep their `name` and `props` across the Rust boundary.
-- Luau interrupts from `lua.set_interrupt` are uncatchable by `pcall`, so timeouts
-- still abort cleanly.
local function safeWrap(fn)
	return function(...)
		local ok, res = pcall(fn, ...)
		if ok then
			return res
		end
		if type(res) == "table" and res.__oad_err then
			return __n.jsonEncode({
				__oad_err = {
					name = res.name or "Error",
					message = res.message or "",
					props = jsonSafe(res.props or {}),
				},
			})
		end
		return __n.jsonEncode({
			__oad_err = {
				name = "Error",
				message = tostring(res),
				props = {},
			},
		})
	end
end

local bridge = {
	loadEntry = safeWrap(rawBridge.loadEntry),
	invoke = safeWrap(rawBridge.invoke),
	runTool = safeWrap(rawBridge.runTool),
	runCommand = safeWrap(rawBridge.runCommand),
	drop = function(handle: number)
		HANDLES[handle] = nil
	end,
	dispose = function()
		local fn = if type(MOD) == "table" then (MOD.dispose or MOD.onUnload) else nil
		if type(fn) == "function" then
			pcall(fn)
		end
	end,
}

return bridge
