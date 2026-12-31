// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeFixture } from '../helpers/theme-runtime.js';
import { createServiceWorker } from '../../src/ui/serviceworker.js';

describe('Web UI Agent Bridge, onlineSessionVerified gate & SW contracts', () => {
	it('bypasses /mcp in Service Worker and normalizes /?q= shell cache keys', async () => {
		const swText = await createServiceWorker({ SW_VERSION: 'test-agent' }).text();
		expect(swText).toContain("url.pathname === '/mcp'");
		expect(swText).toContain('normalizeShellCacheUrl');
		expect(swText).toContain("parsed.searchParams.delete('q')");
		expect(swText).toContain("parsed.searchParams.delete('search')");
	});

	it('gates window.__2FA_AGENT__ and card data-otp-* strictly on onlineSessionVerified and registers WebMCP idempotently', async () => {
		const registeredTools = [];
		const modelContext = {
			registerTool: vi.fn((tool) => registeredTools.push(tool)),
		};
		const fetchMock = vi.fn(async (input) => {
			const url = typeof input === 'string' ? input : input.url;
			if (url.includes('/api/time')) {
				return new Response(JSON.stringify({ serverTimeMs: Date.now() }), { status: 200 });
			}
			if (url.includes('/api/secrets')) {
				return new Response(
					JSON.stringify([
						{
							id: 'acc-1',
							name: 'DLC',
							account: '203054',
							secret: 'JBSWY3DPEHPK3PXP',
							type: 'TOTP',
							digits: 6,
							period: 30,
							algorithm: 'SHA1',
						},
						{
							id: 'acc-2',
							name: 'CorpVPN',
							account: 'ops',
							secret: 'GEZDGNBVGY3TQOJQ',
							type: 'HOTP',
							digits: 6,
							counter: 2,
							algorithm: 'SHA1',
						},
					]),
					{ status: 200, headers: { 'Content-Type': 'application/json' } },
				);
			}
			if (url.includes('/api/settings')) {
				return new Response(JSON.stringify({ language: 'zh-CN' }), { status: 200 });
			}
			return new Response('{}', { status: 200 });
		});

		const fixture = await createRuntimeFixture({
			full: true,
			fetch: fetchMock,
			setupWindow(pageWindow) {
				pageWindow.history.replaceState(null, '', '/?q=DLC');
				Object.defineProperty(pageWindow.navigator, 'modelContext', { value: modelContext, configurable: true });
			},
			extraSource: '\nwindow.__agentTest = { registerWebMcpTools, markOnlineSessionVerified, authenticatedFetch };',
		});

		try {
			const pageWindow = fixture.window;
			const pageDocument = fixture.document;
			expect(pageWindow.__2FA_AGENT__).toBeDefined();
			expect(Object.isFrozen(pageWindow.__2FA_AGENT__)).toBe(true);
			expect(Object.prototype.propertyIsEnumerable.call(pageWindow, '__2FA_AGENT__')).toBe(false);
			// Before online GET /api/secrets 200, bridge MUST refuse access and WebMCP is not yet registered
			expect(pageWindow.__2FA_AGENT__.getStatus().onlineSessionVerified).toBe(false);
			expect(pageWindow.__2FA_AGENT__.listAccounts()).toMatchObject({ ok: false, error: { code: 'SESSION_NOT_VERIFIED' } });
			expect(registeredTools).toHaveLength(0);

			// Boot page -> applies ?q=DLC and loads secrets online
			fixture.initializeThemeApplication();
			await vi.waitFor(
				() => {
					expect(pageWindow.__2FA_AGENT__.getStatus().onlineSessionVerified).toBe(true);
					const card = pageDocument.querySelector('.secret-card[data-account-id="acc-1"]');
					expect(card?.getAttribute('data-otp-code')).toMatch(/^\d{6}$/);
				},
				{ timeout: 5000 },
			);

			// WebMCP registered once idempotently once online session is verified
			expect(registeredTools.map((tool) => tool.name)).toEqual(['list_2fa_accounts', 'get_2fa_otp']);
			pageWindow.__agentTest.registerWebMcpTools();
			expect(registeredTools).toHaveLength(2);

			expect(pageDocument.getElementById('searchInput').value).toBe('DLC');

			const listed = pageWindow.__2FA_AGENT__.listAccounts();
			expect(listed.ok).toBe(true);
			expect(listed.accounts).toHaveLength(2);
			expect(listed.accounts[0]).not.toHaveProperty('secret');
			expect(listed.accounts[0]).not.toHaveProperty('code');

			// getOtp requires filter and rejects HOTP
			expect(await pageWindow.__2FA_AGENT__.getOtp({})).toMatchObject({ ok: false, error: { code: 'FILTER_REQUIRED' } });
			expect(await pageWindow.__2FA_AGENT__.getOtp({ id: 'acc-2', minRemaining: 0 })).toMatchObject({
				ok: false,
				error: { code: 'HOTP_NOT_SUPPORTED' },
			});

			const otp = await pageWindow.__2FA_AGENT__.getOtp({ service: 'DLC', account: '203054', minRemaining: 0, includeNext: true });
			expect(otp, JSON.stringify(otp)).toMatchObject({ ok: true });
			expect(otp.code).toMatch(/^\d{6}$/);
			expect(otp.nextCode).toMatch(/^\d{6}$/);

			// Card DOM exposes clean machine-readable attributes while verified
			const card = pageDocument.querySelector('.secret-card[data-account-id="acc-1"]');
			expect(card).not.toBeNull();
			expect(card.getAttribute('data-service-name')).toBe('DLC');
			expect(card.getAttribute('data-account-name')).toBe('203054');
			expect(card.getAttribute('data-otp-code')).toMatch(/^\d{6}$/);
			expect(card.getAttribute('data-otp-next-code')).toMatch(/^\d{6}$/);

			// Dropping offline immediately clears onlineSessionVerified and strips data-otp-* attributes
			pageWindow.dispatchEvent(new pageWindow.Event('offline'));
			expect(pageWindow.__2FA_AGENT__.getStatus().onlineSessionVerified).toBe(false);
			expect(card.getAttribute('data-otp-code')).toBeNull();
			expect(card.getAttribute('data-otp-next-code')).toBeNull();
			expect(pageWindow.__2FA_AGENT__.listAccounts()).toMatchObject({ ok: false, error: { code: 'SESSION_NOT_VERIFIED' } });

			// Re-verify online, then receive 401 from authenticatedFetch -> MUST immediately clear onlineSessionVerified
			fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 401 }));
			pageWindow.__agentTest.markOnlineSessionVerified();
			expect(pageWindow.__2FA_AGENT__.getStatus().onlineSessionVerified).toBe(true);
			await pageWindow.__agentTest.authenticatedFetch('/api/settings');
			expect(pageWindow.__2FA_AGENT__.getStatus().onlineSessionVerified).toBe(false);
			expect(card.getAttribute('data-otp-code')).toBeNull();
		} finally {
			await fixture.dispose();
		}
	});
});
