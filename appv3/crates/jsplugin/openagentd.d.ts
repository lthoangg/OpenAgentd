// Type declarations for OpenAgentd plugins (`import … from "openagentd"`).
//
// A plugin is a folder in a plugins directory (`{OPENAGENTD_CONFIG_DIR}/plugins`,
// or `OPENAGENTD_PLUGINS_DIRS`), described below. Its code may import other files
// in its folder with a relative path (`import { x } from "./lib/util.ts"`).
//
// Plugins run in QuickJS (ES2023). There is no Node.js / npm; use the APIs below.
//
// Plugin bundles (folder plugins)
// -------------------------------
// A bundle is a folder with a `plugin.json` manifest; its code (`dev.openagentd/plugin.ts`) is a module whose
// default export is a `Plugin`. The manifest names the plugin API it is written for:
// `extensions["dev.openagentd"].api` (this file describes API_VERSION, 2). A plugin that asks for a newer API
// than the running OpenAgentd supports is refused with a message saying so.
//
// Versions: `api` picks the plugin API (this OpenAgentd loads the current one and the one before it).
// `extensions["dev.openagentd"].engines.openagentd` (optional, e.g. ">=4.1.0 <5") names the app versions the
// plugin works with; outside it the plugin is refused. A member marked "(API N)" arrived in API N; a member
// on its way out is marked `@deprecated` with its replacement and stays until the API after next.
//
//   import { defineTool } from "openagentd";
//   export default {
//     tools: [defineTool({ name: "greet", description: "Say hello.", input: { type: "object", properties: {} }, run: () => "hello" })],
//     hooks: { "tool.before"(input, output) { /* … */ } },   // optional: run around every tool call
//     provider: { /* … */ },                                  // optional: a model provider
//     commands: { draftNotes(ctx) { ctx.composeMessage("…") } }, // optional: run by the palette commands plugin.json declares
//   } satisfies Plugin;
//
// UI contributions are declared in plugin.json under `extensions["dev.openagentd"].contributes`:
//   commands  [{ id, title, keywords?, run }]   a command palette entry; `run` names a function of `commands`
//   panels    [{ id, title, icon?, entry, csp? }]  a tab in the workspace dock showing `dev.openagentd/<entry>` (an
//             HTML page) in a sandboxed frame that speaks the MCP Apps protocol; its `tools/call` reaches this
//             plugin's own tools only. `csp: { connectDomains, resourceDomains }` lists the https origins it may use.
//   settings  a JSON Schema object of string / number / integer / boolean properties, drawn as a form under
//             Settings → Plugins. `"format": "secret"` marks a write-only value. Read them with `settings()`.
//
// A bundle's code is sandboxed. Without permissions it can read its own folder (`bundle.root`), read and write its
// data folder (`bundle.dataDir`), import modules from its own folder, and use the pure helpers (`log`, `sleep`,
// `crypto`, `base64`, `utf8`, `url`, `regex`, `pyJsonDumps`, …). Everything else needs a permission, granted in
// plugin.json under `extensions["dev.openagentd"].permissions`:
//
//   permission  grants                                    value
//   net         fetch()                                   true (any host), or hosts: ["api.example.com", "*.example.com"]
//   listen      listen()                                  true (loopback addresses only: 127.0.0.1, ::1, localhost)
//   fs          fs.* beyond the two folders above         absolute folders, readable and writable
//   subprocess  subprocess.run(), subprocess.which()      program names: ["git"]
//   env         env.get(), env.all()                      variable names: ["HOME"]
//   workspace   a tool's ctx.files                         "read" (read, exists) or "write" (also write)
//   credentials credentials.get()                          provider ids: ["openai", "googlegenai", "codex"]
//
// * net: hosts match case-insensitively; "*.example.com" matches subdomains but not example.com itself. Nothing
//   connects to a host that is not listed, and a redirect to one fails the request.
// * fs: every path is resolved first (symbolic links followed), so a link cannot lead out of an allowed folder.
//   Names the server never serves from a folder (.git, .env*, .ssh, credentials.yaml, …) stay protected inside them.
//   Outside the allowed folders, reads and `fs.exists` throw instead of returning null/false.
// * subprocess: the program's file name must be listed. Give a bare name ("git", looked up on PATH) or an absolute
//   path; a path into a folder the plugin can write to is refused, since the plugin could have put the program
//   there. Children get the server's environment minus the server's own variables and secrets, and are not
//   limited by `fs` or `env`: grant programs with care.
// * env: `env.all()` returns only the listed variables that are set.
// * workspace: `ctx.files` reaches only the workspace of the session whose call is running the tool, and only
//   while that call runs. Paths are relative to the workspace.
// * credentials: `credentials.get(id)` returns the user's saved key (`{ apiKey }`) or, for `codex`, the ChatGPT
//   sign-in (`{ accessToken, accountId }`, renewed when it expired) of a listed provider; it throws when none is saved.
// * credentials (`credentialStore`, `tokenPath`, OAuth storage) work only for the provider that the default export
//   declares (`provider.id`), only after the module has loaded (not while its top level runs), and only while
//   OpenAgentd has accepted that provider: an id that no built-in provider and no other plugin has, with the
//   plugin running. For any other id, an id that is not a plain name (1 to 64 letters, digits, "-", "_" or ".",
//   not starting or ending with "."), or a provider OpenAgentd did not accept, they throw a `PermissionError`.
//   `credentialStore(id).get(name)` returns the value saved for that provider, or the environment variable `name`
//   only when it is listed in `permissions.env`. Other providers' values and the named secrets (MCP client
//   secrets) are not available to bundles.
// * native(): refused, except for the pure conversion helpers (`httpStatusMessage` and the message/tool converters).
//
// A call the permissions do not allow throws a `PermissionError` that names the plugin and what to add.

declare module "openagentd" {
  // ── plugin shapes ───────────────────────────────────────────────────────

  export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

  export interface ToolInput {
    tool: string;
    session_id: string | null;
    run_id: string;
    agent_name: string;
    call_id: string;
  }
  export interface ToolAfterInput extends ToolInput {
    args: any;
  }
  /**
   * Typed decision returned from `tool.before` (Plugin API 2). `ask` shows the
   * user an approval card (Allow once / Deny) before the call runs; with nobody
   * there to answer (scheduled tasks, goals, sub-agents) the call is refused.
   * Older OpenAgentd versions ignore `ask` and run the call.
   */
  export type ToolBeforeDecision =
    | { action: "allow" }
    | { action: "deny"; reason?: string }
    | { action: "ask"; reason?: string }
    | { action: "modify"; args: Record<string, any> };
  export interface TurnContextInput {
    sessionId: string | null;
    workspace: string | null;
    agentName: string;
  }
  export interface TurnStoppingInput {
    sessionId: string | null;
    runId: string;
    workspace: string | null;
    agentName: string;
    responseText: string;
    continuation: number;
  }
  export interface TurnStoppingDecision {
    continue: boolean;
    message?: string;
  }
  export interface TurnCompletedInput {
    sessionId: string | null;
    runId: string;
    workspace: string | null;
    agentName: string;
    /** `completed`, `error` or `stopped`, as on `session_turn_completed`. */
    status: "completed" | "error" | "stopped";
    responseText: string;
  }
  /** Returned by `plugin()`. Throwing in `tool.before` aborts the call (the error becomes the tool result). */
  export interface ToolHooks {
    /** Mutate `output.args`, or return a typed `ToolBeforeDecision` (`allow`, `deny`, `ask`, `modify`). */
    "tool.before"?: (input: ToolInput, output: { args: any }) => void | ToolBeforeDecision | Promise<void | ToolBeforeDecision>;
    /** Replace `output.output` to change the result the model sees. */
    "tool.after"?: (input: ToolAfterInput, output: { output: string }) => void | Promise<void>;
    /** Return dynamic text injected as a cache-safe hidden turn note before a turn starts (API 2). */
    "turn.context"?: (ctx: TurnContextInput) => string | null | undefined | Promise<string | null | undefined>;
    /** Inspect the end of a turn and optionally steer another step (capped at 3 continuations, API 2). */
    "turn.stopping"?: (ctx: TurnStoppingInput) => TurnStoppingDecision | void | Promise<TurnStoppingDecision | void>;
    /** Observe a turn after it closed; its return is ignored (API 2). */
    "turn.completed"?: (ctx: TurnCompletedInput) => void | Promise<void>;
    /** Limit the hooks to some agents (`role` is currently always "agent"). */
    applies_to?: (agentName: string, role: string) => boolean;
  }

  // ── plugin bundles (API v2) ─────────────────────────────────────────────

  /** What a tool's `run` receives besides its arguments. */
  export interface ToolContext {
    sessionId: string | null;
    agentName: string;
    workspace: string | null;
    callId: string;
    /** The calling session's workspace (`permissions.workspace`). Paths are relative to it. */
    files: WorkspaceFiles;
    /** Aborts when the user stops the session. Pass it to `fetch`, `sleep` and `subprocess.run` to end them at once. */
    signal: CallSignal;
  }
  export interface CallSignal {
    readonly aborted: boolean;
    readonly reason: unknown;
    addEventListener(type: "abort", listener: () => void): void;
    removeEventListener(type: "abort", listener: () => void): void;
    /** Throws an `AbortError` when aborted. */
    throwIfAborted(): void;
  }
  export interface WorkspaceFiles {
    /** The file's text, or with `{ encoding: "base64" }` its bytes as base64 (at most 25 MB). */
    read(path: string, opts?: { encoding?: "utf8" | "base64" }): string;
    /** Writes text, base64 (`{ encoding: "base64" }`) or bytes; creates folders. Returns the path as the model sees it. */
    write(path: string, data: string | Uint8Array, opts?: { encoding?: "utf8" | "base64" }): { path: string; bytes: number };
    exists(path: string): boolean;
  }
  export type ToolContentBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
  /** Structured tool return with an optional sandboxed HTML UI card rendered inline in chat (API 2). */
  export interface ToolRichResult {
    text?: string;
    parts?: ToolContentBlock[];
    ui?: { entry: string; data?: Json };
  }
  /**
   * A tool the agents can call. `name` matches `^[a-z][a-z0-9_]{0,63}$` and is unique within the plugin;
   * `description` and `input` are what the model sees. A tool that breaks these rules fails the plugin's load.
   */
  export interface ToolDef<A = any> {
    name: string;
    description: string;
    /** JSON Schema of type "object"; give every property a description. */
    input: Record<string, any>;
    /** True when the tool only reads (shown in `mcp` search results). */
    readOnly?: boolean;
    /** Throw to report a failure: the error message becomes the tool result. */
    run(args: A, ctx: ToolContext): string | ToolContentBlock[] | ToolRichResult | Promise<string | ToolContentBlock[] | ToolRichResult>;
  }
  /** The default export of a plugin bundle's module. */
  export interface Plugin {
    tools?: ToolDef[];
    hooks?: ToolHooks;
    provider?: ProviderPlugin;
    commands?: Record<string, (ctx: CommandContext) => unknown>;
    /** Called cleanly on reload, disable or shutdown (API 2). */
    dispose?: () => void | Promise<void>;
    onUnload?: () => void | Promise<void>;
  }
  /** What a palette command's handler receives. What it asks the app to do happens once it returns. */
  export interface CommandContext {
    /** The plugin's settings, with the defaults its schema declares (secrets included). */
    settings: Record<string, Json>;
    /** The workspace the app has open, if any. */
    workspace: string | null;
    sessionId: string | null;
    /** Show a short notice. */
    toast(message: string, kind?: "info" | "success" | "error"): void;
    /** Open one of this plugin's panels (its `id` in plugin.json). */
    openPanel(panel: string): void;
    /** Put `text` in the open session's composer; the user reviews and sends it. */
    composeMessage(text: string): void;
  }

  export interface CredentialField {
    name: string;
    label: string;
    secret?: boolean;
    required?: boolean;
    placeholder?: string;
  }

  /** Scoped credentials and account caches. Legacy stores retain per-provider cache paths. */
  export interface CredentialStore {
    readonly providerId: string;
    /** The selected account/key, or null for a legacy/provider-wide store. */
    readonly credentialId: string | null;
    /**
     * Saved credential / environment value, or `dflt` when unset. In a plugin bundle: the value saved for this
     * provider, or the environment variable only when `permissions.env` lists it (never another provider's
     * value or a named secret).
     */
    get(name: string, dflt?: string): string;
    /** OAuth operations require an account-scoped store. Missing tokens return null. */
    readOAuth(): Record<string, Json> | null;
    /** Atomic write to an existing account. False means `expected` lost a refresh race. */
    writeOAuth(document: Record<string, Json>, options?: { expected?: Json; label?: string }): boolean;
    /** Keep the account but revoke its tokens; optionally compare the previous document. */
    removeOAuth(expected?: Json): boolean;
    /** Account-scoped cache path; OAuth tokens belong in readOAuth/writeOAuth instead. */
    tokenPath(file: string): string;
    /** Parsed JSON object, or `{}` when missing / invalid. */
    readJson(file: string): Record<string, any>;
    writeJson(file: string, value: Json): void;
    remove(file: string): void;
  }

  /** Receives OAuth progress events (`started`, `device_code`, `code_required`, `token_acquired`, `success`, `failed`). */
  export type OAuthEmit = (event: string, data: Record<string, Json>) => void;

  export interface BuildContext {
    providerId: string;
    credentialId: string | null;
    model: string;
    modelKwargs: Record<string, Json>;
    credentials: CredentialStore;
  }

  export interface OAuthContext {
    providerId: string;
    credentialId: string;
    credentials: CredentialStore;
  }

  export interface UsageWindow {
    used_percent: number;
    window_minutes?: number | null;
    resets_at?: number | null;
  }
  /**
   * One limit in a usage report. The first limit is the account's own: its
   * `primary` is the shorter window (5 hours) and `secondary` the longer one
   * (7 days), and the run picker shows both. A limit that belongs to one
   * model (a weekly cap on one model) comes after it as its own limit; the picker
   * keeps those to its tooltip.
   */
  export interface UsageLimit {
    limit_id?: string | null;
    limit_name?: string | null;
    primary?: UsageWindow | null;
    secondary?: UsageWindow | null;
    credits?: Json;
    spend?: Json;
    plan_type?: string | null;
    rate_limit_reached_type?: string | null;
    reset_credits_available?: number | null;
    period_start_at?: number | null;
    period_end_at?: number | null;
  }
  export interface UsageResponse {
    provider: string;
    limits: UsageLimit[];
  }

  export interface ProviderPlugin {
    id: string;
    label: string;
    description: string;
    kind: "api_key" | "oauth";
    credentials?: CredentialField[];
    modelsDevProviderId?: string;
    metadataSourceProvider?: string;
    modelRegistryAliases?: Record<string, string>;
    docsUrl?: string;
    oauthCommand?: string;
    /** @deprecated Ignored: fast mode was removed. */
    supportsFastMode?: boolean;
    supportsPromptCacheKey?: boolean;
    /** Opt in only when instances, login, refresh and caches are isolated per account. */
    supportsMultipleCredentials?: boolean;

    /** Create a provider instance for one model. Throw `ValueError` for missing credentials. */
    build(ctx: BuildContext): ProviderInstance | Promise<ProviderInstance>;
    /** Required for `kind: "oauth"`. May run until the flow finishes (e.g. waiting for a local callback). */
    login?(emit: OAuthEmit, ctx: OAuthContext): void | Promise<void>;
    /** Handles a pasted callback URL / code. */
    oauthCallback?(code: string, emit: OAuthEmit, ctx: OAuthContext): void | Promise<void>;
    isConfigured?(credentials: CredentialStore): boolean;
    discoverModels?(credentials: CredentialStore): string[] | Promise<string[]>;
    /** Throw `ValueError` for a credentials problem. */
    getUsage?(credentials: CredentialStore): UsageResponse | Promise<UsageResponse>;
  }

  // Internal chat schema (snake_case, as stored in the database).
  export interface ToolCall {
    id: string;
    type: "function";
    function: { name: string; arguments: string; thought?: Json; thought_signature?: string | null };
  }
  export type ContentBlock =
    | { type: "text"; text: string }
    | { type: "image_url"; url: string; media_type?: string; detail?: string }
    | { type: "image_data"; data: string; media_type: string };
  export interface MessageMeta {
    exclude_from_context?: boolean;
    kind?: string;
    pinned?: boolean;
    extra?: Record<string, Json> | null;
    db_id?: string | null;
  }
  export interface SystemMessage { role: "system"; content: string | null; meta?: MessageMeta }
  export interface UserMessage { role: "user"; content: string | null; parts?: ContentBlock[] | null; meta?: MessageMeta }
  export interface AssistantMessage {
    role: "assistant";
    content?: string | null;
    reasoning_content?: string | null;
    reasoning_signature?: string | null;
    redacted_thinking_blocks?: Json[] | null;
    raw_content_blocks?: Json[] | null;
    reasoning_items?: Json[] | null;
    tool_calls?: ToolCall[] | null;
    agent_id?: string | null;
    agent_name?: string | null;
    meta?: MessageMeta;
  }
  export interface ToolMessage { role: "tool"; content: string | null; tool_call_id: string; name?: string | null; parts?: ContentBlock[] | null; meta?: MessageMeta }
  export type ChatMessage = SystemMessage | UserMessage | AssistantMessage | ToolMessage;
  /** OpenAI-style tool spec: `{type: "function", function: {name, description, parameters}}`. */
  export type ToolSpec = Record<string, any>;

  export interface Usage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    cached_tokens?: number | null;
    cache_write_tokens?: number | null;
    thoughts_tokens?: number | null;
    tool_use_tokens?: number | null;
  }
  export interface Delta {
    role?: string | null;
    content?: string | null;
    reasoning_content?: string | null;
    reasoning_signature?: string | null;
    tool_calls?: { index?: number | null; id?: string | null; function?: { name?: string | null; arguments?: string | null; thought?: Json; thought_signature?: string | null } | null }[] | null;
    [k: string]: any;
  }
  export interface Chunk {
    id: string;
    created: number;
    model: string;
    choices: { index: number; delta: Delta; finish_reason?: string | null }[];
    usage?: Usage | null;
  }

  export interface ModelCall {
    messages: ChatMessage[];
    tools: ToolSpec[] | null;
    /** Model kwargs merged with this call's kwargs. */
    kwargs: Record<string, Json>;
    stream: boolean;
  }

  interface InstanceCommon {
    /** Default: the build context's provider id. */
    providerName?: string | null;
    /** Model id used for cost lookups; `null` disables them. Default: `providerName:model`. */
    costModelId?: string | null;
    /** Whether an interrupt may abort an in-flight stream. Default: true. */
    supportInterrupt?: boolean;
  }

  /** Reuse the built-in Anthropic Messages provider, adjusting requests and responses. */
  export interface AnthropicInstance extends InstanceCommon {
    base: "anthropic";
    options: {
      apiKey: string;
      baseUrl?: string;
      headers?: Record<string, string> | [string, string][];
      useApiKeyHeader?: boolean;
      /** Always use `/v1/messages?beta=true`. */
      beta?: boolean;
      /** Per-read timeout in ms; `null` = none. Default 120000. */
      timeoutMs?: number | null;
    };
    /** Runs before each request; returned values replace the auth headers. */
    beforeCall?(call: { stream: boolean }): void | { apiKey?: string; headers?: Record<string, string> | [string, string][] } | Promise<void | { apiKey?: string; headers?: Record<string, string> | [string, string][] }>;
    transformInput?(call: ModelCall): { messages?: ChatMessage[]; tools?: ToolSpec[] | null } | Promise<{ messages?: ChatMessage[]; tools?: ToolSpec[] | null }>;
    transformChunk?(chunk: Chunk): Chunk | Promise<Chunk>;
    transformResponse?(message: AssistantMessage): AssistantMessage | Promise<AssistantMessage>;
  }

  export interface HttpRequest {
    url: string;
    method?: string;
    headers?: Record<string, string> | [string, string][];
    /** Sent as JSON. */
    body: Json;
    /** Non-streaming: whole request; streaming: until response headers. */
    timeoutMs?: number | null;
  }
  export interface HttpErrorInfo {
    status: number;
    url: string;
    headers: [string, string][];
    body: string;
    stream: boolean;
  }
  export interface StreamEvent {
    delta?: Delta;
    finishReason?: string | null;
    usage?: Usage | null;
  }
  export interface StreamParser {
    /** Called for each SSE `data:` JSON payload. */
    event(data: any): StreamEvent | StreamEvent[] | null | undefined | Promise<StreamEvent | StreamEvent[] | null | undefined>;
  }
  /** A provider speaking its own HTTP/SSE protocol; OpenAgentd performs the I/O. */
  export interface HttpInstance extends InstanceCommon {
    base: "http";
    request(call: ModelCall): HttpRequest | Promise<HttpRequest>;
    /** Throw a `ProviderError` to replace the default HTTP error. */
    onError?(err: HttpErrorInfo): void | Promise<void>;
    streamParser(call: ModelCall): StreamParser | Promise<StreamParser>;
    parseResponse(data: any): { message: AssistantMessage; usage?: Usage | null } | Promise<{ message: AssistantMessage; usage?: Usage | null }>;
  }

  export type ProviderInstance = AnthropicInstance | HttpInstance;

  /** Identity helper that type-checks a provider plugin. */
  export function definePlugin(p: ProviderPlugin): ProviderPlugin;
  export function defineProvider(p: ProviderPlugin): ProviderPlugin;
  /** Identity helper that type-checks a tool; it throws, naming the tool, when the definition breaks the rules. */
  export function defineTool<A = any>(t: ToolDef<A>): ToolDef<A>;
  /**
   * The credential store of any provider. A plugin bundle gets the store of its
   * own provider only, and only while OpenAgentd has accepted that provider; any other id throws a `PermissionError`.
   */
  export function credentialStore(providerId: string, overrides?: Record<string, string>): CredentialStore;
  /** The user's saved credentials of providers listed in `permissions.credentials`. */
  export const credentials: {
    get(provider: string): Promise<{ apiKey: string } | { accessToken: string; accountId: string | null }>;
  };

  // ── errors (mapped to OpenAgentd provider errors) ───────────────────────
  export class ProviderError extends Error {
    kind: string;
    constructor(message: string, opts?: Record<string, any>);
  }
  /** Credentials rejected (e.g. a failed OAuth refresh). */
  export class AuthError extends ProviderError {}
  /** Invalid configuration / missing credentials (Python `ValueError`). */
  export class ValueError extends ProviderError {}
  export class UnconfiguredError extends ProviderError {}
  /** Transient transport failure (retried). */
  export class NetworkError extends ProviderError {}
  export class HttpError extends ProviderError {
    status: number;
    body?: string;
    headers?: [string, string][];
    constructor(status: number, message: string, opts?: { body?: string; headers?: [string, string][] });
  }
  /**
   * A plugin bundle asked for something its permissions do not allow. The message names the plugin and the
   * permission to add, e.g. `plugin changelog-tools may not fetch example.com (add it to permissions.net)`.
   */
  export class PermissionError extends Error {
    /** The permission that would allow it. */
    permission: "net" | "listen" | "fs" | "subprocess" | "env" | "workspace" | "credentials" | "native";
    /** What was refused: a host, a path, a program name, a variable name. */
    target: string;
  }

  // ── runtime APIs ────────────────────────────────────────────────────────
  export const log: { debug(...a: any[]): void; info(...a: any[]): void; warn(...a: any[]): void; error(...a: any[]): void };
  export function sleep(ms: number, opts?: { signal?: CallSignal }): Promise<void>;

  export class Headers {
    constructor(init?: Record<string, string> | [string, string][] | Headers);
    get(name: string): string | null;
    has(name: string): boolean;
    set(name: string, value: string): void;
    append(name: string, value: string): void;
    delete(name: string): void;
    entries(): [string, string][];
    toObject(): Record<string, string>;
  }
  export class Response {
    readonly status: number;
    readonly statusText: string;
    readonly ok: boolean;
    readonly url: string;
    readonly headers: Headers;
    text(): Promise<string>;
    json(): Promise<any>;
    /** The body as base64; exact for binary bodies when the request set `binary: true`. */
    base64(): Promise<string>;
    bytes(): Promise<Uint8Array>;
    arrayBuffer(): Promise<ArrayBuffer>;
  }
  export interface FetchInit {
    method?: string;
    headers?: Record<string, string> | [string, string][] | Headers;
    /** A string is sent as UTF-8; bytes are sent as they are. */
    body?: string | Uint8Array | null;
    /** JSON body (sets `Content-Type: application/json`). */
    json?: any;
    /** Form body, Python `urlencode` encoding. */
    form?: Record<string, string> | [string, string][];
    /** `multipart/form-data` body: text fields and files (base64, or bytes as `data`). */
    multipart?: Array<{ name: string; value: string } | { name: string; filename?: string; contentType?: string; base64?: string; data?: Uint8Array }>;
    /** Keep the response body as bytes (read it with `base64()` / `bytes()`). */
    binary?: boolean;
    /** Whole-request timeout in ms. */
    timeout?: number;
    /** Ends the request with an `AbortError` when it aborts (a tool's `ctx.signal`). */
    signal?: CallSignal;
  }
  /** Buffered fetch. Transport failures throw `NetworkError` (`timeout` / `connect` flags set). */
  export function fetch(url: string, init?: FetchInit): Promise<Response>;

  export const crypto: {
    randomBytes(n: number): Uint8Array;
    randomHex(n: number): string;
    randomUUID(): string;
    uuid7(): string;
    sha256(data: string | Uint8Array): Uint8Array;
    sha256Hex(data: string | Uint8Array): string;
    getRandomValues<T extends ArrayBufferView>(arr: T): T;
  };
  export const base64: {
    encode(data: string | Uint8Array, opts?: { url?: boolean; pad?: boolean }): string;
    decode(text: string, opts?: { url?: boolean }): Uint8Array;
  };
  export const utf8: { encode(s: string): Uint8Array; decode(b: Uint8Array): string };
  /** Python `urllib.parse` semantics. */
  export const url: {
    quotePlus(s: string): string;
    encodeForm(pairs: Record<string, string> | [string, string][]): string;
    /** `parse_qs`: blank values dropped. */
    parseQuery(qs: string): Record<string, string[]>;
    /** `urlparse(text).query`. */
    queryOf(text: string): string;
  };
  /** Bundles: `get` needs the variable in `permissions.env`, and `all` returns only those. */
  export const env: { get(name: string): string | null; all(): Record<string, string> };
  /** Bundles: paths must be inside the bundle folder (read only), the data folder, or a `permissions.fs` folder. */
  export const fs: {
    readText(path: string): string | null;
    writeText(path: string, text: string): void;
    exists(path: string): boolean;
    remove(path: string): boolean;
    mkdir(path: string): void;
  };
  /** Bundles: the program's name must be in `permissions.subprocess`. */
  export const subprocess: {
    /** stdin is closed unless `input` is given. */
    run(cmd: string, args?: string[], opts?: { timeoutMs?: number; input?: string; cwd?: string; signal?: CallSignal }): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>;
    which(name: string): string | null;
  };
  export interface IncomingRequest {
    method: string;
    target: string;
    path: string;
    query: string;
    headers: [string, string][];
    respond(status: number, reason?: string, opts?: { headers?: Record<string, string> | [string, string][]; body?: string }): Promise<void>;
  }
  /** A minimal local HTTP server (OAuth redirect callbacks). Bind failures throw. */
  export function listen(opts?: { host?: string; port?: number }): Promise<{ port: number; accept(timeoutMs?: number): Promise<IncomingRequest | null>; close(): void }>;

  /** Python `json.dumps` text (the format older builds stored values in). */
  export function pyJsonDumps(value: any): string;
  export function pyRepr(s: string): string;
  /** Python `datetime.fromisoformat(...).timestamp()` in seconds, or null. */
  export function parseIsoTimestamp(text: string | null | undefined): number | null;
  /** httpx `raise_for_status()` message. */
  export function httpStatusMessage(status: number, url: string): string;
  /** Built-in Gemini conversions (the googlegenai provider's). */
  export const gemini: {
    convertMessages(messages: ChatMessage[]): { contents: any[]; systemInstruction: any | null };
    normalizeTurns(contents: any[]): any[];
    convertTools(tools: ToolSpec[] | null): any[] | null;
  };
  export interface RegexMatch {
    text: string;
    /** UTF-16 offsets, usable with `String.prototype.slice`. */
    index: number;
    end: number;
    /** Capture groups 1..n (`undefined` when a group did not participate). */
    groups: (string | undefined)[];
    named: Record<string, string | undefined>;
  }
  export interface NativeRegex {
    readonly source: string;
    readonly flags: string;
    readonly groupNames: Record<string, number>;
    test(text: string): boolean;
    find(text: string): RegexMatch | null;
    findAll(text: string): RegexMatch[];
    /** `re.subn`: string replacements expand `$0`, `$1`, `$<name>`, `$$`. */
    subn(text: string, repl: string | ((m: RegexMatch) => string)): [string, number];
    replace(text: string, repl: string | ((m: RegexMatch) => string)): string;
  }
  /**
   * Native regular expressions in Python-style syntax (`\b`, `\s`, `\w` are
   * Unicode-aware; `(?P<name>…)`, `(?P=name)`). Linear-time unless the pattern
   * needs lookaround or back-references. Much faster than `RegExp` for
   * scanning large tool output; compile once and reuse. One difference from
   * Python: `\s` is Unicode White_Space, which excludes `\x1c`–`\x1f`.
   */
  export const regex: {
    /** Flags: `i` ignore case, `m` multi-line, `s` dot matches newline, `x` verbose. Throws `SyntaxError`. */
    compile(pattern: string, flags?: string): NativeRegex;
  };
  /** Call a native function registered by OpenAgentd. */
  export function native(name: string, arg?: any): any;
  export const platform: "macos" | "linux" | "windows" | string;
  export const version: string;
  /** Where the plugin runs. `dataDir` is the folder it may write. */
  export const bundle: { name: string; root: string; dataDir: string };
  /** The plugin's saved settings, with the defaults its schema declares. Read fresh on each call. */
  export function settings(): Record<string, Json>;
  /** Push live events to open panels and update contributed status chips (API 2). */
  export const ui: {
    emit(panelId: string, event: string, payload?: Json): void;
    setStatus(itemId: string, opts: { label?: string | null; tone?: "ok" | "warn" | "error" | "info" | null; tooltip?: string | null }): void;
  };
  /** The plugin API this OpenAgentd implements (`extensions["dev.openagentd"].api`). */
  export const API_VERSION: 2;

  const api: {
    log: typeof log; sleep: typeof sleep; fetch: typeof fetch; crypto: typeof crypto; base64: typeof base64; utf8: typeof utf8; url: typeof url;
    env: typeof env; fs: typeof fs; subprocess: typeof subprocess; listen: typeof listen; platform: string; version: string;
  };
  export default api;
}
