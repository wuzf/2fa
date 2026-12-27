/**
 * 2FA OTP Generator - Cloudflare Worker
 * 重构后的主入口文件
 *
 * 功能模块：
 * - router/handler.js - 路由处理
 * - api/secrets/ - 密钥管理API（模块化：shared/crud/batch/backup/restore/otp）
 * - otp/generator.js - OTP生成
 * - ui/page.js - 页面渲染
 * - utils/ - 工具函数
 *
 * 🔒 安全特性：所有2FA密钥使用 AES-GCM 256位加密存储
 * 📊 监控特性：结构化日志、错误追踪、性能监控
 */

import { handleRequest, handleCORS } from './router/handler.js';
import { cleanupAgentRuntimeState, cleanupHOTPCounterStates, readSecretsSnapshot } from './storage/secrets-store.js';
import { runThemeAutoUpdate } from './api/themes.js';
import { getLogger, createRequestLogger, PerformanceTimer, sanitizeUrlForLog } from './utils/logger.js';
import { getMonitoring, ErrorSeverity } from './utils/monitoring.js';
import { pushToAllWebDAV } from './utils/webdav.js';
import { pushToAllS3 } from './utils/s3.js';
import { pushToAllOneDrive } from './utils/onedrive.js';
import { pushToAllGoogleDrive } from './utils/gdrive.js';
import { deleteBackupRecord, listAllBackupKeys, putBackupRecord } from './utils/backup-index.js';
import { resolveConfiguredBackupFormat, sanitizeMaxBackups } from './utils/backup.js';
import { createBackupEntry, isValidBackupKey, parseBackupTimeFromKey } from './utils/backup-format.js';
import { generateDataHash, getPendingDataHash, isPendingDataHashFresh, saveDataHash } from './utils/data-hash.js';

export { generateDataHash, saveDataHash } from './utils/data-hash.js';
// Durable Object class bound as SECRETS_STORE in wrangler.toml.
export { SecretsStore } from './storage/secrets-store.js';

/**
 * 检查数据是否发生变化
 * @param {Object} env - 环境变量对象
 * @param {Array} currentSecrets - 当前密钥数据
 * @returns {Promise<boolean>} 数据是否发生变化
 */
async function _hasDataChanged(env, currentSecrets) {
	const logger = getLogger(env);

	try {
		// 计算当前数据的哈希值（使用 SHA-256）
		const currentHash = await generateDataHash(currentSecrets, env);

		// 获取上次备份时的数据哈希值
		const lastHash = await env.SECRETS_KV.get('last_backup_hash');

		logger.info('数据变化检测开始', {
			currentHashPreview: currentHash.substring(0, 16) + '...',
			lastHashPreview: lastHash ? lastHash.substring(0, 16) + '...' : 'null',
			currentSecretCount: currentSecrets.length,
		});

		// 如果没有上次的哈希值，说明是第一次备份，应该执行备份
		if (!lastHash) {
			logger.info('首次备份检测', {
				reason: '没有找到上次备份的哈希值',
			});
			return true;
		}

		// 比较哈希值
		const hasChanged = currentHash !== lastHash;

		logger.info('哈希值比较完成', {
			hasChanged,
			currentHash: currentHash.substring(0, 16) + '...',
			lastHash: lastHash.substring(0, 16) + '...',
		});

		// 如果数据没有变化，但密钥数量不同，也认为有变化
		if (!hasChanged && currentSecrets.length > 0) {
			// 获取最新备份的密钥数量进行比较
			try {
				const list = await env.SECRETS_KV.list();
				const backupKeys = list.keys.filter((key) => isValidBackupKey(key.name));
				if (backupKeys.length > 0) {
					backupKeys.sort((a, b) => b.name.localeCompare(a.name));
					const latestBackup = backupKeys[0];
					const latestBackupCount = Number.parseInt(latestBackup.metadata?.count, 10);

					if (Number.isInteger(latestBackupCount) && latestBackupCount !== currentSecrets.length) {
						logger.info('密钥数量发生变化', {
							currentCount: currentSecrets.length,
							lastBackupCount: latestBackupCount,
							difference: currentSecrets.length - latestBackupCount,
						});
						return true;
					} else if (Number.isInteger(latestBackupCount)) {
						logger.debug('密钥数量未变化', {
							currentCount: currentSecrets.length,
							lastBackupCount: latestBackupCount,
						});
					}
				}
			} catch (error) {
				logger.warn('检查密钥数量变化失败', {}, error);
			}
		}

		const finalResult = hasChanged;
		logger.info('数据变化检测完成', {
			result: finalResult ? '需要备份' : '跳过备份',
			hasChanged,
			secretCount: currentSecrets.length,
		});

		return finalResult;
	} catch (error) {
		logger.error('检查数据变化失败', {}, error);
		// 如果检查失败，默认认为数据已变化，执行备份
		return true;
	}
}

/**
 * 清理旧备份文件（根据用户设置保留备份数量，默认100个）
 * @param {Object} env - 环境变量对象
 */
async function cleanupOldBackups(env) {
	const logger = getLogger(env);

	// 读取用户配置的 maxBackups
	let maxBackups = 100;
	try {
		const raw = await env.SECRETS_KV.get('settings');
		if (raw) {
			const settings = JSON.parse(raw);
			if (settings.maxBackups !== undefined) {
				maxBackups = sanitizeMaxBackups(settings.maxBackups);
			}
		}
	} catch {
		// 读取失败使用默认值
	}

	// 0 表示不限制
	if (maxBackups === 0) {
		logger.debug('备份数量不限制（maxBackups=0），跳过清理');
		return;
	}

	try {
		const backupKeys = (await listAllBackupKeys(env)).sort((a, b) => b.name.localeCompare(a.name));

		logger.info('检查备份文件', {
			totalBackups: backupKeys.length,
		});

		if (backupKeys.length <= maxBackups) {
			logger.debug('备份文件数量正常', {
				current: backupKeys.length,
				max: maxBackups,
			});
			return;
		}

		// 按文件名排序（文件名包含日期，最新的在前）
		backupKeys.sort((a, b) => b.name.localeCompare(a.name));

		// 保留最新的备份，删除其余的
		const keysToKeep = backupKeys.slice(0, maxBackups);
		const keysToDelete = backupKeys.slice(maxBackups);

		logger.info('开始清理旧备份', {
			toKeep: keysToKeep.length,
			toDelete: keysToDelete.length,
		});

		for (const key of keysToDelete) {
			const deleteResult = await deleteBackupRecord(env, key.name, key.metadata);
			if (!deleteResult?.success) {
				logger.warn('删除旧备份失败', {
					backupKey: key.name,
					deletedBackup: deleteResult?.deletedBackup === true,
					deletedIndex: deleteResult?.deletedIndex === true,
				});
				continue;
			}

			logger.debug('删除旧备份', {
				backupKey: key.name,
			});
		}

		logger.info('清理旧备份完成', {
			deleted: keysToDelete.length,
			remaining: keysToKeep.length,
		});
	} catch (error) {
		logger.error('清理旧备份失败', {}, error);
	}
}

async function hasCommittedBackupSince(env, updatedAt) {
	if (typeof updatedAt !== 'string' || !updatedAt) {
		return false;
	}

	const updatedAtMs = Date.parse(updatedAt);
	if (!Number.isFinite(updatedAtMs)) {
		return false;
	}

	try {
		const backupKeys = await listAllBackupKeys(env);
		if (backupKeys.length === 0) {
			return false;
		}

		const latestBackup = backupKeys[backupKeys.length - 1];
		const skippedInvalidCount = Number.parseInt(latestBackup.metadata?.skippedInvalidCount, 10) || 0;
		const latestBackupCreatedAt = latestBackup.metadata?.created || parseBackupTimeFromKey(latestBackup.name);
		const latestBackupCreatedAtMs = Date.parse(latestBackupCreatedAt);
		return Number.isFinite(latestBackupCreatedAtMs) && latestBackupCreatedAtMs >= updatedAtMs && skippedInvalidCount === 0;
	} catch (error) {
		getLogger(env).warn('检查待完成备份是否已落盘失败', { errorMessage: error.message }, error);
		return false;
	}
}

/**
 * Cloudflare Worker 主入口点
 * @param {Request} request - HTTP请求对象
 * @param {Object} env - 环境变量对象，包含KV存储等
 * @param {Object} ctx - 执行上下文
 * @returns {Response} HTTP响应
 */
export default {
	async fetch(request, env, ctx) {
		// 初始化日志和监控
		const logger = getLogger(env);
		const requestLogger = createRequestLogger(logger);
		const monitoring = getMonitoring(env);

		// 初始化监控系统（仅首次）
		if (!monitoring._initialized) {
			await monitoring.initialize().catch((err) => {
				logger.warn('Failed to initialize monitoring', {}, err);
			});
			monitoring._initialized = true;
		}

		// 开始请求追踪（全路径脱敏，避免查询词或 /otp/<secret> 落盘或外发）
		const safeUrl = sanitizeUrlForLog(request.url);
		let safePathname = '/';
		try {
			safePathname = new URL(safeUrl).pathname;
		} catch {
			safePathname = '/';
		}
		const timer = requestLogger.logRequest(request, env);
		const traceId = monitoring.getPerformanceMonitor().startTrace(`${request.method} ${safePathname}`, {
			method: request.method,
			url: safeUrl,
			userAgent: request.headers.get('user-agent'),
			cf: request.cf,
		});

		try {
			// 处理CORS预检请求
			const corsResponse = handleCORS(request);
			if (corsResponse) {
				monitoring.getPerformanceMonitor().endTrace(traceId, {
					type: 'cors-preflight',
					status: corsResponse.status,
				});
				return corsResponse;
			}

			// 处理实际请求
			const response = await handleRequest(request, env, ctx);

			// 记录响应
			requestLogger.logResponse(timer, response);
			monitoring.getPerformanceMonitor().endTrace(traceId, {
				status: response.status,
				success: response.status < 400,
			});

			return response;
		} catch (error) {
			// 捕获并记录错误（使用已脱敏 URL）
			logger.error(
				'Request handling failed',
				{
					method: request.method,
					url: safeUrl,
					traceId,
				},
				error,
			);

			// 发送到错误监控
			const errorInfo = monitoring.getErrorMonitor().captureError(
				error,
				{
					method: request.method,
					url: safeUrl,
					traceId,
					userAgent: request.headers.get('user-agent'),
				},
				ErrorSeverity.ERROR,
			);

			// 记录失败的追踪
			requestLogger.logResponse(timer, null, error);
			monitoring.getPerformanceMonitor().endTrace(traceId, {
				success: false,
				errorId: errorInfo.errorId,
			});

			// 返回错误响应（对 /api/agent/* 与 /mcp 显式补齐 Cache-Control: no-store）
			const isSensitiveAgentPath = (() => {
				try {
					const p = new URL(request.url).pathname;
					return p === '/mcp' || p === '/api/agent' || p.startsWith('/api/agent/');
				} catch {
					return false;
				}
			})();
			return new Response(
				JSON.stringify({
					error: '服务器错误',
					message: '请求处理失败，请稍后重试',
					errorId: errorInfo.errorId,
					timestamp: new Date().toISOString(),
				}),
				{
					status: 500,
					headers: {
						'Content-Type': 'application/json',
						'X-Error-Id': errorInfo.errorId,
						...(isSensitiveAgentPath ? { 'Cache-Control': 'no-store' } : {}),
					},
				},
			);
		}
	},

	/**
	 * 定时任务处理函数
	 * 定时自动备份密钥（仅在数据发生变化时执行）
	 * @param {Object} event - 定时事件对象
	 * @param {Object} env - 环境变量对象
	 * @param {Object} ctx - 执行上下文
	 */
	async scheduled(event, env, ctx) {
		const logger = getLogger(env);
		const timer = new PerformanceTimer('ScheduledBackup', logger);

		// 早于任何 KV 读取捕获时间戳：此时刻之前 stage 的 pending hash 必然对应"不晚于我们即将备份的数据"，
		// 传给 saveDataHash 以便清理分片导入等场景下残留的 pending。
		const backupStartedAt = Date.now();

		// Independent of the backup below, which may end early when nothing changed.
		ctx.waitUntil(
			cleanupHOTPCounterStates(env)
				.then((deleted) => {
					if (deleted) {
						logger.info('已清理不再使用的HOTP计数器记录', { deleted });
					}
				})
				.catch((error) => logger.warn('清理HOTP计数器记录失败', { errorMessage: error.message }, error)),
		);
		ctx.waitUntil(
			cleanupAgentRuntimeState(env)
				.then((deleted) => {
					if (deleted) {
						logger.info('已清理过期的 Agent 运行时记录', { deleted });
					}
				})
				.catch((error) => logger.warn('清理 Agent 运行时记录失败', { errorMessage: error.message }, error)),
		);
		ctx.waitUntil(
			runThemeAutoUpdate(env)
				.then((result) => {
					if (result?.results?.length) {
						logger.info('主题自动更新完成', { results: result.results.map(({ id, to, status, reason }) => ({ id, to, status, reason })) });
					}
				})
				.catch((error) => logger.warn('主题自动更新失败', { errorMessage: error.message }, error)),
		);

		try {
			logger.info('定时备份任务开始', {
				scheduledTime: new Date().toISOString(),
				cron: event.cron || 'manual',
			});

			// 获取所有密钥
			const secrets = await readSecretsSnapshot(env);
			logger.info('获取密钥完成', {
				secretCount: secrets ? secrets.length : 0,
			});

			// 输出前几个密钥的详细信息用于调试
			if (secrets && secrets.length > 0) {
				const sampleSecrets = secrets.slice(0, 3).map((s) => ({
					id: s.id,
					name: s.name,
					account: s.account,
					type: s.type,
					hasUpdatedAt: !!s.updatedAt,
				}));
				logger.debug('密钥样本信息', { sampleSecrets });
			}

			if (!secrets || secrets.length === 0) {
				logger.info('没有密钥需要备份，任务结束');
				return;
			}

			// 强制检查数据变化（增强调试）
			logger.info('开始数据变化检测');
			timer.checkpoint('检测开始');

			const currentHash = await generateDataHash(secrets, env);
			const [lastHash, pendingHashEntry] = await Promise.all([env.SECRETS_KV.get('last_backup_hash'), getPendingDataHash(env)]);
			const hasFreshPendingHash = isPendingDataHashFresh(pendingHashEntry) && pendingHashEntry.hash === currentHash;
			const pendingHashHasCommittedBackup = hasFreshPendingHash ? await hasCommittedBackupSince(env, pendingHashEntry.updatedAt) : false;

			logger.info('详细数据变化检测', {
				currentHashPreview: currentHash.substring(0, 16) + '...',
				lastHashPreview: lastHash ? lastHash.substring(0, 16) + '...' : 'null',
				pendingHashPreview: pendingHashEntry?.hash ? pendingHashEntry.hash.substring(0, 16) + '...' : 'null',
				pendingHashHasCommittedBackup,
				secretCount: secrets.length,
			});

			const dataChangedState = !lastHash || currentHash !== lastHash;

			// 如果哈希值不存在或不匹配，强制执行备份
			const dataChanged = !lastHash || currentHash !== lastHash;
			logger.info('数据变化检测结果', {
				changed: dataChangedState,
				reason: !lastHash ? '首次备份' : dataChanged ? '数据已变化' : '数据未变化',
			});

			if (!dataChanged || pendingHashHasCommittedBackup) {
				logger.info('数据未变化，跳过备份', {
					tip: pendingHashHasCommittedBackup
						? '检测到已有同一批数据的备份记录，跳过本次定时补偿'
						: '如果修改了密钥但未触发备份，请检查 saveDataHash 调用',
				});
				timer.end({ skipped: true });
				return;
			}

			if (hasFreshPendingHash) {
				logger.info('发现待完成备份哈希，但尚未确认已有备份落盘，继续执行定时备份兜底');
			}

			logger.info('检测到数据变化，开始创建备份');
			timer.checkpoint('开始备份');
			const backupFormat = await resolveConfiguredBackupFormat(env, logger);
			const backupEntry = await createBackupEntry(secrets, env, {
				format: backupFormat,
				reason: 'scheduled',
				strict: false,
			});
			const { backupKey, backupContent, encrypted: isEncrypted, format: storedFormat, count: storedCount, metadata } = backupEntry;

			if (isEncrypted) {
				logger.info('备份数据已加密', {
					backupKey,
					encrypted: true,
					format: storedFormat,
				});
			} else {
				logger.warn('备份数据以明文保存', {
					backupKey,
					reason: '未配置 ENCRYPTION_KEY',
					format: storedFormat,
				});
			}
			if (backupEntry.skippedInvalidCount > 0) {
				logger.warn('自动备份已跳过无效密钥', {
					backupKey,
					skippedInvalidCount: backupEntry.skippedInvalidCount,
				});
			}

			// 存储备份到KV
			await putBackupRecord(env, backupKey, backupContent, metadata);
			timer.checkpoint('备份已保存');

			// WebDAV 自动推送（使用 waitUntil 确保 Worker 不会在推送完成前退出）
			ctx.waitUntil(pushToAllWebDAV(backupKey, backupContent, env));

			// S3 自动推送
			ctx.waitUntil(pushToAllS3(backupKey, backupContent, env));

			// OneDrive 自动推送
			ctx.waitUntil(pushToAllOneDrive(backupKey, backupContent, env));

			// Google Drive 自动推送
			ctx.waitUntil(pushToAllGoogleDrive(backupKey, backupContent, env));

			logger.info('自动备份完成', {
				backupKey,
				secretCount: storedCount,
				encrypted: isEncrypted,
				format: storedFormat,
			});

			// 保存当前数据的哈希值
			logger.debug('更新数据哈希值');
			await saveDataHash(env, secrets, {
				reason: 'scheduled',
				skippedInvalidCount: backupEntry.skippedInvalidCount,
				backupStartedAt,
			});
			timer.checkpoint('哈希已更新');

			// 清理旧备份（根据用户设置保留数量）
			logger.debug('清理旧备份文件');
			await cleanupOldBackups(env);
			timer.checkpoint('清理完成');

			const duration = timer.end({
				success: true,
				backupKey,
				secretCount: storedCount,
			});

			logger.info('定时备份任务执行完成', {
				duration,
				backupKey,
			});
		} catch (error) {
			logger.error(
				'定时备份任务执行失败',
				{
					duration: timer.getDuration(),
				},
				error,
			);
			timer.end({ success: false, error: error.message });
		}
	},
};
