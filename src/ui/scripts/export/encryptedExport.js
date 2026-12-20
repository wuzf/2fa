/**
 * 导出模块 - 原生 JSON 构建与全格式通用密码加密导出
 * 由主导出模块 (scripts/export.js) 与拆分导出模块 (scripts/export/index.js) 共用，避免逻辑漂移
 */

export function getEncryptedExportCode() {
	return `
    // 构建本地 JSON 导出载荷
    function buildLocalJsonExportData(sortedSecrets, options = {}) {
      const exportData = {
        version: '1.0',
        exportDate: new Date().toISOString(),
        count: sortedSecrets.length,
        secrets: sortedSecrets.map(secret => {
          const type = secret.type || 'TOTP';
          const normalizedType = type.toUpperCase();
          const entry = {
            issuer: secret.name,
            account: secret.account || '',
            secret: String(secret.secret || '').replace(/[\\s\\-+]/g, '').toUpperCase(),
            type: type,
            digits: secret.digits || (normalizedType === 'STEAM' ? 5 : 6),
            period: secret.period || 30,
            algorithm: secret.algorithm || 'SHA1'
          };
          // HOTP 类型才需要 counter
          if (normalizedType === 'HOTP') {
            entry.counter = secret.counter || 0;
          }
          return entry;
        })
      };

      // 添加元数据（如果有）
      if (options.metadata) {
        exportData.metadata = options.metadata;
      }

      return exportData;
    }

    // ==================== 全格式可选加密导出 ====================

    const ENCRYPTED_EXPORT_FORMAT = '2fa-encrypted-export';
    const ENCRYPTED_EXPORT_VERSION = 1;
    const ENCRYPTED_EXPORT_PBKDF2_ITERATIONS = 600000;
    const ENCRYPTED_EXPORT_MIN_ITERATIONS = 10000;
    const ENCRYPTED_EXPORT_MAX_ITERATIONS = 2000000;
    let encryptedExportGeneration = 0;
    let encryptedExportInFlightGeneration = 0;
    let pendingEncryptedExportRequest = null;

    function isBuiltInEncryptedOrQrFormat(format) {
      return format === 'google' || format === 'freeotp' || format === 'totp-auth';
    }

    function isExportEncryptionEnabled() {
      const toggle = document.getElementById('exportEncryptToggle');
      return Boolean(toggle && toggle.checked);
    }

    function syncExportSecurityNote() {
      const note = document.getElementById('exportSecurityNote');
      if (!note) return;
      const encrypted = isExportEncryptionEnabled();
      const key = encrypted ? 'pageExportEncryptedNotice' : 'pageExportPlaintextWarning';
      note.setAttribute('data-i18n', key);
      note.textContent = t(key);
      note.classList.toggle('is-encrypted', encrypted);
    }

    function getEncryptedExportFormatDisplayName(format) {
      const labels = {
        txt: 'OTPAuth TXT',
        json: 'JSON',
        csv: 'CSV',
        html: 'HTML',
        '2fas': '2FAS',
        aegis: 'Aegis JSON',
        'aegis-txt': 'Aegis TXT',
        andotp: 'andOTP',
        authpro: 'Authenticator Pro',
        'authenticator-txt': 'Authenticator Pro TXT',
        'bitwarden-auth-csv': 'Bitwarden Auth CSV',
        'bitwarden-auth-json': 'Bitwarden Auth JSON',
        'ente-auth': 'Ente Auth TXT',
        'freeotp-plus': 'FreeOTP+ JSON',
        'freeotp-txt': 'FreeOTP+ TXT',
        lastpass: 'LastPass',
        proton: 'Proton',
        winauth: 'WinAuth TXT'
      };
      return labels[format] || String(format || '').toUpperCase();
    }

    function bytesToExportBase64(bytes) {
      const chunkSize = 0x8000;
      let binary = '';
      for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, chunk);
      }
      return btoa(binary);
    }

    function buildEncryptedExportFilename(filename) {
      const safeName = String(filename || '2FA-secrets.txt');
      const dotIndex = safeName.lastIndexOf('.');
      const stem = dotIndex > 0 ? safeName.slice(0, dotIndex) : safeName;
      const ext = dotIndex > 0 ? safeName.slice(dotIndex) : '.txt';
      if (/-encrypted(?:-\\d{4}-\\d{2}-\\d{2})?$/i.test(stem)) {
        return safeName;
      }
      const dateMatch = stem.match(/(-\\d{4}-\\d{2}-\\d{2})$/);
      if (dateMatch) {
        return stem.slice(0, -dateMatch[1].length) + '-encrypted' + dateMatch[1] + ext;
      }
      return stem + '-encrypted' + ext;
    }

    function clearEncryptedExportPasswords() {
      const passwordInput = document.getElementById('encryptedExportPassword');
      const confirmInput = document.getElementById('encryptedExportConfirmPassword');
      if (passwordInput) passwordInput.value = '';
      if (confirmInput) confirmInput.value = '';
    }

    function buildEncryptedExportAad(meta) {
      return new TextEncoder().encode(
        JSON.stringify([
          String(meta.format || ENCRYPTED_EXPORT_FORMAT),
          Number(meta.version || ENCRYPTED_EXPORT_VERSION),
          String(meta.payloadFormat || 'unknown'),
          String(meta.payloadFilename || '2FA-secrets.txt'),
          String(meta.payloadMimeType || 'text/plain;charset=utf-8')
        ])
      );
    }

    async function encryptExportText(plaintext, meta = {}, password, options = {}) {
      const iterations = Number.isInteger(options.iterations) &&
        options.iterations >= ENCRYPTED_EXPORT_MIN_ITERATIONS &&
        options.iterations <= ENCRYPTED_EXPORT_MAX_ITERATIONS
        ? options.iterations
        : ENCRYPTED_EXPORT_PBKDF2_ITERATIONS;
      const encoder = new TextEncoder();
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const payloadFormat = String(meta.payloadFormat || 'unknown');
      const payloadFilename = String(meta.payloadFilename || '2FA-secrets.txt');
      const payloadMimeType = String(meta.payloadMimeType || 'text/plain;charset=utf-8');
      const additionalData = buildEncryptedExportAad({
        format: ENCRYPTED_EXPORT_FORMAT,
        version: ENCRYPTED_EXPORT_VERSION,
        payloadFormat: payloadFormat,
        payloadFilename: payloadFilename,
        payloadMimeType: payloadMimeType
      });

      const baseKey = await crypto.subtle.importKey(
        'raw',
        encoder.encode(password),
        'PBKDF2',
        false,
        ['deriveKey']
      );

      const aesKey = await crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          salt: salt,
          iterations: iterations,
          hash: 'SHA-256'
        },
        baseKey,
        {
          name: 'AES-GCM',
          length: 256
        },
        false,
        ['encrypt']
      );

      const plaintextBytes = encoder.encode(String(plaintext));
      const ciphertextBuffer = await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: iv,
          additionalData: additionalData
        },
        aesKey,
        plaintextBytes
      );

      return {
        format: ENCRYPTED_EXPORT_FORMAT,
        version: ENCRYPTED_EXPORT_VERSION,
        encrypted: true,
        exportDate: meta.exportDate || new Date().toISOString(),
        count: Number.isInteger(meta.count) && meta.count >= 0 ? meta.count : 0,
        payloadFormat: payloadFormat,
        payloadFilename: payloadFilename,
        payloadMimeType: payloadMimeType,
        kdf: {
          name: 'PBKDF2',
          hash: 'SHA-256',
          iterations: iterations,
          salt: bytesToExportBase64(salt)
        },
        cipher: {
          name: 'AES-GCM',
          iv: bytesToExportBase64(iv)
        },
        ciphertext: bytesToExportBase64(new Uint8Array(ciphertextBuffer))
      };
    }

    async function readExportPayloadText(content) {
      if (typeof content === 'string') {
        return content;
      }
      if (content && typeof content.arrayBuffer === 'function') {
        const buffer = await content.arrayBuffer();
        return new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(buffer));
      }
      if (content && typeof content.text === 'function') {
        return await content.text();
      }
      if (content instanceof Uint8Array) {
        return new TextDecoder('utf-8', { ignoreBOM: true }).decode(content);
      }
      if (content instanceof ArrayBuffer) {
        return new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(content));
      }
      return String(content ?? '');
    }

    async function finalizeExportFile(content, filename, mimeType, options = {}) {
      const password = options && options.encryptPassword;
      if (!password) {
        return await downloadFile(content, filename, mimeType);
      }

      if (typeof options.shouldAbort === 'function' && options.shouldAbort()) {
        return false;
      }

      const plaintext = await readExportPayloadText(content);
      if (typeof options.shouldAbort === 'function' && options.shouldAbort()) {
        return false;
      }

      const envelope = await encryptExportText(
        plaintext,
        {
          count: Number.isInteger(options.secretCount) ? options.secretCount : 0,
          payloadFormat: options.payloadFormat || options.formatName || 'export',
          payloadFilename: filename,
          payloadMimeType: mimeType || 'text/plain;charset=utf-8'
        },
        password,
        options
      );

      if (typeof options.shouldAbort === 'function' && options.shouldAbort()) {
        return false;
      }

      const encryptedFilename = buildEncryptedExportFilename(filename);
      const saved = await downloadFile(
        JSON.stringify(envelope, null, 2),
        encryptedFilename,
        'application/json;charset=utf-8'
      );

      if (typeof options.shouldAbort === 'function' && options.shouldAbort()) {
        return false;
      }

      return saved;
    }

    function formatExportSuccessLabel(label, options = {}) {
      if (options && options.encryptPassword) {
        return label + ' · ' + t('transferEncryptedBadge');
      }
      return label;
    }

    function showEncryptedExportModal(request = {}) {
      encryptedExportGeneration += 1;
      encryptedExportInFlightGeneration = 0;
      const normalizedRequest = typeof request === 'string'
        ? { mode: 'secrets', format: request }
        : {
            mode: request.mode || 'secrets',
            format: request.format || 'json',
            count: request.count,
            onConfirm: request.onConfirm
          };
      pendingEncryptedExportRequest = normalizedRequest;

      showModal('encryptedExportModal', () => {
        const countEl = document.getElementById('encryptedExportCount');
        const formatEl = document.getElementById('encryptedExportFormatLabel');
        const count = Number.isInteger(normalizedRequest.count)
          ? normalizedRequest.count
          : (typeof secrets !== 'undefined' && Array.isArray(secrets) ? secrets.length : 0);
        if (countEl) countEl.textContent = count;
        if (formatEl) formatEl.textContent = getEncryptedExportFormatDisplayName(normalizedRequest.format);
        clearEncryptedExportPasswords();
        const submitBtn = document.getElementById('encryptedExportSubmitBtn');
        if (submitBtn) submitBtn.disabled = false;
        const passwordInput = document.getElementById('encryptedExportPassword');
        if (passwordInput) passwordInput.focus();
      });
    }

    function hideEncryptedExportModal() {
      encryptedExportGeneration += 1;
      encryptedExportInFlightGeneration = 0;
      pendingEncryptedExportRequest = null;
      clearEncryptedExportPasswords();
      const submitBtn = document.getElementById('encryptedExportSubmitBtn');
      if (submitBtn) submitBtn.disabled = false;
      hideModal('encryptedExportModal');
    }

    async function executeEncryptedExport() {
      if (encryptedExportInFlightGeneration !== 0 && encryptedExportInFlightGeneration === encryptedExportGeneration) {
        return;
      }

      const request = pendingEncryptedExportRequest;
      if (!request) {
        return;
      }

      const passwordInput = document.getElementById('encryptedExportPassword');
      const confirmInput = document.getElementById('encryptedExportConfirmPassword');
      const submitBtn = document.getElementById('encryptedExportSubmitBtn');
      const password = passwordInput ? passwordInput.value : '';
      const confirmPassword = confirmInput ? confirmInput.value : '';

      if (!password) {
        showCenterToast('❌', t('transferEncryptionPassword'));
        return;
      }

      if (password !== confirmPassword) {
        showCenterToast('❌', t('transferPasswordMismatch'));
        return;
      }

      const generation = ++encryptedExportGeneration;
      encryptedExportInFlightGeneration = generation;
      if (submitBtn) submitBtn.disabled = true;

      try {
        showCenterToast('⏳', t('transferEncryptingBackup'));
        const shouldAbort = () => generation !== encryptedExportGeneration;
        let saved;

        if (typeof request.onConfirm === 'function') {
          saved = await request.onConfirm(password, { shouldAbort });
        } else {
          const sortSelect = document.getElementById('exportSortOrder');
          const sortValue = sortSelect ? sortSelect.value : 'index-asc';
          const secretsToExport = sortSecretsForExport([...secrets], sortValue);
          saved = await exportSecretsAsFormat(secretsToExport, request.format, {
            encryptPassword: password,
            secretCount: secretsToExport.length,
            payloadFormat: request.format,
            shouldAbort: shouldAbort
          });
        }

        if (generation !== encryptedExportGeneration) return;
        if (saved !== false) {
          hideEncryptedExportModal();
        }
      } catch (error) {
        if (generation !== encryptedExportGeneration) return;
        console.error('加密导出失败:', error);
        showCenterToast('❌', t('transferExportFailedPrefix') + error.message);
      } finally {
        if (generation === encryptedExportGeneration) {
          encryptedExportInFlightGeneration = 0;
          if (submitBtn) submitBtn.disabled = false;
        }
      }
    }
`;
}
