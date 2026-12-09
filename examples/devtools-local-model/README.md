# Devtools-style profile (local OpenAI-compatible model)

This is a project profile, not a runnable app. Copy `.pi-test-subagent/` into the root of a Next.js repo that keeps Vitest tests next to `lib/*.ts`.

`model.baseUrl` is the placeholder `http://LAN_HOST:8888/v1`. Replace `LAN_HOST` with the machine that runs Unsloth, LM Studio, llama.cpp, or another OpenAI-compatible server. That host is often another machine on the LAN, not localhost. The trial that produced the first real results used `http://192.168.1.195:8888/v1` with model id `unsloth/Qwen4-35B-A3B-GGUF` (Qwen 35B-A3B, 2-bit, 131k context). Output `maxTokens` is 32768 so a test file is less likely to be cut off mid-write.

The API key is read from `LOCAL_LLM_API_KEY` and is never written into this file.

```bash
# edit .pi-test-subagent/config.json and set baseUrl, for example:
#   "baseUrl": "http://192.168.1.195:8888/v1"
export LOCAL_LLM_API_KEY="$(cat ~/.secrets/local-llm/api_key)"   # optional; many local servers ignore the key
pi-test-subagent --root /path/to/devtools file lib/base64/codec.ts
```

A dummy key is also valid when the server does not authenticate. Prefer `apiKeyEnv` over a literal. Do not commit a real key.

This profile is not executed against a live Qwen server in CI. CI drives the same launcher with a mock OpenAI-compatible endpoint.
