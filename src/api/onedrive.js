import { getPublicAppearance } from './themes.js';
import { isAppearanceSafeMode } from '../ui/publicAppearance.js';
import { getRequestLanguage } from '../utils/i18n.js';
/**
 * OneDrive configuration and OAuth API endpoints.
 */

import {
	buildOneDriveAuthorizeUrl,
	completeOneDriveAuthorization,
	exchangeOneDriveCode,
	fetchOneDriveProfile,
	getOneDriveConfigs,
	getOneDriveStatus,
	isOneDriveOAuthConfigured,
	saveOneDriveSingleConfig,
	testOneDriveConnectionById,
	deleteOneDriveSingleConfig,
} from '../utils/onedrive.js';
import {
	createOAuthPopupResponse,
	createOAuthState,
	consumeOAuthState,
	extractOAuthStatePreview,
	getOAuthRedirectBase,
} from '../utils/oauth.js';
import { getLogger } from '../utils/logger.js';
import {
	checkRateLimit,
	scopedRateLimitKey,
	getClientIdentifier,
	createRateLimitResponse,
	RATE_LIMIT_PRESETS,
} from '../utils/rateLimit.js';
import { createJsonResponse, createErrorResponse } from '../utils/response.js';
import { validateRequest, cloudDriveConfigSchema, destinationIdSchema, toggleDestinationSchema } from '../utils/validation.js';

const MAX_ALLOWED = 5;

export async function handleGetOneDriveConfigs(request, env) {
	const logger = getLogger(env);

	try {
		const configs = await getOneDriveConfigs(env);
		const destinations = await Promise.all(
			configs.map(async (config) => {
				const status = await getOneDriveStatus(env, config.id);
				return {
					id: config.id,
					name: config.name,
					enabled: config.enabled,
					authorized: !!config.authorized,
					config: {
						folderPath: config.folderPath || '/2FA-Backups',
					},
					account: {
						displayName: config.accountDisplayName || '',
						email: config.accountEmail || '',
					},
					status: {
						lastSuccess: status.lastSuccess || null,
						lastError: status.lastError || null,
					},
					createdAt: config.createdAt,
				};
			}),
		);

		return createJsonResponse(
			{
				destinations,
				count: destinations.length,
				maxAllowed: MAX_ALLOWED,
				oauthConfigured: isOneDriveOAuthConfigured(env),
			},
			200,
			request,
		);
	} catch (error) {
		logger.error('获取 OneDrive 配置失败', { error: error.message }, error);
		return createErrorResponse('获取配置失败', error.message, 500, request);
	}
}

export async function handleSaveOneDriveConfig(request, env) {
	const logger = getLogger(env);

	try {
		const rateLimitResponse = await checkSensitiveRateLimit(request, env);
		if (rateLimitResponse) {
			return rateLimitResponse;
		}

		const body = await validateRequest(cloudDriveConfigSchema)(request);
		if (body instanceof Response) {
			return body;
		}

		if (!body.id) {
			const existing = await getOneDriveConfigs(env);
			if (existing.length >= MAX_ALLOWED) {
				return createErrorResponse('保存配置失败', `最多只允许配置 ${MAX_ALLOWED} 个 OneDrive 目标`, 400, request);
			}
		}

		const result = await saveOneDriveSingleConfig(env, body);
		if (!result.success) {
			return createErrorResponse('保存配置失败', result.error, 400, request);
		}

		return createJsonResponse(
			{
				success: true,
				message: 'OneDrive 配置已保存',
				id: result.id,
				encrypted: result.encrypted,
				warning: result.warning,
			},
			200,
			request,
		);
	} catch (error) {
		logger.error('保存 OneDrive 配置失败', { error: error.message }, error);
		return createErrorResponse('保存配置失败', error.message, 500, request);
	}
}

export async function handleDeleteOneDriveConfig(request, env) {
	const logger = getLogger(env);

	try {
		const rateLimitResponse = await checkSensitiveRateLimit(request, env);
		if (rateLimitResponse) {
			return rateLimitResponse;
		}

		const url = new URL(request.url);
		const id = url.searchParams.get('id');
		if (!id) {
			return createErrorResponse('请求验证失败', '缺少目标 ID', 400, request);
		}

		const result = await deleteOneDriveSingleConfig(env, id);
		if (!result.success) {
			return createErrorResponse('删除配置失败', result.error, 404, request);
		}

		return createJsonResponse(
			{
				success: true,
				message: 'OneDrive 配置已删除',
			},
			200,
			request,
		);
	} catch (error) {
		logger.error('删除 OneDrive 配置失败', { error: error.message }, error);
		return createErrorResponse('删除配置失败', error.message, 500, request);
	}
}

export async function handleToggleOneDrive(request, env) {
	const logger = getLogger(env);

	try {
		const rateLimitResponse = await checkSensitiveRateLimit(request, env);
		if (rateLimitResponse) {
			return rateLimitResponse;
		}

		const body = await validateRequest(toggleDestinationSchema)(request);
		if (body instanceof Response) {
			return body;
		}

		const configs = await getOneDriveConfigs(env);
		const existing = configs.find((config) => config.id === body.id);
		if (!existing) {
			return createErrorResponse('操作失败', '未找到指定的 OneDrive 目标', 404, request);
		}

		if (body.enabled && !existing.authorized) {
			return createErrorResponse('操作失败', '请先完成 OneDrive 授权再启用同步', 400, request);
		}

		const result = await saveOneDriveSingleConfig(env, { id: body.id, enabled: body.enabled });
		if (!result.success) {
			return createErrorResponse('操作失败', result.error, 404, request);
		}

		return createJsonResponse(
			{
				success: true,
				message: body.enabled ? '已启用' : '已禁用',
			},
			200,
			request,
		);
	} catch (error) {
		logger.error('切换 OneDrive 状态失败', { error: error.message }, error);
		return createErrorResponse('操作失败', error.message, 500, request);
	}
}

export async function handleStartOneDriveOAuth(request, env) {
	const logger = getLogger(env);

	try {
		const rateLimitResponse = await checkSensitiveRateLimit(request, env);
		if (rateLimitResponse) {
			return rateLimitResponse;
		}

		const body = await validateRequest(destinationIdSchema)(request);
		if (body instanceof Response) {
			return body;
		}

		if (!isOneDriveOAuthConfigured(env)) {
			return createErrorResponse('授权启动失败', '服务端未配置 OneDrive OAuth 凭据', 500, request);
		}

		const configs = await getOneDriveConfigs(env);
		const existing = configs.find((config) => config.id === body.id);
		if (!existing) {
			return createErrorResponse('授权启动失败', '未找到指定的 OneDrive 目标', 404, request);
		}

		const redirectUri = `${getOAuthRedirectBase(request, env)}/api/onedrive/oauth/callback`;
		const callbackOrigin = new URL(redirectUri).origin;
		const state = await createOAuthState(env, {
			provider: 'onedrive',
			configId: body.id,
			appOrigin: new URL(request.url).origin,
			language: getRequestLanguage(request),
		});
		const authorizeUrl = buildOneDriveAuthorizeUrl(env, { redirectUri, state });

		return createJsonResponse(
			{
				success: true,
				authorizeUrl,
				callbackOrigin,
			},
			200,
			request,
		);
	} catch (error) {
		logger.error('启动 OneDrive OAuth 失败', { error: error.message }, error);
		return createErrorResponse('授权启动失败', error.message, 500, request);
	}
}

export async function handleOneDriveOAuthCallback(request, env) {
	if (env?.SECRETS_KV && request) {
		const clientIP = getClientIdentifier(request);
		const rateLimitInfo = await checkRateLimit(scopedRateLimitKey('onedrive-oauth-callback', clientIP), env, RATE_LIMIT_PRESETS.sensitive);
		if (!rateLimitInfo.allowed) {
			return createRateLimitResponse(rateLimitInfo, request);
		}
	}

	const renderResult = async (payload) =>
		createOAuthPopupResponse(request, payload, isAppearanceSafeMode(request) ? null : await getPublicAppearance(env));
	const logger = getLogger(env);
	const url = new URL(request.url);
	const state = url.searchParams.get('state');
	const statePreview = await extractOAuthStatePreview(env, state, 'onedrive');
	let oauthState = null;
	let configId = statePreview?.configId || null;

	try {
		oauthState = await consumeOAuthState(env, state, 'onedrive');
		configId = oauthState.configId;
		const errorCode = url.searchParams.get('error');
		const errorDescription = url.searchParams.get('error_description');

		if (errorCode) {
			return renderResult({
				success: false,
				provider: 'onedrive',
				id: configId,
				appOrigin: oauthState.appOrigin,
				language: oauthState.language,
				message: errorDescription || errorCode,
			});
		}

		const code = url.searchParams.get('code');
		if (!code) {
			throw new Error('缺少 OneDrive 授权 code');
		}

		const configs = await getOneDriveConfigs(env);
		const existing = configs.find((config) => config.id === configId);
		if (!existing) {
			throw new Error('对应的 OneDrive 目标不存在');
		}

		const redirectUri = `${getOAuthRedirectBase(request, env)}/api/onedrive/oauth/callback`;
		const tokenData = await exchangeOneDriveCode(env, { code, redirectUri });
		const profile = await fetchOneDriveProfile(tokenData.accessToken);
		const result = await completeOneDriveAuthorization(env, { id: configId, tokenData, profile });
		const testResult = await testOneDriveConnectionById(env, configId);
		const messageParts = [testResult.message, result.warning].filter(Boolean);

		if (!testResult.success) {
			return renderResult({
				success: true,
				severity: 'warning',
				provider: 'onedrive',
				id: configId,
				appOrigin: oauthState.appOrigin,
				language: oauthState.language,
				message: messageParts.join(' '),
				messageParts,
			});
		}

		return renderResult({
			success: true,
			severity: 'success',
			provider: 'onedrive',
			id: configId,
			appOrigin: oauthState.appOrigin,
			language: oauthState.language,
			message: messageParts.join(' '),
			messageParts,
		});
	} catch (error) {
		logger.error('处理 OneDrive OAuth 回调失败', { error: error.message }, error);
		return renderResult({
			success: false,
			provider: 'onedrive',
			id: configId || undefined,
			appOrigin: oauthState?.appOrigin || statePreview?.appOrigin,
			language: oauthState?.language || statePreview?.language,
			message: error.message || 'OneDrive 授权失败',
		});
	}
}

async function checkSensitiveRateLimit(request, env) {
	const clientIP = getClientIdentifier(request, 'ip');
	const rateLimitInfo = await checkRateLimit(scopedRateLimitKey('onedrive', clientIP), env, RATE_LIMIT_PRESETS.sensitive);
	if (!rateLimitInfo.allowed) {
		return createRateLimitResponse(rateLimitInfo, request);
	}
	return null;
}
