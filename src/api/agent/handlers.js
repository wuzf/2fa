/**
 * Worker-layer HTTP handlers for /api/agent/* endpoints.
 * Keeps TOTP/STEAM boundary wait sleep strictly OUTSIDE Durable Object serial queue,
 * and enforces fail-closed SECRETS_STORE binding and exact response header contracts.
 */

import { getClientIdentifier } from '../../utils/rateLimit.js';
import { createErrorResponse, createJsonResponse } from '../../utils/response.js';
import { isAdminSameOriginRequest } from '../../utils/auth.js';
import { decodeSecretIdSegment } from '../secrets/shared.js';
import { invokeAgentStoreOperation } from '../../storage/secrets-store.js';
import {
	AGENT_MAX_BODY_BYTES,
	createAgentErrorResponse,
	createAgentJsonResponse,
	extractAgentBearerToken,
	readBoundedJsonBody,
} from './responses.js';
import { AGENT_LIMITS } from './store.js';

const ALLOWED_FILTER_KEYS = new Set(['id', 'url', 'domain', 'service', 'account', 'q', 'query', 'type']);
const ALLOWED_OTP_QUERY_KEYS = new Set([...ALLOWED_FILTER_KEYS, 'minRemaining', 'batch', 'includeNext']);

function parseBooleanInput(raw, defaultValue, fieldName) {
	if (raw === undefined || raw === null || raw === '') {
		return { ok: true, value: defaultValue };
	}
	if (typeof raw === 'boolean') {
		return { ok: true, value: raw };
	}
	if (typeof raw === 'string') {
		const lower = raw.trim().toLowerCase();
		if (lower === '1' || lower === 'true') {
			return { ok: true, value: true };
		}
		if (lower === '0' || lower === 'false') {
			return { ok: true, value: false };
		}
	}
	return { ok: false, error: `${fieldName} 必须是布尔值` };
}

function parseMinRemainingInput(raw, defaultValue = 5) {
	if (raw === undefined || raw === null || raw === '') {
		return { ok: true, value: defaultValue };
	}
	const num = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
	if (!Number.isInteger(num) || num < 0 || num > 10) {
		return { ok: false, error: 'minRemaining 必须是 0~10 之间的整数秒' };
	}
	return { ok: true, value: num };
}

function parseSearchParamsFilter(searchParams, allowedKeys) {
	const seen = new Set();
	for (const key of searchParams.keys()) {
		if (seen.has(key)) {
			return { ok: false, error: `查询参数 "${key}" 不允许重复传递` };
		}
		seen.add(key);
		if (!allowedKeys.has(key)) {
			return { ok: false, error: `不支持的查询参数: ${key}` };
		}
	}
	const qVal = searchParams.get('q');
	const queryVal = searchParams.get('query');
	if (qVal !== null && queryVal !== null && qVal.trim() !== queryVal.trim()) {
		return { ok: false, error: '参数 q 与 query 不能同时传入不同的值' };
	}
	const filter = {};
	for (const key of ALLOWED_FILTER_KEYS) {
		const val = searchParams.get(key);
		if (val !== null && val !== '') {
			filter[key] = val;
		}
	}
	return { ok: true, filter };
}

const ALLOWED_POST_OTP_KEYS = new Set([...ALLOWED_FILTER_KEYS, 'ids', 'minRemaining', 'batch', 'includeNext']);

function parseObjectFilter(body) {
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return { ok: false, error: '请求体必须是 JSON 对象' };
	}
	for (const key of Object.keys(body)) {
		if (!ALLOWED_POST_OTP_KEYS.has(key)) {
			return { ok: false, error: `不支持的查询参数: ${key}` };
		}
	}
	if (
		typeof body.q === 'string' &&
		typeof body.query === 'string' &&
		body.q.trim() !== '' &&
		body.query.trim() !== '' &&
		body.q.trim() !== body.query.trim()
	) {
		return { ok: false, error: '参数 q 与 query 不能同时传入不同的值' };
	}

	const filter = {};
	if (Object.prototype.hasOwnProperty.call(body, 'ids') && body.ids !== undefined && body.ids !== null) {
		if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > AGENT_LIMITS.MAX_IDS_PER_REQUEST) {
			return { ok: false, error: `ids 必须是包含 1~${AGENT_LIMITS.MAX_IDS_PER_REQUEST} 个账户 ID 的数组` };
		}
		const normalizedIds = [];
		for (const item of body.ids) {
			if (typeof item === 'number' && Number.isSafeInteger(item) && item >= 0) {
				normalizedIds.push(String(item));
			} else if (typeof item === 'string' && item.trim() !== '') {
				normalizedIds.push(item);
			} else {
				return { ok: false, error: 'ids 数组包含无效的账户 ID' };
			}
		}
		filter.ids = normalizedIds;
	}

	for (const key of ALLOWED_FILTER_KEYS) {
		if (body[key] === undefined || body[key] === null || body[key] === '') {
			continue;
		}
		if (key === 'id' && typeof body[key] === 'number' && Number.isSafeInteger(body[key]) && body[key] >= 0) {
			filter.id = String(body[key]);
			continue;
		}
		if (typeof body[key] !== 'string') {
			return { ok: false, error: `字段 ${key} 必须是字符串` };
		}
		filter[key] = body[key];
	}

	if (filter.ids && Object.keys(filter).length > 1) {
		return { ok: false, error: 'ids 模式不能与其他筛选条件同时使用' };
	}
	return { ok: true, filter };
}

function buildRateHeaders(rate) {
	if (!rate) {
		return {};
	}
	return {
		'Retry-After': String(rate.retryAfter ?? 60),
		'X-RateLimit-Limit': String(rate.limit ?? 0),
		'X-RateLimit-Remaining': String(rate.remaining ?? 0),
	};
}

function adminStoreErrorToResponse(result, request) {
	const extraHeaders = {
		'Cache-Control': 'no-store',
		...(result.rate ? buildRateHeaders(result.rate) : {}),
	};
	return createJsonResponse(
		{
			error: result.code || '操作失败',
			message: result.message || '请求处理失败',
			...(result.details ? { details: result.details } : {}),
			timestamp: new Date().toISOString(),
		},
		result.status || 500,
		request,
		extraHeaders,
	);
}

function agentStoreErrorToResponse(result, request) {
	const extraHeaders = result.rate ? buildRateHeaders(result.rate) : {};
	return createAgentErrorResponse(
		result.code || 'AGENT_ERROR',
		result.message || '请求处理失败',
		result.status || 500,
		request,
		result.details || null,
		extraHeaders,
	);
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

// =============================================================================
// Shared Agent OTP Core Execution (reused by both REST & MCP)
// =============================================================================

export async function executeAgentAccountsQuery(env, { clientIp, bearerToken, filter }) {
	return invokeAgentStoreOperation(env, 'agent.accounts.list', {
		clientIp,
		bearerToken,
		filter,
	});
}

export async function executeAgentOtpQuery(env, { clientIp, bearerToken, query }) {
	const phase1 = await invokeAgentStoreOperation(env, 'agent.otp.phase1', {
		clientIp,
		bearerToken,
		query,
	});
	if (!phase1.ok || !phase1.needsWait) {
		return phase1;
	}

	const waitStartedAt = Date.now();
	try {
		await sleep(phase1.waitMs);
		const waitedMs = Date.now() - waitStartedAt;
		return await invokeAgentStoreOperation(env, 'agent.otp.phase2', {
			clientIp,
			bearerToken,
			phase2: {
				mode: phase1.mode,
				lockedItems: phase1.lockedItems,
				initialSkipped: phase1.initialSkipped || [],
				minRemaining: phase1.minRemaining,
				includeNext: phase1.includeNext,
				waitedMs,
				expectedTokenId: phase1.tokenId,
			},
		});
	} finally {
		await invokeAgentStoreOperation(env, 'agent.lease.release', {
			tokenId: phase1.tokenId,
			leaseId: phase1.leaseId,
		}).catch(() => {});
	}
}

export async function executeAgentHotpAdvance(env, { clientIp, bearerToken, payload }) {
	return invokeAgentStoreOperation(env, 'agent.otp.hotp', {
		clientIp,
		bearerToken,
		payload,
	});
}

// =============================================================================
// Admin Endpoints (/api/agent/tokens, /api/agent/tokens/{id}, /api/agent/pairings)
// =============================================================================

export async function handleAdminAgentTokens(request, env, tokenIdSegment = null) {
	const method = request.method;
	const verifiedPasswordDigest = request.authDetails?.verifiedPasswordDigest;
	if (!verifiedPasswordDigest) {
		return createErrorResponse('身份验证失败', '缺少有效的管理员会话', 401, request);
	}

	if (method !== 'GET' && !isAdminSameOriginRequest(request)) {
		return createErrorResponse('请求被拒绝', '管理操作请求必须来自同源页面并包含 X-Requested-With 头', 403, request);
	}

	let decodedTokenId = null;
	if (tokenIdSegment !== null) {
		decodedTokenId = decodeSecretIdSegment(tokenIdSegment);
		if (decodedTokenId === null) {
			return createErrorResponse('无效路径', '路径中的 Token ID 编码无效', 400, request);
		}
	}

	const clientIp = getClientIdentifier(request, 'ip');

	if (method === 'GET' && decodedTokenId === null) {
		const res = await invokeAgentStoreOperation(env, 'agent.tokens.list', { verifiedPasswordDigest, clientIp });
		if (!res.ok) {
			return adminStoreErrorToResponse(res, request);
		}
		return createJsonResponse(res.data, 200, request, { 'Cache-Control': 'no-store' });
	}

	if (method === 'POST' && decodedTokenId === null) {
		const bodyResult = await readBoundedJsonBody(request, AGENT_MAX_BODY_BYTES);
		if (!bodyResult.ok) {
			return createErrorResponse('参数错误', bodyResult.message, bodyResult.status, request);
		}
		const res = await invokeAgentStoreOperation(env, 'agent.tokens.create', {
			verifiedPasswordDigest,
			clientIp,
			payload: bodyResult.value,
		});
		if (!res.ok) {
			return adminStoreErrorToResponse(res, request);
		}
		return createJsonResponse(res.data, 201, request, { 'Cache-Control': 'no-store' });
	}

	if (method === 'PUT' && decodedTokenId !== null) {
		const bodyResult = await readBoundedJsonBody(request, AGENT_MAX_BODY_BYTES);
		if (!bodyResult.ok) {
			return createErrorResponse('参数错误', bodyResult.message, bodyResult.status, request);
		}
		const res = await invokeAgentStoreOperation(env, 'agent.tokens.update', {
			verifiedPasswordDigest,
			clientIp,
			tokenId: decodedTokenId,
			payload: bodyResult.value,
		});
		if (!res.ok) {
			return adminStoreErrorToResponse(res, request);
		}
		return createJsonResponse(res.data, 200, request, { 'Cache-Control': 'no-store' });
	}

	if (method === 'DELETE') {
		if (decodedTokenId === null) {
			const confirmHeader = request.headers.get('X-Confirm-Revoke-All');
			if (confirmHeader !== 'revoke-all-agent-tokens') {
				return createErrorResponse('参数错误', '清空全部 Token 必须携带确认请求头', 400, request);
			}
		}
		const res = await invokeAgentStoreOperation(env, 'agent.tokens.delete', {
			verifiedPasswordDigest,
			clientIp,
			tokenId: decodedTokenId,
			revokeAll: decodedTokenId === null,
		});
		if (!res.ok) {
			return adminStoreErrorToResponse(res, request);
		}
		return createJsonResponse(res.data, 200, request, { 'Cache-Control': 'no-store' });
	}

	const allow = decodedTokenId === null ? 'GET, POST, DELETE, OPTIONS' : 'PUT, DELETE, OPTIONS';
	const resp = createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	resp.headers.set('Allow', allow);
	resp.headers.set('Cache-Control', 'no-store');
	return resp;
}

export async function handleAdminCreatePairing(request, env) {
	if (request.method !== 'POST') {
		const resp = createErrorResponse('方法不允许', `不支持的HTTP方法: ${request.method}`, 405, request);
		resp.headers.set('Allow', 'POST, OPTIONS');
		resp.headers.set('Cache-Control', 'no-store');
		return resp;
	}
	const verifiedPasswordDigest = request.authDetails?.verifiedPasswordDigest;
	if (!verifiedPasswordDigest) {
		return createErrorResponse('身份验证失败', '缺少有效的管理员会话', 401, request);
	}
	if (!isAdminSameOriginRequest(request)) {
		return createErrorResponse('请求被拒绝', '该操作必须来自同源页面', 403, request);
	}
	const bodyResult = await readBoundedJsonBody(request, AGENT_MAX_BODY_BYTES);
	if (!bodyResult.ok) {
		return createErrorResponse('参数错误', bodyResult.message, bodyResult.status, request);
	}
	const clientIp = getClientIdentifier(request, 'ip');
	const instanceOrigin = new URL(request.url).origin;
	const res = await invokeAgentStoreOperation(env, 'agent.pairings.create', {
		verifiedPasswordDigest,
		clientIp,
		instanceOrigin,
		payload: bodyResult.value,
	});
	if (!res.ok) {
		return adminStoreErrorToResponse(res, request);
	}
	return createJsonResponse(res.data, 201, request, { 'Cache-Control': 'no-store' });
}

// =============================================================================
// Bearer / Exchange Agent Endpoints
// =============================================================================

export async function handleAgentPairingExchange(request, env) {
	if (request.method !== 'POST') {
		return createAgentErrorResponse('METHOD_NOT_ALLOWED', `不支持的HTTP方法: ${request.method}`, 405, request, null, {
			Allow: 'POST, OPTIONS',
		});
	}
	const bodyResult = await readBoundedJsonBody(request, AGENT_MAX_BODY_BYTES);
	if (!bodyResult.ok) {
		return createAgentErrorResponse(bodyResult.code, bodyResult.message, bodyResult.status, request);
	}
	const pairingCode = bodyResult.value?.pairingCode;
	const clientIp = getClientIdentifier(request, 'ip');
	const requestOrigin = new URL(request.url).origin;
	const res = await invokeAgentStoreOperation(env, 'agent.pairings.exchange', {
		clientIp,
		requestOrigin,
		pairingCode,
	});
	if (!res.ok) {
		return agentStoreErrorToResponse(res, request);
	}
	return createAgentJsonResponse(res.data, 200, request);
}

export async function handleAgentAccounts(request, env) {
	if (request.method !== 'GET') {
		return createAgentErrorResponse('METHOD_NOT_ALLOWED', `不支持的HTTP方法: ${request.method}`, 405, request, null, {
			Allow: 'GET, OPTIONS',
		});
	}
	const url = new URL(request.url);
	const parsed = parseSearchParamsFilter(url.searchParams, ALLOWED_FILTER_KEYS);
	if (!parsed.ok) {
		return createAgentErrorResponse('INVALID_QUERY', parsed.error, 400, request);
	}
	const clientIp = getClientIdentifier(request, 'ip');
	const bearerToken = extractAgentBearerToken(request);
	const res = await executeAgentAccountsQuery(env, { clientIp, bearerToken, filter: parsed.filter });
	if (!res.ok) {
		return agentStoreErrorToResponse(res, request);
	}
	return createAgentJsonResponse(res.data, 200, request);
}

export async function handleAgentOtp(request, env) {
	const method = request.method;
	if (method !== 'GET' && method !== 'POST') {
		return createAgentErrorResponse('METHOD_NOT_ALLOWED', `不支持的HTTP方法: ${method}`, 405, request, null, {
			Allow: 'GET, POST, OPTIONS',
		});
	}

	let filter;
	let minRemainingRes;
	let batchRes;
	let includeNextRes;

	if (method === 'GET') {
		const url = new URL(request.url);
		const parsed = parseSearchParamsFilter(url.searchParams, ALLOWED_OTP_QUERY_KEYS);
		if (!parsed.ok) {
			return createAgentErrorResponse('INVALID_QUERY', parsed.error, 400, request);
		}
		filter = parsed.filter;
		minRemainingRes = parseMinRemainingInput(url.searchParams.get('minRemaining'), 5);
		batchRes = parseBooleanInput(url.searchParams.get('batch'), false, 'batch');
		includeNextRes = parseBooleanInput(url.searchParams.get('includeNext'), false, 'includeNext');
	} else {
		const bodyResult = await readBoundedJsonBody(request, AGENT_MAX_BODY_BYTES);
		if (!bodyResult.ok) {
			return createAgentErrorResponse(bodyResult.code, bodyResult.message, bodyResult.status, request);
		}
		const body = bodyResult.value;
		const parsed = parseObjectFilter(body);
		if (!parsed.ok) {
			return createAgentErrorResponse('INVALID_QUERY', parsed.error, 400, request);
		}
		filter = parsed.filter;
		minRemainingRes = parseMinRemainingInput(body.minRemaining, 5);
		batchRes = parseBooleanInput(body.batch, false, 'batch');
		includeNextRes = parseBooleanInput(body.includeNext, false, 'includeNext');
		if (filter.ids && batchRes.ok && batchRes.value === true) {
			return createAgentErrorResponse('INVALID_QUERY', 'ids 模式不能与 batch=true 同时使用', 400, request);
		}
	}

	if (!minRemainingRes.ok) {
		return createAgentErrorResponse('INVALID_PARAM', minRemainingRes.error, 400, request);
	}
	if (!batchRes.ok) {
		return createAgentErrorResponse('INVALID_PARAM', batchRes.error, 400, request);
	}
	if (!includeNextRes.ok) {
		return createAgentErrorResponse('INVALID_PARAM', includeNextRes.error, 400, request);
	}

	const clientIp = getClientIdentifier(request, 'ip');
	const bearerToken = extractAgentBearerToken(request);
	const res = await executeAgentOtpQuery(env, {
		clientIp,
		bearerToken,
		query: {
			filter,
			minRemaining: minRemainingRes.value,
			batch: batchRes.value,
			includeNext: includeNextRes.value,
		},
	});
	if (!res.ok) {
		return agentStoreErrorToResponse(res, request);
	}
	return createAgentJsonResponse(res.data, 200, request);
}

export async function handleAgentHotpAdvance(request, env) {
	if (request.method !== 'POST') {
		return createAgentErrorResponse('METHOD_NOT_ALLOWED', `不支持的HTTP方法: ${request.method}`, 405, request, null, {
			Allow: 'POST, OPTIONS',
		});
	}
	const bodyResult = await readBoundedJsonBody(request, AGENT_MAX_BODY_BYTES);
	if (!bodyResult.ok) {
		return createAgentErrorResponse(bodyResult.code, bodyResult.message, bodyResult.status, request);
	}
	const clientIp = getClientIdentifier(request, 'ip');
	const bearerToken = extractAgentBearerToken(request);
	const res = await executeAgentHotpAdvance(env, {
		clientIp,
		bearerToken,
		payload: bodyResult.value,
	});
	if (!res.ok) {
		return agentStoreErrorToResponse(res, request);
	}
	return createAgentJsonResponse(res.data, 200, request);
}
