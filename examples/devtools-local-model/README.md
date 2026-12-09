# Devtools-style profile (local OpenAI-compatible model)

This is a project profile, not a runnable app. Copy `.pi-test-subagent/` into the root of a Next.js repo that keeps Vitest tests next to `lib/*.ts`.

The model block points at `http://127.0.0.1:8888/v1`. Change `baseUrl` to your Unsloth, LM Studio, or other OpenAI-compatible server. The example model id is `unsloth/Qwen4-35B-A3B-GGUF` (a small 2-bit Qwen). The API key is read from `LOCAL_LLM_API_KEY` and is never written into this file.

```bash
export LOCAL_LLM_API_KEY="$(cat ~/.secrets/local-llm/api_key)"   # optional; many local servers ignore the key
# or leave the variable unset and put apiKey: "local" only if the server does not check it
pi-test-subagent --root /path/to/devtools file lib/base64/codec.ts
```

A dummy key is also valid when the server does not authenticate. Prefer `apiKeyEnv` over a literal. Do not commit a real key.

This profile was not run against a live Qwen server in CI. CI drives the same launcher with a mock OpenAI-compatible endpoint.
