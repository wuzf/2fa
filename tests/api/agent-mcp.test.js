import { describe, expect, it } from 'vitest';
import { handleRequest } from '../../src/router/handler.js';
import { handleLogin, hashPassword } from '../../src/utils/auth.js';
import { runSecretsOperation } from '../../src/storage/secrets-store.js';
import { createStoreEnv, jsonRequest } from '../helpers/store-fakes.js';

const ORIGIN = 'https://2fa.example.com';

async function setupMcpEnv(allowHotpAdvance = false) {
	const env = createStoreEnv();
	const hash = await hashPassword('AdminPass123!');
	await env.SECRETS_KV.put('user_password', hash);
	const loginResp = await handleLogin(
		new Request(`${ORIGIN}/api/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ credential: 'AdminPass123!' }),
		}),
		env,
	);
	const jwt = /auth_token=([^;]+)/.exec(loginResp.headers.get('Set-Cookie') || '')[1];

	const s1 = (
		await (
			await runSecretsOperation(
				'secrets.add',
				jsonRequest('/api/secrets', { name: 'GitHub', account: 'alice', secret: 'JBSWY3DPEHPK3PXP' }),
				env,
			)
		).json()
	).data.secret;
	const hotp = (
		await (
			await runSecretsOperation(
				'secrets.add',
				jsonRequest('/api/secrets', { name: 'CorpVPN', account: 'ops', secret: 'GEZDGNBVGY3TQOJQ', type: 'HOTP', counter: 0 }),
				env,
			)
		).json()
	).data.secret;

	const tokResp = await handleRequest(
		new Request(`${ORIGIN}/api/agent/tokens`, {
			method: 'POST',
			headers: {
				Cookie: `auth_token=${jwt}`,
				Origin: ORIGIN,
				'X-Requested-With': 'XMLHttpRequest',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ name: 'MCP Client', allowedAccounts: null, allowHotpAdvance }),
		}),
		env,
	);
	const { token } = await tokResp.json();
	return { env, token, s1, hotp };
}

function mcpRequest(token, body, headers = {}) {
	return new Request(`${ORIGIN}/mcp`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
			Accept: 'application/json',
			...headers,
		},
		body: typeof body === 'string' ? body : JSON.stringify(body),
	});
}

describe('Native Stateless MCP Streamable HTTP Server (/mcp)', () => {
	it('enforces exact-origin, 405 on GET, 415 on non-JSON Content-Type, and strict 406 on missing/SSE-only/q=0 Accept', async () => {
		const { env, token } = await setupMcpEnv();

		// GET -> 405 + Allow: POST, OPTIONS
		const getResp = await handleRequest(new Request(`${ORIGIN}/mcp`, { method: 'GET' }), env);
		expect(getResp.status).toBe(405);
		expect(getResp.headers.get('Allow')).toBe('POST, OPTIONS');
		expect(getResp.headers.get('Access-Control-Allow-Origin')).toBeNull();

		// Cross-origin & literal "null" Origin -> 403 before auth, never wildcard CORS
		for (const badOrigin of ['https://evil.example', 'http://localhost:3000', 'null']) {
			const resp = await handleRequest(mcpRequest(token, { jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: badOrigin }), env);
			expect(resp.status, badOrigin).toBe(403);
			expect(resp.headers.get('Access-Control-Allow-Origin')).toBeNull();
		}

		// Exact same-origin echoes Origin + Vary: Origin
		const sameOrigin = await handleRequest(mcpRequest(token, { jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: ORIGIN }), env);
		expect(sameOrigin.status).toBe(200);
		expect(sameOrigin.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
		expect(sameOrigin.headers.get('Vary')).toContain('Origin');

		// Non-JSON Content-Type -> 415
		const ctResp = await handleRequest(
			new Request(`${ORIGIN}/mcp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain', Accept: 'application/json' },
				body: '{}',
			}),
			env,
		);
		expect(ctResp.status).toBe(415);

		// Strict Accept negotiation: missing, text/event-stream only, or application/json;q=0 -> 406
		for (const badAccept of [null, 'text/event-stream', 'text/plain', 'application/json;q=0']) {
			const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
			if (badAccept !== null) {
				headers.Accept = badAccept;
			}
			const resp = await handleRequest(new Request(`${ORIGIN}/mcp`, { method: 'POST', headers, body: '{}' }), env);
			expect(resp.status, String(badAccept)).toBe(406);
			expect(resp.headers.get('Access-Control-Allow-Origin')).toBeNull();
		}

		// Malformed JSON -> -32700
		const badJson = await handleRequest(mcpRequest(token, '{broken json'), env);
		expect(badJson.status).toBe(400);
		expect((await badJson.json()).error.code).toBe(-32700);
	});

	it('handles initialize, id: 0, 202 notifications, bounded batches (1..10), conditional advance_hotp, and tools/call', async () => {
		const { env, token, s1 } = await setupMcpEnv(false);

		const initResp = await handleRequest(
			mcpRequest(token, {
				jsonrpc: '2.0',
				id: 0,
				method: 'initialize',
				params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
			}),
			env,
		);
		expect(initResp.status).toBe(200);
		const initData = await initResp.json();
		expect(initData.id).toBe(0);
		expect(initData.result.protocolVersion).toBe('2025-03-26');

		// Notification -> 202 empty body
		const notifResp = await handleRequest(mcpRequest(token, { jsonrpc: '2.0', method: 'notifications/initialized' }), env);
		expect(notifResp.status).toBe(202);
		expect(await notifResp.text()).toBe('');

		// tools/list excludes advance_hotp when allowHotpAdvance is false
		const listTools = await handleRequest(mcpRequest(token, { jsonrpc: '2.0', id: 2, method: 'tools/list' }), env);
		const toolNames = (await listTools.json()).result.tools.map((tool) => tool.name);
		expect(toolNames).toEqual(['list_accounts', 'get_otp', 'get_server_time']);

		// Batch request with 2 items succeeds; empty batch or >10 batch fails
		const batchResp = await handleRequest(
			mcpRequest(token, [
				{ jsonrpc: '2.0', id: 'a', method: 'tools/call', params: { name: 'list_accounts', arguments: {} } },
				{
					jsonrpc: '2.0',
					id: 'b',
					method: 'tools/call',
					params: { name: 'get_otp', arguments: { id: s1.id, minRemaining: 0 } },
				},
			]),
			env,
		);
		expect(batchResp.status).toBe(200);
		const batchData = await batchResp.json();
		expect(batchData).toHaveLength(2);
		expect(JSON.parse(batchData[0].result.content[0].text).accounts).toHaveLength(2);
		expect(JSON.parse(batchData[1].result.content[0].text).code).toMatch(/^\d{6}$/);

		const emptyBatch = await handleRequest(mcpRequest(token, []), env);
		expect(emptyBatch.status).toBe(400);

		const bigBatch = await handleRequest(
			mcpRequest(
				token,
				Array.from({ length: 11 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' })),
			),
			env,
		);
		expect(bigBatch.status).toBe(400);

		// When allowHotpAdvance is true, advance_hotp IS exposed
		const { env: env2, token: hotpToken } = await setupMcpEnv(true);
		const listWithHotp = await handleRequest(mcpRequest(hotpToken, { jsonrpc: '2.0', id: 3, method: 'tools/list' }), env2);
		const names2 = (await listWithHotp.json()).result.tools.map((tool) => tool.name);
		expect(names2).toContain('advance_hotp');

		// Enforce additionalProperties: false on MCP tool arguments -> -32602
		const badArg = await handleRequest(
			mcpRequest(token, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_accounts', arguments: { bogus: '1' } } }),
			env,
		);
		expect(badArg.status).toBe(200);
		expect((await badArg.json()).error.code).toBe(-32602);

		// English localization on Accept-Language: en
		const enReject = await handleRequest(
			new Request(`${ORIGIN}/mcp`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
					Accept: 'text/event-stream',
					'Accept-Language': 'en',
				},
				body: '{}',
			}),
			env,
		);
		expect(enReject.status).toBe(406);
		expect((await enReject.json()).error.message).toBe('The Accept header must accept application/json');
	});
});
