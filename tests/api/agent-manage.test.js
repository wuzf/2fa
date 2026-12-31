import { describe, expect, it, vi } from 'vitest';
import { handleCORS, handleRequest } from '../../src/router/handler.js';
import { handleLogin, hashPassword, sha256Hex } from '../../src/utils/auth.js';
import { encryptData } from '../../src/utils/encryption.js';
import { invokeAgentStoreOperation } from '../../src/storage/secrets-store.js';
import { agentAddAccountInStore, agentDeleteAccountInStore, agentUpdateAccountInStore } from '../../src/api/agent/store.js';
import { saveHOTPCounterState } from '../../src/api/secrets/counter-state.js';
import { redactSensitiveString, sanitizeUrlForLog } from '../../src/utils/logger.js';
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

		// Omitting allowedAccounts on create is rejected with 400 (no silent global fallback)
		const omittedScope = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: {
					Cookie: `auth_token=${jwt}`,
					Origin: ORIGIN,
					'X-Requested-With': 'XMLHttpRequest',
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ name: 'MissingScope' }),
			}),
			env,
		);
		expect(omittedScope.status).toBe(400);
	});

	it('blocks delegated allowTokenManage expiry escalation, self-modification, creator-revoked pairing, and password-change freeze bypass', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		// Same capability set as shortLived (no extra flags) so expiry-only escalation is isolated
		const permanentSameCapToken = await createToken(env, jwt, { name: 'PermanentSameCap', allowTokenManage: true });
		const shortLived = await createToken(env, jwt, {
			name: 'ShortDelegated',
			allowTokenManage: true,
			expiresInDays: 1,
		});

		// 1. Self-modification of expiry/capabilities/scope is forbidden (403)
		const selfExtend = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${shortLived.record.id}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${shortLived.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ expiresAt: null }),
			}),
			env,
		);
		expect(selfExtend.status).toBe(403);

		// 2. Creating never-expiring or longer-lived child token is forbidden (403)
		const neverChild = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${shortLived.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'NeverChild', allowedAccounts: null, expiresAt: null }),
			}),
			env,
		);
		expect(neverChild.status).toBe(403);

		const longerChild = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${shortLived.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'LongerChild', allowedAccounts: null, expiresInDays: 10 }),
			}),
			env,
		);
		expect(longerChild.status).toBe(403);

		// 3. Omitting expiresAt inherits caller's expiry ceiling (never null)
		const inheritedChild = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${shortLived.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'InheritedChild', allowedAccounts: null }),
			}),
			env,
		);
		expect(inheritedChild.status).toBe(201);
		expect((await inheritedChild.json()).record.expiresAt).toBe(shortLived.record.expiresAt);

		// 4. Short-lived delegated token cannot modify or revoke a never-expiring sibling token with identical capabilities
		const revokePerm = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${permanentSameCapToken.record.id}`, {
				method: 'DELETE',
				headers: { Authorization: `Bearer ${shortLived.token}` },
			}),
			env,
		);
		expect(revokePerm.status).toBe(403);

		// 5. Pairing created by delegated token inherits expiry and is invalidated if creator is revoked before exchange
		const pairingResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/pairings`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${shortLived.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'DelegatedPair', allowedAccounts: null }),
			}),
			env,
		);
		expect(pairingResp.status).toBe(201);
		const { pairingCode } = await pairingResp.json();

		// Revoke creator token via admin before exchange
		const revokeCreator = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${shortLived.record.id}`, {
				method: 'DELETE',
				headers: {
					Cookie: `auth_token=${jwt}`,
					Origin: ORIGIN,
					'X-Requested-With': 'XMLHttpRequest',
				},
			}),
			env,
		);
		expect(revokeCreator.status).toBe(200);

		const exchAfterRevoke = await handleRequest(
			new Request(`${ORIGIN}/api/agent/pairings/exchange`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ pairingCode }),
			}),
			env,
		);
		expect(exchAfterRevoke.status).toBe(401);
		expect(exchAfterRevoke.headers.get('Access-Control-Allow-Origin')).toBeNull();

		// 6. Bearer allowTokenManage mutation is frozen (409) during admin password-change fencing window
		const delegatedForFence = await createToken(env, jwt, { name: 'FenceBearer', allowTokenManage: true });
		const curHash = await env.SECRETS_KV.get('user_password');
		const curDigest = await sha256Hex(curHash);
		const newDigest = await sha256Hex('fake-new-password-hash');
		const beginRes = await invokeAgentStoreOperation(env, 'agent.admin.beginPasswordChange', {
			currentPasswordDigest: curDigest,
			newPasswordDigest: newDigest,
			revokeAgentTokens: false,
		});
		expect(beginRes.ok).toBe(true);

		const frozenCreate = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${delegatedForFence.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'DuringFreeze', allowedAccounts: null }),
			}),
			env,
		);
		expect(frozenCreate.status).toBe(409);
		await invokeAgentStoreOperation(env, 'agent.admin.abortPasswordChange', { newPasswordDigest: newDigest });
	});

	it('enforces PUT account update invariants (no duplicate bypass, HOTP anti-rollback, counter reset, STEAM default digits)', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		const writer = await createToken(env, jwt, { name: 'AccountWriter', allowAccountWrite: true });

		// Create 2 accounts + 1 HOTP account
		const a1 = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/accounts`, {
						method: 'POST',
						headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
						body: JSON.stringify({ name: 'ServiceA', account: 'u1', secret: 'JBSWY3DPEHPK3PXP' }),
					}),
					env,
				)
			).json()
		).account;
		const a2 = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/accounts`, {
						method: 'POST',
						headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
						body: JSON.stringify({ name: 'ServiceB', account: 'u2', secret: 'MFRGGZDFMZTWQ2LK' }),
					}),
					env,
				)
			).json()
		).account;
		const hotp = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/accounts`, {
						method: 'POST',
						headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
						body: JSON.stringify({ name: 'HotpSvc', account: 'h1', secret: 'GEZDGNBVGY3TQOJQ', type: 'HOTP', counter: 5 }),
					}),
					env,
				)
			).json()
		).account;

		// Updating a2 to match a1 with identical OTP params MUST fail with 409 (no inverted check)
		const dupUpd = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/${a2.id}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: 'ServiceA', account: 'u1', secret: 'JBSWY3DPEHPK3PXP' }),
			}),
			env,
		);
		expect(dupUpd.status).toBe(409);

		// HOTP counter rollback in same generation MUST fail with 409
		const rollbackUpd = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/${hotp.id}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ counter: 0 }),
			}),
			env,
		);
		expect(rollbackUpd.status).toBe(409);

		// Rotating HOTP secret without counter resets counter to 0
		const rotatedHotp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/${hotp.id}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ secret: 'ONSWG4TFOQ======' }),
			}),
			env,
		);
		expect(rotatedHotp.status).toBe(200);
		expect((await rotatedHotp.json()).account.counter).toBe(0);

		// Switching TOTP -> STEAM without specifying digits defaults to 5 cleanly
		const steamSwitch = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/${a1.id}`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ type: 'STEAM' }),
			}),
			env,
		);
		expect(steamSwitch.status).toBe(200);
		expect((await steamSwitch.json()).account.digits).toBe(5);
	});

	it('blocks loopback cross-port admin Cookie escalation, backup limit=all, CSV formula injection, MCP heavy batching & loose get_otp URL matching', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		const full = await createToken(env, jwt, {
			name: 'Full',
			allowAccountWrite: true,
			allowAccountImportBackup: true,
			allowSecretRead: true,
		});

		// 1. Loopback cross-port admin Cookie POST/GET & preflight rejected with 403
		const crossPortGet = await handleRequest(
			new Request('http://localhost:8787/api/agent/tokens', {
				method: 'GET',
				headers: {
					Cookie: `auth_token=${jwt}`,
					Origin: 'http://localhost:3000',
					'Sec-Fetch-Site': 'same-site',
					'X-Requested-With': 'XMLHttpRequest',
				},
			}),
			env,
		);
		expect(crossPortGet.status).toBe(403);
		expect(crossPortGet.headers.get('Access-Control-Allow-Origin')).toBeNull();

		const crossPortPreflight = handleCORS(
			new Request('http://localhost:8787/api/agent/tokens', {
				method: 'OPTIONS',
				headers: {
					Origin: 'http://localhost:3000',
					'Access-Control-Request-Method': 'POST',
					'Access-Control-Request-Headers': 'content-type, x-requested-with',
				},
			}),
		);
		expect(crossPortPreflight.status).toBe(403);

		// Unauthenticated POST /api/agent/accounts/batch returns 401 before body parsing
		const unauthBatch = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/batch`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: 'not-even-json',
			}),
			env,
		);
		expect(unauthBatch.status).toBe(401);

		// Logger redacts otpauth:// URIs and token queries in URLs
		expect(redactSensitiveString('err otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXP')).toBe('err otpauth://[REDACTED]');
		expect(redactSensitiveString(sanitizeUrlForLog('https://2fa.example.com/api/secrets?token=2fa_at_abcdefgh1234567890'))).toBe(
			'https://2fa.example.com/api/secrets?token=[REDACTED]',
		);

		// 2. GET /api/agent/backups?limit=all rejected with 400
		const allBackups = await handleRequest(
			new Request(`${ORIGIN}/api/agent/backups?limit=all`, {
				headers: { Authorization: `Bearer ${full.token}` },
			}),
			env,
		);
		expect(allBackups.status).toBe(400);

		// 3. Seed OpenAI, GitHub, and formula-prefixed account; verify CSV neutralization, strict export validation & strict get_otp URL matching
		for (const payload of [
			{ name: 'OpenAI', account: 'dev@example.com', secret: 'JBSWY3DPEHPK3PXP' },
			{ name: 'GitHub', account: 'octo', secret: 'MFRGGZDFMZTWQ2LK' },
			{ name: '=CMD()', account: '+evil', secret: 'GEZDGNBVGY3TQOJQ' },
		]) {
			const r = await handleRequest(
				new Request(`${ORIGIN}/api/agent/accounts`, {
					method: 'POST',
					headers: { Authorization: `Bearer ${full.token}`, 'Content-Type': 'application/json' },
					body: JSON.stringify(payload),
				}),
				env,
			);
			expect(r.status).toBe(201);
		}

		// Export rejects top-level array and filter.ids, neutralizes CSV formula prefixes, and omits wildcard CORS
		const arrayExport = await handleRequest(
			new Request(`${ORIGIN}/api/agent/export`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${full.token}`, 'Content-Type': 'application/json' },
				body: '[]',
			}),
			env,
		);
		expect(arrayExport.status).toBe(400);

		const idsExport = await handleRequest(
			new Request(`${ORIGIN}/api/agent/export`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${full.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ format: 'json', filter: { ids: ['any'] } }),
			}),
			env,
		);
		expect(idsExport.status).toBe(400);

		const csvExport = await handleRequest(
			new Request(`${ORIGIN}/api/agent/export`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${full.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ format: 'csv' }),
			}),
			env,
		);
		expect(csvExport.status).toBe(200);
		expect(csvExport.headers.get('Access-Control-Allow-Origin')).toBeNull();
		const csvData = await csvExport.json();
		expect(csvData.content).toContain('"\'=CMD()"');
		expect(csvData.content).toContain('"\'+evil"');

		// Strict get_otp URL matching rejects 2-char substring collision (evil.ai.com -> OpenAI), lookalike TLD (github.xyz), and plaintext http://
		for (const badUrl of ['https://evil.ai.com/login', 'https://github.xyz/login', 'http://github.com/login']) {
			const r = await handleRequest(
				new Request(`${ORIGIN}/api/agent/otp?url=${encodeURIComponent(badUrl)}&minRemaining=0`, {
					headers: { Authorization: `Bearer ${full.token}` },
				}),
				env,
			);
			expect(r.status).toBe(404);
		}
		const goodUrl = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp?url=${encodeURIComponent('https://github.com/login')}&minRemaining=0`, {
				headers: { Authorization: `Bearer ${full.token}` },
			}),
			env,
		);
		expect(goodUrl.status).toBe(200);

		// 4. MCP batch limits heavy tools (max 1) and counts heavy+write independently (max 3 writes total),
		//    and rejects non-string filter values in MCP export_accounts instead of expanding export scope
		const mcpBatch = await handleRequest(
			new Request(`${ORIGIN}/mcp`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${full.token}`,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				body: JSON.stringify([
					{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'export_accounts', arguments: { format: 'json' } } },
					{ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'export_accounts', arguments: { format: 'json' } } },
				]),
			}),
			env,
		);
		expect(mcpBatch.status).toBe(200);
		const batchJson = await mcpBatch.json();
		expect(batchJson[0].result.isError).toBe(false);
		expect(batchJson[1].error.code).toBe(-32600);

		// Explicit empty / whitespace / null / non-string export filters are rejected on BOTH REST & MCP (never silently expand to all secrets)
		for (const badFilter of [{ service: '' }, { service: '   ' }, { service: null }, { service: 12345 }]) {
			const badRest = await handleRequest(
				new Request(`${ORIGIN}/api/agent/export`, {
					method: 'POST',
					headers: { Authorization: `Bearer ${full.token}`, 'Content-Type': 'application/json' },
					body: JSON.stringify({ format: 'json', filter: badFilter }),
				}),
				env,
			);
			expect(badRest.status).toBe(400);
			const badRestBody = await badRest.json();
			expect(badRestBody.content).toBeUndefined();

			const badMcp = await handleRequest(
				new Request(`${ORIGIN}/mcp`, {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${full.token}`,
						'Content-Type': 'application/json',
						Accept: 'application/json',
					},
					body: JSON.stringify({
						jsonrpc: '2.0',
						id: 3,
						method: 'tools/call',
						params: { name: 'export_accounts', arguments: { format: 'json', ...badFilter } },
					}),
				}),
				env,
			);
			expect(badMcp.status).toBe(200);
			const badMcpJson = await badMcp.json();
			expect(badMcpJson.result.isError).toBe(true);
			expect(JSON.stringify(badMcpJson)).not.toContain('JBSWY3DPEHPK3PXP');
		}

		// Multi-item MCP batch rejects ALL write tools (both create_token and update_account) BEFORE executing
		const tokenMgr = await createToken(env, jwt, { name: 'BatchMgr', allowTokenManage: true, allowAccountWrite: true });
		const beforeCount = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/tokens`, {
						method: 'GET',
						headers: { Cookie: `auth_token=${jwt}`, Origin: ORIGIN, 'X-Requested-With': 'XMLHttpRequest' },
					}),
					env,
				)
			).json()
		).tokens.length;
		const existingAcc = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/accounts`, {
						headers: { Authorization: `Bearer ${full.token}` },
					}),
					env,
				)
			).json()
		).accounts[0];
		const batchMint = await handleRequest(
			new Request(`${ORIGIN}/mcp`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${tokenMgr.token}`,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				body: JSON.stringify([
					{ jsonrpc: '2.0', id: 'm1', method: 'tools/call', params: { name: 'get_server_time', arguments: {} } },
					{
						jsonrpc: '2.0',
						id: 'm2',
						method: 'tools/call',
						params: { name: 'create_token', arguments: { name: 'NoBatchMint', allowedAccounts: null } },
					},
					{
						jsonrpc: '2.0',
						id: 'm3',
						method: 'tools/call',
						params: { name: 'update_account', arguments: { id: existingAcc.id, account: 'should-not-mutate' } },
					},
				]),
			}),
			env,
		);
		expect(batchMint.status).toBe(200);
		const batchMintJson = await batchMint.json();
		expect(batchMintJson[0].result.isError).toBe(false);
		expect(batchMintJson[1].error.code).toBe(-32600);
		expect(batchMintJson[2].error.code).toBe(-32600);
		const afterCount = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/tokens`, {
						method: 'GET',
						headers: { Cookie: `auth_token=${jwt}`, Origin: ORIGIN, 'X-Requested-With': 'XMLHttpRequest' },
					}),
					env,
				)
			).json()
		).tokens.length;
		expect(afterCount).toBe(beforeCount);
		const accAfterBatch = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/accounts`, {
						headers: { Authorization: `Bearer ${full.token}` },
					}),
					env,
				)
			).json()
		).accounts.find((a) => a.id === existingAcc.id);
		expect(accAfterBatch.account).toBe(existingAcc.account);

		// Single-element JSON-RPC array ALSO rejects write tools before execution (must use single JSON-RPC object)
		const singleArrayWrite = await handleRequest(
			new Request(`${ORIGIN}/mcp`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${tokenMgr.token}`,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				body: JSON.stringify([
					{
						jsonrpc: '2.0',
						id: 'single-arr-w',
						method: 'tools/call',
						params: { name: 'update_account', arguments: { id: existingAcc.id, account: 'no-single-array-mutate' } },
					},
				]),
			}),
			env,
		);
		expect(singleArrayWrite.status).toBe(200);
		const singleArrayJson = await singleArrayWrite.json();
		expect(singleArrayJson[0].error.code).toBe(-32600);
		const accAfterSingleArr = (
			await (
				await handleRequest(
					new Request(`${ORIGIN}/api/agent/accounts`, {
						headers: { Authorization: `Bearer ${full.token}` },
					}),
					env,
				)
			).json()
		).accounts.find((a) => a.id === existingAcc.id);
		expect(accAfterSingleArr.account).toBe(existingAcc.account);

		// 5. HOTP advance uses strict CORS (no wildcard *)
		const hotpCors = handleCORS(
			new Request(`${ORIGIN}/api/agent/otp/hotp`, {
				method: 'OPTIONS',
				headers: {
					Origin: 'https://evil.example',
					'Access-Control-Request-Method': 'POST',
					'Access-Control-Request-Headers': 'authorization, content-type',
				},
			}),
		);
		expect(hotpCors.status).toBe(403);

		// 6. Whitelist-scoped MCP tools/list hides global-only tools (add_account / batch_add_accounts / list_backups / trigger_backup)
		const scoped = await createToken(env, jwt, {
			name: 'ScopedTools',
			allowedAccounts: [
				(
					await (
						await handleRequest(
							new Request(`${ORIGIN}/api/agent/accounts`, {
								headers: { Authorization: `Bearer ${full.token}` },
							}),
							env,
						)
					).json()
				).accounts[0].id,
			],
			allowAccountWrite: true,
			allowAccountImportBackup: true,
			allowTokenManage: true,
		});
		const listToolsResp = await handleRequest(
			new Request(`${ORIGIN}/mcp`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${scoped.token}`,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
			}),
			env,
		);
		const tools = (await listToolsResp.json()).result.tools;
		const toolNames = tools.map((t) => t.name);
		expect(toolNames).not.toContain('add_account');
		expect(toolNames).not.toContain('batch_add_accounts');
		expect(toolNames).not.toContain('list_backups');
		expect(toolNames).not.toContain('trigger_backup');
		expect(toolNames).toContain('update_account');
		expect(tools.find((t) => t.name === 'create_token').inputSchema.required).toEqual(['name', 'allowedAccounts']);
		expect(tools.find((t) => t.name === 'create_pairing').inputSchema.required).toEqual(['name', 'allowedAccounts']);
	});

	it('enforces anti-rollback on legacy numeric-string HOTP counters (even with lower sidecar) and passes ctx as 5th arg to saveSecretsToKV', async () => {
		const { env, jwt } = await setupEnvWithAdmin();
		// Seed a legacy numeric-string HOTP record (counter: '7') PLUS a lower same-generation sidecar (counter: 3)
		const legacyHotp = {
			id: 'legacy-hotp-1',
			name: 'LegacyHotp',
			account: 'legacy',
			secret: 'JBSWY3DPEHPK3PXP',
			type: 'HOTP',
			digits: 6,
			algorithm: 'SHA1',
			counter: '7',
		};
		await env.SECRETS_KV.put('secrets', await encryptData([legacyHotp], env));
		await saveHOTPCounterState(env, legacyHotp, 3);

		const writer = await createToken(env, jwt, { name: 'LegacyWriter', allowAccountWrite: true });
		// Even with lower sidecar=3, effective counter stays max(7, 3) = 7 -> counter=5 MUST be rejected (409)
		const rollback = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts/legacy-hotp-1`, {
				method: 'PUT',
				headers: { Authorization: `Bearer ${writer.token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ counter: 5 }),
			}),
			env,
		);
		expect(rollback.status).toBe(409);

		// Directly invoke agentAddAccountInStore with default ctx = null (must NOT throw TypeError)
		// and with a mock waitUntil ctx (must schedule background backup via ctx.waitUntil)
		const fakeStorage = {
			map: new Map(),
			async get(k) {
				return this.map.get(k);
			},
			async put(k, v) {
				this.map.set(k, v);
			},
			async delete(k) {
				this.map.delete(k);
			},
			async list({ prefix = '' } = {}) {
				const out = new Map();
				for (const [k, v] of this.map.entries()) {
					if (k.startsWith(prefix)) {
						out.set(k, v);
					}
				}
				return out;
			},
		};
		const resNullCtx = await agentAddAccountInStore(
			fakeStorage,
			env,
			{
				clientIp: '127.0.0.1',
				bearerToken: writer.token,
				payload: { name: 'NullCtxSvc', account: 'a', secret: 'MFRGGZDFMZTWQ2LK' },
			},
			null,
		);
		expect(resNullCtx.ok).toBe(true);

		const waitUntil = vi.fn();
		const resWithCtx = await agentAddAccountInStore(
			fakeStorage,
			env,
			{
				clientIp: '127.0.0.1',
				bearerToken: writer.token,
				payload: { name: 'WithCtxSvc', account: 'b', secret: 'GEZDGNBVGY3TQOJQ' },
			},
			{ waitUntil },
		);
		expect(resWithCtx.ok).toBe(true);
		expect(waitUntil).toHaveBeenCalled();

		const waitUntilUpd = vi.fn();
		const updRes = await agentUpdateAccountInStore(
			fakeStorage,
			env,
			{
				clientIp: '127.0.0.1',
				bearerToken: writer.token,
				accountId: resWithCtx.data.account.id,
				payload: { account: 'b-updated' },
			},
			{ waitUntil: waitUntilUpd },
		);
		expect(updRes.ok).toBe(true);
		expect(waitUntilUpd).toHaveBeenCalled();

		const waitUntilDel = vi.fn();
		const delRes = await agentDeleteAccountInStore(
			fakeStorage,
			env,
			{
				clientIp: '127.0.0.1',
				bearerToken: writer.token,
				accountId: resWithCtx.data.account.id,
			},
			{ waitUntil: waitUntilDel },
		);
		expect(delRes.ok).toBe(true);
		expect(waitUntilDel).toHaveBeenCalled();
	});
});
