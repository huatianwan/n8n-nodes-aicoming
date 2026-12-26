# n8n-nodes-aicoming

Official community node for **[AIComing — AI Token Marketplace](https://aicoming.top/en)** (`275+` live AI models, including `89` video generation APIs).

Run **Kling 4.5, Seedance 2.5, Wan 4.0, HappyWan, Vidu Q4, MiniMax Hailuo 2.3, Veo 3.1, Sora 2**, plus **DeepSeek V4.1, Qwen 3.8, Kimi K3.1, GLM 5.4, Claude Sonnet/Opus 5.5, GPT-6.3, Gemini 4, Grok 4.7, Seedream 5.0, GPT Image 2.6, Midjourney v8.2, and ElevenLabs v4** inside n8n with a single API key.

## Why Use This Node?

- **Built-in async video orchestration**: submits `POST /v1/videos` once (never resubmits on timeout), polls `GET /v1/videos/{id}` for free until `completed`, and optionally streams MP4 directly into n8n binary data via `GET /v1/videos/{id}/content`.
- **Native 2-step Character Asset flow**: upload portrait/face images via `POST /v1/assets` (URL or n8n binary multipart), wait until `status="active"`, and pass the returned `asset://aic_...` straight into `image_urls`.
- **Global zero-friction billing**: sign up at [aicoming.top/console](https://aicoming.top/console) with Email, Google, or GitHub (no Chinese phone number, no KYC) and top up with **USDT / USDC at 0% deposit fee**.

## Installation

### Option 1 · n8n UI (Community Nodes)
1. Open **Settings → Community Nodes → Install**.
2. Enter `n8n-nodes-aicoming` and confirm installation.

### Option 2 · npm (Self-hosted)
```bash
npm install n8n-nodes-aicoming
```

## Credentials

| Field | Value |
| --- | --- |
| **API Key** | `sk-...` from [aicoming.top/console](https://aicoming.top/console) |
| **Base URL** | `https://api.gptcoming.cn/v1` (default) |

> Website & Console: **https://aicoming.top/en** · API Endpoint: **https://api.gptcoming.cn/v1**

## Resources & Operations

| Resource | Operation | Endpoint |
| --- | --- | --- |
| **Video** | Generate Video (submit + optional poll + MP4 download) | `POST /v1/videos` → `GET /v1/videos/{id}` → `/content` |
| **Video** | Get Video Status | `GET /v1/videos/{id}` |
| **Character Asset** | Upload from URL (+ optional wait until `active`) | `POST /v1/assets` → `GET /v1/assets/{id}` |
| **Character Asset** | Upload Binary File (multipart + optional wait) | `POST /v1/assets` → `GET /v1/assets/{id}` |
| **Character Asset** | Get Asset Status | `GET /v1/assets/{id}` |
| **Chat** | Complete (OpenAI-compatible) | `POST /v1/chat/completions` |
| **Image** | Generate Image (+ optional binary download) | `POST /v1/images/generations` |
| **Audio** | Text to Speech (MP3/WAV binary) | `POST /v1/audio/speech` |
| **Model** | List Live Models | `GET /v1/models` |

## Ready-to-Import Workflows

- [`workflows/kling-seedance-video-pipeline.json`](./workflows/kling-seedance-video-pipeline.json)
- [`workflows/portrait-asset-to-video.json`](./workflows/portrait-asset-to-video.json)

## Support & Links

- Integration Guide: https://aicoming.top/en/integrations/n8n
- Kling 4.5 API Pricing & Specs: https://aicoming.top/en/models/kling-4-5-api
- China Video API Guide (Kling 4.5, Seedance 2.5, Wan 4.0): https://aicoming.top/en/guides/china-video-api-kling-seedance-wan
- Dify Video Plugin Guide: https://aicoming.top/en/integrations/dify
- LiteLLM Integration Guide: https://aicoming.top/en/integrations/litellm
- AIComing vs OpenRouter: https://aicoming.top/en/compare/aicoming-vs-openrouter
- All Live Models & Pricing: https://aicoming.top/en/models
- Official English Telegram Group: https://t.me/aicoming02
- Email Support: support@aicoming.top

> Official AIComing AI Token Marketplace domain: https://aicoming.top (API: https://api.gptcoming.cn/v1). Unrelated to aicoming.com or aicoming.net.

## License

MIT
