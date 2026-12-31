/**
 * Stateless MCP 2025-03-26 Streamable HTTP Server (`POST /mcp`).
 *
 * Security & Protocol Contract (v4 §2.2 & §2.5):
 * - Strict exact-origin validation (missing Origin allowed for CLI/desktop clients;
 *   literal "null" or any non-exact Origin rejected with 403; never emits Access-Control-Allow-Origin: *).
 * - Strict Bearer-only auth (Authorization: Bearer 2fa_at_..., Cookies ignored).
 * - Strict Content-Type: application/json (415 otherwise) and strict Accept requiring application/json q > 0 (406 otherwise).
 * - Supports single JSON-RPC 2.0 object or bounded non-empty batch array (1..10 items;
 *   rejects initialize inside multi-item batch; preserves numeric id 0; all-notification batch returns 202 empty body;
 *   refuses tools/call sent as notification without id).
 */

import { APP_VERSION } from '../../utils/version.js';
import { getClientIdentifier } from '../../utils/rateLimit.js';
import { isExactSameOrigin } from '../../utils/security.js';
import { localizeText } from '../../utils/i18n.js';
import { invokeAgentStoreOperation } from '../../storage/secrets-store.js';
import {
	AGENT_MAX_BODY_BYTES,
	acceptsApplicationJson,
	createMcpResponse,
	extractAgentBearerToken,
	isJsonContentType,
	readBoundedJsonBody,
} from './responses.js';
import { executeAgentAccountsQuery, executeAgentExport, executeAgentHotpAdvance, executeAgentOtpQuery } from './handlers.js';
import { AGENT_LIMITS } from './store.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
const MAX_BATCH_LENGTH = 10;
const MCP_BATCH_MAX_HEAVY_CALLS = 1;
const MCP_BATCH_MAX_RESPONSE_BYTES = 512 * 1024;
const MCP_HEAVY_TOOLS = new Set(['export_accounts', 'list_backups']);
const MCP_WRITE_TOOLS = new Set([
	'add_account',
	'update_account',
	'delete_account',
	'batch_add_accounts',
	'trigger_backup',
	'create_token',
	'update_token',
	'revoke_token',
	'create_pairing',
	'advance_hotp',
]);

function jsonRpcError(id, code, message, data = undefined) {
	return {
		jsonrpc: '2.0',
		id: id === undefined ? null : id,
		error: {
			code,
			message,
			...(data !== undefined ? { data } : {}),
		},
	};
}

function jsonRpcResult(id, result) {
	return {
		jsonrpc: '2.0',
		id,
		result,
	};
}

function buildToolDefinitions(capabilities) {
	const caps =
		typeof capabilities === 'boolean'
			? { allowHotpAdvance: capabilities }
			: capabilities && typeof capabilities === 'object'
				? capabilities
				: {};
	const tools = [
		{
			name: 'list_accounts',
			description:
				'List authorized 2FA account metadata (never returns raw Base32 secrets). Supports optional filtering by url, domain, service, account, query, or type.',
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
			},
			inputSchema: {
				type: 'object',
				properties: {
					id: { type: 'string', description: 'Exact account ID' },
					url: { type: 'string', description: 'Target login URL (e.g. https://github.com/sessions/two-factor)' },
					domain: { type: 'string', description: 'Target domain or host (e.g. github.com)' },
					service: { type: 'string', description: 'Service name (e.g. GitHub, DLC)' },
					account: { type: 'string', description: 'Account label or email (e.g. user@example.com, 203054)' },
					query: { type: 'string', description: 'Fuzzy search query across service, account, and service family' },
					type: { type: 'string', enum: ['TOTP', 'STEAM', 'HOTP'], description: 'Filter by OTP type' },
				},
				additionalProperties: false,
			},
		},
		{
			name: 'get_otp',
			description:
				'Compute current TOTP or Steam Guard verification code (read-only; HOTP requires advance_hotp). Automatically waits for next window when remainingSeconds < minRemaining (default 5s, max 10s).',
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
			},
			inputSchema: {
				type: 'object',
				properties: {
					id: { type: 'string', description: 'Exact account ID' },
					ids: {
						type: 'array',
						items: { type: 'string' },
						minItems: 1,
						maxItems: 32,
						description: 'Explicit ordered list of account IDs (up to 32)',
					},
					url: { type: 'string', description: 'Target login URL' },
					domain: { type: 'string', description: 'Target domain' },
					service: { type: 'string', description: 'Service name' },
					account: { type: 'string', description: 'Account label or email' },
					query: { type: 'string', description: 'Fuzzy search query' },
					minRemaining: {
						type: 'integer',
						minimum: 0,
						maximum: 10,
						default: 5,
						description: 'Minimum remaining validity seconds; waits up to 10s for next window if shorter (0 disables wait)',
					},
					batch: { type: 'boolean', default: false, description: 'Return codes for all matched TOTP/Steam accounts (max 50)' },
					includeNext: { type: 'boolean', default: false, description: 'Include next window code in response' },
				},
				additionalProperties: false,
			},
		},
		{
			name: 'get_server_time',
			description: 'Get authoritative Worker server timestamp in milliseconds and ISO-8601 format.',
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
			},
			inputSchema: {
				type: 'object',
				properties: {},
				additionalProperties: false,
			},
		},
	];

	if (caps.allowHotpAdvance) {
		tools.push({
			name: 'advance_hotp',
			description:
				'Advance an authorized HOTP account counter by 1 and return the current HOTP code. Requires exact id and idempotencyKey (5-minute bounded idempotency window; pass expectedCounter for cross-window safety).',
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
			},
			inputSchema: {
				type: 'object',
				required: ['id', 'idempotencyKey'],
				properties: {
					id: { type: 'string', description: 'Exact HOTP account ID' },
					idempotencyKey: {
						type: 'string',
						pattern: '^[A-Za-z0-9._-]{16,128}$',
						description: 'Unique 16-128 character idempotency key for safe retry within 5 minutes',
					},
					expectedCounter: {
						type: 'integer',
						minimum: 0,
						description: 'Optional optimistic concurrency check against current effective HOTP counter',
					},
				},
				additionalProperties: false,
			},
		});
	}

	if (caps.allowAccountWrite) {
		if (caps.globalScope !== false) {
			tools.push({
				name: 'add_account',
				description: 'Create a new 2FA account (requires allowAccountWrite permission and all-account scope).',
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
				inputSchema: {
					type: 'object',
					required: ['name', 'secret'],
					properties: {
						name: { type: 'string' },
						account: { type: 'string' },
						secret: { type: 'string' },
						type: { type: 'string', enum: ['TOTP', 'HOTP', 'STEAM'] },
						digits: { type: 'integer', enum: [5, 6, 8] },
						period: { type: 'integer', minimum: 1 },
						algorithm: { type: 'string', enum: ['SHA1', 'SHA256', 'SHA512'] },
						counter: { type: 'integer', minimum: 0 },
					},
					additionalProperties: false,
				},
			});
		}
		tools.push(
			{
				name: 'update_account',
				description: 'Update an authorized 2FA account by exact id (requires allowAccountWrite permission).',
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
				inputSchema: {
					type: 'object',
					required: ['id'],
					properties: {
						id: { type: 'string' },
						name: { type: 'string' },
						account: { type: 'string' },
						secret: { type: 'string' },
						type: { type: 'string', enum: ['TOTP', 'HOTP', 'STEAM'] },
						digits: { type: 'integer', enum: [5, 6, 8] },
						period: { type: 'integer', minimum: 1 },
						algorithm: { type: 'string', enum: ['SHA1', 'SHA256', 'SHA512'] },
						counter: { type: 'integer', minimum: 0 },
					},
					additionalProperties: false,
				},
			},
			{
				name: 'delete_account',
				description: 'Delete an authorized 2FA account by exact id (requires allowAccountWrite permission).',
				annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
				inputSchema: {
					type: 'object',
					required: ['id'],
					properties: { id: { type: 'string' } },
					additionalProperties: false,
				},
			},
		);
	}

	if (caps.allowAccountImportBackup && caps.globalScope !== false) {
		tools.push(
			{
				name: 'batch_add_accounts',
				description: 'Batch import multiple 2FA accounts (requires allowAccountImportBackup and all-account scope).',
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
				inputSchema: {
					type: 'object',
					required: ['secrets'],
					properties: {
						secrets: { type: 'array', items: { type: 'object' } },
						immediateBackup: { type: 'boolean' },
					},
					additionalProperties: false,
				},
			},
			{
				name: 'list_backups',
				description: 'List stored backup snapshots (requires allowAccountImportBackup and all-account scope).',
				annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
				inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			},
			{
				name: 'trigger_backup',
				description: 'Trigger a manual backup snapshot (requires allowAccountImportBackup and all-account scope).',
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
				inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			},
		);
	}

	if (caps.allowSecretRead) {
		tools.push(
			{
				name: 'get_account_secret',
				description: 'Read raw Base32 secret and otpauth:// URI for an authorized account (requires allowSecretRead permission).',
				annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
				inputSchema: {
					type: 'object',
					required: ['id'],
					properties: { id: { type: 'string' } },
					additionalProperties: false,
				},
			},
			{
				name: 'export_accounts',
				description: 'Export authorized accounts in json/txt/csv/html format (requires allowSecretRead permission).',
				annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
				inputSchema: {
					type: 'object',
					properties: {
						format: { type: 'string', enum: ['json', 'txt', 'csv', 'html'], default: 'json' },
						service: { type: 'string' },
						account: { type: 'string' },
						query: { type: 'string' },
					},
					additionalProperties: false,
				},
			},
		);
	}

	if (caps.allowTokenManage) {
		tools.push(
			{
				name: 'list_tokens',
				description: 'List Agent Tokens metadata without plaintext values (requires allowTokenManage permission).',
				annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
				inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			},
			{
				name: 'create_token',
				description:
					'Create a new Agent Token with subset permissions not exceeding caller privileges (requires allowTokenManage permission).',
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
				inputSchema: {
					type: 'object',
					required: ['name', 'allowedAccounts'],
					properties: {
						name: { type: 'string' },
						allowedAccounts: { type: ['array', 'null'], items: { type: 'string' } },
						expiresAt: { type: ['string', 'null'] },
						expiresInDays: { type: 'integer', minimum: 1, maximum: 3650 },
						allowHotpAdvance: { type: 'boolean' },
						allowAccountWrite: { type: 'boolean' },
						allowAccountImportBackup: { type: 'boolean' },
						allowSecretRead: { type: 'boolean' },
						allowTokenManage: { type: 'boolean' },
					},
					additionalProperties: false,
				},
			},
			{
				name: 'update_token',
				description: 'Update an existing Agent Token without exceeding caller privileges (requires allowTokenManage permission).',
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
				inputSchema: {
					type: 'object',
					required: ['id'],
					properties: {
						id: { type: 'string' },
						name: { type: 'string' },
						allowedAccounts: { type: ['array', 'null'], items: { type: 'string' } },
						expiresAt: { type: ['string', 'null'] },
						expiresInDays: { type: 'integer', minimum: 1, maximum: 3650 },
						allowHotpAdvance: { type: 'boolean' },
						allowAccountWrite: { type: 'boolean' },
						allowAccountImportBackup: { type: 'boolean' },
						allowSecretRead: { type: 'boolean' },
						allowTokenManage: { type: 'boolean' },
					},
					additionalProperties: false,
				},
			},
			{
				name: 'revoke_token',
				description: 'Revoke an Agent Token by exact id (requires allowTokenManage permission).',
				annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
				inputSchema: {
					type: 'object',
					required: ['id'],
					properties: { id: { type: 'string' } },
					additionalProperties: false,
				},
			},
			{
				name: 'create_pairing',
				description: 'Generate a 120s single-use extension pairing code (requires allowTokenManage permission).',
				annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
				inputSchema: {
					type: 'object',
					required: ['name', 'allowedAccounts'],
					properties: {
						name: { type: 'string' },
						allowedAccounts: { type: ['array', 'null'], items: { type: 'string' } },
						tokenExpiresAt: { type: ['string', 'null'] },
						tokenExpiresInDays: { type: 'integer', minimum: 1, maximum: 3650 },
						autofillOrigins: { type: 'array', items: { type: 'string' } },
						allowHotpAdvance: { type: 'boolean' },
						allowAccountWrite: { type: 'boolean' },
						allowAccountImportBackup: { type: 'boolean' },
						allowSecretRead: { type: 'boolean' },
						allowTokenManage: { type: 'boolean' },
					},
					additionalProperties: false,
				},
			},
		);
	}

	return tools;
}

function isValidRpcId(id) {
	return (typeof id === 'string' && id.length <= 128) || (typeof id === 'number' && Number.isFinite(id));
}

function classifyBatchItemForResponse(item) {
	if (!item || typeof item !== 'object' || Array.isArray(item)) {
		return { emitsResponse: true, id: null };
	}
	const hasId = Object.prototype.hasOwnProperty.call(item, 'id');
	if (hasId) {
		const validId = item.id !== null && !isValidRpcId(item.id) ? null : item.id;
		return { emitsResponse: true, id: validId };
	}
	// Only structurally valid JSON-RPC 2.0 notifications are silent; malformed items without id return id: null errors.
	const isValidNotification = item.jsonrpc === '2.0' && typeof item.method === 'string' && item.method.length > 0;
	if (isValidNotification) {
		return { emitsResponse: false, id: undefined };
	}
	return { emitsResponse: true, id: null };
}

function computeExactTailErrorBytes(payload, startIndex, encoder, skippedMessage, oversizedMessage, hasPrecedingResponses) {
	let bytes = 0;
	let hasAny = hasPrecedingResponses;
	for (let i = startIndex; i < payload.length; i += 1) {
		const { emitsResponse, id } = classifyBatchItemForResponse(payload[i]);
		if (!emitsResponse) {
			continue;
		}
		const skippedBytes = encoder.encode(JSON.stringify(jsonRpcError(id, -32000, skippedMessage))).byteLength;
		const oversizedBytes = encoder.encode(JSON.stringify(jsonRpcError(id, -32000, oversizedMessage))).byteLength;
		bytes += Math.max(skippedBytes, oversizedBytes) + (hasAny ? 1 : 0);
		hasAny = true;
	}
	return bytes;
}

function makeToolResult(payload, isError = false) {
	return {
		isError,
		content: [
			{
				type: 'text',
				text: JSON.stringify(payload),
			},
		],
	};
}

const MCP_LIST_ACCOUNTS_KEYS = new Set(['id', 'url', 'domain', 'service', 'account', 'query', 'type']);
const MCP_GET_OTP_KEYS = new Set([
	'ids',
	'id',
	'url',
	'domain',
	'service',
	'account',
	'query',
	'type',
	'minRemaining',
	'batch',
	'includeNext',
]);
const MCP_ADVANCE_HOTP_KEYS = new Set(['id', 'idempotencyKey', 'expectedCounter']);

function rejectUnknownToolKeys(args, allowedKeys) {
	for (const key of Object.keys(args)) {
		if (!allowedKeys.has(key)) {
			return `不支持的参数: ${key}`;
		}
	}
	return null;
}

function sanitizeToolFilter(args, allowedKeys) {
	if (!args || typeof args !== 'object' || Array.isArray(args)) {
		return { ok: false, error: '工具参数必须是对象' };
	}
	const unknownErr = rejectUnknownToolKeys(args, allowedKeys);
	if (unknownErr) {
		return { ok: false, error: unknownErr };
	}
	const filter = {};
	if (args.ids !== undefined) {
		if (!Array.isArray(args.ids) || args.ids.length === 0 || args.ids.length > 32 || args.ids.some((i) => typeof i !== 'string' || !i)) {
			return { ok: false, error: 'ids 必须是包含 1~32 个非空字符串的数组' };
		}
		filter.ids = args.ids;
	}
	for (const key of ['id', 'url', 'domain', 'service', 'account', 'query', 'type']) {
		if (args[key] !== undefined && args[key] !== null && args[key] !== '') {
			if (typeof args[key] !== 'string') {
				return { ok: false, error: `参数 ${key} 必须是字符串` };
			}
			filter[key] = args[key];
		}
	}
	if (filter.ids && Object.keys(filter).length > 1) {
		return { ok: false, error: 'ids 不能与其他筛选条件同时使用' };
	}
	return { ok: true, filter };
}

async function handleSingleRpcItem(item, { request, env, clientIp, bearerToken, capabilities, batchBudget = null }) {
	if (!item || typeof item !== 'object' || Array.isArray(item)) {
		return { response: jsonRpcError(null, -32600, localizeText('无效的 JSON-RPC 请求对象', request)) };
	}
	const hasId = Object.prototype.hasOwnProperty.call(item, 'id');
	const id = hasId ? item.id : undefined;
	if (hasId && id !== null && !isValidRpcId(id)) {
		return { response: jsonRpcError(null, -32600, localizeText('无效的 JSON-RPC id', request)) };
	}
	if (item.jsonrpc !== '2.0' || typeof item.method !== 'string' || !item.method) {
		return { response: jsonRpcError(hasId ? id : null, -32600, localizeText('无效的 JSON-RPC 2.0 请求', request)) };
	}

	const isNotification = !hasId;
	const method = item.method;
	const params = item.params;

	// Notifications: never return a response body, never execute tool side effects
	if (isNotification) {
		if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
			return { response: null };
		}
		// Refuse tools/call or any unknown mutating notification silently without side effects
		return { response: null };
	}

	if (method === 'initialize') {
		if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
			return { response: jsonRpcError(id, -32602, localizeText('initialize 参数必须是对象', request)) };
		}
		return {
			response: jsonRpcResult(id, {
				protocolVersion: MCP_PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: {
					name: '2fa-manager',
					version: APP_VERSION,
				},
			}),
		};
	}

	if (method === 'ping') {
		return { response: jsonRpcResult(id, {}) };
	}

	if (method === 'tools/list') {
		return {
			response: jsonRpcResult(id, {
				tools: buildToolDefinitions(capabilities),
			}),
		};
	}

	if (method === 'tools/call') {
		if (!params || typeof params !== 'object' || Array.isArray(params) || typeof params.name !== 'string') {
			return { response: jsonRpcError(id, -32602, localizeText('tools/call 缺少有效的工具名称', request)) };
		}
		const toolName = params.name;
		const args = params.arguments === undefined ? {} : params.arguments;
		if (!args || typeof args !== 'object' || Array.isArray(args)) {
			return { response: jsonRpcError(id, -32602, localizeText('工具 arguments 必须是 JSON 对象', request)) };
		}

		// ALL JSON-RPC array batches (1..10) are strictly read-only: refuse ALL mutating/write tools before execution
		// so a committed write can never lose its receipt, and cap heavy read tools to 1 per batch.
		if (batchBudget) {
			if (MCP_WRITE_TOOLS.has(toolName)) {
				return {
					response: jsonRpcError(
						id,
						-32600,
						localizeText(`${toolName} 属于写操作，必须作为单个 JSON-RPC 对象发送，不能包含在批处理数组中`, request),
					),
				};
			}
			if (MCP_HEAVY_TOOLS.has(toolName)) {
				if (batchBudget.heavyCalls >= MCP_BATCH_MAX_HEAVY_CALLS) {
					return {
						response: jsonRpcError(
							id,
							-32600,
							localizeText(`单次 MCP 批处理最多允许执行 ${MCP_BATCH_MAX_HEAVY_CALLS} 个高成本只读操作（导出/备份列表）`, request),
						),
					};
				}
				batchBudget.heavyCalls += 1;
			}
		}

		if (toolName === 'get_server_time') {
			const unknownErr = rejectUnknownToolKeys(args, new Set());
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const check = await invokeAgentStoreOperation(env, 'agent.time.check', {
				clientIp,
				bearerToken,
			});
			if (!check.ok) {
				return {
					response: jsonRpcError(id, -32001, localizeText(check.message || '认证失败', request), {
						code: check.code,
						status: check.status,
					}),
				};
			}
			return {
				response: jsonRpcResult(id, makeToolResult(check.data, false)),
			};
		}

		if (toolName === 'list_accounts') {
			const parsed = sanitizeToolFilter(args, MCP_LIST_ACCOUNTS_KEYS);
			if (!parsed.ok) {
				return { response: jsonRpcError(id, -32602, localizeText(parsed.error, request)) };
			}
			const res = await executeAgentAccountsQuery(env, { clientIp, bearerToken, filter: parsed.filter });
			if (!res.ok) {
				if (res.status === 401 || res.status === 429 || res.status === 503) {
					return {
						response: jsonRpcError(id, -32001, localizeText(res.message || '请求被拒绝', request), {
							code: res.code,
							status: res.status,
						}),
					};
				}
				return {
					response: jsonRpcResult(
						id,
						makeToolResult({ error: res.code, message: localizeText(res.message, request), details: res.details || null }, true),
					),
				};
			}
			return { response: jsonRpcResult(id, makeToolResult(res.data, false)) };
		}

		if (toolName === 'get_otp') {
			const parsed = sanitizeToolFilter(args, MCP_GET_OTP_KEYS);
			if (!parsed.ok) {
				return { response: jsonRpcError(id, -32602, localizeText(parsed.error, request)) };
			}
			const minRemaining = args.minRemaining === undefined ? 5 : args.minRemaining;
			if (!Number.isInteger(minRemaining) || minRemaining < 0 || minRemaining > 10) {
				return { response: jsonRpcError(id, -32602, localizeText('minRemaining 必须是 0~10 之间的整数秒', request)) };
			}
			const batch = args.batch === undefined ? false : args.batch;
			if (typeof batch !== 'boolean') {
				return { response: jsonRpcError(id, -32602, localizeText('batch 必须是布尔值', request)) };
			}
			const includeNext = args.includeNext === undefined ? false : args.includeNext;
			if (typeof includeNext !== 'boolean') {
				return { response: jsonRpcError(id, -32602, localizeText('includeNext 必须是布尔值', request)) };
			}
			if (parsed.filter.ids && batch) {
				return { response: jsonRpcError(id, -32602, localizeText('ids 模式不能与 batch=true 同时使用', request)) };
			}

			const maxWaitMs = batchBudget ? Math.max(0, batchBudget.remainingWaitMs) : AGENT_LIMITS.MAX_WAIT_MS;
			const res = await executeAgentOtpQuery(env, {
				clientIp,
				bearerToken,
				query: { filter: parsed.filter, minRemaining, batch, includeNext, maxWaitMs },
			});
			const actualWaitedMs =
				typeof res?.data?.waitedMs === 'number' ? res.data.waitedMs : typeof res?.waitedMs === 'number' ? res.waitedMs : 0;
			if (batchBudget && actualWaitedMs > 0) {
				batchBudget.remainingWaitMs = Math.max(0, batchBudget.remainingWaitMs - actualWaitedMs);
			}
			if (!res.ok) {
				if (res.status === 401 || res.status === 429 || res.status === 503) {
					return {
						response: jsonRpcError(id, -32001, localizeText(res.message || '请求被拒绝', request), {
							code: res.code,
							status: res.status,
						}),
					};
				}
				return {
					response: jsonRpcResult(
						id,
						makeToolResult({ error: res.code, message: localizeText(res.message, request), details: res.details || null }, true),
					),
				};
			}
			return { response: jsonRpcResult(id, makeToolResult(res.data, false)) };
		}

		if (toolName === 'advance_hotp') {
			if (!capabilities.allowHotpAdvance) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予 HOTP 推进权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, MCP_ADVANCE_HOTP_KEYS);
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			if (typeof args.id !== 'string' || !args.id.trim()) {
				return { response: jsonRpcError(id, -32602, localizeText('推进 HOTP 必须提供精确账户 id', request)) };
			}
			if (typeof args.idempotencyKey !== 'string' || !/^[A-Za-z0-9._-]{16,128}$/.test(args.idempotencyKey)) {
				return {
					response: jsonRpcError(id, -32602, localizeText('idempotencyKey 必须为 16~128 位字母、数字、点、下划线或连字符', request)),
				};
			}
			if (args.expectedCounter !== undefined && (!Number.isSafeInteger(args.expectedCounter) || args.expectedCounter < 0)) {
				return { response: jsonRpcError(id, -32602, localizeText('expectedCounter 必须是非负安全整数', request)) };
			}
			const res = await executeAgentHotpAdvance(env, {
				clientIp,
				bearerToken,
				payload: {
					id: args.id,
					advance: true,
					idempotencyKey: args.idempotencyKey,
					...(args.expectedCounter !== undefined ? { expectedCounter: args.expectedCounter } : {}),
				},
			});
			if (!res.ok) {
				if (res.status === 401 || res.status === 403 || res.status === 429 || res.status === 503) {
					return {
						response: jsonRpcError(id, -32001, localizeText(res.message || '请求被拒绝', request), {
							code: res.code,
							status: res.status,
						}),
					};
				}
				return {
					response: jsonRpcResult(
						id,
						makeToolResult({ error: res.code, message: localizeText(res.message, request), details: res.details || null }, true),
					),
				};
			}
			return { response: jsonRpcResult(id, makeToolResult(res.data, false)) };
		}

		const formatOpResponse = (res) => {
			if (!res.ok) {
				if (res.status === 401 || res.status === 403 || res.status === 429 || res.status === 503) {
					return {
						response: jsonRpcError(id, -32001, localizeText(res.message || '请求被拒绝', request), {
							code: res.code,
							status: res.status,
						}),
					};
				}
				return {
					response: jsonRpcResult(
						id,
						makeToolResult(
							{
								error: res.code || 'OPERATION_FAILED',
								message: localizeText(res.message || res.data?.message || '操作失败', request),
								details: res.details || res.data || null,
							},
							true,
						),
					),
				};
			}
			return { response: jsonRpcResult(id, makeToolResult(res.data, false)) };
		};

		if (toolName === 'add_account') {
			if (!capabilities.allowAccountWrite) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予账户管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(
				args,
				new Set(['name', 'account', 'secret', 'type', 'digits', 'period', 'algorithm', 'counter']),
			);
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.accounts.add', { clientIp, bearerToken, payload: args });
			return formatOpResponse(res);
		}

		if (toolName === 'update_account') {
			if (!capabilities.allowAccountWrite) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予账户管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(
				args,
				new Set(['id', 'name', 'account', 'secret', 'type', 'digits', 'period', 'algorithm', 'counter']),
			);
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			if (typeof args.id !== 'string' || !args.id.trim()) {
				return { response: jsonRpcError(id, -32602, localizeText('无效的账户 ID', request)) };
			}
			const { id: accountId, ...payload } = args;
			const res = await invokeAgentStoreOperation(env, 'agent.accounts.update', { clientIp, bearerToken, accountId, payload });
			return formatOpResponse(res);
		}

		if (toolName === 'delete_account') {
			if (!capabilities.allowAccountWrite) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予账户管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set(['id']));
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			if (typeof args.id !== 'string' || !args.id.trim()) {
				return { response: jsonRpcError(id, -32602, localizeText('无效的账户 ID', request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.accounts.delete', { clientIp, bearerToken, accountId: args.id });
			return formatOpResponse(res);
		}

		if (toolName === 'batch_add_accounts') {
			if (!capabilities.allowAccountImportBackup) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予批量导入与备份权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set(['secrets', 'immediateBackup']));
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.accounts.batch', { clientIp, bearerToken, payload: args });
			return formatOpResponse(res);
		}

		if (toolName === 'list_backups') {
			if (!capabilities.allowAccountImportBackup) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予批量导入与备份权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set());
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.backups.list', { clientIp, bearerToken, queryString: '' });
			return formatOpResponse(res);
		}

		if (toolName === 'trigger_backup') {
			if (!capabilities.allowAccountImportBackup) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予批量导入与备份权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set());
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.backups.create', { clientIp, bearerToken });
			return formatOpResponse(res);
		}

		if (toolName === 'get_account_secret') {
			if (!capabilities.allowSecretRead) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予读取原始密钥与导出权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set(['id']));
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			if (typeof args.id !== 'string' || !args.id.trim()) {
				return { response: jsonRpcError(id, -32602, localizeText('无效的账户 ID', request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.accounts.secret', { clientIp, bearerToken, accountId: args.id });
			return formatOpResponse(res);
		}

		if (toolName === 'export_accounts') {
			if (!capabilities.allowSecretRead) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予读取原始密钥与导出权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set(['format', 'service', 'account', 'query']));
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const { format = 'json', ...filter } = args;
			const res = await executeAgentExport(env, {
				clientIp,
				bearerToken,
				format,
				filter,
				language: request.headers.get('X-Language') || 'zh-CN',
			});
			return formatOpResponse(res);
		}

		if (toolName === 'list_tokens') {
			if (!capabilities.allowTokenManage) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予 Token 管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set());
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.tokens.list', { clientIp, bearerToken });
			return formatOpResponse(res);
		}

		if (toolName === 'create_token') {
			if (!capabilities.allowTokenManage) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予 Token 管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(
				args,
				new Set([
					'name',
					'allowedAccounts',
					'expiresAt',
					'expiresInDays',
					'allowHotpAdvance',
					'allowAccountWrite',
					'allowAccountImportBackup',
					'allowSecretRead',
					'allowTokenManage',
				]),
			);
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.tokens.create', { clientIp, bearerToken, payload: args });
			return formatOpResponse(res);
		}

		if (toolName === 'update_token') {
			if (!capabilities.allowTokenManage) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予 Token 管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(
				args,
				new Set([
					'id',
					'name',
					'allowedAccounts',
					'expiresAt',
					'expiresInDays',
					'allowHotpAdvance',
					'allowAccountWrite',
					'allowAccountImportBackup',
					'allowSecretRead',
					'allowTokenManage',
				]),
			);
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			if (typeof args.id !== 'string' || !args.id.trim()) {
				return { response: jsonRpcError(id, -32602, localizeText('无效的 Token ID', request)) };
			}
			const { id: tokenId, ...payload } = args;
			const res = await invokeAgentStoreOperation(env, 'agent.tokens.update', { clientIp, bearerToken, tokenId, payload });
			return formatOpResponse(res);
		}

		if (toolName === 'revoke_token') {
			if (!capabilities.allowTokenManage) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予 Token 管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(args, new Set(['id']));
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			if (typeof args.id !== 'string' || !args.id.trim()) {
				return { response: jsonRpcError(id, -32602, localizeText('无效的 Token ID', request)) };
			}
			const res = await invokeAgentStoreOperation(env, 'agent.tokens.delete', {
				clientIp,
				bearerToken,
				tokenId: args.id,
				revokeAll: false,
			});
			return formatOpResponse(res);
		}

		if (toolName === 'create_pairing') {
			if (!capabilities.allowTokenManage) {
				return { response: jsonRpcError(id, -32601, localizeText('当前 Agent Token 未授予 Token 管理权限', request)) };
			}
			const unknownErr = rejectUnknownToolKeys(
				args,
				new Set([
					'name',
					'allowedAccounts',
					'tokenExpiresAt',
					'tokenExpiresInDays',
					'autofillOrigins',
					'allowHotpAdvance',
					'allowAccountWrite',
					'allowAccountImportBackup',
					'allowSecretRead',
					'allowTokenManage',
				]),
			);
			if (unknownErr) {
				return { response: jsonRpcError(id, -32602, localizeText(unknownErr, request)) };
			}
			const instanceOrigin = new URL(request.url).origin;
			const res = await invokeAgentStoreOperation(env, 'agent.pairings.create', {
				clientIp,
				bearerToken,
				instanceOrigin,
				payload: args,
			});
			return formatOpResponse(res);
		}

		return { response: jsonRpcError(id, -32601, localizeText(`未知的 MCP 工具: ${toolName}`, request)) };
	}

	return { response: jsonRpcError(id, -32601, localizeText(`不支持的 MCP 方法: ${method}`, request)) };
}

export async function handleMcpRequest(request, env) {
	// 1. Strict Origin check BEFORE auth or execution (MCP 2025-03-26)
	const origin = request.headers.get('Origin');
	if (origin !== null && !isExactSameOrigin(origin, request)) {
		return createMcpResponse(jsonRpcError(null, -32000, localizeText('不支持该 Origin', request)), 403, request);
	}

	// 2. Method enforcement (stateless server: GET/DELETE -> 405 with Allow: POST, OPTIONS)
	if (request.method !== 'POST') {
		return createMcpResponse(jsonRpcError(null, -32600, localizeText(`不支持的HTTP方法: ${request.method}`, request)), 405, request, {
			Allow: 'POST, OPTIONS',
		});
	}

	// 3. Strict Content-Type (415) & Accept (406) negotiation
	if (!isJsonContentType(request.headers.get('Content-Type'))) {
		return createMcpResponse(jsonRpcError(null, -32600, localizeText('Content-Type 必须为 application/json', request)), 415, request);
	}
	if (!acceptsApplicationJson(request.headers.get('Accept'))) {
		return createMcpResponse(jsonRpcError(null, -32600, localizeText('Accept 头必须允许 application/json', request)), 406, request);
	}

	// 4. Bearer-only Agent Token auth via authoritative DO
	const clientIp = getClientIdentifier(request, 'ip');
	const bearerToken = extractAgentBearerToken(request);
	const capCheck = await invokeAgentStoreOperation(env, 'agent.token.capabilities', {
		clientIp,
		bearerToken,
	});
	if (!capCheck.ok) {
		const extraHeaders = capCheck.rate
			? {
					'Retry-After': String(capCheck.rate.retryAfter ?? 60),
					'X-RateLimit-Limit': String(capCheck.rate.limit ?? 0),
					'X-RateLimit-Remaining': String(capCheck.rate.remaining ?? 0),
				}
			: {};
		return createMcpResponse(
			jsonRpcError(null, -32001, localizeText(capCheck.message || '认证失败', request), {
				code: capCheck.code,
			}),
			capCheck.status || 401,
			request,
			extraHeaders,
		);
	}

	// 5. Read bounded JSON body (-32700 on parse error, 413 on too large)
	const bodyResult = await readBoundedJsonBody(request, AGENT_MAX_BODY_BYTES);
	if (!bodyResult.ok) {
		if (bodyResult.status === 413) {
			return createMcpResponse(jsonRpcError(null, -32600, localizeText(bodyResult.message, request)), 413, request);
		}
		return createMcpResponse(jsonRpcError(null, -32700, localizeText('无法解析的 JSON 请求体', request)), 400, request);
	}

	const payload = bodyResult.value;
	const capabilities = capCheck.data;

	// 6. Single JSON-RPC object or bounded batch array (1..10)
	if (Array.isArray(payload)) {
		if (payload.length === 0 || payload.length > MAX_BATCH_LENGTH) {
			return createMcpResponse(
				jsonRpcError(null, -32600, localizeText(`JSON-RPC 批处理长度必须在 1~${MAX_BATCH_LENGTH} 之间`, request)),
				400,
				request,
			);
		}
		if (payload.length > 1 && payload.some((entry) => entry && typeof entry === 'object' && entry.method === 'initialize')) {
			return createMcpResponse(
				jsonRpcError(null, -32600, localizeText('initialize 必须单独发送，不能包含在多条批处理中', request)),
				400,
				request,
			);
		}

		// Apply batch budget to ALL array requests (including 1-element arrays) so write tools must use single JSON-RPC objects.
		const batchBudget = {
			heavyCalls: 0,
			remainingWaitMs: AGENT_LIMITS.MAX_WAIT_MS,
		};
		const encoder = new TextEncoder();
		let totalResponseBytes = 2; // "[]"
		let responseBudgetExhausted = false;
		const responses = [];
		const skippedMessage = localizeText('MCP 批处理响应字节预算已耗尽，未执行此项', request);
		const oversizedMessage = localizeText('该项响应体积超出 MCP 批处理总字节预算，请单独调用或缩小范围', request);
		for (let idx = 0; idx < payload.length; idx += 1) {
			const item = payload[idx];
			const { emitsResponse, id: itemId } = classifyBatchItemForResponse(item);
			const reservedTailBytes = computeExactTailErrorBytes(
				payload,
				idx + 1,
				encoder,
				skippedMessage,
				oversizedMessage,
				responses.length > 0 || emitsResponse,
			);
			if (responseBudgetExhausted) {
				if (emitsResponse) {
					const skipErr = jsonRpcError(itemId, -32000, skippedMessage);
					totalResponseBytes += encoder.encode(JSON.stringify(skipErr)).byteLength + (responses.length > 0 ? 1 : 0);
					responses.push(skipErr);
				}
				continue;
			}
			const { response } = await handleSingleRpcItem(item, { request, env, clientIp, bearerToken, capabilities, batchBudget });
			if (response !== null) {
				const itemBytes = encoder.encode(JSON.stringify(response)).byteLength + (responses.length > 0 ? 1 : 0);
				if (totalResponseBytes + itemBytes + reservedTailBytes > MCP_BATCH_MAX_RESPONSE_BYTES) {
					// Preserve all earlier receipts; replace ONLY this oversized read response with a bounded error
					// and skip remaining items. Inductive invariant guarantees final UTF-8 bytes <= MCP_BATCH_MAX_RESPONSE_BYTES.
					const errItem = jsonRpcError(response.id, -32000, oversizedMessage);
					totalResponseBytes += encoder.encode(JSON.stringify(errItem)).byteLength + (responses.length > 0 ? 1 : 0);
					responses.push(errItem);
					responseBudgetExhausted = true;
					continue;
				}
				totalResponseBytes += itemBytes;
				responses.push(response);
			}
		}
		if (responses.length === 0) {
			return createMcpResponse(null, 202, request);
		}
		return createMcpResponse(responses, 200, request);
	}

	if (!payload || typeof payload !== 'object') {
		return createMcpResponse(jsonRpcError(null, -32600, localizeText('无效的 JSON-RPC 请求', request)), 400, request);
	}

	const { response } = await handleSingleRpcItem(payload, { request, env, clientIp, bearerToken, capabilities });
	if (response === null) {
		return createMcpResponse(null, 202, request);
	}
	return createMcpResponse(response, 200, request);
}
