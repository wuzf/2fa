/**
 * Lazy-loaded Settings `Agent / API` module (`/modules/agent.js`).
 * Manages Agent Tokens, one-time plaintext reveal + MCP/curl/SKILL.md snippets,
 * and 120s single-use Extension Pairing code generation (copy-only, never clickable chrome-extension:// links).
 */

import { AGENT_EXTENSION_ID } from '../../shared/agent-extension.js';

export function getAgentAdminCode() {
	return `
    // ========== Agent / API 管理模块（懒加载） ==========
    const AGENT_EXTENSION_FIXED_ID = ${JSON.stringify(AGENT_EXTENSION_ID)};
    const agentAdminState = {
      initialized: false,
      loading: false,
      tokens: [],
      editingId: null,
      revealedToken: null,
      revealedPairing: null,
      pairingTimer: null
    };

    function encodeAgentBase64Url(text) {
      const bytes = new TextEncoder().encode(text);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    }

    function clearAgentPairingRevealDom() {
      agentAdminState.revealedPairing = null;
      if (agentAdminState.pairingTimer !== null) {
        clearInterval(agentAdminState.pairingTimer);
        agentAdminState.pairingTimer = null;
      }
      const pairingBox = document.getElementById('agentPairingRevealBox');
      if (pairingBox) {
        pairingBox.replaceChildren();
        pairingBox.hidden = true;
      }
    }

    function clearAgentSensitiveRevealDom() {
      agentAdminState.revealedToken = null;
      const tokenBox = document.getElementById('agentTokenRevealBox');
      if (tokenBox) {
        tokenBox.replaceChildren();
        tokenBox.hidden = true;
      }
      clearAgentPairingRevealDom();
      if (agentAdminState.editingId !== null) {
        cancelEditingAgentToken();
      }
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) clearAgentSensitiveRevealDom();
      });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', clearAgentSensitiveRevealDom);
    }

    if (typeof onAgentRevealClear === 'function') {
      onAgentRevealClear(clearAgentSensitiveRevealDom);
    }

    if (typeof onAgentSessionChange === 'function') {
      onAgentSessionChange(verified => {
        if (!verified) {
          clearAgentSensitiveRevealDom();
          agentAdminState.tokens = [];
          agentAdminState.editingId = null;
          renderAgentTokenList();
        }
      });
    }

    if (typeof onAgentLanguageChange === 'function') {
      onAgentLanguageChange(() => {
        if (agentAdminState.initialized) renderAgentSettingsPanel();
      });
    }

    async function copyAgentText(text, toastKey = 'agentCopied') {
      try {
        const clipboard = getBrowserClipboard();
        const copied = await clipboard.writeText(text);
        if (copied) {
          showCenterToast('✅', t(toastKey));
          return true;
        }
      } catch {}
      showCenterToast('❌', t('otpCopyFailed'));
      return false;
    }

    function buildAgentMcpSnippet(tokenValue) {
      const origin = window.location.origin;
      return JSON.stringify({
        mcpServers: {
          '2fa-manager': {
            url: origin + '/mcp',
            headers: {
              Authorization: 'Bearer ' + tokenValue
            }
          }
        }
      }, null, 2);
    }

    function buildAgentCurlSnippet(tokenValue) {
      const origin = window.location.origin;
      return 'curl -sS -H "Authorization: Bearer ' + tokenValue + '" "' + origin + '/api/agent/otp?q=GitHub"';
    }

    function buildAgentSkillSnippet() {
      const origin = window.location.origin;
      return [
        '# 2FA Manager Agent Skill',
        '',
        'Use the environment variable \\\`$TWOFA_AGENT_TOKEN\\\` (never hardcode tokens in prompts or git).',
        '',
        '1. List authorized accounts (metadata only):',
        '   curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" "' + origin + '/api/agent/accounts"',
        '',
        '2. Fetch a fresh TOTP/Steam code (auto-waits if remaining < 5s):',
        '   curl -sS -H "Authorization: Bearer $TWOFA_AGENT_TOKEN" "' + origin + '/api/agent/otp?service=<service>&account=<account>&minRemaining=5"',
        '',
        '3. Or connect via MCP Streamable HTTP endpoint: ' + origin + '/mcp'
      ].join('\\n');
    }

    function buildAgentAutoconfigUrl(instanceOrigin, pairingCode) {
      const payload = JSON.stringify({ instanceOrigin, pairingCode });
      return 'chrome-extension://' + AGENT_EXTENSION_FIXED_ID + '/options.html#autoconfig=' + encodeAgentBase64Url(payload);
    }

    function createAgentElement(tag, options = {}) {
      const el = document.createElement(tag);
      if (options.className) el.className = options.className;
      if (options.id) el.id = options.id;
      if (options.text !== undefined) el.textContent = options.text;
      if (options.type) el.type = options.type;
      if (options.attrs) {
        for (const [key, value] of Object.entries(options.attrs)) el.setAttribute(key, value);
      }
      return el;
    }

    function parseExpirySelection(value) {
      const days = Number(value);
      if (!Number.isFinite(days) || days <= 0) return null;
      return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    }

    function collectSelectedAccountIds(containerId) {
      const container = document.getElementById(containerId);
      if (!container) return [];
      return Array.from(container.querySelectorAll('input[type="checkbox"]:checked'))
        .map(input => String(input.value))
        .filter(Boolean);
    }

    function populateAgentAccountChecklist(containerId, selectedIds = []) {
      const container = document.getElementById(containerId);
      if (!container) return;
      const selectedSet = new Set(Array.isArray(selectedIds) ? selectedIds.map(String) : []);
      const records = accountStore.getRecords();
      container.replaceChildren();
      if (!records.length) {
        container.append(createAgentElement('p', { className: 'settings-desc', text: t('agentNoAccountsAvailable') }));
        return;
      }
      for (const item of records) {
        const row = createAgentElement('label', { className: 'agent-account-option' });
        const checkbox = createAgentElement('input', { type: 'checkbox' });
        checkbox.value = String(item.id);
        checkbox.checked = selectedSet.has(String(item.id));
        const label = createAgentElement('span', {
          text: (item.name || t('transferUnnamed')) + (item.account ? ' (' + item.account + ')' : '')
        });
        row.append(checkbox, label);
        container.append(row);
      }
    }

    function renderAgentTokenReveal() {
      const box = document.getElementById('agentTokenRevealBox');
      if (!box) return;
      box.replaceChildren();
      const revealed = agentAdminState.revealedToken;
      if (!revealed) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      box.append(
        createAgentElement('h4', { className: 'agent-reveal-title', text: t('agentTokenRevealTitle') }),
        createAgentElement('p', { className: 'settings-desc', text: t('agentTokenRevealDesc') })
      );

      const tokenRow = createAgentElement('div', { className: 'agent-copy-row' });
      const tokenInput = createAgentElement('input', {
        type: 'text',
        className: 'agent-mono-input',
        attrs: { readonly: 'readonly', 'aria-label': t('agentTokenRevealTitle') }
      });
      tokenInput.value = revealed.token;
      const copyTokenBtn = createAgentElement('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: t('copy')
      });
      copyTokenBtn.onclick = () => copyAgentText(revealed.token, 'agentTokenCopied');
      tokenRow.append(tokenInput, copyTokenBtn);
      box.append(tokenRow);

      const snippets = [
        { label: t('agentCopyMcpJson'), text: buildAgentMcpSnippet(revealed.token) },
        { label: t('agentCopyCurl'), text: buildAgentCurlSnippet(revealed.token) },
        { label: t('agentCopySkillPrompt'), text: buildAgentSkillSnippet() }
      ];
      const snippetBar = createAgentElement('div', { className: 'agent-snippet-actions' });
      for (const snippet of snippets) {
        const btn = createAgentElement('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: snippet.label
        });
        btn.onclick = () => copyAgentText(snippet.text, 'agentCopied');
        snippetBar.append(btn);
      }
      const dismissBtn = createAgentElement('button', {
        type: 'button',
        className: 'btn btn-outline btn-sm',
        text: t('agentDismissReveal')
      });
      dismissBtn.onclick = () => {
        agentAdminState.revealedToken = null;
        renderAgentTokenReveal();
      };
      snippetBar.append(dismissBtn);
      box.append(snippetBar);
    }

    function renderAgentPairingReveal() {
      const box = document.getElementById('agentPairingRevealBox');
      if (!box) return;
      box.replaceChildren();
      if (agentAdminState.pairingTimer !== null) {
        clearInterval(agentAdminState.pairingTimer);
        agentAdminState.pairingTimer = null;
      }
      const pairing = agentAdminState.revealedPairing;
      if (!pairing) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      const expiresAtMs = new Date(pairing.expiresAt).getTime();
      const title = createAgentElement('h4', { className: 'agent-reveal-title', text: t('agentPairingRevealTitle') });
      const desc = createAgentElement('p', { className: 'settings-desc', text: t('agentPairingRevealDesc') });
      const countdown = createAgentElement('p', { className: 'agent-pairing-countdown' });

      const updateCountdown = () => {
        const remaining = Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000));
        if (remaining <= 0) {
          clearAgentPairingRevealDom();
          return;
        }
        countdown.textContent = t('agentPairingExpiresIn', { seconds: remaining });
      };
      updateCountdown();
      agentAdminState.pairingTimer = setInterval(updateCountdown, 1000);

      const codeRow = createAgentElement('div', { className: 'agent-copy-row' });
      const codeInput = createAgentElement('input', {
        type: 'text',
        className: 'agent-mono-input',
        attrs: { readonly: 'readonly', 'aria-label': t('agentPairingCodeLabel') }
      });
      codeInput.value = pairing.pairingCode;
      const copyCodeBtn = createAgentElement('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: t('agentCopyPairingCode')
      });
      copyCodeBtn.onclick = () => copyAgentText(pairing.pairingCode, 'agentCopied');
      codeRow.append(codeInput, copyCodeBtn);

      // Copy-only pairing URL — never render a clickable chrome-extension:// hyperlink.
      const urlRow = createAgentElement('div', { className: 'agent-copy-row' });
      const urlInput = createAgentElement('input', {
        type: 'text',
        className: 'agent-mono-input',
        attrs: { readonly: 'readonly', 'aria-label': t('agentPairingLinkLabel') }
      });
      const pairingUrl = buildAgentAutoconfigUrl(pairing.instanceOrigin, pairing.pairingCode);
      urlInput.value = pairingUrl;
      const copyUrlBtn = createAgentElement('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: t('agentCopyPairingLink')
      });
      copyUrlBtn.onclick = () => copyAgentText(pairingUrl, 'agentCopied');
      urlRow.append(urlInput, copyUrlBtn);

      const dismissBtn = createAgentElement('button', {
        type: 'button',
        className: 'btn btn-outline btn-sm',
        text: t('agentDismissReveal')
      });
      dismissBtn.onclick = () => {
        agentAdminState.revealedPairing = null;
        renderAgentPairingReveal();
      };

      box.append(title, desc, countdown, codeRow, urlRow, dismissBtn);
    }

    function renderAgentTokenList() {
      const list = document.getElementById('agentTokenList');
      if (!list) return;
      list.replaceChildren();
      if (agentAdminState.loading) {
        list.append(createAgentElement('p', { className: 'settings-desc', text: t('loading') }));
        return;
      }
      if (!agentAdminState.tokens.length) {
        list.append(createAgentElement('p', { className: 'settings-desc', text: t('agentTokenListEmpty') }));
        return;
      }
      for (const item of agentAdminState.tokens) {
        const card = createAgentElement('div', { className: 'agent-token-card' });
        const header = createAgentElement('div', { className: 'agent-token-card-header' });
        const nameEl = createAgentElement('strong', { text: item.name });
        const prefixEl = createAgentElement('code', { className: 'agent-token-prefix', text: item.tokenPrefix });
        header.append(nameEl, prefixEl);

        const meta = createAgentElement('div', { className: 'agent-token-meta' });
        const scopeText = item.allowedAccountIds === null
          ? t('agentScopeAll')
          : t('agentScopeWhitelistCount', { count: item.allowedAccountIds.length });
        const hotpText = item.allowHotpAdvance ? t('agentHotpAllowed') : t('agentHotpDenied');
        const isExpired = Boolean(item.expired || (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()));
        const expiryText = item.expiresAt
          ? (isExpired ? t('agentTokenExpired') : t('agentTokenExpiresAt', { date: formatI18nDate(item.expiresAt) }))
          : t('agentTokenNeverExpires');
        const usedText = item.lastUsedAt
          ? t('agentTokenLastUsed', { date: formatI18nDate(item.lastUsedAt) })
          : t('agentTokenNeverUsed');
        const caps = [hotpText];
        if (item.allowAccountWrite) caps.push(t('agentCapAccountWriteBadge'));
        if (item.allowAccountImportBackup) caps.push(t('agentCapImportBackupBadge'));
        if (item.allowSecretRead) caps.push(t('agentCapSecretReadBadge'));
        if (item.allowTokenManage) caps.push(t('agentCapTokenManageBadge'));
        meta.textContent = [scopeText, ...caps, expiryText, usedText].join(' · ');

        const actions = createAgentElement('div', { className: 'agent-token-actions' });
        const editBtn = createAgentElement('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: t('cardMenuEdit')
        });
        editBtn.onclick = () => startEditingAgentToken(item);
        const revokeBtn = createAgentElement('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          text: t('agentRevokeToken')
        });
        revokeBtn.onclick = () => void revokeAgentToken(item.id, item.name);
        actions.append(editBtn, revokeBtn);

        card.append(header, meta, actions);
        list.append(card);
      }
    }

    function setAgentTokenExpiryKeepOption(enabled) {
      const expirySelect = document.getElementById('agentTokenExpiry');
      if (!expirySelect) return;
      let keepOpt = expirySelect.querySelector('option[value="keep"]');
      if (enabled) {
        if (!keepOpt) {
          keepOpt = createAgentElement('option', { text: t('agentExpiryKeep') });
          keepOpt.value = 'keep';
          expirySelect.prepend(keepOpt);
        }
        expirySelect.value = 'keep';
      } else {
        if (keepOpt) keepOpt.remove();
        expirySelect.value = 'never';
      }
    }

    function startEditingAgentToken(item) {
      agentAdminState.editingId = item.id;
      const nameInput = document.getElementById('agentTokenName');
      const scopeSelect = document.getElementById('agentTokenScopeMode');
      const hotpInput = document.getElementById('agentTokenAllowHotp');
      const submitBtn = document.getElementById('agentTokenSubmitBtn');
      const cancelBtn = document.getElementById('agentTokenCancelEditBtn');
      if (nameInput) nameInput.value = item.name || '';
      if (scopeSelect) {
        scopeSelect.value = item.allowedAccountIds === null ? 'all' : 'whitelist';
        toggleAgentScopePicker('agentTokenScopeMode', 'agentTokenWhitelistBox');
      }
      populateAgentAccountChecklist('agentTokenAccountList', item.allowedAccountIds || []);
      setAgentTokenExpiryKeepOption(true);
      if (hotpInput) hotpInput.checked = Boolean(item.allowHotpAdvance);
      const setChecked = (id, val) => { const el = document.getElementById(id); if (el) el.checked = Boolean(val); };
      setChecked('agentTokenAllowAccountWrite', item.allowAccountWrite);
      setChecked('agentTokenAllowImportBackup', item.allowAccountImportBackup);
      setChecked('agentTokenAllowSecretRead', item.allowSecretRead);
      setChecked('agentTokenAllowTokenManage', item.allowTokenManage);
      if (submitBtn) submitBtn.textContent = t('agentUpdateTokenBtn');
      if (cancelBtn) cancelBtn.hidden = false;
      nameInput?.focus();
    }

    function cancelEditingAgentToken() {
      agentAdminState.editingId = null;
      const nameInput = document.getElementById('agentTokenName');
      const scopeSelect = document.getElementById('agentTokenScopeMode');
      const hotpInput = document.getElementById('agentTokenAllowHotp');
      const submitBtn = document.getElementById('agentTokenSubmitBtn');
      const cancelBtn = document.getElementById('agentTokenCancelEditBtn');
      if (nameInput) nameInput.value = '';
      if (scopeSelect) {
        scopeSelect.value = 'all';
        toggleAgentScopePicker('agentTokenScopeMode', 'agentTokenWhitelistBox');
      }
      populateAgentAccountChecklist('agentTokenAccountList', []);
      setAgentTokenExpiryKeepOption(false);
      if (hotpInput) hotpInput.checked = false;
      ['agentTokenAllowAccountWrite', 'agentTokenAllowImportBackup', 'agentTokenAllowSecretRead', 'agentTokenAllowTokenManage'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.checked = false;
      });
      if (submitBtn) submitBtn.textContent = t('agentCreateTokenBtn');
      if (cancelBtn) cancelBtn.hidden = true;
    }

    function toggleAgentScopePicker(selectId, boxId) {
      const select = document.getElementById(selectId);
      const box = document.getElementById(boxId);
      if (select && box) box.hidden = select.value !== 'whitelist';
    }

    async function loadAgentTokens() {
      agentAdminState.loading = true;
      renderAgentTokenList();
      try {
        const response = await authenticatedFetch('/api/agent/tokens', {
          headers: { 'X-Requested-With': 'XMLHttpRequest' }
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401 || response.status === 403) {
          handleUnauthorized();
          return;
        }
        if (!response.ok || !data.ok) {
          throw new Error(data.error?.message || data.message || t('agentLoadTokensFailed'));
        }
        agentAdminState.tokens = Array.isArray(data.tokens) ? data.tokens : [];
      } catch (error) {
        showCenterToast('❌', error.message || t('agentLoadTokensFailed'));
      } finally {
        agentAdminState.loading = false;
        renderAgentTokenList();
      }
    }

    async function submitAgentTokenForm() {
      const name = String(document.getElementById('agentTokenName')?.value || '').trim();
      if (!name) {
        showCenterToast('⚠️', t('agentTokenNameRequired'));
        return;
      }
      const scopeMode = document.getElementById('agentTokenScopeMode')?.value || 'all';
      const allowedAccounts = scopeMode === 'whitelist' ? collectSelectedAccountIds('agentTokenAccountList') : null;
      const allowHotpAdvance = Boolean(document.getElementById('agentTokenAllowHotp')?.checked);
      const allowAccountWrite = Boolean(document.getElementById('agentTokenAllowAccountWrite')?.checked);
      const allowAccountImportBackup = Boolean(document.getElementById('agentTokenAllowImportBackup')?.checked);
      const allowSecretRead = Boolean(document.getElementById('agentTokenAllowSecretRead')?.checked);
      const allowTokenManage = Boolean(document.getElementById('agentTokenAllowTokenManage')?.checked);
      const expiryValue = document.getElementById('agentTokenExpiry')?.value || 'never';
      const isEdit = Boolean(agentAdminState.editingId);
      const url = isEdit ? '/api/agent/tokens/' + encodeURIComponent(agentAdminState.editingId) : '/api/agent/tokens';
      const method = isEdit ? 'PUT' : 'POST';
      const payload = {
        name,
        allowedAccounts,
        allowHotpAdvance,
        allowAccountWrite,
        allowAccountImportBackup,
        allowSecretRead,
        allowTokenManage
      };
      if (!(isEdit && expiryValue === 'keep')) {
        payload.expiresAt = parseExpirySelection(expiryValue);
      }

      try {
        const response = await authenticatedFetch(url, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify(payload)
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401 || response.status === 403) {
          handleUnauthorized();
          return;
        }
        if (!response.ok || !data.ok) {
          throw new Error(data.error?.message || data.message || t('agentSaveTokenFailed'));
        }
        if (!isEdit && data.token) {
          agentAdminState.revealedToken = { token: data.token, record: data.record };
          renderAgentTokenReveal();
        }
        cancelEditingAgentToken();
        showCenterToast('✅', t(isEdit ? 'agentTokenUpdated' : 'agentTokenCreated'));
        await loadAgentTokens();
      } catch (error) {
        showCenterToast('❌', error.message || t('agentSaveTokenFailed'));
      }
    }

    async function revokeAgentToken(id, name) {
      const confirmed = await showConfirmDialog({
        title: t('agentRevokeToken'),
        message: t('agentRevokeTokenConfirm', { name: name || id }),
        confirmText: t('agentRevokeToken'),
        cancelText: t('cancel'),
        danger: true
      });
      if (!confirmed) return;
      try {
        const response = await authenticatedFetch('/api/agent/tokens/' + encodeURIComponent(id), {
          method: 'DELETE',
          headers: { 'X-Requested-With': 'XMLHttpRequest' }
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401 || response.status === 403) {
          handleUnauthorized();
          return;
        }
        if (!response.ok || !data.ok) {
          throw new Error(data.error?.message || data.message || t('agentRevokeFailed'));
        }
        showCenterToast('✅', t('agentTokenRevoked'));
        await loadAgentTokens();
      } catch (error) {
        showCenterToast('❌', error.message || t('agentRevokeFailed'));
      }
    }

    async function revokeAllAgentTokens() {
      const confirmed = await showConfirmDialog({
        title: t('agentRevokeAllTitle'),
        message: t('agentRevokeAllConfirm'),
        confirmText: t('agentRevokeAllBtn'),
        cancelText: t('cancel'),
        danger: true
      });
      if (!confirmed) return;
      try {
        const response = await authenticatedFetch('/api/agent/tokens', {
          method: 'DELETE',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            'X-Confirm-Revoke-All': 'revoke-all-agent-tokens'
          }
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401 || response.status === 403) {
          handleUnauthorized();
          return;
        }
        if (!response.ok || !data.ok) {
          throw new Error(data.error?.message || data.message || t('agentRevokeFailed'));
        }
        clearAgentSensitiveRevealDom();
        showCenterToast('✅', t('agentAllTokensRevoked'));
        await loadAgentTokens();
      } catch (error) {
        showCenterToast('❌', error.message || t('agentRevokeFailed'));
      }
    }

    async function generateAgentPairing() {
      const name = String(document.getElementById('agentPairingName')?.value || '').trim() || t('agentPairingDefaultName');
      const scopeMode = document.getElementById('agentPairingScopeMode')?.value || 'all';
      const allowedAccounts = scopeMode === 'whitelist' ? collectSelectedAccountIds('agentPairingAccountList') : null;
      const allowHotpAdvance = Boolean(document.getElementById('agentPairingAllowHotp')?.checked);
      const allowAccountWrite = Boolean(document.getElementById('agentPairingAllowAccountWrite')?.checked);
      const allowAccountImportBackup = Boolean(document.getElementById('agentPairingAllowImportBackup')?.checked);
      const allowSecretRead = Boolean(document.getElementById('agentPairingAllowSecretRead')?.checked);
      const allowTokenManage = Boolean(document.getElementById('agentPairingAllowTokenManage')?.checked);
      const tokenExpiresAt = parseExpirySelection(document.getElementById('agentPairingExpiry')?.value || 'never');
      const rawOrigins = String(document.getElementById('agentPairingOrigins')?.value || '').trim();
      const autofillOrigins = rawOrigins
        ? rawOrigins.split(/[\\s,]+/).map(item => item.trim()).filter(Boolean)
        : [];
      try {
        const response = await authenticatedFetch('/api/agent/pairings', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify({
            name,
            allowedAccounts,
            allowHotpAdvance,
            allowAccountWrite,
            allowAccountImportBackup,
            allowSecretRead,
            allowTokenManage,
            tokenExpiresAt,
            autofillOrigins
          })
        });
        const data = await response.json().catch(() => ({}));
        if (response.status === 401 || response.status === 403) {
          handleUnauthorized();
          return;
        }
        if (!response.ok || !data.ok) {
          throw new Error(data.error?.message || data.message || t('agentPairingFailed'));
        }
        agentAdminState.revealedPairing = {
          pairingCode: data.pairingCode,
          instanceOrigin: data.instanceOrigin || window.location.origin,
          expiresAt: data.expiresAt
        };
        renderAgentPairingReveal();
        showCenterToast('✅', t('agentPairingCreated'));
      } catch (error) {
        showCenterToast('❌', error.message || t('agentPairingFailed'));
      }
    }

    function createExpirySelect(id) {
      const select = createAgentElement('select', { id, className: 'settings-select' });
      [
        ['never', 'agentExpiryNever'],
        ['7', 'agentExpiry7Days'],
        ['30', 'agentExpiry30Days'],
        ['90', 'agentExpiry90Days'],
        ['365', 'agentExpiry365Days']
      ].forEach(([val, key]) => {
        const opt = createAgentElement('option', { text: t(key) });
        opt.value = val;
        select.append(opt);
      });
      return select;
    }

    function renderAgentSettingsPanel() {
      const root = document.getElementById('agentSettingsPanel');
      if (!root) return;
      agentAdminState.editingId = null;
      root.replaceChildren();

      // 1. Trust boundary & Web UI data-otp-next-code notice
      const noticeBox = createAgentElement('div', { className: 'settings-info-box' });
      noticeBox.append(createAgentElement('p', { text: t('agentSecurityBoundaryNotice') }));
      root.append(noticeBox);

      // 2. Create / Edit Agent Token section
      const createSection = createAgentElement('div', { className: 'settings-section' });
      createSection.append(
        createAgentElement('h3', { className: 'settings-section-title', text: t('agentCreateTokenTitle') }),
        createAgentElement('p', { className: 'settings-desc', text: t('agentCreateTokenDesc') })
      );

      const form = createAgentElement('div', { className: 'settings-form' });
      const nameField = createAgentElement('div', { className: 'settings-field' });
      nameField.append(
        createAgentElement('label', { text: t('agentTokenNameLabel'), attrs: { for: 'agentTokenName' } }),
        createAgentElement('input', {
          id: 'agentTokenName',
          type: 'text',
          attrs: { maxlength: '64', autocomplete: 'off', placeholder: t('agentTokenNamePlaceholder') }
        })
      );

      const scopeField = createAgentElement('div', { className: 'settings-field' });
      scopeField.append(createAgentElement('label', { text: t('agentScopeLabel'), attrs: { for: 'agentTokenScopeMode' } }));
      const scopeSelect = createAgentElement('select', { id: 'agentTokenScopeMode', className: 'settings-select' });
      const optAll = createAgentElement('option', { text: t('agentScopeAllDynamic') });
      optAll.value = 'all';
      const optWl = createAgentElement('option', { text: t('agentScopeWhitelist') });
      optWl.value = 'whitelist';
      scopeSelect.append(optAll, optWl);
      scopeSelect.onchange = () => toggleAgentScopePicker('agentTokenScopeMode', 'agentTokenWhitelistBox');
      scopeField.append(scopeSelect, createAgentElement('p', { className: 'settings-desc', text: t('agentScopeHelp') }));

      const whitelistBox = createAgentElement('div', { id: 'agentTokenWhitelistBox', className: 'agent-whitelist-box' });
      whitelistBox.hidden = true;
      whitelistBox.append(createAgentElement('div', { id: 'agentTokenAccountList', className: 'agent-account-list' }));

      const expiryField = createAgentElement('div', { className: 'settings-field' });
      expiryField.append(
        createAgentElement('label', { text: t('agentExpiryLabel'), attrs: { for: 'agentTokenExpiry' } }),
        createExpirySelect('agentTokenExpiry')
      );

      const makeCheckboxRow = (id, labelKey) => {
        const field = createAgentElement('label', { className: 'settings-checkbox-field', attrs: { for: id } });
        field.append(
          createAgentElement('input', { id, type: 'checkbox' }),
          createAgentElement('span', { text: t(labelKey) })
        );
        return field;
      };
      const hotpField = makeCheckboxRow('agentTokenAllowHotp', 'agentAllowHotpLabel');
      const accountWriteField = makeCheckboxRow('agentTokenAllowAccountWrite', 'agentAllowAccountWriteLabel');
      const importBackupField = makeCheckboxRow('agentTokenAllowImportBackup', 'agentAllowImportBackupLabel');
      const secretReadField = makeCheckboxRow('agentTokenAllowSecretRead', 'agentAllowSecretReadLabel');
      const tokenManageField = makeCheckboxRow('agentTokenAllowTokenManage', 'agentAllowTokenManageLabel');

      const btnRow = createAgentElement('div', { className: 'agent-form-actions' });
      const submitBtn = createAgentElement('button', {
        id: 'agentTokenSubmitBtn',
        type: 'button',
        className: 'btn btn-primary',
        text: t('agentCreateTokenBtn')
      });
      submitBtn.onclick = () => void submitAgentTokenForm();
      const cancelBtn = createAgentElement('button', {
        id: 'agentTokenCancelEditBtn',
        type: 'button',
        className: 'btn btn-secondary',
        text: t('cancel')
      });
      cancelBtn.hidden = true;
      cancelBtn.onclick = () => cancelEditingAgentToken();
      btnRow.append(submitBtn, cancelBtn);

      form.append(
        nameField,
        scopeField,
        whitelistBox,
        expiryField,
        hotpField,
        accountWriteField,
        importBackupField,
        secretReadField,
        tokenManageField,
        btnRow
      );
      createSection.append(form);

      const tokenRevealBox = createAgentElement('div', { id: 'agentTokenRevealBox', className: 'agent-reveal-box' });
      tokenRevealBox.hidden = true;
      createSection.append(tokenRevealBox);
      root.append(createSection, createAgentElement('div', { className: 'settings-divider' }));

      // 3. Extension One-Time Pairing section
      const pairingSection = createAgentElement('div', { className: 'settings-section', id: 'agentPairingSection' });
      pairingSection.append(
        createAgentElement('h3', { className: 'settings-section-title', text: t('agentPairingTitle') }),
        createAgentElement('p', { className: 'settings-desc', text: t('agentPairingDesc') })
      );
      const pairingForm = createAgentElement('div', { className: 'settings-form' });
      const pairingNameField = createAgentElement('div', { className: 'settings-field' });
      pairingNameField.append(
        createAgentElement('label', { text: t('agentTokenNameLabel'), attrs: { for: 'agentPairingName' } }),
        createAgentElement('input', {
          id: 'agentPairingName',
          type: 'text',
          attrs: { maxlength: '64', autocomplete: 'off', placeholder: t('agentPairingDefaultName') }
        })
      );
      const pairingScopeField = createAgentElement('div', { className: 'settings-field' });
      pairingScopeField.append(createAgentElement('label', { text: t('agentScopeLabel'), attrs: { for: 'agentPairingScopeMode' } }));
      const pairingScopeSelect = createAgentElement('select', { id: 'agentPairingScopeMode', className: 'settings-select' });
      const pOptAll = createAgentElement('option', { text: t('agentScopeAllDynamic') });
      pOptAll.value = 'all';
      const pOptWl = createAgentElement('option', { text: t('agentScopeWhitelist') });
      pOptWl.value = 'whitelist';
      pairingScopeSelect.append(pOptAll, pOptWl);
      pairingScopeSelect.onchange = () => toggleAgentScopePicker('agentPairingScopeMode', 'agentPairingWhitelistBox');
      pairingScopeField.append(pairingScopeSelect);

      const pairingWhitelistBox = createAgentElement('div', { id: 'agentPairingWhitelistBox', className: 'agent-whitelist-box' });
      pairingWhitelistBox.hidden = true;
      pairingWhitelistBox.append(createAgentElement('div', { id: 'agentPairingAccountList', className: 'agent-account-list' }));

      const pairingExpiryField = createAgentElement('div', { className: 'settings-field' });
      pairingExpiryField.append(
        createAgentElement('label', { text: t('agentExpiryLabel'), attrs: { for: 'agentPairingExpiry' } }),
        createExpirySelect('agentPairingExpiry')
      );

      const pairingOriginsField = createAgentElement('div', { className: 'settings-field' });
      pairingOriginsField.append(
        createAgentElement('label', { text: t('agentPairingOriginsLabel'), attrs: { for: 'agentPairingOrigins' } }),
        createAgentElement('input', {
          id: 'agentPairingOrigins',
          type: 'text',
          attrs: { autocomplete: 'off', placeholder: 'https://github.com, https://accounts.google.com' }
        }),
        createAgentElement('p', { className: 'settings-desc', text: t('agentPairingOriginsHelp') })
      );

      const pairingHotpField = makeCheckboxRow('agentPairingAllowHotp', 'agentAllowHotpLabel');
      const pairingAccountWriteField = makeCheckboxRow('agentPairingAllowAccountWrite', 'agentAllowAccountWriteLabel');
      const pairingImportBackupField = makeCheckboxRow('agentPairingAllowImportBackup', 'agentAllowImportBackupLabel');
      const pairingSecretReadField = makeCheckboxRow('agentPairingAllowSecretRead', 'agentAllowSecretReadLabel');
      const pairingTokenManageField = makeCheckboxRow('agentPairingAllowTokenManage', 'agentAllowTokenManageLabel');

      const pairingBtn = createAgentElement('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: t('agentGeneratePairingBtn')
      });
      pairingBtn.onclick = () => void generateAgentPairing();

      pairingForm.append(
        pairingNameField,
        pairingScopeField,
        pairingWhitelistBox,
        pairingExpiryField,
        pairingOriginsField,
        pairingHotpField,
        pairingAccountWriteField,
        pairingImportBackupField,
        pairingSecretReadField,
        pairingTokenManageField,
        pairingBtn
      );
      pairingSection.append(pairingForm);

      const pairingRevealBox = createAgentElement('div', { id: 'agentPairingRevealBox', className: 'agent-reveal-box' });
      pairingRevealBox.hidden = true;
      pairingSection.append(pairingRevealBox);
      root.append(pairingSection, createAgentElement('div', { className: 'settings-divider' }));

      // 4. Existing tokens list + Revoke All
      const listSection = createAgentElement('div', { className: 'settings-section' });
      const listHeader = createAgentElement('div', { className: 'agent-list-header' });
      listHeader.append(createAgentElement('h3', { className: 'settings-section-title', text: t('agentTokenListTitle') }));
      const revokeAllBtn = createAgentElement('button', {
        type: 'button',
        className: 'btn btn-danger btn-sm',
        text: t('agentRevokeAllBtn')
      });
      revokeAllBtn.onclick = () => void revokeAllAgentTokens();
      listHeader.append(revokeAllBtn);
      listSection.append(listHeader, createAgentElement('div', { id: 'agentTokenList', className: 'agent-token-list' }));
      root.append(listSection);

      populateAgentAccountChecklist('agentTokenAccountList', []);
      populateAgentAccountChecklist('agentPairingAccountList', []);
      renderAgentTokenReveal();
      renderAgentPairingReveal();
      renderAgentTokenList();
    }

    async function initAgentSettingsPanel() {
      agentAdminState.initialized = true;
      renderAgentSettingsPanel();
      await loadAgentTokens();
    }

    window.initAgentSettingsPanel = initAgentSettingsPanel;
    window.clearAgentSensitiveRevealDom = clearAgentSensitiveRevealDom;
`;
}
