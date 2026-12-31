// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	clearControlledTasks,
	controlledFillAccount,
	extractInitiatorIdentity,
	startControlledFlow,
} from '../../extension/src/background/controlled-workflow.js';
import { initAutoconfigPanel, parseAutoconfigPayload, validateSuggestedAutofillOrigins } from '../../extension/src/options/autoconfig.js';

const INSTANCE = 'https://2fa.example.com';
const EXT_ID = 'gbgloaomknccnjhkmbbefclamigochmk';
const INITIATOR_NONCE = 'a'.repeat(32);

describe('Controlled fill identity binding, email-scope hard rejection & #autoconfig explicit confirm', () => {
	let localStore;
	let mockTab;
	let mockPingIdentity;

	beforeEach(() => {
		clearControlledTasks();
		localStore = {
			settings: { instanceOrigin: INSTANCE },
			instanceConnections: { [INSTANCE]: { mode: 'token' } },
			autofillSites: [{ instanceOrigin: INSTANCE, targetOrigin: 'https://accounts.google.com', targetPath: '*', pagePath: '/' }],
			bindings: [{ instanceOrigin: INSTANCE, targetOrigin: 'https://accounts.google.com', accountId: 'google-1' }],
		};
		mockTab = {
			id: 42,
			url: 'https://accounts.google.com/v3/signin/challenge/totp',
			incognito: false,
			discarded: false,
			frozen: false,
		};
		mockPingIdentity = {
			ok: true,
			origin: 'https://accounts.google.com',
			targetPath: '/v3/signin/challenge/totp',
			loginContext: null,
		};

		vi.stubGlobal('chrome', {
			runtime: {
				id: EXT_ID,
				getURL: (path = '') => `chrome-extension://${EXT_ID}/${path}`,
			},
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
			permissions: {
				contains: vi.fn(async () => true),
				request: vi.fn(async () => true),
			},
			tabs: {
				get: vi.fn(async () => mockTab),
				sendMessage: vi.fn(async (_tabId, message) => {
					if (message.type === 'TARGET_PING') {
						return mockPingIdentity;
					}
					return { ok: true, status: 'ready' };
				}),
			},
			scripting: {
				executeScript: vi.fn(async () => [{ documentId: 'doc-target-1' }]),
			},
			i18n: { getUILanguage: () => 'en' },
		});
	});

	afterEach(() => {
		clearControlledTasks();
		vi.unstubAllGlobals();
	});

	it('enforces trusted popup initiator identity and rejects missing documentId on Chromium', () => {
		const validSender = {
			id: EXT_ID,
			url: `chrome-extension://${EXT_ID}/popup.html?q=Google&tabId=42&autofill=1`,
			frameId: 0,
			documentId: 'doc-popup-1',
			tab: { id: 99 },
		};
		const identity = extractInitiatorIdentity(validSender, INITIATOR_NONCE);
		expect(identity.initiatorDocumentId).toBe('doc-popup-1');

		// Missing documentId on chrome-extension:// MUST be rejected
		expect(() => extractInitiatorIdentity({ ...validSender, documentId: undefined }, INITIATOR_NONCE)).toThrow();
		// Wrong page (options.html) or subframe MUST be rejected
		expect(() => extractInitiatorIdentity({ ...validSender, url: `chrome-extension://${EXT_ID}/options.html` }, INITIATOR_NONCE)).toThrow();
		expect(() => extractInitiatorIdentity({ ...validSender, frameId: 1 }, INITIATOR_NONCE)).toThrow();
	});

	it('hard-rejects Google login-email scope fill when loginContext.email is missing even for a bound accountId', async () => {
		const { saveAgentToken, clearAllAgentTokens } = await import('../../extension/src/shared/token-vault.js');
		await import('fake-indexeddb/auto');
		await clearAllAgentTokens();
		await saveAgentToken(INSTANCE, '2fa_at_testtoken1234567890abcdef');

		const googleAccount = { id: 'google-1', name: 'Google', account: 'alice@gmail.com', type: 'TOTP', digits: 6 };
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ ok: true, accounts: [googleAccount] }), { status: 200 })),
		);

		const sender = {
			id: EXT_ID,
			url: `chrome-extension://${EXT_ID}/popup.html?tabId=42&accountId=google-1&autofill=1`,
			frameId: 0,
			documentId: 'doc-popup-1',
			tab: { id: 99 },
		};
		const started = await startControlledFlow({ targetTabId: 42, initiatorNonce: INITIATOR_NONCE }, sender);
		expect(started.canFill).toBe(true);

		// Different popup document MUST be rejected
		await expect(
			controlledFillAccount(
				{ nonce: started.nonce, initiatorNonce: INITIATOR_NONCE, account: googleAccount },
				{ ...sender, documentId: 'doc-popup-other' },
			),
		).rejects.toMatchObject({ code: 'REQUEST_EXPIRED' });

		// Same popup document still MUST be rejected because loginContext.email is missing on accounts.google.com!
		await expect(
			controlledFillAccount({ nonce: started.nonce, initiatorNonce: INITIATOR_NONCE, account: googleAccount }, sender),
		).rejects.toMatchObject({ code: 'ACCOUNT_EMAIL_UNVERIFIABLE' });
	});

	it('validates #autoconfig payload, requires explicit confirmation, and never silently commits autofillOrigins', async () => {
		expect(validateSuggestedAutofillOrigins(['https://2fa.example.com'], INSTANCE)).toBeNull();
		expect(validateSuggestedAutofillOrigins(['https://github.com/login'], INSTANCE)).toBeNull();
		expect(validateSuggestedAutofillOrigins(['https://github.com', 'https://github.com'], INSTANCE)).toEqual(['https://github.com']);

		const payload = btoa(JSON.stringify({ instanceOrigin: INSTANCE, pairingCode: '2fa_pair_valid1234567890abcdef' }))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '');
		expect(parseAutoconfigPayload(payload)).toEqual({
			instanceOrigin: INSTANCE,
			pairingCode: '2fa_pair_valid1234567890abcdef',
		});

		document.body.innerHTML = '<main></main>';
		window.__TWOFA_AUTOCONFIG_RAW__ = payload;
		const sent = [];
		const send = vi.fn(async (msg) => {
			sent.push(msg);
			return { ok: true };
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							ok: true,
							instanceOrigin: INSTANCE,
							agentToken: '2fa_at_exchanged1234567890abcdef',
							autofillOrigins: ['https://github.com'],
						}),
						{ status: 200 },
					),
			),
		);

		const panel = initAutoconfigPanel({
			document,
			send,
			getCurrentOrigin: () => 'https://other.example.com',
			onPaired: vi.fn(),
		});
		expect(panel).not.toBeNull();
		expect(window.__TWOFA_AUTOCONFIG_RAW__).toBeUndefined();

		// Switching instances requires checking overwrite confirmation first
		const confirmBtn = document.getElementById('autoconfig-confirm');
		const overwriteCb = document.getElementById('autoconfig-overwrite-confirm');
		expect(confirmBtn.disabled).toBe(true);
		expect(sent).toHaveLength(0);

		overwriteCb.checked = true;
		overwriteCb.dispatchEvent(new Event('change'));
		expect(confirmBtn.disabled).toBe(false);

		confirmBtn.click();
		await new Promise((resolve) => setTimeout(resolve, 20));

		// Token & instance saved atomically via SAVE_INSTANCE, and SET_AUTOFILL_SITE NOT called silently!
		expect(sent.map((m) => m.type)).toEqual(['SAVE_INSTANCE']);
		expect(sent[0].agentToken).toBe('2fa_at_exchanged1234567890abcdef');

		// Suggested autofill sites default to UNCHECKED; user must explicitly opt in before applying
		const siteCheckboxes = [...document.querySelectorAll('.autoconfig-sites-list input[type="checkbox"]')];
		expect(siteCheckboxes).toHaveLength(1);
		expect(siteCheckboxes[0].checked).toBe(false);
		siteCheckboxes[0].checked = true;

		// Clicking explicit #autoconfig-apply-sites commits selected suggestion
		const applySitesBtn = document.getElementById('autoconfig-apply-sites');
		expect(applySitesBtn).not.toBeNull();
		applySitesBtn.click();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(sent.map((m) => m.type)).toContain('SET_AUTOFILL_SITE');
	});
});
