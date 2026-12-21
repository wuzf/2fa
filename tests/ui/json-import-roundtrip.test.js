// @vitest-environment happy-dom

import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { handleBatchAddSecrets, handleGetSecrets } from '../../src/api/secrets/index.js';
import { handleExportSecrets } from '../../src/api/secrets/export.js';
import { getExportCode } from '../../src/ui/scripts/export.js';
import { getExportCode as getSplitExportCode } from '../../src/ui/scripts/export/index.js';
import { getBackupCode } from '../../src/ui/scripts/backup.js';
import { getImportCode } from '../../src/ui/scripts/import/index.js';
import { getUtilsCode } from '../../src/ui/scripts/utils.js';
import { transferI18n } from '../helpers/transfer-i18n.js';
import { FakeKV, TEST_ENCRYPTION_KEY } from '../helpers/store-fakes.js';

const SECRET = 'JBSWY3DPEHPK3PXP';
const ACCOUNTS = [
	{ name: 'GitHub', account: '', secret: SECRET, type: 'TOTP', digits: 6, period: 30, algorithm: 'SHA1', counter: -1 },
	{ name: 'ACME:Work', account: 'alice', secret: SECRET, type: 'TOTP', digits: 8, period: 60, algorithm: 'SHA256' },
	{
		name: '团队:%2F / 100% & <服务>',
		account: '用户:%3A:a+b@例子.test',
		secret: SECRET,
		type: 'TOTP',
		digits: 8,
		period: 120,
		algorithm: 'SHA512',
	},
	{ name: 'HOTP:空账户', account: '', secret: SECRET, type: 'HOTP', digits: 8, period: 45, algorithm: 'SHA256', counter: 4294967297 },
	{ name: 'HOTP:%3A', account: '成员:工作%25', secret: SECRET, type: 'HOTP', digits: 6, period: 30, algorithm: 'SHA512', counter: 0 },
];
const STEAM_ACCOUNT = {
	name: 'Steam',
	account: 'gamer_01',
	secret: SECRET,
	type: 'STEAM',
	digits: 5,
	period: 30,
	algorithm: 'SHA1',
};

// Legacy/restored records may carry arbitrary values in the parameter their type
// does not use. Import still sends the API defaults for those unrelated fields.
const IMPORTED_ACCOUNTS = ACCOUNTS.map((account) => ({
	...account,
	period: account.type === 'TOTP' ? account.period : 30,
	counter: account.type === 'HOTP' ? account.counter : 0,
}));
const STORED_ACCOUNTS = IMPORTED_ACCOUNTS.map(({ counter, ...account }) => (account.type === 'HOTP' ? { ...account, counter } : account));

function harness() {
	document.body.innerHTML =
		'<div id="importModal"><textarea id="importText"></textarea>' +
		'<div id="importPreview"><div id="importPreviewList"></div></div><button id="executeImportBtn"></button></div>';
	const env = {
		LOG_LEVEL: 'ERROR',
		ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
		SECRETS_KV: new FakeKV(),
	};
	const authenticatedFetch = vi.fn((path, options) => {
		expect(path).toBe('/api/secrets/batch');
		return handleBatchAddSecrets(new Request('https://fixture.invalid' + path, options), env);
	});
	const api = createContext({
		...transferI18n('en'),
		document,
		window: {},
		DOMParser: globalThis.DOMParser,
		URL,
		URLSearchParams,
		crypto: globalThis.crypto,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		btoa: globalThis.btoa,
		atob: globalThis.atob,
		console: { log() {}, warn() {}, error() {} },
		showCenterToast: vi.fn(),
		authenticatedFetch,
		loadSecrets: vi.fn(),
		setTimeout: globalThis.setTimeout,
		clearTimeout: globalThis.clearTimeout,
	});
	runInContext(getUtilsCode() + getImportCode() + getExportCode(), api);
	api.getDateString = () => '2026-12-20';
	api.downloadFile = vi.fn(async () => true);
	api.showExportSuccess = vi.fn();
	return {
		api,
		env,
		authenticatedFetch,
		preview(content) {
			document.getElementById('importText').value = content;
			api.previewImport();
			return runInContext('importPreviewData', api);
		},
		readSecrets: async () => (await handleGetSecrets(env, new Request('https://fixture.invalid/api/secrets'))).json(),
	};
}

describe('app JSON export and batch import round trip', () => {
	it.each(['server', 'local'])('preserves labels and OTP parameters from the %s JSON export through API storage', async (source) => {
		const h = harness();
		let content;
		if (source === 'server') {
			const response = await handleExportSecrets(
				new Request('https://fixture.invalid/api/secrets/export', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ format: 'json', secrets: ACCOUNTS }),
				}),
				h.env,
			);
			expect(response.status).toBe(200);
			content = await response.text();
			expect(JSON.parse(content).secrets[0].counter).toBe(-1);
			expect(JSON.parse(content).secrets[3].period).toBe(45);
		} else {
			await h.api.exportAsJSON(ACCOUNTS);
			content = h.api.downloadFile.mock.calls[0][0];
		}
		const preview = h.preview(content);
		expect(preview).toHaveLength(ACCOUNTS.length);
		IMPORTED_ACCOUNTS.forEach(({ name, ...fields }, index) => {
			expect(preview[index]).toMatchObject({ ...fields, serviceName: name, type: fields.type.toLowerCase(), valid: true });
		});
		await h.api.executeImport();
		expect(h.authenticatedFetch).toHaveBeenCalledOnce();
		expect(JSON.parse(h.authenticatedFetch.mock.calls[0][1].body).secrets).toEqual(
			IMPORTED_ACCOUNTS.map((account) => ({ ...account, type: account.type.toLowerCase() })),
		);
		expect(await h.readSecrets()).toEqual(STORED_ACCOUNTS.map((account) => expect.objectContaining(account)));
	});

	it('keeps an explicit empty account instead of falling back to a legacy label', async () => {
		const h = harness();
		const preview = h.preview(JSON.stringify({ secrets: [{ ...ACCOUNTS[0], label: 'old label' }] }));
		expect(preview[0]).toMatchObject({ serviceName: 'GitHub', account: '', valid: true });
		await h.api.executeImport();
		expect(await h.readSecrets()).toEqual([expect.objectContaining(STORED_ACCOUNTS[0])]);
	});

	it('keeps native OTPAuth label interpretation and third-party JSON parsing', () => {
		const h = harness();
		const preview = h.preview(
			[
				'otpauth://totp/alice%40example.test?issuer=GitHub&secret=' + SECRET,
				'otpauth://hotp/ACME%3Aalice%3Awork?secret=' + SECRET + '&counter=42',
			].join('\n'),
		);
		expect(preview).toEqual([
			expect.objectContaining({ serviceName: 'GitHub', account: 'alice@example.test', type: 'totp', valid: true }),
			expect.objectContaining({ serviceName: 'ACME', account: 'alice:work', type: 'hotp', counter: 42, valid: true }),
		]);
		const aegis = {
			db: { entries: [{ issuer: 'Aegis service', name: 'alice:work', type: 'hotp', info: { secret: SECRET, counter: 42 } }] },
		};
		expect(typeof h.api.parseJsonImport(aegis)[0]).toBe('string');
		expect(h.preview(JSON.stringify(aegis))).toEqual([
			expect.objectContaining({ serviceName: 'Aegis service', account: 'alice:work', type: 'hotp', counter: 42, valid: true }),
		]);
	});
});

describe('encrypted 2FA export (all formats) and import round trip', () => {
	it.each([
		['txt', '2FA-secrets-otpauth-encrypted-2026-12-20.txt', (h, list, opts) => h.api.exportAsOTPAuth(list, opts)],
		['json', '2FA-secrets-data-encrypted-2026-12-20.json', (h, list, opts) => h.api.exportAsJSON(list, opts)],
		['csv', '2FA-secrets-table-encrypted-2026-12-20.csv', (h, list, opts) => h.api.exportAsCSV(list, opts)],
		['html', '2FA-secrets-backup-encrypted-2026-12-20.html', (h, list, opts) => h.api.exportAsHTML(list, opts)],
		['2fas', '2FA-secrets-2fas-encrypted-2026-12-20.2fas', (h, list, opts) => h.api.exportAs2FAS(list, opts)],
		['aegis', '2FA-secrets-aegis-encrypted-2026-12-20.json', (h, list, opts) => h.api.exportAsAegis(list, opts)],
		['andotp', '2FA-secrets-andotp-encrypted-2026-12-20.json', (h, list, opts) => h.api.exportAsAndOTP(list, opts)],
		['authpro', 'backup-authpro-encrypted-2026-12-20.authpro', (h, list, opts) => h.api.exportAsAuthenticatorPro(list, opts)],
		['bitwarden-csv', '2FA-secrets-bitwarden-auth-encrypted-2026-12-20.csv', (h, list, opts) => h.api.exportAsBitwardenAuthenticatorCSV(list, opts)],
		['bitwarden-json', '2FA-secrets-bitwarden-auth-encrypted-2026-12-20.json', (h, list, opts) => h.api.exportAsBitwardenAuthenticatorJSON(list, opts)],
		['lastpass', 'LastPass Authenticator-lastpass-encrypted-2026-12-20.json', (h, list, opts) => h.api.exportAsLastPass(list, opts)],
		['proton', '2FA-secrets-proton-encrypted-2026-12-20.json', (h, list, opts) => h.api.exportAsProtonAuthenticator(list, opts)],
		['ente-auth', '2FA-secrets-ente-auth-encrypted-2026-12-20.txt', (h, list, opts) => h.api.exportAsOTPAuth(list, { ...opts, formatName: 'ente-auth' })],
		['winauth', '2FA-secrets-winauth-encrypted-2026-12-20.txt', (h, list, opts) => h.api.exportAsOTPAuth(list, { ...opts, formatName: 'winauth' })],
	])(
		'encrypts %s export, previews behind password prompt without leaking plaintext, decrypts, downloads original file, and imports',
		async (format, expectedFilename, runExport) => {
			const h = harness();
			h.api.waitForQRCodeLibrary = async () => {};
			h.api.generateQRCodeDataURL = async () => 'data:image/png;base64,fixture';
			const sampleAccounts =
				format === 'txt' || format === 'json' || format === 'csv' || format === 'html' || format === 'authpro' || format === 'ente-auth' || format === 'winauth'
					? [ACCOUNTS[0], ACCOUNTS[1], ACCOUNTS[4], STEAM_ACCOUNT]
					: format === 'lastpass'
						? [ACCOUNTS[0], ACCOUNTS[1]]
						: [ACCOUNTS[0], ACCOUNTS[1], ACCOUNTS[4]];

			const saved = await runExport(h, sampleAccounts, {
				encryptPassword: 'StrongPass!2026',
				iterations: 10000,
				payloadFormat: format,
			});
			expect(saved).toBe(true);
			expect(h.api.downloadFile).toHaveBeenCalledOnce();

			const [content, filename, contentType] = h.api.downloadFile.mock.calls[0];
			expect(filename).toBe(expectedFilename);
			expect(contentType).toBe('application/json;charset=utf-8');
			expect(content).not.toContain(SECRET);
			expect(content).not.toContain('ACME:Work');

			const envelope = JSON.parse(content);
			expect(envelope).toMatchObject({
				format: '2fa-encrypted-export',
				version: 1,
				encrypted: true,
				count: sampleAccounts.length,
				kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 10000 },
				cipher: { name: 'AES-GCM' },
			});

			const beforeDecrypt = h.preview(content);
			expect(beforeDecrypt).toEqual([]);
			expect(document.getElementById('executeImportBtn').disabled).toBe(true);
			const pwInput = document.getElementById('encryptedJsonPassword');
			expect(pwInput).not.toBeNull();

			// Wrong password fails cleanly without exposing secrets or enabling import.
			pwInput.value = 'WrongPassword';
			await h.api.decryptAndPreviewEncryptedJson();
			expect(document.getElementById('executeImportBtn').disabled).toBe(true);
			expect(h.api.showCenterToast).toHaveBeenCalledWith('❌', expect.stringContaining('incorrect password'));

			// Correct password decrypts in memory and keeps importText containing only the ciphertext envelope.
			pwInput.value = 'StrongPass!2026';
			await h.api.decryptAndPreviewEncryptedJson();
			expect(document.getElementById('importText').value).toBe(content);
			expect(document.getElementById('executeImportBtn').disabled).toBe(false);

			const preview = runInContext('importPreviewData', h.api);
			expect(preview).toHaveLength(sampleAccounts.length);
			expect(preview.every((item) => item.valid === true)).toBe(true);
			if (sampleAccounts.includes(STEAM_ACCOUNT)) {
				expect(preview[sampleAccounts.length - 1]).toMatchObject({
					serviceName: 'Steam',
					account: 'gamer_01',
					secret: SECRET,
					type: 'steam',
					digits: 5,
					valid: true,
				});
			}

			// Decrypted file download restores original plaintext filename and content.
			h.api.downloadFile.mockClear();
			const downloaded = await h.api.downloadDecryptedExportFile();
			expect(downloaded).toBe(true);
			expect(h.api.downloadFile).toHaveBeenCalledOnce();
			expect(h.api.downloadFile.mock.calls[0][0]).toContain(SECRET);
			expect(h.api.downloadFile.mock.calls[0][1]).not.toContain('-encrypted');

			await h.api.executeImport();
			expect(h.authenticatedFetch).toHaveBeenCalledOnce();
			const stored = await h.readSecrets();
			expect(stored).toHaveLength(sampleAccounts.length);
		},
	);

	it('remains backward-compatible with legacy 2fa-encrypted-json envelopes and rejects nested encrypted envelopes', async () => {
		const h = harness();
		const innerJson = JSON.stringify({
			version: '1.0',
			count: 1,
			secrets: [{ issuer: 'GitHub', account: 'alice', secret: SECRET, type: 'TOTP', digits: 6, period: 30, algorithm: 'SHA1' }],
		});
		const enc = new TextEncoder();
		const salt = crypto.getRandomValues(new Uint8Array(16));
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const baseKey = await crypto.subtle.importKey('raw', enc.encode('LegacyPass1!'), 'PBKDF2', false, ['deriveKey']);
		const aesKey = await crypto.subtle.deriveKey(
			{ name: 'PBKDF2', salt, iterations: 10000, hash: 'SHA-256' },
			baseKey,
			{ name: 'AES-GCM', length: 256 },
			false,
			['encrypt'],
		);
		const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, enc.encode(innerJson)));
		const legacyEnvelope = {
			format: '2fa-encrypted-json',
			version: 1,
			encrypted: true,
			count: 1,
			kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 10000, salt: Buffer.from(salt).toString('base64') },
			cipher: { name: 'AES-GCM', iv: Buffer.from(iv).toString('base64') },
			ciphertext: Buffer.from(ciphertext).toString('base64'),
		};

		h.preview(JSON.stringify(legacyEnvelope));
		document.getElementById('encryptedJsonPassword').value = 'LegacyPass1!';
		await h.api.decryptAndPreviewEncryptedJson();
		expect(runInContext('importPreviewData', h.api)).toEqual([
			expect.objectContaining({ serviceName: 'GitHub', account: 'alice', secret: SECRET, valid: true }),
		]);

		// Nested encrypted envelope inside ciphertext is rejected rather than recursively decrypted.
		const nestedEnvelope = await h.api.encryptExportText(
			JSON.stringify(legacyEnvelope),
			{ count: 1, payloadFormat: 'json' },
			'OuterPass1!',
			{ iterations: 10000 },
		);
		await expect(h.api.decryptEncryptedAppExport(nestedEnvelope, 'OuterPass1!')).rejects.toThrow(
			'Invalid or corrupted encrypted export file',
		);
	});

	it('rejects tampered ciphertext, unsupported version, and out-of-bounds PBKDF2 iterations', async () => {
		const h = harness();
		await h.api.exportAsJSON([ACCOUNTS[0]], { encryptPassword: 'Pass1234', iterations: 10000 });
		const validEnvelope = JSON.parse(h.api.downloadFile.mock.calls[0][0]);

		await expect(h.api.decryptEncryptedAppExport({ ...validEnvelope, version: 2 }, 'Pass1234')).rejects.toThrow(
			'Unsupported encrypted export file version',
		);

		await expect(
			h.api.decryptEncryptedAppExport({ ...validEnvelope, kdf: { ...validEnvelope.kdf, iterations: 5000000 } }, 'Pass1234'),
		).rejects.toThrow('Invalid or corrupted encrypted export file');

		await expect(
			h.api.decryptEncryptedAppExport({ ...validEnvelope, kdf: { ...validEnvelope.kdf, iterations: 100 } }, 'Pass1234'),
		).rejects.toThrow('Invalid or corrupted encrypted export file');

		const tamperedBytes = Buffer.from(validEnvelope.ciphertext, 'base64');
		tamperedBytes[0] ^= 0xff;
		await expect(
			h.api.decryptEncryptedAppExport({ ...validEnvelope, ciphertext: tamperedBytes.toString('base64') }, 'Pass1234'),
		).rejects.toThrow();
	});

	it('validates password presence and confirmation match in the encrypted export modal and clears inputs on close', async () => {
		const h = harness();
		document.body.innerHTML +=
			'<select id="exportSortOrder"><option value="index-asc" selected>old</option></select>' +
			'<div id="encryptedExportModal"><span id="encryptedExportCount"></span><span id="encryptedExportFormatLabel"></span>' +
			'<input id="encryptedExportPassword" type="password">' +
			'<input id="encryptedExportConfirmPassword" type="password">' +
			'<button id="encryptedExportSubmitBtn" type="submit"></button></div>';
		runInContext('secrets = ' + JSON.stringify([ACCOUNTS[0]]) + ';', h.api);

		h.api.showEncryptedExportModal({ mode: 'secrets', format: 'txt' });
		expect(document.getElementById('encryptedExportCount').textContent).toBe('1');
		expect(document.getElementById('encryptedExportFormatLabel').textContent).toBe('OTPAuth TXT');

		// Empty password blocked
		await h.api.executeEncryptedExport();
		expect(h.api.downloadFile).not.toHaveBeenCalled();

		// Mismatched confirmation password blocked
		document.getElementById('encryptedExportPassword').value = 'SecretPass1';
		document.getElementById('encryptedExportConfirmPassword').value = 'SecretPass2';
		await h.api.executeEncryptedExport();
		expect(h.api.downloadFile).not.toHaveBeenCalled();
		expect(h.api.showCenterToast).toHaveBeenCalledWith('❌', 'The two passwords do not match');

		// Closing clears passwords
		h.api.hideEncryptedExportModal();
		expect(document.getElementById('encryptedExportPassword').value).toBe('');
		expect(document.getElementById('encryptedExportConfirmPassword').value).toBe('');
	});

	it('shows a clear message when importing an encrypted Aegis JSON backup', () => {
		const h = harness();
		const encryptedAegis = JSON.stringify({
			version: 1,
			header: { slots: [{ type: 1, uuid: 'u1', key: '00' }], params: { nonce: '00', tag: '00' } },
			db: 'Y2lwaGVydGV4dA==',
		});
		const preview = h.preview(encryptedAegis);
		expect(preview).toEqual([]);
		expect(h.api.showCenterToast).toHaveBeenCalledWith('❌', expect.stringContaining('Encrypted Aegis backups are not supported directly'));
	});

	it('ignores stale encrypted export decryption results when preview changes mid-flight', async () => {
		const h = harness();
		await h.api.exportAsOTPAuth([ACCOUNTS[0]], { encryptPassword: 'RacePass123', iterations: 10000 });
		const content = h.api.downloadFile.mock.calls[0][0];

		h.preview(content);
		const pwInput = document.getElementById('encryptedJsonPassword');
		pwInput.value = 'RacePass123';

		let releaseDecrypt;
		const originalDecrypt = h.api.decryptEncryptedAppExport;
		h.api.decryptEncryptedAppExport = async (...args) => {
			await new Promise((resolve) => {
				releaseDecrypt = resolve;
			});
			return originalDecrypt(...args);
		};

		const pending = h.api.decryptAndPreviewEncryptedJson();
		const freshPreview = h.preview('otpauth://totp/Fresh:user@example.test?issuer=Fresh&secret=' + SECRET);
		expect(freshPreview).toHaveLength(1);
		expect(freshPreview[0].serviceName).toBe('Fresh');

		releaseDecrypt();
		await pending;

		const finalPreview = runInContext('importPreviewData', h.api);
		expect(finalPreview).toHaveLength(1);
		expect(finalPreview[0].serviceName).toBe('Fresh');
	});

	it('rejects unsupported encrypted export version or malformed headers before rendering a password prompt', async () => {
		const h = harness();
		await h.api.exportAsCSV([ACCOUNTS[0]], { encryptPassword: 'HeaderCheck1', iterations: 10000 });
		const validEnvelope = JSON.parse(h.api.downloadFile.mock.calls[0][0]);

		h.preview(JSON.stringify({ ...validEnvelope, version: 99 }));
		expect(document.getElementById('encryptedJsonPassword')).toBeNull();
		expect(h.api.showCenterToast).toHaveBeenCalledWith('❌', 'Unsupported encrypted export file version');

		h.api.showCenterToast.mockClear();
		h.preview(JSON.stringify({ ...validEnvelope, kdf: { ...validEnvelope.kdf, iterations: 99999999 } }));
		expect(document.getElementById('encryptedJsonPassword')).toBeNull();
		expect(h.api.showCenterToast).toHaveBeenCalledWith('❌', 'Invalid or corrupted encrypted export file');
	});

	it('prevents concurrent duplicate decryptions and clears password DOM and decrypted payload synchronously on clear/close', async () => {
		const h = harness();
		await h.api.exportAsJSON([ACCOUNTS[0]], { encryptPassword: 'GuardPass123', iterations: 10000 });
		const content = h.api.downloadFile.mock.calls[0][0];

		h.preview(content);
		const pwInput = document.getElementById('encryptedJsonPassword');
		pwInput.value = 'GuardPass123';

		let decryptCalls = 0;
		let releaseDecrypt;
		const originalDecrypt = h.api.decryptEncryptedAppExport;
		h.api.decryptEncryptedAppExport = async (...args) => {
			decryptCalls += 1;
			await new Promise((resolve) => {
				releaseDecrypt = resolve;
			});
			return originalDecrypt(...args);
		};

		const firstCall = h.api.decryptAndPreviewEncryptedJson();
		expect(pwInput.disabled).toBe(true);
		await h.api.decryptAndPreviewEncryptedJson();
		expect(decryptCalls).toBe(1);

		h.api.hideImportModal();
		expect(document.getElementById('importPreviewList').innerHTML).toBe('');
		expect(document.getElementById('encryptedJsonPassword')).toBeNull();

		releaseDecrypt();
		await firstCall;
		expect(runInContext('importPreviewData', h.api)).toEqual([]);
		expect(document.getElementById('executeImportBtn').disabled).toBe(true);

		h.preview(content);
		document.getElementById('encryptedJsonPassword').value = 'TempSecret';
		h.api.clearSelectedFile({ stopPropagation() {} });
		expect(document.getElementById('importPreviewList').innerHTML).toBe('');
		expect(document.getElementById('encryptedJsonPassword')).toBeNull();
		expect(await h.api.downloadDecryptedExportFile()).toBe(false);
	});

	it('aborts in-flight encrypted export on cancel/reopen and maintains split export module parity', async () => {
		const h = harness();
		document.body.innerHTML +=
			'<select id="exportSortOrder"><option value="index-asc" selected>old</option></select>' +
			'<div id="encryptedExportModal"><span id="encryptedExportCount"></span><span id="encryptedExportFormatLabel"></span>' +
			'<input id="encryptedExportPassword" type="password">' +
			'<input id="encryptedExportConfirmPassword" type="password">' +
			'<button id="encryptedExportSubmitBtn" type="submit"></button></div>';
		runInContext('secrets = ' + JSON.stringify([ACCOUNTS[0]]) + ';', h.api);

		h.api.showEncryptedExportModal({ mode: 'secrets', format: 'txt' });
		document.getElementById('encryptedExportPassword').value = 'ExportPass1!';
		document.getElementById('encryptedExportConfirmPassword').value = 'ExportPass1!';

		let releaseEncrypt;
		let notifyEncryptStarted;
		const encryptStarted = new Promise((resolve) => {
			notifyEncryptStarted = resolve;
		});
		const originalEncrypt = h.api.encryptExportText;
		h.api.encryptExportText = async (...args) => {
			notifyEncryptStarted();
			await new Promise((resolve) => {
				releaseEncrypt = resolve;
			});
			return originalEncrypt(args[0], args[1], args[2], { iterations: 10000 });
		};
		h.api.authenticatedFetch = vi.fn(
			async () =>
				new Response('otpauth://totp/GitHub?secret=' + SECRET, {
					status: 200,
					headers: {
						'Content-Type': 'text/plain;charset=utf-8',
						'Content-Disposition': 'attachment; filename="2FA-secrets-txt-2026-12-20.txt"',
					},
				}),
		);

		const pendingExport = h.api.executeEncryptedExport();
		expect(document.getElementById('encryptedExportSubmitBtn').disabled).toBe(true);
		await encryptStarted;

		// User cancels export while encryption is running.
		h.api.hideEncryptedExportModal();
		expect(document.getElementById('encryptedExportPassword').value).toBe('');
		expect(document.getElementById('encryptedExportSubmitBtn').disabled).toBe(false);

		releaseEncrypt();
		await pendingExport;
		expect(h.api.downloadFile).not.toHaveBeenCalled();

		// Backup filename without trailing date also receives -encrypted before extension.
		expect(h.api.buildEncryptedExportFilename('backup_2026-12-20_00-00-00.csv')).toBe('backup_2026-12-20_00-00-00-encrypted.csv');

		// Split export module exposes the same encrypted export workflow and normalizes secrets.
		const splitApi = createContext({
			...transferI18n('en'),
			document,
			window: {},
			crypto: globalThis.crypto,
			TextEncoder,
			TextDecoder,
			Uint8Array,
			btoa: globalThis.btoa,
			atob: globalThis.atob,
			console: { log() {}, warn() {}, error() {} },
			showCenterToast: vi.fn(),
			setTimeout: globalThis.setTimeout,
			clearTimeout: globalThis.clearTimeout,
			getDateString: () => '2026-12-20',
		});
		runInContext(getUtilsCode() + getSplitExportCode(), splitApi);
		expect(typeof splitApi.executeEncryptedExport).toBe('function');
		expect(typeof splitApi.finalizeExportFile).toBe('function');
		const normalized = splitApi.buildLocalJsonExportData([{ ...ACCOUNTS[0], secret: 'jbsw-y3dp ehpk 3pxp' }]);
		expect(normalized.secrets[0].secret).toBe(SECRET);
		expect(splitApi.buildEncryptedExportFilename('2FA-secrets-otpauth-2026-12-20.txt')).toBe(
			'2FA-secrets-otpauth-encrypted-2026-12-20.txt',
		);
		expect(splitApi.buildEncryptedExportFilename('backup_2026-12-20.csv')).toBe('backup_2026-12-20-encrypted.csv');
	});

	it('supports encrypted backup export via backup.js + lazy-loaded export module and round-trips through import', async () => {
		const h = harness();
		document.body.innerHTML +=
			'<div id="backupExportFormatModal"><input type="checkbox" id="backupExportEncryptToggle" checked></div>' +
			'<div id="encryptedExportModal"><span id="encryptedExportCount"></span><span id="encryptedExportFormatLabel"></span>' +
			'<input id="encryptedExportPassword" type="password">' +
			'<input id="encryptedExportConfirmPassword" type="password">' +
			'<button id="encryptedExportSubmitBtn" type="submit"></button></div>';
		runInContext(getBackupCode(), h.api);
		runInContext('selectedBackup = { key: "backup_2026-12-20_00-00-00.csv", count: 1 };', h.api);

		const originalEncrypt = h.api.encryptExportText;
		h.api.encryptExportText = (text, meta, password) => originalEncrypt(text, meta, password, { iterations: 10000 });
		h.api.authenticatedFetch = vi.fn(
			async () =>
				new Response('Service,Account,Secret,Type,Digits,Period,Algorithm,Counter\nGitHub,alice,' + SECRET + ',TOTP,6,30,SHA1,\n', {
					status: 200,
					headers: {
						'Content-Type': 'text/csv;charset=utf-8',
						'Content-Disposition': 'attachment; filename="backup_2026-12-20_00-00-00.csv"',
					},
				}),
		);

		await h.api.selectBackupExportFormat('csv');
		expect(document.getElementById('encryptedExportFormatLabel').textContent).toBe('CSV');
		document.getElementById('encryptedExportPassword').value = 'BackupPass!9';
		document.getElementById('encryptedExportConfirmPassword').value = 'BackupPass!9';
		await h.api.executeEncryptedExport();

		expect(h.api.downloadFile).toHaveBeenCalledOnce();
		const [encryptedBackupContent, encryptedBackupFilename] = h.api.downloadFile.mock.calls[0];
		expect(encryptedBackupFilename).toBe('backup_2026-12-20_00-00-00-encrypted.csv');
		expect(encryptedBackupContent).not.toContain(SECRET);

		h.preview(encryptedBackupContent);
		document.getElementById('encryptedJsonPassword').value = 'BackupPass!9';
		await h.api.decryptAndPreviewEncryptedJson();
		expect(runInContext('importPreviewData', h.api)).toEqual([
			expect.objectContaining({ serviceName: 'GitHub', account: 'alice', secret: SECRET, valid: true }),
		]);
	});

	it('preserves UTF-8 BOM across Blob CSV encryption/decryption, accepts BOM-prefixed encrypted envelopes, binds metadata via AAD, and preserves colon service names with empty accounts', async () => {
		const h = harness();
		const bomCsv = '\uFEFFService,Account,Secret,Type,Digits,Period,Algorithm,Counter\nGitHub,alice,' + SECRET + ',TOTP,6,30,SHA1,\n';
		const csvBlob = new Blob([bomCsv], { type: 'text/csv;charset=utf-8' });
		const saved = await h.api.finalizeExportFile(csvBlob, '2FA-secrets-table-2026-12-20.csv', 'text/csv;charset=utf-8', {
			encryptPassword: 'BomPass!1',
			iterations: 10000,
			secretCount: 1,
			payloadFormat: 'csv',
		});
		expect(saved).toBe(true);
		const [encryptedContent] = h.api.downloadFile.mock.calls[0];

		// Tampering payloadFilename violates AES-GCM AAD and fails decryption.
		const tamperedEnvelope = { ...JSON.parse(encryptedContent), payloadFilename: 'evil.exe' };
		await expect(h.api.decryptEncryptedAppExport(tamperedEnvelope, 'BomPass!1')).rejects.toThrow();
		expect(h.api.sanitizeDecryptedExportFilename('  ...hidden ', 'txt')).toBe('hidden');

		// BOM-prefixed encrypted file still opens the password prompt and restores original BOM on download.
		h.preview('\uFEFF' + encryptedContent);
		expect(document.getElementById('encryptedJsonPassword')).not.toBeNull();
		document.getElementById('encryptedJsonPassword').value = 'BomPass!1';
		await h.api.decryptAndPreviewEncryptedJson();
		h.api.downloadFile.mockClear();
		await h.api.downloadDecryptedExportFile();
		expect(h.api.downloadFile.mock.calls[0][0].charCodeAt(0)).toBe(0xfeff);

		// OTPAuth export + encrypted round trip preserves colon service name with empty account.
		h.api.downloadFile.mockClear();
		await h.api.exportAsOTPAuth([{ name: 'ACME:Work', account: '', secret: SECRET, type: 'TOTP', digits: 6, period: 30, algorithm: 'SHA1' }], {
			encryptPassword: 'ColonPass!1',
			iterations: 10000,
		});
		h.preview(h.api.downloadFile.mock.calls[0][0]);
		document.getElementById('encryptedJsonPassword').value = 'ColonPass!1';
		await h.api.decryptAndPreviewEncryptedJson();
		expect(runInContext('importPreviewData', h.api)).toEqual([
			expect.objectContaining({ serviceName: 'ACME:Work', account: '', secret: SECRET, valid: true }),
		]);
	});

	it('fails closed on backup encryption without export module, clears decrypted state before debounce, aborts HTML QR generation on cancel, and refreshes decrypt prompt translations', async () => {
		const h = harness();
		// 1. autoPreviewImport clears decrypted payload immediately before 500ms debounce fires.
		await h.api.exportAsJSON([ACCOUNTS[0]], { encryptPassword: 'Debounce1!', iterations: 10000 });
		h.preview(h.api.downloadFile.mock.calls[0][0]);
		document.getElementById('encryptedJsonPassword').value = 'Debounce1!';
		await h.api.decryptAndPreviewEncryptedJson();
		expect(document.getElementById('executeImportBtn').disabled).toBe(false);
		document.getElementById('importText').value = 'edited';
		h.api.autoPreviewImport();
		expect(document.getElementById('executeImportBtn').disabled).toBe(true);
		expect(await h.api.downloadDecryptedExportFile()).toBe(false);

		// 2. Decrypt prompt refreshes text dynamically when refreshImportTranslations() runs.
		h.preview(h.api.downloadFile.mock.calls[0][0]);
		const titleEl = document.querySelector('#importPreviewList .dialog-encrypted-import strong');
		expect(titleEl.textContent).toBe('Encrypted 2FA export file');
		const originalT = h.api.t;
		h.api.t = (key, params) => (key === 'transferEncryptedExportBackup' ? '2FA 加密导出文件' : originalT(key, params));
		h.api.refreshImportTranslations();
		expect(titleEl.textContent).toBe('2FA 加密导出文件');
		h.api.t = originalT;

		// 3. HTML QR generation stops early when shouldAbort flips mid-batch.
		let aborted = false;
		let qrCalls = 0;
		h.api.waitForQRCodeLibrary = async () => {};
		h.api.generateQRCodeDataURL = async () => {
			qrCalls += 1;
			aborted = true;
			return 'data:image/png;base64,fixture';
		};
		h.api.downloadFile.mockClear();
		const htmlSaved = await h.api.exportAsHTML(Array.from({ length: 15 }, () => ACCOUNTS[0]), {
			encryptPassword: 'AbortHtml!1',
			iterations: 10000,
			shouldAbort: () => aborted,
		});
		expect(htmlSaved).toBe(false);
		expect(qrCalls).toBeLessThanOrEqual(10);
		expect(h.api.downloadFile).not.toHaveBeenCalled();

		// 4. backup.js fails closed instead of falling back to plaintext when encryption helpers are absent.
		const backupOnly = createContext({
			...transferI18n('en'),
			document,
			window: { URL: { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() } },
			console: { log() {}, warn() {}, error() {} },
			showCenterToast: vi.fn(),
			authenticatedFetch: vi.fn(),
			setTimeout: globalThis.setTimeout,
			clearTimeout: globalThis.clearTimeout,
		});
		document.body.innerHTML += '<div id="backupExportFormatModal"><input type="checkbox" id="backupExportEncryptToggle" checked></div>';
		runInContext(getUtilsCode() + getBackupCode(), backupOnly);
		runInContext('selectedBackup = { key: "backup_2026-12-20_00-00-00.json", count: 1 };', backupOnly);
		const backupResult = await backupOnly.selectBackupExportFormat('json');
		expect(backupResult).toBe(false);
		expect(backupOnly.authenticatedFetch).not.toHaveBeenCalled();
		expect(backupOnly.window.URL.createObjectURL).not.toHaveBeenCalled();
	});
});
