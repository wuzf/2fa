import { t } from '../shared/i18n.js';
import { MESSAGE, isPlainObject } from '../shared/protocol.js';
import {
	AUTOFILL_SITE_SCOPE,
	normalizeInstanceOrigin,
	normalizeTargetOrigin,
	originToPermissionPattern,
	targetOriginToPermissionPattern,
} from '../shared/origin.js';
import { validateAgentTokenFormat } from '../shared/token-vault.js';

const MAX_AUTOFILL_ORIGINS = 20;
const PAIRING_CODE_PREFIX = '2fa_pair_';

function decodeBase64Url(encoded) {
	if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(encoded)) {
		return null;
	}
	const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
	try {
		const binary = atob(padded);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return new TextDecoder().decode(bytes);
	} catch {
		return null;
	}
}

export function parseAutoconfigPayload(rawEncoded) {
	const decoded = decodeBase64Url(rawEncoded);
	if (!decoded) {
		return null;
	}
	let parsed;
	try {
		parsed = JSON.parse(decoded);
	} catch {
		return null;
	}
	if (!isPlainObject(parsed) || typeof parsed.instanceOrigin !== 'string' || typeof parsed.pairingCode !== 'string') {
		return null;
	}
	let instanceOrigin;
	try {
		instanceOrigin = normalizeInstanceOrigin(parsed.instanceOrigin);
	} catch {
		return null;
	}
	const pairingCode = parsed.pairingCode.trim();
	if (!pairingCode.startsWith(PAIRING_CODE_PREFIX) || pairingCode.length < 16 || pairingCode.length > 256 || /\s/.test(pairingCode)) {
		return null;
	}
	return { instanceOrigin, pairingCode };
}

export function validateSuggestedAutofillOrigins(rawList, instanceOrigin) {
	if (rawList === undefined || rawList === null) {
		return [];
	}
	if (!Array.isArray(rawList)) {
		return null;
	}
	const normalizedInstance = normalizeInstanceOrigin(instanceOrigin);
	const seen = new Set();
	const result = [];
	for (const entry of rawList) {
		if (typeof entry !== 'string') {
			return null;
		}
		const trimmed = entry.trim();
		if (!trimmed || trimmed.includes('*') || trimmed.includes('?') || trimmed.includes('#')) {
			return null;
		}
		let parsed;
		try {
			parsed = new URL(trimmed);
		} catch {
			return null;
		}
		if (
			!['http:', 'https:'].includes(parsed.protocol) ||
			parsed.username ||
			parsed.password ||
			(parsed.pathname !== '/' && parsed.pathname !== '') ||
			parsed.search ||
			parsed.hash ||
			parsed.origin !== trimmed
		) {
			return null;
		}
		let targetOrigin;
		try {
			targetOrigin = normalizeTargetOrigin(trimmed);
		} catch {
			return null;
		}
		if (targetOrigin === normalizedInstance) {
			return null;
		}
		if (!seen.has(targetOrigin)) {
			seen.add(targetOrigin);
			result.push(targetOrigin);
		}
	}
	if (result.length > MAX_AUTOFILL_ORIGINS) {
		return null;
	}
	return result;
}

export async function exchangePairingCode({ instanceOrigin, pairingCode }) {
	const url = new URL('/api/agent/pairings/exchange', instanceOrigin).href;
	const response = await fetch(url, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		credentials: 'omit',
		redirect: 'error',
		cache: 'no-store',
		body: JSON.stringify({ pairingCode }),
	});
	const data = await response.json().catch(() => null);
	if (!response.ok || !isPlainObject(data) || data.ok !== true) {
		const message = data?.message || data?.error?.message || `HTTP ${response.status}`;
		throw new Error(message);
	}
	let returnedOrigin;
	try {
		returnedOrigin = normalizeInstanceOrigin(data.instanceOrigin);
	} catch {
		throw new Error(t('optionsAutoconfigInvalidResponse'));
	}
	if (returnedOrigin !== instanceOrigin) {
		throw new Error(t('optionsAutoconfigOriginMismatch'));
	}
	const agentToken = validateAgentTokenFormat(data.agentToken);
	if (!agentToken) {
		throw new Error(t('optionsAutoconfigInvalidResponse'));
	}
	const autofillOrigins = validateSuggestedAutofillOrigins(data.autofillOrigins, instanceOrigin);
	if (autofillOrigins === null) {
		throw new Error(t('optionsAutoconfigInvalidResponse'));
	}
	return { instanceOrigin: returnedOrigin, agentToken, autofillOrigins, record: data.record || null };
}

export function initAutoconfigPanel({ document, send, getCurrentOrigin, onPaired }) {
	const raw = window.__TWOFA_AUTOCONFIG_RAW__;
	if (!raw) {
		return null;
	}
	delete window.__TWOFA_AUTOCONFIG_RAW__;

	const main = document.querySelector('main');
	if (!main) {
		return null;
	}

	const panel = document.createElement('section');
	panel.id = 'autoconfig-panel';
	panel.className = 'connection-section autoconfig-panel';
	panel.setAttribute('aria-live', 'polite');
	main.prepend(panel);

	const payload = parseAutoconfigPayload(raw);
	if (!payload) {
		const heading = document.createElement('h2');
		heading.textContent = t('optionsAutoconfigTitle');
		const err = document.createElement('p');
		err.className = 'status';
		err.dataset.tone = 'error';
		err.textContent = t('optionsAutoconfigInvalidPayload');
		panel.append(heading, err);
		return panel;
	}

	const existingOrigin = getCurrentOrigin();
	const switchingInstance = Boolean(existingOrigin && existingOrigin !== payload.instanceOrigin);

	const heading = document.createElement('h2');
	heading.textContent = t('optionsAutoconfigTitle');
	const desc = document.createElement('p');
	desc.className = 'setting-hint';
	desc.textContent = t('optionsAutoconfigDesc', { origin: payload.instanceOrigin });

	const statusEl = document.createElement('p');
	statusEl.id = 'autoconfig-status';
	statusEl.className = 'status';
	statusEl.setAttribute('role', 'status');

	let overwriteCheckbox = null;
	let overwriteWrapper = null;
	if (switchingInstance) {
		overwriteWrapper = document.createElement('label');
		overwriteWrapper.className = 'checkbox-label';
		overwriteCheckbox = document.createElement('input');
		overwriteCheckbox.id = 'autoconfig-overwrite-confirm';
		overwriteCheckbox.type = 'checkbox';
		const labelText = document.createElement('span');
		labelText.textContent = t('optionsAutoconfigOverwriteWarning', {
			current: existingOrigin,
			next: payload.instanceOrigin,
		});
		overwriteWrapper.append(overwriteCheckbox, labelText);
	}

	const buttonRow = document.createElement('div');
	buttonRow.className = 'button-row';
	const confirmBtn = document.createElement('button');
	confirmBtn.id = 'autoconfig-confirm';
	confirmBtn.type = 'button';
	confirmBtn.className = 'primary-button';
	confirmBtn.textContent = t('optionsAutoconfigConfirmBtn');
	confirmBtn.disabled = switchingInstance;

	const cancelBtn = document.createElement('button');
	cancelBtn.id = 'autoconfig-cancel';
	cancelBtn.type = 'button';
	cancelBtn.className = 'secondary-button';
	cancelBtn.textContent = t('optionsCancel');
	cancelBtn.onclick = () => panel.remove();

	if (overwriteCheckbox) {
		overwriteCheckbox.addEventListener('change', () => {
			confirmBtn.disabled = !overwriteCheckbox.checked;
		});
	}

	const suggestionsBox = document.createElement('div');
	suggestionsBox.id = 'autoconfig-sites-box';
	suggestionsBox.hidden = true;

	confirmBtn.addEventListener('click', async () => {
		if (switchingInstance && !overwriteCheckbox?.checked) {
			return;
		}
		confirmBtn.disabled = true;
		statusEl.dataset.tone = 'info';
		statusEl.textContent = t('optionsAutoconfigExchanging');
		try {
			const pattern = originToPermissionPattern(payload.instanceOrigin);
			const granted = await chrome.permissions.request({ origins: [pattern] });
			if (!granted) {
				throw new Error(t('optionsPermissionDenied'));
			}
			const exchanged = await exchangePairingCode(payload);
			await send({
				type: MESSAGE.SAVE_AGENT_TOKEN,
				instanceOrigin: exchanged.instanceOrigin,
				token: exchanged.agentToken,
			});
			await send({
				type: MESSAGE.SAVE_INSTANCE,
				instanceOrigin: exchanged.instanceOrigin,
				connection: { mode: 'token' },
			});
			statusEl.dataset.tone = 'success';
			statusEl.textContent = t('optionsAutoconfigPaired', { origin: exchanged.instanceOrigin });
			await onPaired?.(exchanged.instanceOrigin);

			// Never silently write autofillSites: render explicit opt-in checkboxes instead.
			if (exchanged.autofillOrigins.length > 0) {
				suggestionsBox.replaceChildren();
				suggestionsBox.hidden = false;
				const sitesHeading = document.createElement('h3');
				sitesHeading.textContent = t('optionsAutoconfigSuggestedSites');
				const sitesHint = document.createElement('p');
				sitesHint.className = 'setting-hint';
				sitesHint.textContent = t('optionsAutoconfigSuggestedSitesHint');
				const list = document.createElement('div');
				list.className = 'autoconfig-sites-list';
				for (const siteOrigin of exchanged.autofillOrigins) {
					const row = document.createElement('label');
					row.className = 'checkbox-label';
					const cb = document.createElement('input');
					cb.type = 'checkbox';
					cb.value = siteOrigin;
					cb.checked = false;
					const text = document.createElement('span');
					text.textContent = siteOrigin;
					row.append(cb, text);
					list.append(row);
				}
				const applyBtn = document.createElement('button');
				applyBtn.id = 'autoconfig-apply-sites';
				applyBtn.type = 'button';
				applyBtn.className = 'primary-button';
				applyBtn.textContent = t('optionsAutoconfigApplySitesBtn');
				applyBtn.addEventListener('click', async () => {
					const selected = Array.from(list.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value);
					if (!selected.length) {
						return;
					}
					applyBtn.disabled = true;
					try {
						const patterns = selected.map((origin) => targetOriginToPermissionPattern(origin));
						const siteGranted = await chrome.permissions.request({ origins: patterns });
						if (!siteGranted) {
							throw new Error(t('optionsPermissionDenied'));
						}
						for (const targetOrigin of selected) {
							await send({
								type: MESSAGE.SET_AUTOFILL_SITE,
								instanceOrigin: exchanged.instanceOrigin,
								targetOrigin,
								targetPath: AUTOFILL_SITE_SCOPE,
								pagePath: '/',
								enabled: true,
							});
						}
						statusEl.dataset.tone = 'success';
						statusEl.textContent = t('optionsAutoconfigSitesApplied', { count: selected.length });
					} catch (error) {
						statusEl.dataset.tone = 'error';
						statusEl.textContent = error.message || t('optionsAutoconfigFailed');
						applyBtn.disabled = false;
					}
				});
				suggestionsBox.append(sitesHeading, sitesHint, list, applyBtn);
			}
		} catch (error) {
			statusEl.dataset.tone = 'error';
			statusEl.textContent = error.message || t('optionsAutoconfigFailed');
			confirmBtn.disabled = false;
		}
	});

	buttonRow.append(confirmBtn, cancelBtn);
	panel.append(heading, desc);
	if (overwriteWrapper) {
		panel.append(overwriteWrapper);
	}
	panel.append(buttonRow, statusEl, suggestionsBox);
	return panel;
}
