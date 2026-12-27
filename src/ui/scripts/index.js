/**
 * JavaScript脚本模块集成
 * 支持核心模块和懒加载模块分离
 */

import { getI18nCode } from './i18n.js';
import { getSharedTransferMessageLocalizerCode } from './transferMessages.js';
import { getStateCode } from './state.js';
import { getTimeCode } from './time.js';
import { getAuthCode } from './auth.js';
import { getOTPCode } from './otp.js';
import { getUICode, getHostFlowsCode } from './ui.js';
import { getSearchCode } from './search.js';
import { getExportCode } from './export.js';
import { getQRCodeCode } from './qrcode.js';
import { getImportCode } from './import/index.js';
import { getBackupCode } from './backup.js';
import { getToolsCode } from './tools.js';
import { getSettingsCode } from './settings.js';
import { getGoogleMigrationCode } from './googleMigration.js';
import { getCoreCode } from './core.js';
import { getServiceAggregationCode } from './serviceAggregation.js';
import { getUtilsCode } from './utils.js';
import { getModalDismissalCode } from './modalDismissal.js';
import { getPWACode } from './pwa.js';
import { getModuleLoaderCode } from './moduleLoader.js';
import { getVersionCheckCode } from './versionCheck.js';
import { getBrowserExtensionCode } from './browserExtension.js';
import { getHiddenSecretsCode } from './hiddenSecrets.js';
import { getAppearanceClientCode } from '../appearance.js';
import { getAppearanceRuntimeCode } from './appearanceRuntime.js';
import { getAppearanceEditorCode } from './appearanceEditor.js';
import { getOfficialAccountViewCode } from './officialAccountView.js';
import { getThemeRuntimeCode } from './themeRuntime.js';
import { getAppThemeHostCode } from './appThemeHost.js';
import { getAppThemePreviewCode } from './appThemePreview.js';
import { getAppThemeIntegrationCode } from './appThemeIntegration.js';
import { getAgentBridgeCode } from './agentBridge.js';
import { getAgentAdminCode } from './agentAdmin.js';

export { getI18nCode };

/**
 * 获取核心JavaScript代码（首次加载必需）
 * 包含：国际化、状态管理、时间校准、认证、OTP、UI、搜索、核心逻辑、PWA、模块加载器
 * @returns {string} 核心JavaScript代码
 */
export function getCoreScripts() {
	return `${getAppearanceClientCode()}${getI18nCode()}${getSharedTransferMessageLocalizerCode()}${getUtilsCode()}${getModalDismissalCode()}${getStateCode()}${getTimeCode()}${getAuthCode()}${getOTPCode()}${getUICode()}${getSearchCode()}${getSettingsCode()}${getBrowserExtensionCode()}${getCoreCode()}${getHiddenSecretsCode()}${getServiceAggregationCode()}${getAppearanceRuntimeCode()}${getPWACode()}${getModuleLoaderCode()}${getVersionCheckCode()}${getHostFlowsCode()}${getThemeRuntimeCode()}${getOfficialAccountViewCode()}${getAgentBridgeCode()}${getAppThemeHostCode()}${getAppThemeIntegrationCode()}`;
}

/**
 * 获取完整的JavaScript代码（传统模式，不分割）
 * i18n与Utils必须在最前面，因为其他模块需要使用它们的通用函数
 * @returns {string} 完整的JavaScript代码
 */
export function getScripts() {
	// QRCode must come before GoogleMigration, GoogleMigration must come before Export
	// because Export calls showExportToGoogleModal from GoogleMigration
	return `${getAppearanceClientCode()}${getI18nCode()}${getSharedTransferMessageLocalizerCode()}${getUtilsCode()}${getModalDismissalCode()}${getStateCode()}${getTimeCode()}${getAuthCode()}${getOTPCode()}${getUICode()}${getSearchCode()}${getSettingsCode()}${getBrowserExtensionCode()}${getQRCodeCode()}${getGoogleMigrationCode()}${getExportCode()}${getImportCode()}${getBackupCode()}${getToolsCode()}${getCoreCode()}${getHiddenSecretsCode()}${getServiceAggregationCode()}${getAppearanceRuntimeCode()}${getAppThemePreviewCode()}${getAppearanceEditorCode()}${getPWACode()}${getVersionCheckCode()}${getHostFlowsCode()}${getThemeRuntimeCode()}${getOfficialAccountViewCode()}${getAgentBridgeCode()}${getAgentAdminCode()}${getAppThemeHostCode()}${getAppThemeIntegrationCode()}`;
}

/**
 * 获取单个模块的代码（用于懒加载）
 * @param {string} moduleName - 模块名称
 * @returns {string} 模块JavaScript代码
 */
export function getModuleCode(moduleName) {
	const modules = {
		import: getImportCode,
		export: getExportCode,
		backup: getBackupCode,
		qrcode: getQRCodeCode,
		tools: getToolsCode,
		googleMigration: getGoogleMigrationCode,
		appearance: () => getAppThemePreviewCode() + getAppearanceEditorCode(),
		agent: getAgentAdminCode,
	};

	const moduleGetter = modules[moduleName];
	if (!moduleGetter) {
		throw new Error(`未知的模块: ${moduleName}`);
	}

	return moduleGetter();
}
