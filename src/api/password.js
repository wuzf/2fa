/**
 * 修改密码 API 处理模块
 */

import { createJsonResponse, createErrorResponse } from '../utils/response.js';
import {
	checkRateLimit,
	scopedRateLimitKey,
	createRateLimitResponse,
	getClientIdentifier,
	RATE_LIMIT_PRESETS,
} from '../utils/rateLimit.js';
import { getLogger } from '../utils/logger.js';
import { validatePasswordStrength, verifyPassword, hashPassword, sha256Hex } from '../utils/auth.js';
import { invokeAgentStoreOperation } from '../storage/secrets-store.js';
import { ValidationError, AuthenticationError, ConfigurationError, ErrorFactory, errorToResponse, logError } from '../utils/errors.js';

// KV 存储键
const KV_USER_PASSWORD_KEY = 'user_password';

/**
 * 处理修改密码请求
 * @param {Request} request - HTTP 请求对象
 * @param {Object} env - 环境变量对象
 * @returns {Promise<Response>} 响应
 */
export async function handleChangePassword(request, env) {
	const logger = getLogger(env);

	try {
		// 速率限制
		const clientIP = getClientIdentifier(request, 'ip');
		const rateLimitInfo = await checkRateLimit(scopedRateLimitKey('password', clientIP), env, RATE_LIMIT_PRESETS.sensitive);

		if (!rateLimitInfo.allowed) {
			logger.warn('修改密码速率限制超出', {
				clientIP,
				limit: rateLimitInfo.limit,
				resetAt: rateLimitInfo.resetAt,
			});
			return createRateLimitResponse(rateLimitInfo, request);
		}

		let body;
		try {
			body = await request.json();
		} catch (error) {
			if (error?.name === 'SyntaxError') {
				throw new ValidationError('无效的 JSON 格式');
			}
			throw error;
		}
		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			throw new ValidationError('请求体必须是 JSON 对象');
		}

		const { currentPassword, newPassword, confirmPassword } = body;
		const revokeAgentTokens = Object.prototype.hasOwnProperty.call(body, 'revokeAgentTokens')
			? body.revokeAgentTokens
			: Boolean(env.SECRETS_STORE);

		if (typeof revokeAgentTokens !== 'boolean') {
			throw new ValidationError('revokeAgentTokens 必须是布尔值', { field: 'revokeAgentTokens' });
		}

		// 参数验证
		if (
			typeof currentPassword !== 'string' ||
			typeof newPassword !== 'string' ||
			typeof confirmPassword !== 'string' ||
			!currentPassword ||
			!newPassword ||
			!confirmPassword
		) {
			throw new ValidationError('请提供当前密码、新密码和确认密码', {
				missing: [
					(typeof currentPassword !== 'string' || !currentPassword) && 'currentPassword',
					(typeof newPassword !== 'string' || !newPassword) && 'newPassword',
					(typeof confirmPassword !== 'string' || !confirmPassword) && 'confirmPassword',
				].filter(Boolean),
			});
		}

		// 验证新密码一致
		if (newPassword !== confirmPassword) {
			throw new ValidationError('两次输入的新密码不一致', {
				issue: 'password_mismatch',
			});
		}

		// 检查 KV 存储
		if (!env.SECRETS_KV) {
			throw new ConfigurationError('服务器未配置 KV 存储', {
				missingConfig: 'SECRETS_KV',
			});
		}

		// 获取当前密码哈希
		const storedPasswordHash = await env.SECRETS_KV.get(KV_USER_PASSWORD_KEY);
		if (!storedPasswordHash) {
			throw new ConfigurationError('未设置密码，请先完成首次设置', {
				setupRequired: true,
			});
		}

		// 验证当前密码
		const isValid = await verifyPassword(currentPassword, storedPasswordHash);
		if (!isValid) {
			throw ErrorFactory.passwordIncorrect({
				operation: 'change_password',
			});
		}

		// 验证新密码强度
		const validation = validatePasswordStrength(newPassword);
		if (!validation.valid) {
			throw ErrorFactory.passwordWeak(validation.message, {
				operation: 'change_password',
			});
		}

		// 加密新密码
		const newPasswordHash = await hashPassword(newPassword);

		// 若要求同时吊销 Agent Token，必须绑定 SECRETS_STORE（失败关闭，防止改密后旧 Token 存活）
		if (revokeAgentTokens && !env.SECRETS_STORE) {
			return createErrorResponse('存储服务暂时不可用', '未配置 SECRETS_STORE Durable Object，无法吊销 Agent Token', 503, request);
		}

		let currentPasswordDigest = null;
		let newPasswordDigest = null;
		if (env.SECRETS_STORE) {
			currentPasswordDigest = await sha256Hex(storedPasswordHash);
			newPasswordDigest = await sha256Hex(newPasswordHash);
			// 阶段 A：在 DO 内建立改密冻结栅栏（并在 revokeAgentTokens=true 时持久化清空意图并执行清空）
			const beginResult = await invokeAgentStoreOperation(env, 'agent.admin.beginPasswordChange', {
				currentPasswordDigest,
				newPasswordDigest,
				revokeAgentTokens,
			});
			if (!beginResult.ok) {
				return createErrorResponse(
					beginResult.code || '存储服务暂时不可用',
					beginResult.message || '无法准备主密码变更，请稍后重试',
					beginResult.status || 503,
					request,
				);
			}
		}

		// 阶段 B：更新 KV 中的主密码哈希
		try {
			await env.SECRETS_KV.put(KV_USER_PASSWORD_KEY, newPasswordHash);
		} catch (kvError) {
			if (env.SECRETS_STORE && newPasswordDigest) {
				await invokeAgentStoreOperation(env, 'agent.admin.abortPasswordChange', { newPasswordDigest }).catch(() => {});
			}
			throw kvError;
		}

		// 阶段 C：向 DO 提交新密码代次（即使该步异常，新密码首个管理员请求也会按 pending 自动提交不锁死）
		if (env.SECRETS_STORE && newPasswordDigest) {
			await invokeAgentStoreOperation(env, 'agent.admin.commitPasswordChange', { newPasswordDigest }).catch((commitError) => {
				logger.warn('改密后提交 DO 管理员代次暂未完成，将在新会话首次访问时自动提交', {
					errorMessage: commitError?.message,
				});
			});
		}

		logger.info('密码修改成功', {
			changedAt: new Date().toISOString(),
			revokedAgentTokens: revokeAgentTokens,
		});

		return createJsonResponse(
			{
				success: true,
				revokedAgentTokens: revokeAgentTokens,
				agentTokensPreserved: !revokeAgentTokens,
				message: revokeAgentTokens ? '密码修改成功并已吊销所有 Agent Token，请重新登录' : '密码修改成功，请重新登录',
			},
			200,
			request,
		);
	} catch (error) {
		if (error instanceof ValidationError || error instanceof AuthenticationError || error instanceof ConfigurationError) {
			logError(error, logger, { operation: 'change_password' });
			return errorToResponse(error, request);
		}

		logger.error(
			'修改密码失败',
			{
				errorMessage: error.message,
			},
			error,
		);
		return createErrorResponse('修改密码失败', '处理修改密码请求时发生错误', 500, request);
	}
}
