import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

interface AicomingCredentials {
	apiKey: string;
	baseUrl: string;
}

const DEFAULT_BASE_URL = 'https://api.gptcoming.cn/v1';

function normalizeBaseUrl(raw?: string): string {
	return String(raw || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function authHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
	return {
		Authorization: `Bearer ${apiKey}`,
		...(extra || {}),
	};
}

async function parseJsonOrThrow(res: Response, label: string): Promise<IDataObject> {
	const text = await res.text();
	let parsed: unknown = null;
	try {
		parsed = text ? JSON.parse(text) : {};
	} catch {
		parsed = null;
	}
	if (!res.ok) {
		const msg =
			parsed && typeof parsed === 'object'
				? (parsed as { error?: { message?: string }; message?: string }).error?.message ||
					(parsed as { message?: string }).message ||
					text
				: text;
		throw new Error(`${label} failed (HTTP ${res.status}): ${String(msg).slice(0, 400)}`);
	}
	if (!parsed || typeof parsed !== 'object') {
		throw new Error(`${label} returned non-JSON body: ${text.slice(0, 200)}`);
	}
	return parsed as IDataObject;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
	return fetch(url, {
		...init,
		signal: AbortSignal.timeout(timeoutMs),
	});
}

function parseCsv(raw: string): string[] {
	return raw
		.split(/[,\n]/)
		.map((s) => s.trim())
		.filter(Boolean);
}

async function pollVideoUntilDone(
	baseUrl: string,
	apiKey: string,
	taskId: string,
	pollIntervalMs: number,
	maxWaitMs: number,
): Promise<IDataObject> {
	const deadline = Date.now() + maxWaitMs;
	while (Date.now() < deadline) {
		const res = await fetchWithTimeout(
			`${baseUrl}/videos/${encodeURIComponent(taskId)}`,
			{ method: 'GET', headers: authHeaders(apiKey, { Accept: 'application/json' }) },
			60_000,
		);
		const data = await parseJsonOrThrow(res, `GET /videos/${taskId}`);
		const status = String(data.status || '').toLowerCase();
		if (status === 'completed' || status === 'succeeded') {
			return data;
		}
		if (status === 'failed' || status === 'cancelled' || status === 'canceled') {
			const errObj = data.error as IDataObject | undefined;
			const reason = errObj?.message || JSON.stringify(errObj || 'unknown error');
			throw new Error(`Video task ${taskId} ${status}: ${String(reason)}`);
		}
		await sleep(pollIntervalMs);
	}
	throw new Error(
		`Video task ${taskId} timed out after ${Math.round(maxWaitMs / 1000)}s. Poll GET /videos/${taskId} later — do NOT resubmit.`,
	);
}

async function pollAssetUntilActive(
	baseUrl: string,
	apiKey: string,
	assetId: string,
	pollIntervalMs: number,
	maxWaitMs: number,
): Promise<IDataObject> {
	const deadline = Date.now() + maxWaitMs;
	while (Date.now() < deadline) {
		const res = await fetchWithTimeout(
			`${baseUrl}/assets/${encodeURIComponent(assetId)}`,
			{ method: 'GET', headers: authHeaders(apiKey, { Accept: 'application/json' }) },
			30_000,
		);
		const payload = await parseJsonOrThrow(res, `GET /assets/${assetId}`);
		const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as IDataObject;
		const status = String(data.status || '').toLowerCase();
		if (status === 'active') {
			return data;
		}
		if (status === 'failed' || status === 'rejected' || status === 'error') {
			throw new Error(`Asset ${assetId} ${status}: ${String(data.fail_reason || data.message || 'rejected')}`);
		}
		await sleep(pollIntervalMs);
	}
	throw new Error(`Asset ${assetId} still processing after ${Math.round(maxWaitMs / 1000)}s.`);
}

export class Aicoming implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AIComing',
		name: 'aicoming',
		icon: 'file:aicoming.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["resource"] + ": " + $parameter["operation"]}}',
		description:
			'Call 275+ AI models via AIComing (Kling 4.5, Seedance 2.5, Wan 4.0, DeepSeek V4.1, Qwen 3.8, Claude, GPT) with built-in /v1/assets & video polling',
		defaults: {
			name: 'AIComing',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'aicomingApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Video', value: 'video' },
					{ name: 'Character Asset', value: 'asset' },
					{ name: 'Chat', value: 'chat' },
					{ name: 'Image', value: 'image' },
					{ name: 'Audio (TTS)', value: 'audio' },
					{ name: 'Model', value: 'model' },
				],
				default: 'video',
			},
			// Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['video'] } },
				options: [
					{
						name: 'Generate Video',
						value: 'generate',
						description: 'Submit POST /v1/videos, optionally poll until completed, and optionally download MP4 binary',
						action: 'Generate a video',
					},
					{
						name: 'Get Video Status',
						value: 'getStatus',
						description: 'Poll GET /v1/videos/{id} (free) and optionally download MP4 binary',
						action: 'Get video task status',
					},
				],
				default: 'generate',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['asset'] } },
				options: [
					{
						name: 'Upload From URL',
						value: 'uploadFromUrl',
						description: 'Upload a portrait/character image URL via POST /v1/assets and wait until active',
						action: 'Upload asset from URL',
					},
					{
						name: 'Upload Binary File',
						value: 'uploadBinary',
						description: 'Upload an n8n binary image via multipart POST /v1/assets and wait until active',
						action: 'Upload binary asset',
					},
					{
						name: 'Get Asset Status',
						value: 'getStatus',
						description: 'Check GET /v1/assets/{id}',
						action: 'Get asset status',
					},
				],
				default: 'uploadFromUrl',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['chat'] } },
				options: [
					{
						name: 'Complete',
						value: 'complete',
						description: 'Call OpenAI-compatible POST /v1/chat/completions',
						action: 'Run chat completion',
					},
				],
				default: 'complete',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['image'] } },
				options: [
					{
						name: 'Generate Image',
						value: 'generate',
						description: 'Call POST /v1/images/generations',
						action: 'Generate an image',
					},
				],
				default: 'generate',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['audio'] } },
				options: [
					{
						name: 'Text to Speech',
						value: 'speech',
						description: 'Convert text to MP3/WAV audio via POST /v1/audio/speech',
						action: 'Synthesize speech',
					},
				],
				default: 'speech',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['model'] } },
				options: [
					{
						name: 'List Models',
						value: 'list',
						description: 'Fetch live catalog from GET /v1/models',
						action: 'List live models',
					},
				],
				default: 'list',
			},

			// VIDEO: Generate
			{
				displayName: 'Video Model',
				name: 'videoModel',
				type: 'options',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				options: [
					{ name: 'Seedance 2.5', value: 'seedance-2.5' },
					{ name: 'Seedance 2.0', value: 'seedance-2.0' },
					{ name: 'Kling 4.5', value: 'kling-4.5' },
					{ name: 'Kling v4', value: 'kling-v4' },
					{ name: 'Wan 4.0', value: 'wan-4.0-happywan-item' },
					{ name: 'Wan 3.0 Video', value: 'wan3.0-video' },
					{ name: 'HappyWan', value: 'happywan' },
					{ name: 'Vidu Q4 Preview', value: 'viduq4-preview' },
					{ name: 'MiniMax Hailuo 2.3', value: 'minimax-hailuo-2.3' },
					{ name: 'Veo 3.1 Fast', value: 'veo3.1-fast' },
					{ name: 'Sora 2', value: 'sora-2' },
					{ name: 'Grok Imagine Video 1.5', value: 'grok-imagine-video-1.5' },
					{ name: 'Custom Model Slug', value: '__custom__' },
				],
				default: 'seedance-2.5',
			},
			{
				displayName: 'Custom Model Slug',
				name: 'customVideoModel',
				type: 'string',
				displayOptions: { show: { resource: ['video'], operation: ['generate'], videoModel: ['__custom__'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Prompt',
				name: 'prompt',
				type: 'string',
				typeOptions: { rows: 4 },
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Resolution',
				name: 'resolution',
				type: 'options',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				options: [
					{ name: '480p', value: '480p' },
					{ name: '720p', value: '720p' },
					{ name: '1080p', value: '1080p' },
					{ name: '4K', value: '4k' },
				],
				default: '720p',
			},
			{
				displayName: 'Duration (Seconds)',
				name: 'seconds',
				type: 'number',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				default: 5,
				typeOptions: { minValue: -1, maxValue: 60 },
				description: 'Clip duration in seconds (use -1 only on models that support auto duration).',
			},
			{
				displayName: 'Aspect Ratio',
				name: 'aspectRatio',
				type: 'options',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				options: [
					{ name: 'Model Default', value: '' },
					{ name: '16:9', value: '16:9' },
					{ name: '9:16', value: '9:16' },
					{ name: '1:1', value: '1:1' },
					{ name: '4:3', value: '4:3' },
					{ name: '3:4', value: '3:4' },
					{ name: '21:9', value: '21:9' },
				],
				default: '',
			},
			{
				displayName: 'First Frame / Single Image URL',
				name: 'image',
				type: 'string',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				default: '',
				description: 'Optional public image URL for image-to-video.',
			},
			{
				displayName: 'Image / Character Asset URLs (Comma-Separated)',
				name: 'imageUrls',
				type: 'string',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				default: '',
				description: 'Pass asset://aic_... returned by the Character Asset resource here (never put asset:// in references[].url).',
			},
			{
				displayName: 'Generate Audio',
				name: 'generateAudio',
				type: 'boolean',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				default: false,
			},
			{
				displayName: 'Negative Prompt',
				name: 'negativePrompt',
				type: 'string',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				default: '',
			},
			{
				displayName: 'Wait for Completion',
				name: 'waitForCompletion',
				type: 'boolean',
				displayOptions: { show: { resource: ['video'], operation: ['generate'] } },
				default: true,
			},
			{
				displayName: 'Task ID',
				name: 'taskId',
				type: 'string',
				displayOptions: { show: { resource: ['video'], operation: ['getStatus'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Poll Interval (Seconds)',
				name: 'pollIntervalSeconds',
				type: 'number',
				displayOptions: {
					show: {
						resource: ['video', 'asset'],
						operation: ['generate', 'uploadFromUrl', 'uploadBinary'],
					},
				},
				default: 4,
				typeOptions: { minValue: 1, maxValue: 60 },
			},
			{
				displayName: 'Max Wait (Seconds)',
				name: 'maxWaitSeconds',
				type: 'number',
				displayOptions: {
					show: {
						resource: ['video', 'asset'],
						operation: ['generate', 'uploadFromUrl', 'uploadBinary'],
					},
				},
				default: 600,
				typeOptions: { minValue: 10, maxValue: 1800 },
			},
			{
				displayName: 'Download MP4 as Binary',
				name: 'downloadBinary',
				type: 'boolean',
				displayOptions: { show: { resource: ['video', 'image'] } },
				default: false,
			},
			{
				displayName: 'Output Binary Property',
				name: 'binaryPropertyName',
				type: 'string',
				displayOptions: {
					show: {
						resource: ['video', 'image', 'audio', 'asset'],
					},
				},
				default: 'data',
			},

			// ASSET
			{
				displayName: 'Image URL',
				name: 'imageUrl',
				type: 'string',
				displayOptions: { show: { resource: ['asset'], operation: ['uploadFromUrl'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Asset Name',
				name: 'assetName',
				type: 'string',
				displayOptions: { show: { resource: ['asset'], operation: ['uploadFromUrl', 'uploadBinary'] } },
				default: 'character_01',
			},
			{
				displayName: 'Asset Type',
				name: 'assetType',
				type: 'options',
				displayOptions: { show: { resource: ['asset'], operation: ['uploadFromUrl', 'uploadBinary'] } },
				options: [
					{ name: 'Image', value: 'image' },
					{ name: 'Video', value: 'video' },
				],
				default: 'image',
			},
			{
				displayName: 'Wait Until Active',
				name: 'waitForActive',
				type: 'boolean',
				displayOptions: { show: { resource: ['asset'], operation: ['uploadFromUrl', 'uploadBinary'] } },
				default: true,
			},
			{
				displayName: 'Asset ID',
				name: 'assetId',
				type: 'string',
				displayOptions: { show: { resource: ['asset'], operation: ['getStatus'] } },
				default: '',
				required: true,
			},

			// CHAT
			{
				displayName: 'Chat Model',
				name: 'chatModel',
				type: 'options',
				displayOptions: { show: { resource: ['chat'], operation: ['complete'] } },
				options: [
					{ name: 'DeepSeek V4.1 Flash', value: 'deepseek-v4.1-flash' },
					{ name: 'DeepSeek V4 Pro', value: 'deepseek-v4-pro' },
					{ name: 'Qwen 3.8 Max', value: 'qwen3.8-max' },
					{ name: 'Qwen 3.8 Flash', value: 'qwen3.8-flash' },
					{ name: 'Kimi K3.1 Pro', value: 'kimi-k3.1-pro' },
					{ name: 'Kimi K2.7 Code', value: 'kimi-k2.7-code' },
					{ name: 'GLM 5.4', value: 'glm-5.4' },
					{ name: 'MiniMax M4', value: 'minimax-m4' },
					{ name: 'Claude Sonnet 5.5', value: 'claude-sonnet-5-5' },
					{ name: 'Claude Opus 5.5', value: 'claude-opus-5-5' },
					{ name: 'GPT-6.3 Astra', value: 'gpt-6.3-astra' },
					{ name: 'GPT-6.2 Sol', value: 'gpt-6.2-sol' },
					{ name: 'Gemini 4 Neon', value: 'gemini-4-neon' },
					{ name: 'Grok 4.7', value: 'grok-4.7' },
					{ name: 'Custom Model Slug', value: '__custom__' },
				],
				default: 'deepseek-v4.1-flash',
			},
			{
				displayName: 'Custom Model Slug',
				name: 'customChatModel',
				type: 'string',
				displayOptions: { show: { resource: ['chat'], operation: ['complete'], chatModel: ['__custom__'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'System Prompt',
				name: 'systemPrompt',
				type: 'string',
				typeOptions: { rows: 2 },
				displayOptions: { show: { resource: ['chat'], operation: ['complete'] } },
				default: '',
			},
			{
				displayName: 'User Message',
				name: 'userMessage',
				type: 'string',
				typeOptions: { rows: 4 },
				displayOptions: { show: { resource: ['chat'], operation: ['complete'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Temperature',
				name: 'temperature',
				type: 'number',
				displayOptions: { show: { resource: ['chat'], operation: ['complete'] } },
				default: 0.7,
				typeOptions: { minValue: 0, maxValue: 2, numberPrecision: 2 },
			},
			{
				displayName: 'Max Tokens',
				name: 'maxTokens',
				type: 'number',
				displayOptions: { show: { resource: ['chat'], operation: ['complete'] } },
				default: 0,
				description: 'Set to 0 to use model default.',
			},
			{
				displayName: 'JSON Mode',
				name: 'jsonMode',
				type: 'boolean',
				displayOptions: { show: { resource: ['chat'], operation: ['complete'] } },
				default: false,
			},

			// IMAGE
			{
				displayName: 'Image Model',
				name: 'imageModel',
				type: 'options',
				displayOptions: { show: { resource: ['image'], operation: ['generate'] } },
				options: [
					{ name: 'Doubao Seedream 5.0 Lite', value: 'doubao-seedream-5-0-lite' },
					{ name: 'GPT Image 2.6 Sunburst', value: 'gpt-image-2.6-sunburst' },
					{ name: 'Midjourney v8.2', value: 'midjourney-imagine-v8.2' },
					{ name: 'Custom Model Slug', value: '__custom__' },
				],
				default: 'doubao-seedream-5-0-lite',
			},
			{
				displayName: 'Custom Model Slug',
				name: 'customImageModel',
				type: 'string',
				displayOptions: { show: { resource: ['image'], operation: ['generate'], imageModel: ['__custom__'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Prompt',
				name: 'imagePrompt',
				type: 'string',
				typeOptions: { rows: 3 },
				displayOptions: { show: { resource: ['image'], operation: ['generate'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Size',
				name: 'imageSize',
				type: 'string',
				displayOptions: { show: { resource: ['image'], operation: ['generate'] } },
				default: '1024x1024',
			},

			// AUDIO
			{
				displayName: 'Audio Model',
				name: 'audioModel',
				type: 'options',
				displayOptions: { show: { resource: ['audio'], operation: ['speech'] } },
				options: [
					{ name: 'ElevenLabs v4', value: 'eleven-v4' },
					{ name: 'Custom Model Slug', value: '__custom__' },
				],
				default: 'eleven-v4',
			},
			{
				displayName: 'Custom Model Slug',
				name: 'customAudioModel',
				type: 'string',
				displayOptions: { show: { resource: ['audio'], operation: ['speech'], audioModel: ['__custom__'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Text Input',
				name: 'speechInput',
				type: 'string',
				typeOptions: { rows: 3 },
				displayOptions: { show: { resource: ['audio'], operation: ['speech'] } },
				default: '',
				required: true,
			},
			{
				displayName: 'Voice',
				name: 'voice',
				type: 'string',
				displayOptions: { show: { resource: ['audio'], operation: ['speech'] } },
				default: 'default',
			},

			// MODEL
			{
				displayName: 'Category Filter',
				name: 'modelCategory',
				type: 'options',
				displayOptions: { show: { resource: ['model'], operation: ['list'] } },
				options: [
					{ name: 'All', value: 'all' },
					{ name: 'Video', value: 'video' },
					{ name: 'Chat / Text', value: 'chat' },
					{ name: 'Image', value: 'image' },
					{ name: 'Audio', value: 'audio' },
				],
				default: 'all',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const creds = (await this.getCredentials('aicomingApi')) as unknown as AicomingCredentials;
		const baseUrl = normalizeBaseUrl(creds?.baseUrl);
		const apiKey = String(creds?.apiKey || '').trim();
		if (!apiKey) {
			throw new NodeOperationError(this.getNode(), 'AIComing API Key is required.');
		}

		for (let i = 0; i < items.length; i += 1) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'video') {
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;
					const downloadBinary = this.getNodeParameter('downloadBinary', i, false) as boolean;
					let result: IDataObject;
					let taskId = '';

					if (operation === 'generate') {
						const picked = this.getNodeParameter('videoModel', i) as string;
						const model = picked === '__custom__' ? (this.getNodeParameter('customVideoModel', i) as string).trim() : picked;
						const prompt = this.getNodeParameter('prompt', i) as string;
						const resolution = this.getNodeParameter('resolution', i) as string;
						const seconds = this.getNodeParameter('seconds', i) as number;
						const aspectRatio = (this.getNodeParameter('aspectRatio', i, '') as string).trim();
						const image = (this.getNodeParameter('image', i, '') as string).trim();
						const imageUrlsRaw = (this.getNodeParameter('imageUrls', i, '') as string).trim();
						const generateAudio = this.getNodeParameter('generateAudio', i, false) as boolean;
						const negativePrompt = (this.getNodeParameter('negativePrompt', i, '') as string).trim();
						const waitForCompletion = this.getNodeParameter('waitForCompletion', i, true) as boolean;
						const pollIntervalMs = Math.max(1, this.getNodeParameter('pollIntervalSeconds', i, 4) as number) * 1000;
						const maxWaitMs = Math.max(10, this.getNodeParameter('maxWaitSeconds', i, 600) as number) * 1000;

						const payload: IDataObject = {
							model,
							prompt,
							resolution,
							seconds,
						};
						if (aspectRatio) payload.aspect_ratio = aspectRatio;
						if (image) payload.image = image;
						if (imageUrlsRaw) payload.image_urls = parseCsv(imageUrlsRaw);
						if (generateAudio) payload.audio = true;
						if (negativePrompt) payload.negative_prompt = negativePrompt;

						const subRes = await fetchWithTimeout(
							`${baseUrl}/videos`,
							{
								method: 'POST',
								headers: authHeaders(apiKey, { 'Content-Type': 'application/json' }),
								body: JSON.stringify(payload),
							},
							320_000,
						);
						const submitted = await parseJsonOrThrow(subRes, 'POST /videos');
						taskId = String(submitted.id || '');
						if (!taskId) {
							throw new Error(`POST /videos did not return a task id: ${JSON.stringify(submitted)}`);
						}
						result = waitForCompletion
							? await pollVideoUntilDone(baseUrl, apiKey, taskId, pollIntervalMs, maxWaitMs)
							: submitted;
					} else {
						taskId = (this.getNodeParameter('taskId', i) as string).trim();
						const stRes = await fetchWithTimeout(
							`${baseUrl}/videos/${encodeURIComponent(taskId)}`,
							{ method: 'GET', headers: authHeaders(apiKey, { Accept: 'application/json' }) },
							60_000,
						);
						result = await parseJsonOrThrow(stRes, `GET /videos/${taskId}`);
					}

					const meta = (result.metadata && typeof result.metadata === 'object' ? result.metadata : {}) as IDataObject;
					const videoUrl = String(meta.video_url || result.video_url || '');
					const outItem: INodeExecutionData = {
						json: {
							task_id: taskId || result.id,
							status: result.status,
							video_url: videoUrl,
							model: result.model,
							raw: result,
						},
					};

					const statusStr = String(result.status || '').toLowerCase();
					if (downloadBinary && taskId && (statusStr === 'completed' || statusStr === 'succeeded')) {
						const dlRes = await fetchWithTimeout(
							`${baseUrl}/videos/${encodeURIComponent(taskId)}/content`,
							{ method: 'GET', headers: authHeaders(apiKey) },
							180_000,
						);
						if (!dlRes.ok) {
							throw new Error(`GET /videos/${taskId}/content failed (HTTP ${dlRes.status})`);
						}
						const buf = Buffer.from(await dlRes.arrayBuffer());
						outItem.binary = {
							[binaryPropertyName]: await this.helpers.prepareBinaryData(
								buf,
								`${taskId}.mp4`,
								dlRes.headers.get('content-type') || 'video/mp4',
							),
						};
					}
					returnData.push(outItem);
				} else if (resource === 'asset') {
					const pollIntervalMs = Math.max(1, this.getNodeParameter('pollIntervalSeconds', i, 3) as number) * 1000;
					const maxWaitMs = Math.max(10, this.getNodeParameter('maxWaitSeconds', i, 120) as number) * 1000;
					let assetData: IDataObject;

					if (operation === 'getStatus') {
						const assetId = (this.getNodeParameter('assetId', i) as string).trim();
						const res = await fetchWithTimeout(
							`${baseUrl}/assets/${encodeURIComponent(assetId)}`,
							{ method: 'GET', headers: authHeaders(apiKey, { Accept: 'application/json' }) },
							30_000,
						);
						const payload = await parseJsonOrThrow(res, `GET /assets/${assetId}`);
						assetData = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as IDataObject;
					} else {
						const assetName = (this.getNodeParameter('assetName', i, 'character_01') as string).trim();
						const assetType = this.getNodeParameter('assetType', i, 'image') as string;
						const waitForActive = this.getNodeParameter('waitForActive', i, true) as boolean;
						let uploadRes: Response;

						if (operation === 'uploadFromUrl') {
							const url = (this.getNodeParameter('imageUrl', i) as string).trim();
							uploadRes = await fetchWithTimeout(
								`${baseUrl}/assets`,
								{
									method: 'POST',
									headers: authHeaders(apiKey, { 'Content-Type': 'application/json' }),
									body: JSON.stringify({ url, name: assetName, type: assetType }),
								},
								60_000,
							);
						} else {
							const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;
							const binaryMeta = items[i].binary?.[binaryPropertyName];
							if (!binaryMeta) {
								throw new Error(`Input item ${i} does not contain binary property "${binaryPropertyName}".`);
							}
							const buf = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
							const form = new FormData();
							form.append(
								'file',
								new Blob([new Uint8Array(buf)], { type: binaryMeta.mimeType || 'image/jpeg' }),
								binaryMeta.fileName || `${assetName}.jpg`,
							);
							form.append('name', assetName);
							form.append('type', assetType);
							uploadRes = await fetchWithTimeout(
								`${baseUrl}/assets`,
								{
									method: 'POST',
									headers: authHeaders(apiKey),
									body: form,
								},
								120_000,
							);
						}
						const payload = await parseJsonOrThrow(uploadRes, 'POST /assets');
						assetData = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as IDataObject;
						const assetId = String(assetData.id || '');
						if (waitForActive && assetId && String(assetData.status || '').toLowerCase() !== 'active') {
							assetData = await pollAssetUntilActive(baseUrl, apiKey, assetId, pollIntervalMs, maxWaitMs);
						}
					}

					const finalId = String(assetData.id || '');
					returnData.push({
						json: {
							id: finalId,
							asset_url: String(assetData.asset_url || (finalId ? `asset://${finalId}` : '')),
							status: assetData.status,
							raw: assetData,
						},
					});
				} else if (resource === 'chat') {
					const picked = this.getNodeParameter('chatModel', i) as string;
					const model = picked === '__custom__' ? (this.getNodeParameter('customChatModel', i) as string).trim() : picked;
					const systemPrompt = (this.getNodeParameter('systemPrompt', i, '') as string).trim();
					const userMessage = this.getNodeParameter('userMessage', i) as string;
					const temperature = this.getNodeParameter('temperature', i, 0.7) as number;
					const maxTokens = this.getNodeParameter('maxTokens', i, 0) as number;
					const jsonMode = this.getNodeParameter('jsonMode', i, false) as boolean;

					const messages: IDataObject[] = [];
					if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
					messages.push({ role: 'user', content: userMessage });
					const body: IDataObject = { model, messages, temperature };
					if (maxTokens > 0) body.max_tokens = maxTokens;
					if (jsonMode) body.response_format = { type: 'json_object' };

					const res = await fetchWithTimeout(
						`${baseUrl}/chat/completions`,
						{
							method: 'POST',
							headers: authHeaders(apiKey, { 'Content-Type': 'application/json' }),
							body: JSON.stringify(body),
						},
						120_000,
					);
					const data = await parseJsonOrThrow(res, 'POST /chat/completions');
					const choices = Array.isArray(data.choices) ? (data.choices as IDataObject[]) : [];
					const msg = (choices[0]?.message as IDataObject | undefined) || {};
					returnData.push({
						json: {
							content: msg.content ?? '',
							model: data.model || model,
							usage: data.usage || null,
							raw: data,
						},
					});
				} else if (resource === 'image') {
					const picked = this.getNodeParameter('imageModel', i) as string;
					const model = picked === '__custom__' ? (this.getNodeParameter('customImageModel', i) as string).trim() : picked;
					const prompt = this.getNodeParameter('imagePrompt', i) as string;
					const size = this.getNodeParameter('imageSize', i, '1024x1024') as string;
					const downloadBinary = this.getNodeParameter('downloadBinary', i, false) as boolean;
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;

					const res = await fetchWithTimeout(
						`${baseUrl}/images/generations`,
						{
							method: 'POST',
							headers: authHeaders(apiKey, { 'Content-Type': 'application/json' }),
							body: JSON.stringify({ model, prompt, size, n: 1 }),
						},
						180_000,
					);
					const data = await parseJsonOrThrow(res, 'POST /images/generations');
					const first = (Array.isArray(data.data) ? data.data[0] : {}) as IDataObject;
					const imageUrl = String(first?.url || '');
					const outItem: INodeExecutionData = {
						json: {
							url: imageUrl,
							model,
							raw: data,
						},
					};
					if (downloadBinary && imageUrl) {
						const dlRes = await fetchWithTimeout(imageUrl, { method: 'GET' }, 60_000);
						if (!dlRes.ok) throw new Error(`Image download failed (HTTP ${dlRes.status})`);
						const buf = Buffer.from(await dlRes.arrayBuffer());
						outItem.binary = {
							[binaryPropertyName]: await this.helpers.prepareBinaryData(
								buf,
								'aicoming-image.png',
								dlRes.headers.get('content-type') || 'image/png',
							),
						};
					}
					returnData.push(outItem);
				} else if (resource === 'audio') {
					const picked = this.getNodeParameter('audioModel', i) as string;
					const model = picked === '__custom__' ? (this.getNodeParameter('customAudioModel', i) as string).trim() : picked;
					const input = this.getNodeParameter('speechInput', i) as string;
					const voice = this.getNodeParameter('voice', i, 'default') as string;
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;

					const res = await fetchWithTimeout(
						`${baseUrl}/audio/speech`,
						{
							method: 'POST',
							headers: authHeaders(apiKey, { 'Content-Type': 'application/json' }),
							body: JSON.stringify({ model, input, voice }),
						},
						120_000,
					);
					if (!res.ok) {
						throw new Error(`POST /audio/speech failed (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
					}
					const buf = Buffer.from(await res.arrayBuffer());
					returnData.push({
						json: { model, voice, bytes: buf.length },
						binary: {
							[binaryPropertyName]: await this.helpers.prepareBinaryData(
								buf,
								'speech.mp3',
								res.headers.get('content-type') || 'audio/mpeg',
							),
						},
					});
				} else if (resource === 'model') {
					const category = this.getNodeParameter('modelCategory', i, 'all') as string;
					const res = await fetchWithTimeout(
						`${baseUrl}/models`,
						{ method: 'GET', headers: authHeaders(apiKey, { Accept: 'application/json' }) },
						30_000,
					);
					const payload = await parseJsonOrThrow(res, 'GET /models');
					const all = Array.isArray(payload.data) ? (payload.data as IDataObject[]) : [];
					const filtered =
						category === 'all'
							? all
							: all.filter((m) => {
									const t = String(m.type || '').toLowerCase();
									const c = String(m.category || '').toLowerCase();
									if (category === 'chat') return t === 'chat' || c === 'text' || c === 'deepseek' || c === 'anthropic';
									return t === category || c === category;
								});
					returnData.push({
						json: {
							count: filtered.length,
							models: filtered,
						},
					});
				} else {
					throw new Error(`Unsupported resource: ${resource}`);
				}
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: error instanceof Error ? error.message : String(error) },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
