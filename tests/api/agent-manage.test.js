import { describe, expect, it } from 'vitest';
import { handleRequest } from '../../src/router/handler.js';
import { handleLogin, hashPassword } from '../../src/utils/auth.js';
import { createStoreEnv } from '../helpers/store-fakes.js';

const ORIGIN = 'https://2fa.example.com';

async function setupEnvWithAdmin() {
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
	return { env, jwt };
}

async function createToken(env, jwt, opts = {}) {
	const resp = await handleRequest(
		new Request(`${ORIGIN}/api/agent/tokens`, {
			method: 'POST',
			headers: {
				Cookie: `auth_token=${jwt}`,
				Origin: ORIGIN,
				'X-Requested-With': 'XMLHttpRequest',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ name: 'TestToken', allowedAccounts: null, ...opts }),
		}),
		env,
	);
	expect(resp.status).toBe(201);
	return resp.json();
}

function mcpCall(token, name, args = {}, id = 1) {
	return new Request(`${ORIGIN}/mcp`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
	});
}

describe('Agent opt-in management permissions (REST & MCP)', () => {
	it('keeps read-only tokens strictly blocked (403) and hides management MCP tools', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		const { token } = await createToken(env, jwt, { name: 'ReadOnly' });

		const addResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'GitHub', secret: 'JBSWY3DPEHPK3PXP' }),
			}),
			env,
		);
		expect(addResp.status).toBe(403);

		const listTokResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, { headers: { Authorization: `Bearer ${token}` } }),
			env,
		);
		expect(listTokResp.status).toBe(403);

		const batchResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/batch`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ secrets: [] }),
			}),
			env,
		);
		expect(batchResp.status).toBe(403);

		const toolsResp = await handleRequest(
			new Request(`${ORIGIN}/mcp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
				body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
			}),
			env,
		);
		const tools = (await toolsResp.json()).result.tools.map((t) => t.name);
		expect(tools).toEqual(['list_accounts', 'get_otp', 'get_server_time']);
	});

	it('supports account write, raw secret read/export, batch import, and backups when explicitly granted', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		const { token } = await createToken(env, jwt, {
			name: 'FullManager',
			allowAccountWrite: true,
			allowAccountImportBackup: true,
			allowSecretRead: true,
		});

		// Add account via REST
		const addResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'GitHub', account: 'alice@example.com', secret: 'JBSWY3DPEHPK3PXP' }),
			}),
			env,
		);
		expect(addResp.status).toBe(201);
		const createdAcc = (await addResp.json()).account;

		// Read raw secret & otpauth URI
		const secResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/${createdAcc.id}/secret`, {
				headers: { Authorization: `Bearer ${token}` },
			}),
			env,
		);
		expect(secResp.status).toBe(200);
		const secData = await secResp.json();
		expect(secData.secret).toBe('JBSWY3DPEHPK3PXP');
		expect(secData.otpauthUri).toContain('otpauth://totp/');

		// Update account via REST
		const updResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/${createdAcc.id}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'GitHub Work' }),
			}),
			env,
		);
		expect(updResp.status).toBe(200);
		expect((await updResp.json()).account.name).toBe('GitHub Work');

		// Export accounts via REST
		const expResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/export`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ format: 'json' }),
			}),
			env,
		);
		expect(expResp.status).toBe(200);
		const expData = await expResp.json();
		expect(expData.count).toBe(1);
		expect(expData.content).toContain('JBSWY3DPEHPK3PXP');

		// Batch import & backup via MCP
		const batchMcp = await handleRequest(
			mcpCall(token, 'batch_add_accounts', {
				secrets: [{ name: 'Cloudflare', account: 'ops', secret: 'MFRGGZDFMZTWQ2LK' }],
			}),
			env,
		);
		const batchRes = JSON.parse((await batchMcp.json()).result.content[0].text);
		expect(batchRes.ok).toBe(true);

		const backupMcp = await handleRequest(mcpCall(token, 'trigger_backup', {}), env);
		const backupRes = JSON.parse((await backupMcp.json()).result.content[0].text);
		expect(backupRes.ok).toBe(true);

		const listBackupsMcp = await handleRequest(mcpCall(token, 'list_backups', {}), env);
		const listBackupsRes = JSON.parse((await listBackupsMcp.json()).result.content[0].text);
		expect(listBackupsRes.backups.length).toBeGreaterThanOrEqual(1);

		// Delete account via MCP
		const delMcp = await handleRequest(mcpCall(token, 'delete_account', { id: createdAcc.id }), env);
		expect(JSON.parse((await delMcp.json()).result.content[0].text).deletedId).toBe(createdAcc.id);
	});

	it('enforces no privilege escalation and rejects mixed Cookie+Bearer on token management endpoints', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		// Add one account first so we can test whitelist scope escalation
		const writer = await createToken(env, jwt, { name: 'Seed', allowAccountWrite: true });
		const accResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'GitHub', account: 'alice', secret: 'JBSWY3DPEHPK3PXP' }),
			}),
			env,
		);
		const acc = (await accResp.json()).account;

		const { token: delegatedToken } = await createToken(env, jwt, {
			name: 'DelegatedManager',
			allowedAccounts: [acc.id],
			allowTokenManage: true,
			allowAccountWrite: false,
			allowSecretRead: false,
		});

		// Mixed Cookie + Bearer MUST be rejected with 401
		const mixed = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				headers: { Cookie: `auth_token=${jwt}`, Authorization: `Bearer ${delegatedToken}` },
			}),
			env,
		);
		expect(mixed.status).toBe(401);

		// Escalating capability flag MUST be rejected with 403
		const capEsc = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${delegatedToken}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'Escalated', allowedAccounts: [acc.id], allowSecretRead: true }),
			}),
			env,
		);
		expect(capEsc.status).toBe(403);

		// Escalating whitelist scope to null (all accounts) MUST be rejected with 403
		const scopeEsc = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${delegatedToken}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'GlobalEsc', allowedAccounts: null }),
			}),
			env,
		);
		expect(scopeEsc.status).toBe(403);

		// Creating a subset read-only token succeeds
		const subTokResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${delegatedToken}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'SubsetChild', allowedAccounts: [acc.id] }),
			}),
			env,
		);
		expect(subTokResp.status).toBe(201);
		const childId = (await subTokResp.json()).record.id;

		// Revoking the child token succeeds
		const delChild = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${childId}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${delegatedToken}` },
			}),
			env,
		);
		expect(delChild.status).toBe(200);

		// Delegated token CANNOT revoke or modify a higher-privileged/out-of-scope token (writer)
		const delWriter = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${writer.record.id}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${delegatedToken}` },
			}),
			env,
		);
		expect(delWriter.status).toBe(403);

		const updWriter = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${writer.record.id}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${delegatedToken}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'Hijacked' }),
			}),
			env,
		);
		expect(updWriter.status).toBe(403);

		// Delegated token CANNOT call revokeAll DELETE /api/agent/tokens
		const revokeAll = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'DELETE',
				headers: {
					Authorization: `Bearer ${delegatedToken}`,
					'X-Confirm-Revoke-All': 'revoke-all-agent-tokens',
				},
			}),
			env,
		);
		expect(revokeAll.status).toBe(403);
	});

	it('blocks whitelist-scoped allowAccountWrite from global adds and rejects non-boolean capability flags', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		const writer = await createToken(env, jwt, { name: 'Seed', allowAccountWrite: true });
		const accResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'GitHub', account: 'alice', secret: 'JBSWY3DPEHPK3PXP' }),
			}),
			env,
		);
		const acc = (await accResp.json()).account;

		// Whitelist-scoped allowAccountWrite token CANNOT create new global accounts (403)
		const wlWriter = await createToken(env, jwt, {
			name: 'WlWriter',
			allowedAccounts: [acc.id],
			allowAccountWrite: true,
		});
		const wlAdd = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${wlWriter.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'Probe', secret: 'MFRGGZDFMZTWQ2LK' }),
			}),
			env,
		);
		expect(wlAdd.status).toBe(403);

		// Non-boolean capability flag rejected with 400
		const badFlag = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: {
					Cookie: `auth_token=${jwt}`,
					Origin: ORIGIN,
					'X-Requested-With': 'XMLHttpRequest',
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ name: 'BadFlag', allowedAccounts: null, allowSecretRead: 'true' }),
			}),
			env,
		);
		expect(badFlag.status).toBe(400);
	});
});
