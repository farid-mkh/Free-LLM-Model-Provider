# Free LLM Model Provider

**Use verified free and local models in VS Code Chat, Agent mode, and inline code suggestions.** Choose models from VS Code's built-in model picker; no separate chat window is required.

- Connect OpenRouter, Z.AI, Google Gemini, or LLM7.io, or run installed Ollama models locally.
- Get ghost-text code suggestions while you type.
- Set model priority and automatically try another eligible model when a request fails.
- Manage API keys, model visibility, autocomplete, and diagnostics from the **Free LLM** status bar item.

Requires **VS Code 1.150 or newer**. Access to Chat and Agent models can depend on your GitHub Copilot setup and organization policy.

## Get started

1. Install **Free LLM Model Provider** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=farid-mkhtri.free-llm-model-provider).
2. Click **Free LLM** in the status bar and open the provider panel. Connect **OpenRouter**, **Z.AI**, or **Google Gemini** with an API key, try **LLM7.io** where anonymous access is available, or choose **Ollama (local)** after starting Ollama and pulling a model. The panel links to each provider's key page and lists eligible models after you connect.
3. Select **Refresh models**. In VS Code Chat, open the model picker and choose a Free LLM model. For code suggestions, choose an **Autocomplete model** in the panel and enable **ghost-text suggestions**.

Use **Free LLM: Test Model** to check a model with a short request. For Ollama, run `ollama serve` and `ollama pull <model-name>` on the machine running the extension before refreshing.

## Chat, Agent, and autocomplete

Models with verified tool support can be used in Agent mode. The extension advertises tool calling only when the provider reports it. You can hide this extension's models from Chat and Agent without turning off autocomplete.

When only closing brackets follow the cursor on its line, autocomplete suggests a whole block; with code after the cursor, it completes the line. Blocks take longer and use more quota than single lines, so a fast model that does not reason at length works best. If you type the start of a suggestion, the rest is shown again without a new request. Inline suggestions appear after a typing pause in saved or untitled code files; press **Tab** to accept one. The status bar shows **waiting**, **generating**, **suggested**, **no suggestion**, or **failed** for this extension's requests. Click it for quick on/off controls and diagnostics. VS Code may also show suggestions from other installed extensions.

Pick **Free LLM Auto** in the Chat model list to let the extension choose for each request. It follows your Model priority, then benchmark order, skips models that are cooling down or cannot fit the request, and switches when one fails, even if Chat fallback is turned off. It may send a request to any connected provider.

Choose the **Autocomplete model** in the panel. Drag models in **Model priority** to set the fallback order; changing one does not change the other. When a request fails (rate limit, server error, timeout, or removed model), the extension tries another compatible free model. A rejected API key on the selected model is reported instead, and fallback stops after two timeouts. A rate-limited model is skipped until the provider's retry time, or for one minute. Model lists are reused for up to five minutes. Chat fallback is on by default and can be turned off in the panel; autocomplete always falls back. If a Chat answer stops after some text, the next model is asked to continue it, so the join may not be seamless. Nothing switches after a tool call, and autocomplete and the tools only switch before any output. It can send a request to any connected provider, including Gemini. When the selected model is local Ollama, fallback stays with local Ollama models.

## Tools

These run only when you start them. Choose their model under **Model for commit, review, explain and fix** in the panel, for example a stronger one than you use for autocomplete. Left on **Use Model priority**, they use the first available model in that order. If a chosen remote model is unavailable, they follow the priority order; if a chosen local model is unavailable, they do not run. They use the same fallback rules as Chat, and shows which model answered.

| Tool | Where to find it | What it sends |
| --- | --- | --- |
| **Generate Commit Message** | Source Control title bar | Your staged diff. It fills the message box and never commits |
| **Review My Changes** | Source Control title bar | Staged and unstaged diffs. Untracked files are not included |
| **Explain Selection or Error** | Editor right-click menu | The selection, or the line with an error, plus its diagnostics |
| **Fix Selection or Error** | Editor right-click menu | The same, plus nearby lines. VS Code previews the change for you to apply or discard |

**Free LLM Status** in the Explorer lists each provider and counts down rate-limit cooldowns.

Diffs skip lock files and files that commonly hold secrets, such as `.env` and key files. This check uses file names only, so secrets written inside other files are still sent. Large inputs are trimmed to fit the model.

## Model order

**Sort by benchmarks**, on the Model priority tab, reorders your models by published coding scores (checked December 2026) and replaces your saved order. The scores are mostly from [Vals AI Terminal-Bench 2.1](https://www.vals.ai/benchmarks/terminal-bench-2-1), with other or vendor-reported figures where that has none. They were not measured on your work, and new models count as unscored until the extension is updated.

Local Ollama models stay first. Groq goes after providers that accept larger requests, and Kilo goes last. The order is used for fallback, including autocomplete fallback, and for the tools when no tools model is chosen. It does not change the model selected in Chat.

## No training mode

Turn on **No training** in the provider panel to stop code going to providers that may train on it. It covers Chat, Agent mode, autocomplete, the tools, and fallback.

| Provider | In this mode | Basis |
| --- | --- | --- |
| Ollama | Used | Runs on your machine |
| Z.AI | Used | Its terms for business users of the API say it does not train on your content, except to prevent abuse, keep the service safe, or handle your support requests |
| OpenRouter | Used, with `data_collection: deny` | Routes only to providers that do not collect user data. Some free models may then have no provider and fail |
| Gemini, Kilo, LLM7.io | Skipped | They may train on it, or no statement found |

This relies on what providers published in December 2026. The extension cannot verify what they do.

## Which providers work?

| Provider | Eligible models | What you need |
| --- | --- | --- |
| **Ollama** | Installed local chat models, excluding `:cloud` models | Running local Ollama server and a pulled model; no API key or provider fee |
| **OpenRouter** | Live zero-priced `:free` text variants | OpenRouter API key; free rate and daily limits apply |
| **Z.AI** | GLM-4.7-Flash and GLM-4.5-Flash only, which Z.AI prices as free | Z.AI API key; rate limits apply |
| **Google Gemini** | Text models on Google's free-tier list | API key from a project **without billing**, confirmed by you; rate limits apply |
| **Groq** | GPT-OSS 120B, GPT-OSS 20B and Qwen 3.8 27B | API key from an account on the **Free plan**, confirmed by you; small requests only |
| **Kilo Gateway** (off by default) | Models Kilo lists as free | No key. Per-IP limits. **Kilo marks its free models as possibly training on your prompts** |
| **LLM7.io** | Models whose live API reports zero input and output prices | Anonymous access may work; quotas apply |

Cerebras appears in the provider panel, but this version does **not** expose its models. OpenCode is not included: its free chat models may only be used from OpenCode itself.

**Groq's free limits are small.** Groq's documentation lists about 10 requests a minute, 100 a day and 8,000 tokens a minute for each of these models; check your console for your own limits. The extension therefore gives Groq an input limit of about 5,000 tokens and asks for at most 2,000 output tokens. Automatic fallback skips Groq for larger requests. If you select a Groq model yourself, a larger request, including most Agent mode requests, returns an input-limit error. Autocomplete can use up the daily allowance quickly. The API cannot show your plan, so the extension relies on your confirmation; a paid account can be charged. Groq is skipped in No training mode because its data page does not state a training policy.

**Gemini is different from the other providers.** Its API cannot show whether a project is billed, so the extension relies on your confirmation when you save the key. If billing is enabled on that project, requests can be charged. Google may use free-tier prompts and code to improve its products, and human reviewers may read them. Removing the key also removes the confirmation. A model listed by the `free-llm-models` discovery catalog is not treated as free by itself. Turn Kilo Gateway on with the switch in its panel card. Once on, automatic fallback and autocomplete can send your code to it.

For OpenRouter and LLM7.io, missing pricing means **unknown**, and unknown or paid models are excluded. The Z.AI, Gemini and Groq model lists are fixed in the extension and can go out of date.

## Privacy and limits

API keys are stored in VS Code **SecretStorage**, not in settings files. Remote providers receive the Chat prompts or nearby code used for autocomplete, plus tool data when applicable. The tools above also send selections, diagnostics, or diffs. Autocomplete may send up to about 10,000 characters before the cursor, 2,000 after it, and 1,000 from the top of the file, less for models with small input limits. Only the current file is used. Ollama requests go to `127.0.0.1:11434`; local inference uses your machine's resources. Review a remote provider's privacy terms before sending sensitive code.

The diagnostic log records model IDs, outcomes, durations, token counts, and safe error messages. It does not record API keys, prompts, or code. Only text input and output are supported; attaching an image, PDF, Office file, archive, audio or video returns an error.

**Token use.** The **Free LLM Status** view lists, under each provider, the requests and tokens for each model since VS Code started. Hover a model to see how much of its last request was tool definitions, tool results and messages. Counts come from the provider when it reports them; `~` marks estimates, which leave out any hidden reasoning. Requests that fail before answering are not counted. Token limits are estimates, and provider availability, prices, and quotas can change.

## If a model or suggestion does not appear

- In the provider panel, select **Refresh models** and check the provider's status. A saved key is shown as `********`; a new key is saved only when eligible models are found.
- For Chat, run **Chat: Manage Language Models** and check whether this extension's models are enabled. Your organization may restrict third-party models.
- For autocomplete, check **Enable ghost-text suggestions**, the **Autocomplete model**, and VS Code's `editor.inlineSuggest.enabled` setting. Run **Free LLM: Diagnose Autocomplete** or **Free LLM: Trigger Inline Suggestion** from the Command Palette.
- Open **Free LLM: Show Diagnostics** for request failures. The provider panel also includes a request timeout control under **Advanced**. It limits how long a provider may send nothing, not how long an answer may take.

## Development

Source code and issues: [GitHub repository](https://github.com/farid-mkh/Free-LLM-Model-Provider). Clone the repository and run `yarn install`, `yarn build`, `yarn test`, and `yarn package`. Press **F5** to launch an Extension Development Host. Install a local build with **Extensions: Install from VSIX...**.
