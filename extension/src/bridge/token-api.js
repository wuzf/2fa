import { getAgentToken } from '../shared/token-vault.js';
import { getLanguage } from '../shared/i18n.js';
import { isPlainObject, sanitizeAccountMetadata } from '../shared/protocol.js';
import { ExtensionError } from '../background/errors.js';

function codePatternFor(type) {
	return type === 'STEAM' ? /^[2-9BCDFGHJKMNPQRTVWXY]{5}$/ : /^\d+$/;
}

function extractAgentErrorCode(data) {
	if (!isPlainObject(data)) {
		return '';
	}
	if (typeof data.error === 'string' && data.error) {
		return data.error;
	}
	if (isPlainObject(data.error) && typeof data.error.code === 'string' && data.error.code) {
		return data.error.code;
	}
	if (typeof data.errorCode === 'string' && data.errorCode) {
		return data.errorCode;
	}
	return '';
}

function extractAgentErrorMessage(data, fallbackCode = '') {
	if (!isPlainObject(data)) {
		return fallbackCode;
	}
	if (typeof data.message === 'string' && data.message) {
		return data.message;
	}
	if (isPlainObject(data.error) && typeof data.error.message === 'string' && data.error.message) {
		return data.error.message;
	}
	return fallbackCode;
}

async function fetchAgentJson(url, { token, method = 'GET', body, signal }) {
	const headers = {
		Authorization: `Bearer ${token}`,
		Accept: 'application/json',
		'X-Language': getLanguage(),
	};
	const init = {
		method,
		headers,
		credentials: 'omit',
		redirect: 'error',
		cache: 'no-store',
		signal,
	};
	if (body !== undefined) {
		headers['Content-Type'] = 'application/json';
		init.body = JSON.stringify(body);
	}
	let response;
	try {
		response = await fetch(url, init);
	} catch {
		if (signal?.aborted) {
			throw new ExtensionError('REQUEST_EXPIRED');
		}
		throw new ExtensionError('SOURCE_UNAVAILABLE');
	}
	if (response.status === 401) {
		throw new ExtensionError('AUTH_REQUIRED');
	}
	if (response.status === 429) {
		throw new ExtensionError('RATE_LIMITED');
	}
	if (response.status >= 500) {
		throw new ExtensionError('SOURCE_UNAVAILABLE');
	}
	let data;
	try {
		data = await response.json();
	} catch {
		if (response.status === 403) {
			throw new ExtensionError('SOURCE_UNAVAILABLE');
		}
		throw new ExtensionError('INVALID_RESPONSE');
	}
	if (!isPlainObject(data)) {
		if (response.status === 403) {
			throw new ExtensionError('SOURCE_UNAVAILABLE');
		}
		throw new ExtensionError('INVALID_RESPONSE');
	}
	if (response.status === 403) {
		const code = extractAgentErrorCode(data);
		if (code) {
			throw new ExtensionError('AUTH_REQUIRED');
		}
		throw new ExtensionError('SOURCE_UNAVAILABLE');
	}
	if (!response.ok || data.ok === false) {
		const code = extractAgentErrorCode(data);
		if (['AUTH_REQUIRED', 'INVALID_TOKEN', 'TOKEN_EXPIRED', 'UNAUTHORIZED', 'FORBIDDEN'].includes(code)) {
			throw new ExtensionError('AUTH_REQUIRED');
		}
		if (code === 'RATE_LIMITED') {
			throw new ExtensionError('RATE_LIMITED');
		}
		if (['ACCOUNT_NOT_FOUND', 'ACCOUNT_CHANGED_DURING_WAIT', 'NO_MATCH', 'NOT_FOUND'].includes(code)) {
			throw new ExtensionError('ACCOUNT_NOT_FOUND');
		}
		throw new ExtensionError('SOURCE_UNAVAILABLE');
	}
	return data;
}

function mapTokenAccountRecord(raw) {
	if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id) {
		return { usable: null, unavailable: null };
	}
	const type = String(raw.type || 'TOTP').toUpperCase();
	const digits = Number(raw.digits) || (type === 'STEAM' ? 5 : 6);
	const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name : '';
	const account = typeof raw.account === 'string' ? raw.account : '';
	if (!name || !['TOTP', 'STEAM'].includes(type)) {
		return {
			usable: null,
			unavailable: {
				id: raw.id,
				name: name || raw.id,
				account,
				type,
			},
		};
	}
	const sanitized = sanitizeAccountMetadata({
		id: raw.id,
		name,
		account,
		type,
		digits,
	});
	if (!sanitized) {
		return {
			usable: null,
			unavailable: { id: raw.id, name: name || raw.id, account, type },
		};
	}
	return { usable: sanitized, unavailable: null };
}

function buildDualTimestampCode(raw, account, { tSendWall, tRecvWall, tSendMono, tRecvMono }, includeNext) {
	if (!isPlainObject(raw)) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	if (raw.account && raw.account.id !== undefined && String(raw.account.id) !== String(account.id)) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	const digits = account.digits;
	const rawPeriod = raw.period !== undefined ? raw.period : raw.account?.period;
	const period = Number(rawPeriod);
	const remainingMs = Number(raw.remainingMs);
	const pattern = codePatternFor(account.type);
	if (
		typeof raw.code !== 'string' ||
		raw.code.length !== digits ||
		!pattern.test(raw.code) ||
		!Number.isInteger(period) ||
		period <= 0 ||
		!Number.isFinite(remainingMs) ||
		remainingMs < 0 ||
		remainingMs > period * 1000
	) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	if (includeNext) {
		if (typeof raw.nextCode !== 'string' || raw.nextCode.length !== digits || !pattern.test(raw.nextCode)) {
			throw new ExtensionError('INVALID_RESPONSE');
		}
	}
	const rttMs = Math.max(0, tRecvMono - tSendMono);
	// Conservative dual-timestamp bounds:
	// - currentExpiresAt: earliest wall-clock time current code may expire (anchoredSendWall + remainingMs)
	// - nextStartsAt: latest wall-clock time next code becomes active (tRecvWall + remainingMs)
	// - nextExpiresAt: earliest wall-clock time next code may expire (currentExpiresAt + period*1000)
	// Keep generatedAt = tSendWall so sub-millisecond Math.round/ceil(rttMs) never dips 1ms below startedWallTime.
	const anchoredSendWall = Math.min(tSendWall, tRecvWall - Math.ceil(rttMs));
	const currentExpiresAt = anchoredSendWall + remainingMs;
	const nextStartsAt = tRecvWall + remainingMs;
	const nextExpiresAt = currentExpiresAt + period * 1000;
	if (currentExpiresAt - tRecvWall < 1000) {
		throw new ExtensionError('CODE_EXPIRED');
	}
	if (includeNext && nextExpiresAt <= nextStartsAt) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	return {
		code: raw.code,
		digits,
		period,
		remainingMs,
		generatedAt: tSendWall,
		expiresAt: currentExpiresAt,
		dualTimestamp: true,
		...(includeNext
			? {
					nextCode: raw.nextCode,
					nextStartsAt,
					nextExpiresAt,
				}
			: {}),
	};
}

export async function listTokenAccounts({ instanceOrigin, signal }) {
	const token = await getAgentToken(instanceOrigin);
	if (!token) {
		throw new ExtensionError('AUTH_REQUIRED');
	}
	const url = new URL('/api/agent/accounts', instanceOrigin).href;
	const data = await fetchAgentJson(url, { token, signal });
	if (!Array.isArray(data.accounts)) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	const accounts = [];
	const unavailableAccounts = [];
	for (const raw of data.accounts) {
		const mapped = mapTokenAccountRecord(raw);
		if (mapped.usable) {
			accounts.push(mapped.usable);
		} else if (mapped.unavailable) {
			unavailableAccounts.push(mapped.unavailable);
		}
	}
	return { accounts, unavailableAccounts };
}

export async function generateTokenCode({ instanceOrigin, id, metadata, includeNext = false, signal }) {
	const token = await getAgentToken(instanceOrigin);
	if (!token) {
		throw new ExtensionError('AUTH_REQUIRED');
	}
	const url = new URL('/api/agent/otp', instanceOrigin);
	url.searchParams.set('id', String(id));
	url.searchParams.set('minRemaining', '0');
	if (includeNext) {
		url.searchParams.set('includeNext', 'true');
	}
	const tSendWall = Date.now();
	const tSendMono = performance.now();
	const data = await fetchAgentJson(url.href, { token, signal });
	const tRecvWall = Date.now();
	const tRecvMono = performance.now();
	return buildDualTimestampCode(data, metadata, { tSendWall, tRecvWall, tSendMono, tRecvMono }, includeNext);
}

export async function generateTokenCodes({ instanceOrigin, accounts, includeNext = false, signal }) {
	const token = await getAgentToken(instanceOrigin);
	if (!token) {
		throw new ExtensionError('AUTH_REQUIRED');
	}
	if (!Array.isArray(accounts) || accounts.length === 0 || accounts.length > 32) {
		throw new ExtensionError('INVALID_REQUEST');
	}
	const url = new URL('/api/agent/otp', instanceOrigin).href;
	const tSendWall = Date.now();
	const tSendMono = performance.now();
	const data = await fetchAgentJson(url, {
		token,
		method: 'POST',
		body: {
			ids: accounts.map((account) => account.id),
			minRemaining: 0,
			includeNext,
		},
		signal,
	});
	const tRecvWall = Date.now();
	const tRecvMono = performance.now();
	if (!Array.isArray(data.items) || data.items.length !== accounts.length) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	return data.items.map((item, index) => {
		const account = accounts[index];
		if (!isPlainObject(item) || String(item.id) !== account.id) {
			throw new ExtensionError('INVALID_RESPONSE');
		}
		if (item.ok === false || item.error || item.errorCode) {
			const rawCode = extractAgentErrorCode(item);
			const code = ['ACCOUNT_NOT_FOUND', 'ACCOUNT_CHANGED_DURING_WAIT', 'NO_MATCH', 'NOT_FOUND'].includes(rawCode)
				? 'ACCOUNT_NOT_FOUND'
				: ['AUTH_REQUIRED', 'INVALID_TOKEN', 'TOKEN_EXPIRED', 'UNAUTHORIZED', 'FORBIDDEN'].includes(rawCode)
					? 'AUTH_REQUIRED'
					: rawCode === 'RATE_LIMITED'
						? 'RATE_LIMITED'
						: rawCode === 'CODE_EXPIRED'
							? 'CODE_EXPIRED'
							: 'SOURCE_UNAVAILABLE';
			return { id: account.id, error: { code, message: extractAgentErrorMessage(item, code) } };
		}
		try {
			return {
				id: account.id,
				...buildDualTimestampCode(item, account, { tSendWall, tRecvWall, tSendMono, tRecvMono }, includeNext),
			};
		} catch (error) {
			if (error?.code === 'CODE_EXPIRED') {
				return { id: account.id, error: { code: error.code, message: error.message, messageKey: error.messageKey } };
			}
			throw error;
		}
	});
}
