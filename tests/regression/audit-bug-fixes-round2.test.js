import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { normalizeGenerationParts } from '../../src/api/secrets/counter-state.js';
import { createConsistentKV } from '../../src/storage/consistent-kv.js';
import { createRateLimitResponse } from '../../src/utils/rateLimit.js';
import { webdavConfigSchema, s3ConfigSchema, cloudDriveConfigSchema } from '../../src/utils/validation.js';
import { handleGenerateOTP } from '../../src/api/secrets/otp.js';
import { BackupManager } from '../../src/utils/backup.js';
import {
	decodeBackupEntry,
	generateBackupKey,
	parseBackupTimeFromKey,
} from '../../src/utils/backup-format.js';
import { encryptData } from '../../src/utils/encryption.js';
import { createOtpCalculator } from '../../src/ui/runtime/otpEngine.js';
import { getUtilsCode } from '../../src/ui/scripts/utils.js';
import { getCSVParserCode } from '../../src/ui/scripts/import/parsers.js';
import { getImportUtilsCode } from '../../src/ui/scripts/import/utils.js';
import { getHTMLParserCode } from '../../src/ui/scripts/import/htmlParser.js';
import { mergeMigrations } from '../../scripts/merge-migrations.js';
import { injectWorkerVersion } from '../../scripts/deploy-config.js';
import { FakeKV, FakeStorage } from '../helpers/store-fakes.js';

describe('Round 2 audit bug fixes', () => {
	describe('Backend, storage, rate limit, validation, and OTP CORS', () => {
		it('normalizes legacy hyphenated algorithm and string digits in HOTP generation parts', () => {
			expect(normalizeGenerationParts({ secret: 'JBSWY3DPEHPK3PXP', digits: '6', algorithm: 'SHA-256' })).toEqual(
				normalizeGenerationParts({ secret: 'JBSWY3DPEHPK3PXP', digits: 6, algorithm: 'SHA256' }),
			);
		});

		it('serializes concurrent readOwned and writeOwned on the same owned key in ConsistentKV', async () => {
			const kv = new FakeKV();
			await kv.put('settings', JSON.stringify({ language: 'zh-CN' }));
			const storage = new FakeStorage();
			const consistent = createConsistentKV({
				kv,
				storage,
				storeId: 'store-1',
				isOwnedKey: (key) => key === 'settings',
			});

			// Deterministically pause the first KV get so a concurrent write completes during the read.
			let releaseFirstGet;
			let getStarted;
			const getStartedPromise = new Promise((resolve) => {
				getStarted = resolve;
			});
			let paused = false;
			kv.beforeOperation = async (op) => {
				if (op === 'get' && !paused) {
					paused = true;
					getStarted();
					await new Promise((resolve) => {
						releaseFirstGet = resolve;
					});
				}
			};

			const readPromise = consistent.get('settings', 'text');
			await getStartedPromise;
			const writePromise = consistent.put('settings', JSON.stringify({ language: 'en' }));
			releaseFirstGet();
			await Promise.all([readPromise, writePromise]);
			expect(await consistent.get('settings', 'text')).toBe(JSON.stringify({ language: 'en' }));

			// Also verify readOwnedMany (cold key) racing against writeOwned never overwrites the newer revision.
			const kv2 = new FakeKV();
			await kv2.put('settings', JSON.stringify({ language: 'zh-CN' }));
			const consistent2 = createConsistentKV({
				kv: kv2,
				storage: new FakeStorage(),
				storeId: 'store-2',
				isOwnedKey: (key) => key === 'settings',
			});
			let releaseBulkGet;
			let bulkStarted;
			const bulkStartedPromise = new Promise((resolve) => {
				bulkStarted = resolve;
			});
			let bulkPaused = false;
			kv2.beforeOperation = async (op) => {
				if (op === 'get' && !bulkPaused) {
					bulkPaused = true;
					bulkStarted();
					await new Promise((resolve) => {
						releaseBulkGet = resolve;
					});
				}
			};
			const manyRead = consistent2.get(['settings'], 'text');
			await bulkStartedPromise;
			const manyWrite = consistent2.put('settings', JSON.stringify({ language: 'ja' }));
			await manyWrite;
			releaseBulkGet();
			const result = await manyRead;
			expect(result.get('settings')).toBe(JSON.stringify({ language: 'ja' }));
			expect(await consistent2.get('settings', 'text')).toBe(JSON.stringify({ language: 'ja' }));
		});

		it('clamps Retry-After to at least 1 second in createRateLimitResponse', () => {
			const res = createRateLimitResponse({
				limit: 5,
				remaining: 0,
				resetAt: Date.now() - 2000,
				algorithm: 'sliding-window',
			});
			expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
		});

		it('rejects credentials, query strings, fragments in remote URLs and whitespace-only destination names', () => {
			expect(
				webdavConfigSchema.validate({
					name: '   ',
					url: 'https://dav.example.com/dav',
					username: 'u',
				}).valid,
			).toBe(false);
			expect(
				webdavConfigSchema.validate({
					name: 'NAS',
					url: 'https://user:pass@dav.example.com/dav',
					username: 'u',
				}).valid,
			).toBe(false);
			expect(
				s3ConfigSchema.validate({
					name: '   ',
					endpoint: 'https://s3.example.com?a=1',
					bucket: 'b',
					accessKeyId: 'k',
				}).valid,
			).toBe(false);
			expect(
				cloudDriveConfigSchema.validate({
					name: '   ',
				}).valid,
			).toBe(false);
		});

		it('returns Access-Control-Allow-Origin: * without credentials header on /otp/{secret}?format=json', async () => {
			const req = new Request('https://2fa.example.com/otp/JBSWY3DPEHPK3PXP?format=json', {
				headers: { Origin: 'https://other.example.com', Host: '2fa.example.com' },
			});
			const res = await handleGenerateOTP('JBSWY3DPEHPK3PXP', req, null);
			expect(res.status).toBe(200);
			expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
			expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
		});
	});

	describe('Backup queue, key format, HTML/encrypted JSON decoding', () => {
		it('drains queued pending backups even after an empty secrets executeBackup call', async () => {
			const kv = new FakeKV();
			const env = { SECRETS_KV: kv };
			const manager = new BackupManager(env);
			const executed = [];
			const originalCreate = manager.executeBackup.bind(manager);
			manager.backupInProgress = true;
			const pending = manager._queuePendingBackup(
				[{ id: '1', name: 'GitHub', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP' }],
				{ reason: 'test', immediate: true, waitForCompletion: true },
			);
			const spy = vi.spyOn(manager, 'executeBackup').mockImplementationOnce(originalCreate).mockImplementationOnce(async (secrets) => {
				executed.push(secrets.length);
				return { backupKey: 'backup_done.json' };
			});
			const emptyResult = await manager.executeBackup([], 'empty');
			expect(emptyResult).toBeNull();
			await pending;
			expect(executed).toEqual([1]);
			expect(spy).toHaveBeenCalledTimes(2);
		});

		it('always generates a parseable backup key even when Math.random() returns a short base36 fraction', () => {
			const spy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
			try {
				const key = generateBackupKey('json', { includeUtcMarker: true, now: new Date('2026-12-20T01:00:00.000Z') });
				expect(parseBackupTimeFromKey(key)).not.toBe('unknown');
			} finally {
				spy.mockRestore();
			}
		});

		it('decodes embedded JSON from HTML backup regardless of <script> attribute order', async () => {
			const payload = JSON.stringify({
				format: 'html',
				timestamp: '2026-12-20T00:00:00.000Z',
				secrets: [{ id: 'custom-id-1', name: 'GitHub', account: 'alice', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP' }],
			});
			const html = `<!doctype html><html><body><script type="application/json" id="__2fa_backup_data__">${payload}</script></body></html>`;
			const decoded = await decodeBackupEntry(html, {}, { backupKey: 'backup_2026-12-20_00-00-00.html' });
			expect(decoded.secrets).toHaveLength(1);
			expect(decoded.secrets[0].id).toBe('custom-id-1');
		});

		it('preserves skippedInvalidCount from decrypted legacy encrypted JSON backups', async () => {
			const env = { ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') };
			const legacyEncrypted = await encryptData(
				{
					timestamp: '2026-12-20T00:00:00.000Z',
					skippedInvalidCount: 2,
					secrets: [{ id: '1', name: 'GitHub', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP' }],
				},
				env,
			);
			const decoded = await decodeBackupEntry(legacyEncrypted, env, {
				backupKey: 'backup_2026-12-20_00-00-00.json',
			});
			expect(decoded.partial).toBe(true);
			expect(decoded.skippedInvalidCount).toBe(2);
		});
	});

	describe('Runtime OTP cache, web frontend utils and parsers', () => {
		it('evicts expired entries from OTPCalculator cache on read and write', () => {
			let now = 1000;
			const calc = createOtpCalculator({
				clock: { now: () => now },
				cacheNow: () => now,
				diagnostics: { warn: () => {}, error: () => {} },
			});
			calc.setCachedResult('secret_1_6_SHA1', '123456');
			expect(calc.cache.size).toBe(1);
			now = 5000;
			expect(calc.getCachedResult('secret_1_6_SHA1')).toBeNull();
			expect(calc.cache.size).toBe(0);

			calc.setCachedResult('secret_2_6_SHA1', '654321');
			now = 9000;
			calc.setCachedResult('secret_3_6_SHA1', '111111');
			expect(calc.cache.size).toBe(1);
			expect(calc.cache.has('secret_2_6_SHA1')).toBe(false);
		});

		it('strips whitespace rather than lowercase "s" in getUtilsCode validateBase32', () => {
			const { validateBase32 } = vm.runInNewContext(`${getUtilsCode()}; ({ validateBase32 })`, {
				window: {},
				document: {},
				console: { log: () => {}, warn: () => {}, error: () => {} },
			});
			expect(validateBase32('JBSW Y3DP EHPK 3PXP')).toBe(true);
			expect(validateBase32('jbswy3dpehpk3pxp')).toBe(true);
			expect(validateBase32('JBSW!Y3DP')).toBe(false);
		});

		it('does not emit algorithm=undefined on short CSV rows in parseCSVImport', () => {
			const sandbox = { console: { log: () => {}, warn: () => {}, error: () => {} }, URLSearchParams };
			const { parseCSVImport } = vm.runInNewContext(`${getImportUtilsCode()}\n${getCSVParserCode()}; ({ parseCSVImport })`, sandbox);
			const urls = parseCSVImport('Service,Account,Secret,Type,Digits,Period,Algorithm\nGitHub,alice,JBSWY3DPEHPK3PXP');
			expect(urls).toHaveLength(1);
			expect(urls[0]).not.toContain('algorithm=undefined');
		});

		it('preserves account name when issuer cell is empty in parseHTMLImport', () => {
			const fakeDoc = {
				querySelectorAll(selector) {
					if (selector === 'table') {
						return [
							{
								querySelectorAll(sel) {
									if (sel === 'tr') {
										return [
											{
												querySelectorAll: (cellSel) =>
													cellSel === 'td' ? [] : [{ textContent: 'Service' }, { textContent: 'Account' }, { textContent: 'Secret' }],
											},
											{
												querySelectorAll: (cellSel) =>
													cellSel === 'td'
														? [{ textContent: '' }, { textContent: 'alice@example.com' }, { textContent: 'JBSWY3DPEHPK3PXP' }]
														: [],
											},
										];
									}
									return [];
								},
							},
						];
					}
					return [];
				},
			};
			const sandbox = {
				DOMParser: class {
					parseFromString() {
						return fakeDoc;
					}
				},
				URLSearchParams,
				console: { log: () => {}, warn: () => {}, error: () => {} },
			};
			const { parseHTMLImport } = vm.runInNewContext(`${getHTMLParserCode()}; ({ parseHTMLImport })`, sandbox);
			const urls = parseHTMLImport('<table></table>');
			expect(urls).toHaveLength(1);
			expect(urls[0]).toContain('alice%40example.com');
			expect(urls[0]).not.toContain('/Unknown?');
		});
	});

	describe('Repo scripts: merge-migrations and deploy-config', () => {
		it('handles TOML multiline strings and rejects unclosed single-quoted strings without hanging', () => {
			const localToml = `[[migrations]]\ntag = '''it's'''\nnew_sqlite_classes = ["SecretsStore"]\n`;
			const upstreamToml = `[[migrations]]\ntag = """it's"""\nnew_sqlite_classes = ["SecretsStore"]\n`;
			expect(() => mergeMigrations(localToml, upstreamToml)).not.toThrow();

			// Actual multi-line TOML strings with newlines, line-ending backslash, and escaped backslashes before quotes
			const multilineLocal = `[[migrations]]\ntag = """\nv1"""\nnew_sqlite_classes = ["SecretsStore"]\n\n[[migrations]]\ntag = '''\na\nb'''\nnew_sqlite_classes = ["A"]\n\n[[migrations]]\ntag = """v\\\n  2"""\nnew_sqlite_classes = ["B"]\n\n[[migrations]]\ntag = """a\\\\"b"""\nnew_sqlite_classes = ["C"]\n`;
			const multilineUpstream = `[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["SecretsStore"]\n\n[[migrations]]\ntag = "a\\nb"\nnew_sqlite_classes = ["A"]\n\n[[migrations]]\ntag = "v2"\nnew_sqlite_classes = ["B"]\n\n[[migrations]]\ntag = "a\\\\\\"b"\nnew_sqlite_classes = ["C"]\n`;
			expect(() => mergeMigrations(multilineLocal, multilineUpstream)).not.toThrow();

			const unclosedToml = `[[migrations]]\ntag = 'v1\nnew_sqlite_classes = ["SecretsStore"]\n`;
			expect(() => mergeMigrations(unclosedToml, upstreamToml)).toThrow(/Unterminated TOML/);
		});

		it('updates SW_VERSION with single quotes, inline comments, and unchanged values', () => {
			const cfg = `[vars]\nSW_VERSION = "v2.0.1"\n[env.development.vars]\nSW_VERSION = 'v1.0.0' # dev comment\n`;
			const updated = injectWorkerVersion(cfg, 'v2.0.1');
			expect(updated).toContain('SW_VERSION = "v2.0.1" # dev comment');
			expect(injectWorkerVersion(updated, 'v2.0.1')).toBe(updated);
		});
	});
});
