# Free LLM Model Provider

Use verified free third-party models in VS Code's built-in Chat and Agent model picker. The extension adds models to VS Code; it does not add a separate chat interface. It requires VS Code 1.150 or newer.

## Quick start

1. Install the `free-llm-model-provider-0.1.0.vsix` with **Extensions: Install from VSIX...** in the Command Palette, or run:

   ```sh
   code --install-extension free-llm-model-provider-0.1.0.vsix
   ```

2. Reload VS Code if prompted. Open the Command Palette with **Cmd+Shift+P** on macOS or **Ctrl+Shift+P** on Windows and Linux.
3. Run **Free LLM: Configure Provider**. For **OpenRouter**, enter an API key from your OpenRouter account. For **LLM7.io**, select **Use without a key** to try anonymous access, or store a key if you have one. Keys are saved in VS Code SecretStorage.
4. Run **Free LLM: Refresh Models**. Open **Free LLM: Show Provider Status** if no models appear; it reports missing keys, catalog errors, and the number of verified free models.
5. Open VS Code Chat, select a model from the model picker, and choose a model labeled **OpenRouter free variant** or **LLM7.io**. You can use the selected model in Chat or Agent mode when its capabilities allow it. Run **Free LLM: Test Model** for a short inference check before longer work.

An active GitHub Copilot setup and your organization's model policy may affect whether third-party models appear in Chat. Use **Chat: Manage Language Models** to inspect enabled models if the picker is empty.

## Managing providers and keys

- **Free LLM: Configure Provider** selects a provider and configures its key or anonymous mode.
- **Free LLM: Manage API Keys** sets, updates, or removes a provider key. Removing an OpenRouter key also removes its models after refresh.
- **Free LLM: Refresh Models** fetches current provider metadata and updates the picker.
- **Free LLM: Test Model** sends “Reply with OK.” to the selected model and shows the beginning of its response.
- **Free LLM: Show Provider Status** opens an output panel with each provider's availability and access notes.

To adjust network timeouts, set **Free LLM Model Provider: Request Timeout Ms** in VS Code Settings. The default is 60 seconds.

## Supported providers and free access

| Provider | Current availability | Requirements |
| --- | --- | --- |
| OpenRouter | Zero-priced `:free` text variants shown from its live model API | API key; free requests have rate and daily limits |
| LLM7.io | Catalog-listed models shown only when its live API explicitly reports zero input and output prices | Anonymous access may work; service quotas apply |
| OpenCode | No models exposed | Its free chat tier is restricted to OpenCode clients |
| Google Gemini | No models exposed | Account-specific free billing eligibility is not verified by this extension |
| Groq | No models exposed | Account tier and billing eligibility are not verified |
| Cerebras | No models exposed | Its free trial is time limited; current billing eligibility is not verified |

The bundled `free-llm-models` package supplies discovery hints, not inference or price guarantees. A model is excluded if price data is missing or nonzero. The extension checks pricing again before each request and never automatically switches to another model. A provider can still change its terms or quota independently; check your provider account before use.

## Security and limitations

API keys are stored in VS Code SecretStorage, not settings files. The selected provider receives your prompts and any tool data over HTTPS. This extension does not log keys or prompt bodies. Review each provider's privacy terms before sending sensitive content.

Only text input and output are supported. Tool calling is advertised only when live model metadata reports it; VS Code Chat or Agent executes tools and passes results back. Token counts are approximate, based on UTF-8 bytes divided by four, so actual context use can differ. The inference implementation uses OpenAI-compatible Chat Completions streaming. Provider errors and rate limits are surfaced to the user.

## Development

Run `yarn build`, `yarn test`, and `yarn package`. Press F5 in VS Code to launch an Extension Development Host.
