// @vitest-environment happy-dom

import { createContext, runInContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getGoogleMigrationCode } from '../../src/ui/scripts/googleMigration.js';
import { getI18nCode } from '../../src/ui/scripts/i18n.js';
import { getQRCodeCode } from '../../src/ui/scripts/qrcode.js';
import { getStateCode } from '../../src/ui/scripts/state.js';
import { getSharedTransferMessageLocalizerCode } from '../../src/ui/scripts/transferMessages.js';
import { getUtilsCode } from '../../src/ui/scripts/utils.js';

const URI = 'otpauth://totp/Example:alice?issuer=Example&secret=JBSWY3DPEHPK3PXP';

function deferred() {
	let resolve;
	let reject;
	const promise = new Promise((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

function createHarness({ includeState = true } = {}) {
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
		AbortController,
		atob,
		btoa,
		setTimeout: () => 0,
		clearTimeout: () => {},
		console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
		...(includeState ? {} : { secrets: [] }),
	});
	const source = [
		getI18nCode(),
		getSharedTransferMessageLocalizerCode(),
		getUtilsCode(),
		includeState ? getStateCode() : '',
		getGoogleMigrationCode(),
		getQRCodeCode(),
		includeState
			? `
				globalThis.__testState = {
					getSessionGeneration: () => secretSessionGeneration,
					getSaveQueue: () => saveQueue,
					setSaveQueue: (value) => { saveQueue = value; },
					getOperationState: () => accountStore.getOperationState(),
					queueWrite: (type, accountId, sessionGeneration, op) => {
						saveQueue = queueSecretWrite(type, accountId, sessionGeneration, op);
						return saveQueue;
					},
					invalidateSession: (options) => invalidateSecretSession(options),
				};
			`
			: '',
	].join('\n');
	runInContext(source, context);
	context.authenticatedFetch = vi.fn(async () => ({
		ok: true,
		status: 201,
		json: async () => ({ success: true, data: { id: 'secret-1' } }),
		text: async () => '',
	}));
	context.loadSecrets = vi.fn(async () => {});
	context.showCenterToast = vi.fn();
	context.hideQRScanner = vi.fn();
	context.handleUnauthorized = vi.fn();
	context.setLanguage('en');
	return context;
}

afterEach(() => {
	document.body.replaceChildren();
	localStorage.clear();
});

describe('directSaveFromQR with real state write queue', () => {
	it('queues POST /api/secrets with current sessionGeneration and clears busy state on completion', async () => {
		const api = createHarness({ includeState: true });

		api.processScannedQRCode(URI);
		await vi.waitFor(() => expect(api.hideQRScanner).toHaveBeenCalledOnce());
		await api.__testState.getSaveQueue();

		expect(api.authenticatedFetch).toHaveBeenCalledOnce();
		expect(api.authenticatedFetch).toHaveBeenCalledWith(
			'/api/secrets',
			expect.objectContaining({
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
			}),
		);
		expect(JSON.parse(api.authenticatedFetch.mock.calls[0][1].body)).toMatchObject({
			name: 'Example',
			account: 'alice',
			secret: 'JBSWY3DPEHPK3PXP',
			type: 'TOTP',
			digits: 6,
			period: 30,
			algorithm: 'SHA1',
			counter: 0,
		});
		expect(api.loadSecrets).toHaveBeenCalledOnce();
		expect(api.showCenterToast).toHaveBeenLastCalledWith('✅', api.t('transferKeyAdded') + 'Example');
		expect(api.__testState.getOperationState().busy).toBe(false);
		expect(api.__testState.getOperationState().pendingWrites).toBe(0);
	});

	it('serializes directSaveFromQR behind pending saveQueue work and chains subsequent writes after it', async () => {
		const api = createHarness({ includeState: true });
		const events = [];
		const priorWrite = deferred();
		const qrFetch = deferred();

		api.__testState.queueWrite('edit', 'existing-1', api.__testState.getSessionGeneration(), async () => {
			events.push('prior:start');
			await priorWrite.promise;
			events.push('prior:end');
		});

		api.authenticatedFetch = vi.fn(async () => {
			events.push('qr:fetch-start');
			await qrFetch.promise;
			events.push('qr:fetch-end');
			return {
				ok: true,
				status: 201,
				json: async () => ({ success: true, data: { id: 'secret-2' } }),
				text: async () => '',
			};
		});

		const qrPromise = api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');
		const nextPromise = api.__testState.queueWrite('delete', 'existing-1', api.__testState.getSessionGeneration(), async () => {
			events.push('next:run');
		});

		await Promise.resolve();
		await Promise.resolve();
		expect(api.authenticatedFetch).not.toHaveBeenCalled();

		priorWrite.resolve();
		await vi.waitFor(() => expect(api.authenticatedFetch).toHaveBeenCalledOnce());
		expect(events).toEqual(['prior:start', 'prior:end', 'qr:fetch-start']);

		qrFetch.resolve();
		await Promise.all([qrPromise, nextPromise]);
		expect(events).toEqual(['prior:start', 'prior:end', 'qr:fetch-start', 'qr:fetch-end', 'next:run']);
		expect(api.__testState.getOperationState().busy).toBe(false);
	});

	it('skips sending the request if the session is invalidated while queued', async () => {
		const api = createHarness({ includeState: true });
		const priorWrite = deferred();

		api.__testState.queueWrite('edit', 'existing-1', api.__testState.getSessionGeneration(), () => priorWrite.promise);
		const qrPromise = api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');

		api.__testState.invalidateSession({ blocked: true });
		priorWrite.resolve();

		const result = await qrPromise;
		expect(result).toEqual({ status: 'session-invalidated' });
		expect(api.authenticatedFetch).not.toHaveBeenCalled();
		expect(api.showCenterToast).not.toHaveBeenCalled();
		expect(api.loadSecrets).not.toHaveBeenCalled();
	});

	it('discards stale error and rejection outcomes when session changes mid-request', async () => {
		const api = createHarness({ includeState: true });
		const errorText = deferred();
		api.authenticatedFetch = vi.fn(async () => ({
			ok: false,
			status: 500,
			text: () => errorText.promise,
		}));

		const errorPromise = api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');
		await vi.waitFor(() => expect(api.authenticatedFetch).toHaveBeenCalledOnce());
		api.showCenterToast.mockClear();

		api.__testState.invalidateSession({ blocked: false });
		errorText.resolve('server error');
		expect(await errorPromise).toEqual({ status: 'session-invalidated' });
		expect(api.showCenterToast).not.toHaveBeenCalled();

		const failedFetch = deferred();
		api.authenticatedFetch = vi.fn(() => failedFetch.promise);
		const catchPromise = api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');
		await vi.waitFor(() => expect(api.authenticatedFetch).toHaveBeenCalledOnce());
		api.showCenterToast.mockClear();

		api.__testState.invalidateSession({ blocked: false });
		failedFetch.reject(new Error('network down'));
		expect(await catchPromise).toEqual({ status: 'session-invalidated' });
		expect(api.showCenterToast).not.toHaveBeenCalled();
	});

	it('hides scanner and passes current sessionGeneration to handleUnauthorized on 401/403', async () => {
		const api = createHarness({ includeState: true });
		api.__testState.invalidateSession({ blocked: false });
		const activeGeneration = api.__testState.getSessionGeneration();
		expect(activeGeneration).toBe(1);

		api.authenticatedFetch = vi.fn(async () => ({
			ok: false,
			status: 401,
			json: async () => ({ error: 'Unauthorized' }),
			text: async () => '{"error":"Unauthorized"}',
		}));

		const result = await api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');
		expect(result).toEqual({ status: 'session-invalidated' });
		expect(api.hideQRScanner).toHaveBeenCalledOnce();
		expect(api.handleUnauthorized).toHaveBeenCalledWith(activeGeneration);
		expect(api.loadSecrets).not.toHaveBeenCalled();
	});

	it('shows duplicate toast on 409 conflict', async () => {
		const api = createHarness({ includeState: true });
		api.authenticatedFetch = vi.fn(async () => ({
			ok: false,
			status: 409,
			text: async () => JSON.stringify({ error: 'Duplicate' }),
		}));

		await api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');
		expect(api.showCenterToast).toHaveBeenLastCalledWith('❌', api.t('transferDuplicate', { name: 'Example' }));
		expect(api.hideQRScanner).not.toHaveBeenCalled();
	});

	it('does not overwrite saveQueue or fetch when the session is already blocked', async () => {
		const api = createHarness({ includeState: true });
		const existingQueue = Promise.resolve('sentinel');
		api.__testState.setSaveQueue(existingQueue);
		api.__testState.invalidateSession({ blocked: true });

		const result = await api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');
		expect(result).toEqual({ status: 'session-invalidated' });
		expect(api.authenticatedFetch).not.toHaveBeenCalled();
		expect(api.__testState.getSaveQueue()).toBe(existingQueue);
	});

	it('falls back cleanly without state.js and calls handleUnauthorized without null sessionGeneration', async () => {
		const api = createHarness({ includeState: false });
		api.authenticatedFetch = vi.fn(async () => ({
			ok: false,
			status: 401,
			text: async () => '',
		}));

		await api.directSaveFromQR('Example', 'alice', 'JBSWY3DPEHPK3PXP');
		expect(api.hideQRScanner).toHaveBeenCalledOnce();
		expect(api.handleUnauthorized).toHaveBeenCalledOnce();
		expect(api.handleUnauthorized).toHaveBeenCalledWith();
	});
});
