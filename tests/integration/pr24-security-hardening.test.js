import { describe, it, expect, vi, afterEach } from 'vitest';
import worker from '../../src/worker.js';
import {
	handleFirstTimeSetup,
	handleLogin,
	handleRefreshToken,
	verifyAuth,
	verifyAuthWithDetails,
	PASSWORD_MAX_LENGTH,
} from '../../src/utils/auth.js';
import { handleChangePassword } from '../../src/api/password.js';
import { createSetupPage } from '../../src/ui/setupPage.js';
import { getAuthCode } from '../../src/ui/scripts/auth.js';
import { getSettingsCode } from '../../src/ui/scripts/settings.js';
import { applyEdgeResponseHeaders } from '../../src/utils/security.js';
import { createJsonResponse } from '../../src/utils/response.js';
import { RATE_LIMIT_PRESETS } from '../../src/utils/rateLimit.js';

const EXPECTED_HSTS = 'max-age=15552000';

class MockKV {
	constructor() {
		this.store = new Map();
	}

	async get(key, type = 'text') {
		const val = this.store.get(key);
		if (val === undefined) {
			return null;
		}
		if (type === 'json') {
			return JSON.parse(val);
		}
		return val;
	}

	async put(key, value) {
		this.store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
	}

	async delete(key) {
		this.store.delete(key);
	}

	async list() {
		return {
			keys: Array.from(this.store.keys()).map((name) => ({ name })),
			list_complete: true,
		};
	}
}

function createEnv(kv = new MockKV()) {
	return {
		SECRETS_KV: kv,
		ENVIRONMENT: 'production',
		LOG_LEVEL: 'ERROR',
	};
}

function extractAuthCookie(response) {
	const setCookie = response.headers.get('Set-Cookie') || '';
	const match = setCookie.match(/auth_token=([^;]+)/);
	return match ? match[1] : null;
}

describe('PR #24 后续健壮性与边界加固集成测试', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('A: 改密使旧 JWT 失效、刷新独立频控与短有效期阈值', () => {
		it('改密后旧管理员 JWT 在受保护路由和 /api/refresh-token 均被拒绝，新密码登录正常', async () => {
			const env = createEnv();
			const oldPassword = 'OldPassword123!';
			const newPassword = 'NewPassword456@';

			const setupRes = await worker.fetch(
				new Request('https://2fa.example.com/api/setup', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
					body: JSON.stringify({ password: oldPassword, confirmPassword: oldPassword }),
				}),
				env,
			);
			expect(setupRes.status).toBe(200);
			const oldToken = extractAuthCookie(setupRes);
			expect(oldToken).toBeTruthy();

			const changeRes = await handleChangePassword(
				new Request('https://2fa.example.com/api/change-password', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Cookie: `auth_token=${oldToken}`,
						'CF-Connecting-IP': '198.51.100.10',
					},
					body: JSON.stringify({
						currentPassword: oldPassword,
						newPassword,
						confirmPassword: newPassword,
					}),
				}),
				env,
			);
			expect(changeRes.status).toBe(200);

			// 旧 JWT 访问普通受保护路由应被拒绝
			const secretsRes = await worker.fetch(
				new Request('https://2fa.example.com/api/secrets', {
					method: 'GET',
					headers: { Cookie: `auth_token=${oldToken}`, 'CF-Connecting-IP': '198.51.100.10' },
				}),
				env,
			);
			expect(secretsRes.status).toBe(401);

			// 旧 JWT 刷新也应被拒绝
			const refreshRes = await worker.fetch(
				new Request('https://2fa.example.com/api/refresh-token', {
					method: 'POST',
					headers: { Cookie: `auth_token=${oldToken}`, 'CF-Connecting-IP': '198.51.100.10' },
				}),
				env,
			);
			expect(refreshRes.status).toBe(401);

			// 使用新密码登录应成功且通过认证
			const loginRes = await worker.fetch(
				new Request('https://2fa.example.com/api/login', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.11' },
					body: JSON.stringify({ credential: newPassword }),
				}),
				env,
			);
			expect(loginRes.status).toBe(200);
			const newToken = extractAuthCookie(loginRes);
			expect(
				await verifyAuth(
					new Request('https://2fa.example.com/api/secrets', {
						headers: { Cookie: `auth_token=${newToken}` },
					}),
					env,
				),
			).toBe(true);
		});

		it('POST /api/refresh-token 独立频控触发 429、不占用登录额度、不同 IP 隔离且带 no-store', async () => {
			const env = createEnv();
			const password = 'ValidPassword123!';
			await handleFirstTimeSetup(
				new Request('https://2fa.example.com/api/setup', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1' },
					body: JSON.stringify({ password, confirmPassword: password }),
				}),
				env,
			);

			const loginRes = await handleLogin(
				new Request('https://2fa.example.com/api/login', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.20' },
					body: JSON.stringify({ credential: password }),
				}),
				env,
			);
			expect(loginRes.status).toBe(200);
			const token = extractAuthCookie(loginRes);

			const limit = RATE_LIMIT_PRESETS.sensitive.maxAttempts;
			for (let i = 0; i < limit; i++) {
				const res = await handleRefreshToken(
					new Request('https://2fa.example.com/api/refresh-token', {
						method: 'POST',
						headers: { Cookie: `auth_token=${token}`, 'CF-Connecting-IP': '203.0.113.20' },
					}),
					env,
				);
				expect(res.status).toBe(200);
				expect(res.headers.get('Cache-Control')).toContain('no-store');
				expect(res.headers.get('X-RateLimit-Limit')).toBe(String(limit));
			}

			// 第 limit + 1 次触发 429，无新 Set-Cookie，有 Retry-After 和 no-store
			const limitedRes = await handleRefreshToken(
				new Request('https://2fa.example.com/api/refresh-token', {
					method: 'POST',
					headers: { Cookie: `auth_token=${token}`, 'CF-Connecting-IP': '203.0.113.20' },
				}),
				env,
			);
			expect(limitedRes.status).toBe(429);
			expect(limitedRes.headers.get('Set-Cookie')).toBeNull();
			expect(Number(limitedRes.headers.get('Retry-After'))).toBeGreaterThan(0);
			expect(limitedRes.headers.get('Cache-Control')).toContain('no-store');

			// 同一 IP 的登录配额未被刷新耗尽
			const loginAgain = await handleLogin(
				new Request('https://2fa.example.com/api/login', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.20' },
					body: JSON.stringify({ credential: password }),
				}),
				env,
			);
			expect(loginAgain.status).toBe(200);

			// 其他 IP 刷新不受影响
			const otherIpRefresh = await handleRefreshToken(
				new Request('https://2fa.example.com/api/refresh-token', {
					method: 'POST',
					headers: { Cookie: `auth_token=${token}`, 'CF-Connecting-IP': '203.0.113.21' },
				}),
				env,
			);
			expect(otherIpRefresh.status).toBe(200);
		});

		it('1 天有效期在签发 1 秒后及恰好剩 6 小时不触发 needsRefresh，少于 6 小时触发', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));

			const kv = new MockKV();
			await kv.put('settings', JSON.stringify({ jwtExpiryDays: 1 }));
			const env = createEnv(kv);
			const password = 'ValidPassword123!';

			const setupRes = await handleFirstTimeSetup(
				new Request('https://2fa.example.com/api/setup', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.30' },
					body: JSON.stringify({ password, confirmPassword: password }),
				}),
				env,
			);
			const token = extractAuthCookie(setupRes);
			const check = () =>
				verifyAuthWithDetails(
					new Request('https://2fa.example.com/api/secrets', {
						headers: { Cookie: `auth_token=${token}` },
					}),
					env,
				);

			// 推进 1 秒（剩余 23h59m59s）：旧阈值 max(1, floor(1/4))=1 会误报 true，新阈值 0.25 应为 false
			vi.advanceTimersByTime(1000);
			expect((await check())?.needsRefresh).toBe(false);

			// 推进至正好剩 6 小时（18h 后，remainingDays === 0.25）：仍为 false
			vi.advanceTimersByTime(18 * 3600 * 1000 - 1000);
			expect((await check())?.needsRefresh).toBe(false);

			// 再推进 1 秒（剩余 5h59m59s < 0.25 天）：应触发 true
			vi.advanceTimersByTime(1000);
			expect((await check())?.needsRefresh).toBe(true);
		});

		it('前端 refreshAuthToken 遇到 429 精确按 Retry-After 退避并在登录/登出时清零，登录原样保留首尾空格', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));

			let refreshMode = '429';
			const fetchMock = vi.fn(async (url) => {
				if (url === '/api/refresh-token') {
					if (refreshMode === '429') {
						return new Response(JSON.stringify({ error: '请求过于频繁' }), {
							status: 429,
							headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
						});
					}
					return new Response(JSON.stringify({ success: true }), {
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					});
				}
				return new Response(JSON.stringify({ success: true }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				});
			});
			const clearOnlineSessionVerified = vi.fn();
			const tokenInput = { value: '  KeepSpaces1!  ', type: 'password', focus: vi.fn() };
			const errorDiv = { textContent: '', style: { display: 'none' } };
			const doc = {
				getElementById: (id) => {
					if (id === 'loginToken') {
						return tokenInput;
					}
					if (id === 'loginError') {
						return errorDiv;
					}
					return null;
				},
			};
			// eslint-disable-next-line no-new-func
			const runtime = new Function(
				'fetch',
				'document',
				'window',
				'location',
				'localStorage',
				'console',
				'clearOnlineSessionVerified',
				`
				let secretSessionGeneration = 1;
				let secretReadsBlocked = false;
				let filteredSecrets = [];
				let currentSearchQuery = '';
				const getLanguage = () => 'zh-CN';
				const t = (k) => k;
				const isSecretSessionCurrent = (g) => g === secretSessionGeneration;
				const invalidateSecretReads = () => {};
				const invalidateSecretSession = () => ++secretSessionGeneration;
				const markSecretAccessVerified = () => {};
				const showCenterToast = () => {};
				const loadSecrets = () => {};
				${getAuthCode()}
				return { refreshAuthToken, handleLoginSubmit, logout };
				`,
			)(
				fetchMock,
				doc,
				{},
				{ protocol: 'https:', hostname: '2fa.example.com' },
				{ removeItem() {} },
				{ log() {}, warn() {}, error() {} },
				clearOnlineSessionVerified,
			);

			// 第一次刷新返回 429 + Retry-After: 45
			expect(await runtime.refreshAuthToken()).toBe(false);
			expect(clearOnlineSessionVerified).not.toHaveBeenCalled();
			expect(fetchMock).toHaveBeenCalledTimes(1);

			// 第 44,999ms 仍在退避期内，不发请求
			vi.advanceTimersByTime(44999);
			expect(await runtime.refreshAuthToken()).toBe(false);
			expect(fetchMock).toHaveBeenCalledTimes(1);

			// 第 45,000ms 退避结束，恢复发请求并成功
			refreshMode = '200';
			vi.advanceTimersByTime(1);
			expect(await runtime.refreshAuthToken()).toBe(true);
			expect(fetchMock).toHaveBeenCalledTimes(2);

			// 再次触发 429 后，登录成功立即清零退避
			refreshMode = '429';
			expect(await runtime.refreshAuthToken()).toBe(false);
			expect(fetchMock).toHaveBeenCalledTimes(3);
			await runtime.handleLoginSubmit();
			const loginCall = fetchMock.mock.calls.find(([url]) => url === '/api/login');
			expect(loginCall).toBeTruthy();
			expect(JSON.parse(loginCall[1].body)).toEqual({ credential: '  KeepSpaces1!  ' });
			refreshMode = '200';
			expect(await runtime.refreshAuthToken()).toBe(true);

			// 再次触发 429 后，登出同样清零退避（不阻断下一次会话刷新）
			refreshMode = '429';
			expect(await runtime.refreshAuthToken()).toBe(false);
			await runtime.logout();
			const refreshCountBefore = fetchMock.mock.calls.filter(([url]) => url === '/api/refresh-token').length;
			refreshMode = '200';
			expect(await runtime.refreshAuthToken()).toBe(true);
			expect(fetchMock.mock.calls.filter(([url]) => url === '/api/refresh-token').length).toBe(refreshCountBefore + 1);

			// 全空白输入仍被拦
			const loginCountBefore = fetchMock.mock.calls.filter(([url]) => url === '/api/login').length;
			tokenInput.value = '   \t  ';
			await runtime.handleLoginSubmit();
			expect(fetchMock.mock.calls.filter(([url]) => url === '/api/login')).toHaveLength(loginCountBefore);
			expect(errorDiv.textContent).toBe('loginPasswordRequired');
		});
	});

	describe('B & D: Worker 统一出口 Cache-Control: no-store 与主机级 HSTS', () => {
		it('正式 HTTPS 域名在页面、302、认证/业务 API、/mcp、带密钥 /otp、预检与外层 500 均下发 HSTS 且不含 includeSubDomains/preload', async () => {
			const env = createEnv();
			const password = 'ValidPassword123!';

			// 未初始化 / -> 302 /setup
			const redirectRes = await worker.fetch(new Request('https://2fa.example.com/'), env);
			expect(redirectRes.status).toBe(302);
			expect(redirectRes.headers.get('Location')).toContain('/setup');
			expect(redirectRes.headers.get('Cache-Control')).toContain('no-store');
			expect(redirectRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);
			expect(redirectRes.headers.get('Strict-Transport-Security')).not.toContain('includeSubDomains');
			expect(redirectRes.headers.get('Strict-Transport-Security')).not.toContain('preload');

			// /setup 页面
			const setupPageRes = await worker.fetch(new Request('https://2fa.example.com/setup'), env);
			expect(setupPageRes.status).toBe(200);
			expect(setupPageRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);
			expect(setupPageRes.headers.get('Cache-Control')).toContain('no-store');

			// /api/setup 成功
			const setupApiRes = await worker.fetch(
				new Request('https://2fa.example.com/api/setup', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.50' },
					body: JSON.stringify({ password, confirmPassword: password }),
				}),
				env,
			);
			expect(setupApiRes.status).toBe(200);
			expect(setupApiRes.headers.get('Cache-Control')).toContain('no-store');
			expect(setupApiRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// /api/login 成功
			const loginRes = await worker.fetch(
				new Request('https://2fa.example.com/api/login', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.50' },
					body: JSON.stringify({ credential: password }),
				}),
				env,
			);
			expect(loginRes.status).toBe(200);
			expect(loginRes.headers.get('Cache-Control')).toContain('no-store');
			expect(loginRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);
			const token = extractAuthCookie(loginRes);

			// /api/refresh-token 成功
			const refreshRes = await worker.fetch(
				new Request('https://2fa.example.com/api/refresh-token', {
					method: 'POST',
					headers: { Cookie: `auth_token=${token}`, 'CF-Connecting-IP': '198.51.100.50' },
				}),
				env,
			);
			expect(refreshRes.status).toBe(200);
			expect(refreshRes.headers.get('Cache-Control')).toContain('no-store');
			expect(refreshRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// /api/secrets 成功
			const secretsRes = await worker.fetch(
				new Request('https://2fa.example.com/api/secrets', {
					method: 'GET',
					headers: { Cookie: `auth_token=${token}` },
				}),
				env,
			);
			expect(secretsRes.status).toBe(200);
			expect(secretsRes.headers.get('Cache-Control')).toContain('no-store');
			expect(secretsRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// /mcp 路径带 no-store 与 HSTS
			const mcpRes = await worker.fetch(new Request('https://2fa.example.com/mcp', { method: 'GET' }), env);
			expect(mcpRes.status).toBe(405);
			expect(mcpRes.headers.get('Cache-Control')).toContain('no-store');
			expect(mcpRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// 带密钥 /otp/<secret> 应含 no-store + HSTS
			const otpSecretRes = await worker.fetch(
				new Request('https://2fa.example.com/otp/JBSWY3DPEHPK3PXP?format=json'),
				env,
			);
			expect(otpSecretRes.status).toBe(200);
			expect(otpSecretRes.headers.get('Cache-Control')).toContain('no-store');
			expect(otpSecretRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// 无密钥 /otp HTML 入口页保持可缓存，不被覆盖为 no-store
			const otpEntryRes = await worker.fetch(
				new Request('https://2fa.example.com/otp', {
					headers: { Accept: 'text/html' },
				}),
				env,
			);
			expect(otpEntryRes.status).toBe(200);
			expect(otpEntryRes.headers.get('Cache-Control')).not.toContain('no-store');
			expect(otpEntryRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// /api/favicon/* 保持长缓存不被覆盖为 no-store
			const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
			vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
				new Response(pngBytes, { status: 200, headers: { 'Content-Type': 'image/png' } }),
			);
			const faviconRes = await worker.fetch(new Request('https://2fa.example.com/api/favicon/github.com'), env);
			expect(faviconRes.status).toBe(200);
			expect(faviconRes.headers.get('Cache-Control')).toContain('max-age=86400');
			expect(faviconRes.headers.get('Cache-Control')).not.toContain('no-store');
			expect(faviconRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// 生产 /modules/*.js 保持 public, max-age=3600 不被覆盖为 no-store（显式注入构建号确保断言真实执行）
			const prevBuildId = globalThis.__2FA_BUILD_ID__;
			const testBuildId = 'test-build-id-pr24';
			globalThis.__2FA_BUILD_ID__ = testBuildId;
			try {
				const modRes = await worker.fetch(
					new Request(`https://2fa.example.com/modules/export.js?build=${encodeURIComponent(testBuildId)}`, {
						headers: { Cookie: `auth_token=${token}` },
					}),
					env,
				);
				expect(modRes.status).toBe(200);
				expect(modRes.headers.get('Cache-Control')).toBe('public, max-age=3600');
				expect(modRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);
			} finally {
				if (prevBuildId === undefined) {
					delete globalThis.__2FA_BUILD_ID__;
				} else {
					globalThis.__2FA_BUILD_ID__ = prevBuildId;
				}
			}

			// CORS 预检在正式 HTTPS 域名下附带 HSTS，保留 Access-Control-Max-Age
			const preflightRes = await worker.fetch(
				new Request('https://2fa.example.com/api/secrets', {
					method: 'OPTIONS',
					headers: {
						Origin: 'https://2fa.example.com',
						'Access-Control-Request-Method': 'GET',
					},
				}),
				env,
			);
			expect(preflightRes.status).toBe(204);
			expect(preflightRes.headers.get('Access-Control-Max-Age')).toBe('86400');
			expect(preflightRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// 触发 worker.js 最外层 catch 500 兜底（注入会抛错的 request.headers.has 以使 handleCORS 抛出）
			const faultyReq = new Request('https://2fa.example.com/api/secrets', { method: 'OPTIONS' });
			Object.defineProperty(faultyReq, 'headers', {
				value: {
					get: () => null,
					has: () => {
						throw new Error('simulated outer crash');
					},
				},
			});
			const crashRes = await worker.fetch(faultyReq, env);
			expect(crashRes.status).toBe(500);
			expect(crashRes.headers.get('X-Error-Id')).toBeTruthy();
			expect(crashRes.headers.get('Cache-Control')).toContain('no-store');
			expect(crashRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);
		});

		it('applyEdgeResponseHeaders 保留双 Set-Cookie、Vary、已有 HSTS 且不消费响应流；createJsonResponse 支持小写 cache-control 覆盖', async () => {
			const req = new Request('https://2fa.example.com/api/login', { method: 'POST' });
			const headers = new Headers({ Vary: 'Origin, Accept-Language' });
			headers.append('Set-Cookie', 'a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/; HttpOnly');
			headers.append('Set-Cookie', 'b=2; Path=/; HttpOnly');
			const original = new Response('{"ok":true}', { status: 200, headers });

			const wrapped = applyEdgeResponseHeaders(req, original);
			expect(wrapped.bodyUsed).toBe(false);
			expect(wrapped.headers.getSetCookie()).toHaveLength(2);
			expect(wrapped.headers.get('Vary')).toBe('Origin, Accept-Language');
			expect(wrapped.headers.get('Cache-Control')).toBe('no-store');
			expect(wrapped.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);
			expect(await wrapped.text()).toBe('{"ok":true}');

			// 已有 HSTS 不被覆盖
			const withExistingHsts = new Response('ok', {
				status: 200,
				headers: { 'Strict-Transport-Security': 'max-age=86400', 'Cache-Control': 'private, no-store' },
			});
			const unchanged = applyEdgeResponseHeaders(req, withExistingHsts);
			expect(unchanged).toBe(withExistingHsts);
			expect(unchanged.headers.get('Strict-Transport-Security')).toBe('max-age=86400');
			expect(unchanged.headers.get('Cache-Control')).toBe('private, no-store');

			// 主题公开静态资源 (/theme-assets/*) 保持长缓存不被覆盖为 no-store，同时附带 HSTS
			const themeAssetReq = new Request('https://2fa.example.com/theme-assets/demo/logo.png', { method: 'GET' });
			const themeAssetRes = applyEdgeResponseHeaders(
				themeAssetReq,
				new Response('png', {
					status: 200,
					headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable' },
				}),
			);
			expect(themeAssetRes.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
			expect(themeAssetRes.headers.get('Strict-Transport-Security')).toBe(EXPECTED_HSTS);

			// createJsonResponse 允许小写 cache-control 显式覆盖默认 no-store
			const customCache = createJsonResponse({ ok: true }, 200, req, { 'cache-control': 'no-cache' });
			expect(customCache.headers.get('Cache-Control')).toBe('no-cache');
		});

		it('HTTP 与本机/IP 主机不下发 HSTS', async () => {
			const env = createEnv();
			const urls = [
				'http://2fa.example.com/otp',
				'https://localhost:8787/otp',
				'https://127.0.0.1:8787/otp',
				'https://[::1]:8787/otp',
				'https://203.0.113.10/otp',
			];
			for (const url of urls) {
				const res = await worker.fetch(new Request(url), env);
				expect(res.headers.get('Strict-Transport-Security'), `URL=${url}`).toBeNull();
			}
		});
	});

	describe('C: /setup 与设置页改密生成脚本正则转义与长度上限实测', () => {
		it('createSetupPage 输出脚本对空白特殊字符、字母 s 和 129 位长度校验准确', async () => {
			const res = await createSetupPage(new Request('https://2fa.example.com/setup'));
			const html = await res.text();
			expect(html).toContain('/[^A-Za-z0-9\\s]/');
			expect(html).not.toContain('/[^A-Za-z0-9\\\\s]/');

			// 提取主脚本块并在隔离函数内验证 handleSetup 的客户端校验逻辑
			const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
			const mainScript = scripts[scripts.length - 1];
			expect(mainScript).toContain('handleSetup');

			const elements = {
				password: { value: '', type: 'password' },
				confirmPassword: { value: '', type: 'password' },
				submitButton: { disabled: false, textContent: '', innerHTML: '' },
				errorMessage: { textContent: '', style: { display: 'none' } },
				successMessage: { textContent: '', style: { display: 'none' } },
				passwordStrengthBar: { className: '', classList: { add() {} } },
				insecureWarning: { style: { display: 'none' } },
			};
			const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
			// eslint-disable-next-line no-new-func
			const runner = new Function(
				'document',
				'window',
				'location',
				'navigator',
				'localStorage',
				'fetch',
				'setTimeout',
				'console',
				`${mainScript}\nreturn { handleSetup, checkPasswordStrength };`,
			)(
				{
					documentElement: { lang: 'zh-CN', setAttribute() {} },
					title: '',
					getElementById: (id) => elements[id] || null,
				},
				{
					isSecureContext: true,
					addEventListener() {},
					history: { replaceState() {} },
				},
				{ href: 'https://2fa.example.com/setup', protocol: 'https:', hostname: '2fa.example.com' },
				{ language: 'zh-CN', languages: ['zh-CN'] },
				{ getItem: () => null, setItem() {} },
				fetchMock,
				() => 0,
				{ error() {} },
			);

			const submitWith = async (pw) => {
				elements.password.value = pw;
				elements.confirmPassword.value = pw;
				elements.errorMessage.textContent = '';
				await runner.handleSetup({ preventDefault() {} });
			};

			// 空格不能充当特殊字符
			await submitWith('Password1 ');
			expect(fetchMock).not.toHaveBeenCalled();
			expect(elements.errorMessage.textContent).toContain('特殊字符');

			// 含字母 s 但无特殊字符也应被拒绝（验证 \s 没有退化成字面 s）
			await submitWith('Password1s');
			expect(fetchMock).not.toHaveBeenCalled();
			expect(elements.errorMessage.textContent).toContain('特殊字符');

			// 129 位超长密码被前端拦截
			await submitWith('Aa1!' + 'a'.repeat(PASSWORD_MAX_LENGTH - 3));
			expect(fetchMock).not.toHaveBeenCalled();
			expect(elements.errorMessage.textContent).toContain('128');

			// 合法密码放行发请求
			await submitWith('Pass word1!');
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it('getSettingsCode 改密脚本前端拦截纯空白特殊字符、字母 s、缺字符类和 129 位新密码，且保留历史弱当前密码', async () => {
			const code = getSettingsCode();
			expect(code).toContain('/[^A-Za-z0-9\\s]/');
			expect(code).not.toContain('/[^A-Za-z0-9\\\\s]/');

			const elements = {
				settingsCurrentPassword: { value: 'legacy-weak-1 ' },
				settingsNewPassword: { value: '' },
				settingsConfirmPassword: { value: '' },
				changePasswordResult: { textContent: '', className: '', style: { display: 'none' } },
				changePasswordBtn: { textContent: '', disabled: false },
				revokeAgentTokensOnPasswordChange: { checked: false, dataset: { defaultChecked: 'false' } },
			};
			const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
			// eslint-disable-next-line no-new-func
			const runner = new Function(
				'document',
				'authenticatedFetch',
				'setTimeout',
				`
				const t = (key) => key;
				const localizeAuthMessage = (m) => m;
				const logout = () => {};
				${code}
				return { changePassword };
				`,
			)(
				{ getElementById: (id) => elements[id] || null },
				fetchMock,
				() => 0,
			);

			const runWith = async (newPw) => {
				elements.settingsCurrentPassword.value = 'legacy-weak-1 ';
				elements.settingsNewPassword.value = newPw;
				elements.settingsConfirmPassword.value = newPw;
				elements.changePasswordResult.textContent = '';
				await runner.changePassword();
			};

			// 空白字符或字母 s 充当特殊字符在前端即拦截（不消耗改密频控）
			for (const badSpecial of ['Password1 ', 'Password1\t', 'Password1s']) {
				await runWith(badSpecial);
				expect(fetchMock).not.toHaveBeenCalled();
				expect(elements.changePasswordResult.textContent).toBe('setupErrSpecial');
			}

			// 129 位超长在前端即拦截
			await runWith('Aa1!' + 'a'.repeat(PASSWORD_MAX_LENGTH - 3));
			expect(fetchMock).not.toHaveBeenCalled();
			expect(elements.changePasswordResult.textContent).toBe('passwordTooLong');

			// 含空格 + 非空白特殊字符，以及 128 位上限均放行，且当前密码原样提交
			await runWith('Pass word1!');
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(JSON.parse(fetchMock.mock.calls[0][1].body).currentPassword).toBe('legacy-weak-1 ');

			await runWith('Aa1!' + 'a'.repeat(PASSWORD_MAX_LENGTH - 4));
			expect(fetchMock).toHaveBeenCalledTimes(2);
		});
	});
});
