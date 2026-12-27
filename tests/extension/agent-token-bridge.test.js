import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllAgentTokens, deleteAgentToken, getAgentToken, hasAgentToken, saveAgentToken } from '../../extension/src/shared/token-vault.js';
import { getConnectionStatus, saveSettings } from '../../extension/src/shared/storage.js';
import { generateTokenCode, generateTokenCodes, listTokenAccounts } from '../../extension/src/bridge/token-api.js';
import { createCodePreview } from '../../extension/src/popup/code-preview.js';

const INSTANCE = 'https://2fa.example.com';
const TOKEN = '2fa_at_abcdefghijklmnopqrstuvwxyz123456';

describe('Extension Agent Token IndexedDB vault, 3-mode storage & dual-timestamp bridge', () => {
	let localStore;

	beforeEach(async () => {
		localStore = {};
		vi.stubGlobal('chrome', {
			storage: {
				local: {
					get: vi.fn(async (key) => (typeof key === 'string' ? { [key]: localStore[key] } : { ...localStore })),
					set: vi.fn(async (patch) => Object.assign(localStore, patch)),
					remove: vi.fn(async (key) => {
						delete localStore[key];
					}),
				},
				session: {
					get: vi.fn(async () => ({})),
					set: vi.fn(async () => {}),
					remove: vi.fn(async () => {}),
				},
			},
			i18n: { getUILanguage: () => 'en' },
		});
		await clearAllAgentTokens();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('stores Agent Token in extension-origin IndexedDB only (never in chrome.storage.local)', async () => {
		await expect(saveAgentToken(INSTANCE, 'not-a-valid-token')).rejects.toThrow();
		await saveAgentToken(INSTANCE, TOKEN);
		expect(await hasAgentToken(INSTANCE)).toBe(true);
		expect(await getAgentToken(INSTANCE)).toBe(TOKEN);
		expect(JSON.stringify(localStore)).not.toContain(TOKEN);

		await deleteAgentToken(INSTANCE);
		expect(await hasAgentToken(INSTANCE)).toBe(false);
		expect(await getAgentToken(INSTANCE)).toBeNull();
	});

	it('persists explicit 3-mode connection (session/offline/token) without silent fallback from token mode', async () => {
		await saveSettings(INSTANCE, { mode: 'token' });
		expect(await getConnectionStatus(INSTANCE)).toEqual({ mode: 'token' });
		expect(localStore.offlineInstances).toEqual([]);
		expect(localStore.instanceConnections[INSTANCE]).toEqual({ mode: 'token' });

		// Even if offlineInstances is empty or session is default, token mode stays token
		await saveSettings(INSTANCE, { mode: 'offline' });
		expect(await getConnectionStatus(INSTANCE)).toEqual({ mode: 'offline' });
		await saveSettings(INSTANCE, { mode: 'session' });
		expect(await getConnectionStatus(INSTANCE)).toEqual({ mode: 'session' });
	});

	it('computes conservative dual-timestamp bounds and never promotes nextCode inside [currentExpiresAt, nextStartsAt)', async () => {
		await saveAgentToken(INSTANCE, TOKEN);
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
		const baseWall = 1800000000000;
		vi.setSystemTime(baseWall);

		const account = { id: 'acc-1', name: 'GitHub', account: 'alice', type: 'TOTP', digits: 6 };
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url, init) => {
				expect(init.credentials).toBe('omit');
				expect(init.redirect).toBe('error');
				expect(init.cache).toBe('no-store');
				expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
				// Simulate 600ms network RTT
				vi.advanceTimersByTime(600);
				if (String(url).includes('/api/agent/accounts')) {
					return new Response(JSON.stringify({ ok: true, accounts: [account] }), { status: 200 });
				}
				if (init.method === 'POST') {
					return new Response(
						JSON.stringify({
							ok: true,
							items: [{ id: 'acc-1', ok: true, code: '123456', nextCode: '654321', digits: 6, period: 30, remainingMs: 5000 }],
						}),
						{ status: 200 },
					);
				}
				return new Response(
					JSON.stringify({ ok: true, code: '123456', nextCode: '654321', digits: 6, period: 30, remainingMs: 5000 }),
					{ status: 200 },
				);
			}),
		);

		const listed = await listTokenAccounts({ instanceOrigin: INSTANCE });
		expect(listed.accounts.map((item) => item.id)).toEqual(['acc-1']);

		const single = await generateTokenCode({ instanceOrigin: INSTANCE, id: 'acc-1', metadata: account, includeNext: true });
		expect(single.dualTimestamp).toBe(true);
		expect(single.nextStartsAt - single.expiresAt).toBeGreaterThanOrEqual(600);
		expect(single.nextExpiresAt).toBe(single.expiresAt + 30000);

		const batch = await generateTokenCodes({ instanceOrigin: INSTANCE, accounts: [account], includeNext: true });
		expect(batch[0].code).toBe('123456');

		// Verify code-preview clears code rather than promoting nextCode early during uncertainty gap
		const requestCode = vi
			.fn()
			.mockResolvedValueOnce({
				code: '123456',
				digits: 6,
				period: 30,
				expiresAt: Date.now() + 4000,
				nextCode: '654321',
				nextStartsAt: Date.now() + 4600,
				nextExpiresAt: Date.now() + 34000,
				dualTimestamp: true,
			})
			.mockImplementation(() => new Promise(() => {}));
		const preview = createCodePreview({ requestCode, onChange: () => {}, prefetchMs: 5000 });
		await preview.open(account);
		expect(preview.getState().code).toBe('123456');

		// Advance into [currentExpiresAt, nextStartsAt) uncertainty gap (+4100ms): MUST NOT promote 654321!
		await vi.advanceTimersByTimeAsync(4100);
		expect(preview.getState().code).toBeNull();
		preview.destroy();
	});

	it('integrates end-to-end with real Worker /api/agent/* responses, handles fractional RTT, errorCode, and non-JSON 403 WAF responses', async () => {
		const { handleRequest } = await import('../../src/router/handler.js');
		const { handleLogin, hashPassword } = await import('../../src/utils/auth.js');
		const { runSecretsOperation } = await import('../../src/storage/secrets-store.js');
		const { createStoreEnv, jsonRequest } = await import('../helpers/store-fakes.js');
		const { validateGeneratedCode } = await import('../../extension/src/background/source-service.js');

		const env = createStoreEnv();
		await env.SECRETS_KV.put('user_password', await hashPassword('AdminPass123!'));
		const loginResp = await handleLogin(
			new Request(`${INSTANCE}/api/login`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ credential: 'AdminPass123!' }),
			}),
			env,
		);
		const jwt = /auth_token=([^;]+)/.exec(loginResp.headers.get('Set-Cookie') || '')[1];
		const secret = (
			await (
				await runSecretsOperation(
					'secrets.add',
					jsonRequest('/api/secrets', { name: 'GitHub', account: 'alice@example.com', secret: 'JBSWY3DPEHPK3PXP' }),
					env,
				)
			).json()
		).data.secret;
		const tokResp = await handleRequest(
			new Request(`${INSTANCE}/api/agent/tokens`, {
				method: 'POST',
				headers: {
					Cookie: `auth_token=${jwt}`,
					Origin: INSTANCE,
					'X-Requested-With': 'XMLHttpRequest',
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ name: 'RealBridge', allowedAccounts: null }),
			}),
			env,
		);
		const { token } = await tokResp.json();
		await saveAgentToken(INSTANCE, token);

		// Route extension fetch straight to real Worker handleRequest (NO fake period mocks!)
		vi.stubGlobal(
			'fetch',
			vi.fn((url, init) => handleRequest(new Request(String(url), init), env)),
		);

		const listed = await listTokenAccounts({ instanceOrigin: INSTANCE });
		expect(listed.accounts).toHaveLength(1);
		expect(listed.accounts[0].id).toBe(secret.id);

		const startedWallTime = Date.now();
		const startedMono = performance.now();
		const single = await generateTokenCode({
			instanceOrigin: INSTANCE,
			id: secret.id,
			metadata: listed.accounts[0],
			includeNext: true,
		});
		const receivedAt = Date.now();
		expect(single.code).toMatch(/^\d{6}$/);
		expect(single.nextCode).toMatch(/^\d{6}$/);
		expect(single.period).toBe(30);
		expect(single.generatedAt).toBeGreaterThanOrEqual(startedWallTime);
		// Must pass strict source-service validateGeneratedCode even with sub-ms RTT
		expect(() =>
			validateGeneratedCode(single, listed.accounts[0], { startedWallTime, receivedAt, elapsedMs: performance.now() - startedMono }, true),
		).not.toThrow();

		// Batch ids mode with 1 valid + 1 missing ID preserves ACCOUNT_NOT_FOUND errorCode
		const batch = await generateTokenCodes({
			instanceOrigin: INSTANCE,
			accounts: [listed.accounts[0], { id: 'missing-id', name: 'Missing', account: '', type: 'TOTP', digits: 6 }],
			includeNext: true,
		});
		expect(batch[0].code).toMatch(/^\d{6}$/);
		expect(batch[1].error.code).toBe('ACCOUNT_NOT_FOUND');

		// Non-JSON 403 (WAF/Cloudflare challenge) maps to SOURCE_UNAVAILABLE, NOT AUTH_REQUIRED
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('<html>Cloudflare Access Denied</html>', { status: 403, headers: { 'Content-Type': 'text/html' } })),
		);
		await expect(listTokenAccounts({ instanceOrigin: INSTANCE })).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
	});
});
