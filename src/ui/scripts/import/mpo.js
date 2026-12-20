/**
 * Watt Toolkit（Steam++ V2）令牌备份（.mpo）解析模块
 *
 * .mpo 文件结构：
 * 1. MessagePack 数据，使用 Lz4BlockArray 压缩（首个元素为 ext 98 的块长度表）；
 * 2. 顶层为 AccountPlatformAuthenticator 数组，每项含 Name / Value；
 * 3. Name / Value 通常是 "WTA!" 加密信封：magic|version|mode|purpose|[salt]|nonce|tag|ciphertext，
 *    mode 含密码标志时用 PBKDF2-SHA256(600000) + AES-GCM 解密；
 * 4. Value 明文为 MessagePack 序列化的 WinAuth SteamAuthenticator，SecretKey 即 Steam 共享密钥。
 */

/**
 * Watt Toolkit 内置的 EmbeddedAes 参数（格式：uint16 flags + 16 字节 IV + 反向 32 字节 Key）
 * 未勾选密码/本机保护的旧版导出使用该内置密钥加密
 */
export const MPO_EMBEDDED_AES_PARAMS = Object.freeze([
	10, 0, 125, 133, 90, 31, 176, 112, 200, 42, 210, 219, 96, 162, 198, 186, 9, 85, 181, 66, 197, 211, 111, 212, 118, 38, 184, 169, 62, 28,
	25, 234, 192, 71, 96, 8, 241, 189, 197, 5, 85, 163, 65, 121, 186, 83, 87, 107, 179, 135,
]);

/**
 * 获取 .mpo 解析器代码
 * @returns {string} JavaScript 代码
 */
export function getMpoParserCode() {
	return `
    // ========== Watt Toolkit .mpo 解析 ==========

    const MPO_MAGIC = [0x57, 0x54, 0x41, 0x21]; // "WTA!"
    const MPO_PBKDF2_ITERATIONS = 600000;
    const MPO_MAX_DEPTH = 32;
    const MPO_MAX_COLLECTION_LENGTH = 100000;
    const MPO_MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

    const MPO_EMBEDDED_AES = Uint8Array.from(${JSON.stringify(MPO_EMBEDDED_AES_PARAMS)});

    function mpoBytesToHex(bytes) {
      let hex = '';
      for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
      return hex;
    }

    function mpoConcat(parts) {
      let length = 0;
      parts.forEach(part => { length += part.length; });
      const result = new Uint8Array(length);
      let offset = 0;
      parts.forEach(part => { result.set(part, offset); offset += part.length; });
      return result;
    }

    function mpoAsBytes(value) {
      if (value instanceof Uint8Array) return value;
      if (Array.isArray(value) && value.every(item => typeof item === 'number')) return Uint8Array.from(value);
      return null;
    }

    // ========== MessagePack 读取 ==========

    function mpoCreateReader(bytes) {
      let offset = 0;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

      function ensure(length) {
        if (offset + length > bytes.length) throw new Error('MPO 数据不完整');
      }

      function readString(length) {
        ensure(length);
        const text = new TextDecoder('utf-8').decode(bytes.subarray(offset, offset + length));
        offset += length;
        return text;
      }

      function readBinary(length) {
        ensure(length);
        const value = bytes.slice(offset, offset + length);
        offset += length;
        return value;
      }

      function readArray(length, depth) {
        if (length > MPO_MAX_COLLECTION_LENGTH || offset + length > bytes.length) {
          throw new Error('MPO 数组长度异常');
        }
        const result = [];
        for (let i = 0; i < length; i++) result.push(read(depth + 1));
        return result;
      }

      function readMap(length, depth) {
        if (length > MPO_MAX_COLLECTION_LENGTH || offset + length * 2 > bytes.length) {
          throw new Error('MPO 映射长度异常');
        }
        const result = new Map();
        for (let i = 0; i < length; i++) result.set(read(depth + 1), read(depth + 1));
        return result;
      }

      function readExt(length) {
        ensure(1);
        const type = view.getInt8(offset);
        offset += 1;
        return { __ext: { type: type, data: readBinary(length) } };
      }

      function read(depth = 0) {
        if (depth > MPO_MAX_DEPTH) throw new Error('MPO 嵌套层级过深');
        ensure(1);
        const code = bytes[offset++];
        if (code <= 0x7f) return code;
        if (code >= 0xe0) return code - 256;
        if (code >= 0x80 && code <= 0x8f) return readMap(code & 0x0f, depth);
        if (code >= 0x90 && code <= 0x9f) return readArray(code & 0x0f, depth);
        if (code >= 0xa0 && code <= 0xbf) return readString(code & 0x1f);

        switch (code) {
          case 0xc0: return null;
          case 0xc2: return false;
          case 0xc3: return true;
          case 0xc4: ensure(1); return readBinary(bytes[offset++]);
          case 0xc5: ensure(2); { const n = view.getUint16(offset); offset += 2; return readBinary(n); }
          case 0xc6: ensure(4); { const n = view.getUint32(offset); offset += 4; return readBinary(n); }
          case 0xc7: ensure(2); { const n = bytes[offset]; offset += 1; return readExt(n); }
          case 0xc8: ensure(3); { const n = view.getUint16(offset); offset += 2; return readExt(n); }
          case 0xc9: ensure(5); { const n = view.getUint32(offset); offset += 4; return readExt(n); }
          case 0xca: ensure(4); { const v = view.getFloat32(offset); offset += 4; return v; }
          case 0xcb: ensure(8); { const v = view.getFloat64(offset); offset += 8; return v; }
          case 0xcc: ensure(1); return bytes[offset++];
          case 0xcd: ensure(2); { const v = view.getUint16(offset); offset += 2; return v; }
          case 0xce: ensure(4); { const v = view.getUint32(offset); offset += 4; return v; }
          case 0xcf: ensure(8); { const v = Number(view.getBigUint64(offset)); offset += 8; return v; }
          case 0xd0: ensure(1); { const v = view.getInt8(offset); offset += 1; return v; }
          case 0xd1: ensure(2); { const v = view.getInt16(offset); offset += 2; return v; }
          case 0xd2: ensure(4); { const v = view.getInt32(offset); offset += 4; return v; }
          case 0xd3: ensure(8); { const v = Number(view.getBigInt64(offset)); offset += 8; return v; }
          case 0xd4: return readExt(1);
          case 0xd5: return readExt(2);
          case 0xd6: return readExt(4);
          case 0xd7: return readExt(8);
          case 0xd8: return readExt(16);
          case 0xd9: ensure(1); { const n = bytes[offset]; offset += 1; return readString(n); }
          case 0xda: ensure(2); { const n = view.getUint16(offset); offset += 2; return readString(n); }
          case 0xdb: ensure(4); { const n = view.getUint32(offset); offset += 4; return readString(n); }
          case 0xdc: ensure(2); { const n = view.getUint16(offset); offset += 2; return readArray(n, depth); }
          case 0xdd: ensure(4); { const n = view.getUint32(offset); offset += 4; return readArray(n, depth); }
          case 0xde: ensure(2); { const n = view.getUint16(offset); offset += 2; return readMap(n, depth); }
          case 0xdf: ensure(4); { const n = view.getUint32(offset); offset += 4; return readMap(n, depth); }
          default:
            throw new Error('不支持的 MessagePack 类型: 0x' + code.toString(16));
        }
      }

      return {
        read: read,
        get offset() { return offset; }
      };
    }

    function mpoDecodeMessagePack(bytes) {
      const reader = mpoCreateReader(bytes);
      return reader.read();
    }

    // ========== LZ4 块解压（MessagePack-CSharp Lz4BlockArray 使用原始块） ==========

    function mpoLz4DecompressBlock(source, outputLength) {
      if (!Number.isInteger(outputLength) || outputLength < 0 || outputLength > MPO_MAX_DECOMPRESSED_BYTES) {
        throw new Error('LZ4 输出长度超出限制');
      }
      const target = new Uint8Array(outputLength);
      let sourceOffset = 0;
      let targetOffset = 0;

      while (sourceOffset < source.length) {
        const token = source[sourceOffset++];
        let literalLength = token >>> 4;
        if (literalLength === 15) {
          let extra;
          do {
            if (sourceOffset >= source.length) throw new Error('LZ4 数据不完整');
            extra = source[sourceOffset++];
            literalLength += extra;
          } while (extra === 255);
        }

        if (targetOffset + literalLength > target.length || sourceOffset + literalLength > source.length) {
          throw new Error('LZ4 字面量长度越界');
        }
        target.set(source.subarray(sourceOffset, sourceOffset + literalLength), targetOffset);
        sourceOffset += literalLength;
        targetOffset += literalLength;

        if (sourceOffset >= source.length) break;

        if (sourceOffset + 2 > source.length) throw new Error('LZ4 偏移量不完整');
        const matchOffset = source[sourceOffset] | (source[sourceOffset + 1] << 8);
        sourceOffset += 2;
        if (matchOffset === 0 || matchOffset > targetOffset) throw new Error('LZ4 匹配偏移越界');

        let matchLength = token & 0x0f;
        if (matchLength === 15) {
          let extra;
          do {
            if (sourceOffset >= source.length) throw new Error('LZ4 数据不完整');
            extra = source[sourceOffset++];
            matchLength += extra;
          } while (extra === 255);
        }
        matchLength += 4;

        if (targetOffset + matchLength > target.length) throw new Error('LZ4 匹配长度越界');
        let reference = targetOffset - matchOffset;
        for (let i = 0; i < matchLength; i++) {
          target[targetOffset++] = target[reference++];
        }
      }

      return target;
    }

    /**
     * 还原 .mpo 顶层 MessagePack（自动处理 Lz4BlockArray 压缩）
     */
    function mpoUnpackContainer(bytes) {
      const reader = mpoCreateReader(bytes);
      const value = reader.read();

      if (Array.isArray(value) && value.length > 1 && value[0] && value[0].__ext && value[0].__ext.type === 98) {
        // MessagePack-CSharp：Ext(98) 的数据是连续的 MessagePack Int32（没有数组头）
        let lengths = [];
        const extData = value[0].__ext.data;
        try {
          const lengthReader = mpoCreateReader(extData);
          while (lengthReader.offset < extData.length) {
            const length = lengthReader.read();
            if (typeof length === 'number') {
              lengths.push(length);
            } else if (Array.isArray(length)) {
              lengths = lengths.concat(length);
            } else {
              throw new Error('MPO 块长度格式不正确');
            }
          }
        } catch (error) {
          lengths = [];
        }
        if (!lengths.length) {
          const raw = extData;
          for (let i = 0; i + 4 <= raw.length; i += 4) {
            lengths.push(new DataView(raw.buffer, raw.byteOffset + i, 4).getUint32(0, true));
          }
        }

        const chunks = value.slice(1).map(mpoAsBytes).filter(Boolean);
        if (!chunks.length || chunks.length !== lengths.length) {
          throw new Error('MPO 压缩块数量不匹配');
        }
        let totalLength = 0;
        for (let i = 0; i < lengths.length; i++) {
          if (!Number.isInteger(lengths[i]) || lengths[i] < 0 || lengths[i] > MPO_MAX_DECOMPRESSED_BYTES) {
            throw new Error('MPO 块长度超出限制');
          }
          totalLength += lengths[i];
          if (totalLength > MPO_MAX_DECOMPRESSED_BYTES) {
            throw new Error('MPO 解压数据超出大小限制');
          }
        }
        const plain = mpoConcat(chunks.map((chunk, index) => mpoLz4DecompressBlock(chunk, lengths[index])));
        return mpoDecodeMessagePack(plain);
      }

      return value;
    }

    // ========== 加密信封（WTA!） ==========

    function mpoIsEnvelope(bytes) {
      return bytes instanceof Uint8Array && bytes.length > 7 &&
        bytes[0] === MPO_MAGIC[0] && bytes[1] === MPO_MAGIC[1] &&
        bytes[2] === MPO_MAGIC[2] && bytes[3] === MPO_MAGIC[3];
    }

    async function mpoDeriveKey(salt, password, cache) {
      const cacheKey = mpoBytesToHex(salt);
      if (cache.has(cacheKey)) return cache.get(cacheKey);

      const material = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveBits']
      );
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: salt, iterations: MPO_PBKDF2_ITERATIONS, hash: 'SHA-256' },
        material,
        256
      );
      const key = await crypto.subtle.importKey('raw', bits, { name: 'AES-GCM' }, false, ['decrypt']);
      cache.set(cacheKey, key);
      return key;
    }

    /**
     * 解密 WTA! 信封
     * @param {Uint8Array} envelope - 加密数据
     * @param {string} password - 导出密码
     * @param {number} purpose - 1=名称，2=令牌数据
     * @param {Map} keyCache - 盐到密钥的缓存
     * @returns {Promise<Uint8Array>} 明文
     */
    async function mpoOpenEnvelope(envelope, password, purpose, keyCache) {
      if (!mpoIsEnvelope(envelope)) throw new Error('MPO 数据不是加密信封');
      if (envelope[4] !== 1) throw new Error('不支持的 MPO 信封版本');

      const mode = envelope[5];
      const envelopePurpose = envelope[6];
      if (envelopePurpose !== purpose) throw new Error('MPO 信封用途不匹配');
      if (mode & (2 | 4 | 8)) {
        throw Object.assign(new Error('MPO_LOCAL_PROTECTED'), { code: 'MPO_LOCAL_PROTECTED' });
      }
      if (!(mode & 1)) throw Object.assign(new Error('MPO_UNPROTECTED'), { code: 'MPO_UNPROTECTED' });
      if (!password) {
        throw Object.assign(new Error('MPO_PASSWORD_REQUIRED'), { code: 'MPO_PASSWORD_REQUIRED' });
      }

      const headerLength = 7 + 16;
      if (envelope.length <= headerLength + 28) throw new Error('MPO 数据长度不足');

      const header = envelope.subarray(0, headerLength);
      const salt = envelope.subarray(7, headerLength);
      const body = envelope.subarray(headerLength);
      const nonce = body.subarray(0, 12);
      const tag = body.subarray(12, 28);
      const ciphertext = body.subarray(28);
      const encrypted = new Uint8Array(ciphertext.length + tag.length);
      encrypted.set(ciphertext, 0);
      encrypted.set(tag, ciphertext.length);

      const key = await mpoDeriveKey(salt, password, keyCache);
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: header, tagLength: 128 },
        key,
        encrypted
      );
      return new Uint8Array(plaintext);
    }

    // ========== 旧版 EmbeddedAes（无密码/无本机保护的导出） ==========

    let mpoEmbeddedAesKeyPromise = null;

    function mpoGetEmbeddedAesKey() {
      if (!mpoEmbeddedAesKeyPromise) {
        const flags = MPO_EMBEDDED_AES[0] | (MPO_EMBEDDED_AES[1] << 8);
        if (!(flags & 2) || !(flags & 8)) {
          return Promise.reject(new Error('不支持的嵌入 AES 参数'));
        }
        const keyBytes = MPO_EMBEDDED_AES.slice(18).reverse();
        mpoEmbeddedAesKeyPromise = crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
      }
      return mpoEmbeddedAesKeyPromise;
    }

    /**
     * 解密 Watt Toolkit 旧版 EmbeddedAes 数据块
     * @param {Uint8Array} blob - 以 int32 EncryptionMode 开头的数据
     * @returns {Promise<Uint8Array>} 明文
     */
    async function mpoDecryptLegacyBlob(blob) {
      if (!(blob instanceof Uint8Array) || blob.length <= 8) return blob;

      const mode = new DataView(blob.buffer, blob.byteOffset, 4).getInt32(0, true);
      if (mode === 2 || mode === 4) {
        throw Object.assign(new Error('MPO_LOCAL_PROTECTED'), { code: 'MPO_LOCAL_PROTECTED' });
      }
      if (mode !== 1) return blob; // 非加密数据，按明文处理

      const inner = blob.subarray(4);
      const aesIndex = new DataView(inner.buffer, inner.byteOffset, 4).getInt32(0, true);
      if (aesIndex !== 0 || inner.length <= 4) {
        throw new Error('不支持的 EmbeddedAes 索引');
      }

      const iv = MPO_EMBEDDED_AES.slice(2, 18);
      const key = await mpoGetEmbeddedAesKey();
      const ciphertext = inner.subarray(4);
      if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
        throw new Error('EmbeddedAes 数据长度无效');
      }

      // Web Crypto 的 AES-CBC 解密已按规范自动校验并去除 PKCS#7 填充，切勿二次截断
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv }, key, ciphertext));
    }

    // ========== 数据提取 ==========

    function mpoFindValue(value, keyName, depth = 0) {
      if (depth > 12 || value == null) return undefined;
      if (value instanceof Map) {
        for (const [key, item] of value) {
          if (key === keyName) return item;
        }
        for (const item of value.values()) {
          const found = mpoFindValue(item, keyName, depth + 1);
          if (found !== undefined) return found;
        }
        return undefined;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = mpoFindValue(item, keyName, depth + 1);
          if (found !== undefined) return found;
        }
      }
      return undefined;
    }

    function mpoDecodeText(bytes) {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
      } catch {
        return '';
      }
    }

    function mpoBase32Encode(bytes) {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
      let bits = 0;
      let value = 0;
      let output = '';
      for (let i = 0; i < bytes.length; i++) {
        value = (value << 8) | bytes[i];
        bits += 8;
        while (bits >= 5) {
          output += alphabet[(value >>> (bits - 5)) & 31];
          bits -= 5;
        }
      }
      if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
      return output;
    }

    function mpoSecretToBase32(secret) {
      const bytes = mpoAsBytes(secret);
      if (bytes && bytes.length) return mpoBase32Encode(bytes);

      if (typeof secret === 'string' && secret.trim()) {
        const text = secret.trim().replace(/\\s+/g, '');
        if (/^[A-Z2-7]+$/.test(text)) return text;
        const standardBase64 = text.replace(/-/g, '+').replace(/_/g, '/');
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
              const raw = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i++) raw[i] = binary.charCodeAt(i);
              return mpoBase32Encode(raw);
            }
          } catch {
            // 回退到 Base32 校验
          }
        }
        if (/^[A-Z2-7]+=*$/i.test(text)) return text.replace(/=+$/, '').toUpperCase();
      }

      return '';
    }

    /**
     * 解析 .mpo 备份
     * @param {Uint8Array} bytes - 文件内容
     * @param {string} password - Watt Toolkit 导出时设置的密码
     * @returns {Promise<Array<Object>>} 结构化导入条目
     */
    async function parseMpoBackup(bytes, password) {
      const rows = mpoUnpackContainer(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      if (!Array.isArray(rows)) throw new Error('MPO 顶层数据格式不正确');

      const entries = [];
      const keyCache = new Map();

      for (const row of rows) {
        if (!(row instanceof Map)) continue;

        const valueBlob = mpoAsBytes(row.get('Value'));
        if (!valueBlob || !valueBlob.length) continue;

        let valueBytes = valueBlob;
        if (mpoIsEnvelope(valueBlob)) {
          valueBytes = await mpoOpenEnvelope(valueBlob, password, 2, keyCache);
        } else {
          // Watt Toolkit 旧版导出：EmbeddedAes（无需密码）或本机加密
          valueBytes = await mpoDecryptLegacyBlob(valueBlob);
        }

        let payload;
        try {
          // Value 明文本身也是 MessagePack（通常再经 Lz4BlockArray 压缩）
          payload = mpoUnpackContainer(valueBytes);
        } catch {
          // 旧格式可能使用本机加密，非信封数据无法解析
          continue;
        }

        const secretValue = mpoFindValue(payload, 'SecretKey');
        if (secretValue === undefined || secretValue === null) continue;

        const issuer = mpoFindValue(payload, 'Issuer');
        const serial = mpoFindValue(payload, 'Serial');
        const steamData = mpoFindValue(payload, 'SteamData');
        const deviceId = mpoFindValue(payload, 'DeviceId');
        const isSteamEntry = Boolean(serial || steamData || deviceId || String(issuer || '').trim().toLowerCase() === 'steam');
        if (!isSteamEntry) continue;

        const secret = mpoSecretToBase32(secretValue);
        if (!secret) continue;

        let account = '';
        const nameBlob = mpoAsBytes(row.get('Name'));
        if (nameBlob && nameBlob.length) {
          if (mpoIsEnvelope(nameBlob)) {
            try {
              account = mpoDecodeText(await mpoOpenEnvelope(nameBlob, password, 1, keyCache));
            } catch (error) {
              if (error && (error.code === 'MPO_LOCAL_PROTECTED' || error.code === 'MPO_PASSWORD_REQUIRED')) throw error;
            }
          } else {
            account = mpoDecodeText(await mpoDecryptLegacyBlob(nameBlob));
          }
        }

        // 旧版名称常写作 Steam(账号名)，只保留账号名
        const steamNameMatch = /^Steam\\((.*)\\)$/.exec(account);
        if (steamNameMatch) account = steamNameMatch[1].trim();

        entries.push({
          serviceName: 'Steam',
          account: account,
          secret: secret,
          type: 'steam',
          digits: 5,
          period: 30,
          algorithm: 'SHA1',
          counter: 0
        });
      }

      return entries;
    }
`;
}
