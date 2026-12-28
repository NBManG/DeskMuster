# Model providers

Start with OpenRouter. It's the only provider tested with a real API key.
The other integrations have been exercised against simulated responses. Availability,
model names and billing depend on the provider and account.

## Choose a model for each role

In **Settings**, add a provider key and open **Models**. The **Captain** needs
tool calls to turn requests into tasks. **Computer use** needs tool calls and
vision to locate controls on a screen. You can use different models for the two roles.

DeskMuster fetches the model list from the provider. Enter a model ID manually
if it isn't listed. The first trial may send a generated image with two colored
points to test coordinate handling. The provider may bill the trial. A successful
trial checks basic capabilities. You still need to review the output.

| Provider | What to check |
| --- | --- |
| OpenRouter | Check the route, account balance and available endpoints for the selected model. |
| OpenAI | Some models require a different API. If prompted, select the model through OpenRouter. |
| Anthropic | DeskMuster uses the compatibility API for chat and the native models endpoint for discovery. |
| Google Gemini | Models must support content generation. The computer role also requires images. |
| DeepSeek | A text-only model can be a captain if it passes the tool trial. |
| Kimi | The built-in endpoint uses the mainland China service. |
| MiniMax | Use a key for the mainland China endpoint. |
| GLM | Model discovery can fall back to the built-in list. The international service is unverified. |

If a refresh fails, check your connection, provider account and model ID. A model
that fails a trial can be tried again. See [catalog discovery](../src/backend/relay/catalog.ts)
and [request handling](../src/backend/relay/compatible.ts) for the current implementation.

## Costs

Usage may show an estimate when the provider doesn't report a charge. A missing price
doesn't mean the call was free. Check the provider dashboard for the actual bill and
set a spending limit there if available. Read [what leaves your PC](privacy.md) before starting.
