/**
 * Cross-theme read-only Web Agent Bridge (`window.__2FA_AGENT__`) & WebMCP registration.
 * Strictly gated by `isOnlineSessionVerified()` and returns only newly constructed plain objects.
 * Never exposes `themeSdk`, raw Base32 seeds, `otpauth://` URIs, or share links.
 */

import { createSiteMatcher } from '../../shared/site-match.js';
import { createAccountMatcher } from '../../shared/account-matcher.js';
import { serializeBrowserFunction } from './browserSource.js';

export function getAgentBridgeCode() {
	return `
    // ========== Web Agent Read-Only Bridge & WebMCP ==========
    const agentSiteMatcher = (${serializeBrowserFunction(createSiteMatcher)})();
    const agentAccountMatcher = (${serializeBrowserFunction(createAccountMatcher)})({
      siteMatcher: agentSiteMatcher,
      searchFilter: {
        filterAccountsByQuery: (...args) => filterAccountsByQuery(...args),
        getSearchFamilyNames: (...args) => getSearchFamilyNames(...args)
      }
    });
    const activeAgentBridgeWaits = new Set();
    let webMcpToolsRegistered = false;

    function abortAllAgentBridgeWaits(code = 'SESSION_INVALIDATED') {
      for (const abortWait of [...activeAgentBridgeWaits]) {
        try { abortWait(code); } catch {}
      }
      activeAgentBridgeWaits.clear();
    }

    if (typeof onAgentSessionChange === 'function') {
      onAgentSessionChange(verified => {
        if (!verified) {
          abortAllAgentBridgeWaits('SESSION_INVALIDATED');
          unregisterWebMcpTools();
        } else {
          registerWebMcpTools();
        }
      });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) abortAllAgentBridgeWaits('PAGE_HIDDEN');
      });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', () => abortAllAgentBridgeWaits('SESSION_INVALIDATED'));
    }

    function createAgentBridgeError(code, message, details = null) {
      const error = { code, message };
      if (details && typeof details === 'object') error.details = details;
      return { ok: false, error };
    }

    function toBridgeAccountMetadata(account) {
      const type = String(account.type || 'TOTP').toUpperCase();
      const base = {
        id: String(account.ref.id),
        name: String(account.service?.label || ''),
        account: String(account.accountLabel || ''),
        type,
        digits: Number(account.digits) || (type === 'STEAM' ? 5 : 6),
        algorithm: String(account.algorithm || 'SHA1').toUpperCase()
      };
      if (type === 'HOTP') {
        base.counter = Number(account.counter) || 0;
      } else {
        base.period = Number(account.period) || 30;
      }
      return base;
    }

    function getBridgeRawAccounts() {
      const snapshot = getThemeRuntime().sdk.getSnapshot();
      const accounts = Array.isArray(snapshot?.library?.accounts) ? snapshot.library.accounts : [];
      return { snapshot, accounts };
    }

    function matchBridgeAccounts(accounts, filter, options = {}) {
      const records = accounts.map(item => ({
        id: String(item.ref.id),
        name: String(item.service?.label || ''),
        account: String(item.accountLabel || ''),
        type: String(item.type || 'TOTP').toUpperCase(),
        digits: Number(item.digits) || (item.type === 'STEAM' ? 5 : 6),
        period: Number(item.period) || 30,
        algorithm: String(item.algorithm || 'SHA1').toUpperCase(),
        counter: Number(item.counter) || 0,
        __view: item
      }));
      return agentAccountMatcher.matchAccounts(records, filter, options);
    }

    function waitForAgentWindow(ms, startSessionGeneration) {
      return new Promise(resolve => {
        if (ms <= 0) {
          resolve({ aborted: false });
          return;
        }
        let settled = false;
        let timer = null;
        const finish = outcome => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          activeAgentBridgeWaits.delete(abort);
          resolve(outcome);
        };
        const abort = reason => finish({ aborted: true, reason });
        activeAgentBridgeWaits.add(abort);
        timer = setTimeout(() => {
          if (!isOnlineSessionVerified() || !isSecretSessionCurrent(startSessionGeneration)) {
            finish({ aborted: true, reason: 'SESSION_INVALIDATED' });
          } else if (typeof document !== 'undefined' && document.hidden) {
            finish({ aborted: true, reason: 'PAGE_HIDDEN' });
          } else {
            finish({ aborted: false });
          }
        }, ms);
      });
    }

    function getAgentBridgeStatus() {
      const runtime = getThemeRuntime();
      const snapshot = runtime.sdk.getSnapshot();
      const verified = isOnlineSessionVerified();
      return {
        version: 1,
        ready: verified && snapshot.library.state === 'ready',
        onlineSessionVerified: verified,
        sessionState: String(snapshot.session?.state || 'unconfirmed'),
        accountCount: verified ? (snapshot.library?.accounts?.length || 0) : 0,
        clockStatus: String(snapshot.clock?.status || 'unknown'),
        serverTimeMs: runtime.sdk.clock.now()
      };
    }

    function listAgentBridgeAccounts(filter = {}) {
      if (!isOnlineSessionVerified()) {
        return createAgentBridgeError('SESSION_NOT_VERIFIED', 'Online admin session is not verified.');
      }
      if (filter !== null && filter !== undefined && (typeof filter !== 'object' || Array.isArray(filter))) {
        return createAgentBridgeError('INVALID_FILTER', 'Filter must be an object.');
      }
      const normalized = filter || {};
      if (normalized.q !== undefined && normalized.query !== undefined &&
          String(normalized.q).trim() !== String(normalized.query).trim()) {
        return createAgentBridgeError('CONFLICTING_QUERY', 'Conflicting q and query parameters.');
      }
      const { accounts } = getBridgeRawAccounts();
      const matches = matchBridgeAccounts(accounts, {
        id: normalized.id,
        service: normalized.service,
        account: normalized.account,
        domain: normalized.domain,
        url: normalized.url,
        q: normalized.q !== undefined ? normalized.q : normalized.query
      });
      const list = matches.map(item => toBridgeAccountMetadata(item.__view));
      return {
        ok: true,
        accounts: list,
        total: list.length,
        serverTimeMs: getThemeRuntime().sdk.clock.now()
      };
    }

    async function getAgentBridgeOtp(options = {}) {
      if (!isOnlineSessionVerified()) {
        return createAgentBridgeError('SESSION_NOT_VERIFIED', 'Online admin session is not verified.');
      }
      if (!options || typeof options !== 'object' || Array.isArray(options)) {
        return createAgentBridgeError('FILTER_REQUIRED', 'An explicit filter object is required.');
      }
      if (options.q !== undefined && options.query !== undefined &&
          String(options.q).trim() !== String(options.query).trim()) {
        return createAgentBridgeError('CONFLICTING_QUERY', 'Conflicting q and query parameters.');
      }
      const filter = {
        id: options.id,
        service: options.service,
        account: options.account,
        domain: options.domain,
        url: options.url,
        q: options.q !== undefined ? options.q : options.query
      };
      const hasFilter = Object.values(filter).some(value => value !== undefined && value !== null && String(value).trim() !== '');
      if (!hasFilter) {
        return createAgentBridgeError('FILTER_REQUIRED', 'At least one filter (id, service, account, domain, url, or q) is required.');
      }

      const rawMinRemaining = options.minRemaining === undefined ? 5 : Number(options.minRemaining);
      if (!Number.isInteger(rawMinRemaining) || rawMinRemaining < 0 || rawMinRemaining > 10) {
        return createAgentBridgeError('INVALID_MIN_REMAINING', 'minRemaining must be an integer between 0 and 10.');
      }
      const includeNext = options.includeNext === true;

      if (typeof document !== 'undefined' && document.hidden) {
        return createAgentBridgeError('PAGE_HIDDEN', 'Page must be visible to read live OTP codes.');
      }

      const startSessionGeneration = secretSessionGeneration;
      const { accounts } = getBridgeRawAccounts();
      const matches = matchBridgeAccounts(accounts, filter, { strictOtpUrl: true });
      if (matches.length === 0) {
        return createAgentBridgeError('NO_MATCH', 'No matching account found.');
      }
      if (matches.length > 1) {
        return createAgentBridgeError('AMBIGUOUS_MATCH', 'Multiple accounts matched; provide a more specific filter.', {
          candidates: matches.map(item => toBridgeAccountMetadata(item.__view))
        });
      }

      const targetId = String(matches[0].id);
      const targetAccount = matches[0].__view;
      if (targetAccount.type === 'HOTP') {
        return createAgentBridgeError('HOTP_NOT_SUPPORTED', 'HOTP codes cannot be advanced through the read-only Web Agent bridge.');
      }
      const period = Number(targetAccount.period) || 30;
      if (period <= rawMinRemaining) {
        return createAgentBridgeError('INVALID_MIN_REMAINING', 'Account period must be greater than minRemaining.');
      }

      const readCurrentSnapshot = () => {
        if (!isOnlineSessionVerified() || !isSecretSessionCurrent(startSessionGeneration)) return null;
        const runtime = getThemeRuntime();
        const latest = runtime.sdk.getSnapshot().library.accounts.find(item => String(item.ref.id) === targetId);
        if (!latest || latest.type === 'HOTP') return null;
        return { account: latest, nowMs: runtime.sdk.clock.now() };
      };

      let currentRead = readCurrentSnapshot();
      if (!currentRead || !currentRead.account.otp?.current?.value) {
        return createAgentBridgeError('OTP_NOT_READY', 'OTP code is not yet ready.');
      }

      let waitedMs = 0;
      let remainingMs = Math.max(0, currentRead.account.otp.current.validUntil - currentRead.nowMs);
      if (rawMinRemaining > 0 && remainingMs < rawMinRemaining * 1000) {
        const requiredWaitMs = remainingMs + 50;
        if (requiredWaitMs > 10000) {
          return createAgentBridgeError('WAIT_TOO_LONG', 'Required wait exceeds 10 seconds.');
        }
        const waitStartedAt = Date.now();
        const waitOutcome = await waitForAgentWindow(requiredWaitMs, startSessionGeneration);
        if (waitOutcome.aborted) {
          return createAgentBridgeError(waitOutcome.reason || 'SESSION_INVALIDATED', 'Wait aborted before a fresh code was ready.');
        }
        // Allow up to 300ms for the OTP engine tick to commit the new window
        for (let attempt = 0; attempt < 6; attempt++) {
          currentRead = readCurrentSnapshot();
          if (!currentRead) {
            return createAgentBridgeError('SESSION_INVALIDATED', 'Session changed while waiting for the next OTP window.');
          }
          const currentOtp = currentRead.account.otp?.current;
          if (currentOtp && currentOtp.value && (currentOtp.validUntil - currentRead.nowMs) >= rawMinRemaining * 1000) {
            break;
          }
          const settle = await waitForAgentWindow(50, startSessionGeneration);
          if (settle.aborted) {
            return createAgentBridgeError(settle.reason || 'SESSION_INVALIDATED', 'Wait aborted while settling the next OTP window.');
          }
        }
        waitedMs = Date.now() - waitStartedAt;
      }

      if (!isOnlineSessionVerified() || !isSecretSessionCurrent(startSessionGeneration)) {
        return createAgentBridgeError('SESSION_INVALIDATED', 'Online session is no longer verified.');
      }
      if (typeof document !== 'undefined' && document.hidden) {
        return createAgentBridgeError('PAGE_HIDDEN', 'Page became hidden before delivering the OTP code.');
      }
      currentRead = readCurrentSnapshot();
      const otpCurrent = currentRead?.account?.otp?.current;
      if (!currentRead || !otpCurrent || !otpCurrent.value) {
        return createAgentBridgeError('OTP_NOT_READY', 'OTP code is not available.');
      }
      remainingMs = Math.max(0, otpCurrent.validUntil - currentRead.nowMs);
      if (rawMinRemaining > 0 && remainingMs < rawMinRemaining * 1000) {
        return createAgentBridgeError('MIN_REMAINING_UNMET', 'Fresh OTP window does not meet minRemaining requirement.');
      }

      const cleanCode = String(otpCurrent.value).replace(/\\s+/g, '');
      const result = {
        ok: true,
        id: String(currentRead.account.ref.id),
        name: String(currentRead.account.service?.label || ''),
        account: String(currentRead.account.accountLabel || ''),
        type: String(currentRead.account.type || 'TOTP').toUpperCase(),
        digits: Number(currentRead.account.digits) || (currentRead.account.type === 'STEAM' ? 5 : 6),
        period: Number(currentRead.account.period) || 30,
        code: cleanCode,
        validFromMs: otpCurrent.validFrom,
        validUntilMs: otpCurrent.validUntil,
        remainingMs,
        remainingSeconds: Math.floor(remainingMs / 1000),
        serverTimeMs: currentRead.nowMs,
        waitedMs
      };
      if (includeNext && currentRead.account.otp?.next?.value) {
        result.nextCode = String(currentRead.account.otp.next.value).replace(/\\s+/g, '');
        result.nextStartsAtMs = currentRead.account.otp.next.validFrom;
        result.nextValidUntilMs = currentRead.account.otp.next.validUntil;
      }
      return result;
    }

    const webAgentBridge = Object.freeze({
      version: 1,
      getStatus: getAgentBridgeStatus,
      listAccounts: listAgentBridgeAccounts,
      getOtp: getAgentBridgeOtp
    });

    function registerWebMcpTools() {
      if (webMcpToolsRegistered) return false;
      try {
        if (typeof navigator === 'undefined' || !navigator.modelContext || typeof navigator.modelContext.registerTool !== 'function') {
          return false;
        }
        navigator.modelContext.registerTool({
          name: 'list_2fa_accounts',
          description: 'List 2FA account metadata (no secrets or OTP codes) from the currently verified 2FA Manager session.',
          inputSchema: {
            type: 'object',
            properties: {
              q: { type: 'string' },
              service: { type: 'string' },
              account: { type: 'string' },
              domain: { type: 'string' },
              url: { type: 'string' }
            },
            additionalProperties: false
          },
          annotations: { readOnlyHint: true },
          execute: async args => ({
            content: [{ type: 'text', text: JSON.stringify(listAgentBridgeAccounts(args || {})) }]
          })
        });
        navigator.modelContext.registerTool({
          name: 'get_2fa_otp',
          description: 'Get a live TOTP or Steam Guard 2FA code for a uniquely matched account in the verified 2FA Manager session.',
          inputSchema: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              q: { type: 'string' },
              service: { type: 'string' },
              account: { type: 'string' },
              domain: { type: 'string' },
              url: { type: 'string' },
              minRemaining: { type: 'integer', minimum: 0, maximum: 10 },
              includeNext: { type: 'boolean' }
            },
            additionalProperties: false
          },
          annotations: { readOnlyHint: true },
          execute: async args => ({
            content: [{ type: 'text', text: JSON.stringify(await getAgentBridgeOtp(args || {})) }]
          })
        });
        webMcpToolsRegistered = true;
        return true;
      } catch {
        return false;
      }
    }

    function unregisterWebMcpTools() {
      if (!webMcpToolsRegistered) return false;
      try {
        if (typeof navigator !== 'undefined' && navigator.modelContext && typeof navigator.modelContext.unregisterTool === 'function') {
          navigator.modelContext.unregisterTool('list_2fa_accounts');
          navigator.modelContext.unregisterTool('get_2fa_otp');
          webMcpToolsRegistered = false;
          return true;
        }
      } catch {
        // ignore unregister failures
      }
      return false;
    }

    if (typeof window !== 'undefined') {
      try {
        Object.defineProperty(window, '__2FA_AGENT__', {
          value: webAgentBridge,
          writable: false,
          enumerable: false,
          configurable: false
        });
      } catch {
        window.__2FA_AGENT__ = webAgentBridge;
      }
      if (isOnlineSessionVerified()) {
        registerWebMcpTools();
      }
    }
`;
}
