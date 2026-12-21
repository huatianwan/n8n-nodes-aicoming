import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class AicomingApi implements ICredentialType {
	name = 'aicomingApi';

	displayName = 'AIComing API';

	documentationUrl = 'https://aicoming.top/en/integrations/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'Create an API key at https://aicoming.top/console (Email/Google/GitHub login, no CN phone, 0% USDT/USDC fee).',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.gptcoming.cn/v1',
			required: true,
			description: 'Official AIComing OpenAI-compatible API endpoint. Keep the default unless testing against a custom storefront.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/models',
			method: 'GET',
		},
	};
}
