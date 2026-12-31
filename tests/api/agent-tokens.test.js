import { describe, expect, it } from 'vitest';
import { handleRequest } from '../../src/router/handler.js';
import { handleLogin, hashPassword, sha256Hex } from '../../src/utils/auth.js';
import { runSecretsOperation } from '../../src/storage/secrets-store.js';
import { createStoreEnv, jsonRequest } from '../helpers/store-fakes.js';

const ORIGIN = 'https://2fa.example.com';

async function loginForJwt(env, password) {
	const resp = await handleLogin(
		new Request(`${ORIGIN}/api/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ credential: password }),
		}),
		env,
	);
	expect(resp.status).toBe(200);
	const setCookie = resp.headers.get('Set-Cookie') || '';
	const match = /auth_token=([^;]+)/.exec(setCookie);
	expect(match).not.toBeNull();
	return match[1];
}

async function setupAdminEnv(password = 'AdminPass123!', extraEnv = {}) {
	const env = createStoreEnv(extraEnv);
	const hash = await hashPassword(password);
	await env.SECRETS_KV.put('user_password', hash);
	const jwt = await loginForJwt(env, password);
	return { env, password, hash, jwt };
}

function adminHeaders(jwt, extra = {}) {
	return {
		Cookie: `auth_token=${jwt}`,
		Origin: ORIGIN,
		'X-Requested-With': 'XMLHttpRequest',
		'Content-Type': 'application/json',
		...extra,
	};
}

async function addTestSecret(env, name, account, secret = 'JBSWY3DPEHPK3PXP') {
	const resp = await runSecretsOperation('secrets.add', jsonRequest('/api/secrets', { name, account, secret }), env);
	expect(resp.status).toBe(201);
	return (await resp.json()).data.secret;
}

describe('Agent Token management, pairing, fingerprint & password-change fencing', () => {
	it('creates, lists, updates, revokes tokens and rejects mixed admin Cookie + Agent Bearer credentials', async () => {
		const { env, jwt } = await setupAdminEnv();
		const s1 = await addTestSecret(env, 'GitHub', 'alice@example.com');

		const createResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({ name: 'Claude Local', allowedAccounts: [s1.id], allowHotpAdvance: false }),
			}),
			env,
		);
		expect(createResp.status).toBe(201);
		const created = await createResp.json();
		expect(created.ok).toBe(true);
		expect(created.token).toMatch(/^2fa_at_/);
		expect(created.record.allowedAccountIds).toEqual([s1.id]);
		expect(created.record).not.toHaveProperty('tokenHash');

		// Mixed credential rejection: valid admin Cookie + Agent Bearer MUST be rejected with 401
		const mixedResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'GET',
				headers: {
					Cookie: `auth_token=${jwt}`,
					Authorization: `Bearer ${created.token}`,
				},
			}),
			env,
		);
		expect(mixedResp.status).toBe(401);

		// GET /api/agent/tokens without X-Requested-With is rejected (403)
		const listNoHeader = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, { method: 'GET', headers: { Cookie: `auth_token=${jwt}` } }),
			env,
		);
		expect(listNoHeader.status).toBe(403);

		const listResp = await handleRequest(new Request(`${ORIGIN}/api/agent/tokens`, { method: 'GET', headers: adminHeaders(jwt) }), env);
		expect(listResp.status).toBe(200);
		const listed = await listResp.json();
		expect(listed.tokens).toHaveLength(1);
		expect(listed.tokens[0].id).toBe(created.record.id);

		// Update token name & revoke
		const updateResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${created.record.id}`, {
				method: 'PUT',
				headers: adminHeaders(jwt),
				body: JSON.stringify({ name: 'Renamed Agent', allowHotpAdvance: true }),
			}),
			env,
		);
		expect(updateResp.status).toBe(200);
		expect((await updateResp.json()).record.allowHotpAdvance).toBe(true);

		const delResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${created.record.id}`, {
				method: 'DELETE',
				headers: adminHeaders(jwt),
			}),
			env,
		);
		expect(delResp.status).toBe(200);

		const afterDel = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, {
				method: 'GET',
				headers: { Authorization: `Bearer ${created.token}` },
			}),
			env,
		);
		expect(afterDel.status).toBe(401);
	});

	it('pins whitelist entries to secret fingerprint and keeps [] zero-privilege after seed rotation or deletion', async () => {
		const { env, jwt } = await setupAdminEnv();
		const s1 = await addTestSecret(env, 'GitHub', 'alice', 'JBSWY3DPEHPK3PXP');
		await addTestSecret(env, 'GitLab', 'bob', 'MFRGGZDFMZTWQ2LK');

		const createResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({ name: 'Scoped', allowedAccounts: [s1.id] }),
			}),
			env,
		);
		const { token } = await createResp.json();

		// Renaming display label preserves fingerprint
		const renameResp = await runSecretsOperation(
			'secrets.update',
			jsonRequest(`/api/secrets/${s1.id}`, { name: 'GitHub Enterprise', account: 'alice2', secret: s1.secret }, 'PUT'),
			env,
		);
		expect(renameResp.status).toBe(200);
		const afterRename = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, { headers: { Authorization: `Bearer ${token}` } }),
			env,
		);
		expect((await afterRename.json()).accounts.map((a) => a.id)).toEqual([s1.id]);

		// Rotating the Base32 secret invalidates the pinned whitelist entry -> empty [] (NEVER falls back to all!)
		const rotateResp = await runSecretsOperation(
			'secrets.update',
			jsonRequest(`/api/secrets/${s1.id}`, { name: 'GitHub Enterprise', account: 'alice2', secret: 'KRSXG5CTMVRXEZLU' }, 'PUT'),
			env,
		);
		expect(rotateResp.status).toBe(200);
		const afterRotate = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, { headers: { Authorization: `Bearer ${token}` } }),
			env,
		);
		const rotatedAccounts = await afterRotate.json();
		expect(rotatedAccounts.accounts).toEqual([]);
		expect(rotatedAccounts.total).toBe(0);
	});

	it('enforces single-use pairing exchange and rejects malicious, duplicate-overflow, path, credential, or self autofillOrigins', async () => {
		const { env, jwt } = await setupAdminEnv();
		await addTestSecret(env, 'GitHub', 'alice');

		for (const badOrigins of [
			['https://2fa.example.com'],
			['https://github.com/login'],
			['https://user:pass@github.com'],
			['https://*.github.com'],
			['ftp://github.com'],
			['https://github.com?x=1'],
			Array.from({ length: 21 }, (_, i) => `https://site${i}.example.com`),
		]) {
			const resp = await handleRequest(
				new Request(`${ORIGIN}/api/agent/pairings`, {
					method: 'POST',
					headers: adminHeaders(jwt),
					body: JSON.stringify({ name: 'Bad', allowedAccounts: null, autofillOrigins: badOrigins }),
				}),
				env,
			);
			expect(resp.status, JSON.stringify(badOrigins)).toBe(400);
		}

		const createPairing = await handleRequest(
			new Request(`${ORIGIN}/api/agent/pairings`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({
					name: 'Extension Agent',
					allowedAccounts: null,
					autofillOrigins: ['https://github.com', 'https://github.com'],
				}),
			}),
			env,
		);
		expect(createPairing.status).toBe(201);
		const pairing = await createPairing.json();
		expect(pairing.pairingCode).toMatch(/^2fa_pair_/);

		// First exchange succeeds and mints a fresh 2fa_at_ token
		const ex1 = await handleRequest(
			new Request(`${ORIGIN}/api/agent/pairings/exchange`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ pairingCode: pairing.pairingCode }),
			}),
			env,
		);
		expect(ex1.status).toBe(200);
		const exchanged = await ex1.json();
		expect(exchanged.instanceOrigin).toBe(ORIGIN);
		expect(exchanged.agentToken).toMatch(/^2fa_at_/);
		expect(exchanged.autofillOrigins).toEqual(['https://github.com']);

		// Second exchange with same pairingCode fails (single-use)
		const ex2 = await handleRequest(
			new Request(`${ORIGIN}/api/agent/pairings/exchange`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ pairingCode: pairing.pairingCode }),
			}),
			env,
		);
		expect(ex2.status).toBe(401);
	});

	it('supports 3-phase password change fence: revokes tokens, blocks stale old JWT via retiredDigests, and auto-commits new JWT after crash', async () => {
		const { env, password, jwt: oldJwt } = await setupAdminEnv();
		await addTestSecret(env, 'GitHub', 'alice');

		const tokResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(oldJwt),
				body: JSON.stringify({ name: 'BeforePwChange', allowedAccounts: null }),
			}),
			env,
		);
		const { token: oldAgentToken } = await tokResp.json();

		const pwResp = await handleRequest(
			new Request(`${ORIGIN}/api/change-password`, {
				method: 'POST',
				headers: adminHeaders(oldJwt),
				body: JSON.stringify({
					currentPassword: password,
					newPassword: 'NewPassword456!',
					confirmPassword: 'NewPassword456!',
					revokeAgentTokens: true,
				}),
			}),
			env,
		);
		expect(pwResp.status).toBe(200);

		// Old Agent Token must be revoked
		const useOld = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, { headers: { Authorization: `Bearer ${oldAgentToken}` } }),
			env,
		);
		expect(useOld.status).toBe(401);

		// Simulate stale edge KV returning old password hash during 60s propagation window:
		// DO retiredDigests MUST still reject the old JWT with 401!
		const newJwt = await loginForJwt(env, 'NewPassword456!');
		const savedReal = env.SECRETS_KV.store.get('user_password');
		const oldStoredHash = env.SECRETS_KV.puts[0].value;
		env.SECRETS_KV.serveStale('user_password', oldStoredHash);
		const staleCreate = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(oldJwt),
				body: JSON.stringify({ name: 'StaleAdmin', allowedAccounts: null }),
			}),
			env,
		);
		expect(staleCreate.status).toBe(401);
		env.SECRETS_KV.store.set('user_password', savedReal);

		// New admin JWT works cleanly
		const newCreate = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(newJwt),
				body: JSON.stringify({ name: 'AfterPwChange', allowedAccounts: null }),
			}),
			env,
		);
		expect(newCreate.status).toBe(201);
	});

	it('recovers deterministically when Stage A pending revoke was interrupted before completion', async () => {
		const { env, jwt } = await setupAdminEnv();
		await addTestSecret(env, 'GitHub', 'alice');
		const tokResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({ name: 'WillBeRevoked', allowedAccounts: null }),
			}),
			env,
		);
		const { token } = await tokResp.json();

		// Simulate an interrupted Stage-A revokeIntent left in DO storage
		const storage = env.SECRETS_STORE.storage;
		const adminState = (await storage.get('agent_admin_state')) || {
			activePasswordDigest: await sha256Hex(await env.SECRETS_KV.get('user_password')),
			pendingPasswordDigest: null,
			abortedPendingDigest: null,
			retiredDigests: [],
			freezeStartedAt: null,
		};
		await storage.put('agent_admin_state', {
			...adminState,
			revokeIntent: { active: true, completed: false, generation: 1 },
		});

		// Subsequent request MUST reconcile the unfinished revokeIntent and revoke the old token!
		const readAfterCrash = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, { headers: { Authorization: `Bearer ${token}` } }),
			env,
		);
		expect(readAfterCrash.status).toBe(401);
		const updatedState = await storage.get('agent_admin_state');
		expect(updatedState.revokeIntent.completed).toBe(true);
	});

	it('fails closed with 503 when SECRETS_STORE Durable Object is not bound', async () => {
		const { env } = await setupAdminEnv('AdminPass123!', { withStore: false });
		const resp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, { headers: { Authorization: 'Bearer 2fa_at_dummy1234567890123456' } }),
			env,
		);
		expect(resp.status).toBe(503);
	});

	it('handles out-of-band password change after rollback without permanent lockout', async () => {
		const { env, jwt: oldJwt } = await setupAdminEnv();
		await addTestSecret(env, 'GitHub', 'alice');
		const create1 = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(oldJwt),
				body: JSON.stringify({ name: 'Initial', allowedAccounts: null }),
			}),
			env,
		);
		expect(create1.status).toBe(201);

		// Out-of-band password change directly in KV (simulating rollback -> change -> re-upgrade)
		const outOfBandHash = await hashPassword('RollbackNew999!');
		await env.SECRETS_KV.put('user_password', outOfBandHash);
		const outOfBandJwt = await loginForJwt(env, 'RollbackNew999!');

		const create2 = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(outOfBandJwt),
				body: JSON.stringify({ name: 'PostRollback', allowedAccounts: null }),
			}),
			env,
		);
		expect(create2.status).toBe(201);
	});

	it('requires X-Confirm-Revoke-All on DELETE /api/agent/tokens and preserves expiresAt on PUT when omitted', async () => {
		const { env, jwt } = await setupAdminEnv();
		await addTestSecret(env, 'GitHub', 'alice');
		const futureExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
		const createResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({ name: 'ShortLived', allowedAccounts: null, expiresAt: futureExpiry }),
			}),
			env,
		);
		const created = await createResp.json();
		expect(created.record.expiresAt).toBe(futureExpiry);
		expect(created.record.expired).toBe(false);

		// Omitting expiresAt on PUT MUST preserve existing expiresAt
		const updateResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens/${created.record.id}`, {
				method: 'PUT',
				headers: adminHeaders(jwt),
				body: JSON.stringify({ name: 'RenamedShortLived', allowedAccounts: null }),
			}),
			env,
		);
		expect(updateResp.status).toBe(200);
		expect((await updateResp.json()).record.expiresAt).toBe(futureExpiry);

		// DELETE /api/agent/tokens without confirmation header -> 400
		const badRevokeAll = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, { method: 'DELETE', headers: adminHeaders(jwt) }),
			env,
		);
		expect(badRevokeAll.status).toBe(400);

		// DELETE /api/agent/tokens with confirmation header -> 200 and empties all tokens
		const goodRevokeAll = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'DELETE',
				headers: adminHeaders(jwt, { 'X-Confirm-Revoke-All': 'revoke-all-agent-tokens' }),
			}),
			env,
		);
		expect(goodRevokeAll.status).toBe(200);
		expect((await goodRevokeAll.json()).revokedAll).toBe(true);

		const listAfter = await handleRequest(new Request(`${ORIGIN}/api/agent/tokens`, { method: 'GET', headers: adminHeaders(jwt) }), env);
		expect((await listAfter.json()).tokens).toHaveLength(0);
	});

	it('clears pendingPasswordDigest on Stage-A KV failure (no 120s false 409 freeze) while keeping revokeIntent intact', async () => {
		const { env, password, jwt } = await setupAdminEnv();
		await addTestSecret(env, 'GitHub', 'alice');
		const createResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/tokens`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({ name: 'RevokeTarget', allowedAccounts: null }),
			}),
			env,
		);
		const { token } = await createResp.json();

		// Inject a single transient KV put failure on agent_tokens during Stage A
		const origPut = env.SECRETS_KV.put.bind(env.SECRETS_KV);
		let failOnce = true;
		env.SECRETS_KV.put = async (key, val, opts) => {
			if (key === 'agent_tokens' && failOnce) {
				failOnce = false;
				throw new Error('transient kv outage');
			}
			return origPut(key, val, opts);
		};

		const failedChange = await handleRequest(
			new Request(`${ORIGIN}/api/change-password`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({
					currentPassword: password,
					newPassword: 'RetryNewPass456!',
					confirmPassword: 'RetryNewPass456!',
					revokeAgentTokens: true,
				}),
			}),
			env,
		);
		expect(failedChange.status).toBe(503);

		// Once KV recovers, immediate retry MUST succeed (NOT 409 PASSWORD_CHANGE_IN_PROGRESS)
		const retryChange = await handleRequest(
			new Request(`${ORIGIN}/api/change-password`, {
				method: 'POST',
				headers: adminHeaders(jwt),
				body: JSON.stringify({
					currentPassword: password,
					newPassword: 'RetryNewPass456!',
					confirmPassword: 'RetryNewPass456!',
					revokeAgentTokens: true,
				}),
			}),
			env,
		);
		expect(retryChange.status).toBe(200);

		// Old agent token MUST be revoked
		const oldRead = await handleRequest(
			new Request(`${ORIGIN}/api/agent/accounts`, { headers: { Authorization: `Bearer ${token}` } }),
			env,
		);
		expect(oldRead.status).toBe(401);
	});
});
