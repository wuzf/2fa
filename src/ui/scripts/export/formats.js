/**
 * 导出模块 - 标准格式
 * 包含 OTPAuth、JSON、CSV、HTML 等标准格式导出
 */

import { getStandaloneHead } from '../../standalone.js';
import { getBackupDocumentStyles } from '../../styles/backupDocument.js';
import { getEncryptedExportCode } from './encryptedExport.js';

/**
 * 获取标准格式导出代码
 * @returns {string} JavaScript 代码
 */
export function getStandardFormatsCode() {
	return `
    // ========== 标准格式导出 ==========

    // 通用导出函数
    async function exportSecretsAsFormat(secretsData, format, options = {}) {
      const opts = {
        filenamePrefix: options.filenamePrefix || '2FA-secrets',
        source: options.source || 'export',
        metadata: options.metadata || {},
        encryptPassword: options.encryptPassword || '',
        shouldAbort: options.shouldAbort,
        iterations: options.iterations,
        secretCount: Number.isInteger(options.secretCount) ? options.secretCount : secretsData.length,
        payloadFormat: options.payloadFormat || format
      };

      switch(format) {
        case 'txt':
          return await exportStandardFormatViaApi(secretsData, format, opts);
        case 'json':
          return await exportStandardFormatViaApi(secretsData, format, opts);
        case 'csv':
          return await exportStandardFormatViaApi(secretsData, format, opts);
        case 'html':
          return await exportStandardFormatViaApi(secretsData, format, opts);
        case 'google':
          showExportToGoogleModal();
          return true;
        case 'aegis':
          return await exportAsAegis(secretsData, opts);
        case 'andotp':
          return await exportAsAndOTP(secretsData, opts);
        case 'freeotp-plus':
          return await exportAsFreeOTPPlusJSON(secretsData, opts);
        case 'freeotp':
          showFreeOTPExportModal();
          return true;
        case 'totp-auth':
          showTOTPAuthExportModal();
          return true;
        case 'lastpass':
          return await exportAsLastPass(secretsData, opts);
        case 'proton':
          return await exportAsProtonAuthenticator(secretsData, opts);
        case 'authpro':
          return await exportAsAuthenticatorPro(secretsData, opts);
        case 'bitwarden-auth-csv':
          return await exportAsBitwardenAuthenticatorCSV(secretsData, opts);
        case 'bitwarden-auth-json':
          return await exportAsBitwardenAuthenticatorJSON(secretsData, opts);
        case 'ente-auth':
        case 'winauth':
        case 'aegis-txt':
        case 'authenticator-txt':
        case 'freeotp-txt':
          return await exportAsOTPAuth(secretsData, { ...opts, formatName: format, payloadFormat: format });
        default:
          showCenterToast('❌', t('transferUnsupportedExport'));
          return false;
      }
    }

    // 导出为 OTPAuth 文本格式
    async function exportStandardFormatLocally(sortedSecrets, format, options = {}) {
      switch (format) {
        case 'txt':
          return await exportAsOTPAuth(sortedSecrets, {
            ...options,
            formatName: 'otpauth',
            payloadFormat: 'txt'
          });
        case 'json':
          return await exportAsJSON(sortedSecrets, { ...options, payloadFormat: 'json' });
        case 'csv':
          return await exportAsCSV(sortedSecrets, { ...options, payloadFormat: 'csv' });
        case 'html':
          return await exportAsHTML(sortedSecrets, { ...options, payloadFormat: 'html' });
        default:
          throw new Error(t('transferUnsupportedExport'));
      }
    }

    function shouldFallbackToLocalStandardExport(responseStatus, errorData) {
      return responseStatus === 413 || Boolean(errorData && errorData.offline === true);
    }

    async function exportStandardFormatViaApi(sortedSecrets, format, options = {}) {
      const isAborted = () => typeof options.shouldAbort === 'function' && options.shouldAbort();
      const fallbackToLocalExport = async (reasonMessage) => {
        if (isAborted()) return false;
        console.warn('Export API unavailable, falling back to local export:', reasonMessage);
        showCenterToast('⚠️', reasonMessage);
        return await exportStandardFormatLocally(sortedSecrets, format, options);
      };

      try {
        if (isAborted()) return false;
        showCenterToast('INFO', t('transferPreparingExport'));

        const response = await authenticatedFetch('/api/secrets/export', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            format: format,
            language: getLanguage(),
            filenamePrefix: options.filenamePrefix || '2FA-secrets',
            metadata: options.metadata || {},
            secrets: sortedSecrets
          })
        });

        if (response.status === 202) {
          let errorMessage = t('transferOnlineRequired');
          try {
            const queuedData = await response.clone().json();
            if (queuedData && queuedData.offline) {
              errorMessage = queuedData.message || queuedData.detail || errorMessage;
            }
          } catch {
            // ignore non-JSON queued responses
          }
          throw new Error(errorMessage);
        }

        if (response.status !== 200) {
          let errorMessage = t('transferExportFailed');
          let errorData = null;
          try {
            errorData = await response.json();
            errorMessage = errorData.message || errorData.error || errorMessage;
          } catch {
            // ignore non-JSON error responses
          }

          if (isAborted()) return false;

          if (shouldFallbackToLocalStandardExport(response.status, errorData)) {
            const fallbackMessage = response.status === 413
              ? t('transferLargeLocalExport')
              : t('transferOfflineLocalExport');
            return await fallbackToLocalExport(fallbackMessage);
          }

          throw new Error(errorMessage);
        }

        const contentDisposition = response.headers.get('Content-Disposition');
        if (!contentDisposition) {
          throw new Error(t('transferMissingDownload'));
        }

        let filename = (options.filenamePrefix || '2FA-secrets') + '-' + format + '-' + getDateString();
        if (contentDisposition) {
          const filenameMatch = contentDisposition.match(/filename="(.+)"/);
          if (filenameMatch) {
            filename = filenameMatch[1];
          }
        }

        const blob = await response.blob();
        if (isAborted()) return false;
        const saved = await finalizeExportFile(
          blob,
          filename,
          blob.type || response.headers.get('Content-Type') || 'application/octet-stream',
          {
            ...options,
            secretCount: sortedSecrets.length,
            payloadFormat: options.payloadFormat || format
          }
        );
        if (saved) {
          const formatNames = {
            txt: 'OTPAuth TXT',
            json: 'JSON',
            csv: 'CSV',
            html: 'HTML'
          };
          showExportSuccess(sortedSecrets.length, formatExportSuccessLabel(formatNames[format] || format.toUpperCase(), options));
        }
        return saved;
      } catch (error) {
        if (isAborted()) return false;
        const errorMessage = error && error.message ? error.message : t('transferExportFailed');
        const isNetworkFailure = error && (error.name === 'TypeError' || /Failed to fetch|NetworkError/i.test(errorMessage));

        if (isNetworkFailure) {
          return await fallbackToLocalExport(t('transferNetworkLocalExport'));
        }

        console.error('Export failed:', error);
        showCenterToast('ERR', t('transferExportFailedPrefixASCII') + errorMessage);
        return false;
      }
    }

    function buildLocalOTPAuthUrl(secret) {
      const serviceName = String(secret.name || 'Unknown').trim() || 'Unknown';
      const accountName = secret.account ? String(secret.account).trim() : '';
      const rawType = String(secret.type || 'TOTP').toUpperCase();
      const type = rawType === 'HOTP' ? 'HOTP' : rawType === 'STEAM' ? 'STEAM' : 'TOTP';
      const label = accountName
        ? encodeURIComponent(serviceName) + ':' + encodeURIComponent(accountName)
        : encodeURIComponent(serviceName);
      const params = new URLSearchParams({
        secret: String(secret.secret || '').replace(/[\\s\\-+]/g, '').toUpperCase(),
        digits: String(secret.digits || (type === 'STEAM' ? 5 : 6)),
        algorithm: String(secret.algorithm || 'SHA1').toUpperCase()
      });

      if (serviceName) {
        params.set('issuer', serviceName);
      }

      if (type === 'HOTP') {
        params.set('counter', String(secret.counter || 0));
        return 'otpauth://hotp/' + label + '?' + params.toString();
      }

      params.set('period', String(secret.period || 30));
      const scheme = type === 'STEAM' ? 'steam' : 'totp';
      return 'otpauth://' + scheme + '/' + label + '?' + params.toString();
    }

    async function exportAsOTPAuth(sortedSecrets, options = {}) {
      const filenamePrefix = options.filenamePrefix || '2FA-secrets';
      const formatName = options.formatName || 'otpauth';
      const otpauthUrls = sortedSecrets.map(secret => buildLocalOTPAuthUrl(secret));

      const content = otpauthUrls.join('\\n');
      const saved = await finalizeExportFile(content, filenamePrefix + '-' + formatName + '-' + getDateString() + '.txt', 'text/plain;charset=utf-8', {
        ...options,
        secretCount: sortedSecrets.length,
        payloadFormat: options.payloadFormat || formatName
      });
      if (saved) {
        showExportSuccess(sortedSecrets.length, formatExportSuccessLabel(t('transferOTPAuthText'), options));
      }
      return saved;
    }

    // 导出为 JSON 格式
    async function exportAsJSON(sortedSecrets, options = {}) {
      const filenamePrefix = options.filenamePrefix || '2FA-secrets';
      const exportData = buildLocalJsonExportData(sortedSecrets, options);

      const content = JSON.stringify(exportData, null, 2);
      const saved = await finalizeExportFile(content, filenamePrefix + '-data-' + getDateString() + '.json', 'application/json;charset=utf-8', {
        ...options,
        secretCount: sortedSecrets.length,
        payloadFormat: options.payloadFormat || 'json'
      });
      if (saved) {
        showExportSuccess(sortedSecrets.length, formatExportSuccessLabel(t('transferJSONData'), options));
      }
      return saved;
    }
${getEncryptedExportCode()}

    // 导出为 CSV 格式
    async function exportAsCSV(sortedSecrets, options = {}) {
      const filenamePrefix = options.filenamePrefix || '2FA-secrets';
      const headers = [t('transferService'), t('transferAccountInfo'), t('transferSecret'), t('transferType'), t('transferDigits'), t('transferPeriodSeconds'), t('transferAlgorithm'), t('transferCounter')];
      const csvRows = [headers.map(escapeCSV).join(',')];

      sortedSecrets.forEach(secret => {
        const type = (secret.type || 'TOTP').toUpperCase();
        const row = [
          escapeCSV(secret.name),
          escapeCSV(secret.account || ''),
          escapeCSV(secret.secret.toUpperCase()),
          escapeCSV(secret.type || 'TOTP'),
          secret.digits || (type === 'STEAM' ? 5 : 6),
          secret.period || 30,
          escapeCSV(secret.algorithm || 'SHA1'),
          type === 'HOTP' ? (secret.counter || 0) : ''
        ];
        csvRows.push(row.join(','));
      });

      const content = csvRows.join('\\n');
      const bom = '\\uFEFF';
      const saved = await finalizeExportFile(bom + content, filenamePrefix + '-table-' + getDateString() + '.csv', 'text/csv;charset=utf-8', {
        ...options,
        secretCount: sortedSecrets.length,
        payloadFormat: options.payloadFormat || 'csv'
      });
      if (saved) {
        showExportSuccess(sortedSecrets.length, formatExportSuccessLabel(t('transferCSVTable'), options));
      }
      return saved;
    }

    async function exportAsHTML(sortedSecrets, options = {}) {
      const filenamePrefix = options.filenamePrefix || '2FA-secrets';
      const exportTimestamp = new Date().toISOString();
      const normalizedSecrets = sortedSecrets.map(secret => {
        const rawType = String(secret.type || 'TOTP').toUpperCase();
        const type = rawType === 'HOTP' ? 'HOTP' : rawType === 'STEAM' ? 'STEAM' : 'TOTP';
        return {
          name: String(secret.name || 'Unknown').trim() || 'Unknown',
          account: String(secret.account || '').trim(),
          secret: String(secret.secret || '').replace(/[\\s\\-+]/g, '').toUpperCase(),
          type,
          digits: secret.digits || (type === 'STEAM' ? 5 : 6),
          period: secret.period || 30,
          algorithm: String(secret.algorithm || 'SHA1').toUpperCase(),
          counter: secret.counter || 0
        };
      });

      const embeddedPayload = escapeHTML(JSON.stringify({
        version: '1.0',
        format: 'html',
        timestamp: exportTimestamp,
        reason: options.source || 'export',
        count: normalizedSecrets.length,
        skippedInvalidCount: 0,
        secrets: normalizedSecrets,
        metadata: options.metadata || {}
      }, null, 2));

      const rowsHtml = normalizedSecrets.map(secret =>
        '        <tr>\\n' +
        '          <td>' + escapeHTML(secret.name) + '</td>\\n' +
        '          <td>' + escapeHTML(secret.account || '') + '</td>\\n' +
        '          <td><code>' + escapeHTML(secret.secret) + '</code></td>\\n' +
        '          <td>' + escapeHTML(secret.type) + '</td>\\n' +
        '          <td>' + secret.digits + '</td>\\n' +
        '          <td>' + secret.period + '</td>\\n' +
        '          <td>' + escapeHTML(secret.algorithm) + '</td>\\n' +
        '          <td>' + secret.counter + '</td>\\n' +
        '          <td class="qr-cell qr-cell-placeholder">' + escapeHTML(t('transferQRNotEmbedded')) + '</td>\\n' +
        '        </tr>\\n'
      ).join('');

      const htmlContent = '<!DOCTYPE html>\\n' +
        '<html lang="' + escapeHTML(getLanguage()) + '">\\n' +
        '<head>\\n' +
        ${JSON.stringify(getStandaloneHead('__BACKUP_DOCUMENT_TITLE__', getBackupDocumentStyles())).replace(/</g, '\\u003c')}.replace('__BACKUP_DOCUMENT_TITLE__', escapeHTML(t('transferBackupTitle'))) +
        '  <meta name="2fa-backup-meta" content="skippedInvalidCount=0">\\n' +
        '</head>\\n' +
        '<body data-skipped-invalid-count="0">\\n' +
        '  <main class="backup-document"><header class="document-header"><h1>' + escapeHTML(t('transferBackupTitle')) + '</h1><div class="meta">\\n' +
        '  <p>' + escapeHTML(t('transferCreatedTime')) + escapeHTML(formatI18nDate(exportTimestamp)) + '</p>\\n' +
        '  <p>' + escapeHTML(t('transferBackupCount')) + normalizedSecrets.length + '</p>\\n' +
        '  </div></header>\\n' +
        '  <div class="table-scroll" role="region" aria-label="' + escapeHTML(t('transferBackupTable')) + '" tabindex="0">\\n' +
        '  <table data-skipped-invalid-count="0">\\n' +
        '    <thead>\\n' +
        '      <tr>\\n' +
        '        <th>' + escapeHTML(t('transferService')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferAccountInfo')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferSecret')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferType')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferDigits')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferPeriodSeconds')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferAlgorithm')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferCounter')) + '</th>\\n' +
        '        <th>' + escapeHTML(t('transferQRCode')) + '</th>\\n' +
        '      </tr>\\n' +
        '    </thead>\\n' +
        '    <tbody>\\n' +
               rowsHtml +
        '    </tbody>\\n' +
        '  </table>\\n' +
        '  </div></main>\\n' +
        '  <script id="__2fa_backup_data__" type="application/json">' + embeddedPayload + '<' + '/script>\\n' +
        '</body>\\n' +
        '</html>';

      const saved = await finalizeExportFile(htmlContent, filenamePrefix + '-backup-' + getDateString() + '.html', 'text/html;charset=utf-8', {
        ...options,
        secretCount: sortedSecrets.length,
        payloadFormat: options.payloadFormat || 'html'
      });
      if (saved) {
        showExportSuccess(sortedSecrets.length, formatExportSuccessLabel('HTML', options));
      }
      return saved;
    }
`;
}
