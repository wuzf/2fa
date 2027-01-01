/**
 * 安全配置模块
 * 统一管理 CORS、CSP 等安全头配置
 *
 * 🔒 安全特性：
 * - CORS: 限制允许的来源（防止跨域攻击）
 * - CSP: 内容安全策略（防止 XSS 和数据注入）
 * - 其他安全头：X-Frame-Options, X-Content-Type-Options 等
 */

/**
 * 动态同源检查策略
 *
 * 🔒 安全说明：
 * - 前后端部署在同一域名下（Cloudflare Workers）
 * - 只允许与当前 Host 同源的请求
 * - 自动适配任何部署域名（无需硬编码）
 * - 仍然阻止来自其他网站的跨站请求（CSRF 防护）
 */

/**
 * 内容安全策略 (CSP) 配置
 *
 * 说明：
 * - default-src 'self': 默认只允许同源资源
 * - script-src: 允许内联脚本 + 必需的 CDN 库（jsQR、QRCode）
 * - style-src 'self' 'unsafe-inline': 允许内联样式
 * - img-src: 允许同源、data URI、blob 和外部 Logo 图片
 * - connect-src 'self': 仅允许同源 AJAX 请求
 * - font-src 'self': 仅允许同源字体
 * - object-src 'none': 禁止插件（Flash、Java 等）
 * - base-uri 'self': 限制 <base> 标签
 * - form-action 'self': 限制表单提交目标
 * - frame-ancestors 'none': 禁止被嵌入 iframe（防点击劫持）
 * - upgrade-insecure-requests: 自动升级 HTTP 到 HTTPS
 */
const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data: blob: https://logo.clearbit.com https://www.google.com https:",
	"connect-src 'self'",
	"font-src 'self'",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'none'",
	'upgrade-insecure-requests',
].join('; ');

export const HSTS_HEADER_VALUE = 'max-age=15552000';

/**
 * 判断主机名是否为本机回环地址或纯 IP 字面量（IPv4 / IPv6）
 * @param {string} hostname - 规范化前的主机名
 * @returns {boolean}
 */
function isLocalOrIpHostname(hostname) {
	if (typeof hostname !== 'string' || !hostname) {
		return true;
	}
	const normalized = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '');
	if (
		!normalized ||
		normalized === 'localhost' ||
		normalized.endsWith('.localhost') ||
		normalized === '127.0.0.1' ||
		normalized === '0.0.0.0' ||
		normalized === '::1'
	) {
		return true;
	}
	// IPv4 字面量
	if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)) {
		return true;
	}
	// IPv6 字面量
	if (normalized.includes(':')) {
		return true;
	}
	return false;
}

/**
 * 判断是否应为该请求下发主机级 HSTS 头（不含 includeSubDomains / preload）。
 * 匹配规则：协议为 https: 且主机名不是 localhost / *.localhost / 回环 / 纯 IPv4 / IPv6 字面量。
 * 注意：该检查基于请求 URL 主机名本身，不额外区分内网自定义域名，部署方需确认 HTTPS 可持续性。
 * @param {Request} request - HTTP 请求对象
 * @returns {boolean}
 */
export function shouldSendHSTS(request) {
	if (!request?.url) {
		return false;
	}
	try {
		const url = new URL(request.url);
		return url.protocol === 'https:' && !isLocalOrIpHostname(url.hostname);
	} catch {
		return false;
	}
}

/**
 * 判断响应是否应强制补齐 Cache-Control: no-store
 * 仅覆盖动态敏感接口、/mcp、带密钥的 /otp/<secret> 及初始化跳转，不破坏静态/模块/favicon 缓存策略。
 * @param {Request} request - HTTP 请求对象
 * @param {Response} response - HTTP 响应对象
 * @returns {boolean}
 */
export function shouldEnsureNoStore(request, response) {
	if (!request?.url || !response) {
		return false;
	}
	if (request.method === 'OPTIONS') {
		return false;
	}
	const existingCacheControl = response.headers.get('Cache-Control') || '';
	if (/\bno-store\b/i.test(existingCacheControl)) {
		return false;
	}
	let pathname = '';
	try {
		pathname = new URL(request.url).pathname;
	} catch {
		return false;
	}
	if (pathname === '/mcp') {
		return true;
	}
	if (pathname === '/api' || pathname.startsWith('/api/')) {
		return !pathname.startsWith('/api/favicon/');
	}
	if (pathname.startsWith('/otp/') && pathname.length > 5) {
		return true;
	}
	if ((pathname === '/' || pathname === '/setup') && response.status >= 300 && response.status < 400) {
		return true;
	}
	return false;
}

/**
 * 在 Worker 统一响应出口补齐敏感路径 no-store 与 HTTPS 主机级 HSTS（保留已有头与多值 Set-Cookie，不消费 body）
 * @param {Request} request - HTTP 请求对象
 * @param {Response} response - 原始响应对象
 * @returns {Response}
 */
export function applyEdgeResponseHeaders(request, response) {
	if (!(response instanceof Response)) {
		return response;
	}
	const needNoStore = shouldEnsureNoStore(request, response);
	const needHsts = shouldSendHSTS(request) && !response.headers.has('Strict-Transport-Security');
	if (!needNoStore && !needHsts) {
		return response;
	}
	const headers = new Headers(response.headers);
	if (needNoStore) {
		headers.set('Cache-Control', 'no-store');
	}
	if (needHsts) {
		headers.set('Strict-Transport-Security', HSTS_HEADER_VALUE);
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

/**
 * 主页面和设置页的安全头
 * 禁止被其他网站嵌入（防点击劫持）、限制 base-uri 与插件对象，并禁止 MIME 嗅探。
 * 不套用 API 的完整 CSP（script-src/connect-src）和 Permissions-Policy：页面要支持自定义代码、请求 GitHub 检查新版本、用摄像头扫码。
 * @returns {Object} 响应头
 */
export function getPageSecurityHeaders() {
	return {
		'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
		'X-Frame-Options': 'DENY',
		'X-Content-Type-Options': 'nosniff',
	};
}

/**
 * 检查请求来源是否与当前 Host 同源
 * @param {string} origin - 请求的 Origin header
 * @param {Request} request - HTTP 请求对象
 * @returns {boolean} 是否允许该来源
 */
function isOriginAllowed(origin, request) {
	if (!origin) {
		return false;
	}

	let requestUrl = null;
	if (request.url) {
		try {
			requestUrl = new URL(request.url);
		} catch {
			requestUrl = null;
		}
	}

	// 获取当前请求的 Host（优先 Host 头，回退 request.url.host）
	const host = request.headers.get('Host') || requestUrl?.host;
	if (!host) {
		return false;
	}

	const isLocalHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);

	// 构建允许的来源列表（严格匹配协议，HTTPS 部署不接受明文 HTTP 来源）
	const allowedOrigins = [`https://${host}`];
	if (requestUrl?.protocol === 'http:' || isLocalHost) {
		allowedOrigins.push(`http://${host}`);
	}

	// 检查 Origin 是否与当前 Host 同源
	if (allowedOrigins.includes(origin)) {
		return true;
	}

	// 额外兼容：localhost / 127.0.0.1 / [::1] 的不同端口
	// 例如：http://localhost:8787、http://localhost:3000、http://[::1]:3000
	if (isLocalHost) {
		try {
			const originUrl = new URL(origin);
			if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
				return false;
			}
			const originHostname = originUrl.hostname.toLowerCase();
			if (originHostname === 'localhost' || originHostname === '127.0.0.1' || originHostname === '[::1]') {
				return true;
			}
		} catch {
			return false;
		}
	}

	return false;
}

/**
 * 获取允许的 CORS Origin
 * @param {Request} request - HTTP 请求对象
 * @returns {string} 允许的 Origin 或 'null'
 */
export function getAllowedOrigin(request) {
	const origin = request.headers.get('Origin');

	// 如果没有 Origin header（同源请求），返回 null
	if (!origin) {
		return null;
	}

	// 检查是否与当前 Host 同源
	if (isOriginAllowed(origin, request)) {
		return origin; // 返回请求的 Origin（而不是 '*'）
	}

	// 不同源，不设置 CORS header（浏览器会阻止）
	return null;
}

/**
 * 获取标准安全响应头
 * @param {Request} request - HTTP 请求对象
 * @param {Object} options - 可选配置
 * @param {boolean} options.includeCors - 是否包含 CORS 头（默认 true）
 * @param {boolean} options.includeCredentials - 是否允许携带凭据（默认 true，用于 Cookie）
 * @param {boolean} options.includeCSP - 是否包含 CSP 头（默认 true）
 * @returns {Object} 安全响应头对象
 */
export function getSecurityHeaders(request, options = {}) {
	const {
		includeCors = true,
		includeCredentials = true, // HttpOnly Cookie 需要
		includeCSP = true,
	} = options;

	const headers = {};

	// ========== CORS 配置 ==========
	if (includeCors) {
		const allowedOrigin = getAllowedOrigin(request);

		if (allowedOrigin) {
			// 返回具体的 Origin（不是 '*'）
			headers['Access-Control-Allow-Origin'] = allowedOrigin;

			// 当使用具体 Origin 时，必须设置 Vary header
			headers['Vary'] = 'Origin';

			// 如果使用 Cookie，必须允许凭据
			if (includeCredentials) {
				headers['Access-Control-Allow-Credentials'] = 'true';
			}
		}
		// 如果 Origin 不在允许列表，不设置 CORS header，浏览器会阻止请求
	}

	// ========== CSP 配置 ==========
	if (includeCSP) {
		headers['Content-Security-Policy'] = CONTENT_SECURITY_POLICY;
	}

	// ========== 其他安全头 ==========

	// 防止点击劫持（禁止页面被嵌入 iframe）
	headers['X-Frame-Options'] = 'DENY';

	// 防止 MIME 类型嗅探（强制浏览器遵守 Content-Type）
	headers['X-Content-Type-Options'] = 'nosniff';

	// 启用浏览器 XSS 过滤器
	headers['X-XSS-Protection'] = '1; mode=block';

	// Referrer 策略（控制 Referer header 发送）
	headers['Referrer-Policy'] = 'strict-origin-when-cross-origin';

	// 权限策略（限制浏览器功能访问）
	headers['Permissions-Policy'] = 'geolocation=(), microphone=(), camera=()';

	return headers;
}

/**
 * 获取 CORS 预检请求的响应头
 * @param {Request} request - HTTP 请求对象
 * @returns {Object} CORS 预检响应头
 */
export function getCorsPreflightHeaders(request) {
	const allowedOrigin = getAllowedOrigin(request);

	if (!allowedOrigin) {
		// Origin 不在允许列表，返回空对象（浏览器会阻止）
		return {};
	}

	return {
		'Access-Control-Allow-Origin': allowedOrigin,
		'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Language',
		'Access-Control-Allow-Credentials': 'true', // 允许 Cookie
		'Access-Control-Max-Age': '86400', // 预检缓存 24 小时
		Vary: 'Origin',
	};
}

/**
 * 严格精确同源检查（用于 /mcp：协议+主机+端口必须逐字符一致，不支持本机跨端口放宽，拒绝字面量 "null"）
 * @param {string|null} origin - 请求的 Origin header
 * @param {Request} request - HTTP 请求对象
 * @returns {boolean} 是否严格同源
 */
export function isExactSameOrigin(origin, request) {
	if (typeof origin !== 'string' || !origin || origin === 'null') {
		return false;
	}
	try {
		const requestOrigin = new URL(request.url).origin;
		const parsedOrigin = new URL(origin);
		return parsedOrigin.origin === origin && parsedOrigin.origin === requestOrigin;
	} catch {
		return false;
	}
}

/**
 * 精确分类 Agent / MCP 路径（禁止按 /api/agent/ 前缀整段放行）
 * @param {string} pathname
 * @param {string} [requestedMethod] - 预检时的 Access-Control-Request-Method
 * @returns {{ kind: 'agent-bearer'|'agent-strict'|'agent-admin'|'mcp', methods: string[] }|null}
 */
export function classifyAgentRoute(pathname, requestedMethod = '') {
	const reqMethod = String(requestedMethod || '').toUpperCase();
	if (pathname === '/api/agent/accounts') {
		if (reqMethod === 'POST') {
			return { kind: 'agent-strict', methods: ['POST', 'OPTIONS'] };
		}
		return { kind: 'agent-bearer', methods: ['GET', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/otp') {
		return { kind: 'agent-bearer', methods: ['GET', 'POST', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/otp/hotp') {
		return { kind: 'agent-strict', methods: ['POST', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/pairings/exchange') {
		return { kind: 'agent-strict', methods: ['POST', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/accounts/batch') {
		return { kind: 'agent-strict', methods: ['POST', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/backups') {
		return { kind: 'agent-strict', methods: ['GET', 'POST', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/export') {
		return { kind: 'agent-strict', methods: ['POST', 'OPTIONS'] };
	}
	if (/^\/api\/agent\/accounts\/[^/]+\/secret$/.test(pathname)) {
		return { kind: 'agent-strict', methods: ['GET', 'OPTIONS'] };
	}
	if (/^\/api\/agent\/accounts\/[^/]+$/.test(pathname)) {
		return { kind: 'agent-strict', methods: ['PUT', 'DELETE', 'OPTIONS'] };
	}
	if (pathname === '/mcp') {
		return { kind: 'mcp', methods: ['POST', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/tokens') {
		return { kind: 'agent-admin', methods: ['GET', 'POST', 'DELETE', 'OPTIONS'] };
	}
	if (pathname === '/api/agent/pairings') {
		return { kind: 'agent-admin', methods: ['POST', 'OPTIONS'] };
	}
	if (/^\/api\/agent\/tokens\/[^/]+$/.test(pathname)) {
		return { kind: 'agent-admin', methods: ['PUT', 'DELETE', 'OPTIONS'] };
	}
	return null;
}

/**
 * 检查是否为预检请求
 * @param {Request} request - HTTP 请求对象
 * @returns {boolean} 是否为预检请求
 */
export function isPreflightRequest(request) {
	return request.method === 'OPTIONS' && request.headers.has('Access-Control-Request-Method');
}

/**
 * 创建 CORS 预检响应（按精确路径分流：agent-bearer 无凭据通配、agent-strict/mcp/agent-admin 严格精确同源、其余走原同源策略）
 * @param {Request} request - HTTP 请求对象
 * @returns {Response|null} 预检响应或 null
 */
export function createPreflightResponse(request) {
	if (!isPreflightRequest(request)) {
		return null;
	}

	let pathname = '';
	try {
		pathname = new URL(request.url).pathname;
	} catch {
		pathname = '';
	}

	const requestedMethod = request.headers.get('Access-Control-Request-Method') || '';
	const agentRoute = classifyAgentRoute(pathname, requestedMethod);
	if (agentRoute?.kind === 'agent-bearer') {
		return new Response(null, {
			status: 204,
			headers: {
				'Access-Control-Allow-Origin': '*',
				'Access-Control-Allow-Methods': agentRoute.methods.join(', '),
				'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-Language',
				'Access-Control-Max-Age': '86400',
				'Cache-Control': 'no-store',
			},
		});
	}

	if (agentRoute?.kind === 'agent-strict') {
		const origin = request.headers.get('Origin');
		if (origin !== null && !isExactSameOrigin(origin, request)) {
			return new Response('CORS policy violation', {
				status: 403,
				headers: {
					'Content-Type': 'text/plain',
					'Cache-Control': 'no-store',
				},
			});
		}
		const headers = {
			'Access-Control-Allow-Methods': agentRoute.methods.join(', '),
			'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-Language',
			'Access-Control-Max-Age': '86400',
			'Cache-Control': 'no-store',
		};
		if (origin !== null) {
			headers['Access-Control-Allow-Origin'] = origin;
			headers.Vary = 'Origin';
		}
		return new Response(null, { status: 204, headers });
	}

	if (agentRoute?.kind === 'agent-admin') {
		const origin = request.headers.get('Origin');
		if (!isExactSameOrigin(origin, request)) {
			return new Response('CORS policy violation', {
				status: 403,
				headers: {
					'Content-Type': 'text/plain',
					'Cache-Control': 'no-store',
				},
			});
		}
		const reqHeaders = String(request.headers.get('Access-Control-Request-Headers') || '')
			.toLowerCase()
			.split(',')
			.map((h) => h.trim())
			.filter(Boolean);
		const isBearerPreflight = reqHeaders.includes('authorization');
		const headers = {
			'Access-Control-Allow-Origin': origin,
			'Access-Control-Allow-Methods': agentRoute.methods.join(', '),
			'Access-Control-Allow-Headers': isBearerPreflight
				? 'Authorization, Content-Type, Accept, X-Language'
				: 'Content-Type, X-Requested-With, X-Language, X-Confirm-Revoke-All, Accept',
			'Access-Control-Max-Age': '86400',
			'Cache-Control': 'no-store',
			Vary: 'Origin',
		};
		if (!isBearerPreflight) {
			headers['Access-Control-Allow-Credentials'] = 'true';
		}
		return new Response(null, { status: 204, headers });
	}

	if (agentRoute?.kind === 'mcp') {
		const origin = request.headers.get('Origin');
		if (origin !== null && !isExactSameOrigin(origin, request)) {
			return new Response('CORS policy violation', {
				status: 403,
				headers: {
					'Content-Type': 'text/plain',
					'Cache-Control': 'no-store',
				},
			});
		}
		const headers = {
			'Access-Control-Allow-Methods': 'POST, OPTIONS',
			'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-Language, MCP-Protocol-Version',
			'Access-Control-Max-Age': '86400',
			'Cache-Control': 'no-store',
		};
		if (origin !== null) {
			headers['Access-Control-Allow-Origin'] = origin;
			headers.Vary = 'Origin';
		}
		return new Response(null, { status: 204, headers });
	}

	const headers = getCorsPreflightHeaders(request);

	// 如果没有允许的 Origin，返回 403
	if (Object.keys(headers).length === 0) {
		return new Response('CORS policy violation', {
			status: 403,
			headers: {
				'Content-Type': 'text/plain',
			},
		});
	}

	return new Response(null, {
		status: 204,
		headers,
	});
}

/**
 * 合并安全头到现有 headers 对象
 * @param {Request} request - HTTP 请求对象
 * @param {Object} existingHeaders - 现有的 headers 对象
 * @param {Object} options - 可选配置
 * @returns {Object} 合并后的 headers 对象
 */
export function mergeSecurityHeaders(request, existingHeaders = {}, options = {}) {
	const securityHeaders = getSecurityHeaders(request, options);
	return {
		...securityHeaders,
		...existingHeaders, // 现有 headers 优先级更高
	};
}

/**
 * 获取 CSP 策略（用于文档和调试）
 * @returns {string} CSP 策略字符串
 */
export function getCSPPolicy() {
	return CONTENT_SECURITY_POLICY;
}
