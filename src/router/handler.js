/**
 * 路由处理器模块
 * 负责解析请求并分发到对应的处理函数
 */

// API 处理器
import { handleGenerateOTP, handleGetBackups, handleExportBackup, handleExportSecrets } from '../api/secrets/index.js';
import { readSettingsSnapshot, runSecretsOperation } from '../storage/secrets-store.js';
import { handleFaviconProxy } from '../api/favicon.js';
import { isAppearanceSafeMode } from '../ui/publicAppearance.js';
import {
	handleGetWebDAVConfigs,
	handleSaveWebDAVConfig,
	handleTestWebDAV,
	handleDeleteWebDAVConfig,
	handleToggleWebDAV,
} from '../api/webdav.js';
import { handleGetS3Configs, handleSaveS3Config, handleTestS3, handleDeleteS3Config, handleToggleS3 } from '../api/s3.js';
import {
	handleDeleteOneDriveConfig,
	handleGetOneDriveConfigs,
	handleOneDriveOAuthCallback,
	handleSaveOneDriveConfig,
	handleStartOneDriveOAuth,
	handleToggleOneDrive,
} from '../api/onedrive.js';
import {
	handleDeleteGoogleDriveConfig,
	handleGetGoogleDriveConfigs,
	handleGoogleDriveOAuthCallback,
	handleSaveGoogleDriveConfig,
	handleStartGoogleDriveOAuth,
	handleToggleGoogleDrive,
} from '../api/gdrive.js';
import { handleChangePassword } from '../api/password.js';
import { handleGetTime } from '../api/time.js';
import {
	handleAdminAgentTokens,
	handleAdminCreatePairing,
	handleAgentAccountItem,
	handleAgentAccounts,
	handleAgentAccountSecret,
	handleAgentBackups,
	handleAgentBatchAdd,
	handleAgentExport,
	handleAgentHotpAdvance,
	handleAgentOtp,
	handleAgentPairingExchange,
	handleMcpRequest,
} from '../api/agent/index.js';

// UI 页面生成器
import { createMainPage } from '../ui/page.js';
import { createSetupPage } from '../ui/setupPage.js';
import { createManifest, createDefaultIcon } from '../ui/manifest.js';
import { createServiceWorker } from '../ui/serviceworker.js';
import { getModuleCode } from '../ui/scripts/index.js';
import { createRuntimeManifest } from '../ui/runtimeManifest.js';
import { createQrVendorResponse } from '../ui/qrVendors.js';

// 工具函数
import { createErrorResponse } from '../utils/response.js';
import {
	verifyAuthWithDetails,
	requiresAuth,
	createUnauthorizedResponse,
	handleLogin,
	handleLogout,
	handleRefreshToken,
	checkIfSetupRequired,
	handleFirstTimeSetup,
} from '../utils/auth.js';
import { createPreflightResponse } from '../utils/security.js';
import { getLogger, sanitizeUrlForLog } from '../utils/logger.js';
import {
	handleThemeRequest,
	handleThemeAssetRequest,
	handleThemePreviewRequest,
	revokeThemePreviewOwner,
	getPublicAppearance,
	createDefaultAppearance,
} from '../api/themes.js';
import { getBuildId } from '../utils/build.js';

/**
 * 处理HTTP请求的主要函数
 * @param {Request} request - HTTP请求对象
 * @param {Object} env - 环境变量对象，包含KV存储
 * @param {Object} [ctx] - Cloudflare Workers 执行上下文
 * @returns {Response} HTTP响应
 */
export async function handleRequest(request, env, ctx) {
	const url = new URL(request.url);
	const method = request.method;
	const pathname = url.pathname;
	const logger = getLogger(env);

	try {
		if (pathname.startsWith('/vendor/')) {
			return createQrVendorResponse(request);
		}
		if (pathname.startsWith('/theme-preview/')) {
			return handleThemePreviewRequest(request, env);
		}
		if (pathname.startsWith('/theme-assets/') || pathname.startsWith('/theme-packages/')) {
			return handleThemeAssetRequest(request, env);
		}
		if (pathname === '/api/runtime-manifest' && url.searchParams.get('mode') === 'safe') {
			const buildId = getBuildId();
			if (method !== 'GET') {
				return new Response('Not found', { status: 404 });
			}
			if (!buildId || url.searchParams.get('build') !== buildId || url.searchParams.get('appearance') !== '0') {
				return createErrorResponse('应用版本已更新', '请刷新页面后重试', 409, request);
			}
			return createRuntimeManifest(request, { appearance: null, buildId, customCodes: [] });
		}
		// 时间校准接口必须在设置和认证检查前处理，确保无需访问 KV。
		if (pathname === '/api/time') {
			if (method === 'GET') {
				return handleGetTime(request);
			}
			const response = createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
			response.headers.set('Allow', 'GET');
			return response;
		}

		// 🔧 首次设置路由（不需要认证）
		if (pathname === '/setup') {
			const safeMode = isAppearanceSafeMode(request);
			// 检查是否需要首次设置
			const setupRequired = await checkIfSetupRequired(env);
			if (!setupRequired) {
				// 已完成设置，重定向到首页
				return Response.redirect(new URL(safeMode ? '/?safeMode=1' : '/', request.url).toString(), 302);
			}
			return await createSetupPage(request, getBuildId() && !safeMode ? await getPublicAppearance(env) : null);
		}

		// 🔧 首次设置 API（不需要认证）
		if (pathname === '/api/setup' && method === 'POST') {
			return await handleFirstTimeSetup(request, env);
		}

		// 检查是否需要首次设置
		const setupRequired = await checkIfSetupRequired(env);
		if (setupRequired && pathname === '/') {
			// 需要首次设置，重定向到设置页面
			return Response.redirect(new URL(isAppearanceSafeMode(request) ? '/setup?safeMode=1' : '/setup', request.url).toString(), 302);
		}

		// 🔐 检查是否需要身份验证（使用详细验证以支持自动续期）
		let authDetails = null;
		if (requiresAuth(pathname)) {
			authDetails = await verifyAuthWithDetails(request, env);

			if (!authDetails || !authDetails.valid) {
				// 检查是否未配置 KV 存储
				if (!env.SECRETS_KV) {
					return createErrorResponse('服务未配置', '服务器未配置 KV 存储。请联系管理员配置 SECRETS_KV。', 503, request);
				}

				// 检查是否未设置密码
				const storedPasswordHash = await env.SECRETS_KV.get('user_password');
				if (!storedPasswordHash) {
					return createErrorResponse('未设置密码', '请访问 /setup 进行首次设置。', 503, request);
				}

				const response = createUnauthorizedResponse(null, request);
				if (pathname === '/api/secrets' && method === 'GET') {
					response.headers.set('Cache-Control', 'no-store');
				}
				return response;
			}

			// 📊 记录认证详情（用于自动续期）
			request.authDetails = authDetails;
		}

		if (
			pathname === '/api/themes' ||
			pathname.startsWith('/api/themes/') ||
			pathname === '/api/appearance' ||
			pathname.startsWith('/api/appearance/')
		) {
			if (!getBuildId() && !['GET', 'HEAD'].includes(method)) {
				return createErrorResponse('需要构建应用', '请通过 npm run dev 或 npm run deploy 启用主题发布。', 503, request);
			}
			return handleThemeRequest(request, env, ctx);
		}
		if (pathname === '/api/runtime-manifest' && method === 'GET') {
			const buildId = getBuildId();
			if (!buildId || url.searchParams.get('build') !== buildId) {
				return createErrorResponse('应用版本已更新', '请刷新页面后重试', 409, request);
			}
			const saved = await handleThemeRequest(new Request(new URL('/api/appearance', request.url)), env);
			if (!saved.ok) {
				return saved;
			}
			const { active: appearance } = await saved.json();
			const mode = appearance?.kind === 'app' ? 'app' : 'official';
			if (url.searchParams.get('appearance') !== String(appearance.revision) || url.searchParams.get('mode') !== mode) {
				return createErrorResponse('外观已更新', '请重新加载已保存外观后重试', 409, request);
			}
			let customCodes = [];
			try {
				customCodes = (await readSettingsSnapshot(env)).customCodes;
			} catch (error) {
				logger.warn('读取自定义代码失败，使用默认页面', { errorMessage: error.message });
			}
			return createRuntimeManifest(request, { appearance, buildId, customCodes });
		}

		// 静态路由处理
		if (pathname === '/' || pathname === '') {
			const buildId = getBuildId();
			const safeMode = url.searchParams.get('safeMode') === '1' || url.searchParams.get('disableCustomCode') === '1';
			const readCustomCodes = async () => {
				try {
					return (await readSettingsSnapshot(env)).customCodes;
				} catch (error) {
					logger.warn('读取自定义代码失败，使用默认页面', { errorMessage: error.message });
					return [];
				}
			};
			// These independent inputs keep their own fallbacks. Recovery must not
			// start either read, even if saved code or appearance storage is broken.
			const [customCodes, appearance] = safeMode
				? [[], null]
				: await Promise.all([readCustomCodes(), buildId ? getPublicAppearance(env) : null]);
			return await createMainPage({
				customCodes,
				appearance,
				buildId,
				safeMode,
				lazyLoad: Boolean(buildId),
				agentStoreBound: Boolean(env.SECRETS_STORE),
			});
		}

		// PWA Manifest
		if (pathname === '/manifest.json') {
			const safeMode = url.searchParams.get('safeMode') === '1' || url.searchParams.get('disableCustomCode') === '1';
			const appearance = getBuildId() && !safeMode ? await getPublicAppearance(env) : createDefaultAppearance();
			return createManifest(request, appearance);
		}

		// Service Worker
		if (pathname === '/sw.js') {
			return createServiceWorker(env);
		}

		// PWA 图标（使用默认SVG图标）
		if (pathname === '/icon-192.png' || pathname === '/icon-512.png') {
			const size = pathname.includes('512') ? 512 : 192;
			return createDefaultIcon(size);
		}

		// 浏览器自动请求 /favicon.ico —— 复用 192 默认图标避免 404
		if (pathname === '/favicon.ico') {
			return createDefaultIcon(32);
		}

		// 懒加载模块路由（需要认证）
		if (pathname.startsWith('/modules/')) {
			const moduleName = pathname.substring(9).replace('.js', ''); // 去掉 '/modules/' 和 '.js'
			const allowedModules = ['import', 'export', 'backup', 'qrcode', 'tools', 'googleMigration', 'appearance', 'agent'];

			if (!allowedModules.includes(moduleName)) {
				return createErrorResponse('模块未找到', `不存在的模块: ${moduleName}`, 404, request);
			}
			const buildId = getBuildId();
			if (!buildId || url.searchParams.get('build') !== buildId) {
				const response = createErrorResponse('应用版本已更新', '请保留未保存内容，刷新页面后再使用此功能。', 409, request);
				response.headers.set('Cache-Control', 'no-store');
				response.headers.set('X-2FA-Build', buildId);
				return response;
			}

			try {
				const moduleCode = getModuleCode(moduleName);
				// 生产启用长缓存（wrangler.toml 顶层 [vars] 默认 ENVIRONMENT=production）。
				// 本地 hostname 兜底：即便用户跳过 `--env development` 直接跑 `wrangler dev`，
				// localhost 场景也不应拿到长缓存，防止改代码时模块仍命中旧版本
				const isLocalHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '0.0.0.0';
				const isProd = !isLocalHost && env?.ENVIRONMENT === 'production';
				return new Response(moduleCode, {
					headers: {
						'Content-Type': 'application/javascript; charset=utf-8',
						'X-2FA-Build': buildId,
						'Cache-Control': isProd ? 'public, max-age=3600' : 'no-cache, no-store, must-revalidate',
						'Access-Control-Allow-Origin': '*',
					},
				});
			} catch (error) {
				logger.error(`加载模块 ${moduleName} 失败`, { errorMessage: error.message }, error);
				return createErrorResponse('模块加载失败', error.message, 500, request);
			}
		}

		// 无状态远程 MCP Server（独立 Bearer 鉴权与严格精确同源校验）
		if (pathname === '/mcp') {
			return await handleMcpRequest(request, env);
		}

		// 登录路由
		if (pathname === '/api/login' && method === 'POST') {
			return await handleLogin(request, env);
		}

		// 退出登录路由
		if (pathname === '/api/logout' && method === 'POST') {
			const response = await handleLogout(request, env);
			if (response.ok) {
				try {
					request.authDetails = await verifyAuthWithDetails(request, env);
					await revokeThemePreviewOwner(request, env);
				} catch {
					logger.warn('退出登录后主题预览撤销暂时不可用，将在固定期限内过期');
				}
			}
			return response;
		}

		// Token 刷新路由
		if (pathname === '/api/refresh-token' && method === 'POST') {
			return await handleRefreshToken(request, env);
		}

		// API路由处理
		if (pathname.startsWith('/api/')) {
			const response = await handleApiRequest(pathname, method, request, env, ctx);

			// 🔄 自动续期：如果 Token 剩余时间 < 7天，在响应头中添加标记
			if (request.authDetails && request.authDetails.needsRefresh) {
				const newResponse = new Response(response.body, response);
				newResponse.headers.set('X-Token-Refresh-Needed', 'true');
				newResponse.headers.set('X-Token-Remaining-Days', request.authDetails.remainingDays.toFixed(2));

				logger.info('Token 即将过期，建议客户端刷新', {
					remainingDays: request.authDetails.remainingDays.toFixed(2),
				});

				return newResponse;
			}

			return response;
		}

		// OTP生成路由（支持高级参数）
		// 处理 /otp（显示使用说明）
		if (pathname === '/otp') {
			return await handleGenerateOTP('', request, env);
		}

		// 处理 /otp/{secret}（生成OTP）
		if (pathname.startsWith('/otp/')) {
			// 解码以正确处理 URL 编码的字符（如 Base32 padding '=' → '%3D'）
			let secret;
			try {
				secret = decodeURIComponent(pathname.substring(5));
			} catch {
				secret = pathname.substring(5); // 解码失败则用原值，由后续 validateBase32 报错
			}
			return await handleGenerateOTP(secret, request, env);
		}

		// 404处理
		return createErrorResponse('页面未找到', '请求的页面不存在', 404, request);
	} catch (error) {
		let safePathname = pathname;
		try {
			safePathname = new URL(sanitizeUrlForLog(request.url)).pathname;
		} catch {
			safePathname = pathname.startsWith('/otp/') ? '/otp/[REDACTED]' : pathname;
		}
		logger.error(
			'请求处理失败',
			{
				method,
				pathname: safePathname,
				errorMessage: error.message,
			},
			error,
		);
		return createErrorResponse('服务器错误', '请求处理失败，请稍后重试', 500, request);
	}
}

/**
 * 处理API请求
 * @param {string} pathname - 请求路径
 * @param {string} method - HTTP方法
 * @param {Request} request - HTTP请求对象
 * @param {Object} env - 环境变量对象
 * @param {Object} [ctx] - Cloudflare Workers 执行上下文
 * @returns {Response} HTTP响应
 */
async function handleApiRequest(pathname, method, request, env, ctx) {
	// Agent Token 管理 API（已通过管理员 requiresAuth）
	if (pathname === '/api/agent/tokens') {
		return handleAdminAgentTokens(request, env, null);
	}
	if (pathname.startsWith('/api/agent/tokens/')) {
		const tokenIdSegment = pathname.substring('/api/agent/tokens/'.length);
		if (!tokenIdSegment) {
			return createErrorResponse('无效路径', '缺少 Token ID', 400, request);
		}
		if (tokenIdSegment.includes('/')) {
			return createErrorResponse('API未找到', '请求的API端点不存在', 404, request);
		}
		return handleAdminAgentTokens(request, env, tokenIdSegment);
	}
	if (pathname === '/api/agent/pairings') {
		return handleAdminCreatePairing(request, env);
	}

	// Agent Bearer / 一次性配对兑换 API（独立鉴权，忽略 Cookie）
	if (pathname === '/api/agent/pairings/exchange') {
		return handleAgentPairingExchange(request, env);
	}
	if (pathname === '/api/agent/accounts') {
		return handleAgentAccounts(request, env);
	}
	if (pathname === '/api/agent/accounts/batch') {
		return handleAgentBatchAdd(request, env);
	}
	if (pathname.startsWith('/api/agent/accounts/')) {
		const rest = pathname.substring('/api/agent/accounts/'.length);
		if (rest.endsWith('/secret')) {
			const idPart = rest.substring(0, rest.length - '/secret'.length);
			if (!idPart || idPart.includes('/')) {
				return createErrorResponse('API未找到', '请求的API端点不存在', 404, request);
			}
			return handleAgentAccountSecret(request, env, idPart);
		}
		if (!rest || rest.includes('/')) {
			return createErrorResponse('API未找到', '请求的API端点不存在', 404, request);
		}
		return handleAgentAccountItem(request, env, rest);
	}
	if (pathname === '/api/agent/backups') {
		return handleAgentBackups(request, env);
	}
	if (pathname === '/api/agent/export') {
		return handleAgentExport(request, env);
	}
	if (pathname === '/api/agent/otp') {
		return handleAgentOtp(request, env);
	}
	if (pathname === '/api/agent/otp/hotp') {
		return handleAgentHotpAdvance(request, env);
	}

	// 密钥管理API
	if (pathname === '/api/secrets') {
		switch (method) {
			case 'GET':
				return runSecretsOperation('secrets.list', request, env, ctx);
			case 'POST':
				return runSecretsOperation('secrets.add', request, env, ctx);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}

	// 批量导入API（必须在 /api/secrets/{id} 之前匹配）
	if (pathname === '/api/secrets/batch') {
		if (method === 'POST') {
			return runSecretsOperation('secrets.batch', request, env, ctx);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// 单个密钥操作API
	if (pathname === '/api/secrets/export') {
		if (method === 'POST') {
			return handleExportSecrets(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// 回滚旧版本前显式压实HOTP sidecar（受统一API认证保护）
	if (pathname === '/api/secrets/counters/compact') {
		if (method === 'POST') {
			return runSecretsOperation('secrets.compact', request, env, ctx);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// HOTP 计数器递增API（必须在 /api/secrets/{id} 之前匹配）
	if (/^\/api\/secrets\/[^/]+\/counter$/.test(pathname)) {
		if (method === 'POST') {
			return runSecretsOperation('secrets.counter', request, env, ctx);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	if (pathname.startsWith('/api/secrets/')) {
		const secretId = pathname.substring('/api/secrets/'.length);
		if (!secretId) {
			return createErrorResponse('无效路径', '缺少密钥ID', 400, request);
		}
		if (secretId.includes('/')) {
			return createErrorResponse('API未找到', '请求的API端点不存在', 404, request);
		}

		switch (method) {
			case 'PUT':
				return runSecretsOperation('secrets.update', request, env, ctx);
			case 'DELETE':
				return runSecretsOperation('secrets.delete', request, env, ctx);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}

	// 备份管理API
	if (pathname === '/api/backup') {
		switch (method) {
			case 'POST':
				return runSecretsOperation('backup.create', request, env, ctx);
			case 'GET':
				return handleGetBackups(request, env, ctx);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}

	// 恢复备份API
	if (pathname === '/api/backup/restore') {
		if (method === 'POST') {
			return runSecretsOperation('backup.restore', request, env, ctx);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// 导出备份API
	if (pathname.startsWith('/api/backup/export/')) {
		if (method === 'GET') {
			const backupKey = pathname.replace('/api/backup/export/', '');
			return handleExportBackup(request, env, backupKey);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// 修改密码 API
	if (pathname === '/api/change-password') {
		if (method === 'POST') {
			return handleChangePassword(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// 系统设置 API
	if (pathname === '/api/settings') {
		switch (method) {
			case 'GET':
				return runSecretsOperation('settings.get', request, env, ctx);
			case 'POST':
				return runSecretsOperation('settings.save', request, env, ctx);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}

	// WebDAV 配置 API
	if (pathname === '/api/webdav/config') {
		switch (method) {
			case 'GET':
				return handleGetWebDAVConfigs(request, env);
			case 'POST':
				return handleSaveWebDAVConfig(request, env);
			case 'DELETE':
				return handleDeleteWebDAVConfig(request, env);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}
	if (pathname === '/api/webdav/test') {
		if (method === 'POST') {
			return handleTestWebDAV(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}
	if (pathname === '/api/webdav/toggle') {
		if (method === 'POST') {
			return handleToggleWebDAV(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// S3 配置 API
	if (pathname === '/api/s3/config') {
		switch (method) {
			case 'GET':
				return handleGetS3Configs(request, env);
			case 'POST':
				return handleSaveS3Config(request, env);
			case 'DELETE':
				return handleDeleteS3Config(request, env);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}
	if (pathname === '/api/s3/test') {
		if (method === 'POST') {
			return handleTestS3(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}
	if (pathname === '/api/s3/toggle') {
		if (method === 'POST') {
			return handleToggleS3(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// OneDrive 配置 API
	if (pathname === '/api/onedrive/config') {
		switch (method) {
			case 'GET':
				return handleGetOneDriveConfigs(request, env);
			case 'POST':
				return handleSaveOneDriveConfig(request, env);
			case 'DELETE':
				return handleDeleteOneDriveConfig(request, env);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}
	if (pathname === '/api/onedrive/toggle') {
		if (method === 'POST') {
			return handleToggleOneDrive(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}
	if (pathname === '/api/onedrive/oauth/start') {
		if (method === 'POST') {
			return handleStartOneDriveOAuth(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}
	if (pathname === '/api/onedrive/oauth/callback') {
		if (method === 'GET') {
			return handleOneDriveOAuthCallback(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// Google Drive 配置 API
	if (pathname === '/api/gdrive/config') {
		switch (method) {
			case 'GET':
				return handleGetGoogleDriveConfigs(request, env);
			case 'POST':
				return handleSaveGoogleDriveConfig(request, env);
			case 'DELETE':
				return handleDeleteGoogleDriveConfig(request, env);
			default:
				return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
		}
	}
	if (pathname === '/api/gdrive/toggle') {
		if (method === 'POST') {
			return handleToggleGoogleDrive(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}
	if (pathname === '/api/gdrive/oauth/start') {
		if (method === 'POST') {
			return handleStartGoogleDriveOAuth(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}
	if (pathname === '/api/gdrive/oauth/callback') {
		if (method === 'GET') {
			return handleGoogleDriveOAuthCallback(request, env);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// Favicon 代理 API（不需要认证，公开访问）
	if (pathname.startsWith('/api/favicon/')) {
		if (method === 'GET') {
			const domain = pathname.replace('/api/favicon/', '');
			return handleFaviconProxy(request, env, domain);
		}
		return createErrorResponse('方法不允许', `不支持的HTTP方法: ${method}`, 405, request);
	}

	// 未知API路径
	return createErrorResponse('API未找到', '请求的API端点不存在', 404, request);
}

/**
 * 处理CORS预检请求
 * @param {Request} request - HTTP请求对象
 * @returns {Response|null} CORS响应或 null
 */
export function handleCORS(request) {
	return createPreflightResponse(request);
}
