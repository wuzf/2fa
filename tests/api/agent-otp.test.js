import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../src/router/handler.js';
import { handleLogin, hashPassword } from '../../src/utils/auth.js';
import { runSecretsOperation } from '../../src/storage/secrets-store.js';
import { createStoreEnv, jsonRequest } from '../helpers/store-fakes.js';

const ORIGIN = 'https://2fa.example.com';

async function setupAgentToken(options = {}) {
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

	const add = async (payload) => {
		const resp = await runSecretsOperation('secrets.add', jsonRequest('/api/secrets', payload), env);
		expect(resp.status).toBe(201);
		return (await resp.json()).data.secret;
	};

	const totp1 = await add({ name: 'GitHub', account: 'alice', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP', digits: 6, period: 30 });
	const totp2 = await add({ name: 'DLC', account: '203054', secret: 'MFRGGZDFMZTWQ2LK', type: 'TOTP', digits: 6, period: 30 });
	const steam = await add({ name: 'Steam', account: 'gamer', secret: 'KRSXG5CTMVRXEZLU', type: 'STEAM', digits: 5, period: 30 });
	const hotp = await add({ name: 'CorpVPN', account: 'ops', secret: 'GEZDGNBVGY3TQOJQ', type: 'HOTP', digits: 6, counter: 3 });

	const tokResp = await handleRequest(
		new Request(`${ORIGIN}/api/agent/tokens`, {
			method: 'POST',
			headers: {
				Cookie: `auth_token=${jwt}`,
				Origin: ORIGIN,
				'X-Requested-With': 'XMLHttpRequest',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				name: 'Test Agent',
				allowedAccounts: options.allowedAccounts ?? null,
				allowHotpAdvance: options.allowHotpAdvance === true,
			}),
		}),
		env,
	);
	expect(tokResp.status).toBe(201);
	const { token } = await tokResp.json();
	return { env, jwt, token, secrets: { totp1, totp2, steam, hotp } };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Agent OTP & HOTP REST API', () => {
	it('returns live TOTP and Steam codes with explicit time fields and rejects HOTP with 409', async () => {
		const { env, token, secrets } = await setupAgentToken();

		const otpResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp?service=DLC&account=203054&minRemaining=0&includeNext=true`, {
				headers: { Authorization: `Bearer ${token}` },
			}),
			env,
		);
		expect(otpResp.status).toBe(200);
		expect(otpResp.headers.get('Cache-Control')).toBe('no-store');
		expect(otpResp.headers.get('Access-Control-Allow-Origin')).toBe('*');
		expect(otpResp.headers.get('Access-Control-Allow-Credentials')).toBeNull();
		const otp = await otpResp.json();
		expect(otp.ok).toBe(true);
		expect(otp.code).toMatch(/^\d{6}$/);
		expect(otp.nextCode).toMatch(/^\d{6}$/);
		expect(otp.validUntilMs - otp.validFromMs).toBe(30000);
		expect(otp.nextStartsAtMs).toBe(otp.validUntilMs);

		const steamResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp?id=${encodeURIComponent(secrets.steam.id)}&minRemaining=0`, {
				headers: { Authorization: `Bearer ${token}` },
			}),
			env,
		);
		expect(steamResp.status).toBe(200);
		const steamOtp = await steamResp.json();
		expect(steamOtp.code).toMatch(/^[2-9BCDFGHJKMNPQRTVWXY]{5}$/);

		// Both GET and POST /api/agent/otp return 409 Conflict for HOTP
		const hotpGet = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp?id=${encodeURIComponent(secrets.hotp.id)}&minRemaining=0`, {
				headers: { Authorization: `Bearer ${token}` },
			}),
			env,
		);
		expect(hotpGet.status).toBe(409);
		const hotpPost = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: secrets.hotp.id, minRemaining: 0 }),
			}),
			env,
		);
		expect(hotpPost.status).toBe(409);
	});

	it('preserves exact order in POST /api/agent/otp ids mode and reports per-item errors', async () => {
		const { env, token, secrets } = await setupAgentToken();
		const ids = [secrets.steam.id, 'nonexistent-id', secrets.totp1.id, secrets.hotp.id];
		const resp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ ids, minRemaining: 0 }),
			}),
			env,
		);
		expect(resp.status).toBe(200);
		const body = await resp.json();
		expect(body.items.map((item) => item.id)).toEqual(ids);
		expect(body.items[0].ok).toBe(true);
		expect(body.items[1].ok).toBe(false);
		expect(body.items[2].ok).toBe(true);
		expect(body.items[3].ok).toBe(false);
	});

	it('advances HOTP with idempotency and detects external web advancement via lastIntent', async () => {
		const { env, token, secrets } = await setupAgentToken({ allowHotpAdvance: true });
		const idemKey = 'idem-hotp-key-1234567890';

		const first = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp/hotp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: secrets.hotp.id, advance: true, idempotencyKey: idemKey }),
			}),
			env,
		);
		expect(first.status).toBe(200);
		const firstData = await first.json();
		expect(firstData.counterUsed).toBe(3);
		expect(firstData.nextCounter).toBe(4);
		expect(firstData.idempotent).toBe(false);

		// Replaying same idempotencyKey returns identical code without re-advancing
		const replay = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp/hotp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: secrets.hotp.id, advance: true, idempotencyKey: idemKey }),
			}),
			env,
		);
		expect(replay.status).toBe(200);
		const replayData = await replay.json();
		expect(replayData.code).toBe(firstData.code);
		expect(replayData.idempotent).toBe(true);

		// Simulate pending Write-Ahead Intent interrupted while web user concurrently advanced counter:
		// lastIntent in sidecar does NOT match pending key -> MUST return 409 uncertain without double-advancing!
		const webAdvance = await runSecretsOperation(
			'secrets.counter',
			jsonRequest(`/api/secrets/${secrets.hotp.id}/counter`, {
				expectedCounter: 4,
				expectedSecret: secrets.hotp.secret,
				expectedDigits: 6,
				expectedAlgorithm: 'SHA1',
			}),
			env,
		);
		expect(webAdvance.status).toBe(200);

		const tokens = await env.SECRETS_STORE.storage.list({ prefix: 'agent_hotp_idem:' });
		const firstEntryKey = [...tokens.keys()][0];
		const firstEntry = tokens.get(firstEntryKey);
		const conflictKey = firstEntryKey.slice(0, firstEntryKey.lastIndexOf(':') + 1) + 'fakeconflict';
		// Insert a pending intent from counter 4 -> 5 with a different intent hash than web sidecar
		const newIdemKey = 'idem-conflict-1234567890';
		const { sha256Hex } = await import('../../src/utils/auth.js');
		const tokenIdPart = firstEntryKey.split(':')[1];
		const storageKey = `agent_hotp_idem:${tokenIdPart}:${secrets.hotp.id}:${await sha256Hex(newIdemKey)}`;
		await env.SECRETS_STORE.storage.put(storageKey, {
			status: 'pending',
			baseCounter: 4,
			nextCounter: 5,
			epoch: firstEntry.epoch,
			fingerprint: firstEntry.fingerprint,
			expectedCounterParam: null,
			expiresAt: Date.now() + 300000,
		});
		expect(conflictKey).toBeTruthy();

		const conflictResp = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp/hotp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: secrets.hotp.id, advance: true, idempotencyKey: newIdemKey }),
			}),
			env,
		);
		expect(conflictResp.status).toBe(409);
		const conflictBody = await conflictResp.json();
		expect(conflictBody.ok).toBe(false);
		expect(conflictBody.details.reason).toBe('hotp_counter_uncertain_reconcile_required');
	});

	it('rejects duplicate query params and conflicting q/query with 400', async () => {
		const { env, token } = await setupAgentToken();
		const dup = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp?service=GitHub&service=DLC`, { headers: { Authorization: `Bearer ${token}` } }),
			env,
		);
		expect(dup.status).toBe(400);

		const conflict = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp?q=GitHub&query=DLC`, { headers: { Authorization: `Bearer ${token}` } }),
			env,
		);
		expect(conflict.status).toBe(400);

		// POST /api/agent/otp rejects unknown body keys symmetrically with GET
		const unknownPostKey = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
				body: JSON.stringify({ service: 'GitHub', bogusKey: true }),
			}),
			env,
		);
		expect(unknownPostKey.status).toBe(400);

		// Accept-Language: en localizes Agent REST errors
		const en404 = await handleRequest(
			new Request(`${ORIGIN}/api/agent/otp?service=NoSuchService`, {
				headers: { Authorization: `Bearer ${token}`, 'Accept-Language': 'en' },
			}),
			env,
		);
		expect(en404.status).toBe(404);
		expect((await en404.json()).message).toBe('No matching authorized account was found');
	});

	it('redacts sensitive tokens, keys, and /otp/<secret> across Logger._formatMessage', async () => {
		const { Logger } = await import('../../src/utils/logger.js');
		const logger = new Logger({ enableConsole: false });
		const { logEntry } = logger._formatMessage('ERROR', 'Failed with 2fa_at_secret1234567890123456 and /otp/JBSWY3DPEHPK3PXP', {
			secret: 'JBSWY3DPEHPK3PXP',
			tokenHash: 'deadbeef',
			verifiedPasswordDigest: 'cafebabe',
			nested: { pairingCode: '2fa_pair_abcdef1234567890' },
			request: new Request('https://2fa.example.com/otp/JBSWY3DPEHPK3PXP?foo=bar', {
				headers: { 'x-2fa-verified-password-digest': 'abc', authorization: 'Bearer 2fa_at_12345678901234567890' },
			}),
		});
		const serialized = JSON.stringify(logEntry);
		expect(serialized).not.toContain('JBSWY3DPEHPK3PXP');
		expect(serialized).not.toContain('2fa_at_');
		expect(serialized).not.toContain('2fa_pair_');
		expect(serialized).not.toContain('deadbeef');
		expect(serialized).not.toContain('cafebabe');
		expect(logEntry.request.url).toBe('https://2fa.example.com/otp/[REDACTED]');
		expect(logEntry.request.headers['x-2fa-verified-password-digest']).toBe('***REDACTED***');
	});
});
