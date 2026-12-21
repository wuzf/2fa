// @vitest-environment happy-dom

import { createContext, runInContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getExportCode } from '../../src/ui/scripts/export.js';
import { getGoogleMigrationCode } from '../../src/ui/scripts/googleMigration.js';
import { getI18nCode } from '../../src/ui/scripts/i18n.js';
import { getImportCode } from '../../src/ui/scripts/import/index.js';
import { getStateCode } from '../../src/ui/scripts/state.js';
import { getSharedTransferMessageLocalizerCode } from '../../src/ui/scripts/transferMessages.js';
import { getUtilsCode } from '../../src/ui/scripts/utils.js';

const STEAM_SECRET = {
	name: 'Steam',
	account: 'gamer1',
	secret: 'JBSWY3DPEHPK3PXP',
	type: 'STEAM',
	algorithm: 'SHA1',
};

function createBaseContext(extra = {}) {
	localStorage.setItem('language', 'en');
	const context = createContext({
		document,
		window,
		localStorage,
		navigator: { language: 'en' },
		URL,
		URLSearchParams,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		AbortController,
		crypto: globalThis.crypto,
		atob,
		btoa,
		setTimeout: () => 0,
		clearTimeout: () => {},
		console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
		...extra,
	});
	return context;
}

afterEach(() => {
	document.body.replaceChildren();
	localStorage.clear();
});

describe('v2.1.0 regression fixes', () => {
	it('preserves authExpired across googleMigration chunk catch and avoids reopening preview on 401', async () => {
		const api = createBaseContext();
		runInContext(
			getI18nCode() + getSharedTransferMessageLocalizerCode() + getUtilsCode() + getStateCode() + getGoogleMigrationCode(),
			api,
		);
		api.setLanguage('en');
		api.invalidateSecretSession({ blocked: false }); // sessionGeneration -> 1
		api.showCenterToast = vi.fn();
		api.handleUnauthorized = vi.fn();
		api.loadSecrets = vi.fn(async () => {});
		api.disableBodyScroll = vi.fn();
		api.enableBodyScroll = vi.fn();
		api.authenticatedFetch = vi.fn(async () => ({
			ok: false,
			status: 401,
			json: async () => ({ error: 'Unauthorized' }),
			text: async () => '{"error":"Unauthorized"}',
		}));

		const items = [{ name: 'alice', issuer: 'Example', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP', digits: 6, algorithm: 'SHA1' }];
		api.showGoogleMigrationPreview(items);
		const showPreviewSpy = vi.spyOn(api, 'showGoogleMigrationPreview');

		await api.confirmGoogleMigration();

		expect(api.handleUnauthorized).toHaveBeenCalledOnce();
		expect(api.handleUnauthorized).toHaveBeenCalledWith(1);
		expect(showPreviewSpy).not.toHaveBeenCalled();
		expect(api.loadSecrets).not.toHaveBeenCalled();
		expect(document.getElementById('migrationPreviewModal')?.dataset.closing).toBe('true');
	});

	it('does not call handleUnauthorized for stale session 401 in batch import and closes import modal on active 401', async () => {
		const api = createBaseContext();
		runInContext(getI18nCode() + getSharedTransferMessageLocalizerCode() + getUtilsCode() + getStateCode() + getImportCode(), api);
		api.setLanguage('en');
		api.showCenterToast = vi.fn();
		api.handleUnauthorized = vi.fn();
		api.loadSecrets = vi.fn(async () => {});
		api.hideImportModal = vi.fn();
		api.disableBodyScroll = vi.fn();
		api.enableBodyScroll = vi.fn();

		// Case 1: Active session gets 401 -> calls handleUnauthorized(currentSession), rejects with authExpired: true
		api.invalidateSecretSession({ blocked: false }); // sessionGeneration -> 1
		api.authenticatedFetch = vi.fn(async () => ({
			ok: false,
			status: 401,
			json: async () => ({ error: 'Unauthorized' }),
			text: async () => '{"error":"Unauthorized"}',
		}));

		await expect(
			api.importSecretsInChunks([{ serviceName: 'Example', account: 'alice', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP', digits: 6 }]),
		).rejects.toMatchObject({ authExpired: true });
		expect(api.handleUnauthorized).toHaveBeenCalledWith(1);

		// Case 2: Session rotates while request is in flight -> stale 401 must NOT call handleUnauthorized
		api.handleUnauthorized.mockClear();
		api.authenticatedFetch = vi.fn(async () => {
			api.invalidateSecretSession({ blocked: false }); // rotates 1 -> 2 mid-request
			return {
				ok: false,
				status: 401,
				json: async () => ({ error: 'Unauthorized' }),
				text: async () => '{"error":"Unauthorized"}',
			};
		});

		await expect(
			api.importSecretsInChunks([{ serviceName: 'Example', account: 'alice', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP', digits: 6 }]),
		).rejects.toMatchObject({ authExpired: true });
		expect(api.handleUnauthorized).not.toHaveBeenCalled();
	});

	it('round-trips STEAM accounts cleanly through encrypted FreeOTP export and decryption', async () => {
		const api = createBaseContext();
		runInContext(
			getI18nCode() + getSharedTransferMessageLocalizerCode() + getUtilsCode() + getImportCode() + getExportCode(),
			api,
		);
		api.setLanguage('en');
		api.showCenterToast = vi.fn();
		api.downloadFile = vi.fn(async () => true);

		await api.exportAsFreeOTPEncrypted([STEAM_SECRET], 'SteamPass#2026');
		expect(api.downloadFile).toHaveBeenCalledOnce();

		const binary = api.downloadFile.mock.calls[0][0];
		const content = api.decodeImportFileContent('backup.xml', binary.buffer);
		const parsed = api.parseFreeOTPBackup(content);
		const urls = await api.decryptFreeOTPBackup(parsed, 'SteamPass#2026');
		expect(urls).toHaveLength(1);

		const url = new URL(urls[0]);
		expect(url.hostname).toBe('steam');
		expect(url.searchParams.get('digits')).toBe('5');
		expect(url.searchParams.get('secret')).toBe(STEAM_SECRET.secret);
	});

	it('disables and excludes STEAM accounts in Google Authenticator migration QR export', async () => {
		const api = createBaseContext();
		runInContext(
			getI18nCode() + getSharedTransferMessageLocalizerCode() + getUtilsCode() + getStateCode() + getGoogleMigrationCode(),
			api,
		);
		api.setLanguage('en');
		api.showCenterToast = vi.fn();
		api.disableBodyScroll = vi.fn();
		api.enableBodyScroll = vi.fn();
		api.replaceSecretRecords([
			{ id: '1', ...STEAM_SECRET, digits: 5 },
			{ id: '2', name: 'GitHub', account: 'alice', secret: 'JBSWY3DPEHPK3PXP', type: 'TOTP', digits: 6, period: 30, algorithm: 'SHA1' },
		]);

		api.showExportToGoogleModal();
		const steamCheckbox = document.getElementById('export-0');
		const totpCheckbox = document.getElementById('export-1');
		expect(steamCheckbox.disabled).toBe(true);
		expect(steamCheckbox.checked).toBe(false);
		expect(totpCheckbox.disabled).toBe(false);
		expect(totpCheckbox.checked).toBe(true);

		api.selectAllExportSecrets(true);
		expect(steamCheckbox.checked).toBe(false);
		expect(totpCheckbox.checked).toBe(true);

		// Even if only STEAM is present and forced checked, generateExportQRCodes refuses to export it
		api.replaceSecretRecords([{ id: '1', ...STEAM_SECRET, digits: 5 }]);
		api.showExportToGoogleModal(true);
		document.getElementById('export-0').disabled = false;
		document.getElementById('export-0').checked = true;
		await api.generateExportQRCodes();
		expect(api.showCenterToast).toHaveBeenCalledWith('⚠️', api.t('transferSelectKey'));
		expect(document.getElementById('exportQRCodeModal')).toBeNull();
	});

	it('defaults omitted digits to 5 for STEAM in JSON parsers and third-party exporters', async () => {
		const api = createBaseContext();
		runInContext(
			getI18nCode() + getSharedTransferMessageLocalizerCode() + getUtilsCode() + getImportCode() + getExportCode(),
			api,
		);
		api.setLanguage('en');
		api.showCenterToast = vi.fn();
		api.downloadFile = vi.fn(async () => true);

		const aegisUrls = api.parseJsonImport({
			version: 1,
			header: { slots: null, params: null },
			db: {
				version: 2,
				entries: [
					{
						type: 'steam',
						name: 'gamer1',
						issuer: 'Steam',
						info: { secret: 'JBSWY3DPEHPK3PXP', algo: 'SHA1', period: 30 },
					},
				],
			},
		});
		expect(aegisUrls).toHaveLength(1);
		expect(new URL(aegisUrls[0]).hostname).toBe('steam');
		expect(new URL(aegisUrls[0]).searchParams.get('digits')).toBe('5');

		await api.exportAsAegis([STEAM_SECRET]);
		const aegisExport = JSON.parse(api.downloadFile.mock.calls[0][0]);
		expect(aegisExport.db.entries[0].info.digits).toBe(5);

		await api.exportAs2FAS([STEAM_SECRET]);
		const twoFasExport = JSON.parse(api.downloadFile.mock.calls[1][0]);
		expect(twoFasExport.services[0].otp.digits).toBe(5);
	});
});
