# Free LLM Model Provider

Use verified free third-party models and installed local Ollama models in VS Code's built-in Chat and Agent model picker, with optional inline code suggestions. The extension adds models to VS Code; it does not add a separate chat interface. It requires VS Code 1.150 or newer.

## Quick start

1. Clone this repository and build an installable VSIX:

   ```sh
   git clone https://github.com/farid-mkh/Free-LLM-Model-Provider.git
   cd Free-LLM-Model-Provider
   yarn install
   yarn package
   ```

   Install the generated `free-llm-model-provider-*.vsix` using **Extensions: Install from VSIX...** in the Command Palette, or run `code --install-extension free-llm-model-provider-<version>.vsix` with the generated filename. If a VSIX is published in [GitHub Releases](https://github.com/farid-mkh/Free-LLM-Model-Provider/releases), you can download and install it instead.

2. Reload VS Code if prompted. Open the Command Palette with **Cmd+Shift+P** on macOS or **Ctrl+Shift+P** on Windows and Linux.
3. Run **Free LLM: Open Providers**, or click **Free LLM** in the status bar. In **Connect providers**, choose a provider and use its **Get API key** link to open the official key page. Paste its key and select **Check and save key**. The extension saves a new key only if the provider exposes at least one verified free model; a failed check leaves your previous key intact. OpenRouter keys are also checked against its current-key endpoint. The selected provider's available model names appear below the key field. LLM7.io can be refreshed without a key. For local models, choose **Ollama (local)** and use **Install Ollama**; no key is needed. Keys are saved in VS Code SecretStorage. A saved key appears as `********` in the input; the real value is never displayed again.
4. Select **Refresh models** in the provider panel. Each provider card shows key and live catalog status. If no models appear, read the status shown on its card.
5. Open VS Code Chat, select a model from the model picker, and choose a model labeled **Ollama**, **OpenRouter free variant**, or **LLM7.io**. You can use the selected model in Chat or Agent mode when its capabilities allow it. Run **Free LLM: Test Model** for a short inference check before longer work.

For Ollama, start the desktop app or run `ollama serve` on the machine running the extension. Pull a local chat model with `ollama pull <model-name>`, then select **Refresh models**. The extension connects to `127.0.0.1:11434`, checks installed models with `/api/tags` and `/api/show`, and excludes Ollama `:cloud` models. Chat and autocomplete use the local `/v1/chat/completions` endpoint. If you select a local model, fallback stays among local Ollama models so a prompt is not sent to a remote provider. Local inference needs enough RAM or GPU memory for the chosen model; Ollama model downloads and hardware use are your responsibility.

An active GitHub Copilot setup and your organization's model policy may affect whether third-party models appear in Chat. Use **Chat: Manage Language Models** to inspect enabled models if the picker is empty.

## Managing providers and keys

- **Free LLM: Open Providers**, **Configure Provider**, **Manage API Keys**, and **Show Provider Status** open the same visual setup panel. Use **Connect providers** to open each provider's official key page, then **Check and save key** or **Remove key**. The check lists available models and rejects a new key if no eligible model appears. Removing an OpenRouter key also removes its models after refresh.
- **Free LLM: Refresh Models** fetches current provider metadata and updates the picker.
- **Free LLM: Test Model** sends “Reply with OK.” to the selected model and shows the beginning of its response.

Chat rate-limit fallback is on by default; its toggle is in the always-visible **Inline autocomplete** section. Inline autocomplete always tries another verified free model on rate limits, even when Chat fallback is off. Drag models in **Model priority** to choose the order, or use the arrow buttons for keyboard access. For autocomplete, the top row is the first model and dragging a new model to the top changes that selection. In Chat, the selected Chat model is tried first; the priority list orders the alternatives. Fallback happens only before any response or tool call is emitted, and every candidate is checked again for zero pricing. If no compatible verified model is available, the request fails with a rate-limit error.

## Inline autocomplete

Open **Free LLM: Open Providers**, choose a **First model** in the autocomplete controls above the tabs, then turn on **Enable ghost-text suggestions**. Suggestions appear as you pause typing in saved or untitled code editors, including on blank lines, and can be accepted with Tab. The enable checkbox and first-model choice are saved in extension storage and stay selected when you reopen the panel, even if the provider is temporarily unavailable; suggestions start once you select a verified free model. It sends nearby code (up to about 6,000 characters before and 2,000 after the cursor) to the selected provider and uses its free quota. Suggestions are cancelled when you keep typing. The extension provides VS Code ghost text; it does not duplicate Copilot's proprietary completion ranking. If a model temporarily disappears from the verified free list, the enabled setting remains on and suggestions resume after the model is verified again. If GitHub Copilot also provides inline suggestions, VS Code may show results from either extension; disable one inline provider in VS Code settings if you want a single source.

If no ghost text appears, focus a code editor and run **Free LLM: Diagnose Autocomplete**. It checks the extension toggle, VS Code's `editor.inlineSuggest.enabled` setting, selected model, and whether that model returns a completion. Run **Free LLM: Trigger Inline Suggestion** to request ghost text explicitly. Automatic suggestions use VS Code's typing pause without an additional extension delay by default; `freeLlm.autocompleteDebounceMs` can add a delay if desired. The status bar tooltip now distinguishes a failed request from a model that returned no usable completion.

To adjust network timeouts, expand **Advanced · Request timeout** in **Connect providers**. Enter milliseconds from 1,000 to 300,000 and select **Save timeout**. The default is 60,000 milliseconds.

To hide this extension's models from the Copilot Chat and Agent picker, turn off **Show verified free models in Copilot Chat and Agent** above the tabs. Inline autocomplete remains available. The **Free LLM Providers** status bar button opens this panel.

The status bar button shows autocomplete activity: **ready**, **waiting** after an edit, **generating** while a model request runs, and a result such as **suggested**, **no suggestion**, or **failed**. It also shows **off**, **choose model**, or **VS Code off** when setup blocks requests. If VS Code does not ask the provider after an edit, the extension triggers inline suggestions once; **no request** means that still did not reach the provider. Hover for details. Click the status bar item to open quick controls that independently toggle this extension's autocomplete and its models in Copilot Chat and Agent. The menu also opens the full provider panel and diagnostics. The indicator describes this extension's requests, not Copilot's own completions.

Run **Free LLM: Show Diagnostics** or select **Open diagnostic log** in the provider panel to inspect request outcomes. The output channel records model IDs, request results, durations, and safe error messages. It never writes prompts, code context, or API keys. If ghost text appears while another request reports **failed**, the log shows which Free LLM request produced a suggestion and which one failed.

## Supported providers and free access

| Provider | Current availability | Requirements |
| --- | --- | --- |
| Ollama (local) | Installed local chat models, excluding `:cloud` models | Ollama server on `127.0.0.1:11434`; no key or provider fee; local compute required |
| OpenRouter | Zero-priced `:free` text variants shown from its live model API | API key; free requests have rate and daily limits |
| LLM7.io | Catalog-listed models shown only when its live API explicitly reports zero input and output prices | Anonymous access may work; service quotas apply |
| OpenCode | No models exposed | Its free chat tier is restricted to OpenCode clients |
| Google Gemini | No models exposed | Account-specific free billing eligibility is not verified by this extension |
| Groq | No models exposed | Account tier and billing eligibility are not verified |
| Cerebras | No models exposed | Its free trial is time limited; current billing eligibility is not verified |

The bundled `free-llm-models` package supplies remote discovery hints, not inference or price guarantees. Remote models are excluded if price data is missing or nonzero, and pricing is checked again before each request. Local Ollama models are verified as installed on the local server rather than by a price API. The extension can switch to another eligible model on rate limits, as described above; paid remote models and Ollama cloud models are never selected. A provider can still change its terms or quota independently; check your provider account before use.

## Security and limitations

API keys are stored in VS Code SecretStorage, not settings files. Remote providers receive your prompts and any tool data over HTTPS. Ollama requests go to the local loopback server over HTTP. This extension does not log keys or prompt bodies. Review each remote provider's privacy terms before sending sensitive content.

Only text input and output are supported. Tool calling is advertised only when live model metadata reports it; VS Code Chat or Agent executes tools and passes results back. Token counts are approximate, based on UTF-8 bytes divided by four, so actual context use can differ. The inference implementation uses OpenAI-compatible Chat Completions streaming. Provider errors and rate limits are surfaced to the user.

## Development

Run `yarn build`, `yarn test`, and `yarn package`. Press F5 in VS Code to launch an Extension Development Host.
