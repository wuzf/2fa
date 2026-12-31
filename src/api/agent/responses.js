/**
 * Agent REST & MCP dedicated response helpers, origin/accept validators, and bounded JSON reader.
 * Strictly separates Bearer-only / MCP responses from admin Cookie CORS headers.
 */

import { getLanguageHeaders, localizeResponseData } from '../../utils/i18n.js';
import { isExactSameOrigin } from '../../utils/security.js';
import { AGENT_TOKEN_PREFIX } from '../../utils/auth.js';

export const AGENT_MAX_BODY_BYTES = 16 * 1024;
export const AGENT_MAX_AUTOFILL_ORIGINS = 20;

function mergeVary(existingVary, extraVary) {
	const tokens = [existingVary, extraVary]
		.filter(Boolean)
		.join(',')
		.split(',')
		.map((part) => part.trim())
		.filter(Boolean);
	const unique = [...new Set(tokens)];
	return unique.includes('*') ? '*' : unique.join(', ');
}

/**
 * Bearer-only Agent REST JSON response (no Cookie, no Access-Control-Allow-Credentials, Cache-Control: no-store).
 */
export function createAgentJsonResponse(data, status = 200, request = null, additionalHeaders = {}) {
	const languageHeaders = request ? getLanguageHeaders(request) : null;
	const headers = {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		'Access-Control-Allow-Origin': '*',
		'X-Content-Type-Options': 'nosniff',
		'X-Frame-Options': 'DENY',
		...additionalHeaders,
	};
	delete headers['Access-Control-Allow-Credentials'];
	delete headers['Set-Cookie'];

	if (languageHeaders) {
		headers['Content-Language'] = languageHeaders['Content-Language'];
		headers.Vary = mergeVary(headers.Vary, languageHeaders.Vary);
	}

	const payload = request ? localizeResponseData(data, request) : data;
	return new Response(JSON.stringify(payload), { status, headers });
}

export function createAgentErrorResponse(title, message, status = 400, request = null, details = null, additionalHeaders = {}) {
	const body = {
		ok: false,
		error: title,
		message,
		...(details ? { details } : {}),
		timestamp: new Date().toISOString(),
	};
	return createAgentJsonResponse(body, status, request, additionalHeaders);
}

/**
 * High-privilege Agent REST JSON response (no wildcard CORS, no Cookie, no credentials, Cache-Control: no-store).
 * Works seamlessly for CLI / MCP / MV3 extensions without an Origin header, and only reflects Origin on exact same-origin.
 */
export function createStrictAgentJsonResponse(data, status = 200, request = null, additionalHeaders = {}) {
	const headers = {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
		'X-Frame-Options': 'DENY',
		...additionalHeaders,
	};
	delete headers['Access-Control-Allow-Origin'];
	delete headers['Access-Control-Allow-Credentials'];
	delete headers['Set-Cookie'];

	if (request) {
		const origin = request.headers.get('Origin');
		if (origin !== null && isExactSameOrigin(origin, request)) {
			headers['Access-Control-Allow-Origin'] = origin;
			headers.Vary = mergeVary(headers.Vary, 'Origin');
		}
		const languageHeaders = getLanguageHeaders(request);
		headers['Content-Language'] = languageHeaders['Content-Language'];
		headers.Vary = mergeVary(headers.Vary, languageHeaders.Vary);
	}

	const payload = request ? localizeResponseData(data, request) : data;
	return new Response(JSON.stringify(payload), { status, headers });
}

export function createStrictAgentErrorResponse(title, message, status = 400, request = null, details = null, additionalHeaders = {}) {
	const body = {
		ok: false,
		error: title,
		message,
		...(details ? { details } : {}),
		timestamp: new Date().toISOString(),
	};
	return createStrictAgentJsonResponse(body, status, request, additionalHeaders);
}

/**
 * MCP 2025-03-26 Streamable HTTP response helper.
 * Never sends Access-Control-Allow-Origin: *, never sends credentials or Set-Cookie, always Cache-Control: no-store.
 */
export function createMcpResponse(body, status = 200, request = null, additionalHeaders = {}) {
	const headers = {
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
		'X-Frame-Options': 'DENY',
		...additionalHeaders,
	};
	delete headers['Access-Control-Allow-Credentials'];
	delete headers['Set-Cookie'];

	if (request) {
		const origin = request.headers.get('Origin');
		if (origin !== null && isExactSameOrigin(origin, request)) {
			headers['Access-Control-Allow-Origin'] = origin;
			headers.Vary = mergeVary(headers.Vary, 'Origin');
		}
		const languageHeaders = getLanguageHeaders(request);
		headers['Content-Language'] = languageHeaders['Content-Language'];
		headers.Vary = mergeVary(headers.Vary, languageHeaders.Vary);
	}

	if (body === null || body === undefined) {
		return new Response(null, { status, headers });
	}
	headers['Content-Type'] = 'application/json; charset=utf-8';
	return new Response(JSON.stringify(body), { status, headers });
}

/**
 * Extract Agent Bearer token strictly from Authorization header (ignores Cookies).
 * @param {Request} request
 * @returns {string|null}
 */
export function extractAgentBearerToken(request) {
	const authHeader = request?.headers?.get?.('Authorization');
	if (typeof authHeader !== 'string') {
		return null;
	}
	const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
	if (!match) {
		return null;
	}
	const token = match[1];
	if (!token.startsWith(AGENT_TOKEN_PREFIX) || token.includes('.') || token.length < AGENT_TOKEN_PREFIX.length + 16 || token.length > 160) {
		return null;
	}
	return token;
}

/**
 * Read a bounded JSON object/array body (max 16KB by default).
 * @param {Request} request
 * @param {number} [maxBytes]
 * @returns {Promise<{ ok: true, value: any } | { ok: false, status: number, code: string, message: string }>}
 */
export async function readBoundedJsonBody(request, maxBytes = AGENT_MAX_BODY_BYTES) {
	const limitLabel = maxBytes >= 1024 ? `${Math.round(maxBytes / 1024)} KB` : `${maxBytes} B`;
	const contentLengthHeader = request.headers?.get?.('content-length');
	if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
		const declared = Number(contentLengthHeader);
		if (Number.isFinite(declared) && declared > maxBytes) {
			return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: `请求体超过 ${limitLabel} 限制` };
		}
	}

	let text;
	try {
		if (request.body && typeof request.body.getReader === 'function') {
			const reader = request.body.getReader();
			const chunks = [];
			let total = 0;
			while (true) {
				const { done, value } = await reader.read();
				if (done) {
					break;
				}
				total += value.byteLength;
				if (total > maxBytes) {
					try {
						await reader.cancel();
					} catch {
						// ignore cancel failure
					}
					return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: `请求体超过 ${limitLabel} 限制` };
				}
				chunks.push(value);
			}
			const merged = new Uint8Array(total);
			let offset = 0;
			for (const chunk of chunks) {
				merged.set(chunk, offset);
				offset += chunk.byteLength;
			}
			text = new TextDecoder().decode(merged);
		} else {
			const raw = await request.text();
			if (new TextEncoder().encode(raw).byteLength > maxBytes) {
				return { ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE', message: `请求体超过 ${limitLabel} 限制` };
			}
			text = raw;
		}
	} catch {
		return { ok: false, status: 400, code: 'INVALID_BODY', message: '无法解析的 JSON 请求体' };
	}

	try {
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false, status: 400, code: 'INVALID_JSON', message: '无法解析的 JSON 请求体' };
	}
}

/**
 * Strictly validate autofillOrigins array on server (and reusable on client).
 * Rules:
 * - Array of canonical HTTP(S) origin strings (new URL(o).origin === o)
 * - No credentials, no path (not even trailing '/'), no query, no hash, no wildcards
 * - Port (if present) 1..65535
 * - Strictly != instanceOrigin
 * - Deduplicated, max 20 entries
 */
export function validateAutofillOrigins(rawOrigins, instanceOrigin) {
	if (rawOrigins === undefined || rawOrigins === null) {
		return { valid: true, origins: [] };
	}
	if (!Array.isArray(rawOrigins)) {
		return { valid: false, error: '自动填充站点列表必须是数组' };
	}
	let normalizedInstance = '';
	if (typeof instanceOrigin === 'string' && instanceOrigin) {
		try {
			normalizedInstance = new URL(instanceOrigin).origin;
		} catch {
			normalizedInstance = instanceOrigin;
		}
	}

	const unique = [];
	const seen = new Set();
	for (const entry of rawOrigins) {
		if (typeof entry !== 'string' || !entry || /\s/.test(entry) || entry.includes('*')) {
			return { valid: false, error: '站点来源格式无效，必须是规范化的 HTTP(S) Origin' };
		}
		let parsed;
		try {
			parsed = new URL(entry);
		} catch {
			return { valid: false, error: '站点来源格式无效，必须是规范化的 HTTP(S) Origin' };
		}
		if (!['https:', 'http:'].includes(parsed.protocol)) {
			return { valid: false, error: '站点来源仅支持 HTTP 或 HTTPS 协议' };
		}
		if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
			return { valid: false, error: '站点来源不能包含路径、凭据、查询参数或片段' };
		}
		if (parsed.port) {
			const portNum = Number(parsed.port);
			if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
				return { valid: false, error: '站点来源端口无效' };
			}
		}
		if (parsed.origin !== entry) {
			return { valid: false, error: '站点来源必须是规范化 Origin（不得包含尾斜杠或默认端口）' };
		}
		if (normalizedInstance && parsed.origin === normalizedInstance) {
			return { valid: false, error: '站点来源不能是当前 2FA 实例自身地址' };
		}
		if (!seen.has(parsed.origin)) {
			seen.add(parsed.origin);
			unique.push(parsed.origin);
			if (unique.length > AGENT_MAX_AUTOFILL_ORIGINS) {
				return { valid: false, error: `建议自动填充站点数量不能超过 ${AGENT_MAX_AUTOFILL_ORIGINS} 个` };
			}
		}
	}
	return { valid: true, origins: unique };
}

/**
 * Parse Accept header per RFC 9110 and verify application/json is accepted with q > 0.
 * Missing Accept header returns false per MCP 2025-03-26 strict contract.
 * @param {string|null} acceptHeader
 * @returns {boolean}
 */
export function acceptsApplicationJson(acceptHeader) {
	if (typeof acceptHeader !== 'string' || !acceptHeader.trim()) {
		return false;
	}
	const parts = acceptHeader.split(',');
	let bestJsonQ = -1;
	let bestTypeWildcardQ = -1;
	let bestAnyQ = -1;

	for (const rawPart of parts) {
		const trimmed = rawPart.trim();
		if (!trimmed) {
			continue;
		}
		const segments = trimmed.split(';').map((s) => s.trim());
		const mediaRange = segments[0].toLowerCase();
		if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$|^[a-z0-9!#$&^_.+-]+\/\*$|^\*\/\*$/.test(mediaRange)) {
			continue;
		}
		let q = 1;
		let invalidQ = false;
		for (let i = 1; i < segments.length; i += 1) {
			const kv = segments[i].split('=');
			if (kv.length === 2 && kv[0].trim().toLowerCase() === 'q') {
				const rawQ = kv[1].trim();
				if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(rawQ)) {
					invalidQ = true;
					break;
				}
				q = Number(rawQ);
			}
		}
		if (invalidQ) {
			continue;
		}
		if (mediaRange === 'application/json') {
			bestJsonQ = Math.max(bestJsonQ, q);
		} else if (mediaRange === 'application/*') {
			bestTypeWildcardQ = Math.max(bestTypeWildcardQ, q);
		} else if (mediaRange === '*/*') {
			bestAnyQ = Math.max(bestAnyQ, q);
		}
	}

	if (bestJsonQ >= 0) {
		return bestJsonQ > 0;
	}
	if (bestTypeWildcardQ >= 0) {
		return bestTypeWildcardQ > 0;
	}
	if (bestAnyQ >= 0) {
		return bestAnyQ > 0;
	}
	return false;
}

export function isJsonContentType(contentType) {
	if (typeof contentType !== 'string') {
		return false;
	}
	const mediaType = contentType.split(';')[0].trim().toLowerCase();
	return mediaType === 'application/json';
}
