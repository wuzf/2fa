/**
 * Favicon 代理 API
 * 在 Worker 层代理 favicon 请求，支持多个上游源
 * 解决中国网络环境无法访问 Google Favicon API 的问题
 */

import { createErrorResponse } from '../utils/response.js';
import { getLogger } from '../utils/logger.js';
import { checkRateLimit, createRateLimitResponse, getClientIdentifier, scopedRateLimitKey } from '../utils/rateLimit.js';

const MAX_FAVICON_BYTES = 512 * 1024;
const FAVICON_RATE_LIMIT = { maxAttempts: 120, windowSeconds: 60 };

async function readBoundedFaviconBody(response) {
	const contentLength = Number(response.headers.get('content-length'));
	if (Number.isFinite(contentLength) && contentLength > MAX_FAVICON_BYTES) {
		await response.body?.cancel?.().catch(() => {});
		return null;
	}
	if (!response.body || typeof response.body.getReader !== 'function') {
		const buf = await response.arrayBuffer();
		return buf.byteLength <= MAX_FAVICON_BYTES ? buf : null;
	}
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		total += value.byteLength;
		if (total > MAX_FAVICON_BYTES) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return merged.buffer;
}

/**
 * Favicon API 上游源配置
 * 按优先级排序，失败时自动降级到下一个源
 *
 * 🌐 源选择说明：
 * 1. Google - 国际用户首选（中国大陆可能无法访问）
 * 2. Yandex - 俄罗斯搜索引擎（全球包括中国通常可访问）
 * 3. Direct HTTPS - 直接访问网站标准位置的favicon
 * 4. Direct HTTP - 兜底方案（某些老旧网站仍使用HTTP）
 */
const ALLOWED_IMAGE_MIME_TYPES = new Set([
	'image/png',
	'image/x-icon',
	'image/vnd.microsoft.icon',
	'image/jpeg',
	'image/jpg',
	'image/gif',
	'image/webp',
	'image/avif',
	'image/bmp',
]);

const BLOCKED_TLD_SUFFIXES = ['.local', '.internal', '.localhost', '.localdomain', '.lan', '.home.arpa'];

function getSafeImageContentType(contentTypeHeader) {
	if (!contentTypeHeader || typeof contentTypeHeader !== 'string') {
		return null;
	}
	const mime = contentTypeHeader.split(';')[0].trim().toLowerCase();
	return ALLOWED_IMAGE_MIME_TYPES.has(mime) ? mime : null;
}

const FAVICON_SOURCES = [
	{
		name: 'Google',
		url: (domain) => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`,
		timeout: 5000,
		allowRedirects: true,
	},
	{
		name: 'Yandex',
		url: (domain) => `https://favicon.yandex.net/favicon/${encodeURIComponent(domain)}`,
		timeout: 5000,
		allowRedirects: true,
	},
	{
		name: 'Direct-HTTPS',
		url: (domain) => `https://${domain}/favicon.ico`,
		timeout: 3000,
		allowRedirects: false,
	},
	{
		name: 'Direct-HTTP',
		url: (domain) => `http://${domain}/favicon.ico`,
		timeout: 3000,
		allowRedirects: false,
	},
];

/**
 * 处理 favicon 代理请求
 * @param {Request} request - HTTP 请求对象
 * @param {Object} env - 环境变量
 * @param {string} domain - 域名
 * @returns {Response} favicon 图片响应
 */
export async function handleFaviconProxy(request, env, domain) {
	const logger = getLogger(env);

	// 验证域名格式
	if (!domain || !isValidDomain(domain)) {
		return createErrorResponse('无效域名', '请提供有效的域名', 400, request);
	}

	if (env?.SECRETS_KV && request) {
		const clientIP = getClientIdentifier(request);
		const rateLimitInfo = await checkRateLimit(scopedRateLimitKey('favicon', clientIP), env, FAVICON_RATE_LIMIT);
		if (!rateLimitInfo.allowed) {
			return createRateLimitResponse(rateLimitInfo, request);
		}
	}

	// 尝试从多个源获取 favicon
	let lastError = null;

	for (const source of FAVICON_SOURCES) {
		try {
			const faviconUrl = source.url(domain);
			logger.debug(`尝试从 ${source.name} 获取 favicon`, { domain, url: faviconUrl });

			// 使用 AbortController 实现超时
			const controller = new AbortController();
			const timeoutId = setTimeout(() => controller.abort(), source.timeout);

			try {
				const response = await fetch(faviconUrl, {
					signal: controller.signal,
					redirect: source.allowRedirects ? 'follow' : 'error',
					headers: {
						'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
						Accept: 'image/avif,image/webp,image/apng,image/png,image/x-icon,image/*;q=0.8',
					},
				});

				// 检查响应状态与安全光栅图片 MIME（拒绝 SVG 以防同源 XSS）
				const safeContentType = response.ok ? getSafeImageContentType(response.headers.get('content-type')) : null;
				if (safeContentType) {
					const faviconBody = await readBoundedFaviconBody(response);
					if (faviconBody) {
						logger.info(`成功从 ${source.name} 获取 favicon`, { domain });

						// 克隆响应并添加缓存头与安全头
						return new Response(faviconBody, {
							status: response.status,
							statusText: response.statusText,
							headers: {
								'Content-Type': safeContentType,
								'Cache-Control': 'public, max-age=86400', // 缓存24小时
								'Content-Security-Policy': "default-src 'none'; sandbox",
								'X-Content-Type-Options': 'nosniff',
								'X-Favicon-Source': source.name,
								'Access-Control-Allow-Origin': '*',
							},
						});
					}
					lastError = new Error(`${source.name} 返回的图标超过大小限制`);
					logger.warn(`${source.name} 图标超过大小限制`, { domain });
					continue;
				}

				await response.body?.cancel?.().catch(() => {});

				// 非图片响应或错误状态，尝试下一个源
				lastError = new Error(`${source.name} 返回非成功状态: ${response.status}`);
				logger.warn(`${source.name} 获取失败`, { domain, status: response.status });
			} catch (fetchError) {
				if (fetchError.name === 'AbortError') {
					lastError = new Error(`${source.name} 请求超时`);
					logger.warn(`${source.name} 请求超时`, { domain, timeout: source.timeout });
				} else {
					lastError = fetchError;
					logger.warn(`${source.name} 请求失败`, { domain, error: fetchError.message });
				}
			} finally {
				clearTimeout(timeoutId);
			}
		} catch (error) {
			lastError = error;
			logger.error(`${source.name} 处理失败`, { domain, error: error.message });
		}
	}

	// 所有源都失败，返回错误
	logger.error('所有 favicon 源都失败', { domain, lastError: lastError?.message });

	// 返回 404，但不返回错误 JSON（让客户端的 img onerror 处理）
	const safeHeaderError =
		String(lastError?.message || '')
			.replace(/[^\x20-\x7E]+/g, ' ')
			.trim()
			.slice(0, 120) || 'All sources failed';

	return new Response('', {
		status: 404,
		statusText: 'Not Found',
		headers: {
			'Content-Type': 'text/plain',
			'Cache-Control': 'no-cache',
			'X-Favicon-Error': safeHeaderError,
		},
	});
}

/**
 * 验证域名格式
 * @param {string} domain - 域名
 * @returns {boolean} 是否有效
 */
function isValidDomain(domain) {
	if (typeof domain !== 'string' || domain.length === 0 || domain.length > 253) {
		return false;
	}

	const lower = domain.toLowerCase();

	// 检查是否包含危险字符或内网/保留后缀
	if (lower.includes('..') || lower.includes('//') || lower.includes('@')) {
		return false;
	}
	if (BLOCKED_TLD_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
		return false;
	}

	// 必须至少包含两级标签，且顶级域为字母或 punycode（自动拒绝 localhost 与 IPv4/IPv6 字面量）
	const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
	return domainRegex.test(lower);
}
