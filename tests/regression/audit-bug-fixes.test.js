import { describe, it, expect, vi, afterEach } from 'vitest';
import vm from 'node:vm';
import { handleFaviconProxy } from '../../src/api/favicon.js';
import { getAllowedOrigin } from '../../src/utils/security.js';
import { handleUpdateSecret, handleDeleteSecret } from '../../src/api/secrets/crud.js';
import { saveHOTPCounterState } from '../../src/api/secrets/counter-state.js';
import { generateDataHash } from '../../src/utils/data-hash.js';
import { buildDownloadContent, decodeBackupContent, getDownloadFilename } from '../../src/utils/backup-format.js';
import { handleExportSecrets } from '../../src/api/secrets/export.js';
import { handleGetBackups } from '../../src/api/secrets/backup.js';
import { handleGenerateOTP } from '../../src/api/secrets/otp.js';
import { addSecretSchema, s3ConfigSchema, validateBase32, webdavConfigSchema } from '../../src/utils/validation.js';
import { validatePasswordStrength } from '../../src/utils/auth.js';
import { handleSaveSettings } from '../../src/api/settings.js';
import { base32toByteArray, generateOTP, generateOTPAuthURL } from '../../src/otp/generator.js';
import { getBackupManager } from '../../src/utils/backup.js';
import { handleSaveWebDAVConfig, handleTestWebDAV } from '../../src/api/webdav.js';
import { handleSaveS3Config, handleTestS3 } from '../../src/api/s3.js';
import { Logger } from '../../src/utils/logger.js';
import { getMonitoring } from '../../src/utils/monitoring.js';
import { normalizeCss } from '../../src/themes/css.js';
import { validateManifest } from '../../src/themes/schema.js';
import { validateAppManifest } from '../../src/themes/appSchema.js';
import { createOtpCalculator } from '../../src/ui/runtime/otpEngine.js';
import { getGoogleMigrationCode } from '../../src/ui/scripts/googleMigration.js';
import { getExportCode } from '../../src/ui/scripts/export.js';
import { offlineClockState } from '../../extension/src/shared/offline-clock.js';

function createMemoryKV() {
	const store = new Map();
	return {
		async get(key, type) {
			if (Array.isArray(key)) {
				const result = new Map();
				for (const itemKey of key) {
					const entry = store.get(itemKey);
					result.set(itemKey, entry ? (type === 'json' ? JSON.parse(entry.value) : entry.value) : null);
				}
				return result;
			}
			const entry = store.get(key);
			if (!entry) {
				return null;
			}
			if (type === 'json') {
				return JSON.parse(entry.value);
			}
			return entry.value;
		},
		async put(key, value, options = {}) {
			store.set(key, { value: String(value), metadata: options.metadata });
		},
		async delete(key) {
			store.delete(key);
		},
		async list({ prefix = '', limit = 1000 } = {}) {
			if (limit <= 0) {
				throw new Error('limit must be positive');
			}
			const keys = [];
			for (const [name, entry] of store.entries()) {
				if (name.startsWith(prefix)) {
					keys.push({ name, metadata: entry.metadata });
				}
			}
			return { keys: keys.slice(0, limit), list_complete: keys.length <= limit };
		},
		_store: store,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Audit Bug Fixes Regression Suite', () => {
	describe('Favicon proxy XSS & SSRF protection', () => {
		it('rejects localhost, private IPs, and .local hostnames', async () => {
			const env = { SECRETS_KV: createMemoryKV() };
			for (const bad of ['localhost', '127.0.0.1', '169.254.169.254', '10.0.0.1', 'nas.local', 'service.internal']) {
				const res = await handleFaviconProxy(new Request(`https://app.example/api/favicon/${bad}`), env, bad);
				expect(res.status).toBe(400);
			}
		});

		it('rejects image/svg+xml responses and adds sandbox CSP + nosniff on raster images', async () => {
			const env = { SECRETS_KV: createMemoryKV() };
			const fetchMock = vi.fn().mockImplementation(async (url) => {
				if (String(url).includes('google.com')) {
					return new Response('<svg onload="alert(1)"></svg>', {
						status: 200,
						headers: { 'Content-Type': 'image/svg+xml' },
					});
				}
				return new Response(new Uint8Array([137, 80, 78, 71]), {
					status: 200,
					headers: { 'Content-Type': 'image/png; charset=binary' },
				});
			});
			vi.stubGlobal('fetch', fetchMock);

			const res = await handleFaviconProxy(new Request('https://app.example/api/favicon/github.com'), env, 'github.com');
			expect(res.status).toBe(200);
			expect(res.headers.get('Content-Type')).toBe('image/png');
			expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
			expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
			expect(res.headers.get('X-Favicon-Source')).toBe('Yandex');
		});

		it('returns 404 with ASCII X-Favicon-Error (not 500) when all 4 sources return SVG', async () => {
			const env = { SECRETS_KV: createMemoryKV() };
			vi.stubGlobal(
				'fetch',
				vi.fn().mockImplementation(async () =>
					new Response('<svg onload="alert(1)"></svg>', {
						status: 200,
						headers: { 'Content-Type': 'image/svg+xml' },
					}),
				),
			);

			const res = await handleFaviconProxy(new Request('https://app.example/api/favicon/svg-only.example'), env, 'svg-only.example');
			expect(res.status).toBe(404);
			expect(/^[\x20-\x7E]+$/.test(res.headers.get('X-Favicon-Error') || '')).toBe(true);
		});
	});

	describe('CORS Origin validation', () => {
		it('handles Origin: null without throwing and rejects localhost.example.com prefix spoofing', () => {
			const nullOriginReq = new Request('http://localhost:8787/api/secrets', {
				headers: { Host: 'localhost:8787', Origin: 'null' },
			});
			expect(getAllowedOrigin(nullOriginReq)).toBeNull();

			const spoofedHostReq = new Request('https://localhost.example.com/api/secrets', {
				headers: { Host: 'localhost.example.com', Origin: 'http://localhost:3000' },
			});
			expect(getAllowedOrigin(spoofedHostReq)).toBeNull();
		});
	});

	describe('Legacy numeric secret IDs', () => {
		it('updates and deletes legacy numeric IDs (including 0) and supports hashing & HOTP sidecars', async () => {
			const kv = createMemoryKV();
			const env = { SECRETS_KV: kv };
			const legacySecrets = [
				{
					id: 0,
					name: 'LegacyZero',
					account: 'zero@example.com',
					secret: 'JBSWY3DPEHPK3PXP',
					type: 'HOTP',
					digits: 6,
					period: 30,
					algorithm: 'SHA1',
					counter: 2,
				},
				{
					id: 12345,
					name: 'LegacyNum',
					account: 'num@example.com',
					secret: 'MFRGGZDFMZTWQ2LK',
					type: 'TOTP',
					digits: 6,
					period: 30,
					algorithm: 'SHA1',
				},
			];
			await kv.put('secrets', JSON.stringify(legacySecrets));

			const hash = await generateDataHash(legacySecrets);
			expect(typeof hash).toBe('string');
			expect(hash.length).toBe(64);

			const sidecar = await saveHOTPCounterState(env, legacySecrets[0], 3);
			expect(sidecar.secretId).toBe('0');
			expect(sidecar.counter).toBe(3);

			const updateRes = await handleUpdateSecret(
				new Request('https://app.example/api/secrets/12345', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						name: 'LegacyNumUpdated',
						account: 'num@example.com',
						secret: 'MFRGGZDFMZTWQ2LK',
						type: 'TOTP',
						digits: 6,
						period: 30,
						algorithm: 'SHA1',
					}),
				}),
				env,
			);
			expect(updateRes.status).toBe(200);
			const updatedJson = await updateRes.json();
			expect(updatedJson.data.secret.id).toBe(12345);

			const deleteRes = await handleDeleteSecret(
				new Request('https://app.example/api/secrets/0', { method: 'DELETE' }),
				env,
			);
			expect(deleteRes.status).toBe(200);
		});
	});

	describe('Export headers, filename sanitization, backup limit, OTP params & validation', () => {
		it('sanitizes filenamePrefix and honors format argument in buildDownloadContent', async () => {
			const filename = getDownloadFilename('json', {
				reason: 'export',
				filenamePrefix: 'evil"; filename*=UTF-8\'\'x.html\r\n中文',
				timestamp: '2026-01-02T00:00:00.000Z',
			});
			expect(filename).not.toMatch(/["\r\n;]/);
			expect(/^[\x20-\x7E]+$/.test(filename)).toBe(true);

			const csvDownload = await buildDownloadContent(
				[{ id: '1', name: 'GitHub', account: 'a@b.com', secret: 'JBSWY3DPEHPK3PXP' }],
				'csv',
			);
			expect(csvDownload.extension).toBe('csv');
			expect(csvDownload.contentType).toContain('text/csv');
		});

		it('sets Cache-Control: no-store and nosniff on plaintext secret exports', async () => {
			const env = { SECRETS_KV: createMemoryKV() };
			const req = new Request('https://app.example/api/secrets/export', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Host: 'app.example' },
				body: JSON.stringify({
					format: 'json',
					filenamePrefix: '我的备份\r\n"bad"',
					secrets: [{ id: '1', name: 'GitHub', account: 'a@b.com', secret: 'JBSWY3DPEHPK3PXP' }],
				}),
			});
			const res = await handleExportSecrets(req, env);
			expect(res.status).toBe(200);
			expect(res.headers.get('Cache-Control')).toBe('no-store');
			expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
			expect(res.headers.get('Content-Disposition')).not.toContain('\r');
		});

		it('clamps negative limit on GET /api/backup and rejects invalid digits/period on /otp/:secret', async () => {
			const env = { SECRETS_KV: createMemoryKV() };
			const backupRes = await handleGetBackups(new Request('https://app.example/api/backup?limit=-5'), env);
			expect(backupRes.status).toBe(200);

			const badOtpDigits = await handleGenerateOTP('JBSWY3DPEHPK3PXP', new Request('https://app.example/otp/JBSWY3DPEHPK3PXP?digits=0&format=json'));
			expect(badOtpDigits.status).toBe(400);

			const badOtpPeriod = await handleGenerateOTP('JBSWY3DPEHPK3PXP', new Request('https://app.example/otp/JBSWY3DPEHPK3PXP?period=abc&format=json'));
			expect(badOtpPeriod.status).toBe(400);
		});

		it('handles Schema.validate(null), non-string passwords, and non-integer jwtExpiryDays', async () => {
			expect(addSecretSchema.validate(null).valid).toBe(false);
			expect(addSecretSchema.validate([]).valid).toBe(false);
			expect(validatePasswordStrength(12345678).valid).toBe(false);
			expect(validatePasswordStrength(['A', 'a', '1', '!', 'x', 'x', 'x', 'x']).valid).toBe(false);

			const env = { SECRETS_KV: createMemoryKV() };
			const floatRes = await handleSaveSettings(
				new Request('https://app.example/api/settings', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ jwtExpiryDays: 1.5 }),
				}),
				env,
			);
			expect(floatRes.status).toBe(400);

			const boolRes = await handleSaveSettings(
				new Request('https://app.example/api/settings', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ jwtExpiryDays: true }),
				}),
				env,
			);
			expect(boolRes.status).toBe(400);
		});
	});

	describe('OTP, Base32 & URI parsing', () => {
		it('honors loadTime=0, strips whitespace in base32, rejects 0-byte secrets, and avoids double encoding', async () => {
			const codeAtEpoch = await generateOTP('JBSW Y3DP EHPK 3PXP', 0);
			expect(codeAtEpoch).toBe('282760');
			await expect(generateOTP('JBSWY3DPEHPK3PXP', 1000, { period: -30 })).rejects.toThrow();
			await expect(generateOTP('JBSWY3DPEHPK3PXP', null, { type: 'HOTP', counter: -1 })).rejects.toThrow();
			expect(() => base32toByteArray('A=======')).toThrow();
			expect(validateBase32('A=======').valid).toBe(false);

			const uri = generateOTPAuthURL('GitHub', 'user@example.com', 'JBSWY3DPEHPK3PXP');
			expect(uri).toContain('GitHub:user%40example.com');
			expect(uri).not.toContain('%2540');

			const decoded = decodeBackupContent('otpauth://totp/GitHub%3Aalice%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub', 'txt');
			expect(decoded.secrets[0].name).toBe('GitHub');
			expect(decoded.secrets[0].account).toBe('alice@example.com');

			const colonIssuerOnly = decodeBackupContent('otpauth://totp/AWS%3AProd?secret=JBSWY3DPEHPK3PXP&issuer=AWS%3AProd', 'txt');
			expect(colonIssuerOnly.secrets[0].name).toBe('AWS:Prod');
			expect(colonIssuerOnly.secrets[0].account).toBe('');

			const colonIssuerWithAccount = decodeBackupContent(
				'otpauth://totp/AWS%3AProd%3Aalice?secret=JBSWY3DPEHPK3PXP&issuer=AWS%3AProd',
				'txt',
			);
			expect(colonIssuerWithAccount.secrets[0].name).toBe('AWS:Prod');
			expect(colonIssuerWithAccount.secrets[0].account).toBe('alice');
		});
	});

	describe('BackupManager, WebDAV/S3 security & Logger/Monitoring', () => {
		it('reuses BackupManager across different env wrappers sharing the same SECRETS_KV', () => {
			const kv = createMemoryKV();
			const m1 = getBackupManager({ SECRETS_KV: kv, VERSION: '1' });
			const m2 = getBackupManager({ SECRETS_KV: kv, VERSION: '2' });
			expect(m1).toBe(m2);
			expect(m1.env.VERSION).toBe('2');
		});

		it('blocks private URLs, unsafe paths, credential exfiltration on URL change, and >5 targets', async () => {
			for (const badUrl of [
				'https://127.0.0.1/dav',
				'https://localhost./dav',
				'https://nas.local./dav',
				'https://intranet/dav',
				'https://[::127.0.0.1]/dav',
				'https://[fe90::1]/dav',
				'https://[64:ff9b::1]/dav',
			]) {
				expect(webdavConfigSchema.validate({ name: 'Bad', url: badUrl, username: 'u' }).valid).toBe(false);
			}
			expect(webdavConfigSchema.validate({ name: 'BadPath', url: 'https://dav.example.com', username: 'u', path: '/../etc' }).valid).toBe(false);
			expect(webdavConfigSchema.validate({ name: 'SpacedDotDot', url: 'https://dav.example.com', username: 'u', path: ' ../.. ' }).valid).toBe(false);
			expect(s3ConfigSchema.validate({ name: 'Local', endpoint: 'https://localhost:9000', bucket: 'b', accessKeyId: 'k' }).valid).toBe(false);
			expect(s3ConfigSchema.validate({ name: 'BadPrefix', endpoint: 'https://s3.example.com', bucket: 'b', accessKeyId: 'k', prefix: 'a#b' }).valid).toBe(false);
			expect(s3ConfigSchema.validate({ name: 'SpacedPrefix', endpoint: 'https://s3.example.com', bucket: 'b', accessKeyId: 'k', prefix: ' .. ' }).valid).toBe(false);

			const env = { SECRETS_KV: createMemoryKV() };
			for (let i = 1; i <= 5; i += 1) {
				const saveRes = await handleSaveWebDAVConfig(
					new Request('https://app.example/api/webdav/config', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ name: `DAV-${i}`, url: `https://dav${i}.example.com`, username: 'u', password: 'secret' }),
					}),
					env,
				);
				expect(saveRes.status).toBe(200);
			}
			const sixthRes = await handleSaveWebDAVConfig(
				new Request('https://app.example/api/webdav/config', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ name: 'DAV-6', url: 'https://dav6.example.com', username: 'u', password: 'secret' }),
				}),
				env,
			);
			expect(sixthRes.status).toBe(400);

			const saved = JSON.parse(await env.SECRETS_KV.get('webdav_configs'));
			const exfilRes = await handleTestWebDAV(
				new Request('https://app.example/api/webdav/test', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ id: saved[0].id, name: 'DAV-1', url: 'https://attacker.example.com', username: 'u', password: '' }),
				}),
				env,
			);
			expect(exfilRes.status).toBe(400);

			const s3Save = await handleSaveS3Config(
				new Request('https://app.example/api/s3/config', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ name: 'S3-1', endpoint: 'https://s3.example.com', bucket: 'b', accessKeyId: 'ak', secretAccessKey: 'sk' }),
				}),
				env,
			);
			const s3Data = await s3Save.json();
			const s3Exfil = await handleTestS3(
				new Request('https://app.example/api/s3/test', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ id: s3Data.id, name: 'S3-1', endpoint: 'https://evil.example.com', bucket: 'b', accessKeyId: 'ak', secretAccessKey: '' }),
				}),
				env,
			);
			expect(s3Exfil.status).toBe(400);
		});

		it('retains logEntry.request in Logger and handles null errors / 0ms spans in Monitoring', () => {
			const logger = new Logger();
			const { logEntry } = logger._formatMessage(1, 'test', {
				request: { method: 'GET', url: 'https://app.example/api', headers: new Headers({ authorization: 'secret' }) },
			});
			expect(logEntry.request).toBeDefined();
			expect(logEntry.request.headers.authorization).toBe('***REDACTED***');

			const monitoring = getMonitoring({ ENABLE_PERFORMANCE_MONITORING: 'true' });
			const captured = monitoring.getErrorMonitor().captureError(null);
			expect(captured.error.message).toBe('Unknown error');

			const traceId = monitoring.getPerformanceMonitor().startTrace('op');
			monitoring.getPerformanceMonitor().addSpan(traceId, 'instant', 0);
			const trace = monitoring.getPerformanceMonitor().endTrace(traceId);
			expect(trace.spans[0].duration).toBe(0);
		});
	});

	describe('Theme CSS & schema hardening', () => {
		it('blocks CSS escape bypasses in attr() and unsanitized @import supports() preludes', async () => {
			const resolver = {
				css: async () => ({ css: 'body { color: red; }', source: 'a.css' }),
				asset: async () => {
					throw new Error('blocked');
				},
			};
			await expect(normalizeCss('a { background-image: attr(data-x \\75 rl); }', resolver)).rejects.toThrow();
			await expect(normalizeCss('@import "a.css" supports(background: src("https://evil.example/x.png"));', resolver)).rejects.toThrow();
			await expect(normalizeCss('@import "a.css" supports(background: url(https://evil.example/x.png));', resolver)).rejects.toThrow();
		});

		it('rejects non-string array type confusion in binding.name and minHostVersion', () => {
			expect(() =>
				validateManifest({
					id: 'test-theme',
					name: 'Test',
					version: '1.0.0',
					settings: [
						{
							key: 'accent',
							label: 'Accent',
							type: 'color',
							default: '#112233',
							binding: { type: 'variable', name: ['--2fa-accent'] },
						},
					],
				}),
			).toThrow();

			expect(() =>
				validateManifest({
					id: 'test-theme-content',
					name: 'Test',
					version: '1.0.0',
					content: { hero: { text: 'Hello' } },
					settings: [
						{
							key: 'heroText',
							label: 'Hero Text',
							type: 'text',
							default: 'Hi',
							binding: { type: 'content', component: ['hero'], field: 'text' },
						},
					],
				}),
			).toThrow();

			expect(() =>
				validateAppManifest({
					format: '2fa-app-theme',
					apiVersion: 1,
					id: 'test-app',
					name: 'Test App',
					version: '1.0.0',
					minHostVersion: ['1.0.0'],
					entry: 'index.html',
					files: [{ path: 'index.html', size: 10, sha256: 'a'.repeat(64) }],
				}),
			).toThrow();
		});
	});

	describe('Web UI migration, export & OTP fallback', () => {
		it('round-trips 64-bit HOTP counters in Google Migration and rejects negative/truncated lengths', () => {
			const sandbox = { TextDecoder, TextEncoder, Uint8Array, BigInt, Number, Error, Math };
			const { encodeVarint, encodeLengthDelimited, encodeOtpParameters, parseGoogleMigrationPayload } = vm.runInNewContext(
				`${getGoogleMigrationCode()}; ({ encodeVarint, encodeLengthDelimited, encodeOtpParameters, parseGoogleMigrationPayload })`,
				sandbox,
			);
			const bigCounter = 4294967296;
			const otpBytes = encodeOtpParameters({
				name: 'GitHub',
				account: 'alice',
				secret: 'JBSWY3DPEHPK3PXP',
				type: 'HOTP',
				digits: 6,
				algorithm: 'SHA1',
				counter: bigCounter,
			});
			const payload = new Uint8Array(encodeLengthDelimited(1, otpBytes));
			const decoded = parseGoogleMigrationPayload(payload);
			expect(decoded).toHaveLength(1);
			expect(decoded[0].counter).toBe(bigCounter);

			// Crafted varint with bit 31 set (would be negative in 32-bit JS bitwise math)
			const crafted = new Uint8Array([0x0a, 0xff, 0xff, 0xff, 0xff, 0x07]);
			expect(() => parseGoogleMigrationPayload(crafted)).toThrow();
			expect(encodeVarint(bigCounter).length).toBeGreaterThan(4);
		});

		it('produces byte-aligned even-length hex in base32ToHex', () => {
			const { base32ToHex } = vm.runInNewContext(`${getExportCode()}; ({ base32ToHex })`, {});
			const hex = base32ToHex('JBSWY3DPEHPK'); // 12 chars = 60 bits -> 7 full bytes = 14 hex chars
			expect(hex.length % 2).toBe(0);
			expect(hex).toBe('48656C6C6F21DE');
		});

		it('hashes keys > 64 bytes in simpleHMAC and refuses non-SHA1 in fallback mode', () => {
			const engine = createOtpCalculator({
				clock: { now: () => Date.now() },
				diagnostics: { warn: () => {}, error: () => {} },
			});
			expect(engine.generateTOTPFallback('JBSWY3DPEHPK3PXP', 1, { algorithm: 'SHA256', digits: 6 })).toBe('------');
			const longKey = new Uint8Array(80).fill(0x41);
			const msg = new Uint8Array([1, 2, 3, 4]);
			const hashedKey = engine.simpleSHA1(longKey);
			expect(Array.from(engine.simpleHMAC(longKey, msg, 'SHA1'))).toEqual(Array.from(engine.simpleHMAC(hashedKey, msg, 'SHA1')));
		});
	});

	describe('Browser extension offline clock backward jump', () => {
		it('reports changed instead of local when system clock jumps backwards >5 min after SW restart', () => {
			const syncedWall = 1_700_000_000_000;
			const savedClock = {
				version: 2,
				offsetMs: 30_000,
				syncedAtServerMs: syncedWall + 30_000,
				localWallAtSyncMs: syncedWall,
				monotonicEpochAtSyncMs: syncedWall,
				monotonicOriginMs: syncedWall - 1000,
			};
			// Worker restarted with new monotonicOriginMs and wall clock jumped back 10 minutes
			const jumpedBackWall = syncedWall - 10 * 60 * 1000;
			const state = offlineClockState(savedClock, jumpedBackWall, jumpedBackWall, jumpedBackWall);
			expect(state).toEqual({ status: 'changed', offsetMs: 0 });

			// Malformed / out-of-range v2 clock must still degrade to local rather than changed
			const corruptClock = { version: 2, offsetMs: 0, syncedAtServerMs: Date.UTC(2200, 0, 1) };
			expect(offlineClockState(corruptClock, syncedWall, syncedWall, syncedWall)).toEqual({ status: 'local', offsetMs: 0 });
		});
	});
});
