/**
 * Durable Object authoritative store operations for Agent Tokens, Pairings,
 * Rate Limits, Password-Change Admin Fence, OTP Resolution, and HOTP Write-Ahead Intent.
 *
 * IMPORTANT: All functions here execute INSIDE SecretsStore's serial queue (`this.enqueue`)
 * directly on `this.env` and `this.state.storage`. Never call `runSecretsOperation()` here.
 */

import { KV_KEYS } from '../../utils/constants.js';
import { decryptData, encryptData, isEncrypted } from '../../utils/encryption.js';
import { AGENT_PAIRING_PREFIX, AGENT_TOKEN_PREFIX, sha256Hex, timingSafeEqualBytes } from '../../utils/auth.js';
import { getAllSecrets, saveSecretsToKV } from '../secrets/shared.js';
import {
	deleteHOTPCounterState,
	generateHOTPGenerationHash,
	getHOTPCounterEpoch,
	parseBaseHOTPCounter,
	readRawHOTPCounterState,
	saveHOTPCounterState,
} from '../secrets/counter-state.js';
import { handleBatchAddSecrets } from '../secrets/batch.js';
import { handleBackupSecrets, handleGetBackups } from '../secrets/backup.js';
import { addSecretSchema, createEditSecretSchema, findDuplicateSecret } from '../../utils/validation.js';
import { normalizeBackupSecrets } from '../../utils/backup-format.js';
import { generateOTP } from '../../otp/generator.js';
import { isUsableSecretRecordForAgent, matchAccounts, normalizeId, toPublicAccountMetadata } from '../../shared/account-matcher.js';
import { validateAutofillOrigins } from './responses.js';

export const AGENT_CAPABILITY_KEYS = Object.freeze([
	'allowHotpAdvance',
	'allowAccountWrite',
	'allowAccountImportBackup',
	'allowSecretRead',
	'allowTokenManage',
]);

function readTokenCapabilities(record) {
	return {
		allowHotpAdvance: record?.allowHotpAdvance === true,
		allowAccountWrite: record?.allowAccountWrite === true,
		allowAccountImportBackup: record?.allowAccountImportBackup === true,
		allowSecretRead: record?.allowSecretRead === true,
		allowTokenManage: record?.allowTokenManage === true,
	};
}

function parseCapabilityFlagsStrict(payload) {
	const caps = {};
	for (const key of AGENT_CAPABILITY_KEYS) {
		if (Object.prototype.hasOwnProperty.call(payload || {}, key)) {
			if (typeof payload[key] !== 'boolean') {
				return { ok: false, error: `${key} 必须是布尔值` };
			}
			caps[key] = payload[key];
		} else {
			caps[key] = false;
		}
	}
	return { ok: true, caps };
}

function buildOtpAuthUri(secret) {
	const type = String(secret.type || 'TOTP').toLowerCase() === 'hotp' ? 'hotp' : 'totp';
	const name = String(secret.name || '');
	const account = String(secret.account || '');
	const label = account ? `${encodeURIComponent(name)}:${encodeURIComponent(account)}` : encodeURIComponent(name);
	const params = new URLSearchParams();
	params.set(
		'secret',
		String(secret.secret || '')
			.replace(/\s+/g, '')
			.toUpperCase(),
	);
	if (name) {
		params.set('issuer', name);
	}
	const rawType = String(secret.type || 'TOTP').toUpperCase();
	if (rawType === 'STEAM') {
		params.set('algorithm', 'SHA1');
		params.set('digits', '5');
		params.set('period', '30');
		params.set('encoder', 'steam');
	} else {
		params.set(
			'algorithm',
			String(secret.algorithm || 'SHA1')
				.toUpperCase()
				.replace('-', ''),
		);
		params.set('digits', String(Number(secret.digits) || 6));
		if (type === 'hotp') {
			params.set('counter', String(Number(secret.counter) || 0));
		} else {
			params.set('period', String(Number(secret.period) || 30));
		}
	}
	return `otpauth://${type}/${label}?${params.toString()}`;
}

export const AGENT_STORAGE_PREFIXES = Object.freeze({
	USAGE: 'agent_token_usage:',
	PAIRING: 'agent_pairing:',
	HOTP_IDEM: 'agent_hotp_idem:',
	RATE_LIMIT: 'agent_ratelimit:',
	WAIT_LEASE: 'agent_wait_lease:',
	ADMIN_STATE: 'agent_admin_state',
});

export const AGENT_LIMITS = Object.freeze({
	MAX_TOKENS: 100,
	MAX_NAME_LENGTH: 64,
	MAX_EXPIRY_DAYS: 3650,
	PAIRING_TTL_MS: 120 * 1000,
	HOTP_IDEM_TTL_MS: 5 * 60 * 1000,
	USAGE_TOUCH_INTERVAL_MS: 60 * 1000,
	WAIT_LEASE_TTL_MS: 12 * 1000,
	MAX_CONCURRENT_WAITS_PER_TOKEN: 4,
	PASSWORD_FREEZE_CRASH_RECOVERY_MS: 120 * 1000,
	MAX_RETIRED_DIGESTS: 8,
	AUTH_FAIL_MAX: 10,
	AUTH_FAIL_WINDOW_MS: 60 * 1000,
	TOKEN_READ_MAX: 120,
	TOKEN_READ_WINDOW_MS: 60 * 1000,
	ADMIN_OP_MAX: 10,
	ADMIN_OP_WINDOW_MS: 60 * 1000,
	ACCOUNT_WRITE_MAX: 20,
	SECRET_READ_MAX: 30,
	EXPORT_MAX: 10,
	IMPORT_MAX: 5,
	BACKUP_LIST_MAX: 15,
	BACKUP_CREATE_MAX: 5,
	BACKUP_LIST_LIMIT_MAX: 50,
	BACKUP_LIST_DETAILS_LIMIT_MAX: 10,
	MAX_BATCH_ACCOUNTS: 50,
	MAX_IDS_PER_REQUEST: 32,
	MAX_CANDIDATES: 20,
	MAX_WAIT_MS: 10 * 1000,
});

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._-]{16,128}$/;

function bytesToBase64Url(bytes) {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 1) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateRandomSecretString(prefix) {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return `${prefix}${bytesToBase64Url(bytes)}`;
}

function buildTokenPrefix(plainToken) {
	return `${plainToken.slice(0, 11)}...${plainToken.slice(-4)}`;
}

function hexToBytes(hex) {
	if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
		return null;
	}
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i += 1) {
		out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

function constantTimeHexEqual(a, b) {
	const ba = hexToBytes(a);
	const bb = hexToBytes(b);
	if (!ba || !bb) {
		return false;
	}
	return timingSafeEqualBytes(ba, bb);
}

/**
 * Compute credential material fingerprint for whitelist binding.
 * Uses HMAC-SHA256 derived from ENCRYPTION_KEY when configured, else SHA-256.
 */
export async function computeCredentialFingerprint(record, env) {
	const type = String(record?.type || 'TOTP')
		.trim()
		.toUpperCase();
	const normalizedSecret = String(record?.secret || '')
		.replace(/\s+/g, '')
		.toUpperCase();
	const digits = type === 'STEAM' ? 5 : Number(record?.digits) || 6;
	const algorithm = String(record?.algorithm || 'SHA1')
		.trim()
		.toUpperCase()
		.replace(/-/g, '');
	const periodOrHotp = type === 'HOTP' ? 'hotp' : type === 'STEAM' ? 30 : Number(record?.period) || 30;
	const payload = JSON.stringify([type, normalizedSecret, digits, algorithm, periodOrHotp]);
	const payloadBytes = new TextEncoder().encode(payload);

	if (typeof env?.ENCRYPTION_KEY === 'string' && env.ENCRYPTION_KEY.trim()) {
		const keyMaterial = new TextEncoder().encode(`2fa-agent-fingerprint-v1:${env.ENCRYPTION_KEY}`);
		const derivedKeyBytes = await crypto.subtle.digest('SHA-256', keyMaterial);
		const hmacKey = await crypto.subtle.importKey('raw', derivedKeyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
		const sig = await crypto.subtle.sign('HMAC', hmacKey, payloadBytes);
		return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
	}
	return sha256Hex(payload);
}

function isValidAllowedAccountsValue(value) {
	if (value === null) {
		return true;
	}
	if (!Array.isArray(value)) {
		return false;
	}
	for (const entry of value) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
			return false;
		}
		if (typeof entry.id !== 'string' || !entry.id || typeof entry.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(entry.fingerprint)) {
			return false;
		}
	}
	return true;
}

function validateStoredTokenRecord(record) {
	if (!record || typeof record !== 'object' || Array.isArray(record)) {
		return false;
	}
	if (!Object.prototype.hasOwnProperty.call(record, 'allowedAccounts')) {
		return false;
	}
	if (
		typeof record.id !== 'string' ||
		!record.id ||
		typeof record.name !== 'string' ||
		!record.name ||
		typeof record.tokenPrefix !== 'string' ||
		!record.tokenPrefix ||
		typeof record.tokenHash !== 'string' ||
		!/^[0-9a-f]{64}$/.test(record.tokenHash) ||
		!isValidAllowedAccountsValue(record.allowedAccounts) ||
		typeof record.allowHotpAdvance !== 'boolean' ||
		(record.allowAccountWrite !== undefined && typeof record.allowAccountWrite !== 'boolean') ||
		(record.allowAccountImportBackup !== undefined && typeof record.allowAccountImportBackup !== 'boolean') ||
		(record.allowSecretRead !== undefined && typeof record.allowSecretRead !== 'boolean') ||
		(record.allowTokenManage !== undefined && typeof record.allowTokenManage !== 'boolean') ||
		!(record.expiresAt === null || (typeof record.expiresAt === 'string' && Number.isFinite(Date.parse(record.expiresAt)))) ||
		typeof record.createdAt !== 'string' ||
		!Number.isFinite(Date.parse(record.createdAt))
	) {
		return false;
	}
	return true;
}

/**
 * Load all stored agent tokens from ConsistentKV (fail-closed on decryption or schema error).
 */
export async function loadAgentTokensStrict(env) {
	const raw = await env.SECRETS_KV.get(KV_KEYS.AGENT_TOKENS, 'text');
	if (raw === null || raw === undefined) {
		return [];
	}
	let parsed;
	if (isEncrypted(raw)) {
		if (!env.ENCRYPTION_KEY) {
			throw new Error('AGENT_TOKENS_DECRYPT_KEY_MISSING');
		}
		parsed = await decryptData(raw, env);
	} else {
		parsed = JSON.parse(raw);
	}
	if (!Array.isArray(parsed)) {
		throw new Error('AGENT_TOKENS_CORRUPT');
	}
	for (const record of parsed) {
		if (!validateStoredTokenRecord(record)) {
			throw new Error('AGENT_TOKENS_SCHEMA_INVALID');
		}
	}
	return parsed;
}

export async function saveAgentTokensStrict(env, tokens) {
	for (const record of tokens) {
		if (!validateStoredTokenRecord(record)) {
			throw new Error('AGENT_TOKENS_SCHEMA_INVALID');
		}
	}
	const stored = env.ENCRYPTION_KEY ? await encryptData(tokens, env) : JSON.stringify(tokens);
	await env.SECRETS_KV.put(KV_KEYS.AGENT_TOKENS, stored);
}

function toPublicTokenRecord(record, lastUsedAt = null, now = Date.now()) {
	const caps = readTokenCapabilities(record);
	return {
		id: record.id,
		name: record.name,
		tokenPrefix: record.tokenPrefix,
		allowedAccountIds: record.allowedAccounts === null ? null : record.allowedAccounts.map((item) => item.id),
		scopeMode: record.allowedAccounts === null ? 'all' : 'whitelist',
		...caps,
		expiresAt: record.expiresAt,
		expired: Boolean(record.expiresAt && Date.parse(record.expiresAt) <= now),
		createdAt: record.createdAt,
		lastUsedAt: lastUsedAt ?? null,
	};
}

async function deleteStorageByPrefix(storage, prefix) {
	const map = await storage.list({ prefix });
	if (map.size === 0) {
		return 0;
	}
	const keys = [...map.keys()];
	// DO storage.delete accepts up to 128 keys per batch
	for (let i = 0; i < keys.length; i += 128) {
		await storage.delete(keys.slice(i, i + 128));
	}
	return keys.length;
}

// =============================================================================
// Admin Password-Change Fence & Stage-A Revoke Intent Recovery
// =============================================================================

async function loadAdminState(storage) {
	const existing = await storage.get(AGENT_STORAGE_PREFIXES.ADMIN_STATE);
	if (!existing || typeof existing !== 'object') {
		return null;
	}
	return {
		activePasswordDigest: typeof existing.activePasswordDigest === 'string' ? existing.activePasswordDigest : null,
		pendingPasswordDigest: typeof existing.pendingPasswordDigest === 'string' ? existing.pendingPasswordDigest : null,
		abortedPendingDigest: typeof existing.abortedPendingDigest === 'string' ? existing.abortedPendingDigest : null,
		retiredDigests: Array.isArray(existing.retiredDigests) ? existing.retiredDigests.slice(0, AGENT_LIMITS.MAX_RETIRED_DIGESTS) : [],
		freezeStartedAt: Number.isFinite(existing.freezeStartedAt) ? existing.freezeStartedAt : null,
		revokeIntent:
			existing.revokeIntent && typeof existing.revokeIntent === 'object'
				? {
						active: existing.revokeIntent.active === true,
						completed: existing.revokeIntent.completed === true,
						generation: Number.isInteger(existing.revokeIntent.generation) ? existing.revokeIntent.generation : 0,
					}
				: { active: false, completed: true, generation: 0 },
	};
}

async function saveAdminState(storage, adminState) {
	await storage.put(AGENT_STORAGE_PREFIXES.ADMIN_STATE, adminState);
}

function pushRetiredDigest(list, digest) {
	if (!digest) {
		return list;
	}
	const filtered = list.filter((item) => item !== digest);
	filtered.unshift(digest);
	return filtered.slice(0, AGENT_LIMITS.MAX_RETIRED_DIGESTS);
}

/**
 * Idempotently finish any pending Stage-A revokeAll intent before allowing ANY
 * Agent read, pairing exchange, or admin management write.
 * Fail-closed (throws / returns 503) if cleanup cannot be confirmed.
 */
export async function ensurePendingRevokeCompleted(storage, env) {
	const adminState = await loadAdminState(storage);
	if (!adminState?.revokeIntent?.active || adminState.revokeIntent.completed) {
		return adminState;
	}
	await saveAgentTokensStrict(env, []);
	await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.PAIRING);
	await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.USAGE);
	await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.HOTP_IDEM);
	await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.WAIT_LEASE);
	adminState.revokeIntent = {
		...adminState.revokeIntent,
		active: false,
		completed: true,
	};
	await saveAdminState(storage, adminState);
	return adminState;
}

/**
 * Resolve & enforce admin password digest rules (v4 §2.1 #3 + Opus R2 P2 #2).
 */
export async function resolveAdminPasswordDigest(storage, digest, { mutating = true, now = Date.now() } = {}) {
	if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
		return { ok: false, status: 401, code: 'ADMIN_DIGEST_MISSING', message: '管理员会话身份无效' };
	}

	let adminState = await loadAdminState(storage);
	// Rule 1: Bootstrap on first deploy
	if (!adminState || !adminState.activePasswordDigest) {
		adminState = {
			activePasswordDigest: digest,
			pendingPasswordDigest: null,
			abortedPendingDigest: null,
			retiredDigests: [],
			freezeStartedAt: null,
			revokeIntent: { active: false, completed: true, generation: 0 },
		};
		await saveAdminState(storage, adminState);
		return { ok: true, adminState };
	}

	// Rule 2: Auto-commit if digest matches pending (higher priority) or abortedPending (only when pending is null)
	if (adminState.pendingPasswordDigest && constantTimeHexEqual(digest, adminState.pendingPasswordDigest)) {
		adminState.retiredDigests = pushRetiredDigest(adminState.retiredDigests, adminState.activePasswordDigest);
		adminState.activePasswordDigest = adminState.pendingPasswordDigest;
		adminState.pendingPasswordDigest = null;
		adminState.abortedPendingDigest = null;
		adminState.freezeStartedAt = null;
		await saveAdminState(storage, adminState);
		return { ok: true, adminState };
	}
	if (
		!adminState.pendingPasswordDigest &&
		adminState.abortedPendingDigest &&
		constantTimeHexEqual(digest, adminState.abortedPendingDigest)
	) {
		adminState.retiredDigests = pushRetiredDigest(adminState.retiredDigests, adminState.activePasswordDigest);
		adminState.activePasswordDigest = adminState.abortedPendingDigest;
		adminState.abortedPendingDigest = null;
		adminState.freezeStartedAt = null;
		await saveAdminState(storage, adminState);
		return { ok: true, adminState };
	}

	// Rule 3: Retired digest -> immediate 401
	if (adminState.retiredDigests.some((old) => constantTimeHexEqual(digest, old))) {
		return { ok: false, status: 401, code: 'ADMIN_SESSION_RETIRED', message: '密码已更新，请重新登录' };
	}

	// Rule 4: Active digest
	if (constantTimeHexEqual(digest, adminState.activePasswordDigest)) {
		if (adminState.pendingPasswordDigest === null) {
			return { ok: true, adminState };
		}
		if (!mutating) {
			return { ok: true, adminState };
		}
		if (adminState.freezeStartedAt !== null && now - adminState.freezeStartedAt >= AGENT_LIMITS.PASSWORD_FREEZE_CRASH_RECOVERY_MS) {
			// Crash self-heal after >= 120s: move pending to abortedPending so late new-password session can still auto-commit
			adminState.abortedPendingDigest = adminState.pendingPasswordDigest;
			adminState.pendingPasswordDigest = null;
			adminState.freezeStartedAt = null;
			await saveAdminState(storage, adminState);
			return { ok: true, adminState };
		}
		return { ok: false, status: 409, code: 'PASSWORD_CHANGE_IN_PROGRESS', message: '当前请求正在执行密码修改，请稍后重试' };
	}

	// Unknown digest during active freeze -> 409
	if (adminState.pendingPasswordDigest !== null) {
		return { ok: false, status: 409, code: 'PASSWORD_CHANGE_IN_PROGRESS', message: '当前请求正在执行密码修改，请稍后重试' };
	}

	// Rule 5: Out-of-band password rotation (e.g., rollback + password change + re-upgrade)
	adminState.retiredDigests = pushRetiredDigest(adminState.retiredDigests, adminState.activePasswordDigest);
	adminState.activePasswordDigest = digest;
	adminState.abortedPendingDigest = null;
	adminState.freezeStartedAt = null;
	await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.PAIRING);
	await saveAdminState(storage, adminState);
	return { ok: true, adminState };
}

export async function beginPasswordChangeInStore(storage, env, { currentPasswordDigest, newPasswordDigest, revokeAgentTokens = false }) {
	await ensurePendingRevokeCompleted(storage, env);
	const resolved = await resolveAdminPasswordDigest(storage, currentPasswordDigest, { mutating: true });
	if (!resolved.ok) {
		return resolved;
	}
	const adminState = resolved.adminState;
	const now = Date.now();
	adminState.pendingPasswordDigest = newPasswordDigest;
	adminState.freezeStartedAt = now;
	if (revokeAgentTokens) {
		adminState.revokeIntent = {
			active: true,
			completed: false,
			generation: (adminState.revokeIntent?.generation || 0) + 1,
		};
	}
	await saveAdminState(storage, adminState);

	try {
		if (revokeAgentTokens) {
			await ensurePendingRevokeCompleted(storage, env);
		} else {
			// Always invalidate outstanding pairings when password is changing
			await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.PAIRING);
		}
	} catch (stageAError) {
		// Stage B has NOT started yet (we are still inside the synchronous DO turn).
		// Clear pendingPasswordDigest & freezeStartedAt so a transient Stage-A failure
		// does not leave a 120s false 409 freeze, while KEEPING revokeIntent intact
		// so fail-closed retry completes token revocation before any later operation.
		adminState.pendingPasswordDigest = null;
		adminState.freezeStartedAt = null;
		await saveAdminState(storage, adminState).catch(() => {});
		throw stageAError;
	}
	return { ok: true };
}

export async function abortPasswordChangeInStore(storage, env, { newPasswordDigest }) {
	await ensurePendingRevokeCompleted(storage, env);
	const adminState = await loadAdminState(storage);
	if (!adminState) {
		return { ok: true };
	}
	if (
		adminState.pendingPasswordDigest &&
		(!newPasswordDigest || constantTimeHexEqual(adminState.pendingPasswordDigest, newPasswordDigest))
	) {
		adminState.abortedPendingDigest = adminState.pendingPasswordDigest;
		adminState.pendingPasswordDigest = null;
		adminState.freezeStartedAt = null;
		await saveAdminState(storage, adminState);
	}
	return { ok: true };
}

export async function commitPasswordChangeInStore(storage, env, { newPasswordDigest }) {
	await ensurePendingRevokeCompleted(storage, env);
	const adminState = await loadAdminState(storage);
	if (!adminState) {
		await saveAdminState(storage, {
			activePasswordDigest: newPasswordDigest,
			pendingPasswordDigest: null,
			abortedPendingDigest: null,
			retiredDigests: [],
			freezeStartedAt: null,
			revokeIntent: { active: false, completed: true, generation: 0 },
		});
		return { ok: true };
	}
	if (adminState.activePasswordDigest && !constantTimeHexEqual(adminState.activePasswordDigest, newPasswordDigest)) {
		adminState.retiredDigests = pushRetiredDigest(adminState.retiredDigests, adminState.activePasswordDigest);
	}
	adminState.activePasswordDigest = newPasswordDigest;
	adminState.pendingPasswordDigest = null;
	adminState.abortedPendingDigest = null;
	adminState.freezeStartedAt = null;
	await saveAdminState(storage, adminState);
	return { ok: true };
}

// =============================================================================
// Atomic DO Rate Limiting & Concurrent Wait Leases
// =============================================================================

async function readSlidingWindowTimestamps(storage, key, windowMs, now) {
	const raw = await storage.get(key);
	const list = Array.isArray(raw) ? raw : [];
	return list.filter((ts) => typeof ts === 'number' && now - ts < windowMs);
}

export async function checkAuthFailLimitReadOnly(storage, clientIp, now = Date.now()) {
	const key = `${AGENT_STORAGE_PREFIXES.RATE_LIMIT}fail:${clientIp}`;
	const recent = await readSlidingWindowTimestamps(storage, key, AGENT_LIMITS.AUTH_FAIL_WINDOW_MS, now);
	if (recent.length >= AGENT_LIMITS.AUTH_FAIL_MAX) {
		const resetAt = recent[0] + AGENT_LIMITS.AUTH_FAIL_WINDOW_MS;
		return {
			allowed: false,
			limit: AGENT_LIMITS.AUTH_FAIL_MAX,
			remaining: 0,
			retryAfter: Math.max(1, Math.ceil((resetAt - now) / 1000)),
			resetAt,
		};
	}
	return {
		allowed: true,
		limit: AGENT_LIMITS.AUTH_FAIL_MAX,
		remaining: AGENT_LIMITS.AUTH_FAIL_MAX - recent.length,
		retryAfter: 0,
		resetAt: now + AGENT_LIMITS.AUTH_FAIL_WINDOW_MS,
	};
}

export async function recordAuthFailure(storage, clientIp, now = Date.now()) {
	const key = `${AGENT_STORAGE_PREFIXES.RATE_LIMIT}fail:${clientIp}`;
	const recent = await readSlidingWindowTimestamps(storage, key, AGENT_LIMITS.AUTH_FAIL_WINDOW_MS, now);
	recent.push(now);
	await storage.put(key, recent);
}

export async function consumeRateLimitBucket(storage, bucketKey, maxAttempts, windowMs, cost = 1, now = Date.now()) {
	const key = `${AGENT_STORAGE_PREFIXES.RATE_LIMIT}${bucketKey}`;
	const recent = await readSlidingWindowTimestamps(storage, key, windowMs, now);
	const units = Math.max(1, Math.floor(cost));
	if (recent.length + units > maxAttempts) {
		const resetAt = (recent[0] ?? now) + windowMs;
		return {
			allowed: false,
			limit: maxAttempts,
			remaining: Math.max(0, maxAttempts - recent.length),
			retryAfter: Math.max(1, Math.ceil((resetAt - now) / 1000)),
			resetAt,
		};
	}
	for (let i = 0; i < units; i += 1) {
		recent.push(now);
	}
	await storage.put(key, recent);
	return {
		allowed: true,
		limit: maxAttempts,
		remaining: Math.max(0, maxAttempts - recent.length),
		retryAfter: 0,
		resetAt: now + windowMs,
	};
}

export async function acquireWaitLease(storage, tokenId, now = Date.now()) {
	const key = `${AGENT_STORAGE_PREFIXES.WAIT_LEASE}${tokenId}`;
	const existing = await storage.get(key);
	const active = (Array.isArray(existing) ? existing : []).filter(
		(entry) => entry && typeof entry.id === 'string' && typeof entry.expiresAt === 'number' && entry.expiresAt > now,
	);
	if (active.length >= AGENT_LIMITS.MAX_CONCURRENT_WAITS_PER_TOKEN) {
		if (active.length !== (Array.isArray(existing) ? existing.length : 0)) {
			await storage.put(key, active);
		}
		return { acquired: false };
	}
	const leaseId = crypto.randomUUID();
	active.push({ id: leaseId, expiresAt: now + AGENT_LIMITS.WAIT_LEASE_TTL_MS });
	await storage.put(key, active);
	return { acquired: true, leaseId };
}

export async function releaseWaitLease(storage, tokenId, leaseId, now = Date.now()) {
	const key = `${AGENT_STORAGE_PREFIXES.WAIT_LEASE}${tokenId}`;
	const existing = await storage.get(key);
	if (!Array.isArray(existing)) {
		return;
	}
	const next = existing.filter((entry) => entry && entry.id !== leaseId && entry.expiresAt > now);
	if (next.length === 0) {
		await storage.delete(key);
	} else {
		await storage.put(key, next);
	}
}

export async function cleanupExpiredAgentStorage(storage, env, now = Date.now()) {
	let deleted = 0;
	// 1. Expired pairings
	const pairings = await storage.list({ prefix: AGENT_STORAGE_PREFIXES.PAIRING });
	const expiredPairings = [];
	for (const [key, value] of pairings) {
		if (!value || typeof value.expiresAt !== 'number' || value.expiresAt <= now) {
			expiredPairings.push(key);
		}
	}
	for (let i = 0; i < expiredPairings.length; i += 128) {
		await storage.delete(expiredPairings.slice(i, i + 128));
	}
	deleted += expiredPairings.length;

	// 2. Expired HOTP idempotency records
	const idems = await storage.list({ prefix: AGENT_STORAGE_PREFIXES.HOTP_IDEM });
	const expiredIdems = [];
	for (const [key, value] of idems) {
		if (!value || typeof value.expiresAt !== 'number' || value.expiresAt <= now) {
			expiredIdems.push(key);
		}
	}
	for (let i = 0; i < expiredIdems.length; i += 128) {
		await storage.delete(expiredIdems.slice(i, i + 128));
	}
	deleted += expiredIdems.length;

	// 3. Stale rate-limit buckets (> 5 min without entries)
	const limits = await storage.list({ prefix: AGENT_STORAGE_PREFIXES.RATE_LIMIT });
	const staleLimits = [];
	for (const [key, value] of limits) {
		const fresh = Array.isArray(value) ? value.filter((ts) => typeof ts === 'number' && now - ts < AGENT_LIMITS.TOKEN_READ_WINDOW_MS) : [];
		if (fresh.length === 0) {
			staleLimits.push(key);
		}
	}
	for (let i = 0; i < staleLimits.length; i += 128) {
		await storage.delete(staleLimits.slice(i, i + 128));
	}
	deleted += staleLimits.length;

	// 4. Expired wait leases
	const leases = await storage.list({ prefix: AGENT_STORAGE_PREFIXES.WAIT_LEASE });
	const expiredLeases = [];
	for (const [key, value] of leases) {
		const active = Array.isArray(value) ? value.filter((e) => e && typeof e.expiresAt === 'number' && e.expiresAt > now) : [];
		if (active.length === 0) {
			expiredLeases.push(key);
		}
	}
	for (let i = 0; i < expiredLeases.length; i += 128) {
		await storage.delete(expiredLeases.slice(i, i + 128));
	}
	deleted += expiredLeases.length;

	// 5. Orphan usage records
	try {
		const tokens = await loadAgentTokensStrict(env);
		const tokenIds = new Set(tokens.map((t) => t.id));
		const usages = await storage.list({ prefix: AGENT_STORAGE_PREFIXES.USAGE });
		const orphanUsages = [];
		for (const [key] of usages) {
			const id = key.slice(AGENT_STORAGE_PREFIXES.USAGE.length);
			if (!tokenIds.has(id)) {
				orphanUsages.push(key);
			}
		}
		for (let i = 0; i < orphanUsages.length; i += 128) {
			await storage.delete(orphanUsages.slice(i, i + 128));
		}
		deleted += orphanUsages.length;
	} catch {
		// ignore if tokens unreadable during cleanup
	}

	return { deleted };
}

// =============================================================================
// Whitelist Resolution & Pruning on Secret Mutations
// =============================================================================

async function buildSecretsIndex(env) {
	const allSecrets = await getAllSecrets(env);
	const usable = [];
	const byId = new Map();
	const fingerprints = new Map();
	for (const secret of allSecrets) {
		if (!isUsableSecretRecordForAgent(secret)) {
			continue;
		}
		const id = normalizeId(secret.id);
		const fp = await computeCredentialFingerprint(secret, env);
		usable.push(secret);
		byId.set(id, secret);
		fingerprints.set(id, fp);
	}
	return { usable, byId, fingerprints };
}

function extractAllowedAccountsField(payload) {
	const hasCanonical = Object.prototype.hasOwnProperty.call(payload || {}, 'allowedAccounts');
	const hasAlias = Object.prototype.hasOwnProperty.call(payload || {}, 'allowedAccountIds');
	if (hasCanonical && hasAlias) {
		return { ok: false, provided: true, error: 'allowedAccounts 与 allowedAccountIds 不能同时指定' };
	}
	if (hasCanonical) {
		return { ok: true, provided: true, value: payload.allowedAccounts };
	}
	if (hasAlias) {
		return { ok: true, provided: true, value: payload.allowedAccountIds };
	}
	return { ok: true, provided: false, value: null };
}

async function resolveAllowedAccountsInput(rawAllowedAccountIds, env) {
	if (rawAllowedAccountIds === null) {
		return { ok: true, allowedAccounts: null };
	}
	if (!Array.isArray(rawAllowedAccountIds)) {
		return { ok: false, error: 'allowedAccountIds 必须是 null 或账户 ID 数组' };
	}
	const { byId, fingerprints } = await buildSecretsIndex(env);
	const seen = new Set();
	const result = [];
	for (const rawId of rawAllowedAccountIds) {
		const id = normalizeId(rawId);
		if (!id || !byId.has(id)) {
			return { ok: false, error: `白名单包含不存在或不可用的账户 ID: ${String(rawId)}` };
		}
		if (!seen.has(id)) {
			seen.add(id);
			result.push({ id, fingerprint: fingerprints.get(id) });
		}
	}
	return { ok: true, allowedAccounts: result };
}

/**
 * Best-effort pruning of token whitelists after secret update/delete/restore inside SecretsStore.
 * Keeps empty array [] as [] (zero privilege), never upgrades to null.
 */
export async function pruneTokenWhitelistsForSecrets(env) {
	let tokens;
	try {
		tokens = await loadAgentTokensStrict(env);
	} catch {
		return;
	}
	if (tokens.length === 0) {
		return;
	}
	const { fingerprints } = await buildSecretsIndex(env);
	let changed = false;
	const nextTokens = tokens.map((token) => {
		if (token.allowedAccounts === null) {
			return token;
		}
		const filtered = token.allowedAccounts.filter((entry) => fingerprints.get(entry.id) === entry.fingerprint);
		if (filtered.length !== token.allowedAccounts.length) {
			changed = true;
			return { ...token, allowedAccounts: filtered };
		}
		return token;
	});
	if (changed) {
		await saveAgentTokensStrict(env, nextTokens);
	}
}

function parseExpiryInput({ expiresAt, expiresInDays }, now = Date.now()) {
	if (expiresAt !== undefined && expiresInDays !== undefined && expiresAt !== null && expiresInDays !== null) {
		return { ok: false, error: 'expiresAt 与 expiresInDays 不能同时指定' };
	}
	if (expiresInDays !== undefined && expiresInDays !== null) {
		const days = Number(expiresInDays);
		if (!Number.isInteger(days) || days < 1 || days > AGENT_LIMITS.MAX_EXPIRY_DAYS) {
			return { ok: false, error: `有效期天数必须在 1~${AGENT_LIMITS.MAX_EXPIRY_DAYS} 之间` };
		}
		return { ok: true, expiresAt: new Date(now + days * 24 * 60 * 60 * 1000).toISOString() };
	}
	if (expiresAt === undefined || expiresAt === null || expiresAt === '') {
		return { ok: true, expiresAt: null };
	}
	if (typeof expiresAt !== 'string') {
		return { ok: false, error: 'expiresAt 必须是 ISO 时间字符串或 null' };
	}
	const parsed = Date.parse(expiresAt);
	if (!Number.isFinite(parsed) || parsed <= now) {
		return { ok: false, error: '过期时间必须是有效的未来时间' };
	}
	return { ok: true, expiresAt: new Date(parsed).toISOString() };
}

// =============================================================================
// Admin Token CRUD & Pairing Creation (Inside DO)
// =============================================================================

async function getLiveAdminPasswordDigest(env) {
	const storedPasswordHash = await env.SECRETS_KV?.get?.('user_password');
	if (!storedPasswordHash) {
		return { ok: false, status: 503, code: 'ADMIN_PASSWORD_UNSET', message: '未配置管理员密码，操作被拒绝' };
	}
	return { ok: true, digest: await sha256Hex(storedPasswordHash) };
}

async function authorizeAdminOrTokenManager(storage, env, { verifiedPasswordDigest, bearerToken, clientIp = 'unknown', mutating = false }) {
	await ensurePendingRevokeCompleted(storage, env);
	if (verifiedPasswordDigest) {
		const adminCheck = await resolveAdminPasswordDigest(storage, verifiedPasswordDigest, { mutating });
		if (!adminCheck.ok) {
			return adminCheck;
		}
		return { ok: true, kind: 'admin', adminState: adminCheck.adminState, callerToken: null };
	}
	const livePassword = await getLiveAdminPasswordDigest(env);
	if (!livePassword.ok) {
		return livePassword;
	}
	const adminCheck = await resolveAdminPasswordDigest(storage, livePassword.digest, { mutating });
	if (!adminCheck.ok) {
		return adminCheck;
	}
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: false });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowTokenManage) {
		return { ok: false, status: 403, code: 'TOKEN_MANAGE_FORBIDDEN', message: '当前 Agent Token 未授予 Token 管理权限' };
	}
	return { ok: true, kind: 'token', adminState: adminCheck.adminState, callerToken: auth.token };
}

function checkTokenPrivilegeEscalation(callerToken, targetCaps, targetAllowedAccounts, targetExpiresAt = null) {
	if (!callerToken) {
		return { ok: true };
	}
	const callerCaps = readTokenCapabilities(callerToken);
	for (const key of AGENT_CAPABILITY_KEYS) {
		if (targetCaps[key] === true && callerCaps[key] !== true) {
			return {
				ok: false,
				status: 403,
				code: 'CAPABILITY_ESCALATION',
				message: `无法授予超出当前 Token 权限的开关: ${key}`,
			};
		}
	}
	if (callerToken.allowedAccounts !== null) {
		if (targetAllowedAccounts === null) {
			return {
				ok: false,
				status: 403,
				code: 'SCOPE_ESCALATION',
				message: '白名单 Token 不能创建或修改为全部账户范围',
			};
		}
		const callerAllowed = new Map(callerToken.allowedAccounts.map((item) => [item.id, item.fingerprint]));
		for (const entry of targetAllowedAccounts) {
			if (callerAllowed.get(entry.id) !== entry.fingerprint) {
				return {
					ok: false,
					status: 403,
					code: 'SCOPE_ESCALATION',
					message: `白名单包含超出当前 Token 权限的账户: ${entry.id}`,
				};
			}
		}
	}
	if (callerToken.expiresAt !== null && callerToken.expiresAt !== undefined) {
		const callerExpiryMs = Date.parse(callerToken.expiresAt);
		if (!Number.isFinite(callerExpiryMs)) {
			return {
				ok: false,
				status: 403,
				code: 'EXPIRY_ESCALATION',
				message: '当前 Token 有效期异常，拒绝签发或修改目标 Token',
			};
		}
		if (targetExpiresAt === null || targetExpiresAt === undefined) {
			return {
				ok: false,
				status: 403,
				code: 'EXPIRY_ESCALATION',
				message: '有限期 Token 不能创建、修改或吊销永不过期的 Token',
			};
		}
		const targetExpiryMs = Date.parse(targetExpiresAt);
		if (!Number.isFinite(targetExpiryMs) || targetExpiryMs > callerExpiryMs) {
			return {
				ok: false,
				status: 403,
				code: 'EXPIRY_ESCALATION',
				message: '目标有效期不能晚于当前 Token 的有效期',
			};
		}
	}
	return { ok: true };
}

export async function listAgentTokensInStore(storage, env, { verifiedPasswordDigest, bearerToken, clientIp = 'unknown' }) {
	const actor = await authorizeAdminOrTokenManager(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, mutating: false });
	if (!actor.ok) {
		return actor;
	}
	const rate = await consumeRateLimitBucket(storage, `admin-read:${clientIp}`, 60, AGENT_LIMITS.ADMIN_OP_WINDOW_MS);
	if (!rate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '操作过于频繁，请稍后再试', rate };
	}
	const tokens = await loadAgentTokensStrict(env);
	const usageMap = await storage.list({ prefix: AGENT_STORAGE_PREFIXES.USAGE });
	const now = Date.now();
	const result = tokens.map((token) => {
		const usage = usageMap.get(`${AGENT_STORAGE_PREFIXES.USAGE}${token.id}`);
		return toPublicTokenRecord(token, usage?.lastUsedAt || null, now);
	});
	return { ok: true, status: 200, data: { ok: true, tokens: result, total: result.length, maxTokens: AGENT_LIMITS.MAX_TOKENS } };
}

export async function createAgentTokenInStore(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, payload }) {
	const actor = await authorizeAdminOrTokenManager(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, mutating: true });
	if (!actor.ok) {
		return actor;
	}
	const rate = await consumeRateLimitBucket(storage, `admin:${clientIp}`, AGENT_LIMITS.ADMIN_OP_MAX, AGENT_LIMITS.ADMIN_OP_WINDOW_MS);
	if (!rate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '操作过于频繁，请稍后再试', rate };
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return { ok: false, status: 400, code: 'INVALID_BODY', message: '请求体必须是 JSON 对象' };
	}

	const name = typeof payload.name === 'string' ? payload.name.trim() : '';
	if (!name || name.length > AGENT_LIMITS.MAX_NAME_LENGTH) {
		return { ok: false, status: 400, code: 'INVALID_NAME', message: `Token 名称必须在 1~${AGENT_LIMITS.MAX_NAME_LENGTH} 个字符之间` };
	}

	const hasExplicitExpiry =
		Object.prototype.hasOwnProperty.call(payload, 'expiresAt') || Object.prototype.hasOwnProperty.call(payload, 'expiresInDays');
	const expiry = parseExpiryInput(payload);
	if (!expiry.ok) {
		return { ok: false, status: 400, code: 'INVALID_EXPIRY', message: expiry.error };
	}
	let effectiveExpiresAt = expiry.expiresAt;
	if (!hasExplicitExpiry && actor.callerToken?.expiresAt) {
		effectiveExpiresAt = actor.callerToken.expiresAt;
	}

	const scopeField = extractAllowedAccountsField(payload);
	if (!scopeField.ok) {
		return { ok: false, status: 400, code: 'INVALID_SCOPE', message: scopeField.error };
	}
	if (!scopeField.provided) {
		return {
			ok: false,
			status: 400,
			code: 'INVALID_SCOPE',
			message: '创建 Token 必须显式指定 allowedAccounts（null 表示全部账户，或传入账户 ID 数组）',
		};
	}
	const scope = await resolveAllowedAccountsInput(scopeField.value, env);
	if (!scope.ok) {
		return { ok: false, status: 400, code: 'INVALID_SCOPE', message: scope.error };
	}

	const capsCheck = parseCapabilityFlagsStrict(payload);
	if (!capsCheck.ok) {
		return { ok: false, status: 400, code: 'INVALID_PARAM', message: capsCheck.error };
	}
	const caps = capsCheck.caps;
	const escalation = checkTokenPrivilegeEscalation(actor.callerToken, caps, scope.allowedAccounts, effectiveExpiresAt);
	if (!escalation.ok) {
		return escalation;
	}

	const tokens = await loadAgentTokensStrict(env);
	if (tokens.length >= AGENT_LIMITS.MAX_TOKENS) {
		return { ok: false, status: 400, code: 'TOKEN_LIMIT_REACHED', message: `Agent Token 数量已达上限（${AGENT_LIMITS.MAX_TOKENS}）` };
	}

	const plainToken = generateRandomSecretString(AGENT_TOKEN_PREFIX);
	const record = {
		id: crypto.randomUUID(),
		name,
		tokenPrefix: buildTokenPrefix(plainToken),
		tokenHash: await sha256Hex(plainToken),
		allowedAccounts: scope.allowedAccounts,
		...caps,
		expiresAt: effectiveExpiresAt,
		createdAt: new Date().toISOString(),
	};
	await saveAgentTokensStrict(env, [...tokens, record]);
	return {
		ok: true,
		status: 201,
		data: {
			ok: true,
			success: true,
			token: plainToken,
			record: toPublicTokenRecord(record, null),
		},
	};
}

export async function updateAgentTokenInStore(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, tokenId, payload }) {
	const actor = await authorizeAdminOrTokenManager(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, mutating: true });
	if (!actor.ok) {
		return actor;
	}
	const rate = await consumeRateLimitBucket(storage, `admin:${clientIp}`, AGENT_LIMITS.ADMIN_OP_MAX, AGENT_LIMITS.ADMIN_OP_WINDOW_MS);
	if (!rate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '操作过于频繁，请稍后再试', rate };
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return { ok: false, status: 400, code: 'INVALID_BODY', message: '请求体必须是 JSON 对象' };
	}

	const tokens = await loadAgentTokensStrict(env);
	const idx = tokens.findIndex((item) => item.id === tokenId);
	if (idx === -1) {
		return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: '找不到指定的 Agent Token' };
	}

	const current = tokens[idx];
	// Prevent weaker or shorter-lived delegated allowTokenManage tokens from modifying stronger/longer-lived tokens
	const currentCheck = checkTokenPrivilegeEscalation(
		actor.callerToken,
		readTokenCapabilities(current),
		current.allowedAccounts,
		current.expiresAt ?? null,
	);
	if (!currentCheck.ok) {
		return currentCheck;
	}

	const isSelfUpdate = Boolean(actor.callerToken && current.id === actor.callerToken.id);
	const hasExpiryMutation =
		Object.prototype.hasOwnProperty.call(payload, 'expiresAt') || Object.prototype.hasOwnProperty.call(payload, 'expiresInDays');
	const hasCapMutation = AGENT_CAPABILITY_KEYS.some((key) => Object.prototype.hasOwnProperty.call(payload, key));
	const scopeField = extractAllowedAccountsField(payload);
	if (!scopeField.ok) {
		return { ok: false, status: 400, code: 'INVALID_SCOPE', message: scopeField.error };
	}
	if (isSelfUpdate && (hasExpiryMutation || hasCapMutation || scopeField.provided)) {
		return {
			ok: false,
			status: 403,
			code: 'SELF_MODIFICATION_FORBIDDEN',
			message: '委派 Token 仅允许修改自身名称，禁止修改自身权限、范围或有效期',
		};
	}

	const next = { ...current, ...readTokenCapabilities(current) };

	if (Object.prototype.hasOwnProperty.call(payload, 'name')) {
		const name = typeof payload.name === 'string' ? payload.name.trim() : '';
		if (!name || name.length > AGENT_LIMITS.MAX_NAME_LENGTH) {
			return { ok: false, status: 400, code: 'INVALID_NAME', message: `Token 名称必须在 1~${AGENT_LIMITS.MAX_NAME_LENGTH} 个字符之间` };
		}
		next.name = name;
	}
	if (hasExpiryMutation) {
		const expiry = parseExpiryInput(payload);
		if (!expiry.ok) {
			return { ok: false, status: 400, code: 'INVALID_EXPIRY', message: expiry.error };
		}
		// Delegated token cannot extend target expiry beyond target's original expiry either
		if (actor.callerToken && current.expiresAt) {
			const currentExpiryMs = Date.parse(current.expiresAt);
			const nextExpiryMs = expiry.expiresAt ? Date.parse(expiry.expiresAt) : Infinity;
			if (!Number.isFinite(currentExpiryMs) || nextExpiryMs > currentExpiryMs) {
				return {
					ok: false,
					status: 403,
					code: 'EXPIRY_ESCALATION',
					message: '委派 Token 不能延长目标 Token 的既有有效期',
				};
			}
		}
		next.expiresAt = expiry.expiresAt;
	}
	if (scopeField.provided) {
		const scope = await resolveAllowedAccountsInput(scopeField.value, env);
		if (!scope.ok) {
			return { ok: false, status: 400, code: 'INVALID_SCOPE', message: scope.error };
		}
		next.allowedAccounts = scope.allowedAccounts;
	}
	for (const key of AGENT_CAPABILITY_KEYS) {
		if (Object.prototype.hasOwnProperty.call(payload, key)) {
			if (typeof payload[key] !== 'boolean') {
				return { ok: false, status: 400, code: 'INVALID_PARAM', message: `${key} 必须是布尔值` };
			}
			next[key] = payload[key];
		}
	}

	const escalation = checkTokenPrivilegeEscalation(
		actor.callerToken,
		readTokenCapabilities(next),
		next.allowedAccounts,
		next.expiresAt ?? null,
	);
	if (!escalation.ok) {
		return escalation;
	}

	const updatedTokens = tokens.slice();
	updatedTokens[idx] = next;
	await saveAgentTokensStrict(env, updatedTokens);
	const usage = await storage.get(`${AGENT_STORAGE_PREFIXES.USAGE}${next.id}`);
	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			success: true,
			record: toPublicTokenRecord(next, usage?.lastUsedAt || null),
		},
	};
}

export async function deleteAgentTokenInStore(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, tokenId, revokeAll = false }) {
	const actor = await authorizeAdminOrTokenManager(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, mutating: true });
	if (!actor.ok) {
		return actor;
	}
	const rate = await consumeRateLimitBucket(storage, `admin:${clientIp}`, AGENT_LIMITS.ADMIN_OP_MAX, AGENT_LIMITS.ADMIN_OP_WINDOW_MS);
	if (!rate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '操作过于频繁，请稍后再试', rate };
	}

	if (revokeAll) {
		if (actor.callerToken) {
			return { ok: false, status: 403, code: 'ADMIN_REQUIRED', message: '清空全部 Token 仅限管理员会话执行' };
		}
		await saveAgentTokensStrict(env, []);
		await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.USAGE);
		await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.PAIRING);
		await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.HOTP_IDEM);
		await deleteStorageByPrefix(storage, AGENT_STORAGE_PREFIXES.WAIT_LEASE);
		return { ok: true, status: 200, data: { ok: true, success: true, revokedAll: true } };
	}

	const tokens = await loadAgentTokensStrict(env);
	const targetToken = tokens.find((item) => item.id === tokenId);
	if (!targetToken) {
		return { ok: false, status: 404, code: 'TOKEN_NOT_FOUND', message: '找不到指定的 Agent Token' };
	}
	const targetCheck = checkTokenPrivilegeEscalation(
		actor.callerToken,
		readTokenCapabilities(targetToken),
		targetToken.allowedAccounts,
		targetToken.expiresAt ?? null,
	);
	if (!targetCheck.ok) {
		return targetCheck;
	}
	const nextTokens = tokens.filter((item) => item.id !== tokenId);
	await saveAgentTokensStrict(env, nextTokens);
	await storage.delete(`${AGENT_STORAGE_PREFIXES.USAGE}${tokenId}`);
	await storage.delete(`${AGENT_STORAGE_PREFIXES.WAIT_LEASE}${tokenId}`);
	await deleteStorageByPrefix(storage, `${AGENT_STORAGE_PREFIXES.HOTP_IDEM}${tokenId}:`);
	return { ok: true, status: 200, data: { ok: true, success: true, id: tokenId } };
}

export async function createPairingInStore(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, instanceOrigin, payload }) {
	const actor = await authorizeAdminOrTokenManager(storage, env, { verifiedPasswordDigest, bearerToken, clientIp, mutating: true });
	if (!actor.ok) {
		return actor;
	}
	const rate = await consumeRateLimitBucket(storage, `admin:${clientIp}`, AGENT_LIMITS.ADMIN_OP_MAX, AGENT_LIMITS.ADMIN_OP_WINDOW_MS);
	if (!rate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '操作过于频繁，请稍后再试', rate };
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return { ok: false, status: 400, code: 'INVALID_BODY', message: '请求体必须是 JSON 对象' };
	}

	const name = typeof payload.name === 'string' ? payload.name.trim() : '';
	if (!name || name.length > AGENT_LIMITS.MAX_NAME_LENGTH) {
		return { ok: false, status: 400, code: 'INVALID_NAME', message: `Token 名称必须在 1~${AGENT_LIMITS.MAX_NAME_LENGTH} 个字符之间` };
	}

	const hasExplicitExpiry =
		Object.prototype.hasOwnProperty.call(payload, 'tokenExpiresAt') || Object.prototype.hasOwnProperty.call(payload, 'tokenExpiresInDays');
	const expiry = parseExpiryInput({
		expiresAt: payload.tokenExpiresAt,
		expiresInDays: payload.tokenExpiresInDays,
	});
	if (!expiry.ok) {
		return { ok: false, status: 400, code: 'INVALID_EXPIRY', message: expiry.error };
	}
	let effectiveTokenExpiresAt = expiry.expiresAt;
	if (!hasExplicitExpiry && actor.callerToken?.expiresAt) {
		effectiveTokenExpiresAt = actor.callerToken.expiresAt;
	}

	const scopeField = extractAllowedAccountsField(payload);
	if (!scopeField.ok) {
		return { ok: false, status: 400, code: 'INVALID_SCOPE', message: scopeField.error };
	}
	if (!scopeField.provided) {
		return {
			ok: false,
			status: 400,
			code: 'INVALID_SCOPE',
			message: '创建配对码必须显式指定 allowedAccounts（null 表示全部账户，或传入账户 ID 数组）',
		};
	}
	const scope = await resolveAllowedAccountsInput(scopeField.value, env);
	if (!scope.ok) {
		return { ok: false, status: 400, code: 'INVALID_SCOPE', message: scope.error };
	}

	const capsCheck = parseCapabilityFlagsStrict(payload);
	if (!capsCheck.ok) {
		return { ok: false, status: 400, code: 'INVALID_PARAM', message: capsCheck.error };
	}
	const caps = capsCheck.caps;
	const escalation = checkTokenPrivilegeEscalation(actor.callerToken, caps, scope.allowedAccounts, effectiveTokenExpiresAt);
	if (!escalation.ok) {
		return escalation;
	}

	const originsCheck = validateAutofillOrigins(payload.autofillOrigins, instanceOrigin);
	if (!originsCheck.valid) {
		return { ok: false, status: 400, code: 'INVALID_ORIGINS', message: originsCheck.error };
	}

	const tokens = await loadAgentTokensStrict(env);
	if (tokens.length >= AGENT_LIMITS.MAX_TOKENS) {
		return { ok: false, status: 400, code: 'TOKEN_LIMIT_REACHED', message: `Agent Token 数量已达上限（${AGENT_LIMITS.MAX_TOKENS}）` };
	}

	const pairingCode = generateRandomSecretString(AGENT_PAIRING_PREFIX);
	const codeHash = await sha256Hex(pairingCode);
	const now = Date.now();
	const expiresAt = now + AGENT_LIMITS.PAIRING_TTL_MS;

	await storage.put(`${AGENT_STORAGE_PREFIXES.PAIRING}${codeHash}`, {
		template: {
			name,
			allowedAccounts: scope.allowedAccounts,
			...caps,
			tokenExpiresAt: effectiveTokenExpiresAt,
			autofillOrigins: originsCheck.origins,
		},
		instanceOrigin,
		passwordDigest: actor.adminState.activePasswordDigest,
		createdByTokenId: actor.callerToken?.id || null,
		createdAt: now,
		expiresAt,
	});

	return {
		ok: true,
		status: 201,
		data: {
			ok: true,
			success: true,
			pairingCode,
			instanceOrigin,
			expiresAt: new Date(expiresAt).toISOString(),
			ttlSeconds: Math.floor(AGENT_LIMITS.PAIRING_TTL_MS / 1000),
		},
	};
}

export async function exchangePairingInStore(storage, env, { clientIp, requestOrigin, pairingCode }) {
	await ensurePendingRevokeCompleted(storage, env);
	const now = Date.now();
	const failCheck = await checkAuthFailLimitReadOnly(storage, clientIp, now);
	if (!failCheck.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '认证失败次数过多，请稍后再试', rate: failCheck };
	}

	if (typeof pairingCode !== 'string' || !pairingCode.startsWith(AGENT_PAIRING_PREFIX) || pairingCode.length > 160) {
		await recordAuthFailure(storage, clientIp, now);
		return { ok: false, status: 401, code: 'INVALID_PAIRING_CODE', message: '配对码无效或已过期' };
	}

	const codeHash = await sha256Hex(pairingCode);
	const key = `${AGENT_STORAGE_PREFIXES.PAIRING}${codeHash}`;
	const pairing = await storage.get(key);
	if (!pairing || typeof pairing.expiresAt !== 'number' || pairing.expiresAt <= now) {
		if (pairing) {
			await storage.delete(key);
		}
		await recordAuthFailure(storage, clientIp, now);
		return { ok: false, status: 401, code: 'INVALID_PAIRING_CODE', message: '配对码无效或已过期' };
	}

	// Reconcile against live KV admin password hash & password-change freeze fence
	const livePassword = await getLiveAdminPasswordDigest(env);
	if (!livePassword.ok) {
		await storage.delete(key);
		return livePassword;
	}
	const adminCheck = await resolveAdminPasswordDigest(storage, livePassword.digest, { mutating: true });
	const adminState = adminCheck.ok ? adminCheck.adminState : null;
	if (
		!adminState ||
		adminState.pendingPasswordDigest !== null ||
		!adminState.activePasswordDigest ||
		!constantTimeHexEqual(pairing.passwordDigest, adminState.activePasswordDigest)
	) {
		await storage.delete(key);
		await recordAuthFailure(storage, clientIp, now);
		return { ok: false, status: 401, code: 'PAIRING_INVALIDATED', message: '配对码已失效，请重新生成' };
	}

	const tokens = await loadAgentTokensStrict(env);
	if (tokens.length >= AGENT_LIMITS.MAX_TOKENS) {
		return { ok: false, status: 400, code: 'TOKEN_LIMIT_REACHED', message: `Agent Token 数量已达上限（${AGENT_LIMITS.MAX_TOKENS}）` };
	}

	// If created by a delegated allowTokenManage token, re-verify creator is still active, unrevoked,
	// unexpired, and its live privileges/expiry still dominate the pairing template.
	if (pairing.createdByTokenId) {
		const creator = tokens.find((item) => item.id === pairing.createdByTokenId);
		const creatorExpired = creator?.expiresAt ? Date.parse(creator.expiresAt) <= now : false;
		if (!creator || creatorExpired || !readTokenCapabilities(creator).allowTokenManage) {
			await storage.delete(key);
			await recordAuthFailure(storage, clientIp, now);
			return { ok: false, status: 401, code: 'PAIRING_INVALIDATED', message: '签发该配对码的委派 Token 已失效' };
		}
		const recheck = checkTokenPrivilegeEscalation(
			creator,
			readTokenCapabilities(pairing.template),
			pairing.template?.allowedAccounts ?? null,
			pairing.template?.tokenExpiresAt ?? null,
		);
		if (!recheck.ok) {
			await storage.delete(key);
			await recordAuthFailure(storage, clientIp, now);
			return { ok: false, status: 401, code: 'PAIRING_INVALIDATED', message: '配对码模板超出签发者当前权限或有效期' };
		}
	}

	// Re-validate template allowedAccounts against live secret fingerprints
	let liveAllowedAccounts = null;
	if (Array.isArray(pairing.template?.allowedAccounts)) {
		const { fingerprints } = await buildSecretsIndex(env);
		liveAllowedAccounts = pairing.template.allowedAccounts.filter((entry) => fingerprints.get(entry.id) === entry.fingerprint);
	}

	// Re-validate autofillOrigins before issuing
	const originsCheck = validateAutofillOrigins(pairing.template?.autofillOrigins, pairing.instanceOrigin || requestOrigin);
	if (!originsCheck.valid) {
		await storage.delete(key);
		return { ok: false, status: 400, code: 'INVALID_ORIGINS', message: originsCheck.error };
	}

	// Consume pairing record FIRST so concurrent/retry exchange can never mint twice
	await storage.delete(key);

	const plainToken = generateRandomSecretString(AGENT_TOKEN_PREFIX);
	const record = {
		id: crypto.randomUUID(),
		name: pairing.template.name,
		tokenPrefix: buildTokenPrefix(plainToken),
		tokenHash: await sha256Hex(plainToken),
		allowedAccounts: liveAllowedAccounts,
		...readTokenCapabilities(pairing.template),
		expiresAt: pairing.template.tokenExpiresAt ?? null,
		createdAt: new Date(now).toISOString(),
	};

	// Persist tokenHash BEFORE returning plaintext token; if write fails, throw 503 and never return plaintext
	await saveAgentTokensStrict(env, [...tokens, record]);

	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			success: true,
			instanceOrigin: pairing.instanceOrigin || requestOrigin,
			agentToken: plainToken,
			record: toPublicTokenRecord(record, null),
			autofillOrigins: originsCheck.origins,
		},
	};
}

// =============================================================================
// Agent Bearer Authentication, Account Resolution, OTP & HOTP Execution
// =============================================================================

async function authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost = 1, chargeRate = true, now = Date.now() }) {
	await ensurePendingRevokeCompleted(storage, env);
	const failCheck = await checkAuthFailLimitReadOnly(storage, clientIp, now);
	if (!failCheck.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '认证失败次数过多，请稍后再试', rate: failCheck };
	}

	if (!bearerToken) {
		await recordAuthFailure(storage, clientIp, now);
		return { ok: false, status: 401, code: 'AUTH_REQUIRED', message: '缺少有效的 Agent Bearer Token' };
	}

	const tokens = await loadAgentTokensStrict(env);
	const candidateHash = await sha256Hex(bearerToken);
	let matched = null;
	for (const record of tokens) {
		if (constantTimeHexEqual(record.tokenHash, candidateHash)) {
			matched = record;
		}
	}

	if (!matched) {
		await recordAuthFailure(storage, clientIp, now);
		return { ok: false, status: 401, code: 'INVALID_TOKEN', message: '无效或已过期的 Agent Token' };
	}
	if (matched.expiresAt !== null && Date.parse(matched.expiresAt) <= now) {
		await recordAuthFailure(storage, clientIp, now);
		return { ok: false, status: 401, code: 'TOKEN_EXPIRED', message: '无效或已过期的 Agent Token' };
	}

	if (chargeRate) {
		const readRate = await consumeRateLimitBucket(
			storage,
			`read:${matched.id}`,
			AGENT_LIMITS.TOKEN_READ_MAX,
			AGENT_LIMITS.TOKEN_READ_WINDOW_MS,
			rateCost,
			now,
		);
		if (!readRate.allowed) {
			return { ok: false, status: 429, code: 'RATE_LIMITED', message: '取码请求过于频繁，请稍后再试', rate: readRate };
		}
	}

	return { ok: true, token: matched };
}

async function touchTokenUsageIfNeeded(storage, tokenId, now = Date.now()) {
	const key = `${AGENT_STORAGE_PREFIXES.USAGE}${tokenId}`;
	const existing = await storage.get(key);
	const prev = existing?.lastUsedAt ? Date.parse(existing.lastUsedAt) : 0;
	if (!prev || now - prev >= AGENT_LIMITS.USAGE_TOUCH_INTERVAL_MS) {
		await storage.put(key, { lastUsedAt: new Date(now).toISOString() });
	}
}

async function getAuthorizedSecrets(token, env) {
	const { usable, fingerprints } = await buildSecretsIndex(env);
	if (token.allowedAccounts === null) {
		return { authorized: usable, fingerprints };
	}
	const allowedMap = new Map(token.allowedAccounts.map((item) => [item.id, item.fingerprint]));
	const authorized = usable.filter((secret) => {
		const id = normalizeId(secret.id);
		const expectedFp = allowedMap.get(id);
		return Boolean(expectedFp && fingerprints.get(id) === expectedFp);
	});
	return { authorized, fingerprints };
}

async function computeTimedOtpItem(secret, serverTimeMs, includeNext) {
	const meta = toPublicAccountMetadata(secret);
	const period = meta.period || 30;
	const loadTimeSec = Math.floor(serverTimeMs / 1000);
	const windowIndex = Math.floor(loadTimeSec / period);
	const validFromMs = windowIndex * period * 1000;
	const validUntilMs = (windowIndex + 1) * period * 1000;
	const remainingMs = Math.max(0, validUntilMs - serverTimeMs);
	const options = {
		type: meta.type,
		digits: meta.digits,
		period,
		algorithm: meta.algorithm,
	};
	const code = await generateOTP(secret.secret, loadTimeSec, options);
	const item = {
		account: meta,
		code,
		digits: meta.digits,
		period,
		validFromMs,
		validUntilMs,
		remainingMs,
		remainingSeconds: Math.floor(remainingMs / 1000),
	};
	if (includeNext) {
		item.nextCode = await generateOTP(secret.secret, loadTimeSec + period, options);
		item.nextStartsAtMs = validUntilMs;
		item.nextValidUntilMs = (windowIndex + 2) * period * 1000;
	}
	return item;
}

export async function listAgentAccountsInStore(storage, env, { clientIp, bearerToken, filter = {} }) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	const { authorized } = await getAuthorizedSecrets(auth.token, env);
	const matched = matchAccounts(authorized, filter);
	const accounts = matched.map((record) => toPublicAccountMetadata(record, { allowHotpAdvance: auth.token.allowHotpAdvance }));
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 200,
		data: {
			accounts,
			total: accounts.length,
			serverTime: now,
			serverTimeMs: now,
		},
	};
}

export async function inspectTokenCapabilitiesInStore(storage, env, { clientIp, bearerToken }) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	return {
		ok: true,
		status: 200,
		data: {
			tokenId: auth.token.id,
			globalScope: auth.token.allowedAccounts === null,
			...readTokenCapabilities(auth.token),
		},
	};
}

export async function checkTokenTimeInStore(storage, env, { clientIp, bearerToken }) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 200,
		data: {
			serverTimeMs: now,
			iso: new Date(now).toISOString(),
		},
	};
}

/**
 * Phase 1 of GET/POST /api/agent/otp (inside DO):
 * Resolves accounts, enforces budgets & disambiguation, either computes immediately or returns
 * a wait plan + wait lease so the Worker sleeps OUTSIDE the DO serial queue.
 */
export async function resolveAgentOtpPhase1InStore(storage, env, { clientIp, bearerToken, query }) {
	const now = Date.now();
	const { filter = {}, minRemaining = 5, batch = false, includeNext = false, maxWaitMs: rawMaxWaitMs } = query;
	const effectiveMaxWaitMs =
		typeof rawMaxWaitMs === 'number' && Number.isFinite(rawMaxWaitMs)
			? Math.max(0, Math.min(AGENT_LIMITS.MAX_WAIT_MS, Math.floor(rawMaxWaitMs)))
			: AGENT_LIMITS.MAX_WAIT_MS;
	const isIdsMode = Array.isArray(filter.ids);

	// Estimate rate cost up front (1 for single; ceil(count/5) for ids/batch)
	const initialCost = isIdsMode ? Math.max(1, Math.ceil(filter.ids.length / 5)) : 1;
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: initialCost, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}

	const { authorized, fingerprints } = await getAuthorizedSecrets(auth.token, env);

	// Case A: Explicit ordered `ids` mode (POST /api/agent/otp { ids: [...] })
	if (isIdsMode) {
		const slots = matchAccounts(authorized, { ids: filter.ids });
		const needsWaitIds = [];
		let maxRequiredWaitMs = 0;

		for (const slot of slots) {
			if (!slot.record) {
				continue;
			}
			const meta = toPublicAccountMetadata(slot.record);
			if (meta.type === 'HOTP') {
				continue;
			}
			if (minRemaining > 0 && meta.period <= minRemaining) {
				continue;
			}
			const windowIndex = Math.floor(Math.floor(now / 1000) / meta.period);
			const validUntilMs = (windowIndex + 1) * meta.period * 1000;
			const remainingMs = Math.max(0, validUntilMs - now);
			if (minRemaining > 0 && remainingMs < minRemaining * 1000) {
				const requiredWaitMs = remainingMs + 50;
				if (requiredWaitMs <= effectiveMaxWaitMs) {
					maxRequiredWaitMs = Math.max(maxRequiredWaitMs, requiredWaitMs);
					needsWaitIds.push({ id: slot.id, fingerprint: fingerprints.get(slot.id) });
				}
			}
		}

		if (maxRequiredWaitMs > 0) {
			const lease = await acquireWaitLease(storage, auth.token.id, now);
			if (!lease.acquired) {
				return {
					ok: false,
					status: 429,
					code: 'WAIT_CONCURRENCY_LIMIT',
					message: '并发等待换窗请求过多，请稍后重试或传入 minRemaining=0',
				};
			}
			return {
				ok: true,
				needsWait: true,
				waitMs: maxRequiredWaitMs,
				tokenId: auth.token.id,
				leaseId: lease.leaseId,
				mode: 'ids',
				lockedItems: slots.map((slot) => ({
					id: slot.id,
					fingerprint: slot.record ? fingerprints.get(slot.id) : null,
				})),
				minRemaining,
				includeNext,
			};
		}

		const items = [];
		for (const slot of slots) {
			if (!slot.record) {
				items.push({ id: slot.id, ok: false, errorCode: 'ACCOUNT_NOT_FOUND', message: '账户不存在或未授权' });
				continue;
			}
			const meta = toPublicAccountMetadata(slot.record);
			if (meta.type === 'HOTP') {
				items.push({ id: slot.id, ok: false, errorCode: 'HOTP_EXCLUDED', message: 'HOTP 账户不支持只读取码接口' });
				continue;
			}
			if (minRemaining > 0 && meta.period <= minRemaining) {
				items.push({ id: slot.id, ok: false, errorCode: 'MIN_REMAINING_UNSATISFIABLE', message: '账户周期短于要求的最小剩余时间' });
				continue;
			}
			const computed = await computeTimedOtpItem(slot.record, now, includeNext);
			if (minRemaining > 0 && computed.remainingMs < minRemaining * 1000) {
				items.push({ id: slot.id, ok: false, errorCode: 'WAIT_EXCEEDS_BUDGET', message: '剩余时间不足且换窗等待超过最大预算' });
				continue;
			}
			items.push({ id: slot.id, ok: true, ...computed });
		}
		await touchTokenUsageIfNeeded(storage, auth.token.id, now);
		return {
			ok: true,
			status: 200,
			data: { ok: true, items, serverTimeMs: now, waitedMs: 0 },
		};
	}

	// Case B: Filter matching (single or batch) — enforce strict URL/domain rules for OTP issuance
	const matched = matchAccounts(authorized, filter, { strictOtpUrl: true });
	if (matched.length === 0) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到匹配的授权账户' };
	}

	if (!batch) {
		if (matched.length > 1) {
			const candidates = matched
				.slice(0, AGENT_LIMITS.MAX_CANDIDATES)
				.map((record) => toPublicAccountMetadata(record, { allowHotpAdvance: auth.token.allowHotpAdvance }));
			return {
				ok: false,
				status: 409,
				code: 'AMBIGUOUS_ACCOUNT',
				message: `命中 ${matched.length} 个候选账户，请补充 id、service 或 account 精准指定`,
				details: {
					reason: 'ambiguous_account',
					totalCandidates: matched.length,
					truncated: matched.length > AGENT_LIMITS.MAX_CANDIDATES,
					candidates,
				},
			};
		}

		const target = matched[0];
		const meta = toPublicAccountMetadata(target);
		if (meta.type === 'HOTP') {
			return {
				ok: false,
				status: 409,
				code: 'HOTP_REQUIRES_ADVANCE_ENDPOINT',
				message: 'HOTP 账户需要显式调用 POST /api/agent/otp/hotp 推进计数器',
				details: {
					reason: 'hotp_requires_advance_endpoint',
					id: meta.id,
					counter: meta.counter,
					endpoint: '/api/agent/otp/hotp',
					method: 'POST',
				},
			};
		}

		if (minRemaining > 0 && meta.period <= minRemaining) {
			return {
				ok: false,
				status: 400,
				code: 'MIN_REMAINING_UNSATISFIABLE',
				message: `minRemaining (${minRemaining}s) 必须小于账户周期 (${meta.period}s)`,
				details: { reason: 'min_remaining_unsatisfiable', period: meta.period, minRemaining },
			};
		}

		const windowIndex = Math.floor(Math.floor(now / 1000) / meta.period);
		const validUntilMs = (windowIndex + 1) * meta.period * 1000;
		const remainingMs = Math.max(0, validUntilMs - now);

		if (minRemaining > 0 && remainingMs < minRemaining * 1000) {
			const requiredWaitMs = remainingMs + 50;
			if (requiredWaitMs > effectiveMaxWaitMs) {
				return {
					ok: false,
					status: 400,
					code: 'WAIT_EXCEEDS_BUDGET',
					message: '换窗所需等待时间超出上限',
					details: { reason: 'wait_exceeds_budget', requiredWaitMs, maxWaitMs: effectiveMaxWaitMs },
				};
			}
			const lease = await acquireWaitLease(storage, auth.token.id, now);
			if (!lease.acquired) {
				return {
					ok: false,
					status: 429,
					code: 'WAIT_CONCURRENCY_LIMIT',
					message: '并发等待换窗请求过多，请稍后重试或传入 minRemaining=0',
				};
			}
			return {
				ok: true,
				needsWait: true,
				waitMs: requiredWaitMs,
				tokenId: auth.token.id,
				leaseId: lease.leaseId,
				mode: 'single',
				lockedItems: [{ id: meta.id, fingerprint: fingerprints.get(meta.id) }],
				minRemaining,
				includeNext,
			};
		}

		const computed = await computeTimedOtpItem(target, now, includeNext);
		await touchTokenUsageIfNeeded(storage, auth.token.id, now);
		return {
			ok: true,
			status: 200,
			data: { ok: true, ...computed, serverTimeMs: now, waitedMs: 0 },
		};
	}

	// Case C: batch=true
	const timedRecords = [];
	const skipped = [];
	for (const record of matched) {
		const meta = toPublicAccountMetadata(record);
		if (meta.type === 'HOTP') {
			skipped.push({ id: meta.id, name: meta.name, reason: 'hotp_excluded' });
			continue;
		}
		if (minRemaining > 0 && meta.period <= minRemaining) {
			skipped.push({ id: meta.id, name: meta.name, reason: 'period_too_short' });
			continue;
		}
		timedRecords.push(record);
	}

	if (timedRecords.length > AGENT_LIMITS.MAX_BATCH_ACCOUNTS) {
		return {
			ok: false,
			status: 400,
			code: 'BATCH_LIMIT_EXCEEDED',
			message: `批量取码最多支持 ${AGENT_LIMITS.MAX_BATCH_ACCOUNTS} 个账户（当前命中 ${timedRecords.length} 个），请缩小筛选条件`,
		};
	}

	// Charge additional batch cost beyond initial 1
	const extraBatchCost = Math.max(0, Math.ceil(timedRecords.length / 5) - 1);
	if (extraBatchCost > 0) {
		const extraRate = await consumeRateLimitBucket(
			storage,
			`read:${auth.token.id}`,
			AGENT_LIMITS.TOKEN_READ_MAX,
			AGENT_LIMITS.TOKEN_READ_WINDOW_MS,
			extraBatchCost,
			now,
		);
		if (!extraRate.allowed) {
			return { ok: false, status: 429, code: 'RATE_LIMITED', message: '取码请求过于频繁，请稍后再试', rate: extraRate };
		}
	}

	let maxRequiredWaitMs = 0;
	const waitCandidates = [];
	for (const record of timedRecords) {
		const meta = toPublicAccountMetadata(record);
		const windowIndex = Math.floor(Math.floor(now / 1000) / meta.period);
		const validUntilMs = (windowIndex + 1) * meta.period * 1000;
		const remainingMs = Math.max(0, validUntilMs - now);
		if (minRemaining > 0 && remainingMs < minRemaining * 1000) {
			const requiredWaitMs = remainingMs + 50;
			if (requiredWaitMs > effectiveMaxWaitMs) {
				skipped.push({ id: meta.id, name: meta.name, reason: 'wait_exceeds_budget' });
				continue;
			}
			maxRequiredWaitMs = Math.max(maxRequiredWaitMs, requiredWaitMs);
		}
		waitCandidates.push(record);
	}

	if (maxRequiredWaitMs > 0) {
		const lease = await acquireWaitLease(storage, auth.token.id, now);
		if (!lease.acquired) {
			return {
				ok: false,
				status: 429,
				code: 'WAIT_CONCURRENCY_LIMIT',
				message: '并发等待换窗请求过多，请稍后重试或传入 minRemaining=0',
			};
		}
		return {
			ok: true,
			needsWait: true,
			waitMs: maxRequiredWaitMs,
			tokenId: auth.token.id,
			leaseId: lease.leaseId,
			mode: 'batch',
			lockedItems: waitCandidates.map((record) => {
				const id = normalizeId(record.id);
				return { id, fingerprint: fingerprints.get(id) };
			}),
			initialSkipped: skipped,
			minRemaining,
			includeNext,
		};
	}

	const items = [];
	for (const record of waitCandidates) {
		items.push(await computeTimedOtpItem(record, now, includeNext));
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			items,
			skipped,
			serverTimeMs: now,
			waitedMs: 0,
		},
	};
}

/**
 * Phase 2 after outer-Worker bounded sleep:
 * Re-verifies token validity (unrevoked, unexpired, same tokenId), re-verifies locked { id, fingerprint },
 * and enforces finalRemainingMs >= minRemaining * 1000 on every item at finalServerTimeMs.
 * Does NOT double-charge token read rate limit.
 */
export async function resolveAgentOtpPhase2InStore(storage, env, { clientIp, bearerToken, phase2 }) {
	const now = Date.now();
	const { mode, lockedItems = [], initialSkipped = [], minRemaining = 5, includeNext = false, waitedMs = 0, expectedTokenId } = phase2;

	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, chargeRate: false, now });
	if (!auth.ok) {
		return auth;
	}
	if (expectedTokenId && auth.token.id !== expectedTokenId) {
		return { ok: false, status: 401, code: 'INVALID_TOKEN', message: 'Agent Token 已变更或已吊销' };
	}

	const { authorized, fingerprints } = await getAuthorizedSecrets(auth.token, env);
	const byId = new Map(authorized.map((record) => [normalizeId(record.id), record]));

	if (mode === 'single') {
		const locked = lockedItems[0];
		const record = locked ? byId.get(locked.id) : null;
		if (!record || fingerprints.get(locked.id) !== locked.fingerprint) {
			return { ok: false, status: 404, code: 'ACCOUNT_CHANGED_DURING_WAIT', message: '等待换窗期间目标账户已变更、删除或权限被收回' };
		}
		const computed = await computeTimedOtpItem(record, now, includeNext);
		if (minRemaining > 0 && computed.remainingMs < minRemaining * 1000) {
			return {
				ok: false,
				status: 409,
				code: 'MIN_REMAINING_UNMET',
				message: '换窗等待后剩余有效期仍不足 minRemaining，请重试',
				details: { reason: 'min_remaining_unmet_after_wait', remainingMs: computed.remainingMs, minRemaining },
			};
		}
		await touchTokenUsageIfNeeded(storage, auth.token.id, now);
		return {
			ok: true,
			status: 200,
			data: { ok: true, ...computed, serverTimeMs: now, waitedMs },
		};
	}

	if (mode === 'ids') {
		const items = [];
		for (const locked of lockedItems) {
			const record = locked.fingerprint ? byId.get(locked.id) : null;
			if (!record || fingerprints.get(locked.id) !== locked.fingerprint) {
				items.push({ id: locked.id, ok: false, errorCode: 'ACCOUNT_NOT_FOUND', message: '账户不存在、已变更或未授权' });
				continue;
			}
			const meta = toPublicAccountMetadata(record);
			if (meta.type === 'HOTP') {
				items.push({ id: locked.id, ok: false, errorCode: 'HOTP_EXCLUDED', message: 'HOTP 账户不支持只读取码接口' });
				continue;
			}
			if (minRemaining > 0 && meta.period <= minRemaining) {
				items.push({ id: locked.id, ok: false, errorCode: 'MIN_REMAINING_UNSATISFIABLE', message: '账户周期短于要求的最小剩余时间' });
				continue;
			}
			const computed = await computeTimedOtpItem(record, now, includeNext);
			if (minRemaining > 0 && computed.remainingMs < minRemaining * 1000) {
				items.push({ id: locked.id, ok: false, errorCode: 'MIN_REMAINING_UNMET', message: '换窗等待后该条目剩余时间仍不足' });
				continue;
			}
			items.push({ id: locked.id, ok: true, ...computed });
		}
		await touchTokenUsageIfNeeded(storage, auth.token.id, now);
		return {
			ok: true,
			status: 200,
			data: { ok: true, items, serverTimeMs: now, waitedMs },
		};
	}

	// batch mode
	const items = [];
	const skipped = Array.isArray(initialSkipped) ? initialSkipped.slice() : [];
	for (const locked of lockedItems) {
		const record = byId.get(locked.id);
		if (!record || fingerprints.get(locked.id) !== locked.fingerprint) {
			skipped.push({ id: locked.id, reason: 'account_changed_or_revoked' });
			continue;
		}
		const computed = await computeTimedOtpItem(record, now, includeNext);
		if (minRemaining > 0 && computed.remainingMs < minRemaining * 1000) {
			skipped.push({ id: locked.id, name: computed.account.name, reason: 'min_remaining_unmet_after_wait' });
			continue;
		}
		items.push(computed);
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			items,
			skipped,
			serverTimeMs: now,
			waitedMs,
		},
	};
}

/**
 * Single-account HOTP advance with Write-Ahead Intent & sidecar `lastIntent` reconciliation (v4 §2.4 #4).
 */
export async function advanceAgentHotpInStore(storage, env, { clientIp, bearerToken, payload }) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!auth.token.allowHotpAdvance) {
		return {
			ok: false,
			status: 403,
			code: 'HOTP_ADVANCE_FORBIDDEN',
			message: '当前 Agent Token 未授予 HOTP 推进权限',
		};
	}

	if (payload?.advance !== true) {
		return { ok: false, status: 400, code: 'ADVANCE_REQUIRED', message: '推进 HOTP 必须显式传入 advance: true' };
	}
	const targetId = normalizeId(payload?.id);
	if (!targetId) {
		return { ok: false, status: 400, code: 'INVALID_ID', message: '推进 HOTP 必须提供精确账户 id' };
	}
	const idempotencyKey = payload?.idempotencyKey;
	if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
		return {
			ok: false,
			status: 400,
			code: 'INVALID_IDEMPOTENCY_KEY',
			message: 'idempotencyKey 必须为 16~128 位字母、数字、点、下划线或连字符',
		};
	}
	let expectedCounterParam = null;
	if (payload?.expectedCounter !== undefined && payload?.expectedCounter !== null) {
		if (!Number.isSafeInteger(payload.expectedCounter) || payload.expectedCounter < 0) {
			return { ok: false, status: 400, code: 'INVALID_EXPECTED_COUNTER', message: 'expectedCounter 必须是非负安全整数' };
		}
		expectedCounterParam = payload.expectedCounter;
	}

	const { authorized, fingerprints } = await getAuthorizedSecrets(auth.token, env);
	const secret = authorized.find((item) => normalizeId(item.id) === targetId);
	if (!secret) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到指定的已授权账户' };
	}
	const meta = toPublicAccountMetadata(secret, { allowHotpAdvance: true });
	if (meta.type !== 'HOTP') {
		return { ok: false, status: 409, code: 'NOT_HOTP_ACCOUNT', message: '只有 HOTP 账户可以调用此接口' };
	}

	const currentFingerprint = fingerprints.get(targetId);
	const currentEpoch = await getHOTPCounterEpoch(env);
	const effectiveCounter = meta.counter;
	const idemKeyHash = await sha256Hex(idempotencyKey);
	const idemStorageKey = `${AGENT_STORAGE_PREFIXES.HOTP_IDEM}${auth.token.id}:${encodeURIComponent(targetId)}:${idemKeyHash}`;
	const intentStamp = await sha256Hex(idemStorageKey);

	const existingIntent = await storage.get(idemStorageKey);
	if (existingIntent && typeof existingIntent.expiresAt === 'number' && existingIntent.expiresAt > now) {
		if (existingIntent.fingerprint !== currentFingerprint) {
			return {
				ok: false,
				status: 409,
				code: 'CREDENTIAL_GENERATION_CHANGED',
				message: '目标 HOTP 账户密钥或参数已变更，旧幂等键不可复用',
				details: { reason: 'credential_generation_changed', currentCounter: effectiveCounter },
			};
		}
		if (existingIntent.expectedCounterParam !== expectedCounterParam) {
			return {
				ok: false,
				status: 409,
				code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
				message: '相同 idempotencyKey 的请求参数不一致',
				details: { reason: 'idempotency_key_payload_mismatch' },
			};
		}
		if (existingIntent.status === 'committed') {
			await touchTokenUsageIfNeeded(storage, auth.token.id, now);
			return {
				ok: true,
				status: 200,
				data: {
					ok: true,
					account: { ...meta, counter: existingIntent.baseCounter + 1 },
					code: existingIntent.code,
					counterUsed: existingIntent.baseCounter,
					nextCounter: existingIntent.baseCounter + 1,
					idempotent: true,
					serverTimeMs: now,
				},
			};
		}
		if (existingIntent.status === 'pending') {
			const rawSidecar = await readRawHOTPCounterState(env, secret, currentEpoch);
			if (
				currentEpoch === existingIntent.epoch &&
				effectiveCounter === existingIntent.baseCounter + 1 &&
				rawSidecar?.lastIntent === intentStamp
			) {
				await storage.put(idemStorageKey, { ...existingIntent, status: 'committed' });
				await touchTokenUsageIfNeeded(storage, auth.token.id, now);
				return {
					ok: true,
					status: 200,
					data: {
						ok: true,
						account: { ...meta, counter: existingIntent.baseCounter + 1 },
						code: existingIntent.code,
						counterUsed: existingIntent.baseCounter,
						nextCounter: existingIntent.baseCounter + 1,
						idempotent: true,
						serverTimeMs: now,
					},
				};
			}
			if (currentEpoch === existingIntent.epoch && effectiveCounter === existingIntent.baseCounter) {
				await saveHOTPCounterState(env, secret, existingIntent.baseCounter + 1, currentEpoch, { lastIntent: intentStamp });
				await storage.put(idemStorageKey, { ...existingIntent, status: 'committed' });
				await touchTokenUsageIfNeeded(storage, auth.token.id, now);
				return {
					ok: true,
					status: 200,
					data: {
						ok: true,
						account: { ...meta, counter: existingIntent.baseCounter + 1 },
						code: existingIntent.code,
						counterUsed: existingIntent.baseCounter,
						nextCounter: existingIntent.baseCounter + 1,
						idempotent: true,
						serverTimeMs: now,
					},
				};
			}
			await storage.put(idemStorageKey, { ...existingIntent, status: 'uncertain' });
			return {
				ok: false,
				status: 409,
				code: 'HOTP_COUNTER_UNCERTAIN',
				message: 'HOTP 计数器状态已被外部变更，无法确认上次推进是否生效，请刷新后使用新的幂等键重试',
				details: { reason: 'hotp_counter_uncertain_reconcile_required', currentCounter: effectiveCounter },
			};
		}
		return {
			ok: false,
			status: 409,
			code: 'HOTP_COUNTER_UNCERTAIN',
			message: 'HOTP 计数器状态已被外部变更，无法确认上次推进是否生效，请刷新后使用新的幂等键重试',
			details: { reason: 'hotp_counter_uncertain_reconcile_required', currentCounter: effectiveCounter },
		};
	}

	if (expectedCounterParam !== null && effectiveCounter !== expectedCounterParam) {
		return {
			ok: false,
			status: 409,
			code: 'HOTP_COUNTER_CONFLICT',
			message: 'HOTP 计数器已变更，请刷新后重试',
			details: { reason: 'hotp_counter_conflict', expectedCounter: expectedCounterParam, currentCounter: effectiveCounter },
		};
	}
	if (effectiveCounter >= Number.MAX_SAFE_INTEGER) {
		return {
			ok: false,
			status: 409,
			code: 'HOTP_COUNTER_MAX',
			message: 'HOTP计数器已达到安全整数上限，无法继续递增',
		};
	}

	const code = await generateOTP(secret.secret, null, {
		type: 'HOTP',
		digits: meta.digits,
		algorithm: meta.algorithm,
		counter: effectiveCounter,
	});

	// Step 1: Persist Write-Ahead Intent BEFORE writing sidecar
	const pendingIntent = {
		status: 'pending',
		tokenId: auth.token.id,
		accountId: targetId,
		fingerprint: currentFingerprint,
		epoch: currentEpoch,
		baseCounter: effectiveCounter,
		expectedCounterParam,
		code,
		expiresAt: now + AGENT_LIMITS.HOTP_IDEM_TTL_MS,
	};
	await storage.put(idemStorageKey, pendingIntent);

	// Step 2: Persist sidecar counter + 1 with lastIntent stamp
	await saveHOTPCounterState(env, secret, effectiveCounter + 1, currentEpoch, { lastIntent: intentStamp });

	// Step 3: Mark intent committed
	await storage.put(idemStorageKey, { ...pendingIntent, status: 'committed' });
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);

	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			account: { ...meta, counter: effectiveCounter + 1 },
			code,
			counterUsed: effectiveCounter,
			nextCounter: effectiveCounter + 1,
			idempotent: false,
			serverTimeMs: now,
		},
	};
}

// =============================================================================
// Opt-In Agent Management Operations (Account Write, Secret Read/Export, Batch/Backup)
// =============================================================================

export async function agentAddAccountInStore(storage, env, { clientIp, bearerToken, payload }, ctx = null) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowAccountWrite) {
		return { ok: false, status: 403, code: 'ACCOUNT_WRITE_FORBIDDEN', message: '当前 Agent Token 未授予账户管理权限' };
	}
	if (auth.token.allowedAccounts !== null) {
		return { ok: false, status: 403, code: 'GLOBAL_SCOPE_REQUIRED', message: '新增账户仅限全部账户范围的 Token 调用' };
	}
	const writeRate = await consumeRateLimitBucket(
		storage,
		`agent-write:${auth.token.id}`,
		AGENT_LIMITS.ACCOUNT_WRITE_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!writeRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '账户写操作过于频繁，请稍后再试', rate: writeRate };
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return { ok: false, status: 400, code: 'INVALID_BODY', message: '请求体必须是 JSON 对象' };
	}
	const validation = addSecretSchema.validate(payload);
	if (!validation.valid) {
		return { ok: false, status: 400, code: 'INVALID_SECRET', message: validation.errors.join('; ') };
	}
	const validated = validation.data;
	const normalizedName = validated.name.trim();
	const normalizedAccount = validated.account ? validated.account.trim() : '';
	const normalizedSecret = validated.secret.replace(/\s+/g, '').toUpperCase();
	const secrets = await getAllSecrets(env);
	const dup = findDuplicateSecret(secrets, normalizedName, normalizedAccount, normalizedSecret, -1);
	if (dup) {
		return {
			ok: false,
			status: 409,
			code: 'DUPLICATE_ACCOUNT',
			message: `该密钥已存在，服务名称为"${dup.name}"`,
			details: { existingId: normalizeId(dup.id) },
		};
	}
	const normalizedType = validated.type || 'TOTP';
	const created = {
		id: crypto.randomUUID(),
		name: normalizedName,
		account: normalizedAccount,
		secret: normalizedSecret,
		type: normalizedType,
		digits: validated.digits || (normalizedType === 'STEAM' ? 5 : 6),
		period: validated.period || 30,
		algorithm: validated.algorithm || 'SHA1',
		...(normalizedType === 'HOTP' ? { counter: validated.counter ?? 0, hotpCounterNamespace: crypto.randomUUID() } : {}),
		createdAt: new Date(now).toISOString(),
	};
	await saveSecretsToKV(env, [...secrets, created], 'agent-secret-added', {}, ctx);
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 201,
		data: {
			ok: true,
			success: true,
			account: toPublicAccountMetadata(created, { allowHotpAdvance: auth.token.allowHotpAdvance }),
		},
	};
}

export async function agentUpdateAccountInStore(storage, env, { clientIp, bearerToken, accountId, payload }, ctx = null) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowAccountWrite) {
		return { ok: false, status: 403, code: 'ACCOUNT_WRITE_FORBIDDEN', message: '当前 Agent Token 未授予账户管理权限' };
	}
	const writeRate = await consumeRateLimitBucket(
		storage,
		`agent-write:${auth.token.id}`,
		AGENT_LIMITS.ACCOUNT_WRITE_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!writeRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '账户写操作过于频繁，请稍后再试', rate: writeRate };
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return { ok: false, status: 400, code: 'INVALID_BODY', message: '请求体必须是 JSON 对象' };
	}
	const targetId = normalizeId(accountId);
	if (!targetId) {
		return { ok: false, status: 400, code: 'INVALID_ID', message: '无效的账户 ID' };
	}
	const { authorized } = await getAuthorizedSecrets(auth.token, env);
	if (!authorized.some((item) => normalizeId(item.id) === targetId)) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到匹配的授权账户' };
	}
	const secrets = await getAllSecrets(env);
	const idx = secrets.findIndex((item) => normalizeId(item.id) === targetId);
	if (idx === -1) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到匹配的授权账户' };
	}
	const current = secrets[idx];
	// Only backfill required name/secret when omitted so createEditSecretSchema(current) can
	// properly apply cross-type defaults and HOTP counter reset on secret rotation.
	const input = {
		...payload,
		name: payload.name !== undefined ? payload.name : current.name,
		secret: payload.secret !== undefined ? payload.secret : current.secret,
	};
	const schema = createEditSecretSchema(current);
	const validation = schema.validate(input);
	if (!validation.valid) {
		return { ok: false, status: 400, code: 'INVALID_SECRET', message: validation.errors.join('; ') };
	}
	const validated = validation.data;
	const normalizedName = validated.name.trim();
	const normalizedAccount = validated.account ? validated.account.trim() : '';
	const normalizedSecret = validated.secret.replace(/\s+/g, '').toUpperCase();
	const dup = findDuplicateSecret(secrets, normalizedName, normalizedAccount, normalizedSecret, idx);
	if (dup) {
		const isDupAuthorized = authorized.some((item) => normalizeId(item.id) === normalizeId(dup.id));
		return {
			ok: false,
			status: 409,
			code: 'DUPLICATE_ACCOUNT',
			message: isDupAuthorized ? `该密钥已存在，服务名称为"${dup.name}"` : '存在冲突的账户记录',
		};
	}

	const existingWasHOTP = String(current.type || '').toUpperCase() === 'HOTP';
	const updatedType = String(validated.type || current.type || 'TOTP').toUpperCase();
	const normalizedValidated = {
		...validated,
		name: normalizedName,
		account: normalizedAccount,
		secret: normalizedSecret,
		type: updatedType,
		digits: validated.digits || (updatedType === 'STEAM' ? 5 : 6),
		period: validated.period || 30,
		algorithm: validated.algorithm || 'SHA1',
	};
	const sameHOTPGeneration =
		existingWasHOTP &&
		updatedType === 'HOTP' &&
		(await generateHOTPGenerationHash(current)) === (await generateHOTPGenerationHash(normalizedValidated));
	const existingCounter = parseBaseHOTPCounter(current.counter);
	if (sameHOTPGeneration && existingCounter === null) {
		return {
			ok: false,
			status: 409,
			code: 'HOTP_COUNTER_INVALID',
			message: '现有 HOTP 计数器数据异常，拒绝覆盖写入',
		};
	}
	if (sameHOTPGeneration && (validated.counter ?? 0) < existingCounter) {
		return {
			ok: false,
			status: 409,
			code: 'HOTP_COUNTER_ROLLBACK',
			message: 'HOTP 计数器已推进，不能通过编辑操作降低计数器',
		};
	}

	const updated = {
		...current,
		name: normalizedName,
		account: normalizedAccount,
		secret: normalizedSecret,
		type: updatedType,
		digits: normalizedValidated.digits,
		period: normalizedValidated.period,
		algorithm: normalizedValidated.algorithm,
		updatedAt: new Date(now).toISOString(),
	};
	if (updatedType === 'HOTP') {
		updated.counter = validated.counter ?? 0;
		updated.hotpCounterNamespace = sameHOTPGeneration ? current.hotpCounterNamespace : crypto.randomUUID();
		if (!updated.hotpCounterNamespace) {
			updated.hotpCounterNamespace = crypto.randomUUID();
		}
	} else {
		delete updated.counter;
		delete updated.hotpCounterNamespace;
	}

	const nextSecrets = secrets.slice();
	nextSecrets[idx] = updated;
	await saveSecretsToKV(env, nextSecrets, 'agent-secret-updated', {}, ctx);
	if (existingWasHOTP && !sameHOTPGeneration) {
		try {
			await deleteHOTPCounterState(env, current);
		} catch {
			// Counter cleanup is also handled by scheduled job
		}
	}
	try {
		await pruneTokenWhitelistsForSecrets(env);
	} catch {
		// Best effort; read-path fingerprint check enforces fail-closed
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			success: true,
			account: toPublicAccountMetadata(updated, { allowHotpAdvance: auth.token.allowHotpAdvance }),
		},
	};
}

export async function agentDeleteAccountInStore(storage, env, { clientIp, bearerToken, accountId }, ctx = null) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowAccountWrite) {
		return { ok: false, status: 403, code: 'ACCOUNT_WRITE_FORBIDDEN', message: '当前 Agent Token 未授予账户管理权限' };
	}
	const writeRate = await consumeRateLimitBucket(
		storage,
		`agent-write:${auth.token.id}`,
		AGENT_LIMITS.ACCOUNT_WRITE_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!writeRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '账户写操作过于频繁，请稍后再试', rate: writeRate };
	}
	const targetId = normalizeId(accountId);
	if (!targetId) {
		return { ok: false, status: 400, code: 'INVALID_ID', message: '无效的账户 ID' };
	}
	const { authorized } = await getAuthorizedSecrets(auth.token, env);
	if (!authorized.some((item) => normalizeId(item.id) === targetId)) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到匹配的授权账户' };
	}
	const secrets = await getAllSecrets(env);
	const idx = secrets.findIndex((item) => normalizeId(item.id) === targetId);
	if (idx === -1) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到匹配的授权账户' };
	}
	const removed = secrets[idx];
	const nextSecrets = secrets.filter((_, i) => i !== idx);
	await saveSecretsToKV(env, nextSecrets, 'agent-secret-deleted', {}, ctx);
	if (String(removed.type || '').toUpperCase() === 'HOTP') {
		try {
			await deleteHOTPCounterState(env, removed);
		} catch {
			// Counter cleanup is also handled by scheduled job
		}
	}
	try {
		await pruneTokenWhitelistsForSecrets(env);
	} catch {
		// Best effort
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			success: true,
			deletedId: targetId,
		},
	};
}

export async function agentGetAccountSecretInStore(storage, env, { clientIp, bearerToken, accountId }) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowSecretRead) {
		return { ok: false, status: 403, code: 'SECRET_READ_FORBIDDEN', message: '当前 Agent Token 未授予读取原始密钥与导出权限' };
	}
	const secretRate = await consumeRateLimitBucket(
		storage,
		`agent-secret:${auth.token.id}`,
		AGENT_LIMITS.SECRET_READ_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!secretRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '密钥读取过于频繁，请稍后再试', rate: secretRate };
	}
	const targetId = normalizeId(accountId);
	if (!targetId) {
		return { ok: false, status: 400, code: 'INVALID_ID', message: '无效的账户 ID' };
	}
	const { authorized } = await getAuthorizedSecrets(auth.token, env);
	const secret = authorized.find((item) => normalizeId(item.id) === targetId);
	if (!secret) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到匹配的授权账户' };
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return {
		ok: true,
		status: 200,
		data: {
			ok: true,
			account: toPublicAccountMetadata(secret, { allowHotpAdvance: auth.token.allowHotpAdvance }),
			secret: String(secret.secret || '')
				.replace(/\s+/g, '')
				.toUpperCase(),
			otpauthUri: buildOtpAuthUri(secret),
		},
	};
}

export async function agentExportAccountsInStore(storage, env, { clientIp, bearerToken, format = 'json', filter = {} }) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 2, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowSecretRead) {
		return { ok: false, status: 403, code: 'SECRET_READ_FORBIDDEN', message: '当前 Agent Token 未授予读取原始密钥与导出权限' };
	}
	const exportRate = await consumeRateLimitBucket(
		storage,
		`agent-export:${auth.token.id}`,
		AGENT_LIMITS.EXPORT_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!exportRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '导出操作过于频繁，请稍后再试', rate: exportRate };
	}
	const normalizedFormat = String(format || 'json').toLowerCase();
	if (!['json', 'txt', 'csv', 'html'].includes(normalizedFormat)) {
		return { ok: false, status: 400, code: 'INVALID_FORMAT', message: '导出格式仅支持 json、txt、csv 或 html' };
	}
	if (!filter || typeof filter !== 'object' || Array.isArray(filter) || Object.prototype.hasOwnProperty.call(filter, 'ids')) {
		return { ok: false, status: 400, code: 'INVALID_FILTER', message: 'filter 必须是合法的筛选对象且不支持 ids' };
	}
	const { authorized } = await getAuthorizedSecrets(auth.token, env);
	const matched = Object.keys(filter).length > 0 ? matchAccounts(authorized, filter) : authorized;
	if (matched.length === 0) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到可导出的授权账户' };
	}
	const normalized = normalizeBackupSecrets(matched, new Date(now).toISOString(), { strict: false });
	if (normalized.length === 0) {
		return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: '未找到可导出的有效授权账户' };
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	// Format encoding (including HTML QR SVG generation) runs outside the DO serial lock in the Worker layer.
	return {
		ok: true,
		status: 200,
		data: {
			format: normalizedFormat,
			normalized,
			count: normalized.length,
		},
	};
}

export async function agentBatchAddAccountsInStore(storage, env, { clientIp, bearerToken, payload }, ctx = null) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 2, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowAccountImportBackup) {
		return { ok: false, status: 403, code: 'IMPORT_BACKUP_FORBIDDEN', message: '当前 Agent Token 未授予批量导入与备份权限' };
	}
	if (auth.token.allowedAccounts !== null) {
		return { ok: false, status: 403, code: 'GLOBAL_SCOPE_REQUIRED', message: '批量导入与备份仅限全部账户范围的 Token 调用' };
	}
	const importRate = await consumeRateLimitBucket(
		storage,
		`agent-import:${auth.token.id}`,
		AGENT_LIMITS.IMPORT_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!importRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '批量导入过于频繁，请稍后再试', rate: importRate };
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return { ok: false, status: 400, code: 'INVALID_BODY', message: '请求体必须是 JSON 对象' };
	}
	const req = new Request('https://agent.internal/api/secrets/batch', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': clientIp },
		body: JSON.stringify(payload),
	});
	const resp = await handleBatchAddSecrets(req, env, ctx);
	const body = await resp.json().catch(() => ({}));
	if (resp.ok) {
		try {
			await pruneTokenWhitelistsForSecrets(env);
		} catch {
			// Best effort
		}
	}
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return { ok: resp.ok, status: resp.status, data: { ok: resp.ok, ...body } };
}

export async function agentListBackupsInStore(storage, env, { clientIp, bearerToken, queryString = '' }) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 1, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowAccountImportBackup) {
		return { ok: false, status: 403, code: 'IMPORT_BACKUP_FORBIDDEN', message: '当前 Agent Token 未授予批量导入与备份权限' };
	}
	if (auth.token.allowedAccounts !== null) {
		return { ok: false, status: 403, code: 'GLOBAL_SCOPE_REQUIRED', message: '批量导入与备份仅限全部账户范围的 Token 调用' };
	}
	const listRate = await consumeRateLimitBucket(
		storage,
		`agent-backup-list:${auth.token.id}`,
		AGENT_LIMITS.BACKUP_LIST_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!listRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '备份列表查询过于频繁，请稍后再试', rate: listRate };
	}

	// Sanitize and bound query parameters so Agent callers cannot trigger limit=all DO amplification.
	const incoming = new URLSearchParams(String(queryString || ''));
	const rawLimit = incoming.get('limit');
	const rawDetails = incoming.get('details');
	const rawCursor = incoming.get('cursor');

	if (rawLimit !== null && rawLimit.trim().toLowerCase() === 'all') {
		return {
			ok: false,
			status: 400,
			code: 'INVALID_QUERY',
			message: `Agent 备份列表不支持 limit=all，请使用 1~${AGENT_LIMITS.BACKUP_LIST_LIMIT_MAX} 的分页大小`,
		};
	}
	const detailsEnabled = rawDetails !== null && ['1', 'true'].includes(rawDetails.trim().toLowerCase());
	const maxAllowedLimit = detailsEnabled ? AGENT_LIMITS.BACKUP_LIST_DETAILS_LIMIT_MAX : AGENT_LIMITS.BACKUP_LIST_LIMIT_MAX;
	let limit = detailsEnabled ? AGENT_LIMITS.BACKUP_LIST_DETAILS_LIMIT_MAX : 20;
	if (rawLimit !== null && rawLimit.trim() !== '') {
		const parsedLimit = /^\d+$/.test(rawLimit.trim()) ? Number(rawLimit.trim()) : NaN;
		if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > maxAllowedLimit) {
			return {
				ok: false,
				status: 400,
				code: 'INVALID_QUERY',
				message: `limit 必须是 1~${maxAllowedLimit} 之间的整数`,
			};
		}
		limit = parsedLimit;
	}

	const sanitized = new URLSearchParams();
	sanitized.set('limit', String(limit));
	sanitized.set('details', detailsEnabled ? 'true' : 'false');
	if (rawCursor && rawCursor.trim()) {
		sanitized.set('cursor', rawCursor.trim());
	}

	const req = new Request(`https://agent.internal/api/backup?${sanitized.toString()}`, {
		method: 'GET',
		headers: {
			'CF-Connecting-IP': clientIp,
			...(!detailsEnabled ? { 'X-Agent-Metadata-Only': '1' } : {}),
		},
	});
	const resp = await handleGetBackups(req, env);
	const body = await resp.json().catch(() => ({}));
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return { ok: resp.ok, status: resp.status, data: { ok: resp.ok, ...body } };
}

export async function agentTriggerBackupInStore(storage, env, { clientIp, bearerToken }, ctx = null) {
	const now = Date.now();
	const auth = await authenticateAgentToken(storage, env, { clientIp, bearerToken, rateCost: 2, chargeRate: true, now });
	if (!auth.ok) {
		return auth;
	}
	if (!readTokenCapabilities(auth.token).allowAccountImportBackup) {
		return { ok: false, status: 403, code: 'IMPORT_BACKUP_FORBIDDEN', message: '当前 Agent Token 未授予批量导入与备份权限' };
	}
	if (auth.token.allowedAccounts !== null) {
		return { ok: false, status: 403, code: 'GLOBAL_SCOPE_REQUIRED', message: '批量导入与备份仅限全部账户范围的 Token 调用' };
	}
	const backupRate = await consumeRateLimitBucket(
		storage,
		`agent-backup:${auth.token.id}`,
		AGENT_LIMITS.BACKUP_CREATE_MAX,
		AGENT_LIMITS.ADMIN_OP_WINDOW_MS,
		1,
		now,
	);
	if (!backupRate.allowed) {
		return { ok: false, status: 429, code: 'RATE_LIMITED', message: '触发备份过于频繁，请稍后再试', rate: backupRate };
	}
	const req = new Request('https://agent.internal/api/backup', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': clientIp },
		body: '{}',
	});
	const resp = await handleBackupSecrets(req, env, ctx);
	const body = await resp.json().catch(() => ({}));
	await touchTokenUsageIfNeeded(storage, auth.token.id, now);
	return { ok: resp.ok, status: resp.status, data: { ok: resp.ok, ...body } };
}
