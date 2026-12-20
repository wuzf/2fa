/**
 * 导入解析器模块
 * 包含各种格式的解析函数（CSV、HTML、JSON等）
 */

import { BACKUP_DOCUMENT_LOCALES } from '../../../utils/backup-locales.js';

/**
 * 获取CSV解析器代码
 * @returns {string} JavaScript 代码
 */
export function getCSVParserCode() {
	const legacyAliases = [
		['服务名称', '服務名稱', 'service', 'service name'],
		['账户信息', '账户名称', '账户', '帳戶資訊', '帳戶名稱', '帳戶', 'account', 'account name'],
		['密钥', '金鑰', 'secret'],
		['类型', '類型', 'type'],
		['位数', '位數', 'digits'],
		['周期', '週期', 'period', 'period (seconds)'],
		['算法', '演算法', 'algorithm'],
		['计数器', '計數器', 'counter'],
	];
	const aliases = legacyAliases.map((values, index) => [
		...new Set(
			[...values, ...Object.values(BACKUP_DOCUMENT_LOCALES).map((locale) => locale.headers[index])].map((value) =>
				value.trim().toLowerCase(),
			),
		),
	]);
	return `
    // ========== CSV 解析器 ==========
    const CSV_COLUMN_ALIASES = ${JSON.stringify(aliases)};
    function isKnownCSVHeader(header) {
      return parseCSVLine(header).some(column => {
        const value = column.trim().toLowerCase();
        return CSV_COLUMN_ALIASES[2].includes(value) || value === 'login_totp';
      });
    }

    /**
     * 解析CSV格式的导入数据
     * 支持2FA导出的CSV格式和Bitwarden Authenticator CSV格式
     * @param {string} csvContent - CSV内容
     * @returns {Array<string>} - 转换为 otpauth:// URL 格式的数组
     */
    function parseCSVImport(csvContent) {
      const otpauthUrls = [];

      try {
        // 按行分割
        const lines = csvContent.split('\\n').filter(line => line.trim());

        if (lines.length < 2) {
          console.warn('CSV文件内容太少');
          return otpauthUrls;
        }

        // 检查第一行是否是标题行
        const header = lines[0];

        // 检测 Bitwarden Authenticator CSV 格式: folder,favorite,type,name,login_uri,login_totp
        const bitwardenHeaders = parseCSVLine(header).map(column => column.toLowerCase());
        if (bitwardenHeaders.includes('login_totp') && bitwardenHeaders.includes('folder')) {
          console.log('检测到 Bitwarden Authenticator CSV 格式');
          const totpIndex = bitwardenHeaders.indexOf('login_totp');

          for (let i = 1; i < lines.length; i++) {
            try {
              const line = lines[i].trim();
              if (!line) continue;

              // Parse the CSV field before the URI; decoding the entire URI corrupts
              // escaped ampersands, hashes and percent signs in account labels.
              const otpauthUrl = parseCSVLine(line)[totpIndex];
              if (otpauthUrl && /^otpauth:\\/\\/(totp|hotp|steam)\\//i.test(otpauthUrl)) {
                otpauthUrls.push(otpauthUrl);
                console.log('Bitwarden Auth CSV 第', i + 1, '行解析成功');
              }
            } catch (err) {
              console.error('解析 Bitwarden Auth CSV 第', i + 1, '行失败:', err);
            }
          }

          console.log('成功从 Bitwarden Authenticator CSV 解析', otpauthUrls.length, '条密钥');
          return otpauthUrls;
        }

        // 原有的 2FA CSV 格式检测
        const headers = parseCSVLine(header).map(value => value.trim().toLowerCase());
        const indexOf = (aliases, column) => {
          const exactIndex = headers.findIndex(value => aliases.includes(value));
          if (exactIndex >= 0 || column !== 5) return exactIndex;
          // Older CSV imports accepted period headers with arbitrary unit labels.
          return headers.findIndex(value => value.includes('周期') || value.includes('period'));
        };
        const [serviceIndex, accountIndex, secretIndex, typeIndex, digitsIndex, periodIndex, algoIndex, counterIndex] =
          CSV_COLUMN_ALIASES.map(indexOf);
        if (secretIndex < 0) return otpauthUrls;

        console.log('CSV列索引:', { serviceIndex, accountIndex, secretIndex, typeIndex, digitsIndex, periodIndex, algoIndex });

        // 解析数据行（跳过标题行）
        for (let i = 1; i < lines.length; i++) {
          try {
            const line = lines[i].trim();
            if (!line) continue;

            const fields = parseCSVLine(line);

            const service = serviceIndex >= 0 ? fields[serviceIndex] : '';
            const account = accountIndex >= 0 ? fields[accountIndex] : '';
            const secret = secretIndex >= 0 ? fields[secretIndex] : '';
            const rawType = typeIndex >= 0 ? String(fields[typeIndex] || '').trim().toUpperCase() : 'TOTP';
            const type = rawType === 'HOTP' ? 'hotp' : rawType === 'STEAM' ? 'steam' : 'totp';
            const defaultDigits = type === 'steam' ? 5 : 6;
            const digits = digitsIndex >= 0 ? parseInt(fields[digitsIndex]) || defaultDigits : defaultDigits;
            const period = periodIndex >= 0 ? parseInt(fields[periodIndex]) || 30 : 30;
            const algo = (algoIndex >= 0 && fields[algoIndex]) ? fields[algoIndex] : 'SHA1';
            const counter = counterIndex >= 0 ? Number(fields[counterIndex]) || 0 : 0;

            // 验证必要数据
            if (!secret || !secret.trim()) {
              console.warn('第', i + 1, '行：跳过空密钥');
              continue;
            }

            // 清理密钥
            const cleanSecret = secret.replace(/\\s+/g, '').toUpperCase();

            // 构建 otpauth:// URL
            let label = '';
            if (service && account) {
              label = encodeURIComponent(service) + ':' + encodeURIComponent(account);
            } else if (service) {
              label = encodeURIComponent(service);
            } else if (account) {
              label = encodeURIComponent(account);
            } else {
              label = 'Unknown';
            }

            const params = new URLSearchParams();
            params.set('secret', cleanSecret);
            if (service) params.set('issuer', service);
            if (digits !== 6) params.set('digits', digits);
            if (type === 'hotp') params.set('counter', counter);
            else if (period !== 30) params.set('period', period);
            if (algo !== 'SHA1') params.set('algorithm', algo);

            const otpauthUrl = 'otpauth://' + type + '/' + label + '?' + params.toString();
            otpauthUrls.push(otpauthUrl);

            console.log('CSV第', i + 1, '行解析成功:', service, account);

          } catch (err) {
            console.error('解析CSV第', i + 1, '行失败:', err);
          }
        }

        console.log('成功从CSV解析', otpauthUrls.length, '条密钥');

      } catch (error) {
        console.error('解析CSV失败:', error);
      }

      return otpauthUrls;
    }
`;
}

/**
 * 获取JSON解析器代码（LastPass等格式）
 * @returns {string} JavaScript 代码
 */
export function getJSONParserCode() {
	return `
    // ========== JSON 解析器 ==========

    function normalizeJsonImportType(type) {
      const normalized = String(type || 'TOTP').toLowerCase();
      if (normalized === 'hotp') return 'hotp';
      if (normalized === 'steam') return 'steam';
      return 'totp';
    }

    function normalizeJsonImportAlgorithm(algorithm) {
      return String(algorithm || 'SHA1').toUpperCase();
    }

    function normalizeJsonImportSecret(secret) {
      if (Array.isArray(secret)) {
        return bytesToBase32(secret);
      }

      return String(secret || '').replace(/[\\s\\-+]/g, '').toUpperCase();
    }

    function buildJsonImportLabel(issuer, account, fallbackLabel) {
      if (issuer && account) {
        return encodeURIComponent(issuer) + ':' + encodeURIComponent(account);
      }

      if (fallbackLabel) {
        return encodeURIComponent(fallbackLabel);
      }

      if (issuer) {
        return encodeURIComponent(issuer);
      }

      if (account) {
        return encodeURIComponent(account);
      }

      return 'Unknown';
    }

    function buildJsonImportOTPAuthUrl({
      issuer = '',
      account = '',
      secret = '',
      type = 'TOTP',
      digits = 6,
      period = 30,
      algorithm = 'SHA1',
      counter = 0,
      label = ''
    }) {
      const cleanSecret = normalizeJsonImportSecret(secret);
      if (!cleanSecret) {
        return null;
      }

      const normalizedType = normalizeJsonImportType(type);
      const normalizedAlgorithm = normalizeJsonImportAlgorithm(algorithm);
      const parsedDigits = parseInt(digits, 10) || (normalizedType === 'steam' ? 5 : 6);
      const parsedPeriod = parseInt(period, 10) || 30;
      const parsedCounter = parseInt(counter, 10) || 0;
      const finalLabel = buildJsonImportLabel(issuer, account, label);
      const params = new URLSearchParams();

      params.set('secret', cleanSecret);
      if (issuer) params.set('issuer', issuer);
      if (parsedDigits !== 6) params.set('digits', parsedDigits);
      if (normalizedType === 'totp' && parsedPeriod !== 30) params.set('period', parsedPeriod);
      if (normalizedType === 'hotp') params.set('counter', parsedCounter);
      if (normalizedAlgorithm !== 'SHA1') params.set('algorithm', normalizedAlgorithm);

      return 'otpauth://' + normalizedType + '/' + finalLabel + '?' + params.toString();
    }

    function parseStandardJsonEntries(entries, mapper, formatName) {
      const otpauthUrls = [];

      entries.forEach((entry, index) => {
        try {
          const fields = mapper(entry, index);
          if (!fields) {
            return;
          }

          const otpauthUrl = buildJsonImportOTPAuthUrl(fields);
          if (otpauthUrl) {
            otpauthUrls.push(otpauthUrl);
          } else {
            console.warn('跳过无密钥的 ' + formatName + ' 条目 (索引 ' + index + ')');
          }
        } catch (err) {
          console.error('解析 ' + formatName + ' 条目失败 (索引 ' + index + '):', err);
        }
      });

      console.log('成功解析 ' + formatName + ' 格式，共 ' + otpauthUrls.length + ' 条');
      return otpauthUrls;
    }

    function parseUriEntries(entries, selector, formatName) {
      const otpauthUrls = [];

      entries.forEach((entry, index) => {
        try {
          const uri = selector(entry, index);
          if (typeof uri !== 'string' || !uri.trim()) {
            console.warn('跳过无 otpauth URI 的 ' + formatName + ' 条目 (索引 ' + index + ')');
            return;
          }

          const trimmedUri = uri.trim().replace(/&amp;/g, '&');
          if (!trimmedUri.startsWith('otpauth://')) {
            console.warn('跳过非 otpauth URI 的 ' + formatName + ' 条目 (索引 ' + index + ')');
            return;
          }

          otpauthUrls.push(trimmedUri);
        } catch (err) {
          console.error('解析 ' + formatName + ' 条目失败 (索引 ' + index + '):', err);
        }
      });

      console.log('成功解析 ' + formatName + ' 格式，共 ' + otpauthUrls.length + ' 条');
      return otpauthUrls;
    }

    function parseAppJSON(jsonData) {
      // App exports already have separate labels. A round trip through an OTPAuth
      // label loses empty accounts and mistakes colons inside service names for
      // the issuer/account separator. Keep the fields separate until submission.
      const entries = [];
      (jsonData.secrets || []).forEach((secret, index) => {
        try {
          const cleanSecret = normalizeJsonImportSecret(secret.secret);
          if (!cleanSecret) {
            console.warn('跳过无密钥的 ' + t('transferAppJSON') + ' 条目 (索引 ' + index + ')');
            return;
          }
          const issuer = secret.name || secret.issuer || secret.issuerExt || '';
          const account = secret.account ?? secret.label ?? '';
          const type = normalizeJsonImportType(secret.type || secret.tokenType);
          entries.push({
            serviceName: String(issuer || account || 'Unknown'),
            account: String(account),
            secret: cleanSecret,
            type,
            digits: parseInt(secret.digits, 10) || (type === 'steam' ? 5 : 6),
            // As with URI imports, only carry the parameters this OTP type uses.
            period: type === 'totp' ? parseInt(secret.period || secret.timeStep, 10) || 30 : 30,
            algorithm: type === 'steam' ? 'SHA1' : normalizeJsonImportAlgorithm(secret.algorithm || secret.algo),
            counter: type === 'hotp' ? parseInt(secret.counter, 10) || 0 : 0
          });
        } catch (err) {
          console.error('解析 ' + t('transferAppJSON') + ' 条目失败 (索引 ' + index + '):', err);
        }
      });
      return entries;
    }

    function parseFreeOTPPlusJSON(jsonData) {
      return parseStandardJsonEntries(
        jsonData.tokens || [],
        token => ({
          issuer: token.issuerExt || token.issuerInt || '',
          account: token.label || '',
          secret: token.secret || '',
          type: token.type || 'TOTP',
          digits: token.digits,
          period: token.period || 30,
          algorithm: token.algo || token.algorithm || 'SHA1',
          counter: token.counter || 0
        }),
        'FreeOTP+ JSON'
      );
    }

    function parseAegisJSON(jsonData) {
      const entries = jsonData?.db?.entries || [];

      return parseStandardJsonEntries(
        entries,
        entry => ({
          issuer: entry.issuer || '',
          account: entry.name || '',
          secret: entry.info?.secret || '',
          type: entry.type || 'totp',
          digits: entry.info?.digits,
          period: entry.info?.period || 30,
          algorithm: entry.info?.algo || 'SHA1',
          counter: entry.info?.counter || 0
        }),
        'Aegis JSON'
      );
    }

    function parseBitwardenJSON(jsonData) {
      const items = Array.isArray(jsonData) ? jsonData : (jsonData.items || []);
      const otpauthUrls = [];

      items.forEach((item, index) => {
        try {
          const totpValue = String(item?.login?.totp || '').trim();
          if (!totpValue) {
            console.warn('跳过无 totp 字段的 Bitwarden Authenticator 条目 (索引 ' + index + ')');
            return;
          }

          if (totpValue.startsWith('otpauth://')) {
            otpauthUrls.push(totpValue.replace(/&amp;/g, '&'));
            return;
          }

          const issuer = item?.name || '';
          const account = item?.login?.username || '';
          const otpauthUrl = buildJsonImportOTPAuthUrl({
            issuer: issuer,
            account: account,
            label: issuer || account || 'Unknown',
            secret: totpValue,
            type: 'TOTP'
          });

          if (!otpauthUrl) {
            console.warn('跳过无密钥的 Bitwarden Authenticator 条目 (索引 ' + index + ')');
            return;
          }

          otpauthUrls.push(otpauthUrl);
        } catch (err) {
          console.error('解析 Bitwarden Authenticator 条目失败 (索引 ' + index + '):', err);
        }
      });

      console.log('成功解析 Bitwarden Authenticator JSON 格式，共 ' + otpauthUrls.length + ' 条');
      return otpauthUrls;
    }

    function parseProtonJSON(jsonData) {
      const entries = Array.isArray(jsonData) ? jsonData : (jsonData.entries || []);
      return parseUriEntries(entries, entry => entry?.content?.uri, 'Proton Authenticator JSON');
    }

    function parseAndOTPJSON(jsonData) {
      const entries = Array.isArray(jsonData) ? jsonData : (jsonData.accounts || []);

      return parseStandardJsonEntries(
        entries,
        entry => ({
          issuer: entry.issuer || '',
          account: entry.label || entry.account || '',
          secret: entry.secret || '',
          type: entry.type || 'TOTP',
          digits: entry.digits,
          period: entry.period || 30,
          algorithm: entry.algorithm || 'SHA1',
          counter: entry.counter || 0
        }),
        'andOTP JSON'
      );
    }

    // ========== Steam 令牌（Watt Toolkit / Steam++ / SDA maFile） ==========

    /**
     * 判断条目是否为 Steam 本地令牌文件（maFile）
     * Watt Toolkit（Steam++）和 Steam Desktop Authenticator 都以 shared_secret 保存令牌
     */
    function isSteamMaFile(entry) {
      return !!(
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof entry.shared_secret === 'string' &&
        entry.shared_secret.trim()
      );
    }

    /**
     * 将 Steam maFile 的 shared_secret（标准 Base64 编码的二进制密钥）转换为 Base32
     */
    function normalizeSteamMaFileSecret(raw) {
      const trimmed = String(raw || '').trim().replace(/\\s+/g, '');
      if (!trimmed) return '';

      const standardBase64 = trimmed.replace(/-/g, '+').replace(/_/g, '/');
      const padRemainder = standardBase64.length % 4;
      const paddedBase64 = padRemainder === 0
        ? standardBase64
        : padRemainder === 1
          ? ''
          : standardBase64 + '='.repeat(4 - padRemainder);

      if (paddedBase64 && /^[A-Za-z0-9+/]+={0,2}$/.test(paddedBase64)) {
        try {
          const binary = atob(paddedBase64);
          if (binary.length >= 5) {
            const rawBytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) rawBytes[i] = binary.charCodeAt(i);
            return bytesToBase32(rawBytes);
          }
        } catch {
          // 忽略并尝试 Base32 回退
        }
      }

      const cleanBase32 = trimmed.replace(/[\\s\\-+]/g, '').toUpperCase();
      return /^[A-Z2-7]+=*$/.test(cleanBase32) ? cleanBase32 : '';
    }

    /**
     * 把 maFile 条目转换为导入用的结构化数据
     * Steam Guard 验证码固定为5位字符、30秒周期、SHA1算法，因此不使用 otpauth URL 中转
     */
    function buildSteamImportEntry(entry) {
      const secret = normalizeSteamMaFileSecret(entry.shared_secret);
      const account = String(entry.account_name || entry.accountName || entry.account || '').trim();
      return {
        serviceName: 'Steam',
        account: account,
        secret: secret,
        type: 'steam',
        digits: 5,
        period: 30,
        algorithm: 'SHA1',
        counter: 0
      };
    }

    /**
     * 解析一个或多个 Steam maFile 条目
     * @param {Array<Object>} entries - maFile 数组
     * @returns {Array<Object>} 结构化导入条目
     */
    function parseSteamMaFiles(entries) {
      const steamEntries = [];

      entries.forEach((entry, index) => {
        try {
          if (!isSteamMaFile(entry)) {
            console.warn('跳过非 Steam maFile 条目 (索引 ' + index + ')');
            return;
          }

          const parsed = buildSteamImportEntry(entry);
          if (!parsed.secret) {
            console.warn('跳过无 shared_secret 的 Steam 条目 (索引 ' + index + ')');
            return;
          }

          steamEntries.push(parsed);
        } catch (err) {
          console.error('解析 Steam maFile 条目失败 (索引 ' + index + '):', err);
        }
      });

      console.log('成功解析 Steam maFile 格式，共 ' + steamEntries.length + ' 条');
      return steamEntries;
    }

    function isLastPassAccountsJSON(accounts) {      return accounts.some(item => item && typeof item === 'object' && (
        'issuerName' in item ||
        'userName' in item ||
        'originalIssuerName' in item ||
        'originalUserName' in item ||
        'name' in item ||
        'timeStep' in item ||
        'folderData' in item ||
        'pushNotification' in item
      ));
    }

    function isAndOTPWrappedAccountsJSON(accounts) {
      return accounts.some(item => item && typeof item === 'object' && (
        'label' in item ||
        'account' in item
      ) && ('secret' in item));
    }

    function parseAuthProType(type) {
      if (type === 1 || String(type) === '1') {
        return 'hotp';
      }

      if (type === 4 || String(type) === '4') {
        return 'steam';
      }

      return 'totp';
    }

    function parseAuthProAlgorithm(algorithm) {
      if (algorithm === 1 || String(algorithm) === '1') {
        return 'SHA256';
      }

      if (algorithm === 2 || String(algorithm) === '2') {
        return 'SHA512';
      }

      if (typeof algorithm === 'string' && algorithm.toUpperCase().startsWith('SHA')) {
        return algorithm.toUpperCase();
      }

      return 'SHA1';
    }

    function parseAuthProJSON(jsonData) {
      return parseStandardJsonEntries(
        jsonData.Authenticators || [],
        authenticator => ({
          issuer: authenticator.Issuer || '',
          account: authenticator.Username || '',
          label: authenticator.Issuer || authenticator.Username || 'Unknown',
          secret: authenticator.Secret || '',
          type: parseAuthProType(authenticator.Type),
          digits: authenticator.Digits,
          period: authenticator.Period || 30,
          algorithm: parseAuthProAlgorithm(authenticator.Algorithm),
          counter: authenticator.Counter || 0
        }),
        'Authenticator Pro JSON'
      );
    }

    function parse2FASJSON(jsonData) {
      return parseStandardJsonEntries(
        jsonData.services || [],
        service => ({
          issuer: service.otp?.issuer || service.name || '',
          account: service.otp?.account || service.otp?.label || '',
          secret: service.secret || '',
          type: service.otp?.tokenType || 'TOTP',
          digits: service.otp?.digits,
          period: service.otp?.period || 30,
          algorithm: service.otp?.algorithm || 'SHA1',
          counter: service.otp?.counter || 0
        }),
        '2FAS JSON'
      );
    }

    /**
     * 解析 LastPass JSON 格式
     * @param {Object} jsonData - JSON 数据
     * @returns {Array<string>} otpauth:// URL 数组
     */
    function parseLastPassJSON(jsonData) {
      const otpauthUrls = [];

      try {
        // LastPass JSON 结构: { accounts: [...] }
        const accounts = jsonData.accounts || [];

        accounts.forEach((account, index) => {
          try {
            // LastPass 账户结构
            const issuer = account.issuerName || account.issuer || '';
            const name = account.userName || account.name || '';
            const secret = account.secret || '';
            const digits = account.digits || 6;
            const period = account.timeStep || account.period || 30;
            const algo = account.algorithm || 'SHA1';

            if (!secret) {
              console.warn('跳过无密钥的 LastPass 条目 (索引 ' + index + ')');
              return;
            }

            const otpauthUrl = buildJsonImportOTPAuthUrl({
              issuer: issuer,
              account: name,
              secret: secret,
              type: 'TOTP',
              digits: digits,
              period: period,
              algorithm: algo
            });

            if (!otpauthUrl) {
              console.warn('跳过无密钥的 LastPass 条目 (索引 ' + index + ')');
              return;
            }

            otpauthUrls.push(otpauthUrl);

            console.log('LastPass 条目 ' + (index + 1) + ':', issuer, name);
          } catch (err) {
            console.error('解析 LastPass 条目失败 (索引 ' + index + '):', err);
          }
        });

        console.log('成功解析 LastPass 格式，共 ' + otpauthUrls.length + ' 条');
      } catch (error) {
        console.error('解析 LastPass JSON 失败:', error);
      }

      return otpauthUrls;
    }

    /**
     * 统一解析支持的 JSON 导入格式
     * @param {Object|Array} jsonData - JSON 数据
     * @returns {Array<string|Object>} App JSON fields, or OTPAuth URLs for other formats
     */
    function parseJsonImport(jsonData) {
      if (Array.isArray(jsonData)) {
        if (jsonData.every(item => typeof item === 'string')) {
          const otpauthUrls = jsonData
            .map(item => String(item || '').trim())
            .filter(item => item.startsWith('otpauth://'));

          if (otpauthUrls.length > 0) {
            return otpauthUrls;
          }
        }

        if (jsonData.some(isSteamMaFile)) {
          return parseSteamMaFiles(jsonData);
        }

        if (jsonData.some(item => item && typeof item === 'object' && ('secret' in item) && ('label' in item || 'issuer' in item))) {
          return parseAndOTPJSON(jsonData);
        }

        if (jsonData.some(item => item?.login?.totp)) {
          return parseBitwardenJSON(jsonData);
        }

        if (jsonData.some(item => item?.content?.uri)) {
          return parseProtonJSON(jsonData);
        }

        throw new Error(t('transferJSONUnknown'));
      }

      if (!jsonData || typeof jsonData !== 'object') {
        throw new Error(t('transferJSONUnknown'));
      }

      // 单个 maFile，或包含 maFiles / accounts 的maFile集合，或 {账户名: maFile} 映射
      if (isSteamMaFile(jsonData)) {
        return parseSteamMaFiles([jsonData]);
      }

      if (Array.isArray(jsonData.maFiles) && jsonData.maFiles.some(isSteamMaFile)) {
        return parseSteamMaFiles(jsonData.maFiles);
      }

      if (jsonData.maFiles && typeof jsonData.maFiles === 'object' && !Array.isArray(jsonData.maFiles)) {
        const maFileValues = Object.values(jsonData.maFiles);
        if (maFileValues.some(isSteamMaFile)) {
          return parseSteamMaFiles(maFileValues.filter(isSteamMaFile));
        }
      }

      if (Array.isArray(jsonData.accounts) && jsonData.accounts.some(isSteamMaFile)) {
        return parseSteamMaFiles(jsonData.accounts);
      }

      const steamMapValues = Object.values(jsonData).filter(item => item && typeof item === 'object');
      if (steamMapValues.length > 0 && steamMapValues.some(isSteamMaFile)) {
        return parseSteamMaFiles(steamMapValues.filter(isSteamMaFile));
      }

      if (Array.isArray(jsonData.secrets)) {
        return parseAppJSON(jsonData);
      }

      if (Array.isArray(jsonData.tokens)) {
        return parseFreeOTPPlusJSON(jsonData);
      }

      if (Array.isArray(jsonData.Authenticators)) {
        return parseAuthProJSON(jsonData);
      }

      if (jsonData.db && Array.isArray(jsonData.db.entries)) {
        return parseAegisJSON(jsonData);
      }

      if (Array.isArray(jsonData.items)) {
        return parseBitwardenJSON(jsonData);
      }

      if (Array.isArray(jsonData.accounts)) {
        if (isLastPassAccountsJSON(jsonData.accounts)) {
          return parseLastPassJSON(jsonData);
        }

        if (isAndOTPWrappedAccountsJSON(jsonData.accounts)) {
          return parseAndOTPJSON(jsonData);
        }

        return parseLastPassJSON(jsonData);
      }

      if (Array.isArray(jsonData.entries)) {
        return parseProtonJSON(jsonData);
      }

      if (Array.isArray(jsonData.services)) {
        return parse2FASJSON(jsonData);
      }

      throw new Error(t('transferJSONUnknown'));
    }
`;
}
