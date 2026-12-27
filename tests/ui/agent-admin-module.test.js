// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeFixture } from '../helpers/theme-runtime.js';
import { getModuleCode } from '../../src/ui/scripts/index.js';
import { AGENT_EXTENSION_ID } from '../../src/shared/agent-extension.js';

describe('Lazy Settings Agent / API module (/modules/agent.js)', () => {
	it('renders token creation, $TWOFA_AGENT_TOKEN SKILL snippet, copy-only pairing URL (zero clickable chrome-extension:// links), and clears reveals on session loss', async () => {
		const fetchMock = vi.fn(async (input, init = {}) => {
			const url = typeof input === 'string' ? input : input.url;
			if (url.endsWith('/api/agent/tokens') && (!init.method || init.method === 'GET')) {
				return new Response(JSON.stringify({ ok: true, tokens: [] }), { status: 200 });
			}
			if (url.endsWith('/api/agent/tokens') && init.method === 'POST') {
				return new Response(
					JSON.stringify({
						ok: true,
						token: '2fa_at_testplain1234567890abcdef',
						record: { id: 'tok-1', name: 'Local Agent', tokenPrefix: '2fa_at_test...cdef', allowedAccountIds: null, allowHotpAdvance: false },
					}),
					{ status: 201 },
				);
			}
			if (url.endsWith('/api/agent/pairings') && init.method === 'POST') {
				return new Response(
					JSON.stringify({
						ok: true,
						pairingCode: '2fa_pair_onetime1234567890abcdef',
						instanceOrigin: 'https://vault.test',
						expiresAt: new Date(Date.now() + 120000).toISOString(),
					}),
					{ status: 201 },
				);
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		});

		const fixture = await createRuntimeFixture({
			full: true,
			fetch: fetchMock,
			extraSource: '\nwindow.__agentTest = { clearOnlineSessionVerified };',
		});

		try {
			// Verify standalone lazy module code compiles & exports expected functions
			const moduleCode = getModuleCode('agent');
			expect(moduleCode).toContain('initAgentSettingsPanel');
			expect(moduleCode).toContain('$TWOFA_AGENT_TOKEN');
			expect(moduleCode).toContain('X-Confirm-Revoke-All');
			expect(moduleCode).toContain('revoke-all-agent-tokens');

			await fixture.window.initAgentSettingsPanel();

			// Create token -> reveals plaintext once
			fixture.document.getElementById('agentTokenName').value = 'Local Agent';
			fixture.document.getElementById('agentTokenSubmitBtn').click();
			const tokenBox = fixture.document.getElementById('agentTokenRevealBox');
			await vi.waitFor(() => {
				expect(tokenBox.hidden).toBe(false);
			});
			expect(tokenBox.querySelector('input').value).toBe('2fa_at_testplain1234567890abcdef');

			// Generate pairing -> copy-only input, ZERO clickable <a href="chrome-extension://...">
			const pairingBtn = fixture.document.querySelector('#agentPairingSection button.btn-primary');
			expect(pairingBtn).not.toBeNull();
			pairingBtn.click();
			const pairingBox = fixture.document.getElementById('agentPairingRevealBox');
			await vi.waitFor(() => {
				expect(pairingBox.hidden).toBe(false);
			});
			expect(pairingBox.querySelectorAll('a')).toHaveLength(0);
			const inputs = [...pairingBox.querySelectorAll('input')].map((el) => el.value);
			expect(inputs.some((val) => val.startsWith(`chrome-extension://${AGENT_EXTENSION_ID}/options.html#autoconfig=`))).toBe(true);

			// Session loss immediately wipes one-time plaintext reveal boxes
			fixture.window.__agentTest.clearOnlineSessionVerified('test-logout');
			expect(tokenBox.hidden).toBe(true);
			expect(tokenBox.children).toHaveLength(0);
			expect(pairingBox.hidden).toBe(true);
			expect(pairingBox.children).toHaveLength(0);

			// Editing an existing token defaults expiry to 'keep' and omits expiresAt from PUT body
			const putBodies = [];
			fetchMock.mockImplementation(async (input, init = {}) => {
				const url = typeof input === 'string' ? input : input.url;
				if (url.endsWith('/api/agent/tokens') && (!init.method || init.method === 'GET')) {
					return new Response(
						JSON.stringify({
							ok: true,
							tokens: [
								{
									id: 'tok-keep',
									name: 'KeepExpiry',
									tokenPrefix: '2fa_at_keep...1234',
									allowedAccountIds: null,
									allowHotpAdvance: false,
									expiresAt: new Date(Date.now() + 86400000).toISOString(),
									expired: false,
								},
							],
						}),
						{ status: 200 },
					);
				}
				if (url.endsWith('/api/agent/tokens/tok-keep') && init.method === 'PUT') {
					putBodies.push(JSON.parse(init.body));
					return new Response(JSON.stringify({ ok: true, record: { id: 'tok-keep', name: 'Renamed' } }), { status: 200 });
				}
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			});
			await fixture.window.initAgentSettingsPanel();
			const editBtn = fixture.document.querySelector('#agentTokenList button.btn-secondary');
			expect(editBtn).not.toBeNull();
			editBtn.click();
			expect(fixture.document.getElementById('agentTokenExpiry').value).toBe('keep');
			fixture.document.getElementById('agentTokenName').value = 'Renamed';
			fixture.document.getElementById('agentTokenSubmitBtn').click();
			await vi.waitFor(() => {
				expect(putBodies).toHaveLength(1);
			});
			expect(putBodies[0]).not.toHaveProperty('expiresAt');

			// Re-rendering panel while editing (e.g. tab switch or language change) MUST clear editingId so Create sends POST, never PUT
			const requests = [];
			fetchMock.mockImplementation(async (input, init = {}) => {
				const url = typeof input === 'string' ? input : input.url;
				requests.push({ method: init.method || 'GET', url });
				if (url.endsWith('/api/agent/tokens') && (!init.method || init.method === 'GET')) {
					return new Response(
						JSON.stringify({
							ok: true,
							tokens: [
								{
									id: 'tok-keep',
									name: 'KeepExpiry',
									tokenPrefix: '2fa_at_keep...1234',
									allowedAccountIds: ['acc-1'],
									allowHotpAdvance: false,
									expiresAt: new Date(Date.now() + 86400000).toISOString(),
									expired: false,
								},
							],
						}),
						{ status: 200 },
					);
				}
				return new Response(JSON.stringify({ ok: true, token: '2fa_at_fresh1234567890abcdef', record: { id: 'tok-new' } }), { status: 201 });
			});
			await fixture.window.initAgentSettingsPanel();
			fixture.document.querySelector('#agentTokenList button.btn-secondary').click();
			// Re-render panel (simulating tab switch / language switch)
			await fixture.window.initAgentSettingsPanel();
			requests.length = 0;
			fixture.document.getElementById('agentTokenName').value = 'FreshCreate';
			fixture.document.getElementById('agentTokenSubmitBtn').click();
			await vi.waitFor(() => {
				expect(requests.some((r) => r.method === 'POST' && r.url.endsWith('/api/agent/tokens'))).toBe(true);
			});
			expect(requests.some((r) => r.method === 'PUT')).toBe(false);
		} finally {
			await fixture.dispose();
		}
	});
});
