import { t, tPlural, initI18n, onLanguageChange, localizeError } from '../shared/i18n.js';
import { MESSAGE } from '../shared/protocol.js';
import { createFlowSession, sameFlowTarget } from './flow-session.js';
import { createAccountsController } from './accounts-controller.js';
import { createSourceController } from './source-controller.js';
import { createAutofillController, canAuthorizeAutofill } from './autofill-controller.js';

const elements = Object.fromEntries(
	Object.entries({
		status: 'status',
		warning: 'account-warning',
		offline: 'offline-state',
		offlineSummary: 'offline-summary',
		offlineDetail: 'offline-detail',
		keyboardHelp: 'keyboard-help',
		instanceLink: 'instance-link',
		targetOrigin: 'target-origin',
		accountSection: 'account-section',
		accounts: 'accounts',
		template: 'account-card-template',
		remember: 'remember-binding',
		rememberTitle: 'remember-title',
		rememberDescription: 'remember-description',
		autofill: 'autofill-site',
		autofillTitle: 'autofill-title',
		autofillDescription: 'autofill-description',
		actions: 'actions',
		retry: 'retry',
		fillFocused: 'fill-focused',
		openSource: 'open-source',
		options: 'open-options',
		setup: 'setup-guide',
		setupOptions: 'setup-options',
		search: 'account-search',
		searchIcon: 'search-icon',
		searchClear: 'account-search-clear',
		scopeSite: 'scope-site',
		scopeAll: 'scope-all',
		summary: 'account-summary',
		empty: 'account-empty',
		toast: 'copy-toast',
		toastIcon: 'copy-toast-icon',
		toastMessage: 'copy-toast-message',
	}).map(([key, id]) => [key, document.getElementById(id)]),
);
let failedAccount = null;
let busy = false;
let closed = false;
let sourceRecoveryError = null;
let closeTimer = null;
let clockVerificationPending = false;
let initialUrlParamsApplied = false;
let controlledAutofillRan = false;

const popupParams = new URLSearchParams(globalThis.location?.search || '');
const initialSearchQuery = (popupParams.has('q') ? popupParams.get('q') : popupParams.get('query'))?.trim() || '';
const requestedAccountId = popupParams.get('accountId')?.trim() || null;
const parsedTabId = popupParams.has('tabId') ? Number(popupParams.get('tabId')) : null;
const explicitTabId = Number.isInteger(parsedTabId) && parsedTabId > 0 ? parsedTabId : null;
const isControlledAgentRequest = __AGENT_BUILD__ && (explicitTabId !== null || popupParams.get('autofill') === '1');
const requestedAutofill = __AGENT_BUILD__ && popupParams.get('autofill') === '1';

function createInitiatorNonce() {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}
const initiatorNonce = isControlledAgentRequest ? createInitiatorNonce() : null;

function setAgentStatus(status, errorCode = null) {
	document.documentElement.setAttribute('data-agent-status', status);
	if (errorCode) {
		document.documentElement.setAttribute('data-agent-error-code', String(errorCode));
	} else {
		document.documentElement.removeAttribute('data-agent-error-code');
	}
}
setAgentStatus('loading');

function buildStartMessage({ preferCache = true, refreshSource = true } = {}) {
	if (__AGENT_BUILD__ && isControlledAgentRequest) {
		return {
			type: 'START_CONTROLLED_FLOW',
			targetTabId: explicitTabId,
			initiatorNonce,
			preferCache,
			refreshSource,
		};
	}
	return { type: MESSAGE.START_FLOW, preferCache, refreshSource };
}

function buildCopyMessage({ single, nonce, account, accounts: accountList, includeNext }) {
	if (__AGENT_BUILD__ && session.flow?.controlled) {
		return single
			? { type: 'CONTROLLED_COPY_ACCOUNT_CODE', nonce, initiatorNonce, account, includeNext }
			: { type: 'CONTROLLED_COPY_ACCOUNT_CODES', nonce, initiatorNonce, accounts: accountList, includeNext };
	}
	return single
		? { type: MESSAGE.COPY_ACCOUNT_CODE, nonce, account, includeNext }
		: { type: MESSAGE.COPY_ACCOUNT_CODES, nonce, accounts: accountList, includeNext };
}
const SOURCE_RECOVERY_CODES = new Set([
	'SOURCE_TAB_MISSING',
	'SOURCE_TAB_INACTIVE',
	'AUTH_REQUIRED',
	'SOURCE_UNAVAILABLE',
	'SOURCE_OFFLINE',
	'OFFLINE_CACHE_MISSING',
	'CLOCK_UNAVAILABLE',
]);

let statusMessage = '';
function renderStatus() {
	elements.status.textContent =
		typeof statusMessage === 'function'
			? statusMessage()
			: typeof statusMessage === 'object'
				? localizeError(statusMessage)
				: statusMessage;
}
function setStatus(message, tone = 'info') {
	statusMessage = message;
	renderStatus();
	elements.status.dataset.tone = tone;
	elements.status.hidden = tone === 'info';
	elements.status.setAttribute('aria-busy', String(tone === 'loading'));
	elements.status.dataset.loading = String(tone === 'loading');
}

function showSourceRecovery(error) {
	if (!SOURCE_RECOVERY_CODES.has(error?.code)) {
		return false;
	}
	sourceRecoveryError = error.code;
	elements.openSource.hidden = false;
	elements.actions.hidden = false;
	setStatus(error, 'error');
	return true;
}
async function send(message) {
	const response = await chrome.runtime.sendMessage(message);
	if (!response?.ok) {
		const error = Object.assign(new Error(localizeError(response?.error, 'popupOperationFailed')), response?.error || {});
		error.code = response?.error?.code || 'UNKNOWN_ERROR';
		throw error;
	}
	return response.data;
}
function renderOfflineState(retranslate = false) {
	const cached = session.flow?.offlineStatus;
	// A restored correction is verified by the source refresh or time check this view started.
	// Show its warning only if that check did not complete, avoiding a flash.
	const clockStatus = cached?.clockStatus === 'unverified' && clockVerificationPending ? null : cached?.clockStatus;
	const clockHint = {
		local: t('popupClockCheck'),
		stale: t('popupClockCheck'),
		unverified: t('popupClockCheck'),
		changed: t('popupClockChangedHint'),
		unavailable: t('popupClockUnavailable'),
	}[clockStatus];
	const clockDetail = {
		local: t('popupClockLocalDetail'),
		stale: t('popupClockStaleDetail'),
		unverified: t('popupClockStaleDetail'),
		changed: t('popupClockChangedDetail'),
		unavailable: t('popupClockUnavailableDetail'),
	}[clockStatus];
	if (!retranslate) {
		elements.offline.hidden = !clockHint;
	}
	elements.offlineSummary.textContent = clockHint || '';
	elements.offline.dataset.warning = String(Boolean(clockHint));
	elements.offlineDetail.textContent = clockDetail || '';
	if (!retranslate && cached?.clockStatus === 'unavailable') {
		elements.actions.hidden = false;
	}
}

function renderAccountWarning(retranslate = false) {
	const unavailable = session.flow?.unavailableAccounts || [];
	if (!retranslate) {
		elements.warning.hidden = unavailable.length === 0;
	}
	elements.warning.textContent = unavailable.length
		? tPlural('popupUnavailableAccounts', unavailable.length, {
				count: unavailable.length,
				names: unavailable
					.slice(0, 3)
					.map((account) => account.name || t(account.nameKey))
					.join(t('popupListSeparator')),
				more: unavailable.length > 3 ? t('popupListMore') : '',
			})
		: '';
}

function boundAccountIds() {
	return session.flow?.boundAccountIds || (session.flow?.boundAccountId ? [session.flow.boundAccountId] : []);
}
function onPreviewState(state) {
	if (state.status === 'error') {
		elements.actions.hidden = false;
		showSourceRecovery(state.errorDetails || { code: state.errorCode, message: state.error });
	} else if (state.status === 'ready' && sourceRecoveryError) {
		sourceRecoveryError = null;
		elements.openSource.hidden = true;
		setStatus(() => t('popupReconnected'));
	}
}
const session = createFlowSession({
	send,
	buildStartMessage,
	onRenewed() {
		renderOfflineState();
		renderAccountWarning();
	},
});
const accounts = createAccountsController({
	elements,
	session,
	send,
	isBusy: () => busy,
	isClockPending: () => source.clockRefreshPending,
	onFill: fill,
	onPreviewState,
	onError: (error) => setStatus(error, 'error'),
	autofillScope: () => autofill.coverage(),
	buildCopyMessage,
});
const source = createSourceController({
	instanceLink: elements.instanceLink,
	session,
	send,
	isBusy: () => busy,
	onSettingsInvalidated() {
		autofill.reset();
		autofill.render();
		accounts.invalidate();
		elements.actions.hidden = false;
		setStatus(() => t('popupSettingsChanged'), 'notice');
	},
	onClockChanged: accounts.pause,
	onSourceError(error) {
		accounts.invalidate();
		accounts.clear();
		elements.actions.hidden = false;
		setStatus(error, 'error');
		showSourceRecovery(error);
	},
	onRefreshFailed() {
		if (clockVerificationPending) {
			clockVerificationPending = false;
			renderOfflineState();
		}
	},
	onRefresh: start,
	onIcons: accounts.applyIcons,
});
const autofill = createAutofillController({
	elements,
	session,
	accounts,
	send,
	isBusy: () => busy,
	setBusy,
	setStatus,
	onRestart: start,
	onStateChange: () => accounts.renderRemember(),
});
function setBusy(value) {
	busy = value;
	for (const button of document.querySelectorAll('button')) {
		button.disabled = busy;
	}
	elements.search.disabled = busy;
	elements.remember.disabled = busy || session.flow?.canFill === false;
	autofill.render();
	accounts.updateControls();
	if (!busy) {
		source.schedule();
	}
}
function renderPageHint(viewOnly = false, retranslate = false) {
	if (!retranslate) {
		elements.targetOrigin.hidden = !viewOnly;
	}
	elements.targetOrigin.textContent = viewOnly ? t('popupViewOnly') : '';
	if (viewOnly) {
		elements.targetOrigin.title = t('popupViewOnlyTitle');
	} else {
		elements.targetOrigin.removeAttribute('title');
	}
}

async function start({ expectedFlow = null, refreshSource = true, preserveView = false } = {}) {
	let refreshInBackground = false;
	let verifyClockInBackground = false;
	if (closed) {
		return;
	}
	const version = session.begin();
	const configurationVersion = source.configurationVersion;
	let view = preserveView && session.flow ? accounts.capture() : null;
	const keepingView = Boolean(view);
	if (!keepingView) {
		renderPageHint();
		autofill.reset();
		accounts.invalidate();
		setBusy(true);
		elements.setup.hidden = true;
		elements.warning.hidden = true;
		elements.offline.hidden = true;
		elements.autofill.closest('label').hidden = true;
		elements.actions.hidden = true;
		elements.fillFocused.hidden = true;
		failedAccount = null;
		elements.openSource.hidden = true;
		sourceRecoveryError = null;
		setStatus(() => t('popupLoadingAccounts'), 'loading');
	}
	try {
		const nextFlow = await session.serialize(() => {
			if (closed) {
				return null;
			}
			// START_FLOW replaces the shared nonce. If a user starts filling while
			// this local read is pending, that queued fill must obtain its own flow.
			session.consume();
			return send(buildStartMessage({ preferCache: true, refreshSource }));
		});
		if (closed || version !== session.version || configurationVersion !== source.configurationVersion) {
			return;
		}
		if (keepingView && busy) {
			source.queueRefresh({ force: true, expectedFlow: expectedFlow || session.flow });
			return;
		}
		if (expectedFlow && !sameFlowTarget(expectedFlow, nextFlow)) {
			throw Object.assign(new Error(t('popupTargetChanged')), { i18nKey: 'popupTargetChanged' });
		}
		if (keepingView) {
			// Read the view after awaiting the local response, so typing or copying
			// during maintenance is never overwritten by an earlier snapshot.
			view = accounts.capture();
		}
		if (!keepingView || !source.matchesRendered(nextFlow)) {
			accounts.pause();
			accounts.clear();
		}
		session.accept(nextFlow);
		refreshInBackground = refreshSource && Boolean(nextFlow.sourceRefreshPending);
		// The background checks a restored correction with the time endpoint alone.
		verifyClockInBackground = !refreshInBackground && nextFlow.offlineStatus?.clockVerificationPending === true;
		clockVerificationPending = refreshInBackground || verifyClockInBackground;
		source.acceptFlow(nextFlow);
		renderOfflineState();
		renderAccountWarning();

		elements.setup.hidden = true;
		elements.openSource.hidden = true;
		sourceRecoveryError = null;
		const effectiveView =
			view || (!initialUrlParamsApplied && initialSearchQuery ? { query: initialSearchQuery, scope: 'all', scrollTop: 0 } : null);
		if (!initialUrlParamsApplied) {
			initialUrlParamsApplied = true;
		}
		accounts.configure(effectiveView);
		const boundCount = session.flow.boundAccountIds?.length || (session.flow.boundAccountId ? 1 : 0);
		renderPageHint(session.flow.canFill === false);
		renderKeyboardHelp();
		elements.remember.closest('label').hidden = session.flow.canFill === false || session.flow.accounts.length === 0;
		elements.scopeSite.hidden = session.flow.canFill === false;
		if (session.flow.accounts.length === 0) {
			accounts.clear();
			setStatus(() => t('popupNoAccounts'), 'notice');
			setAgentStatus('no_match');
		} else {
			setStatus(() => (boundCount > 1 ? tPlural('popupBoundAccounts', boundCount) : t('popupChooseAction')));
			accounts.render();
			const visibleChoices = accounts.getVisibleChoices();
			if (requestedAccountId) {
				accounts.selectCard(requestedAccountId);
			} else if (visibleChoices.length === 1) {
				accounts.selectCard(visibleChoices[0].account.id);
			}
			if (visibleChoices.length === 0) {
				setAgentStatus('no_match');
			} else if (session.flow.canFill === false) {
				setAgentStatus('view_only', session.flow.controlledBlockReason || null);
			} else {
				setAgentStatus('ready');
			}
			// Catch notifications from an icon download that finished during startup.
			source.queueIcons();
		}
		if (canAuthorizeAutofill(session.flow)) {
			try {
				await autofill.refresh(nextFlow, version);
			} catch (error) {
				if (!closed && version === session.version) {
					setStatus(error, 'error');
					elements.actions.hidden = false;
				}
			}
		}
		if (closed || version !== session.version) {
			return;
		}
		if (session.flow.accounts.length === 0) {
			return;
		}
		if (session.flow.offlineStatus?.clockStatus === 'unavailable') {
			showSourceRecovery({ code: 'CLOCK_UNAVAILABLE', i18nKey: 'popupClockRetry' });
		}
		if (__AGENT_BUILD__ && requestedAutofill && !controlledAutofillRan) {
			controlledAutofillRan = true;
			void runControlledAutofill();
		}
		// Clicking the toolbar icon always keeps the popup open so the user can
		// inspect codes, switch accounts, fix a wrong binding, or disable autofill.
		// Page autofill is handled by the content script and Ctrl+Shift+U.
		return true;
	} catch (error) {
		if (closed || version !== session.version || configurationVersion !== source.configurationVersion) {
			return;
		}
		accounts.invalidate();
		accounts.clear();
		if (error.code === 'NOT_CONFIGURED') {
			elements.setup.hidden = false;
			setStatus(() => t('popupConnectFirst'), 'notice');
			setAgentStatus('error', 'NOT_CONFIGURED');
			return;
		}
		setStatus(error, 'error');
		setAgentStatus('error', error.code || 'UNKNOWN_ERROR');
		elements.actions.hidden = false;
		showSourceRecovery(error);
		if (SOURCE_RECOVERY_CODES.has(error.code) || ['PERMISSION_REQUIRED', 'INVALID_RESPONSE'].includes(error.code)) {
			await autofill.recover(version, () => configurationVersion === source.configurationVersion).catch(() => {});
		}
	} finally {
		if (!closed && version === session.version) {
			if (!keepingView) {
				setBusy(false);
			}
			if (!busy && !elements.accountSection.hidden) {
				accounts.resume();
				if (view) {
					accounts.restore(view);
				} else {
					elements.search.focus();
				}
			}
			if (refreshInBackground) {
				void source.refreshInBackground();
			} else if (verifyClockInBackground) {
				void source.refreshInBackground({ clockOnly: true });
			}
		}
	}
}
async function runControlledAutofill() {
	if (!__AGENT_BUILD__) {
		return;
	}
	if (closed || !session.flow) {
		return;
	}
	const visibleChoices = accounts.getVisibleChoices();
	let target = null;
	if (requestedAccountId) {
		const exact = session.flow.accounts.find((item) => item.id === requestedAccountId);
		if (!exact) {
			setAgentStatus('no_match');
			return;
		}
		target = exact;
	} else {
		if (visibleChoices.length === 0) {
			setAgentStatus('no_match');
			return;
		}
		if (visibleChoices.length > 1) {
			setAgentStatus('ambiguous');
			return;
		}
		target = visibleChoices[0].account;
	}
	accounts.selectCard(target.id);
	if (target.type === 'STEAM' || session.flow.canFill === false) {
		setAgentStatus('view_only', session.flow.controlledBlockReason || null);
		return;
	}
	// Controlled fill never calls permissions.request, rememberBinding, or window.close().
	setBusy(true);
	setAgentStatus('loading');
	try {
		await session.serialize(async () => {
			if (closed) {
				return;
			}
			await session.ensureFresh(target);
			if (closed) {
				return;
			}
			session.consume();
			await send({
				type: 'CONTROLLED_FILL_ACCOUNT',
				nonce: session.flow.nonce,
				initiatorNonce,
				account: target,
			});
		});
		if (!closed) {
			setStatus(() => t('popupFilled'), 'success');
			setAgentStatus('filled');
		}
	} catch (error) {
		if (!closed) {
			const code = error?.code || 'FILL_FAILED';
			const viewOnlyCodes = new Set(['ACCOUNT_EMAIL_UNVERIFIABLE', 'ACCOUNT_SITE_MISMATCH', 'PERMISSION_REQUIRED', 'AUTOFILL_NOT_ENABLED']);
			setStatus(error, 'error');
			setAgentStatus(viewOnlyCodes.has(code) ? 'view_only' : 'error', code);
		}
	} finally {
		if (!closed) {
			setBusy(false);
			if (session.flow && !elements.accountSection.hidden) {
				accounts.render();
				accounts.resume();
			}
		}
	}
}

async function fill(account, confirmFocused = false) {
	if (busy || closed || source.clockRefreshPending || session.flow?.canFill === false) {
		return;
	}
	const isControlledFill = Boolean(__AGENT_BUILD__ && session.flow?.controlled);
	// "Autofill this account on this website" on a page without a grant asks
	// for one now, before the first await: the browser only opens its
	// permission prompt within this click.
	const authorization =
		!isControlledFill && !confirmFocused && accounts.authorizesAutofill(account.id) ? autofill.authorizeWithFill(account) : null;
	accounts.pause();
	accounts.hideToast();
	setBusy(true);
	elements.fillFocused.hidden = true;
	failedAccount = null;
	setStatus(() => t('popupFilling'), 'loading');
	let filled = false;
	let keepOpenForAuthorization = false;
	try {
		await session.serialize(async () => {
			if (closed) {
				return;
			}
			await session.ensureFresh(account);
			if (closed) {
				return;
			}
			session.consume();
			const nonce = session.flow.nonce;
			if (__AGENT_BUILD__ && session.flow.controlled) {
				await send({
					type: 'CONTROLLED_FILL_ACCOUNT',
					nonce,
					initiatorNonce,
					account,
				});
				setAgentStatus('filled');
				return;
			}
			// A preview may renew the flow after another popup creates a binding.
			// The checkbox now describes this account. Hidden controls preserve its
			// saved choice without creating a new one; if filling fails, the visible
			// control reflects that choice.
			const rememberChoice = accounts.rememberFor(account.id);
			const remember = authorization
				? true
				: elements.remember.closest('label').hidden
					? boundAccountIds().includes(account.id)
					: rememberChoice;
			// The background can verify the visible Android popup owns this
			// manual request while its full-screen view covers the target page.
			document.documentElement.dataset.manualFillNonce = nonce;
			try {
				await send({
					type: MESSAGE.FILL_ACCOUNT,
					nonce,
					account,
					remember,
					...(confirmFocused ? { confirmFocused: true } : {}),
				});
			} finally {
				if (document.documentElement.dataset.manualFillNonce === nonce) {
					delete document.documentElement.dataset.manualFillNonce;
				}
			}
		});
		if (closed) {
			return;
		}
		filled = true;
		setStatus(() => t('popupFilled'), 'success');
		if (authorization) {
			keepOpenForAuthorization = await reportFillAuthorization(authorization);
			if (closed) {
				return;
			}
		}
		if (!keepOpenForAuthorization && !isControlledFill) {
			// Leave time to read that autofill is now on.
			closeTimer = setTimeout(() => window.close(), authorization ? 1500 : 450);
		}
	} catch (error) {
		if (closed) {
			return;
		}
		if (['NO_INPUT', 'AMBIGUOUS_INPUT'].includes(error.code) && !confirmFocused) {
			failedAccount = account;
			elements.fillFocused.hidden = false;
			renderFocusedLabel();
		}
		if (!showSourceRecovery(error)) {
			setStatus(() => t('popupCopyAlternative', { error: localizeError(error) }), 'error');
		}
		elements.actions.hidden = false;
	} finally {
		if (!closed && (!filled || keepOpenForAuthorization)) {
			setBusy(false);
			if (session.flow && !elements.accountSection.hidden) {
				accounts.render();
				accounts.resume();
			}
		}
	}
}
// After a fill, tell whether the grant it asked for came through. Resolves to
// true when the popup should stay open because it did not.
async function reportFillAuthorization(authorization) {
	if (authorization.pending) {
		setStatus(() => t('popupFilledAwaitingAccess'), 'loading');
	}
	const outcome = await authorization.done;
	if (outcome.status === 'enabled') {
		setStatus(() => t('popupFilledAutofillEnabled'), 'success');
		return false;
	}
	if (outcome.status === 'denied') {
		setStatus(() => t('popupFilledAutofillDenied'), 'notice');
	} else if (outcome.status === 'failed') {
		setStatus(() => t('popupFilledAutofillFailed', { error: localizeError(outcome.error) }), 'error');
	}
	return true;
}
async function openSource() {
	if (busy || closed) {
		return;
	}
	accounts.pause();
	accounts.hideToast();
	setBusy(true);
	setStatus(() => t('popupOpeningSource'), 'loading');
	try {
		await session.serialize(() => (closed ? null : send({ type: MESSAGE.OPEN_INSTANCE })));
		if (!closed) {
			setStatus(() => t('popupSourceOpened'), 'notice');
		}
	} catch (error) {
		if (!closed) {
			setStatus(error, 'error');
			elements.actions.hidden = false;
		}
	} finally {
		if (!closed) {
			setBusy(false);
		}
	}
}

const removeListeners = [];
function listen(target, type, handler) {
	target.addEventListener(type, handler);
	removeListeners.push(() => target.removeEventListener(type, handler));
}
for (const button of [elements.options, elements.setupOptions]) {
	listen(button, 'click', () => {
		void chrome.runtime.openOptionsPage();
	});
}
listen(elements.retry, 'click', () => {
	if (busy || closed) {
		return;
	}
	source.retry();
	void start();
});
listen(elements.fillFocused, 'click', () => {
	if (failedAccount && !busy) {
		elements.fillFocused.hidden = true;
		void fill(failedAccount, true);
	}
});
listen(elements.openSource, 'click', openSource);
listen(window, 'pagehide', () => {
	closed = true;
	clearTimeout(closeTimer);
	source.dispose();
	autofill.dispose();
	accounts.dispose();
	session.dispose();
	removeListeners.splice(0).forEach((remove) => remove());
});
function renderKeyboardHelp() {
	elements.keyboardHelp.textContent = t(session.flow?.canFill === false ? 'popupKeyboardCopy' : 'popupKeyboardFill');
	elements.search.title = elements.keyboardHelp.textContent;
}
function renderFocusedLabel() {
	if (failedAccount) {
		elements.fillFocused.textContent = t('popupFillFocusedAccount', {
			name: failedAccount.name,
			account: failedAccount.account ? t('popupAccountSuffix', { account: failedAccount.account }) : '',
		});
	}
}
removeListeners.push(
	onLanguageChange(() => {
		if (closed) {
			return;
		}
		renderStatus();
		renderOfflineState(true);
		renderAccountWarning(true);
		renderPageHint(session.flow?.canFill === false, true);
		renderKeyboardHelp();
		renderFocusedLabel();
		accounts.retranslate();
		source.retranslate();
	}),
);
void initI18n().then((dispose) => {
	if (closed) {
		dispose();
		return;
	}
	removeListeners.push(dispose);
	return start();
});
