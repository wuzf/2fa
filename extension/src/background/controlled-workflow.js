import { chooseAutoFillAccountId, matchingLoginAccounts, readAccountEmail } from '../shared/account-match.js';
import { usesLoginEmailScope, sanitizeLoginContext } from '../shared/login-context.js';
import { matchesSiteAccountName } from '../shared/site-match.js';
import { hasAutofillSite } from '../shared/autofill-sites.js';
import { autofillPathFromUrl, originFromTabUrl, targetOriginToPermissionPattern } from '../shared/origin.js';
import { LIMITS, MESSAGE, createNonce, isValidNonce, sanitizeAccountList, sanitizeAccountMetadata } from '../shared/protocol.js';
import { findBindings, getConnectionStatus, getFavoriteIds } from '../shared/storage.js';
import { getConfigurationGeneration } from './generation.js';
import { ExtensionError, throwFromResponse } from './errors.js';
import { assertCurrentGeneration, requireInstancePermission, requireSettings, validateFlowConfiguration } from './configuration.js';
import { injectScript, sendDocumentMessage } from './browser-access.js';
import { validateCapturedTarget } from './target-session.js';
import {
	generateForAccount,
	requestSource,
	validateGeneratedCode,
	validateGeneratedSource,
	validateSourceClock,
} from './source-service.js';

// Dedicated in-memory store for controlled popup tasks (never persisted to storage.session,
// never overwrites user pendingFlow, never survives Service Worker restart).
const MAX_CONTROLLED_TASKS = 8;
const controlledTasks = new Map();

function isValidInitiatorNonce(value) {
	return typeof value === 'string' && /^[a-f0-9]{32,64}$/.test(value);
}

function requiresDocumentId() {
	try {
		return String(chrome.runtime.getURL('')).startsWith('chrome-extension://');
	} catch {
		return true;
	}
}

export function extractInitiatorIdentity(sender, initiatorNonce) {
	if (!sender || sender.id !== chrome.runtime.id || typeof sender.url !== 'string') {
		throw new ExtensionError('INVALID_REQUEST');
	}
	const extensionBase = chrome.runtime.getURL('');
	if (!sender.url.startsWith(extensionBase)) {
		throw new ExtensionError('INVALID_REQUEST');
	}
	let parsedUrl;
	try {
		parsedUrl = new URL(sender.url);
	} catch {
		throw new ExtensionError('INVALID_REQUEST');
	}
	if (parsedUrl.pathname !== '/popup.html' || sender.frameId !== 0) {
		throw new ExtensionError('INVALID_REQUEST');
	}
	if (!isValidInitiatorNonce(initiatorNonce)) {
		throw new ExtensionError('INVALID_REQUEST');
	}
	const hasDocumentId = typeof sender.documentId === 'string' && sender.documentId.length > 0;
	if (requiresDocumentId() && !hasDocumentId) {
		throw new ExtensionError('INVALID_REQUEST');
	}
	return Object.freeze({
		initiatorNonce,
		initiatorTabId: Number.isInteger(sender.tab?.id) ? sender.tab.id : null,
		initiatorDocumentId: hasDocumentId ? sender.documentId : null,
		frameId: 0,
	});
}

function sameInitiator(left, right) {
	return Boolean(
		left &&
		right &&
		left.initiatorNonce === right.initiatorNonce &&
		left.initiatorTabId === right.initiatorTabId &&
		left.initiatorDocumentId === right.initiatorDocumentId &&
		left.frameId === right.frameId,
	);
}

function pruneControlledTasks() {
	const now = Date.now();
	for (const [nonce, task] of controlledTasks) {
		if (now < task.createdAt || now - task.createdAt > LIMITS.PENDING_TTL_MS) {
			controlledTasks.delete(nonce);
		}
	}
	while (controlledTasks.size >= MAX_CONTROLLED_TASKS) {
		const oldest = controlledTasks.keys().next().value;
		if (!oldest) {
			break;
		}
		controlledTasks.delete(oldest);
	}
}

export function clearControlledTasks() {
	controlledTasks.clear();
}

async function captureExplicitTarget(instanceOrigin, configurationGeneration, targetTabId) {
	const base = {
		nonce: createNonce(),
		createdAt: Date.now(),
		configurationGeneration,
		instanceOrigin,
		viewOnly: true,
		targetOrigin: null,
		targetPath: null,
		targetTabId: null,
		targetFrameId: 0,
		targetDocumentId: null,
		controlledBlockReason: null,
	};
	if (targetTabId === undefined || targetTabId === null) {
		return base;
	}
	if (!Number.isInteger(targetTabId) || targetTabId <= 0) {
		throw new ExtensionError('INVALID_REQUEST');
	}
	let tab;
	try {
		tab = await chrome.tabs.get(targetTabId);
	} catch {
		return { ...base, controlledBlockReason: 'TARGET_UNAVAILABLE' };
	}
	if (!tab || tab.incognito || tab.discarded || tab.frozen || tab.pendingUrl) {
		return { ...base, controlledBlockReason: 'TARGET_UNAVAILABLE' };
	}
	const targetOrigin = originFromTabUrl(tab.url);
	const targetPath = autofillPathFromUrl(tab.url);
	if (!targetOrigin || !targetPath || targetOrigin === instanceOrigin) {
		return { ...base, controlledBlockReason: 'TARGET_UNAVAILABLE' };
	}
	const pattern = targetOriginToPermissionPattern(targetOrigin);
	const hasHostPermission = await chrome.permissions.contains({ origins: [pattern] });
	if (!hasHostPermission) {
		return { ...base, controlledBlockReason: 'PERMISSION_REQUIRED' };
	}
	const siteAuthorized = await hasAutofillSite(instanceOrigin, targetOrigin, targetPath);
	if (!siteAuthorized) {
		return { ...base, controlledBlockReason: 'AUTOFILL_NOT_ENABLED' };
	}
	try {
		const documentId = await injectScript(tab.id, 'content.js');
		const identity = await sendDocumentMessage(tab.id, documentId, { type: MESSAGE.TARGET_PING }, 'TARGET_CHANGED');
		const loginContext = sanitizeLoginContext(identity?.loginContext, targetOrigin);
		if (!identity?.ok || identity.origin !== targetOrigin || identity.targetPath !== targetPath) {
			return { ...base, controlledBlockReason: 'TARGET_CHANGED' };
		}
		return {
			...base,
			viewOnly: false,
			...(loginContext ? { loginContext } : {}),
			targetOrigin,
			targetPath,
			targetTabId: tab.id,
			targetDocumentId: documentId,
			controlledBlockReason: null,
		};
	} catch {
		return { ...base, controlledBlockReason: 'TARGET_UNAVAILABLE' };
	}
}

async function validateExplicitControlledTarget(task, account) {
	if (task.viewOnly) {
		throw new ExtensionError(task.controlledBlockReason || 'TARGET_UNAVAILABLE');
	}
	if (account.type !== 'TOTP') {
		throw new ExtensionError('INVALID_REQUEST');
	}
	const pattern = targetOriginToPermissionPattern(task.targetOrigin);
	if (!(await chrome.permissions.contains({ origins: [pattern] }))) {
		throw new ExtensionError('PERMISSION_REQUIRED');
	}
	if (!(await hasAutofillSite(task.instanceOrigin, task.targetOrigin, task.targetPath))) {
		throw new ExtensionError('PERMISSION_REQUIRED', 'error_AUTOFILL_NOT_ENABLED');
	}
	await validateCapturedTarget(task);

	// Hard login-email scope rule: when target uses login email scope (e.g. Google),
	// verifiable loginContext.email is mandatory and MUST match the account's email,
	// even if an explicit ?accountId= was provided.
	const bindings = await findBindings(task.instanceOrigin, task.targetOrigin);
	const boundIds = new Set(bindings.map((binding) => binding.accountId));
	if (usesLoginEmailScope(task.targetOrigin)) {
		const verifiedLogin = sanitizeLoginContext(task.loginContext, task.targetOrigin);
		if (!verifiedLogin?.email) {
			throw new ExtensionError('ACCOUNT_EMAIL_UNVERIFIABLE');
		}
		const accountEmail = readAccountEmail(account.account);
		if (!accountEmail || accountEmail !== verifiedLogin.email) {
			throw new ExtensionError('ACCOUNT_SITE_MISMATCH');
		}
		const matched = matchingLoginAccounts({
			...task,
			accounts: [account],
			boundAccountIds: [...boundIds],
		});
		if (matched.length !== 1) {
			throw new ExtensionError('ACCOUNT_SITE_MISMATCH');
		}
		return;
	}

	const eligibleByBinding = boundIds.has(account.id);
	const eligibleBySiteName = matchesSiteAccountName(account.name, task.targetOrigin);
	if (!eligibleByBinding && !eligibleBySiteName) {
		throw new ExtensionError('ACCOUNT_SITE_MISMATCH');
	}
}

async function claimControlledTask(nonce, initiatorNonce, sender) {
	const initiator = extractInitiatorIdentity(sender, initiatorNonce);
	if (!isValidNonce(nonce)) {
		throw new ExtensionError('REQUEST_EXPIRED');
	}
	const task = controlledTasks.get(nonce);
	if (
		!task ||
		task.claimed ||
		!sameInitiator(task.initiator, initiator) ||
		Date.now() < task.createdAt ||
		Date.now() - task.createdAt > LIMITS.PENDING_TTL_MS
	) {
		throw new ExtensionError('REQUEST_EXPIRED');
	}
	task.claimed = true;
	try {
		await validateFlowConfiguration(task);
		await validateCapturedTarget(task);
		return task;
	} catch (error) {
		controlledTasks.delete(nonce);
		throw error;
	}
}

export async function startControlledFlow({ targetTabId = null, initiatorNonce, refreshSource = false, preferCache = false } = {}, sender) {
	const initiator = extractInitiatorIdentity(sender, initiatorNonce);
	const configurationGeneration = getConfigurationGeneration();
	const { instanceOrigin } = await requireSettings();
	await requireInstancePermission(instanceOrigin);
	const task = await captureExplicitTarget(instanceOrigin, configurationGeneration, targetTabId);
	task.initiator = initiator;
	task.claimed = false;

	const rawAccounts = await requestSource(task, 'list', {
		withDiagnostics: true,
		...(refreshSource ? { refresh: true } : {}),
		...(preferCache ? { preferCache: true } : {}),
	});
	task.sourceRevision = rawAccounts?.sourceRevision ?? null;
	task.sourceClockRevision = rawAccounts?.sourceClockRevision ?? null;
	task.sourceChangeToken = rawAccounts?.sourceChangeToken ?? null;
	task.sourceRefreshPending = rawAccounts?.sourceRefreshPending === true;
	const unavailableAccounts = rawAccounts?.unavailableAccounts || [];
	const connection = await getConnectionStatus(instanceOrigin);
	const accounts = sanitizeAccountList(rawAccounts?.accounts || rawAccounts);
	if (!accounts) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	await validateFlowConfiguration(task);
	await validateCapturedTarget(task);

	const bindings = task.viewOnly ? [] : await findBindings(instanceOrigin, task.targetOrigin);
	const accountIds = new Set(accounts.map((account) => account.id));
	const boundAccountIds = bindings.filter((binding) => accountIds.has(binding.accountId)).map((binding) => binding.accountId);
	const autoFillAccountId = task.sourceRefreshPending
		? null
		: chooseAutoFillAccountId({ ...task, accounts, boundAccountIds, retainedBindingIds: boundAccountIds, unavailableAccounts });
	task.accountsById = new Map(accounts.map((account) => [account.id, account]));
	task.autoFillAccountId = autoFillAccountId;

	pruneControlledTasks();
	controlledTasks.set(task.nonce, task);

	return {
		nonce: task.nonce,
		controlled: true,
		configurationGeneration,
		sourceRevision: task.sourceRevision,
		sourceClockRevision: task.sourceClockRevision,
		...(task.sourceRefreshPending ? { sourceRefreshPending: true } : {}),
		...(task.loginContext ? { loginContext: task.loginContext } : {}),
		...(task.controlledBlockReason ? { controlledBlockReason: task.controlledBlockReason } : {}),
		autoFillAccountId,
		canFill: !task.viewOnly,
		authMode: connection.mode,
		...(rawAccounts?.offlineStatus ? { offlineStatus: rawAccounts.offlineStatus } : {}),
		...(rawAccounts?.serviceIcons ? { serviceIcons: rawAccounts.serviceIcons } : {}),
		instanceOrigin,
		targetOrigin: task.targetOrigin,
		targetPath: task.targetPath,
		targetTabId: task.targetTabId,
		targetDocumentId: task.targetDocumentId,
		accounts,
		unavailableAccounts,
		favoriteAccountIds: await getFavoriteIds(instanceOrigin),
		boundAccountIds,
		boundAccountId: boundAccountIds.length === 1 ? boundAccountIds[0] : null,
	};
}

function resolveAuthoritativeControlledAccount(task, rawAccount) {
	const parsed = sanitizeAccountMetadata(rawAccount);
	if (!parsed) {
		throw new ExtensionError('INVALID_REQUEST');
	}
	const authoritative = task.accountsById?.get(parsed.id);
	if (!authoritative) {
		throw new ExtensionError('ACCOUNT_NOT_FOUND');
	}
	return authoritative;
}

export async function controlledFillAccount({ nonce, initiatorNonce, account: rawAccount } = {}, sender) {
	const task = await claimControlledTask(nonce, initiatorNonce, sender);
	try {
		const account = resolveAuthoritativeControlledAccount(task, rawAccount);
		if (account.type === 'STEAM') {
			throw new ExtensionError('INVALID_REQUEST');
		}
		await validateExplicitControlledTarget(task, account);
		// Explicit target tab may be backgrounded behind the extension popup tab;
		// pass allowHiddenTarget directly without weakening mobile-popup.js.
		const prepareResponse = await sendDocumentMessage(
			task.targetTabId,
			task.targetDocumentId,
			{
				type: MESSAGE.PREPARE_TARGET,
				nonce: task.nonce,
				expectedDigits: account.digits,
				allowHiddenTarget: true,
				expectedOrigin: task.targetOrigin,
				expectedTargetPath: task.targetPath,
				...(task.loginContext ? { expectedLoginContext: task.loginContext } : {}),
			},
			'TARGET_CHANGED',
		);
		if (!prepareResponse?.ok) {
			throwFromResponse(prepareResponse, 'NO_INPUT');
		}
		if (prepareResponse.status !== 'ready') {
			const statusToCode = { ambiguous: 'AMBIGUOUS_INPUT', not_found: 'NO_INPUT' };
			throw new ExtensionError(statusToCode[prepareResponse.status] || 'NO_INPUT');
		}
		let generationSource;
		const generated = await generateForAccount(
			task,
			account,
			false,
			(source) => {
				generationSource = source;
			},
			{ automatic: true },
		);
		await validateExplicitControlledTarget(task, account);
		if (generated.expiresAt - Date.now() < 1000) {
			throw new ExtensionError('CODE_EXPIRED');
		}
		assertCurrentGeneration(task);
		validateSourceClock(task);
		validateGeneratedSource(task, generationSource);

		const response = await sendDocumentMessage(
			task.targetTabId,
			task.targetDocumentId,
			{
				type: MESSAGE.FILL_CODE,
				nonce: task.nonce,
				allowHiddenTarget: true,
				expectedOrigin: task.targetOrigin,
				expectedTargetPath: task.targetPath,
				code: generated.code,
				expiresAt: generated.expiresAt,
			},
			'TARGET_CHANGED',
		);
		if (!response?.ok || response.status !== 'filled') {
			throwFromResponse(response, 'FILL_FAILED');
		}
		// Never mutates bindings or requests permissions.
		return { status: 'filled', targetOrigin: task.targetOrigin };
	} finally {
		controlledTasks.delete(nonce);
	}
}

export async function controlledCopyAccountCode({ nonce, initiatorNonce, account: rawAccount, includeNext = false } = {}, sender) {
	if (typeof includeNext !== 'boolean') {
		throw new ExtensionError('INVALID_REQUEST');
	}
	const task = await claimControlledTask(nonce, initiatorNonce, sender);
	let generated;
	let generationSource;
	try {
		const account = resolveAuthoritativeControlledAccount(task, rawAccount);
		generated = await generateForAccount(task, account, includeNext, (source) => {
			generationSource = source;
		});
	} finally {
		controlledTasks.delete(nonce);
	}
	await validateCapturedTarget(task);
	if (generated.expiresAt - Date.now() < 1000) {
		throw new ExtensionError('CODE_EXPIRED');
	}
	assertCurrentGeneration(task);
	validateSourceClock(task);
	validateGeneratedSource(task, generationSource);
	return generated;
}

export async function controlledCopyAccountCodes({ nonce, initiatorNonce, accounts: rawAccounts, includeNext = false } = {}, sender) {
	const requestedAccounts = sanitizeAccountList(rawAccounts);
	if (!requestedAccounts?.length || requestedAccounts.length > 32 || typeof includeNext !== 'boolean') {
		throw new ExtensionError('INVALID_REQUEST');
	}
	const task = await claimControlledTask(nonce, initiatorNonce, sender);
	let accounts;
	let results;
	let generationSource;
	const startedWallTime = Date.now();
	const startedAt = performance.now();
	try {
		accounts = requestedAccounts.map((item) => resolveAuthoritativeControlledAccount(task, item));
		results = await requestSource(task, 'generateMany', { accounts, includeNext }, (source) => {
			generationSource = source;
		});
	} finally {
		controlledTasks.delete(nonce);
	}
	await validateCapturedTarget(task);
	assertCurrentGeneration(task);
	validateSourceClock(task);
	validateGeneratedSource(task, generationSource);
	if (!Array.isArray(results) || results.length !== accounts.length) {
		throw new ExtensionError('INVALID_RESPONSE');
	}
	const receivedAt = Date.now();
	const timing = { startedWallTime, receivedAt, elapsedMs: performance.now() - startedAt };
	return results.map((result, index) => {
		if (result?.id !== accounts[index].id) {
			throw new ExtensionError('INVALID_RESPONSE');
		}
		if (result.error) {
			return { id: result.id, error: { code: result.error.code, message: result.error.message, messageKey: result.error.messageKey } };
		}
		try {
			return { id: result.id, ...validateGeneratedCode(result, accounts[index], timing, includeNext) };
		} catch (error) {
			if (error?.code === 'CODE_EXPIRED') {
				return { id: result.id, error: { code: error.code, message: error.message, messageKey: error.messageKey } };
			}
			throw error;
		}
	});
}
