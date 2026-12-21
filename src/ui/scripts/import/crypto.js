/**
 * 导入加密解密模块
 * 包含 TOTP Authenticator、FreeOTP 等加密备份的解密功能
 */

/**
 * 获取 TOTP Authenticator 解密代码
 * @returns {string} JavaScript 代码
 */
export function getTOTPAuthDecryptCode() {
	return String.raw`
    // ========== TOTP Authenticator 解密 ==========

    // TOTP Authenticator 备份数据（临时存储）
    let totpAuthBackupData = null;

    /**
     * 检测是否是 TOTP Authenticator 加密备份格式
     * @param {string} content - 文件内容
     * @returns {boolean} 是否是 TOTP Authenticator 格式
     */
    function isTOTPAuthenticatorBackup(content) {
      // TOTP Authenticator 加密备份是纯 Base64 编码
      // 检测：只包含 Base64 字符，没有其他结构
      const trimmed = content.trim();
      // Base64 字符集: A-Z, a-z, 0-9, +, /, =
      const base64Regex = /^[A-Za-z0-9+/=]+$/;
      // 不是 JSON, 不是 XML, 不是 HTML, 只是纯 Base64
      if (base64Regex.test(trimmed) &&
          !trimmed.startsWith('{') &&
          !trimmed.startsWith('[') &&
          !trimmed.startsWith('<') &&
          trimmed.length > 100) {
        // 尝试 Base64 解码检查长度是否合理（AES 块大小的倍数）
        try {
          const decoded = atob(trimmed);
          return decoded.length > 0 && decoded.length % 16 === 0;
        } catch (e) {
          return false;
        }
      }
      return false;
    }

    /**
     * 解密 TOTP Authenticator 加密备份
     * 加密方式: AES-256-CBC, 密钥 = SHA256(password), IV = 16 字节 0x00
     * @param {string} content - Base64 编码的加密内容
     * @param {string} password - 解密密码
     * @returns {Array<string>} otpauth:// URL 数组
     */
    async function decryptTOTPAuthenticatorBackup(content, password) {
      const trimmed = content.trim();

      // 生成密钥: SHA256(password)
      const encoder = new TextEncoder();
      const passwordData = encoder.encode(password);
      const keyHash = await crypto.subtle.digest('SHA-256', passwordData);

      // 导入 AES 密钥
      const cryptoKey = await crypto.subtle.importKey(
        'raw',
        keyHash,
        { name: 'AES-CBC' },
        false,
        ['decrypt']
      );

      // IV = 16 字节 0x00
      const iv = new Uint8Array(16);

      // Base64 解码
      const encryptedData = Uint8Array.from(atob(trimmed), c => c.charCodeAt(0));

      // AES-CBC 解密
      const decryptedBuffer = await crypto.subtle.decrypt(
        { name: 'AES-CBC', iv: iv },
        cryptoKey,
        encryptedData
      );

      const decryptedText = new TextDecoder().decode(decryptedBuffer);
      console.log('TOTP Authenticator 解密成功');

      // 解析 JSON
      // 格式: {"[json array string]": "timestamp"}
      const jsonData = JSON.parse(decryptedText);

      // 获取第一个 key（它是一个嵌套的 JSON 数组字符串）
      const keys = Object.keys(jsonData);
      if (keys.length === 0) {
        throw new Error(t('transferDecryptedEmpty'));
      }

      const entriesJson = keys[0];
      const entries = JSON.parse(entriesJson);

      const otpauthUrls = [];

      entries.forEach((entry, index) => {
        try {
          const issuer = entry.issuer || '';
          const name = entry.name || '';
          let secret = entry.key || '';
          const base = entry.base || 16;

          if (base === 16 && secret) {
            secret = hexToBase32(secret);
          }

          if (!secret) {
            console.warn('跳过无密钥的 TOTP Authenticator 条目 (索引 ' + index + ')');
            return;
          }

          const digits = entry.digits ? parseInt(entry.digits, 10) : 6;
          const period = entry.period ? parseInt(entry.period, 10) : 30;

          let label = '';
          if (issuer && name) {
            label = encodeURIComponent(issuer) + ':' + encodeURIComponent(name);
          } else if (issuer) {
            label = encodeURIComponent(issuer);
          } else if (name) {
            label = encodeURIComponent(name);
          } else {
            label = 'Unknown';
          }

          const params = new URLSearchParams();
          params.set('secret', secret);
          if (issuer) params.set('issuer', issuer);
          if (digits !== 6) params.set('digits', digits);
          if (period !== 30) params.set('period', period);

          const otpauthUrl = 'otpauth://totp/' + label + '?' + params.toString();
          otpauthUrls.push(otpauthUrl);

          console.log('TOTP Authenticator 条目 ' + (index + 1) + ':', issuer, name);
        } catch (err) {
          console.error('解析 TOTP Authenticator 条目失败 (索引 ' + index + '):', err);
        }
      });

      console.log('成功解析 TOTP Authenticator 格式,共 ' + otpauthUrls.length + ' 条');
      return otpauthUrls;
    }

    /**
     * 解密并预览 TOTP Authenticator 备份
     */
    async function decryptAndPreviewTOTPAuth() {
      const passwordInput = document.getElementById('totpAuthPassword');
      const password = passwordInput ? passwordInput.value : '';

      if (!password) {
        showCenterToast('❌', t('transferDecryptPassword'));
        return;
      }

      if (!totpAuthBackupData) {
        showCenterToast('❌', t('transferTOTPNoBackup'));
        return;
      }

      try {
        showCenterToast('⏳', t('transferDecrypting'));

        const otpauthUrls = await decryptTOTPAuthenticatorBackup(totpAuthBackupData, password);

        if (otpauthUrls.length === 0) {
          showCenterToast('⚠️', t('transferDecryptedNoKeys'));
          return;
        }

        document.getElementById('importText').value = otpauthUrls.join('\n');
        previewImport();

        showCenterToast('✅', t('transferDecrypted', { count: otpauthUrls.length }));
      } catch (error) {
        console.error('TOTP Authenticator 解密失败:', error);
        if (error.message && error.message.includes('decrypt')) {
          showCenterToast('❌', t('transferWrongPassword'));
        } else {
          showCenterToast('❌', t('transferDecryptFailed') + (error.message || t('transferUnknownError')));
        }
      }
    }
`;
}

/**
 * 获取 FreeOTP 解密代码
 * @returns {string} JavaScript 代码
 */
export function getFreeOTPDecryptCode() {
	return String.raw`
    // ========== FreeOTP 解密 ==========

    // FreeOTP 备份数据（临时存储）
    let freeotpBackupData = null;

    /**
     * 解析 FreeOTP 加密备份格式（Java 序列化的 HashMap）
     * @param {string} content - 文件内容
     * @returns {Object|null} 解析结果，包含 tokens、tokenMeta 和 masterKey
     */
    function parseFreeOTPBackup(content) {
      if (!content.includes('java.util.HashMap') && !content.includes('masterKey')) {
        return null;
      }

      const result = {
        tokens: {},
        tokenMeta: {},
        masterKey: null
      };

      try {
        function extractBalancedJsonObject(text, startIndex) {
          if (startIndex < 0 || text[startIndex] !== '{') return null;
          let depth = 0;
          let inString = false;
          let escape = false;
          for (let i = startIndex; i < text.length; i++) {
            const char = text[i];
            if (escape) {
              escape = false;
              continue;
            }
            if (char === '\\') {
              escape = true;
              continue;
            }
            if (char === '"') {
              inString = !inString;
            }
            if (!inString) {
              if (char === '{') depth++;
              if (char === '}') {
                depth--;
                if (depth === 0) {
                  return text.slice(startIndex, i + 1);
                }
              }
            }
          }
          return null;
        }

        const tokenMetaRegex = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-token/gi;
        let match;
        while ((match = tokenMetaRegex.exec(content)) !== null) {
          const uuid = match[1];
          const braceStart = content.indexOf('{', match.index + match[0].length);
          if (braceStart === -1 || braceStart - (match.index + match[0].length) > 100) {
            continue;
          }
          const jsonStr = extractBalancedJsonObject(content, braceStart);
          if (!jsonStr) continue;
          try {
            const meta = JSON.parse(jsonStr);
            result.tokenMeta[uuid] = meta;
          } catch (error) {
            // 解析失败时静默跳过该条目
          }
        }

        const uuidRegex = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?!-token)/gi;
        while ((match = uuidRegex.exec(content)) !== null) {
          const uuid = match[1];
          if (!result.tokenMeta[uuid]) {
            continue;
          }

          const startPos = match.index + uuid.length;
          const keyMarker = '{"key":"';
          const keyStart = content.indexOf(keyMarker, startPos);
          if (keyStart === -1 || keyStart >= startPos + 50) {
            continue;
          }

          let depth = 0;
          let inString = false;
          let escape = false;
          let jsonEnd = -1;

          for (let i = keyStart; i < content.length; i++) {
            const char = content[i];
            if (escape) {
              escape = false;
              continue;
            }
            if (char === '\\') {
              escape = true;
              continue;
            }
            if (char === '"') {
              inString = !inString;
            }
            if (!inString) {
              if (char === '{') depth++;
              if (char === '}') {
                depth--;
                if (depth === 0) {
                  jsonEnd = i + 1;
                  break;
                }
              }
            }
          }

          if (jsonEnd <= keyStart) {
            continue;
          }

          try {
            const keyJson = content.substring(keyStart, jsonEnd);
            const keyData = JSON.parse(keyJson);
            if (keyData.key) {
              result.tokens[uuid] = JSON.parse(keyData.key);
            }
          } catch (error) {
            // 解析失败时静默跳过该条目
          }
        }

        const masterKeyStart = content.indexOf('"mAlgorithm"');
        if (masterKeyStart !== -1) {
          let jsonStart = masterKeyStart;
          while (jsonStart > 0 && content[jsonStart] !== '{') {
            jsonStart--;
          }

          let braceCount = 0;
          let jsonEnd = jsonStart;
          for (let i = jsonStart; i < content.length; i++) {
            if (content[i] === '{') braceCount++;
            if (content[i] === '}') {
              braceCount--;
              if (braceCount === 0) {
                jsonEnd = i + 1;
                break;
              }
            }
          }

          if (jsonEnd > jsonStart) {
            try {
              const masterKeyJson = content.substring(jsonStart, jsonEnd);
              result.masterKey = JSON.parse(masterKeyJson);
            } catch (error) {
              // masterKey 解析失败时静默跳过
            }
          }
        }

        if (Object.keys(result.tokenMeta).length > 0) {
          return result;
        }
      } catch (error) {
        // 解析失败时返回 null
      }

      return null;
    }

    /**
     * 将 Java 有符号字节数组转换为 Uint8Array
     * @param {Array<number>|Uint8Array} bytes - 原始字节数组
     * @returns {Uint8Array} 归一化后的字节数组
     */
    function normalizeFreeOTPByteArray(bytes) {
      if (bytes instanceof Uint8Array) {
        return bytes;
      }

      if (!Array.isArray(bytes)) {
        return new Uint8Array();
      }

      return new Uint8Array(bytes.map(byte => (byte < 0 ? byte + 256 : byte)));
    }

    /**
     * 构建 FreeOTP PBKDF2 hash 候选列表
     * @param {string} algorithm - FreeOTP 备份中的 mAlgorithm
     * @returns {Array<string>} Web Crypto 支持的 hash 名称候选
     */
    function buildFreeOTPPbkdf2HashCandidates(algorithm) {
      const candidates = [];

      function addCandidate(hashName) {
        if (hashName && !candidates.includes(hashName)) {
          candidates.push(hashName);
        }
      }

      const aliasMap = {
        SHA1: 'SHA-1',
        SHA224: 'SHA-224',
        SHA256: 'SHA-256',
        SHA384: 'SHA-384',
        SHA512: 'SHA-512'
      };

      const normalized = String(algorithm || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');

      let parsedHash = '';
      const pbkdf2Prefix = 'PBKDF2WITHHMAC';
      if (normalized.startsWith(pbkdf2Prefix)) {
        parsedHash = normalized.slice(pbkdf2Prefix.length);
      } else if (normalized.startsWith('HMAC')) {
        parsedHash = normalized.slice(4);
      } else if (normalized.startsWith('SHA')) {
        parsedHash = normalized;
      }

      addCandidate(aliasMap[parsedHash] || '');

      ['SHA-512', 'SHA-256', 'SHA-1', 'SHA-384', 'SHA-224'].forEach(addCandidate);

      return candidates;
    }

    /**
     * 解析 FreeOTP 的 GCM 参数
     * @param {Array<number>|Uint8Array} parameters - ASN.1 编码的 GCM 参数
     * @returns {{iv: Uint8Array, tagLengthCandidates: Array<number>}} 解析结果
     */
    function parseFreeOTPGcmParameters(parameters) {
      const bytes = normalizeFreeOTPByteArray(parameters);
      let iv = new Uint8Array();
      let parsedTagLengthBits = null;

      if (bytes.length >= 4 && bytes[0] === 0x30) {
        let cursor = 2;
        while (cursor < bytes.length) {
          const tag = bytes[cursor++];
          if (cursor >= bytes.length) {
            break;
          }

          let length = bytes[cursor++];
          if ((length & 0x80) !== 0) {
            const lengthBytes = length & 0x7f;
            if (cursor + lengthBytes > bytes.length) {
              break;
            }

            length = 0;
            for (let i = 0; i < lengthBytes; i++) {
              length = (length << 8) | bytes[cursor++];
            }
          }

          if (cursor + length > bytes.length) {
            break;
          }

          const value = bytes.slice(cursor, cursor + length);
          if (tag === 0x04 && value.length > 0 && iv.length === 0) {
            iv = value;
          } else if (tag === 0x02 && value.length > 0 && parsedTagLengthBits === null) {
            let parsedValue = 0;
            for (let i = 0; i < value.length; i++) {
              parsedValue = (parsedValue << 8) | value[i];
            }
            if (parsedValue > 0) {
              parsedTagLengthBits = parsedValue <= 16 ? parsedValue * 8 : parsedValue;
            }
          }

          cursor += length;
        }
      }

      if (iv.length === 0 && bytes.length >= 16) {
        iv = bytes.slice(4, 16);
      }

      if (iv.length === 0 && bytes.length > 0) {
        iv = bytes.slice(0, Math.min(12, bytes.length));
      }

      const tagLengthCandidates = [];
      function addTagLength(bits) {
        if (typeof bits !== 'number') {
          return;
        }
        if (bits < 96 || bits > 128 || bits % 8 !== 0) {
          return;
        }
        if (!tagLengthCandidates.includes(bits)) {
          tagLengthCandidates.push(bits);
        }
      }

      addTagLength(parsedTagLengthBits);
      [128, 120, 112, 104, 96].forEach(addTagLength);

      return {
        iv: iv,
        tagLengthCandidates: tagLengthCandidates
      };
    }

    /**
     * 归一化 AAD 候选列表
     * @param {Array<Uint8Array|string|null|undefined>} aadCandidates - 候选列表
     * @returns {Array<Uint8Array|null>} 去重后的候选列表
     */
    function normalizeFreeOTPAadCandidates(aadCandidates) {
      const normalizedCandidates = [];
      const seen = new Set();

      function addCandidate(candidate) {
        if (candidate == null) {
          if (!seen.has('__none__')) {
            seen.add('__none__');
            normalizedCandidates.push(null);
          }
          return;
        }

        let bytes = candidate;
        if (typeof bytes === 'string') {
          bytes = new TextEncoder().encode(bytes);
        } else if (Array.isArray(bytes)) {
          bytes = new Uint8Array(bytes);
        }

        if (!(bytes instanceof Uint8Array)) {
          return;
        }

        const key = Array.from(bytes).join(',');
        if (!seen.has(key)) {
          seen.add(key);
          normalizedCandidates.push(bytes);
        }
      }

      (aadCandidates || []).forEach(addCandidate);
      addCandidate(null);

      return normalizedCandidates;
    }

    /**
     * 使用多组 AAD 与 tag length 回退解密 FreeOTP GCM 数据
     * @param {CryptoKey} key - AES-GCM 密钥
     * @param {Array<number>|Uint8Array} cipherText - 密文
     * @param {Array<number>|Uint8Array} parameters - ASN.1 GCM 参数
     * @param {Array<Uint8Array|string|null|undefined>} aadCandidates - AAD 候选列表
     * @returns {Promise<ArrayBuffer>} 解密后的 ArrayBuffer
     */
    async function decryptFreeOTPGcmWithFallback(key, cipherText, parameters, aadCandidates) {
      const normalizedCipherText = normalizeFreeOTPByteArray(cipherText);
      const { iv, tagLengthCandidates } = parseFreeOTPGcmParameters(parameters);
      const normalizedAadCandidates = normalizeFreeOTPAadCandidates(aadCandidates);

      if (iv.length === 0) {
        throw new Error(t('transferFreeOTPMissingIV'));
      }

      let lastError = null;
      for (const aad of normalizedAadCandidates) {
        for (const tagLength of tagLengthCandidates) {
          try {
            const decryptParams = {
              name: 'AES-GCM',
              iv: iv,
              tagLength: tagLength
            };

            if (aad) {
              decryptParams.additionalData = aad;
            }

            return await crypto.subtle.decrypt(
              decryptParams,
              key,
              normalizedCipherText
            );
          } catch (error) {
            lastError = error;
          }
        }
      }

      throw lastError || new Error(t('transferFreeOTPGCMFailed'));
    }

    /**
     * 解密 FreeOTP 备份中的密钥
     * @param {Object} backupData - parseFreeOTPBackup 返回的数据
     * @param {string} password - 用户密码
     * @returns {Promise<Array<string>>} otpauth:// URL 数组
     */
    async function decryptFreeOTPBackup(backupData, password) {
      if (!backupData || !backupData.masterKey) {
        throw new Error(t('transferMasterKeyMissing'));
      }

      const masterKeyData = backupData.masterKey;
      const encryptedMasterKey = masterKeyData.mEncryptedKey;
      if (!encryptedMasterKey) {
        throw new Error(t('transferEncryptedMasterMissing'));
      }

      const salt = normalizeFreeOTPByteArray(masterKeyData.mSalt);
      const iterations = masterKeyData.mIterations || 100000;
      const passwordBytes = new TextEncoder().encode(password);

      const passwordKey = await crypto.subtle.importKey(
        'raw',
        passwordBytes,
        'PBKDF2',
        false,
        ['deriveKey']
      );

      const masterKeyCipherText = normalizeFreeOTPByteArray(encryptedMasterKey.mCipherText);
      const masterKeyParameters = normalizeFreeOTPByteArray(encryptedMasterKey.mParameters);
      const hashCandidates = buildFreeOTPPbkdf2HashCandidates(masterKeyData.mAlgorithm);

      let decryptedMasterKeyBuffer = null;
      let lastMasterKeyError = null;

      for (const hashName of hashCandidates) {
        try {
          const derivedKey = await crypto.subtle.deriveKey(
            {
              name: 'PBKDF2',
              salt: salt,
              iterations: iterations,
              hash: hashName
            },
            passwordKey,
            { name: 'AES-GCM', length: 256 },
            false,
            ['decrypt']
          );

          decryptedMasterKeyBuffer = await decryptFreeOTPGcmWithFallback(
            derivedKey,
            masterKeyCipherText,
            masterKeyParameters,
            [encryptedMasterKey.mToken, 'AES', null]
          );
          break;
        } catch (error) {
          lastMasterKeyError = error;
        }
      }

      if (!decryptedMasterKeyBuffer) {
        throw lastMasterKeyError || new Error(t('transferMasterKeyFailed'));
      }

      const masterKey = await crypto.subtle.importKey(
        'raw',
        decryptedMasterKeyBuffer,
        { name: 'AES-GCM' },
        false,
        ['decrypt']
      );

      const otpauthUrls = [];
      for (const [uuid, encryptedToken] of Object.entries(backupData.tokens || {})) {
        const meta = backupData.tokenMeta[uuid];
        if (!meta) {
          continue;
        }

        try {
          const decryptedSecretBuffer = await decryptFreeOTPGcmWithFallback(
            masterKey,
            encryptedToken.mCipherText,
            encryptedToken.mParameters,
            [
              encryptedToken.mToken,
              meta.algo ? 'Hmac' + String(meta.algo).toUpperCase() : null,
              'HmacSHA1',
              null
            ]
          );

          const secretBytes = new Uint8Array(decryptedSecretBuffer);
          const secret = bytesToBase32(Array.from(secretBytes));

          const issuer = meta.issuerExt || meta.issuerInt || '';
          const account = meta.label || '';
          const type = (meta.type || 'TOTP').toLowerCase();

          let label = '';
          if (issuer && account) {
            label = encodeURIComponent(issuer) + ':' + encodeURIComponent(account);
          } else if (issuer) {
            label = encodeURIComponent(issuer);
          } else if (account) {
            label = encodeURIComponent(account);
          } else {
            label = 'Unknown';
          }

          const params = new URLSearchParams();
          params.set('secret', secret);
          if (issuer) params.set('issuer', issuer);
          const resolvedDigits = meta.digits || (type === 'steam' ? 5 : 6);
          if (resolvedDigits !== 6) params.set('digits', resolvedDigits);
          if (meta.period && meta.period !== 30) params.set('period', meta.period);
          if (meta.algo && meta.algo !== 'SHA1') params.set('algorithm', meta.algo);
          if (type === 'hotp' && meta.counter != null) params.set('counter', meta.counter);

          const protocol = type === 'hotp' ? 'hotp' : type === 'steam' ? 'steam' : 'totp';
          otpauthUrls.push('otpauth://' + protocol + '/' + label + '?' + params.toString());
        } catch (error) {
          console.warn('FreeOTP token 解密失败，已跳过:', uuid, error);
        }
      }

      return otpauthUrls;
    }

    /**
     * 解密并预览 FreeOTP 备份
     */
    async function decryptAndPreviewFreeOTP() {
      const passwordInput = document.getElementById('freeotpPassword');
      const password = passwordInput ? passwordInput.value : '';

      if (!password) {
        showCenterToast('❌', t('transferDecryptPassword'));
        return;
      }

      if (!freeotpBackupData) {
        showCenterToast('❌', t('transferFreeOTPNoBackup'));
        return;
      }

      try {
        showCenterToast('⏳', t('transferDecrypting'));

        const otpauthUrls = await decryptFreeOTPBackup(freeotpBackupData, password);

        if (otpauthUrls.length === 0) {
          showCenterToast('⚠️', t('transferDecryptedNoKeys'));
          return;
        }

        document.getElementById('importText').value = otpauthUrls.join('\n');
        previewImport();

        showCenterToast('✅', t('transferDecrypted', { count: otpauthUrls.length }));
      } catch (error) {
        console.error('FreeOTP 解密失败:', error);
        if (error.name === 'OperationError') {
          showCenterToast('❌', t('transferWrongPasswordOrFormat'));
        } else if (error.message && error.message.includes('decrypt')) {
          showCenterToast('❌', t('transferWrongPassword'));
        } else {
          showCenterToast('❌', t('transferDecryptFailed') + (error.message || t('transferUnknownError')));
        }
      }
    }
`;
}

/**
 * 获取 2FA 原生加密导出（支持所有导出格式及兼容旧版 2fa-encrypted-json）解密代码
 * @returns {string} JavaScript 代码
 */
export function getEncryptedJsonDecryptCode() {
	return String.raw`
    // ========== 2FA 加密导出解密 ==========

    const ENCRYPTED_IMPORT_MIN_ITERATIONS = 10000;
    const ENCRYPTED_IMPORT_MAX_ITERATIONS = 2000000;

    function isEncryptedAppExport(data) {
      return !!(
        data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        (data.format === '2fa-encrypted-export' || data.format === '2fa-encrypted-json') &&
        data.encrypted === true &&
        data.kdf &&
        typeof data.kdf === 'object' &&
        data.cipher &&
        typeof data.cipher === 'object' &&
        typeof data.ciphertext === 'string'
      );
    }

    // 向后兼容别名
    function isEncryptedAppJson(data) {
      return isEncryptedAppExport(data);
    }

    function isEncryptedAegisJson(data) {
      return !!(
        data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        data.header &&
        Array.isArray(data.header.slots) &&
        data.header.slots.length > 0 &&
        typeof data.db === 'string'
      );
    }

    function sanitizeDecryptedExportFilename(rawName, payloadFormat) {
      const extMap = {
        txt: '.txt',
        json: '.json',
        csv: '.csv',
        html: '.html',
        '2fas': '.2fas',
        aegis: '.json',
        'aegis-txt': '.txt',
        andotp: '.json',
        authpro: '.authpro',
        'authenticator-txt': '.txt',
        'bitwarden-auth-csv': '.csv',
        'bitwarden-auth-json': '.json',
        'ente-auth': '.txt',
        'freeotp-plus': '.json',
        'freeotp-txt': '.txt',
        lastpass: '.json',
        proton: '.json',
        winauth: '.txt'
      };
      const fallbackExt = extMap[String(payloadFormat || '').toLowerCase()] || '.txt';
      const fallbackName = '2FA-secrets-decrypted' + fallbackExt;
      if (typeof rawName !== 'string') return fallbackName;

      const base = rawName.split(/[\\/]/).pop() || '';
      const cleaned = base
        .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
        .trim()
        .replace(/^\.+/, '')
        .trim();
      return cleaned || fallbackName;
    }

    function decodeEncryptedExportBase64(value) {
      if (typeof value !== 'string') {
        throw new Error(t('transferEncryptedExportInvalid'));
      }
      const cleaned = value.trim().replace(/\s+/g, '');
      if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
        throw new Error(t('transferEncryptedExportInvalid'));
      }
      const binary = atob(cleaned);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }

    function validateEncryptedAppExportEnvelope(envelope) {
      if (!isEncryptedAppExport(envelope)) {
        throw new Error(t('transferEncryptedExportInvalid'));
      }

      if (envelope.version !== 1) {
        throw new Error(t('transferEncryptedExportUnsupportedVersion'));
      }

      const kdf = envelope.kdf;
      const cipher = envelope.cipher;
      if (
        kdf.name !== 'PBKDF2' ||
        kdf.hash !== 'SHA-256' ||
        !Number.isInteger(kdf.iterations) ||
        kdf.iterations < ENCRYPTED_IMPORT_MIN_ITERATIONS ||
        kdf.iterations > ENCRYPTED_IMPORT_MAX_ITERATIONS ||
        cipher.name !== 'AES-GCM'
      ) {
        throw new Error(t('transferEncryptedExportInvalid'));
      }

      const salt = decodeEncryptedExportBase64(kdf.salt);
      const iv = decodeEncryptedExportBase64(cipher.iv);
      const ciphertext = decodeEncryptedExportBase64(envelope.ciphertext);

      if (salt.length < 8 || salt.length > 64 || iv.length !== 12 || ciphertext.length < 16) {
        throw new Error(t('transferEncryptedExportInvalid'));
      }

      return {
        iterations: kdf.iterations,
        salt: salt,
        iv: iv,
        ciphertext: ciphertext
      };
    }

    function validateEncryptedAppJsonEnvelope(envelope) {
      return validateEncryptedAppExportEnvelope(envelope);
    }

    async function decryptEncryptedAppExport(envelope, password) {
      const { iterations, salt, iv, ciphertext } = validateEncryptedAppExportEnvelope(envelope);

      const encoder = new TextEncoder();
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
        ['decrypt']
      );

      const decryptParams = {
        name: 'AES-GCM',
        iv: iv
      };
      if (envelope.format === '2fa-encrypted-export') {
        decryptParams.additionalData = encoder.encode(
          JSON.stringify([
            String(envelope.format),
            Number(envelope.version),
            String(envelope.payloadFormat || 'unknown'),
            String(envelope.payloadFilename || '2FA-secrets.txt'),
            String(envelope.payloadMimeType || 'text/plain;charset=utf-8')
          ])
        );
      }

      const decryptedBuffer = await crypto.subtle.decrypt(
        decryptParams,
        aesKey,
        ciphertext
      );

      const decryptedText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(decryptedBuffer);
      const trimmed = decryptedText.replace(/^\uFEFF/, '').trim();
      if (!trimmed) {
        throw new Error(t('transferEncryptedExportInvalid'));
      }

      if (envelope.format === '2fa-encrypted-json') {
        let payload;
        try {
          payload = JSON.parse(trimmed);
        } catch {
          throw new Error(t('transferEncryptedExportInvalid'));
        }
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.secrets)) {
          throw new Error(t('transferEncryptedExportInvalid'));
        }
        return {
          envelopeFormat: '2fa-encrypted-json',
          payloadFormat: 'json',
          payloadFilename: sanitizeDecryptedExportFilename(envelope.payloadFilename, 'json'),
          payloadMimeType: 'application/json;charset=utf-8',
          text: decryptedText,
          jsonPayload: payload
        };
      }

      // 防嵌套加密套娃
      if (trimmed.startsWith('{')) {
        try {
          const maybeNested = JSON.parse(trimmed);
          if (isEncryptedAppExport(maybeNested)) {
            throw new Error(t('transferEncryptedExportInvalid'));
          }
        } catch (nestedErr) {
          if (nestedErr && nestedErr.message === t('transferEncryptedExportInvalid')) {
            throw nestedErr;
          }
        }
      }

      const payloadFormat = typeof envelope.payloadFormat === 'string' && envelope.payloadFormat.trim()
        ? envelope.payloadFormat.trim()
        : 'txt';
      const payloadMimeType = typeof envelope.payloadMimeType === 'string' && envelope.payloadMimeType.trim()
        ? envelope.payloadMimeType.trim()
        : 'text/plain;charset=utf-8';

      return {
        envelopeFormat: '2fa-encrypted-export',
        payloadFormat: payloadFormat,
        payloadFilename: sanitizeDecryptedExportFilename(envelope.payloadFilename, payloadFormat),
        payloadMimeType: payloadMimeType,
        text: decryptedText,
        jsonPayload: null
      };
    }

    async function decryptEncryptedAppJson(envelope, password) {
      const result = await decryptEncryptedAppExport(envelope, password);
      return result.jsonPayload || result;
    }
`;
}
