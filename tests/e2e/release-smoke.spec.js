import { chromium, expect, test } from '@playwright/test';
import { Miniflare } from 'miniflare';
import QRCode from 'qrcode';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Real built Worker (dist/worker.js) running in Miniflare with real SQLite
// Durable Object SecretsStore, real KV, real encryption, and real Chromium.
// Catches integration, lazy-module, queue, and UI regressions before release.
const WORKER_PATH = resolve(process.cwd(), 'dist', 'worker.js');
const ENCRYPTION_KEY = Buffer.alloc(32, 0x42).toString('base64');
const ADMIN_PASSWORD = 'ReleaseSmoke#2026!';
const EXPORT_PASSWORD = 'ExportSmoke#2026!';

const SEEDS = {
	totp: 'JBSWY3DPEHPK3PXP',
	hotp: 'GEZDGNBVGY3TQOJQ',
	steam: 'MFRGGZDFMZTWQ2LK',
	qrUpload: 'KRSXG5CTMVRXEZLU',
	qrPaste: 'NBSWY3DPEB3W64TM',
	batchA: 'ONXW2ZJAMRQXIYJ2',
	batchB: 'ORSXG5A3GEZDGNA=',
};

const ALL_EXPECTED_SERVICES = ['SmokeTOTP', 'SmokeHOTP', 'SmokeSteam', 'QRUpload', 'QRPaste', 'BatchAlpha', 'BatchBeta'];

function chromeExecutable() {
	return [
		'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		'/usr/bin/google-chrome',
		'/usr/bin/google-chrome-stable',
	].find((candidate) => existsSync(candidate));
}

async function launchSmokeBrowser() {
	const executablePath = chromeExecutable();
	if (executablePath) {
		try {
			return await chromium.launch({ headless: true, executablePath });
		} catch {
			// Fall back to Playwright's bundled Chromium if system Chrome cannot start.
		}
	}
	return chromium.launch({ headless: true });
}

async function openFabAction(page, i18nKey) {
	await page.locator('#mainActionBtn').click();
	await expect(page.locator('#actionSubmenu')).toHaveClass(/show/);
	await page.locator(`#actionSubmenu [data-i18n="${i18nKey}"]`).click();
}

async function waitForModalVisible(page, selector) {
	const modal = page.locator(selector);
	await expect(modal).toBeVisible();
	await expect(modal).toHaveClass(/show/);
	return modal;
}

async function waitForModalHidden(page, selector) {
	await expect(page.locator(selector)).toBeHidden();
}

function cardByService(page, serviceName) {
	return page.locator('.secret-card', {
		has: page.locator('[data-part="service"]', { hasText: serviceName }),
	});
}

async function openCardMenuAction(page, serviceName, action) {
	const card = cardByService(page, serviceName);
	await card.locator('[data-account-action="menu"]').click();
	await card.locator(`[data-account-action="${action}"]`).click();
}

async function readDownloadText(download) {
	const filePath = await download.path();
	if (!filePath) {
		throw new Error('Download path unavailable');
	}
	return readFile(filePath, 'utf8');
}

async function decodeRenderedQRImage(page, imgSelector) {
	await expect(page.locator(imgSelector)).toBeVisible();
	return page.evaluate(async (selector) => {
		const img = document.querySelector(selector);
		if (!img) {
			throw new Error(`QR image not found: ${selector}`);
		}
		if (!img.complete) {
			await new Promise((resolveLoad, rejectLoad) => {
				img.addEventListener('load', resolveLoad, { once: true });
				img.addEventListener('error', () => rejectLoad(new Error(`QR image failed to load: ${selector}`)), { once: true });
			});
		}
		if (!img.naturalWidth || !img.naturalHeight) {
			throw new Error(`QR image has zero dimensions: ${selector}`);
		}
		if (typeof window.ensureJsQR === 'function') {
			await window.ensureJsQR();
		}
		const pad = 16;
		const canvas = document.createElement('canvas');
		canvas.width = img.naturalWidth + pad * 2;
		canvas.height = img.naturalHeight + pad * 2;
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(img, pad, pad);
		const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
		const decoded = window.jsQR(imageData.data, imageData.width, imageData.height);
		if (!decoded || !decoded.data) {
			throw new Error(`Failed to decode QR image: ${selector}`);
		}
		return decoded.data;
	}, imgSelector);
}

async function startWorkerRuntime() {
	if (!existsSync(WORKER_PATH)) {
		throw new Error(`Built worker not found at ${WORKER_PATH}. Run "npm run build" before running release smoke tests.`);
	}
	const mf = new Miniflare({
		modules: [{ type: 'ESModule', path: WORKER_PATH }],
		compatibilityDate: '2024-01-13',
		durableObjects: { SECRETS_STORE: { className: 'SecretsStore', useSQLite: true } },
		kvNamespaces: ['SECRETS_KV'],
		bindings: {
			ENCRYPTION_KEY,
			ENVIRONMENT: 'production',
			LOG_LEVEL: 'ERROR',
			SW_VERSION: 'release-smoke',
		},
		host: '127.0.0.1',
		port: 0,
	});
	const baseUrl = (await mf.ready).toString().replace(/\/$/, '');
	return { mf, baseUrl };
}

test('release smoke: full end-to-end user flows on built Worker in real Chromium', async () => {
	let mf = null;
	let browser = null;
	let context = null;
	let testError = null;
	const cleanupErrors = [];

	const pageErrors = [];
	const serverErrors = [];
	const consoleErrors = [];
	const sameOriginRequestFailures = [];
	const blockedExternalUrls = new Set();
	let allowExpectedCameraError = false;
	let allowExpectedDecryptError = false;
	let expectedDecryptErrorCount = 0;

	try {
		const runtime = await startWorkerRuntime();
		mf = runtime.mf;
		const { baseUrl } = runtime;

		browser = await launchSmokeBrowser();
		context = await browser.newContext({
			locale: 'zh-CN',
			acceptDownloads: true,
			permissions: ['clipboard-read', 'clipboard-write'],
		});

		// Force downloadFile() to use the standard <a download> fallback instead of the
		// native Save File Picker dialog, which headless Chromium cannot dismiss.
		await context.addInitScript(() => {
			try {
				delete window.showSaveFilePicker;
			} catch {
				// Non-configurable in some Chromium builds; shadow with undefined below.
			}
			if (window.showSaveFilePicker) {
				Object.defineProperty(window, 'showSaveFilePicker', {
					value: undefined,
					configurable: true,
					writable: true,
				});
			}
		});

		// Keep smoke tests deterministic and offline-safe: never touch external hosts.
		await context.route('**/*', (route) => {
			const url = route.request().url();
			if (url.startsWith(baseUrl) || url.startsWith('data:') || url.startsWith('blob:')) {
				return route.continue();
			}
			blockedExternalUrls.add(url);
			return route.abort();
		});

		const page = await context.newPage();
		page.setDefaultTimeout(15_000);
		page.setDefaultNavigationTimeout(20_000);
		page.on('pageerror', (error) => {
			pageErrors.push(error.message || String(error));
		});
		page.on('requestfailed', (request) => {
			const url = request.url();
			if (url.startsWith(baseUrl)) {
				sameOriginRequestFailures.push(`${request.method()} ${url} (${request.failure()?.errorText || 'unknown'})`);
			}
		});
		page.on('console', (msg) => {
			if (msg.type() === 'error') {
				const text = msg.text();
				const locationUrl = msg.location()?.url || '';
				// Ignore Chromium's network or SW-fallback 404 error ONLY for external URLs explicitly aborted by context.route above.
				// After the Service Worker claims the page (e.g. following Step 8 reload), aborted cross-origin fetches like the
				// GitHub update check are caught by serviceworker.js and turned into a synthetic 404 response.
				if (
					blockedExternalUrls.has(locationUrl) &&
					(text === 'Failed to load resource: net::ERR_FAILED' ||
						text === 'Failed to load resource: the server responded with a status of 404 (Not Found)')
				) {
					return;
				}
				// Ignore expected headless camera-unavailable logs while opening #qrScanModal in Step 3.
				if (
					allowExpectedCameraError &&
					(text.startsWith('启动摄像头失败:') || text.startsWith('错误详情:')) &&
					/(NotFoundError|NotAllowedError|NotReadableError|AbortError)/.test(text)
				) {
					return;
				}
				// Ignore the intentional wrong-password decrypt check in Step 6.
				if (allowExpectedDecryptError && text.includes('OperationError') && text.includes('decryptEncryptedAppExport')) {
					expectedDecryptErrorCount += 1;
					return;
				}
				consoleErrors.push(text);
			}
		});
		page.on('response', (response) => {
			if (response.url().startsWith(baseUrl) && response.status() >= 500) {
				serverErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
			}
		});

		await test.step('1. First-time setup, logout, and re-login', async () => {
			await page.goto(baseUrl + '/');
			await page.waitForURL('**/setup');
			await page.locator('#password').fill(ADMIN_PASSWORD);
			await page.locator('#confirmPassword').fill(ADMIN_PASSWORD);
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/setup') && res.status() === 200),
				page.locator('#setupForm button[type="submit"]').click(),
			]);
			await page.waitForURL((url) => url.pathname === '/');
			await expect(page.locator('#emptyState')).toBeVisible();

			// Logout via Settings -> Security, then log back in
			await openFabAction(page, 'fabSettings');
			await waitForModalVisible(page, '#settingsModal');
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/logout') && res.status() === 200),
				page.locator('#settingsModal [data-i18n="logoutBtn"]').click(),
			]);
			await waitForModalVisible(page, '#loginModal');
			await page.locator('#loginToken').fill(ADMIN_PASSWORD);
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/login') && res.status() === 200),
				page.locator('#loginForm button[type="submit"]').click(),
			]);
			await waitForModalHidden(page, '#loginModal');
			await expect(page.locator('#emptyState')).toBeVisible();
		});

		await test.step('2. Manual CRUD: TOTP, HOTP (+counter), Steam Guard, edit', async () => {
			// 2a. Add TOTP
			await openFabAction(page, 'fabAddSecret');
			await waitForModalVisible(page, '#secretModal');
			await page.locator('#secretName').fill('SmokeTOTP');
			await page.locator('#secretService').fill('totp@example.test');
			await page.locator('#secretKey').fill(SEEDS.totp);
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/secrets') && res.request().method() === 'POST' && res.status() === 201),
				page.locator('#submitBtn').click(),
			]);
			await waitForModalHidden(page, '#secretModal');
			await expect(cardByService(page, 'SmokeTOTP')).toBeVisible();
			await expect(cardByService(page, 'SmokeTOTP').locator('[data-part="code"]')).toHaveText(/^\d{6}$/);

			// 2b. Add HOTP
			await openFabAction(page, 'fabAddSecret');
			await waitForModalVisible(page, '#secretModal');
			await page.locator('#secretName').fill('SmokeHOTP');
			await page.locator('#secretService').fill('hotp@example.test');
			await page.locator('#secretKey').fill(SEEDS.hotp);
			await page.locator('#showAdvanced').check();
			await page.locator('#secretType').selectOption('HOTP');
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/secrets') && res.request().method() === 'POST' && res.status() === 201),
				page.locator('#submitBtn').click(),
			]);
			await waitForModalHidden(page, '#secretModal');
			const hotpCard = cardByService(page, 'SmokeHOTP');
			await expect(hotpCard).toBeVisible();
			const hotpCodeLocator = hotpCard.locator('[data-part="code"]');
			await expect(hotpCodeLocator).toHaveText(/^\d{6}$/);
			const initialHotpCode = (await hotpCodeLocator.textContent()).trim();
			await expect(hotpCard.locator('[data-part="counter"]')).toContainText('0');

			// Click HOTP code to copy and advance counter 0 -> 1, producing a new OTP value
			await Promise.all([
				page.waitForResponse((res) => res.url().includes('/counter') && res.request().method() === 'POST' && res.status() === 200),
				hotpCard.locator('[data-account-action="copy"]').click(),
			]);
			await expect(hotpCard.locator('[data-part="counter"]')).toContainText('1');
			await expect(hotpCodeLocator).toHaveText(/^\d{6}$/);
			await expect(hotpCodeLocator).not.toHaveText(initialHotpCode);

			// 2c. Add Steam Guard (5-character alphanumeric)
			await openFabAction(page, 'fabAddSecret');
			await waitForModalVisible(page, '#secretModal');
			await page.locator('#secretName').fill('SmokeSteam');
			await page.locator('#secretService').fill('gamer@steam.test');
			await page.locator('#secretKey').fill(SEEDS.steam);
			await page.locator('#showAdvanced').check();
			await page.locator('#secretType').selectOption('STEAM');
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/secrets') && res.request().method() === 'POST' && res.status() === 201),
				page.locator('#submitBtn').click(),
			]);
			await waitForModalHidden(page, '#secretModal');
			await expect(cardByService(page, 'SmokeSteam').locator('[data-part="code"]')).toHaveText(/^[23456789BCDFGHJKMNPQRTVWXY]{5}$/);

			// 2d. Edit TOTP account
			await openCardMenuAction(page, 'SmokeTOTP', 'edit');
			await waitForModalVisible(page, '#secretModal');
			await page.locator('#secretService').fill('totp-edited@example.test');
			await Promise.all([
				page.waitForResponse((res) => res.url().includes('/api/secrets/') && res.request().method() === 'PUT' && res.status() === 200),
				page.locator('#submitBtn').click(),
			]);
			await waitForModalHidden(page, '#secretModal');
			await expect(cardByService(page, 'SmokeTOTP').locator('[data-part="account-name"]')).toHaveText('totp-edited@example.test');
		});

		await test.step('3. QR upload and clipboard paste direct save (Issue #25)', async () => {
			allowExpectedCameraError = true;
			try {
				const qrUploadPng = await QRCode.toBuffer(`otpauth://totp/QRUpload:upload@example.test?issuer=QRUpload&secret=${SEEDS.qrUpload}`, {
					width: 320,
					margin: 4,
				});
				await openFabAction(page, 'fabScanQR');
				await waitForModalVisible(page, '#qrScanModal');
				await Promise.all([
					page.waitForResponse((res) => res.url().endsWith('/api/secrets') && res.request().method() === 'POST' && res.status() === 201),
					page.locator('#qrImageInput').setInputFiles({
						name: 'smoke-qr-upload.png',
						mimeType: 'image/png',
						buffer: qrUploadPng,
					}),
				]);
				await waitForModalHidden(page, '#qrScanModal');
				await expect(cardByService(page, 'QRUpload')).toBeVisible();
				await expect(cardByService(page, 'QRUpload').locator('[data-part="code"]')).toHaveText(/^\d{6}$/);

				// 3b. Paste QR screenshot via Ctrl+V paste event inside scanner modal
				const qrPastePng = await QRCode.toBuffer(`otpauth://totp/QRPaste:paste@example.test?issuer=QRPaste&secret=${SEEDS.qrPaste}`, {
					width: 320,
					margin: 4,
				});
				await openFabAction(page, 'fabScanQR');
				await waitForModalVisible(page, '#qrScanModal');
				const pasteResponsePromise = page.waitForResponse(
					(res) => res.url().endsWith('/api/secrets') && res.request().method() === 'POST' && res.status() === 201,
				);
				await page.evaluate((bytes) => {
					const dt = new window.DataTransfer();
					dt.items.add(new window.File([new Uint8Array(bytes)], 'pasted-qr.png', { type: 'image/png' }));
					const event = new window.ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
					document.dispatchEvent(event);
				}, Array.from(qrPastePng));
				await pasteResponsePromise;
				await waitForModalHidden(page, '#qrScanModal');
				await expect(cardByService(page, 'QRPaste')).toBeVisible();
				await expect(cardByService(page, 'QRPaste').locator('[data-part="code"]')).toHaveText(/^\d{6}$/);
			} finally {
				allowExpectedCameraError = false;
			}
		});

		await test.step('4. Show account QR code modal and verify decoded otpauth payload', async () => {
			await openCardMenuAction(page, 'QRUpload', 'qr');
			await waitForModalVisible(page, '#qrModal');
			const decodedAccountQr = await decodeRenderedQRImage(page, '#qrModal .qr-code-container img.qr-code');
			expect(decodedAccountQr).toMatch(/^otpauth:\/\/totp\//);
			expect(decodedAccountQr).toContain('QRUpload');
			expect(decodedAccountQr).toContain(`secret=${SEEDS.qrUpload}`);
			await page.locator('#qrModal .close-btn').click();
			await waitForModalHidden(page, '#qrModal');
		});

		await test.step('5. Batch import via Import modal', async () => {
			await openFabAction(page, 'fabImport');
			await waitForModalVisible(page, '#importModal');
			await page
				.locator('#importText')
				.fill(
					[
						`otpauth://totp/BatchAlpha:alpha@example.test?issuer=BatchAlpha&secret=${SEEDS.batchA}`,
						`otpauth://hotp/BatchBeta:beta@example.test?issuer=BatchBeta&secret=${SEEDS.batchB}&counter=3`,
					].join('\n'),
				);
			await expect(page.locator('#executeImportBtn')).toBeEnabled();
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/secrets/batch') && res.status() === 200),
				page.locator('#executeImportBtn').click(),
			]);
			await waitForModalHidden(page, '#importModal');
			await expect(cardByService(page, 'BatchAlpha')).toBeVisible();
			await expect(cardByService(page, 'BatchBeta')).toBeVisible();
			await expect(page.locator('.secret-card')).toHaveCount(ALL_EXPECTED_SERVICES.length);
		});

		await test.step('6. Export plaintext & encrypted JSON + encrypted import round-trip', async () => {
			await openFabAction(page, 'fabExport');
			await waitForModalVisible(page, '#exportFormatModal');
			const [plainDownload] = await Promise.all([
				page.waitForEvent('download'),
				page.locator('#exportFormatModal button.format-card[onclick="selectExportFormat(\'json\')"]').click(),
			]);
			const plainJson = JSON.parse(await readDownloadText(plainDownload));
			expect(plainJson.secrets).toHaveLength(ALL_EXPECTED_SERVICES.length);
			expect(plainJson.secrets.map((s) => s.name)).toEqual(expect.arrayContaining(ALL_EXPECTED_SERVICES));
			expect(plainJson.secrets.some((s) => s.name === 'SmokeSteam' && s.type === 'STEAM' && s.digits === 5)).toBe(true);

			// Encrypted JSON export
			await openFabAction(page, 'fabExport');
			await waitForModalVisible(page, '#exportFormatModal');
			await page.locator('#exportEncryptToggle').check();
			await page.locator('#exportFormatModal button.format-card[onclick="selectExportFormat(\'json\')"]').click();
			await waitForModalVisible(page, '#encryptedExportModal');
			await page.locator('#encryptedExportPassword').fill(EXPORT_PASSWORD);
			await page.locator('#encryptedExportConfirmPassword').fill(EXPORT_PASSWORD);
			const [encryptedDownload] = await Promise.all([page.waitForEvent('download'), page.locator('#encryptedExportSubmitBtn').click()]);
			const encryptedText = await readDownloadText(encryptedDownload);
			expect(encryptedText).not.toContain(SEEDS.totp);
			const envelope = JSON.parse(encryptedText);
			expect(envelope).toMatchObject({ format: '2fa-encrypted-export', encrypted: true, count: ALL_EXPECTED_SERVICES.length });

			// Decrypt encrypted export inside Import modal (wrong password blocked, right password previews all 7)
			await openFabAction(page, 'fabImport');
			await waitForModalVisible(page, '#importModal');
			await page.locator('#importText').fill(encryptedText);
			await expect(page.locator('#encryptedJsonPassword')).toBeVisible();
			await expect(page.locator('#executeImportBtn')).toBeDisabled();
			await page.locator('#encryptedJsonPassword').fill('WrongPassword!');
			const decryptBtn = page.locator('#importPreviewList button[onclick*="decryptAndPreviewEncryptedJson"]');
			allowExpectedDecryptError = true;
			try {
				await decryptBtn.click();
				await expect(decryptBtn).toBeEnabled();
				await expect.poll(() => expectedDecryptErrorCount).toBe(1);
			} finally {
				allowExpectedDecryptError = false;
			}
			await expect(page.locator('#centerToast .toast-message')).not.toBeEmpty();
			await expect(page.locator('#importPreviewList')).not.toContainText('SmokeTOTP');
			await expect(page.locator('#executeImportBtn')).toBeDisabled();

			await page.locator('#encryptedJsonPassword').fill(EXPORT_PASSWORD);
			await decryptBtn.click();
			await expect(page.locator('#executeImportBtn')).toBeEnabled();
			for (const serviceName of ALL_EXPECTED_SERVICES) {
				await expect(page.locator('#importPreviewList')).toContainText(serviceName);
			}
			await page.locator('#importModal .close-btn').click();
			// Unsaved-changes guard should ask for confirmation before discarding decrypted preview.
			await waitForModalVisible(page, '#confirmDialogModal');
			await page.locator('#confirmDialogConfirm').click();
			await waitForModalHidden(page, '#confirmDialogModal');
			await waitForModalHidden(page, '#importModal');
		});

		await test.step('7. Google Authenticator migration export (STEAM excluded, QR decoded)', async () => {
			await openFabAction(page, 'fabExport');
			await waitForModalVisible(page, '#exportFormatModal');
			await page.locator('#exportFormatModal button.format-card[onclick="selectExportFormat(\'google\')"]').click();
			await waitForModalVisible(page, '#exportToGoogleModal');
			const steamRow = page.locator('#exportToGoogleModal .export-secret-item', { hasText: 'SmokeSteam' });
			await expect(steamRow.locator('input[type="checkbox"]')).toBeDisabled();
			await expect(steamRow.locator('input[type="checkbox"]')).not.toBeChecked();
			await page.locator('#exportToGoogleModal button[onclick="generateExportQRCodes()"]').click();
			await waitForModalVisible(page, '#exportQRCodeModal');
			const decodedMigrationQr = await decodeRenderedQRImage(page, '#exportQRCodeModal img');
			expect(decodedMigrationQr).toMatch(/^otpauth-migration:\/\/offline\?data=/);
			await page.locator('#exportQRCodeModal .close-btn').click();
			await waitForModalHidden(page, '#exportQRCodeModal');
		});

		await test.step('8. Create manual backup, delete BatchBeta, then preview and restore BatchBeta back', async () => {
			// 8a. Create manual backup BEFORE deleting BatchBeta so restore genuinely restores deleted state.
			const initialBackupListPromise = page.waitForResponse(
				(res) => res.url().includes('/api/backup?') && res.request().method() === 'GET' && res.status() === 200,
			);
			await openFabAction(page, 'fabBackup');
			await waitForModalVisible(page, '#restoreModal');
			await initialBackupListPromise;

			const [createBackupResponse] = await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/backup') && res.request().method() === 'POST' && res.status() === 200),
				page.waitForResponse((res) => res.url().includes('/api/backup?') && res.request().method() === 'GET' && res.status() === 200),
				page.locator('#createBackupBtn').click(),
			]);
			const createdBackup = await createBackupResponse.json();
			expect(createdBackup.backupKey).toBeTruthy();
			expect(createdBackup.count).toBe(ALL_EXPECTED_SERVICES.length);
			await expect(page.locator('#backupSelect')).toBeEnabled();
			await page.locator('#restoreModal .close-btn').click();
			await waitForModalHidden(page, '#restoreModal');

			// 8b. Delete BatchBeta and verify it is gone.
			await openCardMenuAction(page, 'BatchBeta', 'delete');
			await waitForModalVisible(page, '#confirmDialogModal');
			await Promise.all([
				page.waitForResponse((res) => res.url().includes('/api/secrets/') && res.request().method() === 'DELETE' && res.status() === 200),
				page.locator('#confirmDialogConfirm').click(),
			]);
			await waitForModalHidden(page, '#confirmDialogModal');
			await expect(cardByService(page, 'BatchBeta')).toHaveCount(0);
			await expect(page.locator('.secret-card')).toHaveCount(ALL_EXPECTED_SERVICES.length - 1);

			// 8c. Reopen backup modal, select the exact pre-delete backup by data-backup-key, preview, and restore.
			const reloadBackupListPromise = page.waitForResponse(
				(res) => res.url().includes('/api/backup?') && res.request().method() === 'GET' && res.status() === 200,
			);
			await openFabAction(page, 'fabBackup');
			await waitForModalVisible(page, '#restoreModal');
			await reloadBackupListPromise;
			await expect(page.locator('#backupSelect')).toBeEnabled();

			const targetOption = page.locator(`#backupSelect option[data-backup-key="${createdBackup.backupKey}"]`);
			await expect(targetOption).toHaveCount(1);
			const targetOptionValue = await targetOption.getAttribute('value');
			expect(targetOptionValue).toBeTruthy();

			const [previewResponse] = await Promise.all([
				page.waitForResponse(
					(res) =>
						res.url().endsWith('/api/backup/restore') &&
						res.request().method() === 'POST' &&
						res.status() === 200 &&
						res.request().postDataJSON()?.preview === true,
				),
				page.locator('#backupSelect').selectOption(targetOptionValue),
			]);
			expect(previewResponse.request().postDataJSON()?.backupKey).toBe(createdBackup.backupKey);
			await expect(page.locator('#backupPreviewContent')).toContainText('BatchBeta');
			await expect(page.locator('#confirmRestoreBtn')).toBeEnabled();

			await page.locator('#confirmRestoreBtn').click();
			await waitForModalVisible(page, '#confirmDialogModal');
			// confirmRestore() schedules location.reload() ~1s after a successful restore.
			const restoreReloadPromise = page.waitForEvent('load');
			const [restoreResponse] = await Promise.all([
				page.waitForResponse(
					(res) =>
						res.url().endsWith('/api/backup/restore') &&
						res.request().method() === 'POST' &&
						res.status() === 200 &&
						res.request().postDataJSON()?.preview !== true,
				),
				page.locator('#confirmDialogConfirm').click(),
			]);
			expect(restoreResponse.request().postDataJSON()?.backupKey).toBe(createdBackup.backupKey);

			const postRestoreSecretsPromise = page.waitForResponse(
				(res) => res.url().endsWith('/api/secrets') && res.request().method() === 'GET' && res.status() === 200,
			);
			const postRestoreSettingsPromise = page.waitForResponse(
				(res) => res.url().endsWith('/api/settings') && res.request().method() === 'GET' && res.status() === 200,
			);
			await waitForModalHidden(page, '#restoreModal');
			const [, postRestoreSecretsRes] = await Promise.all([restoreReloadPromise, postRestoreSecretsPromise, postRestoreSettingsPromise]);
			const restoredSecrets = await postRestoreSecretsRes.json();
			expect(Array.isArray(restoredSecrets) ? restoredSecrets.map((s) => s.name) : []).toEqual(
				expect.arrayContaining(ALL_EXPECTED_SERVICES),
			);
			await expect(page.locator('.secret-card')).toHaveCount(ALL_EXPECTED_SERVICES.length);
			await expect(cardByService(page, 'BatchBeta')).toBeVisible();
			await expect(cardByService(page, 'QRUpload')).toBeVisible();
		});

		await test.step('9. Search filter and server-backed language persistence across reload', async () => {
			await page.locator('#searchInput').click();
			await page.locator('#searchInput').fill('QRUpload');
			await expect(cardByService(page, 'QRUpload')).toBeVisible();
			await expect(cardByService(page, 'SmokeTOTP')).toHaveCount(0);
			await page.locator('#searchClear').click();
			await expect(cardByService(page, 'SmokeTOTP')).toBeVisible();

			await openFabAction(page, 'fabSettings');
			await waitForModalVisible(page, '#settingsModal');
			await page.locator('#settingsModal [data-tab="preferences"]').click();
			await Promise.all([
				page.waitForResponse((res) => res.url().endsWith('/api/settings') && res.request().method() === 'POST' && res.status() === 200),
				page.locator('#settingsLanguage').selectOption('en'),
			]);
			await page.locator('#settingsModal .settings-modal-actions button').click();
			await waitForModalHidden(page, '#settingsModal');
			await expect(page.locator('html')).toHaveAttribute('lang', 'en');

			// Clear localStorage language so reload MUST recover 'en' from server GET /api/settings.
			await page.evaluate(() => {
				window.localStorage.removeItem('language');
			});
			const reloadSecretsPromise = page.waitForResponse(
				(res) => res.url().endsWith('/api/secrets') && res.request().method() === 'GET' && res.status() === 200,
			);
			const reloadSettingsPromise = page.waitForResponse(
				(res) => res.url().endsWith('/api/settings') && res.request().method() === 'GET' && res.status() === 200,
			);
			await page.reload();
			const [, reloadSettingsRes] = await Promise.all([reloadSecretsPromise, reloadSettingsPromise]);
			const reloadedSettings = await reloadSettingsRes.json();
			expect(reloadedSettings.language).toBe('en');
			await expect(page.locator('html')).toHaveAttribute('lang', 'en');
			await expect(page.locator('#mainActionBtn')).toHaveAttribute('aria-label', /[A-Za-z]/);
			await expect(cardByService(page, 'QRUpload')).toBeVisible();
		});

		expect(pageErrors, 'Unexpected uncaught page errors').toEqual([]);
		expect(serverErrors, 'Unexpected 5xx Worker responses').toEqual([]);
		expect(sameOriginRequestFailures, 'Unexpected same-origin request failures').toEqual([]);
		expect(consoleErrors, 'Unexpected console errors').toEqual([]);
	} catch (error) {
		testError = error;
		throw error;
	} finally {
		if (context) {
			try {
				await context.close();
			} catch (error) {
				cleanupErrors.push(error);
			}
		}
		if (browser) {
			try {
				await browser.close();
			} catch (error) {
				cleanupErrors.push(error);
			}
		}
		if (mf) {
			try {
				await mf.dispose();
			} catch (error) {
				cleanupErrors.push(error);
			}
		}
	}
	if (!testError && cleanupErrors.length > 0) {
		throw cleanupErrors[0];
	}
});
