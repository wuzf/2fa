import { transferI18n } from '../helpers/transfer-i18n.js';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { getImportCode } from '../../src/ui/scripts/import/index.js';
import { MPO_EMBEDDED_AES_PARAMS } from '../../src/ui/scripts/import/mpo.js';

function createImportApi() {
	const code = getImportCode();

	// eslint-disable-next-line no-new-func
	return new Function(
		't',
		'crypto',
		'TextEncoder',
		'TextDecoder',
		'URL',
		'URLSearchParams',
		'atob',
		'btoa',
		'showCenterToast',
		'document',
		'previewImport',
		'loadSecrets',
		'hideImportModal',
		`${code}; return { parseJsonImport, parseMpoBackup, parseFreeOTPBackup, decryptFreeOTPBackup, decodeImportFileContent };`,
	)(
		transferI18n().t,
		globalThis.crypto,
		TextEncoder,
		TextDecoder,
		URL,
		URLSearchParams,
		globalThis.atob,
		globalThis.btoa,
		() => {},
		{},
		() => {},
		() => {},
		() => {},
	);
}

function toSignedBytes(uint8Array) {
	return Array.from(uint8Array).map((byte) => (byte > 127 ? byte - 256 : byte));
}

function buildGcmParams(iv, tagBytes = 16) {
	const params = new Uint8Array(19);
	params[0] = 0x30;
	params[1] = 0x11;
	params[2] = 0x04;
	params[3] = 0x0c;
	params.set(iv, 4);
	params[16] = 0x02;
	params[17] = 0x01;
	params[18] = tagBytes;
	return params;
}

function hashNameToFreeOTPAlgorithm(hashName) {
	return 'PBKDF2withHmac' + hashName.replace('-', '');
}

async function createSyntheticFreeOTPBackup({ password, hashName, masterKeyAad, tokenAad, tagBytes }) {
	const salt = globalThis.crypto.getRandomValues(new Uint8Array(32));
	const rawMasterKey = globalThis.crypto.getRandomValues(new Uint8Array(32));
	const secretBytes = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
	const uuid = '12345678-1234-1234-1234-1234567890ab';

	const passwordBytes = new TextEncoder().encode(password);
	const passwordKey = await globalThis.crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits', 'deriveKey']);

	const derivedKey = await globalThis.crypto.subtle.deriveKey(
		{
			name: 'PBKDF2',
			salt,
			iterations: 100000,
			hash: hashName,
		},
		passwordKey,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt'],
	);

	const masterKeyIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
	const masterKeyEncryptParams = {
		name: 'AES-GCM',
		iv: masterKeyIv,
		tagLength: tagBytes * 8,
	};
	if (masterKeyAad !== null) {
		masterKeyEncryptParams.additionalData = new TextEncoder().encode(masterKeyAad);
	}
	const encryptedMasterKeyBuffer = await globalThis.crypto.subtle.encrypt(masterKeyEncryptParams, derivedKey, rawMasterKey);

	const masterKey = await globalThis.crypto.subtle.importKey('raw', rawMasterKey, { name: 'AES-GCM' }, false, ['encrypt']);

	const tokenIv = globalThis.crypto.getRandomValues(new Uint8Array(12));
	const tokenEncryptParams = {
		name: 'AES-GCM',
		iv: tokenIv,
		tagLength: tagBytes * 8,
	};
	if (tokenAad !== null) {
		tokenEncryptParams.additionalData = new TextEncoder().encode(tokenAad);
	}
	const encryptedSecretBuffer = await globalThis.crypto.subtle.encrypt(tokenEncryptParams, masterKey, secretBytes);

	return {
		masterKey: {
			mAlgorithm: hashNameToFreeOTPAlgorithm(hashName),
			mEncryptedKey: {
				mCipher: 'AES/GCM/NoPadding',
				mCipherText: toSignedBytes(new Uint8Array(encryptedMasterKeyBuffer)),
				mParameters: toSignedBytes(buildGcmParams(masterKeyIv, tagBytes)),
				mToken: 'AES',
			},
			mIterations: 100000,
			mSalt: toSignedBytes(salt),
		},
		tokens: {
			[uuid]: {
				mCipher: 'AES/GCM/NoPadding',
				mCipherText: toSignedBytes(new Uint8Array(encryptedSecretBuffer)),
				mParameters: toSignedBytes(buildGcmParams(tokenIv, tagBytes)),
				mToken: 'HmacSHA1',
			},
		},
		tokenMeta: {
			[uuid]: {
				algo: 'SHA1',
				digits: 6,
				issuerExt: 'TestIssuer',
				label: 'user@example.com',
				period: 30,
				type: 'TOTP',
			},
		},
	};
}

describe('import module code generation', () => {
	it('includes the complete FreeOTP decrypt pipeline', () => {
		const code = getImportCode();

		expect(code).toContain('function parseJsonImport(jsonData)');
		expect(code).toContain('function parseFreeOTPBackup(content)');
		expect(code).toContain('function decryptFreeOTPBackup(backupData, password)');
		expect(code).toContain('result.tokens[uuid] = JSON.parse(keyData.key);');
		expect(code).toContain('function buildFreeOTPPbkdf2HashCandidates(algorithm)');
		expect(code).toContain('function decryptFreeOTPGcmWithFallback(key, cipherText, parameters, aadCandidates)');
	});

	it('does not reference removed password section containers', () => {
		const code = getImportCode();

		expect(code).not.toContain('freeotpPasswordSection');
		expect(code).not.toContain('totpAuthPasswordSection');
	});

	it('decodes Java-serialized FreeOTP backups from binary file content', () => {
		const api = createImportApi();
		const fileBuffer = readFileSync('tests/fixtures/exports/2fa-secrets-freeotp-encrypted.xml');
		const arrayBuffer = fileBuffer.buffer.slice(fileBuffer.byteOffset, fileBuffer.byteOffset + fileBuffer.byteLength);

		const content = api.decodeImportFileContent('backup.xml', arrayBuffer);
		const parsed = api.parseFreeOTPBackup(content);

		expect(content).toContain('java.util.HashMap');
		expect(parsed).not.toBeNull();
		expect(Object.keys(parsed.tokenMeta)).toHaveLength(87);
		expect(Object.keys(parsed.tokens)).toHaveLength(87);
	});

	it('decrypts the exported FreeOTP fixture with the generated runtime code', async () => {
		const api = createImportApi();
		const content = readFileSync('tests/fixtures/exports/2fa-secrets-freeotp-encrypted.xml', 'utf8');
		const parsed = api.parseFreeOTPBackup(content);

		expect(parsed).not.toBeNull();

		const otpauthUrls = await api.decryptFreeOTPBackup(parsed, '666666');

		expect(otpauthUrls).toHaveLength(87);
		expect(otpauthUrls[0]).toContain('otpauth://totp/');
		expect(otpauthUrls[0]).toContain('issuer=Adobe');
	});

	it('supports FreeOTP variants with fallback PBKDF2 hash, tag length and omitted AAD', async () => {
		const api = createImportApi();
		const backupData = await createSyntheticFreeOTPBackup({
			password: 'Fallback123!',
			hashName: 'SHA-1',
			masterKeyAad: null,
			tokenAad: null,
			tagBytes: 12,
		});

		const otpauthUrls = await api.decryptFreeOTPBackup(backupData, 'Fallback123!');

		expect(otpauthUrls).toHaveLength(1);
		expect(otpauthUrls[0]).toContain('otpauth://totp/TestIssuer:user%40example.com');
		expect(otpauthUrls[0]).toContain('issuer=TestIssuer');
	});

	it.each([
		['tests/fixtures/exports/2fa-secrets-freeotp-plus.json', 87, 'issuer=Adobe'],
		['tests/fixtures/exports/2fa-secrets-aegis.json', 87, 'issuer=Adobe'],
		['tests/fixtures/exports/2fa-secrets-bitwarden.json', 87, 'issuer=Adobe'],
		['tests/fixtures/exports/2fa-secrets-lastpass.json', 87, 'issuer=Adobe'],
		['tests/fixtures/exports/2fa-secrets-proton.json', 87, 'issuer=Adobe'],
		['tests/fixtures/exports/2fa-secrets-andotp.json', 87, 'issuer=Adobe'],
		['tests/fixtures/exports/2fa-secrets-2fas.2fas', 87, 'issuer=Adobe'],
		['tests/fixtures/imports/authpro-backup.authpro', 83, 'issuer=Adobe'],
	])('parses supported JSON fixture %s', (fixturePath, expectedCount, expectedFragment) => {
		const api = createImportApi();
		const jsonData = JSON.parse(readFileSync(fixturePath, 'utf8'));

		const otpauthUrls = api.parseJsonImport(jsonData);

		expect(otpauthUrls).toHaveLength(expectedCount);
		expect(otpauthUrls[0]).toContain('otpauth://totp/');
		expect(otpauthUrls[0]).toContain(expectedFragment);
	});

	it('parses app JSON fixtures into separate fields without an OTPAuth label round trip', () => {
		const api = createImportApi();
		const jsonData = JSON.parse(readFileSync('tests/fixtures/exports/2fa-secrets-data.json', 'utf8'));
		const entries = api.parseJsonImport(jsonData);
		expect(entries).toHaveLength(87);
		jsonData.secrets.forEach((secret, index) => {
			expect(entries[index]).toMatchObject({
				serviceName: secret.name || secret.issuer,
				account: secret.account || '',
				secret: secret.secret,
				type: (secret.type || 'TOTP').toLowerCase(),
			});
		});
	});

	it('parses legacy app JSON entries that only store issuer and exportDate fields', () => {
		const api = createImportApi();
		const jsonData = {
			version: '1.0',
			exportDate: '2026-04-16T03:30:00.000Z',
			count: 1,
			secrets: [
				{
					issuer: 'GitHub',
					account: 'user@example.com',
					secret: 'JBSWY3DPEHPK3PXP',
					type: 'TOTP',
					digits: 6,
					period: 30,
					algorithm: 'SHA1',
				},
			],
		};

		const entries = api.parseJsonImport(jsonData);

		expect(entries).toEqual([
			{
				serviceName: 'GitHub',
				account: 'user@example.com',
				secret: 'JBSWY3DPEHPK3PXP',
				type: 'totp',
				digits: 6,
				period: 30,
				algorithm: 'SHA1',
				counter: 0,
			},
		]);
	});

	it('parses Bitwarden JSON items with raw Base32 secrets', () => {
		const api = createImportApi();
		const jsonData = {
			items: [{ login: { totp: 'JBSWY3DPEHPK3PXP' } }],
		};

		const otpauthUrls = api.parseJsonImport(jsonData);

		expect(otpauthUrls).toHaveLength(1);
		expect(otpauthUrls[0]).toContain('otpauth://totp/Unknown?');
		expect(otpauthUrls[0]).toContain('secret=JBSWY3DPEHPK3PXP');
	});

	it('parses wrapped andOTP accounts objects when label is present', () => {
		const api = createImportApi();
		const jsonData = {
			accounts: [{ issuer: 'GitHub', label: 'user@example.com', secret: 'JBSWY3DPEHPK3PXP' }],
		};

		const otpauthUrls = api.parseJsonImport(jsonData);

		expect(otpauthUrls).toHaveLength(1);
		expect(otpauthUrls[0]).toContain('otpauth://totp/GitHub:user%40example.com');
		expect(otpauthUrls[0]).toContain('issuer=GitHub');
	});

	it('imports a Watt Toolkit (Steam++) maFile as a Steam token', () => {
		const api = createImportApi();
		const maFile = JSON.parse(readFileSync('tests/fixtures/imports/watt-toolkit-mafile.json', 'utf8'));

		const entries = api.parseJsonImport(maFile);

		expect(entries).toEqual([
			{
				serviceName: 'Steam',
				account: 'steamuser',
				secret: 'K5T3ZQJZQZQZQZQZQZQZQZQZQZQ=',
				type: 'steam',
				digits: 5,
				period: 30,
				algorithm: 'SHA1',
				counter: 0,
			},
		]);
	});

	it('imports maFiles from an array and from maFiles/accounts collections', () => {
		const api = createImportApi();
		const maFile = JSON.parse(readFileSync('tests/fixtures/imports/watt-toolkit-mafile.json', 'utf8'));
		const second = { ...maFile, account_name: 'alt-account' };

		for (const payload of [
			[maFile, second],
			{ maFiles: [maFile, second] },
			{ accounts: [maFile, second] },
			{ 'steamuser': maFile, 'alt-account': second },
		]) {
			const entries = api.parseJsonImport(payload);
			expect(entries).toHaveLength(2);
			expect(entries.map((entry) => entry.account)).toEqual(['steamuser', 'alt-account']);
			expect(entries.every((entry) => entry.type === 'steam' && entry.digits === 5)).toBe(true);
		}
	});

	it('skips maFile entries without a shared_secret', () => {
		const api = createImportApi();
		const maFile = JSON.parse(readFileSync('tests/fixtures/imports/watt-toolkit-mafile.json', 'utf8'));
		const entries = api.parseJsonImport([{ account_name: 'broken' }, maFile, { shared_secret: '' }]);

		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ account: 'steamuser', type: 'steam' });
	});

	it('preserves account names for LastPass-compatible issuer and name fallbacks', () => {
		const api = createImportApi();
		const jsonData = {
			accounts: [{ issuer: 'GitHub', name: 'user@example.com', secret: 'JBSWY3DPEHPK3PXP' }],
		};

		const otpauthUrls = api.parseJsonImport(jsonData);

		expect(otpauthUrls).toHaveLength(1);
		expect(otpauthUrls[0]).toContain('otpauth://totp/GitHub:user%40example.com');
		expect(otpauthUrls[0]).toContain('issuer=GitHub');
	});

	it('maps Authenticator Pro numeric type and algorithm fields', () => {
		const api = createImportApi();
		const jsonData = {
			Authenticators: [
				{
					Type: 1,
					Issuer: 'GitHub',
					Username: 'user@example.com',
					Secret: 'JBSWY3DPEHPK3PXP',
					Algorithm: 1,
					Digits: 8,
					Period: 45,
					Counter: 12,
				},
			],
		};

		const otpauthUrls = api.parseJsonImport(jsonData);

		expect(otpauthUrls).toHaveLength(1);
		expect(otpauthUrls[0]).toContain('otpauth://hotp/GitHub:user%40example.com');
		expect(otpauthUrls[0]).toContain('issuer=GitHub');
		expect(otpauthUrls[0]).toContain('counter=12');
		expect(otpauthUrls[0]).toContain('digits=8');
		expect(otpauthUrls[0]).toContain('algorithm=SHA256');
		expect(otpauthUrls[0]).not.toContain('period=45');
	});

	it('throws a clear error for unsupported JSON structures', () => {
                const api = createImportApi();

                expect(() => api.parseJsonImport({ foo: 'bar' })).toThrow('未识别的 JSON 导入格式');
        });
});

// ========== Watt Toolkit .mpo 备份 ==========

function mpUint(value) {
        if (value <= 0x7f) {return Uint8Array.of(value);}
        if (value <= 0xff) {return Uint8Array.of(0xcc, value);}
        if (value <= 0xffff) {return Uint8Array.of(0xcd, value >> 8, value & 0xff);}
        return Uint8Array.of(0xce, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function mpString(text) {
        const bytes = new TextEncoder().encode(text);
        if (bytes.length <= 31) {return Uint8Array.of(0xa0 | bytes.length, ...bytes);}
        if (bytes.length <= 0xff) {return Uint8Array.of(0xd9, bytes.length, ...bytes);}
        return Uint8Array.of(0xda, bytes.length >> 8, bytes.length & 0xff, ...bytes);
}

function mpBinary(bytes) {
        if (bytes.length <= 0xff) {return Uint8Array.of(0xc4, bytes.length, ...bytes);}
        return Uint8Array.of(0xc5, bytes.length >> 8, bytes.length & 0xff, ...bytes);
}

function mpArray(items) {
        const header = items.length <= 15
                ? Uint8Array.of(0x90 | items.length)
                : Uint8Array.of(0xdc, items.length >> 8, items.length & 0xff);
        return concatBytes([header, ...items]);
}

function mpMap(entries) {
        const header = Uint8Array.of(0x80 | entries.length);
        return concatBytes([header, ...entries.flatMap(([key, value]) => [mpString(key), value])]);
}

function mpExt(type, data) {
        return concatBytes([Uint8Array.of(0xc7, data.length, type), data]);
}

function concatBytes(parts) {
        const length = parts.reduce((sum, part) => sum + part.length, 0);
        const result = new Uint8Array(length);
        let offset = 0;
        for (const part of parts) {
                result.set(part, offset);
                offset += part.length;
        }
        return result;
}

function lz4LiteralBlock(bytes) {
        const length = bytes.length;
        const header = length < 15
                ? Uint8Array.of(length << 4)
                : Uint8Array.of(0xf0, ...Array(Math.floor((length - 15) / 255)).fill(255), (length - 15) % 255);
        return concatBytes([header, bytes]);
}

function encodeBase32(bytes) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        let bits = 0;
        let value = 0;
        let output = '';
        for (const byte of bytes) {
                value = (value << 8) | byte;
                bits += 8;
                while (bits >= 5) {
                        output += alphabet[(value >>> (bits - 5)) & 31];
                        bits -= 5;
                }
        }
        if (bits > 0) {output += alphabet[(value << (5 - bits)) & 31];}
        return output;
}

async function deriveMpoKey(password, salt) {
        const material = await globalThis.crypto.subtle.importKey(
                'raw',
                new TextEncoder().encode(password),
                'PBKDF2',
                false,
                ['deriveBits'],
        );
        const bits = await globalThis.crypto.subtle.deriveBits(
                { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
                material,
                256,
        );
        return globalThis.crypto.subtle.importKey('raw', bits, { name: 'AES-GCM' }, false, ['encrypt']);
}

async function buildEnvelope(plaintext, key, purpose, salt, mode = 1) {
        const header = concatBytes([Uint8Array.from([0x57, 0x54, 0x41, 0x21, 1, mode, purpose]), salt]);
        const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
        const encrypted = new Uint8Array(await globalThis.crypto.subtle.encrypt(
                { name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 },
                key,
                plaintext,
        ));
        const ciphertext = encrypted.subarray(0, encrypted.length - 16);
        const tag = encrypted.subarray(encrypted.length - 16);
        return concatBytes([header, nonce, tag, ciphertext]);
}

const MPO_PASSWORD = 'ExportPass123!';

async function buildMpoFixture({ compress = false, mode = 1 } = {}) {
        const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
        const key = await deriveMpoKey(MPO_PASSWORD, salt);
        const secretBytes = Uint8Array.from({ length: 20 }, (_, index) => index + 1);
        const valuePayload = mpArray([
                mpUint(0),
                mpMap([
                        ['SecretKey', mpBinary(secretBytes)],
                        ['Serial', mpString('1234567890')],
                        ['Issuer', mpString('Steam')],
                ]),
        ]);
        // Value 明文同样是 Lz4BlockArray 压缩的 MessagePack
        const wrappedValue = mpArray([
                mpExt(98, mpUint(valuePayload.length)),
                mpBinary(lz4LiteralBlock(valuePayload)),
        ]);
        const row = mpMap([
                ['Name', mpBinary(await buildEnvelope(new TextEncoder().encode('steamuser'), key, 1, salt, mode))],
                ['Value', mpBinary(await buildEnvelope(wrappedValue, key, 2, salt, mode))],
        ]);
        const rows = mpArray([row]);

        if (!compress) {return { bytes: rows, expectedSecret: encodeBase32(secretBytes) };}

        const compressed = lz4LiteralBlock(rows);
        const container = mpArray([
                mpExt(98, mpUint(rows.length)),
                mpBinary(compressed),
        ]);
        return { bytes: container, expectedSecret: encodeBase32(secretBytes) };
}

async function buildLegacyBlob(plaintext) {
        const params = Uint8Array.from(MPO_EMBEDDED_AES_PARAMS);
        const iv = params.subarray(2, 18);
        const keyBytes = params.subarray(18).slice().reverse();
        const key = await globalThis.crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['encrypt']);
        const padding = 16 - (plaintext.length % 16);
        const padded = concatBytes([plaintext, new Uint8Array(padding).fill(padding)]);
        const ciphertext = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, padded));
        return concatBytes([Uint8Array.of(1, 0, 0, 0), Uint8Array.of(0, 0, 0, 0), ciphertext]);
}

async function buildLegacyMpoFixture() {
        const secretBytes = Uint8Array.from({ length: 20 }, (_, index) => index + 1);
        const valuePayload = mpArray([
                mpUint(0),
                mpMap([
                        ['SecretKey', mpBinary(secretBytes)],
                        ['Serial', mpString('1234567890')],
                        ['Issuer', mpString('Steam')],
                ]),
        ]);
        const row = mpMap([
                ['Index', mpUint(1)],
                ['Name', mpBinary(await buildLegacyBlob(new TextEncoder().encode('Steam(steamuser)')) )],
                ['Value', mpBinary(await buildLegacyBlob(valuePayload))],
        ]);
        return { bytes: mpArray([row]), expectedSecret: encodeBase32(secretBytes) };
}

describe('Watt Toolkit .mpo backup', () => {
        it('decrypts a legacy EmbeddedAes export without a password', async () => {
                const api = createImportApi();
                const { bytes, expectedSecret } = await buildLegacyMpoFixture();

                const entries = await api.parseMpoBackup(bytes, '');

                expect(entries).toEqual([
                        {
                                serviceName: 'Steam',
                                account: 'steamuser',
                                secret: expectedSecret,
                                type: 'steam',
                                digits: 5,
                                period: 30,
                                algorithm: 'SHA1',
                                counter: 0,
                        },
                ]);
        });

        it('decrypts a password-protected plain MessagePack backup', async () => {
                const api = createImportApi();
                const { bytes, expectedSecret } = await buildMpoFixture();

                const entries = await api.parseMpoBackup(bytes, MPO_PASSWORD);

                expect(entries).toEqual([
                        {
                                serviceName: 'Steam',
                                account: 'steamuser',
                                secret: expectedSecret,
                                type: 'steam',
                                digits: 5,
                                period: 30,
                                algorithm: 'SHA1',
                                counter: 0,
                        },
                ]);
                expect(expectedSecret.startsWith('AEBAGBA')).toBe(true);
        });

        it('unwraps Lz4BlockArray containers', async () => {
                const api = createImportApi();
                const { bytes, expectedSecret } = await buildMpoFixture({ compress: true });

                const entries = await api.parseMpoBackup(bytes, MPO_PASSWORD);

                expect(entries).toHaveLength(1);
                expect(entries[0].secret).toBe(expectedSecret);
        });

        it('rejects a wrong password', async () => {
                const api = createImportApi();
                const { bytes } = await buildMpoFixture();

                await expect(api.parseMpoBackup(bytes, 'wrong-password')).rejects.toThrow();
        });

        it('reports local-only exports instead of a generic failure', async () => {
                const api = createImportApi();
                const { bytes } = await buildMpoFixture({ mode: 1 | 2 });

                await expect(api.parseMpoBackup(bytes, MPO_PASSWORD)).rejects.toMatchObject({
                        code: 'MPO_LOCAL_PROTECTED',
                });
        });
});
