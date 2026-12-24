# Free LLM Model Provider

A VS Code language model provider that adds verified free third-party models to the native Chat and Agent model picker. It does not create another chat view.

## Install and configure

Install the generated `.vsix` with **Extensions: Install from VSIX**, then run **Free LLM: Configure Provider**. Add an OpenRouter API key, or try LLM7.io without a key. Run **Free LLM: Refresh Models**, then select a listed model in the Chat model picker. Use **Free LLM: Test Model** to verify inference with a short prompt. VS Code and GitHub Copilot may require an active Copilot account or organizational permission for third-party models.

## Providers and free policy

- **OpenRouter:** live `/api/v1/models` metadata; only explicit zero-price `:free` text variants are listed. An API key is required. Free requests are rate limited and may have daily quotas.
- **LLM7.io:** live `/v1/models` metadata; only records with explicit zero input and output prices are listed. Anonymous requests may work, subject to service limits. Routing aliases such as `default`, `fast`, and `pro` are excluded.
- **OpenCode:** adapter present, but its free chat tier is restricted to OpenCode clients. No models are exposed.
- **Google Gemini, Groq, Cerebras:** adapters present, but live catalog APIs do not establish that an individual account can make an unbilled request. No models are exposed until this can be verified safely.

The bundled `free-llm-models` package is a discovery catalog, not an inference service or pricing authority. Its records lack pricing; live provider metadata takes precedence. Missing prices mean unknown, and unknown or paid models are excluded. There is no automatic model fallback. A provider may change its prices, access rules, or quotas between refresh and request; refresh before important use.

## Security and limitations

API keys are stored in VS Code SecretStorage. Prompts and tool data are sent to the selected provider over HTTPS. Keys and prompt bodies are not logged by this extension. Tool calls are passed back to VS Code for Chat or Agent to execute; the extension does not execute tools itself. Only text input and output are supported. Tool support is advertised only when a live model record says it supports tools. Token counts are approximate (UTF-8 bytes divided by four); actual provider limits may differ. Streaming uses OpenAI Chat Completions SSE. Provider APIs, quotas, and organization policy must be checked independently for production use.

## Development

Run `yarn build`, `yarn test`, and `yarn package`. Press F5 in VS Code to launch an Extension Development Host.
