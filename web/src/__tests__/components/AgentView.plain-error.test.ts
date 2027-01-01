import { describe, expect, it } from "bun:test"

import { plainError } from "@/components/AgentView/plain-error"

const KEPT = "Your messages and the files changed so far are kept."

describe("plainError: what the server's errors read as", () => {
  const cases: Array<[string, string, string, string | null, string | null]> = [
    ["a rejected key", "router9:stub rejected the request — authentication failed (HTTP 401): auth: bad key. Check the provider's API key / login in Settings → Model providers.", "The provider rejected this key", "Fix the key, or switch to another model.", "Fix key"],
    ["a rejected account", "codex:gpt rejected the request — authentication failed (HTTP 401). Check the provider's API key / login in Settings → Model providers.", "The provider rejected this sign-in", "Sign in again, or switch to another model.", "Sign in again"],
    ["a refused request, with the reason", "openai:gpt rejected the request (HTTP 400): invalid_request_error: the prompt is too long.", "The provider rejected this request", "The prompt is too long.", null],
    ["a refused request whose reason is machine text", 'openai:gpt rejected the request (HTTP 400): {"code": 3}.', "The provider rejected this request", "Retry, or switch to another model.", null],
    ["a failing provider", `Acme answered with an error 5 times in a row (HTTP 503). ${KEPT}`, "Acme answered with an error 5 times in a row", null, null],
    ["a reply that keeps stopping", `The reply was cut off 3 times in a row. The provider, or a proxy in front of it, may not be sending the end of replies. ${KEPT}`, "The reply was cut off 3 times in a row", "The provider, or a proxy in front of it, may not be sending the end of replies.", null],
    ["a wrong address", `The request could not be completed, and trying again will not help. Check the provider's base URL in Settings → Model providers. ${KEPT}`, "The request could not be completed, and trying again will not help", "Check the provider's base URL in Settings → Model providers.", "Open model providers"],
    ["no network", "Could not reach the LLM provider after a transient connectivity failure (ConnectError). Check your network connection and the provider's base URL in Settings → Model providers.", "Can't reach the provider", "Check your network, then retry.", null],
    ["a used-up quota", "The configured LLM provider quota is exhausted. Reset in 2d 3h, which exceeds the maximum auto-wait of 1d.", "The provider's limit is reached", "It resets in 2d 3h. Switch to another model to keep working.", null],
    ["a declined request", "anthropic:claude declined to continue: it asks for malware. Sending the same request again usually gets declined too: rephrase the request or switch to another model.", "The model declined to continue", "It asks for malware. Rephrase the request, or switch to another model.", null],
    ["a provider not set up", "Grok is not signed in. Sign in under Settings → Model providers, or run `agentd auth grok`.", "Grok is not signed in", "Sign in under Settings → Model providers, or run `agentd auth grok`.", "Open model providers"],
    ["machine text", "Internal error: index out of bounds at src/main.rs:12", "The agent stopped because of an error", null, null],
  ]
  for (const [name, message, title, body, fix] of cases) {
    it(name, () => {
      const error = plainError(message)
      expect([error.title, error.body, error.fix]).toEqual([title, body, fix])
      // Nothing the server said is lost: what the lines leave out is under Details.
      if (error.details !== null) expect(error.details).toContain(message)
    })
  }

  it("opens the provider a rejected key belongs to", () => {
    expect(plainError("router9:stub rejected the request — authentication failed (HTTP 401).").provider).toBe("router9")
  })

  it("has no Details when its lines already say everything", () => {
    expect(plainError("Connection reset").details).toBeNull()
  })

  it("keeps the code and the service's own text under Details", () => {
    expect(plainError("Acme answered with an error 5 times in a row (HTTP 503).", { code: "provider_unavailable", details: "503 for https://api.acme.test" }).details)
      .toBe("Acme answered with an error 5 times in a row (HTTP 503).\nCode: provider_unavailable\n503 for https://api.acme.test")
  })
})
