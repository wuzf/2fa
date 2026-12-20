/**
 * 导出模块 - UI 交互
 * 包含模态框显示/隐藏等 UI 相关功能
 */

/**
 * 获取导出 UI 代码
 * @returns {string} JavaScript 代码
 */
export function getExportUICode() {
	return `
    // ========== 导出 UI 模块 ==========

    // 导出所有密钥 - 显示格式选择
    function exportAllSecrets() {
      if (secrets.length === 0) {
        showCenterToast('❌', t('transferNoExport'));
        return;
      }
      showExportFormatModal();
    }

    // 显示导出格式选择模态框
    function showExportFormatModal() {
      showModal('exportFormatModal', () => {
        const exportCount = document.getElementById('exportCount');
        exportCount.textContent = secrets.length;
        const encryptToggle = document.getElementById('exportEncryptToggle');
        if (encryptToggle) encryptToggle.checked = false;
        if (typeof syncExportSecurityNote === 'function') syncExportSecurityNote();
      });
    }

    // 隐藏导出格式选择模态框
    function hideExportFormatModal() {
      hideModal('exportFormatModal');
    }

    // 显示二级格式选择模态框
    let currentSubFormatId = null;
    function showSubFormatModal(multiFormatId, refreshOnly = false) {
      currentSubFormatId = multiFormatId;
      const config = getSubFormatConfigs()[multiFormatId];
      if (!config) {
        console.error('未找到格式配置:', multiFormatId);
        return;
      }

      const modal = document.getElementById('subFormatModal');
      const title = document.getElementById('subFormatTitle');
      const optionsContainer = document.getElementById('subFormatOptions') || document.getElementById('subFormatList');

      title.textContent = config.title;
      optionsContainer.innerHTML = '';

      config.options.forEach(opt => {
        const optionDiv = document.createElement('button');
        optionDiv.type = 'button';
        optionDiv.className = 'format-option';
        optionDiv.onclick = () => selectSubFormat(opt.id);
        optionDiv.innerHTML =
          '<div class="format-icon">' + opt.icon + '</div>' +
          '<div class="format-info">' +
          '  <div class="format-name">' + opt.name + ' <span class="format-ext">' + opt.ext + '</span></div>' +
          '  <div class="format-desc">' + opt.desc + '</div>' +
          '  <div class="format-compat">' + escapeHTML(t('transferCompat')) + opt.compat + '</div>' +
          '</div>';
        optionsContainer.appendChild(optionDiv);
      });

      if (!refreshOnly) showModal('subFormatModal');
    }

    function refreshExportTranslations() {
      if (typeof syncExportSecurityNote === 'function') syncExportSecurityNote();
      if (currentSubFormatId && document.getElementById('subFormatModal')?.classList.contains('show')) {
        showSubFormatModal(currentSubFormatId, true);
      }
    }

    // 隐藏二级格式选择模态框
    function hideSubFormatModal() {
      hideModal('subFormatModal');
    }

    // 选择二级格式
    function selectSubFormat(formatId) {
      hideSubFormatModal();
      hideExportFormatModal();
      selectExportFormat(formatId);
    }

    // 显示 FreeOTP 导出模态框
    function showFreeOTPExportModal() {
      showModal('freeotpExportModal', () => {
        const passwordInput = document.getElementById('freeotpExportPassword');
        if (passwordInput) {
          passwordInput.value = '';
          passwordInput.focus();
        }
      });
    }

    // 隐藏 FreeOTP 导出模态框
    function hideFreeOTPExportModal() {
      hideModal('freeotpExportModal');
    }

    // 显示 TOTP Authenticator 导出模态框
    function showTOTPAuthExportModal() {
      showModal('totpAuthExportModal', () => {
        const passwordInput = document.getElementById('totpAuthExportPassword');
        if (passwordInput) {
          passwordInput.value = '';
          passwordInput.focus();
        }
      });
    }

    // 隐藏 TOTP Authenticator 导出模态框
    function hideTOTPAuthExportModal() {
      hideModal('totpAuthExportModal');
    }

    // 显示导出成功提示
    function showExportSuccess(count, format) {
      showCenterToast('✅', t('transferExported', { count, format }));
    }
`;
}
